#!/usr/bin/env bash
# Campaign tool: the "tests keep passing" constraint. Backend suite (the two
# `deploy/bin scripts > vector config` tests need an image this host cannot
# pull and fail here on the untouched tree too; anything else failing fails
# the gate), frontend lint and frontend suite.
#   gate.sh <experiment id>
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$(cd "$here/../../.." && pwd)"
out="$here/../runs/$1"; mkdir -p "$out"; cd "$root"
ok=0
npm run test > "$out/gate-backend.log" 2>&1
fails="$(grep -cE '^\s+[0-9]+\) ' "$out/gate-backend.log" || true)"
other="$(grep -E '^\s+[0-9]+\) ' -A3 "$out/gate-backend.log" | grep -cE 'vector config' || true)"
pass="$(grep -E '^\s+[0-9]+ passing' "$out/gate-backend.log" | tail -1 | tr -s ' ')"
failing="$(grep -E '^\s+[0-9]+ failing' "$out/gate-backend.log" | tail -1 | tr -dc 0-9)"
echo "backend:$pass, ${failing:-0} failing (vector-config failures: $other)"
[ -n "$pass" ] && [ "${failing:-0}" -le 2 ] && [ "${failing:-0}" = "$((other/2))" -o "${failing:-0}" = 0 ] || ok=1
(cd frontend && npm run lint > "$out/gate-lint.log" 2>&1) && echo "frontend lint: ok" || { echo "frontend lint: FAILED"; ok=1; }
(cd frontend && npm test > "$out/gate-frontend.log" 2>&1) && echo "frontend: $(grep -E '^\s+Tests ' "$out/gate-frontend.log" | tr -s ' ')" || { echo "frontend tests: FAILED"; tail -30 "$out/gate-frontend.log"; ok=1; }
[ $ok = 0 ] && echo "GATE ok" || echo "GATE FAILED"
exit $ok
