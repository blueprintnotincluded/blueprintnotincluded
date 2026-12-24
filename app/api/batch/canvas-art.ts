// The editor's renditions of the flat art in ui_image/.
//
// The export's art is 200 px per cell. The editor's canvas never draws a cell
// larger than 128 px (CameraService.zoomLevels tops out there, image export
// has the same cap, and the canvas ignores devicePixelRatio), so 36 of every
// 100 px it downloaded, decoded and uploaded to the GPU were thrown away by
// the first mip level. A large blueprint fetched 14.8 MB of it.
//
// These are the files the canvas loads instead (`canvasArtUrl` in lib): each
// ui_image PNG scaled so that its densest use is 128 px per cell, as lossless
// WebP. The scale comes from the database, not from a fixed factor: a file is
// reduced only when a building or terrain feature says how many cells it
// covers, and never below what the canvas can show. A file nothing sizes (an
// element icon, a port indicator) keeps its pixels and only changes container.
//
// The connection sprites (wires, pipes, tiles: 16 masks a building) are already
// at or under 128 px per cell, so theirs are the same pixels in the smaller
// container (connection_canvas/, about 30% less): a large blueprint fetches
// some 240 of them.
//
// ui_image/ and connection_sprites/ themselves stay as they are: the server
// preview and the Open Graph image draw from the full art
// (app/api/services/preview-image-service.ts).
//
// Run by `npm run import:2024` after the ui_image sync, and on its own as
// `npm run icons:canvas`. Content-aware like the thumbnails: a file is
// rewritten only when its bytes change and pruned when its PNG is gone.
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { unpackDatabase } from '../../../lib/index';
import { regenerateAssetVersions } from './asset-versions';

/** The most px per cell the editor's canvas draws (CameraService.zoomLevels). */
export const CANVAS_MAX_PX_PER_CELL = 128;
export const CANVAS_ART_EXT = '.webp';

export interface CanvasArtStats {
  written: number;
  unchanged: number;
  removed: number;
  /** Files reduced in size; the rest kept their pixels. */
  scaled: number;
  sourceBytes: number;
  bytes: number;
}

/** Cells each ui_image file covers where it is drawn, by file name without extension. */
export type CellSizes = Map<string, { w: number; h: number }[]>;

/**
 * The cell rectangles the database draws each ui_image file into: a building's
 * `uiImageRect`, or its footprint when it has none (DrawPart.prepareSprite),
 * and a terrain feature's `uiImageRect`.
 */
export function cellSizesFromDatabase(databaseJson: unknown): CellSizes {
  const database = unpackDatabase(databaseJson as any) as any;
  const sizes: CellSizes = new Map();
  const add = (name: string | undefined, w: number | undefined, h: number | undefined) => {
    if (!name || !w || !h || w <= 0 || h <= 0) return;
    const list = sizes.get(name) ?? [];
    list.push({ w, h });
    sizes.set(name, list);
  };
  for (const building of database.buildings ?? []) {
    const rect = building.uiImageRect;
    if (rect) add(building.uiImage, rect.w, rect.h);
    else add(building.uiImage, building.sizeInCells?.x, building.sizeInCells?.y);
  }
  for (const feature of database.terrainFeatures ?? []) {
    if (feature.uiImageRect) add(feature.id, feature.uiImageRect.w, feature.uiImageRect.h);
  }
  return sizes;
}

/**
 * How much a `width` x `height` px image can shrink and still give every one
 * of its uses CANVAS_MAX_PX_PER_CELL on both axes. 1 when nothing sizes it or
 * it is already at or under the cap.
 */
export function canvasArtScale(
  width: number,
  height: number,
  uses: { w: number; h: number }[] | undefined
): number {
  if (!uses || uses.length === 0) return 1;
  let scale = 0;
  for (const use of uses) {
    const density = Math.min(width / use.w, height / use.h);
    scale = Math.max(scale, CANVAS_MAX_PX_PER_CELL / density);
  }
  return Math.min(1, scale);
}

export async function renderCanvasArt(
  imageFile: string,
  uses: { w: number; h: number }[] | undefined
): Promise<{ bytes: Buffer; scaled: boolean }> {
  const image = sharp(imageFile);
  const meta = await image.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const scale = canvasArtScale(width, height, uses);
  const scaled = scale < 1;
  const pipeline = scaled
    ? image.resize({
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
        fit: 'fill',
        kernel: 'lanczos3',
      })
    : image;
  return { bytes: await pipeline.webp({ lossless: true, effort: 6 }).toBuffer(), scaled };
}

