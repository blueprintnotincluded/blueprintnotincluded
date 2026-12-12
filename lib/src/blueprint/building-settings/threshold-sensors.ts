// Per-prefab meaning of the `IThresholdSwitch` buildingData key.
//
// The BlueprintsV2 handler registry is keyed by *component* name, not by
// prefab (ModAPI/API_Methods.cs RegisterVanillaBuildings), so every threshold
// sensor in the game writes the same two fields:
//
//   { "Key": "IThresholdSwitch", "Value": { "Threshold": 0.5, "ActivateAboveThreshold": true } }
//
// but `Threshold` is the raw sim value of whatever that *building* measures —
// kilograms, kelvin, lux, germs, rads or a critter count. It is never what the
// game's own side screen showed the player. Two of them need converting or the
// editor shows a number a thousand times off (gas pressure) or in the wrong
// scale entirely (temperature).
//
// Conversion is affine in both directions:
//   display = stored * displayScale + displayOffset
//   stored  = (display - displayOffset) / displayScale
//
// Ranges come from IThresholdSwitch.RangeMin/RangeMax, which are serialized
// per-prefab fields. The game clamps them in its slider UI but the *setter*
// does not validate, so treat them as SOFT bounds: clamp what the user types,
// never reject or rewrite a stored value that falls outside them.

export interface ThresholdSensorSpec {
  // Label for the Threshold row. Replaces the catalogue's generic
  // 'Threshold' with what the building actually measures.
  label: string;
  // Rendered after the input. Empty for a bare count.
  unitSuffix: string;
  // stored -> display multiplier.
  displayScale: number;
  // Added after scaling. Only temperature uses it (-273.15, K -> °C).
  displayOffset: number;
  // Soft bounds, in STORED units.
  storedMin: number;
  storedMax: number;
  // Input step and rounding, in DISPLAY units.
  step: number;
  decimals: number;
  // Used only when creating the key from scratch on a building that has none.
  // These are OUR editor's neutral starting points, not Klei's own defaults —
  // the user is clicking the button precisely to set the number, and both
  // fields are always written, so there is no partial-Value hazard here.
  defaultThreshold: number;
  defaultActivateAbove: boolean;
}

const KELVIN_OFFSET = -273.15;

function pressureGas(defaultThreshold: number): ThresholdSensorSpec {
  // Stored in kg, displayed in grams.
  return {
    label: 'Pressure',
    unitSuffix: 'g',
    displayScale: 1000,
    displayOffset: 0,
    storedMin: 0,
    storedMax: 20,
    step: 1,
    decimals: 0,
    defaultThreshold,
    defaultActivateAbove: true,
  };
}

function pressureLiquid(defaultThreshold: number): ThresholdSensorSpec {
  return {
    label: 'Pressure',
    unitSuffix: 'kg',
    displayScale: 1,
    displayOffset: 0,
    storedMin: 0,
    storedMax: 2000,
    step: 1,
    decimals: 1,
    defaultThreshold,
    defaultActivateAbove: true,
  };
}

function temperature(): ThresholdSensorSpec {
  // Stored in Kelvin regardless of the authoring player's °C/°F preference,
  // so a blueprint shared between two players carries the same number and
  // needs no migration. The site is Celsius throughout (BlueprintItem
  // .temperatureCelcius, the temperature picker), so display °C.
  return {
    label: 'Temperature',
    unitSuffix: '°C',
    displayScale: 1,
    displayOffset: KELVIN_OFFSET,
    storedMin: 0,
    storedMax: 9999,
    step: 1,
    decimals: 2,
    defaultThreshold: 293.15,
    defaultActivateAbove: true,
  };
}

function germs(): ThresholdSensorSpec {
  return {
    label: 'Germs',
    unitSuffix: 'germs',
    displayScale: 1,
    displayOffset: 0,
    storedMin: 0,
    storedMax: 100000,
    step: 1,
    decimals: 0,
    defaultThreshold: 0,
    defaultActivateAbove: true,
  };
}

