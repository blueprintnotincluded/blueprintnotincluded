import { Vector2 } from './vector2';
import { ConnectionType } from './enums/connection-type';
import { Overlay } from './enums/overlay';
import { ZIndex } from './enums/z-index';
import { BlueprintItem } from './blueprint/blueprint-item';
export interface UtilityConnection {
    type: ConnectionType;
    offset: Vector2;
    isSecondary: boolean;
    direction?: string;
}
export interface UtilityConnectionTracker {
    utilityConnection: UtilityConnection;
    blueprintItem: BlueprintItem;
}
export declare class ConnectionSprite {
    spriteInfoId: string;
    color: number;
}
export declare const RADBOLT_INPUT_TINT = 16777215;
export declare const RADBOLT_OUTPUT_TINT = 7066500;
export declare const EIGHT_DIRECTIONS: readonly ["Up", "UpLeft", "Left", "DownLeft", "Down", "DownRight", "Right", "UpRight"];
export declare class ConnectionHelper {
    static isRadbolt(connectionType: ConnectionType): boolean;
    static getConnectionIconScale(connectionType: ConnectionType): number;
    static transformEightDirection(direction: string, transform: (v: Vector2) => Vector2): string;
    static getConnectionOverlay(connectionType: ConnectionType): Overlay;
    static getConnectionName(connectionType: ConnectionType): string;
    static getConnectionSprite(connectionType: UtilityConnection): ConnectionSprite;
    static getOverlayFromLayer(sceneLayer: ZIndex): Overlay;
}
//# sourceMappingURL=utility-connection.d.ts.map