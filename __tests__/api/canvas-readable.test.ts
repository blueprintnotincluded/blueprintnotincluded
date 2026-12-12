import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import { createCanvas, loadImage } from 'canvas';
import { canvasReadable } from '../../app/api/canvas-readable';
import { renderSkinImage } from '../../app/api/batch/skin-images';

// The server preview draws a skinned building from the skin's WebP render,
// and node-canvas cannot decode WebP. This is the step in between.
describe('canvasReadable', function () {
  this.timeout(20000);
  let dir: string;
  let webp: string;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-readable-'));
    const png = await sharp({
      create: {
        width: 800,
        height: 600,
        channels: 4,
        background: { r: 10, g: 200, b: 30, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    webp = path.join(dir, 'Bed_canopy.webp');
    // Encoded exactly as the import encodes a skin render.
    fs.writeFileSync(webp, await renderSkinImage(png));
  });

  it('is what the test is for: canvas cannot load the WebP itself', async () => {
    let failed = false;
    try {
      await loadImage(webp);
    } catch {
      failed = true;
    }
    // If a canvas upgrade ever learns WebP, canvasReadable can go.
    expect(failed).to.equal(true);
  });

  it('hands a PNG path through untouched', async () => {
    expect(await canvasReadable('/some/where/Bed.png', 256)).to.equal('/some/where/Bed.png');
  });

  it('turns a WebP into something canvas draws, at its own size', async () => {
    const image = await loadImage(await canvasReadable(webp));
    expect([image.width, image.height]).to.deep.equal([800, 600]);

    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const [r, g, b, a] = context.getImageData(400, 300, 1, 1).data;
    expect(a).to.equal(255);
    expect(g).to.be.greaterThan(180);
    expect(r).to.be.lessThan(40);
    expect(b).to.be.lessThan(60);
  });

  it('scales to the cap, keeping the aspect, and never enlarges', async () => {
    const capped = await loadImage(await canvasReadable(webp, 256));
    expect([capped.width, capped.height]).to.deep.equal([256, 192]);
    const roomy = await loadImage(await canvasReadable(webp, 4000));
    expect([roomy.width, roomy.height]).to.deep.equal([800, 600]);
  });
});
