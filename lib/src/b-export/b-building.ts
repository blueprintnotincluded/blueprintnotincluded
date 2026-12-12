import { BSpriteInfo } from './b-sprite-info';
import { BSpriteModifier } from './b-sprite-modifier';
import { UtilityConnection } from '../utility-connection';
import { Overlay } from '../enums/overlay';
import { PermittedRotations } from '../enums/permitted-rotations';
import { BUiScreen } from '../b-export/b-ui-screen';
import { Vector2 } from '../vector2';
import { ZIndex } from '../enums/z-index';
import { BuildLocationRule } from '../enums/build-location-rule';
import { AreaOfEffect } from '../area-of-effect';
import { fillDefaults, omitDefaults } from './record-defaults';

// A building (exported from the game)
export interface BIconPart {
  name: string;
  rect: { x: number; y: number; w: number; h: number };
  // Hidden while the same building occupies the neighbouring cell on this side.
  hideWhenConnected?: 'left' | 'right' | 'up' | 'down';
}

export class BBuilding {
  name: string = '';
  prefabId: string = '';
  isTile: boolean = false;
  // True for solid foundation buildings only (tiles, farm tiles, floor switches,
  // Heavi-Watt joint plates, ...). Narrower than isTile, which the converter also
  // sets for kanim-tiled wires/pipes that must NOT bound rooms. This is the
  // room-boundary signal used by the room detector.
  isFoundation: boolean = false;
  isUtility: boolean = false;
  isBridge: boolean = false;
  sizeInCells: Vector2 = new Vector2();
  sceneLayer: ZIndex = ZIndex.Building;
  viewMode: Overlay = Overlay.Base;
  backColor: number = 0;
  frontColor: number = 0;

  kanimPrefix: string = '';
  textureName: string = '';
  uiImage: string = '';

  spriteInfos: BSpriteInfo[] = [];
  spriteModifiers: BSpriteModifier[] = [];
  utilities: UtilityConnection[] = [];
  areasOfEffect?: AreaOfEffect[];
  materialCategory: string[] = [];
  materialMass: number[] = [];
  uiScreens: BUiScreen[] = [];
  sprites: BSpriteGroup = new BSpriteGroup('default');

  dragBuild: boolean = false;

  // Legacy content the game never offers in its build menu (BuildingDef.Deprecated).
  // Kept on the building rather than dropped at import: a blueprint saved before this
  // landed can already contain one, and it still has to load, render and be deletable.
  // What it must not do is appear in the build menu -- see buildMenuItems in
  // convert-export-2024.ts.
  deprecated: boolean = false;

  // Development-only content (BuildingDef.DebugOnly), kept for the same reason as
  // `deprecated`: hidden from the build menu, but still loadable so a blueprint that
  // already contains one renders and can be deleted.
  debugOnly: boolean = false;
  objectLayer: number = 0;
  permittedRotations: PermittedRotations = PermittedRotations.Unrotatable;
  buildLocationRule: BuildLocationRule = BuildLocationRule.Anywhere;

  // DLC IDs required to use this building (e.g. ['EXPANSION1_ID'] for Spaced Out).
  // Empty array means base-game building (no DLC required).
  dlcIds: string[] = [];

  // Room-system tags this building carries (e.g. ['ToiletType', 'FlushToiletType']).
  // Intersection of the building's game tags with the export's roomConstraintTags
  // vocabulary, computed by the 2024 converter. Used by the room detector
  // (lib/src/blueprint/rooms). Empty array = no room role.
  roomTags: string[] = [];

  tileableLeftRight: boolean = false;
  tileableTopBottom: boolean = false;

  // True when the export ships per-connection-state sprites for this building
  // (assets/connection_sprites/<prefabId>/{0..15}.png). Derived from dir presence
  // by the 2024 converter — the export omits tileableLeftRight/tileableTopBottom.
  connectionSprites: boolean = false;

  // Canvas-to-cell scale for connection sprites (canvas px / cell px, per axis),
  // measured per building by the converter from the all-connected (state 15) PNG.
  // The PNGs frame one tile plus cap/overhang (tiles ~1.5x, utilities ~1.05-1.15x,
  // RocketEnvelopeWindowTile 1.0x), so the renderer scales by this and center-anchors
  // to make the cell map to one tile and tile flush. {1,1} for non-connectables.
  connectionScale: Vector2 = new Vector2(1, 1);

  // OPTIONAL placement of the flat ui_image relative to the footprint, in cell units
  // (see BBuildingDef2024.uiImageRect). When present the renderer draws the icon at this
  // rectangle (allowing overhang) instead of stretching it to fill the footprint box.
  uiImageRect?: { x: number; y: number; w: number; h: number };

