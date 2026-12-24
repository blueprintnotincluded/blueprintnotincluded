import { SpriteModifier } from './sprite-modifier';
import { SpriteInfo } from './sprite-info';
import { OniItem } from '../oni-item';
import { Vector2 } from '../vector2';
import { Display } from '../enums/display';
import { SpriteTag } from '../enums/sprite-tag';
import { PixiUtil } from './pixi-util';
import { ImageSource } from './image-source';

declare var PIXI: any;

export class DrawPart {
  spriteModifier!: SpriteModifier;
  spriteInfo!: SpriteInfo;
  sprite: any; // PIXI.Sprite | undefined;
  flatIconId: string = '';

  // For per-connection-state flat icons: the bitmask tag this part represents.
  // null for plain (single) flat icons and for atlas-backed parts.
  connectionTag: SpriteTag | null = null;

  // For a piece of an icon drawn in pieces (OniItem.iconParts): where it goes, in
  // cells relative to the footprint, in place of the item's uiImageRect.
  rect: { x: number; y: number; w: number; h: number } | null = null;
  // The tileable tag this piece carries, so BlueprintItem.applyTileablesToDrawPart
  // hides it when the matching neighbour is the same building. null: always drawn.
  tileableTag: SpriteTag | null = null;

  private alpha_: number = 0;
  get alpha() {
    return this.alpha_;
  }
  set alpha(value: number) {
    if (this.sprite != null) this.sprite.alpha = value;
    this.alpha_ = value;
  }
  private tint_: number = 0;
  get tint() {
    return this.tint_;
  }
  set tint(value: number) {
    if (this.sprite != null) this.sprite.tint = value;
    this.tint_ = value;
  }
  private zIndex_: number = 0;
  get zIndex() {
    return this.zIndex_;
  }
  set zIndex(value: number) {
    if (this.sprite != null) this.sprite.zIndex = value;
    this.zIndex_ = value;
  }
  private visible_: boolean = false;
  get visible() {
    return this.visible_;
  }
  set visible(value: boolean) {
    if (value && !this.visible_ && this.onShown != null) this.onShown();
    if (this.sprite != null) this.sprite.visible = value || this.standingIn;
    this.visible_ = value;
  }

  // True while this part's sprite is drawn in place of another part's, whose
  // image has not arrived yet (standInUntilLoaded).
  private standingIn: boolean = false;
  get isStandingIn() {
    return this.standingIn;
  }
  // Takes the listeners of the stand-in in progress off the texture it waits for.
  private releaseStandIn: (() => void) | null = null;

  /**
   * Keep this part's sprite on screen, though the part is no longer the one
   * shown, until `baseTexture` has loaded. For the editor: a wire whose
   * neighbour was just built switches to a part it may never have shown, and
   * the image for that is fetched then. Without this the wire would vanish
   * for the length of the request. A texture that is already loaded, as every
   * texture is in the server's renderer, changes nothing.
   *
   * One texture at a time: a second call stops waiting for the first, so an
   * image that was superseded cannot end the stand-in for the one that
   * replaced it. Returns whether the part is standing in.
   */
  public standInUntilLoaded(baseTexture: any): boolean {
    this.stopStandingIn();
    if (this.sprite == null || baseTexture == null) return false;
    if (baseTexture.valid !== false || typeof baseTexture.once !== 'function') return false;
    this.standingIn = true;
    this.sprite.visible = true;
    const done = () => this.stopStandingIn();
    baseTexture.once('loaded', done);
    baseTexture.once('error', done);
    // Both, whichever fired: the texture is shared and outlives this part.
    this.releaseStandIn = () => {
      if (typeof baseTexture.off !== 'function') return;
      baseTexture.off('loaded', done);
      baseTexture.off('error', done);
    };
    return true;
  }

  /** Back to showing only when it is the shown part. */
  public stopStandingIn() {
    const release = this.releaseStandIn;
    this.releaseStandIn = null;
    if (release != null) release();
    if (!this.standingIn) return;
    this.standingIn = false;
    if (this.sprite != null) this.sprite.visible = this.visible_;
  }

