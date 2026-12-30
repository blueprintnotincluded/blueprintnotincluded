import { BniBlueprint } from '../io/bni/bni-blueprint';
import { applySanitizeOffset, modSanitizeOffset } from './bpv2-sanitize';
import { isRocketInteriorCell, isRocketInteriorModule } from './rocket-interior';
import type { RocketInteriorCell, RocketInteriorModule } from './rocket-interior';
import {
  BNI_METADATA_NAMESPACE,
  decodeTerrainFeatures,
  encodeTerrainFeatures,
} from './terrain-metadata';

// The rocket interior <-> the BlueprintsV2 `metadata` block, so that a file
// downloaded from the site opens with its rocket in the same place. The rules
// of that block (flat, string values, foreign keys kept) are in
// terrain-metadata.ts.

export const ROCKET_METADATA_KEY = BNI_METADATA_NAMESPACE + '/rocket';

// Bump only for a breaking change. Readers ignore a version they don't know.
export const ROCKET_SCHEMA_VERSION = 1;

export interface RocketInteriorChoice {
  module: RocketInteriorModule;
  // Where the hull's template origin sits, in the same space as `buildings`.
  // null = chosen without a position: whoever opens the file works it out.
  origin: RocketInteriorCell | null;
}

// Never throws: anything that is not a rocket we understand reads as none.
export function decodeRocketInterior(
  metadata: Record<string, string> | null | undefined
): RocketInteriorChoice | null {
  const encoded = metadata?.[ROCKET_METADATA_KEY];
  if (typeof encoded !== 'string' || encoded === '') return null;

  let payload: any;
  try {
    payload = JSON.parse(encoded);
  } catch (error) {
    console.log(`Ignoring unparseable ${ROCKET_METADATA_KEY} metadata:`, error);
    return null;
  }
  const version = payload?.v;
  if (!Number.isInteger(version) || version < 1 || version > ROCKET_SCHEMA_VERSION) {
    console.log(`Ignoring ${ROCKET_METADATA_KEY} metadata: unsupported version ${version}`);
    return null;
  }
  if (!isRocketInteriorModule(payload.module)) {
    console.log(`Ignoring ${ROCKET_METADATA_KEY} metadata: unknown module ${payload.module}`);
    return null;
  }

  const origin = { x: payload.x, y: payload.y };
  return { module: payload.module, origin: isRocketInteriorCell(origin) ? origin : null };
}

// Returns a new dictionary with every other key as it was, or undefined when
// nothing is left to write. No rocket deletes our key.
export function encodeRocketInterior(
  metadata: Record<string, string> | null | undefined,
  rocket: RocketInteriorChoice | null | undefined
): Record<string, string> | undefined {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata ?? {}))
    if (key !== ROCKET_METADATA_KEY && typeof value === 'string') result[key] = value;

  if (rocket != null)
    result[ROCKET_METADATA_KEY] = JSON.stringify({
      v: ROCKET_SCHEMA_VERSION,
      module: rocket.module,
      ...(rocket.origin != null ? { x: rocket.origin.x, y: rocket.origin.y } : {}),
    });

  return Object.keys(result).length > 0 ? result : undefined;
}

// An imported file, told about the rocket chosen since. Everything else in it
// is kept, buildings of unknown mods included, which a file generated from the
// parsed blueprint would lose. Returns null when the file already says this,
// so that the caller serves it untouched.
//
// `savedOrigin` is for a file the site stored: the origin saved along with it.
// Writing the rocket may have moved that file out of the negative cells, while
// the blueprint and its origin stayed there. The file alone cannot tell, but
// its own origin against the saved one gives the move, and `rocket` follows it.
export function withRocketInterior(
  file: BniBlueprint,
  rocket: RocketInteriorChoice | null,
  savedOrigin?: RocketInteriorCell | null
): BniBlueprint | null {
  const current = decodeRocketInterior(file.metadata);
  if (current?.origin != null && savedOrigin != null)
    rocket = movedRocket(rocket, {
      x: current.origin.x - savedOrigin.x,
      y: current.origin.y - savedOrigin.y,
    });
  if (
    current?.module === rocket?.module &&
    current?.origin?.x === rocket?.origin?.x &&
    current?.origin?.y === rocket?.origin?.y
  )
    return null;

  const result: BniBlueprint = JSON.parse(JSON.stringify(file));
  // As in toBniBlueprint: the mod moves everything but `metadata` out of the
  // negative cells, so that is done here and the metadata follows. Not for a
  // rocket without a position: nothing has to follow, and a file moved without
  // one written in it could not be told from one that never was.
  const offset = rocket?.origin != null ? modSanitizeOffset(result) : null;
  if (offset != null) {
    applySanitizeOffset(result, offset);
    const terrain = decodeTerrainFeatures(result.metadata);
    if (terrain.length > 0)
      result.metadata = encodeTerrainFeatures(
        result.metadata,
        terrain.map(feature => ({
          ...feature,
          x: feature.x + offset.x,
          y: feature.y + offset.y,
        }))
      );
  }
  const metadata = encodeRocketInterior(result.metadata, movedRocket(rocket, offset));
  if (metadata != null) {
    result.metadata = metadata;
    result.blueprintVersion = Math.max(result.blueprintVersion ?? 0, 3);
  } else delete result.metadata;
  return result;
}

// The same rocket after the blueprint moved by `offset`.
export function movedRocket(
  rocket: RocketInteriorChoice | null | undefined,
  offset: RocketInteriorCell | null
): RocketInteriorChoice | null {
  if (rocket == null) return null;
  if (rocket.origin == null || offset == null) return rocket;
  return {
    module: rocket.module,
    origin: { x: rocket.origin.x + offset.x, y: rocket.origin.y + offset.y },
  };
}
