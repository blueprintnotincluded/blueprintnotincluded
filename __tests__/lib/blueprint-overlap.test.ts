import { describe, it, before } from 'mocha';
import { expect } from 'chai';
import {
  Blueprint,
  BlueprintItemWire,
  MdbBlueprint,
  Orientation,
  Vector2,
  decidingBlocker,
  findOverlaps,
  withoutStoredDuplicates,
} from '../../lib/index';
import { parseBatchArgs } from '../../app/api/batch/batch-sampling';
import { loadGameDatabase } from '../helpers/roomFixtures';

// lib/src/blueprint/overlap.ts — buildings that share a cell on one object
// layer, which the game never allows and an import does not check.

// As stored: an import drops exact duplicates, which is what these tests look for.
function blueprintOf(items: MdbBlueprint['blueprintItems']): Blueprint {
  const blueprint = new Blueprint();
  blueprint.importFromMdb({ blueprintItems: items } as MdbBlueprint, { keepDuplicates: true });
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

  it('two pipes on one cell are reported', () => {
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

  it('bridges overlap freely where no two ports meet', () => {
    const blueprint = blueprintOf([
      // Staggered by a cell, as a row of suit docks is fed.
      { id: 'GasConduitBridge', position: at(0, 0), orientation: Orientation.R90 },
      { id: 'GasConduitBridge', position: at(0, 1), orientation: Orientation.R90 },
      // Crossing on the middle cell.
      { id: 'LiquidConduitBridge', position: at(10, 0) },
      { id: 'LiquidConduitBridge', position: at(10, 0), orientation: Orientation.R90 },
      // A bridge over the pipe it spans, and over a building.
      { id: 'LiquidConduit', position: at(10, 0) },
      { id: 'Battery', position: at(10, 0) },
    ]);
    expect(describeOverlaps(blueprint)).to.deep.equal([]);
  });

  it('a bridge is refused where one of its ports meets another', () => {
    const blueprint = blueprintOf([
      { id: 'LiquidConduitBridge', position: at(0, 0) },
      { id: 'LiquidConduitBridge', position: at(0, 0) },
      // End to end: this one's input on the first one's output.
      { id: 'LiquidConduitBridge', position: at(2, 0) },
      { id: 'ContactConductivePipeBridge', position: at(-2, 0) },
      // Gas ports are another utility.
      { id: 'GasConduitBridge', position: at(0, 0) },
    ]);
    expect(describeOverlaps(blueprint)).to.deep.equal([
      'duplicate: LiquidConduitBridge on LiquidConduitBridge',
      'samePrefab: LiquidConduitBridge on LiquidConduitBridge',
      'differentPrefab: ContactConductivePipeBridge on LiquidConduitBridge',
    ]);
  });

  it('a bridge laid over a building of its layer does not hide it', () => {
    // Logic gates and logic bridges share an object layer. The bridge's end
    // lies on the first gate's top-right cell, where no port of the gate is;
    // the second gate takes that cell too, and is told of both.
    const blueprint = blueprintOf([
      { id: 'LogicGateAND', position: at(0, 0) },
      { id: 'LogicWireBridge', position: at(2, 1) },
      { id: 'LogicGateAND', position: at(1, 1) },
    ]);
    const overlaps = findOverlaps(blueprint.blueprintItems);
    expect(overlaps.map(o => blueprint.blueprintItems.indexOf(o.item))).to.deep.equal([2]);
    expect(overlaps[0].kind).to.equal('samePrefab');
    expect(overlaps[0].blockers.map(b => blueprint.blueprintItems.indexOf(b))).to.deep.equal([
      0, 1,
    ]);
  });

  it("a building is refused where its port meets another building's", () => {
    // A vent's input on the cell of a bridge's output: no cell of one layer
    // in common, one liquid port each on the same cell.
    const blueprint = blueprintOf([
      { id: 'LiquidConduitBridge', position: at(0, 0) },
      { id: 'LiquidVent', position: at(1, 0) },
      { id: 'LiquidVent', position: at(0, 0) },
    ]);
    expect(describeOverlaps(blueprint)).to.deep.equal([
      'differentPrefab: LiquidVent on LiquidConduitBridge',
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

  it('blockers come in blueprint order, and the deciding one matches the kind', () => {
    // The last battery meets the Tile's cell before the first battery's.
    const blueprint = blueprintOf([
      { id: 'BatteryMedium', position: at(1, 0) },
      { id: 'Tile', position: at(0, 0) },
      { id: 'BatteryMedium', position: at(0, 0) },
    ]);
    const [overlap] = findOverlaps(blueprint.blueprintItems);
    expect(overlap.kind).to.equal('samePrefab');
    expect(overlap.blockers.map(b => blueprint.blueprintItems.indexOf(b))).to.deep.equal([0, 1]);
    expect(decidingBlocker(overlap).oniItem.id).to.equal('BatteryMedium');

    const tileFirst = blueprintOf([
      { id: 'Tile', position: at(0, 0) },
      { id: 'BatteryMedium', position: at(1, 0) },
      { id: 'BatteryMedium', position: at(0, 0) },
    ]);
    const [second] = findOverlaps(tileFirst.blueprintItems);
    expect(second.kind).to.equal('samePrefab');
    expect(decidingBlocker(second).oniItem.id).to.equal('BatteryMedium');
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

describe('imports drop exact duplicates', () => {
  before(() => loadGameDatabase());

  const stored = [
    { id: 'Tile', position: at(0, 0) },
    { id: 'LiquidConduit', position: at(3, 4), connections: 1 },
    { id: 'Tile', position: at(0, 0), elements: ['Granite'] },
    { id: 'LiquidConduit', position: at(3, 4), connections: 8 },
    { id: 'LiquidConduit', position: at(3, 4) },
    // Not duplicates: another pipe, another building, the same one elsewhere.
    { id: 'InsulatedLiquidConduit', position: at(3, 4) },
    { id: 'Battery', position: at(0, 0) },
    { id: 'Tile', position: at(1, 0) },
  ] as MdbBlueprint['blueprintItems'];

  function describeItems(blueprint: Blueprint): string[] {
    return blueprint.blueprintItems.map(
      item => `${item.oniItem.id}@${item.position.x},${item.position.y}`
    );
  }

  it('a stored document: the first of each stays, and only duplicates go', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: stored } as MdbBlueprint);
    expect(blueprint.removedDuplicates).to.equal(3);
    expect(describeItems(blueprint)).to.deep.equal([
      'Tile@0,0',
      'LiquidConduit@3,4',
      'InsulatedLiquidConduit@3,4',
      'Battery@0,0',
      'Tile@1,0',
    ]);
    // The first Tile's material, not the duplicate's.
    expect(blueprint.blueprintItems[0].buildableElements[0].id).to.not.equal('Granite');
    // Still on the cell, once.
    expect(
      blueprint.getBlueprintItemsAt(new Vector2(3, 4)).map(item => item.oniItem.id)
    ).to.deep.equal(['LiquidConduit', 'InsulatedLiquidConduit']);
  });

  it('a copy is dropped even where its original stands on another building', () => {
    // The first insulated pipe is itself refused by the plain one, and stays:
    // which pipe was meant is the author's to say. Its copy still goes.
    const onAnother = [
      { id: 'LiquidConduit', position: at(0, 0) },
      { id: 'InsulatedLiquidConduit', position: at(0, 0), connections: 1 },
      { id: 'InsulatedLiquidConduit', position: at(0, 0), connections: 2 },
    ] as MdbBlueprint['blueprintItems'];
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: onAnother } as MdbBlueprint);
    expect(blueprint.removedDuplicates).to.equal(1);
    expect(describeItems(blueprint)).to.deep.equal([
      'LiquidConduit@0,0',
      'InsulatedLiquidConduit@0,0',
    ]);
    expect((blueprint.blueprintItems[1] as BlueprintItemWire).connections).to.equal(3);

    // And the report calls it what the import does.
    const asStored = new Blueprint();
    asStored.importFromMdb({ blueprintItems: onAnother } as MdbBlueprint, { keepDuplicates: true });
    expect(findOverlaps(asStored.blueprintItems).map(o => o.kind)).to.deep.equal([
      'differentPrefab',
      'duplicate',
    ]);
  });

  it('stacked element cells are not duplicates', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({
      blueprintItems: [
        { id: 'Element', position: at(0, 0), elements: ['Water'] },
        { id: 'Element', position: at(0, 0), elements: ['Water'] },
      ],
    } as MdbBlueprint);
    expect(blueprint.removedDuplicates).to.equal(0);
    expect(blueprint.blueprintItems).to.have.length(2);
  });

  it('a pipe keeps the connections of every copy', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: stored } as MdbBlueprint);
    expect((blueprint.blueprintItems[1] as BlueprintItemWire).connections).to.equal(9);
  });

  it('saving what was read stores no duplicate, and reading that removes nothing', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: stored } as MdbBlueprint);
    const saved = blueprint.toMdbBlueprint();
    expect(saved.blueprintItems).to.have.length(5);

    const again = new Blueprint();
    again.importFromMdb(saved);
    expect(again.removedDuplicates).to.equal(0);
    expect(again.toMdbBlueprint()).to.deep.equal(saved);
  });

  it('a blueprint with none is read as it was', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: stored.slice(0, 2) } as MdbBlueprint);
    expect(blueprint.removedDuplicates).to.equal(0);
    expect(blueprint.blueprintItems).to.have.length(2);
  });

  it('a .blueprint file', () => {
    const building = (buildingdef: string, x: number, y: number, flags = 0) => ({
      buildingdef,
      offset: { x, y },
      orientation: 0,
      flags,
      selected_elements: [],
    });
    const blueprint = new Blueprint();
    blueprint.importFromBni({
      friendlyname: 'doubles',
      buildings: [
        building('Wire', 0, 0, 1),
        building('Wire', 0, 0, 2),
        building('Wire', 1, 0),
        building('Tile', 0, 0),
        building('Tile', 0, 0),
      ],
      digcommands: [],
    } as any);
    expect(blueprint.removedDuplicates).to.equal(2);
    expect(describeItems(blueprint)).to.deep.equal(['Wire@0,0', 'Wire@1,0', 'Tile@0,0']);
    expect((blueprint.blueprintItems[0] as BlueprintItemWire).connections).to.equal(3);
  });

  it('the count is of the last import', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: stored } as MdbBlueprint);
    blueprint.importFromMdb({ blueprintItems: stored.slice(0, 2) } as MdbBlueprint);
    expect(blueprint.removedDuplicates).to.equal(0);
  });
});

