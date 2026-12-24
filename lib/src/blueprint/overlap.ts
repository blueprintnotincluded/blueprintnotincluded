import { BuildLocationRule } from '../enums/build-location-rule';
import { OniItem } from '../oni-item';
import { ConnectionHelper } from '../utility-connection';
import { BlueprintItem } from './blueprint-item';
import { BlueprintItemWire } from './blueprint-item-wire';
import { BlueprintHelpers } from './blueprint-helpers';
import { MdbBuilding } from '../io/mdb/mdb-building';

// Buildings a blueprint holds that the game could not. Two rules, the ones the
// Build tool applies when a building is placed:
//
//  - Cells. The game gives every building one object layer (pipes, wires,
//    backwalls and ordinary buildings each have their own) and refuses a
//    placement when a cell of the footprint is taken on it, so two liquid
//    pipes on one cell, or a pump standing in a battery, never exist in a save.
//  - Ports. Two utility ports of one kind (liquid, gas, power, ...) never
//    share a cell.
//
// A bridge is judged on its ports alone: bridges are laid over one another,
// staggered by a cell, in ordinary builds, and stored blueprints are full of
// them. A file import and a stored document are read as they are, which is
// how a blueprint with an overlap reaches the site.

// The placement rules of a bridge.
const BRIDGE_LOCATION_RULES: ReadonlySet<BuildLocationRule> = new Set([
  BuildLocationRule.Conduit,
  BuildLocationRule.WireBridge,
  BuildLocationRule.LogicBridge,
  // U59: the conductive pipe bridge is a liquid bridge with an origin-cell rule
  BuildLocationRule.NoLiquidConduitAtOrigin,
]);

// Whether a building is placed as a bridge: free to overlap other buildings,
// its utility ports excepted.
export function isBridgePlacement(oniItem: OniItem): boolean {
  return BRIDGE_LOCATION_RULES.has(oniItem.buildLocationRule);
}

export type OverlapKind =
  // The same building again: same prefab, same origin cell, same orientation.
  | 'duplicate'
  // The same prefab, placed differently, with a cell in common.
  | 'samePrefab'
  // Another prefab with a cell of the same object layer, or a port, in common.
  | 'differentPrefab'
  // A second element cell (the site's gas/liquid annotation) on one tile.
  | 'elementCell';

export interface BlueprintOverlap {
  kind: OverlapKind;
  // The later item, which found a cell taken.
  item: BlueprintItem;
  // What already held the cells, in blueprint order.
  blockers: BlueprintItem[];
}

// Reads the bounding box every import and the Build tool prepare.
function footprintCells(item: BlueprintItem): string[] {
  // Keyed by coordinate, not by DrawHelpers.getTileIndex, whose indexes
  // repeat outside +-500 cells.
  const cells: string[] = [];
  for (let x = item.topLeft.x; x <= item.bottomRight.x; x++)
    for (let y = item.topLeft.y; y >= item.bottomRight.y; y--) cells.push(x + ',' + y);
  return cells;
}

// Element cells are annotations and share a tile with any building; they only
// ever compete with each other.
function layerKey(item: BlueprintItem): string {
  return item.oniItem.isElement ? 'element' : 'layer:' + item.oniItem.objectLayer;
}

function placementKey(item: BlueprintItem): string {
  return [item.oniItem.id, item.position.x, item.position.y, item.orientation].join('|');
}

function samePlacement(a: BlueprintItem, b: BlueprintItem): boolean {
  return (
    a.oniItem.id == b.oniItem.id &&
    a.position.x == b.position.x &&
    a.position.y == b.position.y &&
    a.orientation == b.orientation
  );
}

// The blocker that makes an overlap the kind it is: the same placement for a
// duplicate, the same prefab for samePrefab, otherwise the first.
export function decidingBlocker(overlap: BlueprintOverlap): BlueprintItem {
  const { kind, item, blockers } = overlap;
  const deciding =
    kind == 'duplicate'
      ? blockers.find(blocker => samePlacement(item, blocker))
      : kind == 'samePrefab'
        ? blockers.find(blocker => blocker.oniItem.id == item.oniItem.id)
        : undefined;
  return deciding ?? blockers[0];
}

function classify(
  item: BlueprintItem,
  blockers: BlueprintItem[],
  placedBefore: boolean
): OverlapKind {
  if (item.oniItem.isElement) return 'elementCell';
  // The same placement as an earlier item, whether that one was accepted or
  // was itself refused by something else on the cell.
  if (placedBefore || blockers.some(blocker => samePlacement(item, blocker))) return 'duplicate';
  if (blockers.some(blocker => blocker.oniItem.id == item.oniItem.id)) return 'samePrefab';
  return 'differentPrefab';
}

// The cells of an item's utility ports, each with the overlay its kind of
// utility belongs to, which is what two ports must share to be in conflict.
function portKeys(item: BlueprintItem): string[] {
  return item.oniItem.utilityConnections.map((connection, index) => {
    // The offsets as rotated with the item; an item never given an
    // orientation has none cached and stands as the database draws it.
    const offset = item.utilityConnectionOffsets[index] ?? connection.offset ?? { x: 0, y: 0 };
    const x = Math.round(offset.x + item.position.x);
    const y = Math.round(offset.y + item.position.y);
    return 'port:' + ConnectionHelper.getConnectionOverlay(connection.type) + '@' + x + ',' + y;
  });
}

