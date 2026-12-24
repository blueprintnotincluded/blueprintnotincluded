# Measuring page performance

Two tools measure what the site costs a visitor: one loads production pages in
a real browser, the other breaks the production bundle down by source. Their
output is per-run data and stays out of git. Page-load runs go to
`perf-results/` at the repository root (gitignored), one file per run named
by its UTC start time and region. The bundle breakdown goes to
`frontend/dist/perf/bundle-breakdown.json`, beside the build it describes.
Compare a change against a run you made before it, from the same region,
rather than against numbers written down here.

[The 2026-12-08 baseline](performance-baseline-2026-12-08.md) is the first
full run and what it showed: a dated record, not a number to compare against.

## Page loads: `scripts/perf/measure-pages.mjs`

```bash
# 6 cases × 3 runs × (cold + warm) + one coverage load per case: 42 loads,
# about 7 minutes and under 10 browser-minutes. Needs BROWSERBASE_API_KEY.
node scripts/perf/measure-pages.mjs                      # writes perf-results/<UTC time>-us-east-1.json
node scripts/perf/measure-pages.mjs --compare perf-results/<earlier>.json
node scripts/perf/measure-pages.mjs --region ap-southeast-1 --runs 1 --cases discover,editor-large
node scripts/perf/measure-pages.mjs --summarize perf-results/<file>.json   # re-print, loads nothing
```

It opens one Browserbase session per case and talks to Chrome over the
DevTools Protocol; it needs nothing beyond Node 24. For each run it:

- opens a fresh browser profile and loads the page (**cold**);
- opens a new tab in the same profile and loads it again (**warm**, a return
  visit with the browser cache in place).

A load counts as finished once no request has started or finished for 3 s. On
the editor, the sprite counts must also have stayed unchanged for 3 s. A load
is cut off at 90 s. A request open for more than 15 s counts as long-lived
(analytics, keep-alive) and doesn't hold the load open; requests still open at
the end are counted in `requests.unfinished`. A load that times out, or whose
document is an HTTP error, is counted but left out of the medians, and its
warm load is skipped: there is no filled cache to return to. If a case
fails partway, the loads finished so far are still written, marked `partial`,
and the script exits non-zero. It changes nothing on the site, but every editor and
details load counts as a view of that blueprint. Keep the volume to a few
dozen loads.

Whatever makes a row less than it looks is listed under **Read first**, above
the tables: loads left out of the medians, a case with no completed load (it
gets no row), failed requests, requests still open when a load ended, a
coverage load that timed out or got an error page. A clean run has no such
section.

The default file name never replaces an earlier run. `--out` is written as
given, except that it is refused when it names the `--compare` file. With
`--compare`, the output says when and where the other run was measured, and
flags one from another region or another `--base` as not like for like.

`--cdp <DevTools websocket url>` uses a browser that is already running in
place of a Browserbase session, and with `--base` measures a build served on
the same machine before it deploys. Such a run records its region as `local`.
Its byte counts compare with production only when something in front of the
app compresses as Cloudflare does, and its timings include no network, so
compare a local run only with another local run.

A probe injected before any page script records:

- **Paint timings:** FCP and LCP.
- **Previews in the first viewport:** on the social pages, when the last
  preview image in view had arrived.
- **Editor sprites:** it wraps PIXI's `render()` and samples the stage every
  100 ms (every 2 s once the counts settle), counting the visible sprites and
  those of them whose texture has loaded. Hidden sprites, and everything
  under a hidden container, are left out. `firstBlueprintFrame` is the first frame holding 90% of the
  final sprites; `artComplete` is the first where 99% of them have their art.
  The sampling costs main-thread time on a large blueprint and is reported as
  `probeMs`.

Every response's status (a revalidated `304` included), size on the wire,
`cache-control`, `content-encoding` and `cf-cache-status` is recorded, and a
separate untimed load per case records V8 function coverage (how much of the
parsed JavaScript ran). A request that fails or never finishes is counted with
the body bytes that had arrived, without its headers.

The parts that need no browser (the request accounting, the coverage
arithmetic, the summary and the command line) have tests in
`__tests__/perf/measure-pages.test.ts`. The loads themselves can only be
checked by running the script.

### The cases

| case | path | |
|---|---|---|
| discover | `/discover` | the landing page: `/` redirects here |
| details | `/blueprint/6884f92fad8aab4e9324e8d0` | the large blueprint's details page |
| editor-empty | `/editor` | |
| editor-large | `/b/6884f92fad8aab4e9324e8d0` | "Ultimate Base v3": 7,661 buildings, 107 types, 80×80 |
| editor-medium | `/b/6a5804ee9fab8c45d50443df` | "Industrial Brick": 1,843 buildings, 43 types, 43×37 |
| editor-varied | `/b/6a6ca8217bb84f5c761c5950` | "Somium sleepers base": 1,370 buildings, 62 types, 49×29 |

The three blueprints were picked from Discover's most-viewed list for size and
spread of building types. The ids live in the script (`BLUEPRINTS`); keep them
so runs stay comparable, and if one is deleted, replace it and say so here.

### What the numbers are and are not

- **The browser is not a visitor's machine.** Browserbase's Chrome has 2 cores
  and no throttling. Editor times are mostly CPU, so they compare run to run,
  not with a gaming PC.
- **Cloudflare's cache cannot be reset from here.** With little traffic, a
  visitor is often the first through their Cloudflare colo in a while, so a
  run can land on a cold edge (`MISS`, `EXPIRED`) or a warm one (`HIT`). Read
  `cfCache` before comparing two runs; a cold edge can add tens of seconds to
  Discover's `load` event.
- **"Cold" means a cold browser cache only.** A visit a day later, when art
  and fonts are past their `max-age` and must be revalidated, is not measured.
- **The bot check.** The server returns a meta-only page to user agents that
  look like bots, so the script strips "HeadlessChrome" from the UA. A `curl`
  of a page sees that meta-only page, not what a visitor gets.

## Bundle: `npm run perf:bundle` (in `frontend/`)

A production build with source maps into `dist/perf`, then
`frontend/scripts/bundle-breakdown.js`, which prints each emitted file's raw,
gzip and brotli size and attributes the minified bytes of every chunk to its
sources (npm package, or app directory), grouped as **editor**, **social**,
**shared** or **mixed** by the component lists at the top of the script. The
JSON lands at `dist/perf/bundle-breakdown.json`. The grouping is by
directory, so it says what a route split could move, not what each page
executes; the coverage figures from the page loads say that.
