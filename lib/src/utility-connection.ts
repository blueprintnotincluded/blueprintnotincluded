import { Vector2 } from './vector2';
import { ConnectionType } from './enums/connection-type';
import { Overlay } from './enums/overlay';
import { ZIndex } from './enums/z-index';
import { BlueprintItem } from './blueprint/blueprint-item';

export interface UtilityConnection {
  type: ConnectionType;
  offset: Vector2;
  isSecondary: boolean;
  // Radbolt outputs only: the way the building fires as built, unrotated, as the game's
  // EightDirection name (Up, UpLeft, Left, DownLeft, Down, DownRight, Right, UpRight).
  // Absent where the building has no direction of its own.
  direction?: string;
}

export interface UtilityConnectionTracker {
  utilityConnection: UtilityConnection;
  blueprintItem: BlueprintItem;
}

export class ConnectionSprite {
  spriteInfoId: string = '';
  color: number = 0;
}

// The game tints the radbolt port icons with one colour for inputs and one for outputs
// (the exported sprites are white). The two values are not exported yet; these are
// placeholders in the site's own input/output colours until OniExtract2024 carries them.
export const RADBOLT_INPUT_TINT = 0xffffff;
export const RADBOLT_OUTPUT_TINT = 0x6bd384;

// The game's EightDirection, in its own enum order: counter-clockwise from Up, 45° apart.
// A radbolt output's `direction` and a building's saved `Direction` setting both use it,
// the first by name, the second by index.
export const EIGHT_DIRECTIONS = [
  'Up',
  'UpLeft',
  'Left',
  'DownLeft',
  'Down',
  'DownRight',
  'Right',
  'UpRight',
] as const;

export class ConnectionHelper {
  public static isRadbolt(connectionType: ConnectionType): boolean {
    return (
      connectionType == ConnectionType.HIGH_ENERGY_PARTICLE_INPUT ||
      connectionType == ConnectionType.HIGH_ENERGY_PARTICLE_OUTPUT
    );
  }

  // How large a port icon is drawn, relative to the half-cell gas, liquid or power icon.
  // The game scales radbolt port icons by 3 where every other port gets 1.5.
  public static getConnectionIconScale(connectionType: ConnectionType): number {
    return ConnectionHelper.isRadbolt(connectionType) ? 2 : 1;
  }

  // An EightDirection name turned the way a building is turned: the same rotation and flip
  // that move its port offsets. Unknown names come back unchanged.
  public static transformEightDirection(
    direction: string,
    transform: (v: Vector2) => Vector2
  ): string {
    const index = EIGHT_DIRECTIONS.indexOf(direction as any);
    if (index < 0) return direction;
    const angle = Math.PI / 2 + (index * Math.PI) / 4;
    const turned = transform(new Vector2(Math.cos(angle), Math.sin(angle)));
    const turnedAngle = Math.atan2(turned.y, turned.x) - Math.PI / 2;
    const steps = Math.round(turnedAngle / (Math.PI / 4));
    return EIGHT_DIRECTIONS[((steps % 8) + 8) % 8];
  }

  public static getConnectionOverlay(connectionType: ConnectionType): Overlay {
    switch (connectionType) {
      case ConnectionType.POWER_OUTPUT:
      case ConnectionType.POWER_INPUT:
        return Overlay.Power;
      case ConnectionType.GAS_INPUT:
      case ConnectionType.GAS_OUTPUT:
        return Overlay.Gas;
      case ConnectionType.LIQUID_INPUT:
      case ConnectionType.LIQUID_OUTPUT:
        return Overlay.Liquid;
      case ConnectionType.LOGIC_INPUT:
      case ConnectionType.LOGIC_OUTPUT:
      case ConnectionType.LOGIC_RIBBON_INPUT:
      case ConnectionType.LOGIC_RIBBON_OUTPUT:
      case ConnectionType.LOGIC_RESET_UPDATE:
      case ConnectionType.LOGIC_CONTROL_INPUT:
        return Overlay.Automation;
      case ConnectionType.SOLID_INPUT:
      case ConnectionType.SOLID_OUTPUT:
        return Overlay.Conveyor;
      // The game draws radbolt ports in its Radiation overlay and nowhere else, for every
      // building that has them, whatever that building's own viewMode.
      case ConnectionType.HIGH_ENERGY_PARTICLE_INPUT:
      case ConnectionType.HIGH_ENERGY_PARTICLE_OUTPUT:
        return Overlay.Radiation;
      default:
        return Overlay.Unknown;
    }
  }

