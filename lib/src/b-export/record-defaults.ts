// Leaving default values out of database-2024.json, and putting them back.
//
// Every visitor to the editor downloads the database, so a field that holds the
// value nearly every record has is written only where it differs. Each record
// type declares its defaults as a constant next to its pack/unpack pair
// (BUILDING_DEFAULTS in b-building.ts, ...): fixed in code, never inferred from
// the data, so the site behaves the same whatever one import's majority is.
//
// Unpacking is idempotent: a record that already carries a field keeps it, so a
// database written before the defaults were left out loads unchanged.

export type RecordDefaults = { readonly [field: string]: unknown };

// Structural equality for the JSON values a database holds: primitives, arrays
// and plain objects. Key order does not matter.
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null || typeof a != 'object' || typeof b != 'object') return false;
  if (Array.isArray(a) != Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length == other.length && a.every((value, i) => jsonEqual(value, other[i]));
  }
  const aKeys = Object.keys(a).filter(key => (a as any)[key] !== undefined);
  const bKeys = Object.keys(b).filter(key => (b as any)[key] !== undefined);
  return (
    aKeys.length == bKeys.length &&
    aKeys.every(
      key =>
        Object.prototype.hasOwnProperty.call(b, key) && jsonEqual((a as any)[key], (b as any)[key])
    )
  );
}

// A copy of `record` without the fields equal to their default.
export function omitDefaults<T extends object>(record: T, defaults: RecordDefaults): Partial<T> {
  const packed: any = {};
  for (const [field, value] of Object.entries(record)) {
    if (value === undefined) continue;
    if (Object.prototype.hasOwnProperty.call(defaults, field) && jsonEqual(value, defaults[field]))
      continue;
    packed[field] = value;
  }
  return packed;
}

// A copy of `record` with every absent field set to its default. Defaults are
// cloned, so no two records share an array or object.
export function fillDefaults<T>(record: Partial<T>, defaults: RecordDefaults): T {
  const full: any = { ...record };
  for (const [field, value] of Object.entries(defaults))
    if (full[field] === undefined) full[field] = cloneJson(value);
  return full;
}

function cloneJson<V>(value: V): V {
  return value != null && typeof value == 'object' ? JSON.parse(JSON.stringify(value)) : value;
}