// Keyed by the building's prefab id (BlueprintItem.id / OniItem.id).
//
// The base sensors' units and ranges are the ones confirmed against the game
// assembly; the pipe/rail sensors measure the same quantity as their
// room-sensor twin and inherit its unit.
//
// LogicWattageSensor and LogicHEPSensor sat under "deliberately absent" on the
// claim that neither was a confirmed carrier. Both are: the decompiled game
// declares `class LogicWattageSensor : Switch, ISaveLoadable, IThresholdSwitch`
// and the same for LogicHEPSensor, each backing `Threshold` with a real
// serialized field (thresholdWattage / thresholdPayload) rather than aliasing
// another key the way the critter sensor does. The radbolt half of that claim
// confused the Radbolt *Sensor* with the Radbolt Generator and Battery —
// HighEnergyParticleSpawner.particleThreshold and HEPBattery.particleThreshold
// are genuinely different keys on genuinely different buildings. Neither is an
// IThresholdSwitch, so they are catalogued under their own Keys in
// settings-catalog.ts rather than here.
//
// Deliberately absent:
//
//  - PressureSwitchGas, PressureSwitchLiquid, TemperatureControlledSwitch
//    ("Atmo/Hydro/Thermo Switch"). Confirmed deprecated in the game, so no
//    blueprint built from a real colony can contain one. All three Configs set
//
//        buildingDef.Deprecated = true;
//
//    and BuildingDef gates menu visibility on exactly that:
//
//        return !this.Deprecated && (!this.DebugOnly || Game.Instance.DebugOnlyBuildingsAllowed);
//
//    Note the asymmetry, because an earlier version of this note asked for the
//    wrong test: it suggested confirming in a debug/sandbox build menu "which
//    shows disabled content". That would never have worked. Debug mode reveals
//    DebugOnly buildings; Deprecated ones are excluded unconditionally, in
//    every mode. The wiki gap and the missing menu entry were correct evidence
//    after all -- they are pre-Automation-Update simple threshold switches,
//    superseded by Sensor + Logic Gate.
//
//    A PLANORDER position is not menu reachability, which is the trap here:
//    TUNING/BUILDINGS.cs lists all three under Power > switches, right after
//    SwitchConfig.ID, and they are still unbuildable.
//
//    They do carry a real IThresholdSwitch: `PressureSwitch : CircuitSwitch,
//    ISaveLoadable, IThresholdSwitch` with [Serialize] float threshold, and the
//    same for TemperatureControlledSwitch with thresholdTemperature. So if they
//    are ever restored the units are known -- kg stored / g shown for gas
//    (rangeMax 2), kg for liquid (rangeMax 2000), Kelvin stored / Celsius shown
//    (maxTemp 573.15) -- but they should not be while the buildings are
//    unreachable in game.
//  - Element sensors (LogicElementSensorGas/Liquid, the conduit element
//    sensors) and Gas/Liquid Filter have no threshold at all: their setting is
//    the mod's `Filterable` key (one element id string). Handled via
//    FILTERABLE_BUILDINGS in settings-catalog.ts, rendered with the element
//    picker; the stowaway Switch on the sensors is suppressed the same way.
//  - LogicCritterCountSensor. It *is* an IThresholdSwitch carrier, but this
//    table is for prefabs whose bare `Threshold` float needs a unit and a
//    conversion — and the critter sensor's threshold is a plain count with no
//    conversion at all. It is still handled *like* a threshold sensor
//    (settings-catalog.ts: CRITTER_COUNT_SENSOR_ID): its own Key is the single
//    canonical settings key primarySettingsKey() reports, and both the
//    stowaway `Switch` and the redundant `IThresholdSwitch` echo — in the game
//    source LogicCritterCountSensor.Threshold is literally `get =>
//    countThreshold` — are suppressed by resolveSettingDescriptors rather than
//    rewritten. An edit to the own Key is mirrored onto an existing echo
//    (redundantEchoField) so the mod's key-apply pass can't clobber it, and
//    Clear drops both keys.
export const THRESHOLD_SENSORS: Record<string, ThresholdSensorSpec> = {
  // Atmo Sensor — 1000 g is the game's own starting point.
  LogicPressureSensorGas: pressureGas(1),

  // Hydro Sensor.
  LogicPressureSensorLiquid: pressureLiquid(100),

  // Thermo Sensor and the three pipe/rail thermo sensors.
  LogicTemperatureSensor: temperature(),
  GasConduitTemperatureSensor: temperature(),
  LiquidConduitTemperatureSensor: temperature(),
  SolidConduitTemperatureSensor: temperature(),

  LogicLightSensor: {
    label: 'Light',
    unitSuffix: 'lux',
    displayScale: 1,
    displayOffset: 0,
    storedMin: 0,
    storedMax: 15000,
    step: 1,
    decimals: 0,
    defaultThreshold: 280,
    defaultActivateAbove: true,
  },

  // Germ Sensor and the three pipe/rail germ sensors.
  LogicDiseaseSensor: germs(),
  GasConduitDiseaseSensor: germs(),
  LiquidConduitDiseaseSensor: germs(),
  SolidConduitDiseaseSensor: germs(),

  LogicRadiationSensor: {
    label: 'Radiation',
    unitSuffix: 'rads',
    displayScale: 1,
    displayOffset: 0,
    storedMin: 0,
    storedMax: 4727,
    step: 1,
    decimals: 0,
    defaultThreshold: 280,
    defaultActivateAbove: false,
  },

  // Wattage Sensor. Watts 1:1 — Sim200ms compares thresholdWattage straight
  // against circuitManager.GetWattsUsedByCircuit(), so the stored number is
  // already what the side screen reads. RangeMax is
  // 1.5f * Wire.GetMaxWattageAsFloat(Max50000) = 1.5x a heavi-watt wire.
  LogicWattageSensor: {
    label: 'Wattage',
    unitSuffix: 'W',
    displayScale: 1,
    displayOffset: 0,
    storedMin: 0,
    storedMax: 75000,
    step: 1,
    decimals: 0,
    defaultThreshold: 1000,
    defaultActivateAbove: true,
  },

  // Radbolt Sensor (Spaced Out). A plain count; RangeMax is the flat
  // maxPayload = 500f.
  LogicHEPSensor: {
    label: 'Radbolt',
    unitSuffix: 'radbolts',
    displayScale: 1,
    displayOffset: 0,
    storedMin: 0,
    storedMax: 500,
    step: 1,
    decimals: 0,
    defaultThreshold: 10,
    defaultActivateAbove: true,
  },
};

