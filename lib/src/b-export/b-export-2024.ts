// Type definitions for the OniExtract2024 game export (game version U59-737790-SCA,
// Spaced Out DLC). The 2024 mod replaces the single legacy `database.json` with 13
// separate JSON files. These interfaces model the *raw* shapes as exported by the game,
// for the build-time converter (`app/api/batch/convert-export-2024.ts`) to read.
//
// Scope: the existing website feature set (buildings / elements / build menu / icons).
// `entities`, `items`, `recipe`, `food`, `geyser`, `db`, etc. are new capabilities and
// are intentionally not modeled here yet (see app/api/batch/convert-export-2024.md
// "Unused export files").
//
// The legacy `b-export.ts` types remain the *internal* shape consumed by the loaders;
// the converter maps from these raw types into that internal shape.

// Every 2024 export file carries this root metadata.
export interface BExport2024Meta {
  buildVersion: number;
  dlcs: string[];
  ExportFileName: string;
  DatabaseDirName: string;
}

// A Klei tag/hashed-string pair as serialized in the 2024 export.
export interface BTag2024 {
  Name: string;
  IsValid: boolean;
}

// ---------------------------------------------------------------------------
// building.json
// ---------------------------------------------------------------------------

export interface BKPrefabID2024 {
  name: string;
  nameString: string;
  SaveLoadTag: BTag2024;
  PrefabTag: BTag2024;
  defaultLayer: number;
  // Per EXPORT_SCHEMA.md this is sometimes a space-separated string, sometimes an array.
  tags: BTag2024[] | string | null;
  // Schema shows this as a single string in some entries, array in others.
  requiredDlcIds: string[] | string | null;
  forbiddenDlcIds: string[] | string | null;
}

export interface BBuildingDef2024 {
  // `name` is the plain prefab id — safe lookup key (e.g. "FabricatedWood").
  name: string;
  // `nameString` is the rich-text display name (e.g. `<link="WOOD">Wood</link>`).
  nameString: string;
  // Absent only on offlineMerged entries (no in-game registration to read it from).
  kPrefabID?: BKPrefabID2024;
  tags: BTag2024[] | null;

  widthInCells: number;
  heightInCells: number;
  materialCategory: string[] | null;
  materialMass: number[] | null;

  // Legacy `isTile` was split into two booleans in 2024.
  isFoundation: boolean;
  isKAnimTile: boolean;
  isUtility: boolean;
  dragBuild: boolean;
  // BuildingDef.Deprecated: legacy content the game keeps loadable but never offers in the
  // build menu, in any mode. Optional because exports taken before OniExtract2024#5 do not
  // carry it; absent means "not deprecated", which is the safe reading -- it leaves the
  // menu exactly as it is today rather than hiding something wrongly.
  deprecated?: boolean;
  // BuildingDef.DebugOnly: development-only content (the "Dev *" buildings), offered in the
  // game's build menu only when it runs in debug mode. Optional for the same reason as
  // `deprecated`, and separate from it because the two are different claims -- a DebugOnly
  // building is reachable in a debug menu, a deprecated one never is.
  debugOnly?: boolean;

  buildLocationRule: number;
  permittedRotations: number;
  sceneLayer: number;
  objectLayer: number;
  // Game-native overlay name (e.g. "Power", "GasConduit"), or null when the building has no
  // special overlay. U59 switched this from the old Klei HashedString hex to the name string.
  viewMode: string | null;
  defaultAnimState: string;
  // Almost always null in this export; icon comes from the prefab key instead.
  uiSpriteName: string | null;

  // OPTIONAL placement of ui_image/<name>.png relative to the building footprint, in CELL
  // units. The footprint occupies (0,0)–(widthInCells,heightInCells); origin bottom-left,
  // +x right, +y up. The PNG maps onto the rectangle [x, x+w] × [y, y+h]; x/y may be negative
  // and x+w / y+h may exceed the footprint where the art overhangs (e.g. SteamTurbine2's
  // exhaust hangs below → negative y). Absent ⇒ the website assumes image == footprint
  // (legacy stretch-to-footprint). See app/api/batch/convert-export-2024.md "uiImageRect".
  uiImageRect?: { x: number; y: number; w: number; h: number };

