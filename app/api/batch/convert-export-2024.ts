// Import pipeline: OniExtract2024 (13-file export) -> the website's consolidated
// `database-2024.json` + all served sprite assets. This is the single repeatable
// step to run after dropping a fresh export into ./export (see `npm run import:2024`).
//
// What it does, end to end:
//   1. Reads the 13 JSONs from export/database/ and maps them to the website shape.
//   2. Writes the consolidated database-2024.json into BOTH asset roots (backend
//      assets/database/ + frontend/src/assets/database/). The loose JSON is the only
//      committed runtime DB artifact — readable diffs, no opaque zip churn. The
//      frontend regenerates its database-2024.zip from this JSON at build/serve time
//      (frontend prebuild/prestart); the backend reads the JSON directly. This script
//      emits no .zip (both .zip paths are gitignored build derivatives).
//   3. Syncs export/ui_image/ and export/connection_sprites/ into the frontend asset
//      root (frontend/src/assets/), the one root every renderer reads: the editor over
//      HTTP, the server preview from the built frontend. Content-aware: only files whose
//      pixels actually changed are rewritten (losslessly recompressed, png-optimize.ts)
//      and only removed files are pruned, so unchanged icons keep their mtime (no churn).
//   3b. Copies export/category_icons/<categoryIcon>.png (OniExtract2024 #27) — the
//      build-menu tab icons — into frontend/src/assets/images/ui/, beside the site's own
//      art, so only the named files are written and nothing there is pruned.
//   4. Flattens export/database/po_string.json into the frontend's English game-string
//      map (frontend/src/assets/strings/strings.json) — the display names the website
//      resolves element/building/category ids against. Without this, freshly added
//      elements render their raw `<link=...>` markup in the build menu.
//   5. Prints a validation report (missing icons, incomplete connection dirs, etc.).
//
// Rationale (see convert-export-2024.md beside this file): rather than rewrite the three
// loaders to ingest 13 files, the heavy mapping lives here in one auditable script. The
// 2024 export drops the multi-sprite atlas model in favour of a single flat pre-rendered
// PNG per building (`export/ui_image/<prefabKey>.png`), so this converter collapses each
// building to one flat icon, plus 16 per-connection-state sprites for connectables.
//
// Usage:
//   ts-node app/api/batch/convert-export-2024.ts [options]
//     --export-dir <dir>   root of the 2024 export (default: ./export)
//     --out <file>         output path (default: ./assets/database/database-2024.json)
//     --dry-run            run validation + report counts, write/copy nothing
//     --strings-only       regenerate only frontend strings.json; skip the DB rebuild
//                          and the ui_image/connection_sprites sync (leaves them untouched)

import * as fs from 'fs';
import { execFileSync } from 'child_process';
import * as path from 'path';
import { PNG } from 'pngjs';
import {
  BBuildingFile2024,
  BElementsFile2024,
  BUiSpriteInfoFile2024,
  BBuildingDef2024,
  BBuildingSubcategoryPair2024,
  BPoStringFile2024,
  BGeyserFile2024,
  BEntitiesFile2024,
  BItemsFile2024,
  BBuildingFacadesFile2024,
  BArtableStagesFile2024,
  BGameItem,
  BBuildingSkin,
  ROCKET_ATTACH_TAG,
  CREATABLE_SETTINGS,
  FILTERABLE_BUILDINGS,
  THRESHOLD_SENSORS,
  TREE_FILTERABLE_BUILDINGS,
  packBuildingSkins,
  packDatabase,
  packGameItems,
  unpackDatabase,
} from '../../../lib';
import { Overlay } from '../../../lib/src/enums/overlay';
import { PermittedRotations } from '../../../lib/src/enums/permitted-rotations';
import { ElementState } from '../../../lib/src/enums/element-state';
import { regenerateAssetVersions } from './asset-versions';
import { syncSiteCategoryThumbnails, syncSiteIconThumbnails } from './icon-thumbnails';
import { syncSiteCanvasArt, syncSiteConnectionCanvasArt } from './canvas-art';
import { syncSiteSkinImages } from './skin-images';
import { iconPartSizeProblems, iconPartsRecord, syncSiteIconParts } from './icon-parts';
import { optimizePng } from './png-optimize';
import { STORED_UNIT_DISPLAY } from '../../../lib/src/blueprint/building-settings/threshold-sensors';
import {
  ROOM_BOUNDARY_DOORS,
  ROOM_TAGS_USED,
} from '../../../lib/src/blueprint/rooms/room-definitions';

// ---------------------------------------------------------------------------
// viewMode (game-native overlay name) -> Overlay enum.
// U59 emits `viewMode` as the overlay's name string (e.g. "Power", "GasConduit")
// or null when the building has no special overlay — NOT the old Klei HashedString
// hex. Map each name to the website's Overlay enum; null/"" -> Base.
// ---------------------------------------------------------------------------
const VIEW_MODE_TO_OVERLAY: { [name: string]: Overlay } = {
  Power: Overlay.Power,
  LiquidConduit: Overlay.Liquid,
  GasConduit: Overlay.Gas,
  Logic: Overlay.Automation,
  Oxygen: Overlay.Oxygen,
  SolidConveyor: Overlay.Conveyor,
  Decor: Overlay.Decor,
  Light: Overlay.Light,
  Temperature: Overlay.Temperature,
  Rooms: Overlay.Room,
  // The editor has a Radbolts overlay (Overlay.Radiation), but it draws only ports and
  // keeps every building at Base, so a building tagged with it would change nothing; kept
  // Unknown so the stored viewMode numbers do not move.
  Radiation: Overlay.Unknown,
  Disease: Overlay.Unknown, // mapping exists game-side; unseen in this build
  Crop: Overlay.Unknown, // ditto
};

// Flat-icon placement rectangle, in cells, footprint-relative (origin bottom-left, +y up).
interface UiImageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// A rect and its PNG must describe the same image: the contract is that the PNG maps
// *linearly* onto the rect, so w:h has to equal the PNG's pixel aspect. This is the check
// that would have caught the export bug where a second pass overwrote 302 buildings' renders
// with atlas icons and left the rects measured against images no longer on disk — the icons
// then drew at the wrong size and offset on the live site for as long as that shipped.
// 2% tolerance absorbs the exporter's own rounding to 3 decimal places.
const UI_IMAGE_RECT_ASPECT_TOLERANCE = 0.02;

function rectAspectMismatch(
  rect: UiImageRect,
  png: { x: number; y: number } | null
): number | null {
  if (png == null || png.x <= 0 || png.y <= 0 || rect.w <= 0 || rect.h <= 0) return null;
  const pngAspect = png.x / png.y;
  return Math.abs(rect.w / rect.h - pngAspect) / pngAspect;
}

// ---------------------------------------------------------------------------
// Pinned flat icons: buildings whose `ui_image` PNG and `uiImageRect` the site keeps
// in place of the export's. A manual override in the same family as
// BACK_COLOR_BY_PREFAB below (and, before the 2024 pipeline,
// assets/manual-buildMenuRename.json): the export is wrong for this prefab
// in a way the importer cannot derive its way out of, so the correction is recorded
// here rather than hand-reverted after each import.
//
// The pinned PNG is committed at assets/manual/ui_image/<prefabId>.png and is what
// lands in both served asset roots; `rect` is the placement that belongs to it. A pin
// replaces the image and the rect together because a rect is a claim about one
// specific image (see the aspect invariant below) -- pinning either alone would draw
// the icon at the wrong size and offset.
//
// `exportSize` is the size of the export PNG the pin was judged against. It makes the
// pin self-auditing: when the export ships different art for the prefab, the import
// reports it and exits non-zero, so someone looks at the new render and either drops
// the pin (upstream fixed it) or records the new size (still wrong). A pin never
// silently outlives the defect it was written for.
//
// Empty since the 2026-10-18 export, which sizes icons from the anim's own frames and so
// gets FairGasWallPump right (its pin, against the Wall Pumps mod's stray swoosh, is gone).
// Keep a pin only for a limit the export itself lists, and name that limit beside it. Two
// are known and unpinned because the site has never had better art for them:
// SpecialCargoBayCluster renders only its window strip (art-only, partial art), and the
// three Staterpillar buildings render a bare egg. Both need a pose override on the export
// side; pin them here if a correct render turns up first.
// ---------------------------------------------------------------------------
interface PinnedIcon {
  rect: UiImageRect;
  exportSize: { x: number; y: number };
}
export const PINNED_ICONS: { [prefabId: string]: PinnedIcon } = {};

// ---------------------------------------------------------------------------
// Retained mods: mods the site keeps from the previous import while the mod itself lags
// a game update. The exporter can only list a mod the game loaded, and a game update
// disables every mod that has not caught up with it -- so the export taken right after
// an update simply has no buildings from those mods. Importing it as it stands would
// turn each of their buildings in a stored blueprint into an unknown building.
//
// For a mod listed here and absent from the export, the converter carries forward what
// the previous import wrote for it (the `database-2024.json` it is about to replace):
// the mod's entry, its building records, their icon sprites and build-menu items, and
// keeps their PNGs in ui_image/ from being pruned. The records are a snapshot of the
// game version the mod last loaded in; nothing in them is re-derived.
//
// Self-auditing like PINNED_ICONS: when the export ships the mod's buildings again, the
// import reports it and exits non-zero, so the entry is dropped and the fresh export's
// records take over. A carried mod that the previous database does not have, or whose
// build-menu category or icon has gone, fails the import too.
//
// Added for the U60 (2026-11-22) export, which came before these three mods updated.
// ---------------------------------------------------------------------------
export const RETAINED_MODS: { [modId: string]: string } = {
  '2094698134': 'Airlock Door',
  '1887986467': 'Smart Pumps',
  '3113986230': 'Wall Pumps',
};

export interface RetainedModsResult {
  buildings: any[];
  uiSprites: any[];
  buildMenuItems: BuildMenuItemRecord[];
  mods: { id: string; title: string; buildings: string[] }[];
  /** Icon file names (`<prefabId>.png`) the ui_image sync must not prune. */
  keepIcons: Set<string>;
  /** Mod ids carried forward, for the report. */
  carried: string[];
  problems: string[];
}

// Merge the previous import's records for each retained mod into this import's.
// `current` is what this export produced; `previous` is the database it replaces (null
// when there is none). Pure: the caller checks the icon files and writes the result.
export function carryRetainedMods(
  retained: { [modId: string]: string },
  current: {
    buildings: any[];
    uiSprites: any[];
    buildMenuItems: BuildMenuItemRecord[];
    buildMenuCategories: { category: number }[];
    mods: { id: string; title: string; buildings: string[] }[];
  },
  previous: {
    buildings?: any[];
    uiSprites?: any[];
    buildMenuItems?: BuildMenuItemRecord[];
    mods?: { id: string; title: string; buildings: string[] }[];
  } | null
): RetainedModsResult {
  const buildings = [...current.buildings];
  const uiSprites = [...current.uiSprites];
  const buildMenuItems = [...current.buildMenuItems];
  const mods = [...current.mods];
  const keepIcons = new Set<string>();
  const carried: string[] = [];
  const problems: string[] = [];

  const currentPrefabs = new Set(current.buildings.map((b) => b.prefabId));
  const categoryIds = new Set(current.buildMenuCategories.map((c) => c.category));

  for (const [modId, title] of Object.entries(retained)) {
    if (current.mods.some((m) => m.id === modId)) {
      problems.push(`${title} (${modId}) is in this export again: drop it from RETAINED_MODS`);
      continue;
    }
    const prevMod = previous?.mods?.find((m) => m.id === modId);
    if (!prevMod) {
      problems.push(`${title} (${modId}) is not in the previous database either: nothing to carry`);
      continue;
    }
    const prefabs = new Set(prevMod.buildings);
    const prevBuildings = (previous?.buildings ?? []).filter((b) => prefabs.has(b.prefabId));
    const clashes = prevBuildings.filter((b) => currentPrefabs.has(b.prefabId));
    if (clashes.length) {
      problems.push(
        `${title} (${modId}): ${clashes.map((b) => b.prefabId).join(', ')} now come from another source`
      );
      continue;
    }
    const prevItems = (previous?.buildMenuItems ?? []).filter((i) => prefabs.has(i.buildingId));
    const orphanItems = prevItems.filter((i) => !categoryIds.has(i.category));
    if (orphanItems.length) {
      problems.push(
        `${title} (${modId}): build-menu category gone for ${orphanItems.map((i) => i.buildingId).join(', ')}`
      );
      continue;
    }

    const prevSprites = (previous?.uiSprites ?? []).filter((s) => prefabs.has(s.name));
    buildings.push(...prevBuildings);
    uiSprites.push(...prevSprites);
    for (const item of prevItems) {
      // After the last entry of the same subcategory, else the end of its category, so a
      // carried building sits where it did rather than at the bottom of the menu.
      let at = -1;
      for (let i = buildMenuItems.length - 1; i >= 0 && at < 0; i--)
        if (buildMenuItems[i].category === item.category && buildMenuItems[i].subcategory === item.subcategory)
          at = i;
      for (let i = buildMenuItems.length - 1; i >= 0 && at < 0; i--)
        if (buildMenuItems[i].category === item.category) at = i;
      buildMenuItems.splice(at < 0 ? buildMenuItems.length : at + 1, 0, item);
    }
    mods.push(prevMod);
    for (const sprite of prevSprites) keepIcons.add(sprite.textureName + '.png');
    carried.push(modId);
  }

  mods.sort((a, b) => a.title.localeCompare(b.title));
  return { buildings, uiSprites, buildMenuItems, mods, keepIcons, carried, problems };
}

function overlayFromViewMode(viewMode: string | null, unknown: Set<string>): Overlay {
  if (viewMode == null || viewMode === '') return Overlay.Base; // no special overlay
  const mapped = VIEW_MODE_TO_OVERLAY[viewMode];
  if (mapped === undefined) {
    unknown.add(viewMode);
    return Overlay.Base;
  }
  return mapped;
}

// ---------------------------------------------------------------------------
// Flat-icon PNG dimensions (read the IHDR chunk; no image decode needed).
// ---------------------------------------------------------------------------
// A plant's icon rect, derived rather than measured. The exporter measures rects
// only for buildings and geysers — the things it renders at ~200 px/cell. Plant
// icons are the game's menu icons instead (about 128 px on the long side, no
// fixed scale), so there is nothing to measure them against: the icon is fitted
// inside the footprint, aspect preserved, centred horizontally and standing on
// the bottom row, which is where a plant's art sits over its cells. Same units
// and semantics as a measured rect, so the renderers do not know the difference.
export function plantIconRect(
  width: number,
  height: number,
  png: { x: number; y: number }
): UiImageRect {
  const scale = Math.min(width / png.x, height / png.y);
  const w = round3(png.x * scale);
  const h = round3(png.y * scale);
  return { x: round3((width - w) / 2), y: 0, w, h };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function readPngSize(file: string): { x: number; y: number } | null {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(24);
    const read = fs.readSync(fd, buf, 0, 24, 0);
    if (read < 24) return null;
    // PNG signature
    if (buf.readUInt32BE(0) !== 0x89504e47) return null;
    return { x: buf.readUInt32BE(16), y: buf.readUInt32BE(20) };
  } finally {
    fs.closeSync(fd);
  }
}

interface ConvertOptions {
  exportDir: string;
  out: string;
  dryRun: boolean;
  stringsOnly: boolean;
}

