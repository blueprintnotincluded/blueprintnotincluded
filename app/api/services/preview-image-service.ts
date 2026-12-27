// Server-authoritative blueprint preview images (spec/social/preview-images.md,
// Direction A). Renders a master PNG in a child worker process (see
// preview-render-worker.ts) and derives the served variants with sharp:
//
//   card.webp  480x300   browse/profile cards, cropped to the build
//   hero.webp  1200x1200 details page hero
//   og.png     1200x630  Open Graph unfurl (on the board ground and grid)
//
// Storage is two-tier (spec/social/preview-images-perf-2.md Phase 3):
//   L1 = local disk, under <cacheDir>/v<PREVIEW_RENDER_VERSION>/<blueprint id>;
//        fresh while the file is newer than the blueprint's modifiedAt. In
//        production it is a named volume and survives redeploys, so the
//        version is in the path: a bump leaves every older file unread.
//   L2 = Mongo (previewimages collection); fresh while the row's
//        sourceModifiedAt >= the blueprint's modifiedAt. Survives redeploys.
// Reads go disk → Mongo (hydrating disk) → render; renders write both, so
// restores, forks and any future server-side edit invalidate naturally.
import { fork, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { PREVIEW_RENDER_VERSION, RocketInteriorCell, RocketInteriorModule } from '../../../lib';
import { PreviewImageModel } from '../models/preview-image';
import { runInBackground } from './background-tasks';
import { buildPreviewGridSvg, PreviewFraming } from './preview-grid';
import { resolveMaxOldSpaceMb, workerHeapExecArgv } from './render-memory';

export type PreviewVariant = 'card.webp' | 'hero.webp' | 'og.png';

export const PREVIEW_VARIANTS: PreviewVariant[] = ['card.webp', 'hero.webp', 'og.png'];

const MASTER_SIZE = 1200;
// A card's picture box is 16:10 (.bni-card__thumb). The card used to be the
// square master scaled down, which that box then cropped: a small build sat
// in a frame six cells wide and floated in grey grid, and a build taller than
// about five eighths of its frame lost its top and bottom rows. The card is
// now the master's content trimmed of its transparent framing and fitted to
// the box, the way the Open Graph image always was.
const CARD_WIDTH = 480;
const CARD_HEIGHT = 300;
const CARD_MARGIN = 12;
// The most a master pixel is enlarged in a card, for a full-size master. The
// master draws a cell at up to 200 px from art that holds about that much, so
// a one-cell build stops here instead of filling the card with blur.
const CARD_MAX_UPSCALE = 1.25;
const OG_WIDTH = 1200;
const OG_HEIGHT = 630;
const OG_MARGIN = 30;
// The board ground the default skin paints behind cards (--bni-thumbbg in
// frontend/src/bni-skin.css), baked into the unfurl, which has no CSS.
const OG_GROUND = { r: 0x7b, g: 0x82, b: 0x8a };
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

// The render version lives in lib (preview-url.ts) because the frontend puts it
// in every preview url. L2 rows carry it as renderVersion; L1 files carry it in
// their directory (l1VersionDir), because the production L1 is a volume that
// outlives deploys. Until 2026-11 L1 was assumed to be wiped on redeploy and
// carried no version, so bumps 3 and 4 re-rendered nothing a page had already
// been served from disk.
export { PREVIEW_RENDER_VERSION };

const RENDER_TIMEOUT_MS = 30_000;
const WORKER_START_TIMEOUT_MS = 60_000;

// Pre-flight size guard. Past some size a render does not fail, the worker
// dies: nothing records the failure, and every later request for that preview
// forks another worker to die the same way. On one shared vCPU that is enough
// to starve the event loop and take /api/health down with it.
//
// The threshold used to be 4,000, fitted to a single-pass renderer whose heap
// grew with the item count (8,612 items aborted it). Since the rasterizer draws
// in depth-ordered batches, item count barely moves memory. Measured on the
// real worker (dev box, Node 20, `--max-old-space-size=256` — the ceiling a
// 512MB instance runs with), cold worker, 1200px master:
//
//   items                        import   total    peak worker RSS
//   8,612  (real, 117 prefabs)   0.1s     1.8s     239MB
//   11,108 (real, 121 prefabs)   0.1s     1.9s     249MB
//   12,743 (real, 157 prefabs)   0.1s     2.1s     272MB
//   16,000 (tiled, 117 prefabs)  0.2s     2.1s     283MB
//
// The dev box overstates prod: the same worker idles at ~163MB here and
// 141MB on staging. What bound large blueprints was time —
// importFromMdb was O(n^2), 70s at 16,000 items against the 30s
// RENDER_TIMEOUT_MS — and it is now linear.
//
// 16,000 is the largest size measured, and covers every stored blueprint: a
// full backfill found the biggest at 12,743 items (the 10,000 this replaced
// refused that one, a draft copy of it, and one at 11,108). Resident memory is
// driven by distinct buildings, not item count (see getImageFromCanvas in
// pixi-node-util). Over the threshold we serve the legacy save-time thumbnail,
// which is what a failed render falls back to anyway.
const DEFAULT_MAX_RENDER_ITEMS = 16_000;

// Bounds the negative cache. Failures are rare (three blueprints in 30 days),
// so this is only here so a pathological run cannot grow the map without
// limit — same reasoning as MAX_DEDUPE_ENTRIES in blueprint-counter-service.
const MAX_FAILED_RENDER_ENTRIES = 10_000;

/** The blueprint is too large to render — serve the legacy thumbnail. */
export class PreviewRenderTooLargeError extends Error {}

/**
 * This blueprint already failed to render at this modifiedAt; we short-circuit
 * rather than fork a worker to fail again. Not logged by callers — the give-up
 * was logged once, when it was recorded.
 */
export class PreviewRenderSkippedError extends Error {}

/**
 * Shed because the render queue was full. Deliberately *not* a reason to
 * blacklist a blueprint: it says the server was busy, nothing about whether
 * this blueprint can be rendered.
 */
export class PreviewQueueFullError extends Error {}

/** Rendering is switched off (PREVIEW_RENDER_DISABLED=1, or under tests). */
export class PreviewRenderDisabledError extends Error {}

/**
 * The master render itself failed: the worker exited, the render timed out, or
 * it replied with an error. This is the *only* runtime failure the negative
 * cache is for — it is attributable to this blueprint, and it is the one that
 * costs a forked process to discover.
 *
 * ES2020 lib, so `cause` is declared here rather than inherited from Error.
 */
export class PreviewMasterRenderError extends Error {
  public readonly cause: unknown;
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.cause = cause;
  }
}

