import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import path from 'path';
import fs from 'fs';

import { TestSetup } from '../setup/testSetup';
import { BlueprintModel } from '../../app/api/models/blueprint';
import { BlueprintVersionModel } from '../../app/api/models/blueprint-version';
import { MAX_RAW_SOURCE_BYTES } from '../../app/api/services/raw-source-service';
import { decodeBniShareString, decodeRocketInterior, encodeBniShareString } from '../../lib/index';

// Byte-exact BlueprintsV2 round-trip (spec/blueprintsv2-import-spec.md §8):
// the verbatim uploaded .blueprint text is stored with the save and served
// back by GET /api/blueprints/:id/raw, unmodified but for the blueprint's
// rocket. Edited saves clear it.
const FIXTURE_TEXT = fs.readFileSync(
  path.resolve(__dirname, '../fixtures/bpv2-example-meta.blueprint'),
  'utf8'
);

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const SIMPLE_DATA = { blueprintItems: [{ id: 'Tile', position: { x: 0, y: 0 } }] };

// The same wire twice on one cell, as stored before imports dropped such copies.
const DOUBLED_DATA = {
  blueprintItems: [
    { id: 'Wire', position: { x: 0, y: 0 }, connections: 1 },
    { id: 'Wire', position: { x: 0, y: 0 }, connections: 2 },
    { id: 'SomeModBuilding', position: { x: 4, y: 0 } },
  ],
};
const REPAIRED_ITEMS = [
  { id: 'Wire', position: { x: 0, y: 0 }, connections: 3 },
  { id: 'SomeModBuilding', position: { x: 4, y: 0 } },
];