  // Set on a connection part (below), which gets its sprite only once it is
  // shown: called when the part goes from hidden to shown, so that its item
  // gives it a sprite, if it has none, before the next frame.
  onShown: (() => void) | null = null;

  isReady: boolean;

  public constructor() {
    this.isReady = false;
    this.alpha = 1;
    this.tint = 0xffffff;
  }

  public prepareSprite(container: any /*PIXI.Container*/, oniItem: OniItem, pixiUtil: PixiUtil) {
    if (!this.isReady) {
      // A wire, pipe or tile has one part per neighbour combination, 16 of
      // them, and shows one. The other 15 get no sprite until they are shown:
      // a sprite each made 100,000 for a large blueprint's 7,000 buildings, and
      // in the browser a sprite is what fetches its image.
      if (this.connectionTag != null && !this.visible) return;

      if (this.flatIconId) {
        // Shared, not one per draw part: a Texture listens to its BaseTexture,
        // so a fresh one per part is retained for the life of the process.
        const texture = ImageSource.getWholeTexture(this.flatIconId, pixiUtil);
        if (texture != null) {
          this.sprite = pixiUtil.getSpriteFrom(texture);

          const w = oniItem.size.x || 1;
          const h = oniItem.size.y || 1;

          if (this.connectionTag != null) {
            // Connection sprite: the PNG frames one cell plus cap/overhang, centered.
            // Scale so the cell maps to one tile (100 px) and center-anchor so the
            // overhang bleeds symmetrically — adjacent cells then tile flush.
            // (All connectables are 1x1.)
            const s = oniItem.connectionScale;
            this.sprite.anchor.set(0.5, 0.5);
            this.sprite.x = w % 2 === 0 ? 50 : 0;
            this.sprite.y = 0;
            this.sprite.width = w * 100 * s.x;
            this.sprite.height = h * 100 * s.y;
          } else if (this.rect ?? oniItem.uiImageRect) {
            // Placement metadata present: draw the icon into its cell rectangle relative to
            // the footprint, so art that overhangs the footprint extends past it instead of
            // being stretched to fit. For the default rect {0,0,w,h} this is identical to the
            // footprint branch below.
            const p = DrawPart.flatIconPlacement(w, (this.rect ?? oniItem.uiImageRect)!);
            this.sprite.anchor.set(p.anchorX, p.anchorY);
            this.sprite.x = p.x;
            this.sprite.y = p.y;
            this.sprite.width = p.width;
            this.sprite.height = p.height;
          } else {
            // Bottom-center anchor; same offset as the atlas path so flat icons
            // align with the building's tile footprint.
            this.sprite.anchor.set(0.5, 1.0);
            this.sprite.x = w % 2 === 0 ? 50 : 0;
            this.sprite.y = 50;
            this.sprite.width = w * 100;
            this.sprite.height = h * 100;
          }

          this.sprite.alpha = this.alpha;
          this.sprite.tint = this.tint;
          this.sprite.zIndex = this.zIndex;
          this.sprite.visible = this.visible;

          container.addChild(this.sprite);
          this.isReady = true;
        }
        return;
      }

      if (this.spriteModifier != null)
        this.spriteInfo = SpriteInfo.getSpriteInfo(this.spriteModifier.spriteInfoName);

      let texture: any; // PIXI.Texture;
      if (this.spriteInfo != null) texture = this.spriteInfo.getTexture(pixiUtil);

      if (texture != null) {
        // TODO Invert pivoTY in export
        this.sprite = pixiUtil.getSpriteFrom(texture);

        //if (!this.sprite.texture.baseTexture.valid) console.log('not valid')

        this.sprite.anchor.set(this.spriteInfo.pivot.x, 1 - this.spriteInfo.pivot.y);

        this.sprite.alpha = this.alpha;
        this.sprite.tint = this.tint;
        this.sprite.zIndex = this.zIndex;
        this.sprite.visible = this.visible;

        let tileOffset: Vector2 = new Vector2(oniItem.size.x % 2 == 0 ? 50 : 0, -50);

        // TODO invert translation in export
        this.sprite.x = 0 + (this.spriteModifier.translation.x + tileOffset.x);
        this.sprite.y = 0 - (this.spriteModifier.translation.y + tileOffset.y);

        this.sprite.scale.x = 1;
        this.sprite.scale.y = 1;
        this.sprite.width = this.spriteInfo.realSize.x;
        this.sprite.height = this.spriteInfo.realSize.y;
        this.sprite.scale.x *= this.spriteModifier.scale.x;
        this.sprite.scale.y *= this.spriteModifier.scale.y;

        // TODO invert rotation in export
        this.sprite.angle = -this.spriteModifier.rotation;

        container.addChild(this.sprite);
        this.isReady = true;
      }
    }
  }

