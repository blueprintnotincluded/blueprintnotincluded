// Standalone child process that renders blueprint preview images with the
// node Canvas + PIXI stack. Runs out-of-process because pixi-shim installs
// DOM globals and decoded textures accumulate RSS — neither belongs in the
// API process. Textures are loaded per render (only the ids the blueprint
// references): preloading the full registered set costs ~400MB RSS, which
// OOM-killed the whole container on small prod instances. Spawned lazily by
// PreviewImageService and killed again after an idle period.
//
// IPC protocol (advanced serialization — the parent forks with
// serialization: 'advanced' so Buffers cross the channel natively, no base64).
// The master crosses as raw RGBA pixels: no PNG encode here, no PNG decode in
// the parent — sharp ingests the raw buffer directly.
//   parent -> worker: { type: 'render', requestId, mdb, size, blueprintId, itemCount,
//                       distinctPrefabs }
//   `mdb` is the blueprint's stored data plus `rocketInterior` (the habitat
//   module to draw the rocket-interior facade for, or null) and
//   `rocketInteriorOrigin` — see PreviewController.loadRenderData.
//   worker -> parent: { type: 'ready' }
//                     { type: 'rendered', requestId, raw: Buffer, width, height, timings }
//                     { type: 'error', requestId, message }
//
// CLI: `node preview-render-worker.js --smoke` renders a built-in fixture and
// exits 0/1 — run inside the deploy image to validate native deps + assets.
import * as fs from 'fs';
import * as path from 'path';
import * as v8 from 'v8';

import {
  Blueprint as SharedBlueprint,
  ImageSource,
  BuildableElement,
  BuildMenuCategory,
  BuildMenuItem,
  BSpriteInfo,
  SpriteInfo,
  BSpriteModifier,
  SpriteModifier,
  BBuilding,
  OniItem,
  MdbBlueprint,
  Vector2,
  CameraService,
  ConnectionHelper,
  Overlay,
  Display,
  TerrainFeature,
  BTerrainFeature,
  BuildingSkin,
  BBuildingSkinsCatalogue,
  MARKER_URLS,
  MarkerName,
  NOTE_ICON_TILE_FRACTION,
  noteBadgeColor,
  noteMarkerSprite,
  drawTerrainFeature,
  terrainIconUrl,
  drawDigCells,
  DIG_AT_REST_ALPHA,
  drawPlanningShape,
  RocketInteriorPlacement,
  isRocketInteriorModule,
  isRocketInteriorCell,
  placeRocketInterior,
  buildRocketInteriorScenery,
  expandBoundsForRocketInterior,
  rocketBackdropGeometry,
  rocketBackdropImageUrls,
  placeSprite,
  drawVignetteBands,
  stableSortChildren,
} from '../../../lib';
import { PixiNodeUtil } from '../pixi-node-util';
import { startMemoryHeartbeat } from './memory-heartbeat';
import { resolveMaxRssMb } from './render-memory';

const REPO_ROOT = path.resolve(__dirname, '../../..');

// The renderer resolves the relative asset urls the shared lib registers
// ('assets/ui_image/…', 'assets/images/…', 'assets/connection_sprites/…').
// The frontend asset root is the only copy of the art (the backend `assets/`
// holds the database, not sprites): in the production container that is the
// built frontend at app/public, in a dev checkout it is frontend/src.
function resolveAssetBaseDir(): string {
  const candidates = [path.join(REPO_ROOT, 'app/public'), path.join(REPO_ROOT, 'frontend/src')];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'assets/images'))) return candidate;
  }
  throw new Error(
    'preview-render-worker: no asset root with assets/images found (looked in app/public, frontend/src)'
  );
}

function initSharedLib() {
  const raw = fs.readFileSync(path.join(REPO_ROOT, 'assets/database/database-2024.json'), 'utf8');
  const json = JSON.parse(raw);

  ImageSource.init();
  BuildableElement.init();
  BuildableElement.load(json.elements as BuildableElement[]);
  BuildMenuCategory.init();
  BuildMenuCategory.load(json.buildMenuCategories as BuildMenuCategory[]);
  BuildMenuItem.init();
  BuildMenuItem.load(json.buildMenuItems as BuildMenuItem[]);
  SpriteInfo.init();
  SpriteInfo.load(json.uiSprites as BSpriteInfo[]);
  SpriteModifier.init();
  SpriteModifier.load(json.spriteModifiers as BSpriteModifier[]);
  OniItem.init();
  OniItem.load(json.buildings as BBuilding[]);
  TerrainFeature.init();
  TerrainFeature.load(json.terrainFeatures as BTerrainFeature[]);
  // A building wearing a skin draws the skin's art (BlueprintItem.skin). Loading
  // the catalogue registers one URL per skin; a file is decoded only when a
  // blueprint being rendered uses it (collectImageIds).
  BuildingSkin.init();
  BuildingSkin.load(json.skins as BBuildingSkinsCatalogue);
}

function rssMb(): number {
  return Math.round(process.memoryUsage().rss / (1024 * 1024));
}

