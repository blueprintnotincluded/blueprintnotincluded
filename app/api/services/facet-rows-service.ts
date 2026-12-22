// The `blueprintfacetrows` collection: one small row per live (not deleted)
// blueprint, holding only what /api/blueprintfacets filters and counts on.
//
// Why it exists. The facet aggregation reads every published blueprint
// whatever the filter, and a blueprint document averages about 85 KB (`data`,
// `thumbnail` and `rawSource` live on it). Production's mongod runs with a
// 0.75 GB WiredTiger cache on a 4 GB box, which the collection does not fit
// in, so each run decompressed roughly 400 MB of pages to read four small
// fields: 160–220 ms of CPU alone, past a second when several ran at once
// (the 2026-12-21 slow-query alert). The same pipeline over these rows, about
// 160 bytes each, reads under 1 MB. Measured on a 4,731-published corpus with
// the cache held below the collection size: 85–90 ms on `blueprints`, 13–17 ms
// here.
//
// How it stays in step. The rows are derived and disposable, like
// `blueprintsearch`:
// - Schema hooks on the Blueprint model (installFacetRowHooks) re-derive the
//   rows a write may have changed: every save and insertMany, every delete,
//   and every update that names one of FACET_ROW_SOURCE_FIELDS. A write path
//   does not call anything itself, so a new one cannot forget to.
// - reconcileFacetRows compares the whole collection against `blueprints` and
//   writes the differences. The server runs it at boot and hourly, and
//   `npm run derive-facets` runs it by hand. It is what catches the writes no
//   hook sees: Model.bulkWrite, the raw driver, a migration, a sync that
//   failed. Its log line counts the differences it found. A write that lands
//   between its two reads can show up there once; a count that keeps coming
//   back above zero, away from a boot, is a write path the hooks miss.
// Neither takes a lock. Two syncs of one blueprint, in this process or in two,
// can write in the opposite order to their reads, so every write is followed
// by a second read of the blueprint and repeated until the row is what that
// read returned: whichever write lands last has checked itself against the
// blueprint afterwards.
// A process serves facets from the rows only after its own first reconcile
// succeeded (facetRowsReady); until then, and whenever the rows cannot answer
// the request, the controller runs the same pipeline on `blueprints`.
import mongoose, { Schema } from 'mongoose';

export const FACET_ROWS_COLLECTION = 'blueprintfacetrows';
const BLUEPRINTS_COLLECTION = 'blueprints';

export const FACET_ROWS_RECONCILE_INTERVAL_MS = 60 * 60_000;
const RECONCILE_RETRY_MS = 60_000;
const WRITE_CHUNK = 1000;
const SYNC_ATTEMPTS = 4;

// A row is this projection of its blueprint, nothing renamed, so the filters
// blueprint-filter-service builds for `blueprints` read the same on a row.
// `name` is deliberately absent: see facetRowsCanAnswer.
const ROW_PROJECTION = {
  owner: 1,
  isPublished: 1,
  modded: 1,
  'forkedFrom.blueprintId': 1,
  category: 1,
  subcategory: 1,
  rooms: 1,
  requiredDlcs: 1,
} as const;

// An update that names none of these (a view counter, a rating aggregate, a
// thumbnail) cannot change a row. deletedAt decides whether the row exists.
export const FACET_ROW_SOURCE_FIELDS = [
  'deletedAt',
  'owner',
  'isPublished',
  'modded',
  'forkedFrom',
  'category',
  'subcategory',
  'rooms',
  'requiredDlcs',
] as const;

type Id = mongoose.Types.ObjectId;
type Row = { _id: Id } & Record<string, unknown>;

const blueprints = () => mongoose.connection.collection(BLUEPRINTS_COLLECTION);
export const facetRows = () => mongoose.connection.collection(FACET_ROWS_COLLECTION);

let ready = false;
let reconcileInFlight: Promise<FacetRowsReconcileResult> | null = null;

// Off switch without a deploy: BLUEPRINT_FACET_ROWS_ENABLED=false and a
// restart sends every facets request back to the aggregation on `blueprints`.
// The rows are still maintained, so switching back on needs nothing else.
export function facetRowsReady(): boolean {
  return ready && process.env.BLUEPRINT_FACET_ROWS_ENABLED !== 'false';
}

// The legacy name search (SEARCH_V2_ENABLED=false, or the search layer
// failed) is a regex on `name`, which a row does not carry. Every other
// filter the facets endpoint builds reads a field in ROW_PROJECTION or _id.
export function facetRowsCanAnswer(request: { legacyNameSearch: boolean }): boolean {
  return facetRowsReady() && !request.legacyNameSearch;
}

