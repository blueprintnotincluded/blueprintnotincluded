#!/bin/bash
# Prove last night's backup restores: stream the newest archive from R2 into a
# throwaway mongo:8.2.12 container, compare collection counts with the live
# database, tear it all down. The archive streams from R2 without touching the
# disk, but the restored copy does land on it: in the throwaway's two anonymous
# volumes (the mongo image declares /data/db and /data/configdb), which the
# teardown removes with it. Exit status is the verdict.
#
#   restore-drill.sh [production] [daily|weekly|monthly]
#
# Run it once after the first nightly backup, and again whenever the backup
# image, the exclusions or the retention change. Takes a minute or two; the
# live stack is untouched (the throwaway mongo joins the project's compose
# network under its own name so the backup image can reach it, and is removed
# on exit either way).
#
# Tolerance: a count may be lower in the archive than live by up to
# DRILL_TOLERANCE_PERCENT (default 5), since the site keeps writing after the
# dump. Excluded collections (previewimages) are expected to be absent from a
# daily or weekly archive and present in a monthly one. A monthly archive is
# weeks old, so run that drill with a wider tolerance if the site has grown.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
compose="$here/compose.sh"
root=${BPNI_ROOT:-/srv/bpni}
project=${1:-production}
kind=${2:-daily}
case "$kind" in daily|weekly|monthly) ;; *) echo "archive kind must be daily, weekly or monthly" >&2; exit 64 ;; esac
db=blueprintnotincluded
tolerance=${DRILL_TOLERANCE_PERCENT:-5}

envfile="$root/$project/.env"
# Empty when the variable is not in the file: grep's "no match" status must
# not end the script under set -e (it did, silently, for the defaulted
# BACKUP_EXCLUDE_COLLECTIONS). An unreadable file is still fatal.
getenv() {
  local out
  out=$(grep -E "^$1=" "$envfile") || [ $? -eq 1 ] || { echo "cannot read $envfile" >&2; exit 66; }
  printf '%s\n' "$out" | tail -n1 | cut -d= -f2- | tr -d '"'
}
project_name=$(getenv COMPOSE_PROJECT_NAME)
[ -n "$project_name" ] || { echo "COMPOSE_PROJECT_NAME is not set in $envfile" >&2; exit 65; }
root_pw=$(getenv MONGO_ROOT_PASSWORD)
bucket=$(getenv R2_BUCKET); bucket=${bucket:-bpni-backups}
remote="r2:${bucket}/${project_name}"
excluded=$(getenv BACKUP_EXCLUDE_COLLECTIONS); excluded=${excluded:-previewimages}
network="${project_name}_default"
drill="${project_name}-restore-drill"

