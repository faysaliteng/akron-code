#!/usr/bin/env bash
# Item 46o: a clean public export of Akron Code's source.
#   bash scripts/release/export-public.sh <empty-or-new-folder> [ref]
# Takes only files git tracks at <ref> (default HEAD), so untracked secrets such as
# website/deploy/.deploy.env can never be in it, then leaves out every path listed in
# scripts/release/public-exclude.txt (the server, release plumbing, live probes, internal notes).
# The private repository and its history are not touched.
set -euo pipefail
OUT="${1:?usage: export-public.sh <folder> [ref]}"
REF="${2:-HEAD}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
if [ -e "$OUT" ] && [ -n "$(ls -A "$OUT" 2>/dev/null)" ]; then echo "export-public: $OUT is not empty" >&2; exit 1; fi
mkdir -p "$OUT"
cd "$ROOT"
# A folder line ("website/") excludes everything under it; a file or glob line excludes that.
ARGS=()
while IFS= read -r p; do
  case "$p" in ''|'#'*) continue ;; */) ARGS+=(":(exclude,glob)${p}**") ;; *) ARGS+=(":(exclude,glob)${p}") ;; esac
done < scripts/release/public-exclude.txt
git archive --format=tar "$REF" -- . "${ARGS[@]}" | tar -x -C "$OUT"
echo "export-public: $(cd "$OUT" && find . -type f | wc -l | tr -d ' ') files from $(git rev-parse --short "$REF") in $OUT"
