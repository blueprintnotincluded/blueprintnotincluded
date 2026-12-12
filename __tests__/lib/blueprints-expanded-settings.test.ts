import { describe, it, before, afterEach } from 'mocha';
import { expect } from 'chai';
import {
  BBuildingSkin,
  BGameItem,
  BlueprintHelpers,
  BlueprintItem,
  BuildingSettingsInfo,
  BuildingSkin,
  formatBuildingDataEntry,
  GameItem,
  getCreatableSettingDefaults,
  ImageSource,
  isKnownSettingsKey,
  OniItem,
  packBuildingSkins,
  packGameItems,
  primarySettingsKey,
  redundantEchoKeysFor,
  resolveSettingDescriptors,
  settingsKeyLabel,
  SKIN_STORAGE,
  STORED_UNIT_DISPLAY,
  THRESHOLD_SENSORS,
  thresholdSpecWithExport,
  unpackBuildingSkins,
  unpackGameItems,
} from '../../lib/index';
import { loadGameDatabase } from '../helpers/roomFixtures';

// The settings the OniExtract2024 export describes per building (#30) and the
// two catalogues that came with it (receptacle items, skins). Every case here
// sets the export facts it needs on a real building rather than reading them
// from the shipped database, so the rules are pinned whatever the database
// holds; __tests__/asset-processing/database-validation.test.ts checks what the
// import actually carried.
describe('Blueprints Expanded settings from the export', function () {
  // Buildings whose `settings` a case replaced, with what they had.
  const replaced = new Map<string, BuildingSettingsInfo | undefined>();
  const withSettings = (prefabId: string, settings: BuildingSettingsInfo) => {
    const item = OniItem.getOniItem(prefabId);
    if (!replaced.has(prefabId)) replaced.set(prefabId, item.settings);
    item.settings = settings;
  };

  before(function () {
    loadGameDatabase();
  });

  afterEach(function () {
    for (const [prefabId, settings] of replaced) OniItem.getOniItem(prefabId).settings = settings;
    replaced.clear();
    // A case that loaded a catalogue of its own hands the shipped one back.
    loadGameDatabase();
  });

  describe('threshold sensors', () => {
    it('keeps the listed display and takes the range and defaults from the export', () => {
      const spec = thresholdSpecWithExport('LogicPressureSensorGas', {
        storedUnit: 'kg',
        rangeMin: 0,
        rangeMax: 25,
        defaultThreshold: 2.5,
        defaultActivateAbove: false,
        valueName: 'Pressure',
      })!;
      const listed = THRESHOLD_SENSORS.LogicPressureSensorGas;
      // Grams, as the game's side screen shows it: the export's unit is what the
      // number is stored in, not how it is shown.
      expect([spec.label, spec.unitSuffix, spec.displayScale]).to.deep.equal([
        listed.label,
        listed.unitSuffix,
        listed.displayScale,
      ]);
      expect([spec.storedMin, spec.storedMax]).to.deep.equal([0, 25]);
      expect([spec.defaultThreshold, spec.defaultActivateAbove]).to.deep.equal([2.5, false]);
    });

    it('describes a sensor the table does not list from its stored unit', () => {
      const spec = thresholdSpecWithExport('Mod_ThermoSensor', {
        storedUnit: 'kelvin',
        rangeMin: 0,
        rangeMax: 1000,
        defaultThreshold: 300,
        defaultActivateAbove: true,
        valueName: 'Heat',
      })!;
      expect(spec.label).to.equal('Heat');
      expect(spec.unitSuffix).to.equal('°C');
      expect(spec.displayOffset).to.equal(STORED_UNIT_DISPLAY.kelvin.displayOffset);
      expect([spec.storedMin, spec.storedMax]).to.deep.equal([0, 1000]);
    });

    it('shows a sensor of unknown unit as a bare number under its own name', () => {
      const spec = thresholdSpecWithExport('Mod_OddSensor', {
        rangeMin: 0,
        rangeMax: 10,
        defaultThreshold: 1,
        defaultActivateAbove: true,
      })!;
      expect([spec.label, spec.unitSuffix, spec.displayScale, spec.displayOffset]).to.deep.equal([
        'Threshold',
        '',
        1,
        0,
      ]);
    });

    it('is the table alone when the export says nothing', () => {
      expect(thresholdSpecWithExport('LogicPressureSensorGas', undefined)).to.equal(
        THRESHOLD_SENSORS.LogicPressureSensorGas
      );
      expect(thresholdSpecWithExport('Wire', undefined)).to.equal(undefined);
    });

    it('makes an unlisted sensor editable and creatable on the game defaults', () => {
      // A building the hand table has never heard of: the export alone gives it
      // its row, its bounds and the Value a fresh one stores.
      withSettings('Wire', {
        thresholdSwitch: {
          storedUnit: 'watts',
          rangeMin: 0,
          rangeMax: 50000,
          defaultThreshold: 1200,
          defaultActivateAbove: true,
        },
      });
      const threshold = resolveSettingDescriptors('Wire', 'IThresholdSwitch').find(
        d => d.field == 'Threshold'
      )!;
      expect([threshold.unitSuffix, threshold.min, threshold.max]).to.deep.equal(['W', 0, 50000]);
      expect(getCreatableSettingDefaults('Wire', 'IThresholdSwitch')).to.deep.equal({
        Threshold: 1200,
        ActivateAboveThreshold: true,
      });
      expect(primarySettingsKey('Wire')).to.deep.equal({
        key: 'IThresholdSwitch',
        label: 'Wattage',
      });
    });
  });

  describe('Filterable', () => {
    it('takes the picker phase from the export for a building the table lacks', () => {
      withSettings('Wire', { filterable: { elementState: 'Liquid' } });
      expect(resolveSettingDescriptors('Wire', 'Filterable')[0].elementForceTag).to.equal('Liquid');
      expect(getCreatableSettingDefaults('Wire', 'Filterable')).to.deep.equal({
        SelectedTag: 'Void',
      });
      expect(primarySettingsKey('Wire')).to.deep.equal({ key: 'Filterable', label: 'Element' });
    });

    it('ignores a phase that is not one', () => {
      withSettings('Wire', { filterable: { elementState: 'Plasma' } });
      expect(getCreatableSettingDefaults('Wire', 'Filterable')).to.equal(undefined);
    });
  });

  describe('turbo mode and the heater it drives', () => {
    const tepidizer: BuildingSettingsInfo = {
      turboMode: { defaultOn: false, powerWatts: 960, turboPowerWatts: 4000 },
      spaceHeater: {
        minPowerWatts: 960,
        maxPowerWatts: 4000,
        defaultPowerWatts: 960,
        sliderShown: false,
      },
    };

    it('knows the Key and creates it off', () => {
      expect(isKnownSettingsKey('ITurboModeControl')).to.equal(true);
      withSettings('LiquidHeater', tepidizer);
      expect(getCreatableSettingDefaults('LiquidHeater', 'ITurboModeControl')).to.deep.equal({
        IsTurboModeActive: false,
      });
      expect(primarySettingsKey('LiquidHeater')).to.deep.equal({
        key: 'ITurboModeControl',
        label: 'Turbo mode',
      });
    });

    it('shows no power row on a heater without a slider, and cannot create one', () => {
      withSettings('LiquidHeater', tepidizer);
      expect(resolveSettingDescriptors('LiquidHeater', 'SpaceHeater')).to.deep.equal([]);
      expect(getCreatableSettingDefaults('LiquidHeater', 'SpaceHeater')).to.equal(undefined);
      // Stored, but nothing to show: not "another stored setting" either.
      expect(
        formatBuildingDataEntry(
          { Key: 'SpaceHeater', Value: { CurrentPowerConsumption: 960 } },
          'LiquidHeater'
        )
      ).to.deep.equal([]);
    });

    it('writes the wattage the toggle implies into the stored SpaceHeater entry', () => {
      withSettings('LiquidHeater', tepidizer);
      const item = BlueprintHelpers.createInstance('LiquidHeater')!;
      item.buildingData = [
        { Key: 'ITurboModeControl', Value: { IsTurboModeActive: false } },
        { Key: 'SpaceHeater', Value: { CurrentPowerConsumption: 960 } },
      ];
      item.setBuildingSetting('ITurboModeControl', 'IsTurboModeActive', true);
      expect(item.buildingData[1].Value.CurrentPowerConsumption).to.equal(4000);
      item.setBuildingSetting('ITurboModeControl', 'IsTurboModeActive', false);
      expect(item.buildingData[1].Value.CurrentPowerConsumption).to.equal(960);
      // Clearing the toggle takes the wattage with it: left behind, it would
      // still pin the choice.
      expect(redundantEchoKeysFor('LiquidHeater', 'ITurboModeControl')).to.deep.equal([
        'SpaceHeater',
      ]);
    });

    it('starts the toggle from a wattage the file already stores', () => {
      withSettings('LiquidHeater', tepidizer);
      // A Tepidizer saved before the mod stored turbo mode: the wattage alone.
      const stored = (watts: number) => {
        const item = BlueprintHelpers.createInstance('LiquidHeater')!;
        item.buildingData = [{ Key: 'SpaceHeater', Value: { CurrentPowerConsumption: watts } }];
        expect(item.addBuildingSetting('ITurboModeControl')).to.equal(true);
        return item.buildingData.map(entry => entry.Value);
      };
      expect(stored(4000)).to.deep.equal([
        { CurrentPowerConsumption: 4000 },
        { IsTurboModeActive: true },
      ]);
      expect(stored(960)).to.deep.equal([
        { CurrentPowerConsumption: 960 },
        { IsTurboModeActive: false },
      ]);
      // Neither of the two the building can run at: the toggle's default
      // stands, and the wattage is brought to it rather than left to disagree.
      expect(stored(2000)).to.deep.equal([
        { CurrentPowerConsumption: 960 },
        { IsTurboModeActive: false },
      ]);
    });

    it('starts the Critter Sensor from the threshold echo a file carries alone', () => {
      const item = BlueprintHelpers.createInstance('LogicCritterCountSensor')!;
      item.buildingData = [
        { Key: 'IThresholdSwitch', Value: { Threshold: 12, ActivateAboveThreshold: false } },
      ];
      expect(item.addBuildingSetting('LogicCritterCountSensor')).to.equal(true);
      expect(item.buildingData[1].Value).to.deep.include({
        countThreshold: 12,
        activateOnGreaterThan: false,
      });
      expect(item.buildingData[0].Value).to.deep.equal({
        Threshold: 12,
        ActivateAboveThreshold: false,
      });
    });

    it('keeps the power row on a heater with neither a slider nor turbo mode', () => {
      withSettings('LiquidHeater', { ...tepidizer, turboMode: undefined });
      const [power] = resolveSettingDescriptors('LiquidHeater', 'SpaceHeater');
      expect([power.field, power.min, power.max]).to.deep.equal([
        'CurrentPowerConsumption',
        960,
        4000,
      ]);
    });

    it('never creates the wattage entry on its own', () => {
      withSettings('LiquidHeater', tepidizer);
      const item = BlueprintHelpers.createInstance('LiquidHeater')!;
      item.setBuildingSetting('ITurboModeControl', 'IsTurboModeActive', true);
      expect(item.buildingData!.map(entry => entry.Key)).to.deep.equal(['ITurboModeControl']);
    });

    it('leaves a turbo building with no heater alone', () => {
      withSettings('Wire', {
        turboMode: { defaultOn: false, powerWatts: 1200, turboPowerWatts: 2400 },
      });
      expect(redundantEchoKeysFor('Wire', 'ITurboModeControl')).to.deep.equal([]);
    });

    it('bounds a heater with a slider and creates it on its own default', () => {
      withSettings('SpaceHeater', {
        spaceHeater: {
          minPowerWatts: 120,
          maxPowerWatts: 240,
          defaultPowerWatts: 120,
          sliderShown: true,
        },
      });
      const power = resolveSettingDescriptors('SpaceHeater', 'SpaceHeater')[0];
      expect([power.min, power.max]).to.deep.equal([120, 240]);
      expect(getCreatableSettingDefaults('SpaceHeater', 'SpaceHeater')).to.deep.equal({
        CurrentPowerConsumption: 120,
      });
      expect(primarySettingsKey('SpaceHeater')).to.deep.equal({
        key: 'SpaceHeater',
        label: 'Power',
      });
    });
  });

  describe('suit docks', () => {
    it('creates the dock as the game builds it and names both fields', () => {
      expect(isKnownSettingsKey('SuitLocker')).to.equal(true);
      withSettings('SuitLocker', {
        suitLocker: { defaultIsConfigured: false, defaultIsWaitingForSuit: false },
      });
      expect(getCreatableSettingDefaults('SuitLocker', 'SuitLocker')).to.deep.equal({
        isConfigured: false,
        isWaitingForSuit: false,
      });
      expect(
        formatBuildingDataEntry(
          { Key: 'SuitLocker', Value: { isConfigured: true, isWaitingForSuit: true } },
          'SuitLocker'
        )
      ).to.deep.equal([
        { field: 'isConfigured', label: 'Configured', text: 'On' },
        { field: 'isWaitingForSuit', label: 'Suit', text: 'Deliver Suit' },
      ]);
    });
  });

  describe('activation range', () => {
    it('takes the range and step from the export and keeps the site labels without game ones', () => {
      withSettings('BatterySmart', {
        activationRange: {
          minValue: 0,
          maxValue: 100,
          wholeNumbers: true,
          defaultActivateValue: 100,
          defaultDeactivateValue: 0,
        },
      });
      const [activate, deactivate] = resolveSettingDescriptors(
        'BatterySmart',
        'IActivationRangeTarget'
      );
      expect([activate.labelKey, deactivate.labelKey]).to.deep.equal([
        'High threshold',
        'Low threshold',
      ]);
      expect([activate.min, activate.max, activate.step, activate.decimals]).to.deep.equal([
        0, 100, 1, 0,
      ]);
      expect(getCreatableSettingDefaults('BatterySmart', 'IActivationRangeTarget')).to.deep.equal({
        ActivateValue: 100,
        DeactivateValue: 0,
      });
    });

    it('uses the game label emitted beside each value', () => {
      withSettings('BatterySmart', {
        activationRange: {
          minValue: 0,
          maxValue: 100,
          wholeNumbers: true,
          defaultActivateValue: 100,
          defaultDeactivateValue: 0,
          activateLabel: 'High Threshold',
          deactivateLabel: 'Low Threshold',
        },
      });
      expect(
        resolveSettingDescriptors('BatterySmart', 'IActivationRangeTarget').map(d => d.labelKey)
      ).to.deep.equal(['High Threshold', 'Low Threshold']);
    });
  });

  describe('receptacles', () => {
    const farmTile: BuildingSettingsInfo = {
      receptacle: {
        type: 'PlantablePlot',
        direction: 'Top',
        rotatable: true,
        acceptedEntities: ['BasicSingleHarvestPlantSeed', 'PrickleFlowerSeed'],
      },
    };

    it('offers what the building accepts and creates an empty plot', () => {
      withSettings('FarmTile', farmTile);
      const planted = resolveSettingDescriptors('FarmTile', 'SingleEntityReceptacle').find(
        d => d.field == 'requestedEntityTag'
      )!;
      expect(planted.type).to.equal('entity');
      expect(planted.labelKey).to.equal('Planted');
      expect(planted.entityOptions).to.deep.equal([
        'BasicSingleHarvestPlantSeed',
        'PrickleFlowerSeed',
      ]);
      // Exactly what the mod writes for an empty receptacle; it bails unless
      // all three fields are there.
      expect(getCreatableSettingDefaults('FarmTile', 'SingleEntityReceptacle')).to.deep.equal({
        requestedEntityTag: '',
        requestedEntityAdditionalFilterTag: '',
        autoReplaceEntity: false,
      });
      expect(primarySettingsKey('FarmTile')).to.deep.equal({
        key: 'SingleEntityReceptacle',
        label: 'Planted',
      });
    });

    it('names the occupant by what the receptacle is', () => {
      withSettings('EggIncubator', {
        receptacle: {
          type: 'EggIncubator',
          direction: 'Top',
          rotatable: false,
          acceptedEntities: [],
        },
      });
      expect(settingsKeyLabel('EggIncubator', 'SingleEntityReceptacle')).to.equal('Egg');
      withSettings('ItemPedestal', {
        receptacle: {
          type: 'OrnamentReceptacle',
          direction: 'Any',
          rotatable: false,
          acceptedEntities: [],
        },
      });
      expect(settingsKeyLabel('ItemPedestal', 'SingleEntityReceptacle')).to.equal('Item');
    });

    it('names a catalogued seed, an empty plot, and a seed it has never heard of', () => {
      withSettings('FarmTile', farmTile);
      GameItem.init();
      GameItem.load({ seed: { PrickleFlowerSeed: { name: 'Blossom Seed', plantId: 'PrickleFlower' } } });
      const textFor = (tag: string) =>
        formatBuildingDataEntry(
          {
            Key: 'SingleEntityReceptacle',
            Value: {
              requestedEntityTag: tag,
              requestedEntityAdditionalFilterTag: '',
              autoReplaceEntity: false,
            },
          },
          'FarmTile'
        )![0].text;
      expect(textFor('PrickleFlowerSeed')).to.equal('Blossom Seed');
      expect(textFor('')).to.equal('Nothing');
      expect(textFor('Mod_StrangeSeed')).to.equal('Mod_StrangeSeed');
    });
  });

  describe('GameItem', () => {
    it('loads the catalogue and resolves a thumbnail per item', () => {
      GameItem.init();
      GameItem.load({
        seed: { ColdBreatherSeed: { name: 'Wort Seed', plantId: 'ColdBreather' } },
        egg: { HatchEgg: 'Hatchling Egg' },
        // Repeats and junk are dropped rather than failing the load.
        item: { HatchEgg: 'Again', '': 'No id', Bare: null as any },
      });
      // By id, whatever the kind.
      expect(GameItem.items.map(item => item.id)).to.deep.equal([
        'Bare',
        'ColdBreatherSeed',
        'HatchEgg',
      ]);
      expect(GameItem.get('HatchEgg')!.kind).to.equal('egg');
      expect(GameItem.get('HatchEgg')!.name).to.equal('Hatchling Egg');
      // A name the file lost shows the id, as an uncatalogued item does.
      expect(GameItem.get('Bare')!.name).to.equal('Bare');
      expect(GameItem.get('HatchEgg')!.thumbUrl).to.equal('assets/ui_thumb/HatchEgg.webp');
      expect(GameItem.get('ColdBreatherSeed')!.plantId).to.equal('ColdBreather');
      expect(GameItem.get('Nope')).to.equal(undefined);
      expect(GameItem.get(null)).to.equal(undefined);
    });

    it('is empty, not broken, on a database that predates it', () => {
      GameItem.init();
      GameItem.load(undefined);
      expect(GameItem.items).to.deep.equal([]);
    });

    it('stores by kind and reads back the same items', () => {
      const items: BGameItem[] = [
        { id: 'HatchEgg', name: 'Hatchling Egg', kind: 'egg' },
        { id: 'Algae', name: 'Algae', kind: 'item' },
        { id: 'ColdBreatherSeed', name: 'Wort Seed', kind: 'seed' },
        { id: 'PrickleFlowerSeed', name: 'Blossom Seed', kind: 'seed', plantId: 'PrickleFlower' },
      ];
      const stored = packGameItems(items);
      expect(stored).to.deep.equal({
        seed: {
          ColdBreatherSeed: { name: 'Wort Seed' },
          PrickleFlowerSeed: { name: 'Blossom Seed', plantId: 'PrickleFlower' },
        },
        egg: { HatchEgg: 'Hatchling Egg' },
        item: { Algae: 'Algae' },
      });
      expect(unpackGameItems(JSON.parse(JSON.stringify(stored)))).to.deep.equal(
        [...items].sort((a, b) => a.id.localeCompare(b.id))
      );
    });

    it('expands a receptacle that takes every item but a few', () => {
      GameItem.init();
      GameItem.load({ seed: { KelpPlantSeed: { name: 'Kelp' } }, item: { Algae: 'Algae', Rust: 'Rust' } });
      const base = { type: 'OrnamentReceptacle', direction: 'Any', rotatable: false };
      expect(GameItem.acceptedBy({ ...base, acceptsAllItemsExcept: [] })).to.deep.equal([
        'Algae',
        'KelpPlantSeed',
        'Rust',
      ]);
      expect(GameItem.acceptedBy({ ...base, acceptsAllItemsExcept: ['KelpPlantSeed'] })).to.deep.equal(
        ['Algae', 'Rust']
      );
      expect(GameItem.acceptedBy({ ...base, acceptedEntities: ['Rust'] })).to.deep.equal(['Rust']);
      withSettings('ItemPedestal', { receptacle: { ...base, acceptsAllItemsExcept: ['Rust'] } });
      const item = resolveSettingDescriptors('ItemPedestal', 'SingleEntityReceptacle').find(
        d => d.field == 'requestedEntityTag'
      )!;
      expect(item.entityOptions).to.deep.equal(['Algae', 'KelpPlantSeed']);
    });
  });

  describe('skins and artworks', () => {
    const skinList: BBuildingSkin[] = [
      {
        id: 'Bed_canopy',
        prefabId: 'Bed',
        name: 'Canopy Cot',
        kind: 'facade',
        imageRect: { x: -0.1, y: 0, w: 2.2, h: 2.05 },
      },
      { id: 'Bed_norender', prefabId: 'Bed', name: 'Unrendered Cot', kind: 'facade' },
      {
        id: 'Canvas_Bad',
        prefabId: 'Canvas',
        name: 'Doodle',
        kind: 'artwork',
        quality: 'Bad',
        imageRect: { x: 0, y: 0, w: 2, h: 2 },
      },
    ];
    const loadSkins = () => {
      ImageSource.init();
      BuildingSkin.init();
      BuildingSkin.load(packBuildingSkins(skinList));
    };
    const flatIconOf = (item: BlueprintItem) => item.drawParts[0].flatIconId;

    it('knows both Keys and names a stored skin', () => {
      loadSkins();
      expect(isKnownSettingsKey('BuildingFacade')).to.equal(true);
      expect(isKnownSettingsKey('Artable')).to.equal(true);
      expect(
        formatBuildingDataEntry(
          { Key: 'BuildingFacade', Value: { CurrentFacade: 'Bed_canopy' } },
          'Bed'
        )
      ).to.deep.equal([{ field: 'CurrentFacade', label: 'Skin', text: 'Canopy Cot' }]);
      expect(
        formatBuildingDataEntry(
          { Key: 'Artable', Value: { CurrentStage: 'Mod_Painting' } },
          'Canvas'
        )
      ).to.deep.equal([{ field: 'CurrentStage', label: 'Artwork', text: 'Mod_Painting' }]);
    });

    it("lists a building's skins by kind and registers only rendered art", () => {
      loadSkins();
      expect(BuildingSkin.forPrefab('Bed').map(skin => skin.id)).to.deep.equal([
        'Bed_canopy',
        'Bed_norender',
      ]);
      expect(BuildingSkin.forPrefab('Bed', 'artwork')).to.deep.equal([]);
      expect(BuildingSkin.forPrefab('Canvas', 'artwork').map(skin => skin.quality)).to.deep.equal([
        'Bad',
      ]);
      expect(ImageSource.getUrl(BuildingSkin.imageId('Bed_canopy'))).to.equal(
        'assets/skin_image/Bed_canopy.webp'
      );
      expect(BuildingSkin.get('Bed_canopy')!.thumbUrl).to.equal(
        'assets/skin_thumb/Bed_canopy.webp'
      );
      // No render: no image registered, no thumbnail to ask for.
      expect(ImageSource.keys).to.not.include(BuildingSkin.imageId('Bed_norender'));
      expect(BuildingSkin.get('Bed_norender')!.thumbUrl).to.equal('');
    });

    it("draws an imported building in the skin it stores, placed by the skin's rect", () => {
      loadSkins();
      const item = BlueprintHelpers.createInstance('Bed')!;
      item.buildingData = [{ Key: 'BuildingFacade', Value: { CurrentFacade: 'Bed_canopy' } }];
      item.cleanUp();
      expect(item.skin!.id).to.equal('Bed_canopy');
      expect(flatIconOf(item)).to.equal(BuildingSkin.imageId('Bed_canopy'));
      expect(item.drawParts[0].rect).to.deep.equal({ x: -0.1, y: 0, w: 2.2, h: 2.05 });
    });

    it("keeps the building's own icon for a skin it cannot draw", () => {
      loadSkins();
      const own = OniItem.getOniItem('Bed').flatIconId;
      for (const stored of ['Bed_norender', 'Mod_Bed_fancy', 'Canvas_Bad', 'DEFAULT_FACADE']) {
        const item = BlueprintHelpers.createInstance('Bed')!;
        item.buildingData = [{ Key: 'BuildingFacade', Value: { CurrentFacade: stored } }];
        item.cleanUp();
        expect(item.skin, stored).to.equal(undefined);
        expect(flatIconOf(item), stored).to.equal(own);
      }
    });

    it('changes look when the skin is set, and goes back when it is cleared', () => {
      loadSkins();
      const item = BlueprintHelpers.createInstance('Bed')!;
      item.cleanUp();
      const own = flatIconOf(item);

      expect(item.setSkin('facade', 'Bed_canopy')).to.equal(true);
      expect(item.buildingData).to.deep.equal([
        { Key: 'BuildingFacade', Value: { CurrentFacade: 'Bed_canopy' } },
      ]);
      expect(flatIconOf(item)).to.equal(BuildingSkin.imageId('Bed_canopy'));
      // Same again is not a change (no undo step for nothing).
      expect(item.setSkin('facade', 'Bed_canopy')).to.equal(false);

      // The own look is the Key being absent, as the mod writes it.
      expect(item.setSkin('facade', null)).to.equal(true);
      expect(item.buildingData).to.deep.equal([]);
      expect(flatIconOf(item)).to.equal(own);
      expect(item.drawParts[0].rect).to.not.deep.equal({ x: -0.1, y: 0, w: 2.2, h: 2.05 });
      expect(item.setSkin('facade', null)).to.equal(false);
    });

    it('treats the game\'s own "default" ids as no skin', () => {
      loadSkins();
      const item = BlueprintHelpers.createInstance('Bed')!;
      item.cleanUp();
      item.setSkin('facade', 'Bed_canopy');
      expect(item.setSkin('facade', SKIN_STORAGE.facade.defaultValue)).to.equal(true);
      expect(item.storedSkinId('facade')).to.equal(undefined);
    });

    it('keeps a stored skin it does not know, and every other setting, through a change', () => {
      loadSkins();
      const item = BlueprintHelpers.createInstance('Bed')!;
      item.buildingData = [
        {
          Key: 'Prioritizable',
          Value: { masterPrioritySetting: '{"priority_class":0,"priority_value":7}' },
        },
        { Key: 'BuildingFacade', Value: { CurrentFacade: 'Mod_Bed_fancy' } },
      ];
      item.cleanUp();
      expect(item.storedSkinId('facade')).to.equal('Mod_Bed_fancy');
      item.setSkin('facade', 'Bed_canopy');
      expect(item.buildingData.map(entry => entry.Key)).to.deep.equal([
        'Prioritizable',
        'BuildingFacade',
      ]);
      expect(item.buildingData[1].Value).to.deep.equal({ CurrentFacade: 'Bed_canopy' });
    });

    it('stores by building, naming only the kind that is not the usual one', () => {
      const stored = packBuildingSkins(skinList);
      expect(stored).to.deep.equal({
        Bed: {
          Bed_canopy: { name: 'Canopy Cot', rect: [-0.1, 0, 2.2, 2.05] },
          Bed_norender: { name: 'Unrendered Cot' },
        },
        Canvas: { Canvas_Bad: { name: 'Doodle', kind: 'artwork', quality: 'Bad', rect: [0, 0, 2, 2] } },
      });
      expect(unpackBuildingSkins(JSON.parse(JSON.stringify(stored)))).to.deep.equal(skinList);
    });

    it('is empty, not broken, on a database that predates it', () => {
      ImageSource.init();
      BuildingSkin.init();
      BuildingSkin.load(undefined);
      expect(BuildingSkin.skins).to.deep.equal([]);
      const item = BlueprintHelpers.createInstance('Bed')!;
      item.buildingData = [{ Key: 'BuildingFacade', Value: { CurrentFacade: 'Bed_canopy' } }];
      item.cleanUp();
      expect(item.skin).to.equal(undefined);
    });
  });
});
