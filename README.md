# Blueprintnotincluded

This is the source repo of blueprintnotincluded.org

It is a combined curated version of the original blueprintnotincluded web app.

## Development Setup

### Development (Recommended)

The whole toolchain — Node, the native build deps for `canvas` and `sharp`,
MongoDB, Mailpit — is in `.devcontainer/`, so a checkout needs nothing on the
host but a container runtime. Its image is published to
`ghcr.io/blueprintnotincluded/blueprintnotincluded-dev`, tagged with the Node
version, and compose pulls it (building locally only when the tag is not
published). Open the folder in a devcontainer-aware editor, or drive it by hand:

```bash
dc() { docker compose -f .devcontainer/docker-compose.yml "$@"; }
dc up -d
```

That is the whole setup. A one-time `setup` service installs the dependencies,
builds `lib/`, runs the migrations, loads sample blueprints into an empty
database and creates `.env` and `.env.test.local` if they are missing
(`scripts/dev-container-setup.sh`). The first run takes a few minutes;
`dc logs -f setup` shows it working. `api` and `web` start when it is done and
live-reload from the bind-mounted source after that. `dc logs -f api web` to
watch them, `dc restart api` to bounce one.

After pulling a change to a lockfile, `lib/` or `migrations/`, run
`dc up -d && dc restart api web`. To try an edit to `.devcontainer/Dockerfile`,
give it a new tag (below) and run `dc up -d --build`.

- **Frontend**: http://localhost:4200 (Angular dev server with API proxy)
- **Backend API**: http://localhost:3000 (Express with ts-node-dev)
- **Database**: mongodb://localhost:27017 (`database:27017` from inside)
- **Mail testing**: http://localhost:8025 (Mailpit web UI)

Changing `.devcontainer/Dockerfile` means a new image tag in
`.devcontainer/docker-compose.yml` (`node-<version>` for a Node bump,
`node-<version>-r<n>` for anything else) — a published tag is never
overwritten. CI does not build the dev image; after the change merges, publish
it by hand with `scripts/publish-devcontainer.sh` (`--dry-run --ref HEAD` first
to build and smoke-test a branch). It builds `origin/master` whatever is
checked out, needs a token with `write:packages`, and refuses a tag that is
already published.

`dc exec app bash` is the shell for everything else — tests, migrations, batch
scripts, `git`, `gh`. The `app` container runs no servers, so nothing you do in
there disturbs one.

No checkout ships real WorkOS keys, so the devcontainer sets `AUTH_MODE=local`
on the container: the login page offers a one-click "Sign in as…" picker over
two dev users (an admin and an ordinary account), seeded automatically at
boot — no setup, no console paste. `npm run seed:dev-blueprints` puts the
sample blueprints, forks, comments and follows back to their first state on
demand. See `AUTH_MODE` in `CLAUDE.md` "Environment Configuration".

To run the app straight on the host instead — Node 24.22.2 per `.nvmrc` —
`./dev-setup.sh` starts just the database and mail from the production compose
file, and `DB_URI` / `SMTP_HOST` in `.env` become `localhost` rather than the
`database` / `mailhog` service names the sample ships. Uncomment
`AUTH_MODE="local"` in `.env` too, if you want the same login picker on the
host.

### File ownership on Linux

The containers run as uid 1000, the first user of most Linux machines, and
write to the checkout. Under another uid, or under rootless podman, `setup`
stops and says so. For rootless podman, map yourself to that user in a file of
your own and add it with a second `-f`:

```yaml
x-me: &me { userns_mode: "keep-id:uid=1000,gid=1000", user: "1000:1000" }
services: { setup: *me, app: *me, api: *me, web: *me }
```

Docker Desktop maps ownership itself and needs none of this.

### Several checkouts side by side

Every port is a knob, so two checkouts can run at once on one machine without
touching each other's database or mail. Only the *host* side moves: inside the
container the backend is always on 3000 and Angular always on 4200, so nothing
in there has to know which checkout it is.

Per checkout, in `.env`: `WEB_PORT` (the Angular dev server — the one you open),
`API_PORT`, `MONGO_PORT`, `MAILPIT_SMTP_PORT`, `MAILPIT_UI_PORT`, and
`COMPOSE_PROJECT_NAME` so the containers and volumes stay apart. `.env.sample`
has the block, commented out; the defaults above are what you get when it stays
that way. Compose looks for `.env` beside the compose file, not at the repo
root, so with any of these set every command needs the file named:
`docker compose --env-file .env -f .devcontainer/docker-compose.yml …`.

