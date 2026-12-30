# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is the source repository for blueprintnotincluded.org, a web application for creating and sharing blueprints for the game Oxygen Not Included. It's a full-stack TypeScript application with an Express.js backend and Angular frontend.

## Architecture

- **Backend**: Express.js with TypeScript (`app/` directory)
  - Main server entry: `app/server.ts`
  - API routes in `app/api/`
  - MongoDB with Mongoose for data persistence
  - JWT authentication for user sessions
  - Blueprint processing and image generation using Canvas and PIXI.js
  - Batch processing scripts for assets in `app/api/batch/`

- **Frontend**: Angular application (`frontend/` directory)
  - Blueprint visualization and editing interface
  - Multi-language support (English, Chinese, Russian, Korean)
  - Uses PrimeNG components
  - The production build ships only the PrimeFlex and Font Awesome rules whose class
    names appear in the sources (`frontend/scripts/build-used-css.js`, run by `prebuild`;
    `ng serve` keeps the whole files). A class name assembled at run time would be
    dropped: spell class names out, or list them in the script's `ALWAYS_KEEP`
  - PIXI is not in `index.html`: the editor routes load it (`pixiReadyGuard`,
    `drawing/pixi-loader.ts`) under a name that carries its hash, which
    `frontend/scripts/build-pixi-script.js` checks before every build, start and test.
    After a PIXI upgrade run it with `--write` and commit `angular.json` and
    `frontend/src/app/generated/pixi-script.ts`

- **Shared Library**: TypeScript library (`lib/` directory)
  - Blueprint data structures and utilities
  - Drawing and rendering helpers
  - Shared between frontend and backend

## Development Commands

### Development (Recommended)

The toolchain lives in `.devcontainer/` — Node, the native build deps for
`canvas` and `sharp`, MongoDB and Mailpit. Everything below runs **inside the
app container**; the host needs only a container runtime.

- `docker compose -f .devcontainer/docker-compose.yml up -d` - Bring up the whole stack. A `setup` service first installs dependencies, builds `lib/`, migrates and loads sample blueprints into an empty database (`scripts/dev-container-setup.sh`); `api` and `web` start when it has succeeded. A checkout with its own ports or `COMPOSE_PROJECT_NAME` in `.env` adds `--env-file .env`: compose looks beside the compose file, not at the repo root
- `... exec app bash` - A shell in the container, where every command below runs. `app` runs no servers, so nothing you do in it disturbs one
- `scripts/dev-container-setup.sh`, then `... restart api web` - After a change to a lockfile, `lib/` or `migrations/`. Do **not** run `npm run dev` or `npm start` by hand
- `... logs -f api web` / `... restart api` - Watch or bounce a server
- Frontend: http://localhost:4200, Backend: http://localhost:3000
- From inside, the database is `database:27017` and mail is `mailhog:1025` — service names, not localhost
- The dev container runs in local auth mode: open the login page and pick a dev user, or log in
  with the form using any `@bpni.local` email — the password is `dev_password`

To run on the host instead (Node 24.22.2 per `.nvmrc`): `./dev-setup.sh` starts
just the database and mail, and `DB_URI` / `SMTP_HOST` are already `localhost`
in `.env.sample`. The *test* database is separate: the suite reads
`.env.test.local` before the committed `.env.test`, so a checkout on a
non-default `MONGO_PORT` — or one that ran in the container first, leaving a
`.env.test.local` pointing at `database:27017` — needs that file rewritten. It takes the port as a *number*: dotenv does no
variable expansion (16.6.1), so a `${MONGO_PORT}` written there is stored and
used literally, and `scripts/test-db-setup.sh` would then probe the
placeholder. From a shell that has the value —
`echo "DB_URI=mongodb://localhost:$MONGO_PORT/blueprintnotincluded_test" > .env.test.local`.

### Production Testing

- `docker compose up` - Start with pre-built images
- Visit: http://localhost:3000

### Backend Development

- `npm run dev` - Start development server with auto-reload
- `npm run tsc` - Compile TypeScript
- `npm run build` - Full build (backend + frontend + lib)
- `npm run serve:prod` - Run production build

### Testing

- `npm run test` - Run tests with database setup
- `npm run test:only` - Run tests without database setup
- `npm run test:db-setup` - Setup test database only