function logRss(label: string) {
  console.log(`preview-render-worker: ${label} rss=${rssMb()}MB`);
}

// Every image id a render of this blueprint can request. Static walk of the
// texture consumers (DrawPart.prepareSprite, SpriteInfo.getTexture,
// drawPixiUtility) so only these files are decoded — preloading the full
// registered set costs ~400MB RSS and OOM-kills small prod instances.
interface CollectedImages {
  /** Every image id this render can request. */
  ids: Set<string>;
  /**
   * The subset drawn as whole images, which are the only ones safe to scale.
   * Atlas images are addressed by pixel rectangles (SpriteInfo.uvMin/uvSize)
   * that scaling would silently invalidate, so they decode at native size.
   */
  flatIconIds: Set<string>;
}

function collectImageIds(blueprint: SharedBlueprint): CollectedImages {
  const imageIds = new Set<string>();
  const flatIconIds = new Set<string>();
  for (const item of blueprint.blueprintItems) {
    for (const part of item.drawParts) {
      if (part.flatIconId) {
        imageIds.add(part.flatIconId);
        flatIconIds.add(part.flatIconId);
      } else if (part.spriteModifier) {
        const spriteInfo = SpriteInfo.getSpriteInfo(part.spriteModifier.spriteInfoName);
        if (spriteInfo?.imageId) imageIds.add(spriteInfo.imageId);
      }
    }
    for (const connection of item.oniItem.utilityConnections ?? []) {
      const connectionSprite = ConnectionHelper.getConnectionSprite(connection);
      const spriteInfo =
        connectionSprite && SpriteInfo.getSpriteInfo(connectionSprite.spriteInfoId);
      if (spriteInfo?.imageId) imageIds.add(spriteInfo.imageId);
    }
  }
  return { ids: imageIds, flatIconIds };
}

// Off with PREVIEW_ICON_DOWNSCALE=0, which restores native-resolution decodes.
const ICON_DOWNSCALE = process.env.PREVIEW_ICON_DOWNSCALE !== '0';

/**
 * The resolution every flat building icon is held at.
 *
 * One number, applied on first load, rather than a per-render cap derived
 * from the blueprint's zoom. A per-render cap is tempting -- a large base
 * only needs ~45px icons -- but it only ever ratchets upward, and this worker
 * is long-lived and renders blueprints of every size. One zoomed-in blueprint
 * pulls its icons to the ceiling and they stay there, so the steady state of
 * a per-render cap *is* this, reached a few renders later and with a
 * re-decode path, a resident-resolution map and a texture-replacement rule to
 * maintain. Measured, the two are within 4% of each other on a warm worker
 * once the cache has seen a mix of sizes.
 *
 * 256 is what MIN_FRAME_CELLS licenses: with the cell pitch capped at
 * masterSize / 6 = 200px, a 256px icon is never upscaled. Without that floor
 * a lone 1x1 building draws a cell at 400px and 256 would be a visible 1.56x
 * upscale.
 *
 * The whole 1,369-icon catalogue at this size is ~109MB, against ~419MB at
 * native -- and that total is the real bound, since a long-lived worker
 * eventually sees most of it.
 */
const ICON_MAX_PX = Number(process.env.PREVIEW_ICON_MAX_CAP ?? 256) || 256;

/**
 * Fewest cells a preview ever frames, which is what bounds the cell pitch:
 * masterSize / MIN_FRAME_CELLS is the largest a cell can be drawn.
 *
 * Zoom was derived from the blueprint's extent with no upper bound, so a small
 * blueprint was magnified past what its art holds -- the icons carry ~201px
 * per cell at the median, and a 3-cell frame asks for 400. A single-battery
 * blueprint rendered at 377x624 from a 250x415 source, blurrier than the PNG
 * on disk. The space the floor leaves is filled by the cell grid already
 * composited into the transparent regions.
 */
const MIN_FRAME_CELLS = Number(process.env.PREVIEW_MIN_FRAME_CELLS ?? 6) || 6;

// Items drawn per rasterize batch. 0 renders the whole blueprint in one pass,
// which is what this did before batching existed.
//
// Smaller batches are monotonically better on both axes, not a trade: the
// 8,612-item blueprint rasterizes in 1.65s at 421MB peak RSS with batches of
// 25, against 2.8s and 461MB with batches of 4,000. The curve is flat below
// ~100 though, so going lower buys nothing and pays for more batch
// boundaries.
const RASTER_CHUNK_SIZE = (() => {
  // Not `Number(...) || 100`: 0 is the documented single-pass escape hatch and
  // would be swallowed by the falsy check along with NaN.
  const configured = Number(process.env.PREVIEW_RASTER_CHUNK ?? 100);
  if (!Number.isFinite(configured) || configured < 0) return 100;
  if (configured === 0) return 0;
  // The batch loop steps `offset` by this value while slice/fill truncate
  // their indices, so a fraction desynchronizes the two: 0.5 runs the loop
  // twice per item with every other batch empty (still building a container
  // and rendering it), and 1e-9 runs it until the render times out. Nothing
  // between 0 and 1 is a batch size anyone means, so it takes the default
  // rather than being clamped to 1.
  const whole = Math.floor(configured);
  return whole >= 1 ? whole : 100;
})();