/** Negative-cache key half: a blueprint with no modifiedAt still needs a slot. */
function modifiedAtKey(modifiedAt: Date | null | undefined): number {
  return modifiedAt == null ? -1 : modifiedAt.getTime();
}

// Item count bounds the V8 heap; distinct prefabs (a proxy for distinct icons
// decoded) bounds resident memory. Both go into every render log line: the
// two container kills in September were drafts whose logs showed only the
// former, and each took a forensic session to explain with the latter.
function summarizeBlueprintItems(mdb: unknown): { itemCount: number; distinctPrefabs: number } {
  const items = (mdb as { blueprintItems?: unknown } | null)?.blueprintItems;
  if (!Array.isArray(items)) return { itemCount: 0, distinctPrefabs: 0 };
  return {
    itemCount: items.length,
    distinctPrefabs: new Set(items.map(item => (item as { id?: unknown } | null)?.id)).size,
  };
}

export interface PreviewRenderResult {
  buffer: Buffer;
  contentType: string;
}

/** Raw RGBA pixels as produced by the render worker (sharp raw input). */
export interface RawMaster {
  raw: Buffer;
  width: number;
  height: number;
  /** Absent for legacy renderMasterFn test doubles — treated as "no grid". */
  framing?: PreviewFraming | null;
}

/** A master render: raw pixels from the worker, or an encoded image (tests). */
export type MasterImage = Buffer | RawMaster;

/**
 * What a render is fed: the blueprint's stored MDB data plus the document
 * fields the worker draws from but `data` does not hold. Typed loosely
 * because `data` is schemaless on the document.
 */
export type PreviewRenderData = Record<string, unknown> & {
  rocketInterior?: RocketInteriorModule | null;
  rocketInteriorOrigin?: RocketInteriorCell | null;
};

/**
 * Identifies the render to the worker so a crash is self-identifying in the
 * logs. Optional so the plain `mdb => master` test doubles still typecheck.
 */
export interface RenderContext {
  blueprintId: string;
  itemCount: number;
  distinctPrefabs: number;
}

type RenderMasterFn = (mdb: unknown, context?: RenderContext) => Promise<MasterImage>;

