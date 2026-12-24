#!/usr/bin/env bash
# Brings the SwoopDive engine of its own repository (github.com/faysaliteng/swoopdive) into swoopdive/ and its macOS
# helper into native/computer-helper/. That repository leads: a fault in the engine is mended there and comes here with this.
#   bash scripts/sync-swoopdive.sh ../swoopdive
set -euo pipefail
FROM="${1:?the folder of the swoopdive repository}"; TO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/swoopdive"
[ -f "$FROM/src/live-loop.js" ] || { echo "no SwoopDive in $FROM" >&2; exit 1; }
for part in src providers bin native/computer-helper-win native/computer-helper-linux test/helpers; do mkdir -p "$TO/$part"; rsync -a --delete "$FROM/$part/" "$TO/$part/"; done
cp "$FROM/index.js" "$FROM/package.json" "$FROM/LICENSE.md" "$TO/" # its MIT licence stays with it
# The engine's tests; those of SwoopDive's own app, its scripts and its papers stay there.
rsync -a --delete --include='swoopdive-*.test.js' --include='windows-live.js' --include='hands.html' --include='helpers/***' --exclude='*' "$FROM/test/" "$TO/test/"
rm -f "$TO/test/swoopdive-name.test.js" "$TO/test/swoopdive-package.test.js" # its own name, and its npm package
for t in "$TO"/test/swoopdive-*.test.js; do if grep -q "require('\.\./\(app\|bench\)/" "$t"; then rm -f "$t"; fi; done # these need its own app
cp "$FROM/native/computer-helper-mac/AkronComputerHelper.swift" "$TO/../native/computer-helper/AkronComputerHelper.swift"
echo "SwoopDive $(node -p "require('$FROM/package.json').version") ($(git -C "$FROM" rev-parse --short HEAD)) is in $TO"