// Decode the given textures if they are not already resident. Missing or
// unregistered files get a 1x1 transparent placeholder instead of failing the
// whole render: node PIXI cannot load textures lazily (sync getBaseTexture),
// and a handful of legacy ui sprites may be absent without affecting
// blueprint rendering. Returns the number of placeholders used.
async function ensureTextures(
  pixi: PixiNodeUtil,
  baseDir: string,
  collected: CollectedImages
): Promise<number> {
  let missing = 0;
  for (const key of collected.ids) {
    if (ImageSource.isTextureLoaded(key)) continue;
    try {
      const imageUrl = ImageSource.getUrl(key)!;
      // Flat icons are capped; atlases decode whole (see CollectedImages).
      const cap = ICON_DOWNSCALE && collected.flatIconIds.has(key) ? ICON_MAX_PX : undefined;
      const baseTexture = await pixi.getImageFromCanvas(path.join(baseDir, imageUrl), cap);
      ImageSource.setBaseTexture(key, baseTexture);
    } catch {
      missing++;
      ImageSource.setBaseTexture(key, pixi.getNewBaseRenderTexture({ width: 1, height: 1 }));
    }
  }
  if (missing > 0)
    console.warn(`preview-render-worker: ${missing} textures missing, using placeholders`);
  return missing;
}

// Marker textures for world notes, decoded on first use and kept for the life
// of the worker. Unlike building art these are a fixed set of 17 small icons
// that most blueprints draw from, so they are not worth re-resolving per
// render — and they are not ImageSource-registered ids, so ensureTextures
// cannot carry them.
const markerTextures = new Map<MarkerName, any>();

async function getMarkerTexture(
  pixi: PixiNodeUtil,
  baseDir: string,
  marker: MarkerName
): Promise<any> {
  let texture = markerTextures.get(marker);
  if (texture === undefined) {
    let baseTexture;
    try {
      baseTexture = await pixi.getImageFromCanvas(path.join(baseDir, MARKER_URLS[marker]));
    } catch {
      console.warn(`preview-render-worker: note marker ${marker} missing, using placeholder`);
      baseTexture = pixi.getNewBaseRenderTexture({ width: 1, height: 1 });
    }
    // A whole-image Texture, not the BaseTexture: PIXI.Sprite.from cannot
    // auto-detect a BaseTexture as a source and throws on it.
    texture = pixi.getNewTextureWhole(baseTexture);
    markerTextures.set(marker, texture);
  }
  return texture;
}

// Terrain icon textures, decoded on first use and kept for the life of the
// worker — one flat icon per feature prefab. Like markerTextures, these are
// not ImageSource-registered ids, so ensureTextures cannot carry them.
const terrainTextures = new Map<string, any>();

async function getTerrainTexture(pixi: PixiNodeUtil, baseDir: string, url: string): Promise<any> {
  let texture = terrainTextures.get(url);
  if (texture === undefined) {
    let baseTexture;
    try {
      baseTexture = await pixi.getImageFromCanvas(path.join(baseDir, url));
    } catch {
      console.warn(`preview-render-worker: terrain icon ${url} missing, using placeholder`);
      baseTexture = pixi.getNewBaseRenderTexture({ width: 1, height: 1 });
    }
    // A whole-image Texture, not the BaseTexture — see getMarkerTexture.
    texture = pixi.getNewTextureWhole(baseTexture);
    terrainTextures.set(url, texture);
  }
  return texture;
}

// Terrain annotations (geysers, vents, volcanoes): the same footprint outline
// and icon placement the editor overlay and the client-side export/thumbnail
// snapshots draw (lib/src/drawing/terrain-markers.ts), with no selection
// state — a one-shot render never has a selection. Drawn above buildings and
// below world-note pins, so a note is never hidden behind a geyser's art.
async function drawTerrainFeatures(
  pixi: PixiNodeUtil,
  baseDir: string,
  blueprint: SharedBlueprint,
  camera: CameraService
): Promise<void> {
  if (blueprint.terrainFeatures.length === 0) return;

  const container = pixi.getNewContainer();
  // Above blueprintItems (which top out at ZIndex.BuildingUse) but below the
  // world-note pins container's 1e6.
  container.zIndex = 5e5;
  camera.container.addChild(container);

  const graphics = pixi.getNewGraphics();
  container.addChild(graphics);

  const zoom = camera.currentZoom;
  const offset = camera.cameraOffset;

  for (const feature of blueprint.terrainFeatures) {
    const known = TerrainFeature.getFeature(feature.id);
    const width = known != null ? known.width : 1;
    const height = known != null ? known.height : 1;

    // Cell coords are bottom-left anchored and y-up; screen is y-down, so the
    // top edge of the footprint is the anchor plus its height.
    const left = (feature.x + offset.x) * zoom;
    const top = (offset.y - feature.y - height + 1) * zoom;

    const sprite = pixi.getSpriteFrom(
      await getTerrainTexture(pixi, baseDir, terrainIconUrl(feature))
    );
    container.addChild(sprite);
    drawTerrainFeature(
      graphics,
      sprite,
      left,
      top,
      width * zoom,
      height * zoom,
      zoom,
      known?.uiImageRect
    );
  }
}

