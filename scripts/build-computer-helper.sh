#!/usr/bin/env bash
# Builds the macOS Computer Use helper (native/computer-helper/AkronComputerHelper.swift)
# into build/computer-helper/akron-computer-helper, which electron-builder packs as
# Contents/Resources/computer-helper/akron-computer-helper (package.json mac.extraResources).
#
# Universal (arm64 + x86_64) when both slices build, else the host architecture.
# Ad-hoc signed here; scripts/harden-fuses.js re-signs it with the app's identity.
# Not macOS, or no swiftc: prints a note and exits 0 — the app then uses its JXA path.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/native/computer-helper/AkronComputerHelper.swift"
MORE=("$ROOT/native/computer-helper/OneWindow.swift" "$ROOT/native/computer-helper/Record.swift" "$ROOT/native/computer-helper/Shoot.swift" "$ROOT/native/computer-helper/Line.swift")
PLIST="$ROOT/native/computer-helper/Info.plist" # its own name for macOS (see there); codesign takes the identifier from it
OUT_DIR="$ROOT/build/computer-helper"
OUT="$OUT_DIR/akron-computer-helper"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[computer-helper] not macOS: skipped (Windows/Linux use UI Automation / AT-SPI)"
  exit 0
fi
if ! command -v swiftc >/dev/null 2>&1; then
  echo "[computer-helper] swiftc not found (install Xcode Command Line Tools): skipped, the app falls back to JXA"
  exit 0
fi

mkdir -p "$OUT_DIR"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/akron-helper.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

# ScreenCaptureKit is weak-linked: the binary still loads on macOS 11/12.0, where `watch_start` answers "unsupported".
FLAGS=(-O -whole-module-optimization -swift-version 5 -framework AppKit -framework ApplicationServices -framework Carbon -framework CoreMedia -framework CoreVideo -framework Vision -Xlinker -weak_framework -Xlinker ScreenCaptureKit
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$PLIST")
# Of several files only the one named main.swift may hold the program itself; compiled as one module, so nothing gets slower.
cp "$SRC" "$TMP/main.swift"
slices=()
for arch in arm64 x86_64; do
  if swiftc "${FLAGS[@]}" -target "${arch}-apple-macos11" "$TMP/main.swift" "${MORE[@]}" -o "$TMP/helper-$arch" 2>"$TMP/err-$arch.txt"; then
    slices+=("$TMP/helper-$arch")
  else
    echo "[computer-helper] $arch slice did not build:"; sed 's/^/  /' "$TMP/err-$arch.txt" | head -20
  fi
done
if [[ ${#slices[@]} -eq 0 ]]; then
  echo "[computer-helper] build failed" >&2
  exit 1
fi
if [[ ${#slices[@]} -gt 1 ]]; then
  lipo -create "${slices[@]}" -output "$OUT"
else
  cp "${slices[0]}" "$OUT"
fi
chmod 755 "$OUT"
codesign --force --sign - "$OUT" >/dev/null 2>&1 || true
echo "[computer-helper] built $OUT ($(lipo -archs "$OUT" 2>/dev/null || echo host)) version $("$OUT" --version)"