interface PendingRequest {
  resolve: (master: RawMaster) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class PreviewImageService {
  private static instance_: PreviewImageService | null = null;
  public static get instance(): PreviewImageService {
    if (this.instance_ == null) this.instance_ = new PreviewImageService();
    return this.instance_;
  }
  /** Test hook: replace the singleton (e.g. with an injected renderMasterFn). */
  public static setInstance(instance: PreviewImageService | null) {
    this.instance_ = instance;
  }

  private worker: ChildProcess | null = null;
  private workerReady: Promise<void> | null = null;
  private nextRequestId = 1;
  private pending = new Map<number, PendingRequest>();
  private idleTimer: NodeJS.Timeout | null = null;
  private inFlight = new Map<string, Promise<void>>();
  // blueprintId -> the modifiedAt whose render failed. Bounded and
  // insertion-ordered, so the oldest entry is the cheap eviction at the cap.
  private failedRenders = new Map<string, number>();
  private renderQueueTail: Promise<unknown> = Promise.resolve();
  private renderQueueDepth = 0;

  // The versioned L1 root: <cache root>/v<PREVIEW_RENDER_VERSION>.
  private readonly cacheDir: string;
  private readonly idleShutdownMs: number;
  private readonly renderMasterFn: RenderMasterFn;
  private readonly renderQueueMax: number;
  private readonly maxRenderItems: number;
  private readonly disabled: boolean;

  constructor(options?: {
    cacheDir?: string;
    renderMasterFn?: RenderMasterFn;
    idleShutdownMs?: number;
    renderQueueMax?: number;
    maxRenderItems?: number;
    disabled?: boolean;
  }) {
    const cacheRoot =
      options?.cacheDir ??
      process.env.PREVIEW_CACHE_DIR ??
      path.resolve(__dirname, '../../../preview-cache');
    this.cacheDir = PreviewImageService.l1VersionDir(cacheRoot);
    // Files from earlier render versions are never read again; free the space
    // in the background. A failure only leaves them on disk.
    runInBackground(PreviewImageService.pruneStaleL1(cacheRoot)).catch(e =>
      console.log('preview cache: pruning earlier render versions failed:', e)
    );
    // Shut the worker down after 5 minutes of quiet (0 disables).
    //
    // This used to default to 0 -- keep the worker resident, because "a warm
    // worker is what keeps renders off the cold-start path". That reasoning did
    // not survive measurement: on a 512MB instance the RSS recycle cap resolves
    // to 192MB while the worker's idle RSS is ~211MB, so it exits after every
    // single render anyway. The residency bought no warmth, and it cost ~211MB
    // held permanently -- 41% of the container, against a ~190MB API parent,
    // which is why a 512MB box sat at ~78% of its memory alert threshold before
    // serving a single request.
    //
    // Raising the cap above that floor to actually keep the worker warm was
    // tried and rejected: it lets the worker survive one more render before
    // recycling, which measured as peak RSS 232MB -> 297MB. With a ~190MB
    // parent that is 82% -> 95% of a 512MB instance, to save a fork. See the
    // boot warning in preview-render-worker.ts, which reports the condition.
    //
    // Renders are the rare path: variants are cached on disk (L1) and in Mongo
    // (L2), so the overwhelming majority of preview requests never fork
    // anything. Paying a cold start on the first miss after a quiet spell is a
    // far better trade than holding a fifth of a gigabyte to avoid it.
    this.idleShutdownMs =
      options?.idleShutdownMs ?? Number(process.env.PREVIEW_WORKER_IDLE_MS ?? 5 * 60_000);
    this.renderMasterFn =
      options?.renderMasterFn ?? ((mdb, context) => this.renderMasterInWorker(mdb, context));
    const queueMaxRaw =
      options?.renderQueueMax ?? Number(process.env.PREVIEW_RENDER_QUEUE_MAX ?? 8);
    this.renderQueueMax = Number.isFinite(queueMaxRaw) && queueMaxRaw > 0 ? queueMaxRaw : 8;
    const maxItemsRaw =
      options?.maxRenderItems ??
      Number(process.env.PREVIEW_MAX_RENDER_ITEMS ?? DEFAULT_MAX_RENDER_ITEMS);
    this.maxRenderItems =
      Number.isFinite(maxItemsRaw) && maxItemsRaw > 0 ? maxItemsRaw : DEFAULT_MAX_RENDER_ITEMS;
    // Default off in tests (no canvas/PIXI in CI) and behind an env kill switch.
    this.disabled =
      options?.disabled ??
      (process.env.PREVIEW_RENDER_DISABLED === '1' || process.env.NODE_ENV === 'test');
  }

  /** Where the current render version keeps its L1 files, under the cache root. */
  public static l1VersionDir(cacheRoot: string): string {
    return path.join(cacheRoot, 'v' + PREVIEW_RENDER_VERSION);
  }

  /**
   * Remove what earlier render versions left in the cache root: the older
   * `v<N>` directories and the pre-versioning layout, one directory per
   * blueprint id at the root. Only names of those two shapes are touched, and
   * a newer version's directory is kept, so a rolled-back build does not
   * discard the cache the release it replaced will want back.
   */
  public static async pruneStaleL1(cacheRoot: string): Promise<number> {
    let entries: string[];
    try {
      entries = await fs.promises.readdir(cacheRoot);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const entry of entries) {
      const version = /^v(\d+)$/.exec(entry);
      const stale = version
        ? Number(version[1]) < PREVIEW_RENDER_VERSION
        : /^[0-9a-f]{24}$/i.test(entry);
      if (!stale) continue;
      await fs.promises.rm(path.join(cacheRoot, entry), { recursive: true, force: true });
      removed++;
    }
    return removed;
  }

  /**
   * Drop the L1 files of blueprints whose content has been erased (account
   * deletion). Nothing would serve them — every preview route checks the
   * blueprint is live first — so this is about not keeping the pictures, not
   * about hiding them. The Mongo rows are the caller's to delete.
   *
   * Every render version under the cache root is covered, not only this
   * build's: after a rollback the root still holds the newer build's files
   * (pruneStaleL1 keeps them on purpose), and those are the same pictures.
   *
   * Every directory is attempted; one that is already gone counts as done.
   * Rejects, after trying them all, if any could not be removed, so the caller
   * knows the pictures are still on disk.
   */
  public async evict(blueprintIds: string[]): Promise<void> {
    const cacheRoot = path.dirname(this.cacheDir);
    const versionDirs = new Set([this.cacheDir]);
    for (const entry of await fs.promises.readdir(cacheRoot).catch(() => [] as string[])) {
      if (/^v\d+$/.test(entry)) versionDirs.add(path.join(cacheRoot, entry));
    }

    const failed: string[] = [];
    let firstError: unknown = null;
    for (const id of blueprintIds) {
      // The id becomes a path segment: only ever a 24-hex ObjectId.
      if (!/^[0-9a-f]{24}$/i.test(id)) continue;
      for (const dir of versionDirs) {
        try {
          await fs.promises.rm(path.join(dir, id), { recursive: true, force: true });
        } catch (err) {
          if (!failed.includes(id)) failed.push(id);
          if (firstError == null) firstError = err;
        }
      }
    }
    if (failed.length > 0) {
      const reason = firstError instanceof Error ? firstError.message : String(firstError);
      throw new Error(
        `preview cache: could not remove ${failed.length} director${failed.length === 1 ? 'y' : 'ies'} ` +
          `(${failed.slice(0, 5).join(', ')}${failed.length > 5 ? ', ...' : ''}): ${reason}`
      );
    }
  }

  private variantPath(blueprintId: string, variant: PreviewVariant): string {
    return path.join(this.cacheDir, blueprintId, variant);
  }

  private static contentType(variant: PreviewVariant): string {
    return variant.endsWith('.png') ? 'image/png' : 'image/webp';
  }

  /**
   * Serve a variant for the blueprint, rendering and caching all variants on
   * a miss. `modifiedAt` drives freshness. Returns null when rendering is
   * disabled or fails (callers fall back to the legacy stored thumbnail).
   */
  public async getVariant(
    blueprintId: string,
    modifiedAt: Date | null | undefined,
    variant: PreviewVariant,
    loadMdb: () => Promise<unknown | null>
  ): Promise<PreviewRenderResult | null> {
    const filePath = this.variantPath(blueprintId, variant);

    const cached = this.readIfFresh(filePath, modifiedAt);
    if (cached) return { buffer: cached, contentType: PreviewImageService.contentType(variant) };

    // L2: a durable row survives redeploys; hydrate the disk cache so the
    // next request for this variant is an L1 hit. Serving from Mongo is not
    // rendering, so this path stays live even when rendering is disabled.
    const stored = await this.readFromMongo(blueprintId, variant, modifiedAt);
    if (stored) {
      try {
        await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
        await fs.promises.writeFile(filePath, stored.buffer);
      } catch {
        // Hydration is an optimization; serving the bytes is what matters.
      }
      return stored;
    }

    if (this.disabled) return null;

    try {
      await this.renderSingleFlight(blueprintId, modifiedAt, loadMdb);
    } catch (e) {
      // Both of these were already described, once, by recordFailedRender:
      // a skip is the negative cache doing its job, and a size refusal says
      // everything in one line. Re-logging them with a stack per request is
      // exactly the noise this change exists to remove.
      // console.log: the test harness fails any test touching console.error
      if (!(e instanceof PreviewRenderSkippedError) && !(e instanceof PreviewRenderTooLargeError))
        console.log(`Preview render failed for ${blueprintId}:`, e);
      return null;
    }

    try {
      const buffer = await fs.promises.readFile(filePath);
      return { buffer, contentType: PreviewImageService.contentType(variant) };
    } catch {
      return null;
    }
  }

  private readIfFresh(filePath: string, modifiedAt: Date | null | undefined): Buffer | null {
    if (!this.isFresh(filePath, modifiedAt)) return null;
    try {
      return fs.readFileSync(filePath);
    } catch {
      return null;
    }
  }

  private isFresh(filePath: string, modifiedAt: Date | null | undefined): boolean {
    try {
      const stat = fs.statSync(filePath);
      return modifiedAt == null || stat.mtimeMs > modifiedAt.getTime();
    } catch {
      return false;
    }
  }

  // --- Mongo (L2) storage ---

  /** The Mongo twin of the disk mtime rule, plus the render-version gate. */
  public static isRowFresh(
    sourceModifiedAt: Date | null | undefined,
    modifiedAt: Date | null | undefined,
    renderVersion: number | null | undefined
  ): boolean {
    if (renderVersion !== PREVIEW_RENDER_VERSION) return false;
    if (modifiedAt == null) return true;
    return sourceModifiedAt != null && sourceModifiedAt.getTime() >= modifiedAt.getTime();
  }

  private static mongoAvailable(): boolean {
    return PreviewImageModel.model != null && mongoose.connection.readyState === 1;
  }

  private async readFromMongo(
    blueprintId: string,
    variant: PreviewVariant,
    modifiedAt: Date | null | undefined
  ): Promise<PreviewRenderResult | null> {
    if (!PreviewImageService.mongoAvailable()) return null;
    try {
      const row = await PreviewImageModel.model.findOne({ blueprintId, variant }).lean();
      if (
        !row ||
        !PreviewImageService.isRowFresh(row.sourceModifiedAt, modifiedAt, row.renderVersion)
      )
        return null;
      // lean() may surface the bytes as a driver Binary instead of a Buffer.
      const bytes: any = row.bytes;
      const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer);
      return { buffer, contentType: row.contentType };
    } catch (e) {
      console.log(`preview Mongo read failed for ${blueprintId}/${variant}:`, e);
      return null;
    }
  }

