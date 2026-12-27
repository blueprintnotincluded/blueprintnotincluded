import { expect } from 'chai';
import * as path from 'path';
import * as sinon from 'sinon';
import {
  Candidate,
  cleanLegacyData,
  loadGameDatabase,
  parseLegacyLine,
  printableName,
  sameFile,
  planLegacyImport,
  readSiteState,
  prepareLegacyRecord,
  undoLegacyImport,
  writeLegacyBlueprint,
  LegacyRecord,
} from '../../app/api/batch/legacy-import';
import { buildLookups } from '../../app/api/batch/derive-blueprint-metadata';
import { LEGACY_ARCHIVE_USER, ensureLegacyArchiveUser } from '../../app/api/legacy-archive';
import { BlueprintModel } from '../../app/api/models/blueprint';
import { BlueprintBookmarkModel } from '../../app/api/models/blueprint-bookmark';
import { BlueprintSearchModel } from '../../app/api/models/blueprint-search';
import { BlueprintVersionModel } from '../../app/api/models/blueprint-version';
import { UserModel } from '../../app/api/models/user';
import { WorkOSService } from '../../app/api/services/workos-service';
import { clusterKeyOfData, upsertSearchRow } from '../../app/api/services/search-index-service';
import { TestSetup, TestDbHelper } from '../setup/testSetup';

const dbPath = path.resolve(__dirname, '../../assets/database/database-2024.json');

// Twelve buildings of four kinds: enough to pass the size rules.
function items(shift = 0) {
  const built: { id: string; position: { x: number; y: number } }[] = [];
  for (let x = 0; x < 6; x++) built.push({ id: 'Tile', position: { x: x + shift, y: 0 } });
  for (let x = 0; x < 4; x++) built.push({ id: 'Ladder', position: { x: x + shift, y: 1 } });
  built.push({ id: 'Electrolyzer', position: { x: shift, y: 3 } });
  built.push({ id: 'Generator', position: { x: 4 + shift, y: 3 } });
  return built;
}

function record(overrides: Partial<LegacyRecord> = {}): LegacyRecord {
  return {
    id: '5de265877c0edb5515e65313',
    owner: '5dbf166fe709ce08a0383d80',
    name: 'Oxygen room',
    createdAt: new Date('2020-01-01T00:00:00Z'),
    modifiedAt: new Date('2020-01-01T00:00:00Z'),
    deleted: false,
    data: { blueprintItems: items() },
    thumbnail: null,
    ...overrides,
  };
}