function parseArgs(argv: string[]): ConvertOptions {
  const opts: ConvertOptions = {
    exportDir: 'export',
    out: 'assets/database/database-2024.json',
    dryRun: false,
    stringsOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--strings-only') opts.stringsOnly = true;
    else if (a === '--export-dir') opts.exportDir = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
  }
  return opts;
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

// True when dest is missing or its bytes differ from src. Size check first (cheap),
// then a full byte compare. The export encoder is deterministic, so identical pixels
// yield identical bytes — letting us skip the rewrite and preserve dest's mtime.
function filesDiffer(src: string, dest: string): boolean {
  let destSize: number;
  try {
    destSize = fs.statSync(dest).size;
  } catch {
    return true; // missing
  }
  if (fs.statSync(src).size !== destSize) return true;
  return !fs.readFileSync(src).equals(fs.readFileSync(dest));
}

// The 2024 export is NOT byte-deterministic across game updates: Klei re-rasterizes untouched
// vector art on every build, so a pure byte compare churns hundreds of visually-identical
// sprites on re-import. The noise is always sub-pixel edge jitter — re-rasterization sprays a
// ~1px anti-aliasing halo along every icon edge. On densely-textured sprites (e.g. the
// diamond-mesh doors, or the gas-element blobs) that halo can be thousands of pixels, so a raw
// per-pixel count cannot tell jitter from a real redraw. What CAN: a small Gaussian blur.
// Blurring both images by ~1px averages out the ±1px edge jitter (it collapses to zero) while
// a genuine fill/shape/colour change survives. So the guard premultiplies alpha (matching what
// renders over the dark UI), blurs PNG_BLUR_PASSES times, and counts pixels still differing by
// more than PNG_BLUR_DELTA. Verified across a full game-update import: every re-encode-only
// sprite (all gas overlays + all automation port indicators) collapses to 0 changed pixels,
// while the smallest genuine redraw stays > 2000 — so PNG_MAX_INCIDENTAL_PIXELS sits in an
// enormous gap. Dimension changes and decode failures always count as changed.
const PNG_BLUR_PASSES = 2; // 5-tap Gaussian composed twice ~= sigma 1.2
const PNG_BLUR_DELTA = 12; // per-channel (0-255) on blurred, alpha-premultiplied RGB
// The same on the blurred alpha plane, which is there for what the colour planes
// cannot see: dark art, where a coverage change scales to almost nothing once
// premultiplied (black not at all). It is wider than the colour delta because
// soft shadows re-rasterize at a slightly different opacity over a whole area:
// the Oil Well's differs by up to 20 across 4,241 pixels between two exports of
// the same art, and must stay "preserved". A real change of coverage (an area
// appearing or going) is a step of 100 or more.
const PNG_BLUR_ALPHA_DELTA = 32;
const PNG_MAX_INCIDENTAL_PIXELS = 64;

// Decode a PNG to raw, straight-alpha RGBA. pngjs rather than canvas: node-canvas's native
// memory was never handed back, so the ~3,700 decodes of a full import grew the process by
// ~9 bytes per decoded pixel to ~3 GB while its JS heap stayed under 100 MB. Same pixels,
// same import result; ~0.5 GB peak.
function decodePng(file: string): { w: number; h: number; data: Uint8ClampedArray } {
  const png = PNG.sync.read(fs.readFileSync(file));
  return {
    w: png.width,
    h: png.height,
    data: new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength),
  };
}

// One pass of a separable 5-tap Gaussian ([1 4 6 4 1]/16, sigma ~0.85), edge-clamped.
function blurPlane(src: Float32Array, w: number, h: number): Float32Array {
  const k0 = 6 / 16;
  const k1 = 4 / 16;
  const k2 = 1 / 16;
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      tmp[r + x] =
        k2 * src[r + Math.max(0, x - 2)] +
        k1 * src[r + Math.max(0, x - 1)] +
        k0 * src[r + x] +
        k1 * src[r + Math.min(w - 1, x + 1)] +
        k2 * src[r + Math.min(w - 1, x + 2)];
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    const m2 = Math.max(0, y - 2) * w;
    const m1 = Math.max(0, y - 1) * w;
    const p1 = Math.min(h - 1, y + 1) * w;
    const p2 = Math.min(h - 1, y + 2) * w;
    for (let x = 0; x < w; x++) {
      out[r + x] =
        k2 * tmp[m2 + x] +
        k1 * tmp[m1 + x] +
        k0 * tmp[r + x] +
        k1 * tmp[p1 + x] +
        k2 * tmp[p2 + x];
    }
  }
  return out;
}

// The three alpha-premultiplied RGB planes of an image and its alpha plane, each
// blurred PNG_BLUR_PASSES times.
function blurredPremultPlanes(img: {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}): [Float32Array, Float32Array, Float32Array, Float32Array] {
  const n = img.w * img.h;
  const r = new Float32Array(n);
  const g = new Float32Array(n);
  const b = new Float32Array(n);
  const coverage = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const alpha = img.data[i + 3] / 255;
    r[p] = img.data[i] * alpha;
    g[p] = img.data[i + 1] * alpha;
    b[p] = img.data[i + 2] * alpha;
    coverage[p] = img.data[i + 3];
  }
  const planes: [Float32Array, Float32Array, Float32Array, Float32Array] = [r, g, b, coverage];
  for (let c = 0; c < planes.length; c++)
    for (let pass = 0; pass < PNG_BLUR_PASSES; pass++)
      planes[c] = blurPlane(planes[c], img.w, img.h);
  return planes;
}

// True when two PNGs are visually identical: same dimensions and, after alpha-premultiplying
// and blurring both, at most PNG_MAX_INCIDENTAL_PIXELS pixels still differ by more than
// PNG_BLUR_DELTA on any channel. The blur absorbs sub-pixel edge jitter; genuine art changes
// survive it. Any decode failure or dimension change returns false (treat as changed, so we
// never silently drop a real update).
function pngVisuallyEqual(src: string, dest: string): boolean {
  let a: DecodedImage;
  let b: DecodedImage;
  try {
    a = decodePng(src);
    b = decodePng(dest);
  } catch {
    return false;
  }
  return pixelsVisuallyEqual(a, b);
}

export interface DecodedImage {
  w: number;
  h: number;
  // RGBA, 8 bits a channel, not premultiplied.
  data: Uint8ClampedArray;
}

// The comparison itself, on decoded pixels, for callers that hold an image in
// another container (the skin renders are WebP: skin-images.ts).
export function pixelsVisuallyEqual(a: DecodedImage, b: DecodedImage): boolean {
  if (!a.w || !a.h || a.w !== b.w || a.h !== b.h) return false;
  // The committed file is the export's PNG recompressed (optimizePng), so after a
  // re-import of the same art the bytes always differ while the pixels never do.
  // Settle that case before paying for the blur.
  const aBytes = Buffer.from(a.data.buffer, a.data.byteOffset, a.data.byteLength);
  const bBytes = Buffer.from(b.data.buffer, b.data.byteOffset, b.data.byteLength);
  if (aBytes.equals(bBytes)) return true;
  // Coverage is compared beside the premultiplied colour: black is zero on
  // every colour plane whether it is drawn or not, so a black area that turned
  // from transparent to opaque shows in the alpha plane alone.
  const [ar, ag, ab, aa] = blurredPremultPlanes(a);
  const [br, bg, bb, ba] = blurredPremultPlanes(b);
  let changed = 0;
  for (let p = 0; p < ar.length; p++) {
    const d = Math.max(
      Math.abs(ar[p] - br[p]),
      Math.abs(ag[p] - bg[p]),
      Math.abs(ab[p] - bb[p])
    );
    const differs = d > PNG_BLUR_DELTA || Math.abs(aa[p] - ba[p]) > PNG_BLUR_ALPHA_DELTA;
    if (differs && ++changed > PNG_MAX_INCIDENTAL_PIXELS) return false;
  }
  return true;
}

type SpriteVerdict = 'identical' | 'preserved' | 'changed';

// Decide whether a synced sprite should be rewritten. Byte-identical files are 'identical'
// (skip, keep mtime). PNGs whose bytes changed but whose pixels are visually identical are
// 'preserved' (keep the committed file, so re-import doesn't churn on export re-encode
// jitter, and the committed file stays the recompressed one). Everything else is
// 'changed' and gets written, PNGs recompressed on the way.
function classifySprite(src: string, dest: string): SpriteVerdict {
  if (!filesDiffer(src, dest)) return 'identical';
  if (dest.toLowerCase().endsWith('.png') && pngVisuallyEqual(src, dest)) return 'preserved';
  return 'changed';
}

interface MirrorStats {
  copied: number;
  skipped: number;
  preserved: number;
  removed: number;
  kept?: number;
}

// A PNG sharp cannot decode is copied as-is rather than failing the import: the
// file still renders (canvas decoded it for the perceptual compare, or it is new),
// and the report names it so the export can be looked at.
async function optimizeOrKeep(bytes: Buffer, srcPath: string): Promise<Buffer> {
  try {
    return await optimizePng(bytes);
  } catch (err) {
    console.log(`--- kept ${path.basename(srcPath)} unoptimised: ${(err as Error).message} ---`);
    return bytes;
  }
}

// Mirror src -> dest content-aware (fs.cpSync is unavailable in the backend's
// @types/node): write a file only when missing or its pixels differ, and delete
// anything in dest no longer present in src. Unchanged files keep their mtime, so
// re-imports don't churn the asset tree and mtime stays a reliable "changed" signal.
// A PNG is written losslessly recompressed (optimizePng): the export's encoding is
// about a fifth larger than the same pixels need.
//
// `overrides` maps a top-level file name to the file to mirror in its place (pinned
// icons, see PINNED_ICONS). `keep` names top-level dest files to leave in place although
// the source lacks them (the icons of RETAINED_MODS). Neither is passed down:
// sub-directories mirror as-is.
async function mirrorDir(
  src: string,
  dest: string,
  stats: MirrorStats,
  overrides?: Map<string, string>,
  keep?: Set<string>
): Promise<void> {
  fs.mkdirSync(dest, { recursive: true });
  const srcEntries = fs.readdirSync(src, { withFileTypes: true });
  const srcNames = new Set(srcEntries.map((e) => e.name));

  // Prune dest entries the source no longer has.
  for (const entry of fs.readdirSync(dest, { withFileTypes: true })) {
    if (srcNames.has(entry.name)) continue;
    if (keep?.has(entry.name) && entry.isFile()) {
      stats.kept = (stats.kept ?? 0) + 1;
      continue;
    }
    fs.rmSync(path.join(dest, entry.name), { recursive: true, force: true });
    stats.removed++;
  }

  for (const entry of srcEntries) {
    const srcPath = overrides?.get(entry.name) ?? path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      // Clear a same-named file before descending (type changed src->dest).
      if (fs.existsSync(destPath) && !fs.statSync(destPath).isDirectory())
        fs.rmSync(destPath, { force: true });
      await mirrorDir(srcPath, destPath, stats);
    } else {
      // Clear a same-named dir before writing a file (type changed src->dest).
      if (fs.existsSync(destPath) && fs.statSync(destPath).isDirectory())
        fs.rmSync(destPath, { recursive: true, force: true });
      switch (classifySprite(srcPath, destPath)) {
        case 'changed': {
          const bytes = fs.readFileSync(srcPath);
          const isPng = entry.name.toLowerCase().endsWith('.png');
          fs.writeFileSync(destPath, isPng ? await optimizeOrKeep(bytes, srcPath) : bytes);
          stats.copied++;
          break;
        }
        case 'preserved':
          stats.preserved++;
          break;
        default:
          stats.skipped++;
      }
    }
  }
}

// Mirror an export sub-folder into the served asset root. No-op if src is absent.
async function syncAssetDir(
  src: string,
  target: string,
  label: string,
  overrides?: Map<string, string>,
  keep?: Set<string>
): Promise<void> {
  if (!fs.existsSync(src)) {
    console.log('--- skipped', label, '(not in export) ---');
    return;
  }
  const stats: MirrorStats = { copied: 0, skipped: 0, preserved: 0, removed: 0 };
  await mirrorDir(src, target, stats, overrides, keep);
  console.log(
    '--- synced',
    label,
    '->',
    path.normalize(target),
    `(updated ${stats.copied}, unchanged ${stats.skipped}, ` +
      `preserved ${stats.preserved} re-encoded, removed ${stats.removed}` +
      (stats.kept ? `, kept ${stats.kept} retained` : '') +
      ') ---'
  );
}

// Write bytes only when the target is missing or its content changed, so an
// unchanged JSON keeps its mtime. Returns true if it actually wrote.
function writeFileIfChanged(file: string, bytes: Buffer): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (fs.readFileSync(file).equals(bytes)) return false;
  } catch {
    /* missing -> write */
  }
  fs.writeFileSync(file, bytes);
  return true;
}

// ---------------------------------------------------------------------------
// Connection sprites: connection_sprites/<prefabId>/{0..15}.png. A building is
// "connectable" iff its dir exists (the 2024 export omits tileableLeftRight/
// tileableTopBottom — dir presence is the signal). Returns the set of prefabIds
// plus any dirs missing one of the 16 bitmask PNGs.
const CONNECTION_SPRITE_COUNT = 16;
function readConnectablePrefabs(connectionDir: string): {
  prefabs: Set<string>;
  incomplete: { prefab: string; missing: number[] }[];
} {
  const prefabs = new Set<string>();
  const incomplete: { prefab: string; missing: number[] }[] = [];
  if (!fs.existsSync(connectionDir)) return { prefabs, incomplete };

  for (const prefab of fs.readdirSync(connectionDir)) {
    const dir = path.join(connectionDir, prefab);
    if (!fs.statSync(dir).isDirectory()) continue;
    prefabs.add(prefab);
    const missing: number[] = [];
    for (let bitmask = 0; bitmask < CONNECTION_SPRITE_COUNT; bitmask++)
      if (!fs.existsSync(path.join(dir, bitmask + '.png'))) missing.push(bitmask);
    if (missing.length) incomplete.push({ prefab, missing });
  }
  return { prefabs, incomplete };
}

// Connection-sprite cell geometry: export-root connection_sprite_cells.json, one entry per
// connection_sprites/<prefabId>/ dir, shared by all 16 of its PNGs. Pixels, top-left
// origin, +y down: `canvas` is the PNG size, `cell` the building's one cell on it.
// Everything outside `cell` is overhang into the neighbours, in every state.
export interface ConnectionSpriteCells {
  canvas: { w: number; h: number };
  cell: { x: number; y: number; w: number; h: number };
}

// How far a cell's centre may sit from its canvas's centre, in cells, before the import
// fails. The renderer anchors connection sprites on the canvas centre, so an off-centre
// cell would draw every segment shifted by that much. 0.005 cells is half a pixel at the
// utilities' 100 px per cell.
const CONNECTION_CELL_CENTRE_TOLERANCE = 0.005;

// Canvas-to-cell scale for a connectable's sprites, from its declared cell: the factor the
// renderer must apply (with a centre anchor) so the cell maps to one tile and neighbours join
// flush. Tiles are 1.5, wires ~1.06, pipes 1.08, the transit tube 2.4 (its all-connected
// state's corner fillets overhang, which is why measuring 15.png read it as ~1.0). Returns
// a problem instead when the entry cannot be drawn from as-is: malformed, a cell reaching
// past its canvas, off-centre, or a canvas that is not the size of every one of the PNGs it
// describes. `pngSizes` holds those PNGs' sizes, state by state (null when unreadable).
export function connectionScaleFromCells(
  entry: ConnectionSpriteCells,
  pngSizes: ({ x: number; y: number } | null)[]
): { scale: { x: number; y: number } } | { problem: string } {
  const { canvas, cell } = entry ?? ({} as ConnectionSpriteCells);
  const finite = (...v: unknown[]) => v.every((n) => typeof n === 'number' && Number.isFinite(n));
  if (
    !canvas ||
    !cell ||
    !finite(canvas.w, canvas.h, cell.x, cell.y, cell.w, cell.h) ||
    canvas.w <= 0 ||
    canvas.h <= 0 ||
    cell.w <= 0 ||
    cell.h <= 0
  )
    return { problem: `malformed ${JSON.stringify(entry)}` };
  // A cell larger than its canvas could still be centred, and would draw the sprite smaller
  // than one tile. The epsilon only absorbs float rounding in the declared real numbers.
  const EPS = 1e-6;
  if (
    cell.x < -EPS ||
    cell.y < -EPS ||
    cell.x + cell.w > canvas.w + EPS ||
    cell.y + cell.h > canvas.h + EPS
  )
    return {
      problem: `cell ${JSON.stringify(cell)} reaches past its ${canvas.w}x${canvas.h} canvas`,
    };
  const unreadable = pngSizes.flatMap((size, state) => (size == null ? [`${state}.png`] : []));
  if (unreadable.length) return { problem: `unreadable PNG size: ${unreadable.join(', ')}` };
  const mismatched = pngSizes.flatMap((size, state) =>
    size!.x !== canvas.w || size!.y !== canvas.h ? [`${state}.png is ${size!.x}x${size!.y}`] : []
  );
  if (mismatched.length)
    return { problem: `canvas ${canvas.w}x${canvas.h} but ${mismatched.join(', ')}` };
  const offX = (canvas.w / 2 - (cell.x + cell.w / 2)) / cell.w;
  const offY = (canvas.h / 2 - (cell.y + cell.h / 2)) / cell.h;
  if (
    Math.abs(offX) > CONNECTION_CELL_CENTRE_TOLERANCE ||
    Math.abs(offY) > CONNECTION_CELL_CENTRE_TOLERANCE
  )
    return { problem: `cell off-centre by (${offX.toFixed(3)}, ${offY.toFixed(3)}) cells` };
  return { scale: { x: canvas.w / cell.w, y: canvas.h / cell.h } };
}

