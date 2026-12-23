#!/usr/bin/env bash
# Smallest useful deploy script: a git checkout run by Docker Compose.
# ship runs it on the server as root, with RELEASE_SHA set by deploy.env.
set -euo pipefail

APP=/srv/my-project                         # a clone that can fetch from origin
STATE=/var/lib/my-project/deployed-sha      # deploy.deployedShaFile

cd "$APP"
git fetch --quiet origin
git checkout --quiet --detach "$RELEASE_SHA"
docker compose up --detach --build --wait

mkdir -p "$(dirname "$STATE")"
echo "$RELEASE_SHA" > "$STATE"
echo "deploy complete: $RELEASE_SHA"         # deploy.success; must come last
