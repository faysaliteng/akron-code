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
# and these need it through one of their helpers
for h in "$TO"/test/helpers/*.js; do grep -qE "require\('\.\./\.\./(app|bench|tiny)/" "$h" || continue; n="$(basename "$h" .js)"; for t in "$TO"/test/swoopdive-*.test.js; do if grep -q "require('\./helpers/$n')" "$t"; then rm -f "$t"; fi; done; rm -f "$h"; done
# The macOS helper is built one folder higher here (scripts/build-computer-helper.sh): without this the tests that ask it would not find it and skip themselves.
for t in "$TO"/test/swoopdive-*.test.js; do perl -pi -e "s/__dirname, '\.\.', 'build', 'computer-helper'/__dirname, '..', '..', 'build', 'computer-helper'/g" "$t"; done
# They talk to it in its pretend mode (--play). The only one that starts it for real does so where it is wanted, and not on the computer of whoever runs the tests.
REAL="(1.23.0 refused both)', { skip: !built }"; grep -qF "$REAL" "$TO/test/swoopdive-ready.test.js" || { echo "swoopdive-ready.test.js has changed: the test that starts the helper for real is not found any more" >&2; exit 1; }
REAL="$REAL" perl -pi -e 's/\Q$ENV{REAL}\E/(1.23.0 refused both)\x27, { skip: !built || !process.env.AKRON_HELPER_FOR_REAL }/' "$TO/test/swoopdive-ready.test.js"
if [ "${WITH_VOICE:-}" = 1 ]; then # only when it is asked for: Akron has a wake name and a talk of its own, tested apart from the engine
# Its voice: hearing, the wake name, the natural voices and the list of speech models with their checksums. What is Akron's own stands in electron/voice/ itself.
VOICE="$TO/../electron/voice/lib"; mkdir -p "$VOICE"; for f in ears hear words letters names one-ear spotter models unpack mouth indian-voices near own-voice sounds accent; do cp "$FROM/app/lib/$f.js" "$VOICE/$f.js"; done
swap() { grep -qF "$2" "$VOICE/$1" || { echo "$1 has changed: \"$2\" is not in it any more" >&2; exit 1; }; FROM_TEXT="$2" TO_TEXT="$3" perl -0pi -e 's/\Q$ENV{FROM_TEXT}\E/$ENV{TO_TEXT}/g' "$VOICE/$1"; }
swap words.js "[path.join(__dirname, '..', 'core', 'src', 'language.js'), path.join(__dirname, '..', '..', 'src', 'language.js')].find((f) => fs.existsSync(f))" "path.join(__dirname, '..', '..', '..', 'swoopdive', 'src', 'language.js')"
swap words.js "const fs = require('fs'); const path = require('path');" "const path = require('path');"
swap words.js "return BYES.has(flat(text)) || BYES.has(t);" "return BYED.has(flat(text)) || BYED.has(t);"
swap words.js "const isBye = (text) =>" "const BYED = new Set([...BYES].map(flat)); // the way they are compared: \"tschüss\" is \"tschuss\"
const isBye = (text) =>"
swap ears.js "const { heard } = require('./quick');" "const heard = () => ''; /* simple commands that need no AI are SwoopDive's own; here every sentence is one for the chat */"
swap ears.js "hangs } = require('./words');" "hangs } = require('../call');"
swap accent.js "require('../../src/language')" "require('../../../swoopdive/src/language')"
swap accent.js "apart } = require('./words');" "apart } = require('../call');"
swap models.js "require('../../src/first-file')" "require('../../../swoopdive/src/first-file')"
swap models.js "or a newer SwoopDive." "or a newer Akron Code."
swap models.js "your own name for SwoopDive:" "the name you call:"
if grep -nE "require\\('\\.\\./\\.\\./(src|app)/" "$VOICE"/*.js; then echo "the lines above reach for a file that lies elsewhere here: add a swap for them" >&2; exit 1; fi
fi
# The whole macOS helper: each of its source files. Its Info.plist is Akron's own, with a name of its own for macOS.
for f in "$TO"/../native/computer-helper/*.swift; do [ -f "$FROM/native/computer-helper-mac/$(basename "$f")" ] || rm -f "$f"; done
cp "$FROM"/native/computer-helper-mac/*.swift "$TO/../native/computer-helper/"
echo "SwoopDive $(node -p "require('$FROM/package.json').version") ($(git -C "$FROM" rev-parse --short HEAD)) is in $TO"
