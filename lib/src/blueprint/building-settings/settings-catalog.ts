import {
  THRESHOLD_SENSORS,
  ThresholdSensorSpec,
  thresholdSpecWithExport,
} from './threshold-sensors';
import { OniItem } from '../../oni-item';
import { BuildingSettingsInfo } from '../../b-export/b-building';
import { BuildingSkinKind, SKIN_STORAGE } from '../../b-export/b-building-skin';

// Curated catalogue of the BlueprintsV2 `buildingData` component keys we
// know how to display (and, from phase 3, edit) — spec/building-settings-plan.md
// "Automation keys in scope" table, verified against
// spec/blueprintsv2-import-spec.md §3. Every other `Key` a file may carry
// (`AccessControl`, `PixelPack`, `FlatTagFilterable`, `LogicClusterLocationSensor`,
// the `BuildingFacade`/`Artable` skins, ...) is preserved opaquely and never
// reaches this table.

// 'cycleFraction': a 0-1 fraction of a 600s in-game cycle (LogicTimeOfDaySensor),
// displayed as a percentage. 's': seconds, with a cycle count appended for long
// durations. 'bit': a 0-3 ribbon bit index. '%': a plain percentage, reserved.
export type SettingUnit = 's' | 'cycleFraction' | 'bit' | '%';

export type SettingFieldType =
  | 'bool'
  | 'float'
  | 'int'
  | 'string'
  | 'enum'
  | 'element'
  | 'tagSet'
  // A prefab id chosen from what the building's receptacle accepts: the seed in
  // a farm tile, the egg in an incubator (BuildingSettingsInfo.receptacle).
  | 'entity'
  // A building skin or artwork id (BuildingSkin). Never a row of the settings
  // list: the panel gives skins a picker of their own, which also has to offer
  // the building's own look, and that is the Key being absent.
  | 'skin';

export interface SettingFieldDescriptor {
  // Property name inside the component's `Value` object.
  field: string;
  // Display label. Plain English text in v1 — the site's chrome (this
  // included) ships English-only; see spec/search-followups.md's "UI
  // localization state".
  labelKey: string;
  type: SettingFieldType;
  unit?: SettingUnit;
  min?: number;
  max?: number;
  // type: 'enum' only. Keyed by the raw stored integer.
  enumLabels?: Record<number, string>;
  // type: 'enum' only. The stored values in the order the editor offers them,
  // where that is not ascending stored value. A value not listed follows the
  // listed ones, in stored-value order.
  enumOrder?: number[];
  // Preserved and round-tripped, never shown or offered for edit. Only
  // `LogicTimerSensor.timeElapsedInCurrentState` today — a runtime value the
  // mod's TryApplyData still requires present in a written Value object.
  hidden?: boolean;
  // Shown but never offered for edit. For a value the editor has no sensible
  // control for (a prefab tag the mod resolves through TagManager -- any typo
  // becomes an order for a thing that does not exist) and which a reader still
  // wants to see.
  readOnly?: boolean;

  // Affine stored <-> display conversion, for fields whose stored value is a
  // raw sim number rather than what the game showed the player:
  //   display = stored * displayScale + displayOffset
  // Both default to the `unit`-derived legacy behaviour (see displayScaleOf)
  // when absent, so a descriptor that sets neither is unchanged.
  displayScale?: number;
  displayOffset?: number;
  // Literal suffix rendered after the input ('g', '°C', 'lux', ...). When
  // absent the UI falls back to the symbol implied by `unit`.
  unitSuffix?: string;
  // Display-space rounding and input step.
  decimals?: number;
  step?: number;
  // type: 'bool' only. A boolean that is really a two-way choice rather than
  // an on/off switch — rendered as a pair of labelled options instead of a
  // checkbox, and formatted with these words instead of On/Off.
  booleanLabels?: { whenTrue: string; whenFalse: string };
  // type: 'bool' only. The stored field means the opposite of the checkbox the
  // player saw, so display and edit both negate it. `Automatable.automationOnly`
  // is the case: the game's side screen offers "Allow Manual Use", which is on
  // exactly when automationOnly is false.
  invert?: boolean;
  // The stored field is a JSON *string* of an object rather than the value itself
  // (`Prioritizable.masterPrioritySetting` is
  // "{\"priority_class\":0,\"priority_value\":9}"), and this descriptor reads and
  // writes ONE property of it. Every other property is kept verbatim on write. Go
  // through readSettingField/writeSettingField rather than indexing the Value.
  jsonProperty?: string;
  // jsonProperty only. The row is offered only while another property of the same
  // serialized object holds this value; otherwise the entry is preserved and not
  // shown, exactly like a field the Value lacks.
  jsonGuard?: { property: string; equals: number | string | boolean };
  // type: 'element' only. The `forceTag` passed to app-cell-element-picker
  // (`Gas`/`Liquid`/`Solid`) — filled in per prefab by resolveSettingDescriptors
  // from FILTERABLE_BUILDINGS, since one `Filterable` catalogue entry serves
  // buildings of every phase.
  elementForceTag?: string;
  // type: 'entity' only. The prefab ids the picker offers, filled in per prefab
  // by resolveSettingDescriptors from the export's receptacle. Absent: nothing
  // is known about what fits, and the stored id is shown without a picker.
  entityOptions?: string[];
  // type: 'skin' only.
  skinKind?: BuildingSkinKind;
}

// The above/below choice every threshold sensor carries. It is a direction,
// not an on/off state, so a checkbox labelled "Activate above threshold" makes
// the reader negate it in their head to understand "below"; the game's own
// side screen shows the two directions side by side.
const ABOVE_BELOW: Pick<SettingFieldDescriptor, 'labelKey' | 'type' | 'booleanLabels'> = {
  labelKey: 'Active',
  type: 'bool',
  booleanLabels: { whenTrue: 'Above', whenFalse: 'Below' },
};

// Door.ControlState, the game's own enum order: Auto, Opened, Locked. The words
// are the three states the door side screen offers
// (UI.UISIDESCREENS.DOOR_TOGGLE_SIDE_SCREEN.AUTO / .OPEN / .CLOSE -- "Door is
// locked"). The real mod export in __tests__/fixtures stores 0 on its Mechanized
// Airlock.
export const DOOR_STATE_AUTO = 0;
const DOOR_STATE_LABELS: Record<number, string> = {
  [DOOR_STATE_AUTO]: 'Auto',
  1: 'Open',
  2: 'Locked',
};

// PriorityScreen.PriorityClass.basic -- the ordinary 1-9 scale. The other classes
// (urgent, personal needs, the yellow-alert "top priority", involuntary) reuse
// priority_value with a different meaning, so the 1-9 row is offered for this one
// alone.
const PRIORITY_CLASS_BASIC = 0;

const THRESHOLD_KEY = 'IThresholdSwitch';
const PRIORITIZABLE_KEY = 'Prioritizable';
const DOOR_KEY = 'Door';
const VALVE_KEY = 'Valve';
const LIMIT_VALVE_KEY = 'LimitValve';
const USER_CAPACITY_KEY = 'IUserControlledCapacity';
const STORAGE_TILE_KEY = 'StorageTile';
const FILTERABLE_KEY = 'Filterable';
const TREE_FILTERABLE_KEY = 'TreeFilterable';
const TURBO_MODE_KEY = 'ITurboModeControl';
const SUIT_LOCKER_KEY = 'SuitLocker';
const SPACE_HEATER_KEY = 'SpaceHeater';
const ACTIVATION_RANGE_KEY = 'IActivationRangeTarget';
export const RECEPTACLE_KEY = 'SingleEntityReceptacle';

// Buildings whose accepted-materials filter we can create from scratch. Kept
// narrow on purpose: the *default* is verified (see below), but whether a given
// prefab carries a TreeFilterable component at all is a per-building fact, and
// writing the key onto a building without one would render an editable row for
// a setting the mod then ignores. Extend it as captures confirm more carriers;
// an imported blueprint's filter is editable on ANY carrier already, since that
// path needs the key to be present rather than created.
export const TREE_FILTERABLE_BUILDINGS: string[] = ['SolidConduitInbox', 'StorageLockerSmart'];

