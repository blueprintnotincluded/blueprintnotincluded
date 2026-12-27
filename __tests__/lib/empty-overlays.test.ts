import { describe, it, before } from 'mocha';
import { expect } from 'chai';
import { Blueprint, BlueprintItem, Overlay } from '../../lib/index';
import { loadGameDatabase } from '../helpers/roomFixtures';

const NETWORKS = [Overlay.Power, Overlay.Liquid, Overlay.Gas, Overlay.Automation, Overlay.Conveyor];

describe('Blueprint.isOverlayEmpty', function () {
  before(() => loadGameDatabase());

  const usedBy = (...ids: string[]) => {
    const blueprint = new Blueprint();
    blueprint.blueprintItems = ids.map(id => new BlueprintItem(id));
    return NETWORKS.filter(overlay => !blueprint.isOverlayEmpty(overlay));
  };

  it('finds nothing in an empty blueprint or a plain tile', function () {
    expect(usedBy()).to.deep.equal([]);
    expect(usedBy('Tile')).to.deep.equal([]);
  });

  // The pipe, wire or rail alone is enough, with no building to use it.
  for (const [id, overlay] of [
    ['Wire', Overlay.Power],
    ['InsulatedLiquidConduit', Overlay.Liquid],
    ['GasConduit', Overlay.Gas],
    ['LogicWire', Overlay.Automation],
    ['SolidConduit', Overlay.Conveyor],
  ] as [string, Overlay][]) {
    it(`counts ${id} for its own overlay only`, function () {
      expect(usedBy('Tile', id)).to.deep.equal([overlay]);
    });
  }

  it('counts the ports of a building, with nothing connected', function () {
    expect(usedBy('Electrolyzer')).to.deep.equal([
      Overlay.Power,
      Overlay.Liquid,
      Overlay.Automation,
    ]);
  });

  // Solid in the Power overlay by its viewMode, with no port to plug a wire in.
  it('ignores a building without a port', function () {
    expect(new BlueprintItem('SushiBar').oniItem.isOverlaySecondary(Overlay.Power)).to.equal(true);
    expect(usedBy('SushiBar')).to.not.include(Overlay.Power);
  });
});