// Before the connection is up Mongoose buffers a collection call and returns
// a promise of the cursor instead of the cursor, so the cursor is awaited
// before it is read. (Unawaited, `.toArray()` throws and the buffered call's
// own timeout is a rejection nobody handles.)
async function readAll(cursor: unknown): Promise<Row[]> {
  return (await (cursor as Promise<{ toArray(): Promise<unknown[]> }>)).toArray() as Promise<Row[]>;
}

const readLive = (ids: Id[]) =>
  readAll(
    blueprints().find({ _id: { $in: ids }, deletedAt: null }, { projection: ROW_PROJECTION })
  );

/** Re-derive the rows for these blueprints from what `blueprints` holds now. */
export async function syncFacetRows(ids: Id[]): Promise<void> {
  const unique = [...new Map(ids.map(id => [String(id), id])).values()];
  for (let i = 0; i < unique.length; i += WRITE_CHUNK) {
    await syncChunk(unique.slice(i, i + WRITE_CHUNK));
  }
}

async function syncChunk(ids: Id[]): Promise<void> {
  let pending = ids;
  let live = await readLive(pending);
  for (let attempt = 1; pending.length > 0; attempt++) {
    const written = new Map(live.map(row => [String(row._id), row]));
    await facetRows().bulkWrite(
      [
        ...live.map(row => ({
          replaceOne: { filter: { _id: row._id }, replacement: row, upsert: true },
        })),
        ...pending
          .filter(id => !written.has(String(id)))
          .map(id => ({ deleteOne: { filter: { _id: id } } })),
      ],
      { ordered: false }
    );
    // Another sync may have read this blueprint after us and written before
    // us. Read again: only the ids whose blueprint no longer says what was
    // just written go round again.
    live = await readLive(pending);
    const now = new Map(live.map(row => [String(row._id), row]));
    pending = pending.filter(id => {
      const before = written.get(String(id));
      const after = now.get(String(id));
      return before == null || after == null ? before !== after : !sameRow(before, after);
    });
    live = live.filter(row => pending.some(id => String(id) === String(row._id)));
    if (pending.length > 0 && attempt >= SYNC_ATTEMPTS) {
      throw new Error(`facet rows still changing after ${attempt} attempts: ${pending.join(', ')}`);
    }
  }
}

// What the hooks call: a row that failed to sync must not fail the write it
// follows. The next reconcile repairs it and counts it.
async function syncAfterWrite(ids: Id[]): Promise<void> {
  try {
    await syncFacetRows(ids);
  } catch (err) {
    console.error('facet-rows: sync failed, left to the next reconcile:', err);
  }
}

export interface FacetRowsReconcileResult {
  rows: number;
  upserted: number;
  removed: number;
  ms: number;
}

/**
 * Make the rows equal to the projection of every live blueprint, writing only
 * the differences. `dryRun` reports what it would write and changes nothing.
 * Calls that overlap share one run.
 */
export function reconcileFacetRows(
  options: { dryRun?: boolean } = {}
): Promise<FacetRowsReconcileResult> {
  if (options.dryRun) return reconcile(true);
  if (reconcileInFlight == null) {
    reconcileInFlight = reconcile(false).finally(() => {
      reconcileInFlight = null;
    });
  }
  return reconcileInFlight;
}

async function reconcile(dryRun: boolean): Promise<FacetRowsReconcileResult> {
  const started = Date.now();
  const upserts: Row[] = [];
  const removals: Id[] = [];
  const [want, have] = await Promise.all([
    readAll(blueprints().find({ deletedAt: null }, { projection: ROW_PROJECTION })),
    readAll(facetRows().find({})),
  ]);

  const existing = new Map(have.map(row => [String(row._id), row]));
  for (const row of want) {
    const key = String(row._id);
    const current = existing.get(key);
    existing.delete(key);
    if (current == null || !sameRow(current, row)) upserts.push(row);
  }
  for (const row of existing.values()) removals.push(row._id);

  if (!dryRun) {
    // The differences go through the same read-write-check as a hook's sync,
    // not straight from the snapshot above: by now a hook, here or in the
    // server while a batch task runs this, may have written a newer row.
    await syncFacetRows([...upserts.map(row => row._id), ...removals]);
    ready = true;
  }
  return {
    rows: want.length,
    upserted: upserts.length,
    removed: removals.length,
    ms: Date.now() - started,
  };
}

// Both sides come out of the same projection, so field order is the stored
// document's on each and equal rows serialize to equal bytes.
function sameRow(a: Row, b: Row): boolean {
  return Buffer.from(mongoose.mongo.BSON.serialize(a)).equals(mongoose.mongo.BSON.serialize(b));
}

export function formatFacetRowsLine(result: FacetRowsReconcileResult): string {
  return (
    `facet-rows: rows=${result.rows} upserted=${result.upserted}` +
    ` removed=${result.removed} ms=${result.ms}`
  );
}

