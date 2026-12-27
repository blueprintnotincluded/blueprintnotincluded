// The server-rendered preview images (app/api/services/preview-image-service.ts)
// and the urls every page uses for them.

// Bumped whenever the render pipeline's output changes in a way stored images
// can't reflect, so every blueprint re-renders once. Each cache keys on it:
// the Mongo rows (renderVersion), the server's disk cache (its directory), the
// ETag, and the url below, whose `?v=` the server marks immutable for a year.
// Without it in the url, Cloudflare and browsers keep the old image no matter
// what the server re-renders.
// 3: dig commands are drawn — every captured blueprint carries them, so its
// stored preview is out of date even though the blueprint itself is not.
// 4: connectables and the fire pole. The 2026-10-18 import corrected the
// connection-sprite scale (a transit tube drew at under half size, as separate
// chunks) without a bump, so images rendered before it kept the old picture;
// and a column of fire poles is now one pole.
// 5: the Open Graph image sits on the board ground and cell grid instead of
// plain white.
// 6: skins and artworks. A building whose blueprint stores a skin
// (`BuildingFacade`) or an artwork (`Artable`) is drawn wearing it; images
// rendered before drew the building's own icon.
// 7: card.webp is cropped to the build (480x300) instead of being the square
// frame scaled down. The hero and the Open Graph image are unchanged, but all
// three variants of a blueprint share one version.
// 8: Planning Tool shapes are drawn.
// 9: a rocket background no longer draws a control station of its own.
export const PREVIEW_RENDER_VERSION = 9;

export type PreviewImageVariant = 'card.webp' | 'hero.webp' | 'og.png';

/**
 * The immutable url of one preview variant: it changes whenever the blueprint
 * is modified or the render version moves, and at no other time.
 */
export function previewImageUrl(
  blueprintId: string | undefined,
  variant: PreviewImageVariant,
  modifiedAt: Date | string | number | null | undefined
): string {
  const modified = modifiedAt ? new Date(modifiedAt).getTime() : 0;
  return `/api/blueprints/${blueprintId}/preview/${variant}?v=${modified}.${PREVIEW_RENDER_VERSION}`;
}
