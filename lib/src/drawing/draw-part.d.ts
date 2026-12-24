import { SpriteModifier } from './sprite-modifier';
import { SpriteInfo } from './sprite-info';
import { OniItem } from '../oni-item';
import { Display } from '../enums/display';
import { SpriteTag } from '../enums/sprite-tag';
import { PixiUtil } from './pixi-util';
export declare class DrawPart {
    spriteModifier: SpriteModifier;
    spriteInfo: SpriteInfo;
    sprite: any;
    flatIconId: string;
    connectionTag: SpriteTag | null;
    rect: {
        x: number;
        y: number;
        w: number;
        h: number;
    } | null;
    tileableTag: SpriteTag | null;
    private alpha_;
    get alpha(): number;
    set alpha(value: number);
    private tint_;
    get tint(): number;
    set tint(value: number);
    private zIndex_;
    get zIndex(): number;
    set zIndex(value: number);
    private visible_;
    get visible(): boolean;
    set visible(value: boolean);
    private standingIn;
    /**
     * Keep this part's sprite on screen, though the part is no longer the one
     * shown, until `baseTexture` has loaded. For the editor: a wire whose
     * neighbour was just built switches to a part it may never have shown, and
     * the image for that is fetched then. Without this the wire would vanish
     * for the length of the request. A texture that is already loaded, as every
     * texture is in the server's renderer, changes nothing.
     */
    standInUntilLoaded(baseTexture: any): void;
    onShown: (() => void) | null;
    isReady: boolean;
    constructor();
    prepareSprite(container: any, oniItem: OniItem, pixiUtil: PixiUtil): void;
    static flatIconPlacement(footprintW: number, rect: {
        x: number;
        y: number;
        w: number;
        h: number;
    }): {
        anchorX: number;
        anchorY: number;
        x: number;
        y: number;
        width: number;
        height: number;
    };
    hasTag(tag: SpriteTag): boolean;
    prepareVisibilityBasedOnDisplay(newDisplay: Display): void;
    makeEverythingButThisTagInvisible(tagFilter: SpriteTag): void;
    makeInvisibileIfHasTag(tagFilter: SpriteTag): void;
    makeVisibileIfHasTag(tagFilter: SpriteTag): void;
    addToContainer(_container: any): void;
}
export declare enum DrawPartType {
    Main = 0,
    Solid = 1,
    Left = 2,
    Right = 3,
    Up = 4,
    Down = 5
}
//# sourceMappingURL=draw-part.d.ts.map