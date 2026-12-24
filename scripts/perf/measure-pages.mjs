#!/usr/bin/env node
// Loads production pages in a real Chrome on Browserbase and records what each
// load costs: requests, bytes on the wire by type, the heaviest responses with
// their cache headers, and the timings a visitor feels (first paint, LCP, first
// preview image on the social pages, first drawn blueprint and complete art in
// the editor). Every case runs cold (a fresh browser profile) and then warm (a
// new tab in the same profile, as a return visit), several times, so the
// summary can show the spread.
//
//   BROWSERBASE_API_KEY=… node scripts/perf/measure-pages.mjs \
//     [--runs 3] [--region us-east-1] [--cases discover,editor-empty] \
//     [--out perf-results/…json] [--compare previous.json] [--base https://…] \
//     [--cdp ws://127.0.0.1:…  (a local browser, no Browserbase)]
//
// Results are per-run data and stay out of git: without --out they go to
// perf-results/<date>-<region>.json (gitignored). Procedure, case list and how
// to read the output: docs/performance-measurement.md. The parts that need no
// browser are covered by __tests__/perf/measure-pages.test.ts.
// No dependencies beyond Node 24 (global fetch and WebSocket): it speaks the
// Chrome DevTools Protocol to the Browserbase session directly.
//
// Read-only towards the site, but not invisible: each editor and details load
// counts as a view of that blueprint, as any visitor's would.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The repository root, so the default output lands in the same place from any
// working directory.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const BASE_DEFAULT = 'https://blueprintnotincluded.org';

// The blueprints the baseline used. Keep them, so runs stay comparable; replace
// one only if it is deleted, and say so in docs/performance-measurement.md.
export const BLUEPRINTS = {
  large: '6884f92fad8aab4e9324e8d0', // "Ultimate Base v3": 7,661 buildings, 107 types, 80x80
  medium: '6a5804ee9fab8c45d50443df', // "Industrial Brick": 1,843 buildings, 43 types, 43x37
  varied: '6a6ca8217bb84f5c761c5950', // "Somium sleepers base": 1,370 buildings, 62 types, 49x29
};

export const CASES = {
  discover: { path: '/discover', kind: 'social' },
  details: { path: `/blueprint/${BLUEPRINTS.large}`, kind: 'social' },
  'editor-empty': { path: '/editor', kind: 'editor' },
  'editor-large': { path: `/b/${BLUEPRINTS.large}`, kind: 'editor', blueprint: true },
  'editor-medium': { path: `/b/${BLUEPRINTS.medium}`, kind: 'editor', blueprint: true },
  'editor-varied': { path: `/b/${BLUEPRINTS.varied}`, kind: 'editor', blueprint: true },
};

const QUIET_MS = 3000; // no request started or finished for this long = settled
const STABLE_SPRITES_MS = 3000; // editor: sprite counts unchanged this long
const LOAD_TIMEOUT_MS = 90000;
const VIEWPORT = { width: 1440, height: 900 };
const CDP_TIMEOUT_MS = 60000;
const LONG_LIVED_MS = 15000;

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const a = {
    runs: 3,
    sampleMs: 100,
    region: 'us-east-1',
    cases: Object.keys(CASES),
    out: null,
    compare: null,
    base: BASE_DEFAULT,
    coverage: true,
    cdp: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => {
      const x = argv[++i];
      // An empty value is a missing one: `--summarize "$UNSET"` must not fall
      // through to a live run.
      if (!x || x.startsWith('--')) throw new Error(`${k} needs a value`);
      return x;
    };
    if (k === '--runs') a.runs = Number(v());
    else if (k === '--region') a.region = v();
    else if (k === '--cases') a.cases = v().split(',');
    else if (k === '--out') a.out = v();
    else if (k === '--compare') a.compare = v();
    else if (k === '--base') a.base = v().replace(/\/$/, '');
    else if (k === '--no-coverage') a.coverage = false;
    else if (k === '--sample-ms') a.sampleMs = Number(v());
    else if (k === '--summarize') a.summarize = v();
    else if (k === '--cdp') {
      // A browser that is already running (its DevTools websocket url), in
      // place of a Browserbase session: for a build served on this machine.
      a.cdp = v();
    }
    else throw new Error(`unknown argument ${k}`);
  }
  // After the loop, so that a --region given as well, in either order, cannot
  // label a run in a local browser as a Browserbase one.
  if (a.cdp) a.region = 'local';
  if (!Number.isSafeInteger(a.runs) || a.runs < 1)
    throw new Error('--runs must be a positive integer');
  // Capped so the settle check never accepts a count older than its window.
  if (!Number.isFinite(a.sampleMs) || a.sampleMs <= 0 || a.sampleMs > 1000)
    throw new Error('--sample-ms must be a positive number, at most 1000');
  // The case path is appended to it, so it can carry no query or fragment.
  const base = URL.canParse(a.base) ? new URL(a.base) : null;
  if (!base || !/^https?:$/.test(base.protocol) || base.search || base.hash)
    throw new Error(`--base must be an http(s) URL without a query or fragment, got ${a.base}`);
  for (const c of a.cases)
    if (!Object.hasOwn(CASES, c))
      throw new Error(`unknown case ${c}; known: ${Object.keys(CASES).join(', ')}`);
  return a;
}

// ---------------------------------------------------------------- Browserbase

const BB = 'https://api.browserbase.com/v1';
const HTTP_TIMEOUT_MS = 30000; // covers the body read too: the signal stays armed

