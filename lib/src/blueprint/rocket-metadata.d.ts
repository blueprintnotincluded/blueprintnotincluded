import { BniBlueprint } from '../io/bni/bni-blueprint';
import type { RocketInteriorCell, RocketInteriorModule } from './rocket-interior';
export declare const ROCKET_METADATA_KEY: string;
export declare const ROCKET_SCHEMA_VERSION = 1;
export interface RocketInteriorChoice {
    module: RocketInteriorModule;
    origin: RocketInteriorCell | null;
}
export declare function decodeRocketInterior(metadata: Record<string, string> | null | undefined): RocketInteriorChoice | null;
export declare function encodeRocketInterior(metadata: Record<string, string> | null | undefined, rocket: RocketInteriorChoice | null | undefined): Record<string, string> | undefined;
export declare function withRocketInterior(file: BniBlueprint, rocket: RocketInteriorChoice | null, savedOrigin?: RocketInteriorCell | null): BniBlueprint | null;
export declare function movedRocket(rocket: RocketInteriorChoice | null | undefined, offset: RocketInteriorCell | null): RocketInteriorChoice | null;
//# sourceMappingURL=rocket-metadata.d.ts.map