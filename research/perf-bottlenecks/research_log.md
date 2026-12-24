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

## 2026-12-23 16:31 · E002 · Report #4: details hero takes the 480 px card on 1x screens (srcset) · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 22089 · best before 22737 · baseline 31752 · target ≤ 15900 · commit `b8b78d8a`

**Change:** `FittedImageDirective` (`img[appFittedImage]`) measures the img's box with ResizeObserver, sets `sizes` to its longer side, then `srcset` ("card.webp 480w, hero.webp 1200w") and `src`. The details hero uses it; on error the set is withdrawn and the stored thumbnail shows, as before.
**Why not plain `sizes`:** the report suggested `sizes="... 458px"`. The box crops with `object-fit: cover` and stretches to the height of the text column: at a 740 px viewport it is 348x453, taller than wide, and a long description makes it taller still. `sizes` can only state a width, so a fixed value would upscale the card on such pages. Measuring the longer side never upscales.
**Measured:** 3 cold runs, identical. Details 2,548 -> 1,899 KB (-649), LCP 416 -> 352 ms (local). Discover and editor unchanged. Metric 22,737 -> 22,089 KB.
**Which file is chosen (runs/E002, 3 blueprints x 7 screens):** card at DPR 1 on 1440x900, 1920x1080, 1024x768, 740x900, 390x844; hero at DPR 2 and 3.
**Visible change:** at DPR 2 and 3 screenshots of the hero box are byte-identical before and after. At DPR 1 they are not identical: the same render, resampled by the server (480 px) rather than by the browser from 1200 px. Mean absolute difference 4.4-5.7 of 255 per channel, max 57-78 on single pixels; side by side I cannot tell them apart (runs/E002/shots/before-* and after-*). This is the report's own direction, kept on that basis; flagged for Kevin's eye.
**Gate:** backend 1,784 / 2 known; lint ok; frontend 1,716 passing (7 new).
**Reading:** the saving is the hero minus its card for this blueprint (about 700 KB here; the report estimated at least 690 KB of 2,862 on production).
**Queue:** unchanged; E014 next.

## 2026-12-23 16:39 · E014 · Report #1, second part: more than one preview in flight · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 22090 · best before 22089 · baseline 31752 · target ≤ 15900 · commit `f9f4d4d5`

**Change:** `PreviewQueueService` takes its limit from the `PREVIEW_MAX_IN_FLIGHT` token, default 4 (was a fixed 1).
**Server behaviour first (tools/concurrent-previews.mjs, never-rendered previews asked for at once):** 4, 6 and 8 at once all came back rendered (slowest 1.5 s, 1.5 s, 2.1 s here); 12 at once gave 8 rendered and 4 answered with the stored thumbnail (the queue holds 8). So a limit of 4 lets two visitors hit pages of unrendered previews at the same instant with nobody getting a thumbnail; 8 would leave no room for a second visitor. On production 23 of 9,728 preview requests were renders (report, item 1).
**Measured (own measure):** Discover through the proxy with 100 ms added to every response, 3 cold runs each. "Previews in view" 1,477 / 1,453 / 1,445 ms at one in flight, 1,064 / 1,041 / 1,030 at four: median -412 ms. First preview unchanged (926 -> 934 ms): the gain is the five that used to wait their turn. Over a real 100-400 ms round trip to Helsinki the same five round trips are saved.
**Charter metric:** 22,090 KB against 22,089: unchanged (noise is 2 KB). Kept under the charter's rule for changes whose own measure improves.
**Behaviour (check-discover.mjs):** same counts as E001 before a scroll (12 requested at 1440x900, 57 on a 4000 px tall window, 3 on a phone); after a jump to the bottom all 9 cards in view were filled when the network went idle (with one in flight 4 of 9 were).
**Gate:** backend 1,784 / 2 known; lint ok; frontend 1,718 passing.
**Queue:** unchanged; E003 next.

## 2026-12-23 16:45 · E003 · Report #3: index for fork lists, no link at 0 forks, real robots.txt · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 22090 · best before 22090 · baseline 31752 · target ≤ 15900 · commit `3ffe3352`