  // Per-port utility connections (power/gas/liquid/automation/solid conduits). Added to the
  // export in U59-737790-SCA (2026-06). `offset` uses the game's CellOffset convention, which
  // matches the website's internal pre-rotation, y-up, footprint-relative coordinates exactly
  // (verified field-by-field against the pre-2024 DB — no transform needed). `type` is the
  // ConnectionType enum *member name* (e.g. "GasInput", "LogicReset"); the converter maps it
  // to the ConnectionType int via CONNECTION_TYPE_BY_NAME. Absent on buildings with no ports.
  utilities?: BUtilityConnection2024[];

  // Nominal, unobstructed reach previews. Omitted when the building has none.
  areasOfEffect?: import('../area-of-effect').AreaOfEffect[];

  // Domain payloads (kept opaque — not needed for rendering/build-menu).
  energyGenerator?: unknown;
  conduitConsumer?: unknown;
  conduitDispenser?: unknown;
  plantablePlot?: unknown;
  elementConverters?: unknown[];
  elementConsumers?: unknown[];
  passiveElementConsumers?: unknown[];
  storage?: unknown;
  battery?: unknown;

  // BuildingDef.ShowInBuildMenu. Always emitted since OniExtract2024#9. False on the 32
  // rocket modules (the game places those from the rocket-platform screen, not the plan
  // menu) and on ~44 POI / Gravitas / rocket-interior props, so false does NOT mean
  // "module" -- gate rocket logic on `isRocketModule`.
  showInBuildMenu?: boolean;

  // --- Rocketry (OniExtract2024#9). All omit-when-absent. ---
  // The complete building carries a RocketModule component.
  isRocketModule?: true;
  // AttachableBuilding: the hardpoint tag this building must sit on ("Rocket" for the
  // modules and CrewCapsule; "OilWell", "MonumentMiddle", ... for the non-rocket ones).
  attachableTo?: string;
  // Offset of the attaching cell from the building's origin cell. (0,0) on every
  // vanilla module.
  attachablePosition?: { x: number; y: number };
  // BuildingAttachPoint hardpoints this building offers, each an offset from the
  // ORIGIN cell (bottom row, column floor((width-1)/2)) -- not the bottom-left corner.
  // Modules: one `Rocket` point at (0, heightInCells); the three TopOnly modules have
  // none. LaunchPad's (0,2) is derived exporter-side from LaunchPad.baseModulePosition:
  // the pad has no real BuildingAttachPoint component.
  attachPoints?: { offset: { x: number; y: number }; tag: string }[];
  // SelectModuleCondition names, e.g. TopOnly, EngineOnBottom, LimitOneEngine,
  // LimitOneCommandModule, RocketHeightLimit.
  moduleBuildConditions?: string[];
  rocketModulePerformance?: {
    burden: number;
    enginePower: number;
    fuelKilogramPerDistance: number;
  };
  // Engines only. `maxHeight` is the tallest stack (in cells) the engine can lift.
  rocketEngineCluster?: { maxHeight: number } | null;

  // --- Settings the completed building accepts, and their ranges (OniExtract2024#9).
  // All omit-when-absent. These are static facts about the prefab; the values a
  // blueprint stores live in `buildings[].buildingData`. ---
  // The completed building keeps a player-set priority (storage, fabricators, doors).
  // Absent on wires, pipes, tiles. A blueprint can carry `Prioritizable` for ANY
  // building regardless: there it is the build priority.
  prioritizable?: true;
  userNameable?: true;
  door?: { doorType: string; hasComplexUserControls: boolean; allowAutoControl: boolean };
  // kg/s. On GasValve (1) and LiquidValve (10); not on the shutoffs.
  valve?: { conduitType: string; maxFlow: number };
  // The solid one counts units rather than kg (displayUnitsInsteadOfMass).
  limitValve?: { conduitType: string; maxLimitKg: number; displayUnitsInsteadOfMass: boolean };
  // `units` is "kg", "Critters" or "Radbolts". Every kg-based max equals
  // storage.capacityKg. `source` names the component the range was read from
  // (StorageTile's comes from StorageTile.Def).
  userControlledCapacity?: {
    minCapacity: number;
    maxCapacity: number;
    wholeValues: boolean;
    units: string;
    source: string;
  };

