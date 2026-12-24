import { OniItem } from '../oni-item';
import { BlueprintItem } from './blueprint-item';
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
//# sourceMappingURL=overlap.d.ts.map