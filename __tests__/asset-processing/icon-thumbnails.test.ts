import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import {
  FRONTEND_CATEGORY_ICON_DIR,
  FRONTEND_CATEGORY_THUMB_DIR,
  FRONTEND_UI_IMAGE_DIR,
  FRONTEND_UI_THUMB_DIR,
  SITE_DATABASE_PATH,
  THUMB_EXT,
  THUMB_MAX_PX,
  categoryIconNames,
  syncIconThumbnails,
  syncNamedThumbnails,
} from '../../app/api/batch/icon-thumbnails';
import { BuildMenuCategory, DrawHelpers, Overlay } from '../../lib/index';

describe('Icon thumbnails (ui_thumb)', function () {
  this.timeout(20000);

  describe('syncIconThumbnails', () => {
    let srcDir: string;
    let destDir: string;

    const writePng = async (name: string, width: number, height: number) => {
      await sharp({
        create: { width, height, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } },
      })
        .png()
        .toFile(path.join(srcDir, name + '.png'));
    };

    beforeEach(async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-thumb-'));
      srcDir = path.join(root, 'ui_image');
      destDir = path.join(root, 'ui_thumb');
      fs.mkdirSync(srcDir);
      await writePng('Tall', 300, 900);
      await writePng('Tiny', 40, 20);
    });

    it('writes one capped WebP per PNG, keeping the aspect and never enlarging', async () => {
      const stats = await syncIconThumbnails(srcDir, destDir, 2);
      expect(stats).to.deep.equal({ written: 2, unchanged: 0, removed: 0 });

      const tall = await sharp(path.join(destDir, 'Tall' + THUMB_EXT)).metadata();
      expect(tall.format).to.equal('webp');
      expect(tall.hasAlpha).to.equal(true);
      expect(tall.height).to.equal(THUMB_MAX_PX);
      expect(tall.width).to.be.within(THUMB_MAX_PX / 3 - 1, THUMB_MAX_PX / 3 + 1);

      const tiny = await sharp(path.join(destDir, 'Tiny' + THUMB_EXT)).metadata();
      expect([tiny.width, tiny.height]).to.deep.equal([40, 20]);
    });

    it('is a no-op on a second run and prunes thumbnails whose PNG is gone', async () => {
      await syncIconThumbnails(srcDir, destDir, 2);
      const before = fs.statSync(path.join(destDir, 'Tall' + THUMB_EXT)).mtimeMs;

      expect(await syncIconThumbnails(srcDir, destDir, 2)).to.deep.equal({
        written: 0,
        unchanged: 2,
        removed: 0,
      });
      expect(fs.statSync(path.join(destDir, 'Tall' + THUMB_EXT)).mtimeMs).to.equal(before);

      fs.rmSync(path.join(srcDir, 'Tiny.png'));
      fs.writeFileSync(path.join(destDir, 'stray.txt'), 'x');
      expect(await syncIconThumbnails(srcDir, destDir, 2)).to.deep.equal({
        written: 0,
        unchanged: 1,
        removed: 2,
      });
      expect(fs.readdirSync(destDir)).to.deep.equal(['Tall' + THUMB_EXT]);
    });
  });

  describe('syncNamedThumbnails', () => {
    it('thumbnails the named files only, reports a name with no PNG, and prunes', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'named-thumb-'));
      const srcDir = path.join(root, 'ui');
      const destDir = path.join(root, 'category_thumb');
      fs.mkdirSync(srcDir);
      for (const name of ['icon_a', 'icon_b', 'logo'])
        await sharp({ create: { width: 272, height: 300, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } } })
          .png()
          .toFile(path.join(srcDir, name + '.png'));

      const first = await syncNamedThumbnails(['icon_a', 'icon_b', 'icon_a', 'icon_gone'], srcDir, destDir);
      expect(first).to.deep.equal({ written: 2, unchanged: 0, removed: 0, missing: ['icon_gone'] });
      expect(fs.readdirSync(destDir).sort()).to.deep.equal(['icon_a.webp', 'icon_b.webp']);
      const meta = await sharp(path.join(destDir, 'icon_a.webp')).metadata();
      expect(meta.height).to.equal(THUMB_MAX_PX);

      expect(await syncNamedThumbnails(['icon_a'], srcDir, destDir)).to.deep.equal({
        written: 0,
        unchanged: 1,
        removed: 1,
        missing: [],
      });
      expect(fs.readdirSync(destDir)).to.deep.equal(['icon_a.webp']);
    });
  });

  // The build menu's tabs bind `categoryThumbUrl`: a category without its
  // thumbnail is a tab with a broken image. `npm run icons:thumbs` (or
  // `import:2024`) regenerates them.
  describe('the committed category thumbnails', () => {
    const wanted = categoryIconNames(JSON.parse(fs.readFileSync(SITE_DATABASE_PATH, 'utf8')));

    it('cover exactly the build menu tabs, the All tab included', () => {
      expect(wanted.length).to.be.greaterThan(10);
      expect(wanted).to.include('icon_category_base');
      const thumbs = fs
        .readdirSync(FRONTEND_CATEGORY_THUMB_DIR)
        .map((f) => f.slice(0, -THUMB_EXT.length))
        .sort();
      expect(thumbs, 'run npm run icons:thumbs').to.deep.equal(wanted);
      for (const name of wanted)
        expect(fs.existsSync(path.join(FRONTEND_CATEGORY_ICON_DIR, name + '.png')), name).to.equal(true);
    });

    it('are what the tabs ask for', () => {
      BuildMenuCategory.init();
      expect(BuildMenuCategory.allCategories.categoryThumbUrl).to.equal(
        'assets/category_thumb/icon_category_base' + THUMB_EXT
      );
      const category = new BuildMenuCategory();
      category.importFrom({ category: 3, categoryName: 'Food', categoryIcon: 'icon_category_food' } as BuildMenuCategory);
      expect(category.categoryThumbUrl).to.equal('assets/category_thumb/icon_category_food' + THUMB_EXT);
      expect(category.categoryIconUrl).to.equal('assets/images/ui/icon_category_food.png');
    });

    // The export dialog lists the overlays under the same icons
    it('include the icon of every overlay', () => {
      const overlays = Object.values(Overlay).filter((v): v is Overlay => typeof v === 'number');
      expect(overlays.length).to.be.greaterThan(5);
      for (const overlay of overlays) {
        const url = DrawHelpers.getOverlayUrl(overlay);
        expect(url, Overlay[overlay]).to.match(/^assets\/category_thumb\/[a-z_]+\.webp$/);
        expect(fs.existsSync(path.join(FRONTEND_CATEGORY_THUMB_DIR, path.basename(url))), url).to.equal(true);
      }
    });

    it('are within the size cap', async () => {
      for (const name of wanted) {
        const meta = await sharp(path.join(FRONTEND_CATEGORY_THUMB_DIR, name + THUMB_EXT)).metadata();
        expect(Math.max(meta.width!, meta.height!), name).to.be.at.most(THUMB_MAX_PX);
      }
    });
  });

  // The committed set. The build menu, side panels, element picker and terrain
  // palette bind `thumbUrl`, so an icon without its thumbnail is a broken image
  // in the menu: regenerate with `npm run icons:thumbs` (or `import:2024`).
  describe('the committed thumbnails', () => {
    const names = (dir: string, ext: string) =>
      fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(ext))
        .map((f) => f.slice(0, -ext.length))
        .sort();

    it('cover exactly the frontend ui_image set', () => {
      const icons = names(FRONTEND_UI_IMAGE_DIR, '.png');
      const thumbs = names(FRONTEND_UI_THUMB_DIR, THUMB_EXT);
      expect(icons.length).to.be.greaterThan(1000);
      const missing = icons.filter((n) => !thumbs.includes(n));
      const stray = thumbs.filter((n) => !icons.includes(n));
      expect(missing, 'icons without a thumbnail (run npm run icons:thumbs)').to.deep.equal([]);
      expect(stray, 'thumbnails without an icon (run npm run icons:thumbs)').to.deep.equal([]);
    });

    it('are all within the size cap', async () => {
      for (const name of names(FRONTEND_UI_THUMB_DIR, THUMB_EXT)) {
        const meta = await sharp(path.join(FRONTEND_UI_THUMB_DIR, name + THUMB_EXT)).metadata();
        expect(Math.max(meta.width!, meta.height!), name).to.be.at.most(THUMB_MAX_PX);
      }
    });
  });
});