  // --- Blueprints Expanded settings (OniExtract2024 #30; EXPORT_SCHEMA.md
  // "Blueprint settings"). All omit-when-absent, and absent altogether on an
  // older export. Only the fields the converter reads are typed. String keys are
  // the game's full `STRINGS.*` keys. ---
  // The BlueprintsV2 buildingData Keys a copy of this building can carry, sorted;
  // never `Prioritizable` or `UserNameable` (the two flags above).
  blueprintDataKeys?: string[];
  thresholdSwitch?: {
    // What `Threshold` is stored in: kelvin, kg, germs, lux, rads, radbolts,
    // watts or count. Omitted for another mod's sensor the exporter does not know.
    storedUnit?: string;
    rangeMin: number;
    rangeMax: number;
    defaultThreshold: number;
    defaultActivateAboveThreshold: boolean;
    titleKey?: string;
    valueNameKey?: string;
  };
  filterable?: { elementState: string; defaultSelectedTag?: string };
  spaceHeater?: {
    minPowerWatts: number;
    maxPowerWatts: number;
    defaultPowerWatts: number;
    // False on the Liquid Tepidizer, which is set through turbo mode.
    sliderShown: boolean;
  };
  // Smart Battery and Smart Reservoir return their two values swapped and swap
  // their labels to match: each value goes with the label key emitted beside it.
  activationRange?: {
    minValue: number;
    maxValue: number;
    wholeNumbers: boolean;
    defaultActivateValue: number;
    defaultDeactivateValue: number;
    activateLabelKey?: string;
    deactivateLabelKey?: string;
  };
  turboMode?: { defaultOn: boolean; powerWatts: number; turboPowerWatts: number };
  suitLocker?: { defaultIsConfigured: boolean; defaultIsWaitingForSuit: boolean };
  // Emitted before #30 too; the fields below are new with it.
  treeFilterable?: {
    storageFilters?: string[] | null;
    onlyFetchMarkedItems?: boolean;
    addedAtSpawn?: boolean;
  } | null;
  // The building's SingleEntityReceptacle (EXPORT_SCHEMA.md "Receptacles").
  receptacle?: {
    type: string;
    depositTags?: string[];
    direction: string;
    rotatable: boolean;
    requiredTag?: string;
    plantedWild?: boolean;
    // Every prefab id the receptacle's side screen offers, sorted.
    acceptedEntities?: string[];
  };

  // Steam workshop id of the mod that registered this building; absent ⇒ vanilla
  // (never emitted as null). Stable key for grouping/filtering/tagging.
  mod?: string;
  // Display title from the mod's own metadata; may change across mod updates.
  modTitle?: string;
  // Reduced-schema entries appended by the offline DLL pipeline (none in the
  // current export — tolerated, not featured; see spec/WEBSITE_MOD_IMPORT.md §3).
  offlineMerged?: true;
}

// One per-building utility port from `bBuildingDefList[].utilities`.
export interface BUtilityConnection2024 {
  offset: { x: number; y: number };
  // ConnectionType enum member name, e.g. "PowerInput", "GasOutput", "LogicReset",
  // "LogicRibbonInput". Mapped to the ConnectionType int by the converter.
  type: string;
  // Second port of the same conduit type on this building (filter bypass / overflow outlet).
  isSecondary: boolean;
  // On a "HighEnergyParticleOutput" whose building has a direction of its own: the game's
  // EightDirection name it fires in as built ("Up", "UpLeft", "Left", ...). Omitted otherwise.
  direction?: string;
}

// One entry of `buildingAndSubcategoryDataPairs[<categoryName>]`.
export interface BBuildingSubcategoryPair2024 {
  Key: string; // prefab id
  Value: string; // subcategory name
}

export interface BBuildMenuCategory2024 {
  category: number;
  categoryName: string;
  categoryIcon: string;
}

