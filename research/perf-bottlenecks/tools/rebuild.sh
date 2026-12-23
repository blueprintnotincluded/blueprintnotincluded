#!/usr/bin/env bash
# Campaign tool: production build of the working tree, then serve it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$(cd "$here/../../.." && pwd)"
mkdir -p "$here/../runs/_serve"
"$here/serve.sh" stop
(cd "$root" && npm run build > "$here/../runs/_serve/build.log" 2>&1) || { tail -40 "$here/../runs/_serve/build.log" >&2; exit 1; }
"$here/serve.sh"
