#!/usr/bin/env bash
# Campaign tool: (re)start the production build of this checkout on 3710 with
# the gzip proxy on 3711. Run `npm run build` first. Logs under runs/_serve/.
#   serve.sh [stop]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
log="$here/../runs/_serve"
mkdir -p "$log"
for port in 3710 3711; do
  pid="$(ss -ltnpH "sport = :$port" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1)"
  [ -n "$pid" ] && kill "$pid" && while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
done
[ "${1:-}" = stop ] && exit 0
set -a; . "$root/.env"; set +a
# After .env, whose PORT (or none: the app's default is 3000) is not the port
# the proxy below forwards to.
(cd "$root/build" && PORT=3710 setsid nohup node ./app/server.js > "$log/app.log" 2>&1 &)
setsid nohup node "$here/gzip-proxy.mjs" 3711 3710 > "$log/proxy.log" 2>&1 &
for _ in $(seq 1 120); do
  curl -fsS -o /dev/null http://127.0.0.1:3711/api/health 2>/dev/null && { echo "serving on http://127.0.0.1:3711"; exit 0; }
  sleep 0.5
done
echo "server did not come up; see $log/app.log" >&2; exit 1