  // Maps a flat-icon placement rectangle (cells, footprint-relative; origin bottom-left,
  // +x right, +y up) to PIXI sprite geometry in the item's container space (100 px = 1 cell).
  // Top-left anchored. The default rect {0,0,footprintW,footprintH} reproduces the legacy
  // bottom-center footprint placement exactly. Pure + side-effect-free so it can be unit tested.
  static flatIconPlacement(
    footprintW: number,
    rect: { x: number; y: number; w: number; h: number }
  ): { anchorX: number; anchorY: number; x: number; y: number; width: number; height: number } {
    const centerX = footprintW % 2 === 0 ? 50 : 0;
    return {
      anchorX: 0,
      anchorY: 0,
      x: centerX - footprintW * 50 + rect.x * 100,
      y: 50 - (rect.y + rect.h) * 100,
      width: rect.w * 100,
      height: rect.h * 100,
    };
  }

  public hasTag(tag: SpriteTag) {
    if (this.flatIconId) {
      if (this.connectionTag != null)
        return tag === this.connectionTag || tag === SpriteTag.solid || tag === SpriteTag.place;
      if (this.tileableTag != null && (tag === this.tileableTag || tag === SpriteTag.tileable))
        return true;
      return tag === SpriteTag.solid || tag === SpriteTag.place;
    }
    return this.spriteModifier.hasTag(tag);
  }

  prepareVisibilityBasedOnDisplay(newDisplay: Display) {
    if (this.flatIconId) {
      this.visible = true;
      return;
    }

    let tagFilter = newDisplay == Display.blueprint ? SpriteTag.place : SpriteTag.solid;

    if (this.spriteModifier == null) this.visible = false;
    else if (!this.hasTag(tagFilter)) this.visible = false;
    else this.visible = true;
  }

  makeEverythingButThisTagInvisible(tagFilter: SpriteTag) {
    if (this.flatIconId) {
      // Plain flat icons have no per-connection variants; always leave visible.
      if (this.connectionTag == null) return;
      // Connection-state parts: show only the one whose bitmask tag is requested.
      this.visible = this.connectionTag === tagFilter;
      return;
    }
    if (this.spriteModifier == null) this.visible = false;
    else if (!this.hasTag(tagFilter)) this.visible = false;
    else this.visible = this.visible && true;
  }

  makeInvisibileIfHasTag(tagFilter: SpriteTag) {
    if (this.hasTag(tagFilter)) this.visible = false;
  }

  makeVisibileIfHasTag(tagFilter: SpriteTag) {
    if (this.hasTag(tagFilter)) this.visible = true;
  }

  public addToContainer(_container: any /*PIXI.Container*/) {
    if (this.spriteModifier != null)
      this.spriteInfo = SpriteInfo.getSpriteInfo(this.spriteModifier.spriteInfoName);
  }
}

export enum DrawPartType {
  Main,
  Solid,
  Left,
  Right,
  Up,
  Down,
}