  /**
   * True when every variant has a fresh durable row. Errors (and an
   * unavailable Mongo) read as stale — callers just render. Public for the
   * backfill script, which uses it to skip already-stored blueprints.
   */
  public async allFreshInMongo(
    blueprintId: string,
    modifiedAt: Date | null | undefined
  ): Promise<boolean> {
    if (!PreviewImageService.mongoAvailable()) return false;
    try {
      const rows = await PreviewImageModel.model
        .find({ blueprintId })
        .select('variant sourceModifiedAt renderVersion')
        .lean();
      const byVariant = new Map(rows.map(row => [row.variant, row]));
      return PREVIEW_VARIANTS.every(variant => {
        const row = byVariant.get(variant);
        return (
          row != null &&
          PreviewImageService.isRowFresh(row.sourceModifiedAt, modifiedAt, row.renderVersion)
        );
      });
    } catch {
      return false;
    }
  }

  private async writeToMongo(
    blueprintId: string,
    modifiedAt: Date | null | undefined,
    buffers: { variant: PreviewVariant; buffer: Buffer }[]
  ): Promise<void> {
    if (!PreviewImageService.mongoAvailable()) return;
    try {
      const renderedAt = new Date();
      await PreviewImageModel.model.bulkWrite(
        buffers.map(({ variant, buffer }) => ({
          updateOne: {
            filter: { blueprintId, variant },
            update: {
              $set: {
                bytes: buffer,
                contentType: PreviewImageService.contentType(variant),
                renderedAt,
                sourceModifiedAt: modifiedAt ?? null,
                renderVersion: PREVIEW_RENDER_VERSION,
              },
            },
            upsert: true,
          },
        }))
      );
    } catch (e) {
      // Durability is best-effort per render: the disk copy still serves,
      // and the backfill script / next render retries the Mongo write.
      console.log(`preview Mongo write failed for ${blueprintId}:`, e);
    }
  }

