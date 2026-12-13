import { describe, it } from 'mocha';
import { expect } from 'chai';
import { BlueprintItem, CameraService, Overlay } from '../../lib/index';
import { loadGameDatabase } from '../helpers/roomFixtures';

// Drywall, Tempshift Plates and the other Backwall-layer buildings always draw behind
// whatever stands in front of them, so a plate behind a machine cannot be seen. The
// Background buildings overlay brings that layer to the front and dims the rest.
describe('Background buildings overlay', function () {
  const makeItem = (id: string) => {
    loadGameDatabase();
    const item = new BlueprintItem(id);
    item.cleanUp();
    return item;
  };
  const inOverlay = (item: BlueprintItem, overlay: Overlay) => {
    const camera = new CameraService(null as any);
    camera.overlay = overlay;
    item.cameraChanged(camera);
    return item;
  };

  it('is appended, so the numbers already stored stay put', function () {
    expect(Overlay.Radiation).to.equal(12);
    expect(Overlay.Backwall).to.equal(13);
  });

  for (const id of ['ThermalBlock', 'ExteriorWall', 'PixelPack']) {
    it(`draws ${id} opaque and in front of the buildings`, function () {
      const wall = inOverlay(makeItem(id), Overlay.Backwall);
      const machine = inOverlay(makeItem('Electrolyzer'), Overlay.Backwall);
      expect(wall.alpha).to.equal(1);
      expect(wall.depth).to.be.greaterThan(machine.depth);
    });
  }

  for (const id of ['Electrolyzer', 'Tile', 'Wire', 'GasConduit', 'LogicWire']) {
    it(`dims ${id}`, function () {
      expect(inOverlay(makeItem(id), Overlay.Backwall).alpha).to.equal(0.3);
    });
  }

  it('leaves the layer behind everything in every other overlay', function () {
    for (const overlay of [Overlay.Base, Overlay.Power, Overlay.Room, Overlay.Radiation]) {
      const plate = inOverlay(makeItem('ThermalBlock'), overlay);
      expect(plate.depth, Overlay[overlay]).to.equal(BlueprintItem.backwallDepth);
    }
  });
});