export function thresholdSensorSpec(prefabId: string): ThresholdSensorSpec | undefined {
  return Object.prototype.hasOwnProperty.call(THRESHOLD_SENSORS, prefabId)
    ? THRESHOLD_SENSORS[prefabId]
    : undefined;
}

// What the game export says about one building's IThresholdSwitch
// (BuildingSettingsInfo.thresholdSwitch).
export interface ExportedThresholdSwitch {
  storedUnit?: string;
  rangeMin: number;
  rangeMax: number;
  defaultThreshold: number;
  defaultActivateAbove: boolean;
  valueName?: string;
}

// How a threshold is shown for each unit the export says it is stored in
// (OniExtract2024 `thresholdSwitch.storedUnit`), for a sensor the table above
// does not list: a mod's, or one a game update added. The stored unit is shown
// as it is except kelvin, which the site shows in Celsius everywhere. A sensor
// whose side screen converts further (the Atmo Sensor shows grams for its kg)
// needs its own entry above; without one the number is still right, in kg.
type UnitDisplay = Pick<
  ThresholdSensorSpec,
  'label' | 'unitSuffix' | 'displayScale' | 'displayOffset' | 'step' | 'decimals'
>;
const plainUnit = (label: string, unitSuffix: string, decimals = 0): UnitDisplay => ({
  label,
  unitSuffix,
  displayScale: 1,
  displayOffset: 0,
  step: 1,
  decimals,
});
export const STORED_UNIT_DISPLAY: Record<string, UnitDisplay> = {
  kelvin: { ...plainUnit('Temperature', '°C', 2), displayOffset: KELVIN_OFFSET },
  kg: plainUnit('Mass', 'kg', 1),
  germs: plainUnit('Germs', 'germs'),
  lux: plainUnit('Light', 'lux'),
  rads: plainUnit('Radiation', 'rads'),
  radbolts: plainUnit('Radbolt', 'radbolts'),
  watts: plainUnit('Wattage', 'W'),
  count: plainUnit('Count', ''),
};

// The spec for one building once the export is taken into account. The range and
// a new sensor's own values are the game's whenever the export has them; how the
// number is shown comes from the table above, else from the stored unit, else it
// is a bare number under the game's own name for it.
export function thresholdSpecWithExport(
  prefabId: string,
  exported: ExportedThresholdSwitch | undefined
): ThresholdSensorSpec | undefined {
  const listed = thresholdSensorSpec(prefabId);
  if (exported == null) return listed;

  const byUnit =
    exported.storedUnit != null &&
    Object.prototype.hasOwnProperty.call(STORED_UNIT_DISPLAY, exported.storedUnit)
      ? STORED_UNIT_DISPLAY[exported.storedUnit]
      : undefined;
  const display: UnitDisplay =
    listed ??
    (byUnit != null
      ? { ...byUnit, label: exported.valueName || byUnit.label }
      : plainUnit(exported.valueName || 'Threshold', '', 2));
  return {
    label: display.label,
    unitSuffix: display.unitSuffix,
    displayScale: display.displayScale,
    displayOffset: display.displayOffset,
    step: display.step,
    decimals: display.decimals,
    storedMin: exported.rangeMin,
    storedMax: exported.rangeMax,
    defaultThreshold: exported.defaultThreshold,
    defaultActivateAbove: exported.defaultActivateAbove,
  };
}