// Fallback for an export without connection_sprite_cells.json, or a connectable it has no
// entry for: measure canvas / the alpha bounding box of the all-connected state (15).
// Right only while 15.png is exactly one cell, which the transit tube's fillets break (it
// measures ~1.0 for a true 2.4). Remove once every export imported carries the sidecar.
// (RocketEnvelopeWindowTile read 1.0 until the 2026-10-11b export: its June sprites were
// drawn edge to edge because the exporter had destroyed the texture it shared with
// GlassTile.)
function measureConnectionScale(
  connectionDir: string,
  prefab: string
): { x: number; y: number } {
  const file = path.join(connectionDir, prefab, '15.png');
  if (!fs.existsSync(file)) return { x: 1, y: 1 };
  const { w: W, h: H, data } = decodePng(file);
  if (!W || !H) return { x: 1, y: 1 };
  let minX = W;
  let minY = H;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (data[(y * W + x) * 4 + 3] > 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
  if (maxX < 0) return { x: 1, y: 1 };
  return { x: W / (maxX - minX + 1), y: H / (maxY - minY + 1) };
}

// English game strings: flatten po_string.json into the flat lookup the website's
// GameStringService consumes. The export groups strings by top-level category
// (ELEMENTS, BUILDINGS, UI, ...) and keys them by their full dotted id
// (e.g. "ELEMENTS.MOLTENZINC.NAME"); the website queries them under a "STRINGS."
// prefix (e.g. "STRINGS.ELEMENTS.MOLTENZINC.NAME"), so prepend it here. Values keep
// their Klei rich-text markup (<link=...> etc.) — the service strips it at load time.
// Object-valued entries are the category dicts; the BExport2024Meta scalars
// (buildVersion, dlcs, ...) sit at the same level and are skipped.
function buildEnglishStrings(poStringFile: string): Record<string, string> {
  const raw = readJson<BPoStringFile2024>(poStringFile);
  const strings: Record<string, string> = {};
  for (const section of Object.values(raw)) {
    if (section === null || typeof section !== 'object' || Array.isArray(section)) continue;
    for (const [key, value] of Object.entries(section))
      if (typeof value === 'string') strings['STRINGS.' + key] = value;
  }
  return strings;
}

// Write the English game strings -> frontend only (strings are not used server-side).
// Pretty-print so git shows real string diffs. `outBase` is the --out database path; the
// strings dir is resolved relative to it (../../frontend/src/assets/strings).
function writeEnglishStrings(strings: Record<string, string>, outBase: string): void {
  const stringsBytes = Buffer.from(JSON.stringify(strings, null, 2) + '\n');
  const stringsTarget = path.join(
    path.dirname(outBase),
    '../../frontend/src/assets/strings/strings.json'
  );
  const changed = writeFileIfChanged(stringsTarget, stringsBytes);
  console.log('---', changed ? 'wrote' : 'unchanged', path.normalize(stringsTarget), '---');
}

// The zip the editor fetches (frontend/scripts/build-database-zip.js): the
// database JSON and the editor's game strings, under a name made from both.
function regenerateDatabaseZip(): void {
  execFileSync(process.execPath, [path.join(__dirname, '../../../frontend/scripts/build-database-zip.js')], {
    stdio: 'inherit',
  });
}

// Build-menu tab icons. OniExtract2024 #27 writes one PNG per buildMenuCategories entry
// to export/category_icons/<categoryIcon>.png (its own folder: every file in ui_image/ is
// checked against uiSpriteInfo.json). The site resolves a tab's icon as
// assets/images/ui/<categoryIcon>.png (BuildMenuCategory, StringHelpers.createUrl), a
// folder that also holds the site's own art, so only the declared names are written and
// nothing is pruned. A categoryIcon that is not a bare file name never reaches a file
// operation; it is reported like a missing PNG.
export function categoryIconProblems(categoryIcons: unknown[], categoryIconDir: string): string[] {
  return categoryIcons
    .filter(
      (name) =>
        typeof name !== 'string' ||
        name.length === 0 ||
        name !== path.basename(name) ||
        name !== path.win32.basename(name) ||
        name === '.' ||
        name === '..' ||
        !fs.existsSync(path.join(categoryIconDir, name + '.png'))
    )
    .map(String);
}

// Copy each category icon that is not already there with the same pixels (classifySprite:
// a re-encode of unchanged art keeps the committed file and its mtime), losslessly
// recompressed. Call with the names categoryIconProblems did not report.
export async function syncCategoryIcons(
  categoryIcons: string[],
  categoryIconDir: string,
  destDir: string
): Promise<{ copied: string[]; unchanged: number }> {
  fs.mkdirSync(destDir, { recursive: true });
  const copied: string[] = [];
  let unchanged = 0;
  for (const name of categoryIcons) {
    const src = path.join(categoryIconDir, name + '.png');
    const dest = path.join(destDir, name + '.png');
    if (classifySprite(src, dest) !== 'changed') {
      unchanged++;
      continue;
    }
    fs.writeFileSync(dest, await optimizeOrKeep(fs.readFileSync(src), src));
    copied.push(name);
  }
  return { copied, unchanged };
}

export async function convertExport2024(opts: ConvertOptions): Promise<void> {
  const dbDir = path.join(opts.exportDir, 'database');
  const uiImageDir = path.join(opts.exportDir, 'ui_image');
  const connectionDir = path.join(opts.exportDir, 'connection_sprites');
  const categoryIconDir = path.join(opts.exportDir, 'category_icons');

  // English game strings (element/building/category names, overlay labels). The website
  // resolves rich-text display names against this map at load time; without it, new
  // elements fall back to their raw `<link=...>` markup in the build menu.
  const poStringFile = path.join(dbDir, 'po_string.json');
  const hasPoStrings = fs.existsSync(poStringFile);
  const englishStrings = hasPoStrings ? buildEnglishStrings(poStringFile) : {};

  // --strings-only: regenerate just strings.json. Skips the DB rebuild and the
  // content-aware sprite sync entirely (no touching ui_image/ or connection_sprites/).
  if (opts.stringsOnly) {
    console.log('convert-export-2024 (strings only)');
    console.log('  english strings        :', Object.keys(englishStrings).length);
    console.log('  po_string.json present :', hasPoStrings);
    if (!hasPoStrings) {
      console.log('--- po_string.json missing — nothing written ---');
      process.exitCode = 1;
      return;
    }
    if (opts.dryRun) {
      console.log('--- dry-run: no file written ---');
      return;
    }
    writeEnglishStrings(englishStrings, opts.out);
    // The editor's share of the strings travels in the database zip, named by
    // content: new strings are a new zip.
    regenerateDatabaseZip();
    return;
  }

  const buildingFile = readJson<BBuildingFile2024>(path.join(dbDir, 'building.json'));
  const elementsFile = readJson<BElementsFile2024>(path.join(dbDir, 'elements.json'));
  const uiSpriteFile = readJson<BUiSpriteInfoFile2024>(path.join(dbDir, 'uiSpriteInfo.json'));

  // The utility-overlay port indicators (`input`, `output`, `electrical_disconnected`,
  // `logicInput`, …) are declared by the export since OniExtract2024 #23: building.json's
  // root `utilityIndicators` names the ui_image/<name>.png files this run wrote. The names
  // are the ids ConnectionHelper.getConnectionSprite resolves, so we read the list rather
  // than assert it; an export too old to carry it fails the import below.
  // Each name becomes ui_image/<name>.png and frontend/src/assets/images/<name>.png, so it
  // must be a bare file name: an entry carrying a path separator (or an empty or
  // non-string one) would read or write outside those directories. Such entries never
  // reach a file operation; they fail the import below the way a missing PNG does.
  const declaredIndicators: unknown[] = Array.isArray(buildingFile.utilityIndicators)
    ? buildingFile.utilityIndicators
    : [];
  const isBareFileName = (n: unknown): n is string =>
    typeof n === 'string' &&
    n.length > 0 &&
    n !== '.' &&
    n !== '..' &&
    n === path.basename(n) &&
    n === path.win32.basename(n);
  const hasUtilityIndicators = declaredIndicators.length > 0;
  const invalidIndicatorNames = declaredIndicators.filter((n) => !isBareFileName(n)).map(String);
  const utilityIndicatorNames = declaredIndicators.filter(isBareFileName);

  const uiImageFiles = new Set(
    fs
      .readdirSync(uiImageDir)
      .filter((f) => f.endsWith('.png'))
      .map((f) => f.replace(/\.png$/, ''))
  );

  // Flat-icon placement rects, keyed by prefab id. Lives at the export ROOT, not in
  // database/, and is the only delivery path for terrain features' rects: geysers are
  // not BuildingDefs, so they have no entry in building.json's bBuildingDefList where
  // buildings carry theirs. It covers buildings redundantly (byte-identical to their
  // building.json rects), so buildings keep reading their own and this file is consulted
  // only for the catalogue that has nowhere else to look.
  const rectsFile = path.join(opts.exportDir, 'ui_image_rects.json');
  const hasUiImageRects = fs.existsSync(rectsFile);
  const uiImageRects: Record<string, UiImageRect> = hasUiImageRects
    ? readJson<Record<string, UiImageRect>>(rectsFile)
    : {};

  // Pinned icons (see PINNED_ICONS). The pinned PNGs sit beside the other hand-kept
  // assets, resolved from --out like every other asset root.
  const pinnedIconDir = path.join(path.dirname(opts.out), '../manual/ui_image');
  const pinnedIconFiles = new Map<string, string>(); // '<prefabId>.png' -> pinned file
  const pinnedIconsMissingPng: string[] = [];
  const pinnedIconsNotInExport: string[] = [];
  const pinnedIconsExportChanged: string[] = [];
  for (const [prefabId, pin] of Object.entries(PINNED_ICONS)) {
    const pinnedFile = path.join(pinnedIconDir, prefabId + '.png');
    if (!fs.existsSync(pinnedFile)) {
      pinnedIconsMissingPng.push(prefabId);
      continue;
    }
    const exportSize = readPngSize(path.join(uiImageDir, prefabId + '.png'));
    if (exportSize == null) {
      pinnedIconsNotInExport.push(prefabId);
      continue;
    }
    if (exportSize.x !== pin.exportSize.x || exportSize.y !== pin.exportSize.y)
      pinnedIconsExportChanged.push(
        `${prefabId} (was ${pin.exportSize.x}x${pin.exportSize.y}, now ${exportSize.x}x${exportSize.y})`
      );
    pinnedIconFiles.set(prefabId + '.png', pinnedFile);
  }
  // The PNG a prefab's icon is actually served from: its pin when it has one, the
  // export's otherwise. Everything that measures an icon goes through this, so the
  // sprite size and the aspect check describe the image that ships.
  const iconFile = (id: string): string =>
    pinnedIconFiles.get(id + '.png') ?? path.join(uiImageDir, id + '.png');

  const uiSpriteInfos = uiSpriteFile.uiSpriteInfos;

  const { prefabs: connectablePrefabs, incomplete: incompleteConnectionDirs } =
    readConnectablePrefabs(connectionDir);

  // Connection-sprite cell geometry (see connectionScaleFromCells). Optional while older
  // exports are still imported: a connectable it does not cover falls back to measuring
  // its 15.png, and the report names each one.
  const cellsFile = path.join(opts.exportDir, 'connection_sprite_cells.json');
  const hasConnectionCells = fs.existsSync(cellsFile);
  const connectionCells: Record<string, ConnectionSpriteCells> = hasConnectionCells
    ? readJson<Record<string, ConnectionSpriteCells>>(cellsFile)
    : {};
  const connectionScaleFallbacks: string[] = [];
  const connectionCellProblems: string[] = [];
  const connectionScaleFor = (prefab: string): { x: number; y: number } => {
    const entry = Object.prototype.hasOwnProperty.call(connectionCells, prefab)
      ? connectionCells[prefab]
      : undefined;
    if (entry === undefined) {
      connectionScaleFallbacks.push(prefab);
      return measureConnectionScale(connectionDir, prefab);
    }
    // All 16 states share the one declared canvas (contract clause 5), so each is checked.
    const pngSizes = Array.from({ length: CONNECTION_SPRITE_COUNT }, (_, state) =>
      readPngSize(path.join(connectionDir, prefab, state + '.png'))
    );
    const result = connectionScaleFromCells(entry, pngSizes);
    if ('problem' in result) {
      connectionCellProblems.push(`${prefab}: ${result.problem}`);
      return { x: 1, y: 1 };
    }
    return result.scale;
  };

  // --- Validation accumulators ---
  const unknownViewModes = new Set<string>();
  const unknownConnectionTypes = new Set<string>();
  const unknownCapacityUnits = new Set<string>();
  const unknownThresholdUnits = new Set<string>();
  const settingsContext: SettingsImportContext = {
    englishStrings,
    unknownCapacityUnits,
    unknownThresholdUnits,
  };
  const missingIcons: string[] = [];
  const missingUiSpriteInfo: string[] = [];
  const missingMenuBuildings: string[] = [];
  const missingCategories: string[] = [];
  const connectablesNotTileOrUtility: string[] = [];
  const connectablePrefabsSeen = new Set<string>();

  // Room-system tag vocabulary — the same list the game's RoomProber uses.
  const roomTagVocabulary = new Set((buildingFile.roomConstraintTags ?? []).map((t) => t.Name));

  // --- Buildings + per-building flat-icon sprite metadata ---
  const buildings: any[] = [];
  const uiSprites: any[] = [];
  const buildingPrefabs = new Set<string>();

  for (const b of buildingFile.bBuildingDefList) {
    buildingPrefabs.add(b.name);

    const iconKey = b.name; // flat icon = ui_image/<prefabKey>.png
    if (!uiImageFiles.has(iconKey)) missingIcons.push(b.name);
    if (!uiSpriteInfos[iconKey]) missingUiSpriteInfo.push(b.name);

    const connectable = connectablePrefabs.has(b.name);
    const connectionScale = connectable ? connectionScaleFor(b.name) : { x: 1, y: 1 };
    if (connectable) {
      connectablePrefabsSeen.add(b.name);
      // The editor instantiates connectables as BlueprintItemWire (isUtility) or
      // BlueprintItemTile (isTile). Anything else has no per-mask render hook.
      if (!b.isUtility && !(b.isFoundation || b.isKAnimTile))
        connectablesNotTileOrUtility.push(b.name);
    }

    buildings.push(
      buildingRecord(
        b,
        unknownViewModes,
        connectable,
        connectionScale,
        unknownConnectionTypes,
        roomTagVocabulary,
        pinnedIconFiles.has(iconKey + '.png') ? PINNED_ICONS[iconKey].rect : b.uiImageRect,
        settingsContext
      )
    );

    const size = readPngSize(iconFile(iconKey)) ?? { x: 0, y: 0 };
    uiSprites.push({
      name: iconKey,
      textureName: iconKey,
      isIcon: true,
      isInputOutput: false,
      uvMin: { x: 0, y: 0 },
      uvSize: { x: size.x, y: size.y },
      realSize: { x: size.x, y: size.y },
      pivot: { x: 0.5, y: 0.5 },
    });
  }

  // --- Mods index: distinct `mod` values across bBuildingDefList (NOT the root
  // `mods` roster, which is metadata-only — see spec/WEBSITE_MOD_IMPORT.md §2). ---
  const modsById = new Map<string, { id: string; title: string; buildings: string[] }>();
  for (const b of buildingFile.bBuildingDefList) {
    if (!b.mod) continue;
    const entry = modsById.get(b.mod) ?? { id: b.mod, title: b.modTitle ?? b.mod, buildings: [] };
    entry.buildings.push(b.name);
    modsById.set(b.mod, entry);
  }
  const mods = [...modsById.values()]
    .map((m) => ({ ...m, buildings: [...m.buildings].sort() }))
    .sort((a, b) => a.title.localeCompare(b.title));

  // --- Elements: elementTable dict -> array ---
  // maxMass/defaultMass/defaultTemperature are the game's own load-time defaults; the
  // website seeds its mass and temperature pickers from them instead of the single
  // hardcoded constant it used to apply to every element. lowTemp/highTemp come along
  // because they bound the temperature picker. Masses are kg, temperatures Kelvin.
  const unknownElementStates = new Set<string>();
  const elements = Object.values(elementsFile.elementTable).map((e) => ({
    name: e.name,
    id: e.id,
    tag: e.tag,
    oreTags: e.oreTags ?? [],
    state: parseElementState(e.state, unknownElementStates),
    buildMenuSort: e.buildMenuSort,
    color: e.color,
    conduitColor: e.conduitColor,
    uiColor: e.uiColor,
    icon: e.id,
    maxMass: e.maxMass,
    defaultMass: e.defaultMass,
    defaultTemperature: e.defaultTemperature,
    lowTemp: e.lowTemp,
    highTemp: e.highTemp,
  }));

  // Element default invariants, per the export contract. Both are cheap and catch a
  // whole class of upstream regression: if the exporter ever reads gas.yaml instead of
  // the runtime Element, gases lose their 1.8/1.0 runtime defaults and every gas mass
  // picker silently goes wrong.
  // Every numeric field we carry, not just the mass ones: lowTemp/highTemp bound the
  // temperature picker, so a non-finite value there is just as broken as a missing mass.
  const elementsMissingDefaults = elements.filter((e) =>
    [e.maxMass, e.defaultMass, e.defaultTemperature, e.lowTemp, e.highTemp].some(
      (value) => !Number.isFinite(value)
    )
  );
  const gasElements = elements.filter((e) => e.state === ElementState.Gas);
  const gasesWithoutRuntimeDefaults = gasElements.filter(
    (e) => e.maxMass !== GAS_MAX_MASS || e.defaultMass !== GAS_DEFAULT_MASS
  );
  const elementsOverMaxMass = elements.filter((e) => e.defaultMass > e.maxMass);

  // --- Build menu categories ---
  const buildMenuCategories = buildingFile.buildMenuCategories.map((c) => ({
    category: c.category,
    categoryName: c.categoryName,
    categoryIcon: c.categoryIcon,
  }));
  const categoryNameToId = new Map<string, number>();
  for (const c of buildMenuCategories) categoryNameToId.set(c.categoryName.toLowerCase(), c.category);
  const missingCategoryIcons = categoryIconProblems(
    buildMenuCategories.map((c) => c.categoryIcon),
    categoryIconDir
  );
  const categoryIconsToSync = buildMenuCategories
    .map((c) => c.categoryIcon)
    .filter((name) => !missingCategoryIcons.includes(String(name)));

  // Both halves of the game's own menu gate:
  //   !Deprecated && (!DebugOnly || Game.Instance.DebugOnlyBuildingsAllowed)
  // Deprecated content is unreachable in every mode; DebugOnly content is reachable only
  // with debug mode on. Neither belongs in a build menu aimed at players, and they are kept
  // as separate flags on the building so a consumer can tell them apart later.
  const hiddenPrefabs = new Set(
    buildings.filter(b => b.deprecated || b.debugOnly).map(b => b.prefabId)
  );

  // --- Rocket modules: the roster and the flag must agree. ---
  // `rocketModuleMenu` is the game's module-screen order and `isRocketModule` is the
  // per-building flag; they are written by different parts of the exporter, so a
  // module in one and not the other is an export bug worth failing on -- it would
  // leave a module either unplaceable in the editor or missing its stacking data.
  const rocketModuleMenu = buildingFile.rocketModuleMenu ?? [];
  const rocketModulePrefabs = new Set(
    buildingFile.bBuildingDefList.filter((b) => b.isRocketModule).map((b) => b.name)
  );
  const rocketMenuNotModules = rocketModuleMenu.filter((id) => !rocketModulePrefabs.has(id));
  const rocketModulesNotInMenu = [...rocketModulePrefabs].filter(
    (id) => rocketModuleMenu.indexOf(id) === -1
  );
  // A module that cannot be stacked on and is not declared TopOnly (or the reverse)
  // means the hardpoint data and the build conditions disagree about the stack's top.
  const rocketTopMismatches = buildingFile.bBuildingDefList
    .filter((b) => b.isRocketModule)
    .filter((b) => {
      const offersHardpoint = (b.attachPoints ?? []).some((p) => p.tag === ROCKET_ATTACH_TAG);
      const topOnly = (b.moduleBuildConditions ?? []).indexOf('TopOnly') !== -1;
      return offersHardpoint === topOnly;
    })
    .map((b) => b.name);

  // --- Build menu items: dict-of-pairs -> flat array ---
  const {
    items: buildMenuItems,
    hidden: hiddenMenuBuildings,
    unsubcategorized: menuItemsWithoutSubcategory,
  } = convertBuildMenuItems({
    pairsByCategory: buildingFile.buildingAndSubcategoryDataPairs,
    categoryNameToId,
    buildingPrefabs,
    hiddenPrefabs,
    rocketModuleMenu,
    rocketModulePrefabs,
    missingCategories,
    missingMenuBuildings,
  });

  // --- Retained mods (see RETAINED_MODS): carried forward from the database this
  // import replaces, while the mod lags the game update this export was taken after. ---
  // Unpacked: the records carried from it are compared and merged as full records,
  // then packed again with the rest on write.
  const previousDatabase = fs.existsSync(opts.out) ? unpackDatabase(readJson<any>(opts.out)) : null;
  const retainedMods = carryRetainedMods(
    RETAINED_MODS,
    { buildings, uiSprites, buildMenuItems, buildMenuCategories, mods },
    previousDatabase
  );
  const frontendUiImageDir = path.join(
    path.dirname(opts.out),
    '../../frontend/src/assets/ui_image'
  );
  const retainedIconsMissing = [...retainedMods.keepIcons].filter(
    (f) => !fs.existsSync(path.join(frontendUiImageDir, f))
  );

  // Overlay sprites: element tiles + info indicators. These are not from the game export —
  // they are handcrafted additions that `OniItem.load()` requires for the element-tile and
  // info-indicator overlays. The corresponding PNGs live in assets/images/ (not ui_image/).
  // Tag values: element_back=27, element_gas_front=28, element_liquid_front=29,
  //             element_vacuum_front=30, info_back=31, info_front=32.
  const overlayUiSprites = [
    { name: 'element_tile_back', textureName: 'element_tile_back', isIcon: false, isInputOutput: false, uvMin: { x: 0, y: 0 }, uvSize: { x: 128, y: 128 }, realSize: { x: 100, y: 100 }, pivot: { x: 1, y: 0 } },
    { name: 'gas_tile_front', textureName: 'gas_tile_front', isIcon: false, isInputOutput: false, uvMin: { x: 0, y: 0 }, uvSize: { x: 128, y: 128 }, realSize: { x: 100, y: 100 }, pivot: { x: 1, y: 0 } },
    { name: 'liquid_tile_front', textureName: 'liquid_tile_front', isIcon: false, isInputOutput: false, uvMin: { x: 0, y: 0 }, uvSize: { x: 128, y: 128 }, realSize: { x: 100, y: 100 }, pivot: { x: 1, y: 0 } },
    { name: 'vacuum_tile_front', textureName: 'vacuum_tile_front', isIcon: false, isInputOutput: false, uvMin: { x: 0, y: 0 }, uvSize: { x: 128, y: 128 }, realSize: { x: 100, y: 100 }, pivot: { x: 1, y: 0 } },
    { name: 'info_back', textureName: 'info_back', isIcon: false, isInputOutput: false, uvMin: { x: 0, y: 0 }, uvSize: { x: 128, y: 128 }, realSize: { x: 100, y: 100 }, pivot: { x: 1, y: 0 } },
    ...Array.from({ length: 12 }, (_, i) => ({
      name: `info_front_${i}`, textureName: `info_front_${i}`, isIcon: false, isInputOutput: false,
      uvMin: { x: 0, y: 0 }, uvSize: { x: 128, y: 128 }, realSize: { x: 100, y: 100 }, pivot: { x: 1, y: 0 },
    })),
  ];

  // Utility-overlay port indicators drawn by ConnectionHelper.getConnectionSprite (resolved
  // directly by id, no spriteModifier; tint applied at draw time). U59 ships these as their
  // own flat PNGs in export/ui_image/, named by building.json's `utilityIndicators`, so we
  // register each as a whole-image sprite (uvMin 0,0, uvSize = the PNG's real size) instead
  // of slicing the legacy packed-atlas pages we used to depend on. drawPixiUtility forces a
  // fixed 0.5×0.5-cell draw size, so the icons render exactly as before. The PNGs are copied
  // into the SpriteInfo image root (frontend/src/assets/images/) below — SpriteInfo resolves
  // textureName there, not in ui_image/.
  const indicatorSprites = utilityIndicatorNames.map((name) => {
    const size = readPngSize(path.join(uiImageDir, name + '.png')) ?? { x: 0, y: 0 };
    return {
      name, textureName: name, isIcon: true, isInputOutput: true,
      uvMin: { x: 0, y: 0 }, uvSize: { x: size.x, y: size.y },
      realSize: { x: size.x, y: size.y }, pivot: { x: 0.5, y: 0.5 },
    };
  });
  // Fail the import if the export declares no indicators or is missing a declared PNG —
  // the DB would otherwise reference a texture that won't resolve (or none at all) and
  // every utility overlay would go blank.
  const imagesDir = path.join(path.dirname(opts.out), '../../frontend/src/assets/images');
  const missingIndicatorPngs = utilityIndicatorNames.filter((n) => !uiImageFiles.has(n));

  const overlayModifiers = [
    { name: 'element_tile_back', spriteInfoName: 'element_tile_back', translation: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, tags: [27] },
    { name: 'gas_tile_front', spriteInfoName: 'gas_tile_front', translation: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, tags: [28] },
    { name: 'liquid_tile_front', spriteInfoName: 'liquid_tile_front', translation: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, tags: [29] },
    { name: 'vacuum_tile_front', spriteInfoName: 'vacuum_tile_front', translation: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, tags: [30] },
    { name: 'info_back', spriteInfoName: 'info_back', translation: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, tags: [31] },
    ...Array.from({ length: 12 }, (_, i) => ({
      name: `info_front_${i}`, spriteInfoName: `info_front_${i}`, translation: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, tags: [32],
    })),
  ];

  // Terrain-feature catalogue (annotations, not buildings — see buildTerrainFeatures).
  const missingTerrainIcons: string[] = [];
  const missingTerrainNames: string[] = [];
  const missingTerrainSources: string[] = [];
  const terrainFeatures = buildTerrainFeatures(
    dbDir,
    englishStrings,
    uiImageFiles,
    uiImageRects,
    iconFile,
    missingTerrainIcons,
    missingTerrainNames,
    missingTerrainSources
  );

  // What receptacles hold, from every building that ends up in the database
  // (a retained mod's planters included).
  const itemsFilePath = path.join(dbDir, 'items.json');
  const itemsReport: GameItemsReport = {
    missingSources: [],
    missingNames: [],
    missingIcons: [],
    seedsWithoutPlant: [],
    knownSeedsWithoutPlant: [],
    staleSeedExceptions: [],
  };
  if (!fs.existsSync(itemsFilePath)) itemsReport.missingSources.push('items.json');
  const buildingsWithReceptacle = retainedMods.buildings.filter((b) => b.settings?.receptacle);
  const items = buildGameItems(
    buildingsWithReceptacle.flatMap((b) => (b.settings.receptacle.acceptedEntities ?? []) as string[]),
    fs.existsSync(itemsFilePath) ? readJson<BItemsFile2024>(itemsFilePath) : null,
    Object.fromEntries(Object.entries(uiSpriteInfos).map(([id, info]) => [id, info?.name])),
    uiImageFiles,
    new Set(terrainFeatures.filter((f) => f.kind === 'plant').map((f) => f.id)),
    itemsReport
  );

  // Skins and artworks, and the renders that go with them.
  const facadeImageDir = path.join(opts.exportDir, 'facade_image');
  const readOptionalJson = <T>(name: string): T | null => {
    const file = path.join(dbDir, name);
    return fs.existsSync(file) ? readJson<T>(file) : null;
  };
  const skinsReport: SkinsReport = {
    missingSources: [],
    unknownPrefabs: [],
    duplicateIds: [],
    missingImages: [],
    aspectMismatches: [],
    malformedRenders: [],
    withoutRender: [],
  };
  const skins = buildSkins(
    readOptionalJson<BBuildingFacadesFile2024>('building_facades.json'),
    readOptionalJson<BArtableStagesFile2024>('artable_stages.json'),
    new Set(retainedMods.buildings.map((b) => b.prefabId as string)),
    (id) => readPngSize(path.join(facadeImageDir, id + '.png')),
    skinsReport
  );
  const renderedSkinIds = skins.filter((skin) => skin.imageRect).map((skin) => skin.id);
  const receptaclesTakingAll = storeReceptaclesCompactly(
    retainedMods.buildings,
    items.map((item) => item.id)
  );

  const database = {
    buildings: retainedMods.buildings,
    uiSprites: [...retainedMods.uiSprites, ...overlayUiSprites, ...indicatorSprites],
    spriteModifiers: overlayModifiers,
    buildMenuCategories,
    buildMenuItems: retainedMods.buildMenuItems,
    elements,
    terrainFeatures,
    items: packGameItems(items),
    skins: packBuildingSkins(skins),
    mods: retainedMods.mods,
  };

  // --- Report ---
  console.log('convert-export-2024');
  console.log('  buildVersion       :', buildingFile.buildVersion);
  console.log('  buildings          :', buildings.length);
  console.log('  elements           :', elements.length);
  console.log('  uiSprites (flat)   :', uiSprites.length);
  console.log('  buildMenuCategories:', buildMenuCategories.length);
  console.log('  buildMenuItems     :', buildMenuItems.length);
  console.log(
    '  unbuildable hidden :',
    hiddenMenuBuildings.length,
    hiddenMenuBuildings.length > 0 ? `(${hiddenMenuBuildings.join(', ')})` : ''
  );
  console.log(
    '  terrainFeatures    :',
    terrainFeatures.length,
    `(${terrainFeatures.filter((f) => f.kind === 'terrain').length} terrain, ` +
      `${terrainFeatures.filter((f) => f.kind === 'plant').length} plants)`
  );
  console.log('  ui_image PNGs      :', uiImageFiles.size);
  console.log('  english strings    :', Object.keys(englishStrings).length);
  console.log(
    '  modded buildings   :',
    buildings.filter((b) => b.mod).length,
    'from',
    mods.length,
    'mods'
  );
  console.log(
    '  retained mods      :',
    retainedMods.carried.length,
    retainedMods.carried.length
      ? '(carried from the previous import: ' +
          retainedMods.carried
            .map((id) => {
              const m = retainedMods.mods.find((x) => x.id === id)!;
              return `${m.title} ${m.buildings.length}`;
            })
            .join(', ') +
          ')'
      : ''
  );
  console.log(
    '  pinned icons       :',
    pinnedIconFiles.size,
    pinnedIconFiles.size
      ? '(' + [...pinnedIconFiles.keys()].map((f) => f.replace(/\.png$/, '')).join(', ') + ')'
      : ''
  );
  console.log('--- validation ---');
  console.log(
    '  pinned icons missing their PNG     :',
    pinnedIconsMissingPng.length,
    pinnedIconsMissingPng.length
      ? `(expected in ${path.normalize(pinnedIconDir)}: ${pinnedIconsMissingPng.join(', ')})`
      : ''
  );
  console.log(
    '  pinned icons not in this export    :',
    pinnedIconsNotInExport.length,
    pinnedIconsNotInExport.length
      ? '(drop the pin: ' + pinnedIconsNotInExport.join(', ') + ')'
      : ''
  );
  console.log(
    '  pinned icons whose export art moved:',
    pinnedIconsExportChanged.length,
    pinnedIconsExportChanged.length
      ? '(re-check, then drop the pin or record the new size: ' +
          pinnedIconsExportChanged.join(', ') +
          ')'
      : ''
  );
  // Icons that are cut into pieces (icon-parts.ts) must still be the render the
  // cuts were measured on. Checked here, on the export, so a dry run reports it
  // too; a real import would otherwise only find out at the icon_parts sync.
  const iconPartProblems = await iconPartSizeProblems(uiImageDir);
  console.log(
    '  retained mods not carried          :',
    retainedMods.problems.length,
    retainedMods.problems.length ? '(' + retainedMods.problems.join('; ') + ')' : ''
  );
  console.log(
    '  retained mod icons missing         :',
    retainedIconsMissing.length,
    retainedIconsMissing.length
      ? `(expected in ${path.normalize(frontendUiImageDir)}: ${retainedIconsMissing.join(', ')})`
      : ''
  );
  console.log(
    '  icons whose cuts no longer fit     :',
    iconPartProblems.length,
    iconPartProblems.length ? '(' + iconPartProblems.join('; ') + ')' : ''
  );
  console.log('  po_string.json present             :', hasPoStrings);
  console.log(
    '  ui_image_rects.json present        :',
    hasUiImageRects,
    hasUiImageRects ? `(${Object.keys(uiImageRects).length} rects)` : '(terrain icons will stretch)'
  );
  console.log(
    '  elements by state                  :',
    `${gasElements.length} gas,`,
    `${elements.filter((e) => e.state === ElementState.Liquid).length} liquid,`,
    `${elements.filter((e) => e.state === ElementState.Solid).length} solid,`,
    `${elements.filter((e) => e.state === ElementState.Vacuum).length} vacuum`
  );
  console.log(
    '  unknown element states             :',
    unknownElementStates.size,
    unknownElementStates.size ? '(' + [...unknownElementStates].join(', ') + ')' : ''
  );
  console.log(
    '  elements missing mass/temp defaults:',
    elementsMissingDefaults.length,
    elementsMissingDefaults.length
      ? '(' + elementsMissingDefaults.slice(0, 30).map((e) => e.id).join(', ') + ')'
      : ''
  );
  console.log(
    '  gases without runtime mass defaults:',
    gasesWithoutRuntimeDefaults.length,
    gasesWithoutRuntimeDefaults.length
      ? '(exporter read gas.yaml, not the runtime Element: ' +
      gasesWithoutRuntimeDefaults.slice(0, 30).map((e) => e.id).join(', ') +
      ')'
      : ''
  );
  console.log(
    '  elements with defaultMass > maxMass:',
    elementsOverMaxMass.length,
    elementsOverMaxMass.length
      ? '(' + elementsOverMaxMass.slice(0, 30).map((e) => e.id).join(', ') + ')'
      : ''
  );
  console.log(
    '  utilityIndicators declared         :',
    hasUtilityIndicators,
    hasUtilityIndicators
      ? `(${utilityIndicatorNames.length}: ${utilityIndicatorNames.join(', ')})`
      : '(building.json has no utilityIndicators — export predates OniExtract2024 #23; utility overlays would be blank)'
  );
  console.log(
    '  utility indicator names invalid    :',
    invalidIndicatorNames.length,
    invalidIndicatorNames.length
      ? '(not bare file names, skipped: ' + invalidIndicatorNames.map((n) => JSON.stringify(n)).join(', ') + ')'
      : ''
  );
  console.log('  category icons missing             :', missingCategoryIcons.length);
  if (missingCategoryIcons.length)
    console.log(
      '    not in export/category_icons (the build-menu tab keeps its old icon):',
      missingCategoryIcons.map((n) => JSON.stringify(n)).join(', ')
    );
  console.log('  utility indicator PNGs missing     :', missingIndicatorPngs.length);
  if (missingIndicatorPngs.length)
    console.log('    missing from export/ui_image (utility overlays will be broken):', missingIndicatorPngs.join(', '));
  console.log('  terrain source files missing       :', missingTerrainSources.length, missingTerrainSources.join(' '));
  console.log('  terrain features missing icon      :', missingTerrainIcons.length, missingTerrainIcons.join(' '));
  console.log('  terrain features missing name      :', missingTerrainNames.length, missingTerrainNames.join(' '));
  console.log('  buildings missing ui_image PNG :', missingIcons.length);
  if (missingIcons.length) console.log('    ', missingIcons.slice(0, 30).join(', '));
  console.log('  buildings missing uiSpriteInfo :', missingUiSpriteInfo.length);
  if (missingUiSpriteInfo.length)
    console.log('    ', missingUiSpriteInfo.slice(0, 30).join(', '));
  console.log(
    '  build-menu prefabs with no building:',
    missingMenuBuildings.length,
    missingMenuBuildings.length
      ? '(' + [...new Set(missingMenuBuildings)].slice(0, 30).join(', ') + ')'
      : ''
  );
  console.log(
    '  build-menu categories unmapped     :',
    missingCategories.length,
    missingCategories.length ? '(' + missingCategories.join(', ') + ')' : ''
  );
  // Informational, not a failure: the game files a plan entry with no subcategory
  // under "uncategorized" too, which is what the converter does with it.
  console.log(
    '  build-menu entries, no subcategory :',
    menuItemsWithoutSubcategory.length,
    menuItemsWithoutSubcategory.length
      ? '(' + menuItemsWithoutSubcategory.slice(0, 30).join(', ') + ', filed as uncategorized)'
      : ''
  );
  console.log(
    '  unknown viewMode names             :',
    unknownViewModes.size,
    unknownViewModes.size ? '(' + [...unknownViewModes].join(', ') + ')' : ''
  );
  console.log(
    '  buildings with utility ports       :',
    buildings.filter((b) => b.utilities && b.utilities.length).length,
    '/',
    buildings.length
  );
  console.log(
    '  unknown connection types           :',
    unknownConnectionTypes.size,
    unknownConnectionTypes.size ? '(' + [...unknownConnectionTypes].join(', ') + ')' : ''
  );
  console.log(
    '  buildings with uiImageRect placement:',
    buildings.filter((b) => b.uiImageRect).length,
    '/',
    buildings.length,
    '(rest stretch icon to footprint)'
  );
  // Unlike buildings, a terrain feature with no rect is an incomplete import, not a
  // fallback: its icon is a tight-cropped render, so stretch-to-footprint draws it
  // squashed and misplaced rather than merely imprecise. The export measures all 31
  // geysers, so a gap there means the rects file is stale or a prefab was renamed;
  // plant rects are derived from the PNG (plantIconRect), so a gap there is a
  // missing or unreadable icon.
  const missingTerrainRects = terrainFeatures.filter((f) => !f.uiImageRect).map((f) => f.id);
  console.log(
    '  terrain with uiImageRect placement :',
    terrainFeatures.length - missingTerrainRects.length,
    '/',
    terrainFeatures.length,
    !hasUiImageRects
      ? '(ui_image_rects.json absent)'
      : missingTerrainRects.length
        ? '(no rect: ' + missingTerrainRects.join(', ') + ')'
        : ''
  );

  // Every rect we are about to emit has to describe the PNG that ships beside it.
  // Checked over what lands in the database, not over ui_image_rects.json, because
  // buildings source their rects from building.json — the file that actually went
  // stale when the exporter's two image passes disagreed.
  const rectAspectMismatches: { id: string; off: number }[] = [];
  const rectsChecked: { id: string; rect: UiImageRect }[] = [
    ...buildings.filter((b) => b.uiImageRect).map((b) => ({ id: b.prefabId, rect: b.uiImageRect })),
    ...terrainFeatures
      .filter((f) => f.uiImageRect)
      .map((f) => ({ id: f.id, rect: f.uiImageRect! })),
  ];
  for (const { id, rect } of rectsChecked) {
    const off = rectAspectMismatch(rect, readPngSize(iconFile(id)));
    if (off != null && off >= UI_IMAGE_RECT_ASPECT_TOLERANCE)
      rectAspectMismatches.push({ id, off });
  }
  rectAspectMismatches.sort((a, b) => b.off - a.off);
  console.log(
    '  uiImageRect aspect mismatches      :',
    rectAspectMismatches.length,
    '/',
    rectsChecked.length,
    rectAspectMismatches.length
      ? '(' +
        rectAspectMismatches
          .slice(0, 10)
          .map((m) => `${m.id} off by ${Math.round(m.off * 100)}%`)
          .join(', ') +
        ')'
      : ''
  );

  // Room detection contract: every tag the rule table references must map to at
  // least one building, and every curated boundary door must exist — otherwise a
  // future export silently breaks room detection (e.g. Klei renames a tag).
  const roomTagBuildingCounts = new Map<string, number>(ROOM_TAGS_USED.map((t) => [t, 0]));
  for (const b of buildings)
    for (const tag of b.roomTags)
      if (roomTagBuildingCounts.has(tag))
        roomTagBuildingCounts.set(tag, roomTagBuildingCounts.get(tag)! + 1);
  const roomTagsUnmatched = ROOM_TAGS_USED.filter((t) => roomTagBuildingCounts.get(t) === 0);
  const roomTagsNotInVocabulary = ROOM_TAGS_USED.filter((t) => !roomTagVocabulary.has(t));
  const roomDoorsMissing = [...ROOM_BOUNDARY_DOORS].filter((d) => !buildingPrefabs.has(d));
  console.log(
    '  buildings with room tags           :',
    buildings.filter((b) => b.roomTags.length).length,
    '/',
    buildings.length
  );
  console.log(
    '  room tags with no building         :',
    roomTagsUnmatched.length,
    roomTagsUnmatched.length ? '(' + roomTagsUnmatched.join(', ') + ')' : ''
  );
  console.log(
    '  room tags missing from vocabulary  :',
    roomTagsNotInVocabulary.length,
    roomTagsNotInVocabulary.length ? '(' + roomTagsNotInVocabulary.join(', ') + ')' : ''
  );
  console.log(
    '  room boundary doors missing        :',
    roomDoorsMissing.length,
    roomDoorsMissing.length ? '(' + roomDoorsMissing.join(', ') + ')' : ''
  );
  console.log(
    '  buildings with settings ranges     :',
    buildings.filter((b) => b.settings).length,
    '/',
    buildings.length,
    '(' +
      ['prioritizable', 'userNameable', 'door', 'valve', 'limitValve', 'userControlledCapacity']
        .map((key) => `${key} ${buildings.filter((b) => b.settings?.[key]).length}`)
        .join(', ') +
      ')'
  );
  console.log(
    '  unknown capacity units             :',
    unknownCapacityUnits.size,
    unknownCapacityUnits.size ? '(' + [...unknownCapacityUnits].join(', ') + ')' : ''
  );

  // Blueprints Expanded settings (OniExtract2024 #30). An export older than that
  // carries none of it, and an import from one would take every range and
  // default below back out of the database: counted as a problem.
  const defsWithDataKeys = buildingFile.bBuildingDefList.filter((b) => blueprintDataKeysOf(b).length);
  const dataKeyCounts = new Map<string, number>();
  for (const b of defsWithDataKeys)
    for (const key of blueprintDataKeysOf(b)) dataKeyCounts.set(key, (dataKeyCounts.get(key) ?? 0) + 1);
  const hasBlueprintDataKeys = defsWithDataKeys.length > 0;
  console.log(
    '  buildings with blueprint data keys :',
    defsWithDataKeys.length,
    '/',
    buildings.length,
    hasBlueprintDataKeys ? `(${dataKeyCounts.size} distinct keys)` : '(export predates them)'
  );
  const handTableProblems = hasBlueprintDataKeys
    ? handTableKeyProblems(buildingFile.bBuildingDefList)
    : [];
  console.log(
    '  hand tables on Keys not carried    :',
    handTableProblems.length,
    handTableProblems.length ? '(' + handTableProblems.join(', ') + ')' : ''
  );
  console.log(
    '  receptacles taking all items but   :',
    receptaclesTakingAll.length,
    receptaclesTakingAll.length ? '(' + receptaclesTakingAll.join(', ') + ')' : ''
  );
  console.log(
    '  blueprint setting facts            :',
    [
      'thresholdSwitch',
      'filterable',
      'spaceHeater',
      'activationRange',
      'turboMode',
      'suitLocker',
      'receptacle',
    ]
      .map((key) => `${key} ${buildings.filter((b) => b.settings?.[key]).length}`)
      .join(', ')
  );
  console.log(
    '  unknown threshold units            :',
    unknownThresholdUnits.size,
    unknownThresholdUnits.size ? '(' + [...unknownThresholdUnits].join(', ') + ')' : ''
  );
  const listed = (names: string[], max = 10) =>
    names.length
      ? '(' + names.slice(0, max).join(', ') + (names.length > max ? ', ...' : '') + ')'
      : '';
  console.log(
    '  receptacle items                   :',
    items.length,
    `(${items.filter((i) => i.kind === 'seed').length} seeds, ` +
      `${items.filter((i) => i.kind === 'egg').length} eggs) for`,
    buildingsWithReceptacle.length,
    'buildings'
  );
  console.log(
    '  receptacle items without a name    :',
    itemsReport.missingNames.length,
    listed(itemsReport.missingNames)
  );
  console.log(
    '  receptacle items without an icon   :',
    itemsReport.missingIcons.length,
    listed(itemsReport.missingIcons)
  );
  console.log(
    '  seeds without a catalogued plant   :',
    itemsReport.seedsWithoutPlant.length,
    listed(itemsReport.seedsWithoutPlant)
  );
  console.log(
    '  seeds of plants not catalogued yet :',
    itemsReport.knownSeedsWithoutPlant.length,
    listed(itemsReport.knownSeedsWithoutPlant),
    '(expected: SEEDS_OF_UNCATALOGUED_PLANTS)'
  );
  console.log(
    '  seed exceptions no longer needed   :',
    itemsReport.staleSeedExceptions.length,
    listed(itemsReport.staleSeedExceptions)
  );
  console.log(
    '  skins and artworks                 :',
    skins.length,
    `(${skins.filter((skin) => skin.kind === 'facade').length} skins, ` +
      `${skins.filter((skin) => skin.kind === 'artwork').length} artworks; ` +
      `${renderedSkinIds.length} with a render)`
  );
  console.log(
    '  skins the export did not render    :',
    skinsReport.withoutRender.length,
    listed(skinsReport.withoutRender)
  );
  console.log(
    '  skins for an unknown building      :',
    skinsReport.unknownPrefabs.length,
    listed(skinsReport.unknownPrefabs)
  );
  console.log(
    '  skin ids repeated or invalid       :',
    skinsReport.duplicateIds.length,
    listed(skinsReport.duplicateIds)
  );
  console.log(
    '  skin renders missing from the export:',
    skinsReport.missingImages.length,
    listed(skinsReport.missingImages)
  );
  console.log(
    '  skin imageRect aspect mismatches   :',
    skinsReport.aspectMismatches.length,
    listed(skinsReport.aspectMismatches.map((m) => `${m.id} off by ${Math.round(m.off * 100)}%`))
  );
  console.log(
    '  skin renders described by halves   :',
    skinsReport.malformedRenders.length,
    listed(skinsReport.malformedRenders)
  );
  const missingCatalogueSources = [...itemsReport.missingSources, ...skinsReport.missingSources];
  console.log(
    '  catalogue files missing            :',
    missingCatalogueSources.length,
    listed(missingCatalogueSources)
  );
  // Shape Projector (EXPORT_SCHEMA.md "shape_projector.json") is written only by
  // an export taken with that mod loaded. TODO: when one is, import its catalogue
  // and icons, and port the mod's shape calculation against
  // shape_projector/cell_fixtures.json. Named here so the import says so itself.
  const hasShapeProjector = fs.existsSync(path.join(dbDir, 'shape_projector.json'));
  console.log(
    '  shape_projector.json               :',
    hasShapeProjector ? 'present, NOT imported yet (see the TODO in the converter)' : 'not in this export'
  );
  console.log(
    '  rocket modules                     :',
    rocketModulePrefabs.size,
    `(menu roster ${rocketModuleMenu.length}, added to the rocketry tab; ` +
      'permittedRotations overridden to FlipH)'
  );
  console.log(
    '  rocket menu ids that are not modules:',
    rocketMenuNotModules.length,
    rocketMenuNotModules.length ? '(' + rocketMenuNotModules.join(', ') + ')' : ''
  );
  console.log(
    '  rocket modules missing from the menu:',
    rocketModulesNotInMenu.length,
    rocketModulesNotInMenu.length ? '(' + rocketModulesNotInMenu.join(', ') + ')' : ''
  );
  console.log(
    '  rocket hardpoint/TopOnly mismatches :',
    rocketTopMismatches.length,
    rocketTopMismatches.length ? '(' + rocketTopMismatches.join(', ') + ')' : ''
  );
  console.log('  connectable buildings (sprite dirs):', connectablePrefabsSeen.size);
  const connectableDirsNoBuilding = [...connectablePrefabs].filter(
    (p) => !connectablePrefabsSeen.has(p)
  );
  console.log(
    '  connection dirs with no building   :',
    connectableDirsNoBuilding.length,
    connectableDirsNoBuilding.length ? '(' + connectableDirsNoBuilding.join(', ') + ')' : ''
  );
  console.log(
    '  connectables not tile/utility      :',
    connectablesNotTileOrUtility.length,
    connectablesNotTileOrUtility.length ? '(' + connectablesNotTileOrUtility.join(', ') + ')' : ''
  );
  console.log(
    '  connection dirs missing bitmasks   :',
    incompleteConnectionDirs.length,
    incompleteConnectionDirs.length
      ? '(' +
      incompleteConnectionDirs.map((d) => d.prefab + ':' + d.missing.join('/')).join(', ') +
      ')'
      : ''
  );
  console.log(
    '  connection_sprite_cells.json present:',
    hasConnectionCells,
    hasConnectionCells ? `(${Object.keys(connectionCells).length} entries)` : ''
  );
  console.log(
    '  connection scale measured from 15.png:',
    connectionScaleFallbacks.length,
    connectionScaleFallbacks.length ? '(' + connectionScaleFallbacks.join(', ') + ')' : ''
  );
  console.log(
    '  connection cells unusable          :',
    connectionCellProblems.length,
    connectionCellProblems.length ? '(' + connectionCellProblems.join('; ') + ')' : ''
  );

  // Signal incomplete imports with a non-zero exit so a re-import can be trusted
  // (assets are still written below so you can inspect them).
  const problems =
    missingIcons.length +
    missingUiSpriteInfo.length +
    missingMenuBuildings.length +
    missingCategories.length +
    connectablesNotTileOrUtility.length +
    incompleteConnectionDirs.length +
    connectionCellProblems.length +
    connectableDirsNoBuilding.length +
    unknownViewModes.size +
    unknownConnectionTypes.size +
    (hasUtilityIndicators ? 0 : 1) +
    invalidIndicatorNames.length +
    missingIndicatorPngs.length +
    missingCategoryIcons.length +
    roomTagsUnmatched.length +
    roomTagsNotInVocabulary.length +
    roomDoorsMissing.length +
    unknownElementStates.size +
    elementsMissingDefaults.length +
    gasesWithoutRuntimeDefaults.length +
    elementsOverMaxMass.length +
    missingTerrainSources.length +
    missingTerrainIcons.length +
    missingTerrainNames.length +
    missingTerrainRects.length +
    rectAspectMismatches.length +
    unknownCapacityUnits.size +
    (hasBlueprintDataKeys ? 0 : 1) +
    handTableProblems.length +
    unknownThresholdUnits.size +
    itemsReport.missingNames.length +
    itemsReport.seedsWithoutPlant.length +
    itemsReport.staleSeedExceptions.length +
    skinsReport.unknownPrefabs.length +
    skinsReport.duplicateIds.length +
    skinsReport.missingImages.length +
    skinsReport.aspectMismatches.length +
    skinsReport.malformedRenders.length +
    missingCatalogueSources.length +
    rocketMenuNotModules.length +
    rocketModulesNotInMenu.length +
    rocketTopMismatches.length +
    pinnedIconsMissingPng.length +
    pinnedIconsNotInExport.length +
    pinnedIconsExportChanged.length +
    retainedMods.problems.length +
    retainedIconsMissing.length +
    iconPartProblems.length +
    (hasUiImageRects ? 0 : 1) +
    (hasPoStrings ? 0 : 1);
  // A retained mod that could not be carried stops the import before anything is
  // written: the database and ui_image/ about to be replaced are the only snapshot the
  // next run can carry the mod from, and writing would drop it from both.
  if (retainedMods.problems.length || retainedIconsMissing.length) {
    console.log('--- import stopped before writing: a retained mod could not be carried (see above) ---');
    process.exitCode = 1;
    return;
  }
  if (problems > 0) {
    console.log('--- import completed WITH WARNINGS:', problems, 'issue(s) above ---');
    process.exitCode = 1;
  }

  if (opts.dryRun) {
    console.log('--- dry-run: no file written ---');
    return;
  }

  // The committed runtime artifact is the loose JSON, written to BOTH asset roots:
  // the backend reads it directly at startup, and the frontend build/serve step zips
  // it into a gitignored, content-hashed database-2024-<hash>.zip the Angular app
  // fetches (see frontend prebuild/prestart). That script runs below so the
  // committed constant naming the zip moves with the JSON.
  // Pretty-print (2-space) so git diffs are line-oriented: a small data change
  // touches a few lines, not the whole file. Minifying would make every edit a
  // full-file replace, defeating the point of committing JSON over the zip.
  // Every visitor downloads this file, so each record leaves out the fields at their
  // default (lib/src/b-export/b-database.ts); the loaders fill them back in.
  const jsonBytes = Buffer.from(JSON.stringify(packDatabase(database), null, 2) + '\n');
  const jsonTargets = [
    opts.out,
    path.join(path.dirname(opts.out), '../../frontend/src/assets/database/database-2024.json'),
  ];
  for (const target of jsonTargets) {
    const changed = writeFileIfChanged(target, jsonBytes);
    console.log('---', changed ? 'wrote' : 'unchanged', path.normalize(target), '---');
  }

  // English game strings -> frontend only. Skipped when po_string.json is absent.
  // Before the zip: the editor's share of them goes into it.
  if (hasPoStrings) writeEnglishStrings(englishStrings, opts.out);

  // The hashed zip name the frontend fetches lives in a committed generated file;
  // regenerate it here so it lands in the same commit as the files it names.
  regenerateDatabaseZip();

  // Utility-overlay indicator PNGs -> the SpriteInfo image root (frontend/src/assets/images/).
  // SpriteInfo resolves textureName under assets/images/, not ui_image/, so the indicator
  // sprites registered above need their PNG here (the backend renderer reads the same root).
  // Content-aware so unchanged icons keep their mtime.
  fs.mkdirSync(imagesDir, { recursive: true });
  let indicatorsCopied = 0;
  for (const name of utilityIndicatorNames) {
    const src = path.join(uiImageDir, name + '.png');
    const dest = path.join(imagesDir, name + '.png');
    if (fs.existsSync(src) && classifySprite(src, dest) === 'changed') {
      fs.copyFileSync(src, dest);
      indicatorsCopied++;
    }
  }
  console.log(
    '--- synced utility indicators ->',
    path.normalize(imagesDir),
    `(updated ${indicatorsCopied}/${utilityIndicatorNames.length}) ---`
  );

  // Build-menu tab icons -> assets/images/ui/, where BuildMenuCategory resolves them.
  const categoryIconsDest = path.join(imagesDir, 'ui');
  const categoryIconSync = await syncCategoryIcons(categoryIconsToSync, categoryIconDir, categoryIconsDest);
  console.log(
    '--- synced category icons ->',
    path.normalize(categoryIconsDest),
    `(updated ${categoryIconSync.copied.length}/${categoryIconsToSync.length}` +
      (categoryIconSync.copied.length ? `: ${categoryIconSync.copied.join(', ')}` : '') +
      ') ---'
  );

  // The tab-sized renditions of those icons, which the build menu binds.
  await syncSiteCategoryThumbnails(
    path.join(path.dirname(opts.out), '../../frontend/src/assets/database/database-2024.json'),
    categoryIconsDest,
    path.join(imagesDir, '../category_thumb')
  );

  // Sync sprites into the served asset root. The DB references these by filename,
  // so they must travel together with the regenerated JSON. The frontend root is
  // the only one: the editor fetches it over HTTP and the server preview worker
  // reads it from the built frontend (preview-render-worker.ts resolveAssetBaseDir),
  // so a backend copy under assets/ would be a second 100 MB nobody reads.
  const assetDir = path.dirname(opts.out); // assets/database
  const frontendAssets = path.join(assetDir, '../../frontend/src/assets');
  await syncAssetDir(
    uiImageDir,
    path.join(frontendAssets, 'ui_image'),
    'ui_image',
    pinnedIconFiles,
    retainedMods.keepIcons
  );
  // The <img>-sized renditions of the ui_image set, kept in step with it
  // (icon-thumbnails.ts).
  await syncSiteIconThumbnails(
    path.join(frontendAssets, 'ui_image'),
    path.join(frontendAssets, 'ui_thumb')
  );
  // The editor's renditions of the same set, capped at what its canvas can
  // draw (canvas-art.ts). Sized from the database written above.
  await syncSiteCanvasArt(
    path.join(frontendAssets, 'ui_image'),
    path.join(frontendAssets, 'ui_canvas'),
    path.join(frontendAssets, 'database/database-2024.json')
  );
  await syncAssetDir(connectionDir, path.join(frontendAssets, 'connection_sprites'), 'connection_sprites');
  // The editor's copies of the connection sprites: same pixels, smaller files.
  await syncSiteConnectionCanvasArt(
    path.join(frontendAssets, 'connection_sprites'),
    path.join(frontendAssets, 'connection_canvas')
  );
  // The pieces cut from the icons of buildings that join to their own kind
  // (icon-parts.ts), from the icons just synced.
  await syncSiteIconParts(
    path.join(frontendAssets, 'ui_image'),
    path.join(frontendAssets, 'icon_parts')
  );
  // The skin and artwork renders the catalogue places (facade_image/), as WebP,
  // with their menu-sized renditions (skin-images.ts).
  await syncSiteSkinImages(
    facadeImageDir,
    renderedSkinIds,
    path.join(frontendAssets, 'skin_image'),
    path.join(frontendAssets, 'skin_thumb'),
    pixelsVisuallyEqual
  );
  // ui_image_facade/ is intentionally NOT synced: the game's inventory icons for
  // the same skins and artworks, which the site does not need while every one
  // has a render to make its thumbnail from (the report above names any without).

  // The art urls carry each directory's content hash (lib/src/generated/
  // asset-versions.ts); regenerate it so it lands in the same commit as the art.
  regenerateAssetVersions();
}

function normalizeDlcIds(raw: string[] | string | null | undefined): string[] {
  if (!raw) return [];
  if (typeof raw === 'string') return [raw];
  return raw.filter(Boolean);
}

// --- Terrain features (geysers, vents, volcanoes, fissures, oil reservoirs) ---
//
// These are natural map features, not buildings — the website carries them only
// as blueprint annotations ("this pump array sits on a chlorine vent"), so they
// get their own catalogue rather than an entry in `buildings`. Two sources, both
// from the game's own export:
//
//   1. geyser.json `geysers[]` — the 27 GeyserGeneric_* prefabs. GeyserGenericConfig
//      registers one prefab per geyser type, named after the type id, which is also
//      the ui_image/<id>.png filename.
//   2. entities.json — the features that are their own prefab rather than a
//      GeyserGeneric variant: everything tagged `GeyserFeature` (Niobium Volcano,
//      Tidal Spring, Thermal Gas Fissure) plus the Oil Reservoir, which predates
//      that tag and so carries none.
//   3. entities.json again — every entity tagged `Plant`, the tag
//      `EntityTemplates.ExtendEntityToBasicPlant` puts on each plant prefab
//      (crops, decor plants and trees alike; seeds, branches and harvested
//      produce are separate prefabs without it). Emitted as kind 'plant' into
//      the same catalogue: a wild Mealwood or an arbor tree is scenery a build
//      wraps around, exactly like a geyser, so it shares the annotation model
//      and differs only in what the editor shows for it (no active cell, no
//      neutronium base).
//
// Names come from po_string via each geyser's `nameStringKey`, or straight off the
// entity's `nameString` — rich-text markup intact, exactly like buildings and
// elements, since the frontend strips it at display time.

// Prefabs that are terrain features but carry no `GeyserFeature` tag.
const UNTAGGED_TERRAIN_PREFABS = ['OilWell'];
const TERRAIN_FEATURE_TAG = 'GeyserFeature';
const PLANT_TAG = 'Plant';
// Branch sub-entities (ForestTreeBranch, SpaceTreeBranch, SeaTreeBranch,
// VineBranch) carry the Plant tag too, but they grow on a parent plant at
// positions the game decides — annotating one on its own says nothing. The
// parent trunk is the palette entry; a wider footprint is the follow-up.
const PLANT_PART_SUFFIX = 'Branch';

function lookupGameString(
  englishStrings: Record<string, string>,
  key: string | null | undefined
): string {
  if (!key) return '';
  return englishStrings[key] ?? englishStrings['STRINGS.' + key] ?? '';
}

// Klei rich-text wrappers -> their inner text. Buildings and elements keep their
// markup in the database because the frontend re-resolves those names through
// GameStringService (which strips on load). Terrain features have no such lookup
// — the palette reads `name` straight off the catalogue — so they are stored
// already stripped rather than making every consumer remember to do it.
const RICH_TEXT_PATTERNS: RegExp[] = [
  /<color=#.+?>(.*?)<\/color>/gi,
  /<size=.+?>(.*?)<\/size>/gi,
  /<style=.+?>(.*?)<\/style>/gi,
  /<smallcaps>(.*?)<\/smallcaps>/gi,
  /<link=".+?">(.*?)<\/link>/gi,
];

function stripRichText(value: string): string {
  let result = value;
  for (const pattern of RICH_TEXT_PATTERNS) result = result.replace(pattern, '$1');
  return result.trim();
}

// The one cell a terrain feature actually acts on — where a geyser erupts, a
// volcano vents, a fissure emits. Not the whole footprint: the rest is scenery.
//
// The game exports no equivalent of a building's `areasOfEffect` for these, so
// the offsets are ours. They are NOT uniform: a volcano erupts from its middle,
// a geyser from the LEFT of its footprint.
//
// `geyserType.shape` splits them, straight from game data, with no name
// matching: shape 2 is every 3x3 volcano, shape 0 every 2x4 gas vent, shape 1
// every 4x2 liquid geyser (8 / 9 / 10 of the catalogue respectively).
const GEYSER_SHAPE_VOLCANO = 2;

// Volcano: the middle of its 3x3.
const TERRAIN_ACTIVE_TILE_VOLCANO = { x: 1, y: 1 };
// Geyser / vent: left column, one row up. Both geyser shapes (2x4 gas and 4x2
// liquid) are treated the same here — the left-hand rule was given for the 2x4
// gas vent and carried across to the liquid geysers, which have no separately
// stated offset.
const TERRAIN_ACTIVE_TILE_GEYSER = { x: 0, y: 1 };

// Prefabs outside geyser.json carry no shape, so they fall back to the volcano
// offset: that was the explicit instruction for the Thermal Gas Fissure, and it
// suits the rest of that group (the Niobium Volcano is a volcano; the Oil
// Reservoir and Tidal Spring do not erupt at all).
const TERRAIN_ACTIVE_TILE_DEFAULT = TERRAIN_ACTIVE_TILE_VOLCANO;

function terrainActiveTile(shape: number | null | undefined): {
  x: number;
  y: number;
} {
  return shape === GEYSER_SHAPE_VOLCANO
    ? { ...TERRAIN_ACTIVE_TILE_VOLCANO }
    : { ...TERRAIN_ACTIVE_TILE_GEYSER };
}

interface TerrainFeatureRecord {
  id: string;
  name: string;
  width: number;
  height: number;
  dlcIds: string[];
  kind: 'terrain' | 'plant';
  // Footprint-relative offset of the active cell, from the bottom-left anchor.
  // Terrain only: a plant acts on no cell, so the field is omitted for it.
  activeTile?: { x: number; y: number };
  // Flat-icon placement rect, from ui_image_rects.json (see UiImageRect). Omitted
  // when the export has no measurement for the prefab.
  uiImageRect?: UiImageRect;
}

function buildTerrainFeatures(
  dbDir: string,
  englishStrings: Record<string, string>,
  uiImageFiles: Set<string>,
  uiImageRects: Record<string, UiImageRect>,
  iconFile: (id: string) => string,
  missingIcons: string[],
  missingNames: string[],
  missingSources: string[]
): TerrainFeatureRecord[] {
  const features: TerrainFeatureRecord[] = [];
  const seen = new Set<string>();

  const add = (record: TerrainFeatureRecord) => {
    // geyser.json and entities.json overlap on the prefabs that appear in both
    // (e.g. the Niobium Volcano); first source wins, and geyser.json is richer.
    if (seen.has(record.id)) return;
    seen.add(record.id);
    if (!uiImageFiles.has(record.id)) missingIcons.push(record.id);
    if (!record.name) missingNames.push(record.id);
    // Attached here rather than per source, since the rect is keyed on the prefab
    // id and neither geyser.json nor entities.json carries one.
    const rect = uiImageRects[record.id];
    if (rect) record.uiImageRect = rect;
    else if (record.kind === 'plant') {
      // Not measured by the exporter (see plantIconRect); derived from the PNG.
      const png = readPngSize(iconFile(record.id));
      if (png) record.uiImageRect = plantIconRect(record.width, record.height, png);
    }
    features.push(record);
  };

  // A missing source file is an incomplete import, not a no-op: it silently
  // yields a partial (or empty) palette, which would then look like the export
  // simply has no geysers. Reported like po_string.json's absence is.
  const geyserFile = path.join(dbDir, 'geyser.json');
  if (!fs.existsSync(geyserFile)) missingSources.push('geyser.json');
  else
    for (const g of readJson<BGeyserFile2024>(geyserFile).geysers ?? [])
      add({
        id: g.id,
        // geyser.json writes the fully-qualified string id, `STRINGS.` prefix
        // included — unlike po_string's own keys, which the strings map prefixes
        // on the way in. Tolerate both rather than assuming either.
        name: stripRichText(lookupGameString(englishStrings, g.nameStringKey?.String)),
        width: g.width,
        height: g.height,
        dlcIds: normalizeDlcIds(g.geyserType?.requiredDlcIds),
        kind: 'terrain',
        activeTile: terrainActiveTile(g.geyserType?.shape),
      });

  const entitiesFile = path.join(dbDir, 'entities.json');
  if (!fs.existsSync(entitiesFile)) missingSources.push('entities.json');
  else
    for (const e of readJson<BEntitiesFile2024>(entitiesFile).entities ?? []) {
      const tags = (e.kPrefabID?.tags ?? []).map((t) => t.Name);
      const isTerrain =
        tags.indexOf(TERRAIN_FEATURE_TAG) !== -1 ||
        UNTAGGED_TERRAIN_PREFABS.indexOf(e.name) !== -1;
      const isPlant =
        !isTerrain && tags.indexOf(PLANT_TAG) !== -1 && !e.name.endsWith(PLANT_PART_SUFFIX);
      if (!isTerrain && !isPlant) continue;

      // Footprint: the exporter's own `width`/`height` when it wrote them (it
      // does for plants, from OccupyArea — the Arbor and Bonbon trees are
      // rendered whole, trunk plus branches, so their box is 3x3 where the
      // collider says 1x2), else the collider rounded. A feature with neither
      // still belongs in the palette — it just annotates a single cell. The
      // exporter's `footprintOffset` is not read: an annotation stores the
      // footprint's bottom-left cell, not the plant's own, so the offset
      // between the two never enters the site.
      const record: TerrainFeatureRecord = {
        id: e.name,
        name: stripRichText(e.nameString ?? ''),
        width: Math.max(1, e.width ?? Math.round(e.kBoxCollider2D?.x ?? 1)),
        height: Math.max(1, e.height ?? Math.round(e.kBoxCollider2D?.y ?? 1)),
        dlcIds: normalizeDlcIds(e.kPrefabID?.requiredDlcIds),
        kind: isPlant ? 'plant' : 'terrain',
      };
      if (isTerrain) record.activeTile = { ...TERRAIN_ACTIVE_TILE_DEFAULT };
      add(record);
    }

  features.sort((a, b) => a.id.localeCompare(b.id));
  return features;
}

// --- Receptacle items (seeds, eggs, pedestal items) ---
//
// A blueprint names what a farm tile grows or an incubator holds by prefab id
// (`SingleEntityReceptacle.requestedEntityTag`). These are not buildings, elements
// or terrain features, so they get a catalogue of their own: every id some
// building's `receptacle.acceptedEntities` names, with a display name and, for a
// seed, the plant it grows. The icon is ui_image/<id>.png, which the export
// already ships for every prefab with an inventory icon and the ui_image sync
// already carries (with its ui_thumb rendition).
export interface GameItemsReport {
  missingSources: string[];
  // Accepted by some receptacle but with no name anywhere in the export.
  missingNames: string[];
  // Accepted by some receptacle but with no ui_image PNG: the picker shows the
  // name alone.
  missingIcons: string[];
  // A seed whose plant is not in the terrain catalogue.
  seedsWithoutPlant: string[];
  // The same, for a seed SEEDS_OF_UNCATALOGUED_PLANTS names: expected, reported.
  knownSeedsWithoutPlant: string[];
  // Named there, but its plant is in the catalogue now: the entry is stale.
  staleSeedExceptions: string[];
}

// Seeds whose plant the terrain catalogue cannot hold yet. The catalogue takes
// the entities the game tags `Plant`, and the Wheezewort is not one of them
// (ColdBreatherConfig builds it by hand instead of through
// ExtendEntityToBasicPlant), so the export writes it no footprint and no icon
// rect. Such a seed is still offered and named; it only has no `plantId`. Any
// other seed without a plant fails the import, and so does an entry here whose
// plant has since been catalogued (remove it).
export const SEEDS_OF_UNCATALOGUED_PLANTS: ReadonlySet<string> = new Set(['ColdBreatherSeed']);

// A receptacle that accepts nearly every catalogued item (the shelf and the two
// pedestals) stores what it refuses instead of what it takes: `items` is the
// union of every receptacle's list, so the complement is exact, and the shelf's
// 411 ids become none. Whichever list is shorter is kept. Rewrites the
// buildings in place, after buildGameItems has read the full lists; returns the
// prefab ids it rewrote, for the report.
export function storeReceptaclesCompactly(buildings: any[], catalogueIds: string[]): string[] {
  const rewritten: string[] = [];
  for (const b of buildings) {
    const receptacle = b.settings?.receptacle;
    if (!Array.isArray(receptacle?.acceptedEntities)) continue;
    const accepted = new Set<string>(receptacle.acceptedEntities);
    const refused = catalogueIds.filter((id) => !accepted.has(id)).sort();
    if (refused.length >= accepted.size) continue;
    delete receptacle.acceptedEntities;
    receptacle.acceptsAllItemsExcept = refused;
    rewritten.push(b.prefabId);
  }
  return rewritten;
}

export function buildGameItems(
  acceptedIds: Iterable<string>,
  itemsFile: BItemsFile2024 | null,
  uiSpriteNames: Record<string, string | undefined>,
  uiImageFiles: Set<string>,
  plantIds: Set<string>,
  report: GameItemsReport
): BGameItem[] {
  const seeds = new Map((itemsFile?.seeds ?? []).filter(Boolean).map((i) => [i!.name, i!]));
  const eggs = new Map((itemsFile?.eggs ?? []).filter(Boolean).map((i) => [i!.name, i!]));

  const items: BGameItem[] = [];
  for (const id of [...new Set(acceptedIds)].sort((a, b) => a.localeCompare(b))) {
    const source = seeds.get(id) ?? eggs.get(id);
    const name = stripRichText(source?.nameString ?? '') || stripRichText(uiSpriteNames[id] ?? '');
    if (!name) report.missingNames.push(id);
    if (!uiImageFiles.has(id)) report.missingIcons.push(id);
    const item: BGameItem = {
      id,
      name: name || id,
      kind: seeds.has(id) ? 'seed' : eggs.has(id) ? 'egg' : 'item',
    };
    const plantId = seeds.get(id)?.plantableSeed?.plantId;
    if (item.kind === 'seed') {
      if (plantId && plantIds.has(plantId)) {
        item.plantId = plantId;
        if (SEEDS_OF_UNCATALOGUED_PLANTS.has(id)) report.staleSeedExceptions.push(id);
      } else if (SEEDS_OF_UNCATALOGUED_PLANTS.has(id)) report.knownSeedsWithoutPlant.push(id);
      else report.seedsWithoutPlant.push(id);
    }
    items.push(item);
  }
  return items;
}

// --- Building skins and artworks ---
//
// building_facades.json and artable_stages.json list the ids a blueprint stores
// under `BuildingFacade.CurrentFacade` and `Artable.CurrentStage`. One catalogue
// for both (permit ids are unique across the two files). A skin's `imageRect`
// is kept only when its render is on disk: the rect is a claim about that image
// (same invariant as uiImageRect), and the site draws a skin without one as the
// building's own icon.
export interface SkinsReport {
  missingSources: string[];
  // A skin for a building the database does not have. Left out of the catalogue.
  unknownPrefabs: string[];
  duplicateIds: string[];
  // `image` named, but the PNG is not in facade_image/.
  missingImages: string[];
  aspectMismatches: { id: string; off: number }[];
  // `image` without `imageRect`, the reverse, or a rect that is not four
  // finite numbers with a positive size.
  malformedRenders: string[];
  // No render in the export (neither `image` nor `imageRect`). Not a failure:
  // the exporter could not pose it, and the building keeps its own icon.
  withoutRender: string[];
}

export function buildSkins(
  facadesFile: BBuildingFacadesFile2024 | null,
  stagesFile: BArtableStagesFile2024 | null,
  buildingPrefabs: Set<string>,
  // Pixel size of facade_image/<id>.png, or null when the file is not there.
  renderSize: (id: string) => { x: number; y: number } | null,
  report: SkinsReport
): BBuildingSkin[] {
  const skins: BBuildingSkin[] = [];
  const seen = new Set<string>();

  const add = (
    permit: { id: string; prefabId: string; name: string; image?: string; imageRect?: UiImageRect },
    kind: 'facade' | 'artwork',
    quality: string | null | undefined
  ) => {
    // The id becomes a file name (skin_image/<id>.webp), so one that is not a
    // bare name never reaches a file operation.
    if (typeof permit?.id !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(permit.id) || permit.id.startsWith('.')) {
      report.duplicateIds.push(`invalid id ${JSON.stringify(permit?.id)}`);
      return;
    }
    if (seen.has(permit.id)) {
      report.duplicateIds.push(permit.id);
      return;
    }
    seen.add(permit.id);
    if (!buildingPrefabs.has(permit.prefabId)) {
      report.unknownPrefabs.push(`${permit.id} (${permit.prefabId})`);
      return;
    }
    const skin: BBuildingSkin = {
      id: permit.id,
      prefabId: permit.prefabId,
      name: stripRichText(permit.name ?? '') || permit.id,
      kind,
    };
    if (quality) skin.quality = quality;
    const rect = permit.imageRect;
    // No render at all is the exporter saying it could not pose the skin. A
    // render described by halves (an image with no rect, a rect with no image)
    // or by a rect that cannot place anything is a broken export, and must not
    // pass as the first case: that would drop a committed render in silence.
    const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
    if (!permit.image && rect == null) report.withoutRender.push(permit.id);
    else if (
      !permit.image ||
      rect == null ||
      !finite(rect.x) ||
      !finite(rect.y) ||
      !finite(rect.w) ||
      !finite(rect.h) ||
      rect.w <= 0 ||
      rect.h <= 0
    )
      report.malformedRenders.push(permit.id);
    else {
      const size = renderSize(permit.id);
      if (size == null) report.missingImages.push(permit.id);
      else {
        const off = rectAspectMismatch(rect, size);
        if (off != null && off >= UI_IMAGE_RECT_ASPECT_TOLERANCE)
          report.aspectMismatches.push({ id: permit.id, off });
        skin.imageRect = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
      }
    }
    skins.push(skin);
  };

  if (facadesFile == null) report.missingSources.push('building_facades.json');
  else for (const facade of facadesFile.facades ?? []) add(facade, 'facade', undefined);
  if (stagesFile == null) report.missingSources.push('artable_stages.json');
  else for (const stage of stagesFile.stages ?? []) add(stage, 'artwork', stage.quality);

  // By building, then as the export lists them (sorted by id), so one building's
  // skins sit together in the diff and in the picker.
  const order = new Map(skins.map((skin, index) => [skin.id, index]));
  skins.sort(
    (a, b) => a.prefabId.localeCompare(b.prefabId) || order.get(a.id)! - order.get(b.id)!
  );
  return skins;
}

// Element.State as emitted by the export -> ElementState int (lib/src/enums/element-state.ts).
// Same quirk as ConnectionType below, but only half the time: the export writes the enum's
// *name* for most solids ('Solid') and its raw numeric value for everything else ('5', '6',
// '20'). The numeric value carries flag bits above the phase, so the low 2 bits are the
// phase and the rest are masked off — that resolves all 212 U59 elements (32 gas, 52 liquid,
// 125 solid, 3 vacuum) and matches the 32 gases the export contract documents.
const ELEMENT_STATE_MASK = 3;

// ElementLoader.CopyEntryToElement applies these to every gas at load time, because
// gas.yaml ships without them. They are constants of the game, not of any one element.
const GAS_MAX_MASS = 1.8;
const GAS_DEFAULT_MASS = 1.0;

const ELEMENT_STATE_BY_NAME: { [name: string]: number } = {
  Vacuum: ElementState.Vacuum,
  Gas: ElementState.Gas,
  Liquid: ElementState.Liquid,
  Solid: ElementState.Solid,
};

function parseElementState(raw: string, unknown: Set<string>): number {
  const named = ELEMENT_STATE_BY_NAME[raw];
  if (named !== undefined) return named;

  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) {
    unknown.add(raw);
    return ElementState.Vacuum;
  }
  return numeric & ELEMENT_STATE_MASK;
}

