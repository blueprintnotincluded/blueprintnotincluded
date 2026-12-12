export interface BExport2024Meta {
    buildVersion: number;
    dlcs: string[];
    ExportFileName: string;
    DatabaseDirName: string;
}
export interface BTag2024 {
    Name: string;
    IsValid: boolean;
}
export interface BKPrefabID2024 {
    name: string;
    nameString: string;
    SaveLoadTag: BTag2024;
    PrefabTag: BTag2024;
    defaultLayer: number;
    tags: BTag2024[] | string | null;
    requiredDlcIds: string[] | string | null;
    forbiddenDlcIds: string[] | string | null;
}
export interface BBuildingDef2024 {
    name: string;
    nameString: string;
    kPrefabID?: BKPrefabID2024;
    tags: BTag2024[] | null;
    widthInCells: number;
    heightInCells: number;
    materialCategory: string[] | null;
    materialMass: number[] | null;
    isFoundation: boolean;
    isKAnimTile: boolean;
    isUtility: boolean;
    dragBuild: boolean;
    deprecated?: boolean;
    debugOnly?: boolean;
    buildLocationRule: number;
    permittedRotations: number;
    sceneLayer: number;
    objectLayer: number;
    viewMode: string | null;
    defaultAnimState: string;
    uiSpriteName: string | null;
    uiImageRect?: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
    utilities?: BUtilityConnection2024[];
    areasOfEffect?: import('../area-of-effect').AreaOfEffect[];
    energyGenerator?: unknown;
    conduitConsumer?: unknown;
    conduitDispenser?: unknown;
    plantablePlot?: unknown;
    elementConverters?: unknown[];
    elementConsumers?: unknown[];
    passiveElementConsumers?: unknown[];
    storage?: unknown;
    battery?: unknown;
    showInBuildMenu?: boolean;
    isRocketModule?: true;
    attachableTo?: string;
    attachablePosition?: {
        x: number;
        y: number;
    };
    attachPoints?: {
        offset: {
            x: number;
            y: number;
        };
        tag: string;
    }[];
    moduleBuildConditions?: string[];
    rocketModulePerformance?: {
        burden: number;
        enginePower: number;
        fuelKilogramPerDistance: number;
    };
    rocketEngineCluster?: {
        maxHeight: number;
    } | null;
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
    blueprintDataKeys?: string[];
    thresholdSwitch?: {
        storedUnit?: string;
        rangeMin: number;
        rangeMax: number;
        defaultThreshold: number;
        defaultActivateAboveThreshold: boolean;
        titleKey?: string;
        valueNameKey?: string;
    };
    filterable?: {
        elementState: string;
        defaultSelectedTag?: string;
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
        activateLabelKey?: string;
        deactivateLabelKey?: string;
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
    treeFilterable?: {
        storageFilters?: string[] | null;
        onlyFetchMarkedItems?: boolean;
        addedAtSpawn?: boolean;
    } | null;
    receptacle?: {
        type: string;
        depositTags?: string[];
        direction: string;
        rotatable: boolean;
        requiredTag?: string;
        plantedWild?: boolean;
        acceptedEntities?: string[];
    };
    mod?: string;
    modTitle?: string;
    offlineMerged?: true;
}
export interface BUtilityConnection2024 {
    offset: {
        x: number;
        y: number;
    };
    type: string;
    isSecondary: boolean;
    direction?: string;
}
export interface BBuildingSubcategoryPair2024 {
    Key: string;
    Value: string;
}
export interface BBuildMenuCategory2024 {
    category: number;
    categoryName: string;
    categoryIcon: string;
}
export interface BBuildingFile2024 extends BExport2024Meta {
    bBuildingDefList: BBuildingDef2024[];
    buildMenuCategories: BBuildMenuCategory2024[];
    buildingAndSubcategoryDataPairs: {
        [categoryName: string]: BBuildingSubcategoryPair2024[];
    };
    roomConstraintTags?: BTag2024[] | null;
    requiredSkillPerkMap?: unknown;
    mods?: {
        id: string;
        title: string;
        buildings: string[];
    }[];
    modMergeInfo?: unknown;
    rocketModuleMenu?: string[];
    utilityIndicators?: string[];
}
export interface BElement2024 {
    name: string;
    id: string;
    tag: number;
    oreTags: string[] | null;
    state: string;
    buildMenuSort: number;
    materialCategory: string;
    color: number;
    conduitColor: number;
    uiColor: number;
    maxMass: number;
    defaultMass: number;
    defaultTemperature: number;
    lowTemp: number;
    highTemp: number;
}
export interface BElementsFile2024 extends BExport2024Meta {
    elementTable: {
        [decimalSimHash: string]: BElement2024;
    };
}
export interface BColor2024 {
    r: number;
    g: number;
    b: number;
    a: number;
}
export interface BUiSpriteInfo2024 {
    id: string;
    name: string;
    spriteName: string;
    textureName: string;
    color: BColor2024;
}
export interface BUiSpriteInfoFile2024 extends BExport2024Meta {
    uiSpriteInfos: {
        [prefabTag: string]: BUiSpriteInfo2024;
    };
}
export type BPoStringSection2024 = {
    [stringId: string]: string;
};
export interface BPoStringFile2024 extends BExport2024Meta {
    [category: string]: BPoStringSection2024 | string | string[] | number;
}
export interface BGeyser2024 {
    id: string;
    anim: string;
    width: number;
    height: number;
    nameStringKey: {
        String: string;
        Hash: number;
    };
    descStringKey: {
        String: string;
        Hash: number;
    };
    geyserType: {
        shape: number;
        requiredDlcIds: string[] | null;
        forbiddenDlcIds: string[] | null;
    } | null;
    isGenericGeyser: boolean;
}
export interface BGeyserFile2024 extends BExport2024Meta {
    geysers: BGeyser2024[];
}
export interface BEntity2024 {
    name: string;
    nameString: string;
    kPrefabID: {
        name: string;
        tags: {
            Name: string;
            IsValid: boolean;
        }[] | null;
        requiredDlcIds: string[] | null;
        forbiddenDlcIds: string[] | null;
    } | null;
    kBoxCollider2D: {
        x: number;
        y: number;
    } | null;
    width?: number;
    height?: number;
    footprintOffset?: {
        x: number;
        y: number;
    };
}
export interface BEntitiesFile2024 extends BExport2024Meta {
    entities: BEntity2024[];
}
export interface BItem2024 {
    name: string;
    nameString: string;
    plantableSeed?: {
        plantId: string;
        direction?: string;
    } | null;
}
export interface BItemsFile2024 extends BExport2024Meta {
    eggs: (BItem2024 | null)[] | null;
    seeds: (BItem2024 | null)[] | null;
}
interface BPermit2024 {
    id: string;
    prefabId: string;
    name: string;
    sprite: string | null;
    image?: string;
    imageRect?: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
}
export type BBuildingFacade2024 = BPermit2024;
export interface BArtableStage2024 extends BPermit2024 {
    quality: string | null;
}
export interface BBuildingFacadesFile2024 extends BExport2024Meta {
    facades: BBuildingFacade2024[];
}
export interface BArtableStagesFile2024 extends BExport2024Meta {
    stages: BArtableStage2024[];
}
export {};
//# sourceMappingURL=b-export-2024.d.ts.map