// World-note pins, drawn on top of the buildings — the same markers the editor
// canvas and the client-side export snapshots draw, so a blueprint's card
// shows the annotations its author placed. Sizing and colour come from the
// shared note-marker rules; the selection ring and sprite pooling the editor
// overlay does are per-frame concerns a one-shot render has no use for.
async function drawWorldNotes(
  pixi: PixiNodeUtil,
  baseDir: string,
  blueprint: SharedBlueprint,
  camera: CameraService
): Promise<void> {
  if (blueprint.worldNotes.length === 0) return;

  const container = pixi.getNewContainer();
  // Above every building: blueprint items top out at ZIndex.BuildingUse.
  container.zIndex = 1e6;
  camera.container.addChild(container);

  const zoom = camera.currentZoom;
  const offset = camera.cameraOffset;
  const size = NOTE_ICON_TILE_FRACTION * zoom;
  const resolve = (tag: number) => BuildableElement.getElementByTag(tag);

  for (const note of blueprint.worldNotes) {
    const marker = noteMarkerSprite(note, resolve);
    const badge = noteBadgeColor(note, resolve);
    const sprite = pixi.getSpriteFrom(await getMarkerTexture(pixi, baseDir, marker));
    sprite.anchor.set(0.5, 0.5);
    sprite.tint = badge.color;
    sprite.alpha = badge.alpha;
    sprite.width = size;
    sprite.height = size;
    // Cell centre, matching BlueprintItem.drawPixi's +0.5 convention.
    sprite.x = (note.x + offset.x + 0.5) * zoom;
    sprite.y = (offset.y - note.y + 0.5) * zoom;
    container.addChild(sprite);
  }
}

// Planning Tool shapes, drawn over the notes as they are in the editor and the
// client-side exports (lib/src/drawing/planning-markers.ts).
function drawPlanningShapes(
  pixi: PixiNodeUtil,
  blueprint: SharedBlueprint,
  camera: CameraService
): void {
  if (blueprint.planningToolShapes.length === 0) return;

  const graphics = pixi.getNewGraphics();
  // Above the world-note pins container's 1e6.
  graphics.zIndex = 1e6 + 1;
  camera.container.addChild(graphics);

  const zoom = camera.currentZoom;
  const originX = camera.cameraOffset.x * zoom;
  const originY = camera.cameraOffset.y * zoom;
  for (const plan of blueprint.planningToolShapes)
    drawPlanningShape(graphics, plan, zoom, originX, originY);
}

// Backdrop art for the rocket-interior facade (star field, moon, vignette,
// door), decoded on first use and kept for the life of the worker — a fixed
// set of six images, like the note markers. Not ImageSource-registered ids,
// so ensureTextures cannot carry them.
const backdropTextures = new Map<string, any>();

async function getBackdropTexture(pixi: PixiNodeUtil, baseDir: string, url: string): Promise<any> {
  let texture = backdropTextures.get(url);
  if (texture === undefined) {
    let baseTexture;
    try {
      baseTexture = await pixi.getImageFromCanvas(path.join(baseDir, url));
    } catch {
      console.warn(`preview-render-worker: backdrop image ${url} missing, using placeholder`);
      baseTexture = pixi.getNewBaseRenderTexture({ width: 1, height: 1 });
    }
    // A whole-image Texture, not the BaseTexture — see getMarkerTexture.
    texture = pixi.getNewTextureWhole(baseTexture);
    backdropTextures.set(url, texture);
  }
  return texture;
}

