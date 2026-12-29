# Agent TODO - Blueprint Not Included

## Current Status

- **Phase**: building-settings editing shipped (PR #212). Multilingual search + content
  locale fully shipped AND activated in prod (2026-08-27) — status doc `spec/language-plan.md`
- **Date**: 2026-08-28
- **Stack**: Node 24.22.2 · TypeScript 5.9.3 strict · Mongoose 8.24 · Express 5.2 · Canvas 3.2.3 · Angular 20 · PrimeNG 20
- **Tests**: 1319 backend (Mocha + Chai, ~18 s) · 1455 frontend (Vitest, none skipped) — all green
- **Enforcement**: zero-warning flags enabled backend, lib, and frontend (`strict` + `strictTemplates`); CI improvements all complete (mongo:8.0.23 + mongosh health check)

## Overlapping buildings (2026-12-24) - duplicates repaired on read, the rest open

A report said some blueprints hold "doubles" (two pipes on one cell). Shipped:
`findOverlaps` in lib (cells and ports; bridges on ports alone, as the Build tool judges
them), `npm run report-overlaps` (read-only), a footprint fix for rotated buildings on row
or column 0, every import dropping exact duplicates as it reads, and the server dropping
them from saves and forks and no longer offering an uploaded file that holds them.
`lib/src/blueprint/CLAUDE.md`, "Overlapping buildings".

- **Production, 2026-12-24**: 951 of 5,356 blueprints with an overlap; 3,931 exact
  duplicates in 791 of them (now dropped on read), 796 buildings on another building's cell
  or port in 176, 72 stacked element cells in 60. Likely cause of the duplicates: the Build
  tool trusted a stale hover verdict until 2026-10-03.
- **Stored documents still hold their duplicates** until re-saved; the report counts them
  as stored, so its `duplicate` line falls only as blueprints are saved. A one-off rewrite
  (data, current version, `modifiedAt` for the previews) is possible and was not needed for
  anything a visitor sees.
- **Is the editor still making them?** 18 of the 464 blueprints created since 2026-10-05
  that are not forks have an overlap (39 duplicates). Lower than before, not zero; some are
  re-uploads of older work. Not settled.
- **Different buildings on one cell** (Wire on Conductive Wire, an Insulated Tile on a
  door or a ladder, a rocket tank on a Liquid Vent): untouched, the author's to resolve. A
  quiet warning in the editor is the candidate.
- **Bridges overlapping bridges** is taken from the editor's original rule and from the
  stored blueprints, not from a game we ran.

## Automation overlay draw order (2026-12-28) - shipped, two things unchecked

In the Automation overlay automation wires and ribbons draw over the logic gates, and in
every other view the gate covers the wire, as in game (#306, #376 and its follow-up;
`BlueprintItem.cameraChanged`). The order was settled by looking at the game: the scene
layers put gates in front in both cases, and the overlay lifts its wires regardless.

- **Wire highlight** - the game tints the overlay's wires pinkish; the site draws them in
  their plain colour.
- **A gate under another building** - in the overlay a gate sits at depth 112.5, over a
  sensor or switch (69) sharing its cells. Not compared with the game.

## Legacy import (2026-12-27) - shipped, 2,426 blueprints on production

A backup of the original site's `blueprints` collection (4,222 documents, November 2019 to
16 January 2022, owner ids but no users) holds nothing the site has today: its oldest
blueprint is from March 2023. `npm run legacy-import` brings it in, published, under the
original ids (so old links resolve) and dates, all owned by the `legacy-archive` account,
whose bio says what it is.

- **From the archive.** Their dates keep them out of Newest and Trending, so Discover has a
  tab for them after the sorts (`/discover?sort=archive`): the archive account's blueprints,
  best rated first. Search and the category filters on the other tabs include them too.
- **Not done**: translating the titles (`derive-search`), which costs money.
- **No claiming.** Decided against: the backup cannot say who an owner was, so anyone could
  take over everything and delete it.
