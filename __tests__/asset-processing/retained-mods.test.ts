import { expect } from 'chai';
import { carryRetainedMods } from '../../app/api/batch/convert-export-2024';

// A lagging mod's buildings are missing from the export taken right after a game update.
// carryRetainedMods keeps them from the database the import replaces, so stored
// blueprints do not suddenly hold unknown buildings.
describe('carryRetainedMods', () => {
  const PUMPS = { id: '111', title: 'Pumps', buildings: ['ModPump'] };
  const previous = {
    buildings: [{ prefabId: 'Ladder' }, { prefabId: 'ModPump', mod: '111' }],
    uiSprites: [
      { name: 'Ladder', textureName: 'Ladder' },
      { name: 'ModPump', textureName: 'ModPump' },
    ],
    buildMenuItems: [
      { category: 1, buildingId: 'Ladder', subcategory: 'ladders' },
      { category: 2, buildingId: 'ModPump', subcategory: 'pumps' },
    ],
    mods: [PUMPS],
  };
  const current = () => ({
    buildings: [{ prefabId: 'Ladder' }, { prefabId: 'GasPump' }, { prefabId: 'GasVent' }],
    uiSprites: [{ name: 'Ladder', textureName: 'Ladder' }],
    buildMenuItems: [
      { category: 1, buildingId: 'Ladder', subcategory: 'ladders' },
      { category: 2, buildingId: 'GasPump', subcategory: 'pumps' },
      { category: 2, buildingId: 'GasVent', subcategory: 'vents' },
    ],
    buildMenuCategories: [{ category: 1 }, { category: 2 }],
    mods: [] as { id: string; title: string; buildings: string[] }[],
  });

  it('carries a mod the export lacks, with its sprite, menu entry and icon', () => {
    const r = carryRetainedMods({ '111': 'Pumps' }, current(), previous);
    expect(r.problems).to.deep.equal([]);
    expect(r.carried).to.deep.equal(['111']);
    expect(r.buildings.map(b => b.prefabId)).to.include('ModPump');
    expect(r.uiSprites.map(s => s.name)).to.include('ModPump');
    expect(r.mods).to.deep.equal([PUMPS]);
    expect([...r.keepIcons]).to.deep.equal(['ModPump.png']);
  });

  it('files a carried building after the last entry of its own subcategory', () => {
    const r = carryRetainedMods({ '111': 'Pumps' }, current(), previous);
    expect(r.buildMenuItems.map(i => i.buildingId)).to.deep.equal([
      'Ladder',
      'GasPump',
      'ModPump',
      'GasVent',
    ]);
  });

  it('fails when the mod is back in the export, so the entry gets dropped', () => {
    const now = current();
    now.mods = [PUMPS];
    const r = carryRetainedMods({ '111': 'Pumps' }, now, previous);
    expect(r.carried).to.deep.equal([]);
    expect(r.problems).to.have.length(1);
    expect(r.problems[0]).to.contain('in this export again');
  });

  it('fails when there is nothing to carry', () => {
    const r = carryRetainedMods({ '111': 'Pumps' }, current(), null);
    expect(r.carried).to.deep.equal([]);
    expect(r.problems[0]).to.contain('not in the previous database');
  });

  it('fails rather than duplicate a prefab the export now ships itself', () => {
    const now = current();
    now.buildings.push({ prefabId: 'ModPump' });
    const r = carryRetainedMods({ '111': 'Pumps' }, now, previous);
    expect(r.carried).to.deep.equal([]);
    expect(r.problems[0]).to.contain('ModPump');
  });

  it('fails when the build-menu category it sat in is gone', () => {
    const now = current();
    now.buildMenuCategories = [{ category: 1 }];
    const r = carryRetainedMods({ '111': 'Pumps' }, now, previous);
    expect(r.carried).to.deep.equal([]);
    expect(r.problems[0]).to.contain('category gone');
  });
});
