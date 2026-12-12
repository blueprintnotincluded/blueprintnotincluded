export interface ThresholdSensorSpec {
    label: string;
    unitSuffix: string;
    displayScale: number;
    displayOffset: number;
    storedMin: number;
    storedMax: number;
    step: number;
    decimals: number;
    defaultThreshold: number;
    defaultActivateAbove: boolean;
}
export declare const THRESHOLD_SENSORS: Record<string, ThresholdSensorSpec>;
export declare function thresholdSensorSpec(prefabId: string): ThresholdSensorSpec | undefined;
export interface ExportedThresholdSwitch {
    storedUnit?: string;
    rangeMin: number;
    rangeMax: number;
    defaultThreshold: number;
    defaultActivateAbove: boolean;
    valueName?: string;
}
type UnitDisplay = Pick<ThresholdSensorSpec, 'label' | 'unitSuffix' | 'displayScale' | 'displayOffset' | 'step' | 'decimals'>;
export declare const STORED_UNIT_DISPLAY: Record<string, UnitDisplay>;
export declare function thresholdSpecWithExport(prefabId: string, exported: ExportedThresholdSwitch | undefined): ThresholdSensorSpec | undefined;
export {};
//# sourceMappingURL=threshold-sensors.d.ts.map