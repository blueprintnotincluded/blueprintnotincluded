// In-process cache for /api/blueprintfacets.
//
// The facet aggregation reads every published blueprint whatever the filter
// (about 4,700 documents; 160–220 ms alone when this was written, past a
// second when several ran at once — since then it reads the slim rows of
// facet-rows-service and a miss is a small fraction of that), and the
// Discover page asks for it alongside every filter change. The
// edge does not absorb this: the CDN-Cache-Control the controller sets is not
// honoured while the Cloudflare zone has no cache rule for JSON, and a
// signed-in visitor's call carries a bearer token and is answered no-store
// anyway. A burst of visitors clicking through category tabs on 2026-12-21
// ran the same handful of aggregations dozens of times in a few minutes.
//
// So answers that are the same for every viewer are kept here for a minute
// (the staleness the list's own edge policy already accepts), and concurrent
// misses for the same key share one aggregation. Errors are never kept.
import { ParsedBlueprintFilters } from './blueprint-filter-service';

export const FACETS_CACHE_TTL_MS = 60_000;
export const FACETS_CACHE_MAX_ENTRIES = 500;
export const FACETS_CACHE_STATS_INTERVAL_MS = 5 * 60_000;

export type FacetsCacheOutcome = 'hit' | 'miss' | 'coalesced';

export interface FacetsCacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  size: number;
}

interface Entry<V> {
  value: V;
  expiresAt: number;
}

export class TtlCache<V> {
  // Map keeps insertion order, and an entry is only ever inserted (never
  // refreshed in place), so the first key is always the oldest.
  private readonly entries = new Map<string, Entry<V>>();
  private readonly inflight = new Map<string, Promise<V>>();
  private hits = 0;
  private misses = 0;
  private coalesced = 0;

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly now: () => number = Date.now
  ) {}

  async get(
    key: string,
    compute: () => Promise<V>
  ): Promise<{ value: V; outcome: FacetsCacheOutcome }> {
    const entry = this.entries.get(key);
    if (entry != null) {
      if (entry.expiresAt > this.now()) {
        this.hits++;
        return { value: entry.value, outcome: 'hit' };
      }
      this.entries.delete(key);
    }

    const pending = this.inflight.get(key);
    if (pending != null) {
      this.coalesced++;
      return { value: await pending, outcome: 'coalesced' };
    }

    this.misses++;
    // compute runs a tick later, after the promise is registered: a compute
    // that throws synchronously would otherwise run the cleanup first and
    // leave its rejected promise in inflight for every later caller.
    const promise = Promise.resolve()
      .then(compute)
      .then(value => {
        this.store(key, value);
        return value;
      })
      .finally(() => {
        // Only the request that registered it removes it; clear() may have
        // dropped it, and a newer miss may have taken the key since.
        if (this.inflight.get(key) === promise) this.inflight.delete(key);
      });
    this.inflight.set(key, promise);
    return { value: await promise, outcome: 'miss' };
  }

  private store(key: string, value: V) {
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
  }

  get size(): number {
    return this.entries.size;
  }

  // Counters since the last call; size is the current entry count.
  takeStats(): FacetsCacheStats {
    const stats = {
      hits: this.hits,
      misses: this.misses,
      coalesced: this.coalesced,
      size: this.size,
    };
    this.hits = 0;
    this.misses = 0;
    this.coalesced = 0;
    return stats;
  }

  clear() {
    this.entries.clear();
    this.inflight.clear();
    this.hits = 0;
    this.misses = 0;
    this.coalesced = 0;
  }
}

// The cache key for a facets request, or null when the answer may depend on
// who is asking and must not be cached:
// - filterUserId changes the draft-visibility clause (an owner or an admin
//   sees drafts in a user's list);
// - ratedBy / savedBy resolve to the viewer's own ratings and bookmarks;
// - filterName goes through the search service, whose matching depends on the
//   request's Accept-Language and spends the caller's translation quota.
// Everything else that reaches the aggregation is a dimension filter, modded
// or forkedFrom. sort, skip, olderthan, collapse and lang never do, so they
// stay out of the key. Array filters are $in / $nin, so their order and
// repeats don't matter and are normalised away.
export function facetsCacheKey(parsed: ParsedBlueprintFilters): string | null {
  if (
    parsed.filterUserId != null ||
    parsed.filterRatedBy != null ||
    parsed.filterSavedBy != null ||
    parsed.filterName != null
  ) {
    return null;
  }
  const set = (values: string[] | null) => (values == null ? null : [...new Set(values)].sort());
  return JSON.stringify([
    parsed.filterCategory,
    parsed.filterSubcategory,
    set(parsed.filterRooms),
    set(parsed.filterDlcs),
    set(parsed.filterExcludeDlcs),
    parsed.filterModded,
    parsed.filterForkedFrom,
  ]);
}

export function formatFacetsCacheLine(stats: FacetsCacheStats): string {
  return (
    `facets-cache: hits=${stats.hits} misses=${stats.misses}` +
    ` coalesced=${stats.coalesced} size=${stats.size}`
  );
}

// One cache per API process. The response type lives in lib; the cache only
// stores what the controller hands it.
export const facetsCache = new TtlCache<unknown>(FACETS_CACHE_TTL_MS, FACETS_CACHE_MAX_ENTRIES);

/**
 * Log the cache's hit rate every `intervalMs`: one line per window, counters
 * reset each time. Unref'd so it never keeps the process alive; no-op under
 * NODE_ENV=test.
 */
export function startFacetsCacheStats(
  intervalMs = FACETS_CACHE_STATS_INTERVAL_MS
): NodeJS.Timeout | null {
  if (process.env.NODE_ENV === 'test') return null;
  const timer = setInterval(
    () => console.log(formatFacetsCacheLine(facetsCache.takeStats())),
    intervalMs
  );
  timer.unref();
  return timer;
}
