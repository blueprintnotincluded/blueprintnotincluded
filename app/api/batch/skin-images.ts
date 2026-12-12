// The art of building skins and artworks, as the site serves it.
//
// The OniExtract2024 export renders every skin and artwork the way it renders a
// building's own icon: export/facade_image/<id>.png, 200 px a cell, placed by
// the `imageRect` beside it (EXPORT_SCHEMA.md "facade_image_rects.json"). That
// is 544 PNGs and 63 MB, for looks most blueprints never use. So unlike
// ui_image/ they are not committed as PNG: each becomes
//
//   frontend/src/assets/skin_image/<id>.webp   the render, same pixel size
//   frontend/src/assets/skin_thumb/<id>.webp   longest side 128 px, for <img>
//
// and nothing loads either until a blueprint on screen wears that skin (the
// canvas and the server preview resolve a texture on first use) or the skin
// picker of that one building is opened.
//
// Lossy WebP, where ui_image/ is lossless PNG: the art is flat-shaded cartoon
// with hard alpha edges, which is what WebP's lossy mode with a lossless-quality
// alpha plane handles well, and a skin is drawn at the same on-screen size as
// the building it replaces. SKIN_IMAGE_QUALITY is the one number to raise if a
// skin ever looks soft next to its plain neighbour.
//
// Run by `npm run import:2024` after the catalogue is built. Content-aware like
// the sprite sync: the export re-rasterizes untouched art between game updates,
// so a render whose encoding differs from the committed one is kept when the
// two decode to visually identical pixels, and a re-import of the same export
// writes nothing.
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { syncIconThumbnails } from './icon-thumbnails';

export const SKIN_IMAGE_EXT = '.webp';
export const SKIN_IMAGE_QUALITY = 90;

export interface SkinImageStats {
  written: number;
  unchanged: number;
  preserved: number;
  removed: number;
}

interface DecodedImage {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

export async function renderSkinImage(png: string | Buffer): Promise<Buffer> {
  return sharp(png).webp({ quality: SKIN_IMAGE_QUALITY, alphaQuality: 100, effort: 6 }).toBuffer();
}

async function decode(image: Buffer): Promise<DecodedImage> {
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    w: info.width,
    h: info.height,
    data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
  };
}

/**
 * Bring `destDir` to exactly one `<id>.webp` per id, each rendered from
 * `srcDir/<id>.png`. `visuallyEqual` decides whether a render that encodes
 * differently from the file in place is a real change (the importer passes its
 * perceptual comparison). An id whose PNG is missing is skipped and its old
 * file removed: the caller has already reported it.
 */
export async function syncSkinImages(
  srcDir: string,
  ids: string[],
  destDir: string,
  visuallyEqual: (a: DecodedImage, b: DecodedImage) => boolean,
  concurrency = 4
): Promise<SkinImageStats> {
  fs.mkdirSync(destDir, { recursive: true });
  const stats: SkinImageStats = { written: 0, unchanged: 0, preserved: 0, removed: 0 };
  const sources = ids.filter(id => fs.existsSync(path.join(srcDir, id + '.png'))).sort();
  const wanted = new Set(sources.map(id => id + SKIN_IMAGE_EXT));

  for (const entry of fs.readdirSync(destDir)) {
    if (wanted.has(entry)) continue;
    fs.rmSync(path.join(destDir, entry), { recursive: true, force: true });
    stats.removed++;
  }

  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const id = sources[next++];
      const dest = path.join(destDir, id + SKIN_IMAGE_EXT);
      const bytes = await renderSkinImage(path.join(srcDir, id + '.png'));
      let existing: Buffer | null = null;
      try {
        existing = fs.readFileSync(dest);
      } catch {
        /* missing -> write */
      }
      if (existing?.equals(bytes)) {
        stats.unchanged++;
        continue;
      }
      if (existing != null) {
        let same = false;
        try {
          same = visuallyEqual(await decode(bytes), await decode(existing));
        } catch {
          /* undecodable file in place -> replace it */
        }
        if (same) {
          stats.preserved++;
          continue;
        }
      }
      fs.writeFileSync(dest, bytes);
      stats.written++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, worker));
  return stats;
}

// The two served directories, in step: the renders from the export, then one
// thumbnail per render in place (so a preserved render keeps its thumbnail,
// and the thumbnails can be regenerated without an export).
export async function syncSiteSkinImages(
  facadeImageDir: string,
  ids: string[],
  imageDir: string,
  thumbDir: string,
  visuallyEqual: (a: DecodedImage, b: DecodedImage) => boolean
): Promise<void> {
  const images = await syncSkinImages(facadeImageDir, ids, imageDir, visuallyEqual);
  console.log(
    '--- synced skin_image ->',
    path.normalize(imageDir),
    `(written ${images.written}, unchanged ${images.unchanged}, ` +
      `preserved ${images.preserved} re-encoded, removed ${images.removed}) ---`
  );
  const thumbs = await syncIconThumbnails(imageDir, thumbDir, 8, SKIN_IMAGE_EXT);
  console.log(
    '--- synced skin_thumb ->',
    path.normalize(thumbDir),
    `(written ${thumbs.written}, unchanged ${thumbs.unchanged}, removed ${thumbs.removed}) ---`
  );
}
