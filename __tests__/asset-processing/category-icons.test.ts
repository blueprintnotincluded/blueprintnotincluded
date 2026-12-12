import { expect } from 'chai';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import { categoryIconProblems, syncCategoryIcons } from '../../app/api/batch/convert-export-2024';

const REPO_ROOT = path.join(__dirname, '../..');
const DATABASE = path.join(REPO_ROOT, 'frontend/src/assets/database/database-2024.json');
// Where BuildMenuCategory resolves a tab's icon (StringHelpers.createUrl(icon, true)).
const TAB_ICON_DIR = path.join(REPO_ROOT, 'frontend/src/assets/images/ui');

describe('Build-menu category icons', function () {
  this.timeout(20000);

  describe('the import', () => {
    let srcDir: string;
    let destDir: string;

    const writePng = async (dir: string, name: string, colour: { r: number; g: number; b: number }) => {
      await sharp({ create: { width: 64, height: 64, channels: 4, background: { ...colour, alpha: 1 } } })
        .png()
        .toFile(path.join(dir, name + '.png'));
    };

    beforeEach(async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'category-icons-'));
      srcDir = path.join(root, 'category_icons');
      destDir = path.join(root, 'images', 'ui');
      fs.mkdirSync(srcDir);
      fs.mkdirSync(destDir, { recursive: true });
      await writePng(srcDir, 'icon_category_farm', { r: 40, g: 160, b: 40 });
      await writePng(srcDir, 'icon_category_food', { r: 200, g: 120, b: 40 });
    });

    it('reports a declared icon with no PNG, and a name that is not a bare file name', () => {
      expect(
        categoryIconProblems(
          ['icon_category_farm', 'icon_category_hep', '../icon_category_food', '', 7],
          srcDir
        )
      ).to.deep.equal(['icon_category_hep', '../icon_category_food', '', '7']);
    });

    it('writes new and redrawn icons, keeps unchanged ones, and leaves the rest of the folder alone', async () => {
      // The 2026-11 placeholder: the Food icon under the Farm name.
      fs.copyFileSync(path.join(srcDir, 'icon_category_food.png'), path.join(destDir, 'icon_category_farm.png'));
      fs.copyFileSync(path.join(srcDir, 'icon_category_food.png'), path.join(destDir, 'icon_category_food.png'));
      fs.writeFileSync(path.join(destDir, 'site_art.png'), 'not an export file');
      const foodBefore = fs.statSync(path.join(destDir, 'icon_category_food.png')).mtimeMs;

      const result = await syncCategoryIcons(['icon_category_farm', 'icon_category_food'], srcDir, destDir);

      expect(result).to.deep.equal({ copied: ['icon_category_farm'], unchanged: 1 });
      const farm = await sharp(path.join(destDir, 'icon_category_farm.png')).raw().toBuffer();
      expect([farm[0], farm[1], farm[2]]).to.deep.equal([40, 160, 40]);
      expect(fs.statSync(path.join(destDir, 'icon_category_food.png')).mtimeMs).to.equal(foodBefore);
      expect(fs.readFileSync(path.join(destDir, 'site_art.png'), 'utf8')).to.equal('not an export file');

      expect(await syncCategoryIcons(['icon_category_farm', 'icon_category_food'], srcDir, destDir)).to.deep.equal({
        copied: [],
        unchanged: 2,
      });
    });
  });

  describe('the committed tab icons', () => {
    const categories: { categoryName: string; categoryIcon: string }[] = JSON.parse(
      fs.readFileSync(DATABASE, 'utf8')
    ).buildMenuCategories;

    it('has a PNG for every build-menu category', () => {
      const missing = categories.filter((c) => !fs.existsSync(path.join(TAB_ICON_DIR, c.categoryIcon + '.png')));
      expect(missing.map((c) => c.categoryIcon)).to.deep.equal([]);
    });

    // Farm shipped with a copy of Food's icon until the export carried category icons.
    // Hashes decoded RGBA pixels, not file bytes: a re-encoded copy of the same art
    // (the import recompresses every PNG it writes) must still count as a duplicate.
    it('gives no two categories the same art', async () => {
      const byHash = new Map<string, string[]>();
      for (const c of categories) {
        const { data, info } = await sharp(path.join(TAB_ICON_DIR, c.categoryIcon + '.png'))
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        const hash = crypto.createHash('sha256').update(`${info.width}x${info.height}:`).update(data).digest('hex');
        byHash.set(hash, [...(byHash.get(hash) ?? []), c.categoryName]);
      }
      expect([...byHash.values()].filter((names) => names.length > 1)).to.deep.equal([]);
    });
  });
});