export interface BBuildingFile2024 extends BExport2024Meta {
  bBuildingDefList: BBuildingDef2024[];
  buildMenuCategories: BBuildMenuCategory2024[];
  // Keyed by lowercase category name (e.g. "base", "oxygen").
  buildingAndSubcategoryDataPairs: { [categoryName: string]: BBuildingSubcategoryPair2024[] };
  // The game's room-system tag vocabulary (33 tags in U59). Each building def's
  // `tags` intersected with this set yields its roomTags (see BBuilding.roomTags).
  roomConstraintTags?: BTag2024[] | null;
  requiredSkillPerkMap?: unknown;
  // Root roster of mods the game exported natively this run. Metadata only —
  // NOT the source of truth (that's the distinct `mod` values across
  // bBuildingDefList; see the handoff §2 warning).
  mods?: { id: string; title: string; buildings: string[] }[];
  // Present only when the offline fallback merge ran (never in current exports).
  modMergeInfo?: unknown;
  // The rocket modules, in the order the game's own module-selection screen lists
  // them. This is the modules' build menu: PLANORDER (buildingAndSubcategoryDataPairs)
  // never contains them.
  rocketModuleMenu?: string[];
  // The utility-overlay port indicator PNGs this run wrote to ui_image/, by file name
  // without `.png` (OniExtract2024 #23). These are the ids
  // ConnectionHelper.getConnectionSprite resolves. Absent from older exports, which the
  // converter refuses.
  utilityIndicators?: string[];
}

// ---------------------------------------------------------------------------
// elements.json
// ---------------------------------------------------------------------------

export interface BElement2024 {
  name: string; // rich-text display name
  id: string; // plain id (e.g. "WoodLog")
  tag: number; // SimHash as a signed int
  oreTags: string[] | null;
  // Element.State. The export is inconsistent here: usually the enum's numeric
  // value as a string ('5', '6', '20'), but the *name* ('Solid') for most
  // solids. The low 2 bits are the phase, the rest are flags - see
  // parseElementState() in convert-export-2024.ts.
  state: string;
  buildMenuSort: number;
  materialCategory: string;
  color: number;
  conduitColor: number;
  uiColor: number;

  // Sim cell capacity and the load-time defaults the game's own UI seeds its
  // mass/temperature pickers with. Masses are kg, temperatures Kelvin (same
  // scale as lowTemp/highTemp). Gases get maxMass 1.8 / defaultMass 1.0
  // applied at runtime, since gas.yaml ships without them.
  maxMass: number;
  defaultMass: number;
  defaultTemperature: number;
  lowTemp: number;
  highTemp: number;
}

export interface BElementsFile2024 extends BExport2024Meta {
  // Keyed by SimHash as a decimal integer *string* (e.g. "16214647").
  elementTable: { [decimalSimHash: string]: BElement2024 };
}

// ---------------------------------------------------------------------------
// uiSpriteInfo.json
// ---------------------------------------------------------------------------