// One entry per item that could not have been built with the items before it
// in place. An item reported here claims no cells and no ports, as a refused
// placement would not, so three pipes on one cell are two overlaps (both
// blocked by the first) and removing every reported item leaves a blueprint
// with none.
export function findOverlaps(items: readonly BlueprintItem[]): BlueprintOverlap[] {
  // Every accepted occupant of a key: a bridge is accepted onto a cell that
  // is already taken, and must not hide who was there first.
  const occupied = new Map<string, BlueprintItem[]>();
  const claim = (key: string, item: BlueprintItem) => {
    const holders = occupied.get(key);
    if (holders == null) occupied.set(key, [item]);
    else holders.push(item);
  };
  const overlaps: BlueprintOverlap[] = [];

  const order = new Map<BlueprintItem, number>();
  items.forEach((item, index) => order.set(item, index));

  const placements = new Set<string>();

  for (const item of items) {
    const placement = placementKey(item);
    const placedBefore = !item.oniItem.isElement && placements.has(placement);
    placements.add(placement);

    const layer = layerKey(item);
    const cellKeys = footprintCells(item).map(cell => layer + '@' + cell);
    const isElement = item.oniItem.isElement;
    // What can refuse the item: its cells, unless it is a bridge, and its
    // ports. It claims both either way, so a pipe sensor laid on a bridge's
    // layer afterwards still finds the bridge there.
    const judgedKeys = [
      ...(isBridgePlacement(item.oniItem) ? [] : cellKeys),
      ...(isElement ? [] : portKeys(item)),
    ];

    const blockers: BlueprintItem[] = [];
    for (const key of judgedKeys) {
      for (const blocker of occupied.get(key) ?? [])
        if (blockers.indexOf(blocker) == -1) blockers.push(blocker);
    }

    if (blockers.length > 0) {
      // In blueprint order, not the order the footprint's cells met them.
      blockers.sort((a, b) => order.get(a)! - order.get(b)!);
      overlaps.push({ kind: classify(item, blockers, placedBefore), item, blockers });
      continue;
    }
    for (const key of cellKeys) claim(key, item);
    if (!isElement) for (const key of portKeys(item)) claim(key, item);
  }

  return overlaps;
}

// The items without their exact duplicates: where a building is in a
// blueprint twice (same prefab, origin cell and orientation), the first stays
// and the later ones go. A pipe or wire keeps the connections of both, since
// the later copy is often the one a run was drawn through. Nothing else about
// the later copy is kept: the game would hold one building there, and the
// first is the one every later placement was refused against.
//
// Only duplicates. Another building on the same cell is left for the author:
// which of the two was meant is not something the data says.
export function withoutDuplicates(items: readonly BlueprintItem[]): {
  kept: BlueprintItem[];
  removed: number;
} {
  // By placement alone, not through findOverlaps: a copy is a copy whether or
  // not the first of the pair could itself have been built where it stands
  // (an insulated pipe twice on a cell that already held a plain one).
  const first = new Map<string, BlueprintItem>();
  const duplicates = new Set<BlueprintItem>();
  for (const item of items) {
    if (item.oniItem.isElement) continue;
    const key = placementKey(item);
    const original = first.get(key);
    if (original == null) {
      first.set(key, item);
      continue;
    }
    duplicates.add(item);
    if (original instanceof BlueprintItemWire && item instanceof BlueprintItemWire)
      original.connections = original.connections | item.connections;
  }
  if (duplicates.size == 0) return { kept: items.slice(), removed: 0 };
  return { kept: items.filter(item => !duplicates.has(item)), removed: duplicates.size };
}

// withoutDuplicates for items as they are stored, for the server, which copies
// and saves blueprints without importing them. Working on the stored records
// keeps what an import would lose: a mod's building the database does not know
// stays as it is, and so does every field of the ones that are kept. The input
// is not modified. An item that cannot be read is kept, not judged.
export function withoutStoredDuplicates(items: readonly MdbBuilding[]): {
  kept: MdbBuilding[];
  removed: number;
} {
  const kept: MdbBuilding[] = [];
  const first = new Map<string, number>();
  let removed = 0;

  for (const stored of items) {
    const item = readStored(stored);
    if (item == null || item.oniItem.isElement) {
      kept.push(stored);
      continue;
    }
    const key = placementKey(item);
    const index = first.get(key);
    if (index == null) {
      first.set(key, kept.length);
      kept.push(stored);
      continue;
    }
    removed++;
    if (item instanceof BlueprintItemWire) {
      const original = kept[index];
      const connections = (original.connections ?? 0) | item.connections;
      if (connections != (original.connections ?? 0)) kept[index] = { ...original, connections };
    }
  }
  return { kept, removed };
}

function readStored(stored: MdbBuilding): BlueprintItem | null {
  try {
    const item = BlueprintHelpers.createInstance(stored.id);
    item?.importMdbBuilding(stored);
    return item;
  } catch {
    return null;
  }
}