  /**
   * Render-on-write (spec/social/preview-images-perf-2.md Phase 2):
   * fire-and-forget render of every variant so the first browse view after a
   * save/fork/restore serves from cache. Skips when the cache is already
   * fresh; shares the single-flight map and queue cap with getVariant, so a
   * shed or failed render just means the lazy read path picks it up later —
   * never a user-visible failure. The returned promise never rejects; request
   * paths don't await it.
   */
  public prerender(
    blueprintId: string,
    modifiedAt: Date | null | undefined,
    loadMdb: () => Promise<unknown | null>
  ): Promise<void> {
    if (this.disabled) return Promise.resolve();
    const allFresh = PREVIEW_VARIANTS.every(variant =>
      this.isFresh(this.variantPath(blueprintId, variant), modifiedAt)
    );
    if (allFresh) return Promise.resolve();

    return runInBackground(
      (async () => {
        // Fresh durable rows mean the read path serves (and hydrates disk)
        // without rendering — nothing to do.
        if (await this.allFreshInMongo(blueprintId, modifiedAt)) return;
        await this.renderSingleFlight(blueprintId, modifiedAt, loadMdb);
      })().catch(e => {
        if (!(e instanceof PreviewRenderSkippedError))
          console.log(`preview prerender failed for ${blueprintId}:`, e);
      })
    );
  }

  /**
   * Render every variant and write them to disk + Mongo, deduplicating
   * concurrent requests per blueprint (one master render produces every
   * variant). Used by the read path, prerender and the backfill script.
   */
  public renderAndStore(
    blueprintId: string,
    modifiedAt: Date | null | undefined,
    loadMdb: () => Promise<unknown | null>
  ): Promise<void> {
    // The read path and prerender check the kill switch themselves; this is
    // the batch entry point, and it must not fork a worker behind it.
    if (this.disabled)
      return Promise.reject(
        new PreviewRenderDisabledError('preview rendering is disabled (PREVIEW_RENDER_DISABLED)')
      );
    return this.renderSingleFlight(blueprintId, modifiedAt, loadMdb);
  }

  /**
   * The negative cache: the single change that turns "site down" into "three
   * blueprints show their old thumbnail".
   *
   * A render that aborts the worker used to leave no trace, so every later
   * request for that preview forked another worker to die the same way — a
   * demand-driven crash loop that starves one shared vCPU. Remembering the
   * failure against the blueprint's modifiedAt short-circuits those repeats to
   * the legacy-thumbnail fallback. A new modifiedAt (the blueprint was edited,
   * so it may well render now) clears the entry and earns a fresh attempt.
   *
   * Deliberately no TTL: the entry is cleared by an edit or by a process
   * restart, and a timer would just reinstate the retry storm on a schedule.
   */
  private renderSingleFlight(
    blueprintId: string,
    modifiedAt: Date | null | undefined,
    loadMdb: () => Promise<unknown | null>
  ): Promise<void> {
    const failedAt = this.failedRenders.get(blueprintId);
    if (failedAt != null) {
      if (failedAt === modifiedAtKey(modifiedAt)) {
        return Promise.reject(
          new PreviewRenderSkippedError(`preview render previously failed for ${blueprintId}`)
        );
      }
      // Edited since it failed — this is a different blueprint now.
      this.failedRenders.delete(blueprintId);
    }

    let render = this.inFlight.get(blueprintId);
    if (!render) {
      render = this.renderAllVariants(blueprintId, modifiedAt, loadMdb)
        .catch(e => {
          this.recordFailedRender(blueprintId, modifiedAt, e);
          throw e;
        })
        .finally(() => this.inFlight.delete(blueprintId));
      this.inFlight.set(blueprintId, render);
    }
    return render;
  }

  /** Remember a failure, evicting the oldest entry at the cap. Logs once. */
  private recordFailedRender(
    blueprintId: string,
    modifiedAt: Date | null | undefined,
    error: unknown
  ) {
    // Allowlist, not a denylist: this cache has no TTL, so an entry written
    // for the wrong reason hides a preview until the blueprint is edited or
    // the process restarts. Only two failures earn one — the blueprint is
    // too large to attempt, or the master render itself failed.
    //
    // Everything else is infrastructure and must stay retryable: a loadMdb
    // error (a transient Mongo hiccup would otherwise blacklist a perfectly
    // renderable blueprint), a cache-dir write failure (a full disk would
    // blacklist the whole corpus, one request at a time), a sharp failure
    // deriving the variants, and a queue shed, which says the server was busy
    // and nothing at all about this blueprint.
    if (
      !(error instanceof PreviewRenderTooLargeError) &&
      !(error instanceof PreviewMasterRenderError)
    )
      return;

    if (this.failedRenders.size >= MAX_FAILED_RENDER_ENTRIES) {
      this.failedRenders.delete(this.failedRenders.keys().next().value as string);
    }
    this.failedRenders.set(blueprintId, modifiedAtKey(modifiedAt));
    console.log(
      `preview render giving up on ${blueprintId} (modifiedAt=${modifiedAt?.toISOString() ?? 'null'}):` +
        ` ${error instanceof Error ? error.message : String(error)}` +
        ` — serving the legacy thumbnail until it is edited`
    );
  }

  /** Test/diagnostic hook: how many blueprints are currently blacklisted. */
  public get failedRenderCount(): number {
    return this.failedRenders.size;
  }