// The rocket-interior facade, drawn before (so under) the blueprint: the
// landed backdrop, then the habitat module's fixed interior aligned on the
// blueprint's control station. Same geometry as the editor overlay
// (lib/src/drawing/rocket-backdrop.ts) and the same building art as the
// blueprint itself — the hull is a throwaway Blueprint of real BlueprintItems
// drawn through drawPixi with its own camera. Both layers are composited into
// the render texture and released before the blueprint's batches run.
async function drawRocketInterior(
  pixi: PixiNodeUtil,
  baseDir: string,
  placement: RocketInteriorPlacement,
  camera: CameraService,
  size: number,
  renderTexture: any
): Promise<void> {
  const geometry = rocketBackdropGeometry(
    placement,
    { zoom: camera.currentZoom, offsetX: camera.cameraOffset.x, offsetY: camera.cameraOffset.y },
    { width: size, height: size }
  );
  for (const url of rocketBackdropImageUrls()) await getBackdropTexture(pixi, baseDir, url);
  const sprite = (placed: { url: string }) => pixi.getSpriteFrom(backdropTextures.get(placed.url));

  // Back to front: star layers, moon, vignette (sprite + the black bands that
  // continue it to the frame's edge).
  const backdrop = pixi.getNewContainer();
  for (const layer of geometry.stars) {
    const s = sprite(layer);
    placeSprite(s, layer);
    backdrop.addChild(s);
  }
  const moon = sprite(geometry.moon);
  placeSprite(moon, geometry.moon);
  backdrop.addChild(moon);
  const vignette = sprite(geometry.vignette);
  placeSprite(vignette, geometry.vignette);
  backdrop.addChild(vignette);
  const bands = pixi.getNewGraphics();
  drawVignetteBands(bands, geometry.vignetteBands, geometry.vignette.alpha);
  backdrop.addChild(bands);
  pixi.pixiApp.renderer.render(backdrop, renderTexture, false);
  backdrop.destroy({ children: true });

  // The hull. Its own camera so its items land in their own sortable
  // container; the door is a plain sprite under everything else in it.
  const hullContainer = pixi.getNewContainer();
  hullContainer.sortableChildren = true;
  const hullCamera = new CameraService(hullContainer);
  hullCamera.setHardZoom(camera.currentZoom);
  hullCamera.cameraOffset = camera.cameraOffset;
  hullCamera.overlay = camera.overlay;
  hullCamera.display = camera.display;
  const door = sprite(geometry.door);
  placeSprite(door, geometry.door);
  door.zIndex = -1e6;
  hullContainer.addChild(door);

  const scenery = buildRocketInteriorScenery(placement);
  await ensureTextures(pixi, baseDir, collectImageIds(scenery));
  for (const item of scenery.blueprintItems) item.cameraChanged(hullCamera);
  for (const item of scenery.blueprintItems) item.drawPixi(hullCamera, pixi);
  stableSortChildren(hullContainer);
  pixi.pixiApp.renderer.render(hullContainer, renderTexture, false);
  for (const item of scenery.blueprintItems) {
    item.utilitySprites = [];
    item.destroy();
    for (const part of item.drawParts) {
      part.sprite = null;
      part.isReady = false;
    }
    item.drawParts.length = 0;
  }
  hullContainer.destroy({ children: true });
}

// Dig cells: the same hatched regions the editor and the client-side exports
// draw (lib/src/drawing/dig-markers.ts). Composited on their own, after the
// rocket hull and before the first building batch, so they land under the
// buildings as they do everywhere at rest: a capture carries a dig on every
// empty cell of its selection, and over the art the hatch would cover the
// whole picture.
function drawDigCommands(
  pixi: PixiNodeUtil,
  blueprint: SharedBlueprint,
  camera: CameraService,
  renderTexture: any
): void {
  if (blueprint.digCommands.length === 0) return;
  const zoom = camera.currentZoom;
  const graphics = pixi.getNewGraphics();
  drawDigCells(
    graphics,
    blueprint.digCommands,
    zoom,
    camera.cameraOffset.x * zoom,
    camera.cameraOffset.y * zoom,
    DIG_AT_REST_ALPHA
  );
  pixi.pixiApp.renderer.render(graphics, renderTexture, false);
  graphics.destroy();
}

interface RenderTimings {
  importMs: number;
  texturesMs: number;
  rasterizeMs: number;
  extractMs: number;
  /**
   * Highest RSS seen across the render's phase boundaries. Sampled there
   * rather than on a timer because the rasterize loop is synchronous — a
   * timer never gets a turn, so it would report the idle figure and call it
   * a peak.
   */
  peakRssMb: number;
}

// Pixel geometry of the render: the size of one cell, and where cell (0,0)'s
// corner lands. Lets a consumer (the preview variant deriver) draw a grid at
// the blueprint's real pitch instead of a decorative fixed-size one.
export interface PreviewFraming {
  tileSize: number;
  offsetPx: { x: number; y: number };
}

interface MasterPixels {
  /** Non-premultiplied RGBA, size*size*4 bytes — sharp raw input format. */
  raw: Buffer;
  width: number;
  height: number;
  framing: PreviewFraming;
  timings: RenderTimings;
}

