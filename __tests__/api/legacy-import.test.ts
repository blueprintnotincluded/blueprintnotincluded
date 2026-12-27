import { expect } from 'chai';
import * as path from 'path';
import * as sinon from 'sinon';
import {
  Candidate,
  cleanLegacyData,
  loadGameDatabase,
  nameKey,
  parseLegacyLine,
  planLegacyImport,
  prepareLegacyRecord,
  LegacyRecord,
} from '../../app/api/batch/legacy-import';
import { buildLookups } from '../../app/api/batch/derive-blueprint-metadata';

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
    thumbnailBytes: 0,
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
      expect(parsed.thumbnailBytes).to.equal(26);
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
    const emptySite = { clusterKeys: new Set<string>(), nameKeys: new Set<string>() };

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

    it('skips content the site already has, before the name is looked at', () => {
      const plan = planLegacyImport([candidate({})], {
        clusterKeys: new Set(['k1']),
        nameKeys: new Set(['hatch ranch']),
      });
      expect(plan.skipped.map(entry => entry.reason)).to.deep.equal(['content-on-site']);
    });

    it('skips a name the site already has, whatever its case and punctuation', () => {
      const plan = planLegacyImport([candidate({ name: 'Hatch-Ranch!' })], {
        clusterKeys: new Set(),
        nameKeys: new Set([nameKey('hatch ranch')]),
      });
      expect(plan.skipped.map(entry => entry.reason)).to.deep.equal(['name-on-site']);
    });

    it('does not let a copy the site already has stand in for the original', () => {
      // The earliest upload is skipped for its name; the later copy of the
      // same content is then the one imported, not lost with it.
      const first = candidate({
        id: 'b',
        name: 'SPOM',
        createdAt: new Date('2020-01-01T00:00:00Z'),
      });
      const later = candidate({ id: 'a', name: 'Oxygen for forty' });
      const plan = planLegacyImport([first, later], {
        clusterKeys: new Set(),
        nameKeys: new Set(['spom']),
      });
      expect(plan.imports).to.deep.equal([later]);
    });
  });
});
