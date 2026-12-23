#!/usr/bin/env bash
# Campaign tool: measure Discover through a proxy that adds a delay to every
# response, for effects a network makes visible (how previews queue).
#   measure-delayed.sh <experiment id> <label> [delay ms, default 100]
set -euo pipefail
id="$1"; label="$2"; delay="${3:-100}"
here="$(cd "$(dirname "$0")" && pwd)"; root="$(cd "$here/../../.." && pwd)"
out="$here/../runs/$id"; mkdir -p "$out"
node "$here/gzip-proxy.mjs" 3712 3710 "$delay" > /dev/null & ppid=$!
chrome="$(ls -d "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell | sort -V | tail -1)"
profile="$(mktemp -d)"
"$chrome" --remote-debugging-port=0 --user-data-dir="$profile" --no-sandbox --no-first-run --disable-background-networking \
  --host-resolver-rules="MAP *.google-analytics.com 127.0.0.1:9, MAP analytics.google.com 127.0.0.1:9, MAP *.sentry.io 127.0.0.1:9" \
  about:blank 2> "$out/chrome-delayed-$label.log" & cpid=$!
trap 'kill $cpid $ppid 2>/dev/null || true; rm -rf "$profile"' EXIT
ws=""; for _ in $(seq 1 100); do ws="$(sed -n 's/^DevTools listening on \(ws:.*\)$/\1/p' "$out/chrome-delayed-$label.log" | head -1)"; [ -n "$ws" ] && break; sleep 0.1; done
node "$root/scripts/perf/measure-pages.mjs" --cdp "$ws" --base http://127.0.0.1:3712 --cases discover,details --runs 3 --no-coverage \
  --out "$out/delayed-$label.json" > "$out/delayed-$label.md" 2> "$out/delayed-$label.err"
grep -E "cold:" "$out/delayed-$label.err"
