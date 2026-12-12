import { BSpriteInfo } from './b-sprite-info';
import { BSpriteModifier } from './b-sprite-modifier';
import { UtilityConnection } from '../utility-connection';
import { Overlay } from '../enums/overlay';
import { PermittedRotations } from '../enums/permitted-rotations';
import { BUiScreen } from '../b-export/b-ui-screen';
import { Vector2 } from '../vector2';
import { ZIndex } from '../enums/z-index';
import { BuildLocationRule } from '../enums/build-location-rule';
import { AreaOfEffect } from '../area-of-effect';
export interface BIconPart {
    name: string;
    rect: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
    hideWhenConnected?: 'left' | 'right' | 'up' | 'down';
}
export declare class BBuilding {
    name: string;
    prefabId: string;
    isTile: boolean;
    isFoundation: boolean;
    isUtility: boolean;
    isBridge: boolean;
    sizeInCells: Vector2;
    sceneLayer: ZIndex;
    viewMode: Overlay;
    backColor: number;
    frontColor: number;
    kanimPrefix: string;
    textureName: string;
    uiImage: string;
    spriteInfos: BSpriteInfo[];
    spriteModifiers: BSpriteModifier[];
    utilities: UtilityConnection[];
    areasOfEffect?: AreaOfEffect[];
    materialCategory: string[];
    materialMass: number[];
    uiScreens: BUiScreen[];
    sprites: BSpriteGroup;
    dragBuild: boolean;
    deprecated: boolean;
    debugOnly: boolean;
    objectLayer: number;
    permittedRotations: PermittedRotations;
    buildLocationRule: BuildLocationRule;
    dlcIds: string[];
    roomTags: string[];
    tileableLeftRight: boolean;
    tileableTopBottom: boolean;
    connectionSprites: boolean;
    connectionScale: Vector2;
    uiImageRect?: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
    iconParts?: BIconPart[];
    mod?: string;
    modTitle?: string;
    attachableTo?: string;
    attachablePosition?: {
        x: number;
        y: number;
    };
    attachPoints?: BuildingAttachPoint[];
    rocketModule?: RocketModuleInfo;
    settings?: BuildingSettingsInfo;
}
export declare const BUILDING_DEFAULTS: {
    readonly isTile: false;
    readonly isFoundation: false;
    readonly isUtility: false;
    readonly isBridge: false;
    readonly dragBuild: false;
    readonly deprecated: false;
    readonly debugOnly: false;
    readonly backColor: 16777215;
    readonly sizeInCells: {
        readonly x: 1;
        readonly y: 1;
    };
    readonly sceneLayer: ZIndex.Building;
    readonly objectLayer: 1;
    readonly permittedRotations: PermittedRotations.Unrotatable;
    readonly viewMode: Overlay.Base;
    readonly buildLocationRule: BuildLocationRule.Anywhere;
    readonly tileableLeftRight: false;
    readonly tileableTopBottom: false;
    readonly connectionSprites: false;
    readonly connectionScale: {
        readonly x: 1;
        readonly y: 1;
    };
    readonly dlcIds: readonly [];
    readonly roomTags: readonly [];
    readonly utilities: readonly [];
    readonly uiScreens: readonly [];
    readonly sprites: {
        readonly groupName: "all sprites";
        readonly spriteNames: readonly [];
    };
    readonly materialCategory: readonly [];
    readonly materialMass: readonly [];
};
export type BBuildingStored = Partial<BBuilding> & Pick<BBuilding, 'prefabId'>;
export declare function packBuilding(building: BBuilding): BBuildingStored;
export declare function unpackBuilding(stored: BBuildingStored): BBuilding;
export interface BuildingSettingsInfo {
    prioritizable?: true;
    userNameable?: true;
    door?: {
        doorType: string;
        hasComplexUserControls: boolean;
        allowAutoControl: boolean;
    };
    valve?: {
        conduitType: string;
        maxFlow: number;
    };
    limitValve?: {
        conduitType: string;
        maxLimitKg: number;
        displayUnitsInsteadOfMass: boolean;
    };
    userControlledCapacity?: {
        minCapacity: number;
        maxCapacity: number;
        wholeValues: boolean;
        units: string;
        source: string;
    };
    thresholdSwitch?: {
        storedUnit?: string;
        rangeMin: number;
        rangeMax: number;
        defaultThreshold: number;
        defaultActivateAbove: boolean;
        valueName?: string;
    };
    filterable?: {
        elementState: string;
    };
    spaceHeater?: {
        minPowerWatts: number;
        maxPowerWatts: number;
        defaultPowerWatts: number;
        sliderShown: boolean;
    };
    activationRange?: {
        minValue: number;
        maxValue: number;
        wholeNumbers: boolean;
        defaultActivateValue: number;
        defaultDeactivateValue: number;
        activateLabel?: string;
        deactivateLabel?: string;
    };
    turboMode?: {
        defaultOn: boolean;
        powerWatts: number;
        turboPowerWatts: number;
    };
    suitLocker?: {
        defaultIsConfigured: boolean;
        defaultIsWaitingForSuit: boolean;
    };
    receptacle?: BuildingReceptacleInfo;
}
export interface BuildingReceptacleInfo {
    type: string;
    direction: string;
    rotatable: boolean;
    plantedWild?: true;
    acceptedEntities?: string[];
    acceptsAllItemsExcept?: string[];
}
export interface BuildingAttachPoint {
    offset: {
        x: number;
        y: number;
    };
    tag: string;
}
export declare const ROCKET_ATTACH_TAG = "Rocket";
export interface RocketModuleInfo {
    burden: number;
    enginePower: number;
    fuelKilogramPerDistance: number;
    buildConditions: string[];
    engineMaxHeight?: number;
}
export declare class BSpriteGroup {
    groupName: string;
    spriteNames: string[];
    constructor(groupName: string);
    static clone(original: BSpriteGroup): BSpriteGroup;
}
//# sourceMappingURL=b-building.d.ts.map