async function bbCreateSession(region) {
  const key = process.env.BROWSERBASE_API_KEY;
  if (!key) throw new Error('BROWSERBASE_API_KEY is not set');
  const body = { region, timeout: 1800, browserSettings: { viewport: VIEWPORT } };
  if (process.env.BROWSERBASE_PROJECT_ID) body.projectId = process.env.BROWSERBASE_PROJECT_ID;
  const r = await fetch(`${BB}/sessions`, {
    method: 'POST',
    headers: { 'X-BB-API-Key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`Browserbase session create: ${r.status} ${await r.text()}`);
  return r.json();
}

async function bbRelease(session) {
  const body = { status: 'REQUEST_RELEASE' };
  if (session.projectId) body.projectId = session.projectId;
  // Never throws: a failed release must not hide the measurement's own error.
  try {
    const r = await fetch(`${BB}/sessions/${session.id}`, {
      method: 'POST',
      headers: {
        'X-BB-API-Key': process.env.BROWSERBASE_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!r.ok)
      console.error(
        `warning: releasing Browserbase session ${session.id} returned ${r.status}; it times out on its own`
      );
  } catch (e) {
    console.error(`warning: releasing Browserbase session ${session.id} failed: ${e.message}`);
  }
}

// ---------------------------------------------------------------- CDP

class Cdp {
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const cdp = new Cdp(ws);
      const timer = setTimeout(() => {
        reject(new Error(`CDP connect: no handshake within ${CDP_TIMEOUT_MS} ms`));
        ws.close();
      }, CDP_TIMEOUT_MS);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(cdp);
      });
      ws.addEventListener('error', e =>
        reject(new Error(`CDP connect failed: ${e.message || e.type}`))
      );
      ws.addEventListener('close', () => {
        clearTimeout(timer);
        reject(new Error('CDP socket closed before it opened'));
      });
    });
  }
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener('close', () => {
      for (const { reject, timer, method } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error(`${method}: CDP socket closed`));
      }
      this.pending.clear();
    });
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(
        typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString()
      );
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, method, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    });
  }
  send(method, params = {}, sessionId) {
    // A closed socket drops what is sent to it without an error, so say so now
    // instead of after the answer timeout.
    if (this.ws.readyState !== WebSocket.OPEN)
      return Promise.reject(new Error(`${method}: CDP socket is not open`));
    const id = ++this.id;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: no answer in ${CDP_TIMEOUT_MS / 1000} s`));
      }, CDP_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, method, timer });
      this.ws.send(JSON.stringify(msg));
    });
  }
  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

// ---------------------------------------------------------------- in-page probe

// Runs before any page script. Records paint timings, the first loaded preview
// image, and — by wrapping PIXI's render() — how many visible sprites the stage
// holds and how many have their texture loaded, sampled at most every
// --sample-ms. Hidden sprites (and everything under a hidden container) are not
// counted: a wire once kept 15 hidden sprites for the one it showed, which made
// "art complete" wait for images no frame drew. `var PIXI` in
// pixi-legacy.min.js assigns through the setter below, so the patch lands before
// the app creates its renderer.
const probe = sampleMs => `(() => {
  const m = window.__bpniPerf = { fcp: null, lcp: null, lcpUrl: null,
    longTasks: 0, longTaskMs: 0, renderer: null, samples: [], probeMs: 0, frames: [] };
  try { performance.setResourceTimingBufferSize(10000); } catch (e) {}
  const obs = (type, fn) => { try { new PerformanceObserver(l => l.getEntries().forEach(fn)).observe({ type, buffered: true }); } catch (e) {} };
  obs('paint', e => { if (e.name === 'first-contentful-paint') m.fcp = e.startTime; });
  obs('largest-contentful-paint', e => { m.lcp = e.startTime; m.lcpUrl = e.url || (e.element && e.element.tagName) || null; });
  obs('longtask', e => { m.longTasks++; m.longTaskMs += e.duration; });
  const count = (node, acc) => {
    if (node.visible === false) return acc;
    if (node.texture && node.texture.baseTexture) { acc.sprites++; if (node.texture.baseTexture.valid) acc.valid++; }
    const c = node.children; if (c) for (let i = 0; i < c.length; i++) count(c[i], acc);
    return acc;
  };
  let last = 0, interval = ${sampleMs}, settledSince = 0;
  const patch = P => {
    for (const name of ['Renderer', 'CanvasRenderer']) {
      const R = P && P[name];
      if (!R || !R.prototype || R.prototype.__bpniPatched) continue;
      const orig = R.prototype.render;
      R.prototype.render = function (obj) {
        const r = orig.apply(this, arguments);
        const now = performance.now();
        m.frames.push(now); if (m.frames.length > 600) m.frames.splice(0, 300);
        if (!m.renderer) m.renderer = name + (this.type !== undefined ? ':' + this.type : '');
        if (obj && now - last >= interval) {
          last = now;
          const a = count(obj, { sprites: 0, valid: 0 });
          m.probeMs += performance.now() - now;
          const prev = m.samples[m.samples.length - 1];
          m.samples.push([Math.round(now), a.sprites, a.valid]);
          // Settled (same counts, every sprite has its art) for 2 s: sample
          // rarely from here on, so the probe stops costing main-thread time.
          if (prev && prev[1] === a.sprites && prev[2] === a.valid && a.sprites > 0 && a.valid === a.sprites) {
            if (now - settledSince >= 2000) interval = 2000;
          } else { settledSince = now; interval = ${sampleMs}; }
        }
        return r;
      };
      R.prototype.__bpniPatched = true;
    }
  };
  let pixi;
  Object.defineProperty(window, 'PIXI', { configurable: true, enumerable: true,
    get() { return pixi; }, set(v) { pixi = v; try { patch(v); } catch (e) {} } });
})();`;

// Collected after the load settles.
const COLLECT = `(() => {
  const m = window.__bpniPerf || {};
  const nav = performance.getEntriesByType('navigation')[0] || {};
  const res = performance.getEntriesByType('resource').map(e => ({ name: e.name, start: e.startTime, end: e.responseEnd }));
  // Preview images inside the first viewport: when the last of them arrived is
  // when the visitor sees a full first screen of blueprints.
  const endOf = {}; for (const r of res) endOf[r.name] = r.end;
  const fold = [...document.querySelectorAll('img')].filter(i => (i.currentSrc || i.src || '').includes('/preview/'))
    .filter(i => { const b = i.getBoundingClientRect(); return b.width > 0 && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth; })
    .map(i => (i.complete && i.naturalWidth > 0 ? endOf[i.currentSrc || i.src] : null));
  // A failed or unfinished preview leaves aboveFoldDone unset.
  const previews = { aboveFold: fold.length, aboveFoldLoaded: fold.filter(x => x != null).length,
    aboveFoldDone: fold.length && fold.every(x => x != null) ? Math.max(...fold) : null,
    inDocument: document.querySelectorAll('img[src*="/preview/"]').length };
  // The earliest preview image that rendered; aborted fetches don't count.
  const loaded = [...document.querySelectorAll('img')].filter(i => (i.currentSrc || i.src || '').includes('/preview/') && i.complete && i.naturalWidth > 0)
    .map(i => endOf[i.currentSrc || i.src]).filter(x => x != null);
  previews.firstLoaded = loaded.length ? Math.min(...loaded) : null;
  // Frame rate over the last 3 s: the editor redraws every frame, so this is
  // what panning and tools feel like once the blueprint is in.
  const now = performance.now();
  const recent = (m.frames || []).filter(t => t > now - 3000);
  const fps = recent.length > 1 ? Math.round(10 * (recent.length - 1) / ((recent[recent.length - 1] - recent[0]) / 1000)) / 10 : null;
  delete m.frames;
  m.fps = fps;
  return JSON.stringify({ m, nav: { ttfb: nav.responseStart, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd }, res, previews });
})()`;

// ---------------------------------------------------------------- classification

function classify(url, mimeType, resourceType, base) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return 'other';
  }
  if (u.origin !== new URL(base).origin) return 'thirdparty';
  const p = u.pathname;
  if (resourceType === 'Document') return 'document';
  if (/\/assets\/strings\//.test(p)) return 'data:strings';
  if (/\/assets\/database\//.test(p)) return 'data:database';
  if (p.startsWith('/api/')) {
    if (/\/(preview|thumbnail)\b/.test(p) || /^image\//.test(mimeType)) return 'image:preview';
    return 'data:api';
  }
  if (/\/assets\/(ui_image|ui_canvas|connection_sprites|connection_canvas|icon_parts|skin_image)\//.test(p)) return 'image:art';
  if (/\/assets\/(ui_thumb|category_thumb|skin_thumb)\//.test(p)) return 'image:thumb';
  if (/\.(js|mjs)$/.test(p) || resourceType === 'Script') return 'js';
  if (/\.css$/.test(p) || resourceType === 'Stylesheet') return 'css';
  if (/\.(woff2?|ttf|eot|otf)$/.test(p) || resourceType === 'Font') return 'font';
  if (/^image\//.test(mimeType) || resourceType === 'Image') return 'image:other';
  if (/\.(json|zip)$/.test(p)) return 'data:other';
  return 'other';
}

const header = (h, name) => {
  if (!h) return null;
  const k = Object.keys(h).find(x => x.toLowerCase() === name);
  return k ? String(h[k]) : null;
};

// ---------------------------------------------------------------- one load

// Opens a tab, measures one load in it, and closes it again whether the load
// worked or not: a tab left open would keep loading into the next sample.
async function measureLoad(cdp, opts) {
  const { targetId } = await cdp.send('Target.createTarget', {
    url: 'about:blank',
    browserContextId: opts.browserContextId,
  });
  const listeners = [];
  try {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    return await loadInTab(cdp, sessionId, listeners, opts);
  } finally {
    for (const off of listeners) off();
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
  }
}

async function loadInTab(
  cdp,
  sessionId,
  listeners,
  { url, caseDef, base, userAgent, coverage, sampleMs }
) {
  const s = (method, params) => cdp.send(method, params, sessionId);

  const reqs = new Map();
  // The status on the wire (304 for a revalidation), which responseReceived
  // hides behind the cached 200. ExtraInfo can arrive before or after it.
  const rawStatus = new Map();
  let hop = 0;
  let lastActivity = Date.now();
  const onNetwork = msg => {
    if (msg.sessionId !== sessionId) return;
    const p = msg.params;
    switch (msg.method) {
      case 'Network.requestWillBeSent': {
        lastActivity = Date.now();
        // A redirect reuses the requestId: close the hop that redirected (its
        // bytes arrive on redirectResponse) and start a fresh record.
        const prev = reqs.get(p.requestId);
        if (prev && p.redirectResponse) {
          hop++;
          reqs.set(`${p.requestId}#${hop}`, {
            ...prev,
            done: true,
            status: p.redirectResponse.status,
            transfer: p.redirectResponse.encodedDataLength || 0,
            rawStatus: rawStatus.get(p.requestId),
          });
          rawStatus.delete(p.requestId);
        }
        reqs.set(p.requestId, {
          url: p.request.url,
          method: p.request.method,
          type: p.type,
          started: Date.now(),
          done: false,
        });
        break;
      }
      case 'Network.responseReceivedExtraInfo': {
        rawStatus.set(p.requestId, p.statusCode);
        break;
      }
      case 'Network.requestServedFromCache': {
        const r = reqs.get(p.requestId);
        if (r) r.memoryOrDiskCache = true;
        break;
      }
      case 'Network.responseReceived': {
        const r = reqs.get(p.requestId);
        if (!r) break;
        const h = p.response.headers;
        Object.assign(r, {
          status: p.response.status,
          mimeType: p.response.mimeType,
          type: p.type || r.type,
          protocol: p.response.protocol,
          fromDiskCache: !!p.response.fromDiskCache,
          fromServiceWorker: !!p.response.fromServiceWorker,
          cacheControl: header(h, 'cache-control'),
          encoding: header(h, 'content-encoding'),
          cfCache: header(h, 'cf-cache-status'),
          age: header(h, 'age'),
          etag: !!header(h, 'etag'),
          serverTiming: header(h, 'server-timing'),
          cfRay: header(h, 'cf-ray'),
        });
        break;
      }
      case 'Network.dataReceived': {
        const r = reqs.get(p.requestId);
        if (r) {
          r.decoded = (r.decoded || 0) + p.dataLength;
          // Body bytes on the wire so far: all a request that fails or never
          // finishes has to show for itself (loadingFailed carries no size).
          r.wire = (r.wire || 0) + (p.encodedDataLength || 0);
        }
        break;
      }
      case 'Network.loadingFinished': {
        lastActivity = Date.now();
        const r = reqs.get(p.requestId);
        if (r) Object.assign(r, { done: true, transfer: p.encodedDataLength });
        break;
      }
      case 'Network.loadingFailed': {
        lastActivity = Date.now();
        const r = reqs.get(p.requestId);
        if (r)
          Object.assign(r, {
            done: true,
            failed: p.errorText || 'failed',
            canceled: !!p.canceled,
            transfer: r.wire || 0,
          });
        break;
      }
    }
  };
  listeners.push(cdp.on(onNetwork));

  await s('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
  await s('Page.enable');
  await s('Runtime.enable');
  await s('Network.setUserAgentOverride', { userAgent });
  await s('Emulation.setDeviceMetricsOverride', {
    ...VIEWPORT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await s('Page.addScriptToEvaluateOnNewDocument', { source: probe(sampleMs) });
  if (coverage) {
    await s('Profiler.enable');
    await s('Profiler.startPreciseCoverage', { callCount: false, detailed: false });
    await s('Debugger.enable'); // needed for scriptParsed (script lengths)
  }
  const scripts = new Map();
  if (coverage)
    listeners.push(
      cdp.on(msg => {
        if (msg.sessionId === sessionId && msg.method === 'Debugger.scriptParsed')
          scripts.set(msg.params.scriptId, { url: msg.params.url, length: msg.params.length });
      })
    );

  const t0 = Date.now();
  const nav = await s('Page.navigate', { url });
  if (nav.errorText) throw new Error(`navigation to ${url} failed: ${nav.errorText}`);

  const evalJson = async expr => {
    const r = await s('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.exceptionDetails)
      console.error('page evaluate failed:', JSON.stringify(r.exceptionDetails).slice(0, 600));
    return r.result && r.result.value ? JSON.parse(r.result.value) : null;
  };

  let timedOut = false;
  let spriteSig = '';
  let spriteSigSince = Date.now();
  for (;;) {
    await new Promise(r => setTimeout(r, 500));
    let spritesStable = true;
    if (caseDef.kind === 'editor') {
      const sig = await s('Runtime.evaluate', {
        expression:
          "(()=>{const m=window.__bpniPerf;const x=m&&m.samples[m.samples.length-1];return x?x[1]+'/'+x[2]:''})()",
        returnByValue: true,
      }).then(
        r => r.result.value,
        () => ''
      );
      // Timestamped when the count was observed, after the evaluate returned.
      const seen = Date.now();
      if (sig !== spriteSig) {
        spriteSig = sig;
        spriteSigSince = seen;
      }
      spritesStable = sig !== '' && seen - spriteSigSince >= STABLE_SPRITES_MS;
    }
    // Network state read after the evaluate above, so nothing that arrived
    // while it was pending is missed.
    const now = Date.now();
    if (now - t0 > LOAD_TIMEOUT_MS) {
      timedOut = true;
      break;
    }
    // A request open for over 15 s is treated as long-lived (analytics
    // beacons, keep-alive fetches) and stops holding the load open. Requests
    // still open when the load ends are counted as `requests.unfinished`, so
    // their missing bytes are visible.
    const inflight = [...reqs.values()].filter(
      r => !r.done && now - r.started < LONG_LIVED_MS
    ).length;
    const quiet = inflight === 0 && now - lastActivity >= QUIET_MS;
    if (quiet && spritesStable && now - t0 > 2000) break;
  }

  const page = await evalJson(COLLECT);
  let jsCoverage = null;
  if (coverage) {
    const { result } = await s('Profiler.takePreciseCoverage');
    jsCoverage = coverageSummary(result, scripts, base);
  }

  for (const [id, r] of reqs) {
    if (r.rawStatus === undefined && rawStatus.has(id)) r.rawStatus = rawStatus.get(id);
    // Still open when the load ended: count what had arrived.
    if (!r.done) r.transfer = r.wire || 0;
  }
  // The final main document (after any redirect hops). An error page such as
  // a 503 is a failed sample, not a fast load.
  const doc = reqs.get(nav.loaderId);
  const documentStatus = doc ? doc.status : null;
  const load = summarizeLoad({ reqs, page, caseDef, base, timedOut, jsCoverage });
  load.documentStatus = documentStatus;
  if (documentStatus >= 400) load.failedDocument = true;
  return load;
}

export function coverageSummary(result, scripts, base) {
  const out = {};
  for (const sc of result) {
    let parsed;
    try {
      parsed = new URL(sc.url);
    } catch {
      continue;
    }
    if (parsed.origin !== new URL(base).origin || !/\.js$/.test(parsed.pathname)) continue;
    const name = parsed.pathname.replace(/^\//, '').replace(/[.-][0-9a-f]{16,}\.js$/, '.js');
    const len = (scripts.get(sc.scriptId) || {}).length || 0;
    if (!len) continue;
    // Function-granularity ranges: nested ranges override their parent, so walk
    // them as a stack over a per-byte map. Scripts are a few MB at most.
    const used = new Uint8Array(len);
    const ranges = sc.functions
      .flatMap(f => f.ranges)
      .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    for (const r of ranges)
      used.fill(r.count > 0 ? 1 : 0, r.startOffset, Math.min(r.endOffset, len));
    let executed = 0;
    for (let i = 0; i < len; i++) executed += used[i];
    // Named bytes for the saved files' sake; the unit is V8 source positions.
    out[name] = { bytes: len, usedBytes: executed };
  }
  return out;
}

export function summarizeLoad({ reqs, page, caseDef, base, timedOut, jsCoverage }) {
  const rows = [...reqs.values()].filter(
    r => !r.url.startsWith('data:') && !r.url.startsWith('blob:')
  );
  const byType = {};
  let transfer = 0;
  let decoded = 0;
  let network = 0;
  let cached = 0;
  let revalidated = 0;
  let failed = 0;
  const unfinished = rows.filter(r => !r.done).length;
  const encodings = {};
  const cfCache = {};
  for (const r of rows) {
    r.class = classify(r.url, r.mimeType || '', r.type, base);
    const t = r.transfer || 0;
    const fromCache =
      r.memoryOrDiskCache ||
      r.fromDiskCache ||
      (r.done && !r.failed && t === 0 && r.status !== 304);
    // Chrome reports a revalidated response as the cached 200; the status on
    // the wire (Network.responseReceivedExtraInfo) is the 304.
    const revalidatedHere = r.status === 304 || r.rawStatus === 304;
    if (r.failed) failed++;
    else if (revalidatedHere) revalidated++;
    else if (fromCache) cached++;
    else network++;
    const b = (byType[r.class] = byType[r.class] || { requests: 0, transfer: 0, decoded: 0 });
    b.requests++;
    b.transfer += t;
    b.decoded += r.decoded || 0;
    transfer += t;
    decoded += r.decoded || 0;
    if (r.class !== 'thirdparty' && t > 0 && r.encoding !== undefined) {
      const e = `${r.class}:${r.encoding || 'identity'}`;
      encodings[e] = (encodings[e] || 0) + 1;
    }
    if (r.class !== 'thirdparty' && t > 0) {
      const c = `${r.class}:${r.cfCache || 'none'}`;
      cfCache[c] = (cfCache[c] || 0) + 1;
    }
  }
  const largest = rows
    .filter(r => (r.transfer || 0) > 0 || (r.decoded || 0) > 0)
    .sort((a, b) => (b.transfer || 0) - (a.transfer || 0) || (b.decoded || 0) - (a.decoded || 0))
    .slice(0, 12)
    .map(r => ({
      url: r.url.replace(base, ''),
      class: r.class,
      status: r.status,
      transfer: r.transfer || 0,
      decoded: r.decoded || 0,
      cacheControl: r.cacheControl,
      encoding: r.encoding,
      cfCache: r.cfCache,
      age: r.age,
      protocol: r.protocol,
    }));

  const m = (page && page.m) || {};
  const res = (page && page.res) || [];
  const endOf = re => {
    const e = res.filter(x => re.test(x.name)).sort((a, b) => a.end - b.end)[0];
    return e ? Math.round(e.end) : null;
  };
  const timings = {
    ttfb: round(page && page.nav.ttfb),
    fcp: round(m.fcp),
    lcp: round(m.lcp),
    domContentLoaded: round(page && page.nav.dcl),
    load: round(page && page.nav.load),
  };
  let previews = null;
  if (caseDef.kind === 'social') {
    timings.firstPreview = round(page && page.previews && page.previews.firstLoaded);
    timings.aboveFoldPreviews = round(page && page.previews && page.previews.aboveFoldDone);
    previews = page && page.previews;
  }
  let pixi = null;
  if (caseDef.kind === 'editor') {
    timings.stringsLoaded = endOf(/\/assets\/strings\//);
    timings.databaseLoaded = endOf(/\/assets\/database\//);
    const samples = m.samples || [];
    const final = samples[samples.length - 1] || [null, 0, 0];
    pixi = {
      renderer: m.renderer,
      sprites: final[1],
      spritesWithArt: final[2],
      samples: samples.length,
      fps: m.fps,
    };
    timings.firstFrame = samples.length ? samples[0][0] : null;
    if (caseDef.blueprint) {
      const bp = res.find(x => /\/api\/getblueprint\//.test(x.name));
      timings.blueprintRequested = bp ? Math.round(bp.start) : null;
      timings.blueprintFetched = endOf(/\/api\/getblueprint\//);
      // First frame holding at least 90% of the final sprite count: the
      // blueprint's items exist and are drawn, art or not.
      // An empty final stage has no blueprint frame to find.
      const first = final[1] > 0 ? samples.find(x => x[1] >= 0.9 * final[1]) : null;
      timings.firstBlueprintFrame = first ? first[0] : null;
      // First frame where the art is in: 99% of the sprites the stage ends with
      // have a loaded texture. Art that never loads leaves it unset.
      const full =
        final[1] > 0 ? samples.find(x => x[1] >= 0.9 * final[1] && x[2] >= 0.99 * final[1]) : null;
      timings.artComplete = full ? full[0] : null;
    }
  }
  return {
    timedOut,
    requests: {
      total: rows.length,
      network,
      fromCache: cached,
      revalidated304: revalidated,
      failed,
      unfinished,
    },
    transfer,
    decoded,
    byType,
    encodings,
    cfCache,
    largest,
    timings,
    lcpElement: m.lcpUrl ? String(m.lcpUrl).replace(base, '') : null,
    pixi,
    previews,
    longTasks: { count: m.longTasks || 0, ms: round(m.longTaskMs), probeMs: round(m.probeMs) },
    jsCoverage,
  };
}

const round = x => (typeof x === 'number' && isFinite(x) ? Math.round(x) : null);

// ---------------------------------------------------------------- one case

// Pushes each load into `loads` as it completes, so a later failure keeps it.
async function runCase(name, args, loads) {
  const caseDef = CASES[name];
  const url = args.base + caseDef.path;
  const session = args.cdp ? null : await bbCreateSession(args.region);
  console.error(`[${name}] ${session ? `session ${session.id}` : 'local browser'} (${args.region})`);
  let cdp = null;
  try {
    cdp = await Cdp.connect(session ? session.connectUrl : args.cdp);
    const { product, userAgent } = await cdp.send('Browser.getVersion');
    // Headless Chrome announces itself, and the server answers bots with a
    // meta-only page (isbot), so present as the desktop Chrome it is.
    const ua = userAgent.replace(/HeadlessChrome/g, 'Chrome');
    for (let run = 1; run <= args.runs; run++) {
      const { browserContextId } = await cdp.send('Target.createBrowserContext', {
        disposeOnDetach: true,
      });
      for (const cache of ['cold', 'warm']) {
        const startedAt = new Date().toISOString();
        const r = await measureLoad(cdp, {
          browserContextId,
          url,
          caseDef,
          base: args.base,
          userAgent: ua,
          coverage: false,
          sampleMs: args.sampleMs,
        });
        loads.push({
          case: name,
          url: caseDef.path,
          run,
          cache,
          startedAt,
          browser: product,
          ...r,
        });
        console.error(
          `[${name}] run ${run} ${cache}: ${r.requests.total} req, ${(r.transfer / 1024).toFixed(0)} KB, ${JSON.stringify(r.timings)}${r.timedOut ? ' TIMEOUT' : ''}${r.failedDocument ? ` HTTP ${r.documentStatus}` : ''}`
        );
        // A warm load is a return visit to a cache the cold load filled. After
        // a cold load that did not complete, it would be neither.
        if (cache === 'cold' && (r.timedOut || r.failedDocument)) {
          console.error(`[${name}] run ${run}: cold load did not complete, skipping its warm load`);
          break;
        }
      }
      await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
    if (args.coverage) {
      // A separate cold load with the profiler on, so coverage overhead never
      // lands in the timed runs.
      const { browserContextId } = await cdp.send('Target.createBrowserContext', {
        disposeOnDetach: true,
      });
      const r = await measureLoad(cdp, {
        browserContextId,
        url,
        caseDef,
        base: args.base,
        userAgent: ua,
        coverage: true,
        sampleMs: args.sampleMs,
      });
      loads.push({
        case: name,
        url: caseDef.path,
        run: 0,
        cache: 'coverage',
        startedAt: new Date().toISOString(),
        browser: product,
        jsCoverage: r.jsCoverage,
        timedOut: r.timedOut,
        documentStatus: r.documentStatus,
        failedDocument: r.failedDocument,
      });
      await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
  } finally {
    if (cdp) cdp.close();
    if (session) await bbRelease(session);
  }
}

// ---------------------------------------------------------------- summary

const median = xs => {
  const v = xs.filter(x => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
};
const spread = xs => {
  const v = xs.filter(x => typeof x === 'number');
  if (!v.length) return { median: null, min: null, max: null, n: 0 };
  return { median: median(v), min: Math.min(...v), max: Math.max(...v), n: v.length };
};

export function summarize(loads) {
  const out = {};
  for (const l of loads) {
    if (l.cache === 'coverage') {
      const c = (out[l.case] = out[l.case] || {});
      // An error page's scripts are not the case's: the load keeps them, the
      // summary does not.
      if (l.failedDocument) c.coverageStatus = l.documentStatus;
      else c.coverage = l.jsCoverage;
      c.coverageTimedOut = !!l.timedOut;
      continue;
    }
    const key = l.cache;
    const c = (out[l.case] = out[l.case] || {});
    (c[key] = c[key] || []).push(l);
  }
  const summary = {};
  for (const [name, c] of Object.entries(out)) {
    summary[name] = {
      path: CASES[name] ? CASES[name].path : null,
      coverage: c.coverage || null,
      coverageTimedOut: c.coverageTimedOut || false,
      coverageStatus: c.coverageStatus || null,
    };
    for (const cache of ['cold', 'warm']) {
      // Medians from completed loads only; a timed-out load, or one whose
      // document came back as an HTTP error, is counted, not averaged in.
      const all = c[cache] || [];
      const ls = all.filter(l => !l.timedOut && !l.failedDocument);
      if (!all.length) continue;
      if (!ls.length) {
        // Named for the saved files' sake: an HTTP error document counts too.
        summary[name][`${cache}TimedOut`] = all.length;
        continue;
      }
      const types = [...new Set(ls.flatMap(l => Object.keys(l.byType)))].sort();
      const timingKeys = [...new Set(ls.flatMap(l => Object.keys(l.timings)))];
      summary[name][cache] = {
        runs: all.length,
        timedOut: all.filter(l => l.timedOut).length,
        failedDocument: all.filter(l => l.failedDocument).length,
        requests: spread(ls.map(l => l.requests.total)),
        requestsNetwork: spread(ls.map(l => l.requests.network)),
        revalidated304: spread(ls.map(l => l.requests.revalidated304)),
        failedRequests: spread(ls.map(l => l.requests.failed)),
        unfinishedRequests: spread(ls.map(l => l.requests.unfinished)),
        transfer: spread(ls.map(l => l.transfer)),
        decoded: spread(ls.map(l => l.decoded)),
        byType: Object.fromEntries(
          types.map(t => [
            t,
            {
              requests: median(ls.map(l => (l.byType[t] || {}).requests || 0)),
              transfer: median(ls.map(l => (l.byType[t] || {}).transfer || 0)),
              decoded: median(ls.map(l => (l.byType[t] || {}).decoded || 0)),
            },
          ])
        ),
        // Types the by-type table has no column for, added up within each load
        // first: a type seen in under half the loads has a median of zero.
        byTypeOther: Object.fromEntries(
          ['requests', 'transfer'].map(k => [
            k,
            median(
              ls.map(l =>
                Object.entries(l.byType)
                  .filter(([t]) => !TYPES.some(([known]) => known === t))
                  .reduce((a, [, x]) => a + x[k], 0)
              )
            ),
          ])
        ),
        timings: Object.fromEntries(timingKeys.map(k => [k, spread(ls.map(l => l.timings[k]))])),
        longTaskMs: spread(ls.map(l => l.longTasks.ms)),
        probeMs: spread(ls.map(l => l.longTasks.probeMs)),
        pixi: ls[0].pixi,
        largest: ls[0].largest,
        encodings: ls[0].encodings,
        cfCache: ls[0].cfCache,
      };
    }
  }
  return summary;
}

const kb = n => (n == null ? '–' : Math.round(n / 1024).toLocaleString('en-US'));
const num = n => (n == null ? '–' : n.toLocaleString('en-US'));
const sp = x =>
  !x || x.median == null
    ? '–'
    : x.min === x.max
      ? num(x.median)
      : `${num(x.median)} (${num(x.min)}–${num(x.max)})`;
const table = (head, rows) => [
  `| ${head.join(' | ')} |`,
  `|${head.map(() => '---').join('|')}|`,
  ...rows.map(r => `| ${r.join(' | ')} |`),
];

const TYPES = [
  ['js', 'JS'],
  ['css', 'CSS'],
  ['font', 'fonts'],
  ['image:art', 'canvas art'],
  ['image:thumb', 'thumbs'],
  ['image:preview', 'previews'],
  ['image:other', 'other images'],
  ['data:strings', 'strings.json'],
  ['data:database', 'database zip'],
  ['data:api', 'API'],
  ['document', 'HTML'],
  ['thirdparty', 'third-party'],
];
const SOCIAL_TIMINGS = [
  ['ttfb', 'TTFB'],
  ['fcp', 'FCP'],
  ['lcp', 'LCP'],
  ['firstPreview', 'first preview'],
  ['aboveFoldPreviews', 'previews in view'],
];
const EDITOR_TIMINGS = [
  ['ttfb', 'TTFB'],
  ['fcp', 'FCP'],
  ['databaseLoaded', 'database zip in'],
  ['stringsLoaded', 'strings in'],
  ['blueprintRequested', 'blueprint requested'],
  ['blueprintFetched', 'blueprint in'],
  ['firstBlueprintFrame', 'first blueprint frame'],
  ['artComplete', 'art complete'],
];

// What a reader must know before trusting a row: loads left out of the medians,
// and loads kept in them that are missing something. Empty for a clean run.
export function caveats(summary) {
  const out = [];
  for (const [name, c] of Object.entries(summary)) {
    for (const cache of ['cold', 'warm']) {
      const none = c[`${cache}TimedOut`];
      if (none)
        out.push(
          `\`${name}\` ${cache}: none of ${none} loads completed (timed out or HTTP error), so it has no row.`
        );
      const x = c[cache];
      if (!x) continue;
      const dropped = [
        x.timedOut && `${x.timedOut} timed out`,
        x.failedDocument && `${x.failedDocument} got an HTTP error page`,
      ].filter(Boolean);
      if (dropped.length)
        out.push(
          `\`${name}\` ${cache}: of ${x.runs} loads, ${dropped.join(' and ')}; the medians are from the rest.`
        );
      // Saved runs from before these were summarized have neither field.
      const failed = x.failedRequests && x.failedRequests.max;
      if (failed) out.push(`\`${name}\` ${cache}: up to ${failed} failed requests in a load.`);
      const open = x.unfinishedRequests && x.unfinishedRequests.max;
      if (open)
        out.push(
          `\`${name}\` ${cache}: up to ${open} requests still open when a load ended; their bytes are incomplete.`
        );
    }
    if (c.coverageTimedOut) out.push(`\`${name}\`: the coverage load timed out, so it is partial.`);
    if (c.coverageStatus)
      out.push(
        `\`${name}\`: the coverage load got HTTP ${c.coverageStatus}, so it has no coverage.`
      );
  }
  return out;
}

// The summary tables, compact enough to paste into a PR description. With a comparison file,
// a second block gives this run's medians minus that one's.
export function printMarkdown(summary, compareTo) {
  const cases = Object.keys(summary).filter(c => summary[c].cold);
  const out = [];
  const notes = caveats(summary);
  if (notes.length) out.push('### Read first\n', ...notes.map(n => `- ${n}`), '');
  out.push('### Requests and bytes\n');
  out.push(
    ...table(
      [
        'case',
        'cold: requests',
        'cold: transferred KB',
        'warm: requests (network / revalidated)',
        'warm: transferred KB',
      ],
      cases.map(c => {
        const { cold: co, warm: wa } = summary[c];
        return [
          c,
          sp(co.requests),
          `${kb(co.transfer.median)} (${kb(co.transfer.min)}–${kb(co.transfer.max)})`,
          wa
            ? `${wa.requests.median} (${wa.requestsNetwork.median} / ${wa.revalidated304.median})`
            : '–',
          wa ? kb(wa.transfer.median) : '–',
        ];
      })
    )
  );
  out.push('\n### Cold transfer by type, KB (requests)\n');
  out.push(
    ...table(
      ['case', ...TYPES.map(t => t[1]), 'other'],
      cases.map(c => {
        const { byType, byTypeOther } = summary[c].cold;
        const cell = x => (!x || !x.requests ? '–' : `${kb(x.transfer)} (${x.requests})`);
        // Whatever no column names, so a row still adds up to the case's total.
        // A run saved before byTypeOther existed gets the sum of its medians.
        const rest =
          byTypeOther ||
          Object.entries(byType)
            .filter(([t]) => !TYPES.some(([known]) => known === t))
            .reduce(
              (a, [, x]) => ({
                requests: a.requests + x.requests,
                transfer: a.transfer + x.transfer,
              }),
              { requests: 0, transfer: 0 }
            );
        return [c, ...TYPES.map(([t]) => cell(byType[t])), cell(rest)];
      })
    )
  );
  out.push('\n### Timings, ms (median and range)\n');
  const social = cases.filter(c => 'firstPreview' in summary[c].cold.timings);
  const editor = cases.filter(c => !social.includes(c));
  const timingRows = (cs, keys, extra) =>
    cs.flatMap(c =>
      ['cold', 'warm']
        .filter(k => summary[c][k])
        .map(k => [
          c,
          k,
          ...keys.map(([t]) => sp(summary[c][k].timings[t])),
          ...(extra ? [extra(summary[c][k])] : []),
        ])
    );
  if (social.length)
    out.push(
      ...table(
        ['case', 'cache', ...SOCIAL_TIMINGS.map(t => t[1])],
        timingRows(social, SOCIAL_TIMINGS)
      ),
      ''
    );
  if (editor.length) {
    out.push(
      ...table(
        ['case', 'cache', ...EDITOR_TIMINGS.map(t => t[1]), 'long tasks (of which probe)'],
        timingRows(
          editor,
          EDITOR_TIMINGS,
          x => `${num(x.longTaskMs.median)} (${num(x.probeMs && x.probeMs.median)})`
        )
      )
    );
    out.push('\n### Editor stage (cold, first run)\n');
    out.push(
      ...table(
        ['case', 'visible sprites on stage', 'with art', 'fps after settling', 'PIXI renderer'],
        editor.map(c => {
          const p = summary[c].cold.pixi || {};
          return [
            c,
            num(p.sprites),
            num(p.spritesWithArt),
            p.fps == null ? '–' : String(p.fps),
            p.renderer || '–',
          ];
        })
      )
    );
  }
  const cov = cases.filter(c => summary[c].coverage);
  if (cov.length) {
    // V8 reports source positions (UTF-16 units), not bytes; for minified,
    // ASCII bundles the two agree to within a fraction of a percent.
    out.push(
      '\n### JavaScript executed on a cold load (V8 function coverage, separate untimed load)\n'
    );
    out.push(
      ...table(
        [
          'case',
          'executed / parsed, K source chars',
          'main.js',
          'pixi-legacy.js',
          'polyfills.js',
        ],
        cov.map(c => {
          const v = summary[c].coverage;
          const tot = Object.values(v).reduce((a, x) => a + x.bytes, 0);
          const used = Object.values(v).reduce((a, x) => a + x.usedBytes, 0);
          const f = n =>
            v[n] && v[n].bytes ? `${Math.round((100 * v[n].usedBytes) / v[n].bytes)}%` : '–';
          return [
            summary[c].coverageTimedOut ? `${c} (timed out, partial)` : c,
            tot ? `${kb(used)} / ${kb(tot)} (${Math.round((100 * used) / tot)}%)` : '–',
            f('main.js'),
            // Until PIXI got a name of its own it was the global `scripts.js`.
            f(v['pixi-legacy.js'] ? 'pixi-legacy.js' : 'scripts.js'),
            f('polyfills.js'),
          ];
        })
      )
    );
  }
  const seen = new Map();
  for (const c of cases)
    for (const r of summary[c].cold.largest)
      if (!seen.has(r.url) || r.transfer > seen.get(r.url).transfer)
        seen.set(r.url, { ...r, case: c });
  out.push('\n### Largest responses (cold, first run of each case)\n');
  out.push(
    ...table(
      [
        'url',
        'case',
        'transferred KB',
        'decoded KB',
        'cache-control',
        'encoding',
        'cf-cache-status',
      ],
      [...seen.values()]
        .sort((a, b) => b.transfer - a.transfer)
        .slice(0, 14)
        .map(r => [
          `\`${r.url.length < 64 ? r.url : r.url.slice(0, 61) + '…'}\``,
          r.case,
          kb(r.transfer),
          kb(r.decoded),
          r.cacheControl || '–',
          r.encoding || '–',
          r.cfCache || '–',
        ])
    )
  );
  if (compareTo) {
    const d = (a, b) => (a == null || b == null ? '–' : `${a - b >= 0 ? '+' : ''}${num(a - b)}`);
    out.push('\n### Change against the comparison file (medians, this − that)\n');
    out.push(
      ...table(
        [
          'case',
          'cache',
          'requests',
          'transferred KB',
          ...EDITOR_TIMINGS.concat(SOCIAL_TIMINGS.slice(2)).map(t => t[1]),
        ],
        cases.flatMap(c =>
          ['cold', 'warm']
            .filter(k => summary[c][k] && compareTo[c] && compareTo[c][k])
            .map(k => {
              const a = summary[c][k],
                b = compareTo[c][k];
              return [
                c,
                k,
                d(a.requests.median, b.requests.median),
                d(Math.round(a.transfer.median / 1024), Math.round(b.transfer.median / 1024)),
                ...EDITOR_TIMINGS.concat(SOCIAL_TIMINGS.slice(2)).map(([t]) =>
                  d((a.timings[t] || {}).median, ((b.timings || {})[t] || {}).median)
                ),
              ];
            })
        )
      )
    );
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- main

// True when both paths reach one file: the same path, a symlink or a hard link.
const sameFile = (a, b) => {
  if (path.resolve(a) === path.resolve(b)) return true;
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false; // one of them does not exist, so they are not the same file
  }
};

// Writes the run and returns where. The default name never replaces an earlier
// run: one started in the same second gets a numbered name instead. An explicit
// --out is the operator's choice and is written as given.
export function writeRun(out, json, explicit) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (explicit) {
    fs.writeFileSync(out, json);
    return out;
  }
  for (let n = 1; ; n++) {
    const p = n === 1 ? out : out.replace(/\.json$/, `-${n}.json`);
    try {
      fs.writeFileSync(p, json, { flag: 'wx' });
      return p;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const compare = args.compare ? JSON.parse(fs.readFileSync(args.compare, 'utf8')) : null;
  let data;
  let failure = null;
  if (args.summarize) {
    data = JSON.parse(fs.readFileSync(args.summarize, 'utf8'));
  } else {
    if (!args.cdp && !process.env.BROWSERBASE_API_KEY)
      throw new Error('BROWSERBASE_API_KEY is not set');
    const measuredAt = new Date().toISOString();
    // An explicit --out is relative to the working directory; the default is
    // named by the UTC start time under the repository's perf-results/.
    const out = args.out
      ? path.resolve(args.out)
      : path.join(
          REPO_ROOT,
          'perf-results',
          `${measuredAt.replace(/[:.]/g, '-').replace(/-\d{3}Z$/, 'Z')}-${args.region}.json`
        );
    if (args.compare && sameFile(args.compare, out))
      throw new Error('--out names the --compare file; that would overwrite the baseline');
    const loads = [];
    try {
      for (const name of args.cases) await runCase(name, args, loads);
    } catch (e) {
      failure = e;
    }
    // Nothing measured is nothing to save or print.
    if (!loads.length) throw failure || new Error('no load was measured');
    data = {
      measuredAt,
      base: args.base,
      region: args.region,
      runs: args.runs,
      blueprints: BLUEPRINTS,
      loads,
    };
    if (failure) data.partial = { error: String(failure.message || failure) };
    data.summary = summarize(loads);
    const written = writeRun(out, JSON.stringify(data, null, 1), !!args.out);
    console.error(`wrote ${written}${failure ? ' (partial: the run failed, see below)' : ''}`);
  }
  console.log(
    `Measured ${data.measuredAt} against ${data.base}, ${data.region === 'local' ? 'a local browser' : `Browserbase region ${data.region}`}, ${data.runs} runs per case`
  );
  if (data.partial) console.log(`\n**Partial run:** it stopped early (${data.partial.error}).`);
  if (compare) {
    console.log(
      `Compared with ${args.compare}: measured ${compare.measuredAt}, region ${compare.region}`
    );
    // The edge and the route to it differ by region, and another base is
    // another site: the difference would not be the change under test.
    for (const k of ['region', 'base'])
      if (compare[k] !== data[k])
        console.log(
          `\n**Not like for like:** this run's ${k} is ${data[k]}, the comparison's is ${compare[k]}.`
        );
  }
  console.log(
    printMarkdown(
      data.summary || summarize(data.loads),
      compare && (compare.summary || summarize(compare.loads || []))
    )
  );
  if (failure) throw failure;
}

// Run only as a script, so the tests can import the pure parts.
if (import.meta.main)
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