**Change:** (1) partial index `{ 'forkedFrom.blueprintId': 1 }` (only forks have an entry) in the Blueprint schema and in migration `20261223000000_blueprint-forked-from-index.js`, same name and options so autoIndex and the migration agree; (2) the details page shows a fork count of 0 as a span with the same class, not a link to `/discover?forkedFrom=<id>`; (3) `frontend/src/robots.txt`, served from the site root: `Disallow: /discover?`.
**Measured (own measure, tools/query-probe.js: Mongo profiler around real API requests, corpus of 4,950 live blueprints):**
- `getblueprints?forkedFrom=<id>&sort=trending`, 10 parents with no forks: documents examined 4,950 -> 0 per request, keys 4,951 -> 0, Mongo 25.8 -> 0.1 ms, plan `IXSCAN {deletedAt, isPublished, createdAt}` -> `IXSCAN {forkedFrom.blueprintId}`.
- 10 parents with forks: 4,966 -> 25 documents (the forks and their owners), 11 -> 0.7 ms.
- Other sorts on a fork list (recent, popular, mostForked, mostViewed) use the new index too: 59 documents for the three most-forked parents.
- The plain trending list keeps its plan (345 documents, the 200-document page and its owners).
Production examined about 4,747 per request at p50 254 ms because its documents are not in Mongo's cache; here they are, so the ms are small before and after and the document counts are the comparable figure.
**Not changed:** `blueprintfacets?forkedFrom=` still scans the slim facet rows (4,950 rows, 3 ms here). Cheap by design since #351; left alone.
**Visible change:** "0 forks" looks the same (same class, colour and size) but no longer underlines on hover or navigates. `/robots.txt` was the app's HTML page and is now text.
**Charter metric:** 22,090 KB, unchanged. Kept on its own measure.
**Gate:** backend 1,784 / 2 known; lint ok; frontend 1,719 passing.
**To deploy:** `npm run migrate:up` after deploy creates the index (or mongoose's autoIndex does at boot); no derive-facets needed, the migration changes no documents.
**Queue:** E004 next. The report's "Fork lists: slow queries per hour, about 10" row can only be filled in from production after deploy.

## 2026-12-23 16:50 · E004 · Report #2: Discover list page of 24 instead of 100 (reads 48 documents, not 200) · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 22087 · best before 22090 · baseline 31752 · target ≤ 15900 · commit `66ff0393`

**Change:** `BROWSE_INCREMENT` 100 -> 24 in `deploy/env/app.env.example` (with a comment saying what it sizes) and in the root `docker-compose.yml`. No code. The campaign's server now runs at 24 too (`.env`), so every later measurement is at 24. **Production's own value is in `/srv/bpni/production/app.env` and is Kevin's to change**; until then this does nothing there.
**Readers of the variable:** Discover/profile lists (`blueprint-controller.ts` getBlueprints, handleGetBlueprint), the feed and follower lists (`user-controller.ts`), notifications (`notification-controller.ts`). All page: Discover and profile on scroll, the bell and the follower dialog on "load more" (`remaining > 0`). The 2x read stays: `remaining` is how many more there are up to a page, and `dialog-browse` draws that many placeholders.
**Measured (own measure, query-probe.js, same page positions before and after):**
- trending, pages 1-10: documents examined per request 793 -> 209, Mongo 3.1 -> 0.6 ms, HTTP median 24 -> 11 ms.
- popular, pages 1-5: 544 -> 149 documents, Mongo 33 -> 0.2 ms, HTTP 63 -> 10 ms.
- recent, pages 1-5: 348 -> 105 documents.
- category + trending: no better (1,192 -> 1,232 for power; rooms 874 -> 1,744, food 2,150 -> 310: page positions differ, the cost is the whole category either way). The plan fetches every document of the category and sorts by hotScore in memory. That is E015.
Documents here are in Mongo's cache, so local ms understate production, where the report has p50 122 ms, p95 288 ms.
**Charter metric:** 22,087 KB (-3 KB: a smaller list response). Discover LCP 652 -> 604 ms, 24 cards in the DOM instead of 100.
**Behaviour (check-discover.mjs):** 1440x900: 12 previews before a scroll, a slow scroll pages to 48 cards with all filled, a jump to the bottom pages to 72 with the 9 in view filled. 1440x4000: the first page does not fill the window and `fillViewport` loads the second (48 cards, 27 in view, all filled). Phone: 3 previews.
**Visible change:** none in what a visitor sees while scrolling; the scrollbar thumb starts larger, and the notification bell shows 24 before "load more" rather than 100.
**Gate:** backend 1,784 / 2 known; lint ok; frontend 1,719.
**Queue:** added E015 (filtered-trending indexes) ahead of E005.

## 2026-12-23 16:55 · E015 · Report #2, second part: indexes for filtered trending (category, DLC, rooms + hotScore) · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 22087 · best before 22087 · baseline 31752 · target ≤ 15900 · commit `8a6be6bb`

**Change:** two schema indexes and migration `20261223010000_blueprint-category-sort-indexes.js`: `{deletedAt, isPublished, category, hotScore:-1, createdAt:-1}` and `{deletedAt, isPublished, category, ratingAverage:-1, ratingCount:-1, createdAt:-1}`. The "metrics-gated TODO" comment in the model is replaced by what the metrics showed.
**Measured (own measure, query-probe.js, page size 24, runs/E015/before.txt and after.txt):**
- category + trending, page 1: power 1,232 -> 101 documents examined, rooms 1,743 -> 98, ranching 1,000 -> 100, food 312 -> 99. Pages 2-4 of power: 1,232 -> 149. About 100 rather than 48 because `isPublished` is `$in [true, null]`: the plan merges two index ranges and reads a page from each, plus the owners.
- category + popular, page 1: 291 -> 103.
- related shelf (5 details pages): 156 -> 75 documents per request; the category pool now reads from the rating index.
- Unchanged, as intended: category + mostForked / mostViewed / mostDownloaded (253-273: they walk their sort index and filter), dlc + trending (239-350), rooms + trending (206-483), base-game-only (136). None fetches a whole filter's worth; on this corpus an index each would save a factor of 2-5 on already small reads, so none was added. Production's one 2,354 ms DLC query is not explained by these plans and wants a look at the log line itself.
**Caveat:** this corpus's categories are large and its documents are in cache. The planner chooses by trial, so production may have been on a different plan for the related shelf than this corpus was (the report says its pool sorted 886 documents). The new indexes give both queries an exact order either way.
**Charter metric:** 22,087 KB, unchanged. Kept on its own measure.
**Gate:** backend 1,784 / 2 known; lint ok; frontend 1,719. The app boots with autoIndex against the migrated database without an options conflict.
**To deploy:** `npm run migrate:up` after deploy; no documents change.
**Queue:** E005 (canvas art) next: the largest number left, 14.8 MB of the 22.1.

## 2026-12-23 17:11 · E005 · Report #6: editor canvas art at 128 px per cell, lossless WebP · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 15415 · best before 22087 · baseline 31752 · target ≤ 15900 · commit `90afbd50`

**Change:** `app/api/batch/canvas-art.ts` writes `frontend/src/assets/ui_canvas/<name>.webp` for every `ui_image/*.png`: scaled so the file's densest use is 128 px per cell, lossless WebP. The scale comes from the database (a building's `uiImageRect` or footprint, a terrain feature's `uiImageRect`); a file nothing sizes keeps its pixels. `canvasArtUrl` (lib) maps `assets/ui_image/X.png` to `assets/ui_canvas/X.webp` and `DrawPixi` applies it, so only the browser's canvas changes source. Wired into `import:2024`, `npm run icons:canvas`, the asset-version table (so the files are served immutable), tests, CLAUDE.md and convert-export-2024.md.
**Facts checked first:** every sized ui_image file is exactly 200 px per cell (386 of 386 sampled). `zoomLevels` tops out at 128; PIXI is created with no `resolution`, so device pixel ratio is ignored. Sprites are sized in world units, never from texture pixels, so a smaller texture moves nothing. Connection sprites are already 100-128 px per cell and were left alone.
**Whole set:** 1,390 files, 87.6 -> 37.5 MB (-57%; the report measured -56%). 554 scaled, 836 re-encoded only. Generation takes 37 s.
**Measured:** 3 cold runs, identical. Editor-large 17,748 -> 11,076 KB (-6,672). Art on that load: 14,827 KB before; now 5,834 KB of renditions (145 files) + 3,256 KB of connection sprites and parts (243 files). Discover, details and the empty editor unchanged. Metric 22,087 -> **15,415 KB: under the 15,900 target.** First blueprint frame 1,446 -> 1,460 ms, art complete 2,127 -> 2,005 ms (local, no network; within run-to-run variation of these timings, which I have not characterised).
**Visible change:** screenshots of the editor canvas at fit, middle and maximum zoom on two blueprints, before and after (runs/E005/shots; the tool is deterministic: two "before" runs were byte-identical). Not pixel-identical: the art is resampled once by the import instead of by the GPU. Mean absolute difference 0.30-1.00 of 255 per channel; 0.2-4.0% of channel values differ by more than 8. Side by side at 2x magnification (pair-*.png) I cannot see a difference at any of the three zooms. Kept on that basis; flagged for Kevin's eye, most of all at maximum zoom.
**Server preview:** no server code or file it reads changed (`flatIconUrl` and `ui_image/` are untouched), so its output cannot have changed.
**Cost:** 41 MB more in the repository and in the deploy image (the `ui_thumb` precedent: committed, so the frontend build needs no image library). Each import that redraws icons adds their renditions to history.
**Gate:** backend 1,796 passing (12 new) / 2 known; lint ok; frontend 1,719.
**Also in this commit:** `measure-pages.mjs` now counts `ui_canvas/` and `skin_image/` as canvas art in its by-type table (labels only; totals unchanged). The E005 run file still shows the renditions under "other images".
**Next:** the target is met on one measurement; the queue still holds report items 5, 13, 9, 10, 8, 7, 12, so the campaign goes on through them, and confirms the target from a clean checkout at the end.
**Queue:** added E016 (connection sprites as lossless WebP, pixel-identical: 3,256 KB of the large blueprint's remaining art) after E006. E010 (create only the visible sprite) would cut the same bytes a different way: 16 masks are fetched per connectable type whether drawn or not.

## 2026-12-23 17:12 · Target met; the campaign continues through the report

Target met at E005 (15,415 KB against 15,900) and the campaign continues. The goal is the report worked through, not the number: the brief makes each bottleneck an experiment and Kevin says 'pause' when he wants it to stop. The target was my choice (half the baseline) and is a milestone. The campaign ends when each of the report's items has been run or dropped with a reason, or on 'pause'; the target gets its clean-checkout confirmation then.

## 2026-12-23 17:39 · E006 · Report #5: editor names in the hashed database zip; start the blueprint request at once · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 14947 · best before 15415 · baseline 31752 · target ≤ 15900 · commit `c1e2e036`

**Change:** `frontend/scripts/editor-strings.js` lists the nine families of string keys the editor reads (2,224 of 20,678 keys). `build-database-zip.js` adds them to the zip as `strings.json` and names the zip after both entries. `GameStringService` no longer fetches anything: `fetchDatabase` hands it the entry (`load`). The route's blueprint is requested in `ngOnInit` (`BlueprintService.requestBlueprintEarly`) and opened once the database is in; skipped when the tab holds unsaved edits to that blueprint, discarded when the start is decided. The import writes the strings before the zip, and `--strings-only` rebuilds the zip too.
**Measured:** 3 cold runs, identical bytes. Editor-large 11,076 -> 10,607 KB (-469); empty editor 2,868 -> 2,399 KB. `strings.json` 525 KB gone, zip 83 -> 139 KB. Metric 15,415 -> **14,947 KB**. Blueprint requested 864 -> 224 ms (median; 217-239), blueprint in 893 -> 248 ms. Long tasks on the large load 6,208 -> 4,743 ms.
**Not improved:** first blueprint frame 1,460 (1,429-1,470) -> 1,494 ms (1,491-1,550); art complete 2,005 -> 2,142 ms. Locally the network costs nothing, so the early request buys nothing here; on the live site the report has the blueprint requested at 1.9-2.1 s, most of it the 525 KB download this removes.
**Why the frame did not move (tools/profile-editor.mjs, runs/E006/timeline-after.txt):** zip in at 240 ms, blueprint in at 262 ms, and then nothing opens the blueprint until about 980 ms. There is no long task between 500 and 980 ms: the main thread is mostly idle. JSZip inflates in 16 KB chunks and yields to the event loop after each; the two entries are 1.19 MB, about 73 yields. Adding the strings entry (283 KB) added chunks, which is the small regression. The 500-700 ms between "zip in" and "database ready" was there before this change (E005: zip in 238, blueprint requested 864).
**Visible change:** none. Canvas screenshots byte-identical to E005's at all three zooms on both blueprints. The editor logs the same 25 missing-name fallbacks (modded buildings) as the full map gives for this database.
**Constraints:** gate ok (backend 1,801 / 2 known; lint ok; frontend 1,731). New tests: every `"STRINGS."` literal in the frontend is covered by a family, no family is dead, the zip name follows both entries, the early request (reuse, one use, other id, discard, 404 reported once).
**Left in place:** `assets/strings/strings.json` still ships in the build (2.6 MB on disk, fetched by nothing). It is the committed source of the zip entry.
**Queue:** added E017 at the front: inflate the database zip in one go instead of through JSZip's chunked reader. Expected first blueprint frame about 500 ms earlier, which is what report item 5 is after.

## 2026-12-23 17:46 · E017 · Report #5, second part: inflate the database zip in one go, not through JSZip chunks · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 14949 · best before 14947 · baseline 31752 · target ≤ 15900 · commit `33cf8f6a`

**Change:** `common/zip-text.ts` reads the zip's central directory itself and inflates each entry with `DecompressionStream("deflate-raw")`; `fetchDatabase` uses it for `database.json` and `strings.json`. JSZip (already in the bundle for the repack tools) is the fallback when the browser has no `DecompressionStream` (Safari before 16.4, Firefox before 113) or the native read fails for any reason.
**Measured (3 cold runs, median and range):** first blueprint frame 1,494 (1,491-1,550) -> **1,149 ms (1,115-1,194)**; art complete 2,142 -> 1,680 ms. Against E005, before either part of report item 5: 1,460 -> 1,149 ms. Timeline (runs/E017/timeline-after.txt): first canvas art asked for at 1,234 ms, was 1,567; build menu thumbnails at 430 ms as before.
**Bytes:** 14,949 KB (14,947 before; the 2 KB is the reader's code, inside the noise). No KB gain was expected: kept on the report's own measure.
**Reading:** the hypothesis held, at about 345 ms instead of the 500 I guessed: part of the old wait overlapped with work that still has to happen. What is left before the frame is CPU: a 350 ms task at start (framework and bundle), about 140 ms loading the database, and one 500 ms task that imports the blueprint and builds its sprites (8,335 items).
**Long tasks** on the large load read 6,418 ms here against 4,743 in E006. The window is a fixed length and the canvas redraws every frame at about 65 ms each once the blueprint is up (report item 7), so a blueprint that appears 345 ms sooner collects about five more of those. It is not a cost of this change.
**Visible change:** none; canvas screenshots byte-identical to E005/E006.
**Constraints:** gate ok (backend 1,801 / 2 known; lint ok; frontend 1,739). Specs: deflated and stored entries, a zip comment, a missing entry, a non-zip, the JSZip fallback with `DecompressionStream` removed.
**Next:** E016 (connection sprites as WebP).

## 2026-12-23 17:55 · E016 · Connection sprites and icon parts as lossless WebP for the editor · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 14103 · best before 14949 · baseline 31752 · target ≤ 15900 · commit `551788e5`

**Change:** `canvas-art.ts` also writes `frontend/src/assets/connection_canvas/<id>/<mask>.webp` for each of the 496 connection sprites, unscaled and lossless; `canvasArtUrl` maps `connection_sprites/<id>/<mask>.png` to it, so the editor's canvas loads the copies and the server preview keeps the PNGs. In the asset-version table, the import, `icons:canvas`, tests and docs.
**Checked first:** the whole set converts 6,973 -> 4,769 KB (-31.6%); 12 sampled files had no visible pixel changed.
**Measured:** 3 cold runs, identical bytes. Editor-large 10,607 -> 9,762 KB (-845; I expected about -900). Canvas art on that load is now 7,308 KB in 334 files. Metric 14,949 -> **14,103 KB**. First blueprint frame 1,178 ms (1,124-1,213), E017 had 1,149 (1,115-1,194): the ranges overlap, no change.
**Visible change:** none: canvas screenshots byte-identical to E005 at all three zooms on both blueprints.
**Dropped from the plan:** `icon_parts/` is 32 KB in all; nothing to gain.
**Cost:** 5.8 MB more in the repository and the image.
**Constraints:** gate ok (backend 1,803 / 2 known; lint ok; frontend 1,739).
**Reading:** of the large load's 9,762 KB, 7,308 is still canvas art. About 2,400 KB of that is connection sprites, 16 masks a type whether drawn or not: E010 is now the largest item left for bytes. The empty editor's 915 KB of "other images" in 50 files is E007's subject.
**Queue:** moved E010 ahead of E008/E009 (it is worth more bytes than both).

## 2026-12-23 18:08 · E007 · Report #13: category icons at display size · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 13831 · best before 14103 · baseline 31752 · target ≤ 15900 · commit `2ca285ae`

**Change:** `icon-thumbnails.ts` writes `frontend/src/assets/category_thumb/<categoryIcon>.webp` (longest side 128 px, the same renderer as `ui_thumb`) for the build menu's 16 tab icons, named from the database. `BuildMenuCategory.categoryThumbUrl` is what the tabs bind; `DrawHelpers.getOverlayUrl` (only the export dialog's overlay list uses it, 20 px high) returns the same thumbnails. In the import, `icons:thumbs`, the asset-version table, tests, CLAUDE.md.
**Measured:** 3 cold runs, identical bytes. Editor-large 9,762 -> 9,490 KB, empty editor 2,400 -> 2,127 KB (-272 each; the report's estimate was about -300). The 16 thumbnails are 66 KB against 345 KB. Metric 14,103 -> **13,831 KB**.
**First attempt** (tabs only) saved 133 KB and added 6 requests: the export dialog's overlay list fetched six of the same PNGs at start-up through a second helper. Both now use the thumbnails.
**Visible change:** full-window screenshots of the empty editor at pixel ratio 1 and 2, before and after (runs/E007/shots; the tool is deterministic). Pixels differ only inside the tab column (x 24-53, y 124-844 at ratio 1): 0.4% of values, mean difference 7 of 255 where they differ. At 5x magnification (pair-tabs-dpr1.png) the icons read the same; the new ones are slightly smoother, because the browser was shrinking 272 px to 33 in one step. Lossy WebP at quality 85, as the building thumbnails beside them already are. Kept; one for Kevin's eye.
**Constraints:** gate ok (backend 1,808 / 2 known; lint ok; frontend 1,739).
**Found on the way:** the empty editor still loads 643 KB of "other images" in 50 files. About 400 KB of it is the 25 note-marker textures (256 px PNGs), which `DrawNotesOverlay` requests when the canvas starts, notes or no notes. Queued as E018. The rest: `icon-select.png` 43 KB shown at 30 px, `gravitas_display1_manual.png` 32 KB (About dialog, fetched at start), `icon-scissors.png` 16 KB, `logo.png` 13 KB shown at 32 px. Hand-kept site art; left alone, listed for the report.
**Also:** `measure-pages.mjs` counts `category_thumb/` and `skin_thumb/` as thumbnails in its by-type table (labels only).

## 2026-12-23 18:17 · E018 · Report #13, second part: load a note marker texture when a note first uses it · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 13426 · best before 13831 · baseline 31752 · target ≤ 15900 · commit `040f2ec4`

**Change:** `draw-notes-overlay.ts` keeps its per-renderer texture cache but fills it one marker at a time, the first time a note draws as that marker. Nothing else changed.
**Measured:** 3 cold runs, identical bytes. Editor-large 9,490 -> 9,085 KB (453 -> 429 requests); empty editor 2,127 -> 1,709 KB (113 -> 88 requests). Metric 13,831 -> **13,426 KB**. Neither measured blueprint has notes, so this is the full saving; a blueprint with notes fetches the markers it shows (13-33 KB each).
**Visible change:** none on a blueprint with notes. The corpus had none, so `tools/add-notes.js` gave the local copy of the medium blueprint eight (five text notes with different symbols and tints, three element notes). Canvas screenshots of it at three zooms are byte-identical before and after (runs/E018/shots; before taken twice, identical). The markers arrive with the rest of the blueprint's art, as every building's texture already does.
**Export paths:** the image export and the thumbnail snapshot build their own overlay on the same renderer, so they share the cache: a marker the live canvas has drawn is loaded when they draw (spec'd). The one case that differs from before is an export started in the first moments after a blueprint with notes opens, before its markers have loaded; building art has the same window today.
**Constraints:** gate ok (backend 1,808 / 2 known; lint ok; frontend 1,742).
**Corpus note:** the local medium blueprint (6a58...43df) now carries those eight notes. It is not one of the three measured cases.
**Reading:** the empty editor is down to 1,709 KB: JS 749, canvas-free images about 240 (50 -> 25 files), thumbnails 232, third-party 199, zip 139, fonts 108, CSS 54. Next for bytes on the large load is E010 (connection sprites, about 2,400 KB of 9,085); next for every page is E008/E009/E012 (JS, third-party, CSS).

## 2026-12-23 19:17 · E010 · Report #8: create only the visible sprite of a connectable (probe first) · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 12742 · best before 13426 · baseline 31752 · target ≤ 15900 · commit `90631fbe`

**Change:** a connection draw part (16 per wire, pipe or tile, one shown) gets its PIXI sprite the first time it is shown instead of with the item's container (`DrawPart.prepareSprite`, `BlueprintItem.drawPixi`). When the shown part changes, the part shown before stays on screen until the new part's image has loaded (`standInUntilLoaded`), so a wire does not blink when a neighbour is built. Lib code shared with the server preview worker. The probe in `scripts/perf/measure-pages.mjs` now counts visible sprites only (the old count had 102,863 on the large blueprint, 15 of every 16 connection sprites hidden).
**Measured:** first_visit_kb 12,742 (3 cold runs, spread 1 KB): discover 2,440, details 1,901, editor-large 8,401 (was 9,085), empty editor 1,709 (unchanged). editor-large requests 429 -> 356; art 6,624 KB in 261 requests. Report's own measure, same probe before and after (runs/E010/pages-1 vs pages-3): first blueprint frame 1,135 -> 850 ms cold, art complete 1,680 -> 1,337 ms cold (1,568 -> 1,190 warm); visible sprites 9,042 both times; fps after settling 15.5 -> 16.5, inside its run-to-run range.
**Constraints:** server previews byte-identical: card, hero and og of the three case blueprints rendered afresh before and after, SHA-256 equal (tools/preview-hashes.js; two fresh renders of the same build are also equal, so the comparison means something). Editor canvas screenshots at fit/mid/max: the notes blueprint identical to E018's; the large and small ones differ from the E005 set only inside the tab column (x 24-53), which is E007's accepted icon change, nothing on the canvas. Gate: backend 1,817 passing, the 2 known host-only vector-config failures; lint ok; frontend 1,742 passing.
**Not exercised:** building a wire beside another in a live browser. The switch of shown part, the stand-in and its release are covered by `__tests__/lib/connection-sprites.test.ts` with fake textures only.
**Reading:** less than the hypothesis (about 2,400 KB of connection art): most of a large blueprint's wires between them use most of the 16 shapes of the kinds it contains, so the saving is the shapes and kinds that never occur, 73 requests and 684 KB. The time gain is larger than the bytes suggest because 94,000 sprites are no longer created and uploaded.
**Next:** E008 (PIXI only in the editor).

## 2026-12-23 19:27 · E008 · Report #9: load PIXI only in the editor · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 12512 · best before 12742 · baseline 31752 · target ≤ 15900 · commit `8f53855c`

**Change:** PIXI is no longer a script in index.html. `angular.json` builds it as a script that is not injected (`pixi-legacy.<hash>.js`, the same minified file as before), `drawing/pixi-loader.ts` adds the script tag, `pixiReadyGuard` holds the five editor routes until the global exists, and `main.ts` starts the download before Angular boots when the page starts on an editor address. Angular does not hash a non-injected script's name, so the hash is in the bundle name and `frontend/scripts/build-pixi-script.js` checks `angular.json` and `generated/pixi-script.ts` against the installed file before build, start and test (`--write` after an upgrade). The server's existing hashed-bundle rule serves it immutable for a year (checked with curl, and a case added to the cache-control test).
**Measured:** first_visit_kb 12,512 (3 cold runs, spread 0): discover 2,440 -> 2,326, details 1,901 -> 1,786, editor-large 8,401 and empty editor 1,709 unchanged. JavaScript on the two social pages 749 KB in 4 files -> 634 KB in 3. Editor, cold: first blueprint frame 850 -> 856 ms, art complete 1,337 -> 1,349 ms, both inside the run-to-run range. Social page paint times moved inside their range too (discover FCP 304 -> 324 cold, 312 -> 304 warm): locally the saving is bytes and the parse of a 430 KB script, not a visible timing.
**Constraints:** editor canvas screenshots (three blueprints, fit/mid/max) byte-identical to E010's. In-app navigation from a blueprint's page into the editor (tools/spa-nav.mjs): no PIXI on the details page, one PIXI request on the way in, no page load, no page errors, the blueprint drawn. Gate: backend 1,817 passing with the 2 known host-only failures; lint ok; frontend 1,748 passing (6 new).
**Reading:** as the hypothesis said (234 KB expected, 230 measured). The cost is on the editor: on a real connection PIXI now starts downloading when main.js has been parsed, not alongside it. The local server hides that; if it shows in production, the fix is a preload header for editor addresses from the server's html route.
**Not done:** the report's second half of item 9, a lazy editor route, needs the builder move and standalone components (L) and stays unqueued.
**Next:** E009 (Google Analytics after the page).

## 2026-12-23 19:38 · E009 · Report #10: load Google Analytics after the page · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 12513 · best before 12512 · baseline 31752 · target ≤ 15900 · commit `de0eb0d7`

**Change:** `NgxGoogleAnalyticsModule.forRoot` replaced by `provideDeferredGoogleAnalytics` (`frontend/src/app/analytics/deferred-google-analytics.ts`): the same `js` and `config` commands are queued at bootstrap, and the gtag.js script tag is added 2 s after the window's load event, at the next idle moment (2 s cap on waiting for one). The router module and `GoogleAnalyticsService` are untouched; their `gtag()` calls wait in `dataLayer` until the script arrives.
**Measured:** first_visit_kb 12,513 (3 cold runs; the local build has no tracking code, so the metric never included gtag.js, and 1 KB is noise). The report's own measure, on a build with a stand-in tracking code and the gtag.js request answered by a stub so nothing reached Google (tools/ga-check.mjs, runs/E009/ga-before.txt and ga-after.txt): gtag.js requested at 229 / 225 / 201 ms on discover / details / editor before (154, 142 and 385 ms before the load event), and at 2,377 / 2,325 / 4,709 ms after (2.0, 2.0 and 4.1 s after load; the editor's frame loop leaves no idle moment, so it waits out the cap).
**Still recorded:** the queue waiting for the script is `js, config` on both builds, plus the editor's `blueprint_render_complete` event when that fires first; an in-app route change after the script is in pushes the same page-view `config` as before. Not checked against Google's collect endpoint: that needs the real property, in production.
**Why 2 s after load and not load + idle alone:** first tried exactly what the queue item said. The load event fires at about 380 ms locally, before the first API response, and the browser reported idle 8 ms later, so the script still raced the page's data and previews.
**Cost, for Kevin to weigh:** a visit that ends within about 2 s of load (4 s in the editor) is no longer counted, so bounce counts will dip slightly from the deploy on.
**Constraints:** nothing on the page changes. Gate: backend 1,817 passing with the 2 known host-only failures; lint ok; frontend 1,753 passing (5 new).
**Next:** E011 (draw only on change).

## 2026-12-23 19:40 · E011 · Report #7: draw the editor only when something changed · info

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 12513 · best before 12513 · baseline 31752 · target ≤ 15900 · commit `efdf0883`

**What ran:** a diagnostic, no product change. tools/idle-frames.mjs wraps PIXI's ticker and renderer, lets the editor settle for 6 s, then samples 5 s with no input (runs/E011/idle-before.txt, build of de0eb0d7).
**Measured (idle, per frame):**
- empty editor: 46.6 frames/s; 0.2 ms of script; main thread 1% busy; no long tasks.
- small blueprint (1,440 items): 29.4 frames/s; 2.3 ms of script (PIXI render 1.7, the app's walk 0.7); 7% busy; no long tasks.
- large blueprint (7,073 items): 18.8 frames/s; 10.5 ms of script (PIXI render 6.6, the app's walk of every item 4.5); script accounts for 20% of the time, yet long tasks cover the whole 5 s (84 tasks, 5,009 ms).
- The browser's WebGL is SwiftShader (software) in all three.
**Reading:** the report's question for this item ("how bad is this on a real GPU; the test browser may use software WebGL") is answered for the test browser: yes, software. On the large blueprint four fifths of each frame is the rasteriser, on the main thread, and that is what makes the 4.6 / 13.5 / 16 frames/s figures and the long-task totals. They say little about a visitor's machine. What does carry over is the script: 10.5 ms a frame on this (fast) CPU for 7,000 buildings whether or not anything changed, which at 60 frames/s is about 0.6 s of main thread every second while the tab is visible. That is a real cost (battery, fan, input latency on slow machines) but it is not a frame-rate failure.
**Why no change was made:** a frame reads the camera, the blueprint, six tools, the selection of notes, terrain and digs, room detection results, the rocket interior, texture arrival and three running animations (selection pulse, zoom easing, the build candidate). Drawing only on change means a dirty flag at every one of those; one missed and the canvas shows a stale frame, which breaks "nothing changes visibly", and no test here would catch it. The report gates this work on a five-second idle trace on a real machine, which this host cannot take.
**Proposal for when that trace exists:** not dirty flags first, but an idle throttle: keep 60 frames/s while there is input, a texture or blueprint load, a selection, a build candidate or zoom easing, and drop the ticker to about 5 frames/s after 1.5 s without any of them. A missed source then shows up to 200 ms late instead of never, and the idle cost falls by about 90%. idle-frames.mjs is the before/after measure.
**Queue:** nothing added. E012 (unused CSS) next.

## 2026-12-23 19:40 · Correction to the E009 entry

The E009 entry says the local build has no tracking code and that the metric never included gtag.js. Both are wrong. The frontend build picks up the site's tracking code, the measurement loads gtag.js from Google on every case (204 KB, class thirdparty, in runs/*/pages-*.json since E000), and those bytes have been inside first_visit_kb from the baseline on. E009 did not change them: the script still arrives, 2 s after load, before the measurement's quiet period ends, so 12,513 KB is the same total with the same gtag.js in it. The before/after timing figures in that entry stand; they came from the separate stand-in build. Consequence for the remaining byte budget: about 612 KB of the 12,513 (204 KB on each of the three cases) is Google's script, which the report's decision keeps.

## 2026-12-23 19:53 · E012 · Report #12: ship only the CSS that is used · keep

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 12380 · best before 12513 · baseline 31752 · target ≤ 15900 · commit `31c5a1cb`

**Change:** `frontend/scripts/build-used-css.js` (run by `prebuild`) writes filtered copies of primeflex.css and Font Awesome's all.min.css to the gitignored `src/generated-css/`, and the production configuration in `angular.json` takes those; `ng serve` and the admin app keep the whole files. A rule stays when every class in its selector appears as a word anywhere in `src/` or in PrimeNG's compiled templates; selectors with no class, @font-face and @keyframes always stay; order is unchanged. Kept: 35 of PrimeFlex's 5,826 selectors, 9 of Font Awesome's 1,529 (the app uses `w-full`, `grid` and little else, and three brand icons). primeicons.css (2 KB compressed) is left whole. The icons were not inlined as the queue item suggested: filtering the stylesheet keeps the same font glyphs, so nothing is redrawn.
**Measured:** first_visit_kb 12,380 (3 cold runs, spread 0): discover 2,326 -> 2,281, details 1,786 -> 1,742, editor-large 8,401 -> 8,357, empty editor 1,709 -> 1,665; 44 KB a page. styles.css 433,196 -> 42,286 bytes decoded. The report's own measure was decoded render-blocking CSS: 423 KB there, 42 KB now. FCP did not move outside its run-to-run range locally (discover cold 324 -> 332 ms, details cold 300 -> 284 ms).
**Constraints:** 26 screenshots before and after (tools/shoot-site.mjs: eleven pages at 1440 and 390 px wide, full page, plus the user menu open, where the brand icons show): 25 byte-identical, and the 26th differs only in the blueprint's view count (12 -> 13 views, an 8 x 9 px spot; crop in runs/E012/crop-pair.png). Two before sets taken first were identical to each other. Gate: backend 1,817 passing with the 2 known host-only failures; lint ok; frontend 1,753 passing; the script's `--self-test` runs in `pretest`.
**What the screenshots do not cover:** signed-in pages and dialogs. The name rule covers those statically: a class written anywhere in the sources is kept. A class name assembled at run time would be dropped; a search found none, and `ALWAYS_KEEP` in the script is where one would go.
**Could not do:** declare postcss as a dependency of its own. `npm install` failed here resolving nanoid from the registry, so the script uses the copy Angular's build tooling installs (8.5.12 in the lockfile), and says so in its header.
**Next:** E013 (Sentry sample rate), a proposal only.

## 2026-12-23 19:53 · E013 · Report #13: Sentry trace sampling below 1.0 · info

**Result:** first_visit_kb (cold first-visit KB transferred, summed over the Discover, details and large-blueprint editor pages: the three page rows of the report's results table) = 12380 · best before 12380 · baseline 31752 · target ≤ 15900 · commit `bfddd7e4`

**What ran:** nothing was changed or measured. `frontend/src/main.ts` still sets `tracesSampleRate: 1.0`.
**Why:** the rate decides what Kevin sees in Sentry, and the report lists Sentry's page-load data among the real-visitor sources nobody has read yet. Lowering it first would thin the one production data set that could check this campaign's local numbers. It has no effect on first_visit_kb (the ingest host is unreachable in the measurement) and nothing on the page depends on it.
**Proposal:** read the page-load data that 1.0 has collected, then set 0.1 to 0.2. The cost being saved is one envelope POST a page view, sent after load.
**Queue:** empty. Every item of the report has been run or left with its reason: 1-6, 8, 9 (first half), 10 and 12 changed; 7 measured and left for a real-GPU trace; 13 a proposal; 11 (Cloudflare edge cache) and the lazy editor route never queued.

## 2026-12-23 20:00 · Finished: achieved

Confirmed from a clean checkout of the branch head (1ffbb75b: git worktree, npm ci in both packages, production build, same measurement): first_visit_kb 12,380 over 3 cold runs with no spread (discover 2,281, details 1,742, editor-large 8,357), against the 15,900 target and the 31,752 baseline. In the same checkout the server previews of the three case blueprints hash the same as before E010 and the nine editor canvas screenshots are byte-identical to E008's. The gate last ran on bbe81af4's tree (same product files): backend 1,817 passing with the 2 known host-only vector-config failures, lint ok, frontend 1,753 passing. Every item of the report has been run or left with its reason (E013 entry). What is left is not reachable from here: a real-GPU idle trace for item 7, the Cloudflare rule for item 11, the Sentry rate for item 13, and the deploy-time steps in agent/TODO.md. Raw output of this run: runs/CONFIRM/.
