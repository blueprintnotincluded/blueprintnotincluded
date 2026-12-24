import { MdbBlueprint, withoutStoredDuplicates } from '../../../lib/index';

// Blueprint data without the buildings it holds twice on one cell, for the
// places that store or hand on data as it is: a save and a fork. Every import
// drops them too (Blueprint.addImported), but a copy made from the stored
// document never goes through one. `data` comes back as given when there is
// nothing to remove, and is never modified.
// Requires the game database to be loaded (OniItem.load in app.ts startup).
export function dropDuplicateBuildings<T>(data: T): { data: T; removed: number } {
  const items = (data as Partial<MdbBlueprint> | null | undefined)?.blueprintItems;
  if (!Array.isArray(items)) return { data, removed: 0 };
  const { kept, removed } = withoutStoredDuplicates(items);
  return removed == 0 ? { data, removed } : { data: { ...data, blueprintItems: kept }, removed };
}
