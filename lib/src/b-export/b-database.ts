import { BBuilding, BBuildingStored, packBuilding, unpackBuilding } from './b-building';
import { BElement, BElementStored, packElement, unpackElement } from './b-element';
import { BSpriteInfo, BSpriteInfoStored, packSpriteInfo, unpackSpriteInfo } from './b-sprite-info';
import {
  BTerrainFeature,
  BTerrainFeatureStored,
  packTerrainFeature,
  unpackTerrainFeature,
} from './b-terrain-feature';

// database-2024.json as a whole, section by section. Four sections leave their
// default values out (record-defaults.ts); every other section passes through
// unchanged, `items` and `skins` already being stored compactly by their own
// pack/unpack pairs.
//
// The loaders (OniItem.load, SpriteInfo.load, BuildableElement.load,
// TerrainFeature.load) take the stored records directly. Anything else that
// reads the file's records itself (batch scripts, tests) unpacks it first:
// `unpackDatabase(JSON.parse(...))`.

interface DatabaseSections<B, S, E, T> {
  buildings?: B[];
  uiSprites?: S[];
  elements?: E[];
  terrainFeatures?: T[];
}

export type BDatabase = DatabaseSections<BBuilding, BSpriteInfo, BElement, BTerrainFeature> & {
  [section: string]: any;
};
export type BDatabaseStored = DatabaseSections<
  BBuildingStored,
  BSpriteInfoStored,
  BElementStored,
  BTerrainFeatureStored
> & { [section: string]: any };

function mapSections(
  database: { [section: string]: any },
  map: { [section: string]: (record: any) => any }
): any {
  const out: any = { ...database };
  for (const [section, fn] of Object.entries(map))
    if (Array.isArray(database[section])) out[section] = database[section].map(fn);
  return out;
}

export function packDatabase(database: BDatabase): BDatabaseStored {
  return mapSections(database, {
    buildings: packBuilding,
    uiSprites: packSpriteInfo,
    elements: packElement,
    terrainFeatures: packTerrainFeature,
  });
}

// Idempotent: a database written with every field loads the same.
export function unpackDatabase(database: BDatabaseStored): BDatabase {
  return mapSections(database, {
    buildings: unpackBuilding,
    uiSprites: unpackSpriteInfo,
    elements: unpackElement,
    terrainFeatures: unpackTerrainFeature,
  });
}
