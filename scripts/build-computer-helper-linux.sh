#!/usr/bin/env bash
# Builds SwoopDive's helper for Linux (swoopdive/native/computer-helper-linux/helper, a program in Go) into
# build/computer-helper-linux/, from where both builds take it into the app (package.json, "extraResources" of "linux").
# Without it SwoopDive reads controls and clicks there, but sees no picture of the screen. Needs Go and no C library.
#   bash scripts/build-computer-helper-linux.sh [x64|arm64]     (default: this computer's processor)
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
arch="${1:-$(uname -m)}"
case "$arch" in x64|x86_64|amd64) goarch=amd64 ;; arm64|aarch64) goarch=arm64 ;; *) echo "unknown processor: $arch (x64 or arm64)" >&2; exit 2 ;; esac
command -v go >/dev/null 2>&1 || { echo "Go is needed to build the Linux helper: https://go.dev/dl/" >&2; exit 1; }
out="$root/build/computer-helper-linux/akron-linux-helper"
mkdir -p "$(dirname "$out")"
cd "$root/swoopdive/native/computer-helper-linux/helper"
CGO_ENABLED=0 GOOS=linux GOARCH="$goarch" GOFLAGS=-mod=readonly go build -trimpath -buildvcs=false -ldflags "-s -w -buildid=" -o "$out" .
chmod 755 "$out"
echo "$out"