describe('withoutStoredDuplicates', () => {
  before(() => loadGameDatabase());

  it('removes what an import would, and joins the connections', () => {
    const items = [
      { id: 'LiquidConduit', position: at(0, 0), connections: 1, elements: ['Granite'] },
      { id: 'Tile', position: at(0, 0) },
      { id: 'LiquidConduit', position: at(0, 0), connections: 2 },
      { id: 'Tile', position: at(0, 0) },
      { id: 'Tile', position: at(1, 0) },
    ] as MdbBlueprint['blueprintItems'];
    const before = structuredClone(items);
    const { kept, removed } = withoutStoredDuplicates(items);

    expect(removed).to.equal(2);
    expect(kept).to.deep.equal([{ ...items[0], connections: 3 }, items[1], items[4]]);
    expect(items).to.deep.equal(before);

    const fromStored = new Blueprint();
    fromStored.importFromMdb({ blueprintItems: items } as MdbBlueprint);
    const fromKept = new Blueprint();
    fromKept.importFromMdb({ blueprintItems: kept } as MdbBlueprint);
    expect(fromKept.removedDuplicates).to.equal(0);
    expect(fromKept.toMdbBlueprint()).to.deep.equal(fromStored.toMdbBlueprint());
  });

  it('leaves unknown buildings, elements, turned copies and other overlaps alone', () => {
    const items = [
      { id: 'SomeModBuilding', position: at(0, 0) },
      { id: 'SomeModBuilding', position: at(0, 0) },
      { id: 'Element', position: at(3, 0), elements: ['Water'] },
      { id: 'Element', position: at(3, 0), elements: ['Water'] },
      { id: 'LiquidValve', position: at(6, 0) },
      { id: 'LiquidValve', position: at(6, 0), orientation: Orientation.R90 },
      { id: 'Wire', position: at(9, 0) },
      { id: 'WireRefined', position: at(9, 0) },
      null,
    ] as any[];
    const { kept, removed } = withoutStoredDuplicates(items);
    expect(removed).to.equal(0);
    expect(kept).to.deep.equal(items);
  });
});

describe('parseBatchArgs --limit', () => {
  it('is the full pass only when the flag is absent', () => {
    expect(parseBatchArgs(['node', 'task']).limit).to.equal(null);
    expect(parseBatchArgs(['node', 'task', '--limit', '5']).limit).to.equal(5);
    expect(parseBatchArgs(['node', 'task', '--limit=5']).limit).to.equal(5);
  });

  it('refuses a flag with no value rather than reading everything', () => {
    expect(() => parseBatchArgs(['node', 'task', '--limit'])).to.throw('--limit');
    expect(() => parseBatchArgs(['node', 'task', '--limit='])).to.throw('--limit');
  });
});