  /**
   * One render at a time, start to finish: the master in the worker, then the
   * variants sharp derives from it in this process.
   *
   * The master was serialized first: the worker rasterizes one blueprint at a
   * time, so dispatching concurrently only made every caller share one
   * wall-clock timeout budget — a page of card requests would queue on the
   * worker and then all time out together. The render timeout covers only
   * the active master render.
   *
   * The derivatives used to run outside the queue, as many at once as there
   * were masters finished. They are the larger half of a render (about 1.5 s
   * of sharp against 0.8 s of master on the production box), so a burst
   * stacked them on the two vCPUs the API and Mongo also run on: after the
   * 2026-12-27 deploy re-rendered every preview, the median derivative step
   * went from 1.6 s to 4.1 s (p90 12 s) and /api/getblueprints' p95 from
   * 120 ms to 760 ms. Inside the queue a burst is a longer wait, and past
   * the depth cap a shed, instead of a slower site.
   *
   * Depth is capped so a pile-up fails fast (callers serve the legacy
   * thumbnail) instead of holding requests for minutes. A slot now lasts the
   * whole render, so the same cap is reached sooner than when it counted
   * masters alone.
   */
  private enqueueRender<T>(
    mdb: unknown,
    context: RenderContext,
    derive: (master: MasterImage) => Promise<T>
  ): Promise<{
    derived: T;
    queueWaitMs: number;
    masterMs: number;
    derivativesMs: number;
    cold: boolean;
  }> {
    if (this.renderQueueDepth >= this.renderQueueMax) {
      return Promise.reject(
        new PreviewQueueFullError(`preview render queue full (${this.renderQueueDepth} waiting)`)
      );
    }
    this.renderQueueDepth++;
    const enqueuedAt = Date.now();
    const render = this.renderQueueTail.then(async () => {
      const startedAt = Date.now();
      const cold = this.worker == null;
      // Tagged so recordFailedRender can tell a render that actually failed
      // from a Mongo/disk hiccup somewhere else in renderAllVariants. Only
      // the master is tagged: a sharp failure deriving the variants stays
      // retryable.
      const master = await this.renderMasterFn(mdb, context).catch(e => {
        throw e instanceof PreviewMasterRenderError ? e : new PreviewMasterRenderError(e);
      });
      const derivativesStart = Date.now();
      const derived = await derive(master);
      return {
        derived,
        queueWaitMs: startedAt - enqueuedAt,
        masterMs: derivativesStart - startedAt,
        derivativesMs: Date.now() - derivativesStart,
        cold,
      };
    });
    this.renderQueueTail = render.catch(() => undefined);
    return render.finally(() => this.renderQueueDepth--);
  }

  // Composites a phase-aligned grid at cell pitch behind the (still
  // transparent) artwork, when framing is known and dense enough to read as
  // a grid; otherwise passes the artwork through unchanged. The grid is
  // drawn *under* the artwork (compositing the artwork over it) so the
  // artwork's opaque pixels still cover it exactly as before — only the
  // transparent gaps a fixed-size CSS grid used to fill get real lines.
  private async compositeGrid(
    artwork: ReturnType<typeof sharp>,
    width: number,
    height: number,
    framing: PreviewFraming | undefined,
    scale: number
  ): Promise<Buffer> {
    const artworkPng = await artwork.png().toBuffer();
    const svg = framing && buildPreviewGridSvg(width, height, framing, scale);
    if (!svg) return artworkPng;
    return sharp(Buffer.from(svg))
      .composite([{ input: artworkPng }])
      .png()
      .toBuffer();
  }

