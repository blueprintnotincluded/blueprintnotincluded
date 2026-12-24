import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import {
  CANVAS_ART_EXT,
  CANVAS_MAX_PX_PER_CELL,
  CellSizes,
  DATABASE_PATH,
  FRONTEND_CONNECTION_CANVAS_DIR,
  FRONTEND_CONNECTION_SPRITES_DIR,
  FRONTEND_UI_CANVAS_DIR,
  FRONTEND_UI_IMAGE_DIR,
  canvasArtScale,
  cellSizesFromDatabase,
  syncCanvasArt,
  syncLosslessRenditions,
} from '../../app/api/batch/canvas-art';

describe('Editor canvas art (ui_canvas)', function () {
  this.timeout(60000);

  describe('canvasArtScale', () => {
    it('brings art at 200 px per cell down to the canvas maximum', () => {
      expect(canvasArtScale(600, 400, [{ w: 3, h: 2 }])).to.equal(CANVAS_MAX_PX_PER_CELL / 200);
    });

    it('keeps the less dense axis at the maximum', () => {
      // 200 px per cell across, 150 down: the scale is set by the 150.
      expect(canvasArtScale(400, 300, [{ w: 2, h: 2 }])).to.equal(CANVAS_MAX_PX_PER_CELL / 150);
    });

    it('serves the use that draws the file largest', () => {
      // Drawn into 2 cells by one building and into 1 by another: the 1-cell
      // use needs 128 px, so the file cannot go below the 2-cell use's 256.
      const scale = canvasArtScale(400, 400, [
        { w: 1, h: 1 },
        { w: 2, h: 2 },
      ]);
      expect(scale).to.equal(CANVAS_MAX_PX_PER_CELL / 200);
    });

    it('never enlarges, and leaves a file nothing sizes alone', () => {
      expect(canvasArtScale(100, 100, [{ w: 1, h: 1 }])).to.equal(1);
      expect(canvasArtScale(900, 900, undefined)).to.equal(1);
      expect(canvasArtScale(900, 900, [])).to.equal(1);
    });
  });

  describe('cellSizesFromDatabase', () => {
    it('takes a building\'s uiImageRect, else its footprint, and a terrain feature\'s rect', () => {
      const sizes = cellSizesFromDatabase({
        buildings: [
          { prefabId: 'Framed', sizeInCells: { x: 3, y: 3 }, uiImageRect: { x: 0, y: 0, w: 2.9, h: 3.1 } },
          { prefabId: 'Plain', sizeInCells: { x: 2, y: 1 } },
        ],
        terrainFeatures: [{ id: 'Reed', uiImageRect: { x: 0, y: 0, w: 1.35, h: 2.8 } }, { id: 'NoRect' }],
      });
      expect(sizes.get('Framed')).to.deep.equal([{ w: 2.9, h: 3.1 }]);
      expect(sizes.get('Plain')).to.deep.equal([{ w: 2, h: 1 }]);
      expect(sizes.get('Reed')).to.deep.equal([{ w: 1.35, h: 2.8 }]);
      expect(sizes.has('NoRect')).to.equal(false);
    });
  });

  describe('syncCanvasArt', () => {
    let srcDir: string;
    let destDir: string;
    const cells: CellSizes = new Map([['Building', [{ w: 3, h: 2 }]]]);

    const writePng = async (name: string, width: number, height: number) => {
      // Noise, so a lossless round trip is a real check and not a flat colour.
      const raw = Buffer.alloc(width * height * 4);
      for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
      await sharp(raw, { raw: { width, height, channels: 4 } })
        .png()
        .toFile(path.join(srcDir, name + '.png'));
    };

    beforeEach(async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-canvas-'));
      srcDir = path.join(root, 'ui_image');
      destDir = path.join(root, 'ui_canvas');
      fs.mkdirSync(srcDir);
      await writePng('Building', 600, 400);
      await writePng('Element', 90, 70);
    });

    it('scales what the database sizes and keeps every other file pixel for pixel', async () => {
      const stats = await syncCanvasArt(srcDir, destDir, cells, 2);
      expect(stats).to.include({ written: 2, unchanged: 0, removed: 0, scaled: 1 });

      const building = await sharp(path.join(destDir, 'Building' + CANVAS_ART_EXT)).metadata();
      expect(building.format).to.equal('webp');
      expect([building.width, building.height]).to.deep.equal([384, 256]);

      // Lossless for everything that can be seen: every alpha value, and the
      // colour of every pixel that is not fully transparent. (The encoder is
      // free to drop the colour under alpha 0, which nothing draws.)
      const source = await sharp(path.join(srcDir, 'Element.png')).ensureAlpha().raw().toBuffer();
      const rendition = await sharp(path.join(destDir, 'Element' + CANVAS_ART_EXT)).ensureAlpha().raw().toBuffer();
      expect(rendition.length).to.equal(source.length);
      let differing = 0;
      for (let i = 0; i < source.length; i += 4) {
        const alpha = source[i + 3];
        if (rendition[i + 3] !== alpha) differing++;
        else if (alpha > 0 && (rendition[i] !== source[i] || rendition[i + 1] !== source[i + 1] || rendition[i + 2] !== source[i + 2]))
          differing++;
      }
      expect(differing, 'visible pixels that changed in an unscaled file').to.equal(0);
    });

    it('is a no-op on a second run and prunes renditions whose PNG is gone', async () => {
      await syncCanvasArt(srcDir, destDir, cells, 2);
      const before = fs.statSync(path.join(destDir, 'Building' + CANVAS_ART_EXT)).mtimeMs;

      expect(await syncCanvasArt(srcDir, destDir, cells, 2)).to.include({ written: 0, unchanged: 2, removed: 0 });
      expect(fs.statSync(path.join(destDir, 'Building' + CANVAS_ART_EXT)).mtimeMs).to.equal(before);

      fs.rmSync(path.join(srcDir, 'Element.png'));
      fs.writeFileSync(path.join(destDir, 'stray.txt'), 'x');
      expect(await syncCanvasArt(srcDir, destDir, cells, 2)).to.include({ written: 0, unchanged: 1, removed: 2 });
      expect(fs.readdirSync(destDir)).to.deep.equal(['Building' + CANVAS_ART_EXT]);
    });
  });

  describe('syncLosslessRenditions', () => {
    it('mirrors a tree of sprites pixel for pixel, and prunes with it', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connection-canvas-'));
      const src = path.join(root, 'connection_sprites');
      const dest = path.join(root, 'connection_canvas');
      for (const dir of ['Wire', 'Tile']) {
        fs.mkdirSync(path.join(src, dir), { recursive: true });
        const raw = Buffer.alloc(192 * 192 * 4);
        for (let i = 0; i < raw.length; i++) raw[i] = (i * 40503 + dir.length) & 0xff;
        for (let i = 3; i < raw.length; i += 4) raw[i] = Math.max(raw[i], 1);
        await sharp(raw, { raw: { width: 192, height: 192, channels: 4 } })
          .png()
          .toFile(path.join(src, dir, '15.png'));
      }

      expect(await syncLosslessRenditions(src, dest, 2)).to.include({ written: 2, removed: 0, scaled: 0 });
      const source = await sharp(path.join(src, 'Wire', '15.png')).raw().toBuffer();
      const copy = await sharp(path.join(dest, 'Wire', '15' + CANVAS_ART_EXT)).raw().toBuffer();
      expect(copy.equals(source), 'the same pixels').to.equal(true);

      fs.rmSync(path.join(src, 'Tile'), { recursive: true });
      expect(await syncLosslessRenditions(src, dest, 2)).to.include({ written: 0, unchanged: 1, removed: 1 });
      expect(fs.readdirSync(dest)).to.deep.equal(['Wire']);
    });
  });

  // The committed set. The editor's canvas loads these and nothing else for a
  // flat icon, so an icon without its rendition is a building that never
  // draws: regenerate with `npm run icons:canvas` (or `import:2024`).
  describe('the committed renditions', () => {
    const names = (dir: string, ext: string) =>
      fs
        .readdirSync(dir)
        .filter(f => f.endsWith(ext))
        .map(f => f.slice(0, -ext.length))
        .sort();

    it('cover exactly the frontend ui_image set', () => {
      const icons = names(FRONTEND_UI_IMAGE_DIR, '.png');
      const renditions = names(FRONTEND_UI_CANVAS_DIR, CANVAS_ART_EXT);
      expect(icons.length).to.be.greaterThan(1000);
      const missing = icons.filter(n => !renditions.includes(n));
      const stray = renditions.filter(n => !icons.includes(n));
      expect(missing, 'icons without a rendition (run npm run icons:canvas)').to.deep.equal([]);
      expect(stray, 'renditions without an icon (run npm run icons:canvas)').to.deep.equal([]);
    });

    it('cover exactly the connection sprites, at the same size', async () => {
      const dirs = fs.readdirSync(FRONTEND_CONNECTION_SPRITES_DIR).sort();
      expect(dirs.length).to.be.greaterThan(20);
      expect(fs.readdirSync(FRONTEND_CONNECTION_CANVAS_DIR).sort(), 'run npm run icons:canvas').to.deep.equal(dirs);
      for (const dir of dirs) {
        const sprites = names(path.join(FRONTEND_CONNECTION_SPRITES_DIR, dir), '.png');
        const copies = names(path.join(FRONTEND_CONNECTION_CANVAS_DIR, dir), CANVAS_ART_EXT);
        expect(copies, `${dir} (run npm run icons:canvas)`).to.deep.equal(sprites);
        // One a directory is enough to catch a copy made from other art.
        const name = sprites[sprites.length - 1];
        const source = await sharp(path.join(FRONTEND_CONNECTION_SPRITES_DIR, dir, name + '.png')).metadata();
        const copy = await sharp(path.join(FRONTEND_CONNECTION_CANVAS_DIR, dir, name + CANVAS_ART_EXT)).metadata();
        expect([copy.width, copy.height], `${dir}/${name}`).to.deep.equal([source.width, source.height]);
      }
    });

    it('are the size the current database and art call for', async () => {
      // A rendition left over from before a building changed size, or from
      // before its art was redrawn at another size, would draw soft or waste
      // bytes; either way the import was not followed by icons:canvas.
      const cells = cellSizesFromDatabase(JSON.parse(fs.readFileSync(DATABASE_PATH, 'utf8')));
      const wrong: string[] = [];
      for (const name of names(FRONTEND_UI_IMAGE_DIR, '.png')) {
        const source = await sharp(path.join(FRONTEND_UI_IMAGE_DIR, name + '.png')).metadata();
        const rendition = await sharp(path.join(FRONTEND_UI_CANVAS_DIR, name + CANVAS_ART_EXT)).metadata();
        const scale = canvasArtScale(source.width!, source.height!, cells.get(name));
        const expected = scale < 1
          ? [Math.max(1, Math.round(source.width! * scale)), Math.max(1, Math.round(source.height! * scale))]
          : [source.width, source.height];
        if (rendition.width !== expected[0] || rendition.height !== expected[1]) wrong.push(name);
      }
      expect(wrong, 'renditions of the wrong size (run npm run icons:canvas)').to.deep.equal([]);
    });
  });
});
