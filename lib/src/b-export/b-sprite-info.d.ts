import { Vector2 } from '../vector2';
export declare class BSpriteInfo {
    name: string;
    textureName: string;
    isIcon: boolean;
    isInputOutput: boolean;
    uvMin: Vector2;
    uvSize: Vector2;
    realSize: Vector2;
    pivot: Vector2;
    static clone(source: BSpriteInfo): BSpriteInfo;
}
export declare const SPRITE_INFO_DEFAULTS: {
    readonly isIcon: true;
    readonly isInputOutput: false;
    readonly uvMin: {
        readonly x: 0;
        readonly y: 0;
    };
    readonly pivot: {
        readonly x: 0.5;
        readonly y: 0.5;
    };
};
export type BSpriteInfoStored = Partial<BSpriteInfo> & Pick<BSpriteInfo, 'name'>;
export declare function packSpriteInfo(sprite: BSpriteInfo): BSpriteInfoStored;
export declare function unpackSpriteInfo(stored: BSpriteInfoStored): BSpriteInfo;
//# sourceMappingURL=b-sprite-info.d.ts.map