  public static getConnectionName(connectionType: ConnectionType): string {
    switch (connectionType) {
      case ConnectionType.POWER_OUTPUT:
        return 'Power Output';
      case ConnectionType.POWER_INPUT:
        return 'Power Input';
      case ConnectionType.GAS_INPUT:
        return 'Gas Input';
      case ConnectionType.GAS_OUTPUT:
        return 'Gas Output';
      case ConnectionType.LIQUID_INPUT:
        return 'Liquid Input';
      case ConnectionType.LIQUID_OUTPUT:
        return 'Liquid Output';
      case ConnectionType.LOGIC_INPUT:
        return 'Logic Input';
      case ConnectionType.LOGIC_OUTPUT:
        return 'Logic Output';
      case ConnectionType.LOGIC_RIBBON_INPUT:
        return 'Logic Ribbon Input';
      case ConnectionType.LOGIC_RIBBON_OUTPUT:
        return 'Logic Ribbon Output';
      case ConnectionType.LOGIC_RESET_UPDATE:
        return 'Logic Reset Input';
      case ConnectionType.LOGIC_CONTROL_INPUT:
        return 'Logic Control Input';
      case ConnectionType.SOLID_INPUT:
        return 'Conveyor Input';
      case ConnectionType.SOLID_OUTPUT:
        return 'Conveyor Output';
      case ConnectionType.HIGH_ENERGY_PARTICLE_INPUT:
        return 'Radbolt Input';
      case ConnectionType.HIGH_ENERGY_PARTICLE_OUTPUT:
        return 'Radbolt Output';
      default:
        return 'Unknown';
    }
  }

