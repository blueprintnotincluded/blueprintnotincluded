import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import {
  BBuilding,
  BUILDING_DEFAULTS,
  ELEMENT_DEFAULTS,
  SPRITE_INFO_DEFAULTS,
  TERRAIN_FEATURE_DEFAULTS,
  OniItem,
  jsonEqual,
  packBuilding,
  packDatabase,
  packSpriteInfo,
  unpackBuilding,
  unpackDatabase,
  unpackSpriteInfo,
} from '../../lib';
import { carryRetainedMods } from '../../app/api/batch/convert-export-2024';
import { loadGameDatabase } from '../helpers/roomFixtures';

// database-2024.json leaves out every field at its default (lib/src/b-export/
// record-defaults.ts and the *_DEFAULTS next to each record type); the loaders
// put them back. These tests hold the two halves to each other.
describe('database default elision', () => {
  const databasePath = path.join(__dirname, '../../assets/database/database-2024.json');
  const stored = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  const full = unpackDatabase(stored);
  const SECTIONS = ['buildings', 'uiSprites', 'elements', 'terrainFeatures'];

  describe('the committed database', () => {
    it('stores no field at its default: packing it again changes nothing', () => {
      // What the converter writes is packDatabase(...), so this is the check that
      // its output holds no default-valued field, on the real data.
      expect(packDatabase(full)).to.deep.equal(stored);
    });

    it('round-trips: unpack(pack(records)) equals the records, section by section', () => {
      const again = unpackDatabase(packDatabase(full));
      for (const section of SECTIONS) {
        expect(again[section], section).to.have.length(full[section].length);
        full[section].forEach((record: any, i: number) =>
          expect(again[section][i], `${section}[${i}]`).to.deep.equal(record)
        );
      }
    });

    it('leaves every other section exactly as stored', () => {
      for (const section of Object.keys(stored).filter(s => !SECTIONS.includes(s)))
        expect(full[section], section).to.equal(stored[section]);
    });

    it('fills in every field a building record had before defaults were left out', () => {
      const required = [
        'name',
        'prefabId',
        'kanimPrefix',
        'textureName',
        'uiImage',
        ...Object.keys(BUILDING_DEFAULTS),
      ];
      for (const building of full.buildings!)
        for (const field of required)
          expect((building as any)[field], `${building.prefabId}.${field}`).to.not.equal(undefined);
      for (const building of full.buildings!)
        for (const connection of building.utilities)
          expect(connection.isSecondary, building.prefabId).to.be.a('boolean');
    });

    it('fills in every field the sprite, element and terrain records had', () => {
      for (const sprite of full.uiSprites!)
        for (const field of [
          'textureName',
          'realSize',
          'uvSize',
          ...Object.keys(SPRITE_INFO_DEFAULTS),
        ])
          expect((sprite as any)[field], `${sprite.name}.${field}`).to.not.equal(undefined);
      for (const element of full.elements!)
        for (const field of ['icon', ...Object.keys(ELEMENT_DEFAULTS)])
          expect((element as any)[field], `${element.id}.${field}`).to.not.equal(undefined);
      for (const feature of full.terrainFeatures!)
        for (const field of Object.keys(TERRAIN_FEATURE_DEFAULTS))
          expect((feature as any)[field], `${feature.id}.${field}`).to.not.equal(undefined);
    });

    it('is smaller than the same records written in full', () => {
      expect(JSON.stringify(stored).length).to.be.below(JSON.stringify(full).length * 0.65);
    });
  });

  describe('unpacking', () => {
    it('is idempotent, so a database written in full loads unchanged', () => {
      expect(unpackDatabase(full)).to.deep.equal(full);
    });

    it('does not share a default array between records', () => {
      const a = unpackBuilding({ prefabId: 'A' });
      const b = unpackBuilding({ prefabId: 'B' });
      a.dlcIds.push('EXPANSION1_ID');
      a.connectionScale.x = 2;
      expect(b.dlcIds).to.deep.equal([]);
      expect(b.connectionScale).to.deep.equal({ x: 1, y: 1 });
      expect(unpackBuilding({ prefabId: 'C' }).dlcIds).to.deep.equal([]);
    });

    it('loads a bare record into OniItem without throwing', () => {
      loadGameDatabase();
      const building = unpackBuilding({ prefabId: 'Bare' });
      expect(building.materialCategory).to.deep.equal([]);
      expect(building.materialMass).to.deep.equal([]);
      expect(() => new OniItem('Bare').copyFrom(building)).to.not.throw();
    });

    it('does not modify the stored record', () => {
      const record = { prefabId: 'A', utilities: [{ type: 0, offset: { x: 0, y: 0 } }] } as any;
      const copy = JSON.parse(JSON.stringify(record));
      unpackBuilding(record);
      expect(record).to.deep.equal(copy);
    });
  });

  describe('derived names', () => {
    it('leaves textureName, kanimPrefix and uiImage out only when they follow from the prefab id', () => {
      const building = unpackBuilding({ prefabId: 'Ladder' });
      expect([building.textureName, building.kanimPrefix, building.uiImage]).to.deep.equal([
        'Ladder',
        'Ladder_',
        'Ladder',
      ]);
      expect(packBuilding(building)).to.deep.equal({ prefabId: 'Ladder' });
    });

    it('keeps a name that differs, and derives the kanim prefix from a kept texture name', () => {
      const building = unpackBuilding({ prefabId: 'Ladder', textureName: 'LadderArt' });
      expect(building.kanimPrefix).to.equal('LadderArt_');
      expect(building.uiImage).to.equal('Ladder');
      expect(packBuilding(building)).to.deep.equal({
        prefabId: 'Ladder',
        textureName: 'LadderArt',
      });

      // An empty uiImage means "no flat icon" to OniItem.copyFrom, so it is stored.
      const noIcon = {
        ...unpackBuilding({ prefabId: 'Old' }),
        uiImage: '',
        kanimPrefix: 'old_kanim_',
      };
      expect(packBuilding(noIcon)).to.deep.equal({
        prefabId: 'Old',
        uiImage: '',
        kanimPrefix: 'old_kanim_',
      });
      expect(unpackBuilding(packBuilding(noIcon))).to.deep.equal(noIcon);
    });

    it('leaves a sprite texture name and real size out only when they repeat the name and uv size', () => {
      const sprite = unpackSpriteInfo({ name: 'Ladder', uvSize: { x: 10, y: 20 } } as any);
      expect(sprite.textureName).to.equal('Ladder');
      expect(sprite.realSize).to.deep.equal({ x: 10, y: 20 });
      expect(packSpriteInfo(sprite)).to.deep.equal({ name: 'Ladder', uvSize: { x: 10, y: 20 } });

      const tile = {
        ...sprite,
        textureName: 'tiles',
        realSize: { x: 5, y: 5 } as any,
        isIcon: false,
      };
      expect(packSpriteInfo(tile)).to.deep.equal({
        name: 'Ladder',
        textureName: 'tiles',
        isIcon: false,
        uvSize: { x: 10, y: 20 },
        realSize: { x: 5, y: 5 },
      });
    });
  });

  describe('a building written in full by an older import', () => {
    // AirConditioner as the 2026-12-12 import wrote it before defaults were left out,
    // the two fields nothing reads included.
    const legacy: any = {
      DefaultAnimState: 'off',
      name: 'Thermo Regulator',
      prefabId: 'AirConditioner',
      kanimPrefix: 'AirConditioner_',
      textureName: 'AirConditioner',
      uiImage: 'AirConditioner',
      isTile: false,
      isFoundation: false,
      isUtility: false,
      isBridge: false,
      drawSolid: false,
      dragBuild: false,
      deprecated: false,
      debugOnly: false,
      backColor: 16777215,
      sizeInCells: { x: 2, y: 2 },
      sceneLayer: 19,
      objectLayer: 1,
      permittedRotations: 3,
      viewMode: 3,
      tileableLeftRight: false,
      tileableTopBottom: false,
      connectionSprites: false,
      connectionScale: { x: 1, y: 1 },
      dlcIds: [],
      roomTags: [],
      buildLocationRule: 1,
      utilities: [{ offset: { x: 0, y: 1 }, type: 2, isSecondary: false }],
      uiScreens: [],
      sprites: { groupName: 'all sprites', spriteNames: [] },
      materialCategory: ['Metal'],
      materialMass: [200],
    };

    it('packs to the fields that differ, dropping the ones nothing reads', () => {
      expect(packBuilding(legacy)).to.deep.equal({
        name: 'Thermo Regulator',
        prefabId: 'AirConditioner',
        sizeInCells: { x: 2, y: 2 },
        permittedRotations: 3,
        viewMode: 3,
        buildLocationRule: 1,
        utilities: [{ offset: { x: 0, y: 1 }, type: 2 }],
        materialCategory: ['Metal'],
        materialMass: [200],
      });
    });

    it('loads into OniItem the same as its packed form', () => {
      loadGameDatabase();
      const fromLegacy = new OniItem('AirConditioner');
      fromLegacy.copyFrom(unpackBuilding(legacy));
      const fromPacked = new OniItem('AirConditioner');
      fromPacked.copyFrom(unpackBuilding(packBuilding(legacy)));
      expect(
        jsonEqual(JSON.parse(JSON.stringify(fromPacked)), JSON.parse(JSON.stringify(fromLegacy)))
      ).to.equal(true);
    });
  });

  describe('retained mods', () => {
    // RETAINED_MODS carries buildings from the database the import replaces, which is
    // stored packed; the converter unpacks it first and packs the result on write.
    const pump: BBuilding = {
      ...unpackBuilding({ prefabId: 'ModPump', mod: '111', modTitle: 'Pumps' }),
      name: 'Mod Pump',
      sizeInCells: { x: 2, y: 3 } as any,
      utilities: [{ offset: { x: 0, y: 0 } as any, type: 3, isSecondary: false }],
      materialCategory: ['Metal'],
      materialMass: [50],
    };
    const PUMPS = { id: '111', title: 'Pumps', buildings: ['ModPump'] };
    const previousStored = packDatabase({
      buildings: [pump],
      uiSprites: [unpackSpriteInfo({ name: 'ModPump', uvSize: { x: 64, y: 96 } } as any)],
      buildMenuItems: [{ category: 2, buildingId: 'ModPump', subcategory: 'pumps' }],
      mods: [PUMPS],
    });

    it('carries a building from a packed database and writes it back unchanged', () => {
      const result = carryRetainedMods(
        { '111': 'Pumps' },
        {
          buildings: [unpackBuilding({ prefabId: 'GasPump' })],
          uiSprites: [],
          buildMenuItems: [{ category: 2, buildingId: 'GasPump', subcategory: 'pumps' }],
          buildMenuCategories: [{ category: 2 }],
          mods: [],
        },
        unpackDatabase(previousStored)
      );
      expect(result.problems).to.deep.equal([]);
      expect(result.buildings.find(b => b.prefabId === 'ModPump')).to.deep.equal(pump);
      // The icon kept from pruning is named from the filled-in texture name.
      expect([...result.keepIcons]).to.deep.equal(['ModPump.png']);

      const written = packDatabase({ buildings: result.buildings, uiSprites: result.uiSprites });
      expect(written.buildings!.find(b => b.prefabId === 'ModPump')).to.deep.equal(
        previousStored.buildings![0]
      );
      expect(written.uiSprites).to.deep.equal(previousStored.uiSprites);
    });
  });
});