- **No name rule.** A blueprint is left out for content the site has, not for its name: on a
  copy of production the name rule cost about 400 distinct builds with names like "SPOM".

## Playful skin (2026-12-26)

Shipped: the discover pages (browse, blueprint details, profile, mods, their dialogs) are
rounded and outlined with a hard drop edge, headings are set in Grandstander, and a new
palette, "Asteroid", is the default for anyone who has not chosen one. The other palettes
keep their colours and take the new shapes. The editor is unchanged: its build menu and
menubar opt out with `.bni-skin--editor` (`frontend/src/bni-skin.css`).

- **Shipped from the same review** (functional, 2026-12-26):
  - *Discover.* "Open a blueprint" unfolds from a button in the header row instead of
    taking a band across the page; a .blueprint file dropped anywhere on the page opens,
    and a link or share string pasted into the search field opens that blueprint. Cards
    show relative dates (`utils/relative-date.ts`, `Intl.RelativeTimeFormat`, exact date in
    the `title`). An unrated card says "New" for its first week and nothing after; zero
    counts stay hidden. The DLC filter's + and − are worded "Only" and "Hide".
  - *Category colours.* Each category has its own sticker colour (`[data-cat]` in
    `bni-skin.css`), on the card and details chips and as a swatch in the filter list.
    Fixed colours with one dark ink, so they hold on every palette.
  - *Card previews.* `card.webp` is cropped to the build (480x300,
    `PREVIEW_RENDER_VERSION` 7): small builds no longer float in grid and tall ones are
    no longer cut off. **After deploy, run `npm run backfill-previews` in production**, or
    browse traffic pays for the re-renders one request at a time.
    A whole render (master, then the sharp variants) holds one slot of the render queue, so
    a burst of re-renders waits or is shed to the legacy thumbnail instead of slowing the
    API; the backfill is still what spares visitors the wait.
  - *Details page.* The preview is the main element of a 1280 px page and opens in a
    lightbox with zoom and pan (`components/preview-lightbox/`). "Build it" has one
    leading action (`VISITOR_LEAD_ACTION` in the details component; the editor leads for
    the author), then the other two; rate, save and fork sit with the counts; a
    logged-out visitor is told why those are off, with a login link that returns to the
    blueprint. "You might also like" is a scroll-snap row with previous / next buttons.
- **Not done:**
  - The lightbox shows the 1200 px hero, the largest render there is. A whole-base
    blueprint is soft when zoomed; a larger master, or tiles, is its own piece of work.
  - The new strings (the lightbox, "Build it", the login note, "Only" / "Hide", "New",
    the drop veil) are not in the xlf files, like the rest of the discover pages' copy.

## UX polish (2026-10-24) — shipped on `ux-polish`, follow-ups in `specs/`

Shipped: the details page spec sheet ("What's inside": footprint, per-building counts,
material totals; the same numbers in the unfurl description), the paste-and-go "Open a
blueprint" box on Discover, bookmarks ("Save" + a Saved profile tab), the tamer / boiler /
water / storage categories derived from terrain annotations and titles, the light "Paper"
palette, cards that hide zero counts, per-page document titles.

- **Run `npm run derive-metadata -- --recategorize` in production** after deploy: existing
  documents keep "cooling" until it runs (the save path only derives on new saves).
  The same run picks up the 2026-12-26 scoring change (the game-category fallback no longer
  adds to a category with a signature or context vote, and crop names in a title vote
  food: "Wheat Farm (Left Entry)" was filed under Transit). Dry-run it first
  (`-- --dry-run --recategorize`) and read the from → to table: the fallback rule applies
  to every category, and it was measured on a 73-blueprint sample only. Known miss: a farm
  with no crop in its title ("Big Farma", 90 plots) still lands outside food.
- **Translations** for the new strings (category labels, open box, save button, spec sheet)
  are not in the xlf files: `npm run extract-i18n` rewrites all four files wholesale
  (20k-line diff), so they need a dedicated pass. English source shows meanwhile.
