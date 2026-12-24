import { BlueprintItem } from './blueprint-item';
export type OverlapKind = 'duplicate' | 'samePrefab' | 'differentPrefab' | 'elementCell';
export interface BlueprintOverlap {
    kind: OverlapKind;
    item: BlueprintItem;
    blockers: BlueprintItem[];
}
export declare function decidingBlocker(overlap: BlueprintOverlap): BlueprintItem;
export declare function findOverlaps(items: readonly BlueprintItem[]): BlueprintOverlap[];
//# sourceMappingURL=overlap.d.ts.map