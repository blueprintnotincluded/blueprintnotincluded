export type RecordDefaults = {
    readonly [field: string]: unknown;
};
export declare function jsonEqual(a: unknown, b: unknown): boolean;
export declare function omitDefaults<T extends object>(record: T, defaults: RecordDefaults): Partial<T>;
export declare function fillDefaults<T>(record: Partial<T>, defaults: RecordDefaults): T;
//# sourceMappingURL=record-defaults.d.ts.map