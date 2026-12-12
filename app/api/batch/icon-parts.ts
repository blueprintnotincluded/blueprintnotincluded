// Pieces cut from a flat ui_image icon, for buildings the game draws differently
// when copies of them touch.
//
// In game a fire pole is three symbols: a bare length of pole, a top cap (ball,
// collar and plank) and a rubber foot. `AnimTileable` hides the top cap when
// another pole sits above and the foot when one sits below, so a column reads as
// one pole. The export ships a single composite render per building, caps and
// all, and a column drawn from it is a stack of complete poles.
//
// Where the composite still shows every symbol unobstructed, the pieces can be
// cut back out of it: ICON_PARTS says where. Each piece becomes its own PNG
// under `frontend/src/assets/icon_parts/<prefabId>/<name>.png`, and the database
// entry lists them (`iconParts`) with the cell rectangle each is drawn into and
// the neighbour that hides it. The renderer draws the pieces instead of the
// icon; the build menu keeps the icon.
//
// This only works for art whose always-drawn symbol is visible somewhere on its
// own and is uniform along the joining axis, which a pole is and a ladder is not
// (its top plank covers a third of the rails and rungs). Buildings that need the
// hidden art are waiting on the export to render the capless states.
//
// Run by `npm run import:2024` after the ui_image sync, and on its own as
// `npm run icons:parts`. Content-aware like the other sprite syncs.
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { optimizePng } from './png-optimize';
import { regenerateAssetVersions } from './asset-versions';

export type IconPartSide = 'left' | 'right' | 'up' | 'down';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface IconPartSpec {
  name: string;
  // Pixels of the icon, origin top-left.
  src: Rect;
  // Cells, footprint-relative, origin bottom-left, +y up (the uiImageRect
  // convention). Omitted: where the cut sits in the icon as uiImageRect places
  // it. Given: the piece is stretched into this rectangle.
  rect?: Rect;
  // Hidden while the same building occupies the neighbouring cell on this side.
  hideWhenConnected?: IconPartSide;
}

export interface IconPartsSpec {
  // The icon the cuts were measured on. A different size means the art was
  // re-rendered and the cuts have to be measured again; the import fails.
  icon: { w: number; h: number };
  // Drawn in this order, first at the back.
  parts: IconPartSpec[];
}

export const ICON_PARTS: { [prefabId: string]: IconPartsSpec } = {
  // 214x404 at 200 px per cell, placed at y = -0.04: the cell runs from row 396
  // (bottom) to row 196 (top). Rows 0-185 ball, collar and the pole above the
  // plank; 187-250 plank; 250-265 the plank's shadow on the pole; 266-347 bare
  // pole; 348-401 foot.
  FirePole: {
    icon: { w: 214, h: 404 },
    parts: [
      // The bare pole, stretched over the whole cell and a little into the one
      // above so two bodies never show a seam.
      {
        name: 'body',
        src: { x: 0, y: 270, w: 214, h: 68 },
        rect: { x: -0.025, y: 0, w: 1.07, h: 1.05 },
      },
      { name: 'cap_top', src: { x: 0, y: 0, w: 214, h: 270 }, hideWhenConnected: 'up' },
      { name: 'cap_bottom', src: { x: 0, y: 340, w: 214, h: 64 }, hideWhenConnected: 'down' },
    ],
  },
};

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export interface IconPartRecord {
  name: string;
  rect: Rect;
  hideWhenConnected?: IconPartSide;
}

/**
 * The `iconParts` database entry for a building, or undefined when it has none.
 * `uiImageRect` is the icon's own placement; a cut with no explicit rectangle
 * keeps the place it has in the icon.
 */
export function iconPartsRecord(
  prefabId: string,
  uiImageRect: Rect | undefined
): IconPartRecord[] | undefined {
  const spec = ICON_PARTS[prefabId];
  if (!spec) return undefined;
  return spec.parts.map(part => {
    let rect = part.rect;
    if (!rect) {
      if (!uiImageRect)
        throw new Error(`icon parts: ${prefabId} has no uiImageRect to place "${part.name}" in`);
      const sx = uiImageRect.w / spec.icon.w;
      const sy = uiImageRect.h / spec.icon.h;
      rect = {
        x: round3(uiImageRect.x + part.src.x * sx),
        y: round3(uiImageRect.y + (spec.icon.h - part.src.y - part.src.h) * sy),
        w: round3(part.src.w * sx),
        h: round3(part.src.h * sy),
      };
    }
    return {
      name: part.name,
      rect: { ...rect },
      ...(part.hideWhenConnected ? { hideWhenConnected: part.hideWhenConnected } : {}),
    };
  });
}

