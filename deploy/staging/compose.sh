#!/usr/bin/env bash
# Runs a Docker Compose command on the staging stack, for example `deploy/staging/compose.sh ps`.
set -euo pipefail
cd "$(dirname "$0")/../.."
exec docker compose -p dsaslate-chat-staging \
  --env-file deploy/locks/images.env --env-file secrets/staging/suite.env --env-file deploy/staging/.env \
  -f deploy/local/compose.yaml -f deploy/staging/compose.yaml --profile full "$@"
