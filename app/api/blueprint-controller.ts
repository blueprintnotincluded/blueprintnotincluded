import { Request, Response } from 'express';
import { BlueprintModel, Blueprint, thumbnailTypeOf } from './models/blueprint';
import {
  MdbBlueprint,
  BlueprintResponse,
  BlueprintListItem,
  BlueprintListResponse,
  BlueprintFacetsResponse,
  RelatedBlueprintsResponse,
  BlueprintRate,
  BlueprintRateResponse,
  //   Vector2,
  //   CameraService,
  //   Overlay,
  //   ImageSource,
  BlueprintDelete,
  CATEGORIES,
  SUBCATEGORIES,
  RESEARCH_TIERS,
  ROCKET_INTERIOR_MODULES,
  RocketInteriorModule,
  RocketInteriorCell,
  isRocketInteriorModule,
  isRocketInteriorCell,
  RAW_SOURCE_FORMATS,
  RawSourceFormat,
  validateBlueprintName,
  resolveContentLocale,
  normalizeContentLocale,
} from '../../lib/index';
import { Blueprint as sharedBlueprint, BlueprintDetailsResponse } from '../../lib/index';
import { computeHotScore } from '../../lib/index';
import { UserModel, UserJwt } from './models/user';
import { CommentModel } from './models/comment';
import { BlueprintRatingModel } from './models/blueprint-rating';
import { NotificationController } from './notification-controller';
import { BookmarkController } from './bookmark-controller';
import { BatchUtils } from './batch/batch-utils';
import { apiError } from './utils/apiError';
import { isObjectIdString } from './utils/object-id';
import { optionalViewer } from './utils/optionalViewer';
import { canViewBlueprint, ownerIdOf } from './utils/blueprint-visibility';
import { attachmentDisposition } from './utils/content-disposition';
import { BlueprintEventService } from './services/blueprint-event-service';
import { BlueprintCounterService, CounterKind } from './services/blueprint-counter-service';
import {
  ensureCurrentVersion,
  resolveCurrentData,
  syncCurrentVersion,
} from './services/blueprint-version-service';
import { PreviewImageService } from './services/preview-image-service';
import { summarizeStoredBlueprint, summaryCacheKey } from './services/blueprint-summary-service';
import { runInBackground } from './services/background-tasks';
import { deriveRooms } from './services/room-derivation-service';
import { deriveMods } from './services/mod-derivation-service';
import { deriveDlcs } from './services/dlc-derivation-service';
import { dropDuplicateBuildings } from './services/duplicate-buildings-service';
import { detectLanguage } from './services/language-detection-service';
import { TranslationService } from './services/translation-service';
import {
  upsertSearchRow,
  syncMachineTitle,
  syncSearchRowStatus,
} from './services/search-index-service';
import {
  resolveTitles,
  resolveOneTitle,
  titleFields,
  titleSourceOf,
  ResolvedTitleMap,
} from './services/title-resolution-service';
import {
  collapseClusters,
  SearchMatch,
  searchBlueprints,
  searchV2Enabled,
} from './services/search-service';
import {
  parseBlueprintFilters,
  resolveRatedByIds,
  buildBlueprintFilter,
  buildFacetBaseFilter,
  buildFacetDimensionMatch,
  PUBLISHED_FILTER,
  ParsedBlueprintFilters,
} from './services/blueprint-filter-service';
import { isLegacyArchiveUser } from './legacy-archive';
import { archivePickIds } from './services/archive-picks-service';
import { facetsCache, facetsCacheKey } from './services/facets-cache';
import { facetRows, facetRowsCanAnswer } from './services/facet-rows-service';
import mongoose from 'mongoose';
import { refuseIfDeletedMeanwhile } from './middleware/active-account';

export { PUBLISHED_FILTER };

// How many "you might also like" cards the details page shows
const RELATED_LIMIT = 6;

// Upper bound for the verbatim BlueprintsV2 upload we store for byte-exact
// re-download. Real .blueprint files are tens of KB; the cap only guards the
// 16MB Mongo document limit (data + thumbnail + rawSource share it).
const MAX_RAW_SOURCE_BYTES = 2 * 1024 * 1024;

// Anonymous feed responses are viewer-independent, so Cloudflare can cache
// them at the edge; slightly stale lists are fine. Responses to requests
// carrying credentials are personalized (myRating/ownedByMe/own drafts) and
// must never be cached.
//
// The edge policy goes in CDN-Cache-Control (RFC 9213), which Cloudflare reads
// in place of Cache-Control and browsers ignore. It used to be the Cache-Control
// itself, and a browser reads `stale-while-revalidate` too: with no max-age a
// stored response is stale at once, so for the next five minutes (thirty for
// facets) a repeat of the same request was answered from the browser's own copy
// while the fresh one was fetched behind it. A reload of Discover showed the
// list from before. Browsers now revalidate every time (`no-cache`, answered by
// a 304 when the ETag still matches).
const BROWSER_REVALIDATE = 'public, no-cache';
const ANON_EDGE_CACHE_CONTROL = 'public, s-maxage=60, stale-while-revalidate=300';

function setAnonCacheControl(req: Request, res: Response, edgeCacheControl: string) {
  if (req.headers.authorization != null) {
    res.set('Cache-Control', 'no-store');
    return;
  }
  res.set('Cache-Control', BROWSER_REVALIDATE);
  res.set('CDN-Cache-Control', edgeCacheControl);
}

function setFeedCacheControl(req: Request, res: Response) {
  setAnonCacheControl(req, res, ANON_EDGE_CACHE_CONTROL);
}

// Facet counts tolerate more staleness than the list itself does — a sidebar
// number off by a few blueprints for a few minutes is imperceptible, unlike a
// stale card — so the edge policy offered for them is longer than
// ANON_EDGE_CACHE_CONTROL. It is only an offer: Cloudflare caches no JSON
// without a cache rule and the zone has none (deploy/README.md, "Cloudflare";
// the 2026-12-08 baseline saw every API response as DYNAMIC), and a signed-in
// visitor's call arrives with a bearer token, which setAnonCacheControl
// answers with no-store. What actually keeps repeated facet requests off Mongo
// today is the in-process cache in services/facets-cache.ts.
const FACETS_EDGE_CACHE_CONTROL = 'public, s-maxage=300, stale-while-revalidate=1800';

function setFacetsCacheControl(req: Request, res: Response) {
  setAnonCacheControl(req, res, FACETS_EDGE_CACHE_CONTROL);
}

// Kill switch for the facet-counts sidebar feature: purely cosmetic and
// additive (the frontend already treats any facets failure as advisory and
// renders the sidebar unfiltered/enabled), so flipping this to 'false' in the
// environment and restarting turns it off without a code revert or deploy.
// Read live (not cached at module load) so a restart is all it takes.
function facetsEnabled(): boolean {
  return process.env.BLUEPRINT_FACETS_ENABLED !== 'false';
}

// Cheap greppable signal for prod ops (`deploy/bin/compose.sh production logs
// app | grep facets-slow`) until real APM exists — see agent/SESSION_NOTES.md /
// project_feed_query_perf memory: New Relic was recommended but never wired
// up, so this is the fastest lever available today.
const FACETS_SLOW_THRESHOLD_MS = 200;

// The stored thumbnail data URI is user-supplied, so its declared mime cannot
// be trusted: a URI claiming image/svg+xml (scriptable when opened directly)
// or mislabeled bytes must never be echoed back as a Content-Type. Sniff the
// decoded bytes and only serve allowlisted raster formats.
function sniffImageMime(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  const ascii6 = bytes.subarray(0, 6).toString('latin1');
  if (ascii6 === 'GIF87a' || ascii6 === 'GIF89a') return 'image/gif';
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  return null;
}
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// "You might also like" relevance signal for DLC requirements: sharing a pack
// means someone who can build the blueprint they're looking at can probably
// build this one too. Set overlap, not equality — the old single-valued
// gameVersion could only report one pack, so a Frosty+Bionic blueprint never
// matched a Frosty one. Both-empty counts as a match: base-game-only is a real
// shared property (and what the old equality test rewarded), not the absence
// of one. Documents predating derivation read as empty here, which is the
// existing untagged-blueprint behaviour — a constant across candidates, so it
// cannot reorder the shelf.
function sharesDlcRequirements(sourceDlcs: string[], candidateDlcs: string[]): boolean {
  if (sourceDlcs.length === 0) return candidateDlcs.length === 0;
  return candidateDlcs.some(dlcId => sourceDlcs.includes(dlcId));
}

