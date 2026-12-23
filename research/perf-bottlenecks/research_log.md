# Research log: perf-bottlenecks

**Goal:** Work through specs/performance-bottlenecks-2026-12-23.md: each bottleneck in the report becomes an experiment, ordered by what the report's numbers say is worth the most. Tests keep passing and nothing changes visibly on the pages.

## 2026-12-23 16:14 · Campaign started

## 2026-12-23 16:15 · E000 · Baseline · baseline

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 31752 · target ≤ 15900 · commit `2e9a899b`

**Setup:** production build of e39def2d (+ the --cdp harness commit) served on 127.0.0.1:3710 with BROWSE_INCREMENT=100 (production's value), behind tools/gzip-proxy.mjs on 3711 (the app leaves compression to Cloudflare). Database `bni_perfloop_dev` on the tmpfs Mongo at 27918, filled by tools/seed-corpus.ts: 5,050 blueprints (4,750 published, 147 forks, avg 56 KB), the three measured blueprints with their production ids, the rest crops of them. Browser: Playwright's chrome-headless-shell, 1440x900, Analytics and Sentry ingest hosts unreachable.
**Measured:** three invocations of tools/measure.sh, 3 cold runs per case each: 31,752 / 31,752 / 31,752 KB. Per case: discover 11,319 (119 requests, 100 previews = 10,134 KB), details 2,685 (previews 1,442 KB in 7), editor-large 17,747 (canvas art 14,827 KB in 334 files, strings.json 525, JS 746, third-party 199), editor-empty 2,866. Individual loads differ by at most 1 KB.
**Against the report:** Dec 8 production was 7,988 / 2,862 / 17,514 = 28,364 KB. Editor and details agree within 6%; Discover is heavier here because the corpus's previews average 101 KB against production's 68 KB. Local timings (LCP 720 ms on discover, first blueprint frame 1,563 ms) have no network in them and compare only with other local runs.
**Target:** 15,900 KB, half the baseline. The report gives no target; its estimates for items 1, 4, 5 and 6 add up to about -15.3 MB of 28.4 MB (-54%).
**Gate on the untouched tree:** backend 1,784 passing, 2 failing (both `deploy/bin scripts > vector config`, which need an image this host cannot pull); frontend 1,696 passing in 110 files.
**Next:** E001, Discover previews.
