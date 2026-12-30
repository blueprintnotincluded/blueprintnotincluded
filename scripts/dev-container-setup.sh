#!/usr/bin/env bash
# Everything a checkout needs before the dev servers can start. The `setup`
# service in .devcontainer/docker-compose.yml runs it on every `up`, and `api`
# and `web` wait for it. Safe to repeat: each step looks at what is there, so
# an `up` with nothing to do takes seconds.
#
# In a running stack, run it from the `app` container after pulling a change
# to a lockfile, lib/ or migrations/, then restart `api` and `web`.
set -euo pipefail
cd "$(dirname "$0")/.."

# npm writes node_modules/.package-lock.json only after an install that
# succeeded, so this is true for a missing, an interrupted and an old one.
needs_install() {
  [ ! -f "$1/node_modules/.package-lock.json" ] ||
    [ "$1/package-lock.json" -nt "$1/node_modules/.package-lock.json" ]
}

if [ ! -w . ]; then
  echo "setup: this checkout belongs to uid $(stat -c %u .), and the containers run as" >&2
  echo "uid $(id -u), which cannot write to it. See README, \"File ownership on Linux\"." >&2
  exit 1
fi
mkdir -p log

if [ ! -f .env ]; then
  echo "==> .env from .env.sample"
  cp .env.sample .env
fi

# The suite wipes its database, so it refuses the one the servers use, which
# is what DB_URI names in these containers.
if [ ! -f .env.test.local ]; then
  echo "==> .env.test.local"
  echo 'DB_URI=mongodb://database:27017/blueprintnotincluded_test' > .env.test.local
fi

if needs_install .; then
  echo "==> npm ci"
  npm ci --no-audit --no-fund
fi
if needs_install frontend; then
  echo "==> npm ci (frontend)"
  (cd frontend && npm ci --no-audit --no-fund)
fi

echo "==> build:lib"
npm run -s build:lib
echo "==> migrate:up"
npm run -s migrate:up

echo "==> sample data"
npm run -s seed:dev-blueprints -- --if-empty > log/seed.log 2>&1 ||
  echo "warning: no sample data, see log/seed.log (everything else works without it)" >&2

echo "==> ready"
