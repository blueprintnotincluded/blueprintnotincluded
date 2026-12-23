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

## 2026-12-23 16:23 · E001 · Report #1: request a Discover preview only when its card nears the viewport · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 22737 · best before 31752 · baseline 31752 · target ≤ 15900 · commit `e797887e`

**Change:** `PreviewViewportService` (two shared IntersectionObservers: one with a one-viewport margin above and below, one with none) tells `QueuedPreviewDirective` when its img is near and when it is on screen. The directive enqueues only when near, marks its ticket urgent while on screen, and cancels a still-waiting ticket when the img leaves the margin. `PreviewQueueService` starts urgent waiting tasks first, in queue order. Still one request in flight, still no `loading="lazy"`, error fallback unchanged. Without IntersectionObserver (jsdom) everything reads as on screen, which is the old behaviour.
**Measured:** 3 cold runs per case, identical. Discover 11,319 -> 2,441 KB, 119 -> 31 requests, 100 -> 12 previews; LCP 720 -> 652 ms, load 530 -> 391 ms (local, no network). Details 2,685 -> 2,548 KB (related cards below the fold are no longer fetched). Editor unchanged (17,748). Metric 31,752 -> 22,737 KB.
**Behaviour, real browser (tools/check-discover.mjs):** 1440x900 asks for 12 previews before any scroll, all 6 in view filled; a slow scroll through fills every card passed (51 of 51 requested); a jump to the bottom requested 11 more and the 9 cards in view filled without the ~40 skipped ones being asked for; a 1440x4000 window asks for 57 and fills all 27 in view; 390x844 asks for 3.
**Gate:** backend 1,784 passing / the 2 known host-only failures; frontend lint ok; frontend 1,709 passing (13 new).
**Reading:** the report estimated about 12 previews and -6 MB on production's 68 KB previews; here the same 12 at 101 KB each give -8.9 MB. On production expect about 7,988 -> 2,000 KB.
**Margin choice:** one viewport each way. Smaller would show empty cards on an ordinary scroll while only one request is in flight; larger gives bytes back.
**Next:** concurrency above 1 is a separate idea (report item 1's constraint paragraph): queued as E014. Page 2's previews here were unrendered and took ~0.5 s each one at a time, which is what a visitor to a rarely-seen page gets.
**Queue:** added E014 (several previews in flight) after E002. The tsc build emits research/ tools into build/research (root tsconfig excludes only frontend and build); harmless locally, noted for the end report.