- The larger pieces are specs in the (local, gitignored) `specs/` directory, indexed in
  `specs/README-ux-polish.md`: Blueprints Expanded folder sync, collections, "contains
  building" + size filters, an interactive viewer on the details page, release notes per
  version, featured/curated surfaces, editor discoverability (`?`, command palette,
  getting-started checklist), compatibility flag + research tier, category rules over
  translated titles.

## Search / translation — what's left

Status doc: `spec/language-plan.md`. Design rationale: `spec/archive/multilingual-search-plan.md`
and `spec/archive/search-followups.md`. (All `spec/` docs are local — the directory is
gitignored, so these exist only on the dev machine, not in a clean checkout.) Prod activation
completed 2026-08-27 (2,378 titles, ~$0.24, precision audit clean); rollout trail in
`spec/archive/rollout-vi-gate.md` (local). If
`migrate:status` ever claims "all pending", check the `migrations` collection before believing
it — it was once found inexplicably empty and had to be restored from a dump.

- **Guard game jargon from the Google translation passes** — found in prod 2026-08-27:
  Google confidently mistranslates short all-jargon titles it misreads as another language
  (`drecko` → "Shit", `10 dupe SPOM` → "10 ass SPOM", SPOM → "memory", pacu → "race"; 89
  rows reverted and cache-pinned). The term-dictionary fully-resolved filter only guards the
  Gemini census — extend it to the Google continuation and phase-3b passes, and consider
  adding `drecko`/`pacu`/`dupe`/`puft` to `assets/search-aliases.json`. **Do before any full
  re-derive** — the cache pins protect the 52 known titles, not the class.
- **Sticky "always show original titles"** (archived followups §2.12) — does an English
  reader ever want the authored title instead? Product question, not mechanical.
- **Phase 6 — semantic retrieval**, only if `searchqueries` telemetry justifies it.
- **IDF weighting for structural matches** — still ordered by raw matched-id count.
- **`.po` acquisition** for non-English term dictionaries — research and licensing, not
  engineering, but it caps how good non-English search gets at zero cost.
- **Near-duplicate clustering** (multiset Jaccard) — needs a global pass, skipped in phase 2.
  Its consumer, the **fork-migration offer to cluster members**, is the feature whose
  absence produced 86 copies of one ranch.

## Rocket interiors — follow-ups

Shipped: the habitat facade (hull + landed backdrop) behind a blueprint whose record carries
`rocketInterior`, the `rocketInterior` category, and the fitter that fills the choice in for
stored blueprints (`npm run derive-rocket-interiors`) — `lib/src/blueprint/CLAUDE.md` →
"Rocket interiors". Look-and-feel knobs:
`lib/src/drawing/rocket-backdrop.ts`.

- **In-flight / night / orbit backdrops** — the handoff carries the art; only the landed day
  set is wired. Which one the game shows when was not established.
- **Interior wall panelling** — the game draws a patterned panel texture inside the hull; it
  is not in the handoff, so the room shows the star field.

## Blueprints Expanded (BlueprintsV2) — mod features not yet supported

Audit of 2026-10-21 against the last public mod source (`Sgt_Imalas-Oni-Mods@12fed6b6`,
2026-09-24, after which BlueprintsV2 became a private submodule), the 7.7.0 build shipped in
the monorepo's `AllMods_Automated_Build_FullRelease` (2026-10-16) and the Steam change notes
through 7.7.1. The file format is unchanged since 6.2 (`metadata`) and the 37 registered
`buildingData` Keys in the 7.7 DLL are the September set; the 7.3–7.7 work (snap-to-grid,
clipboard paste, note opacity, rockets/gantries blueprintable) is all in-game UX with no file
impact. Shipped from this audit: the eight `note_arrow_*` symbols, and catalogue rows for the
nine one-field Keys (`lib/src/blueprint/CLAUDE.md` → "Per-building toggles and sliders").
Remaining, by what they need:

Shipped from the 2026-12-12 export (OniExtract2024 #30 and #35; `lib/src/blueprint/CLAUDE.md`
→ "Settings the export describes", "Receptacles", "Skins and artworks"): building skins and
artworks (drawn on the canvas and in previews, named and picked in the settings panel),
what a receptacle holds (named, with a picker of what the building accepts), the two 7.8
Keys `ITurboModeControl` and `SuitLocker`, and per-building ranges, units and creatable
defaults read from the export instead of kept by hand.

**Need new export information (OniExtract2024):**

- **Drawing what is planted** — the seed → plant mapping is imported (`GameItem.plantId`)
  and the plant has an icon and a footprint in the terrain catalogue; what is missing is
  where the plant sits relative to its receptacle
  (`SingleEntityReceptacle.occupyingObjectRelativePosition`). Open item in
  `app/api/batch/convert-export-2024.md`.
- **Shape Projector** — the mod's `ShapeProjector_ShapeProjectorLogic` Key is opaque. The
  export schema has `shape_projector.json` (shape catalogue, icons) and
  `shape_projector/cell_fixtures.json` (expected cells, to test a port of the mod's shape
  calculation against), but only an export taken with the mod loaded writes them, and none
  has been. `app/api/batch/convert-export-2024.md` → "Shape Projector".
- **Mod-added skins** (`DecorPackA_MoodLamp { currentVariantID, colorHex }`,
  `Backwalls_Backwall { colorHex, pattern }`, True Tiles) stay opaque: they are their own
  Keys with their own art, not `BuildingFacade` values.
- **Blueprint list icon** — the mod's top-level `icon`/`icontint` is a building prefab id
  (`BuildingDef.GetUISprite`) _or_ any name in `Assets.Sprites`. The site parses and
  round-trips it but never shows it. Prefab-id icons need nothing new (we have `ui_image/`);
  arbitrary game sprites would need an `Assets.Sprites` export. Low value: the site has
  real thumbnails.

**Site-side only:**

- **Pixel Pack colours** — `PixelPack { colorSettings }` (serialized colour list) could be
  drawn on the canvas instead of counted as "other stored settings".
- **Third-party mod Keys** seen in the monorepo, all `Assembly_Type`-named and opaque today:
  `PaintYourPipes_ColorableConduit { colorHex, secondaryColorHex, useGreyscaleAnim }` (pipe
  tint — renderable), `AkiTrueTiles_SkinSelectorAddon_TrueTiles_OverrideStorage
  { OverrideElement }`, `SettingsSyncGroups_SyncGroupCarrier { GroupName }`,
  `ComplexFabricatorRibbonController_… { selectedRecipeIds }`, `RotatableRadboltStorage_…`.
- **`EnergyGenerator.batteryRefillPercent` display scale** is unverified in game (see the
  catalogue section) — one capture of a generator set to a known percentage settles it.

## OniExtract2024 follow-ups

Done (see `app/api/batch/convert-export-2024.md`): the import pipeline, the flat-icon
render cutover, legacy-pipeline removal, English `po_string` → `strings.json` flattening,
and the whole modded-buildings feature — both the data layer (`mod`/`modTitle`,
`blueprint.mods`, `GET /api/mods`) and its UI (build-menu badges, details-page mod chips,
the `/mods` supported-mods page).

Open items:

- **Rename `import:2024`** to a version-neutral name — "2024" leaked everywhere from the
  milestone. Keep an alias for one cycle (`convert:2024` already aliases it).
- **Unread export JSONs (6 of the original 13):** `food`, `recipe`, `multiEntities`, `tags`,
  `attribute`, `db` — future capabilities (critters/recipes/etc.), nothing wired yet.
  `geyser` and `entities` are read for the terrain catalogue only, `items` for its seeds
  and eggs. Non-English i18n still
  open: site has zh/ru/ko builds but the export ships English only.

