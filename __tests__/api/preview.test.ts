import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import os from 'os';
import sharp from 'sharp';
import sinon from 'sinon';
import childProcess from 'child_process';
import { EventEmitter } from 'events';

// Load test environment first
dotenv.config({ path: path.resolve(__dirname, '../../.env.test') });
process.env.NODE_ENV = 'test';

import { TestSetup } from '../setup/testSetup';
import { BlueprintModel } from '../../app/api/models/blueprint';
import { BlueprintVersionModel } from '../../app/api/models/blueprint-version';
import { PreviewImageModel } from '../../app/api/models/preview-image';
import {
  PreviewImageService,
  PreviewRenderDisabledError,
  PREVIEW_RENDER_VERSION,
  RenderContext,
  PREVIEW_VARIANTS,
} from '../../app/api/services/preview-image-service';
import {
  resolveMaxOldSpaceMb,
  DEFAULT_MAX_SEMI_SPACE_MB,
} from '../../app/api/services/render-memory';
import { Types } from 'mongoose';
import { drainBackgroundTasks } from '../../app/api/services/background-tasks';

// A promise plus the function that resolves it — lets a fake renderer signal
// "the render has started" and hold itself open until the test releases it.
function signal(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(r => (resolve = r));
  return { promise, resolve };
}

