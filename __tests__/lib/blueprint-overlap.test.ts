import { describe, it, before } from 'mocha';
import { expect } from 'chai';
import { Blueprint, MdbBlueprint, Orientation, findOverlaps } from '../../lib/index';
import { loadGameDatabase } from '../helpers/roomFixtures';

// lib/src/blueprint/overlap.ts — buildings that share a cell on one object
// layer, which the game never allows and an import does not check.

function blueprintOf(items: MdbBlueprint['blueprintItems']): Blueprint {
  const blueprint = new Blueprint();
  blueprint.importFromMdb({ blueprintItems: items } as MdbBlueprint);
  return blueprint;
}

function describeOverlaps(blueprint: Blueprint): string[] {
  return findOverlaps(blueprint.blueprintItems).map(
    overlap =>
      `${overlap.kind}: ${overlap.item.oniItem.id} on ${overlap.blockers.map(b => b.oniItem.id).join('+')}`
  );
}

const at = (x: number, y: number) => ({ x, y }) as any;

describe('BlueprintItem footprint under rotation', () => {
  before(() => loadGameDatabase());

  // Every cell of a w x h building, whichever way it is turned and wherever
  // it stands: the row and column 0 are where rotation noise used to survive.
  for (const id of ['LogicGateAND', 'LiquidConduitBridge', 'LiquidValve', 'LogicGateMultiplexer'])
    for (const orientation of [
      Orientation.Neutral,
      Orientation.R90,
      Orientation.R180,
      Orientation.R270,
    ])
      for (const [x, y] of [
        [0, 0],
        [7, 0],
        [0, -3],
        [-500, 12],
      ])
        it(`${id} turned ${orientation} at ${x},${y} covers whole cells`, () => {
          const [item] = blueprintOf([{ id, position: at(x, y), orientation }]).blueprintItems;
          const { x: w, y: h } = item.oniItem.size;
          expect(item.tileIndexes).to.have.length(w * h);
          expect(new Set(item.tileIndexes).size).to.equal(w * h);
          for (const index of item.tileIndexes) expect(Number.isInteger(index)).to.equal(true);
          for (const corner of [item.topLeft, item.bottomRight]) {
            expect(Number.isInteger(corner.x)).to.equal(true);
            expect(Number.isInteger(corner.y)).to.equal(true);
          }
        });
});

describe('findOverlaps', () => {
  before(() => loadGameDatabase());

  it('an import keeps two pipes on one cell, and they are reported', () => {
    const blueprint = blueprintOf([
      { id: 'LiquidConduit', position: at(3, 4) },
      { id: 'LiquidConduit', position: at(3, 4) },
    ]);
    expect(blueprint.blueprintItems).to.have.length(2);
    expect(describeOverlaps(blueprint)).to.deep.equal([
      'duplicate: LiquidConduit on LiquidConduit',
    ]);
  });

  it('a pile is one overlap per extra item, each blocked by the first', () => {
    const blueprint = blueprintOf([
      { id: 'Wire', position: at(0, 0) },
      { id: 'Wire', position: at(0, 0) },
      { id: 'Wire', position: at(0, 0) },
    ]);
    const overlaps = findOverlaps(blueprint.blueprintItems);
    expect(overlaps.map(o => blueprint.blueprintItems.indexOf(o.item))).to.deep.equal([1, 2]);
    for (const overlap of overlaps)
      expect(overlap.blockers.map(b => blueprint.blueprintItems.indexOf(b))).to.deep.equal([0]);
  });

  it('different object layers share a cell freely', () => {
    const blueprint = blueprintOf([
      { id: 'Tile', position: at(0, 0) },
      { id: 'LiquidConduit', position: at(0, 0) },
      { id: 'GasConduit', position: at(0, 0) },
      { id: 'Wire', position: at(0, 0) },
      { id: 'LogicWire', position: at(0, 0) },
      { id: 'LiquidConduitBridge', position: at(0, 0) },
    ]);
    expect(describeOverlaps(blueprint)).to.deep.equal([]);
  });

  it('two kinds of pipe on one cell are a different-prefab overlap', () => {
    const blueprint = blueprintOf([
      { id: 'LiquidConduit', position: at(0, 0) },
      { id: 'InsulatedLiquidConduit', position: at(0, 0) },
    ]);
    expect(describeOverlaps(blueprint)).to.deep.equal([
      'differentPrefab: InsulatedLiquidConduit on LiquidConduit',
    ]);
  });

  it('footprints count, not origins: a building standing in another', () => {
    const blueprint = blueprintOf([
      { id: 'BatteryMedium', position: at(0, 0) },
      { id: 'BatteryMedium', position: at(1, 0) },
      { id: 'Battery', position: at(0, 1) },
      { id: 'BatteryMedium', position: at(10, 0) },
    ]);
    expect(describeOverlaps(blueprint)).to.deep.equal([
      'samePrefab: BatteryMedium on BatteryMedium',
      'differentPrefab: Battery on BatteryMedium',
    ]);
  });

  it('the same building turned another way is not a duplicate', () => {
    const blueprint = blueprintOf([
      { id: 'LiquidConduitBridge', position: at(0, 0) },
      { id: 'LiquidConduitBridge', position: at(0, 0), orientation: Orientation.R90 },
    ]);
    expect(describeOverlaps(blueprint)).to.deep.equal([
      'samePrefab: LiquidConduitBridge on LiquidConduitBridge',
    ]);
  });

  it('a refused item claims nothing, so removing every reported item leaves none', () => {
    // The second overlaps the first; the third overlaps only the second.
    const blueprint = blueprintOf([
      { id: 'BatteryMedium', position: at(0, 0) },
      { id: 'BatteryMedium', position: at(1, 0) },
      { id: 'BatteryMedium', position: at(2, 0) },
    ]);
    const overlaps = findOverlaps(blueprint.blueprintItems);
    expect(overlaps.map(o => blueprint.blueprintItems.indexOf(o.item))).to.deep.equal([1]);
    const kept = blueprint.blueprintItems.filter(item => !overlaps.some(o => o.item == item));
    expect(findOverlaps(kept)).to.deep.equal([]);
  });

  it('element cells stack only against each other', () => {
    const blueprint = blueprintOf([
      { id: 'Tile', position: at(0, 0) },
      { id: 'Element', position: at(0, 0), elements: ['Water'] },
      { id: 'Element', position: at(0, 0), elements: ['Oxygen'] },
    ]);
    expect(describeOverlaps(blueprint)).to.deep.equal(['elementCell: Element on Element']);
  });

  it('cells beyond the tile index range do not alias', () => {
    // DrawHelpers.getTileIndex gives (501, 0) and (-500, 1) the same index.
    const blueprint = blueprintOf([
      { id: 'Wire', position: at(501, 0) },
      { id: 'Wire', position: at(-500, 1) },
    ]);
    expect(describeOverlaps(blueprint)).to.deep.equal([]);
  });
});