// ConnectionType enum member name (as emitted by the U59 export) -> ConnectionType int
// (lib/src/enums/connection-type.ts). The export omits NONE(10) and LogicControlInput(12);
// MUX/DEMUX selector ports come through as plain "LogicInput". Offsets need no transform —
// the export's CellOffset convention already matches the website's internal coordinates.
const CONNECTION_TYPE_BY_NAME: { [name: string]: number } = {
  PowerInput: 0,
  PowerOutput: 1,
  GasInput: 2,
  GasOutput: 3,
  LiquidInput: 4,
  LiquidOutput: 5,
  LogicInput: 6,
  LogicOutput: 7,
  SolidInput: 8,
  SolidOutput: 9,
  LogicReset: 11,
  LogicRibbonInput: 13,
  LogicRibbonOutput: 14,
  HighEnergyParticleInput: 15,
  HighEnergyParticleOutput: 16,
};

type UtilityRecord = {
  offset: { x: number; y: number };
  type: number;
  isSecondary: boolean;
  direction?: string;
};

// Map the export's `utilities` array to the internal { type:int, offset, isSecondary } shape.
// Drops any port whose type name is unrecognised (none in U59) or whose offset is missing
// (none in U59 — null offsets were eliminated upstream), recording unknowns in the set.
// A radbolt output's `direction` is carried through when the export gives one, and left off
// the record otherwise, so every other port serialises exactly as before.
export function utilitiesRecord(
  b: BBuildingDef2024,
  unknownConnectionTypes: Set<string>
): UtilityRecord[] {
  const result: UtilityRecord[] = [];
  for (const u of b.utilities ?? []) {
    const type = CONNECTION_TYPE_BY_NAME[u.type];
    if (type === undefined) {
      unknownConnectionTypes.add(u.type);
      continue;
    }
    if (!u.offset) continue;
    result.push({
      offset: { x: u.offset.x, y: u.offset.y },
      type,
      isSecondary: !!u.isSecondary,
      ...(u.direction != null ? { direction: u.direction } : {}),
    });
  }
  return result;
}