  /**
   * The master's content, trimmed of its transparent framing and fitted into
   * a width x height box with a margin: the artwork at its new size, where it
   * goes, and the cell grid for the whole box. A master with nothing drawn on
   * it comes back whole (sharp's trim leaves a blank image alone).
   */
  private async fitTrimmed(
    master: ReturnType<typeof sharp>,
    framing: PreviewFraming | undefined,
    boxWidth: number,
    boxHeight: number,
    margin: number,
    maxScale = Infinity
  ): Promise<{ input: Buffer; left: number; top: number }[]> {
    const { data, info } = await master
      .clone()
      .trim({ background: TRANSPARENT, threshold: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const scale = Math.min(
      (boxWidth - margin * 2) / info.width,
      (boxHeight - margin * 2) / info.height,
      maxScale
    );
    const width = Math.max(1, Math.round(info.width * scale));
    const height = Math.max(1, Math.round(info.height * scale));
    const left = Math.round((boxWidth - width) / 2);
    const top = Math.round((boxHeight - height) / 2);
    const artwork = await sharp(data, {
      raw: { width: info.width, height: info.height, channels: info.channels as 4 },
    })
      .resize(width, height, { fit: 'fill' })
      .png()
      .toBuffer();

    // The grid follows the artwork through the trim (sharp reports the
    // removed margin as a negative offset) and the scale, so its lines still
    // fall on cell boundaries.
    const layers: { input: Buffer; left: number; top: number }[] = [];
    if (framing) {
      const fitted: PreviewFraming = {
        tileSize: framing.tileSize,
        offsetPx: {
          x: framing.offsetPx.x + (info.trimOffsetLeft ?? 0) + left / scale,
          y: framing.offsetPx.y + (info.trimOffsetTop ?? 0) + top / scale,
        },
      };
      const svg = buildPreviewGridSvg(boxWidth, boxHeight, fitted, scale);
      if (svg) layers.push({ input: Buffer.from(svg), left: 0, top: 0 });
    }
    layers.push({ input: artwork, left, top });
    return layers;
  }

  /**
   * The card: the build itself, as large as a 480x300 card holds it, on a
   * transparent ground (the page's CSS paints the board behind it).
   */
  private async renderCard(
    master: ReturnType<typeof sharp>,
    framing: PreviewFraming | undefined,
    masterSize: number
  ): Promise<Buffer> {
    const layers = await this.fitTrimmed(
      master,
      framing,
      CARD_WIDTH,
      CARD_HEIGHT,
      CARD_MARGIN,
      // Stated for a full-size master; a smaller one (a test double) is
      // allowed the enlargement that brings it to the same size first.
      (CARD_MAX_UPSCALE * MASTER_SIZE) / masterSize
    );
    return sharp({
      create: { width: CARD_WIDTH, height: CARD_HEIGHT, channels: 4, background: TRANSPARENT },
    })
      .composite(layers)
      .webp({ quality: 82 })
      .toBuffer();
  }

  /**
   * The Open Graph unfurl: the master's content, trimmed of its transparent
   * framing, fitted into a 1200x630 card with a margin, on the site's own
   * board ground and cell grid. A card and the details hero get that ground
   * from CSS behind a transparent image; an unfurl has no CSS, so it is baked
   * in. It was white until 2026-11, which washed out the translucent pipes
   * and read as a blank page in Discord's dark theme.
   */
  private async renderOg(
    master: ReturnType<typeof sharp>,
    framing: PreviewFraming | undefined
  ): Promise<Buffer> {
    const layers = await this.fitTrimmed(master, framing, OG_WIDTH, OG_HEIGHT, OG_MARGIN);
    return sharp({
      create: { width: OG_WIDTH, height: OG_HEIGHT, channels: 4, background: OG_GROUND },
    })
      .composite(layers)
      .flatten({ background: OG_GROUND })
      .png()
      .toBuffer();
  }

  /**
   * The three served variants of one master. All sharp, all CPU: this runs
   * inside the render queue's slot (enqueueRender), so no two blueprints
   * derive at once. The three run together; they are one render's work.
   */
  private async deriveVariants(
    masterImage: MasterImage
  ): Promise<{ variant: PreviewVariant; buffer: Buffer }[]> {
    const master = Buffer.isBuffer(masterImage)
      ? sharp(masterImage)
      : sharp(masterImage.raw, {
          raw: { width: masterImage.width, height: masterImage.height, channels: 4 },
        });
    // Absent for a legacy renderMasterFn test double (a plain Buffer, no way
    // to carry framing) — compositeGrid treats that the same as "too sparse
    // to draw", i.e. no grid.
    const framing = Buffer.isBuffer(masterImage) ? undefined : (masterImage.framing ?? undefined);
    const masterMeta = await master.clone().metadata();
    const masterSize = masterMeta.width ?? MASTER_SIZE;

    const card = this.renderCard(master, framing, masterSize);
    const hero = this.compositeGrid(master.clone(), masterSize, masterSize, framing, 1).then(buf =>
      sharp(buf).webp({ quality: 82 }).toBuffer()
    );
    const og = this.renderOg(master, framing);

    // allSettled, not all: when one variant fails the other two are still
    // running, and returning then would free the slot under them.
    const [cardRes, heroRes, ogRes] = await Promise.allSettled([card, hero, og]);
    if (cardRes.status === 'rejected') throw cardRes.reason;
    if (heroRes.status === 'rejected') throw heroRes.reason;
    if (ogRes.status === 'rejected') throw ogRes.reason;
    return [
      { variant: 'card.webp', buffer: cardRes.value },
      { variant: 'hero.webp', buffer: heroRes.value },
      { variant: 'og.png', buffer: ogRes.value },
    ];
  }

  private async renderAllVariants(
    blueprintId: string,
    modifiedAt: Date | null | undefined,
    loadMdb: () => Promise<unknown | null>
  ) {
    const totalStart = Date.now();
    const mdb = await loadMdb();
    if (mdb == null) throw new Error('blueprint has no data');
    const loadMdbMs = Date.now() - totalStart;

    // Pre-flight: refuse before forking anything. Above the threshold the
    // worker does not fail, it *dies* — see DEFAULT_MAX_RENDER_ITEMS. The
    // throw is recorded by the negative cache, so this costs one blueprint
    // load once, not one per request.
    const { itemCount, distinctPrefabs } = summarizeBlueprintItems(mdb);
    if (itemCount > this.maxRenderItems) {
      throw new PreviewRenderTooLargeError(
        `blueprint too large to render (${itemCount} items > ${this.maxRenderItems})`
      );
    }

    const {
      derived: variantBuffers,
      queueWaitMs,
      masterMs,
      derivativesMs,
      cold,
    } = await this.enqueueRender(mdb, { blueprintId, itemCount, distinctPrefabs }, masterImage =>
      this.deriveVariants(masterImage)
    );

    const dir = path.join(this.cacheDir, blueprintId);
    await fs.promises.mkdir(dir, { recursive: true });
    await Promise.all(
      variantBuffers.map(({ variant, buffer }) =>
        fs.promises.writeFile(path.join(dir, variant), buffer)
      )
    );
    const mongoStart = Date.now();
    await this.writeToMongo(blueprintId, modifiedAt, variantBuffers);

    // Phase timings (spec/social/preview-images-perf.md Phase 0). The worker
    // logs its own sub-phases (import/textures/rasterize/encode) per request.
    console.log(
      `preview render ${blueprintId} (${itemCount} items, ${distinctPrefabs} prefabs): loadMdb=${loadMdbMs}ms` +
        ` queueWait=${queueWaitMs}ms` +
        ` master=${masterMs}ms${cold ? ' (cold)' : ''}` +
        ` derivatives=${derivativesMs}ms` +
        ` mongo=${Date.now() - mongoStart}ms total=${Date.now() - totalStart}ms` +
        ` parentRss=${Math.round(process.memoryUsage().rss / (1024 * 1024))}MB`
    );
  }

  // --- worker process management ---

  private renderMasterInWorker(mdb: unknown, context?: RenderContext): Promise<RawMaster> {
    return this.ensureWorker().then(
      () =>
        new Promise<RawMaster>((resolve, reject) => {
          const requestId = this.nextRequestId++;
          const timer = setTimeout(() => {
            this.pending.delete(requestId);
            // Renders are serialized, so a timeout means the worker is wedged
            // on this render; recycle it so the next render forks fresh
            // instead of waiting behind the stuck one.
            this.stopWorker();
            reject(new Error('preview render timed out'));
          }, RENDER_TIMEOUT_MS);
          this.pending.set(requestId, { resolve, reject, timer });
          // blueprintId and the counts are for the worker's logs only: a render
          // that aborts the process has to name itself, or the id is
          // recoverable only by working backwards from Mongo.
          this.worker!.send({
            type: 'render',
            requestId,
            mdb,
            size: MASTER_SIZE,
            blueprintId: context?.blueprintId,
            itemCount: context?.itemCount,
            distinctPrefabs: context?.distinctPrefabs,
          });
          this.scheduleIdleShutdown();
        })
    );
  }

  private ensureWorker(): Promise<void> {
    if (this.worker && this.workerReady) return this.workerReady;

    const workerModule = path.join(__dirname, 'preview-render-worker');
    const isTs = __filename.endsWith('.ts');
    // Choose the worker's heap ceiling rather than inheriting whatever V8
    // derives from os.totalmem(). Same number the instance was already
    // getting by accident, but now it is a decision, it is logged, and it
    // does not move when the instance is resized or Node is upgraded.
    const { maxOldSpaceMb } = resolveMaxOldSpaceMb();
    const worker = fork(workerModule + (isTs ? '.ts' : '.js'), [], {
      execArgv: [
        ...(isTs ? ['-r', 'ts-node/register/transpile-only'] : []),
        ...workerHeapExecArgv(maxOldSpaceMb),
      ],
      env: { ...process.env, TS_NODE_TRANSPILE_ONLY: '1' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      // Structured clone instead of JSON: the rendered master crosses the
      // channel as a Buffer, not a base64 string inside a JSON megastring.
      serialization: 'advanced',
    });
    this.worker = worker;

    this.workerReady = new Promise<void>((resolve, reject) => {
      const startTimer = setTimeout(() => {
        reject(new Error('preview render worker did not start in time'));
        this.stopWorker();
      }, WORKER_START_TIMEOUT_MS);

      worker.on('message', (message: any) => {
        if (message?.type === 'ready') {
          clearTimeout(startTimer);
          this.scheduleIdleShutdown();
          resolve();
          return;
        }
        if (message?.type === 'rendered' || message?.type === 'error') {
          const pendingRequest = this.pending.get(message.requestId);
          if (!pendingRequest) return;
          this.pending.delete(message.requestId);
          clearTimeout(pendingRequest.timer);
          if (message.type === 'rendered') {
            pendingRequest.resolve({
              raw: Buffer.isBuffer(message.raw) ? message.raw : Buffer.from(message.raw),
              width: message.width,
              height: message.height,
              framing: message.framing,
            });
          } else pendingRequest.reject(new Error(message.message));
          // Restart the idle clock from the render's *completion*, not its
          // dispatch: the timer armed at send time has been counting down
          // through the render itself, so a long render would otherwise be
          // followed by a shutdown almost immediately, and "5 minutes of
          // quiet" would mean 5 minutes minus however long the render took.
          this.scheduleIdleShutdown();
        }
      });

      worker.on('exit', (code, signal) => {
        clearTimeout(startTimer);
        // Stale exit: this worker was already stopped/replaced (kill() fires
        // 'exit' asynchronously). Don't touch the current worker's state.
        if (this.worker !== worker) return;
        // code/signal distinguish a crash (code>0), an OOM/external kill
        // (signal, e.g. SIGKILL from the cgroup) and our own idle shutdown.
        const reason = `preview render worker exited (code=${code}, signal=${signal})`;
        for (const [, pendingRequest] of this.pending) {
          clearTimeout(pendingRequest.timer);
          pendingRequest.reject(new Error(reason));
        }
        this.pending.clear();
        this.worker = null;
        this.workerReady = null;
        reject(new Error(reason));
        // A clean self-exit is the RSS recycle (the worker only does it
        // between renders). Re-fork right away so the next render stays warm.
        // Crashes (code>0) and signals stay lazy — no re-fork loop.
        if (code === 0 && signal == null) setImmediate(() => this.warmUp());
      });

      worker.on('error', err => {
        clearTimeout(startTimer);
        this.worker = null;
        this.workerReady = null;
        reject(err);
      });
    });

    return this.workerReady;
  }

  /**
   * The numbers /api/health reports: whether a worker is resident, how deep
   * the render queue is against its cap, how many renders are in flight and
   * how many blueprints the negative cache is holding back. Cheap enough for
   * a 30-second healthcheck; nothing here touches disk or Mongo.
   */
  public getStats(): {
    worker: 'disabled' | 'up' | 'down';
    queueDepth: number;
    queueMax: number;
    inFlight: number;
    failedRenders: number;
  } {
    return {
      worker: this.disabled ? 'disabled' : this.worker ? 'up' : 'down',
      queueDepth: this.renderQueueDepth,
      queueMax: this.renderQueueMax,
      inFlight: this.inFlight.size,
      failedRenders: this.failedRenders.size,
    };
  }

  /**
   * Fork the render worker ahead of the first request (server boot, or after
   * an RSS recycle) so no request pays the ~10s cold start. No-op when
   * rendering is disabled or a worker is already up.
   */
  public warmUp() {
    if (this.disabled || this.worker) return;
    this.ensureWorker().catch(e => console.log('preview render worker warm-up failed:', e));
  }

  private scheduleIdleShutdown() {
    if (this.idleShutdownMs <= 0) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      // Both signals matter: `pending` is what the worker is rendering right
      // now, `renderQueueDepth` is what is waiting its turn behind it. Killing
      // the worker while the queue is non-empty would make the next queued
      // render re-fork and pay a cold start for no reason.
      if (this.pending.size === 0 && this.renderQueueDepth === 0) this.stopWorker();
      else this.scheduleIdleShutdown();
    }, this.idleShutdownMs);
    this.idleTimer.unref();
  }

  public stopWorker() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.worker) {
      this.worker.kill();
      this.worker = null;
      this.workerReady = null;
    }
  }
}
