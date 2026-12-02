#!/bin/sh
# Builds Buzzar (app + docs at /docs) and uploads it to https://buzzar.haven.software.
# The server needs the headers described in docs/guides/self-hosting.md.
#
# The destination is not kept in the repository: set BUZZAR_APP_DEST, or put
# BUZZAR_APP_DEST=host:/path/ in .deploy.env at the repository root (git ignores it).
# Usage: scripts/buzzar/deploy-haven-app.sh [--no-build]
set -eu

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
if [ -z "${BUZZAR_APP_DEST:-}" ] && [ -f "$ROOT/.deploy.env" ]; then
  BUZZAR_APP_DEST=$(sed -n 's/^BUZZAR_APP_DEST=//p' "$ROOT/.deploy.env" | tail -n1)
fi
DEST=${BUZZAR_APP_DEST:?"set BUZZAR_APP_DEST, or add it to .deploy.env"}

cd "$ROOT"
if [ "${1:-}" != "--no-build" ]; then
  yarn -s vite build
  yarn -s docs:build
fi

# Local world previews (public/gltf/test/_tmp-*) are dev-only and large; source maps aren't needed in public.
# Earlier builds' hashed chunks in assets/ stay (P = protect from --delete) for a week: someone with the app open on the
# previous build loads views they haven't loaded yet from them, and a missing one was a blank white screen.
rsync -rlt --delete --filter 'P /assets/**' --chmod=D755,F644 --exclude 'gltf/test/_tmp-*' --exclude '*.map' dist/ "$DEST"
HOST=${DEST%%:*}
DIR=${DEST#*:}
ssh "$HOST" "find '${DIR%/}/assets' -type f -mtime +7 -delete"
echo "deployed to $DEST"
