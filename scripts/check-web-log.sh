#!/usr/bin/env bash
# check-web-log.sh <image>: the web image must log requests without their query string or referrer, which can hold sign-in codes.
set -euo pipefail

log=$(docker run --rm --network none --entrypoint sh "$1" -c '
  nginx
  for path in "/?code=log-probe" "/missing?code=log-probe"; do
    curl -s -o /dev/null -e "http://localhost/?code=log-probe" "http://localhost$path"
  done
  nginx -s quit
  sleep 1' 2>&1)

for expected in '"GET /index.html" 200' '"GET /missing" 404'; do
  grep -qF "$expected" <<<"$log" || { echo "Missing from the web image's log: $expected" >&2; exit 1; }
done
if grep -q log-probe <<<"$log"; then
  echo "The web image's log contains a query string or referrer" >&2
  exit 1
fi
