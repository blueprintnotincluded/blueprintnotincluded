#!/usr/bin/env bash
# Campaign tool: the charter's measurement. Loads the pages of the report's
# results table from the local production build (serve.sh) in a local headless
# Chrome, through scripts/perf/measure-pages.mjs, and prints the campaign
# metric: cold first-visit KB transferred, summed over discover, details and
# editor-large (median of the runs for each).
#   measure.sh <experiment id> [extra measure-pages arguments]
set -euo pipefail
id="$1"; shift
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
out="$here/../runs/$id"
mkdir -p "$out"
n=1; while [ -e "$out/pages-$n.json" ]; do n=$((n+1)); done
chrome="$(ls -d "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell | sort -V | tail -1)"
profile="$(mktemp -d)"
# The script downloads are part of a visit and are measured; the hosts that
# record a visit are unreachable, so a measurement never lands in the site's
# Analytics or Sentry.
"$chrome" --remote-debugging-port=0 --user-data-dir="$profile" --no-sandbox --no-first-run --disable-background-networking \
  --disable-component-update --disable-sync --metrics-recording-only \
  --host-resolver-rules="MAP *.google-analytics.com 127.0.0.1:9, MAP analytics.google.com 127.0.0.1:9, MAP *.ingest.sentry.io 127.0.0.1:9, MAP *.sentry.io 127.0.0.1:9, MAP stats.g.doubleclick.net 127.0.0.1:9" \
  about:blank 2> "$out/chrome-$n.log" &
cpid=$!
trap 'kill $cpid 2>/dev/null || true; rm -rf "$profile"' EXIT
ws=""
for _ in $(seq 1 100); do
  ws="$(sed -n 's/^DevTools listening on \(ws:.*\)$/\1/p' "$out/chrome-$n.log" | head -1)"
  [ -n "$ws" ] && break; sleep 0.1
done
[ -n "$ws" ] || { echo "chrome did not start" >&2; exit 1; }
# Previews render once and are stored; a visitor almost always reads a stored
# one (23 renders in 9,728 requests in the report). Ask for the first two
# pages' worth before timing anything, so a render never lands in a measured load.
node "$here/warm-previews.mjs" http://127.0.0.1:3711 > "$out/warm-$n.log"
node "$root/scripts/perf/measure-pages.mjs" --cdp "$ws" --base http://127.0.0.1:3711 \
  --cases discover,details,editor-large,editor-empty --runs 3 --no-coverage \
  --out "$out/pages-$n.json" "$@" > "$out/pages-$n.md" 2> "$out/pages-$n.err" || { tail -20 "$out/pages-$n.err" >&2; exit 1; }
node "$here/metric.mjs" "$out/pages-$n.json" | tee "$out/metric-$n.txt"
