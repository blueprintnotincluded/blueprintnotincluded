import { BBuilding, BBuildingStored } from './b-building';
import { BElement, BElementStored } from './b-element';
import { BSpriteInfo, BSpriteInfoStored } from './b-sprite-info';
import { BTerrainFeature, BTerrainFeatureStored } from './b-terrain-feature';
interface DatabaseSections<B, S, E, T> {
    buildings?: B[];
    uiSprites?: S[];
    elements?: E[];
    terrainFeatures?: T[];
}
export type BDatabase = DatabaseSections<BBuilding, BSpriteInfo, BElement, BTerrainFeature> & {
    [section: string]: any;
};
export type BDatabaseStored = DatabaseSections<BBuildingStored, BSpriteInfoStored, BElementStored, BTerrainFeatureStored> & {
    [section: string]: any;
};
export declare function packDatabase(database: BDatabase): BDatabaseStored;
export declare function unpackDatabase(database: BDatabaseStored): BDatabase;
export {};
//# sourceMappingURL=b-database.d.ts.map