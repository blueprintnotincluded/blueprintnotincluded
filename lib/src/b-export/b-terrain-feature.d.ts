export type TerrainFeatureKind = 'terrain' | 'plant';
export interface BTerrainFeature {
    id: string;
    name: string;
    width: number;
    height: number;
    dlcIds: string[];
    kind?: TerrainFeatureKind;
    activeTile?: {
        x: number;
        y: number;
    };
    uiImageRect?: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
}
export declare const TERRAIN_FEATURE_DEFAULTS: {
    readonly width: 1;
    readonly height: 1;
    readonly dlcIds: readonly [];
};
export type BTerrainFeatureStored = Partial<BTerrainFeature> & Pick<BTerrainFeature, 'id' | 'name'>;
export declare function packTerrainFeature(feature: BTerrainFeature): BTerrainFeatureStored;
export declare function unpackTerrainFeature(stored: BTerrainFeatureStored): BTerrainFeature;
export declare class TerrainFeature implements BTerrainFeature {
    id: string;
    name: string;
    width: number;
    height: number;
    dlcIds: string[];
    kind: TerrainFeatureKind;
    activeTile: {
        x: number;
        y: number;
    };
    uiImageRect?: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
    iconUrl: string;
    thumbUrl: string;
    importFrom(original: BTerrainFeature): void;
    get isPlant(): boolean;
    static features: TerrainFeature[];
    private static featuresMap;
    static byKind(kind: TerrainFeatureKind): TerrainFeature[];
    static init(): void;
    static load(originals: BTerrainFeatureStored[] | null | undefined): void;
    static getFeature(id: string): TerrainFeature | undefined;
}
//# sourceMappingURL=b-terrain-feature.d.ts.map