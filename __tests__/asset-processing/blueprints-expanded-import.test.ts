import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import {
  GameItemsReport,
  SettingsImportContext,
  SkinsReport,
  SEEDS_OF_UNCATALOGUED_PLANTS,
  SETTING_FACT_KEYS,
  buildGameItems,
  buildSkins,
  handTableKeyProblems,
  pixelsVisuallyEqual,
  settingsRecord,
  storeReceptaclesCompactly,
} from '../../app/api/batch/convert-export-2024';
import { SKIN_IMAGE_EXT, syncSkinImages } from '../../app/api/batch/skin-images';
import { syncIconThumbnails, THUMB_MAX_PX } from '../../app/api/batch/icon-thumbnails';
import { BBuildingDef2024 } from '../../lib';

// What `npm run import:2024` makes of the Blueprints Expanded part of the export
// (OniExtract2024 #30 and #35): the per-building settings facts, the receptacle
// items and the skins. Pure conversions on hand-built export entries; what the
// real import carried is checked in blueprints-expanded-database.test.ts.
describe('Blueprints Expanded import', function () {
  const context = (strings: Record<string, string> = {}): SettingsImportContext => ({
    englishStrings: strings,
    unknownCapacityUnits: new Set(),
    unknownThresholdUnits: new Set(),
  });
  // Carries every Key a fact needs unless the case says otherwise: most cases
  // are about the fact, and one below is about the Key.
  const building = (fields: Partial<BBuildingDef2024>): BBuildingDef2024 =>
    ({
      name: 'Thing',
      blueprintDataKeys: Object.values(SETTING_FACT_KEYS),
      ...fields,
    }) as BBuildingDef2024;

  describe('settingsRecord', () => {
    it('adds nothing for a building the export says nothing about', () => {
      expect(settingsRecord(building({}), context())).to.deep.equal({});
    });

    it('stores no Key list: the facts it writes say which Keys are carried', () => {
      expect(
        settingsRecord(building({ blueprintDataKeys: ['Switch', 'IThresholdSwitch'] }), context())
      ).to.deep.equal({});
    });

    it('drops a fact whose Key the building does not carry', () => {
      // The export describes the component; the Key list says whether a copy
      // stores it. Writing the fact anyway would let the site create a Key the
      // mod ignores.
      const fields = {
        turboMode: { defaultOn: false, powerWatts: 960, turboPowerWatts: 4000 },
        suitLocker: { defaultIsConfigured: false, defaultIsWaitingForSuit: false },
      } as Partial<BBuildingDef2024>;
      expect(
        settingsRecord(building({ ...fields, blueprintDataKeys: ['SuitLocker'] }), context())
      ).to.deep.equal({
        settings: { suitLocker: { defaultIsConfigured: false, defaultIsWaitingForSuit: false } },
      });
      expect(settingsRecord(building({ ...fields, blueprintDataKeys: [] }), context())).to.deep.equal(
        {}
      );
    });

    it('trims a threshold to what the site reads and names the quantity in English', () => {
      const ctx = context({
        'STRINGS.UI.UISIDESCREENS.THRESHOLD_SWITCH_SIDESCREEN.PRESSURE':
          '<link="PRESSURE">Pressure</link>:',
      });
      const { settings } = settingsRecord(
        building({
          thresholdSwitch: {
            storedUnit: 'kg',
            rangeMin: 0,
            rangeMax: 20,
            defaultThreshold: 1,
            defaultActivateAboveThreshold: true,
            titleKey: 'STRINGS.X.TITLE',
            valueNameKey: 'STRINGS.UI.UISIDESCREENS.THRESHOLD_SWITCH_SIDESCREEN.PRESSURE',
            // Fields of the export the site does not read.
            ...({ layoutType: 'SliderBar', incrementScale: 1 } as object),
          },
        }),
        ctx
      );
      expect(settings.thresholdSwitch).to.deep.equal({
        storedUnit: 'kg',
        rangeMin: 0,
        rangeMax: 20,
        defaultThreshold: 1,
        defaultActivateAbove: true,
        valueName: 'Pressure',
      });
      expect([...ctx.unknownThresholdUnits]).to.deep.equal([]);
    });

    it('lets a sensor of no stated unit through and fails one of an unknown unit', () => {
      const ctx = context();
      const threshold = {
        rangeMin: 0,
        rangeMax: 1,
        defaultThreshold: 0,
        defaultActivateAboveThreshold: false,
      };
      expect(
        settingsRecord(building({ name: 'ModSensor', thresholdSwitch: threshold }), ctx).settings
          .thresholdSwitch
      ).to.not.have.property('storedUnit');
      expect([...ctx.unknownThresholdUnits]).to.deep.equal([]);

      settingsRecord(
        building({ name: 'NewSensor', thresholdSwitch: { ...threshold, storedUnit: 'furlongs' } }),
        ctx
      );
      expect([...ctx.unknownThresholdUnits]).to.deep.equal(['NewSensor: furlongs']);
    });

    it('pairs each activation value with the label emitted beside it', () => {
      const { settings } = settingsRecord(
        building({
          activationRange: {
            minValue: 0,
            maxValue: 100,
            wholeNumbers: true,
            defaultActivateValue: 100,
            defaultDeactivateValue: 0,
            activateLabelKey: 'STRINGS.A',
            deactivateLabelKey: 'STRINGS.MISSING',
          },
        }),
        context({ 'STRINGS.A': 'High Threshold:' })
      );
      expect(settings.activationRange).to.deep.equal({
        minValue: 0,
        maxValue: 100,
        wholeNumbers: true,
        defaultActivateValue: 100,
        defaultDeactivateValue: 0,
        activateLabel: 'High Threshold',
      });
    });

    it('carries turbo mode, the heater, the suit dock and the filter phase', () => {
      const { settings } = settingsRecord(
        building({
          turboMode: { defaultOn: false, powerWatts: 960, turboPowerWatts: 4000 },
          spaceHeater: {
            minPowerWatts: 960,
            maxPowerWatts: 4000,
            defaultPowerWatts: 960,
            sliderShown: false,
          },
          suitLocker: { defaultIsConfigured: false, defaultIsWaitingForSuit: false },
          filterable: { elementState: 'Gas', defaultSelectedTag: 'Void' },
        }),
        context()
      );
      expect(settings.turboMode).to.deep.equal({
        defaultOn: false,
        powerWatts: 960,
        turboPowerWatts: 4000,
      });
      expect(settings.spaceHeater.sliderShown).to.equal(false);
      expect(settings.suitLocker).to.deep.equal({
        defaultIsConfigured: false,
        defaultIsWaitingForSuit: false,
      });
      expect(settings.filterable).to.deep.equal({ elementState: 'Gas' });
    });

    it('does not carry the storage filter, which nothing on the site reads yet', () => {
      const treeFilterable = { storageFilters: ['Metal'], onlyFetchMarkedItems: false };
      expect(
        settingsRecord(building({ treeFilterable, blueprintDataKeys: ['TreeFilterable'] }), context())
      ).to.deep.equal({});
    });

    it('carries a receptacle with its accepted entities sorted', () => {
      const { settings } = settingsRecord(
        building({
          receptacle: {
            type: 'PlantablePlot',
            depositTags: ['CropSeed'],
            direction: 'Top',
            rotatable: true,
            plantedWild: true,
            acceptedEntities: ['PrickleFlowerSeed', 'BasicSingleHarvestPlantSeed'],
          },
        }),
        context()
      );
      expect(settings.receptacle).to.deep.equal({
        type: 'PlantablePlot',
        direction: 'Top',
        rotatable: true,
        plantedWild: true,
        acceptedEntities: ['BasicSingleHarvestPlantSeed', 'PrickleFlowerSeed'],
      });
    });
  });

  describe('storeReceptaclesCompactly', () => {
    const receptacle = (prefabId: string, acceptedEntities: string[]) => ({
      prefabId,
      settings: { receptacle: { type: 'T', direction: 'Any', rotatable: false, acceptedEntities } },
    });

    it('stores what a receptacle refuses when that is the shorter list', () => {
      const catalogue = ['A', 'B', 'C', 'D', 'E'];
      const buildings: any[] = [
        receptacle('Shelf', ['A', 'B', 'C', 'D', 'E']),
        receptacle('Pedestal', ['A', 'B', 'C', 'E']),
        receptacle('FarmTile', ['A', 'B']),
        { prefabId: 'Wire' },
      ];
      expect(storeReceptaclesCompactly(buildings, catalogue)).to.deep.equal(['Shelf', 'Pedestal']);
      expect(buildings.map(b => b.settings?.receptacle)).to.deep.equal([
        { type: 'T', direction: 'Any', rotatable: false, acceptsAllItemsExcept: [] },
        { type: 'T', direction: 'Any', rotatable: false, acceptsAllItemsExcept: ['D'] },
        { type: 'T', direction: 'Any', rotatable: false, acceptedEntities: ['A', 'B'] },
        undefined,
      ]);
    });
  });

  describe('handTableKeyProblems', () => {
    it('names a hand-table entry for a Key the building does not carry', () => {
      // Real table entries: the Smart Storage Bin is in TREE_FILTERABLE_BUILDINGS
      // and the Gas Filter in FILTERABLE_BUILDINGS.
      const def = (name: string, blueprintDataKeys: string[]) =>
        ({ name, blueprintDataKeys }) as BBuildingDef2024;
      expect(
        handTableKeyProblems([def('StorageLockerSmart', ['TreeFilterable']), def('GasFilter', ['Filterable'])])
      ).to.deep.equal([]);
      expect(handTableKeyProblems([def('StorageLockerSmart', ['Prioritizable'])])).to.include(
        'TREE_FILTERABLE_BUILDINGS: StorageLockerSmart TreeFilterable'
      );
      // A building the export lists no Keys for is not judged.
      expect(handTableKeyProblems([def('GasFilter', [])])).to.deep.equal([]);
    });
  });

  describe('buildGameItems', () => {
    const report = (): GameItemsReport => ({
      missingSources: [],
      missingNames: [],
      missingIcons: [],
      seedsWithoutPlant: [],
      knownSeedsWithoutPlant: [],
      staleSeedExceptions: [],
    });
    const itemsFile = {
      buildVersion: 'x',
      seeds: [
        {
          name: 'PrickleFlowerSeed',
          nameString: '<link="PRICKLEFLOWER">Blossom Seed</link>',
          plantableSeed: { plantId: 'PrickleFlower', direction: 'Top' },
        },
        { name: 'OrphanSeed', nameString: 'Orphan Seed', plantableSeed: { plantId: 'NotAPlant' } },
        null,
      ],
      eggs: [{ name: 'HatchEgg', nameString: '<link="HATCH">Hatchling Egg</link>' }],
    } as any;

    it("names every accepted id once, with its kind and a seed's plant", () => {
      const r = report();
      const items = buildGameItems(
        ['PrickleFlowerSeed', 'HatchEgg', 'Artifact', 'PrickleFlowerSeed'],
        itemsFile,
        { Artifact: 'Strange Artifact' },
        new Set(['PrickleFlowerSeed', 'HatchEgg', 'Artifact']),
        new Set(['PrickleFlower']),
        r
      );
      expect(items).to.deep.equal([
        { id: 'Artifact', name: 'Strange Artifact', kind: 'item' },
        { id: 'HatchEgg', name: 'Hatchling Egg', kind: 'egg' },
        { id: 'PrickleFlowerSeed', name: 'Blossom Seed', kind: 'seed', plantId: 'PrickleFlower' },
      ]);
      expect(r).to.deep.equal(report());
    });

    it('reports what it could not name, picture or plant', () => {
      const r = report();
      const items = buildGameItems(
        ['Nameless', 'OrphanSeed'],
        itemsFile,
        {},
        new Set(['OrphanSeed']),
        new Set(['PrickleFlower']),
        r
      );
      // Still listed, under its id: the blueprint can name it either way.
      expect(items[0]).to.deep.equal({ id: 'Nameless', name: 'Nameless', kind: 'item' });
      expect(items[1]).to.deep.equal({ id: 'OrphanSeed', name: 'Orphan Seed', kind: 'seed' });
      expect(r.missingNames).to.deep.equal(['Nameless']);
      expect(r.missingIcons).to.deep.equal(['Nameless']);
      expect(r.seedsWithoutPlant).to.deep.equal(['OrphanSeed']);
    });

    it('expects the seeds it names to have no plant, and says when one has', () => {
      const [known] = [...SEEDS_OF_UNCATALOGUED_PLANTS];
      const file = {
        seeds: [{ name: known, nameString: 'Known Seed', plantableSeed: { plantId: 'Uncatalogued' } }],
      } as any;
      const missing = report();
      const [item] = buildGameItems([known], file, {}, new Set([known]), new Set(), missing);
      expect(item).to.deep.equal({ id: known, name: 'Known Seed', kind: 'seed' });
      expect(missing.seedsWithoutPlant).to.deep.equal([]);
      expect(missing.knownSeedsWithoutPlant).to.deep.equal([known]);

      const catalogued = report();
      buildGameItems([known], file, {}, new Set([known]), new Set(['Uncatalogued']), catalogued);
      expect(catalogued.staleSeedExceptions).to.deep.equal([known]);
    });
  });

  describe('pixelsVisuallyEqual', () => {
    const image = (alpha: number, patch?: { alpha: number }) => {
      const w = 40;
      const data = new Uint8ClampedArray(w * w * 4);
      for (let y = 0; y < w; y++)
        for (let x = 0; x < w; x++) {
          const inPatch = patch != null && x >= 10 && x < 30 && y >= 10 && y < 30;
          // Black everywhere: only the alpha channel ever differs.
          data[(y * w + x) * 4 + 3] = inPatch ? patch!.alpha : alpha;
        }
      return { w, h: w, data };
    };

    it('sees a black area turn from transparent to opaque', () => {
      expect(pixelsVisuallyEqual(image(0), image(0, { alpha: 255 }))).to.equal(false);
    });

    it('still forgives a soft shadow that came out a little lighter or darker', () => {
      expect(pixelsVisuallyEqual(image(200), image(200, { alpha: 220 }))).to.equal(true);
      expect(pixelsVisuallyEqual(image(200), image(200, { alpha: 100 }))).to.equal(false);
    });
  });

  describe('buildSkins', () => {
    const report = (): SkinsReport => ({
      missingSources: [],
      unknownPrefabs: [],
      duplicateIds: [],
      missingImages: [],
      aspectMismatches: [],
      malformedRenders: [],
      withoutRender: [],
    });
    const facades = {
      buildVersion: 'x',
      facades: [
        {
          id: 'Bed_canopy',
          prefabId: 'Bed',
          name: '<link="BED">Canopy Cot</link>',
          sprite: 'ui_image_facade/BuildingFacades/Bed_canopy.png',
          image: 'facade_image/Bed_canopy.png',
          imageRect: { x: -0.1, y: 0, w: 2.2, h: 2 },
        },
        { id: 'Bed_plain', prefabId: 'Bed', name: 'Plain Cot', sprite: null },
        { id: 'Ghost_skin', prefabId: 'NoSuchBuilding', name: 'Ghost', sprite: null },
      ],
    } as any;
    const stages = {
      buildVersion: 'x',
      stages: [
        {
          id: 'Canvas_Bad',
          prefabId: 'Canvas',
          name: 'Doodle',
          quality: 'Bad',
          sprite: null,
          image: 'facade_image/Canvas_Bad.png',
          imageRect: { x: 0, y: 0, w: 2, h: 2 },
        },
        { id: 'Canvas_Waiting', prefabId: 'Canvas', name: 'Blank', quality: null, sprite: null },
      ],
    } as any;
    const prefabs = new Set(['Bed', 'Canvas']);
    const sizes: Record<string, { x: number; y: number }> = {
      Bed_canopy: { x: 440, y: 400 },
      Canvas_Bad: { x: 400, y: 400 },
    };

    it('lists both kinds by building, keeping a rect only with its render', () => {
      const r = report();
      const skins = buildSkins(facades, stages, prefabs, id => sizes[id] ?? null, r);
      expect(skins).to.deep.equal([
        {
          id: 'Bed_canopy',
          prefabId: 'Bed',
          name: 'Canopy Cot',
          kind: 'facade',
          imageRect: { x: -0.1, y: 0, w: 2.2, h: 2 },
        },
        { id: 'Bed_plain', prefabId: 'Bed', name: 'Plain Cot', kind: 'facade' },
        {
          id: 'Canvas_Bad',
          prefabId: 'Canvas',
          name: 'Doodle',
          kind: 'artwork',
          quality: 'Bad',
          imageRect: { x: 0, y: 0, w: 2, h: 2 },
        },
        { id: 'Canvas_Waiting', prefabId: 'Canvas', name: 'Blank', kind: 'artwork' },
      ]);
      expect(r.unknownPrefabs).to.deep.equal(['Ghost_skin (NoSuchBuilding)']);
      expect(r.withoutRender).to.deep.equal(['Bed_plain', 'Canvas_Waiting']);
      expect(r.missingImages).to.deep.equal([]);
      expect(r.aspectMismatches).to.deep.equal([]);
    });

    it('fails a render described by halves or by an unusable rect, not as unrendered', () => {
      const skin = (id: string, extra: object) => ({ id, prefabId: 'Bed', name: id, ...extra });
      const file = {
        facades: [
          skin('ImageOnly', { image: 'facade_image/ImageOnly.png' }),
          skin('RectOnly', { imageRect: { x: 0, y: 0, w: 2, h: 1 } }),
          skin('ZeroWide', { image: 'x.png', imageRect: { x: 0, y: 0, w: 0, h: 1 } }),
          skin('NotANumber', { image: 'x.png', imageRect: { x: 'a', y: 0, w: 2, h: 1 } }),
          // A render that starts left of and below the building is ordinary.
          skin('Offset', { image: 'x.png', imageRect: { x: -0.5, y: -0.25, w: 2, h: 1 } }),
          skin('Unrendered', {}),
        ],
      } as any;
      const r = report();
      const skins = buildSkins(file, { stages: [] } as any, prefabs, () => ({ x: 400, y: 200 }), r);
      expect(r.malformedRenders).to.deep.equal(['ImageOnly', 'RectOnly', 'ZeroWide', 'NotANumber']);
      expect(r.withoutRender).to.deep.equal(['Unrendered']);
      expect(skins.filter(s => s.imageRect != null).map(s => s.id)).to.deep.equal(['Offset']);
    });

    it('reports a render that is named but absent, and drops its rect', () => {
      const r = report();
      const skins = buildSkins(
        facades,
        stages,
        prefabs,
        id => (id == 'Bed_canopy' ? null : sizes[id]),
        r
      );
      expect(r.missingImages).to.deep.equal(['Bed_canopy']);
      expect(skins.find(skin => skin.id == 'Bed_canopy')).to.not.have.property('imageRect');
    });

    it('reports a rect that does not fit its render', () => {
      const r = report();
      buildSkins(
        facades,
        stages,
        prefabs,
        id => (id == 'Bed_canopy' ? { x: 400, y: 800 } : sizes[id]),
        r
      );
      expect(r.aspectMismatches.map(m => m.id)).to.deep.equal(['Bed_canopy']);
    });

    it('reports a missing file, a repeated id and an id that is not a file name', () => {
      const r = report();
      const skins = buildSkins(
        {
          buildVersion: 'x',
          facades: [
            { id: 'Canvas_Bad', prefabId: 'Bed', name: 'Clash', sprite: null },
            { id: '../escape', prefabId: 'Bed', name: 'Escape', sprite: null },
          ],
        } as any,
        null,
        prefabs,
        () => null,
        r
      );
      expect(r.missingSources).to.deep.equal(['artable_stages.json']);
      expect(skins.map(skin => skin.id)).to.deep.equal(['Canvas_Bad']);
      expect(r.duplicateIds).to.deep.equal(['invalid id "../escape"']);

      const again = report();
      buildSkins(
        facades,
        { buildVersion: 'x', stages: [{ ...facades.facades[0] }] } as any,
        prefabs,
        () => null,
        again
      );
      expect(again.duplicateIds).to.deep.equal(['Bed_canopy']);
    });
  });

  describe('syncSkinImages', function () {
    this.timeout(20000);
    let srcDir: string;
    let imageDir: string;
    let thumbDir: string;

    const writePng = (name: string, width: number, height: number, red = 200) =>
      sharp({
        create: { width, height, channels: 4, background: { r: red, g: 40, b: 40, alpha: 0.5 } },
      })
        .png()
        .toFile(path.join(srcDir, name + '.png'));
    const sync = (ids: string[]) => syncSkinImages(srcDir, ids, imageDir, pixelsVisuallyEqual, 2);

    beforeEach(async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-image-'));
      srcDir = path.join(root, 'facade_image');
      imageDir = path.join(root, 'skin_image');
      thumbDir = path.join(root, 'skin_thumb');
      fs.mkdirSync(srcDir);
      await writePng('Bed_canopy', 440, 400);
      await writePng('Canvas_Bad', 400, 400);
      await writePng('Unlisted', 100, 100);
    });

    it('writes one same-size WebP per listed skin, and nothing for the rest', async () => {
      expect(await sync(['Bed_canopy', 'Canvas_Bad', 'NoPng'])).to.deep.equal({
        written: 2,
        unchanged: 0,
        preserved: 0,
        removed: 0,
      });
      expect(fs.readdirSync(imageDir).sort()).to.deep.equal([
        'Bed_canopy' + SKIN_IMAGE_EXT,
        'Canvas_Bad' + SKIN_IMAGE_EXT,
      ]);
      const meta = await sharp(path.join(imageDir, 'Bed_canopy' + SKIN_IMAGE_EXT)).metadata();
      expect([meta.format, meta.width, meta.height, meta.hasAlpha]).to.deep.equal([
        'webp',
        440,
        400,
        true,
      ]);
    });

    it('is a no-op on a second run, and prunes a skin that left the catalogue', async () => {
      await sync(['Bed_canopy', 'Canvas_Bad']);
      const file = path.join(imageDir, 'Bed_canopy' + SKIN_IMAGE_EXT);
      const before = fs.statSync(file).mtimeMs;
      expect(await sync(['Bed_canopy', 'Canvas_Bad'])).to.deep.equal({
        written: 0,
        unchanged: 2,
        preserved: 0,
        removed: 0,
      });
      expect(fs.statSync(file).mtimeMs).to.equal(before);

      expect(await sync(['Bed_canopy'])).to.deep.equal({
        written: 0,
        unchanged: 1,
        preserved: 0,
        removed: 1,
      });
      expect(fs.readdirSync(imageDir)).to.deep.equal(['Bed_canopy' + SKIN_IMAGE_EXT]);
    });

    it('keeps the file in place for a re-encode and replaces it for a redraw', async () => {
      await sync(['Bed_canopy']);
      const file = path.join(imageDir, 'Bed_canopy' + SKIN_IMAGE_EXT);
      const first = fs.readFileSync(file);

      // The same picture, a hair different in one channel: what the export's
      // re-rasterization of untouched art looks like.
      await writePng('Bed_canopy', 440, 400, 201);
      expect(await sync(['Bed_canopy'])).to.deep.include({ written: 0, preserved: 1 });
      expect(fs.readFileSync(file).equals(first)).to.equal(true);

      await writePng('Bed_canopy', 440, 400, 20);
      expect(await sync(['Bed_canopy'])).to.deep.include({ written: 1, preserved: 0 });
      expect(fs.readFileSync(file).equals(first)).to.equal(false);
    });

    it('makes its thumbnails from the WebP renders', async () => {
      await sync(['Bed_canopy', 'Canvas_Bad']);
      expect(await syncIconThumbnails(imageDir, thumbDir, 2, SKIN_IMAGE_EXT)).to.deep.equal({
        written: 2,
        unchanged: 0,
        removed: 0,
      });
      const thumb = await sharp(path.join(thumbDir, 'Bed_canopy.webp')).metadata();
      expect(thumb.width).to.equal(THUMB_MAX_PX);
    });
  });
});