### Frontend Development (from frontend/ directory)

- `npm start` - Start Angular development server
- `npm run build` - Build for production
- `npm run lint` - Run Angular linting
- `npm test` - Run frontend tests (required before committing frontend changes)
- `npm run test:coverage` - Run tests with V8 coverage report

### Asset Processing

**OniExtract2024 import (current pipeline):** after dropping a fresh export into
`export/` (`export/database/`, `export/ui_image/`, `export/connection_sprites/`,
`export/category_icons/`),
run the single repeatable step:

- `npm run import:2024` - Regenerate `database-2024.json` into both asset roots
  (`assets/database/` + `frontend/src/assets/database/`), content-aware sync `ui_image/`
  and `connection_sprites/` into `frontend/src/assets/` (the only copy of the art: the
  editor fetches it and the server preview reads it from the built frontend, so there
  is no backend copy), flatten `po_string.json` into the frontend's
  English game-string map (`frontend/src/assets/strings/strings.json` — the display names
  the build menu resolves element/building/category ids against), and print a validation
  report. Exits non-zero if the import is incomplete (missing icons, incomplete connection
  dirs, `po_string.json` absent, etc.).
- The import also renders `frontend/src/assets/ui_thumb/<name>.webp` (longest side 128 px)
  for every PNG in the frontend's `ui_image/` (`app/api/batch/icon-thumbnails.ts`). Every
  `<img>` that shows a building, element or terrain icon binds `thumbUrl`, not `iconUrl`:
  the build menu once showed the canvas art, 75 KB a file on average, at 48 px. The server
  preview (`ImageSource` / `flatIconId`) still draws from `ui_image/`; the editor's canvas
  draws the `ui_canvas/` renditions below.
  `frontend/src/assets/images/` holds the site's own art and the overlay/indicator sprites;
  `__tests__/asset-processing/image-assets.test.ts` fails on a file there that no code or
  database entry references, and on a reference with no file.
  `npm run icons:thumbs` regenerates the thumbnails alone; a test fails when the two sets
  disagree. The same step writes `category_thumb/<categoryIcon>.webp` for the build menu's
  16 tab icons (`assets/images/ui/icon_category_*.png`, 230-300 px, shown at 33 px), which
  the tabs bind as `BuildMenuCategory.categoryThumbUrl`. Committed, like `ui_image/` — not a build step, so the frontend build needs no
  image library.
- The import also renders `frontend/src/assets/ui_canvas/<name>.webp` for every PNG in the
  frontend's `ui_image/` (`app/api/batch/canvas-art.ts`): the art the **editor's canvas**
  loads. The export is 200 px per cell and the canvas never draws above 128
  (`CameraService.zoomLevels`), so each file is scaled to 128 px per cell where the database
  says how many cells it covers, and stored as lossless WebP; a large blueprint fetched
  14.8 MB of full-size art before. `DrawPixi` swaps the url (`canvasArtUrl`); the server
  preview still draws from `ui_image/`. `npm run icons:canvas` regenerates them alone; a test
  fails when a rendition is missing or the wrong size. Raise `CANVAS_MAX_PX_PER_CELL` before
  letting the canvas draw denser than 128 px per cell. The same step writes
  `connection_canvas/<id>/<mask>.webp` for every connection sprite: the same pixels (they
  are already at or under 128 px per cell) as lossless WebP, about 30% smaller, and likewise
  what the editor's canvas loads in place of `connection_sprites/`.
- **Art urls carry a content version.** Art keeps its file names across imports, so the
  browser asks for `assets/<dir>/<file>?v=<hash>`, where `<hash>` covers the whole directory
  (`lib/src/generated/asset-versions.ts`, written by `frontend/scripts/build-asset-versions.js`).
  The server serves a url whose `v` matches immutable for a year, and revalidates the same
  file asked for without one (`staticCacheControl`). Before this, art was cached for a day
  under its fixed name, and the Farming tab showed Food's old icon for a day after the
  deploy that fixed it. `<img [src]>` gets the version from `AssetSrcDirective`, the canvas
  from `DrawPixi`; CSS urls built in code call `versionedAssetUrl`. Bind art rather than
  writing a static `src="assets/..."`, which loads the bare url first. The lib helpers
  (`iconUrl`, `thumbUrl`, ...) stay bare because the server reads the same paths from disk.
  The import, `icons:thumbs`, `icons:canvas` and `icons:parts` regenerate the table, as do the frontend's
  `prebuild`/`prestart`. After any other edit under `frontend/src/assets`, run
  `npm run build:asset-versions` from `frontend/`; a test fails when the table and the art
  disagree.