[rickyard](https://github.com/by-de-sine/rickyard) does all of that for you,
one git worktree and one stack per task; `.dev/` describes this project to it.
It is optional, and nothing else here depends on it.

Tests read a gitignored `.env.test.local` before `.env.test`, which is how
`setup` points the suite at the container's Mongo (`mongodb://database:27017/
blueprintnotincluded_test`) rather than the committed `127.0.0.1` default.

`MONGO_TAG` picks another MongoDB image than the one production runs. A local
database made under MongoDB 7 and never raised to 8.0 will not open in 8.2:
start it once with `MONGO_TAG=8.0.23`, run
`db.adminCommand({ setFeatureCompatibilityVersion: "8.0", confirm: true })` in
`mongosh`, and remove the setting. That needs a Linux kernel older than 6.19.
If the data does not matter, `dc down -v` starts over. `PORT` /
`BACKEND_PORT` matter only if you are running the app outside the container on
a machine where 3000 is taken.

### Production Testing

Test with pre-built images (may require AMD64 emulation on ARM64 Macs):

```bash
docker compose up
```

Visit http://localhost:3000
To check incoming emails visit: http://localhost:8025

## Running batch tasks in production

Production and staging are two Docker Compose projects on one Hetzner server; the
runbook is `deploy/README.md`. The deploy image (`deploy.Dockerfile`) ships only compiled
output under `/bpni/build`: compiled JS, `assets/`, `package.json`, `migrations/`, and
`scripts/batch.sh`. There are **no TypeScript sources and no devDependencies**
(`npm ci --omit=dev`), so anything that needs `ts-node` cannot run there.

Run npm tasks by name inside the app container, whose working directory is already
`/bpni/build` — same task names as local dev:

```bash
cd /srv/bpni/deploy
bin/compose.sh production exec app npm run migrate:status
bin/compose.sh production exec app npm run migrate:up
bin/compose.sh production exec app npm run derive-search:dry-run
bin/compose.sh production exec app npm run avatars:smoke
bin/compose.sh production exec app npm run avatars:seed-batch -- --count 10
bin/compose.sh production exec app npm run derive-metadata:dry-run
bin/compose.sh production exec app npm run report-overlaps -- --limit 500
bin/compose.sh production run --rm --no-deps app npm run backfill-previews   # own container, own memory limit
```

Batch tasks dispatch through `scripts/batch.sh`, which runs the compiled
`app/api/batch/<name>.js` when it exists (deploy image) and falls back to `ts-node` on the
`.ts` source (dev checkout). Direct invocation also works as a fallback:
`node app/api/batch/<name>.js [args]` (no `--` separator needed).

`derive-search:dry-run` performs the romanized-Vietnamese candidate census
without constructing a Gemini client or reading `GEMINI_API_KEY`. It reports
unique titles, affected documents, source characters, planned batches, token
ceilings, and the maximum micro-USD reservation. Gemini batches are fixed at
no more than 12 titles / 720 source characters, concurrency 1, and zero retries.

For the Vietnamese-title rollout, deploy with
`GEMINI_VI_TITLE_TRANSLATION_ENABLED=false` and
`GEMINI_VI_TITLE_MONTHLY_BUDGET_MICRO_USD=0` (the app's environment is
`/srv/bpni/<project>/app.env` on the server; "restart the API" below is
`bin/compose.sh <project> up -d app`), then:

1. Run `npm run migrate:up` **before the new code serves traffic**. The
   translation cache now filters on `mode`, so against un-migrated rows a
   lookup misses and the write then collides with the old three-field unique
   index — a duplicate-key error on ordinary translation, not just on the
   Vietnamese path. Migration order is
   `20260804000000_search-title-original.js` followed by
   `20260805000000_translation-unit-modes.js`. Both are additive and reversible
   with `npm run migrate:down`; neither drops a field or rewrites text.
2. Run `npm run derive-search:dry-run` and review its exact census and maximum
   reservation before choosing a positive monthly allowance.
3. Set `GEMINI_VI_TITLE_TRANSLATION_ENABLED=true` and
   `GEMINI_VI_TITLE_MONTHLY_BUDGET_MICRO_USD` to the reviewed value, restart the
   API, then run `npm run derive-search` once. Do not run the old Google-only
   provider detection backfill before this code is deployed.

   The API logs `[vi-title] ENABLED (monthly cap N micro-USD)` at startup when
   all three conditions are met, and `[vi-title] DISABLED (...)` otherwise —
   check that line before running the backfill.

**Staging and production have separate databases** (each compose project runs its own
MongoDB; staging's is a copy of production restored from a dump, see `deploy/README.md`
"Seed from a dump"). A migration can therefore be rehearsed on staging against real data
before it is run on production, on top of the local rehearsal against a prod restore
("Pre-merge process for every migration" in `docs/migrations.md`).

Each migration must still be idempotent, and must match indexes by **key pattern rather
than by name**. Mongoose's `autoIndex` races migrations on deploy: whichever creates an
index first wins, and if the two disagree about its name the loser fails with
`Index already exists with a different name`. Either pin the same explicit
name in both the schema and the migration, or match on the key pattern — the
Vietnamese-title migration does both.

If `derive-search` hits a Gemini **401/403** (bad, revoked, or unauthorized
key) or **429** (rate limit / quota exhausted), the pass stops immediately
rather than trying the remaining batches, and logs
`Gemini pass STOPPED ... needs action, not a retry` with the count of
unprocessed titles. This matters because budget is reserved *before* each
call: continuing would spend the whole monthly allowance on failures. Fix the
cause and re-run — accepted translations are cached and translated rows are
skipped, so a re-run resumes rather than redoing. An exhausted allowance stops
the pass the same way. Ordinary one-off errors (a 500, a malformed response)
still skip just that batch.

Rollback sets `GEMINI_VI_TITLE_TRANSLATION_ENABLED=false` and
`GEMINI_VI_TITLE_MONTHLY_BUDGET_MICRO_USD=0`, then restarts the API. This stops new Gemini calls while accepted cache rows remain usable;
authored `Blueprint.name` values are never changed. If quality problems require
removal, delete only translation units with mode `vi-romanized-title-v1` and
rebuild the disposable search rows from authored blueprints.

**Shipping new batch/asset code — deploy-image checklist.** Code that works locally can
still fail in the image; before relying on something in production, confirm:

- Runtime file reads (assets, fixtures) resolve relative to `/bpni/build` and the files
  actually land there — via `scripts/copy_assets.sh` _and_ a `COPY` line in
  `deploy.Dockerfile` (the build stage only copies what's explicitly listed).
- Any package the script imports is in `dependencies`, not `devDependencies`.
- New npm tasks meant for production go through `scripts/batch.sh` (plain `ts-node`
  invocations will not run in the image).

## Docker image building

Build the image

`docker build . -t bpni:latest`

Run mongodb

`docker run -d -p 27017:27017 mongo:8.2.12`

Run the image and backend

`docker run -d -p 3000:3000 -e JWT_SECRET=mysecretkey -e ENV_NAME=development -e CAPTCHA_SITE=localhost -e CAPTCHA_SECRET=mysecretkey -e DB_URI="mongodb://127.0.0.1:27017/blueprintnotincluded" bpni:latest`

Visit http://localhost:3000

## Game asset import

**Local dev checkout only** — the importer runs from TypeScript sources with
devDependencies and reads the `export/` drop, none of which exist in the deploy image;
its outputs (`database-2024.json`, synced sprites) are committed, so production only
ever consumes the results. Drop a fresh OniExtract2024 export into `export/`, then:

```bash
npm run import:2024:dry-run   # validate + report only
npm run import:2024           # regenerate database-2024.json + sync sprites into frontend/src/assets
```

Contract and converter details: `app/api/batch/convert-export-2024.md`. The legacy
2020-era atlas pipeline (`generateIcons`/`generateGroups`/…) is retired.

## Version tracking

The About dialog and `GET /api/version` report version (`package.json`), commit, branch,
build time, and environment. In production these come from `BUILD_DATE` / `GIT_COMMIT` /
`GIT_BRANCH` / `ENV_NAME` build args, wired up by `.github/workflows/publish.yml`; in dev
they fall back to git detection at server start.