// Deterministic fit-to-content framing — same camera rules as the historic
// thumbnail path (~1.5 tiles padding, content centered on a square canvas)
// but without the integer zoom flooring so framing is resolution-independent.
async function renderMaster(
  pixi: PixiNodeUtil,
  assetBaseDir: string,
  mdb: MdbBlueprint,
  size: number
): Promise<MasterPixels> {
  let peakRssMb = rssMb();
  const sampleRss = () => {
    peakRssMb = Math.max(peakRssMb, rssMb());
  };

  const importStart = Date.now();
  const blueprint = new SharedBlueprint();
  blueprint.importFromMdb(mdb);
  if (blueprint.blueprintItems.length === 0) throw new Error('empty blueprint');

  const texturesStart = Date.now();
  sampleRss();
  await ensureTextures(pixi, assetBaseDir, collectImageIds(blueprint));

  // The facade is framed with the blueprint: a rocket blueprint's items sit
  // inside the hull, and the whole hull has to be in the picture.
  const { rocketInterior, rocketInteriorOrigin } = mdb as {
    rocketInterior?: unknown;
    rocketInteriorOrigin?: unknown;
  };
  const placement = isRocketInteriorModule(rocketInterior)
    ? placeRocketInterior(
        rocketInterior,
        blueprint,
        isRocketInteriorCell(rocketInteriorOrigin) ? rocketInteriorOrigin : null
      )
    : null;

  const rasterizeStart = Date.now();
  sampleRss();
  const [topLeft, bottomRight] = expandBoundsForRocketInterior(
    blueprint.getBoundingBox(),
    placement
  );
  const totalTileSize = new Vector2(bottomRight.x - topLeft.x + 3, bottomRight.y - topLeft.y + 3);
  // Never fewer cells than MIN_FRAME_CELLS, which is the same thing as never
  // drawing a cell larger than size / MIN_FRAME_CELLS.
  const maxTotalSize = Math.max(MIN_FRAME_CELLS, totalTileSize.x, totalTileSize.y);
  const tileSize = size / maxTotalSize;
  // Centre the content in the (square) frame. Generalises the previous pair of
  // axis comparisons: when the frame is exactly the longer extent this is the
  // same offset, and it also handles a frame widened by the floor.
  const cameraOffset = new Vector2(-topLeft.x + 1, bottomRight.y + 1);
  cameraOffset.x += (maxTotalSize - totalTileSize.x) / 2;
  cameraOffset.y += (maxTotalSize - totalTileSize.y) / 2;

  const exportCamera = new CameraService(pixi.getNewContainer());
  exportCamera.setHardZoom(tileSize);
  exportCamera.cameraOffset = cameraOffset;
  exportCamera.overlay = Overlay.Base;
  exportCamera.display = Display.solid;
  const baseRenderTexture = pixi.getNewBaseRenderTexture({ width: size, height: size });
  const renderTexture = pixi.getNewRenderTexture(baseRenderTexture);

  // Tileables first, for every item: updateTileables inspects an item's
  // neighbours, so it cannot be interleaved with a draw order that only has
  // part of the blueprint in hand.
  blueprint.blueprintItems.forEach(item => item.updateTileables(blueprint));
  // Then depth, which drawPixi would otherwise resolve lazily per item — it
  // has to be known up front because it is what the draw order sorts on.
  blueprint.blueprintItems.forEach(item => item.cameraChanged(exportCamera));

  // The rocket-interior facade goes under everything, so it is composited
  // first — on its own, before the first batch.
  if (placement != null)
    await drawRocketInterior(pixi, assetBaseDir, placement, exportCamera, size, renderTexture);
  drawDigCommands(pixi, blueprint, exportCamera, renderTexture);

  // Rasterize in depth-ordered batches, compositing each into the same render
  // texture and releasing it before building the next.
  //
  // One container for the whole blueprint meant every item's PIXI display
  // objects had to be live simultaneously: ~35KB an item on a real base
  // (several drawParts each — tileable variants, connection sprites, port
  // sprites), so 8,612 items is ~300MB of JS heap against the worker's 256MB
  // ceiling, and it aborts with "Reached heap limit" rather than failing.
  // Batching makes the live set a function of the batch, not the blueprint.
  //
  // Correctness rests on the sort: with items in ascending depth and batches
  // composited in order, the painter's result is what one sorted container
  // produced. Items of equal depth keep their relative order across a batch
  // boundary too, because an earlier batch is always drawn first.
  const ordered = [...blueprint.blueprintItems].sort((a, b) => a.depth - b.depth);
  const chunkSize = RASTER_CHUNK_SIZE > 0 ? RASTER_CHUNK_SIZE : ordered.length;
  // `ordered` is now the only handle on the items, so a drawn batch can be
  // released. Nothing below reads blueprintItems — the bounding box is already
  // resolved, and the terrain/note passes work off their own arrays.
  blueprint.blueprintItems = [];

  // Utility ports are added to the *camera* container at zIndex 200, above
  // every building, so they cannot be composited with the batch that created
  // them — a later batch's buildings would paint over them. They are lifted
  // out of each batch and drawn in the overlay pass below.
  const utilityLayer = pixi.getNewContainer();
  utilityLayer.sortableChildren = true;
  utilityLayer.zIndex = 200;

  for (let offset = 0; offset < ordered.length; offset += chunkSize) {
    const chunk = ordered.slice(offset, offset + chunkSize);
    const chunkContainer = pixi.getNewContainer();
    chunkContainer.sortableChildren = true;
    exportCamera.container = chunkContainer;

    for (const item of chunk) item.drawPixi(exportCamera, pixi);
    // addChild re-parents, so this both rescues the sprites and takes them out
    // of the batch that is about to be destroyed.
    for (const item of chunk)
      for (const sprite of item.utilitySprites ?? [])
        if (sprite != null) utilityLayer.addChild(sprite);

    pixi.pixiApp.renderer.render(chunkContainer, renderTexture, false);
    // texture/baseTexture default to false here, so the shared decoded
    // textures survive; only this batch's display objects go.
    chunkContainer.destroy({ children: true });

    // Destroying the container is not enough on its own: a destroyed PIXI
    // object is still a live JS object, and every one of them is still
    // reachable from the item that made it (item.container,
    // drawPart.sprite). Until those references go, nothing is collected and
    // batching saves exactly nothing — which is what a first attempt at this
    // measured.
    for (const item of chunk) {
      // Already re-parented into utilityLayer, and item.destroy() would
      // destroy them out from under the overlay pass.
      item.utilitySprites = [];
      item.destroy();
      for (const part of item.drawParts) {
        part.sprite = null;
        part.isReady = false;
      }
      // The imported graph is per-item too and nothing reads it after the
      // item is drawn.
      item.drawParts.length = 0;
    }
    // Release the batch's items themselves; `ordered` is the only remaining
    // reference.
    ordered.fill(null as any, offset, offset + chunk.length);
  }

  // Everything that belongs above the buildings, in one final pass: ports
  // (200), terrain annotations (5e5), world notes (1e6), then Planning Tool
  // shapes (1e6 + 1).
  const overlayContainer = pixi.getNewContainer();
  overlayContainer.sortableChildren = true;
  exportCamera.container = overlayContainer;
  overlayContainer.addChild(utilityLayer);
  await drawTerrainFeatures(pixi, assetBaseDir, blueprint, exportCamera);
  await drawWorldNotes(pixi, assetBaseDir, blueprint, exportCamera);
  drawPlanningShapes(pixi, blueprint, exportCamera);
  pixi.pixiApp.renderer.render(overlayContainer, renderTexture, false);

  // Raw RGBA straight out of getImageData (non-premultiplied): no PNG encode.
  // The old toDataURL path (full zlib encode + base64 + JSON IPC + re-decode
  // in the parent) was pure overhead — the master is consumed once and thrown
  // away.
  const extractStart = Date.now();
  sampleRss();
  const pixels: Uint8ClampedArray = pixi.pixiApp.renderer.plugins.extract.pixels(renderTexture);
  const raw = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  sampleRss();

  // Each batch destroyed itself as it was composited; this is the overlay
  // pass, which is all that is still standing.
  exportCamera.container.destroy({ children: true });
  baseRenderTexture.destroy();
  renderTexture.destroy();
  global.gc && global.gc();

  return {
    raw,
    width: size,
    height: size,
    // Pixel position of cell (0,0)'s corner: screenX = (cellX + offset.x) *
    // zoom, screenY = (offset.y - cellY) * zoom (BlueprintItem.drawPixi's own
    // convention), each evaluated at cellX = cellY = 0.
    framing: {
      tileSize,
      offsetPx: { x: cameraOffset.x * tileSize, y: cameraOffset.y * tileSize },
    },
    timings: {
      importMs: texturesStart - importStart,
      texturesMs: rasterizeStart - texturesStart,
      rasterizeMs: extractStart - rasterizeStart,
      extractMs: Date.now() - extractStart,
      peakRssMb,
    },
  };
}

