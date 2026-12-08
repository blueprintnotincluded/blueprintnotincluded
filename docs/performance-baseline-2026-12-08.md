# Page performance baseline, 2026-12-08

The first full run of the measurement tools (`docs/performance-measurement.md`)
against production, with what the numbers and the code behind them show. It
is a dated record of where the site stood, written before any performance
work, so that work can be chosen and later judged against it. It lists what
was observed, not what to do about it.

The numbers go stale with every deploy and every import of game art. To judge
a change, make a fresh run before it and compare with `--compare`; the run
files behind this page are not in git.

## What was run

| run (UTC) | region | cases | runs per case |
|---|---|---|---|
| 2026-12-08 04:45 | us-east-1 | all six | 3, plus a coverage load each |
| 2026-12-08 05:35 | eu-central-1 | discover, details, editor-large | 1, no coverage |
| 2026-12-08 05:36 | ap-southeast-1 | discover, details, editor-large | 1, no coverage |

Production was serving `main.dad861cbc0dd24a9.js` (master at `ec41bb6a`), and
the us-east-1 run began two minutes after that deploy restarted the app. All
54 loads completed; none timed out and no request failed. Three loads in the
us-east-1 run ended with one request still open, which the saved run counts
but does not name. The browser was Chrome 158 on Browserbase: 2 cores, a
1440×900 viewport, device pixel ratio 1. The bundle figures are from
`npm run perf:bundle` on the same commit.

Unless a region is named, figures below are the us-east-1 medians.

## Bytes on a first visit

| case | requests | transferred KB | largest share |
|---|---|---|---|
| discover | 122 | 7,988 | previews: 6,801 KB in 100 images (85%) |
| details | 50 | 2,862 | previews: 1,531 KB in 7 images (53%) |
| editor-empty | 118 | 2,856 | site images: 951 KB in 51 files |
| editor-large | 458 | 17,514 | canvas art: 14,609 KB in 334 files (83%) |
| editor-medium | 357 | 9,197 | canvas art: 6,331 KB in 238 files |
| editor-varied | 337 | 11,069 | canvas art: 8,188 KB in 214 files |

Every page also pays the same fixed cost, about 1,150 KB:

| what | transferred KB | notes |
|---|---|---|
| JavaScript | 739 | `main.js` 617 (2,277 decoded), `scripts.js` (PIXI) 117, polyfills, runtime |
| third-party | 209 | `gtag.js` is 197 of it (601 decoded) |
| fonts | 108 | three files; Discover loads a fourth (126) |
| CSS | 49 | 423 decoded |
| site images | 48 | on the social pages |

A return visit transfers 1–4 KB on every page: the browser cache holds
everything, with 3–7 requests revalidated.

## Timings, ms

Cold load, then warm in brackets. us-east-1 is the median of three runs; the
other regions are a single run.

| | us-east-1 | eu-central-1 | ap-southeast-1 |
|---|---|---|---|
| discover: TTFB | 403 (119) | 177 (52) | 686 (240) |
| discover: FCP | 900 (600) | 796 (528) | 1,332 (680) |
| discover: LCP | 1,264 (944) | 1,156 (836) | 2,000 (1,020) |
| discover: previews in view | 1,415 (959) | 1,527 (846) | 2,081 (1,019) |
| details: TTFB | 456 (144) | 220 (84) | 655 (238) |
| details: LCP | 1,516 (808) | 1,264 (668) | 2,984 (968) |
| editor-large: TTFB | 479 (171) | 131 (90) | 750 (253) |
| editor-large: strings in | 1,605 (848) | 847 (657) | 2,418 (935) |
| editor-large: first blueprint frame | 3,280 (2,942) | 2,682 (2,245) | 3,852 (2,901) |
| editor-large: art complete | 4,745 (4,253) | 4,140 (3,263) | 5,638 (3,905) |

The other editor cases, us-east-1:

| case | first blueprint frame | art complete | sprites on stage | frames per second once settled |
|---|---|---|---|---|
| editor-empty | – | – | 0 | 13.5 |
| editor-medium | 2,585 (2,342) | 3,418 (2,918) | 26,578 | 6.7 |
| editor-varied | 2,688 (2,138) | 3,644 (2,828) | 16,983 | 8 |
| editor-large | 3,280 (2,942) | 4,745 (4,253) | 102,863 | 4.6 |

## What stands out

### Discover and details

- **Discover downloads 100 previews to show 6.** The first page puts 100 cards
  in the document; 6 are in the first viewport. All 100 are fetched, 68 KB
  each on average and up to 186 KB, for a 480×480 `card.webp`.
- **Previews load one at a time.** `PreviewQueueService` allows one preview
  request in flight (`maxConcurrent = 1`), in document order and without
  regard to what is on screen. It exists because the server renders previews
  one at a time; `QueuedPreviewDirective` says not to combine it with
  `loading="lazy"`. With the previews already at Cloudflare's edge the six in
  view were in by 1.4 s; Discover's `load` event came at 3.4 s.
- **The details hero is 882 KB.** `hero.webp` (1200×1200, WebP quality 82) is
  the largest response on the page and its LCP element.
- **Both pages execute 38% of the JavaScript they download**: 1,040 K of
  2,729 K source characters, and 21% of PIXI, which neither page draws with.
