import { BlueprintItem } from './blueprint-item';

// Buildings a blueprint holds that the game could not: a second occupant of a
// cell on an object layer that is already taken there. The game gives every
// building one object layer (pipes, wires, backwalls and ordinary buildings
// each have their own) and refuses a placement when any cell of the footprint
// is occupied on it, so two liquid pipes on one cell, or a pump standing in a
// battery, never exist in a save. The editor's Build tool applies the same
// rule; a file import and a stored document are read as they are, which is
// how such a blueprint reaches the site.

export type OverlapKind =
  // The same building again: same prefab, same origin cell, same orientation.
  | 'duplicate'
  // The same prefab, placed differently, with a cell in common.
  | 'samePrefab'
  // Another prefab of the same object layer with a cell in common.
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

function classify(item: BlueprintItem, blockers: BlueprintItem[]): OverlapKind {
  if (item.oniItem.isElement) return 'elementCell';
  if (blockers.some(blocker => samePlacement(item, blocker))) return 'duplicate';
  if (blockers.some(blocker => blocker.oniItem.id == item.oniItem.id)) return 'samePrefab';
  return 'differentPrefab';
}

// One entry per item that could not have been built with the items before it
// in place. An item reported here claims no cells, as a refused placement
// would not, so three pipes on one cell are two overlaps (both blocked by the
// first) and removing every reported item leaves a blueprint with none.
export function findOverlaps(items: readonly BlueprintItem[]): BlueprintOverlap[] {
  const occupied = new Map<string, BlueprintItem>();
  const overlaps: BlueprintOverlap[] = [];

  const order = new Map<BlueprintItem, number>();
  items.forEach((item, index) => order.set(item, index));

  for (const item of items) {
    const layer = layerKey(item);
    const keys = footprintCells(item).map(cell => layer + '@' + cell);

    const blockers: BlueprintItem[] = [];
    for (const key of keys) {
      const blocker = occupied.get(key);
      if (blocker != null && blockers.indexOf(blocker) == -1) blockers.push(blocker);
    }

    if (blockers.length > 0) {
      // In blueprint order, not the order the footprint's cells met them.
      blockers.sort((a, b) => order.get(a)! - order.get(b)!);
      overlaps.push({ kind: classify(item, blockers), item, blockers });
      continue;
    }
    for (const key of keys) occupied.set(key, item);
  }

  return overlaps;
}