// The Critter Sensor. Handled like a threshold sensor (its own Key is the
// single canonical settings key; the stowaway Switch and a redundant
// IThresholdSwitch echo are both suppressed) but kept out of THRESHOLD_SENSORS
// because it needs no unit conversion and its IThresholdSwitch is suppressed
// rather than rewritten. See threshold-sensors.ts.
export const CRITTER_COUNT_SENSOR_ID = 'LogicCritterCountSensor';

// Buildings whose one editable setting is the mod's `Filterable` key — a single
// element chosen from a picker. The 5 element sensors detect the chosen element;
// the 2 filters divert it. Value maps 1:1 to the picker's `forceTag`
// (Gas/Liquid/Solid), which is fixed per prefab in the game's own config
// (Filterable.filterElementState), not a user choice. The stored SelectedTag is
// an element id string ("Oxygen"); NONE_TAG ("Void") is "nothing selected".
export const NONE_TAG = 'Void';
//
// The list is every `Filterable` carrier the game declares that also exists in
// database-2024.json, taken from the Configs rather than guessed from names:
// each one's phase is the `filterElementState` its own Config assigns. The
// decompile has eleven Configs assigning it, plus `DevPump`, which extends
// Filterable and assigns `filterElementState = this.elementState` on spawn.
// `elementSensorFilterableCarriers` in the spec walks the shipped database
// against this table so a future import cannot quietly add a carrier we then
// render with the wrong element pool.
export const FILTERABLE_BUILDINGS: Record<string, string> = {
  LogicElementSensorGas: 'Gas',
  LogicElementSensorLiquid: 'Liquid',
  GasConduitElementSensor: 'Gas',
  LiquidConduitElementSensor: 'Liquid',
  SolidConduitElementSensor: 'Solid',
  GasFilter: 'Gas',
  LiquidFilter: 'Liquid',

  // Missed when this table first shipped (#244). Without an entry a building
  // still shows an Element row -- the catalogue has the `Filterable` key -- but
  // the picker falls back to the default Gas/Liquid pool and there is no Set
  // button, because the creatable-key registration below only walks this table.
  // A Solid Filter was therefore unsettable and offered the wrong elements.
  SolidFilter: 'Solid',
  RocketInteriorGasOutput: 'Gas',
  RocketInteriorLiquidOutput: 'Liquid',
  RocketInteriorSolidOutput: 'Solid',

  // DevPump{Gas,Liquid,Solid}. Debug buildings, and included deliberately:
  // `DebugOnly` is not `Deprecated` -- the game reveals these in a debug build
  // menu rather than hiding them everywhere (BuildingDef: `!Deprecated &&
  // (!DebugOnly || Game.Instance.DebugOnlyBuildingsAllowed)`) -- and this site's
  // build menu offers them unconditionally, so a blueprint here can already
  // contain one. They carry a real phase: DevPump.OnSpawn assigns
  // `filterElementState = this.elementState`, which each Config sets.
  DevPumpGas: 'Gas',
  DevPumpLiquid: 'Liquid',
  DevPumpSolid: 'Solid',
};

const ELEMENT_PHASES = ['Gas', 'Liquid', 'Solid'];

// The export's `filterable.elementState` when the database has one for the
// prefab -- which covers a mod's filter and whatever a game update adds -- and
// the table above otherwise (no database loaded, or one from an older export).
export function filterableBuildingForceTag(prefabId: string): string | undefined {
  const exported = buildingSettingsInfo(prefabId)?.filterable?.elementState;
  if (exported != null && ELEMENT_PHASES.includes(exported)) return exported;
  return Object.prototype.hasOwnProperty.call(FILTERABLE_BUILDINGS, prefabId)
    ? FILTERABLE_BUILDINGS[prefabId]
    : undefined;
}

// How a building's `IThresholdSwitch` is read: THRESHOLD_SENSORS for how the
// number is shown, the export for its range and a new sensor's own values, and
// the export alone for a sensor the table does not list. Never the Critter
// Sensor, whose IThresholdSwitch only echoes its own Key (see below).
export function thresholdSpecFor(prefabId: string): ThresholdSensorSpec | undefined {
  if (prefabId == CRITTER_COUNT_SENSOR_ID) return undefined;
  return thresholdSpecWithExport(prefabId, buildingSettingsInfo(prefabId)?.thresholdSwitch);
}

// Sensors extend `Switch`, so a copied one carries a stowaway `switchedOn`
// holding its sampled output — never a setting. True for every threshold
// sensor, the critter sensor, and the element sensors (the 2 filters have no
// Switch, so this is a harmless no-op for them).
function suppressesStowawaySwitch(prefabId: string): boolean {
  return (
    thresholdSpecFor(prefabId) != null ||
    prefabId == CRITTER_COUNT_SENSOR_ID ||
    filterableBuildingForceTag(prefabId) != null
  );
}

// Keyed by the component `Key` (nameof the ONI component class — the mod's
// own registry, API_Methods.cs RegisterVanillaBuildings()).
// EightDirection, the game's own enum order, counter-clockwise from Up: Up,
// UpLeft, Left, DownLeft, Down, DownRight, Right, UpRight (OniExtract2024
// GAME_INTERNALS.md indexes the radbolt output icons by (int)EightDirection in
// that order). Measured in game 2026-12-11 (U60-766861): a Radbolt Generator
// and a Radbolt Reflector built firing left both store Direction 2. Labelled
// the way the Radbolt direction side screen labels them
// (UI.UISIDESCREENS.HIGHENERGYPARTICLEDIRECTIONSIDESCREEN.DIRECTION_N ...
// .DIRECTION_NW in strings.json) -- strings.json lists those clockwise, which
// is not the enum's order.
const EIGHT_DIRECTION_LABELS: Record<number, string> = {
  0: 'N',
  1: 'NW',
  2: 'W',
  3: 'SW',
  4: 'S',
  5: 'SE',
  6: 'E',
  7: 'NE',
};

// The dropdown lists the eight directions clockwise from N, as a compass reads,
// not by stored value (which runs counter-clockwise).
const EIGHT_DIRECTION_COMPASS_ORDER = [0, 7, 6, 5, 4, 3, 2, 1];

// WorkableReactable.AllowedDirection, the game's own enum order: Any, Left,
// Right. The Duplicant Checkpoint's (and one-way doors') side screen.
const ALLOWED_DIRECTION_LABELS: Record<number, string> = {
  0: 'Both',
  1: 'Left only',
  2: 'Right only',
};