// Minimal blueprint exercising every texture path: a flat-icon building
// (Battery), a tileable atlas-backed tile, a connectable (Wire, 16 bitmask
// sprites), a building with utility ports (LiquidPump), and a terrain
// annotation (Cool Steam Vent) to exercise drawTerrainFeatures. Rendered by
// `--smoke` to validate the deployed image end-to-end.
const SMOKE_FIXTURE: MdbBlueprint = {
  blueprintItems: [
    { id: 'Battery', position: new Vector2(0, 0) },
    { id: 'Tile', position: new Vector2(2, 0) },
    { id: 'Tile', position: new Vector2(3, 0) },
    { id: 'Wire', position: new Vector2(2, 1), connections: 3 },
    { id: 'Wire', position: new Vector2(3, 1), connections: 1 },
    { id: 'LiquidPump', position: new Vector2(0, 3) },
  ],
  terrainFeatures: [{ id: 'GeyserGeneric_steam', x: 5, y: 0 }],
};

// Render the fixture and exit 0/1. Run inside the built prod image (ideally
// under a prod-like memory cap) to validate what unit tests cannot: the
// canvas native binding, the on-disk asset layout, and the memory envelope.
async function runSmokeTest(pixi: PixiNodeUtil, assetBaseDir: string) {
  const blueprint = new SharedBlueprint();
  blueprint.importFromMdb(SMOKE_FIXTURE);
  const missing = await ensureTextures(pixi, assetBaseDir, collectImageIds(blueprint));
  if (missing > 0) throw new Error(`smoke: ${missing} fixture textures missing from asset root`);

  const { raw, width, height } = await renderMaster(pixi, assetBaseDir, SMOKE_FIXTURE, 1200);
  // The fixture covers a meaningful share of the frame; an all-placeholder
  // render (blank/transparent output) is the failure this guards against.
  let opaque = 0;
  for (let i = 3; i < raw.length; i += 4) if (raw[i] > 0) opaque++;
  const coverage = opaque / (width * height);
  if (coverage < 0.05)
    throw new Error(`smoke: render suspiciously empty (${(coverage * 100).toFixed(2)}% coverage)`);
  logRss(`smoke render ok (${(coverage * 100).toFixed(1)}% pixel coverage)`);
}