## DLC requirements — shipped; one upstream gap

Steps 1–4 all shipped (PRs #177/#178/#180 + `feat/drop-game-version`): `requiredDlcs`
derived on every save/fork/restore, `?dlc=`/`?excludeDlc=` filters, sidebar facet groups,
user exclusion preference, and `gameVersion` deleted from lib/schema/UI (migration
`20260726015329`). Prod backfill ran 2026-07-25. Design history:
`spec/archive/dlc-requirements-plan.md`.

- **Step 5 — element-level DLC provenance** is blocked upstream, in OniExtract2024 (not in
  this repo). `elements.json` carries no DLC field, so provenance stops at buildings: a base-game
  building built from a DLC-only material (a Cobalt pipe, Spaced Out! ore) reads as base game.
  Needed from the export: each `elementTable` entry gets a `requiredDlcIds: string[]` in the
  same shape `building.json` already gives `kPrefabID.requiredDlcIds` (raw ids such as
  `EXPANSION1_ID`, `[]` for base game), sourced from the game's `Element.dlcId` /
  `Element.requiredDlcIds` (the `dlcId` field in the game's `elements.yaml`). With that field
  present the converter would copy it through `normalizeDlcIds` like the building path, the
  analyzer would union placed elements' ids into `requiredDlcs`, and the save-path derivation
  would need no schema change. Do not work around it in the converter (there is nothing to read).

## Ratings follow-ups

Star ratings v2 shipped (per-user 1–5 ratings, `blueprintratings`, denormalized
`ratingCount`/`ratingAverage`, `popular` = "Top rated").

- **Rating algorithm v2**: swap the plain average for a recency-weighted score — a change
  inside `recomputeRatingAggregate` + a batch re-run; no client or schema change.
- **Likes cleanup migration**: `$unset` the orphaned `likes`/`likeCount` fields once the
  rollout is proven (already out of the mongoose schema).

## Trending ranking (hotScore) follow-ups

Trending is a materialized, indexed `hotScore` and the default Discover sort (design:
`spec/archive/trending-hotscore-plan.md`; scoring in lib `computeHotScore`). Deferred,
both metrics-gated:

- **Filter-scoped trending indexes** — only the unfiltered index shipped; instrument which
  filters users pair with trending before adding compounds.
- **Re-tune constants against real data** — `PRIOR_MEAN` (3.5) and `W_RECENCY` (0.18) were
  set before there was meaningful rating volume. Any change is a one-line edit to
  `HOT_SCORE` plus a backfill migration to re-materialize.

## Future directions (product)

- **Blueprint forks** — fork/remix with attribution (`spec/archive/FORKS.md` design;
  profiles shipped, forks did not).
- **Comment system follow-ups** (deferred per `spec/archive/COMMENT_SYSTEM.md`): tile-pinned
  comments, in-app notifications, "hidden by author" state, edit history.
- **Category subcategories** — split the big Power/Cooling/Automation buckets by detected
  signature buildings; raw notes in `spec/subcategories.md`.

## Future Security Improvements

Deferred — no active sprint. (Email verification shipped with WorkOS in-app auth; rate
limiting is Cloudflare's job — do not add express-rate-limit.)

- **Account Lockout** — track failed attempts; lock 15 min after 5 failures
- **Password Strength** — enforced by WorkOS, not by this site (minimum length, breached
  passwords, strength score: a setting of the WorkOS environment). Register and reset
  answer a refusal with a 422 that names every reason (`app/api/utils/workos-errors.ts`),
  and both forms state the 10-character minimum, which is copied by hand from that
  setting: change it in WorkOS and the two hints need the same edit. No `zxcvbn` here.
- **Login flow, left open** (found while fixing the sign-up errors, 2026-12-27; none
  confirmed in production):
  - Which 422s WorkOS sends on Create User is undocumented, and register still reads every
    one as "email already exists". It now logs the code (`Register refused by WorkOS: ...`);
    read those lines before narrowing the rule.
  - What WorkOS answers a wrong password with is undocumented too. Login logs it
    (`Login refused by WorkOS: ...`); a 401 there would mean a wrong password is
    indistinguishable from a bad API key.
  - The verify page still needs `userId` in its URL. Someone who closes the tab gets back
    by logging in (an unverified login now goes to the verify page), which is the only route.
  - `verify-magic` and `verify-email` log the whole WorkOS error, whose message can hold
    the person's email address.
- **JWT Hardening** — refresh mechanism, logout blacklisting
- **HTTPS Enforcement** — HTTPS redirect middleware + HSTS header in production
- **Input Sanitization** — strengthen beyond current username regex; XSS protection for user content
- **Security Logging** — structured log for auth events

## Future Test Coverage

- **Asset Processing** — `__tests__/asset-processing/*` validate the `database-2024.json`
  shape + synced sprite assets; extend as the import pipeline grows
- **Frontend high-value deferred** (largest uncovered code):
  - `component-canvas.component.ts` — main draw pipeline, drags PIXI
  - `component-blueprint-parent.component.ts`
  - `draw-pixi.ts` / `draw-mini-ui.ts` — requires full PIXI mock; defer
  - `custom-event-manager` directive — defer

## Discover facet counts — performance

- **Shipped: in-process cache for `/api/blueprintfacets`** (`app/api/services/facets-cache.ts`).
  Answers that are the same for every viewer (no `filterUserId`, `ratedBy`, `savedBy` or
  `filterName`) are kept 60 s, at most 500 keys, oldest evicted first; concurrent misses for
  one key share one aggregation; errors are never kept. Served with or without a bearer token,
  response headers unchanged. `facets-cache: hits=… misses=… coalesced=… size=…` every 5 min
  (Vector kind `facets-cache`). Prompted by the 2026-12-21 slow-query alert: about 88 % of the
  slow queries on `blueprints` were this aggregation.
- **Shipped: the aggregation runs on slim rows** (`blueprintfacetrows`,
  `app/api/services/facet-rows-service.ts`). The cost of a miss was never the counting: the
  pipeline fetched ~4,700 documents of ~85 KB from a mongod whose 0.75 GB cache does not hold
  them, so each run decompressed them again. One ~150-byte row per live blueprint, same
  pipeline, same filter builders. On a 4,731-published corpus with the cache held below the
  collection size, a miss through the endpoint went from p50 92 ms to 16 ms (unfiltered; 7 ms
  for a `forkedFrom` list, which no index served before). Kept in step by hooks on the
  Blueprint model and by a reconcile at boot and hourly (`facet-rows: rows=… upserted=…
  removed=… ms=…`, Vector kind `facet-rows`); `npm run derive-facets[:dry-run]` runs it by
  hand. `BLUEPRINT_FACET_ROWS_ENABLED=false` reads `blueprints` again.
- **Shipped: Discover asks for counts only when a filter changed**, not on a sort change.
- **Open, the maintainer's call: edge caching.** `CDN-Cache-Control` is already sent on
  anonymous facets and list responses, but the Cloudflare zone has no cache rule for JSON, and
  the frontend's auth interceptor attaches the bearer token to every `/api/` call, which makes
  a signed-in visitor's public requests `no-store`. Both need an audit of what reads the
  viewer (`myRating`, `ownedByMe` on the list) before changing.

## Page weight (2026-12-23) — shipped on `research/perf-bottlenecks`

A first visit to Discover, a blueprint's page and a 7,000-building blueprint in the editor,
cold, summed: 31,752 KB before, 12,380 KB after, measured against a local production build
(`scripts/perf/measure-pages.mjs`; method and every result in
`research/perf-bottlenecks/research_log.md`). Server previews are byte-identical throughout.

Shipped:

- Previews load for the cards in view, and the details page hero is sized to its box.
- Discover asks for 24 blueprints a page (`BROWSE_INCREMENT`); the fork list and category
  sorts have indexes.
- The editor draws from 128 px-per-cell lossless WebP renditions (`ui_canvas/`,
  `connection_canvas/`, written by the import and `npm run icons:canvas`); the server
  preview still reads `ui_image/`. Build-menu tabs use `category_thumb/`.
- The editor's game strings travel inside the database zip, read with the browser's own
  inflate; the blueprint is requested while the database loads; note markers are made when
  first drawn.
- A wire, pipe or tile gets a sprite only for the part it shows.
- PIXI loads on the editor routes only; Google Analytics loads 2 s after the page; the
  production build ships only the PrimeFlex and Font Awesome rules in use.

At deploy:

- **Run `npm run migrate:up`** (two index migrations, `20261223*`).
- **Set `BROWSE_INCREMENT=24`** in production's and staging's `app.env` (the example file and
  the local compose file carry it).
- Analytics: a visit that ends within about 2 s of load is no longer counted.
- Analytics: the CSP used to refuse the host Google's tag uses for EU visits
  (`region1.analytics.google.com`), so those page views were lost. Expect EU numbers to step up
  on the day this reaches production; it is not new traffic.

Open:

- **The editor draws every frame** whether or not anything changed: 10.5 ms of script a
  frame on the 7,000-building blueprint. The low frame rates in the December reports were
  software WebGL in the test browser. Wants a five-second idle trace on a real GPU first;
  `research/perf-bottlenecks/tools/idle-frames.mjs` is the measure, and the log's E011 entry
  proposes an idle throttle before any draw-on-change work.
- **Edge caching of API responses** (the entry under "Discover facet counts" above).
- **A lazy editor route**, which needs the builder move and standalone components.
- **Sentry `tracesSampleRate` is 1.0.** Read the page-load data it has collected before
  lowering it.
- `assets/strings/strings.json` still ships but nothing fetches it; the hand-kept editor art
  (`icon-select.png` 43 KB, `gravitas_display1_manual.png` 32 KB, fetched at start for the
  About dialog) was left alone.

## Future Technical Debt

Code-review plans (2026-08-28, `spec/code-review-2026-08.md`, local). Items 1/2/8 shipped
(PRs #216, #217, #218): `getFeed` missing `-rawSource`; dead passport auth path + unused
deps; the concluded diacritic A/B experiment dir. Remaining: lib compiles into `lib/src`
(71 committed generated `.d.ts`); split 1,867-line `blueprint-controller.ts`; remove
dormant `uiScreens` model; Angular standalone migration (unblocks bundle splitting).

- **API Documentation** — no OpenAPI/Swagger spec exists
- **Bundle size** — production bundle ~3.25 MB, budget `3.5mb warn / 4mb error`; tightening
  further requires real reduction work (tree-shaking pixi.js, lazy-loading PrimeNG modules)

- **Undo leaves the selection on destroyed items.** `BlueprintService.reloadUndoIndex`
  replaces every live item (`destroyAndCopyItems`), but the select tool and the side panel
  keep the items they held. A settings edit made in the still-open panel after an undo
  (any row: a threshold, a skin, a planted seed) changes a destroyed item, so nothing on
  the canvas changes, and the change event it emits drops the redo states. Fix in the undo
  flow: clear the selection, or rebind it to the new items at the same positions.
  Found in review of #343; older than it.

---

## Next steps

1. **Jargon guard for Google translation passes** (top of Search section) — do before any
   full `derive-search` re-derive.
2. Rename `import:2024` to a version-neutral script name (keep alias one cycle).
3. Monitor WorkOS legacy-user migration (`GET /api/migration/status`); retire the legacy
   migration path when counts hit zero — see `agent/WORKOS_PLAN.md`.
4. Pick the next product increment: blueprint forks, or wiring one of the unread export
   JSONs (critters/recipes/i18n).