describe('Blueprint preview images', function () {
  let testData: any;
  let blueprintId: string;
  let tempDirs: string[];

  // A fresh cache dir, removed after the test whether it passed or not.
  function tempCacheDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(async function () {
    this.timeout(5000);
    tempDirs = [];
    testData = await TestSetup.beforeEach();
    blueprintId = testData.blueprints.popularBlueprint._id.toString();
  });

  afterEach(async function () {
    this.timeout(5000);
    // Finish any prerender before its cache dir goes.
    await drainBackgroundTasks();
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
    PreviewImageService.setInstance(null);
    await TestSetup.afterEach();
  });

  // Rendering is off under NODE_ENV=test; this turns it on with a blank master.
  const enableFakeRenderer = async () => {
    const master = await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 4,
        background: { r: 10, g: 200, b: 10, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    PreviewImageService.setInstance(
      new PreviewImageService({
        cacheDir: tempCacheDir('preview-headers-'),
        disabled: false,
        renderMasterFn: async () => master,
      })
    );
  };

  describe('GET /api/blueprints/:id/preview/:variant', function () {
    it('rejects malformed ids, unknown variants, and missing blueprints', async function () {
      expect(
        (await TestSetup.request().get('/api/blueprints/not-an-id/preview/card.webp')).status
      ).to.equal(400);
      expect(
        (await TestSetup.request().get(`/api/blueprints/${blueprintId}/preview/nope.gif`)).status
      ).to.equal(404);
      expect(
        (await TestSetup.request().get(`/api/blueprints/${new Types.ObjectId()}/preview/card.webp`))
          .status
      ).to.equal(404);
    });

    it('returns 404 for soft-deleted blueprints', async function () {
      await BlueprintModel.model.updateOne({ _id: blueprintId }, { deletedAt: new Date() });
      const response = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/card.webp`
      );
      expect(response.status).to.equal(404);
    });

    it('falls back to the legacy stored thumbnail when rendering is disabled', async function () {
      // NODE_ENV=test disables the render worker, so the endpoint must serve
      // the client-generated thumbnail stored on the document.
      const response = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/card.webp`
      );
      expect(response.status).to.equal(200);
      expect(response.headers['content-type']).to.match(/image\/png/);
      expect(response.body.length).to.be.greaterThan(0);
    });

    // The fallback stands in for a render that may work on the next request:
    // cached like one, it would be kept for a year on a versioned url.
    it('lets no cache keep the fallback in place of the render', async function () {
      this.timeout(10000);
      const url = `/api/blueprints/${blueprintId}/preview/card.webp?v=123`;
      const fallback = await TestSetup.request().get(url);
      expect(fallback.headers['content-type']).to.match(/image\/png/);
      expect(fallback.headers['cache-control']).to.equal('public, max-age=300');

      await enableFakeRenderer();
      const revalidated = await TestSetup.request()
        .get(url)
        .set('If-None-Match', fallback.headers['etag'] ?? '');
      expect(revalidated.status).to.equal(200);
      expect(revalidated.headers['content-type']).to.match(/image\/webp/);
      expect(revalidated.headers['cache-control']).to.equal('public, max-age=31536000, immutable');
      expect(revalidated.headers['etag']).to.contain(`${blueprintId}-`);
      expect(revalidated.headers['etag']).to.contain(`-v${PREVIEW_RENDER_VERSION}-`);
    });

    it('serves 304 when the ETag matches', async function () {
      this.timeout(10000);
      await enableFakeRenderer();
      const first = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/card.webp`
      );
      const response = await TestSetup.request()
        .get(`/api/blueprints/${blueprintId}/preview/card.webp`)
        .set('If-None-Match', first.headers['etag']);
      expect(response.status).to.equal(304);

      // A tag from before a render-version bump is not a match, so a cache
      // holding the old image gets the new one instead of a 304.
      const oldTag = first.headers['etag'].replace(
        `-v${PREVIEW_RENDER_VERSION}-`,
        `-v${PREVIEW_RENDER_VERSION - 1}-`
      );
      const preBump = await TestSetup.request()
        .get(`/api/blueprints/${blueprintId}/preview/card.webp`)
        .set('If-None-Match', oldTag);
      expect(preBump.status).to.equal(200);
      // The tag production served before the version was in it at all.
      const unversioned = first.headers['etag'].replace(`-v${PREVIEW_RENDER_VERSION}-`, '-');
      const legacy = await TestSetup.request()
        .get(`/api/blueprints/${blueprintId}/preview/card.webp`)
        .set('If-None-Match', unversioned);
      expect(legacy.status).to.equal(200);
    });

    it('marks versioned urls immutable and bare urls revalidatable', async function () {
      this.timeout(10000);
      await enableFakeRenderer();
      const versioned = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/card.webp?v=123`
      );
      expect(versioned.headers['cache-control']).to.equal('public, max-age=31536000, immutable');

      const bare = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/card.webp`
      );
      expect(bare.headers['cache-control']).to.equal('public, max-age=300');
    });

    it('serves rendered variants and re-renders when the blueprint is modified', async function () {
      this.timeout(10000);
      const cacheDir = tempCacheDir('preview-test-');
      let renderCount = 0;
      const fakeMaster = await sharp({
        create: {
          width: 64,
          height: 64,
          channels: 4,
          background: { r: 10, g: 200, b: 10, alpha: 1 },
        },
      })
        .png()
        .toBuffer();
      PreviewImageService.setInstance(
        new PreviewImageService({
          cacheDir,
          disabled: false,
          renderMasterFn: async () => {
            renderCount++;
            return fakeMaster;
          },
        })
      );

      const card = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/card.webp`
      );
      expect(card.status).to.equal(200);
      expect(card.headers['content-type']).to.match(/image\/webp/);
      expect(renderCount).to.equal(1);

      // Every variant comes from the single master render.
      const og = await TestSetup.request().get(`/api/blueprints/${blueprintId}/preview/og.png`);
      expect(og.status).to.equal(200);
      expect(og.headers['content-type']).to.match(/image\/png/);
      const ogMeta = await sharp(og.body).metadata();
      expect(ogMeta.width).to.equal(1200);
      expect(ogMeta.height).to.equal(630);
      expect(renderCount).to.equal(1);

      // Cached files are stale once the blueprint is modified again.
      await BlueprintModel.model.updateOne(
        { _id: blueprintId },
        { modifiedAt: new Date(Date.now() + 60_000) }
      );
      const rerendered = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/hero.webp`
      );
      expect(rerendered.status).to.equal(200);
      expect(renderCount).to.equal(2);
    });

    // Production keeps the L1 cache on a volume that outlives deploys, so a
    // render-version bump has to reach it too, not only the Mongo rows.
    it('re-renders instead of serving an L1 file left by an earlier render version', async function () {
      this.timeout(10000);
      const cacheRoot = tempCacheDir('preview-l1-version-');
      const stale = Buffer.from('stale preview bytes');
      // The pre-versioning layout and the previous version's directory.
      for (const dir of [blueprintId, 'v' + (PREVIEW_RENDER_VERSION - 1) + '/' + blueprintId]) {
        fs.mkdirSync(path.join(cacheRoot, dir), { recursive: true });
        fs.writeFileSync(path.join(cacheRoot, dir, 'card.webp'), stale);
      }
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      let renders = 0;
      const service = new PreviewImageService({
        cacheDir: cacheRoot,
        disabled: false,
        renderMasterFn: async () => {
          renders++;
          return fakeMaster;
        },
      });

      // Modified long ago: by the mtime rule alone, either stale file is fresh.
      const result = await service.getVariant(blueprintId, new Date(0), 'card.webp', async () => ({
        blueprintItems: [{ id: 'Generator' }],
      }));
      expect(renders).to.equal(1);
      expect(result!.buffer.equals(stale)).to.equal(false);
      expect(
        fs.existsSync(
          path.join(PreviewImageService.l1VersionDir(cacheRoot), blueprintId, 'card.webp')
        )
      ).to.equal(true);
    });

    it('prunes only what earlier render versions left in the cache root', async function () {
      const cacheRoot = tempCacheDir('preview-l1-prune-');
      const current = path.basename(PreviewImageService.l1VersionDir(cacheRoot));
      // A newer version's directory is what a rolled-back build finds.
      const newer = 'v' + (PREVIEW_RENDER_VERSION + 1);
      for (const dir of [current, newer, 'v1', '0123456789abcdef01234567', 'lost+found', 'notes'])
        fs.mkdirSync(path.join(cacheRoot, dir));

      expect(await PreviewImageService.pruneStaleL1(cacheRoot)).to.equal(2);
      expect(fs.readdirSync(cacheRoot).sort()).to.deep.equal(
        [current, newer, 'lost+found', 'notes'].sort()
      );
      // A cache root that does not exist yet is not an error.
      expect(await PreviewImageService.pruneStaleL1(path.join(cacheRoot, 'absent'))).to.equal(0);
    });

    it('derives variants from a raw-pixel master (the render worker format)', async function () {
      this.timeout(10000);
      const cacheDir = tempCacheDir('preview-raw-');
      // 64x64 opaque green RGBA — what the worker ships instead of a PNG.
      const raw = Buffer.alloc(64 * 64 * 4);
      for (let i = 0; i < raw.length; i += 4) {
        raw[i + 1] = 200;
        raw[i + 3] = 255;
      }
      PreviewImageService.setInstance(
        new PreviewImageService({
          cacheDir,
          disabled: false,
          renderMasterFn: async () => ({ raw, width: 64, height: 64 }),
        })
      );

      const card = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/card.webp`
      );
      expect(card.status).to.equal(200);
      expect(card.headers['content-type']).to.match(/image\/webp/);
      const cardMeta = await sharp(card.body).metadata();
      expect(cardMeta.width).to.equal(480);
      expect(cardMeta.height).to.equal(300);

      const og = await TestSetup.request().get(`/api/blueprints/${blueprintId}/preview/og.png`);
      expect(og.status).to.equal(200);
      const ogMeta = await sharp(og.body).metadata();
      expect(ogMeta.width).to.equal(1200);
      expect(ogMeta.height).to.equal(630);
      // Center pixel keeps the green channel — guards against channel swaps.
      const center = await sharp(og.body)
        .extract({ left: 600, top: 315, width: 1, height: 1 })
        .raw()
        .toBuffer();
      expect(center[1]).to.be.greaterThan(center[0]);
      expect(center[1]).to.be.greaterThan(center[2]);
    });

    it('renders one master at a time even when requests arrive together', async function () {
      this.timeout(10000);
      const cacheDir = tempCacheDir('preview-queue-');
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      let active = 0;
      let maxActive = 0;
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise(resolve => setTimeout(resolve, 20));
          active--;
          return fakeMaster;
        },
      });

      const ids = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()];
      const results = await Promise.all(
        ids.map(id =>
          service.getVariant(id.toString(), null, 'card.webp', async () => ({ items: [] }))
        )
      );

      results.forEach(result => expect(result).to.not.be.null);
      expect(maxActive).to.equal(1);
    });

    it('derives the variants of one blueprint at a time, inside the render queue', async function () {
      // The sharp work is the larger half of a render. Run outside the queue
      // it stacked up behind a burst of masters and slowed the whole API.
      const cacheDir = tempCacheDir('preview-derive-');
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      const events: string[] = [];
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => {
          events.push('master');
          return fakeMaster;
        },
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const internals = service as any;
      const deriveVariants = internals.deriveVariants.bind(service);
      let deriving = 0;
      let maxDeriving = 0;
      internals.deriveVariants = async (master: unknown) => {
        events.push('derive');
        deriving++;
        maxDeriving = Math.max(maxDeriving, deriving);
        // Long enough for the next master to start, were it free to.
        await new Promise(resolve => setTimeout(resolve, 20));
        try {
          return await deriveVariants(master);
        } finally {
          deriving--;
        }
      };

      const ids = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()];
      const results = await Promise.all(
        ids.map(id =>
          service.getVariant(id.toString(), null, 'card.webp', async () => ({ items: [] }))
        )
      );

      results.forEach(result => expect(result).to.not.be.null);
      expect(maxDeriving).to.equal(1);
      // The next master waits for the previous blueprint's variants.
      expect(events).to.deep.equal(['master', 'derive', 'master', 'derive', 'master', 'derive']);
    });

    it('keeps the queue slot until every variant has settled, when one fails', async function () {
      const cacheDir = tempCacheDir('preview-derive-fail-');
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      const events: string[] = [];
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        // The two requests reach the queue in either order, so the card that
        // fails is the one of the blueprint being rendered, not the first one
        // drawn. The slot lasts the whole render: the card drawn next belongs
        // to the master rendered last.
        renderMasterFn: async mdb => {
          events.push('master');
          failCard = mdb === failingMdb;
          return fakeMaster;
        },
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const internals = service as any;
      const renderOg = internals.renderOg.bind(service);
      const failingMdb = { items: [] };
      let failCard = false;
      const renderCard = internals.renderCard.bind(service);
      internals.renderCard = async (...args: unknown[]) => {
        if (failCard) throw new Error('card exploded');
        return renderCard(...args);
      };
      internals.renderOg = async (...args: unknown[]) => {
        // Outlives the card's rejection by a wide margin.
        await new Promise(resolve => setTimeout(resolve, 40));
        events.push('og settled');
        return renderOg(...args);
      };
      const loadMdb = async () => ({ items: [] });
      const failedId = new Types.ObjectId().toString();

      const [failed, next] = await Promise.all([
        service.getVariant(failedId, null, 'card.webp', async () => failingMdb),
        service.getVariant(new Types.ObjectId().toString(), null, 'card.webp', loadMdb),
      ]);

      expect(failed).to.be.null;
      expect(next).to.not.be.null;
      expect(events).to.deep.equal(['master', 'og settled', 'master', 'og settled']);
      // A sharp failure says nothing about the blueprint: it stays retryable.
      expect(service.failedRenderCount).to.equal(0);
    });

    it('fails fast (fallback, not hang) when the render queue is full', async function () {
      const cacheDir = tempCacheDir('preview-queue-');
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      const renderStarted = signal();
      const releaseFirst = signal();
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderQueueMax: 1,
        renderMasterFn: async () => {
          renderStarted.resolve();
          await releaseFirst.promise;
          return fakeMaster;
        },
      });
      const loadMdb = async () => ({ items: [] });

      const first = service.getVariant(new Types.ObjectId().toString(), null, 'card.webp', loadMdb);
      // getVariant awaits a real Mongo lookup before it reaches the queue-depth
      // check, so a single setImmediate tick isn't a reliable enough signal
      // that the first request has claimed its queue slot under CI load.
      // Wait for the render actually starting instead.
      await renderStarted.promise;

      // Queue holds one render (the active one); the next request is shed
      // immediately so the controller serves the legacy thumbnail.
      const second = await service.getVariant(
        new Types.ObjectId().toString(),
        null,
        'card.webp',
        loadMdb
      );
      expect(second).to.be.null;

      releaseFirst.resolve();
      expect(await first).to.not.be.null;
    });

    it('falls back to the legacy thumbnail when the renderer fails', async function () {
      const cacheDir = tempCacheDir('preview-test-');
      PreviewImageService.setInstance(
        new PreviewImageService({
          cacheDir,
          disabled: false,
          renderMasterFn: async () => {
            throw new Error('worker exploded');
          },
        })
      );

      const response = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/card.webp`
      );
      expect(response.status).to.equal(200);
      expect(response.headers['content-type']).to.match(/image\/png/);
    });
  });

  // ─── OOM containment ───────────────────────────────────────────────────────
  //
  // A render that exhausts the worker's heap aborts the process. Nothing used
  // to record that, so every later request for the same preview forked another
  // worker to die the same way — a demand-driven crash loop that starved one
  // shared vCPU until /api/health stopped answering. These cover the two
  // defences: remember the failure, and refuse the renders that cannot fit.

  describe('failed-render containment', function () {
    let cacheDir: string;

    beforeEach(function () {
      cacheDir = tempCacheDir('preview-oom-');
    });

    const mdbWith = (itemCount: number) => ({
      blueprintItems: Array.from({ length: itemCount }, () => ({ id: 'Generator' })),
    });

    it('does not re-render a blueprint whose render already failed', async function () {
      let renders = 0;
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => {
          renders++;
          throw new Error('worker exited (code=null, signal=SIGABRT)');
        },
      });
      const modifiedAt = new Date();
      const loadMdb = async () => mdbWith(10);

      expect(await service.getVariant(blueprintId, modifiedAt, 'card.webp', loadMdb)).to.equal(
        null
      );
      expect(renders).to.equal(1);

      // The whole point: repeats short-circuit to the legacy-thumbnail
      // fallback instead of forking a worker to crash again.
      for (const variant of ['card.webp', 'hero.webp', 'og.png'] as const) {
        expect(await service.getVariant(blueprintId, modifiedAt, variant, loadMdb)).to.equal(null);
      }
      expect(renders).to.equal(1);
      expect(service.failedRenderCount).to.equal(1);
    });

    it('short-circuits without even loading the blueprint again', async function () {
      let loads = 0;
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => {
          throw new Error('worker exploded');
        },
      });
      const modifiedAt = new Date();
      const loadMdb = async () => {
        loads++;
        return mdbWith(10);
      };

      await service.getVariant(blueprintId, modifiedAt, 'card.webp', loadMdb);
      await service.getVariant(blueprintId, modifiedAt, 'card.webp', loadMdb);
      await service.getVariant(blueprintId, modifiedAt, 'card.webp', loadMdb);
      expect(loads).to.equal(1);
    });

    it('retries once the blueprint is edited (a new modifiedAt clears the entry)', async function () {
      let renders = 0;
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => {
          renders++;
          throw new Error('worker exploded');
        },
      });
      const loadMdb = async () => mdbWith(10);

      await service.getVariant(blueprintId, new Date(1000), 'card.webp', loadMdb);
      await service.getVariant(blueprintId, new Date(1000), 'card.webp', loadMdb);
      expect(renders).to.equal(1);

      // Edited: it may well render now, so it earns a fresh attempt.
      await service.getVariant(blueprintId, new Date(2000), 'card.webp', loadMdb);
      expect(renders).to.equal(2);
      // ...and the new failure replaces the old entry rather than adding one.
      expect(service.failedRenderCount).to.equal(1);

      await service.getVariant(blueprintId, new Date(2000), 'card.webp', loadMdb);
      expect(renders).to.equal(2);
    });

    it('treats a blueprint with no modifiedAt as its own cache key', async function () {
      let renders = 0;
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => {
          renders++;
          throw new Error('worker exploded');
        },
      });
      const loadMdb = async () => mdbWith(10);

      await service.getVariant(blueprintId, null, 'card.webp', loadMdb);
      await service.getVariant(blueprintId, null, 'card.webp', loadMdb);
      expect(renders).to.equal(1);
    });

    it('does not blacklist a blueprint that was merely shed by a full queue', async function () {
      // A shed render says the server was busy, not that this blueprint is
      // unrenderable — caching it would be a self-inflicted outage.
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      const renderStarted = signal();
      const releaseFirst = signal();
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderQueueMax: 1,
        renderMasterFn: async () => {
          renderStarted.resolve();
          await releaseFirst.promise;
          return fakeMaster;
        },
      });
      const loadMdb = async () => mdbWith(10);
      const shedId = new Types.ObjectId().toString();

      const first = service.getVariant(new Types.ObjectId().toString(), null, 'card.webp', loadMdb);
      await renderStarted.promise;
      expect(await service.getVariant(shedId, null, 'card.webp', loadMdb)).to.equal(null);
      releaseFirst.resolve();
      await first;

      expect(service.failedRenderCount).to.equal(0);
      // Proves it: the shed blueprint renders on the next request.
      expect(await service.getVariant(shedId, null, 'card.webp', loadMdb)).to.not.equal(null);
    });

    it('does not blacklist a blueprint when loading its data failed', async function () {
      // The negative cache has no TTL, so an entry written for a transient
      // Mongo hiccup would hide a perfectly renderable preview until someone
      // edited the blueprint or the process restarted.
      let loads = 0;
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => fakeMaster,
      });
      const modifiedAt = new Date();
      const loadMdb = async () => {
        loads++;
        if (loads === 1) throw new Error('connection timed out');
        return mdbWith(10);
      };

      expect(await service.getVariant(blueprintId, modifiedAt, 'card.webp', loadMdb)).to.equal(
        null
      );
      expect(service.failedRenderCount).to.equal(0);

      // Retryable: the very next request renders normally.
      expect(await service.getVariant(blueprintId, modifiedAt, 'card.webp', loadMdb)).to.not.equal(
        null
      );
      expect(loads).to.equal(2);
    });

    it('does not blacklist a blueprint when writing the variants failed', async function () {
      // A full or read-only cache dir is infrastructure: caching it would
      // blacklist the whole corpus, one request at a time.
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      const service = new PreviewImageService({
        // A path under a regular file can never be created.
        cacheDir: path.join(cacheDir, 'not-a-dir'),
        disabled: false,
        renderMasterFn: async () => fakeMaster,
      });
      fs.writeFileSync(path.join(cacheDir, 'not-a-dir'), 'x');

      expect(
        await service.getVariant(blueprintId, new Date(), 'card.webp', async () => mdbWith(10))
      ).to.equal(null);
      expect(service.failedRenderCount).to.equal(0);
    });

    it('refuses to render a blueprint over the item-count guard', async function () {
      let renders = 0;
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        maxRenderItems: 100,
        renderMasterFn: async () => {
          renders++;
          throw new Error('should never be reached');
        },
      });

      const result = await service.getVariant(blueprintId, new Date(), 'card.webp', async () =>
        mdbWith(101)
      );
      expect(result).to.equal(null);
      // Refused pre-flight: no worker was asked to render it at all.
      expect(renders).to.equal(0);
      expect(service.failedRenderCount).to.equal(1);
    });

    it('renders a blueprint at exactly the guard threshold', async function () {
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        maxRenderItems: 100,
        renderMasterFn: async () => fakeMaster,
      });

      const result = await service.getVariant(blueprintId, new Date(), 'card.webp', async () =>
        mdbWith(100)
      );
      expect(result).to.not.equal(null);
      expect(service.failedRenderCount).to.equal(0);
    });

    // The shipped default, not an override: the largest stored blueprint is
    // 12,743 items, and the batched renderer + linear import render 16,000
    // well inside the heap cap and the render timeout.
    it('defaults the guard to 16,000 items when nothing overrides it', async function () {
      const saved = process.env.PREVIEW_MAX_RENDER_ITEMS;
      delete process.env.PREVIEW_MAX_RENDER_ITEMS;
      try {
        const fakeMaster = await sharp({
          create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
        })
          .png()
          .toBuffer();
        let renders = 0;
        const service = new PreviewImageService({
          cacheDir,
          disabled: false,
          renderMasterFn: async () => {
            renders++;
            return fakeMaster;
          },
        });

        expect(
          await service.getVariant(blueprintId, new Date(), 'card.webp', async () =>
            mdbWith(16_000)
          )
        ).to.not.equal(null);
        expect(renders).to.equal(1);

        const tooLarge = new Types.ObjectId().toString();
        expect(
          await service.getVariant(tooLarge, new Date(), 'card.webp', async () => mdbWith(16_001))
        ).to.equal(null);
        expect(renders).to.equal(1);
        expect(service.failedRenderCount).to.equal(1);
      } finally {
        if (saved === undefined) delete process.env.PREVIEW_MAX_RENDER_ITEMS;
        else process.env.PREVIEW_MAX_RENDER_ITEMS = saved;
      }
    });

    it('passes the blueprint id, item count and distinct prefabs to the renderer so a crash names itself', async function () {
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      let seen: RenderContext | undefined;
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async (_mdb, context) => {
          seen = context;
          return fakeMaster;
        },
      });

      // 42 items over 3 distinct prefabs: diversity, not item count, is what
      // drives the worker's resident memory, so the logs carry both.
      const ids = ['Generator', 'Tile', 'Wire'];
      await service.getVariant(blueprintId, new Date(), 'card.webp', async () => ({
        blueprintItems: Array.from({ length: 42 }, (_, i) => ({ id: ids[i % 3] })),
      }));
      expect(seen).to.deep.equal({ blueprintId, itemCount: 42, distinctPrefabs: 3 });
    });

    it('prerender also respects the negative cache', async function () {
      let renders = 0;
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => {
          renders++;
          throw new Error('worker exploded');
        },
      });
      const modifiedAt = new Date();
      const loadMdb = async () => mdbWith(10);

      await service.getVariant(blueprintId, modifiedAt, 'card.webp', loadMdb);
      expect(renders).to.equal(1);

      await service.prerender(blueprintId, modifiedAt, loadMdb);
      expect(renders).to.equal(1);
    });
  });

  // ─── Idle worker lifecycle ─────────────────────────────────────────────────
  //
  // The worker idles down after PREVIEW_WORKER_IDLE_MS so a low-traffic
  // instance is not holding its ~211MB footprint for nothing. It must not idle
  // down while there is still work for it, or the next queued render re-forks
  // and pays a cold start for no reason.

  describe('idle worker lifecycle', function () {
    let cacheDir: string;

    beforeEach(function () {
      cacheDir = tempCacheDir('preview-idle-');
    });

    // The fake clock is installed and restored inside one synchronous test
    // body, so no other code (the Mongo driver's own timers) ever runs on it.
    it('holds the worker while renders are queued, and releases it once they drain', function () {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        // Drives the idle timer directly: scheduleIdleShutdown only runs on the
        // real-worker path, which unit tests deliberately never fork.
        const service = new PreviewImageService({
          cacheDir,
          disabled: false,
          idleShutdownMs: 20,
        }) as unknown as {
          renderQueueDepth: number;
          stopWorker: () => void;
          scheduleIdleShutdown: () => void;
        };
        let stops = 0;
        service.stopWorker = () => {
          stops++;
        };

        // A render is waiting its turn behind the active one: every idle
        // check re-arms instead of stopping.
        service.renderQueueDepth = 1;
        service.scheduleIdleShutdown();
        clock.tick(100);
        expect(stops).to.equal(0);

        // Queue drained — the next check releases it.
        service.renderQueueDepth = 0;
        clock.tick(20);
        expect(stops).to.equal(1);
      } finally {
        clock.restore();
      }
    });

    it('does not arm an idle shutdown when the feature is disabled with 0', function () {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const service = new PreviewImageService({
          cacheDir,
          disabled: false,
          idleShutdownMs: 0,
        }) as unknown as { stopWorker: () => void; scheduleIdleShutdown: () => void };
        let stops = 0;
        service.stopWorker = () => {
          stops++;
        };
        service.scheduleIdleShutdown();
        clock.tick(60_000);
        expect(stops).to.equal(0);
        expect(clock.countTimers()).to.equal(0);
      } finally {
        clock.restore();
      }
    });
  });

  describe('worker fork', function () {
    let forkStub: sinon.SinonStub | undefined;

    afterEach(function () {
      forkStub?.restore();
      forkStub = undefined;
    });

    // The heap flags only do anything if the fork actually passes them: the
    // render-memory tests check what the flags produce, this checks that the
    // production fork uses them.
    it('forks the worker with the old-space cap and the pinned semi-space', async function () {
      const fakeWorker = Object.assign(new EventEmitter(), {
        kill: sinon.stub().returns(true),
        send: sinon.stub().returns(true),
      });
      forkStub = sinon.stub(childProcess, 'fork').returns(fakeWorker as any);
      const service = new PreviewImageService({
        cacheDir: tempCacheDir('preview-fork-'),
        disabled: false,
        idleShutdownMs: 0,
      }) as unknown as { ensureWorker: () => Promise<void>; stopWorker: () => void };

      const ready = service.ensureWorker();
      // Clears the start timer, which stopWorker() alone does not.
      fakeWorker.emit('message', { type: 'ready' });
      await ready;
      service.stopWorker();

      expect(forkStub.calledOnce).to.equal(true);
      const { execArgv } = forkStub.firstCall.args[2];
      const { maxOldSpaceMb } = resolveMaxOldSpaceMb();
      expect(execArgv).to.include(`--max-old-space-size=${maxOldSpaceMb}`);
      expect(execArgv).to.include(`--max-semi-space-size=${DEFAULT_MAX_SEMI_SPACE_MB}`);
    });
  });

  // ─── Render on write (spec/social/preview-images-perf-2.md Phase 2) ─────────

  describe('render on write', function () {
    let cacheDir: string;
    let renderCount: number;
    // What the renderer is fed: the blueprint data plus the rocket-interior
    // choice (null here — none of these fixtures set one).
    let renderedMdbs: unknown[];

    beforeEach(async function () {
      cacheDir = tempCacheDir('preview-prerender-');
      renderCount = 0;
      renderedMdbs = [];
      const fakeMaster = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
      PreviewImageService.setInstance(
        new PreviewImageService({
          cacheDir,
          disabled: false,
          renderMasterFn: async mdb => {
            renderCount++;
            renderedMdbs.push(mdb);
            return fakeMaster;
          },
        })
      );
    });

    it('prerender writes every variant, then reads serve from cache without rendering', async function () {
      const service = PreviewImageService.instance;
      await service.prerender(blueprintId, new Date(), async () => ({ items: [] }));
      expect(renderCount).to.equal(1);
      expect(
        fs.existsSync(path.join(PreviewImageService.l1VersionDir(cacheDir), blueprintId, 'og.png'))
      ).to.equal(true);
      expect(
        fs.existsSync(
          path.join(PreviewImageService.l1VersionDir(cacheDir), blueprintId, 'card.webp')
        )
      ).to.equal(true);
      expect(
        fs.existsSync(
          path.join(PreviewImageService.l1VersionDir(cacheDir), blueprintId, 'hero.webp')
        )
      ).to.equal(true);

      // A read against the pre-rendered cache never touches the renderer.
      const result = await service.getVariant(
        blueprintId,
        new Date(Date.now() - 60_000),
        'card.webp',
        async () => ({ items: [] })
      );
      expect(result).to.not.equal(null);
      expect(renderCount).to.equal(1);

      // A repeated prerender against a fresh cache is a no-op.
      await service.prerender(blueprintId, new Date(Date.now() - 60_000), async () => ({
        items: [],
      }));
      expect(renderCount).to.equal(1);
    });

    it('prerender swallows render failures (the lazy read path retries later)', async function () {
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => {
          throw new Error('worker exploded');
        },
      });
      // Resolves, never rejects: no unhandled rejection escapes the save path.
      await service.prerender(blueprintId, new Date(), async () => ({ items: [] }));
      expect(
        fs.existsSync(path.join(PreviewImageService.l1VersionDir(cacheDir), blueprintId))
      ).to.equal(false);
    });

    it('saving a blueprint pre-renders its previews with the saved data', async function () {
      const token = testData.users.user1.generateJwt();
      const data = { blueprintItems: [{ id: 'Generator' }] };
      const response = await TestSetup.request()
        .post('/api/uploadblueprint')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Prerendered Blueprint',
          blueprint: data,
          thumbnail: 'data:image/png;base64,x',
        });
      expect(response.status).to.equal(200);
      const savedId = response.body.id;

      // The prerender is fire-and-forget after the response.
      await drainBackgroundTasks();
      expect(
        fs.existsSync(path.join(PreviewImageService.l1VersionDir(cacheDir), savedId, 'og.png'))
      ).to.equal(true);
      expect(renderCount).to.equal(1);
      expect(renderedMdbs[0]).to.deep.equal({
        ...data,
        rocketInterior: null,
        rocketInteriorOrigin: null,
      });
    });

    it('forking pre-renders the fork with the source version data', async function () {
      const token = testData.users.user2.generateJwt();
      const response = await TestSetup.request()
        .post(`/api/blueprints/${blueprintId}/fork`)
        .set('Authorization', `Bearer ${token}`);
      expect(response.status).to.equal(200);
      const forkId = response.body.id;

      await drainBackgroundTasks();
      expect(
        fs.existsSync(path.join(PreviewImageService.l1VersionDir(cacheDir), forkId, 'og.png'))
      ).to.equal(true);
      expect(renderCount).to.equal(1);
      expect(renderedMdbs[0]).to.deep.equal({
        ...testData.blueprints.popularBlueprint.data,
        rocketInterior: null,
        rocketInteriorOrigin: null,
      });
    });

    it('restoring a version bumps modifiedAt and pre-renders the restored data', async function () {
      const restoredData = { blueprintItems: [{ id: 'RestoredBuilding' }] };
      const version = new BlueprintVersionModel.model({
        blueprintId,
        data: restoredData,
        createdAt: new Date(),
      });
      await version.save();

      const before = (await BlueprintModel.model.findById(blueprintId))!.modifiedAt;
      const token = testData.users.user1.generateJwt();
      const response = await TestSetup.request()
        .post(`/api/blueprints/${blueprintId}/versions/${version.id}/restore`)
        .set('Authorization', `Bearer ${token}`);
      expect(response.status).to.equal(200);

      const after = (await BlueprintModel.model.findById(blueprintId))!.modifiedAt;
      expect(after.getTime()).to.be.greaterThan(before.getTime());

      await drainBackgroundTasks();
      expect(
        fs.existsSync(path.join(PreviewImageService.l1VersionDir(cacheDir), blueprintId, 'og.png'))
      ).to.equal(true);
      expect(renderCount).to.equal(1);
      expect(renderedMdbs[0]).to.deep.equal({
        ...restoredData,
        rocketInterior: null,
        rocketInteriorOrigin: null,
      });
    });

    it('the preview endpoint renders the current version data, not the stale blueprint cache', async function () {
      // A restore points currentVersionId at an older version without
      // rewriting Blueprint.data — the render must follow the version.
      const versionData = { blueprintItems: [{ id: 'VersionBuilding' }] };
      const version = new BlueprintVersionModel.model({
        blueprintId,
        data: versionData,
        createdAt: new Date(),
      });
      await version.save();
      await BlueprintModel.model.updateOne(
        { _id: blueprintId },
        { currentVersionId: version._id, modifiedAt: new Date(Date.now() - 60_000) }
      );

      const response = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/card.webp`
      );
      expect(response.status).to.equal(200);
      expect(renderCount).to.equal(1);
      expect(renderedMdbs[0]).to.deep.equal({
        ...versionData,
        rocketInterior: null,
        rocketInteriorOrigin: null,
      });
    });
  });

  // ─── Durable Mongo storage (spec/social/preview-images-perf-2.md Phase 3) ───

  describe('durable Mongo storage', function () {
    let cacheDir: string;
    let renderCount: number;

    // Seeds the three durable rows the way a previous deploy's render would
    // have (disk cache empty — the redeploy scenario). `renderVersion`
    // defaults to the current pipeline version — pass an override to
    // simulate a row written before the render-version gate existed.
    async function seedMongoRows(
      sourceModifiedAt: Date | null,
      renderVersion: number | null = PREVIEW_RENDER_VERSION
    ) {
      const renderedAt = new Date();
      await PreviewImageModel.model.create(
        PREVIEW_VARIANTS.map(variant => ({
          blueprintId,
          variant,
          bytes: Buffer.from(`stored-${variant}`),
          contentType: variant.endsWith('.png') ? 'image/png' : 'image/webp',
          renderedAt,
          sourceModifiedAt,
          renderVersion,
        }))
      );
    }

    function makeService(overrides?: { disabled?: boolean }) {
      return new PreviewImageService({
        cacheDir,
        disabled: overrides?.disabled ?? false,
        renderMasterFn: async () => {
          renderCount++;
          return await sharp({
            create: {
              width: 8,
              height: 8,
              channels: 4,
              background: { r: 0, g: 0, b: 0, alpha: 1 },
            },
          })
            .png()
            .toBuffer();
        },
      });
    }

    beforeEach(function () {
      cacheDir = tempCacheDir('preview-mongo-');
      renderCount = 0;
    });

    // The backfill script calls renderAndStore directly, which skips the
    // read path's disabled check — the kill switch must hold here too.
    it('renderAndStore refuses when rendering is disabled', async function () {
      const service = makeService({ disabled: true });
      let error: unknown;
      try {
        await service.renderAndStore(blueprintId, new Date(), async () => ({ items: [] }));
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(PreviewRenderDisabledError);
      expect(renderCount).to.equal(0);
      expect(await PreviewImageModel.model.countDocuments({ blueprintId })).to.equal(0);
    });

    it('renders write durable rows alongside the disk cache', async function () {
      const service = makeService();
      const modifiedAt = new Date(Date.now() - 60_000);
      await service.renderAndStore(blueprintId, modifiedAt, async () => ({ items: [] }));
      expect(renderCount).to.equal(1);

      const rows = await PreviewImageModel.model.find({ blueprintId }).lean();
      expect(rows.map(row => row.variant).sort()).to.deep.equal([...PREVIEW_VARIANTS].sort());
      for (const row of rows) {
        expect(row.contentType).to.equal(row.variant === 'og.png' ? 'image/png' : 'image/webp');
        // lean() surfaces the bytes as a driver Binary, not a Buffer.
        const bytes: any = row.bytes;
        const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer);
        expect(buffer.length).to.be.greaterThan(0);
        expect(new Date(row.sourceModifiedAt!).getTime()).to.equal(modifiedAt.getTime());
      }
    });

    it('serves a fresh durable row on a disk miss without rendering, and hydrates the disk', async function () {
      const modifiedAt = new Date(Date.now() - 60_000);
      await seedMongoRows(modifiedAt);
      const service = makeService();

      const result = await service.getVariant(blueprintId, modifiedAt, 'card.webp', async () => ({
        items: [],
      }));
      expect(result).to.not.equal(null);
      expect(result!.buffer.toString()).to.equal('stored-card.webp');
      expect(result!.contentType).to.equal('image/webp');
      expect(renderCount).to.equal(0);

      // Hydrated: the next read is a disk (L1) hit.
      expect(
        fs.existsSync(
          path.join(PreviewImageService.l1VersionDir(cacheDir), blueprintId, 'card.webp')
        )
      ).to.equal(true);
    });

    it('re-renders when the durable rows are stale', async function () {
      const staleSource = new Date(Date.now() - 120_000);
      await seedMongoRows(staleSource);
      const modifiedAt = new Date(Date.now() - 60_000); // blueprint modified after render
      const service = makeService();

      const result = await service.getVariant(blueprintId, modifiedAt, 'card.webp', async () => ({
        items: [],
      }));
      expect(result).to.not.equal(null);
      expect(renderCount).to.equal(1);

      // The stale rows were replaced, not duplicated (unique index).
      const rows = await PreviewImageModel.model.find({ blueprintId }).lean();
      expect(rows.length).to.equal(PREVIEW_VARIANTS.length);
      for (const row of rows) {
        expect(new Date(row.sourceModifiedAt!).getTime()).to.equal(modifiedAt.getTime());
      }
    });

    // The render-version gate: a row from before this pipeline change (no
    // grid baked in) must not keep serving indefinitely just because
    // sourceModifiedAt still looks fresh — it needs to regenerate once.
    it('treats a pre-existing row with no renderVersion as stale and regenerates it', async function () {
      const modifiedAt = new Date(Date.now() - 60_000);
      await seedMongoRows(modifiedAt, null);
      const service = makeService();

      const result = await service.getVariant(blueprintId, modifiedAt, 'card.webp', async () => ({
        items: [],
      }));
      expect(result).to.not.equal(null);
      expect(renderCount).to.equal(1);

      const rows = await PreviewImageModel.model.find({ blueprintId }).lean();
      for (const row of rows) expect(row.renderVersion).to.equal(PREVIEW_RENDER_VERSION);
    });

    it('serves durable rows even when rendering is disabled (redeploy acceptance)', async function () {
      const modifiedAt = new Date(Date.now() - 60_000);
      await seedMongoRows(modifiedAt);
      PreviewImageService.setInstance(makeService({ disabled: true }));

      const response = await TestSetup.request().get(
        `/api/blueprints/${blueprintId}/preview/hero.webp`
      );
      expect(response.status).to.equal(200);
      expect(response.headers['content-type']).to.match(/image\/webp/);
      expect(response.body.toString()).to.equal('stored-hero.webp');
      expect(renderCount).to.equal(0);
    });

    it('prerender skips rendering when durable rows are fresh', async function () {
      const modifiedAt = new Date(Date.now() - 60_000);
      await seedMongoRows(modifiedAt);
      const service = makeService();

      await service.prerender(blueprintId, modifiedAt, async () => ({ items: [] }));
      expect(renderCount).to.equal(0);
    });
  });

  // ─── Cell-pitch grid (spec: "Blueprint previews: terrain features and a
  //     real cell grid") ────────────────────────────────────────────────────

  describe('cell-pitch grid (framing)', function () {
    it('bakes a phase-aligned grid into card.webp and hero.webp when framing is present', async function () {
      this.timeout(10000);
      const cacheDir = tempCacheDir('preview-grid-');
      const size = 64;
      const raw = Buffer.alloc(size * size * 4); // fully transparent
      const framing = { tileSize: 8, offsetPx: { x: 0, y: 0 } };
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => ({ raw, width: size, height: size, framing }),
      });

      const card = await service.getVariant(blueprintId, null, 'card.webp', async () => ({
        items: [],
      }));
      const { data: cardData, info: cardInfo } = await sharp(card!.buffer)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const cardAlphaAt = (x: number, y: number) =>
        cardData[(y * cardInfo.width + x) * cardInfo.channels + 3];
      // Nothing to trim on a blank master, so the whole 64 px square is
      // fitted into the card's 276 px of height (scale 4.3125) and centred:
      // it starts at x = 102, y = 12, and a cell is 34.5 px. Lines land at
      // x = 102 + n*34.5, and carry on across the card either side.
      expect(cardInfo.width).to.equal(480);
      expect(cardInfo.height).to.equal(300);
      expect(cardAlphaAt(240, 100)).to.be.greaterThan(15); // n = 4
      expect(cardAlphaAt(223, 100)).to.be.lessThan(15); // mid-cell
      expect(cardAlphaAt(33, 100)).to.be.greaterThan(15); // n = -2, outside the square

      const hero = await service.getVariant(blueprintId, null, 'hero.webp', async () => ({
        items: [],
      }));
      const { data: heroData, info: heroInfo } = await sharp(hero!.buffer)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const heroAlphaAt = (x: number, y: number) =>
        heroData[(y * heroInfo.width + x) * heroInfo.channels + 3];
      // Hero keeps the master's own size (no resize): lines land at x = n*8.
      expect(heroAlphaAt(8, 30)).to.be.greaterThan(15);
      expect(heroAlphaAt(4, 30)).to.be.lessThan(15);
    });

    it('composites no grid when the master carries no framing', async function () {
      this.timeout(10000);
      const cacheDir = tempCacheDir('preview-grid-none-');
      // A legacy renderMasterFn shape (a plain Buffer) has no way to carry
      // framing at all — same as a RawMaster whose framing came back null.
      const transparentMaster = await sharp({
        create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
      })
        .png()
        .toBuffer();
      const service = new PreviewImageService({
        cacheDir,
        disabled: false,
        renderMasterFn: async () => transparentMaster,
      });

      const card = await service.getVariant(blueprintId, null, 'card.webp', async () => ({
        items: [],
      }));
      // Fully transparent everywhere: no grid line was composited.
      const { channels } = await sharp(card!.buffer).ensureAlpha().stats();
      expect(channels[3].max).to.equal(0);
    });

    // The card is the build, not the frame the master drew it in: a small
    // build in a corner of the master fills the card.
    it('crops card.webp to the build and keeps the grid on cell boundaries', async function () {
      this.timeout(10000);
      const size = 64;
      // A 32x16 opaque block (4x2 cells at tileSize 8) away from the corner.
      const raw = Buffer.alloc(size * size * 4);
      for (let y = 24; y < 40; y++) {
        for (let x = 8; x < 40; x++) {
          const i = (y * size + x) * 4;
          raw[i + 1] = 200;
          raw[i + 3] = 255;
        }
      }
      const framing = { tileSize: 8, offsetPx: { x: 0, y: 0 } };
      const service = new PreviewImageService({
        cacheDir: tempCacheDir('preview-card-crop-'),
        disabled: false,
        renderMasterFn: async () => ({ raw, width: size, height: size, framing }),
      });
      const card = await service.getVariant(
        new Types.ObjectId().toString(),
        null,
        'card.webp',
        async () => ({
          items: [],
        })
      );
      const { data, info } = await sharp(card!.buffer)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info.width).to.equal(480);
      expect(info.height).to.equal(300);
      const at = (x: number, y: number) => {
        const i = (y * info.width + x) * info.channels;
        return { g: data[i + 1], a: data[i + 3] };
      };
      // The block is twice as wide as tall, so the width limits it: 456 px
      // wide (480 less the margins), 228 tall, centred: x 12..468, y 36..264.
      expect(at(240, 150)).to.deep.include({ a: 255 });
      expect(at(240, 150).g).to.be.greaterThan(150);
      expect(at(20, 150).a).to.equal(255);
      expect(at(460, 150).a).to.equal(255);
      expect(at(240, 44).a).to.equal(255);
      expect(at(240, 256).a).to.equal(255);
      // Above it there is only the grid: a line on the cell boundary one
      // cell (57 px) left of the block's centre line, none mid-cell.
      expect(at(240, 20).a).to.be.greaterThan(15);
      expect(at(212, 20).a).to.be.lessThan(15);
    });

    // An unfurl has no CSS to paint a ground behind a transparent image, so
    // og.png carries the board ground and, where framing allows, the grid.
    it('puts og.png on the board ground, with the grid on cell boundaries', async function () {
      this.timeout(10000);
      const size = 64;
      // A 16x16 opaque block in the top-left corner: two cells at tileSize 8,
      // so the trim keeps exactly the block and the cell boundaries are known.
      const raw = Buffer.alloc(size * size * 4);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const i = (y * size + x) * 4;
          raw[i + 1] = 200;
          raw[i + 3] = 255;
        }
      }
      const framing = { tileSize: 8, offsetPx: { x: 0, y: 0 } };
      const loadMdb = async () => ({ items: [] });
      // Distinct ids, so the two renders cannot read each other's Mongo row.
      const idWithGrid = new Types.ObjectId().toString();
      const idNoGrid = new Types.ObjectId().toString();
      const withGrid = new PreviewImageService({
        cacheDir: tempCacheDir('preview-og-grid-'),
        disabled: false,
        renderMasterFn: async () => ({ raw, width: size, height: size, framing }),
      });
      const noGrid = new PreviewImageService({
        cacheDir: tempCacheDir('preview-og-nogrid-'),
        disabled: false,
        renderMasterFn: async () => ({ raw, width: size, height: size }),
      });
      const pixels = async (buffer: Buffer) =>
        sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const at = (
        img: { data: Buffer; info: { width: number; channels: number } },
        x: number,
        y: number
      ) => {
        const i = (y * img.info.width + x) * img.info.channels;
        return [img.data[i], img.data[i + 1], img.data[i + 2]];
      };

      const plain = await pixels(
        (await noGrid.getVariant(idNoGrid, null, 'og.png', loadMdb))!.buffer
      );
      expect([plain.info.width, plain.info.height]).to.deep.equal([1200, 630]);
      // The ground everywhere outside the artwork, not white.
      expect(at(plain, 0, 0)).to.deep.equal([0x7b, 0x82, 0x8a]);
      expect(at(plain, 1199, 629)).to.deep.equal([0x7b, 0x82, 0x8a]);
      // The artwork itself, centred: 16 px scaled by 570/16 to 570x570.
      expect(at(plain, 600, 315)).to.deep.equal([0, 200, 0]);

      const gridded = await pixels(
        (await withGrid.getVariant(idWithGrid, null, 'og.png', loadMdb))!.buffer
      );
      // One cell is 8 * 570/16 = 285 px, and the artwork's left edge (x 315)
      // is a cell boundary, so a line falls at x 30 and none at x 172.
      const brightest = (x: number) =>
        Math.max(...[x - 1, x, x + 1].map(c => at(gridded, c, 10)[0]));
      expect(brightest(30)).to.be.greaterThan(0x7b + 5);
      expect(at(gridded, 172, 10)).to.deep.equal([0x7b, 0x82, 0x8a]);
    });
  });
});
