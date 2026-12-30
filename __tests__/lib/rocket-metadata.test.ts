import { expect } from 'chai';
import {
  Blueprint,
  BniBlueprint,
  decodeRocketInterior,
  decodeTerrainFeatures,
  encodeRocketInterior,
  encodeTerrainFeatures,
  modSanitizeOffset,
  ROCKET_METADATA_KEY,
  RocketInteriorChoice,
  Vector2,
  withRocketInterior,
} from '../../lib';
import { loadGameDatabase } from '../helpers/roomFixtures';

const SMALL: RocketInteriorChoice = { module: 'small', origin: { x: 2, y: 3 } };

const file = (extra: Partial<BniBlueprint> = {}): BniBlueprint => ({
  friendlyname: 'rocket',
  buildings: [],
  digcommands: [],
  ...extra,
});

describe('Rocket metadata', function () {
  before(() => loadGameDatabase());

  it('is one string value the mod keeps, and reads back', () => {
    const metadata = encodeRocketInterior({ 'other/key': 'kept' }, SMALL)!;
    expect(metadata).to.deep.equal({
      'other/key': 'kept',
      [ROCKET_METADATA_KEY]: '{"v":1,"module":"small","x":2,"y":3}',
    });
    expect(decodeRocketInterior(metadata)).to.deep.equal(SMALL);
  });

  it('carries a module chosen without a position', () => {
    const rocket: RocketInteriorChoice = { module: 'medium', origin: null };
    expect(decodeRocketInterior(encodeRocketInterior({}, rocket))).to.deep.equal(rocket);
  });

  it('removes its key, and an empty block, when there is no rocket', () => {
    const stale = { [ROCKET_METADATA_KEY]: 'stale' };
    expect(encodeRocketInterior(stale, null)).to.equal(undefined);
    expect(encodeRocketInterior({ ...stale, other: 'kept' }, null)).to.deep.equal({
      other: 'kept',
    });
  });

  it('reads anything it does not understand as no rocket', () => {
    for (const value of [
      '',
      '{{{',
      'null',
      '[]',
      '{"module":"small","x":0,"y":0}',
      '{"v":2,"module":"small","x":0,"y":0}',
      '{"v":1,"module":"huge","x":0,"y":0}',
    ])
      expect(decodeRocketInterior({ [ROCKET_METADATA_KEY]: value }), value).to.equal(null);
    expect(decodeRocketInterior(undefined)).to.equal(null);
    expect(
      decodeRocketInterior({ [ROCKET_METADATA_KEY]: '{"v":1,"module":"small","x":0.5,"y":0}' })
    ).to.deep.equal({ module: 'small', origin: null });
  });

  it('follows the buildings out of the negative cells on export', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: [{ id: 'Tile', position: new Vector2(-3, -5) }] });

    const exported = blueprint.toBniBlueprint('rocket', null, SMALL);

    expect(modSanitizeOffset(exported)).to.equal(null);
    expect(exported.blueprintVersion).to.equal(3);
    expect(decodeRocketInterior(exported.metadata)!.origin).to.deep.equal({ x: 5, y: 8 });
    // The choice passed in is the open blueprint's: exporting does not move it
    expect(SMALL.origin).to.deep.equal({ x: 2, y: 3 });
  });

  // The site holds the rocket beside the blueprint. Kept as a foreign key it
  // would come back in the next export after the author chose "None".
  it('is not kept as a foreign key on import', () => {
    const blueprint = new Blueprint();
    blueprint.importFromBni(file({ metadata: encodeRocketInterior({ other: 'kept' }, SMALL) }));
    expect(blueprint.foreignMetadata).to.deep.equal({ other: 'kept' });
    expect(blueprint.toBniBlueprint('rocket').metadata).to.deep.equal({ other: 'kept' });
  });

  describe('in a file kept as uploaded', () => {
    const unknown = { buildingdef: 'SomeModBuilding', offset: { x: 1, y: 1 }, extra: 'mod data' };

    it('is written without losing anything else', () => {
      const original = file({ buildings: [unknown as any], blueprintVersion: 4 });
      const text = JSON.stringify(original);

      const result = withRocketInterior(original, SMALL)!;

      expect(result.buildings).to.deep.equal([unknown]);
      expect(result.blueprintVersion).to.equal(4);
      expect(decodeRocketInterior(result.metadata)).to.deep.equal(SMALL);
      expect(JSON.stringify(original)).to.equal(text);
    });

    it('leaves a file that already says so alone', () => {
      expect(withRocketInterior(file(), null)).to.equal(null);
      const written = withRocketInterior(file(), SMALL)!;
      expect(withRocketInterior(written, { ...SMALL })).to.equal(null);
    });

    it('is taken out again when the author chooses none', () => {
      const written = withRocketInterior(file(), SMALL)!;
      expect(withRocketInterior(written, null)).to.not.have.property('metadata');
    });

    it('moves with the buildings and the terrain out of the negative cells', () => {
      const original = file({
        buildings: [{ ...unknown, offset: { x: -2, y: 1 } } as any],
        metadata: encodeTerrainFeatures({}, [{ id: 'OilWell', x: 0, y: 4 }]),
      });

      const result = withRocketInterior(original, SMALL)!;

      expect(result.buildings[0].offset).to.deep.equal({ x: 0, y: 0 });
      expect(decodeTerrainFeatures(result.metadata)).to.deep.equal([{ id: 'OilWell', x: 2, y: 3 }]);
      expect(decodeRocketInterior(result.metadata)!.origin).to.deep.equal({ x: 4, y: 2 });
    });

    it('stays in the negative cells when the rocket has no position', () => {
      const original = file({ buildings: [{ ...unknown, offset: { x: -2, y: -1 } } as any] });

      const served = withRocketInterior(original, { module: 'small', origin: null }, null)!;
      expect(served.buildings).to.deep.equal(original.buildings);
      expect(decodeRocketInterior(served.metadata)).to.deep.equal({
        module: 'small',
        origin: null,
      });

      // Placed in the editor afterwards, it still lands on the buildings.
      const placed = withRocketInterior(served, { module: 'small', origin: { x: 4, y: 5 } }, null)!;
      expect(placed.buildings[0].offset).to.deep.equal({ x: 0, y: 0 });
      expect(decodeRocketInterior(placed.metadata)!.origin).to.deep.equal({ x: 6, y: 6 });
    });

    // The site stores the moved file beside a blueprint and an origin that are not.
    describe('and stored after it left the negative cells', () => {
      const original = file({ buildings: [{ ...unknown, offset: { x: -2, y: -1 } } as any] });
      const saved = { x: 4, y: 5 };
      const stored = withRocketInterior(original, { module: 'small', origin: saved })!;

      it('is left alone when the rocket did not change', () => {
        expect(decodeRocketInterior(stored.metadata)!.origin).to.deep.equal({ x: 6, y: 6 });
        const again = withRocketInterior(stored, { module: 'small', origin: { ...saved } }, saved);
        expect(again).to.equal(null);
      });

      it('takes a rocket moved since, and the buildings stay put', () => {
        const next = withRocketInterior(
          stored,
          { module: 'medium', origin: { x: 5, y: 5 } },
          saved
        )!;
        expect(next.buildings).to.deep.equal(stored.buildings);
        expect(decodeRocketInterior(next.metadata)).to.deep.equal({
          module: 'medium',
          origin: { x: 7, y: 6 },
        });
      });

      it('loses it when the author chooses none', () => {
        expect(withRocketInterior(stored, null, saved)).to.not.have.property('metadata');
      });
    });
  });
});
