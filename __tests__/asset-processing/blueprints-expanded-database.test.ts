import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import {
  BBuildingSkin,
  BGameItem,
  BuildingSettingsInfo,
  FILTERABLE_BUILDINGS,
  STORED_UNIT_DISPLAY,
  THRESHOLD_SENSORS,
  TREE_FILTERABLE_BUILDINGS,
  creatableSettingsKeysFor,
  getCreatableSettingDefaults,
  primarySettingsKey,
  resolveSettingDescriptors,
} from '../../lib';
import { SEEDS_OF_UNCATALOGUED_PLANTS } from '../../app/api/batch/convert-export-2024';
import { THUMB_MAX_PX } from '../../app/api/batch/icon-thumbnails';
import { SKIN_IMAGE_EXT } from '../../app/api/batch/skin-images';
import { loadGameDatabase } from '../helpers/roomFixtures';

// What the import carried of the Blueprints Expanded data (OniExtract2024 #30
// and #35): the settings facts on each building, the receptacle items, the
// skins and their renders. The cases follow the exporter's own spot checks
// (docs/EXPORT_SCHEMA.md), so an import that silently loses one of these is a
// failing test rather than a setting that quietly stops being editable.
describe('Blueprints Expanded data in database-2024.json', function () {
  this.timeout(60000);

  const databasePath = path.join(__dirname, '../../assets/database/database-2024.json');
  const frontendAssets = path.join(__dirname, '../../frontend/src/assets');
  const skinImageDir = path.join(frontendAssets, 'skin_image');
  const skinThumbDir = path.join(frontendAssets, 'skin_thumb');

  let database: any;
  let settings: Map<string, BuildingSettingsInfo>;
  let items: BGameItem[];
  let skins: BBuildingSkin[];
  const settingsOf = (prefabId: string): BuildingSettingsInfo => {
    expect(settings.has(prefabId), `${prefabId} is in the database`).to.equal(true);
    return settings.get(prefabId) ?? {};
  };

  before(function () {
    database = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
    settings = new Map(database.buildings.map((b: any) => [b.prefabId, b.settings ?? {}]));
    items = database.items ?? [];
    skins = database.skins ?? [];
    loadGameDatabase();
  });

  describe('settings facts', () => {
    it('says which keys a copy of a building carries', () => {
      expect(settingsOf('GasFilter').dataKeys).to.include('Filterable');
      expect(settingsOf('LogicTimerSensor').dataKeys).to.include('LogicTimerSensor');
      expect(settingsOf('GasValve').dataKeys).to.include('Valve');
      expect(settingsOf('GasLogicValve').dataKeys ?? []).to.not.include('Valve');
      // Never listed: the two flags beside it say it.
      for (const info of settings.values()) {
        expect(info.dataKeys ?? []).to.not.include('Prioritizable');
        expect(info.dataKeys ?? []).to.not.include('UserNameable');
      }
    });

    it('carries turbo mode for the Tepidizer and the Centrifuge, and only them', () => {
      expect(settingsOf('LiquidHeater').turboMode).to.deep.equal({
        defaultOn: false,
        powerWatts: 960,
        turboPowerWatts: 4000,
      });
      expect(settingsOf('AstronautTrainingCenter').turboMode).to.deep.include({
        powerWatts: 1200,
        turboPowerWatts: 2400,
      });
      expect(settingsOf('SpaceHeater').turboMode).to.equal(undefined);
    });

    it('knows the Tepidizer has no power slider and the Space Heater has one', () => {
      expect(settingsOf('LiquidHeater').spaceHeater!.sliderShown).to.equal(false);
      expect(settingsOf('SpaceHeater').spaceHeater!.sliderShown).to.equal(true);
      // So the Tepidizer shows turbo mode and no wattage row...
      expect(primarySettingsKey('LiquidHeater')!.key).to.equal('ITurboModeControl');
      expect(resolveSettingDescriptors('LiquidHeater', 'SpaceHeater')).to.deep.equal([]);
      // ...and the Space Heater a bounded wattage it can create.
      const power = resolveSettingDescriptors('SpaceHeater', 'SpaceHeater')[0];
      expect(power.min).to.be.greaterThan(0);
      expect(power.max).to.be.greaterThan(power.min!);
      expect(getCreatableSettingDefaults('SpaceHeater', 'SpaceHeater')).to.deep.equal({
        CurrentPowerConsumption: settingsOf('SpaceHeater').spaceHeater!.defaultPowerWatts,
      });
    });

    it('builds a suit dock unconfigured', () => {
      expect(settingsOf('SuitLocker').suitLocker).to.deep.equal({
        defaultIsConfigured: false,
        defaultIsWaitingForSuit: false,
      });
      expect(creatableSettingsKeysFor('SuitLocker')).to.include('SuitLocker');
    });

    it('gives the Smart Battery a 0-100 activation range', () => {
      expect(settingsOf('BatterySmart').activationRange).to.deep.include({
        minValue: 0,
        maxValue: 100,
      });
      expect(creatableSettingsKeysFor('BatterySmart')).to.include('IActivationRangeTarget');
    });

    it('stores every threshold in a unit the site can show', () => {
      const withThreshold = [...settings].filter(([, info]) => info.thresholdSwitch != null);
      expect(withThreshold.length).to.be.greaterThan(10);
      for (const [prefabId, info] of withThreshold) {
        const unit = info.thresholdSwitch!.storedUnit;
        if (unit != null) expect(STORED_UNIT_DISPLAY, `${prefabId}: ${unit}`).to.have.property(unit);
      }
      expect(settingsOf('LogicTemperatureSensor').thresholdSwitch!.storedUnit).to.equal('kelvin');
      expect(settingsOf('LogicCritterCountSensor').thresholdSwitch!.storedUnit).to.equal('count');
    });

    // The hand-kept tables are the fallback when no export data is loaded, so
    // they must not drift from what the export says about the same buildings.
    it('agrees with the hand-kept sensor table on which buildings are threshold sensors', () => {
      for (const prefabId of Object.keys(THRESHOLD_SENSORS)) {
        const info = settingsOf(prefabId);
        expect(info.thresholdSwitch, `${prefabId} thresholdSwitch`).to.not.equal(undefined);
        expect(info.dataKeys, `${prefabId} dataKeys`).to.include('IThresholdSwitch');
      }
    });

    it('agrees with the hand-kept sensor table on kelvin and on grams', () => {
      for (const [prefabId, spec] of Object.entries(THRESHOLD_SENSORS)) {
        const unit = settingsOf(prefabId).thresholdSwitch!.storedUnit;
        // A table entry that shows Celsius must be one the game stores in
        // kelvin, and the other way round: the offset is the conversion.
        expect(spec.displayOffset !== 0, `${prefabId} (${unit})`).to.equal(unit === 'kelvin');
        // Only a mass is ever rescaled for display (kg shown as grams).
        if (spec.displayScale !== 1) expect(unit, prefabId).to.equal('kg');
      }
    });

    it('agrees with the hand-kept filter table on every phase', () => {
      for (const [prefabId, phase] of Object.entries(FILTERABLE_BUILDINGS)) {
        expect(settingsOf(prefabId).filterable, prefabId).to.deep.equal({ elementState: phase });
        expect(settingsOf(prefabId).dataKeys, prefabId).to.include('Filterable');
      }
      expect(settingsOf('SolidFilter').filterable).to.deep.equal({ elementState: 'Solid' });
    });

    it('carries TreeFilterable on the buildings the editor creates it for', () => {
      for (const prefabId of TREE_FILTERABLE_BUILDINGS)
        expect(settingsOf(prefabId).dataKeys, prefabId).to.include('TreeFilterable');
      expect(settingsOf('StorageLocker').dataKeys).to.include('TreeFilterable');
      expect(settingsOf('StorageTile').dataKeys).to.include('StorageTile');
      expect(settingsOf('StorageTile').dataKeys).to.not.include('TreeFilterable');
    });

    it('never makes a Key creatable on a building that does not carry it', () => {
      for (const [prefabId, info] of settings) {
        if (!info.dataKeys?.length) continue;
        const carried = new Set([...info.dataKeys, prefabId]);
        for (const key of creatableSettingsKeysFor(prefabId))
          expect(carried.has(key), `${prefabId} creates ${key}`).to.equal(true);
      }
    });
  });

  describe('receptacles and what they hold', () => {
    const accepted = (prefabId: string) => settingsOf(prefabId).receptacle!.acceptedEntities;

    it('knows what each kind of plot accepts', () => {
      expect(settingsOf('FarmTile').receptacle).to.deep.include({
        type: 'PlantablePlot',
        rotatable: true,
      });
      expect(accepted('FarmTile')).to.include.members([
        'BasicSingleHarvestPlantSeed',
        'KelpPlantSeed',
        'SpiceVineSeed',
      ]);
      // A planter box takes neither a water seed nor one that hangs.
      expect(accepted('PlanterBox')).to.include('BasicSingleHarvestPlantSeed');
      expect(accepted('PlanterBox')).to.not.include('KelpPlantSeed');
      expect(accepted('PlanterBox')).to.not.include('SpiceVineSeed');
      expect(accepted('EggIncubator')).to.include('HatchEgg');
      expect(settingsOf('ItemPedestal').receptacle).to.deep.include({
        type: 'OrnamentReceptacle',
        direction: 'Any',
      });
    });

    it('names every accepted entity, once, in the items catalogue', () => {
      const ids = items.map(item => item.id);
      expect(new Set(ids).size).to.equal(ids.length);
      const catalogued = new Set(ids);
      for (const [prefabId, info] of settings)
        for (const id of info.receptacle?.acceptedEntities ?? [])
          expect(catalogued.has(id), `${prefabId} accepts ${id}`).to.equal(true);
      for (const item of items) expect(item.name, item.id).to.be.a('string').and.not.equal('');
    });

    it('links every seed to a plant in the terrain catalogue', () => {
      const plants = new Set(
        database.terrainFeatures.filter((f: any) => f.kind === 'plant').map((f: any) => f.id)
      );
      const seeds = items.filter(item => item.kind === 'seed');
      expect(seeds.length).to.be.greaterThan(20);
      // All but the ones the importer names: a seed whose plant the catalogue
      // cannot hold yet is offered and named, with no plant to draw.
      for (const seed of seeds)
        expect(plants.has(seed.plantId), seed.id).to.equal(
          !SEEDS_OF_UNCATALOGUED_PLANTS.has(seed.id)
        );
      expect(items.find(item => item.id === 'SpiceVineSeed')!.plantId).to.equal('SpiceVine');
      expect(items.find(item => item.id === 'HatchEgg')!.kind).to.equal('egg');
    });

    it('offers a farm tile its seeds, and an empty plot to start from', () => {
      const planted = resolveSettingDescriptors('FarmTile', 'SingleEntityReceptacle').find(
        d => d.field === 'requestedEntityTag'
      )!;
      expect(planted.entityOptions).to.deep.equal(accepted('FarmTile'));
      expect(primarySettingsKey('FarmTile')).to.deep.equal({
        key: 'SingleEntityReceptacle',
        label: 'Planted',
      });
      expect(primarySettingsKey('EggIncubator')!.label).to.equal('Egg');
    });
  });

  describe('skins and artworks', () => {
    const files = (dir: string) =>
      fs.existsSync(dir)
        ? fs
            .readdirSync(dir)
            .filter(file => file.endsWith(SKIN_IMAGE_EXT))
            .map(file => file.slice(0, -SKIN_IMAGE_EXT.length))
            .sort()
        : [];

    it('lists each skin once, for a building the database has', () => {
      expect(skins.length).to.be.greaterThan(100);
      const ids = skins.map(skin => skin.id);
      expect(new Set(ids).size).to.equal(ids.length);
      for (const skin of skins) {
        expect(settings.has(skin.prefabId), `${skin.id} -> ${skin.prefabId}`).to.equal(true);
        expect(['facade', 'artwork'], skin.id).to.include(skin.kind);
        expect(skin.name, skin.id).to.be.a('string').and.not.equal('');
      }
    });

    it('carries the two skins the exporter spot-checks', () => {
      const canopy = skins.find(skin => skin.id === 'Bed_canopy')!;
      expect([canopy.prefabId, canopy.kind]).to.deep.equal(['Bed', 'facade']);
      expect(canopy.imageRect).to.be.an('object');
      const doodle = skins.find(skin => skin.id === 'Canvas_Bad')!;
      expect([doodle.prefabId, doodle.kind, doodle.quality]).to.deep.equal([
        'Canvas',
        'artwork',
        'Bad',
      ]);
      expect(skins.find(skin => skin.id === 'CanvasTall_Good10')!.quality).to.equal('Great');
    });

    it('ships exactly one render and one thumbnail per placed skin', () => {
      const placed = skins
        .filter(skin => skin.imageRect != null)
        .map(skin => skin.id)
        .sort();
      expect(placed.length).to.be.greaterThan(100);
      expect(files(skinImageDir), 'skin_image/ (run npm run import:2024)').to.deep.equal(placed);
      expect(files(skinThumbDir), 'skin_thumb/ (run npm run import:2024)').to.deep.equal(placed);
    });

    it('places every render by a rect of its own aspect, with a thumbnail within the cap', async () => {
      for (const skin of skins.filter(candidate => candidate.imageRect != null)) {
        const image = await sharp(path.join(skinImageDir, skin.id + SKIN_IMAGE_EXT)).metadata();
        expect(image.format, skin.id).to.equal('webp');
        const rect = skin.imageRect!;
        const imageAspect = image.width! / image.height!;
        expect(Math.abs(rect.w / rect.h - imageAspect) / imageAspect, skin.id).to.be.lessThan(0.02);
        const thumb = await sharp(path.join(skinThumbDir, skin.id + SKIN_IMAGE_EXT)).metadata();
        expect(Math.max(thumb.width!, thumb.height!), skin.id).to.be.at.most(THUMB_MAX_PX);
      }
    });

    it('keeps the renders small enough to ship', () => {
      // The export's PNGs are 63 MB. The point of converting them is that the
      // repository and the deploy image do not carry that; a jump back towards
      // it means the encoding changed.
      const bytes = (dir: string) =>
        fs.readdirSync(dir).reduce((sum, file) => sum + fs.statSync(path.join(dir, file)).size, 0);
      expect(bytes(skinImageDir) / 1e6, 'skin_image MB').to.be.lessThan(25);
      expect(bytes(skinThumbDir) / 1e6, 'skin_thumb MB').to.be.lessThan(4);
    });
  });
});
