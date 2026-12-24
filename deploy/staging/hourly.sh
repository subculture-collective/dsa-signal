#!/usr/bin/env bash
# Runs once an hour on the staging server: deletes expired rows, and loads the newest signed
# policy snapshot whose start time has passed. Prints only what it did, never a policy or a row.
set -euo pipefail
snapshots=$(realpath "${1:?usage: hourly.sh <folder with snapshots from the membership service>}")
cd "$(dirname "$0")/../.."
compose() { deploy/staging/compose.sh "$@" </dev/null; }

compose exec -T control-db psql -U control_retention -d control --no-psqlrc -q -o /dev/null -v ON_ERROR_STOP=1 \
  -c 'BEGIN' -c 'SELECT oidc.cleanup_expired(clock_timestamp())' \
  -c "SELECT control_plane.cleanup_expired(clock_timestamp() - interval '90 days')" -c 'COMMIT'

# A snapshot's file name is its start time in UTC. Chat refuses to load the same snapshot twice.
now=$(date -u +%Y%m%dT%H%M%SZ)
newest=
for file in "$snapshots"/*.jws; do
  name=$(basename "$file" .jws)
  [[ $name > $now ]] || newest=$name
done
[[ $newest ]] || { echo "no policy snapshot has started yet" >&2; exit 1; }
loaded=secrets/staging/loaded-snapshot
[[ $newest != "$(cat "$loaded" 2>/dev/null || true)" ]] || exit 0
compose --progress quiet run --rm -T --no-deps -v "$snapshots/$newest.jws:/run/policy.jws:ro" \
  api sh /usr/local/bin/local-api-entrypoint.sh refresh-policy /run/policy.jws
echo "$newest" >"$loaded"
echo "loaded policy snapshot $newest"