export const SETTINGS_CATALOG: Record<string, SettingFieldDescriptor[]> = {
  Switch: [{ field: 'switchedOn', labelKey: 'On', type: 'bool' }],

  LogicTimerSensor: [
    { field: 'onDuration', labelKey: 'On duration', type: 'float', unit: 's', min: 0 },
    { field: 'offDuration', labelKey: 'Off duration', type: 'float', unit: 's', min: 0 },
    {
      field: 'timeElapsedInCurrentState',
      labelKey: 'Time elapsed in current state',
      type: 'float',
      unit: 's',
      hidden: true,
    },
    { field: 'displayCyclesMode', labelKey: 'Display in cycles', type: 'bool' },
  ],

  // Verified in game (issue #238): both fields are a 0-1 fraction of the cycle,
  // not seconds into it as a secondhand buildingData reference claimed. Set to
  // 30% / 15% on the side screen, a copy exports startTime 0.2966114 and
  // duration 0.151766792; seconds would have stored 180 and 90. The percentage
  // display below is therefore correct as it stands.
  LogicTimeOfDaySensor: [
    { field: 'startTime', labelKey: 'Start time', type: 'float', unit: 'cycleFraction', min: 0, max: 1 },
    { field: 'duration', labelKey: 'Duration', type: 'float', unit: 'cycleFraction', min: 0, max: 1 },
  ],

  LogicCounter: [
    { field: 'maxCount', labelKey: 'Target count', type: 'int', min: 1, max: 10 },
    { field: 'resetCountAtMax', labelKey: 'Reset at target', type: 'bool' },
    { field: 'advancedMode', labelKey: 'Advanced mode', type: 'bool' },
  ],

  LogicGateBuffer: [
    { field: 'DelayAmount', labelKey: 'Delay', type: 'float', unit: 's', min: 0 },
  ],
  LogicGateFilter: [
    { field: 'DelayAmount', labelKey: 'Delay', type: 'float', unit: 's', min: 0 },
  ],

  LogicRibbonReader: [
    { field: 'selectedBit', labelKey: 'Bit', type: 'int', unit: 'bit', min: 0, max: 3 },
  ],
  LogicRibbonWriter: [
    { field: 'selectedBit', labelKey: 'Bit', type: 'int', unit: 'bit', min: 0, max: 3 },
  ],

  LogicCritterCountSensor: [
    // RangeMin 0 / RangeMax 64 — read off the decompiled LogicCritterCountSensor
    // and since confirmed against a sandbox game (soft, like every threshold
    // sensor bound: the setter does not enforce it).
    { field: 'countThreshold', labelKey: 'Threshold', type: 'int', min: 0, max: 64 },
    { field: 'activateOnGreaterThan', ...ABOVE_BELOW },
    { field: 'countCritters', labelKey: 'Count critters', type: 'bool' },
    { field: 'countEggs', labelKey: 'Count eggs', type: 'bool' },
  ],

  // Element sensors and Gas/Liquid Filter. One element id string; the picker's
  // phase filter is set per prefab by resolveSettingDescriptors (elementForceTag).
  Filterable: [{ field: 'SelectedTag', labelKey: 'Element', type: 'element' }],

  // The accepted-materials filter, carried by the Conveyor Loader, the Smart
  // Storage Bin and every other storage building the mod can copy. Unlike
  // `Filterable` (one element) this is a *set*, and it is stored serialized —
  // see decodeTagSet/encodeTagSet.
  //
  // The mod applies these two fields independently (two separate null checks in
  // DataTransfer_TreeFilterable), so unlike almost every other key a Value
  // missing one of them still applies the other. That makes it the second
  // exception to the "TryApplyData bails on the whole Value" rule, alongside
  // LogicAlarm.
  //
  // Both labels come from the game's shipped strings rather than the C# field
  // names -- the mistake #251 fixed for the activation range.
  // `.ONLYALLOWTRANSPORTITEMSBUTTON` is "Sweep Only" ("Only store objects
  // marked Sweep in this container"), a very different thing from the "only
  // fetch marked items" its field name suggests.
  //
  // The tag set is shortened from the game's "Element Filter"
  // (TREEFILTERABLESIDESCREEN.TITLE) to just "Filter": the row sits inside a
  // panel that already has an Elements section for the building's construction
  // material, and two things called Element next to each other read as related
  // when they are not.
  TreeFilterable: [
    { field: 'acceptedTagSet', labelKey: 'Filter', type: 'tagSet' },
    { field: 'onlyFetchMarkedItems', labelKey: 'Sweep Only', type: 'bool' },
  ],

  LogicAlarm: [
    { field: 'notificationName', labelKey: 'Name', type: 'string', max: 200 },
    { field: 'notificationTooltip', labelKey: 'Tooltip', type: 'string', max: 400 },
    // Klei's NotificationType enum values are unverified here (spec §6 Q5) —
    // shown as a raw integer rather than guessing labels.
    { field: 'notificationType', labelKey: 'Notification type', type: 'int' },
    { field: 'pauseOnNotify', labelKey: 'Pause on notify', type: 'bool' },
    { field: 'zoomOnNotify', labelKey: 'Zoom on notify', type: 'bool' },
    { field: 'cooldown', labelKey: 'Cooldown', type: 'float', unit: 's', min: 0 },
  ],

  // Direction first: it frames the number that follows ("active above ... 1000 g"),
  // and it is the field a reader checks first when scanning a sensor.
  IThresholdSwitch: [
    { field: 'ActivateAboveThreshold', ...ABOVE_BELOW },
    { field: 'Threshold', labelKey: 'Threshold', type: 'float' },
  ],

  // Verified in game (issue #238) on all three carriers a copy can produce --
  // Smart Battery, Liquid Reservoir, Gas Reservoir. Each stores the side
  // screen's own numbers raw, 0-100, NOT normalised 0-1 as a secondhand
  // buildingData reference claimed: set high 80 / low 20, all three export
  // `ActivateValue: 80, DeactivateValue: 20`.
  //
  // The component's field names are inverted relative to what the player sees.
  // `ActivateValue` holds the HIGH threshold and `DeactivateValue` the LOW one,
  // so the catalogue's original "Activate value" label named 80 as the value
  // that turns the building on -- the opposite of what it does. The game's own
  // side screens say high/low on every carrier, so these are flat labels rather
  // than a per-prefab override through resolveSettingDescriptors.
  //
  // unitSuffix, not `unit: '%'`: the stored value is already 0-100, and `unit`
  // would put it through displayScaleOf's x100.
  IActivationRangeTarget: [
    {
      field: 'ActivateValue',
      labelKey: 'High threshold',
      type: 'float',
      unitSuffix: '%',
      min: 0,
      max: 100,
    },
    {
      field: 'DeactivateValue',
      labelKey: 'Low threshold',
      type: 'float',
      unitSuffix: '%',
      min: 0,
      max: 100,
    },
  ],

  BuildingEnabledButton: [{ field: 'IsEnabled', labelKey: 'Enabled', type: 'bool' }],

  // --- Per-building toggles and sliders the mod has carried since its 6.x
  // "stores more building settings" releases (Steam change notes 6.0-6.2,
  // 2026-06/07) and which were preserved here only as "other stored settings".
  // Shapes read off DataTransferHelpers.cs at Sgt_Imalas-Oni-Mods@12fed6b6 and
  // confirmed unchanged in the 7.7.0 build (the registered Key list in the
  // shipped DLL is the same 37 names). Each handler copies the component field
  // as is, so no scaling anywhere below unless the comment says so. ---

  // Written only when repairs are forbidden (the handler returns null for the
  // default), so a stored entry is always `true`; applied by CancelRepair.
  Repairable: [{ field: 'ForbiddenRepair', labelKey: 'Forbid repairs', type: 'bool' }],

  // Likewise written only when auto-disinfect is OFF; the apply side honours
  // both values, so an edit back to true is still meaningful.
  AutoDisinfectable: [
    { field: 'enableAutoDisinfect', labelKey: 'Auto-disinfect', type: 'bool' },
  ],

  // Refrigerator / Ration Box "spiced food only" toggle; written only when on.
  FoodStorage: [{ field: 'SpicedFoodOnly', labelKey: 'Spiced food only', type: 'bool' }],

  // Generators with a battery-refill slider (the handler skips the ones with
  // ignoreBatteryRefillPercent). Stored as the component's 0-1 fraction, shown
  // as the percentage the side screen shows. NOT verified in a sandbox game
  // yet -- if a capture shows 50 where the game said 50 %, drop displayScale.
  EnergyGenerator: [
    {
      field: 'batteryRefillPercent',
      labelKey: 'Battery refill threshold',
      type: 'float',
      unitSuffix: '%',
      displayScale: 100,
      min: 0,
      max: 1,
      step: 1,
      decimals: 0,
    },
  ],

  // Space Heater / Liquid Tepidizer target wattage (the handler only stores it
  // for a heater that produceHeat); SetUserSpecifiedPowerConsumptionValue.
  SpaceHeater: [
    {
      field: 'CurrentPowerConsumption',
      labelKey: 'Power',
      type: 'float',
      unitSuffix: 'W',
      min: 0,
      step: 1,
      decimals: 0,
    },
  ],

  // Triage Cot: the health slider below which a Duplicant is sent to the cot.
  // Stored as the slider's own 0-100 number (ISliderControl.SetSliderValue).
  Clinic: [
    {
      field: 'sicknessSliderValue',
      labelKey: 'Health threshold',
      type: 'float',
      unitSuffix: '%',
      min: 0,
      max: 100,
      step: 1,
      decimals: 0,
    },
  ],

  DirectionControl: [
    {
      field: 'allowedDirection',
      labelKey: 'Direction',
      type: 'enum',
      enumLabels: ALLOWED_DIRECTION_LABELS,
    },
  ],

  // Radbolt Reflector. The generator's own Direction is on
  // HighEnergyParticleSpawner below.
  HighEnergyParticleRedirector: [
    {
      field: 'Direction',
      labelKey: 'Direction',
      type: 'enum',
      enumLabels: EIGHT_DIRECTION_LABELS,
      enumOrder: EIGHT_DIRECTION_COMPASS_ORDER,
    },
  ],

  // Planter boxes, farm tiles, hydroponic farms, incubators, pedestals: what
  // was planted (or ordered) there, as the prefab tag the mod resolves with
  // TagManager.Create -- a plant's seed id (PrickleFlowerSeed), an egg, an item.
  // The handler reads all three fields and bails if any is missing, so the
  // empty filter tag must survive an edit of the toggle. An empty string is
  // "nothing requested": the handler writes one for an empty receptacle and
  // places no order when it reads one. The tag is picked from what the export
  // says the building accepts (entityOptions, filled in per prefab), never
  // typed: a mistyped tag silently orders nothing. The mutation stays read-only.
  [RECEPTACLE_KEY]: [
    { field: 'requestedEntityTag', labelKey: 'Planted', type: 'entity' },
    {
      field: 'requestedEntityAdditionalFilterTag',
      labelKey: 'Mutation',
      type: 'string',
      readOnly: true,
    },
    { field: 'autoReplaceEntity', labelKey: 'Auto-replant', type: 'bool' },
  ],

  // --- Keys whose bounds and units depend on the building. The entries below are
  // the unbounded fallback; resolveSettingDescriptors fills in the range the export
  // records for the prefab (OniItem.settings). ---

  // The build priority. Stored serialized, like TreeFilterable's tag set but an
  // object: masterPrioritySetting is "{\"priority_class\":0,\"priority_value\":9}".
  // Offered on the basic class only (see PRIORITY_CLASS_BASIC). 1-9 is the game's
  // own scale (UI.PRIORITYSCREEN.BASIC: "1: Least Urgent / 9: Most Urgent").
  [PRIORITIZABLE_KEY]: [
    {
      field: 'masterPrioritySetting',
      jsonProperty: 'priority_value',
      jsonGuard: { property: 'priority_class', equals: PRIORITY_CLASS_BASIC },
      labelKey: 'Priority',
      type: 'int',
      min: 1,
      max: 9,
    },
  ],

  [DOOR_KEY]: [
    { field: 'requestedState', labelKey: 'Door', type: 'enum', enumLabels: DOOR_STATE_LABELS },
  ],

  // Stored in kg/s, shown in g/s as the game's Flow Control screen shows it: a
  // Liquid Valve set to 4832 g/s exports DesiredFlow 4.832. The max comes from the
  // prefab (Gas Valve 1 kg/s, Liquid Valve 10 kg/s).
  [VALVE_KEY]: [
    {
      field: 'DesiredFlow',
      labelKey: 'Flow rate',
      type: 'float',
      unitSuffix: 'g/s',
      displayScale: 1000,
      decimals: 1,
      step: 10,
      min: 0,
    },
  ],

  // The Meter Valves. kg on the gas and liquid ones, a unit count on the Conveyor
  // Meter (displayUnitsInsteadOfMass); the max is the prefab's maxLimitKg. The
  // shape is the mod source's DataTransfer_LimitValve, `{ Limit }`, a float.
  [LIMIT_VALVE_KEY]: [
    { field: 'Limit', labelKey: 'Limit', type: 'float', unitSuffix: 'kg', min: 0 },
  ],

  // The storage cap ("Storage Capacity Control", "Max:"). kg, critters or radbolts
  // depending on the building, which also sets the range and whether it is a whole
  // number. The Storage Tile keeps its capacity under its own Key instead (below).
  [USER_CAPACITY_KEY]: [
    { field: 'UserMaxCapacity', labelKey: 'Max capacity', type: 'float', unitSuffix: 'kg', min: 0 },
  ],

  // The Storage Tile's own Key (issue #268). Shape from the mod source,
  // DataTransfer_StorageTile: `{ TargetTag: smi.TargetTag.ToString(),
  // UserMaxCapacity: smi.UserMaxCapacity }`. The tile's capacity sits on its
  // state machine instance, which the IUserControlledCapacity handler's
  // TryGetComponent does not look at -- presumably why this handler carries it.
  // Whether a copied tile also stores an IUserControlledCapacity entry is not
  // known until a capture shows one.
  //
  // TargetTag is the item the tile is set to hold, picked on the game's
  // single-item side screen ("Select an item for storage below."). That screen
  // is titled "Element Filter" (SINGLEITEMSELECTIONSIDESCREEN.TITLE), shortened
  // to "Filter" for the same reason as TreeFilterable's row. The tile holds
  // "selected non-edible solids" (its DESC), hence the Solid picker. The stored
  // string is a tag name that TagManager.Create reads back, the same form as
  // Filterable's SelectedTag, so a tag the site cannot resolve shows by name.
  //
  // The handler returns on a missing TargetTag *before* it reads the capacity,
  // so a Value must keep both: edit-only-when-present, and setBuildingSetting
  // only ever replaces one field. The capacity's range comes from the export's
  // StorageTile.Def (withBuildingRange), the same one IUserControlledCapacity
  // takes on this prefab.
  [STORAGE_TILE_KEY]: [
    { field: 'TargetTag', labelKey: 'Filter', type: 'element', elementForceTag: 'Solid' },
    { field: 'UserMaxCapacity', labelKey: 'Max capacity', type: 'float', unitSuffix: 'kg', min: 0 },
  ],

  // The Radbolt Chamber and the Radbolt Generator (issue #254): two Keys, not
  // one. The mod registers a handler under each class name (API_Methods.cs);
  // `ISingleSliderControl`, the game-side interface both sliders implement, is
  // never registered and so never appears in a file. Shapes from the mod
  // source: DataTransfer_HEPBattery writes `{ particleThreshold }`, and
  // DataTransfer_HighEnergyParticleSpawner writes `{ Direction, particleThreshold }`.
  //
  // The handlers copy the component's float as is, so the number is the one the
  // slider showed: unitSuffix, no `unit`, no scale (the #251 trap). "Radbolt
  // threshold" is the game's own side-screen title (RADBOLTTHRESHOLDSIDESCREEN /
  // HEPSWITCHSIDESCREEN). No `max`: the sliders' ranges are per-building Config
  // values the export does not carry, and a wrong bound would pull a legitimate
  // stored value down on the first edit.
  //
  // The generator's `Direction` (an EightDirection int) is catalogued with the
  // reflector's labels; the handler reads Direction first and returns without
  // it, so an edit of either row must keep the other (setBuildingSetting does).
  HEPBattery: [
    {
      field: 'particleThreshold',
      labelKey: 'Radbolt threshold',
      type: 'float',
      unitSuffix: 'radbolts',
      min: 0,
      step: 1,
    },
  ],
  HighEnergyParticleSpawner: [
    {
      field: 'Direction',
      labelKey: 'Direction',
      type: 'enum',
      enumLabels: EIGHT_DIRECTION_LABELS,
      enumOrder: EIGHT_DIRECTION_COMPASS_ORDER,
    },
    {
      field: 'particleThreshold',
      labelKey: 'Radbolt threshold',
      type: 'float',
      unitSuffix: 'radbolts',
      min: 0,
      step: 1,
    },
  ],

  // The player-given name. No length bound: the string bound doubles as a
  // truncation on commit, and an untouched default name ("<link=...>Storage
  // Bin</link>", markup and all) must survive a blur unchanged.
  UserNameable: [{ field: 'savedName', labelKey: 'Name', type: 'string' }],

  // The game's side screen (AUTOMATABLE_SIDE_SCREEN.ALLOWMANUALBUTTON) says
  // "Allow Manual Use" -- "Allow Duplicants to manually manage these storage
  // materials" -- and it is ticked when the stored automationOnly is FALSE. So
  // the row is both renamed and negated; showing the raw field would have the
  // player read every value backwards.
  Automatable: [
    { field: 'automationOnly', labelKey: 'Allow Manual Use', type: 'bool', invert: true },
  ],

  // --- Keys Blueprints Expanded has stored since 7.8 (read off the 7.9.2
  // build: OniExtract2024 EXPORT_SCHEMA.md, "Blueprint settings"). ---

  // Liquid Tepidizer and Space Cadet Centrifuge. Always stored. On the
  // Tepidizer turbo IS the power level, and its `SpaceHeater` entry holds the
  // same choice as a wattage: see TURBO_POWER_MIRROR.
  [TURBO_MODE_KEY]: [{ field: 'IsTurboModeActive', labelKey: 'Turbo mode', type: 'bool' }],

  // The suit docks. Both always stored. A new dock is unconfigured; the game's
  // side screen then offers "Deliver Suit" (a Duplicant fetches one) and "Leave
  // Empty" (the next suited Duplicant docks theirs), and either choice
  // configures it. Two rows, as the two fields are stored, rather than one
  // three-way control, so the row and the stored Value cannot disagree.
  [SUIT_LOCKER_KEY]: [
    { field: 'isConfigured', labelKey: 'Configured', type: 'bool' },
    {
      field: 'isWaitingForSuit',
      labelKey: 'Suit',
      type: 'bool',
      booleanLabels: { whenTrue: 'Deliver Suit', whenFalse: 'Leave Empty' },
    },
  ],

  // --- Skins and artworks. One id each; the Key is absent for the building's
  // own look (the mod stores neither "DEFAULT_FACADE" nor "Default"). Catalogued
  // so the hover card can name them and the panel does not count them as
  // "other stored settings"; the panel edits them through its skin picker. ---
  [SKIN_STORAGE.facade.key]: [
    { field: SKIN_STORAGE.facade.field, labelKey: 'Skin', type: 'skin', skinKind: 'facade' },
  ],
  [SKIN_STORAGE.artwork.key]: [
    { field: SKIN_STORAGE.artwork.field, labelKey: 'Artwork', type: 'skin', skinKind: 'artwork' },
  ],
};

