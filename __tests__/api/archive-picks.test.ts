import { expect } from 'chai';
import { Types } from 'mongoose';
import { TestSetup, TestDbHelper } from '../setup/testSetup';
import { LEGACY_ARCHIVE_USER, ensureLegacyArchiveUser } from '../../app/api/legacy-archive';
import { BlueprintModel } from '../../app/api/models/blueprint';
import { upsertSearchRow } from '../../app/api/services/search-index-service';
import {
  archiveOrder,
  picksForDay,
  resetArchivePicksForTests,
} from '../../app/api/services/archive-picks-service';

const KINDS = [
  'Tile', 'Ladder', 'Door', 'Wire', 'Battery', 'Generator',
  'GasPump', 'LiquidPump', 'Electrolyzer', 'Bed', 'Outhouse', 'Canvas',
]; // prettier-ignore

function data(kinds: number) {
  return {
    blueprintItems: KINDS.slice(0, kinds).map((id, x) => ({ id, position: { x: x * 5, y: 0 } })),
  };
}

describe('archive picks', function () {
  let testData: any;

  beforeEach(async function () {
    this.timeout(10000);
    testData = await TestSetup.beforeEach();
    resetArchivePicksForTests();
    await ensureLegacyArchiveUser();
  });

  afterEach(async function () {
    this.timeout(5000);
    resetArchivePicksForTests();
    await TestSetup.afterEach();
  });

  async function archived(name: string, overrides: Record<string, unknown> = {}) {
    const blueprint = await TestDbHelper.createTestBlueprint(
      LEGACY_ARCHIVE_USER._id as any,
      {
        name,
        isPublished: true,
        category: 'power',
        requiredDlcs: [],
        data: data(12),
        ...overrides,
      } as any
    );
    await upsertSearchRow(blueprint);
    return blueprint;
  }

  const picks = async () => {
    const response = await TestSetup.request().get('/api/archive-picks');
    expect(response.status).to.equal(200);
    return response.body.blueprints as { id: string; name: string; ownerName: string }[];
  };

  it('shows every candidate once before any comes back', () => {
    const candidates = Array.from({ length: 40 }, (_, i) => ({
      id: new Types.ObjectId().toString(),
      category: ['power', 'food', 'rooms', 'water', 'cooling'][i % 5],
    }));
    const order = archiveOrder(candidates);
    expect(archiveOrder([...candidates].reverse())).to.deep.equal(order);
    const shown = Array.from({ length: 10 }, (_, day) => picksForDay(order, 20_000 + day)).flat();
    expect(new Set(shown).size).to.equal(40);
    expect(picksForDay(order.slice(0, 2), 7)).to.have.length(2);
    expect(picksForDay([], 7)).to.deep.equal([]);
  });

  it('is empty without an archive, and does not remember that', async () => {
    expect(await picks()).to.deep.equal([]);
    await archived('Late arrival');
    expect((await picks()).map(pick => pick.name)).to.deep.equal(['Late arrival']);
  });

  it('picks only substantial, tagged, base game blueprints of the archive', async () => {
    await archived('Good one');
    await archived('Too small', { data: data(5) });
    await archived('Needs a pack', { requiredDlcs: ['EXPANSION1_ID'] });
    await archived('Untagged', { category: null });
    await archived('Draft', { isPublished: false });
    const other = await TestDbHelper.createTestBlueprint(testData.users.user1._id, {
      name: 'Not the archive',
      isPublished: true,
      category: 'power',
      requiredDlcs: [],
      data: data(12),
    } as any);
    await upsertSearchRow(other);

    const shown = await picks();
    expect(shown.map(pick => pick.name)).to.deep.equal(['Good one']);
    expect(shown[0].ownerName).to.equal(LEGACY_ARCHIVE_USER.username);
  });

  it('drops a pick taken down later the same day', async () => {
    const blueprint = await archived('Here today');
    expect(await picks()).to.have.length(1);
    await BlueprintModel.model.updateOne({ _id: blueprint._id }, { deletedAt: new Date() });
    expect(await picks()).to.deep.equal([]);
  });

  it('recommends other people beside an archive blueprint, not more archive', async () => {
    const source = await archived('Old power room');
    for (let i = 0; i < 6; i++) await archived(`Old unrelated ${i}`, { category: 'food' });
    await TestDbHelper.createTestBlueprint(testData.users.user1._id, {
      name: 'New power room',
      isPublished: true,
      category: 'power',
    } as any);
    const response = await TestSetup.request().get(`/api/blueprints/${source._id}/related`);
    expect(response.body.blueprints[0].name).to.equal('New power room');
  });
});
