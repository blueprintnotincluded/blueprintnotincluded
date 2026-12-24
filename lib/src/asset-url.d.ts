/** The current hash of the directory an `assets/<dir>/...` path is in, or null. */
export declare function assetVersionFor(url: string): string | null;
/**
 * `url` with its directory's version appended, for a path in one of the
 * versioned art directories; any other url (a data: or blob: url, an api route,
 * one that already has a query) comes back unchanged.
 */
export declare function versionedAssetUrl(url: string): string;
export declare function versionedAssetUrl(url: string | null | undefined): string | null | undefined;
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
export declare function canvasArtUrl(url: string): string;
//# sourceMappingURL=asset-url.d.ts.map