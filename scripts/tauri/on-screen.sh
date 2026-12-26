#!/bin/sh
# Runs a command where windows can open. Linux machines without a screen get one that only exists in memory, with a session
# bus (the single-instance check of the shell needs it) and a small window manager; elsewhere the command runs as it is.
#   sh scripts/tauri/on-screen.sh node scripts/tauri/self-check.js <program>
if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
  exec xvfb-run -a -s '-screen 0 1600x1000x24' dbus-run-session -- sh -c 'openbox >/dev/null 2>&1 & exec "$@"' sh "$@"
fi
exec "$@"
