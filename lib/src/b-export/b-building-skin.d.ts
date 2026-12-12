export type BuildingSkinKind = 'facade' | 'artwork';
export declare const SKIN_STORAGE: Record<BuildingSkinKind, {
    key: string;
    field: string;
    defaultValue: string;
}>;
export interface BBuildingSkin {
    id: string;
    prefabId: string;
    name: string;
    kind: BuildingSkinKind;
    quality?: string;
    imageRect?: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
}
export declare class BuildingSkin implements BBuildingSkin {
    id: string;
    prefabId: string;
    name: string;
    kind: BuildingSkinKind;
    quality?: string;
    imageRect?: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
    thumbUrl: string;
    static imageId(skinId: string): string;
    get hasImage(): boolean;
    importFrom(original: BBuildingSkin): void;
    private static skinsMap;
    private static byPrefab;
    static skins: BuildingSkin[];
    static init(): void;
    static load(originals: BBuildingSkin[] | null | undefined): void;
    static get(id: string | null | undefined): BuildingSkin | undefined;
    static forPrefab(prefabId: string, kind?: BuildingSkinKind): BuildingSkin[];
}
//# sourceMappingURL=b-building-skin.d.ts.map