// A Klei tag as the mod serializes it. `IsValid` is a get-only property on the
// C# side, so only `Name` survives the trip back into a Tag — we write `true`
// because that is what the game itself emits, not because it is read.
export interface SettingTag {
  Name: string;
  IsValid: boolean;
}

// `acceptedTagSet` is stored *serialized*, as a JSON string:
//
//   "acceptedTagSet": "[{\"Name\":\"HatchEgg\",\"IsValid\":true}]"
//
// The mod writes it with `JsonConvert.SerializeObject(tags)` and reads it back
// with `t1.Value<string>()`, so the string is the only form it applies. We read
// and write that form alone.
//
// Never throws: a malformed value reads as an empty set rather than breaking
// the settings panel, matching how formatBuildingDataEntry treats a field whose
// shape it does not recognize.
export function decodeTagSet(raw: unknown): SettingTag[] {
  if (typeof raw != 'string' || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const names: string[] = [];
  for (const entry of parsed) {
    const name =
      typeof entry == 'string'
        ? entry
        : entry != null && typeof (entry as SettingTag).Name == 'string'
          ? (entry as SettingTag).Name
          : null;
    // A set, as the name says: the mod parses it into a HashSet<Tag>, so a
    // duplicate would silently collapse there anyway.
    if (name != null && name !== '' && !names.includes(name)) names.push(name);
  }
  return names.map(Name => ({ Name, IsValid: true }));
}

export function encodeTagSet(tags: readonly SettingTag[]): string {
  return JSON.stringify(tags.map(tag => ({ Name: tag.Name, IsValid: true })));
}

// The object a jsonProperty descriptor's field serializes, or null when the stored
// string is absent or not an object. Never throws.
function parseSerializedObject(raw: unknown): Record<string, any> | null {
  if (typeof raw != 'string' || raw.trim() === '') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed != null && typeof parsed == 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// The value a descriptor shows, read out of a buildingData `Value` object.
// `undefined` means "nothing to show for this descriptor": the field is missing,
// or -- for a jsonProperty descriptor -- the serialized object is malformed, lacks
// the property, or fails its guard. Callers treat undefined like a missing field:
// the entry is preserved and the row is not rendered.
export function readSettingField(
  descriptor: SettingFieldDescriptor,
  value: Record<string, any> | null | undefined
): any {
  if (value == null || typeof value != 'object' || !(descriptor.field in value)) return undefined;
  const raw = value[descriptor.field];
  if (descriptor.jsonProperty == null) return raw;

  const serialized = parseSerializedObject(raw);
  if (serialized == null || !(descriptor.jsonProperty in serialized)) return undefined;
  if (
    descriptor.jsonGuard != null &&
    serialized[descriptor.jsonGuard.property] !== descriptor.jsonGuard.equals
  )
    return undefined;
  return serialized[descriptor.jsonProperty];
}

// What to store in `Value[descriptor.field]` so that the descriptor reads back
// `next`. For an ordinary descriptor that is `next` itself; for a jsonProperty one
// it is the serialized object with that one property replaced and every other
// property (and their order) kept. Compact JSON, as Newtonsoft writes it.
//
// Holds to the reader's contract: a serialized field that readSettingField has
// nothing to show for is not writable either, and this throws rather than guess.
// Writing through a failed guard would overwrite a value that means something
// else (a top-priority entry's priority_value), and rebuilding a malformed string
// from `{}` would hand the game a priority with no class. The panel never gets
// here -- it only offers rows that read back -- so this is for a direct caller,
// the same way setBuildingSetting throws on a Key it cannot create.
export function writeSettingField(
  descriptor: SettingFieldDescriptor,
  value: Record<string, any> | null | undefined,
  next: any
): any {
  if (descriptor.jsonProperty == null) return next;
  const serialized = parseSerializedObject(value?.[descriptor.field]);
  if (
    serialized == null ||
    (descriptor.jsonGuard != null &&
      serialized[descriptor.jsonGuard.property] !== descriptor.jsonGuard.equals)
  )
    throw new Error(
      `writeSettingField: '${descriptor.field}.${descriptor.jsonProperty}' is not writable on this stored value`
    );
  serialized[descriptor.jsonProperty] = next;
  return JSON.stringify(serialized);
}

const CAPACITY_UNIT_SUFFIX: Record<string, string> = {
  kg: 'kg',
  Critters: 'critters',
  Radbolts: 'radbolts',
};

// The static settings facts the export records for a prefab, or undefined when the
// game database is not loaded or does not know the prefab (a unit test, a modded
// building). Every caller falls back to the unbounded catalogue entry.
function buildingSettingsInfo(prefabId: string): BuildingSettingsInfo | undefined {
  return OniItem.oniItemsMap?.get(prefabId)?.settings;
}

// Fills in the range and unit a building gives one of the range-carrying Keys.
// Bounds stay in STORED units, like every other catalogue bound.
function withBuildingRange(
  prefabId: string,
  key: string,
  base: SettingFieldDescriptor[]
): SettingFieldDescriptor[] {
  const info = buildingSettingsInfo(prefabId);
  if (info == null) return base;

  if (key == VALVE_KEY && info.valve != null) {
    const max = info.valve.maxFlow;
    return base.map(d => (d.field == 'DesiredFlow' ? { ...d, max } : d));
  }

  if (key == LIMIT_VALVE_KEY && info.limitValve != null) {
    const { maxLimitKg, displayUnitsInsteadOfMass } = info.limitValve;
    return base.map(d =>
      d.field == 'Limit'
        ? {
            ...d,
            max: maxLimitKg,
            unitSuffix: displayUnitsInsteadOfMass ? 'units' : 'kg',
            ...(displayUnitsInsteadOfMass ? { type: 'int' as const } : {}),
          }
        : d
    );
  }

  if ((key == USER_CAPACITY_KEY || key == STORAGE_TILE_KEY) && info.userControlledCapacity != null) {
    const capacity = info.userControlledCapacity;
    return base.map(d =>
      d.field == 'UserMaxCapacity'
        ? {
            ...d,
            min: capacity.minCapacity,
            max: capacity.maxCapacity,
            type: capacity.wholeValues ? ('int' as const) : ('float' as const),
            // A unit the importer has never seen fails the import, so the raw
            // name here is a fallback that should not be reachable.
            unitSuffix: CAPACITY_UNIT_SUFFIX[capacity.units] ?? capacity.units,
          }
        : d
    );
  }

  // The heater's slider range. A heater without a slider whose power turbo mode
  // chooses (the Liquid Tepidizer) stores a SpaceHeater entry that only repeats
  // that choice in watts: no row, like a sensor's stowaway Switch. The toggle is
  // the control, and creating it adopts a wattage the file already holds
  // (settingFieldFromEcho). A heater with neither slider nor turbo mode keeps
  // its row: nothing else could edit the wattage.
  if (key == SPACE_HEATER_KEY && info.spaceHeater != null) {
    const heater = info.spaceHeater;
    if (!heater.sliderShown && info.turboMode != null) return [];
    return base.map(d =>
      d.field == 'CurrentPowerConsumption'
        ? { ...d, min: heater.minPowerWatts, max: heater.maxPowerWatts }
        : d
    );
  }

  // The range, its step and the game's own labels for the two values.
  if (key == ACTIVATION_RANGE_KEY && info.activationRange != null) {
    const range = info.activationRange;
    const labels: Record<string, string | undefined> = {
      ActivateValue: range.activateLabel,
      DeactivateValue: range.deactivateLabel,
    };
    return base.map(d => ({
      ...d,
      labelKey: labels[d.field] || d.labelKey,
      min: range.minValue,
      max: range.maxValue,
      ...(range.wholeNumbers ? { step: 1, decimals: 0 } : {}),
    }));
  }

  // What the receptacle accepts, and what to call the thing in it.
  if (key == RECEPTACLE_KEY && info.receptacle != null) {
    const receptacle = info.receptacle;
    return base.map(d =>
      d.field == 'requestedEntityTag'
        ? {
            ...d,
            labelKey: receptacleLabel(receptacle.type),
            entityOptions: [...receptacle.acceptedEntities],
          }
        : d
    );
  }

  // A door that cannot be automated (the Bunker Door) is not offered Auto. A
  // stored Auto is still shown: the panel adds the current value to the choices.
  if (key == DOOR_KEY && info.door != null && !info.door.allowAutoControl)
    return base.map(d => {
      if (d.field != 'requestedState' || d.enumLabels == null) return d;
      const enumLabels = { ...d.enumLabels };
      delete enumLabels[DOOR_STATE_AUTO];
      return { ...d, enumLabels };
    });

  return base;
}

const RANGED_KEYS = [
  VALVE_KEY,
  LIMIT_VALVE_KEY,
  USER_CAPACITY_KEY,
  STORAGE_TILE_KEY,
  DOOR_KEY,
  SPACE_HEATER_KEY,
  ACTIVATION_RANGE_KEY,
  RECEPTACLE_KEY,
];

// What a receptacle's occupant is called, by the game's receptacle class. A
// plot is planted; an incubator holds an egg; a pedestal or shelf an item.
export function receptacleLabel(receptacleType: string | undefined): string {
  if (receptacleType == 'EggIncubator') return 'Egg';
  if (receptacleType == null || receptacleType == 'PlantablePlot') return 'Planted';
  return 'Item';
}

export function isKnownSettingsKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(SETTINGS_CATALOG, key);
}

// The stored -> display multiplier for a descriptor. An explicit displayScale
// wins; otherwise the legacy unit-derived rule applies, where a 0-1 fraction
// (LogicTimeOfDaySensor) is edited as a 0-100 number to match the game's own
// side screen. Every other unit round-trips 1:1.
function displayScaleOf(descriptor: SettingFieldDescriptor): number {
  if (descriptor.displayScale != null) return descriptor.displayScale;
  return descriptor.unit == 'cycleFraction' || descriptor.unit == '%' ? 100 : 1;
}

export function toDisplayValue(descriptor: SettingFieldDescriptor, stored: number): number {
  return stored * displayScaleOf(descriptor) + (descriptor.displayOffset ?? 0);
}

export function toStoredValue(descriptor: SettingFieldDescriptor, display: number): number {
  return (display - (descriptor.displayOffset ?? 0)) / displayScaleOf(descriptor);
}

// The descriptors to render for one Key *on one building*. Identical to
// SETTINGS_CATALOG[key] except where the building changes what the Key means:
//
//  - `IThresholdSwitch` on a threshold sensor: the bare unitless `Threshold`
//    float becomes the quantity that building actually measures, with the
//    conversion and soft bounds from THRESHOLD_SENSORS.
//  - `Switch` on any sensor (threshold, critter, element): nothing. Sensors
//    extend Switch, so the mod's Switch handler matches them and a copied
//    sensor carries a stowaway `switchedOn` holding its sampled *output* at
//    copy time, which the game overwrites within ~1.8s. It round-trips, but it
//    is not a setting and must not be offered as one. The manual LogicSwitch is
//    not a sensor, so it keeps its editable row. (suppressesStowawaySwitch)
//  - `Filterable` on an element sensor or Gas/Liquid Filter: the picker's phase
//    filter (Gas/Liquid/Solid) is filled in from the prefab.
//  - `Valve`, `LimitValve`, `IUserControlledCapacity`, `StorageTile`, `Door`,
//    `SpaceHeater`, `IActivationRangeTarget`, `SingleEntityReceptacle`: the
//    bounds, unit, labels and choices the export records for the prefab
//    (withBuildingRange).
export function resolveSettingDescriptors(
  prefabId: string,
  key: string
): SettingFieldDescriptor[] {
  const catalogued = SETTINGS_CATALOG[key];
  if (catalogued == null) return [];

  if (key == 'Switch' && suppressesStowawaySwitch(prefabId)) return [];

  // Valve / LimitValve / capacity / Door: the range, unit and
  // choices the export records for this prefab. Independent of the sensor
  // branches below, which only ever rewrite their own Keys.
  const base = RANGED_KEYS.includes(key)
    ? withBuildingRange(prefabId, key, catalogued)
    : catalogued;

  // Critter Sensor: its own Key is authoritative. `IThresholdSwitch` is a pure
  // echo — in the game source LogicCritterCountSensor.Threshold is
  // `get => countThreshold`. It round-trips but is not a setting to show.
  if (prefabId == CRITTER_COUNT_SENSOR_ID) {
    return key == THRESHOLD_KEY ? [] : base;
  }

  // Element sensors / Gas-Liquid Filter: fill the `Filterable` picker's phase
  // filter from the prefab.
  const forceTag = filterableBuildingForceTag(prefabId);
  if (forceTag != null) {
    if (key != FILTERABLE_KEY) return base;
    return base.map(descriptor =>
      descriptor.field == 'SelectedTag' ? { ...descriptor, elementForceTag: forceTag } : descriptor
    );
  }

  const spec = thresholdSpecFor(prefabId);
  if (spec == null) return base;

  if (key != THRESHOLD_KEY) return base;

  return base.map(descriptor => {
    if (descriptor.field != 'Threshold') return descriptor;
    return {
      ...descriptor,
      labelKey: spec.label,
      unitSuffix: spec.unitSuffix,
      displayScale: spec.displayScale,
      displayOffset: spec.displayOffset,
      // min/max stay in STORED units, like every other catalogue bound — the
      // UI converts them through toDisplayValue alongside the value itself.
      min: spec.storedMin,
      max: spec.storedMax,
      decimals: spec.decimals,
      step: spec.step,
    };
  });
}

// Editing an already-present Key is offered for every entry in
// SETTINGS_CATALOG above. *Creating* a Key from scratch (a building placed in
// the editor, or an uploaded file that omitted it because it was all-default)
// is a narrower, hand-checked set: TryApplyData bails on the whole Value
// object if any one field is missing, so a synthesized object must supply
// every field with the real in-game default or it silently does nothing —
// and worse, a wrong guess for a gameplay-affecting field changes the
// building's behaviour versus leaving it absent.
//
// LogicTimerSensor, whose four fields are all either given
// (onDuration/offDuration: spec/building-settings-plan.md phase 3 step 1) or
// definitionally safe (timeElapsedInCurrentState: 0 for a fresh component;
// displayCyclesMode: a display-only toggle with no simulation effect even if
// the guessed default is wrong). Every other automation key — including
// LogicCounter, whose resetCountAtMax/advancedMode defaults are not
// confirmed — stays edit-only-when-present until its real defaults are
// verified in-game. Extend CREATABLE_SETTINGS then, per building prefab id.
//
// `IThresholdSwitch` on every threshold sensor is the second entry, and it is
// safe for the same reason: the handler reads exactly two fields and we write
// both, so there is no partial-Value hazard, and TryApplyData is guarded by
// TryGetComponent so a building that turns out not to carry the component
// simply ignores it. Without this the feature would only work on blueprints
// imported from the game — a sensor placed in the editor has no buildingData
// at all.
export const CREATABLE_SETTINGS: Record<string, Record<string, Record<string, any>>> = {
  LogicTimerSensor: {
    LogicTimerSensor: {
      onDuration: 10,
      offDuration: 10,
      timeElapsedInCurrentState: 0,
      displayCyclesMode: false,
    },
  },

  // All four values are the real defaults, read off the decompiled
  // LogicCritterCountSensor `[Serialize]` field initializers
  // (countEggs/countCritters/activateOnGreaterThan default true; countThreshold
  // is an int with no initializer, i.e. 0) and then **confirmed in a sandbox
  // game** on a freshly-placed sensor. That check is what qualifies this entry
  // under the rule above — a synthesized Value matches a fresh in-game sensor
  // exactly, rather than matching what the decompile implies it should.
  [CRITTER_COUNT_SENSOR_ID]: {
    [CRITTER_COUNT_SENSOR_ID]: {
      countThreshold: 0,
      activateOnGreaterThan: true,
      countCritters: true,
      countEggs: true,
    },
  },
};

for (const [prefabId, spec] of Object.entries(THRESHOLD_SENSORS)) {
  // Every prefab in THRESHOLD_SENSORS gets IThresholdSwitch as a creatable
  // key. (LogicCritterCountSensor is not among them — it's excluded from
  // THRESHOLD_SENSORS entirely; see threshold-sensors.ts for why.)
  const forPrefab = (CREATABLE_SETTINGS[prefabId] ??= {});
  forPrefab['IThresholdSwitch'] = {
    Threshold: spec.defaultThreshold,
    ActivateAboveThreshold: spec.defaultActivateAbove,
  };
}

// Confirmed in game rather than guessed, which is what CREATABLE_SETTINGS
// policy requires: a freshly built Conveyor Loader and Smart Storage Bin each
// store an empty accepted set with `onlyFetchMarkedItems: false`, and a loader
// whose filter panel was opened and closed without a selection stores exactly
// the same. So an empty set is the game's own default and creating the key
// changes nothing until the user picks a material.
for (const prefabId of TREE_FILTERABLE_BUILDINGS) {
  const forPrefab = (CREATABLE_SETTINGS[prefabId] ??= {});
  forPrefab[TREE_FILTERABLE_KEY] = { acceptedTagSet: '[]', onlyFetchMarkedItems: false };
}

for (const prefabId of Object.keys(FILTERABLE_BUILDINGS)) {
  // Every element sensor / filter gets `Filterable` as a creatable key. The
  // one field, SelectedTag, defaults to NONE_TAG ('Void') — the game's own
  // default, so creating the key on an editor-placed building changes nothing
  // until the user picks an element.
  const forPrefab = (CREATABLE_SETTINGS[prefabId] ??= {});
  forPrefab[FILTERABLE_KEY] = { SelectedTag: NONE_TAG };
}

// What a fresh building stores under each Key the export describes well enough
// to write one from scratch: the Key is among those the building carries
// (`dataKeys`), and every field of the Value is a default the export read off
// the game. Creating such a Key therefore changes nothing until it is edited,
// which is the bar CREATABLE_SETTINGS sets -- the export meets it for every
// building at once, mods included, where the table above could only list the
// ones checked by hand. Empty without a database, or with one from an export
// older than OniExtract2024 #30.
function exportedCreatableSettings(prefabId: string): Record<string, Record<string, any>> {
  const info = buildingSettingsInfo(prefabId);
  const carried = new Set(info?.dataKeys ?? []);
  const creatable: Record<string, Record<string, any>> = {};
  if (info == null || carried.size == 0) return creatable;

  const threshold = thresholdSpecFor(prefabId);
  if (carried.has(THRESHOLD_KEY) && info.thresholdSwitch != null && threshold != null)
    creatable[THRESHOLD_KEY] = {
      Threshold: threshold.defaultThreshold,
      ActivateAboveThreshold: threshold.defaultActivateAbove,
    };
  if (carried.has(FILTERABLE_KEY) && filterableBuildingForceTag(prefabId) != null)
    creatable[FILTERABLE_KEY] = { SelectedTag: NONE_TAG };
  if (carried.has(TURBO_MODE_KEY) && info.turboMode != null)
    creatable[TURBO_MODE_KEY] = { IsTurboModeActive: info.turboMode.defaultOn };
  if (carried.has(SUIT_LOCKER_KEY) && info.suitLocker != null)
    creatable[SUIT_LOCKER_KEY] = {
      isConfigured: info.suitLocker.defaultIsConfigured,
      isWaitingForSuit: info.suitLocker.defaultIsWaitingForSuit,
    };
  // Not the Liquid Tepidizer's: it has no power slider (see withBuildingRange).
  if (carried.has(SPACE_HEATER_KEY) && info.spaceHeater?.sliderShown)
    creatable[SPACE_HEATER_KEY] = { CurrentPowerConsumption: info.spaceHeater.defaultPowerWatts };
  if (carried.has(ACTIVATION_RANGE_KEY) && info.activationRange != null)
    creatable[ACTIVATION_RANGE_KEY] = {
      ActivateValue: info.activationRange.defaultActivateValue,
      DeactivateValue: info.activationRange.defaultDeactivateValue,
    };
  // An empty receptacle, exactly as the mod's own handler writes one: no
  // request, no mutation filter (BlueprintsV2 DataTransfer_SingleEntityReceptacle
  // turns an invalid tag into ""), and the component's default of not replacing
  // its occupant.
  if (carried.has(RECEPTACLE_KEY) && info.receptacle != null)
    creatable[RECEPTACLE_KEY] = {
      requestedEntityTag: '',
      requestedEntityAdditionalFilterTag: '',
      autoReplaceEntity: false,
    };
  return creatable;
}

// Every Key creatable from scratch on one prefab, with its defaults. The export
// wins where both it and the hand-kept table have the Key: its values are the
// game's own, where the table's threshold defaults were only neutral starting
// points.
function creatableSettingsFor(prefabId: string): Record<string, Record<string, any>> {
  return { ...(CREATABLE_SETTINGS[prefabId] ?? {}), ...exportedCreatableSettings(prefabId) };
}

// The Keys creatable from scratch on a specific building prefab id.
export function creatableSettingsKeysFor(prefabId: string): string[] {
  return Object.keys(creatableSettingsFor(prefabId));
}

export function getCreatableSettingDefaults(
  prefabId: string,
  key: string
): Record<string, any> | undefined {
  return creatableSettingsFor(prefabId)[key];
}

// What one settings Key pins on one building, in a word or two: the label of
// its "(Not set)" row and of the button that creates it. Null for a Key that
// has no such name (the automation Keys, which the panel offers as a group).
export function settingsKeyLabel(prefabId: string, key: string): string | null {
  switch (key) {
    case CRITTER_COUNT_SENSOR_ID:
      return prefabId == CRITTER_COUNT_SENSOR_ID ? 'Critter count' : null;
    case FILTERABLE_KEY:
      return filterableBuildingForceTag(prefabId) != null ? 'Element' : null;
    case TREE_FILTERABLE_KEY:
      return 'Filter';
    case THRESHOLD_KEY:
      return thresholdSpecFor(prefabId)?.label ?? null;
    case RECEPTACLE_KEY:
      return receptacleLabel(buildingSettingsInfo(prefabId)?.receptacle?.type);
    case TURBO_MODE_KEY:
      return 'Turbo mode';
    case SUIT_LOCKER_KEY:
      return 'Suit delivery';
    case SPACE_HEATER_KEY:
      return 'Power';
    case ACTIVATION_RANGE_KEY:
      return 'Activation range';
    default:
      return null;
  }
}

// Some prefabs keep their settings under one canonical Key that the panel
// treats as pinned-vs-not: when it is absent the mod leaves the built building
// on the game's own defaults, which is a real state distinct from any stored
// value. Threshold sensors -> `IThresholdSwitch` (labelled by the measured
// quantity); the Critter Sensor -> its own Key; element sensors / filters ->
// `Filterable`; then, where the export gives the defaults, a receptacle's
// occupant, turbo mode, the suit dock's request, a heater's power and an
// activation range. Anything else -> null (every present Key is just an
// editable row).
//
// Which Key is a building's primary one when it could create several: the first
// of these it can create. The first four are the hand-kept cases in the order
// they have always been tested; the rest are the Keys the export makes
// creatable (exportedCreatableSettings).
const PRIMARY_KEY_ORDER = [
  CRITTER_COUNT_SENSOR_ID,
  FILTERABLE_KEY,
  TREE_FILTERABLE_KEY,
  THRESHOLD_KEY,
  RECEPTACLE_KEY,
  TURBO_MODE_KEY,
  SUIT_LOCKER_KEY,
  SPACE_HEATER_KEY,
  ACTIVATION_RANGE_KEY,
];

export function primarySettingsKey(
  prefabId: string
): { key: string; label: string } | null {
  const creatable = creatableSettingsFor(prefabId);
  for (const key of PRIMARY_KEY_ORDER) {
    if (creatable[key] == null) continue;
    const label = settingsKeyLabel(prefabId, key);
    if (label != null) return { key, label };
  }
  return null;
}

// The Critter Sensor's `IThresholdSwitch` entry (present on every in-game copy)
// echoes two fields of its own Key. An edit to the own Key must be mirrored
// onto an existing echo, or the mod's key-apply pass could overwrite the fresh
// value from the stale echo (IThresholdSwitch.TryApplyData sets
// countThreshold = (int)Threshold).
//
// prefabId -> the owning Key -> its field -> the echoed {key, field}. One table
// rather than a branch per accessor, so "which field mirrors where" and "which
// Keys are pure echoes of this one" cannot drift apart when a second carrier
// turns up.
interface SettingEcho {
  key: string;
  field: string;
  // What the echo holds for a given value of the owning field, where it is not
  // the same value.
  map?: (value: any) => any;
  // The inverse: the owning field's value for what the echo holds, undefined
  // when the echo holds something the field cannot say.
  unmap?: (echoed: any) => any;
}

const REDUNDANT_ECHOES: Record<string, Record<string, Record<string, SettingEcho>>> = {
  [CRITTER_COUNT_SENSOR_ID]: {
    [CRITTER_COUNT_SENSOR_ID]: {
      countThreshold: { key: THRESHOLD_KEY, field: 'Threshold' },
      activateOnGreaterThan: { key: THRESHOLD_KEY, field: 'ActivateAboveThreshold' },
    },
  },
};

// The echoes of one Key on one prefab: the table above, plus the one the export
// describes. On a heater whose power is chosen by turbo mode alone (the Liquid
// Tepidizer: a `spaceHeater` with no slider), the `SpaceHeater` entry stores
// that same choice as a wattage -- turbo on is the turbo wattage, off the
// ordinary one -- and the mod applies both Keys. Left stale, the wattage would
// undo an edit of the toggle.
function echoesFor(prefabId: string, key: string): Record<string, SettingEcho> | undefined {
  const listed = REDUNDANT_ECHOES[prefabId]?.[key];
  if (listed != null) return listed;
  if (key != TURBO_MODE_KEY) return undefined;
  const info = buildingSettingsInfo(prefabId);
  const turbo = info?.turboMode;
  if (turbo == null || info?.spaceHeater == null || info.spaceHeater.sliderShown) return undefined;
  return {
    IsTurboModeActive: {
      key: SPACE_HEATER_KEY,
      field: 'CurrentPowerConsumption',
      map: on => (on ? turbo.turboPowerWatts : turbo.powerWatts),
      unmap: watts =>
        watts === turbo.turboPowerWatts ? true : watts === turbo.powerWatts ? false : undefined,
    },
  };
}

// The echo field for a given own-Key field, or null when there is nothing to
// mirror.
export function redundantEchoField(
  prefabId: string,
  key: string,
  field: string
): { key: string; field: string } | null {
  const echo = echoesFor(prefabId, key)?.[field];
  return echo != null ? { key: echo.key, field: echo.field } : null;
}

// What to write into an existing echo when `field` of `key` is set to `value`:
// the same value, except where the echo stores it in another form.
export function redundantEchoWrite(
  prefabId: string,
  key: string,
  field: string,
  value: any
): { key: string; field: string; value: any } | null {
  const echo = echoesFor(prefabId, key)?.[field];
  if (echo == null) return null;
  return { key: echo.key, field: echo.field, value: echo.map != null ? echo.map(value) : value };
}

// The other direction, for creating `key` beside an echo the file already
// carries: what `field` must start as so the two agree, or undefined when the
// echo holds a value the field has no way to say (the caller then rewrites the
// echo from the field's default instead). `fallback` is that default; an echo
// stored as another type than it is not adopted.
export function settingFieldFromEcho(
  prefabId: string,
  key: string,
  field: string,
  echoed: any,
  fallback: any
): any {
  const echo = echoesFor(prefabId, key)?.[field];
  if (echo == null) return undefined;
  if (echo.unmap != null) return echo.unmap(echoed);
  if (echo.map != null) return undefined;
  if (typeof echoed !== typeof fallback) return undefined;
  if (typeof echoed === 'number' && !Number.isFinite(echoed)) return undefined;
  return echoed;
}

// Every Key that exists only to echo `key` on this prefab — i.e. every Key that
// must be dropped alongside it, since clearing the canonical Key while leaving
// an echo behind keeps the value pinned through the echo. Empty for a Key with
// no echoes, including `IThresholdSwitch` on a real threshold sensor, where it
// is the canonical Key rather than a copy of one.
//
// A mirror target is only droppable when it is *nothing but* mirrors, so the
// answer is not "every Key named in the table" — it is every Key whose whole
// catalogued field set is accounted for there. Reading "receives a mirrored
// field" as "is a pure copy" is the same over-inference the panel used to make
// from `!= IThresholdSwitch`: the first partial mirror (one field echoed into a
// Key that also carries its own) would take the Key's independent fields down
// with it on Clear. Deriving the check from SETTINGS_CATALOG rather than
// asserting it in a comment means a partial mirror simply isn't returned, and
// an uncatalogued target — whose field set we cannot see, so cannot vouch for —
// is likewise left alone.
export function redundantEchoKeysFor(prefabId: string, key: string): string[] {
  const fields = echoesFor(prefabId, key);
  if (fields == null) return [];

  const mirrored = new Map<string, Set<string>>();
  for (const echo of Object.values(fields)) {
    let seen = mirrored.get(echo.key);
    if (seen == null) mirrored.set(echo.key, (seen = new Set<string>()));
    seen.add(echo.field);
  }

  return [...mirrored]
    .filter(([echoKey, echoedFields]) => {
      const descriptors = SETTINGS_CATALOG[echoKey];
      if (descriptors == null || descriptors.length == 0) return false;
      return descriptors.every(descriptor => echoedFields.has(descriptor.field));
    })
    .map(([echoKey]) => echoKey);
}