// Intersection of the building's game tags with the export's roomConstraintTags
// vocabulary — the building's role(s) in the game's room system. Sorted so the
// committed JSON is deterministic.
function roomTagsRecord(b: BBuildingDef2024, roomTagVocabulary: Set<string>): string[] {
  return (b.tags ?? [])
    .map((t) => t.Name)
    .filter((name) => roomTagVocabulary.has(name))
    .sort();
}

// prefabId -> overlay tint used as the conduit-content blob's outline colour
// (BlueprintItemWire.drawPixi). OniExtract2024 does not export this tint (no field on
// BBuildingDef2024), so it is recovered from the legacy converter's last output,
// `git show aaa378b0^:assets/database/database.json` (deleted the day after 2024 rendering
// went live, d69a160a..aaa378b0). Only prefabs with sceneLayer 3 (GasConduits) or 5
// (LiquidConduits) actually draw a blob outline today; the rest are carried for parity with
// the legacy table and in case a future consumer reads backColor for them. Prefabs the
// legacy export genuinely shipped white (sensors, overflow/preferential-flow segments,
// ribbon reader/writer, the two *HighWattage bridge variants) are intentionally omitted, not
// an oversight — see the recovered table above vs. this one.
// Prefabs with no legacy record (added after 2024-06-21) are assigned by family analogy and
// flagged for manual in-game confirmation: HighPressure{Gas,Liquid}Conduit(Bridge) take
// their non-high-pressure sibling's colour; WireRubber(Bridge) takes Wire's.
export const BACK_COLOR_BY_PREFAB: { [prefabId: string]: number } = {
  ContactConductivePipeBridge: 0xd3d5d7,
  GasConduitBridge: 0xd3d5d7,
  GasConduit: 0xd3d5d7,
  GasConduitRadiant: 0xe6e678,
  HEPBridgeTile: 0xd3d5d7,
  InsulatedGasConduit: 0xe6b671,
  InsulatedLiquidConduit: 0xe6b671,
  LiquidConduitBridge: 0xd3d5d7,
  LiquidConduit: 0xd3d5d7,
  LiquidConduitRadiant: 0xe6e678,
  LogicRibbonBridge: 0xd3d5d7,
  LogicRibbon: 0xd3d5d7,
  LogicWireBridge: 0xe3bee3,
  LogicWire: 0xe3bee3,
  SolidConduitBridge: 0x8f551c,
  SolidConduit: 0x8f551c,
  TravelTube: 0xd3d5d7,
  TravelTubeWallBridge: 0xd3d5d7,
  WireBridge: 0xb65d5a,
  Wire: 0xb65d5a,
  HighWattageWire: 0xb65d5a,
  WireRefinedBridge: 0xb65d5a,
  WireRefined: 0xb65d5a,
  WireRefinedHighWattage: 0xb65d5a,
  // No legacy record — family analogy, unverified in-game:
  HighPressureGasConduitBridge: 0xd3d5d7,
  HighPressureGasConduit: 0xd3d5d7,
  HighPressureLiquidConduitBridge: 0xd3d5d7,
  HighPressureLiquidConduit: 0xd3d5d7,
  WireRubberBridge: 0xb65d5a,
  WireRubber: 0xb65d5a,
};

