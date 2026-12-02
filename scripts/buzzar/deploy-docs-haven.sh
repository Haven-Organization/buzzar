#!/bin/sh
# Builds the developer docs for https://haven.software/buzzar/docs/ and uploads them to the Haven website's server.
# The haven-site repo's own deploy leaves /buzzar/docs/ alone, so the two deploy independently.
#
# The destination is not kept in the repository: set BUZZAR_DOCS_DEST, or put
# BUZZAR_DOCS_DEST=host:/path/ in .deploy.env at the repository root (git ignores it).
# Usage: scripts/buzzar/deploy-docs-haven.sh [--no-build]
set -eu

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT="$ROOT/dist-docs-haven"
if [ -z "${BUZZAR_DOCS_DEST:-}" ] && [ -f "$ROOT/.deploy.env" ]; then
  BUZZAR_DOCS_DEST=$(sed -n 's/^BUZZAR_DOCS_DEST=//p' "$ROOT/.deploy.env" | tail -n1)
fi
DEST=${BUZZAR_DOCS_DEST:?"set BUZZAR_DOCS_DEST, or add it to .deploy.env"}

cd "$ROOT"
if [ "${1:-}" != "--no-build" ]; then
  DOCS_BASE=/buzzar/docs/ DOCS_OUT=../dist-docs-haven yarn -s docs:build
fi

rsync -rlt --delete --chmod=D755,F644 "$OUT/" "$DEST"
echo "deployed $(du -sh "$OUT" | cut -f1) of docs to $DEST"
