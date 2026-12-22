import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import { Types } from 'mongoose';
import sinon from 'sinon';

import { TestSetup, TestDbHelper } from '../setup/testSetup';
import { BlueprintModel } from '../../app/api/models/blueprint';
import { AccountErasureService } from '../../app/api/services/account-erasure-service';
import { drainBackgroundTasks } from '../../app/api/services/background-tasks';
import { facetsCache } from '../../app/api/services/facets-cache';
import {
  facetRows,
  formatFacetRowsLine,
  reconcileFacetRows,
  resetFacetRowsReadyForTests,
  syncFacetRows,
  touchesFacetRowFields,
} from '../../app/api/services/facet-rows-service';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const blueprintData = (prefabIds: string[]) => ({
  blueprintItems: prefabIds.map((id, i) => ({
    id,
    temperature: 293.15,
    position: { x: i, y: 0 },
    elements: [],
  })),
});

describe('Facet rows (blueprintfacetrows)', function () {
  let testData: any;
  let authToken: string;
  let user2Token: string;

  const upload = (body: Record<string, unknown>, token = authToken) =>
    TestSetup.request()
      .post('/api/uploadblueprint')
      .set('Authorization', `Bearer ${token}`)
      .send({ thumbnail: TINY_PNG, publish: true, blueprint: blueprintData(['Tile']), ...body });

  const post = (path: string, token = authToken, body: Record<string, unknown> = {}) =>
    TestSetup.request().post(path).set('Authorization', `Bearer ${token}`).send(body);

  const facets = (query: Record<string, unknown> = {}) => {
    facetsCache.clear();
    return TestSetup.request().get('/api/blueprintfacets').query(query);
  };

  // The rows are exactly what a rebuild from `blueprints` would write.
  const expectInStep = async (after: string) => {
    await drainBackgroundTasks();
    const drift = await reconcileFacetRows({ dryRun: true });
    expect({ upserted: drift.upserted, removed: drift.removed }, after).to.deep.equal({
      upserted: 0,
      removed: 0,
    });
    return drift;
  };

  const row = (id: string | Types.ObjectId) =>
    facetRows().findOne({ _id: new Types.ObjectId(String(id)) });

  beforeEach(async function () {
    this.timeout(15000);
    testData = await TestSetup.beforeEach();
    authToken = testData.users.user1.generateJwt();
    user2Token = testData.users.user2.generateJwt();
  });

  afterEach(async function () {
    this.timeout(5000);
    await TestSetup.afterEach();
  });

  describe('every write path keeps its row in step', function () {
    it('upload, as published and as a draft', async function () {
      const published = await upload({ name: 'Rows Published', category: 'power' });
      const draft = await upload({ name: 'Rows Draft', category: 'food', publish: false });
      expect(published.status).to.equal(200);
      expect(draft.status).to.equal(200);

      expect(await row(published.body.id)).to.include({ category: 'power', isPublished: true });
      expect(await row(draft.body.id)).to.include({ category: 'food', isPublished: false });
      await expectInStep('upload');
    });

    it('a row holds the facet fields and nothing of the blueprint body', async function () {
      const id = (await upload({ name: 'Rows Shape', category: 'power' })).body.id;
      const stored = (await row(id))!;
      expect(Object.keys(stored).sort()).to.deep.equal(
        [
          '_id',
          'category',
          'isPublished',
          'modded',
          'owner',
          'requiredDlcs',
          'rooms',
          'subcategory',
        ].filter(key => key in stored)
      );
      expect(stored).to.not.have.any.keys('data', 'thumbnail', 'rawSource', 'name', 'deletedAt');
      expect(String(stored.owner)).to.equal(String(testData.users.user1._id));
    });

    it('overwriting an upload with a new category', async function () {
      await upload({ name: 'Rows Overwrite', category: 'power' });
      const again = await upload({ name: 'Rows Overwrite', category: 'food', overwrite: true });
      expect(again.status).to.equal(200);
      expect(await row(again.body.id)).to.include({ category: 'food' });
      await expectInStep('overwrite');
    });

    it('unpublish and publish', async function () {
      const id = (await upload({ name: 'Rows Toggle' })).body.id;

      expect((await post(`/api/blueprints/${id}/unpublish`)).status).to.equal(200);
      expect(await row(id)).to.include({ isPublished: false });
      await expectInStep('unpublish');

      expect((await post(`/api/blueprints/${id}/publish`)).status).to.equal(200);
      expect(await row(id)).to.include({ isPublished: true });
      await expectInStep('publish');
    });

    it('delete removes the row', async function () {
      const id = (await upload({ name: 'Rows Delete' })).body.id;
      expect(await row(id)).to.not.equal(null);

      expect((await post('/api/deleteblueprint', authToken, { blueprintId: id })).status).to.equal(
        200
      );
      await drainBackgroundTasks();
      expect(await row(id)).to.equal(null);
      await expectInStep('delete');
    });

    it('fork adds a row that points at its source', async function () {
      const sourceId = String(testData.blueprints.popularBlueprint._id);
      const fork = await post(`/api/blueprints/${sourceId}/fork`, user2Token);
      expect(fork.status).to.be.oneOf([200, 201]);

      const forkRow = await facetRows().findOne({
        'forkedFrom.blueprintId': new Types.ObjectId(sourceId),
      });
      expect(forkRow, 'row for the fork').to.not.equal(null);
      expect(String(forkRow!.owner)).to.equal(String(testData.users.user2._id));
      await expectInStep('fork');
    });

    it('account deletion removes every row of the account', async function () {
      const owner = testData.users.user1._id;
      await upload({ name: 'Rows Leaving' });
      expect(await facetRows().countDocuments({ owner })).to.be.greaterThan(0);

      await AccountErasureService.deleteAccount(owner);
      await drainBackgroundTasks();

      expect(await facetRows().countDocuments({ owner })).to.equal(0);
      await expectInStep('account deletion');
    });

    it('the batch tasks: an updateOne or updateMany that sets a facet field', async function () {
      const id = (await upload({ name: 'Rows Derived', category: 'power' })).body.id;

      // derive-rooms / derive-metadata / derive-rocket-interiors
      await BlueprintModel.model.updateOne({ _id: id }, { $set: { rooms: ['kitchen'] } });
      expect((await row(id))!.rooms).to.deep.equal(['kitchen']);
      await BlueprintModel.model.updateOne(
        { _id: id },
        { $set: { category: 'rocketInterior', requiredDlcs: ['EXPANSION1_ID'], modded: true } }
      );
      expect(await row(id)).to.include({ category: 'rocketInterior', modded: true });
      await BlueprintModel.model.updateOne({ _id: id }, { $unset: { requiredDlcs: '' } });
      expect(await row(id)).to.not.have.property('requiredDlcs');

      await BlueprintModel.model.updateMany(
        { owner: testData.users.user1._id },
        { $set: { subcategory: 'generator' } }
      );
      await BlueprintModel.model.findOneAndUpdate({ _id: id }, { $set: { category: 'food' } });
      expect(await row(id)).to.include({ category: 'food', subcategory: 'generator' });
      await expectInStep('model updates');
    });

    it('insertMany and a hard delete', async function () {
      const ids = [new Types.ObjectId(), new Types.ObjectId()];
      await BlueprintModel.model.insertMany(
        ids.map((_id, i) => ({
          _id,
          owner: testData.users.user2._id,
          name: `Rows Inserted ${i}`,
          data: {},
          isPublished: true,
          category: 'water',
        }))
      );
      expect(await facetRows().countDocuments({ _id: { $in: ids } })).to.equal(2);

      await BlueprintModel.model.deleteOne({ _id: ids[0] });
      await BlueprintModel.model.deleteMany({ _id: ids[1] });
      expect(await facetRows().countDocuments({ _id: { $in: ids } })).to.equal(0);
      await expectInStep('insertMany and delete');
    });

    it('an update that names no facet field writes no row', async function () {
      const id = (await upload({ name: 'Rows Counter' })).body.id;
      // A row that differs from its blueprint survives only if nothing rewrites it.
      await facetRows().updateOne(
        { _id: new Types.ObjectId(String(id)) },
        { $set: { category: 'decor' } }
      );

      await BlueprintModel.model.updateOne({ _id: id }, { $inc: { viewCount: 1 } });
      await BlueprintModel.model.updateOne(
        { _id: id },
        { $set: { ratingAverage: 4, hotScore: 1 } }
      );

      expect(await row(id)).to.include({ category: 'decor' });
    });
  });

  describe('writes that race', function () {
    afterEach(function () {
      sinon.restore();
    });

    it('a write aimed at one id is synced even when its guard did not match beforehand', async function () {
      const id = (await upload({ name: 'Rows Guarded', category: 'power' })).body.id;
      await facetRows().updateOne(
        { _id: new Types.ObjectId(String(id)) },
        { $set: { category: 'decor' } }
      );

      // The publish toggle's shape. Already published, so nothing matches when
      // the hook looks; a concurrent unpublish could still make it match by
      // the time the update runs, so the row is re-derived regardless.
      const result = await BlueprintModel.model.updateOne(
        { _id: id, isPublished: { $ne: true } },
        { $set: { isPublished: true } }
      );
      expect(result.modifiedCount).to.equal(0);
      expect(await row(id)).to.include({ category: 'power' });
    });

    it('a sync whose blueprint changed between its read and its write goes round again', async function () {
      const id = new Types.ObjectId(
        (await upload({ name: 'Rows Raced', category: 'power' })).body.id
      );
      const rows = facetRows();
      const bulkWrite = rows.bulkWrite.bind(rows);
      const stub = sinon.stub(rows, 'bulkWrite');
      stub.callsFake(async (...args: any[]) => {
        // A newer write, whose own sync finished before this one writes.
        if (stub.callCount === 1) {
          await BlueprintModel.model.collection.updateOne(
            { _id: id },
            { $set: { category: 'food' } }
          );
        }
        return (bulkWrite as any)(...args);
      });

      await syncFacetRows([id]);

      expect(stub.callCount).to.equal(2);
      expect(await row(id)).to.include({ category: 'food' });
    });

    it('reads a cursor Mongoose handed back as a promise (calls buffered before connect)', async function () {
      const id = (await upload({ name: 'Rows Buffered', category: 'power' })).body.id;
      for (const collection of [BlueprintModel.model.collection, facetRows()]) {
        for (const method of ['find', 'aggregate'] as const) {
          const real = (collection as any)[method].bind(collection);
          sinon
            .stub(collection as any, method)
            .callsFake((...args: any[]) => Promise.resolve(real(...args)));
        }
      }

      const result = await reconcileFacetRows();
      expect(result).to.include({ upserted: 0, removed: 0 });
      await syncFacetRows([new Types.ObjectId(String(id))]);
      expect(await row(id)).to.include({ category: 'power' });

      const fromRows = await facets({ category: 'power' });
      expect(fromRows.status).to.equal(200);
      process.env.BLUEPRINT_FACET_ROWS_ENABLED = 'false';
      const fromBlueprints = await facets({ category: 'power' });
      delete process.env.BLUEPRINT_FACET_ROWS_ENABLED;
      expect(fromBlueprints.status).to.equal(200);
      expect(fromBlueprints.body).to.deep.equal(fromRows.body);
    });
  });

  describe('touchesFacetRowFields', function () {
    it('reads operators, bare fields, sub-paths and pipelines', function () {
      expect(touchesFacetRowFields({ $set: { category: 'power' } })).to.equal(true);
      expect(touchesFacetRowFields({ $unset: { requiredDlcs: '' } })).to.equal(true);
      expect(touchesFacetRowFields({ $set: { 'forkedFrom.blueprintId': 1 } })).to.equal(true);
      expect(touchesFacetRowFields({ deletedAt: new Date() })).to.equal(true);
      expect(touchesFacetRowFields([{ $set: { name: 'x' } }])).to.equal(true);

      expect(touchesFacetRowFields({ $inc: { viewCount: 1 } })).to.equal(false);
      expect(touchesFacetRowFields({ $set: { name: 'x', thumbnail: 'y' } })).to.equal(false);
      // A field that merely starts with a watched name is not that field.
      expect(touchesFacetRowFields({ $set: { roomsDerivedAt: 1, ownerNote: 2 } })).to.equal(false);
      expect(touchesFacetRowFields(null)).to.equal(false);
    });
  });

  describe('reconcileFacetRows', function () {
    it('repairs what the hooks cannot see and reports what it wrote', async function () {
      const id = new Types.ObjectId(
        (await upload({ name: 'Rows Raw', category: 'power' })).body.id
      );
      const before = await expectInStep('setup');

      // The raw driver, as a migration would use it: a changed field, a new
      // blueprint and a soft delete, none of them through the model.
      const rawId = new Types.ObjectId();
      await BlueprintModel.model.collection.updateOne({ _id: id }, { $set: { category: 'food' } });
      await BlueprintModel.model.collection.insertOne({
        _id: rawId,
        owner: testData.users.user2._id,
        name: 'Rows Raw Insert',
        deletedAt: null,
        isPublished: true,
        category: 'water',
      });
      await BlueprintModel.model.collection.updateOne(
        { _id: testData.blueprints.recentBlueprint._id },
        { $set: { deletedAt: new Date() } }
      );

      const dry = await reconcileFacetRows({ dryRun: true });
      expect({ upserted: dry.upserted, removed: dry.removed }).to.deep.equal({
        upserted: 2,
        removed: 1,
      });
      expect(await row(id), 'a dry run writes nothing').to.include({ category: 'power' });

      const result = await reconcileFacetRows();
      expect(result).to.include({ rows: before.rows, upserted: 2, removed: 1 });
      expect(formatFacetRowsLine(result)).to.match(
        /^facet-rows: rows=\d+ upserted=2 removed=1 ms=\d+$/
      );

      expect(await row(id)).to.include({ category: 'food' });
      expect(await row(rawId)).to.include({ category: 'water' });
      expect(await row(testData.blueprints.recentBlueprint._id)).to.equal(null);
      await expectInStep('reconcile');
    });

    it('builds every row from nothing', async function () {
      await facetRows().deleteMany({});
      const live = await BlueprintModel.model.countDocuments({ deletedAt: null });

      const result = await reconcileFacetRows();

      expect(result).to.include({ rows: live, upserted: live, removed: 0 });
      expect(await facetRows().countDocuments({})).to.equal(live);
    });
  });

  describe('which collection answers /api/blueprintfacets', function () {
    let id: Types.ObjectId;

    // Rows and blueprints made to disagree, so the answer names its source.
    beforeEach(async function () {
      this.timeout(15000);
      id = new Types.ObjectId((await upload({ name: 'Rows Source', category: 'power' })).body.id);
      await facetRows().updateOne({ _id: id }, { $set: { category: 'decor' } });
    });

    afterEach(function () {
      delete process.env.BLUEPRINT_FACET_ROWS_ENABLED;
      delete process.env.SEARCH_V2_ENABLED;
    });

    it('the rows, once this process has reconciled', async function () {
      const response = await facets();
      expect(response.status).to.equal(200);
      expect(response.body.category.decor).to.equal(1);
    });

    it('the rows for a search too, which filters them by id', async function () {
      const response = await facets({ filterName: 'Rows Source' });
      expect(response.status).to.equal(200);
      expect(response.body.category).to.deep.equal({ decor: 1 });
    });

    it('blueprints, until the first reconcile of the process', async function () {
      resetFacetRowsReadyForTests();
      const response = await facets();
      expect(response.status).to.equal(200);
      expect(response.body.category.decor ?? 0).to.equal(0);
      expect(response.body.category.power).to.be.greaterThan(0);
    });

    it('blueprints, when BLUEPRINT_FACET_ROWS_ENABLED=false', async function () {
      process.env.BLUEPRINT_FACET_ROWS_ENABLED = 'false';
      const response = await facets();
      expect(response.body.category.decor ?? 0).to.equal(0);
    });

    it('blueprints, for the legacy name search a row has no name for', async function () {
      process.env.SEARCH_V2_ENABLED = 'false';
      const response = await facets({ filterName: 'Rows Source' });
      expect(response.status).to.equal(200);
      expect(response.body.category).to.deep.equal({ power: 1 });
    });

    it('and both give the same answer when they agree', async function () {
      await reconcileFacetRows();
      await upload({ name: 'Rows Agree Draft', category: 'food', publish: false });
      await TestDbHelper.createTestBlueprint(testData.users.user2._id, {
        name: 'Rows Agree Rooms',
        category: 'food',
        rooms: ['kitchen', 'park'],
        requiredDlcs: ['EXPANSION1_ID', 'DLC2_ID'],
      } as any);
      await expectInStep('setup');

      const queries: Record<string, unknown>[] = [
        {},
        { category: 'power' },
        { category: 'food', dlc: 'EXPANSION1_ID' },
        { rooms: 'kitchen,park' },
        { excludeDlc: 'DLC2_ID', modded: 'false' },
        { filterUserId: String(testData.users.user2._id) },
        { forkedFrom: String(testData.blueprints.popularBlueprint._id) },
      ];
      for (const query of queries) {
        const fromRows = (await facets(query)).body;
        process.env.BLUEPRINT_FACET_ROWS_ENABLED = 'false';
        const fromBlueprints = (await facets(query)).body;
        delete process.env.BLUEPRINT_FACET_ROWS_ENABLED;
        expect(fromRows, JSON.stringify(query)).to.deep.equal(fromBlueprints);
        expect(fromRows.total, JSON.stringify(query)).to.be.a('number');
      }
    });
  });
});