// Rocket modules flip, and only flip. The game exports every module as
// PermittedRotations.Unrotatable (0) -- true to its own placement flow, where a module
// is picked from the rocket-platform screen and never rotated by hand. The Blueprints
// mod places them from a blueprint instead and lets them mirror: its RocketModuleVisual
// returns PermittedRotations.FlipH from GetAllowedRotations(), and a module in a
// .blueprint carries orientation 0 or FlipH (5). So this is a manual override in the
// family of BACK_COLOR_BY_PREFAB: the export's value is right for the game and wrong for
// what a blueprint can hold. With it the editor's rotate action cycles
// Neutral -> FlipH on a module, exactly as the mod does, and a flipped module imported
// from a file is one the editor could have produced.
const ROCKET_MODULE_PERMITTED_ROTATIONS = PermittedRotations.FlipH;

// buildMenuCategories.categoryName of the tab the rocket modules are listed under.
const ROCKETRY_CATEGORY_NAME = 'rocketry';

// The build-menu subcategory the rocket modules are filed under. The game has none for
// them -- they live on the rocket-platform screen, not in PLANORDER -- so this one is the
// site's own, and the frontend gives it a localized title.
export const ROCKET_MODULE_SUBCATEGORY = 'rocketmodules';

// The game's subcategory for a plan entry that names none (its
// PlanScreen.DEFAULT_SUBCATEGORY). Its BUILDMENUTITLE string is empty.
export const UNCATEGORIZED_SUBCATEGORY = 'uncategorized';