- `FirePole` is drawn from pieces cut out of its icon (`app/api/batch/icon-parts.ts` →
  `frontend/src/assets/icon_parts/`, `iconParts` in the database) so a column shows one top
  cap and one foot, as in game. `npm run icons:parts` regenerates the pieces alone. Thirteen
  other buildings the game joins the same way (ladders, lockers, planter boxes, tempshift
  plates) still draw every cap and need new art from the export:
  `app/api/batch/convert-export-2024.md`, "Buildings that join to their own kind".
- `npm run import:2024:dry-run` - Validate + report counts only; writes/copies nothing.
- The committed runtime DB artifact is the loose `database-2024.json` (readable diffs).
  The `database-2024-<hash>.zip` is a **gitignored** build derivative: the backend reads
  the JSON directly, the frontend regenerates the zip from it via `prebuild`/`prestart`
  (`frontend/scripts/build-database-zip.js`). The name carries the SHA-256 of its contents
  so the origin can serve it immutable for a year; the script writes that name into the
  **committed** `frontend/src/app/generated/database-zip.ts`, the import runs the script,
  and a backend test fails when the constant and the contents disagree. The converter
  emits no `.zip` itself.
- **The editor's game strings travel in that zip**, as its `strings.json` entry: the
  families of keys listed in `frontend/scripts/editor-strings.js` (about 2,200 of the
  20,700 in `frontend/src/assets/strings/strings.json`, which stays the committed source
  and is no longer fetched). The editor used to download the whole map, 525 KB, on every
  load and wait for it. Code that reads a key from a new family through
  `GameStringService` must add the family there, then run `npm run build:database-zip`
  from `frontend/` and commit the new constant; `__tests__/asset-processing/editor-strings.test.ts`
  fails on a `"STRINGS."` literal no family covers.
- **Records leave their defaults out.** `buildings`, `uiSprites`, `elements` and
  `terrainFeatures` write a field only where it differs from a default fixed in lib
  (`BUILDING_DEFAULTS` etc.; `textureName`/`uiImage`/`kanimPrefix` derive from the id). The
  loaders fill them back in; any other code that reads the file's records itself calls
  `unpackDatabase(JSON.parse(...))` first. Details: `app/api/batch/convert-export-2024.md`,
  "Defaults left out of the database".
