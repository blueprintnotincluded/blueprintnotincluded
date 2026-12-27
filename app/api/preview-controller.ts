import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { BlueprintModel } from './models/blueprint';
import { BlueprintVersionModel } from './models/blueprint-version';
import {
  PreviewImageService,
  PreviewRenderData,
  PreviewVariant,
  PREVIEW_RENDER_VERSION,
  PREVIEW_VARIANTS,
} from './services/preview-image-service';
import { optionalViewer } from './utils/optionalViewer';
import { canViewBlueprint } from './utils/blueprint-visibility';

const DRAFT_CACHE_CONTROL = 'private, no-store';
const REVALIDATE_CACHE_CONTROL = 'public, max-age=300';

// Serves the server-rendered preview derivatives:
//   GET /api/blueprints/:id/preview/card.webp
//   GET /api/blueprints/:id/preview/hero.webp
//   GET /api/blueprints/:id/preview/og.png
// Falls back to the legacy client-generated thumbnail stored on the document
// when rendering is unavailable (disabled, worker failure, empty blueprint).
export class PreviewController {
  constructor() {
    this.getPreview = this.getPreview.bind(this);
  }

  public async getPreview(req: Request, res: Response) {
    const id = String(req.params.id);
    const variant = req.params.variant as PreviewVariant;

    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).send();
    if (!PREVIEW_VARIANTS.includes(variant)) return res.status(404).send();

    try {
      const blueprint = await BlueprintModel.model
        .findOne({ _id: id, deletedAt: null })
        .select('modifiedAt thumbnail owner isPublished')
        .lean();
      if (!blueprint || !canViewBlueprint(blueprint, optionalViewer(req))) {
        return res.status(404).send();
      }
      const isDraft = blueprint.isPublished === false;

      const modifiedAt = blueprint.modifiedAt ?? null;

      // The render version is part of the tag: without it, a bump re-renders
      // the image but every cache that already holds the old one (Cloudflare,
      // browsers) revalidates, gets a 304 and keeps serving the old bytes.
      const etag = `"${id}-${modifiedAt ? new Date(modifiedAt).getTime() : 0}-v${PREVIEW_RENDER_VERSION}-${variant}"`;
      if (req.headers['if-none-match'] === etag) {
        res.set({ ETag: etag });
        return res.status(304).end();
      }

      const result = await PreviewImageService.instance.getVariant(id, modifiedAt, variant, () =>
        PreviewController.loadRenderData(id)
      );

      // Versioned urls (?v=<modifiedAt millis>) are immutable; bare urls
      // stay revalidatable so edits show up promptly through Cloudflare.
      // Draft previews are only ever served to owner/admin and must never be
      // held by Cloudflare or any shared cache.
      const cacheControl = isDraft
        ? DRAFT_CACHE_CONTROL
        : req.query.v
          ? 'public, max-age=31536000, immutable'
          : REVALIDATE_CACHE_CONTROL;

      if (result) {
        res.set({ 'Content-Type': result.contentType, 'Cache-Control': cacheControl, ETag: etag });
        return res.send(result.buffer);
      }

      // Legacy fallback: the stored save-time thumbnail (always PNG). It stands
      // in for a render that may succeed a minute from now (a full queue right
      // after a version bump), so even a versioned url keeps it only briefly,
      // and it never carries the render's tag: a match on that is answered 304
      // above, before a render is tried. Express tags it by its bytes instead.
      if (blueprint.thumbnail) {
        const base64 = blueprint.thumbnail.replace(/^data:image\/(png|jpeg|jpg);base64,/, '');
        res.set({
          'Content-Type': 'image/png',
          'Cache-Control': isDraft ? DRAFT_CACHE_CONTROL : REVALIDATE_CACHE_CONTROL,
        });
        return res.send(Buffer.from(base64, 'base64'));
      }

      return res.status(404).send();
    } catch (err) {
      console.log('Preview serve error');
      console.log(err);
      return res.status(500).send();
    }
  }

  // What the blueprint currently renders as: the current version's data when
  // one is set (a restore points currentVersionId at an older version without
  // rewriting the Blueprint's cached `data`), else the cached `data` for
  // documents predating versioning — the lean twin of resolveCurrentData.
  // Public: the preview backfill script feeds the render queue with it too.
  //
  // The rocket-interior choice rides along as `rocketInterior` on the render
  // data (PreviewRenderData): it lives on the blueprint document, not in
  // `data`, but the worker draws from it, and a save that changes it bumps
  // modifiedAt, which is what makes the cached variants stale.
  public static async loadRenderData(id: string): Promise<PreviewRenderData | null> {
    const doc = await BlueprintModel.model
      .findById(id)
      .select('data currentVersionId rocketInterior rocketInteriorOrigin')
      .lean();
    if (doc == null) return null;
    const facade = {
      rocketInterior: doc.rocketInterior ?? null,
      rocketInteriorOrigin: doc.rocketInteriorOrigin ?? null,
    };
    if (doc.currentVersionId != null) {
      const version = await BlueprintVersionModel.model
        .findById(doc.currentVersionId)
        .select('data')
        .lean();
      if (version?.data != null) return { ...version.data, ...facade };
    }
    return doc.data != null ? { ...doc.data, ...facade } : null;
  }
}
