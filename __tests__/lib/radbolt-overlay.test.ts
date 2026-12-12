import { describe, it } from 'mocha';
import { expect } from 'chai';
import {
  BlueprintItem,
  ConnectionHelper,
  ConnectionType,
  Orientation,
  Overlay,
  RADBOLT_INPUT_TINT,
  RADBOLT_OUTPUT_TINT,
  Vector2,
} from '../../lib/index';
import { loadGameDatabase } from '../helpers/roomFixtures';

// The game draws radbolt ports in its Radiation overlay only (OverlayModes.Radiation),
// at twice the size of a gas or power port, always in the "connected" tint, with the
// output arrow chosen from the building's firing direction rather than rotated.
describe('Radbolt overlay', function () {
  const makeItem = (id: string, orientation = Orientation.Neutral) => {
    loadGameDatabase();
    const item = new BlueprintItem(id);
    item.cleanUp();
    item.changeOrientation(orientation);
    return item;
  };
  const output = (item: BlueprintItem) =>
    item.oniItem.utilityConnections.find(
      c => c.type == ConnectionType.HIGH_ENERGY_PARTICLE_OUTPUT
    )!;

  describe('which overlay shows the ports', function () {
    it('puts both radbolt port types in the Radiation overlay', function () {
      expect(
        ConnectionHelper.getConnectionOverlay(ConnectionType.HIGH_ENERGY_PARTICLE_INPUT)
      ).to.equal(Overlay.Radiation);
      expect(
        ConnectionHelper.getConnectionOverlay(ConnectionType.HIGH_ENERGY_PARTICLE_OUTPUT)
      ).to.equal(Overlay.Radiation);
    });

    it('keeps the numbers already stored for the older overlays', function () {
      expect(Overlay.Unknown).to.equal(11);
      expect(Overlay.Radiation).to.equal(12);
    });

    it('draws no other port type there', function () {
      for (const value of Object.values(ConnectionType)) {
        if (typeof value != 'number') continue;
        if (ConnectionHelper.isRadbolt(value)) continue;
        expect(ConnectionHelper.getConnectionOverlay(value), ConnectionType[value]).to.not.equal(
          Overlay.Radiation
        );
      }
    });
  });

  describe('tint', function () {
    it('gives inputs and outputs one colour each, with no secondary state', function () {
      const sprite = (type: ConnectionType, isSecondary: boolean) =>
        ConnectionHelper.getConnectionSprite({
          type,
          offset: new Vector2(),
          isSecondary,
        }).color;
      for (const isSecondary of [false, true]) {
        expect(sprite(ConnectionType.HIGH_ENERGY_PARTICLE_INPUT, isSecondary)).to.equal(
          RADBOLT_INPUT_TINT
        );
        expect(sprite(ConnectionType.HIGH_ENERGY_PARTICLE_OUTPUT, isSecondary)).to.equal(
          RADBOLT_OUTPUT_TINT
        );
      }
    });
  });

  describe('output direction', function () {
    it('fires the way the saved Direction setting says (EightDirection index)', function () {
      const generator = makeItem('HighEnergyParticleSpawner');
      generator.buildingData = [
        { Key: 'HighEnergyParticleSpawner', Value: { Direction: 2, particleThreshold: 50 } },
      ];
      expect(generator.radboltOutputDirection(output(generator))).to.equal('Left');

      const reflector = makeItem('HighEnergyParticleRedirector');
      reflector.buildingData = [{ Key: 'HighEnergyParticleRedirector', Value: { Direction: 7 } }];
      expect(reflector.radboltOutputDirection(output(reflector))).to.equal('UpRight');
    });

    it('does not turn a saved setting with the building', function () {
      const generator = makeItem('HighEnergyParticleSpawner', Orientation.R90);
      generator.buildingData = [
        { Key: 'HighEnergyParticleSpawner', Value: { Direction: 4, particleThreshold: 50 } },
      ];
      expect(generator.radboltOutputDirection(output(generator))).to.equal('Down');
    });

    it("falls back to the export's prefab default, unturned, with no setting", function () {
      const generator = makeItem('HighEnergyParticleSpawner', Orientation.R90);
      expect(generator.radboltOutputDirection(output(generator))).to.equal('Up');

      const manual = makeItem('ManualHighEnergyParticleSpawner');
      expect(manual.radboltOutputDirection(output(manual))).to.equal('Up');
    });

    it('ignores a Direction that is not an EightDirection index', function () {
      const generator = makeItem('HighEnergyParticleSpawner');
      generator.buildingData = [{ Key: 'HighEnergyParticleSpawner', Value: { Direction: 9 } }];
      expect(generator.radboltOutputDirection(output(generator))).to.equal('Up');
    });

    it("turns the Radbolt Joint Plate's direction with the building", function () {
      const turned = (orientation: Orientation) => {
        const plate = makeItem('HEPBridgeTile', orientation);
        return plate.radboltOutputDirection(output(plate));
      };
      expect(turned(Orientation.Neutral)).to.equal('Left');
      // The same transform that moves the input from the right-hand cell to the one below.
      expect(turned(Orientation.R90)).to.equal('Up');
      expect(turned(Orientation.R180)).to.equal('Right');
      expect(turned(Orientation.R270)).to.equal('Down');
      expect(turned(Orientation.FlipH)).to.equal('Right');
    });

    it('is undefined where the building has none, which draws the Up arrow', function () {
      const chamber = makeItem('HEPBattery');
      const direction = chamber.radboltOutputDirection(output(chamber));
      expect(direction).to.equal(undefined);
      expect(
        ConnectionHelper.getConnectionSprite({ ...output(chamber), direction }).spriteInfoId
      ).to.equal('legend_high_energy_particles_up');
    });

    it('turns a diagonal by whole eighths', function () {
      const clockwise90 = (v: Vector2) => new Vector2(v.y, -v.x);
      expect(ConnectionHelper.transformEightDirection('UpLeft', clockwise90)).to.equal('UpRight');
      expect(ConnectionHelper.transformEightDirection('DownRight', clockwise90)).to.equal(
        'DownLeft'
      );
      expect(ConnectionHelper.transformEightDirection('Sideways', clockwise90)).to.equal(
        'Sideways'
      );
    });
  });

  describe('drawing', function () {
    // PIXI stand-ins that record what drawPixiUtility builds.
    const makePixi = () => {
      const made = { containers: [] as any[], graphics: [] as any[], sprites: [] as any[] };
      const node = (kind: any[]) => {
        const n: any = {
          children: [] as any[],
          visible: true,
          addChild(child: any) {
            n.children.push(child);
          },
          destroy() {
            n.destroyed = true;
          },
          beginFill() {},
          drawRoundedRect(x: number, y: number, w: number, h: number) {
            n.rect = { x, y, w, h };
          },
          endFill() {},
        };
        kind.push(n);
        return n;
      };
      const pixiUtil: any = {
        getNewContainer: () => node(made.containers),
        getNewGraphics: () => node(made.graphics),
        getSpriteFrom: (texture: any) => Object.assign(node(made.sprites), { texture }),
        getNewBaseTexture: () => ({}),
        getNewTextureWhole: (base: any) => ({ base }),
        getNewTexture: (base: any) => ({ base }),
        getNewRectangle: () => ({}),
      };
      return { made, pixiUtil };
    };
    const camera = (overlay: Overlay) => ({
      overlay,
      cameraOffset: new Vector2(0, 0),
      currentZoom: 40,
      addToContainer() {},
    });
    const draw = (item: BlueprintItem, overlay: Overlay, pixiUtil: any) =>
      (item as any).drawPixiUtility(camera(overlay), pixiUtil);

    it('draws a whole-cell marker, the glyph on a background, centred on the port cell', function () {
      const { made, pixiUtil } = makePixi();
      const chamber = makeItem('HEPBattery');
      draw(chamber, Overlay.Radiation, pixiUtil);
      const markers = chamber.utilitySprites.filter(s => s != null);
      expect(markers.length).to.equal(2);
      for (const marker of markers) {
        expect(made.containers).to.include(marker);
        expect(marker.children.length).to.equal(2);
        expect(made.graphics).to.include(marker.children[0]);
        // PIXI sizes a container from its local bounds, origin included: the background
        // must fill the box from 0 or the marker drifts off its cell.
        expect(marker.children[0].rect).to.deep.equal({ x: 0, y: 0, w: 100, h: 100 });
        // A gas port is half a cell (20 px here); a radbolt port is the whole cell.
        expect(marker.width).to.equal(40);
        expect(marker.height).to.equal(40);
        expect(marker.visible).to.equal(true);
      }
      expect(markers[0].children[1].tint).to.equal(RADBOLT_INPUT_TINT);
      expect(markers[1].children[1].tint).to.equal(RADBOLT_OUTPUT_TINT);
      // Input at (0, 1): the marker's corner is the cell's, no quarter-cell inset.
      expect(markers[0].x).to.equal(0);
      expect(markers[0].y).to.equal(-40);
    });

    it('hides the radbolt markers in every other overlay', function () {
      const { pixiUtil } = makePixi();
      const chamber = makeItem('HEPBattery');
      draw(chamber, Overlay.Radiation, pixiUtil);
      const radbolt = chamber.utilitySprites.filter(s => s != null);
      draw(chamber, Overlay.Power, pixiUtil);
      expect(radbolt.length).to.equal(2);
      for (const marker of radbolt) expect(marker.visible).to.equal(false);
    });

    it('rebuilds the output arrow when the saved direction changes', function () {
      const { made, pixiUtil } = makePixi();
      const generator = makeItem('HighEnergyParticleSpawner');
      draw(generator, Overlay.Radiation, pixiUtil);
      const before = generator.utilitySprites[0];
      expect(generator.utilitySpriteIds[0]).to.equal('legend_high_energy_particles_up');

      generator.buildingData = [{ Key: 'HighEnergyParticleSpawner', Value: { Direction: 6 } }];
      draw(generator, Overlay.Radiation, pixiUtil);
      expect(before.destroyed).to.equal(true);
      expect(generator.utilitySprites[0]).to.not.equal(before);
      expect(generator.utilitySpriteIds[0]).to.equal('legend_high_energy_particles_right');
      expect(made.containers.length).to.equal(2);
    });
  });
});