describe('legacy import', () => {
  let categoryLookup: ReturnType<typeof buildLookups>['categoryLookup'];
  let consoleLog: sinon.SinonStub;

  before(() => {
    loadGameDatabase(dbPath);
    categoryLookup = buildLookups(dbPath).categoryLookup;
  });

  beforeEach(() => {
    consoleLog = sinon.stub(console, 'log');
  });

  afterEach(() => {
    consoleLog.restore();
  });

  describe('parseLegacyLine', () => {
    it('reads the ids and dates mongoexport writes', () => {
      const parsed = parseLegacyLine(
        JSON.stringify({
          _id: { $oid: '5de265877c0edb5515e65313' },
          owner: { $oid: '5dbf166fe709ce08a0383d80' },
          name: 'Living Space',
          createdAt: { $date: '2019-11-30T12:50:15.219Z' },
          modifiedAt: { $date: { $numberLong: '1575119074315' } },
          deleted: true,
          thumbnail: 'data:image/png;base64,AAAA',
          data: { blueprintItems: [] },
        })
      );
      expect(parsed.id).to.equal('5de265877c0edb5515e65313');
      expect(parsed.owner).to.equal('5dbf166fe709ce08a0383d80');
      expect(parsed.createdAt?.toISOString()).to.equal('2019-11-30T12:50:15.219Z');
      expect(parsed.modifiedAt?.getTime()).to.equal(1575119074315);
      expect(parsed.deleted).to.equal(true);
      expect(parsed.thumbnail).to.equal('data:image/png;base64,AAAA');
    });

    it('reads a document from before the deleted flag as not deleted', () => {
      expect(parseLegacyLine('{"_id":{"$oid":"5de265877c0edb5515e65313"}}').deleted).to.equal(
        false
      );
    });
  });

  describe('cleanLegacyData', () => {
    it('turns Info annotations into world notes and leaves the input alone', () => {
      const data = {
        distinctElements: ['Water'],
        blueprintItems: [
          { id: 'Tile', position: { x: 0, y: 0 } },
          { id: 'Info', position: { x: 2, y: 3 }, title: 'Read me', infoString: 'Cool this' },
        ],
      };
      const cleaned = cleanLegacyData(data);
      expect(cleaned.notesConverted).to.equal(1);
      expect(cleaned.data.blueprintItems.map(item => item.id)).to.deep.equal(['Tile']);
      expect(cleaned.data.worldNotes).to.have.length(1);
      expect(cleaned.data.worldNotes![0]).to.include({
        x: 2,
        y: 3,
        title: 'Read me',
        text: 'Cool this',
      });
      expect(cleaned.data).to.not.have.property('distinctElements');
      expect(data.blueprintItems).to.have.length(2);
    });

    it('removes buildings the game database does not have, and counts them', () => {
      const cleaned = cleanLegacyData({
        blueprintItems: [
          { id: 'Tile', position: { x: 0, y: 0 } },
          { id: 'CommandModule', position: { x: 1, y: 0 } },
          { id: 'CommandModule', position: { x: 5, y: 0 } },
        ],
      });
      expect(cleaned.data.blueprintItems).to.have.length(1);
      expect([...cleaned.unknownIds.entries()]).to.deep.equal([['CommandModule', 2]]);
    });

    it('drops an exact duplicate and corrects a position past the old bounds', () => {
      const source = {
        blueprintItems: [
          { id: 'Tile', position: { x: 9000, y: 0 } },
          { id: 'Ladder', position: { x: 1, y: 1 } },
          { id: 'Ladder', position: { x: 1, y: 1 } },
        ],
      };
      const cleaned = cleanLegacyData(source);
      expect(cleaned.positionsCorrected).to.equal(true);
      expect(cleaned.duplicatesDropped).to.equal(1);
      expect(cleaned.data.blueprintItems).to.have.length(2);
      expect(cleaned.data.blueprintItems[0].position?.x).to.equal(9000 - 9999);
      expect(source.blueprintItems[0].position.x).to.equal(9000);
    });

    it('stores a replaced building under the id the site knows it by', () => {
      const cleaned = cleanLegacyData({
        blueprintItems: [{ id: 'NaturalTile', position: { x: 0, y: 0 } }],
      });
      expect(cleaned.data.blueprintItems.map(item => item.id)).to.deep.equal(['NC_NaturalTile']);
      expect(cleaned.unknownIds.size).to.equal(0);
    });

    it('reads data with no items as empty', () => {
      expect(cleanLegacyData(null).data.blueprintItems).to.deep.equal([]);
    });
  });

  describe('prepareLegacyRecord', () => {
    it('makes a candidate of an ordinary blueprint, with what a save derives', () => {
      const prepared = prepareLegacyRecord(record(), categoryLookup);
      expect(prepared.skip).to.equal(null);
      if (prepared.skip != null) return;
      expect(prepared.candidate).to.include({
        name: 'Oxygen room',
        buildings: 12,
        buildingTypes: 4,
      });
      expect(prepared.candidate.clusterKey).to.be.a('string');
      expect(prepared.candidate.requiredDlcs).to.deep.equal([]);
    });

    it('gives the same content the same key wherever it sits', () => {
      const a = prepareLegacyRecord(record(), categoryLookup);
      const b = prepareLegacyRecord(
        record({ data: { blueprintItems: items(40) } }),
        categoryLookup
      );
      if (a.skip != null || b.skip != null) throw new Error('expected two candidates');
      expect(a.candidate.clusterKey).to.equal(b.candidate.clusterKey);
    });

    const skips: [string, Partial<LegacyRecord>, string][] = [
      ['a deleted document', { deleted: true }, 'deleted'],
      ['a name the site refuses', { name: '' }, 'bad-name'],
      ['the old editor default name', { name: 'new blueprint' }, 'junk-name'],
      ['a test', { name: 'Test2' }, 'junk-name'],
      ['a bare number', { name: '001' }, 'junk-name'],
      ['a few buildings', { data: { blueprintItems: items().slice(4, 12) } }, 'too-small'],
      [
        'one kind of building',
        { data: { blueprintItems: items().slice(0, 6).concat(items(10).slice(0, 6)) } },
        'too-plain',
      ],
    ];
    for (const [what, overrides, reason] of skips)
      it(`skips ${what} as ${reason}`, () => {
        expect(prepareLegacyRecord(record(overrides), categoryLookup).skip).to.equal(reason);
      });

    it('does not count element tiles as buildings', () => {
      const elements = Array.from({ length: 20 }, (_, x) => ({
        id: 'Element',
        position: { x, y: 9 },
      }));
      const data = { blueprintItems: [...items().slice(4, 12), ...elements] };
      expect(prepareLegacyRecord(record({ data }), categoryLookup).skip).to.equal('too-small');
    });

    it('keeps a name that only starts like a test', () => {
      expect(prepareLegacyRecord(record({ name: 'Testing' }), categoryLookup).skip).to.equal(
        'junk-name'
      );
      expect(
        prepareLegacyRecord(record({ name: 'Testing chamber' }), categoryLookup).skip
      ).to.equal(null);
    });
  });

  describe('report helpers', () => {
    it('prints a name that is not a string without converting it', () => {
      expect(printableName('Base')).to.equal('Base');
      expect(printableName({ toString: null })).to.equal('{"toString":null}');
      expect(printableName(undefined)).to.equal('undefined');
      expect(
        prepareLegacyRecord(record({ name: { toString: null } }), categoryLookup).skip
      ).to.equal('bad-name');
    });

    it('knows the backup by another spelling of its path', () => {
      expect(sameFile(__filename, path.join(__dirname, '.', path.basename(__filename)))).to.equal(
        true
      );
      expect(sameFile(__filename, `${__filename}.report.json`)).to.equal(false);
    });
  });

  describe('planLegacyImport', () => {
    const candidate = (overrides: Partial<Candidate>): Candidate => ({
      id: 'a',
      owner: 'o1',
      name: 'Hatch ranch',
      createdAt: new Date('2020-06-01T00:00:00Z'),
      buildings: 50,
      buildingTypes: 8,
      clusterKey: 'k1',
      category: null,
      requiredDlcs: [],
      rooms: [],
      strippedBuildings: 0,
      unknownIds: [],
      notesConverted: 0,
      ...overrides,
    });
    const emptySite = { clusterKeys: new Set<string>() };

    it('keeps the earliest upload of the same content', () => {
      const first = candidate({ id: 'b', createdAt: new Date('2020-01-01T00:00:00Z') });
      const later = candidate({ id: 'a', owner: 'o2', name: 'My copy' });
      const plan = planLegacyImport([later, first], emptySite);
      expect(plan.imports).to.deep.equal([first]);
      expect(plan.skipped).to.deep.equal([{ candidate: later, reason: 'copy-in-backup' }]);
    });

    it('keeps different content under the same name', () => {
      const plan = planLegacyImport(
        [candidate({ id: 'a' }), candidate({ id: 'b', clusterKey: 'k2' })],
        emptySite
      );
      expect(plan.imports).to.have.length(2);
    });

    it('skips content the site already has', () => {
      const plan = planLegacyImport([candidate({}), candidate({ id: 'b', clusterKey: 'k2' })], {
        clusterKeys: new Set(['k1']),
      });
      expect(plan.skipped.map(entry => entry.reason)).to.deep.equal(['content-on-site']);
      expect(plan.imports.map(entry => entry.id)).to.deep.equal(['b']);
    });
  });

  describe('readSiteState', function () {
    let testData: any;

    beforeEach(async function () {
      this.timeout(10000);
      testData = await TestSetup.beforeEach();
    });

    afterEach(async function () {
      this.timeout(5000);
      await TestSetup.afterEach();
    });

    it('finds a published blueprint by content and id, and not a draft with a stale row', async function () {
      const owner = testData.users.user1._id;
      const live = await TestDbHelper.createTestBlueprint(owner, {
        name: 'Oxygen Room',
        isPublished: true,
        data: { blueprintItems: items(7) },
      });
      const draft = await TestDbHelper.createTestBlueprint(owner, {
        name: 'Quiet draft',
        isPublished: true,
        data: { blueprintItems: items().slice(0, 9) },
      });
      await upsertSearchRow(live);
      await upsertSearchRow(draft);
      // Past the model's hooks, as a failed status sync leaves it: the
      // blueprint is a draft and its search row still says published.
      await BlueprintModel.model.collection.updateOne(
        { _id: draft._id },
        { $set: { isPublished: false } }
      );

      const site = await readSiteState([String(live._id), String(draft._id), 'not-an-id']);

      const same = prepareLegacyRecord(record(), categoryLookup);
      if (same.skip != null) throw new Error('expected a candidate');
      expect(site.clusterKeys.has(same.candidate.clusterKey!)).to.equal(true);
      const draftKey = clusterKeyOfData({ blueprintItems: items().slice(0, 9) });
      expect(draftKey).to.be.a('string');
      expect(site.clusterKeys.has(draftKey!)).to.equal(false);
      expect([...site.idsOnSite].sort()).to.deep.equal(
        [String(live._id), String(draft._id)].sort()
      );

      const plan = planLegacyImport([same.candidate], site);
      expect(plan.skipped.map(entry => entry.reason)).to.deep.equal(['content-on-site']);
    });
  });

  describe('the import itself', function () {
    let testData: any;

    beforeEach(async function () {
      this.timeout(10000);
      testData = await TestSetup.beforeEach();
    });

    afterEach(async function () {
      this.timeout(5000);
      sinon.restore();
      await TestSetup.afterEach();
    });

    async function importOne(overrides: Partial<LegacyRecord> = {}) {
      const source = record({ modifiedAt: new Date('2020-02-01T00:00:00Z'), ...overrides });
      const prepared = prepareLegacyRecord(source, categoryLookup);
      if (prepared.skip != null) throw new Error('expected a candidate');
      await writeLegacyBlueprint(source, prepared.candidate, prepared.cleaned.data);
      return source;
    }

    it('publishes a blueprint under its own id and dates, owned by the archive', async () => {
      await ensureLegacyArchiveUser();
      const source = await importOne();

      const stored = await BlueprintModel.model.findById(source.id).lean();
      expect(String(stored!.owner)).to.equal(LEGACY_ARCHIVE_USER._id.toString());
      expect(stored!.isPublished).to.equal(true);
      expect(stored!.createdAt).to.deep.equal(source.createdAt);
      expect(stored!.modifiedAt).to.deep.equal(source.modifiedAt);
      expect(JSON.stringify(stored)).to.not.include(source.owner);
      const versions = await BlueprintVersionModel.model.find({ blueprintId: source.id }).lean();
      expect(versions.map(version => String(version._id))).to.deep.equal([
        String(stored!.currentVersionId),
      ]);

      const details = await TestSetup.request().get(`/api/blueprints/${source.id}`);
      expect(details.status).to.equal(200);
      const site = await readSiteState([source.id]);
      expect(site.idsOnSite.has(source.id)).to.equal(true);
      expect(site.clusterKeys.has(clusterKeyOfData(stored!.data)!)).to.equal(true);
    });

    it('replaces what an interrupted write left behind', async () => {
      await ensureLegacyArchiveUser();
      const save = sinon.stub(BlueprintModel.model.prototype, 'save').rejects(new Error('cut off'));
      let error: unknown;
      await importOne().catch(err => (error = err));
      expect(error).to.be.instanceOf(Error);
      save.restore();
      const { id } = await importOne();
      expect(await BlueprintVersionModel.model.countDocuments({ blueprintId: id })).to.equal(1);
    });

    it('keeps the stored version when a second run loses the race to insert', async () => {
      await ensureLegacyArchiveUser();
      const { id } = await importOne();
      let error: unknown;
      await importOne().catch(err => (error = err));
      expect(String(error)).to.include('E11000');
      const stored = await BlueprintModel.model.findById(id).lean();
      expect(await BlueprintVersionModel.model.findById(stored!.currentVersionId)).to.not.equal(
        null
      );
    });

    it('undoes what an interrupted write left without a blueprint', async () => {
      await ensureLegacyArchiveUser();
      const save = sinon.stub(BlueprintModel.model.prototype, 'save').rejects(new Error('cut off'));
      await importOne().catch(() => {});
      save.restore();
      const { id } = record();
      expect(await BlueprintVersionModel.model.countDocuments({ blueprintId: id })).to.equal(1);
      const versions = await BlueprintVersionModel.model.countDocuments({});

      expect((await undoLegacyImport(true, 0)).undone).to.equal(true);
      expect(await BlueprintVersionModel.model.countDocuments({})).to.equal(versions - 1);
      expect(await BlueprintSearchModel.model.countDocuments({ blueprintId: id })).to.equal(0);
    });

    it('explains the account on its profile, and can be run again', async () => {
      await ensureLegacyArchiveUser();
      await ensureLegacyArchiveUser();
      const profile = await TestSetup.request().get(
        `/api/users/${LEGACY_ARCHIVE_USER.username}/profile`
      );
      expect(profile.status).to.equal(200);
      expect(profile.body.bio).to.equal(LEGACY_ARCHIVE_USER.bio);
      expect(profile.body.memberSince).to.equal('2019-11-01T12:00:00.000Z');
    });

    it('stops when someone else has the username', async () => {
      await UserModel.model.updateOne(
        { _id: testData.users.user1._id },
        { $set: { username: LEGACY_ARCHIVE_USER.username } }
      );
      let error: unknown;
      await ensureLegacyArchiveUser().catch(err => (error = err));
      expect(String(error)).to.include('already holds');
    });

    it('gives no session to an identity with the archive address', async () => {
      await ensureLegacyArchiveUser();
      sinon.stub(WorkOSService, 'authenticateWithPassword').resolves({
        user: { id: 'user_thief', email: LEGACY_ARCHIVE_USER.email, emailVerified: true },
      } as any);
      sinon.stub(console, 'error');
      const response = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: LEGACY_ARCHIVE_USER.email, password: 'anything' });
      expect(response.status).to.equal(401);
      expect(response.body.token).to.equal(undefined);
      const account = await UserModel.model.findById(LEGACY_ARCHIVE_USER._id).lean();
      expect(account!.workosUserId ?? null).to.equal(null);
    });

    it('undoes the import, and nothing else', async () => {
      await ensureLegacyArchiveUser();
      const { id } = await importOne();
      const others = await BlueprintModel.model.countDocuments({
        owner: { $ne: LEGACY_ARCHIVE_USER._id },
      });

      expect((await undoLegacyImport(false)).undone).to.equal(false);
      expect(await BlueprintModel.model.countDocuments({ _id: id })).to.equal(1);

      const report = await undoLegacyImport(true, 0);
      expect(report).to.include({ blueprints: 1, undone: true });
      expect(await BlueprintModel.model.countDocuments({})).to.equal(others);
      expect(await BlueprintVersionModel.model.countDocuments({ blueprintId: id })).to.equal(0);
      expect(await BlueprintSearchModel.model.countDocuments({ blueprintId: id })).to.equal(0);
      expect(await UserModel.model.findById(LEGACY_ARCHIVE_USER._id)).to.equal(null);
    });

    it('refuses to undo once someone has used an imported blueprint', async () => {
      await ensureLegacyArchiveUser();
      const { id } = await importOne();
      await BlueprintBookmarkModel.model.create({
        blueprintId: id,
        userId: testData.users.user1._id,
        createdAt: new Date(),
      });
      const report = await undoLegacyImport(true, 0);
      expect(report.undone).to.equal(false);
      expect(report.engagement.bookmarks).to.equal(1);
      const kept = await BlueprintModel.model.findById(id).lean();
      expect(kept!.isPublished).to.equal(true);
    });

    it('sees a bookmark made while the undo is under way', async () => {
      await ensureLegacyArchiveUser();
      const { id } = await importOne();
      const undo = undoLegacyImport(true, 300);
      await new Promise(resolve => setTimeout(resolve, 100));
      const during = await BlueprintModel.model.findById(id).lean();
      expect(during!.isPublished).to.equal(false);
      await BlueprintBookmarkModel.model.create({
        blueprintId: id,
        userId: testData.users.user1._id,
        createdAt: new Date(),
      });
      expect((await undo).undone).to.equal(false);
      expect((await BlueprintModel.model.findById(id).lean())!.isPublished).to.equal(true);
    });
  });
});