/**
 * Every icon in `srcDir` that is missing or is not the size its cuts were
 * measured on, as one message each. Reads only, so a dry run can ask.
 */
export async function iconPartSizeProblems(
  srcDir: string,
  specs: { [prefabId: string]: IconPartsSpec } = ICON_PARTS
): Promise<string[]> {
  const problems: string[] = [];
  for (const prefabId of Object.keys(specs).sort()) {
    const spec = specs[prefabId];
    const iconFile = path.join(srcDir, prefabId + '.png');
    if (!fs.existsSync(iconFile)) {
      problems.push(`${prefabId}.png does not exist`);
      continue;
    }
    const meta = await sharp(iconFile).metadata();
    if (meta.width !== spec.icon.w || meta.height !== spec.icon.h)
      problems.push(
        `${prefabId}.png is ${meta.width}x${meta.height}, but its cuts were measured on ` +
          `${spec.icon.w}x${spec.icon.h}. The art changed: measure ICON_PARTS.${prefabId} again.`
      );
  }
  return problems;
}

export interface IconPartsStats {
  written: number;
  unchanged: number;
  removed: number;
}

/**
 * Bring `destDir` to exactly `<prefabId>/<name>.png` for every cut in `specs`,
 * taken from `<srcDir>/<prefabId>.png`. Throws when an icon is missing or is not
 * the size its cuts were measured on.
 */
export async function syncIconParts(
  srcDir: string,
  destDir: string,
  specs: { [prefabId: string]: IconPartsSpec } = ICON_PARTS
): Promise<IconPartsStats> {
  const problems = await iconPartSizeProblems(srcDir, specs);
  if (problems.length) throw new Error('icon parts: ' + problems.join('; '));

  fs.mkdirSync(destDir, { recursive: true });
  const stats: IconPartsStats = { written: 0, unchanged: 0, removed: 0 };

  for (const entry of fs.readdirSync(destDir)) {
    if (specs[entry]) continue;
    fs.rmSync(path.join(destDir, entry), { recursive: true, force: true });
    stats.removed++;
  }

  for (const prefabId of Object.keys(specs).sort()) {
    const spec = specs[prefabId];
    const iconFile = path.join(srcDir, prefabId + '.png');

    const dir = path.join(destDir, prefabId);
    fs.mkdirSync(dir, { recursive: true });
    const wanted = new Set(spec.parts.map(p => p.name + '.png'));
    for (const entry of fs.readdirSync(dir)) {
      if (wanted.has(entry)) continue;
      fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      stats.removed++;
    }

    for (const part of spec.parts) {
      const cut = await sharp(iconFile)
        .extract({ left: part.src.x, top: part.src.y, width: part.src.w, height: part.src.h })
        .png()
        .toBuffer();
      const bytes = await optimizePng(cut);
      const dest = path.join(dir, part.name + '.png');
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
  }
  return stats;
}

export const FRONTEND_UI_IMAGE_DIR = path.join(__dirname, '../../../frontend/src/assets/ui_image');
export const FRONTEND_ICON_PARTS_DIR = path.join(
  __dirname,
  '../../../frontend/src/assets/icon_parts'
);

export async function syncSiteIconParts(
  srcDir: string = FRONTEND_UI_IMAGE_DIR,
  destDir: string = FRONTEND_ICON_PARTS_DIR
): Promise<IconPartsStats> {
  const stats = await syncIconParts(srcDir, destDir);
  console.log(
    '--- synced icon_parts ->',
    path.normalize(destDir),
    `(written ${stats.written}, unchanged ${stats.unchanged}, removed ${stats.removed}) ---`
  );
  return stats;
}

if (require.main === module) {
  syncSiteIconParts()
    .then(() => regenerateAssetVersions())
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}