/**
 * Reconcile now and every `intervalMs`, one log line per run. Until the first
 * run succeeds the process answers facets from `blueprints`, so a failed run
 * is retried after a minute instead of an hour. Unref'd; no-op under
 * NODE_ENV=test, where the suite reconciles in its own setup.
 */
export function startFacetRowsReconcile(
  intervalMs = FACET_ROWS_RECONCILE_INTERVAL_MS
): NodeJS.Timeout | null {
  if (process.env.NODE_ENV === 'test') return null;
  const run = () => {
    reconcileFacetRows()
      .then(result => console.log(formatFacetRowsLine(result)))
      .catch(err => {
        console.error('facet-rows: reconcile failed:', err);
        if (!ready) setTimeout(run, RECONCILE_RETRY_MS).unref();
      });
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return timer;
}

/** True when an update document (or pipeline) may change a facet row. */
export function touchesFacetRowFields(update: unknown): boolean {
  if (update == null) return false;
  // An aggregation-pipeline update can compute any field from any other.
  if (Array.isArray(update)) return true;
  const names: string[] = [];
  for (const [key, value] of Object.entries(update as Record<string, unknown>)) {
    if (!key.startsWith('$')) names.push(key);
    else if (value != null && typeof value === 'object') names.push(...Object.keys(value));
  }
  return names.some(name =>
    FACET_ROW_SOURCE_FIELDS.some(field => name === field || name.startsWith(field + '.'))
  );
}

const UPDATE_OPS = ['updateOne', 'updateMany', 'findOneAndUpdate'] as const;
const REPLACE_OPS = ['replaceOne', 'findOneAndReplace'] as const;
const DELETE_OPS = ['deleteOne', 'deleteMany', 'findOneAndDelete'] as const;

// The blueprints a query-level write is about to match. Resolved before the
// write because the write can change what its own filter matches (the publish
// toggle filters on the state it is leaving).
async function matchedIds(query: mongoose.Query<unknown, unknown>): Promise<Id[]> {
  try {
    const filter = query.getFilter();
    const docs = await query.model.find(filter).select('_id').lean();
    const ids = docs.map(doc => doc._id as Id);
    // A write aimed at one id is synced whether or not it matches yet: a
    // concurrent write can make a state-guarded filter (the publish toggle's
    // `isPublished: { $ne: target }`) match between this read and the update.
    const target = filter._id;
    if (
      (typeof target === 'string' || target instanceof mongoose.Types.ObjectId) &&
      mongoose.Types.ObjectId.isValid(target)
    ) {
      ids.push(new mongoose.Types.ObjectId(target));
    }
    return ids;
  } catch (err) {
    console.error('facet-rows: could not resolve a write, left to the next reconcile:', err);
    return [];
  }
}

const PENDING = Symbol('facetRowIds');
type Pending = { [PENDING]?: Id[] };

/**
 * Keep the rows in step with every write made through the Blueprint model.
 * Not seen from here, and left to reconcileFacetRows: Model.bulkWrite (the
 * view/download counters, which touch no row field), the raw driver
 * (`Model.collection`, migrations) and an upsert that inserts.
 */
export function installFacetRowHooks(schema: Schema): void {
  schema.post('save', async function (doc: { _id: Id }) {
    await syncAfterWrite([doc._id]);
  });
  schema.post('insertMany', async function (docs: { _id: Id }[]) {
    await syncAfterWrite(docs.map(doc => doc._id));
  });
  schema.post('deleteOne', { document: true, query: false }, async function (doc: { _id: Id }) {
    await syncAfterWrite([doc._id]);
  });

  const queryOptions = { query: true, document: false } as const;
  schema.pre(
    [...UPDATE_OPS],
    queryOptions,
    async function (this: mongoose.Query<unknown, unknown>) {
      if (touchesFacetRowFields(this.getUpdate()))
        (this as Pending)[PENDING] = await matchedIds(this);
    }
  );
  schema.pre(
    [...REPLACE_OPS, ...DELETE_OPS],
    queryOptions,
    async function (this: mongoose.Query<unknown, unknown>) {
      (this as Pending)[PENDING] = await matchedIds(this);
    }
  );
  schema.post(
    [...UPDATE_OPS, ...REPLACE_OPS, ...DELETE_OPS],
    queryOptions,
    async function (this: mongoose.Query<unknown, unknown>) {
      const ids = (this as Pending)[PENDING];
      if (ids != null && ids.length > 0) await syncAfterWrite(ids);
    }
  );
}

// Test seam: a suite that asserts the fallback path needs a process that has
// not reconciled yet.
export function resetFacetRowsReadyForTests(): void {
  ready = false;
}