/** Bring `destDir` to exactly one `<name>.webp` per `<name>.png` in `srcDir`. */
export async function syncCanvasArt(
  srcDir: string,
  destDir: string,
  cellSizes: CellSizes,
  concurrency = 8
): Promise<CanvasArtStats> {
  fs.mkdirSync(destDir, { recursive: true });
  const stats: CanvasArtStats = { written: 0, unchanged: 0, removed: 0, scaled: 0, sourceBytes: 0, bytes: 0 };
  const artName = (file: string) => file.slice(0, -'.png'.length) + CANVAS_ART_EXT;
  const sources = fs
    .readdirSync(srcDir)
    .filter(f => f.toLowerCase().endsWith('.png'))
    .sort();
  const wanted = new Set(sources.map(artName));

  for (const entry of fs.readdirSync(destDir)) {
    if (wanted.has(entry)) continue;
    fs.rmSync(path.join(destDir, entry), { recursive: true, force: true });
    stats.removed++;
  }

  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const file = sources[next++];
      const source = path.join(srcDir, file);
      const dest = path.join(destDir, artName(file));
      const { bytes, scaled } = await renderCanvasArt(source, cellSizes.get(file.slice(0, -'.png'.length)));
      if (scaled) stats.scaled++;
      stats.sourceBytes += fs.statSync(source).size;
      stats.bytes += bytes.length;
      let same = false;
      try {
        same = fs.readFileSync(dest).equals(bytes);
      } catch {
        /* missing -> write */
      }
      if (same) stats.unchanged++;
      else {
        fs.writeFileSync(dest, bytes);
        stats.written++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, worker));
  return stats;
}

/**
 * Bring `destRoot` to exactly one `<dir>/<name>.webp` per `<dir>/<name>.png`
 * under `srcRoot` (one level of directories, as connection_sprites/ is laid
 * out), each the same pixels re-encoded lossless.
 */
export async function syncLosslessRenditions(
  srcRoot: string,
  destRoot: string,
  concurrency = 8
): Promise<CanvasArtStats> {
  fs.mkdirSync(destRoot, { recursive: true });
  const total: CanvasArtStats = { written: 0, unchanged: 0, removed: 0, scaled: 0, sourceBytes: 0, bytes: 0 };
  const dirs = fs
    .readdirSync(srcRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  for (const entry of fs.readdirSync(destRoot)) {
    if (dirs.includes(entry)) continue;
    fs.rmSync(path.join(destRoot, entry), { recursive: true, force: true });
    total.removed++;
  }
  for (const dir of dirs) {
    // No cell sizes: nothing is scaled, every file only changes container.
    const stats = await syncCanvasArt(path.join(srcRoot, dir), path.join(destRoot, dir), new Map(), concurrency);
    for (const key of Object.keys(total) as (keyof CanvasArtStats)[]) total[key] += stats[key];
  }
  return total;
}

export const FRONTEND_UI_IMAGE_DIR = path.join(__dirname, '../../../frontend/src/assets/ui_image');
export const FRONTEND_UI_CANVAS_DIR = path.join(__dirname, '../../../frontend/src/assets/ui_canvas');
export const FRONTEND_CONNECTION_SPRITES_DIR = path.join(__dirname, '../../../frontend/src/assets/connection_sprites');
export const FRONTEND_CONNECTION_CANVAS_DIR = path.join(__dirname, '../../../frontend/src/assets/connection_canvas');
export const DATABASE_PATH = path.join(__dirname, '../../../assets/database/database-2024.json');

export async function syncSiteCanvasArt(
  srcDir: string = FRONTEND_UI_IMAGE_DIR,
  destDir: string = FRONTEND_UI_CANVAS_DIR,
  databasePath: string = DATABASE_PATH
): Promise<CanvasArtStats> {
  const cellSizes = cellSizesFromDatabase(JSON.parse(fs.readFileSync(databasePath, 'utf8')));
  const stats = await syncCanvasArt(srcDir, destDir, cellSizes);
  const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
  console.log(
    '--- synced ui_canvas ->',
    path.normalize(destDir),
    `(written ${stats.written}, unchanged ${stats.unchanged}, removed ${stats.removed};`,
    `${stats.scaled} scaled to ${CANVAS_MAX_PX_PER_CELL} px per cell; ${mb(stats.sourceBytes)} MB -> ${mb(stats.bytes)} MB) ---`
  );
  return stats;
}

export async function syncSiteConnectionCanvasArt(
  srcRoot: string = FRONTEND_CONNECTION_SPRITES_DIR,
  destRoot: string = FRONTEND_CONNECTION_CANVAS_DIR
): Promise<CanvasArtStats> {
  const stats = await syncLosslessRenditions(srcRoot, destRoot);
  const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
  console.log(
    '--- synced connection_canvas ->',
    path.normalize(destRoot),
    `(written ${stats.written}, unchanged ${stats.unchanged}, removed ${stats.removed};`,
    `${mb(stats.sourceBytes)} MB -> ${mb(stats.bytes)} MB) ---`
  );
  return stats;
}

if (require.main === module) {
  syncSiteCanvasArt()
    .then(() => syncSiteConnectionCanvasArt())
    .then(() => regenerateAssetVersions())
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}