export class BlueprintController {
  public uploadBlueprint(req: Request, res: Response) {
    console.log('uploadBlueprint' + req.clientIp);
    if (BlueprintModel.model == null) res.status(503).send();
    else {
      // TODO input checks here

      let user = req.user as UserJwt;
      let ownerId = user._id;
      let rawName = req.body.name;
      let data = req.body.blueprint;
      let thumbnail = req.body.thumbnail;
      let overwrite = req.body.overwrite;

      if (!rawName) {
        res.status(400).json(apiError(400, 'Blueprint name is required'));
        return;
      }

      // Unicode titles, normalized here and only here: everything downstream —
      // the {owner, name} duplicate lookup, the stored document, the search row
      // — uses the canonical form, so "Máy lọc" typed on macOS (decomposed) and
      // on Windows (composed) are the same blueprint rather than two.
      const nameCheck = validateBlueprintName(rawName);
      if (!nameCheck.ok) {
        console.log(`Blueprint name rejected: ${nameCheck.reason}`);
        res.status(400).json(apiError(400, nameCheck.message));
        return;
      }
      const name = nameCheck.name;

      const category = req.body.category ?? null;
      if (category != null && !(CATEGORIES as readonly string[]).includes(category)) {
        res
          .status(400)
          .json(apiError(400, `Invalid category: must be one of ${CATEGORIES.join(', ')}`));
        return;
      }

      const subcategory = req.body.subcategory ?? null;
      if (subcategory != null) {
        if (category == null) {
          res.status(400).json(apiError(400, 'subcategory requires category to be set'));
          return;
        }
        const allowed = SUBCATEGORIES[category as keyof typeof SUBCATEGORIES];
        if (!allowed || !allowed.includes(subcategory)) {
          res.status(400).json(apiError(400, `Invalid subcategory for category '${category}'`));
          return;
        }
      }

      const researchTier = req.body.researchTier ?? null;
      if (researchTier != null && !(RESEARCH_TIERS as readonly string[]).includes(researchTier)) {
        res
          .status(400)
          .json(apiError(400, `Invalid researchTier: must be one of ${RESEARCH_TIERS.join(', ')}`));
        return;
      }

      const description = req.body.description ?? null;
      if (description != null && description.length > 500) {
        res.status(400).json(apiError(400, 'description must be 500 characters or fewer'));
        return;
      }

      const modded = req.body.modded != null ? Boolean(req.body.modded) : null;

      // The habitat module the blueprint was built in, for the rocket-interior
      // facade. Author-chosen; null (or absent) = none.
      const rocketInterior = req.body.rocketInterior ?? null;
      if (rocketInterior != null && !isRocketInteriorModule(rocketInterior)) {
        res
          .status(400)
          .json(
            apiError(
              400,
              `Invalid rocketInterior: must be one of ${ROCKET_INTERIOR_MODULES.join(', ')}`
            )
          );
        return;
      }

      // Where the hull sits, as the editor resolved it when the module was
      // chosen. Only meaningful with a module; a pair of integer cells.
      const rawOrigin = req.body.rocketInteriorOrigin ?? null;
      if (rawOrigin != null && !isRocketInteriorCell(rawOrigin)) {
        res
          .status(400)
          .json(apiError(400, 'Invalid rocketInteriorOrigin: must be { x: integer, y: integer }'));
        return;
      }
      const rocketInteriorOrigin: RocketInteriorCell | null =
        rocketInterior != null && rawOrigin != null ? { x: rawOrigin.x, y: rawOrigin.y } : null;

      // publish: true = publish as part of this save; absent = keep current
      // state (new blueprints start as drafts via the schema default)
      const publish = req.body.publish != null ? Boolean(req.body.publish) : null;

      const metadata = {
        category,
        subcategory,
        description,
        researchTier,
        modded,
        rocketInterior,
        rocketInteriorOrigin,
      };

      // Verbatim BlueprintsV2 source for byte-exact re-download (§8). The
      // client only sends it when the saved data still equals the imported
      // content; absence clears any previously stored raw so a stale original
      // can never be served for edited data.
      let rawSource: { source: string; format: RawSourceFormat } | null = null;
      if (req.body.rawSource != null) {
        const source = req.body.rawSource;
        const format = req.body.rawSourceFormat;
        if (
          typeof source !== 'string' ||
          Buffer.byteLength(source, 'utf8') > MAX_RAW_SOURCE_BYTES
        ) {
          res.status(400).json(apiError(400, 'rawSource must be a string of at most 2MB'));
          return;
        }
        if (!(RAW_SOURCE_FORMATS as readonly string[]).includes(format)) {
          res
            .status(400)
            .json(apiError(400, `rawSourceFormat must be one of ${RAW_SOURCE_FORMATS.join(', ')}`));
          return;
        }
        rawSource = { source, format };
      }

      // Copy-as-fork: when the editor saves a blueprint it loaded from
      // someone else's document, the client passes the source id so the new
      // copy is attributed as a fork. Malformed ids are treated as absent —
      // attribution is best-effort and must never fail the save.
      const rawSourceBlueprintId = req.body.sourceBlueprintId;
      const sourceBlueprintId =
        typeof rawSourceBlueprintId === 'string' &&
        mongoose.Types.ObjectId.isValid(rawSourceBlueprintId)
          ? rawSourceBlueprintId
          : null;

      BlueprintModel.model
        .find({ owner: ownerId, name: name })
        .then(async blueprints => {
          if (blueprints.length > 0) {
            if (overwrite || blueprints[0].deletedAt != null)
              BlueprintController.saveBlueprint(
                req,
                res,
                blueprints[0],
                ownerId,
                name,
                data,
                thumbnail,
                false,
                metadata,
                publish,
                null,
                rawSource
              );
            else res.json({ overwrite: true });
          } else {
            // Blueprints start unrated — authors can't rate their own work
            let blueprint = new BlueprintModel.model();
            const forkSource = await BlueprintController.resolveForkSource(sourceBlueprintId, user);
            BlueprintController.saveBlueprint(
              req,
              res,
              blueprint,
              ownerId,
              name,
              data,
              thumbnail,
              true,
              metadata,
              publish,
              forkSource,
              rawSource
            );
          }
        })
        .catch(err => {
          console.log('Blueprint find error');
          console.log(err);
          res.status(500).json(apiError(500, 'Failed to save blueprint'));
        });
    }
  }

  public deleteBlueprint(req: Request, res: Response) {
    console.log('deleteBlueprint' + req.clientIp);
    if (BlueprintModel.model == null) res.status(503).send();
    else {
      try {
        let user = req.user as UserJwt;
        let blueprintDelete = req.body as BlueprintDelete;

        let ownerId = user._id;

        // A string id only: an object here ({"$ne": null}) is a query operator.
        if (!isObjectIdString(blueprintDelete.blueprintId) || user == null) {
          res.status(400).json(apiError(400, 'Missing or invalid blueprintId'));
          return;
        }

        BlueprintModel.model
          .find({ _id: blueprintDelete.blueprintId, owner: ownerId })
          .then(blueprints => {
            if (blueprints.length > 0) {
              let blueprint = blueprints[0];

              blueprint.deletedAt = new Date();

              blueprint
                .save()
                .then(() => {
                  res.json({ deleteBlueprint: 'OK' });
                  syncSearchRowStatus(blueprint.id, { deletedAt: blueprint.deletedAt ?? null });
                  BlueprintEventService.log({
                    blueprintId: blueprint.id,
                    actorId: ownerId,
                    type: 'deleted',
                  });
                })
                .catch(error => {
                  console.log('deleteBlueprint error');
                  console.log(error);
                  res.status(500).json(apiError(500, 'Failed to delete blueprint'));
                });
            } else res.status(403).json(apiError(403, 'Blueprint not found or not owned by user'));
          })
          .catch(err => {
            console.log('deleteBlueprint error');
            console.log(err);
            res.status(500).json(apiError(500, 'Failed to delete blueprint'));
          });
      } catch {
        res.status(500).json(apiError(500, 'Failed to delete blueprint'));
      }
    }
  }

  public rateBlueprint(req: Request, res: Response) {
    console.log('rateBlueprint' + req.clientIp);
    if (BlueprintModel.model == null || BlueprintRatingModel.model == null) res.status(503).send();
    else {
      try {
        let user = req.user as UserJwt;
        let blueprintRate = req.body as BlueprintRate;

        if (
          !isObjectIdString(blueprintRate.blueprintId) ||
          user == null ||
          !Number.isInteger(blueprintRate.rating) ||
          blueprintRate.rating < 1 ||
          blueprintRate.rating > 5
        ) {
          res
            .status(400)
            .json(apiError(400, 'Missing or invalid blueprintId or rating (integer 1-5)'));
          return;
        }

        // Drafts are invisible to everyone but owner/admin — 404 (not 403) so
        // draft ids can't be probed via the rate endpoint.
        BlueprintModel.model
          .findById(blueprintRate.blueprintId)
          .select('owner isPublished')
          .lean()
          .then(target => {
            if (target == null || !canViewBlueprint(target, user)) {
              res.status(404).json(apiError(404, 'Blueprint not found'));
              return null;
            }
            if (ownerIdOf(target) === user._id) {
              res.status(403).json(apiError(403, 'Cannot rate your own blueprint'));
              return null;
            }
            return BlueprintController.applyRating(res, user, blueprintRate, target.owner);
          })
          .catch(err => {
            console.log('rateBlueprint error');
            console.log(err);
            res.status(500).json(apiError(500, 'Failed to update rating'));
          });
      } catch {
        res.status(500).json(apiError(500, 'Failed to update rating'));
      }
    }
  }