async function main() {
  const smoke = process.argv.includes('--smoke');
  if (!smoke && !process.send)
    throw new Error('preview-render-worker must be forked with an IPC channel');

  // Resolved (and logged) up front — including under --smoke, so the deploy
  // image check in CI shows the cap the production container will run with.
  const { maxRssMb, detail } = resolveMaxRssMb();
  // heap_size_limit is what --max-old-space-size actually produced. Logged
  // because the ceiling is the difference between a render that finishes and
  // one that aborts the process, and until now it was only inferable.
  const heapLimitMb = Math.round(v8.getHeapStatistics().heap_size_limit / (1024 * 1024));
  console.log(`preview-render-worker: ${detail}, v8 heap limit ${heapLimitMb}MB`);

  initSharedLib();
  const pixi = new PixiNodeUtil({ forceCanvas: true, preserveDrawingBuffer: true });
  const assetBaseDir = resolveAssetBaseDir();

  // Safety net for image ids collectImageIds missed: PixiNodeUtil throws here
  // by design ("all textures should be preloaded"); in this worker a warning
  // plus a blank placeholder beats failing the whole render.
  pixi.getNewBaseTexture = (url: string) => {
    console.warn(`preview-render-worker: texture not preloaded, using placeholder: ${url}`);
    return pixi.getNewBaseRenderTexture({ width: 1, height: 1 });
  };

  if (smoke) {
    await runSmokeTest(pixi, assetBaseDir);
    process.exit(0);
  }

  // Loaded textures accumulate across renders (ImageSource caches per image
  // id), so a long-lived worker serving many distinct blueprints drifts back
  // toward the full-preload footprint. Once RSS crosses the cap, exit between
  // renders: the parent re-forks on the next request (~1s cold start) and the
  // container never approaches the cgroup memory limit.
  let rendersInFlight = 0;

  process.on('message', async (message: any) => {
    if (!message || message.type !== 'render') return;
    const { requestId, mdb, size, blueprintId, itemCount, distinctPrefabs } = message;
    // Announced *before* the render, because a render that exhausts the heap
    // aborts the process and never gets to log anything afterwards. Without
    // this line a crash is anonymous and the id has to be reconstructed from
    // Mongo — which is exactly how this bug had to be investigated.
    const label =
      `${blueprintId ?? 'unknown'}` +
      ` (${itemCount ?? '?'} items, ${distinctPrefabs ?? '?'} prefabs)`;
    console.log(`preview-render-worker: rendering ${label} request ${requestId} rss=${rssMb()}MB`);
    rendersInFlight++;
    try {
      let reply: object;
      let phases = '';
      try {
        const { raw, width, height, framing, timings } = await renderMaster(
          pixi,
          assetBaseDir,
          mdb,
          size
        );
        reply = { type: 'rendered', requestId, raw, width, height, framing, timings };
        phases =
          ` import=${timings.importMs}ms textures=${timings.texturesMs}ms` +
          ` rasterize=${timings.rasterizeMs}ms extract=${timings.extractMs}ms` +
          ` peakRss=${timings.peakRssMb}MB`;
      } catch (e) {
        reply = { type: 'error', requestId, message: e instanceof Error ? e.message : String(e) };
      }
      // Wait for the IPC channel to flush the reply: process.exit in the
      // recycle check below would otherwise drop a still-queued message.
      await new Promise<void>(resolve => process.send!(reply, () => resolve()));
      logRss(`handled request ${requestId} ${label}${phases}`);
    } finally {
      rendersInFlight--;
    }
    const currentRssMb = rssMb();
    if (rendersInFlight === 0 && currentRssMb > maxRssMb) {
      console.log(`preview-render-worker: rss ${currentRssMb}MB over ${maxRssMb}MB cap, recycling`);
      process.exit(0);
    }
  });

  process.send!({ type: 'ready' });
  logRss('ready');
  // Self-diagnosing: a cap at or under the idle footprint makes the recycle
  // below fire after every render regardless of accumulation. On a 512MB
  // instance that is the standing state (cap 192MB, idle ~211MB) and it is
  // accepted deliberately -- raising the cap to keep the worker warm measured
  // as peak RSS 232MB -> 297MB, i.e. 82% -> 95% of the container, to save a
  // fork. Logged because it was previously invisible and had to be inferred.
  const idleRssMb = rssMb();
  if (idleRssMb >= maxRssMb) {
    console.warn(
      `preview-render-worker: idle rss ${idleRssMb}MB is at/over the ${maxRssMb}MB recycle` +
        ` cap — this worker will exit after every render (a fork per render).` +
        ` Expected on small instances; override with PREVIEW_WORKER_MAX_RSS_MB.`
    );
  }
  startMemoryHeartbeat('preview-render-worker');
}

main().catch(e => {
  console.error('preview-render-worker failed to start:', e);
  process.exit(1);
});
