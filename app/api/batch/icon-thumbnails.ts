// Menu-sized thumbnails of the flat icons in ui_image/.
//
// The export's flat art is sized for the canvas (hundreds of px per cell, up to
// ~1800 px a side, 75 KB a file on average), but the build menu, the build and
// select side panels, the element picker and the terrain palette show the same
// files in <img> tags at 30-70 px. Opening every build-menu category once pulled
// 400 PNGs and 69 MB. These are the renditions those <img> tags use instead
// (`StringHelpers.iconThumbUrl`): the longest side capped at THUMB_MAX_PX, which
// covers a 64 px slot on a 2x display, as lossy WebP with alpha, a few KB each.
//
// Run by `npm run import:2024` after the ui_image sync, and on its own as
// `npm run icons:thumbs`. Content-aware like the sprite sync: a thumbnail is
// rewritten only when its bytes change and pruned when its source PNG is gone,
// so a re-run on an unchanged icon set leaves git clean.
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { ALL_CATEGORIES_ICON } from '../../../lib/index';
import { regenerateAssetVersions } from './asset-versions';

export const THUMB_MAX_PX = 128;
export const THUMB_EXT = '.webp';

export interface ThumbnailStats {
  written: number;
  unchanged: number;
  removed: number;
}

export async function renderIconThumbnail(imageFile: string): Promise<Buffer> {
  return sharp(imageFile)
    .resize({
      width: THUMB_MAX_PX,
      height: THUMB_MAX_PX,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 85, alphaQuality: 90, effort: 6 })
    .toBuffer();
}

/**
 * Bring `destDir` to exactly one `<name>.webp` per `<name>.png` in `srcDir`
 * (or per `<name><sourceExt>`: the skin renders are WebP already).
 * `concurrency` bounds the number of sharp pipelines in flight.
 */
export async function syncIconThumbnails(
  srcDir: string,
  destDir: string,
  concurrency = 8,
  sourceExt = '.png'
): Promise<ThumbnailStats> {
  fs.mkdirSync(destDir, { recursive: true });
  const stats: ThumbnailStats = { written: 0, unchanged: 0, removed: 0 };
  const thumbName = (file: string) => file.slice(0, -sourceExt.length) + THUMB_EXT;
  const sources = fs
    .readdirSync(srcDir)
    .filter((f) => f.toLowerCase().endsWith(sourceExt))
    .sort();
  const wanted = new Set(sources.map(thumbName));

  for (const entry of fs.readdirSync(destDir)) {
    if (wanted.has(entry)) continue;
    fs.rmSync(path.join(destDir, entry), { recursive: true, force: true });
    stats.removed++;
  }

  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const file = sources[next++];
      const dest = path.join(destDir, thumbName(file));
      const bytes = await renderIconThumbnail(path.join(srcDir, file));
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
 * Bring `destDir` to exactly one `<name>.webp` per name in `names`, each from
 * `srcDir/<name>.png`: for art that shares its folder with files that are not
 * thumbnailed, where the set comes from the database and not from the folder.
 * A name with no PNG is left out and returned in `missing`.
 */
export async function syncNamedThumbnails(
  names: string[],
  srcDir: string,
  destDir: string
): Promise<ThumbnailStats & { missing: string[] }> {
  fs.mkdirSync(destDir, { recursive: true });
  const stats = { written: 0, unchanged: 0, removed: 0, missing: [] as string[] };
  const wanted = [...new Set(names)].sort().filter((name) => {
    if (fs.existsSync(path.join(srcDir, name + '.png'))) return true;
    stats.missing.push(name);
    return false;
  });
  const files = new Set(wanted.map((name) => name + THUMB_EXT));
  for (const entry of fs.readdirSync(destDir)) {
    if (files.has(entry)) continue;
    fs.rmSync(path.join(destDir, entry), { recursive: true, force: true });
    stats.removed++;
  }
  for (const name of wanted) {
    const dest = path.join(destDir, name + THUMB_EXT);
    const bytes = await renderIconThumbnail(path.join(srcDir, name + '.png'));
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
  return stats;
}

// Where the site keeps them. Only the frontend serves thumbnails; the backend's
// own ui_image root feeds the preview renderer, which draws from the full art.
export const FRONTEND_UI_IMAGE_DIR = path.join(__dirname, '../../../frontend/src/assets/ui_image');
export const FRONTEND_UI_THUMB_DIR = path.join(__dirname, '../../../frontend/src/assets/ui_thumb');

export async function syncSiteIconThumbnails(
  srcDir: string = FRONTEND_UI_IMAGE_DIR,
  destDir: string = FRONTEND_UI_THUMB_DIR
): Promise<ThumbnailStats> {
  const stats = await syncIconThumbnails(srcDir, destDir);
  console.log(
    '--- synced ui_thumb ->',
    path.normalize(destDir),
    `(written ${stats.written}, unchanged ${stats.unchanged}, removed ${stats.removed}) ---`
  );
  return stats;
}

// The build menu's tab icons: 16 PNGs of 230-300 px in assets/images/ui/, shown
// at 33 px. The tabs bind these (BuildMenuCategory.categoryThumbUrl).
export const FRONTEND_CATEGORY_ICON_DIR = path.join(__dirname, '../../../frontend/src/assets/images/ui');
export const FRONTEND_CATEGORY_THUMB_DIR = path.join(__dirname, '../../../frontend/src/assets/category_thumb');
export const SITE_DATABASE_PATH = path.join(__dirname, '../../../assets/database/database-2024.json');

/** The tab icons the build menu shows: one a category, and the "All" tab's. */
export function categoryIconNames(databaseJson: { buildMenuCategories?: { categoryIcon?: string }[] }): string[] {
  const names = new Set<string>([ALL_CATEGORIES_ICON]);
  for (const category of databaseJson.buildMenuCategories ?? [])
    if (category.categoryIcon) names.add(category.categoryIcon);
  return [...names].sort();
}

export async function syncSiteCategoryThumbnails(
  databasePath: string = SITE_DATABASE_PATH,
  srcDir: string = FRONTEND_CATEGORY_ICON_DIR,
  destDir: string = FRONTEND_CATEGORY_THUMB_DIR
): Promise<ThumbnailStats & { missing: string[] }> {
  const names = categoryIconNames(JSON.parse(fs.readFileSync(databasePath, 'utf8')));
  const stats = await syncNamedThumbnails(names, srcDir, destDir);
  console.log(
    '--- synced category_thumb ->',
    path.normalize(destDir),
    `(written ${stats.written}, unchanged ${stats.unchanged}, removed ${stats.removed}` +
      (stats.missing.length ? `; NO PNG for ${stats.missing.join(', ')}` : '') +
      ') ---'
  );
  return stats;
}

if (require.main === module) {
  syncSiteIconThumbnails()
    .then(() => syncSiteCategoryThumbnails())
    .then(() => regenerateAssetVersions())
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