- Sprite sync rewrites a file only when it actually changed and prunes removed ones, so
  unchanged icons keep their mtime and git shows only real changes. A PNG it writes is
  losslessly recompressed first (`app/api/batch/png-optimize.ts`, about 16% smaller than
  the export's encoding, pixels untouched); the perceptual comparison below is what keeps
  a re-import from seeing the recompressed file as a change. The export is NOT
  byte-deterministic across game updates (Klei re-rasterizes untouched art), so a PNG
  that differs in bytes is additionally checked _perceptually_ (`pngVisuallyEqual`:
  alpha-premultiply → small Gaussian blur → count pixels still differing) and preserved
  when the pixels are visually identical. The blur is what distinguishes real redraws from
  sub-pixel re-rasterization jitter even on densely-textured sprites. Re-importing the same
  export is a near no-op.
- **Manual overrides live in the converter, not in a hand revert.** `PINNED_ICONS` keeps the
  site's own PNG (`assets/manual/ui_image/<prefabId>.png`) and `uiImageRect` for a prefab whose
  export art is wrong (none today); the import fails when the export PNG for a pinned prefab
  changes size, so the pin is re-judged (a same-size redraw is not detected). `RETAINED_MODS` keeps a mod's buildings from the previous import while
  the mod lags a game update (absent from the export); the import fails once the mod is back, and stops before writing
  when one cannot be carried. Connection-sprite scale is read from the export's
  `connection_sprite_cells.json`; only an export without it, or a connectable it has no entry
  for, falls back to measuring `15.png` (the import log names each one). Rocket modules get `permittedRotations`
  overridden to `FlipH` and are appended to the rocketry build-menu tab from the export's
  `rocketModuleMenu`, under the site's own `rocketmodules` subcategory; every other entry keeps
  the game's subcategory from `buildingAndSubcategoryDataPairs`. Details:
  `app/api/batch/convert-export-2024.md`.
- **Blueprints Expanded data** (2026-12-12 export on): the import also carries, per building,
  the settings facts the editor reads (threshold units and ranges, receptacle contents, ...,
  each only where the building carries its Key; the Key lists are checked, not stored), an `items` catalogue (what receptacles hold) and a `skins`
  catalogue (building skins and artworks). The skin renders in the export's `facade_image/`
  are **converted, not mirrored**: lossy WebP at the same pixel size into
  `frontend/src/assets/skin_image/<id>.webp`, plus a 128 px `skin_thumb/<id>.webp`
  (`app/api/batch/skin-images.ts`). They load only for skins a blueprint on screen uses. An
  export without `blueprintDataKeys` or the two skin files fails the import.
- `ui_image_facade/` is intentionally skipped: the game's inventory icons for the same skins,
  which the site does not need while every skin has a render.
- `shape_projector.json` (Shape Projector mod) has not been in any export yet and is not
  imported; the import log says which case it saw, and the `TODO` in the converter is the
  starting point.
- After import: restart the backend (it reads `database-2024.json` at startup) and the
  frontend (its `prestart` regenerates the zip and the asset versions): `... restart api web`
  in the container stack, or `npm run dev` and `cd frontend && npm start` again on a
  host-side run.
  No lib rebuild needed for data/icon-only iterations.
- `convert:2024` is a kept alias for `import:2024`.

Export contract, converter behaviour, and the flat-icon/connectable/utility-port rendering
model: `app/api/batch/convert-export-2024.md`.

The legacy 2020/2023 atlas pipeline has been removed — the `generate-icons/white/groups/repack`,
`enhanced-extract-export`, `extract-export`, `test-canvas`, and `add-info-icons` batch scripts
and their `npm run generate*` / `seed` / `enhancedSeed` / `testCanvas` entries no longer exist.
Remaining batch utilities:

- `npm run fixHtmlLabels` - Fix HTML formatting in labels.
- `npm run derive-metadata` - Backfill `requiredDlcs`, `mods`, `modded` and `category` on all blueprint documents from stored building IDs. Use `--dry-run` flag (`npm run derive-metadata:dry-run`) to preview counts without writing. Both modes report the prefab ids found in blueprints but missing from `database-2024.json` — those ids drive `modded=true` **and** contribute no `dlcIds`, so each one is a blueprint silently reading as base game. `modded` is written in both directions (a false positive can be cleared), except that `hadUnknownBuildings: true` always wins — those blueprints had unknown buildings stripped at import, so re-derivation can't rediscover them. Note `Element` is an editor annotation synthesized by `OniItem.load`, not a database building; it must be added to any `knownIds` set built from `database-2024.json` or every annotated blueprint reads as modded. The retired `Info` id belongs in that set too — it no longer registers an `OniItem`, but pre-migration documents can still carry it. Add `--recategorize` (`npm run derive-metadata -- --recategorize`) to re-derive `category` for documents that already have one, overwriting user picks; needed whenever the scoring rules in `blueprint-analyzer` change, since the default only fills in nulls.
- `npm run report-overlaps` - Read-only report of stored blueprints that hold two buildings on one cell of one object layer (two pipes on a cell, a building standing in another), which the game never allows: counts by kind, by whether the uploaded file is still kept, by year and by prefab pair, and the worst blueprints. It reads documents as stored: every other reader drops exact duplicates on import. `-- --limit N` samples, `-- --list N` sizes the worst list. `lib/src/blueprint/CLAUDE.md`, "Overlapping buildings".
- `npm run derive-rooms` / `derive-rooms:dry-run` - Re-derive the `rooms` field on all non-deleted blueprints with the same detector the save path uses.
- `npm run derive-facets` / `derive-facets:dry-run` - Reconcile `blueprintfacetrows` (the slim rows `/api/blueprintfacets` counts on) with `blueprints`, writing only the differences; the dry run is the drift report. The server does the same at boot and hourly, so this is for not waiting after a write the Blueprint model's hooks cannot see (a migration, the raw driver). `app/api/services/CLAUDE.md`, "Facet rows".
- `npm run derive-rocket-interiors` / `derive-rocket-interiors:dry-run` - For blueprints with a `RocketControlStation` whose `rocketInterior` field is **absent** (never saved since the choice existed): set `category: 'rocketInterior'`, and where `fitRocketInterior` finds a plain fit, the habitat and hull origin (bumping `modifiedAt` so previews re-render). A stored choice, `null` included, is never touched; neither is blueprint content. Rerunnable; `--limit N` samples.
- `npm run derive-search` / `derive-search:dry-run` - Rebuild the `blueprintsearch` rows, then run two translation passes over the titles: confidently non-English ones through Google, and (unless `--skip-provider-detect`) conservative undetectable ASCII candidates through Gemini's romanized-Vietnamese gate first. Only explicit `not-vietnamese` results continue to Google's general provider detection; ambiguous/invalid results remain authored. Gemini batches are at most 12 titles / 720 characters, concurrency 1, zero retries. Dry-run constructs no Gemini client and reports exact title/document/character/batch/token/micro-USD ceilings. Rerunnable — fresh rows only get their ranking signals refreshed, already-translated rows are left alone, and accepted translations are cache reads. **Run `npm run migrate:up` first** whenever the text or translation-unit index has changed.
- **`--limit N` on both derive tasks** - A full pass loads every stored blueprint blob (~10 min on the live corpus), so diagnostic dry runs take `--limit N` (`npm run derive-metadata -- --dry-run --limit 100`). The capped run samples **randomly**, not the first N: natural order tracks insertion date and so does everything these reports measure, so a head sample would report the oldest blueprints' problems as the corpus average. Percentages from a sampled run extrapolate; the absolute counts don't. Shared helper: `app/api/batch/batch-sampling.ts`.
- `npm run delete-account -- (--username <name> | --email <address> | --id <id>) [--confirm]` - Delete an account from the shell, the same code path as the *Delete account* button on a profile (`app/api/services/account-erasure-service.ts`, whose header lists what happens to each collection). Without `--confirm` it only reports what the account holds. `-- --resume` finishes deletions that were interrupted (the server does the same hourly, and also runs the whole cascade a second time about fifteen minutes after each deletion, to remove what a request already under way wrote after the first: `settledAt`). Irreversible: the user row stays as a tombstone with a placeholder email and username (`ACTIVE_USER` is the filter every lookup by username or id adds so a tombstone reads as "no such user"), its blueprints are soft-deleted and emptied, and other people's forks, replies and rating counts are left intact.
- `npm run legacy-import:dry-run -- --file <backup.json> [--out <report.json>]` / `legacy-import -- --file <backup.json> --confirm` - Import a backup of the original site's `blueprints` collection (a mongoexport, one document per line; it holds owner ids and no users). The dry run reports and writes nothing; the import makes the same decisions against the database `DB_URI` names, then writes. Each document is cleaned as a save cleans it, plus `Info` annotations to world notes and buildings the game database no longer has removed, then loaded for real; the header of `app/api/batch/legacy-import.ts` lists the skip rules in order. Everything goes to one account, `legacy-archive` (`app/api/legacy-archive.ts`), which nobody can sign in to and whose bio explains it; there is no claiming, because nothing in the backup can show who an owner was. Rerunnable. `npm run legacy-import:undo [-- --confirm]` deletes the imported blueprints and the account, and refuses once anyone has commented on, rated, bookmarked, forked or followed them. The backup is real user data: keep it out of the repository.
- `npm run avatars:smoke` / `avatars:seed-batch -- --count N` / `avatars:backfill[:dry-run]` - Gemini avatar pipeline (costs real money per generation; setup + rollout order in `agent/AVATARS.md`).
- `npm run backfill-previews` - Render preview images for all non-deleted blueprints (newest first) and store them durably in Mongo (`previewimages` collection). Skips blueprints whose durable rows are already fresh, so it's rerunnable/resumable. Use `--dry-run` (`npm run backfill-previews:dry-run`) to report the fresh/stale split without rendering or writing.
- **Running batch tasks in production:** production and staging are Docker Compose projects on one Hetzner server (runbook: `deploy/README.md`). The deploy image has no devDependencies or TS sources, but ships `package.json` + `scripts/batch.sh` into `/bpni/build`, the app container's working directory, so the same npm task names work there: `deploy/bin/compose.sh production exec app npm run avatars:seed-batch -- --count 10` (likewise `derive-metadata`, `migrate:up`, …; `backfill-previews` goes through `run --rm --no-deps app` so it gets its own memory limit). `batch.sh` dispatches to compiled `app/api/batch/<name>.js` in the image and `ts-node` in a dev checkout. Direct `node app/api/batch/<name>.js` also works. New prod-runnable batch tasks must go through `scripts/batch.sh`, and any files they read at runtime must land in `build/` (copy_assets.sh + a `COPY` in deploy.Dockerfile). Full checklist: README "Running batch tasks in production".

### Docker

- `docker build . -t bpni:latest` - Build production image
- `scripts/publish-devcontainer.sh` - Build the dev image from `origin/master` and push it to ghcr.io; by hand, never in CI. Compose pulls `blueprintnotincluded-dev:node-<version>[-r<n>]`, a published tag is never overwritten, so any `.devcontainer/Dockerfile` change needs a new tag in `.devcontainer/docker-compose.yml` (`__tests__/devcontainer.test.ts` keeps it in step with `.nvmrc`)
- `deploy/` - The production/staging Compose stack, server bootstrap, backups and runbook (`deploy/README.md`)

## GitHub & CI

The `gh` CLI is available and authenticated (repo:
https://github.com/blueprintnotincluded/blueprintnotincluded). `gh` command examples and the
CI workflow list: `docs/migrations.md`.

## Environment Configuration

Copy `.env.sample` to `.env` and configure:

- `DB_URI` - MongoDB connection string
- `JWT_SECRET` - Secret key for JWT tokens
- `AUTH_MODE` - `workos` (default) or `local`. Local mode seeds two dev users (`dev_you` admin,
  `dev_creator_alpha`) at boot and lets `/api/auth/login` authenticate them directly with no WorkOS keys — the
  devcontainer sets this on the container itself (`.devcontainer/docker-compose.yml`). Refused
  outright when `ENV_NAME=production`.
- `ACCOUNT_DELETION_WORKOS` - `delete` makes an account deletion remove the WorkOS identity too; unset (or anything else) leaves it in place, and the tombstone keeps the WorkOS id so that a sign-in through the identity is refused rather than given a new empty account. **Production only, set by hand** (the example file ships it empty). Staging runs a copy of production's users against the same WorkOS environment and still has `ENV_NAME=production`, so this flag is the only thing that keeps a deletion on staging from deleting a real person's sign-in. The app prints which it is at boot (`[account] ...`)
- `ENV_NAME` - Environment identifier (`production` enables Mailjet; otherwise nodemailer/SMTP)
- `SMTP_HOST`/`SMTP_PORT` - Mail server for dev/test (`mailhog:1025` in the dev container, `localhost:1025` on the host)
- `MAILJET_API_KEY`/`MAILJET_SECRET_KEY`/`MAILJET_FROM_EMAIL` - Required in production for email
- `SITE_URL` - Base URL included in password reset links
- `PORT` - Backend listen port (default 3000). Links never derive from it — they use `HOST` / `SITE_URL` — so several checkouts can listen on different ports behind one hostname each
- `WEB_PORT` / `API_PORT` / `MONGO_PORT` / `MAILPIT_SMTP_PORT` / `MAILPIT_UI_PORT` / `COMPOSE_PROJECT_NAME` - Read by `docker compose` from `.env` to publish the container's ports on other **host** ports and keep one checkout's containers and volumes apart from another's. Inside the container the ports never move (4200 and 3000), so `PORT` and `BACKEND_PORT` matter only for a host-side run. `MONGO_TAG` picks the database image (default `8.2.12`, as in production). Details in README "Several checkouts side by side"

## Database

Uses MongoDB 8.2 everywhere: 8.0.x does not start on Linux kernels ≥ 6.19 (SERVER-121912), which GitHub's runners have had since 2026-10-18. Production and staging run `mongo:8.2.12` self-hosted on the Hetzner server (`deploy/compose.yml`, Ubuntu 26.04 = kernel 7.0; the data was restored there from a dump of the DigitalOcean 7.0.34 cluster at the 2026-10-25 cut-over, which was the upgrade — see `deploy/README.md`). Mongoose models in `app/api/models/`:

- `blueprint.ts` - Blueprint documents
- `user.ts` - User accounts

## Key Libraries and Technologies

- **Canvas**: Server-side image generation
- **PIXI.js**: Sprite rendering and manipulation
- **Mongoose**: MongoDB ODM
- **Express-JWT**: Token-based authentication
- **Jimp**: Image processing
- **node-mailjet**: Email service (switched from SendGrid)

## Testing

**Backend**: Mocha with Chai and TypeScript support. Test files in `__tests__/` directory. The test database setup script creates a clean test environment.

- **Framework**: Mocha with Chai — do not introduce Jest
- **Maintenance**: When removing large dependency sets, regenerate package-lock.json with `rm package-lock.json && npm install` to prevent corruption
- **Email in tests**: `emailService.ts` skips SMTP when `NODE_ENV=test` — no mail server needed
- **Test database location**: `__tests__/hooks.ts` resolves `DB_URI` as gitignored `.env.test.local` first (it *overrides* the environment — the app container carries the dev `DB_URI`, and an inherited value once pointed the suite's cleanup at the dev database), then the environment (CI sets it as a job var and has no local file), then the committed `.env.test`. The hooks then refuse to start unless the database name ends in `_test`. `scripts/test-db-setup.sh` resolves `DB_URI` the same way, so it checks and starts the Mongo the tests will actually use

**Frontend**: Vitest with jsdom (no real browser). Runner: `@angular/build:unit-test`. Coverage via `@vitest/coverage-v8`.

- All specs in `frontend/src/**/*.spec.ts`; run with `npm test` from `frontend/`
- Run a single spec via the `--include` glob: `npm test -- --include='**/login-page.component.spec.ts'`. Don't run `vitest`/`ng test` against a bare file path — globals and the Angular TestBed are wired by the builder setup file, so plain `vitest run <file>` fails with `describe is not defined`
- **Run one spec before the full suite, and treat the full suite as a pre-commit gate, not a debugging loop.** `npm test` and `test:coverage` go through `frontend/scripts/run-tests.js`: it caps the vitest pool at 4 forks (`VITEST_MAX_FORKS`/`VITEST_MAX_THREADS`, the only lever the builder leaves — it starts vitest with `config: false`, so no vitest config file is read) and each node heap at 1.5 GB, keeps Angular's compiler in-process (`NG_BUILD_MAX_WORKERS=1`, `NG_BUILD_PARALLEL_TS=0`: ~800 MB less, no slower), kills the whole pool on SIGINT/SIGTERM/SIGHUP or after 10 minutes, and **fails the run if the pool ever exceeds 4 workers or a worker's RSS passes 1 GB**, even when every test passed. Uncapped, vitest forks one worker per host core (23 on a 24-core box at ~300 MB each — one pool is ~7 GB; incident 2026-10-10). The devcontainer sets the same variables in `.devcontainer/docker-compose.yml` so a bare `ng test` is bounded too
- **After a timed-out or killed run, check for leftovers before running again:** `ps -eo pid,ppid,stat,rss,args | grep vitest`. A killed `docker exec` client sends the container side no signal; that run finishes on its own (~40 s) but a retry on top of it stacks pools
- `npm run test:coverage` generates a text summary + lcov report
- CI runs `test:coverage` so every PR shows a coverage table in the job log
- Renderer (`DrawPixi`, PIXI) is always mocked in unit tests — never instantiate real PIXI in specs

## Current Status

Node.js 24.22.2 (via volta). See `agent/SESSION_NOTES.md` for the latest dated status
snapshot (stack versions, test counts, prod activation state) and `agent/TODO.md` for the
roadmap — both go stale fast, so this file doesn't duplicate them.

## Subsystem design notes

Deep design rationale lives next to the code it describes and loads automatically when
Claude Code reads files in that directory:

- `lib/src/blueprint/CLAUDE.md` — terrain annotations, world notes, Unicode blueprint
  names, DLC/metadata auto-derivation, building settings (buildingData)
- `app/api/services/CLAUDE.md` — search (blueprintsearch) & translation, content locale
- `app/api/batch/convert-export-2024.md` — OniExtract2024 asset pipeline + rendering model
- `frontend/src/app/module-blueprint/keybindings/CLAUDE.md` — keyboard shortcut architecture
- `docs/migrations.md` — `gh` CLI reference, migrate-mongo commands, credential rules,
  pre-merge and post-deploy process

### Session Management Files

Check these files in `agent/` directory for current status:

- `agent/TODO.md` - Improvement roadmap and remaining work
- `agent/SESSION_NOTES.md` - Session-by-session progress
- `agent/WORKOS_PLAN.md` - WorkOS auth operational reference (env mapping, admin roles)
- `agent/AVATARS.md` - Gemini avatar generation operational reference (API key setup, pool, costs)

### Quick Status Check Commands

```bash
# Environment verification
node --version        # Should be 24.22.2
npm run test         # Full backend suite (sets up the test DB first)
                     # Use test:only to skip DB setup - but a stale test DB
                     # makes API specs 404, so re-run `npm run test` before
                     # believing a failure there.
npm run tsc          # Should compile without errors

# GitHub CI status
gh run list --limit 5
head -20 agent/TODO.md
```

### Key Constraints

- Node is pinned to exactly 24.22.2 (`.nvmrc`, volta, CI, and every image tag — `node:24.22.2-slim` / `-alpine`, never a floating `node:24`), and engines require `^24.22.1` with `engine-strict` on: older Node bundles a Brotli decoder with a remote code execution bug (CVE-2026-111497), and Node 20 gets no fix. Raise the pin to a newer 24.x, don't lower it. canvas 3.2.3 declares `node: ^18.12.0 || >= 20.9.0` and ships N-API prebuilds that load on 20, 22 and 24; alpine stages never build it (`npm ci --ignore-scripts`), and the glibc `serve-prod` stage rebuilds it and fails the build early if the binding cannot load
- All test infrastructure is Mocha + Chai — do not introduce Jest
- Rate limiting belongs to Cloudflare (a zone rule, `deploy/README.md` "Cloudflare") — do not add express-rate-limit

## Database Migrations

Uses **migrate-mongo** — Rails-style versioned migrations tracked in the `migrations`
collection, files in `migrations/` as plain CommonJS `.js` (no compilation needed). Commands,
migration authoring rules, the pre-merge/post-deploy process and rollback: `docs/migrations.md`.

### Credential rules

- Production and staging secrets live only on the Hetzner server, in
  `/srv/bpni/<project>/.env` and `app.env` (mode 600, owner `deploy`). The repo ships
  `deploy/env/*.example` and never a filled-in copy; the workflows reach the box with the
  `DEPLOY_SSH_KEY` repository secret. Nothing there is reachable from this dev container.
- The production database has no public URI: it is the `mongo` service on the production
  compose network. Dumps for a local rehearsal come from the R2 bucket (`bpni-backups`,
  scoped token) — `docs/migrations.md`.
- `/.env` — local dev only. Never put prod or staging credentials here.
- `/prod-dump/` — gitignored. Real prod data; never commit.
- DigitalOcean (the previous host, cut over 2026-10-25) is left untouched until its
  decommission (`deploy/README.md`, "Decommission DigitalOcean"): its URIs live only in the
  DO console, `doctl` is read-only by design, and nothing on DO is changed from here.

## Branches and pull requests

`master` is push-protected: every change lands through a pull request. CI and an automated
reviewer (CodeRabbit) run on pull requests, not on local commits. Commit subjects follow
conventional commits (`feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:`) in 72
characters or fewer. `agent/TODO.md` describes shipped state, so a branch that changes what
is shipped updates it.

How an agent works within that (when it commits or pushes, whether its pull request opens
as a draft, how much it asks first) is set by the person running it, not by this
repository: `CONTRIBUTING.md`, "Working with an AI agent".
