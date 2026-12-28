#!/bin/bash
# Apple's signature and notarization for a Mac release, on the Mac that holds the "Developer ID Application" certificate.
#
#   scripts/mac-sign-notarize.sh <X.app | X.dmg | X.zip> [--out <folder>] [--profile <name>]
#
# Takes a copy of the app, signs it from the inside out (scripts/mac-sign.js), checks every program file in it, has Apple
# look at it, staples the ticket, makes the .dmg and the .zip, does the same for the .dmg, and looks at both the way a Mac
# does that has just downloaded them. What it was given stays as it was. The result is in <folder>, "apple" beside the file.
#
# No secret is in here or passes through here. The certificate's key stays in the Keychain, and so does the sign-in to the
# notary service, under the name --profile or NOTARY_PROFILE ("apple-notary"). The owner puts it there once, and is asked
# for the password there:   xcrun notarytool store-credentials apple-notary
#
# --rehearse: everything that can be done without a certificate: signed ad hoc, nothing is sent to anybody.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."; ROOT="$PWD"; cd "$OLDPWD"
SIGN="$ROOT/scripts/mac-sign.js"; PROFILE="${NOTARY_PROFILE:-apple-notary}"; IN=""; OUT=""; REHEARSE=0
end() { echo "$*" >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }
while [[ $# -gt 0 ]]; do case "$1" in
  --out) [[ -n "${2:-}" ]] || end "--out needs a folder"; OUT="$2"; shift 2 ;;
  --profile) [[ -n "${2:-}" ]] || end "--profile needs a name"; PROFILE="$2"; shift 2 ;;
  --rehearse) REHEARSE=1; shift ;;
  -*) end "unknown: $1" ;;
  *) [[ -z "$IN" ]] || end "one file at a time"; IN="${1%/}"; shift ;;
esac; done
[[ -n "$IN" ]] || end "usage: scripts/mac-sign-notarize.sh <X.app | X.dmg | X.zip> [--out <folder>] [--profile <name>] [--rehearse]"
[[ -e "$IN" ]] || end "$IN is not there"
[[ "$(uname -s)" == Darwin ]] || end "Only a Mac can do this."
IN="$(cd "$(dirname "$IN")" && pwd -P)/$(basename "$IN")"

if [[ $REHEARSE -eq 1 ]]; then ID=-; ADHOC=--adhoc; echo "A rehearsal: signed ad hoc, and nothing is sent to Apple. Not for publishing."
else
  ADHOC=; FOUND="$(node "$SIGN" identity)" || exit 1; ID="${FOUND%% *}"; echo "Certificate: ${FOUND#* }"
  WHY="$(xcrun notarytool history --keychain-profile "$PROFILE" 2>&1 >/dev/null)" || end "Apple's notary service did not take the sign-in \"$PROFILE\" from the Keychain: ${WHY:0:600}
The owner stores it once with: xcrun notarytool store-credentials $PROFILE"
fi

OUT="${OUT:-$(dirname "$IN")/$([[ $REHEARSE -eq 1 ]] && echo rehearsal || echo apple)}"; mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd -P)"
WORK="$(mktemp -d "$OUT/.work.XXXXXX")"; DISK=""
clean() { [[ -z "$DISK" ]] || hdiutil detach "$DISK" -quiet || hdiutil detach "$DISK" -force -quiet || true; case "$WORK" in "$OUT"/.work.??????) rm -rf "$WORK" ;; esac; }
trap clean EXIT

