import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { TestSetup } from '../setup/testSetup';
import { facetRows } from '../../app/api/services/facet-rows-service';
import { ParsedBlueprintFilters } from '../../app/api/services/blueprint-filter-service';
import {
  TtlCache,
  facetsCache,
  facetsCacheKey,
  formatFacetsCacheLine,
} from '../../app/api/services/facets-cache';

const parsed = (overrides: Partial<ParsedBlueprintFilters> = {}): ParsedBlueprintFilters => ({
  filterUserId: null,
  filterName: null,
  filterCategory: null,
  filterSubcategory: null,
  filterModded: null,
  filterRooms: null,
  filterDlcs: null,
  filterExcludeDlcs: null,
  filterForkedFrom: null,
  filterRatedBy: null,
  filterSavedBy: null,
  sort: 'recent',
  skip: 0,
  dateFilter: new Date(),
  collapse: true,
  ...overrides,
});

// A promise and the function that settles it, so a test decides when a
// computation finishes.
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('facets cache', function () {
  describe('TtlCache', function () {
    let clock: number;
    let cache: TtlCache<number>;

    beforeEach(function () {
      clock = 1_000;
      cache = new TtlCache<number>(60_000, 3, () => clock);
    });

    it('serves a second request from the cache without computing again', async function () {
      const compute = sinon.stub().resolves(7);
      expect(await cache.get('k', compute)).to.deep.equal({ value: 7, outcome: 'miss' });
      expect(await cache.get('k', compute)).to.deep.equal({ value: 7, outcome: 'hit' });
      expect(compute.callCount).to.equal(1);
    });

    it('computes again once the entry is older than the TTL', async function () {
      const compute = sinon.stub();
      compute.onFirstCall().resolves(1);
      compute.onSecondCall().resolves(2);

      await cache.get('k', compute);
      clock += 59_999;
      expect((await cache.get('k', compute)).outcome).to.equal('hit');
      clock += 1;
      expect(await cache.get('k', compute)).to.deep.equal({ value: 2, outcome: 'miss' });
      expect(compute.callCount).to.equal(2);
    });

    it('runs one computation for concurrent misses on the same key', async function () {
      const pending = deferred<number>();
      const compute = sinon.stub().returns(pending.promise);

      const all = Promise.all([
        cache.get('k', compute),
        cache.get('k', compute),
        cache.get('k', compute),
      ]);
      pending.resolve(5);
      const results = await all;

      expect(compute.callCount).to.equal(1);
      expect(results.map(r => r.value)).to.deep.equal([5, 5, 5]);
      expect(results.map(r => r.outcome)).to.deep.equal(['miss', 'coalesced', 'coalesced']);
      expect(cache.takeStats()).to.deep.equal({ hits: 0, misses: 1, coalesced: 2, size: 1 });
    });

    it('does not keep an error, and every waiter sees it', async function () {
      const pending = deferred<number>();
      const failing = sinon.stub().returns(pending.promise);

      const first = cache.get('k', failing);
      const second = cache.get('k', failing);
      pending.reject(new Error('mongo down'));
      for (const p of [first, second]) {
        try {
          await p;
          expect.fail('expected a rejection');
        } catch (err: any) {
          expect(err.message).to.equal('mongo down');
        }
      }
      expect(cache.size).to.equal(0);

      expect(await cache.get('k', async () => 3)).to.deep.equal({ value: 3, outcome: 'miss' });
    });

    it('lets a later request retry after a compute that throws synchronously', async function () {
      const throwing = () => {
        throw new Error('sync');
      };
      try {
        await cache.get('k', throwing as any);
        expect.fail('expected a rejection');
      } catch (err: any) {
        expect(err.message).to.equal('sync');
      }
      expect(await cache.get('k', async () => 4)).to.deep.equal({ value: 4, outcome: 'miss' });
    });

    it('evicts the oldest entry once the size cap is reached', async function () {
      await cache.get('a', async () => 1);
      await cache.get('b', async () => 2);
      await cache.get('c', async () => 3);
      await cache.get('d', async () => 4);

      expect(cache.size).to.equal(3);
      const recompute = sinon.stub().resolves(10);
      expect((await cache.get('a', recompute)).outcome).to.equal('miss');
      // 'a' coming back pushed out 'b', the oldest left.
      expect((await cache.get('c', recompute)).outcome).to.equal('hit');
      expect((await cache.get('d', recompute)).outcome).to.equal('hit');
      expect((await cache.get('b', recompute)).outcome).to.equal('miss');
    });

    it('reports counters per window and resets them', async function () {
      await cache.get('k', async () => 1);
      await cache.get('k', async () => 1);
      const stats = cache.takeStats();
      expect(stats).to.deep.equal({ hits: 1, misses: 1, coalesced: 0, size: 1 });
      expect(formatFacetsCacheLine(stats)).to.equal(
        'facets-cache: hits=1 misses=1 coalesced=0 size=1'
      );
      expect(cache.takeStats()).to.deep.equal({ hits: 0, misses: 0, coalesced: 0, size: 1 });
    });
  });

  describe('facetsCacheKey', function () {
    it('ignores sort, skip, olderthan and collapse', function () {
      const base = facetsCacheKey(parsed({ filterCategory: 'power' }));
      expect(base).to.be.a('string');
      expect(
        facetsCacheKey(
          parsed({
            filterCategory: 'power',
            sort: 'popular',
            skip: 40,
            dateFilter: new Date(0),
            collapse: false,
          })
        )
      ).to.equal(base);
    });

    it('ignores the order and repeats of array filters', function () {
      expect(
        facetsCacheKey(parsed({ filterRooms: ['b', 'a', 'a'], filterDlcs: ['y', 'x'] }))
      ).to.equal(facetsCacheKey(parsed({ filterRooms: ['a', 'b'], filterDlcs: ['x', 'y'] })));
    });

    it('tells every dimension, modded and forkedFrom apart', function () {
      const keys = [
        parsed(),
        parsed({ filterCategory: 'power' }),
        parsed({ filterSubcategory: 'power' }),
        parsed({ filterRooms: ['power'] }),
        parsed({ filterDlcs: ['power'] }),
        parsed({ filterExcludeDlcs: ['power'] }),
        parsed({ filterModded: true }),
        parsed({ filterModded: false }),
        parsed({ filterForkedFrom: 'power' }),
      ].map(facetsCacheKey);
      expect(new Set(keys).size).to.equal(keys.length);
    });

    it('declines requests whose answer depends on the viewer or the search layer', function () {
      expect(facetsCacheKey(parsed({ filterUserId: 'u' }))).to.equal(null);
      expect(facetsCacheKey(parsed({ filterRatedBy: 'u' }))).to.equal(null);
      expect(facetsCacheKey(parsed({ filterSavedBy: 'u' }))).to.equal(null);
      expect(facetsCacheKey(parsed({ filterName: 'pump' }))).to.equal(null);
    });
  });

  describe('GET /api/blueprintfacets', function () {
    let authToken: string;
    let userId: string;
    let aggregate: sinon.SinonSpy;

    beforeEach(async function () {
      this.timeout(15000);
      const testData = await TestSetup.beforeEach();
      authToken = testData.users.user1.generateJwt();
      userId = testData.users.user1._id.toString();
      facetsCache.clear();
      // The aggregation runs on the slim rows (facet-rows-service).
      aggregate = sinon.spy(facetRows(), 'aggregate');
    });

    afterEach(async function () {
      this.timeout(5000);
      sinon.restore();
      facetsCache.clear();
      await TestSetup.afterEach();
    });

    const facets = (query: Record<string, unknown> = {}) =>
      TestSetup.request().get('/api/blueprintfacets').query(query);
    const facetsSecure = (query: Record<string, unknown>) =>
      TestSetup.request()
        .get('/api/blueprintfacetsSecure')
        .set('Authorization', `Bearer ${authToken}`)
        .query(query);

    it('answers a repeat from the cache without running the aggregation', async function () {
      const first = await facets({ category: 'power' });
      const second = await facets({ category: 'power' });

      expect(first.status).to.equal(200);
      expect(second.status).to.equal(200);
      expect(second.body).to.deep.equal(first.body);
      expect(aggregate.callCount).to.equal(1);
    });

    it('shares one entry across sort and skip', async function () {
      expect((await facets({ sort: 'recent' })).status).to.equal(200);
      expect((await facets({ sort: 'popular', skip: 20 })).status).to.equal(200);
      expect(aggregate.callCount).to.equal(1);
    });

    it('serves a signed-in visitor from the same entry, with their usual headers', async function () {
      await facets();
      const secure = await facetsSecure({});

      expect(secure.status).to.equal(200);
      expect(secure.headers['cache-control']).to.equal('no-store');
      expect(aggregate.callCount).to.equal(1);
    });

    it('runs one aggregation for concurrent identical requests', async function () {
      const responses = await Promise.all([
        facets({ dlc: 'EXPANSION1_ID' }),
        facets({ dlc: 'EXPANSION1_ID' }),
        facets({ dlc: 'EXPANSION1_ID' }),
      ]);
      expect(responses.map(r => r.status)).to.deep.equal([200, 200, 200]);
      expect(aggregate.callCount).to.equal(1);
    });

    it('bypasses the cache for a user list, ratedBy, savedBy and a search', async function () {
      for (const query of [
        { filterUserId: userId },
        { ratedBy: userId },
        { savedBy: userId },
        { filterName: 'pump' },
      ]) {
        aggregate.resetHistory();
        const a = await facetsSecure(query);
        const b = await facetsSecure(query);
        expect(a.status, JSON.stringify(query)).to.equal(200);
        expect(b.status, JSON.stringify(query)).to.equal(200);
        expect(aggregate.callCount, JSON.stringify(query)).to.equal(2);
      }
      expect(facetsCache.size).to.equal(0);
    });

    it('does not keep a failed aggregation', async function () {
      aggregate.restore();
      const stub = sinon.stub(facetRows(), 'aggregate');
      stub.onFirstCall().throws(new Error('boom'));
      stub.callThrough();

      expect((await facets()).status).to.equal(500);
      expect(facetsCache.size).to.equal(0);
      expect((await facets()).status).to.equal(200);
      expect(stub.callCount).to.equal(2);
    });
  });
});
