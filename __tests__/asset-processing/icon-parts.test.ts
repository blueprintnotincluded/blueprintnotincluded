import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import { unpackDatabase } from '../../lib';
import {
  FRONTEND_ICON_PARTS_DIR,
  FRONTEND_UI_IMAGE_DIR,
  ICON_PARTS,
  IconPartsSpec,
  iconPartSizeProblems,
  iconPartsRecord,
  syncIconParts,
} from '../../app/api/batch/icon-parts';

describe('Icon parts (icon_parts)', function () {
  this.timeout(20000);

  describe('iconPartsRecord', () => {
    it('returns nothing for a building with no cuts', () => {
      expect(iconPartsRecord('Ladder', { x: 0, y: 0, w: 1, h: 1 })).to.equal(undefined);
    });

    it('places a cut where it sits in the icon, and keeps an explicit rectangle', () => {
      // The fire pole icon is 214x404 px drawn into 1.07x2.02 cells: 200 px a cell.
      const parts = iconPartsRecord('FirePole', { x: -0.025, y: -0.04, w: 1.07, h: 2.02 })!;
      const byName = Object.fromEntries(parts.map(p => [p.name, p]));

      expect(byName.body.rect).to.deep.equal(ICON_PARTS.FirePole.parts[0].rect);
      expect(byName.body.hideWhenConnected).to.equal(undefined);
      // Rows 0-270: the top of the icon, so the top of its rectangle (1.98).
      expect(byName.cap_top.rect).to.deep.equal({ x: -0.025, y: 0.63, w: 1.07, h: 1.35 });
      expect(byName.cap_top.hideWhenConnected).to.equal('up');
      // Rows 340-404: the bottom 64 px, from the rectangle's own bottom edge.
      expect(byName.cap_bottom.rect).to.deep.equal({ x: -0.025, y: -0.04, w: 1.07, h: 0.32 });
      expect(byName.cap_bottom.hideWhenConnected).to.equal('down');
    });

    it('refuses a cut it has no icon rectangle to place in', () => {
      expect(() => iconPartsRecord('FirePole', undefined)).to.throw(/no uiImageRect/);
    });
  });

  describe('syncIconParts', () => {
    let srcDir: string;
    let destDir: string;
    const specs: { [prefabId: string]: IconPartsSpec } = {
      Pole: {
        icon: { w: 20, h: 40 },
        parts: [
          { name: 'body', src: { x: 0, y: 10, w: 20, h: 20 }, rect: { x: 0, y: 0, w: 1, h: 1 } },
          { name: 'cap_top', src: { x: 0, y: 0, w: 20, h: 10 }, hideWhenConnected: 'up' },
        ],
      },
    };

    beforeEach(async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'icon-parts-'));
      srcDir = path.join(root, 'ui_image');
      destDir = path.join(root, 'icon_parts');
      fs.mkdirSync(srcDir);
      // Red over blue, so a cut can be told from its neighbour.
      const top = await sharp({
        create: {
          width: 20,
          height: 10,
          channels: 4,
          background: { r: 255, g: 0, b: 0, alpha: 1 },
        },
      })
        .png()
        .toBuffer();
      await sharp({
        create: {
          width: 20,
          height: 40,
          channels: 4,
          background: { r: 0, g: 0, b: 255, alpha: 1 },
        },
      })
        .composite([{ input: top, top: 0, left: 0 }])
        .png()
        .toFile(path.join(srcDir, 'Pole.png'));
    });

    afterEach(() => {
      fs.rmSync(path.dirname(srcDir), { recursive: true, force: true });
    });

    it('writes each cut as its own PNG, pixels untouched', async () => {
      expect(await syncIconParts(srcDir, destDir, specs)).to.deep.equal({
        written: 2,
        unchanged: 0,
        removed: 0,
      });
      const cap = await sharp(path.join(destDir, 'Pole', 'cap_top.png'))
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect([cap.info.width, cap.info.height]).to.deep.equal([20, 10]);
      expect([cap.data[0], cap.data[2]]).to.deep.equal([255, 0]);
      const body = await sharp(path.join(destDir, 'Pole', 'body.png'))
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect([body.info.width, body.info.height]).to.deep.equal([20, 20]);
      expect([body.data[0], body.data[2]]).to.deep.equal([0, 255]);
    });

    it('is a no-op on a second run and prunes what no cut asks for', async () => {
      await syncIconParts(srcDir, destDir, specs);
      fs.writeFileSync(path.join(destDir, 'Pole', 'stale.png'), 'x');
      fs.mkdirSync(path.join(destDir, 'Gone'));
      expect(await syncIconParts(srcDir, destDir, specs)).to.deep.equal({
        written: 0,
        unchanged: 2,
        removed: 2,
      });
      expect(fs.readdirSync(destDir)).to.deep.equal(['Pole']);
      expect(fs.readdirSync(path.join(destDir, 'Pole')).sort()).to.deep.equal([
        'body.png',
        'cap_top.png',
      ]);
    });

    it('fails when the icon is not the size the cuts were measured on', async () => {
      const resized = { Pole: { ...specs.Pole, icon: { w: 20, h: 44 } } };
      let message = '';
      try {
        await syncIconParts(srcDir, destDir, resized);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).to.match(/Pole\.png is 20x40.*measured on 20x44/);
      expect(fs.existsSync(destDir), 'nothing written').to.equal(false);
    });

    it('reports size and missing-icon problems without writing', async () => {
      expect(await iconPartSizeProblems(srcDir, specs)).to.deep.equal([]);
      const problems = await iconPartSizeProblems(srcDir, {
        Pole: { ...specs.Pole, icon: { w: 20, h: 44 } },
        Absent: specs.Pole,
      });
      expect(problems).to.have.length(2);
      expect(problems[0]).to.match(/^Absent\.png does not exist/);
      expect(problems[1]).to.match(/^Pole\.png is 20x40/);
    });
  });

  // The table, the database and the committed PNGs are three copies of one fact.
  describe('committed assets', () => {
    const db: any = unpackDatabase(
      JSON.parse(
        fs.readFileSync(path.join(__dirname, '../../assets/database/database-2024.json'), 'utf8')
      )
    );

    it('database iconParts are exactly what ICON_PARTS produces', () => {
      const withParts = db.buildings.filter((b: any) => b.iconParts);
      expect(withParts.map((b: any) => b.prefabId).sort()).to.deep.equal(
        Object.keys(ICON_PARTS).sort()
      );
      for (const b of withParts) {
        expect(b.iconParts, b.prefabId).to.deep.equal(iconPartsRecord(b.prefabId, b.uiImageRect));
        const sides = b.iconParts.map((p: any) => p.hideWhenConnected);
        expect(b.tileableTopBottom, b.prefabId).to.equal(
          sides.includes('up') || sides.includes('down')
        );
        expect(b.tileableLeftRight, b.prefabId).to.equal(
          sides.includes('left') || sides.includes('right')
        );
      }
    });

    it('the committed PNGs are current with the icons they are cut from', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'icon-parts-check-'));
      try {
        fs.cpSync(FRONTEND_ICON_PARTS_DIR, root, { recursive: true });
        expect(await syncIconParts(FRONTEND_UI_IMAGE_DIR, root)).to.deep.equal({
          written: 0,
          unchanged: Object.values(ICON_PARTS).reduce((n, spec) => n + spec.parts.length, 0),
          removed: 0,
        });
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });
});