  private static async applyRating(
    res: Response,
    user: UserJwt,
    blueprintRate: BlueprintRate,
    recipientId: string | mongoose.Types.ObjectId
  ) {
    // Upsert keyed on the unique {blueprintId, userId} index: repeated or
    // concurrent requests converge on one document with the latest value.
    const userId = user._id;
    const result = await BlueprintRatingModel.model.updateOne(
      { blueprintId: blueprintRate.blueprintId, userId },
      {
        $set: { value: blueprintRate.rating, updatedAt: new Date() },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );

    const aggregate = await BlueprintController.recomputeRatingAggregate(blueprintRate.blueprintId);

    // Notify on a user's first rating only — value changes stay quiet
    if (result.upsertedCount > 0) {
      await NotificationController.notify({
        recipientId,
        actorId: userId,
        type: 'rating',
        blueprintId: blueprintRate.blueprintId,
      });
    }

    const response: BlueprintRateResponse = {
      nbRatings: aggregate.count,
      rating: aggregate.average,
      myRating: blueprintRate.rating,
    };
    res.json(response);
  }

  // Recompute one blueprint's denormalized rating aggregate from the ratings
  // collection and store it on the blueprint. Deliberately a separate,
  // server-side step (never read-time): the algorithm here will evolve —
  // plain average today, recency-weighted later — and a change is a re-run
  // of this function (or a batch job calling it), not a client change.
  public static async recomputeRatingAggregate(
    blueprintId: string
  ): Promise<{ count: number; average: number }> {
    const rows: { count: number; average: number }[] = await BlueprintRatingModel.model.aggregate([
      { $match: { blueprintId: new mongoose.Types.ObjectId(blueprintId) } },
      { $group: { _id: null, count: { $sum: 1 }, average: { $avg: '$value' } } },
      { $project: { _id: 0, count: 1, average: 1 } },
    ]);
    const aggregate = rows[0] ?? { count: 0, average: 0 };
    const update: Record<string, number> = {
      ratingCount: aggregate.count,
      ratingAverage: aggregate.average,
    };
    // Refresh the materialized trending score with the new rating aggregate.
    // Needs the doc's createdAt + current downloadCount (the other scoring
    // inputs) — one small projected read, off the request-critical path.
    const doc = await BlueprintModel.model
      .findById(blueprintId)
      .select('createdAt downloadCount')
      .lean();
    if (doc?.createdAt != null) {
      update.hotScore = computeHotScore({
        ratingCount: aggregate.count,
        ratingAverage: aggregate.average,
        downloadCount: doc.downloadCount ?? 0,
        createdAt: doc.createdAt,
      });
    }
    await BlueprintModel.model.updateOne({ _id: blueprintId }, { $set: update });
    // Mirror the fresh signals onto the search rows (ranking reads them
    // denormalized; fire-and-forget like every search sync).
    syncSearchRowStatus(blueprintId, {
      ratingAverage: aggregate.average,
      ratingCount: aggregate.count,
      ...(update.hotScore != null ? { hotScore: update.hotScore } : {}),
    });
    return aggregate;
  }

  // Batch "my rating" lookup for a page of list items; one indexed query.
  public static async getMyRatings(
    blueprintIds: mongoose.Types.ObjectId[],
    userId: string
  ): Promise<Map<string, number>> {
    if (userId === '' || blueprintIds.length === 0 || BlueprintRatingModel.model == null)
      return new Map();
    const rows = await BlueprintRatingModel.model
      .find({ blueprintId: { $in: blueprintIds }, userId })
      .select('blueprintId value')
      .lean();
    return new Map(rows.map(row => [row.blueprintId.toString(), row.value]));
  }

  // Buffer a view/download hit in the write-behind counter cache. Drafts
  // never accumulate counts, and neither does the owner's own traffic —
  // these numbers exist for social proof, not analytics.
  private static recordCounter(
    kind: CounterKind,
    req: Request,
    blueprint: Pick<Blueprint, 'owner' | 'isPublished'> & { _id: unknown }
  ): void {
    if (blueprint.isPublished === false) return;
    const viewer = optionalViewer(req);
    const ownerId = ownerIdOf(blueprint);
    if (viewer != null && viewer._id === ownerId) return;
    // Logged-in viewers dedupe by user id; anonymous ones by client IP
    const viewerKey = viewer != null ? viewer._id : `ip:${req.clientIp ?? 'unknown'}`;
    BlueprintCounterService.instance.record(kind, String(blueprint._id), viewerKey);
  }

  public async getBlueprint(req: Request, res: Response): Promise<void> {
    console.log('getBlueprint' + req.clientIp);
    if (BlueprintModel.model == null) {
      res.status(503).send();
      return;
    }
    let id = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json(apiError(400, 'Invalid blueprint id'));
      return;
    }

    try {
      // A deleted blueprint does not open, whoever holds the link. (This
      // route and getBlueprintMod used to serve soft-deleted blueprints; an
      // account deletion empties them, so there is nothing left to serve.)
      const blueprint = await BlueprintModel.model.findOne({ _id: id, deletedAt: null });
      const viewer = optionalViewer(req);
      if (blueprint == null || !canViewBlueprint(blueprint, viewer)) {
        res.status(404).json(apiError(404, 'Blueprint not found'));
        return;
      }

      let myRating: number | null = null;
      if (viewer != null && BlueprintRatingModel.model != null) {
        const mine = await BlueprintRatingModel.model
          .findOne({ blueprintId: blueprint._id, userId: viewer._id })
          .select('value')
          .lean();
        myRating = mine?.value ?? null;
      }

      // Editor-open resolves a title for CHROME only. `name` below stays the
      // authored value: the editor stores it and the save dialog pre-fills
      // from it, so translating it here would quietly rewrite the author's
      // title on the next overwrite save — the exact mutation §2.5 forbids.
      const resolvedTitle = await resolveOneTitle(
        titleSourceOf(blueprint),
        BlueprintController.viewerContentLang(req)
      );

      const hasRawSource = BlueprintController.servesRawSource(blueprint);

      let response: BlueprintResponse = {
        id: (blueprint._id as any).toString(),
        name: blueprint.name,
        ...titleFields(resolvedTitle, blueprint.name),
        data: await resolveCurrentData(blueprint),
        nbRatings: blueprint.ratingCount ?? 0,
        rating: blueprint.ratingAverage ?? 0,
        myRating,
        requiredDlcs: blueprint.requiredDlcs ?? [],
        category: blueprint.category ?? null,
        subcategory: blueprint.subcategory ?? null,
        description: blueprint.description ?? null,
        researchTier: blueprint.researchTier ?? null,
        modded: blueprint.modded ?? null,
        mods: blueprint.mods ?? [],
        rooms: blueprint.rooms ?? null,
        rocketInterior: blueprint.rocketInterior ?? null,
        rocketInteriorOrigin: blueprint.rocketInteriorOrigin ?? null,
        isPublished: blueprint.isPublished !== false,
        hasRawSource,
        rawSourceFormat: hasRawSource ? (blueprint.rawSourceFormat ?? null) : null,
      };

      // Editor open counts as a view; the dedupe window makes the common
      // details-page → editor hop count once, not twice. Recorded only after
      // the payload assembled — a failed serve must not count.
      BlueprintController.recordCounter('view', req, blueprint);

      res.json(response);
    } catch (err) {
      console.log('Blueprint find error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve blueprint'));
    }
  }

  public async getBlueprintMod(req: Request, res: Response): Promise<void> {
    console.log('getBlueprintMod' + req.clientIp);
    if (BlueprintModel.model == null) {
      res.status(503).send();
      return;
    }
    // TODO checks here
    let id = String(req.params.id);
    //       let _userId = req.query.userId;

    try {
      const blueprint = await BlueprintModel.model.findOne({ _id: id, deletedAt: null });
      // Drafts 404 for anyone but owner/admin — the anonymous ONI mod cannot
      // import a draft by id (by design).
      if (blueprint == null || !canViewBlueprint(blueprint, optionalViewer(req))) {
        res.status(404).json(apiError(404, 'Blueprint not found'));
        return;
      }

      let mdbBlueprint = (await resolveCurrentData(blueprint)) as MdbBlueprint;
      let angularBlueprint = new sharedBlueprint();
      angularBlueprint.importFromMdb(mdbBlueprint);
      let bniBlueprint = angularBlueprint.toBniBlueprint(blueprint.name, blueprint.description);

      // The ONI mod pulling a blueprint by id is a download
      BlueprintController.recordCounter('download', req, blueprint);

      res.json(bniBlueprint);
    } catch (err) {
      console.log('Blueprint find error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve blueprint'));
    }
  }

  // Whether the uploaded file is offered. Not when it holds a building twice on
  // one cell: the client then downloads the generated file, which does not.
  // Judged on the document's own `data`, not the current version's: a save
  // writes it together with the file, and whatever makes another version current
  // clears the file, so the two always match and are read in one query.
  private static servesRawSource(blueprint: Pick<Blueprint, 'rawSource' | 'data'>): boolean {
    return blueprint.rawSource != null && dropDuplicateBuildings(blueprint.data).removed == 0;
  }

  // GET /api/blueprints/:id/raw — the verbatim BlueprintsV2 upload, served
  // byte-exact (spec/blueprintsv2-import-spec.md §8). 404 when the blueprint
  // has no stored raw (never imported, or edited since import), or when the
  // file holds exact duplicates (servesRawSource). Never
  // regenerated from the parsed model.
  public async getBlueprintRawSource(req: Request, res: Response): Promise<void> {
    if (BlueprintModel.model == null) {
      res.status(503).send();
      return;
    }

    const id = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).send();
      return;
    }

    try {
      const blueprint = await BlueprintModel.model
        .findOne({ _id: id, deletedAt: null })
        .select('name owner isPublished rawSource rawSourceFormat data')
        .lean();
      if (
        !blueprint ||
        !canViewBlueprint(blueprint, optionalViewer(req)) ||
        !BlueprintController.servesRawSource(blueprint)
      ) {
        res.status(404).json(apiError(404, 'No raw blueprint source available'));
        return;
      }

      // Fetching the original file is a download
      BlueprintController.recordCounter('download', req, blueprint);

      // Titles are Unicode, so the name is never interpolated into the header
      // raw — see attachmentDisposition for the ASCII + RFC 5987 pair.
      const isShareString = blueprint.rawSourceFormat === 'bpv2-sharestring';
      res.set(
        'Content-Type',
        isShareString ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8'
      );
      res.set(
        'Content-Disposition',
        attachmentDisposition(blueprint.name, isShareString ? '.txt' : '.blueprint')
      );
      res.send(blueprint.rawSource);
    } catch (err) {
      console.log('Blueprint raw source error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve blueprint source'));
    }
  }

  // GET /api/blueprints/:id/thumbnail — the stored save-time thumbnail decoded
  // to its binary image. Only ever requested as the card's fallback when the
  // server-rendered preview errors; list responses carry the 'real' sentinel
  // instead of inlining this blob.
  public async getBlueprintThumbnail(req: Request, res: Response): Promise<void> {
    if (BlueprintModel.model == null) {
      res.status(503).send();
      return;
    }

    const id = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).send();
      return;
    }

    try {
      const blueprint = await BlueprintModel.model
        .findOne({ _id: id, deletedAt: null })
        .select('thumbnail modifiedAt owner isPublished')
        .lean();
      if (!blueprint || !canViewBlueprint(blueprint, optionalViewer(req))) {
        res.status(404).send();
        return;
      }

      // Parse rather than trust thumbnailType: sentinels ('svg'/'svg_nothing')
      // and pre-migration junk all fail the match and 404. The mime comes from
      // sniffing the decoded bytes (not always png), and must agree with the
      // declared one — mismatches and non-raster formats (svg) 404.
      const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(blueprint.thumbnail ?? '');
      if (!match) {
        res.status(404).send();
        return;
      }
      const bytes = Buffer.from(match[2], 'base64');
      const declared = match[1].toLowerCase();
      const detected = sniffImageMime(bytes);
      if (!detected || detected !== (declared === 'image/jpg' ? 'image/jpeg' : declared)) {
        res.status(404).send();
        return;
      }

      const modifiedAt = blueprint.modifiedAt ?? null;
      const etag = `"${id}-${modifiedAt ? new Date(modifiedAt).getTime() : 0}-thumbnail"`;
      if (req.headers['if-none-match'] === etag) {
        res.set({ ETag: etag });
        res.status(304).end();
        return;
      }

      // Clients pass ?v=<modifiedAt ms> (same scheme as the preview urls), so
      // a long shared max-age is safe; draft thumbnails are owner/admin-only
      // and must never sit in a shared cache.
      const cacheControl =
        blueprint.isPublished === false ? 'private, no-store' : 'public, max-age=86400';

      res.set({
        'Content-Type': detected,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': cacheControl,
        ETag: etag,
      });
      res.send(bytes);
    } catch (err) {
      console.log('getBlueprintThumbnail error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve thumbnail'));
    }
  }

  public async getBlueprints(req: Request, res: Response) {
    console.log('getBlueprints' + req.clientIp);
    if (BlueprintModel.model == null) {
      res.status(503).send();
      return;
    }

    let userId = '';
    let userJwt = req.user as UserJwt;
    if (userJwt != null) userId = userJwt._id;

    const parsed = parseBlueprintFilters(req, res, userId);
    if (parsed == null) return;

    let ratedByIds: mongoose.Types.ObjectId[] | null = null;
    try {
      ratedByIds = await resolveRatedByIds(parsed);
    } catch (err) {
      console.log('ratedBy lookup error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve blueprints'));
      return;
    }

    const searchMatches = await BlueprintController.resolveSearchMatches(
      parsed.filterName,
      req,
      userId || null
    );
    const isAdmin = userJwt?.role === 'admin';
    const viewer = { userId, isAdmin };

    // Duplicate collapse (§2.5) applies to every sort a search can be under,
    // not just the relevance one — the site's default sort is trending, so a
    // collapse that only covered `recent` would never fire in the UI.
    //
    // It runs against the AUTHORITATIVE visible set (an id-only probe with
    // the real filter, bounded by the ≤500 ranked candidates), so a deleted
    // or draft canonical can never suppress a visible copy. The surviving
    // canonicals then replace the search id list, and every branch below —
    // relevance slice or indexed sort — is unchanged.
    let searchIds = searchMatches?.map(match => match.id) ?? null;
    let visibleSearchIds: Set<string> | null = null;
    const duplicateCounts = new Map<string, number>();
    if (searchMatches != null && parsed.collapse && searchMatches.length > 0) {
      const probeFilter = buildBlueprintFilter(parsed, ratedByIds, viewer, searchIds).filter;
      const probe = await BlueprintModel.model.find(probeFilter).select('_id').lean();
      visibleSearchIds = new Set(probe.map(doc => doc._id.toString()));
      const collapsed = collapseClusters(searchMatches, visibleSearchIds);
      searchIds = collapsed.map(entry => entry.id);
      // The probe saw every copy; the page must only see the canonicals.
      visibleSearchIds = new Set(searchIds.map(id => id.toString()));
      for (const entry of collapsed) {
        if (entry.duplicateCount > 0)
          duplicateCounts.set(entry.id.toString(), entry.duplicateCount);
      }
    }

    const { filter, usesOffsetPagination } = buildBlueprintFilter(
      parsed,
      ratedByIds,
      viewer,
      searchIds
    );

    let sortSpec: Record<string, 1 | -1> = { createdAt: -1 };
    if (parsed.sort === 'popular') sortSpec = { ratingAverage: -1, ratingCount: -1, createdAt: -1 };
    else if (parsed.sort === 'mostForked') sortSpec = { forkCount: -1, createdAt: -1 };
    else if (parsed.sort === 'mostViewed') sortSpec = { viewCount: -1, createdAt: -1 };
    else if (parsed.sort === 'mostDownloaded') sortSpec = { downloadCount: -1, createdAt: -1 };
    // Trending sorts on the materialized hotScore (lib computeHotScore),
    // refreshed on every engagement write — so it's a plain indexed sort
    // like every other sort, not a full-collection aggregation.
    else if (parsed.sort === 'trending') sortSpec = { hotScore: -1, createdAt: -1 };

    let browseIncrement = parseInt(process.env.BROWSE_INCREMENT as string);
    let skipAmount = usesOffsetPagination ? parsed.skip : 0;
    let limit = browseIncrement * 2;

    // Search under the default sort orders by relevance, not createdAt: the
    // ranked id list IS the order, so the page is a slice of it. An explicit
    // count sort keeps its own order with search as a pure filter (the
    // ordinary path below).
    if (searchIds != null && parsed.sort === 'recent') {
      BlueprintController.handleSearchOrderedBlueprints(
        req,
        res,
        filter,
        searchIds,
        skipAmount,
        limit,
        duplicateCounts,
        visibleSearchIds
      );
      return;
    }

    // -data -thumbnail: the list renders neither blueprint contents (~85KB
    // avg) nor the inline thumbnail data URI (~10-20KB) — together they
    // dominate the query's fetch cost otherwise
    BlueprintModel.model
      .find(filter)
      .sort(sortSpec)
      .skip(skipAmount)
      .limit(limit)
      .select('-data -thumbnail -rawSource')
      .populate('owner')
      .then(blueprints => {
        return BlueprintController.handleGetBlueprint(req, res, blueprints, duplicateCounts);
      })
      .catch(err => {
        console.log('Blueprint find error');
        console.log(err);
        res.status(500).json(apiError(500, 'Failed to retrieve blueprints'));
      });
  }

  // Resolves filterName through the search service when v2 is enabled.
  // null = no search clause (no query, kill switch off, or the search layer
  // errored — in which case the caller falls back to the legacy name regex).
  // req/userId feed the query-translation path (phase 4): the Accept-
  // Language prior for telemetry, and userId so a translation spend counts
  // against that user's daily cap rather than only the anonymous site pool.
  // applyViewerLang: false for facets — §2.11 "facet counts take no lang".
  // The frontend never sends `?lang=` to /api/blueprintfacets, but relying on
  // that alone isn't a guarantee: it's a public, unauthenticated GET, so
  // nothing stops a client from adding the param directly. Passing it through
  // there would widen facet matching independently of the list endpoint,
  // making counts vary by a param the endpoint was never designed to accept.
  private static async resolveSearchMatches(
    filterName: string | null,
    req: Request,
    userId: string | null,
    applyViewerLang: boolean = true
  ): Promise<SearchMatch[] | null> {
    if (filterName == null || !searchV2Enabled()) return null;
    try {
      return await searchBlueprints(filterName, {
        localePrior: BlueprintController.authorLocalePrior(req),
        userId,
        viewerLang: applyViewerLang ? BlueprintController.viewerContentLang(req) : null,
      });
    } catch (err) {
      console.log('search resolution error — falling back to name regex');
      console.log(err);
      return null;
    }
  }

  // Relevance-ordered page: the authoritative filter (which already contains
  // the $in on the ranked ids) resolves the visible matches, then the page is
  // a rank-ordered slice of that set. Two id-only/paged queries — at a ≤500
  // candidate cap this is cheap, and handleGetBlueprint keeps its exact
  // remaining/oldest semantics because it receives the same 2×increment
  // window the sorted path would have produced.
  private static handleSearchOrderedBlueprints(
    req: Request,
    res: Response,
    filter: any,
    searchIds: mongoose.Types.ObjectId[],
    skipAmount: number,
    limit: number,
    duplicateCounts: Map<string, number>,
    // Already computed by the collapse probe when collapse is on — reusing
    // it keeps a search to one visibility query either way.
    visibleIds: Set<string> | null
  ): void {
    (async () => {
      let matchedSet = visibleIds;
      if (matchedSet == null) {
        const matched = await BlueprintModel.model.find(filter).select('_id').lean();
        matchedSet = new Set(matched.map(doc => doc._id.toString()));
      }
      const orderedIds = searchIds.filter(id => matchedSet.has(id.toString()));
      const windowIds = orderedIds.slice(skipAmount, skipAmount + limit);

      const docs = await BlueprintModel.model
        .find({ _id: { $in: windowIds } })
        .select('-data -thumbnail -rawSource')
        .populate('owner');
      const docsById = new Map(docs.map(doc => [(doc._id as any).toString(), doc]));
      const page = windowIds
        .map(id => docsById.get(id.toString()))
        .filter((doc): doc is NonNullable<typeof doc> => doc != null);

      await BlueprintController.handleGetBlueprint(req, res, page, duplicateCounts);
    })().catch(err => {
      console.log('Blueprint search find error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve blueprints'));
    });
  }

  // Self-excluding ("drill-down") facet counts for the Discover sidebar: one
  // $facet aggregation, same query params and validation as getBlueprints.
  // Each group's count applies every active filter except that group's own
  // (buildFacetDimensionMatch) — the outer $match (buildFacetBaseFilter)
  // therefore carries none of the four dimension clauses, only what every
  // branch agrees on. sort/skip/olderthan are accepted (so the client can
  // reuse its existing query string) but never applied — counts describe the
  // whole matching corpus, not one page of it.
  public async getBlueprintFacets(req: Request, res: Response) {
    console.log('getBlueprintFacets' + req.clientIp);
    // Kill switch: the frontend already treats any non-200 here as advisory
    // (sidebar renders unfiltered/enabled), so this is a clean off switch —
    // no separate error handling to add, no code path to revert.
    if (!facetsEnabled()) {
      res.status(503).send();
      return;
    }
    if (BlueprintModel.model == null) {
      res.status(503).send();
      return;
    }

    let userId = '';
    let userJwt = req.user as UserJwt;
    if (userJwt != null) userId = userJwt._id;

    const parsed = parseBlueprintFilters(req, res, userId);
    if (parsed == null) return;

    let ratedByIds: mongoose.Types.ObjectId[] | null = null;
    try {
      ratedByIds = await resolveRatedByIds(parsed);
    } catch (err) {
      console.log('ratedBy lookup error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve blueprint facets'));
      return;
    }

    // Facet counts describe the whole matching corpus, so search is a pure
    // filter here — no relevance order to slice, and no collapse (a count of
    // "how many blueprints are in this category" must not depend on a view
    // setting).
    const searchIds =
      (
        await BlueprintController.resolveSearchMatches(
          parsed.filterName,
          req,
          userId || null,
          false
        )
      )?.map(match => match.id) ?? null;

    const isAdmin = userJwt?.role === 'admin';
    const outerMatch = buildFacetBaseFilter(parsed, ratedByIds, { userId, isAdmin }, searchIds);
    // The same pipeline runs on the slim rows (facet-rows-service) when this
    // process has them and they hold every field the request filters on.
    const onRows = facetRowsCanAnswer({
      legacyNameSearch: parsed.filterName != null && searchIds == null,
    });
    const aggregate = () =>
      BlueprintController.aggregateFacets(parsed, outerMatch, req.originalUrl, onRows);

    try {
      // Viewer-independent requests (no user list, ratedBy, savedBy or
      // search) are served from the in-process cache whether or not the
      // request carries a token; the rest run the aggregation every time.
      const key = facetsCacheKey(parsed);
      const facetsResponse =
        key == null
          ? await aggregate()
          : ((await facetsCache.get(key, aggregate)).value as BlueprintFacetsResponse);
      setFacetsCacheControl(req, res);
      res.status(200).json(facetsResponse);
    } catch (err) {
      console.log('Blueprint facets aggregation error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve blueprint facets'));
    }
  }

  private static async aggregateFacets(
    parsed: ParsedBlueprintFilters,
    outerMatch: any,
    url: string,
    onRows: boolean
  ): Promise<BlueprintFacetsResponse> {
    // total applies every active dimension filter (omits none); every other
    // branch applies every dimension EXCEPT its own (self-excluding counts).
    const totalMatch = buildFacetDimensionMatch(parsed, null);
    const categoryMatch = buildFacetDimensionMatch(parsed, 'category');
    const subcategoryMatch = buildFacetDimensionMatch(parsed, 'subcategory');
    const roomsMatch = buildFacetDimensionMatch(parsed, 'rooms');
    const dlcMatch = buildFacetDimensionMatch(parsed, 'dlc');

    const aggregationStart = Date.now();
    // Neither source casts: a pipeline goes to the driver as written, which
    // is why the filter builders cast their own ObjectIds.
    const source = onRows ? facetRows() : BlueprintModel.model.collection;
    // Awaited before it is read: while the connection is still coming up a
    // collection call is buffered and returns a promise of the cursor.
    const cursor = await source.aggregate([
      { $match: outerMatch },
      // Trims to the four dimension fields before $facet fans out into five
      // branches — the list query's -data/-thumbnail/-rawSource projection
      // for the same reason (neither is needed to count).
      { $project: { category: 1, subcategory: 1, rooms: 1, requiredDlcs: 1 } },
      {
        $facet: {
          total: [{ $match: totalMatch }, { $count: 'n' }],
          category: [{ $match: categoryMatch }, { $group: { _id: '$category', n: { $sum: 1 } } }],
          subcategory: [
            { $match: subcategoryMatch },
            { $group: { _id: '$subcategory', n: { $sum: 1 } } },
          ],
          rooms: [
            { $match: roomsMatch },
            { $unwind: '$rooms' },
            { $group: { _id: '$rooms', n: { $sum: 1 } } },
          ],
          requiredDlcs: [
            { $match: dlcMatch },
            { $unwind: '$requiredDlcs' },
            { $group: { _id: '$requiredDlcs', n: { $sum: 1 } } },
          ],
          // Array-valued dimensions are unwound above, so a multi-pack
          // blueprint counts once per pack — deliberately not summing to
          // `total`. baseGame is the complementary { $size: 0 } case.
          baseGame: [{ $match: { ...dlcMatch, requiredDlcs: { $size: 0 } } }, { $count: 'n' }],
        },
      },
    ]);
    const [result] = await cursor.toArray();

    // Only an aggregation that actually ran reaches here, so with the cache
    // in front this line counts misses (and uncacheable requests).
    const aggregationMs = Date.now() - aggregationStart;
    if (aggregationMs > FACETS_SLOW_THRESHOLD_MS) {
      console.log(`facets-slow: ${aggregationMs}ms query=${url}`);
    }

    const toCountMap = (rows: { _id: string | null; n: number }[]): Record<string, number> => {
      const map: Record<string, number> = {};
      for (const row of rows) {
        if (row._id == null) continue;
        map[row._id] = row.n;
      }
      return map;
    };

    return {
      total: result?.total?.[0]?.n ?? 0,
      category: toCountMap(result?.category ?? []),
      subcategory: toCountMap(result?.subcategory ?? []),
      rooms: toCountMap(result?.rooms ?? []),
      requiredDlcs: toCountMap(result?.requiredDlcs ?? []),
      baseGame: result?.baseGame?.[0]?.n ?? 0,
    };
  }

  // Visible (non-deleted) comment counts for a page of blueprints, one aggregate.
  // The {blueprintId, parentId, lastActivityAt} index covers the match prefix.
  public static async getCommentCounts(
    blueprintIds: mongoose.Types.ObjectId[]
  ): Promise<Map<string, number>> {
    if (blueprintIds.length === 0 || CommentModel.model == null) return new Map();
    const rows: { _id: mongoose.Types.ObjectId; count: number }[] =
      await CommentModel.model.aggregate([
        { $match: { blueprintId: { $in: blueprintIds }, deletedAt: null } },
        { $group: { _id: '$blueprintId', count: { $sum: 1 } } },
      ]);
    return new Map(rows.map(row => [row._id.toString(), row.count]));
  }

  // Names (or soft-deleted status) of the parent blueprints referenced by forkedFrom
  // for a page of blueprints, one batched query. null name = parent soft-deleted.
  public static async getForkedFromNames(
    blueprintIds: mongoose.Types.ObjectId[]
  ): Promise<Map<string, string | null>> {
    if (blueprintIds.length === 0) return new Map();
    const parents = await BlueprintModel.model
      .find({ _id: { $in: blueprintIds } })
      .select('name deletedAt')
      .lean();
    return new Map(
      parents.map(parent => [
        (parent._id as mongoose.Types.ObjectId).toString(),
        parent.deletedAt != null ? null : (parent.name as string),
      ])
    );
  }

  public static async handleGetBlueprint(
    req: Request,
    res: Response,
    blueprints: Blueprint[],
    // How many collapsed duplicates each result stands for (search only).
    duplicateCounts: Map<string, number> = new Map()
  ) {
    let browseIncrement = parseInt(process.env.BROWSE_INCREMENT as string);
    setFeedCacheControl(req, res);

    let returnValueAny = {};
    let returnValue = returnValueAny as BlueprintListResponse;
    returnValue.blueprints = [];
    returnValue.oldest = new Date();
    // must be present even for an empty page: a missing value used to read as
    // undefined on the client, which never matched the ===0 "done" check and
    // kept infinite scroll requesting forever
    returnValue.remaining = 0;

    if (blueprints.length) {
      returnValue.remaining = blueprints.length - browseIncrement;
      if (returnValue.remaining < 0) returnValue.remaining = 0;

      const page = blueprints.slice(0, Math.min(browseIncrement, blueprints.length));

      let commentCounts = new Map<string, number>();
      try {
        commentCounts = await BlueprintController.getCommentCounts(
          page.map(blueprint => blueprint._id as mongoose.Types.ObjectId)
        );
      } catch (err) {
        // Counts are decoration on the list — never fail the browse for them
        console.log('comment count aggregate error');
        console.log(err);
      }

      let forkedFromNames = new Map<string, string | null>();
      try {
        forkedFromNames = await BlueprintController.getForkedFromNames(
          page
            .filter(blueprint => blueprint.forkedFrom != null)
            .map(blueprint => blueprint.forkedFrom!.blueprintId)
        );
      } catch (err) {
        // Decoration on the list — never fail the browse for it
        console.log('forkedFrom name lookup error');
        console.log(err);
      }

      const resolvedTitles = await resolveTitles(
        page.map(titleSourceOf),
        BlueprintController.viewerContentLang(req)
      );

      for (const blueprint of page) {
        if (blueprint.createdAt < returnValue.oldest) returnValue.oldest = blueprint.createdAt;
        returnValue.blueprints.push(
          BlueprintController.buildListItem(
            blueprint,
            commentCounts,
            forkedFromNames,
            duplicateCounts,
            resolvedTitles
          )
        );
      }

      res.json(returnValue);
    } else res.json(returnValue);
  }

  // Shared blueprint-document -> BlueprintListItem mapping, used by the browse
  // list, and the details page's related-blueprints shelf. Deliberately
  // viewer-independent: no per-viewer fields, so responses built from it are
  // byte-identical for every viewer and safe to cache at the edge. Per-viewer
  // state (myRating/ownedByMe) belongs to the details response only.
  //
  // The resolved display title is the one exception, and it does not break
  // that property: it varies by the explicit `?lang=` parameter, which is part
  // of the URL and therefore part of the cache key, not by anything about who
  // is asking.
  private static buildListItem(
    blueprint: Blueprint,
    commentCounts: Map<string, number>,
    forkedFromNames: Map<string, string | null>,
    duplicateCounts: Map<string, number> = new Map(),
    resolvedTitles: ResolvedTitleMap = new Map()
  ): BlueprintListItem {
    const id = (blueprint._id as any).toString();

    let ownerId = '';
    let username = '';
    if (UserModel.isUser(blueprint.owner)) {
      username = blueprint.owner.username as string;
      ownerId = blueprint.owner.id as string;
    }

    return {
      id,
      name: blueprint.name,
      ...titleFields(resolvedTitles.get(id), blueprint.name),
      ownerId,
      ownerName: username,
      createdAt: blueprint.createdAt,
      modifiedAt: blueprint.modifiedAt,
      // Sentinel only, never the ~10-20KB data URI — real images are fetched
      // via /api/blueprints/:id/thumbnail. Missing thumbnailType (docs in the
      // deploy→backfill-migration window) reads as 'real', the common case.
      thumbnail: blueprint.thumbnailType ?? 'real',
      nbRatings: blueprint.ratingCount ?? 0,
      rating: blueprint.ratingAverage ?? 0,
      commentCount: commentCounts.get(id) ?? 0,
      requiredDlcs: blueprint.requiredDlcs ?? [],
      category: blueprint.category ?? null,
      subcategory: blueprint.subcategory ?? null,
      description: blueprint.description ?? null,
      modded: blueprint.modded ?? null,
      mods: blueprint.mods ?? [],
      rooms: blueprint.rooms ?? null,
      rocketInterior: blueprint.rocketInterior ?? null,
      rocketInteriorOrigin: blueprint.rocketInteriorOrigin ?? null,
      isPublished: blueprint.isPublished !== false,
      nbForks: blueprint.forkCount ?? 0,
      nbViews: blueprint.viewCount ?? 0,
      nbDownloads: blueprint.downloadCount ?? 0,
      // Collapsed identical copies this card stands for (search results
      // only; 0 everywhere else). Nothing is hidden — the copies are still
      // browsable, this result just speaks for them.
      duplicateCount: duplicateCounts.get(id) ?? 0,
      forkedFrom:
        blueprint.forkedFrom != null
          ? {
              blueprintId: blueprint.forkedFrom.blueprintId.toString(),
              blueprintName:
                forkedFromNames.get(blueprint.forkedFrom.blueprintId.toString()) ?? null,
            }
          : null,
    };
  }

  // A short row of cards outside the main list: the related shelf and the
  // archive picks.
  private static async shelfResponse(
    req: Request,
    page: Blueprint[]
  ): Promise<RelatedBlueprintsResponse> {
    let commentCounts = new Map<string, number>();
    try {
      commentCounts = await BlueprintController.getCommentCounts(
        page.map(blueprint => blueprint._id as mongoose.Types.ObjectId)
      );
    } catch (err) {
      console.log('shelf comment count aggregate error');
      console.log(err);
    }

    let forkedFromNames = new Map<string, string | null>();
    try {
      forkedFromNames = await BlueprintController.getForkedFromNames(
        page
          .filter(blueprint => blueprint.forkedFrom != null)
          .map(blueprint => blueprint.forkedFrom!.blueprintId)
      );
    } catch (err) {
      console.log('shelf forkedFrom name lookup error');
      console.log(err);
    }

    const resolvedTitles = await resolveTitles(
      page.map(titleSourceOf),
      BlueprintController.viewerContentLang(req)
    );

    return {
      blueprints: page.map(blueprint =>
        BlueprintController.buildListItem(
          blueprint,
          commentCounts,
          forkedFromNames,
          new Map(),
          resolvedTitles
        )
      ),
    };
  }

  /** Today's "From the archive" row on Discover; empty when there is no archive. */
  public async getArchivePicks(req: Request, res: Response): Promise<void> {
    if (BlueprintModel.model == null) {
      res.status(503).send();
      return;
    }
    try {
      const ids = await archivePickIds();
      const found = await BlueprintModel.model
        .find({ _id: { $in: ids }, deletedAt: null, isPublished: PUBLISHED_FILTER })
        .select('-data -thumbnail -rawSource')
        .populate('owner');
      const byId = new Map(found.map(blueprint => [blueprint.id as string, blueprint]));
      const page = ids.flatMap(id => byId.get(id) ?? []);
      const response = await BlueprintController.shelfResponse(req, page);
      setFeedCacheControl(req, res);
      res.json(response);
    } catch (err) {
      console.log('getArchivePicks error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve archive picks'));
    }
  }

  // "You might also like": same category/subcategory/DLC requirements, or same
  // author, scored simply and merged. Two cheap indexed queries + in-memory
  // scoring — plenty at this catalog's size, and avoids an aggregation with
  // no single field to sort on. Backfills with recent public blueprints so
  // the shelf is never sparse for under-tagged or solo-author blueprints.
  public async getRelatedBlueprints(req: Request, res: Response): Promise<void> {
    if (BlueprintModel.model == null) {
      res.status(503).send();
      return;
    }

    const blueprintId = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(blueprintId)) {
      res.status(400).json(apiError(400, 'Invalid blueprint id'));
      return;
    }

    try {
      const viewer = optionalViewer(req);
      const source = await BlueprintModel.model
        .findOne({ _id: blueprintId, deletedAt: null })
        .select('owner category subcategory requiredDlcs isPublished')
        .lean();
      if (source == null || !canViewBlueprint(source, viewer)) {
        res.status(404).json(apiError(404, 'Blueprint not found'));
        return;
      }

      // "Same author" says nothing about an archive blueprint: the archive owns
      // thousands of unrelated ones, which would fill the shelf by themselves.
      const sourceOwnerId = isLegacyArchiveUser(ownerIdOf(source)) ? null : ownerIdOf(source);

      const pools = await Promise.all([
        source.category != null
          ? BlueprintModel.model
              .find({
                deletedAt: null,
                isPublished: PUBLISHED_FILTER,
                category: source.category,
                _id: { $ne: blueprintId },
              })
              .sort({ ratingAverage: -1, ratingCount: -1, createdAt: -1 })
              .limit(RELATED_LIMIT * 4)
              .select('-data -thumbnail -rawSource')
              .populate('owner')
          : Promise.resolve([]),
        sourceOwnerId != null
          ? BlueprintModel.model
              .find({
                deletedAt: null,
                isPublished: PUBLISHED_FILTER,
                owner: source.owner,
                _id: { $ne: blueprintId },
              })
              .sort({ createdAt: -1 })
              .limit(RELATED_LIMIT * 4)
              .select('-data -thumbnail -rawSource')
              .populate('owner')
          : Promise.resolve([]),
      ]);

      const candidates = new Map<string, Blueprint>();
      for (const pool of pools) {
        for (const candidate of pool)
          candidates.set((candidate._id as mongoose.Types.ObjectId).toString(), candidate);
      }

      if (candidates.size < RELATED_LIMIT) {
        const fallback = await BlueprintModel.model
          .find({ deletedAt: null, isPublished: PUBLISHED_FILTER, _id: { $ne: blueprintId } })
          .sort({ createdAt: -1 })
          .limit(RELATED_LIMIT * 4)
          .select('-data -thumbnail -rawSource')
          .populate('owner');
        for (const candidate of fallback)
          candidates.set((candidate._id as mongoose.Types.ObjectId).toString(), candidate);
      }

      const sourceDlcs = source.requiredDlcs ?? [];

      const scored = Array.from(candidates.values()).map(candidate => {
        let score = 0;
        if (source.category != null && candidate.category === source.category) score += 3;
        if (source.subcategory != null && candidate.subcategory === source.subcategory) score += 2;
        if (sharesDlcRequirements(sourceDlcs, candidate.requiredDlcs ?? [])) score += 1;
        if (sourceOwnerId != null && ownerIdOf(candidate) === sourceOwnerId) score += 2;
        return { candidate, score };
      });

      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const ratingDiff = (b.candidate.ratingAverage ?? 0) - (a.candidate.ratingAverage ?? 0);
        if (ratingDiff !== 0) return ratingDiff;
        return b.candidate.createdAt.getTime() - a.candidate.createdAt.getTime();
      });

      const page = scored.slice(0, RELATED_LIMIT).map(s => s.candidate);
      const response = await BlueprintController.shelfResponse(req, page);
      setFeedCacheControl(req, res);
      res.json(response);
    } catch (err) {
      console.log('getRelatedBlueprints error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve related blueprints'));
    }
  }

  public publishBlueprint(req: Request, res: Response) {
    BlueprintController.setPublished(req, res, true);
  }

  public unpublishBlueprint(req: Request, res: Response) {
    BlueprintController.setPublished(req, res, false);
  }

  private static async setPublished(req: Request, res: Response, target: boolean): Promise<void> {
    if (BlueprintModel.model == null) {
      res.status(503).send();
      return;
    }
    try {
      const user = req.user as UserJwt;
      const blueprintId = String(req.params.id);
      if (!mongoose.Types.ObjectId.isValid(blueprintId)) {
        res.status(400).json(apiError(400, 'Invalid blueprint id'));
        return;
      }

      const blueprint = await BlueprintModel.model
        .findById(blueprintId)
        .select('owner isPublished deletedAt')
        .lean();
      if (blueprint == null || blueprint.deletedAt != null) {
        res.status(404).json(apiError(404, 'Blueprint not found'));
        return;
      }

      const isOwner = blueprint.owner.toString() === user._id;
      if (!isOwner && user.role !== 'admin') {
        // Hide draft existence from non-owners; published blueprints are
        // visible so a plain 403 is fine there.
        if (blueprint.isPublished === false) {
          res.status(404).json(apiError(404, 'Blueprint not found'));
        } else {
          res.status(403).json(apiError(403, 'Not allowed to change publish state'));
        }
        return;
      }

      // State-guarded update: concurrent double-clicks match at most once, so
      // exactly one event is logged per real transition. Already in the target
      // state → idempotent 200, no event.
      const result = await BlueprintModel.model.updateOne(
        { _id: blueprintId, isPublished: { $ne: target } },
        { $set: { isPublished: target } }
      );
      if (result.modifiedCount === 1) {
        syncSearchRowStatus(blueprintId, { isPublished: target });
        BlueprintEventService.log({
          blueprintId,
          // Admin actions are attributed to the admin, not the owner
          actorId: user._id,
          type: target ? 'published' : 'unpublished',
        });
      }
      res.json({ isPublished: target });
    } catch (err) {
      console.log('setPublished error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to update publish state'));
    }
  }

  // Meta-only payload for the details page: everything the card shows plus
  // description/research tier, without the heavy blueprint `data` the editor
  // fetches via /api/getblueprint/:id
  public async getBlueprintDetails(req: Request, res: Response): Promise<void> {
    try {
      if (BlueprintModel.model == null) {
        res.status(503).send();
        return;
      }

      const blueprintId = String(req.params.id);
      if (!mongoose.Types.ObjectId.isValid(blueprintId)) {
        res.status(400).json(apiError(400, 'Invalid blueprint id'));
        return;
      }

      const blueprint = await BlueprintModel.model
        .findOne({ _id: blueprintId, deletedAt: null })
        .populate('owner');
      const viewer = optionalViewer(req);
      if (!blueprint || !canViewBlueprint(blueprint, viewer)) {
        res.status(404).json(apiError(404, 'Blueprint not found'));
        return;
      }

      const viewerId = viewer?._id ?? null;

      let ownerId = '';
      let ownerName = '';
      if (UserModel.isUser(blueprint.owner)) {
        ownerName = blueprint.owner.username as string;
        ownerId = blueprint.owner.id as string;
      }

      let commentCounts = new Map<string, number>();
      try {
        commentCounts = await BlueprintController.getCommentCounts([
          blueprint._id as mongoose.Types.ObjectId,
        ]);
      } catch (err) {
        // Counts are decoration on the details page — never fail the fetch for them
        console.log('comment count aggregate error');
        console.log(err);
      }

      let forkedFromName: string | null = null;
      if (blueprint.forkedFrom != null) {
        try {
          const names = await BlueprintController.getForkedFromNames([
            blueprint.forkedFrom.blueprintId,
          ]);
          forkedFromName = names.get(blueprint.forkedFrom.blueprintId.toString()) ?? null;
        } catch (err) {
          console.log('forkedFrom name lookup error');
          console.log(err);
        }
      }

      let detailsMyRating: number | null = null;
      if (viewerId != null) {
        try {
          const mine = await BlueprintController.getMyRatings(
            [blueprint._id as mongoose.Types.ObjectId],
            viewerId
          );
          detailsMyRating = mine.get((blueprint._id as any).toString()) ?? null;
        } catch (err) {
          console.log('details my-rating lookup error');
          console.log(err);
        }
      }

      let savedByMe: boolean | undefined;
      if (viewerId != null) {
        try {
          const saved = await BookmarkController.getMySaved(
            [blueprint._id as mongoose.Types.ObjectId],
            viewerId
          );
          savedByMe = saved.has((blueprint._id as any).toString());
        } catch (err) {
          console.log('details saved-by-me lookup error');
          console.log(err);
        }
      }

      const resolvedTitle = await resolveOneTitle(
        titleSourceOf(blueprint),
        BlueprintController.viewerContentLang(req)
      );

      const response: BlueprintDetailsResponse = {
        id: (blueprint._id as any).toString(),
        name: blueprint.name,
        ...titleFields(resolvedTitle, blueprint.name),
        ownerId,
        ownerName,
        createdAt: blueprint.createdAt,
        modifiedAt: blueprint.modifiedAt,
        thumbnail: blueprint.thumbnail,
        nbRatings: blueprint.ratingCount ?? 0,
        rating: blueprint.ratingAverage ?? 0,
        myRating: detailsMyRating,
        ownedByMe: viewerId != null && ownerId === viewerId,
        ...(savedByMe !== undefined ? { savedByMe } : {}),
        commentCount: commentCounts.get((blueprint._id as any).toString()) ?? 0,
        requiredDlcs: blueprint.requiredDlcs ?? [],
        category: blueprint.category ?? null,
        subcategory: blueprint.subcategory ?? null,
        description: blueprint.description ?? null,
        sourceLang: blueprint.sourceLang ?? null,
        translationEnabled: TranslationService.instance.isConfigured(),
        researchTier: blueprint.researchTier ?? null,
        modded: blueprint.modded ?? null,
        mods: blueprint.mods ?? [],
        rooms: blueprint.rooms ?? null,
        rocketInterior: blueprint.rocketInterior ?? null,
        rocketInteriorOrigin: blueprint.rocketInteriorOrigin ?? null,
        isPublished: blueprint.isPublished !== false,
        nbForks: blueprint.forkCount ?? 0,
        nbViews: blueprint.viewCount ?? 0,
        nbDownloads: blueprint.downloadCount ?? 0,
        forkedFrom:
          blueprint.forkedFrom != null
            ? {
                blueprintId: blueprint.forkedFrom.blueprintId.toString(),
                blueprintName: forkedFromName,
              }
            : null,
      };

      // Details page open counts as a view (deduped against a later editor open)
      BlueprintController.recordCounter('view', req, blueprint);

      res.json(response);
    } catch (err) {
      console.log('getBlueprintDetails error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to retrieve blueprint details'));
    }
  }

  // The spec sheet: footprint, per-building counts and material totals,
  // derived from the stored data on request (blueprint-summary-service).
  // Same visibility rule as the details page — a draft is its owner's.
  public async getBlueprintSummary(req: Request, res: Response): Promise<void> {
    try {
      if (BlueprintModel.model == null) {
        res.status(503).send();
        return;
      }

      const blueprintId = String(req.params.id);
      if (!mongoose.Types.ObjectId.isValid(blueprintId)) {
        res.status(400).json(apiError(400, 'Invalid blueprint id'));
        return;
      }

      const blueprint = await BlueprintModel.model
        .findOne({ _id: blueprintId, deletedAt: null })
        .select('data modifiedAt isPublished owner');
      const viewer = optionalViewer(req);
      if (!blueprint || !canViewBlueprint(blueprint, viewer)) {
        res.status(404).json(apiError(404, 'Blueprint not found'));
        return;
      }

      res.json(
        summarizeStoredBlueprint(blueprint.data, summaryCacheKey(blueprintId, blueprint.modifiedAt))
      );
    } catch (err) {
      console.log('getBlueprintSummary error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to summarize blueprint'));
    }
  }

  // Fire-and-forget beacon from the client: the .blueprint file export
  // happens entirely in the browser (no server fetch), so the frontend
  // reports it here to be counted.
  public async trackDownload(req: Request, res: Response): Promise<void> {
    try {
      if (BlueprintModel.model == null) {
        res.status(503).send();
        return;
      }

      const blueprintId = String(req.params.id);
      if (!mongoose.Types.ObjectId.isValid(blueprintId)) {
        res.status(400).json(apiError(400, 'Invalid blueprint id'));
        return;
      }

      const blueprint = await BlueprintModel.model
        .findOne({ _id: blueprintId, deletedAt: null })
        .select('owner isPublished')
        .lean();
      if (blueprint == null || !canViewBlueprint(blueprint, optionalViewer(req))) {
        res.status(404).json(apiError(404, 'Blueprint not found'));
        return;
      }

      BlueprintController.recordCounter('download', req, blueprint);
      res.status(204).send();
    } catch (err) {
      console.log('trackDownload error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to record download'));
    }
  }

  // Copy-as-fork: a non-owner saving from the editor creates a new blueprint;
  // when the client names the source, attribute it as a fork. Any problem with
  // the source (missing, deleted, not viewable, requester's own document) just
  // skips attribution — the save itself must never fail because of it.
  private static async resolveForkSource(
    sourceBlueprintId: string | null,
    user: UserJwt
  ): Promise<{ source: Blueprint; versionId: mongoose.Types.ObjectId } | null> {
    if (sourceBlueprintId == null) return null;
    try {
      const source = await BlueprintModel.model.findOne({
        _id: sourceBlueprintId,
        deletedAt: null,
      });
      if (!source || !canViewBlueprint(source, user)) return null;
      if (source.owner.toString() === user._id.toString()) return null;
      const sourceVersion = await ensureCurrentVersion(source);
      return { source, versionId: sourceVersion._id as mongoose.Types.ObjectId };
    } catch (err) {
      console.log('fork source lookup error');
      console.log(err);
      return null;
    }
  }

  // Best-effort stand-in for "the author's UI locale" (spec/multilingual-
  // search-plan.md §2.4): the site has nowhere that stores one (the frontend's
  // four-locale build is a static path choice, never sent to the API), but
  // the browser already sends Accept-Language on every request, so it costs
  // nothing to read. Only used as detectLanguage's fallback when a title's own
  // text isn't statistically conclusive — it never affects what gets billed
  // for translation (see search-index-service's confidentTitleLang, which
  // re-detects from the text alone for that decision).
  // The viewer's content locale, as an EXPLICIT query parameter rather than
  // Accept-Language (spec/search-followups.md §2.5). These responses are
  // Cloudflare-cached and viewer-independent apart from this: a `?lang=` value
  // keys cleanly at the edge, whereas `Vary: Accept-Language` would fragment
  // the cache across every browser's full header. The frontend sends the
  // parameter only when the resolved locale is not English, so the ordinary
  // browse URL — which is nearly all traffic — stays byte-identical to what
  // it was before this feature.
  public static viewerContentLang(req: Request): string {
    return resolveContentLocale(req.query.lang);
  }

  // The author's content-locale preference, or null if they never set one.
  // One lean lookup per save; a failure is never fatal — detection simply
  // falls back to the Accept-Language prior, i.e. today's behaviour.
  private static async authorDeclaredLang(ownerId: string): Promise<string | null> {
    try {
      const user = await UserModel.model.findById(ownerId).select('localePreference').lean();
      return normalizeContentLocale(user?.localePreference);
    } catch (err) {
      console.log('author locale preference lookup error');
      console.log(err);
      return null;
    }
  }

  private static authorLocalePrior(req: Request): string | null {
    const preferred = req.acceptsLanguages().find(lang => lang !== '*');
    return preferred != null ? preferred.split('-')[0].toLowerCase() : null;
  }

  private static async saveBlueprint(
    req: Request,
    res: Response,
    blueprint: Blueprint,
    ownerId: string,
    name: string,
    data: any,
    thumbnail: string,
    overwriteCreateDate: boolean,
    metadata?: {
      category: string | null;
      subcategory: string | null;
      description: string | null;
      researchTier: string | null;
      modded: boolean | null;
      rocketInterior: RocketInteriorModule | null;
      rocketInteriorOrigin: RocketInteriorCell | null;
    },
    publish?: boolean | null,
    forkSource?: { source: Blueprint; versionId: mongoose.Types.ObjectId } | null,
    rawSource?: { source: string; format: RawSourceFormat } | null
  ): Promise<void> {
    // New blueprints start as drafts (set explicitly — see the schema comment
    // on isPublished for why there is no schema default). Resurrect-via-
    // overwrite (soft-deleted doc reused) keeps its prior publish state and
    // logs 'updated' — the doc's history continues.
    if (blueprint.isNew) blueprint.isPublished = false;
    const wasPublished = blueprint.isPublished !== false;
    if (publish === true && !wasPublished) blueprint.isPublished = true;

    // Copy-as-fork attribution (create path only — an overwrite of the
    // requester's own document keeps its history)
    if (blueprint.isNew && forkSource != null) {
      blueprint.forkedFrom = {
        blueprintId: forkSource.source._id as mongoose.Types.ObjectId,
        versionId: forkSource.versionId,
        forkedAt: new Date(),
      };
    }

    // Before anything reads `data`: the current version, the search row and
    // the preview are all derived from it.
    BatchUtils.correctPositions(data);
    // The editor drops duplicates when it opens a blueprint; this is for any
    // other client, and for a tab still running an older build.
    const deduplicated = dropDuplicateBuildings(data);
    data = deduplicated.data;
    // The uploaded file holds the duplicates the saved data no longer does.
    if (deduplicated.removed > 0) rawSource = null;

    blueprint.owner = ownerId;
    blueprint.name = name;
    blueprint.data = data;
    blueprint.markModified('data');
    blueprint.thumbnail = thumbnail;
    blueprint.thumbnailType = thumbnailTypeOf(thumbnail);
    blueprint.deletedAt = null;
    // Derived fact, never client-supplied (same policy as rooms/mods below).
    // The title, not the description, is the corpus (spec/multilingual-
    // search-plan.md §0 — descriptions are 22 documents site-wide), so this
    // reads `name`, not `metadata.description`. The locale prior only ever
    // supplies a fallback for a title too short/ambiguous to detect on its
    // own; it never overrides a confident statistical read.
    // The author's own declaration beats the browser's default as the prior
    // (spec/search-followups.md §2.6). Passing a DECLARED prior is also what
    // makes `confidence: 'prior'` trustworthy downstream — the reversal of the
    // existing rule is deliberate and rests entirely on the difference in
    // evidence: an Accept-Language header is a default nobody chose, a picker
    // setting is a user's own statement.
    const declaredLang = await BlueprintController.authorDeclaredLang(ownerId);
    blueprint.sourceLang = detectLanguage(name, {
      prior: declaredLang ?? BlueprintController.authorLocalePrior(req),
    }).lang;
    // Derived fact, never client-supplied — any `rooms` key in the request
    // body is ignored (same policy as a client trying to set ratingCount).
    blueprint.rooms = deriveRooms(data);
    // Derived fact, never client-supplied (same policy as rooms).
    blueprint.mods = deriveMods(data);
    // Which DLCs the placed buildings require — also derived, never
    // client-supplied, and independent of the author's own game setup.
    blueprint.requiredDlcs = deriveDlcs(data);
    // Set on every save: absence clears a previously stored raw so it can
    // never go stale relative to `data` (see the model field comment).
    blueprint.rawSource = rawSource?.source ?? null;
    blueprint.rawSourceFormat = rawSource?.format ?? null;

    if (metadata) {
      blueprint.category = metadata.category;
      blueprint.subcategory = metadata.subcategory;
      blueprint.description = metadata.description;
      blueprint.researchTier = metadata.researchTier;
      blueprint.modded = metadata.modded;
      blueprint.rocketInterior = metadata.rocketInterior;
      blueprint.rocketInteriorOrigin = metadata.rocketInteriorOrigin;
      // A blueprint using known-mod buildings is modded regardless of what the
      // client derived (protects against stale clients shipping the old heuristic).
      if (blueprint.mods.length > 0) blueprint.modded = true;
    }

    if (overwriteCreateDate || blueprint.createdAt == null) blueprint.createdAt = new Date();
    blueprint.modifiedAt = new Date();

    // Materialize the trending score so a newly created (or resurrected)
    // blueprint is sortable by trending immediately — new docs enter at the
    // prior-mean quality baseline + a high recency term (see computeHotScore).
    blueprint.hotScore = computeHotScore({
      ratingCount: blueprint.ratingCount ?? 0,
      ratingAverage: blueprint.ratingAverage ?? 0,
      downloadCount: blueprint.downloadCount ?? 0,
      createdAt: blueprint.createdAt,
    });

    let newBlueprint;
    try {
      newBlueprint = await blueprint.save();
      if (await refuseIfDeletedMeanwhile(newBlueprint.owner, res)) return;
      // Keeps currentVersionId's data in sync with every save — the common read
      // path (load blueprint -> render current data) must never see stale data.
      await syncCurrentVersion(newBlueprint, data, thumbnail);
      // Derived fact; awaited so a save is searchable the moment it returns,
      // but non-fatal — search rows are advisory and the backfill heals gaps.
      try {
        await upsertSearchRow(newBlueprint);
      } catch (err) {
        console.log('search index sync error');
        console.log(err);
      }
      // Machine English pivot for a non-English title (phase 3b) — fire-and-
      // forget: a translation call can take up to 15s, and the corpus becomes
      // searchable to English queries moments after the save responds, not
      // atomically with it (same rationale as syncSearchRowStatus below).
      syncMachineTitle(newBlueprint, ownerId, declaredLang);
    } catch (error) {
      console.log('Blueprint save error');
      console.log(error);

      res.status(500).json(apiError(500, 'Failed to save blueprint'));
      return;
    }

    res.json({ id: newBlueprint.id });

    // Lifecycle event log (fire-and-forget). Version create/delete/restore
    // intentionally do not log 'updated' — the log tracks overwrite saves.
    BlueprintEventService.log({
      blueprintId: newBlueprint.id,
      actorId: ownerId,
      type: overwriteCreateDate ? 'created' : 'updated',
    });
    if (publish === true && !wasPublished) {
      BlueprintEventService.log({
        blueprintId: newBlueprint.id,
        actorId: ownerId,
        type: 'published',
      });
    }

    // Copy-as-fork bookkeeping — mirrors POST /api/blueprints/:id/fork
    if (blueprint.forkedFrom != null && forkSource != null) {
      runInBackground(
        BlueprintModel.model
          .findOneAndUpdate(
            { _id: forkSource.source._id },
            { $inc: { forkCount: 1 } },
            { new: true }
          )
          .select('forkCount')
          .then(updated => {
            // Mirror the new count onto the parent's search rows (ranking
            // reads it denormalized; fire-and-forget like every search sync).
            if (updated?.forkCount != null) {
              syncSearchRowStatus(forkSource.source._id as mongoose.Types.ObjectId, {
                forkCount: updated.forkCount,
              });
            }
          })
          .catch(err => {
            console.log('fork count increment error');
            console.log(err);
          })
      );
      runInBackground(
        NotificationController.notify({
          recipientId: forkSource.source.owner,
          actorId: ownerId,
          type: 'fork',
          blueprintId: newBlueprint._id as mongoose.Types.ObjectId,
        }).catch(err => {
          console.log('fork notification error');
          console.log(err);
        })
      );
    }

    // Render-on-write: warm the preview cache so the first browse view of
    // this save doesn't pay the render (preview-images-perf-2.md Phase 2).
    // The render data carries the rocket-interior choice beside the blueprint
    // data, as PreviewController.loadRenderData does for on-demand renders.
    void PreviewImageService.instance.prerender(
      newBlueprint.id,
      newBlueprint.modifiedAt,
      async () => ({
        ...data,
        rocketInterior: newBlueprint.rocketInterior ?? null,
        rocketInteriorOrigin: newBlueprint.rocketInteriorOrigin ?? null,
      })
    );

    // TODO: duplicate detection
    // The old approach (UpdateBasedOn) loaded every blueprint into memory on each upload — removed due to OOM crashes.
    // Proper approach: at upload time, compute a stable hash of the canonical blueprint content
    // (sorted blueprintItems by id+position, excluding metadata like name/thumbnail) and store it
    // on the document. Duplicate detection then becomes a single indexed query: find({ owner, contentHash }).
    // The batch script update-based-on.ts can be repurposed to backfill hashes on existing documents.
  }
}