cleanup() {
  # -v takes the anonymous volumes with the container. Without it every drill
  # left its restored copy behind: 14 volumes, 8 GB, the root disk at 86 % and
  # a failed monthly drill by 2026-12-06.
  docker rm -f -v "$drill" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

run() {
  "$compose" "$project" --profile backup run --rm --no-deps -T backup "$@"
}

echo "== newest $kind archive in $remote/$kind/"
newest=$(run rclone lsf --format "p" --files-only "$remote/$kind/" | sort | tail -n1)
[ -n "$newest" ] || { echo "no archive found under $remote/$kind/" >&2; exit 1; }
echo "   $newest"

echo "== starting throwaway mongo ($drill on $network)"
# No --rm: a mongod that dies mid-restore would take its logs and exit state
# with it, and those are what say why (failed() below). The trap removes it.
docker run -d --name "$drill" --network "$network" --memory 768m \
  mongo:8.2.12 mongod --wiredTigerCacheSizeGB 0.25 >/dev/null
for _ in $(seq 1 30); do
  if docker exec "$drill" mongosh --quiet --eval "db.adminCommand('ping').ok" 2>/dev/null | grep -q 1; then break; fi
  sleep 2
done

# A failed restore says why before the trap tears the evidence down: the
# throwaway's state (an OOM kill under its 768 MB limit shows here), the end
# of its log, and the root disk. The 2026-12-06 monthly failure logged only a
# blank line.
failed() {
  echo "== $1; the throwaway mongo at that point:" >&2
  docker inspect --format '   state={{.State.Status}} exit={{.State.ExitCode}} oomKilled={{.State.OOMKilled}} {{.State.Error}}' \
    "$drill" >&2 2>/dev/null || echo "   (no container)" >&2
  docker logs --tail 20 "$drill" 2>&1 | sed 's/^/   /' >&2 || true
  df -h / 2>&1 | sed 's/^/   /' >&2 || true
  echo "== restore drill FAILED ($newest)" >&2
  exit 1
}

echo "== streaming it into the throwaway mongo"
# pipefail: a download cut short fails the step even if mongorestore accepted
# what arrived.
run bash -c "set -o pipefail; rclone cat '$remote/$kind/$newest' \
  | mongorestore --uri='mongodb://$drill:27017' --nsInclude='$db.*' --drop --gzip --archive --quiet" \
  || failed "restore FAILED"

# Collection counts from a mongo container. The live one needs the root
# password: `-e MONGO_PW` with no value copies it from this process's
# environment into the exec, and the mongosh script authenticates with
# process.env.MONGO_PW itself, so the password is in no argument list on the
# host or in the container.
counts() {
  # $1: container, $2: "root" for the authenticated live mongo, "" for the drill
  if [ "$2" = root ]; then
    MONGO_PW="$root_pw" docker exec -e MONGO_PW "$1" mongosh --quiet --eval \
      'db.getSiblingDB("admin").auth("root", process.env.MONGO_PW); db = db.getSiblingDB("'"$db"'");
       db.getCollectionNames().sort().forEach(c => print(c + " " + db.getCollection(c).estimatedDocumentCount()))'
  else
    docker exec "$1" mongosh --quiet "$db" --eval \
      'db.getCollectionNames().sort().forEach(c => print(c + " " + db.getCollection(c).estimatedDocumentCount()))'
  fi
}
live_container="$("$compose" "$project" ps -q mongo)"
live=$(counts "$live_container" root)
restored=$(counts "$drill" "")

# What the throwaway mongo actually used, for the memory notes in the runbook
# (its limit is 768 MB on a 4 GB box shared with staging). Informational only.
echo "== drill container usage"
timeout 20 docker stats --no-stream --format '   mem {{.MemUsage}}  cpu {{.CPUPerc}}' "$drill" \
  || echo "   (docker stats unavailable; the verdict below stands)"

echo "== collection counts (live -> restored)"
status=0
while read -r name live_n; do
  [ -n "$name" ] || continue
  restored_n=$(echo "$restored" | awk -v n="$name" '$1==n {print $2}')
  if [ "$kind" != monthly ] && echo ",$excluded," | grep -q ",$name,"; then
    if [ -z "$restored_n" ]; then
      printf '   %-28s %8s -> %8s  excluded, as configured\n' "$name" "$live_n" "-"
    else
      printf '   %-28s %8s -> %8s  UNEXPECTED: excluded collection is in the archive\n' "$name" "$live_n" "$restored_n"
      status=1
    fi
    continue
  fi
  if [ -z "$restored_n" ]; then
    if [ "$live_n" = 0 ]; then
      printf '   %-28s %8s -> %8s  ok (empty live collection, not in the archive)\n' "$name" "$live_n" "-"
    else
      printf '   %-28s %8s -> %8s  MISSING\n' "$name" "$live_n" "-"
      status=1
    fi
    continue
  fi
  floor=$(( live_n * (100 - tolerance) / 100 ))
  if [ "$restored_n" -ge "$floor" ]; then
    printf '   %-28s %8s -> %8s  ok\n' "$name" "$live_n" "$restored_n"
  else
    printf '   %-28s %8s -> %8s  SHORT (more than %s%% below live)\n' "$name" "$live_n" "$restored_n" "$tolerance"
    status=1
  fi
done <<< "$live"

if [ "$status" = 0 ]; then
  echo "== restore drill PASSED ($newest)"
else
  echo "== restore drill FAILED ($newest)" >&2
fi
exit "$status"
