#!/usr/bin/env bash
# The shell of the steps in .github/workflows/rust-builds.yml: runs the step's own script as GitHub would, and when it
# fails writes the lines that say why as an annotation, which everybody sees on the page of the run without signing in.
#   shell: bash scripts/tauri/step.sh {0}
said=$(mktemp); script=$1
bash --noprofile --norc -eo pipefail "$script" 2>&1 | tee "$said"
code=${PIPESTATUS[0]}
if [ "$code" != 0 ]; then
  what=$(grep -v '^[[:space:]]*\(#.*\)\{0,1\}$' "$script" | head -1 | cut -c1-120)
  why=$(grep -aE '^(FAIL|error(\[|:)|Error)|✖|[A-Za-z]*Error:|panicked|not ok|failed|cannot|ended with' "$said" | grep -avE '^::|0 failed' | awk '!seen[$0]++' | head -14 | cut -c1-400)
  [ -n "$why" ] || why=$(tail -15 "$said" | cut -c1-400)
  text=$(printf '%s (ended with %s)\n%s' "$what" "$code" "$why" | sed -e 's/%/%25/g' -e 's/\r//g' | awk 'NR > 1 { printf "%%0A" } { printf "%s", $0 }')
  echo "::error::$text"
fi
rm -f "$said"
exit "$code"