# The app out of a disk image or an archive, or beside it: $1 the file, $2 an empty folder for the copy. Says where it is.
take() {
  local from="$1"
  case "$1" in
    *.dmg) from="$WORK/disk"; mkdir -p "$from"; WHY="$(hdiutil attach "$1" -readonly -nobrowse -noautoopen -mountpoint "$from" 2>&1)" || end "$1 could not be opened: $WHY"; DISK="$from" ;;
    *.zip) from="$(mktemp -d "$WORK/unzipped.XXXXXX")"; ditto -x -k "$1" "$from" ;;
    *.app) ;;
    *) end "$1: an .app, a .dmg or a .zip is expected" ;;
  esac
  if [[ "$from" != *.app ]]; then
    local all=("$from"/*.app); [[ ${#all[@]} -eq 1 && -d "${all[0]}" && ! -L "${all[0]}" ]] || end "$1: one app is expected in it"; from="${all[0]}"
  fi
  TAKEN="$2/$(basename "$from")"; mkdir -p "$2"; ditto "$from" "$TAKEN"
  if [[ -n "$DISK" ]]; then hdiutil detach "$DISK" -quiet || hdiutil detach "$DISK" -force -quiet; DISK=""; fi
}

# Sends a file to the notary service and waits. The log is always read: it can hold warnings when all went well.
notarize() {
  local answer id status
  answer="$(caffeinate -i xcrun notarytool submit "$1" --keychain-profile "$PROFILE" --wait --output-format json)" || true
  id="$(plutil -extract id raw -o - - <<<"$answer" 2>/dev/null)" || end "Apple's notary service gave no answer: ${answer:-nothing}"
  status="$(plutil -extract status raw -o - - <<<"$answer" 2>/dev/null)" || status="no result yet"
  echo "  $(basename "$1"): $status (submission $id)"
  if xcrun notarytool log "$id" --keychain-profile "$PROFILE" "$OUT/notary-$(basename "$1").json" >/dev/null 2>&1; then node "$SIGN" problems <"$OUT/notary-$(basename "$1").json" || true; else echo "  its log is not there yet: xcrun notarytool log $id --keychain-profile $PROFILE"; fi
  [[ "$status" == Accepted ]] || end "Apple did not accept $(basename "$1"). Nothing was published, and what you gave is as it was."
}
staple() { xcrun stapler staple -q "$1" || { sleep 15; xcrun stapler staple -q "$1"; }; xcrun stapler validate -q "$1"; echo "  the ticket is in $(basename "$1")"; }
# What a Mac says about an app or an image that it has never seen.
judge() {
  local said ok=0
  if [[ "$1" == *.app ]]; then codesign --verify --deep --strict "$1"; said="$(spctl -a -vv "$1" 2>&1)" || ok=1
  else codesign --verify --strict "$1"; said="$(spctl -a -vv -t open --context context:primary-signature "$1" 2>&1)" || ok=1; fi
  sed 's/^/  /' <<<"$said"; [[ $ok -eq 0 && "$said" == *"source=Notarized Developer ID"* ]] || end "macOS would not open $(basename "$1") without a question."
}

step "Signing a copy of $(basename "$IN")"
[[ $REHEARSE -eq 1 ]] || echo "  macOS may ask for the password of your Keychain, once. \"Always Allow\" keeps it from asking for every file."
take "$IN" "$WORK/app"; APP="$TAKEN"
node "$SIGN" sign "$APP" "$ID"
node "$SIGN" check "$APP" $ADHOC || end "The app is not in order, so nothing was sent to Apple."
if [[ $REHEARSE -eq 0 ]]; then
  step "Apple looks at the app"
  ditto -c -k --keepParent "$APP" "$WORK/$(basename "$APP" .app).zip"; notarize "$WORK/$(basename "$APP" .app).zip"; staple "$APP"; judge "$APP"
fi

step "The files for the release"
mkdir "$WORK/files"; FILES=(); while IFS= read -r f; do FILES+=("$f"); done < <(node "$SIGN" pack "$APP" "$WORK/files"); [[ ${#FILES[@]} -gt 0 ]] || end "No .dmg and no .zip was made."
for f in "${FILES[@]}"; do case "$f" in *.dmg)
  if [[ $REHEARSE -eq 0 ]]; then node "$SIGN" sign "$f" "$ID"; step "Apple looks at $(basename "$f")"; notarize "$f"; staple "$f"; judge "$f"; fi ;;
esac; done
node "$SIGN" finish "$WORK/files"

step "What is in them, looked at once more"
for f in "${FILES[@]}"; do
  take "$f" "$(mktemp -d "$WORK/look.XXXXXX")"; echo "  $(basename "$f")"; node "$SIGN" check "$TAKEN" $ADHOC || end "$(basename "$f") is not in order."
  if [[ $REHEARSE -eq 0 ]]; then xcrun stapler validate -q "$TAKEN"; judge "$TAKEN"; fi
done
for f in "${FILES[@]}"; do mv -f "$f" "$OUT/"; done
for f in "$WORK/files"/*.yml; do case "$(basename "$f")" in latest*.yml) mv -f "$f" "$OUT/" ;; esac; done
step "Ready in $OUT"
for f in "${FILES[@]}"; do (cd "$OUT" && shasum -a 256 "$(basename "$f")"); done
