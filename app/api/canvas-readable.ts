import sharp from 'sharp';

/**
 * What to hand node-canvas's `loadImage` for an image file: the path itself,
 * except for a WebP, which the canvas build here cannot decode ("Unsupported
 * image type"). The skin renders are WebP (app/api/batch/skin-images.ts), so
 * those go through sharp and arrive as an uncompressed PNG in memory, already
 * scaled to `maxDimension` when one is given, so canvas never holds the
 * full-size bitmap.
 *
 * Its own module, away from PixiNodeUtil, so it can be tested without loading
 * the PIXI shim into the test process.
 */
export async function canvasReadable(
  file: string,
  maxDimension?: number
): Promise<string | Buffer> {
  if (!file.toLowerCase().endsWith('.webp')) return file;
  let pipeline = sharp(file);
  if (maxDimension != null)
    pipeline = pipeline.resize({
      width: maxDimension,
      height: maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
    });
  return pipeline.png({ compressionLevel: 0 }).toBuffer();
}
