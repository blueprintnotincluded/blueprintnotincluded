import { OniItem } from '../oni-item';
import { BlueprintItem } from './blueprint-item';
import { MdbBuilding } from '../io/mdb/mdb-building';
export declare function isBridgePlacement(oniItem: OniItem): boolean;
export type OverlapKind = 'duplicate' | 'samePrefab' | 'differentPrefab' | 'elementCell';
export interface BlueprintOverlap {
    kind: OverlapKind;
    item: BlueprintItem;
    blockers: BlueprintItem[];
}
export declare function decidingBlocker(overlap: BlueprintOverlap): BlueprintItem;
export declare function findOverlaps(items: readonly BlueprintItem[]): BlueprintOverlap[];
export declare function withoutDuplicates(items: readonly BlueprintItem[]): {
    kept: BlueprintItem[];
    removed: number;
};
export declare function withoutStoredDuplicates(items: readonly MdbBuilding[]): {
    kept: MdbBuilding[];
    removed: number;
};
//# sourceMappingURL=overlap.d.ts.map