export interface BuildMenuItemRecord {
  category: number;
  buildingId: string;
  // The game's subcategory id, e.g. "ladders", "tiles", "pumps". Not unique across
  // categories ("pipes" is under plumbing and ventilation), so a consumer grouping by it
  // keys on category *and* subcategory. Entries stay in plan order, which is also how
  // the game orders a category's subcategories: by where each first appears.
  subcategory: string;
}

// The flat build menu from the export's dict of plan-order pairs, then the rocket
// modules. Missing categories and menu prefabs with no building are pushed onto the
// caller's report arrays, which feed the import's problem count.
export function convertBuildMenuItems(input: {
  pairsByCategory: { [categoryName: string]: BBuildingSubcategoryPair2024[] };
  categoryNameToId: Map<string, number>;
  buildingPrefabs: Set<string>;
  hiddenPrefabs: Set<string>;
  rocketModuleMenu: string[];
  rocketModulePrefabs: Set<string>;
  missingCategories: string[];
  missingMenuBuildings: string[];
}): { items: BuildMenuItemRecord[]; hidden: string[]; unsubcategorized: string[] } {
  const items: BuildMenuItemRecord[] = [];
  const hidden: string[] = [];
  const unsubcategorized: string[] = [];

  for (const [categoryName, pairs] of Object.entries(input.pairsByCategory)) {
    const categoryId = input.categoryNameToId.get(categoryName.toLowerCase());
    if (categoryId === undefined) {
      input.missingCategories.push(categoryName);
      continue;
    }
    for (const pair of pairs) {
      if (!input.buildingPrefabs.has(pair.Key)) input.missingMenuBuildings.push(pair.Key);
      // Deprecated buildings stay in `buildings` -- a blueprint that already contains one
      // must still load, render and be deletable -- but they must not be offered here.
      // buildingAndSubcategoryDataPairs is plan order, and plan order is not menu
      // reachability: the game filters separately on BuildingDef.Deprecated, so several of
      // these hold a PLANORDER position they can never be built from.
      if (input.hiddenPrefabs.has(pair.Key)) {
        hidden.push(pair.Key);
        continue;
      }
      let subcategory = (pair.Value ?? '').trim();
      if (subcategory === '') {
        unsubcategorized.push(pair.Key);
        subcategory = UNCATEGORIZED_SUBCATEGORY;
      }
      items.push({ category: categoryId, buildingId: pair.Key, subcategory });
    }
  }

  // The modules' build menu. PLANORDER never lists them (the game offers them on the
  // rocket-platform screen instead), so without this a module can be imported but
  // never placed. They go under the game's own rocketry tab, after its PLANORDER
  // entries, in the module screen's order: engines, crew, nosecones, then tanks and
  // cargo. Deliberately NOT filtered on showInBuildMenu -- every module has it false,
  // because that flag is about the plan menu this list exists to supplement.
  const rocketryCategoryId = input.categoryNameToId.get(ROCKETRY_CATEGORY_NAME);
  if (input.rocketModuleMenu.length > 0 && rocketryCategoryId === undefined)
    input.missingCategories.push(ROCKETRY_CATEGORY_NAME);
  if (rocketryCategoryId !== undefined)
    for (const id of input.rocketModuleMenu) {
      if (!input.rocketModulePrefabs.has(id)) continue; // reported by the caller
      if (input.hiddenPrefabs.has(id)) {
        hidden.push(id);
        continue;
      }
      items.push({
        category: rocketryCategoryId,
        buildingId: id,
        subcategory: ROCKET_MODULE_SUBCATEGORY,
      });
    }

  return { items, hidden, unsubcategorized };
}