describe('Blueprint raw source round-trip API', function () {
  let authToken: string;
  let testData: any;

  const upload = (body: Record<string, unknown>) =>
    TestSetup.request()
      .post('/api/uploadblueprint')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ thumbnail: TINY_PNG, publish: true, blueprint: SIMPLE_DATA, ...body });

  beforeEach(async function () {
    this.timeout(15000);
    testData = await TestSetup.beforeEach();
    authToken = testData.users.user1.generateJwt();
  });

  afterEach(async function () {
    this.timeout(5000);
    await TestSetup.afterEach();
  });

  it('stores the verbatim upload and serves it back byte-exact', async function () {
    const saved = await upload({
      name: 'BPv2 Import',
      rawSource: FIXTURE_TEXT,
      rawSourceFormat: 'bpv2-json',
    });
    expect(saved.status).to.equal(200);

    const raw = await TestSetup.request().get(`/api/blueprints/${saved.body.id}/raw`);
    expect(raw.status).to.equal(200);
    expect(raw.headers['content-type']).to.contain('application/json');
    expect(raw.headers['content-disposition']).to.contain('.blueprint');
    expect(raw.text).to.equal(FIXTURE_TEXT);
  });

  it('serves share-string uploads as text with a .txt filename', async function () {
    const saved = await upload({
      name: 'BPv2 Share String',
      rawSource: 'SGVsbG8gd29ybGQ=',
      rawSourceFormat: 'bpv2-sharestring',
    });
    expect(saved.status).to.equal(200);

    const raw = await TestSetup.request().get(`/api/blueprints/${saved.body.id}/raw`);
    expect(raw.status).to.equal(200);
    expect(raw.headers['content-type']).to.contain('text/plain');
    expect(raw.headers['content-disposition']).to.contain('.txt');
    expect(raw.text).to.equal('SGVsbG8gd29ybGQ=');
  });

  it('serves a non-ASCII title as an ASCII filename plus an RFC 5987 filename*', async function () {
    // Titles are Unicode; an HTTP header is not. The name is never
    // interpolated raw — a Korean title must still yield a header a client can
    // parse, and a title with a quote must not break out of the quoted string.
    const saved = await upload({
      name: '산소 "발생기"',
      rawSource: FIXTURE_TEXT,
      rawSourceFormat: 'bpv2-json',
    });
    expect(saved.status).to.equal(200);

    const raw = await TestSetup.request().get(`/api/blueprints/${saved.body.id}/raw`);
    expect(raw.status).to.equal(200);
    const disposition = raw.headers['content-disposition'];
    // The whole ASCII title transliterates to nothing, so the fallback stem is
    // used rather than a nameless ".blueprint".
    expect(disposition).to.contain('filename="blueprint.blueprint"');
    expect(disposition).to.contain(
      `filename*=UTF-8''${encodeURIComponent('산소 발생기.blueprint')}`
    );
    expect(raw.text).to.equal(FIXTURE_TEXT);
  });

  describe('the rocket in the served file', () => {
    // A file saved before exports carried the rocket: only the record has it.
    const OLD_FILE = {
      friendlyname: 'Old rocket',
      buildings: [{ buildingdef: 'SomeModBuilding', offset: { x: 1, y: 2 }, extra: 'kept' }],
      digcommands: [],
    };
    const OLD_TEXT = JSON.stringify(OLD_FILE, null, 2);
    const ROCKET = { rocketInterior: 'small', rocketInteriorOrigin: { x: 4, y: 5 } };

    const served = async (body: Record<string, unknown>) => {
      const saved = await upload({ name: 'Rocket', rawSourceFormat: 'bpv2-json', ...body });
      expect(saved.status).to.equal(200);
      const raw = await TestSetup.request().get(`/api/blueprints/${saved.body.id}/raw`);
      expect(raw.status).to.equal(200);
      return raw;
    };

    it('is written in, and everything else is kept', async function () {
      const raw = await served({ rawSource: OLD_TEXT, ...ROCKET });
      const { metadata, blueprintVersion, ...rest } = JSON.parse(raw.text);
      expect(rest).to.deep.equal(OLD_FILE);
      expect(blueprintVersion).to.equal(3);
      expect(metadata).to.deep.equal({ 'bni/rocket': '{"v":1,"module":"small","x":4,"y":5}' });
    });

    it('keeps a share-string a share-string', async function () {
      const raw = await served({
        rawSource: await encodeBniShareString(OLD_TEXT),
        rawSourceFormat: 'bpv2-sharestring',
        ...ROCKET,
      });
      expect(raw.headers['content-disposition']).to.contain('.txt');
      const file = JSON.parse(await decodeBniShareString(raw.text));
      expect(file.buildings).to.deep.equal(OLD_FILE.buildings);
      expect(decodeRocketInterior(file.metadata)!.origin).to.deep.equal({ x: 4, y: 5 });
    });

    it('leaves a file alone without a placed rocket, or when it already says so', async function () {
      expect((await served({ rawSource: OLD_TEXT })).text).to.equal(OLD_TEXT);
      const unplaced = { rawSource: OLD_TEXT, rocketInterior: 'small', overwrite: true };
      expect((await served(unplaced)).text).to.equal(OLD_TEXT);

      // Moved out of its negative cells when the editor wrote the rocket; the
      // origin saved beside it was not.
      const moved = JSON.stringify({
        ...OLD_FILE,
        metadata: { 'bni/rocket': '{"v":1,"module":"small","x":6,"y":6}' },
      });
      const raw = await served({ rawSource: moved, overwrite: true, ...ROCKET });
      expect(raw.text).to.equal(moved);
    });

    it('serves a file it cannot read, or that unpacks to too much, as uploaded', async function () {
      const broken = { rawSource: 'SGVsbG8gd29ybGQ=', rawSourceFormat: 'bpv2-sharestring' };
      expect((await served({ ...broken, ...ROCKET })).text).to.equal(broken.rawSource);

      const huge = JSON.stringify({ ...OLD_FILE, padding: ' '.repeat(MAX_RAW_SOURCE_BYTES) });
      const bomb = await encodeBniShareString(huge);
      const raw = await served({
        rawSource: bomb,
        rawSourceFormat: 'bpv2-sharestring',
        overwrite: true,
        ...ROCKET,
      });
      expect(raw.text).to.equal(bomb);
    });
  });

  it('404s when the blueprint has no stored raw source', async function () {
    const saved = await upload({ name: 'No Raw' });
    expect(saved.status).to.equal(200);

    const raw = await TestSetup.request().get(`/api/blueprints/${saved.body.id}/raw`);
    expect(raw.status).to.equal(404);
  });

  it('clears the stored raw when an overwrite save omits it (edited content)', async function () {
    const first = await upload({
      name: 'Edited Later',
      rawSource: FIXTURE_TEXT,
      rawSourceFormat: 'bpv2-json',
    });
    expect(first.status).to.equal(200);

    const second = await upload({ name: 'Edited Later', overwrite: true });
    expect(second.status).to.equal(200);
    expect(second.body.id).to.equal(first.body.id);

    const doc = await BlueprintModel.model.findById(first.body.id).select('+rawSource').lean();
    expect(doc!.rawSource).to.equal(null);

    const raw = await TestSetup.request().get(`/api/blueprints/${first.body.id}/raw`);
    expect(raw.status).to.equal(404);
  });

  it('draft raw source is hidden from anonymous viewers', async function () {
    const saved = await upload({
      name: 'Draft Raw',
      publish: false,
      rawSource: FIXTURE_TEXT,
      rawSourceFormat: 'bpv2-json',
    });
    expect(saved.status).to.equal(200);

    const anonymous = await TestSetup.request().get(`/api/blueprints/${saved.body.id}/raw`);
    expect(anonymous.status).to.equal(404);

    const owner = await TestSetup.request()
      .get(`/api/blueprints/${saved.body.id}/raw`)
      .set('Authorization', `Bearer ${authToken}`);
    expect(owner.status).to.equal(200);
    expect(owner.text).to.equal(FIXTURE_TEXT);
  });

  it('rejects an unknown rawSourceFormat', async function () {
    const saved = await upload({
      name: 'Bad Format',
      rawSource: FIXTURE_TEXT,
      rawSourceFormat: 'not-a-format',
    });
    expect(saved.status).to.equal(400);
  });

  it('rejects a rawSource above the size cap', async function () {
    const saved = await upload({
      name: 'Too Big',
      rawSource: 'x'.repeat(2 * 1024 * 1024 + 1),
      rawSourceFormat: 'bpv2-json',
    });
    // 413 when the whole request trips the body-parser limit first, 400 from
    // the controller's own cap otherwise — either way the save is refused
    expect([400, 413]).to.include(saved.status);
  });

  it('getblueprint reports hasRawSource so clients can prefer the raw download', async function () {
    const saved = await upload({
      name: 'Flagged',
      rawSource: FIXTURE_TEXT,
      rawSourceFormat: 'bpv2-json',
    });
    expect(saved.status).to.equal(200);

    const response = await TestSetup.request().get(`/api/getblueprint/${saved.body.id}`);
    expect(response.status).to.equal(200);
    expect(response.body.hasRawSource).to.equal(true);
    expect(response.body.rawSourceFormat).to.equal('bpv2-json');
  });

  it('a save drops exact duplicates, and the file that held them', async function () {
    const saved = await upload({
      name: 'Doubled Save',
      blueprint: DOUBLED_DATA,
      rawSource: FIXTURE_TEXT,
      rawSourceFormat: 'bpv2-json',
    });
    expect(saved.status).to.equal(200);

    const doc = await BlueprintModel.model.findById(saved.body.id).lean();
    expect((doc!.data as any).blueprintItems).to.deep.equal(REPAIRED_ITEMS);
    expect(doc!.rawSource).to.equal(null);
    const version = await BlueprintVersionModel.model.findById(doc!.currentVersionId).lean();
    expect((version!.data as any).blueprintItems).to.deep.equal(REPAIRED_ITEMS);
  });

  it('a stored file with exact duplicates is not offered; the generated one has none', async function () {
    const saved = await upload({
      name: 'Doubled File',
      rawSource: FIXTURE_TEXT,
      rawSourceFormat: 'bpv2-json',
    });
    // As documents saved before the fix are: duplicates in the data and the file kept.
    const doc = await BlueprintModel.model.findById(saved.body.id).lean();
    await BlueprintModel.model.updateOne({ _id: doc!._id }, { $set: { data: DOUBLED_DATA } });
    await BlueprintVersionModel.model.updateOne(
      { _id: doc!.currentVersionId },
      { $set: { data: DOUBLED_DATA } }
    );

    const opened = await TestSetup.request().get(`/api/getblueprint/${saved.body.id}`);
    expect(opened.body.hasRawSource).to.equal(false);
    expect(opened.body.rawSourceFormat).to.equal(null);
    const raw = await TestSetup.request().get(`/api/blueprints/${saved.body.id}/raw`);
    expect(raw.status).to.equal(404);

    const generated = await TestSetup.request().get(`/api/getblueprintmod/${saved.body.id}`);
    expect(generated.status).to.equal(200);
    const wires = generated.body.buildings.filter((b: any) => b.buildingdef === 'Wire');
    expect(wires).to.have.length(1);
    expect(wires[0].flags).to.equal(3);
  });
});
