# Repository instructions for coding agents

`CLAUDE.md` is the repository guide for every coding agent, whatever its name suggests:
architecture, development commands, test setup, asset-pipeline details and project
constraints live there. The focused documents in `agent/` and `docs/` cover single areas;
status headings in older notes there may be out of date.

These files describe the project. How an agent behaves while working on it (what it does
without asking, when it commits or pushes) is for the person running it to set:
`CONTRIBUTING.md`, "Working with an AI agent".

## Repository conventions

- `master` is push-protected; changes land through pull requests.
- A filled-in `.env` or `.env*.local`, database dumps (`/prod-dump/`) and
  production-derived data are sensitive and are never committed. The tracked templates
  (`.env.sample`, `.env.test`, `frontend/.env`, `deploy/env/*.example`) hold no secrets and
  are edited like any other file.
- Use Node 24.22.x, never below 24.22.1 (CVE-2026-111497; Volta pins 24.22.2). canvas 3.x
  ships N-API prebuilds that load on 24, so it does not hold the version back.
- Backend tests use Mocha + Chai. Do not introduce Jest.
- Frontend tests use the Angular builder with Vitest. Run a single spec with
  `npm test -- --include='**/name.spec.ts'` from `frontend/`; do not invoke bare Vitest on
  a spec path. Run the spec you are working on that way first; the full `npm test` is a
  pre-commit gate, not a debugging loop. `npm test` goes through
  `frontend/scripts/run-tests.js`, which caps the pool at 4 workers, kills the pool on
  SIGINT/SIGTERM/SIGHUP or after 10 minutes, and fails the run if the worker count or
  per-worker memory exceeds its ceilings. After a timeout, check for a run that is still
  going before running the full suite again:
  `ps -eo pid,ppid,stat,rss,args | grep vitest`. A killed `docker exec` leaves the
  container-side run going to completion, and stacking pools is what took a host down on
  2026-10-10.
- The backend has no ESLint configuration. Frontend lint is `npm run lint` from
  `frontend/`. A focused change does not include a repo-wide formatting pass.
- Use the 2024 flat-icon asset pipeline documented in
  `app/api/batch/convert-export-2024.md`; the atlas pipeline is retired.
- Production-runnable batch tasks dispatch through `scripts/batch.sh`, and every runtime
  asset is included in the deploy image as described in `README.md`.

## Validation

Choose checks proportional to the change. The full pre-flight sequence, fastest first, is:

1. `npm run build:lib`
2. `npm run tsc`
3. `cd frontend && npx tsc -p tsconfig.app.json --noEmit`
4. `cd frontend && npm run lint`
5. `cd frontend && npm test`
6. `npm test`

Backend `npm test` performs database setup and therefore requires the local Mongo service.
For tests that do not need a fresh database setup, use `npm run test:only`.
