import { ASSET_VERSIONS } from './generated/asset-versions';

// Art urls the browser loads carry their directory's content hash, so a file
// that changes gets a new url and one that doesn't keeps its cached copy. The
// hashes come from frontend/scripts/build-asset-versions.js; the server reads the
// same table to decide which urls it may serve immutable (app/static-controller.ts).
//
// The lib helpers (iconUrl, thumbUrl, imageUrl, ...) keep returning bare paths:
// the server and the batch scripts read the same paths from disk, and a `?v=`
// there would name no file. The browser adds the version where it loads an
// image: DrawPixi.getNewBaseTexture for the canvas, the `assetUrl` pipe for <img>.

const ASSET_DIR = /^\/?assets\/([^/]+)\//;

/** The current hash of the directory an `assets/<dir>/...` path is in, or null. */
export function assetVersionFor(url: string): string | null {
  const match = ASSET_DIR.exec(url);
  if (match == null) return null;
  return Object.prototype.hasOwnProperty.call(ASSET_VERSIONS, match[1])
    ? ASSET_VERSIONS[match[1]]
    : null;
}

/**
 * `url` with its directory's version appended, for a path in one of the
 * versioned art directories; any other url (a data: or blob: url, an api route,
 * one that already has a query) comes back unchanged.
 */
export function versionedAssetUrl(url: string): string;
export function versionedAssetUrl(url: string | null | undefined): string | null | undefined;
export function versionedAssetUrl(url: string | null | undefined): string | null | undefined {
  if (url == null || url.includes('?')) return url;
  const version = assetVersionFor(url);
  return version == null ? url : `${url}?v=${version}`;
}

const FLAT_ICON = /^(\/?assets\/)ui_image\/([^/?]+)\.png$/;
const CONNECTION_SPRITE = /^(\/?assets\/)connection_sprites\/([^/?]+\/[^/?]+)\.png$/;

/**
 * The editor's rendition of a piece of game art (app/api/batch/canvas-art.ts):
 * `assets/ui_image/<name>.png` becomes `assets/ui_canvas/<name>.webp`, the same
 * art capped at the 128 px per cell the canvas can draw, and
 * `assets/connection_sprites/<id>/<mask>.png` becomes
 * `assets/connection_canvas/<id>/<mask>.webp`, the same pixels in a smaller
 * file. Any other url comes back unchanged. Only the browser's canvas calls it
 * (DrawPixi): the server preview draws from the full art, which is why the
 * helpers that build these urls do not change.
 */
export function canvasArtUrl(url: string): string {
  const icon = FLAT_ICON.exec(url);
  if (icon != null) return `${icon[1]}ui_canvas/${icon[2]}.webp`;
  const sprite = CONNECTION_SPRITE.exec(url);
  if (sprite != null) return `${sprite[1]}connection_canvas/${sprite[2]}.webp`;
  return url;
}