export interface BColor2024 {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface BUiSpriteInfo2024 {
  id: string; // rich-text
  name: string; // plain display name
  spriteName: string;
  textureName: string;
  color: BColor2024;
}

export interface BUiSpriteInfoFile2024 extends BExport2024Meta {
  // Keyed by prefab tag name (e.g. "FabricatedWood"). The key matches the
  // `ui_image/<key>.png` flat-icon filename (verified 1241/1241).
  uiSpriteInfos: { [prefabTag: string]: BUiSpriteInfo2024 };
}

// ---------------------------------------------------------------------------
// po_string.json
// ---------------------------------------------------------------------------

// One top-level category (ELEMENTS, BUILDINGS, UI, ...). Keys are the full dotted
// string id (e.g. "ELEMENTS.MOLTENZINC.NAME"); values are the English source text,
// still carrying Klei rich-text markup (<link=...>, <style=...>, etc.).
export type BPoStringSection2024 = { [stringId: string]: string };

export interface BPoStringFile2024 extends BExport2024Meta {
  // The localizable game strings, grouped by category. The metadata fields from
  // BExport2024Meta sit alongside the category dicts at the same level, hence the
  // union value type — iterate object-valued entries to get the sections.
  [category: string]: BPoStringSection2024 | string | string[] | number;
}

// ---------------------------------------------------------------------------
// geyser.json
// ---------------------------------------------------------------------------

// One entry of `geysers[]`. `id` is the real ONI prefab id (GeyserGenericConfig
// registers one prefab per geyser type, named "GeyserGeneric_" + type id), which
// is also the `ui_image/<id>.png` flat-icon filename.
export interface BGeyser2024 {
  id: string;
  anim: string;
  width: number;
  height: number;
  nameStringKey: { String: string; Hash: number };
  descStringKey: { String: string; Hash: number };
  // Emission behaviour (rates, temperatures, dormancy periods). The website
  // stores none of it — a terrain annotation is a position and a type; anything
  // rate-like belongs in a world note. Kept in the type so the shape documents
  // what the export actually carries.
  geyserType: {
    // GeyserShape: 0 = gas vent (2x4), 1 = liquid geyser (4x2), 2 = volcano
    // (3x3). The only exported signal that separates volcanoes from geysers,
    // which the importer needs because they erupt from different cells.
    shape: number;
    requiredDlcIds: string[] | null;
    forbiddenDlcIds: string[] | null;
  } | null;
  isGenericGeyser: boolean;
}

export interface BGeyserFile2024 extends BExport2024Meta {
  geysers: BGeyser2024[];
}

// ---------------------------------------------------------------------------
// entities.json
// ---------------------------------------------------------------------------

// One non-building prefab (critters, plants, geyser features, ...). Only a
// handful of fields matter to us; the export emits ~60 component blocks per
// entity, almost all null for any given prefab.
export interface BEntity2024 {
  name: string; // prefab id
  nameString: string; // rich-text display name
  kPrefabID: {
    name: string;
    tags: { Name: string; IsValid: boolean }[] | null;
    requiredDlcIds: string[] | null;
    forbiddenDlcIds: string[] | null;
  } | null;
  // Footprint in cells. Present on world-placed entities; null for the ones
  // that only ever exist in inventories.
  kBoxCollider2D: { x: number; y: number } | null;
  // Footprint in cells and the box's bottom-left cell relative to the entity's
  // own cell, from the game's OccupyArea. Written only for Plant-tagged
  // entities, and only by an exporter that renders plants (2026-11-07 on);
  // older exports have neither and the collider stands in.
  width?: number;
  height?: number;
  footprintOffset?: { x: number; y: number };
}

export interface BEntitiesFile2024 extends BExport2024Meta {
  entities: BEntity2024[];
}

// ---------------------------------------------------------------------------
// items.json
// ---------------------------------------------------------------------------

// One pickupable prefab: an egg or a seed. Only what the receptacle catalogue
// reads is typed.
export interface BItem2024 {
  name: string; // prefab id
  nameString: string; // rich-text display name
  // Seeds only (OniExtract2024 #30).
  plantableSeed?: {
    // The plant it grows into: an entities.json prefab id.
    plantId: string;
    direction?: string;
  } | null;
}

export interface BItemsFile2024 extends BExport2024Meta {
  eggs: (BItem2024 | null)[] | null;
  seeds: (BItem2024 | null)[] | null;
}

// ---------------------------------------------------------------------------
// building_facades.json / artable_stages.json (OniExtract2024 #35)
// ---------------------------------------------------------------------------

interface BPermit2024 {
  // The id a blueprint stores (BuildingFacade.CurrentFacade / Artable.CurrentStage).
  // Unique across both files.
  id: string;
  prefabId: string;
  name: string;
  // The game's inventory icon, relative to the export folder; null when none.
  sprite: string | null;
  // The hi-res render ("facade_image/<id>.png") and where it sits over the
  // building's footprint, in cells (the uiImageRect convention). Both omitted
  // for a skin the image tool could not render.
  image?: string;
  imageRect?: { x: number; y: number; w: number; h: number };
}

export type BBuildingFacade2024 = BPermit2024;

export interface BArtableStage2024 extends BPermit2024 {
  // "Bad", "Okay" or "Great"; null while the artwork awaits art.
  quality: string | null;
}

export interface BBuildingFacadesFile2024 extends BExport2024Meta {
  facades: BBuildingFacade2024[];
}

export interface BArtableStagesFile2024 extends BExport2024Meta {
  stages: BArtableStage2024[];
}