- **One details load had a 1,829 ms TTFB** against a median of 456 ms. The
  document itself takes the app 6 ms (`Server-Timing`), so the rest is the
  path through Cloudflare to the origin.

### Editor

- **Canvas art is most of the download.** The large blueprint pulls 334 PNGs,
  14.6 MB; the biggest are 300–540 KB each (`NuclearResearchCenter.png`,
  543 KB). The canvas draws from `ui_image/`, the full-size art.
- **A return visit is barely faster.** Warm, editor-large transfers 2 KB and
  still takes 4.25 s to art complete, 0.5 s less than cold. A warm load still
  fetches the blueprint from the API and decodes its art from the browser
  cache, and downloads overlap with other work, so the comparison does not
  isolate what the download costs. In eu-central-1, next to the origin, cold
  is 4.1 s.
- **Long tasks total 11.7 s on the large blueprint** and 6.3–6.8 s on the
  others, the empty editor included.
- **The empty editor never idles.** With no sprites on stage it renders at
  13.5 frames per second, and a load records about 82 long tasks of 75–80 ms
  each. PIXI's ticker runs continuously (`draw-pixi.ts`). A frame at that
  rate lasts about 74 ms, so the long tasks are probably the frames, but the
  tool counts the two separately and does not tie one to the other. How much
  of this is the measuring browser is not known: see "Not measured".
- **About 13 sprites per building.** 7,661 buildings make 102,863 sprites;
  1,843 make 26,578; 1,370 make 16,983.
- **`strings.json` comes from the origin on every editor load.** It is 518 KB
  on the wire (2,497 KB decoded), served `max-age=0` and never cached at the
  edge (`DYNAMIC`); `static-controller.ts` leaves it on the default on
  purpose. From ap-southeast-1 it arrived at 2.4 s, against 0.85 s from
  eu-central-1.
- **The blueprint is requested about a second after first paint**: at
  1.9–2.1 s on a cold load and 1.6–1.7 s warm, with FCP at 1.0–1.2 s and
  0.7–0.8 s. What it waits for was not checked.
- **The empty editor loads 951 KB of site images in 51 files** before a
  building is placed, and 199 KB of build-menu thumbnails in 48.

### The bundle

- **One bundle for every route.** No route is lazy-loaded
  (`app-routing.module.ts` names every component), so `main.js` is the same
  2,280 KB raw (601 gzip, 472 brotli) everywhere.
- **By route, raw KB:** shared 1,454; editor 914; mixed 283; social 147.
- **The editor's 914 KB** is PIXI 417 (its own `scripts.js`), jszip 98,
  js-yaml 44, csharp-binary-stream 24, big-integer 22 and 289 of app code.
- **PrimeNG is the largest single group**, 531 KB raw, counted as shared.
- **CSS is 423 KB decoded**: the site's styles plus all of primeicons,
  primeflex and Font Awesome (`angular.json`).

### Caching and the edge

- **No API response came from Cloudflare's cache.** All 140 API responses in
  the three runs were `DYNAMIC`, among them `/api/getblueprints` and
  `/api/blueprintfacets`, which send `s-maxage` with
  `stale-while-revalidate`. The app took 141 ms and 186 ms to answer those
  two (one sample each, read from `Server-Timing`). The zone's cache rules
  were not read.
- **The edge is often cold for art.** Art, thumbnails, fonts and site images
  are served `max-age=86400`. On the us-east-1 editor-large load, 220 of 334
  art files were `EXPIRED` and 111 `MISS`; 3 were `HIT`.
- **`primeicons.ttf` has a hashed name and a four-hour lifetime.** The
  hashed-bundle rule in `static-controller.ts` matches `js`, `css`, `woff` and
  `woff2`, not `ttf`.
- **TTFB tracks distance from the origin** in Helsinki: 131–220 ms from
  eu-central-1, 403–479 ms from us-east-1, 655–750 ms from ap-southeast-1.
  Every document is `DYNAMIC`.

### Third parties

- **`gtag.js` is 197 KB on every page** (601 KB decoded), a quarter of the
  site's own JavaScript. The repository holds no tag for it, only the CSP
  entry that allows it, so it is added outside the app. Where was not
  confirmed.
- **Also seen:** a Google Analytics collect call, a Sentry envelope (browser
  tracing samples every page load, `tracesSampleRate: 1.0`) and Cloudflare's
  Web Analytics beacon.

## Not measured

- **Real visitors.** Everything above is one synthetic browser. Cloudflare Web
  Analytics is collecting real-user timings by country and path, and the "bpni"
  dashboard has latency by route and the busiest routes (`deploy/README.md`,
  "Monitoring"). Neither was read for this page, so nothing here says
  which pages or regions matter most to visitors.
- **A real GPU.** Editor frame rates and long tasks come from Browserbase's
  sandbox. It reports an Intel UHD 630 through Mesa, but it masks such
  values, so whether WebGL was hardware-backed is unknown. Treat editor times
  as comparable run to run, not as what a player sees.
- **Slow networks and phones.** No throttling; one desktop viewport.
- **A visit a day later**, when art and fonts are past their `max-age` and
  must be revalidated.
- **Logged-in pages**, the build menu opened, and anything after the first
  load settles.
- **Cost.** The three runs made 48 timed loads and 6 coverage loads, and
  added 22 views to "Ultimate Base v3" and 7 each to the other two blueprints.