  // OPTIONAL pieces the placed building is drawn from instead of its single icon, for
  // buildings whose end caps disappear when copies touch (the fire pole). Written by
  // the converter from app/api/batch/icon-parts.ts; each piece is its own PNG,
  // assets/icon_parts/<prefabId>/<name>.png, drawn into `rect` (cells, the uiImageRect
  // convention), in array order, back to front.
  iconParts?: BIconPart[];

  // Steam workshop id of the source mod; undefined ⇒ vanilla building.
  mod?: string;
  modTitle?: string;

  // --- Attachment (see BBuildingDef2024). All absent on an ordinary building. ---
  // Hardpoint tag this building must sit on: "Rocket" for rocket modules. Other tags
  // (OilWell, MonumentMiddle, ...) are carried but nothing models them yet.
  attachableTo?: string;
  // The cell that has to land on the hardpoint, as an offset from the origin cell.
  attachablePosition?: { x: number; y: number };
  // Hardpoints this building offers to others, as offsets from its origin cell.
  attachPoints?: BuildingAttachPoint[];
  // Present exactly on rocket modules.
  rocketModule?: RocketModuleInfo;

  // Which user settings the completed building accepts, with their ranges. Absent
  // when it accepts none of the ones below.
  settings?: BuildingSettingsInfo;
}

// What database-2024.json leaves out of a building record (see record-defaults.ts).
// The value an ordinary building has, chosen once here rather than measured on an
// import: an unrotatable 1x1 building on the building layer and the base overlay,
// in the base game, with no utilities, room role or connection sprites.
export const BUILDING_DEFAULTS = {
  isTile: false,
  isFoundation: false,
  isUtility: false,
  isBridge: false,
  dragBuild: false,
  deprecated: false,
  debugOnly: false,
  backColor: 0xffffff,
  sizeInCells: { x: 1, y: 1 },
  sceneLayer: ZIndex.Building,
  // ObjectLayer.Building in the game.
  objectLayer: 1,
  permittedRotations: PermittedRotations.Unrotatable,
  viewMode: Overlay.Base,
  buildLocationRule: BuildLocationRule.Anywhere,
  tileableLeftRight: false,
  tileableTopBottom: false,
  connectionSprites: false,
  connectionScale: { x: 1, y: 1 },
  dlcIds: [],
  roomTags: [],
  utilities: [],
  uiScreens: [],
  sprites: { groupName: 'all sprites', spriteNames: [] },
  // Every building in the game has materials; empty only so a record without
  // them (hand-written, malformed) still loads instead of throwing in copyFrom.
  materialCategory: [],
  materialMass: [],
} as const;

// Fields earlier imports wrote that nothing reads. Packing drops them, so a
// record carried from an older database (RETAINED_MODS) does not bring them back.
const RETIRED_BUILDING_FIELDS = ['DefaultAnimState', 'drawSolid'];

// A building as database-2024.json stores it: the defaults above left out, and
// three names left out when they follow from the prefab id: `textureName` and
// `uiImage` are the prefab id, `kanimPrefix` is the texture name plus "_".
// A utility connection leaves out `isSecondary: false`.
export type BBuildingStored = Partial<BBuilding> & Pick<BBuilding, 'prefabId'>;

export function packBuilding(building: BBuilding): BBuildingStored {
  const packed: any = omitDefaults(building, BUILDING_DEFAULTS);
  for (const field of RETIRED_BUILDING_FIELDS) delete packed[field];
  const textureName = building.textureName ?? building.prefabId;
  if (building.textureName === building.prefabId) delete packed.textureName;
  if (building.kanimPrefix === textureName + '_') delete packed.kanimPrefix;
  if (building.uiImage === building.prefabId) delete packed.uiImage;
  if (packed.utilities)
    packed.utilities = packed.utilities.map((connection: UtilityConnection) => {
      if (connection.isSecondary !== false) return connection;
      const { isSecondary, ...rest } = connection;
      return rest;
    });
  return packed;
}

// Idempotent: a full record comes back equal to itself.
export function unpackBuilding(stored: BBuildingStored): BBuilding {
  const building = fillDefaults<BBuilding>(stored, BUILDING_DEFAULTS);
  building.textureName ??= building.prefabId;
  building.kanimPrefix ??= building.textureName + '_';
  building.uiImage ??= building.prefabId;
  building.utilities = building.utilities.map(connection =>
    connection.isSecondary == null ? { ...connection, isSecondary: false } : connection
  );
  return building;
}

