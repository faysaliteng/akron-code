'use strict';
// ---- akron-bg: servers that outlive the command that started them -------------
//
// A subscription CLI (Antigravity, Claude Code, Codex) runs shell commands with
// its own tool, and that tool ends the command's whole process group when the
// command returns. So `npm start &` died at once: the agent could never open the
// app it had just built, gave up on the visual check, and opened a file:// page.
//
// `akron-bg` is a tiny helper on the CLI's PATH. It starts the command in its
// own session (so the CLI's clean-up does not reach it), keeps a pid file and a
// log, and Akron stops everything it started when the app quits.
//
//   akron-bg start web -- npm start      start (or report it is already running)
//   akron-bg logs web                    last lines of its output
//   akron-bg stop web                    stop it
//   akron-bg list                        what is running
//
// POSIX only (macOS, Linux). On Windows the CLIs do not tear the group down.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function baseDir() {
  return process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
}
function stateDir() { return path.join(baseDir(), 'bg'); }
function binDir() { return path.join(baseDir(), 'bin'); }

const SCRIPT = `#!/bin/sh
# akron-bg — keep a dev server running after the command that started it returns.
# Written by Akron Code; rewritten on every app start.
DIR="\${AKRON_BG_DIR:-\${AUTOBOT_HOME:-$HOME/.autobot}/bg}"
mkdir -p "$DIR" 2>/dev/null
usage() { echo "usage: akron-bg start <name> -- <command...> | stop <name> | logs <name> [lines] | list" >&2; exit 2; }
clean() { printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '-' | cut -c1-48; }
alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }
cmd="$1"; [ -n "$cmd" ] || usage; shift
case "$cmd" in
  start)
    name=$(clean "$1"); [ -n "$name" ] || usage; shift
    [ "$1" = "--" ] && shift
    [ $# -gt 0 ] || usage
    pidf="$DIR/$name.pid"; logf="$DIR/$name.log"
    if [ -f "$pidf" ] && alive "$(cat "$pidf")"; then
      echo "already running: $name (pid $(cat "$pidf")) — log: $logf"; exit 0
    fi
    : > "$logf"
    printf '%s\\n' "$PWD" > "$DIR/$name.cwd"
    printf '%s\\n' "$*" > "$DIR/$name.cmd"
    # A new session: the caller's process-group clean-up does not reach it.
    perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' -- "$@" >> "$logf" 2>&1 < /dev/null &
    pid=$!
    echo "$pid" > "$pidf"
    sleep 1
    if alive "$pid"; then
      echo "started: $name (pid $pid) — log: $logf"
      tail -n 15 "$logf" 2>/dev/null
    else
      echo "failed to start: $name — it exited at once. Output:" >&2
      tail -n 30 "$logf" >&2
      rm -f "$pidf"; exit 1
    fi
    ;;
  stop)
    name=$(clean "$1"); [ -n "$name" ] || usage
    pidf="$DIR/$name.pid"
    [ -f "$pidf" ] || { echo "not running: $name"; exit 0; }
    pid=$(cat "$pidf")
    if alive "$pid"; then
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
      i=0; while alive "$pid" && [ $i -lt 20 ]; do sleep 0.2; i=$((i+1)); done
      alive "$pid" && { kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null; }
    fi
    rm -f "$pidf"; echo "stopped: $name"
    ;;
  logs)
    name=$(clean "$1"); [ -n "$name" ] || usage
    tail -n "\${2:-60}" "$DIR/$name.log" 2>/dev/null || echo "no log for $name"
    ;;
  list)
    found=0
    for f in "$DIR"/*.pid; do
      [ -f "$f" ] || continue
      n=$(basename "$f" .pid); p=$(cat "$f")
      if alive "$p"; then found=1; echo "$n  pid $p  $(cat "$DIR/$n.cmd" 2>/dev/null)"; else rm -f "$f"; fi
    done
    [ $found -eq 1 ] || echo "nothing running"
    ;;
  *) usage ;;
esac
`;

// Write the helper into ~/.autobot/bin. Safe to call on every start.
function ensureHelper() {
  if (process.platform === 'win32') return '';
  try {
    fs.mkdirSync(binDir(), { recursive: true, mode: 0o755 });
    fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
    const file = path.join(binDir(), 'akron-bg');
    let cur = '';
    try { cur = fs.readFileSync(file, 'utf8'); } catch (_) {}
    if (cur !== SCRIPT) fs.writeFileSync(file, SCRIPT, { mode: 0o755 });
    try { fs.chmodSync(file, 0o755); } catch (_) {}
    return file;
  } catch (_) {
    return '';
  }
}

function list() {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(stateDir()).filter((f) => f.endsWith('.pid')); } catch (_) { return out; }
  for (const f of names) {
    const name = f.slice(0, -4);
    const pid = Number(String(fs.readFileSync(path.join(stateDir(), f), 'utf8')).trim()) || 0;
    let alive = false;
    try { if (pid > 1) { process.kill(pid, 0); alive = true; } } catch (_) {}
    if (!alive) { try { fs.unlinkSync(path.join(stateDir(), f)); } catch (_) {} continue; }
    let command = '';
    try { command = String(fs.readFileSync(path.join(stateDir(), name + '.cmd'), 'utf8')).trim(); } catch (_) {}
    out.push({ name, pid, command });
  }
  return out;
}

// Stop everything akron-bg started (each is its own session, so signal the group).
function stopAll() {
  const stopped = [];
  for (const j of list()) {
    try { process.kill(-j.pid, 'SIGTERM'); } catch (_) { try { process.kill(j.pid, 'SIGTERM'); } catch (_) {} }
    try { fs.unlinkSync(path.join(stateDir(), j.name + '.pid')); } catch (_) {}
    stopped.push(j.name);
  }
  return stopped;
}

// What an agent is told. One short paragraph in the system prompt of CLI turns.
const GUIDANCE = 'Long-running processes (dev servers, watchers): a background job started with `&` is killed when your shell command returns. Start it with `akron-bg start <name> -- <command>` (for example `akron-bg start web -- npm start`); it keeps running, prints its first output, and `akron-bg logs <name>` / `akron-bg stop <name>` / `akron-bg list` manage it. Then open it at its http://localhost:<port> address, never as a file:// path.';

module.exports = { ensureHelper, list, stopAll, GUIDANCE, SCRIPT, stateDir, binDir };