// The attachment model, as the site stores it: which hardpoint tag a building sits on,
// which hardpoints it offers, and -- for rocket modules -- the numbers a stack is
// judged by. Offsets pass through untransformed: they are from the building's origin
// cell (bottom row, column floor((width-1)/2)), which is exactly BlueprintItem.position.
function attachmentRecord(b: BBuildingDef2024): any {
  const record: any = {};
  if (b.attachableTo) {
    record.attachableTo = b.attachableTo;
    record.attachablePosition = {
      x: b.attachablePosition?.x ?? 0,
      y: b.attachablePosition?.y ?? 0,
    };
  }
  if (b.attachPoints?.length)
    record.attachPoints = b.attachPoints.map((point) => ({
      offset: { x: point.offset.x, y: point.offset.y },
      tag: point.tag,
    }));
  if (b.isRocketModule)
    record.rocketModule = {
      burden: b.rocketModulePerformance?.burden ?? 0,
      enginePower: b.rocketModulePerformance?.enginePower ?? 0,
      fuelKilogramPerDistance: b.rocketModulePerformance?.fuelKilogramPerDistance ?? 0,
      buildConditions: [...(b.moduleBuildConditions ?? [])],
      ...(b.rocketEngineCluster?.maxHeight != null
        ? { engineMaxHeight: b.rocketEngineCluster.maxHeight }
        : {}),
    };
  return record;
}

// Units the export uses for IUserControlledCapacity. The settings catalogue turns
// each into a suffix, so one it has never seen must fail the import rather than
// render as a bare number.
export const KNOWN_CAPACITY_UNITS = ['kg', 'Critters', 'Radbolts'];

// The Key each Blueprints Expanded fact belongs to. A fact is written only on a
// building whose copies carry that Key (`blueprintDataKeys`): the export
// describes components on buildings the mod's handlers skip as well, and the
// site reads a fact's presence as "this Key can be created here". The Key list
// itself is not stored; every visitor downloads the database.
export const SETTING_FACT_KEYS = {
  thresholdSwitch: 'IThresholdSwitch',
  filterable: 'Filterable',
  spaceHeater: 'SpaceHeater',
  activationRange: 'IActivationRangeTarget',
  turboMode: 'ITurboModeControl',
  suitLocker: 'SuitLocker',
  receptacle: 'SingleEntityReceptacle',
} as const;

// What an import learns about the settings while converting the buildings.
export interface SettingsImportContext {
  englishStrings: Record<string, string>;
  unknownCapacityUnits: Set<string>;
  // "<prefab>: <unit>" for a threshold stored in a unit the site cannot show.
  unknownThresholdUnits: Set<string>;
}

// A label from the game's strings for a `STRINGS.*` key the export emitted, without
// markup or the colon the side screens end their captions with. Empty when the key is
// absent or not in po_string (another mod's string): the site then keeps its own label.
function settingLabel(englishStrings: Record<string, string>, key: string | undefined): string {
  return stripRichText(lookupGameString(englishStrings, key)).replace(/\s*:\s*$/, '');
}

// The buildingData Keys a copy of this building carries, as the mod's handlers
// decide it. Read at import time only.
export function blueprintDataKeysOf(b: BBuildingDef2024): string[] {
  return (b.blueprintDataKeys ?? []).filter((key) => typeof key === 'string' && key);
}

// The hand-kept tables the site falls back on (and still uses for the storage
// filter) must name only Keys the building's copies carry. Checked here, where
// the Key lists are, because they are not stored: a table entry for a Key the
// mod never writes would offer a row it ignores. A Key named after the prefab
// itself (the logic sensors' own handlers) counts as carried, and a building
// the export lists no Keys for is not judged.
export function handTableKeyProblems(defs: BBuildingDef2024[]): string[] {
  const carriedBy = new Map(
    defs
      .map((b) => [b.name, blueprintDataKeysOf(b)] as const)
      .filter(([, keys]) => keys.length)
      .map(([prefabId, keys]) => [prefabId, new Set([...keys, prefabId])])
  );
  const problems: string[] = [];
  const check = (table: string, prefabId: string, key: string) => {
    const carried = carriedBy.get(prefabId);
    if (carried != null && !carried.has(key)) problems.push(`${table}: ${prefabId} ${key}`);
  };
  for (const [prefabId, keys] of Object.entries(CREATABLE_SETTINGS))
    for (const key of Object.keys(keys)) check('CREATABLE_SETTINGS', prefabId, key);
  for (const prefabId of Object.keys(THRESHOLD_SENSORS)) check('THRESHOLD_SENSORS', prefabId, 'IThresholdSwitch');
  for (const prefabId of Object.keys(FILTERABLE_BUILDINGS)) check('FILTERABLE_BUILDINGS', prefabId, 'Filterable');
  for (const prefabId of TREE_FILTERABLE_BUILDINGS)
    check('TREE_FILTERABLE_BUILDINGS', prefabId, 'TreeFilterable');
  return problems;
}

// Which user settings the completed building accepts, and their ranges. Passed
// through as exported, under one `settings` key so the building record does not grow
// a top-level optional per setting; omitted entirely when the building has none.
//
// The Blueprints Expanded facts (OniExtract2024 #30) are trimmed to what the site
// reads -- lib/src/b-export/b-building.ts BuildingSettingsInfo is the contract -- and
// their label keys are resolved to English here, since the settings panel shows
// catalogue labels as they are and has no per-key string lookup.
export function settingsRecord(b: BBuildingDef2024, ctx: SettingsImportContext): any {
  const { englishStrings, unknownCapacityUnits } = ctx;
  const settings: any = {};
  if (b.prioritizable) settings.prioritizable = true;
  if (b.userNameable) settings.userNameable = true;
  if (b.door)
    settings.door = {
      doorType: b.door.doorType,
      hasComplexUserControls: b.door.hasComplexUserControls === true,
      allowAutoControl: b.door.allowAutoControl === true,
    };
  if (b.valve) settings.valve = { conduitType: b.valve.conduitType, maxFlow: b.valve.maxFlow };
  if (b.limitValve)
    settings.limitValve = {
      conduitType: b.limitValve.conduitType,
      maxLimitKg: b.limitValve.maxLimitKg,
      displayUnitsInsteadOfMass: b.limitValve.displayUnitsInsteadOfMass === true,
    };
  if (b.userControlledCapacity) {
    const capacity = b.userControlledCapacity;
    if (KNOWN_CAPACITY_UNITS.indexOf(capacity.units) === -1)
      unknownCapacityUnits.add(`${b.name}: ${capacity.units}`);
    settings.userControlledCapacity = {
      minCapacity: capacity.minCapacity,
      maxCapacity: capacity.maxCapacity,
      wholeValues: capacity.wholeValues === true,
      units: capacity.units,
      source: capacity.source,
    };
  }

  const carried = new Set(blueprintDataKeysOf(b));
  const keyFor = (fact: keyof typeof SETTING_FACT_KEYS) => carried.has(SETTING_FACT_KEYS[fact]);
  if (b.thresholdSwitch && keyFor('thresholdSwitch')) {
    const threshold = b.thresholdSwitch;
    // An omitted unit is the exporter saying it does not know this sensor (a mod's):
    // the site shows that one as a bare number. A unit it names but the site has no
    // display for must fail the import, like an unknown capacity unit.
    if (threshold.storedUnit && !(threshold.storedUnit in STORED_UNIT_DISPLAY))
      ctx.unknownThresholdUnits.add(`${b.name}: ${threshold.storedUnit}`);
    const valueName = settingLabel(englishStrings, threshold.valueNameKey);
    settings.thresholdSwitch = {
      ...(threshold.storedUnit ? { storedUnit: threshold.storedUnit } : {}),
      rangeMin: threshold.rangeMin,
      rangeMax: threshold.rangeMax,
      defaultThreshold: threshold.defaultThreshold,
      defaultActivateAbove: threshold.defaultActivateAboveThreshold === true,
      ...(valueName ? { valueName } : {}),
    };
  }
  if (b.filterable?.elementState && keyFor('filterable'))
    settings.filterable = { elementState: b.filterable.elementState };
  if (b.spaceHeater && keyFor('spaceHeater'))
    settings.spaceHeater = {
      minPowerWatts: b.spaceHeater.minPowerWatts,
      maxPowerWatts: b.spaceHeater.maxPowerWatts,
      defaultPowerWatts: b.spaceHeater.defaultPowerWatts,
      sliderShown: b.spaceHeater.sliderShown === true,
    };
  if (b.activationRange && keyFor('activationRange')) {
    const range = b.activationRange;
    const activateLabel = settingLabel(englishStrings, range.activateLabelKey);
    const deactivateLabel = settingLabel(englishStrings, range.deactivateLabelKey);
    settings.activationRange = {
      minValue: range.minValue,
      maxValue: range.maxValue,
      wholeNumbers: range.wholeNumbers === true,
      defaultActivateValue: range.defaultActivateValue,
      defaultDeactivateValue: range.defaultDeactivateValue,
      ...(activateLabel ? { activateLabel } : {}),
      ...(deactivateLabel ? { deactivateLabel } : {}),
    };
  }
  if (b.turboMode && keyFor('turboMode'))
    settings.turboMode = {
      defaultOn: b.turboMode.defaultOn === true,
      powerWatts: b.turboMode.powerWatts,
      turboPowerWatts: b.turboMode.turboPowerWatts,
    };
  if (b.suitLocker && keyFor('suitLocker'))
    settings.suitLocker = {
      defaultIsConfigured: b.suitLocker.defaultIsConfigured === true,
      defaultIsWaitingForSuit: b.suitLocker.defaultIsWaitingForSuit === true,
    };
  // `treeFilterable` is not carried: the storage-filter picker still reads the
  // hand-kept TREE_FILTERABLE_BUILDINGS, and the import checks that table
  // against the Keys instead (handTableKeyProblems). Add it back with the
  // reader that uses it.
  if (b.receptacle && keyFor('receptacle'))
    settings.receptacle = {
      type: b.receptacle.type,
      direction: b.receptacle.direction,
      rotatable: b.receptacle.rotatable === true,
      ...(b.receptacle.plantedWild ? { plantedWild: true } : {}),
      acceptedEntities: [...(b.receptacle.acceptedEntities ?? [])].sort(),
    };
  return Object.keys(settings).length ? { settings } : {};
}

function buildingRecord(
  b: BBuildingDef2024,
  unknownViewModes: Set<string>,
  connectable: boolean,
  connectionScale: { x: number; y: number },
  unknownConnectionTypes: Set<string>,
  roomTagVocabulary: Set<string>,
  // The export's own rect, or the pinned one when the icon is pinned (PINNED_ICONS).
  uiImageRect: UiImageRect | undefined,
  settingsContext: SettingsImportContext
): any {
  const iconParts = iconPartsRecord(b.name, uiImageRect) ?? [];
  return {
    name: b.nameString, // rich-text display name (legacy stored rich-text here too)
    prefabId: b.name, // plain id / lookup key
    kanimPrefix: b.name + '_',
    textureName: b.name, // flat-icon key -> ui_image/<key>.png
    uiImage: b.name, // explicit flat-icon reference for the render-collapse phase
    isTile: b.isFoundation || b.isKAnimTile,
    // Kept separate from the render-oriented isTile: only true foundations bound
    // rooms (isKAnimTile alone marks wires/pipes, which must not).
    isFoundation: b.isFoundation,
    isUtility: b.isUtility,
    isBridge: false, // not present in 2024 export
    dragBuild: b.dragBuild,
    deprecated: b.deprecated === true,
    debugOnly: b.debugOnly === true,
    backColor: BACK_COLOR_BY_PREFAB[b.name] ?? 0xffffff,
    sizeInCells: { x: b.widthInCells, y: b.heightInCells },
    sceneLayer: b.sceneLayer,
    objectLayer: b.objectLayer,
    permittedRotations: b.isRocketModule
      ? ROCKET_MODULE_PERMITTED_ROTATIONS
      : b.permittedRotations,
    viewMode: overlayFromViewMode(b.viewMode, unknownViewModes),
    // The export carries no tileable flags. They are set for the buildings whose
    // icon is drawn in pieces (icon-parts.ts): the sides a piece is hidden on.
    tileableLeftRight: iconParts.some(
      (p) => p.hideWhenConnected === 'left' || p.hideWhenConnected === 'right'
    ),
    tileableTopBottom: iconParts.some(
      (p) => p.hideWhenConnected === 'up' || p.hideWhenConnected === 'down'
    ),
    connectionSprites: connectable,
    connectionScale,
    dlcIds: normalizeDlcIds(b.kPrefabID?.requiredDlcIds),
    roomTags: roomTagsRecord(b, roomTagVocabulary),
    ...(b.mod ? { mod: b.mod, modTitle: b.modTitle } : {}),
    ...(b.offlineMerged ? { offlineMerged: true } : {}),
    // Optional flat-icon placement (cells, footprint-relative). Passed through from the
    // export when present; absent ⇒ renderer stretches the icon to the footprint (legacy).
    ...(uiImageRect ? { uiImageRect } : {}),
    ...(iconParts.length ? { iconParts } : {}),
    buildLocationRule: b.buildLocationRule,
    utilities: utilitiesRecord(b, unknownConnectionTypes),
    ...(b.areasOfEffect?.length ? { areasOfEffect: b.areasOfEffect } : {}),
    ...attachmentRecord(b),
    ...settingsRecord(b, settingsContext),
    uiScreens: [],
    sprites: { groupName: 'all sprites', spriteNames: [] }, // flat icon: no atlas sprites
    materialCategory: b.materialCategory ?? [],
    materialMass: b.materialMass ?? [],
  };
}

if (require.main === module) {
  convertExport2024(parseArgs(process.argv.slice(2))).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