// Static facts about what a prefab's side screen offers -- NOT the values a
// blueprint stores (those are `buildingData`). They give the settings catalogue the
// bounds and units for a bare number: `Valve.DesiredFlow` is just a float until the
// building says its valve tops out at 10 kg/s.
export interface BuildingSettingsInfo {
  prioritizable?: true;
  userNameable?: true;
  door?: { doorType: string; hasComplexUserControls: boolean; allowAutoControl: boolean };
  // kg/s.
  valve?: { conduitType: string; maxFlow: number };
  limitValve?: { conduitType: string; maxLimitKg: number; displayUnitsInsteadOfMass: boolean };
  userControlledCapacity?: {
    minCapacity: number;
    maxCapacity: number;
    wholeValues: boolean;
    // "kg", "Critters" or "Radbolts".
    units: string;
    source: string;
  };

  // --- Blueprints Expanded settings (OniExtract2024 #30). All absent on a
  // database imported from an older export, and every reader falls back to the
  // hand-kept tables in building-settings/ when they are. ---
  //
  // Each fact below is written only on a building whose copies carry its Key
  // (the export's `blueprintDataKeys`, which the import reads and does not
  // store): a fact present means the Key is carried. That is what makes a Key
  // creatable from export data, so the Key list itself never ships.

  // IThresholdSwitch: what `Threshold` is stored in, its soft range, and a new
  // sensor's own values. `storedUnit` is absent on a sensor from a mod the
  // exporter does not know; `valueName` is the game's name for the quantity.
  thresholdSwitch?: {
    storedUnit?: string;
    rangeMin: number;
    rangeMax: number;
    defaultThreshold: number;
    defaultActivateAbove: boolean;
    valueName?: string;
  };
  // Filterable: the phase the element picker offers ("Gas", "Liquid", "Solid").
  filterable?: { elementState: string };
  // SpaceHeater: the power slider's range, in watts. `sliderShown` is false on
  // the Liquid Tepidizer, whose power is chosen through turbo mode instead.
  spaceHeater?: {
    minPowerWatts: number;
    maxPowerWatts: number;
    defaultPowerWatts: number;
    sliderShown: boolean;
  };
  // IActivationRangeTarget. The labels are the game's, already paired with the
  // field they sit beside (Smart Battery returns its two values swapped and
  // swaps the labels to match).
  activationRange?: {
    minValue: number;
    maxValue: number;
    wholeNumbers: boolean;
    defaultActivateValue: number;
    defaultDeactivateValue: number;
    activateLabel?: string;
    deactivateLabel?: string;
  };
  // ITurboModeControl: a new building's state and the power drawn either way.
  turboMode?: { defaultOn: boolean; powerWatts: number; turboPowerWatts: number };
  // SuitLocker: a new dock's two flags.
  suitLocker?: { defaultIsConfigured: boolean; defaultIsWaitingForSuit: boolean };
  // SingleEntityReceptacle: what can be planted or placed here. Read the
  // accepted ids through GameItem.acceptedBy, never the fields directly.
  receptacle?: BuildingReceptacleInfo;
}

export interface BuildingReceptacleInfo {
  // The receptacle class: "PlantablePlot", "EggIncubator", "OrnamentReceptacle", ...
  type: string;
  // ReceptacleDirection on the unrotated building: "Top", "Bottom", "Side", "Any".
  direction: string;
  rotatable: boolean;
  // Natural Construction's planters: the plant is set free as a wild one.
  plantedWild?: true;
  // GameItem ids (seeds, eggs, pedestal items), sorted. One of the two is set:
  // a receptacle that takes nearly every catalogued item (shelf, pedestals)
  // stores only the ones it refuses, `[]` for none.
  acceptedEntities?: string[];
  acceptsAllItemsExcept?: string[];
}

export interface BuildingAttachPoint {
  offset: { x: number; y: number };
  tag: string;
}

// The hardpoint tag rocket modules attach to, and the one a LaunchPad offers.
export const ROCKET_ATTACH_TAG = 'Rocket';

export interface RocketModuleInfo {
  // Mass-like load the module adds to the rocket; speed is Σ enginePower / Σ burden.
  burden: number;
  // Non-zero on engines only.
  enginePower: number;
  fuelKilogramPerDistance: number;
  // The game's own SelectModuleCondition names, verbatim. The stack-shape ones the
  // analyzer understands: TopOnly, EngineOnBottom, LimitOneEngine,
  // LimitOneCommandModule, LimitOneRoboPilotModule, RocketHeightLimit.
  buildConditions: string[];
  // Engines only: the tallest stack, in cells, this engine can lift.
  engineMaxHeight?: number;
}

// All sprites for a building
// TODO since all sprites for a building are inside the same group, we don't need this class anymore. spriteNames should go directly into the BBuilding class
export class BSpriteGroup {
  groupName: string;
  spriteNames: string[] = [];

  constructor(groupName: string) {
    this.groupName = groupName;
  }

  static clone(original: BSpriteGroup) {
    let returnValue = new BSpriteGroup(original.groupName);

    returnValue.spriteNames = [];
    for (let spriteName of original.spriteNames) returnValue.spriteNames.push(spriteName);

    return returnValue;
  }
}
