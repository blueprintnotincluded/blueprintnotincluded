// Prefab ids the site reads as a different building, because the mod that added the old
// one was replaced by another mod's equivalent. A stored or uploaded blueprint naming an
// old id is loaded as the new building, and so saves and exports with the new id: it
// converges the next time it is saved, without a migration.
//
// An entry belongs here only when the new building is a drop-in for the old one in a
// blueprint (same footprint, same material category). The old id must be gone from the
// database, or the site would show both.
//
// NaturalTile: Buildable Natural Tile (1840755803) has had no update since 2021 and broke
// on U60. Natural Construction (3749231019, Sgt_Imalas) replaced it in the U60 export.
export const REPLACED_PREFAB_IDS: { readonly [oldId: string]: string } = {
  NaturalTile: 'NC_NaturalTile',
};

/** The id the site knows `id` by: its replacement if it has one, else itself. */
export function currentPrefabId(id: string): string {
  return Object.prototype.hasOwnProperty.call(REPLACED_PREFAB_IDS, id) ? REPLACED_PREFAB_IDS[id] : id;
}
