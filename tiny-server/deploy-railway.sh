#!/usr/bin/env bash
# Deploy the Akron Tiny server to Railway from a clean staging folder (needs `railway login` and
# `railway link` done once). Usage: tiny-server/deploy-railway.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/tiny-server" "$STAGE/electron"
cp "$ROOT"/tiny-server/{server.mjs,train.mjs,package.json,package-lock.json} "$STAGE/tiny-server/"
cp "$ROOT"/electron/{tiny-router.js,tiny-memory.js,tiny-dataset.js,tiny-cases.jsonl} "$STAGE/electron/"
cp "$ROOT/tiny-server/Dockerfile" "$STAGE/Dockerfile"
cp "$ROOT/tiny-server/railway.json" "$STAGE/railway.json"
cd "$ROOT/tiny-server" && railway up "$STAGE" --path-as-root --detach