  public static getConnectionSprite(connectionType: UtilityConnection): ConnectionSprite {
    // TODO isInput as boolean
    // Green  : 6BD384
    // Orange : FBB03B

    let connectionSprite: ConnectionSprite;

    connectionSprite = { color: 0xffffff, spriteInfoId: 'electrical_disconnected' };
    if (connectionType.type == ConnectionType.POWER_INPUT)
      connectionSprite = { color: 0xffffff, spriteInfoId: 'electrical_disconnected' };
    if (connectionType.type == ConnectionType.POWER_OUTPUT)
      connectionSprite = { color: 0x6bd384, spriteInfoId: 'electrical_disconnected' };
    if (connectionType.type == ConnectionType.GAS_INPUT)
      connectionSprite = { color: 0xffffff, spriteInfoId: 'input' };
    if (connectionType.type == ConnectionType.GAS_OUTPUT)
      connectionSprite = { color: 0x6bd384, spriteInfoId: 'output' };
    if (connectionType.type == ConnectionType.LIQUID_INPUT)
      connectionSprite = { color: 0xffffff, spriteInfoId: 'input' };
    if (connectionType.type == ConnectionType.LIQUID_OUTPUT)
      connectionSprite = { color: 0x6bd384, spriteInfoId: 'output' };
    if (connectionType.type == ConnectionType.LOGIC_INPUT)
      connectionSprite = { color: 0xffffff, spriteInfoId: 'logicInput' };
    if (connectionType.type == ConnectionType.LOGIC_OUTPUT)
      connectionSprite = { color: 0x6bd384, spriteInfoId: 'logicOutput' };
    if (connectionType.type == ConnectionType.SOLID_INPUT)
      connectionSprite = { color: 0xffffff, spriteInfoId: 'input' };
    if (connectionType.type == ConnectionType.SOLID_OUTPUT)
      connectionSprite = { color: 0x6bd384, spriteInfoId: 'output' };
    if (connectionType.type == ConnectionType.LOGIC_RESET_UPDATE)
      connectionSprite = { color: 0xffffff, spriteInfoId: 'logicResetUpdate' };
    if (connectionType.type == ConnectionType.LOGIC_CONTROL_INPUT)
      connectionSprite = { color: 0xffffff, spriteInfoId: 'logicResetUpdate' };
    if (connectionType.type == ConnectionType.LOGIC_RIBBON_INPUT)
      connectionSprite = { color: 0xffffff, spriteInfoId: 'logic_ribbon_all_in' };
    if (connectionType.type == ConnectionType.LOGIC_RIBBON_OUTPUT)
      connectionSprite = { color: 0xffffff, spriteInfoId: 'logic_ribbon_all_out' };
    if (connectionType.isSecondary) connectionSprite.color = 0xfbb03b;

    // The export writes one radbolt input icon and one output arrow per direction, named by
    // the direction in lower case. The game draws the Up arrow where a building has none.
    // Radbolts are not a network, so the game tints a radbolt port with its "connected"
    // colour always: no disconnected or secondary state.
    if (connectionType.type == ConnectionType.HIGH_ENERGY_PARTICLE_INPUT)
      connectionSprite = {
        color: RADBOLT_INPUT_TINT,
        spriteInfoId: 'legend_high_energy_particles_input',
      };
    if (connectionType.type == ConnectionType.HIGH_ENERGY_PARTICLE_OUTPUT)
      connectionSprite = {
        color: RADBOLT_OUTPUT_TINT,
        spriteInfoId:
          'legend_high_energy_particles_' + (connectionType.direction ?? 'Up').toLowerCase(),
      };

    return connectionSprite;
  }

  // TODO should not be here
  public static getOverlayFromLayer(sceneLayer: ZIndex): Overlay {
    switch (sceneLayer) {
      case ZIndex.NoLayer:
      case ZIndex.Background:
      case ZIndex.Backwall:
        return Overlay.Unknown;
      case ZIndex.Gas:
        return Overlay.Gas;
      case ZIndex.GasConduits:
      case ZIndex.GasConduitBridges:
        return Overlay.Gas;
      case ZIndex.LiquidConduits:
      case ZIndex.LiquidConduitBridges:
        return Overlay.Liquid;
      case ZIndex.SolidConduits:
      case ZIndex.SolidConduitContents:
      case ZIndex.SolidConduitBridges:
        return Overlay.Conveyor;
      case ZIndex.Wires:
      case ZIndex.WireBridges:
      case ZIndex.WireBridgesFront:
        return Overlay.Power;
      case ZIndex.LogicWires:
      case ZIndex.LogicGates:
      case ZIndex.LogicGatesFront:
        return Overlay.Automation;
      case ZIndex.InteriorWall:
      case ZIndex.InteriorWall:
      case ZIndex.GasFront:
      case ZIndex.BuildingBack:
      case ZIndex.Building:
      case ZIndex.BuildingUse:
      case ZIndex.BuildingFront:
      case ZIndex.TransferArm:
      case ZIndex.Ore:
      case ZIndex.Creatures:
      case ZIndex.Move:
      case ZIndex.Front:
      case ZIndex.GlassTile:
      case ZIndex.Liquid:
      case ZIndex.Ground:
      case ZIndex.TileMain:
      case ZIndex.TileFront:
      case ZIndex.FXFront:
      case ZIndex.FXFront2:
      case ZIndex.SceneMAX:
        return Overlay.Base;
      default:
        return Overlay.Base;
    }
  }
}
