/** The current hash of the directory an `assets/<dir>/...` path is in, or null. */
export declare function assetVersionFor(url: string): string | null;
/**
 * `url` with its directory's version appended, for a path in one of the
 * versioned art directories; any other url (a data: or blob: url, an api route,
 * one that already has a query) comes back unchanged.
 */
export declare function versionedAssetUrl(url: string): string;
export declare function versionedAssetUrl(url: string | null | undefined): string | null | undefined;
//# sourceMappingURL=asset-url.d.ts.map