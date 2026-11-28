export declare const PREVIEW_RENDER_VERSION = 5;
export type PreviewImageVariant = 'card.webp' | 'hero.webp' | 'og.png';
/**
 * The immutable url of one preview variant: it changes whenever the blueprint
 * is modified or the render version moves, and at no other time.
 */
export declare function previewImageUrl(blueprintId: string | undefined, variant: PreviewImageVariant, modifiedAt: Date | string | number | null | undefined): string;
//# sourceMappingURL=preview-url.d.ts.map