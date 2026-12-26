import {
  BniWorldNote,
  BuildableElement,
  CameraService,
  MARKER_URLS,
  MarkerName,
  NOTE_ICON_TILE_FRACTION,
  noteBadgeColor,
  noteMarkerSprite,
  noteOverlayAlpha,
} from "../../../../../lib/index";
import { DrawPixi } from "./draw-pixi";

// The editor's world-note layer. Which sprite a note draws as, in what colour
// and at what size is shared with the export snapshots and the server-side
// preview worker (lib/src/drawing/note-markers.ts); what lives here is the
// per-frame rendering — texture caching, sprite pooling and the selection
// ring, none of which a one-shot render needs.

// One resolved marker (position + sprite + tint), indexed like the raw notes.
interface PreparedMarker {
  x: number;
  y: number;
  marker: MarkerName;
  color: number;
  alpha: number;
}

// A marker's texture never changes at runtime, so each is resolved once per
// DrawPixi instance (module-level, keyed by marker name) rather than
// per-overlay-instance or per-note: the live overlay and the export snapshots
// share them. Created the first time a note draws as that marker, not up
// front: there are 25 (the note, three element states, 21 symbols), 256 px
// each and about 400 KB together, and most blueprints show none or one.
const textureCache = new WeakMap<DrawPixi, Partial<Record<MarkerName, any>>>();
function markerTexture(drawPixi: DrawPixi, name: MarkerName): any {
  let textures = textureCache.get(drawPixi);
  if (textures == null) {
    textures = {};
    textureCache.set(drawPixi, textures);
  }
  return (textures[name] ??= drawPixi.getNewBaseTexture(
    MARKER_URLS[name] ?? MARKER_URLS.note,
  ));
}

// Renders world-note marker sprites above buildings: a single Graphics for
// the selection ring (recomputed per frame for the camera transform) plus
// pooled, per-frame-scaled marker sprites (create-once, mutate-per-frame —
// the same pattern as DrawMiniUi / the scissors-tool cursor).
export class DrawNotesOverlay {
  // The export and thumbnail containers sort by zIndex, unlike the editor's
  // stage: over the buildings and their ports (at most 200), as in the editor.
  static readonly OVER_BUILDINGS_Z = 1e6;

  private container: any;
  private graphics: any;
  private sprites: any[] = [];
  private lastNotes: BniWorldNote[] | null = null;
  private prepared: PreparedMarker[] = [];

  // `parent` defaults to the live app stage (the editor canvas and the
  // forceSize embed route both render there via the drawAll ticker loop).
  // The off-screen export snapshots (updateThumbnail/saveImages) pass their
  // own scratch `exportCamera.container` instead, since that's the container
  // actually captured to a texture — the app stage is never in that render.
  constructor(
    private drawPixi: DrawPixi,
    parent: any = drawPixi.pixiApp.stage,
  ) {
    this.container = drawPixi.getNewContainer();
    this.graphics = drawPixi.getNewGraphics();
    this.container.addChild(this.graphics);
    // Added after the room overlay/blueprint items, so notes sit on top of
    // everything (the game's front-most layer — in front of buildings).
    this.container.zIndex = DrawNotesOverlay.OVER_BUILDINGS_Z;
    parent.addChild(this.container);
  }

  clear() {
    if (!this.container.visible) return;
    this.container.visible = false;
    this.graphics.clear();
  }

  // Ask for the marker images these notes use without drawing them. For the
  // editor while its note layer is hidden: an export draws the notes all the
  // same, and captures its picture at once, so a marker first asked for then
  // would be missing from it.
  private requestedFor: BniWorldNote[] | null = null;
  requestMarkers(notes: BniWorldNote[] | null | undefined) {
    if (notes == null || notes === this.requestedFor) return;
    this.requestedFor = notes;
    const resolve = (tag: number) => BuildableElement.getElementByTag(tag);
    for (const note of notes)
      markerTexture(this.drawPixi, noteMarkerSprite(note, resolve));
  }

  draw(
    notes: BniWorldNote[] | null | undefined,
    camera: CameraService,
    selected?: BniWorldNote | null,
  ) {
    if (notes == null || notes.length === 0) {
      this.clear();
      this.lastNotes = notes ?? null;
      return;
    }

    this.container.visible = true;
    this.graphics.clear();

    const resolve = (tag: number) => BuildableElement.getElementByTag(tag);

    if (notes !== this.lastNotes) {
      this.lastNotes = notes;
      this.prepared = notes.map((n) => {
        const c = noteBadgeColor(n, resolve);
        return {
          x: n.x,
          y: n.y,
          marker: noteMarkerSprite(n, resolve),
          color: c.color,
          alpha: c.alpha,
        };
      });
      this.syncSprites();
    }

    const zoom = camera.currentZoom;
    const offset = camera.cameraOffset;
    const size = NOTE_ICON_TILE_FRACTION * zoom;

    for (let i = 0; i < this.prepared.length; i++) {
      const note = this.prepared[i];
      // Cell centre, matching BlueprintItem.drawPixi's +0.5 convention.
      const screenX = (note.x + offset.x + 0.5) * zoom;
      const screenY = (offset.y - note.y + 0.5) * zoom;

      // Highlight ring behind the marker for the note being edited.
      if (selected != null && selected.x === note.x && selected.y === note.y) {
        this.graphics.lineStyle(Math.max(2, 0.07 * zoom), 0xffffff, 1);
        this.graphics.drawCircle(screenX, screenY, size * 0.62);
      }

      const sprite = this.sprites[i];
      if (sprite != null) {
        // Computed fresh every frame (never cached into `prepared`, unlike
        // marker/color above): the current overlay can change without the
        // note array itself changing, and this same overlay can otherwise be
        // reused unchanged across several export passes (saveImages draws
        // one shared instance per selected overlay).
        const overlayAlpha = noteOverlayAlpha(
          notes[i],
          camera.overlay,
          resolve,
        );
        sprite.texture = markerTexture(this.drawPixi, note.marker);
        sprite.tint = note.color;
        sprite.alpha = note.alpha * overlayAlpha;
        sprite.width = size;
        sprite.height = size;
        sprite.x = screenX;
        sprite.y = screenY;
      }
    }
  }

  // One marker sprite per note, indexed like this.prepared. The pool is never
  // truncated: entries beyond the current note count are hidden (kept for
  // reuse) so sprites never leak as orphaned container children when the
  // note set shrinks.
  private syncSprites() {
    for (let i = 0; i < this.prepared.length; i++) {
      let sprite = this.sprites[i];
      if (sprite == null) {
        sprite = this.drawPixi.getSpriteFrom(
          markerTexture(this.drawPixi, this.prepared[i].marker),
        );
        sprite.anchor.set(0.5, 0.5);
        this.container.addChild(sprite);
        this.sprites[i] = sprite;
      }
      sprite.visible = true;
    }
    for (let i = this.prepared.length; i < this.sprites.length; i++)
      this.sprites[i].visible = false;
  }
}
