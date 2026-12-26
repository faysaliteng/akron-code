'use strict';
// ---- akron-bg: servers that outlive the command that started them -------------
//
// A subscription CLI (Antigravity, Claude Code, Codex) runs shell commands with
// its own tool, and that tool ends the command's whole process group when the
// command returns. So `npm start &` died at once: the agent could never open the
// app it had just built, gave up on the visual check, and opened a file:// page.
//
// `akron-bg` is a tiny helper on the CLI's PATH. It starts the command in its
// own session (so the CLI's clean-up does not reach it), keeps a pid record and a
// log, and Akron stops everything it started when the app quits.
//
//   akron-bg start web -- npm start      start (or report it is already running)
//   akron-bg logs web                    last lines of its output
//   akron-bg stop web                    stop it
//   akron-bg list                        what this project folder is running
//   akron-bg list --all                  every project folder
//
// Hunt 53: state is scoped per project folder (bg/p-<cksum of $PWD>/, with the folder's path in
// `project`), so project B's `web` no longer points at project A's server and log; check-then-start
// runs under an exclusive mkdir lock, so two parallel starts give one server; the pid record carries
// the process start time (ps lstart) and the command, so a recycled pid after a reboot is never
// trusted or signalled; the log rotates at 5 MB (one .1 kept) through a tiny perl writer in the
// server's own session; a name that had to be cleaned keeps a hash of the raw name (`a/b` and `a b`
// were the same `a-b`).
//
// POSIX only (macOS, Linux). On Windows the CLIs do not tear the group down.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function baseDir() {
  return process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
}
function stateDir() { return path.join(baseDir(), 'bg'); }
function binDir() { return path.join(baseDir(), 'bin'); }

const LOG_MAX_BYTES = 5 * 1024 * 1024;

// The log writer: the server's own session, its output through a pipe, the log rotated at LOG_MAX.
const LOGGER = `POSIX::setsid(); my $log = shift @ARGV; my $max = ${LOG_MAX_BYTES};
pipe(my $r, my $w) or exit 127; my $pid = fork(); defined $pid or exit 127;
if (!$pid) { close $r; open(STDOUT, ">&", $w); open(STDERR, ">&", $w); close $w; exec @ARGV or exit 127; }
close $w; open(my $fh, ">>", $log) or exit 127; select((select($fh), $| = 1)[0]); my $size = (-s $log) || 0;
while (my $n = sysread($r, my $buf, 65536)) {
  print $fh $buf; $size += $n;
  if ($size > $max) { close $fh; rename($log, "$log.1"); open($fh, ">>", $log) or exit 127; select((select($fh), $| = 1)[0]); $size = 0; } }
waitpid($pid, 0); exit($? >> 8);`.replace(/\n/g, ' ');

const SCRIPT = `#!/bin/sh
# akron-bg — keep a dev server running after the command that started it returns.
# Written by Akron Code; rewritten on every app start.
DIR="\${AKRON_BG_DIR:-\${AUTOBOT_HOME:-$HOME/.autobot}/bg}"
# State is per project folder: bg/p-<cksum of the folder path>/, with the path in \`project\`.
PKEY="p-$(printf '%s' "$PWD" | cksum | cut -d' ' -f1)"
PDIR="$DIR/$PKEY"
mkdir -p "$PDIR" 2>/dev/null
[ -f "$PDIR/project" ] || printf '%s\\n' "$PWD" > "$PDIR/project" 2>/dev/null
usage() { echo "usage: akron-bg start <name> -- <command...> | stop <name> | logs <name> [lines] | list [--all]" >&2; exit 2; }
# A cleaned name keeps a hash of the raw one, so \`a/b\` and \`a b\` stay apart.
clean() {
  c=$(printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '-' | cut -c1-48)
  if [ "$c" = "$1" ]; then printf '%s' "$c"; else printf '%s-%s' "$(printf '%s' "$c" | cut -c1-40)" "$(printf '%s' "$1" | cksum | cut -d' ' -f1)"; fi
}
# LC_ALL and TZ fixed (hunt 61): ps prints the date in the caller's language and time zone, so a server started from
# a shell with another LANG than the app's counted as "another process": it was forgotten and never stopped.
started_at() { LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//;s/ *$//'; }
# alive <pid> [<start time>]: the process exists and, when the record has a start time, it is the same one.
alive() {
  [ -n "$1" ] && kill -0 "$1" 2>/dev/null || return 1
  [ -z "$2" ] && return 0
  [ "$(started_at "$1")" = "$2" ]
}
# read_rec <pid file>: sets pid, pst (start time), pcmd; a stale record is removed.
read_rec() {
  pid=''; pst=''; pcmd=''
  [ -f "$1" ] || return 1
  pid=$(sed -n 1p "$1" 2>/dev/null | tr -cd '0-9'); pst=$(sed -n 2p "$1" 2>/dev/null); pcmd=$(sed -n 3p "$1" 2>/dev/null)
  if alive "$pid" "$pst"; then return 0; fi
  rm -f "$1"; return 1
}
# find_pidf <name>: this folder's record, else the one folder that has that name.
find_pidf() {
  if [ -f "$PDIR/$1.pid" ]; then printf '%s' "$PDIR/$1.pid"; return 0; fi
  hits=''; n=0
  for f in "$DIR"/p-*/"$1.pid"; do [ -f "$f" ] || continue; hits="$f"; n=$((n+1)); done
  if [ $n -eq 1 ]; then echo "note: $1 was started in $(cat "$(dirname "$hits")/project" 2>/dev/null)" >&2; printf '%s' "$hits"; return 0; fi
  [ $n -gt 1 ] && echo "$1 runs in $n project folders; run this from the project's folder (akron-bg list --all shows them)" >&2
  return 1
}
cmd="$1"; [ -n "$cmd" ] || usage; shift
case "$cmd" in
  start)
    name=$(clean "$1"); [ -n "$name" ] || usage; shift
    [ "$1" = "--" ] && shift
    [ $# -gt 0 ] || usage
    pidf="$PDIR/$name.pid"; logf="$PDIR/$name.log"; lock="$PDIR/$name.lock"
    # One starter at a time: check + start under an exclusive lock (a lock older than a minute is a crash's).
    # Perl's mkdir is the system call itself. The mkdir command is no lock everywhere: Ubuntu 26.04's looks first, then
    # makes the folder, and calls it a success when another process was faster (23 Dec: two servers of one name).
    i=0
    while ! perl -e 'exit(mkdir($ARGV[0]) ? 0 : 1)' "$lock" 2>/dev/null; do
      if [ -n "$(find "$lock" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then rmdir "$lock" 2>/dev/null; continue; fi
      i=$((i+1)); [ $i -gt 40 ] && { echo "already starting: $name (another akron-bg start holds the lock)"; exit 0; }
      sleep 0.2
    done
    trap 'rmdir "$lock" 2>/dev/null' EXIT INT TERM
    if read_rec "$pidf"; then
      echo "already running: $name (pid $pid) — log: $logf"; exit 0
    fi
    : > "$logf"; rm -f "$logf.1"
    printf '%s\\n' "$PWD" > "$PDIR/$name.cwd"
    printf '%s\\n' "$*" > "$PDIR/$name.cmd"
    # A new session (the caller's process-group clean-up does not reach it); the log rotates at 5 MB.
    perl -MPOSIX -e '${LOGGER}' -- "$logf" "$@" < /dev/null > /dev/null 2>&1 &
    pid=$!
    printf '%s\\n%s\\n%s\\n' "$pid" "$(started_at "$pid")" "$*" > "$pidf"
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
    pidf=$(find_pidf "$name") || { echo "not running: $name"; exit 0; }
    if read_rec "$pidf"; then
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
      i=0; while alive "$pid" "$pst" && [ $i -lt 20 ]; do sleep 0.2; i=$((i+1)); done
      alive "$pid" "$pst" && { kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null; }
      rm -f "$pidf"; echo "stopped: $name"
    else
      echo "not running: $name"
    fi
    ;;
  logs)
    name=$(clean "$1"); [ -n "$name" ] || usage
    pidf=$(find_pidf "$name" 2>/dev/null) || pidf="$PDIR/$name.pid"
    tail -n "\${2:-60}" "$(dirname "$pidf")/$name.log" 2>/dev/null || echo "no log for $name"
    ;;
  list)
    found=0
    all="$1"
    if [ "$all" = "--all" ]; then set -- "$DIR"/p-*; else set -- "$PDIR"; fi
    for d in "$@"; do
      [ -d "$d" ] || continue
      proj=$(cat "$d/project" 2>/dev/null)
      for f in "$d"/*.pid; do
        [ -f "$f" ] || continue
        n=$(basename "$f" .pid)
        if read_rec "$f"; then found=1; echo "$n  pid $pid  $pcmd\${proj:+  ($proj)}"; fi
      done
    done
    [ $found -eq 1 ] || echo "nothing running\${all:+ anywhere}"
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

/** The start time `ps` reports for a pid ('' when it is gone). */
function startedAt(pid) {
  try {
    return String(execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' } })).trim(); // the same fixed form as started_at above
  } catch (_) {
    return '';
  }
}

/** A pid record (pid / start time / command) is trusted only when that very process is still there. */
function readRecord(file) {
  const lines = String(fs.readFileSync(file, 'utf8')).split('\n');
  const pid = Number(String(lines[0] || '').trim()) || 0;
  const start = String(lines[1] || '').trim();
  const command = String(lines[2] || '').trim();
  if (!(pid > 1)) return null;
  try { process.kill(pid, 0); } catch (_) { return null; }
  if (start && startedAt(pid) !== start) return null; // the pid was recycled (a reboot, a long uptime)
  return { pid, start, command };
}

/**
 * Everything akron-bg started, every project folder (or one, with `{ cwd }`), as
 * { name, pid, command, project, dir }. A stale or torn record is removed; a read that
 * fails (deleted meanwhile) is skipped, never thrown.
 */
function list(opts) {
  const out = [];
  const want = opts && opts.cwd ? path.resolve(opts.cwd) : '';
  const root = stateDir();
  let entries = [];
  try { entries = fs.readdirSync(root); } catch (_) { return out; }
  // Pre-hunt-53 records sat in the root itself (no project); they are stopped like the others.
  const dirs = [{ dir: root, project: '' }];
  for (const e of entries) if (e.startsWith('p-')) dirs.push({ dir: path.join(root, e), project: '' });
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(d.dir).filter((f) => f.endsWith('.pid')); } catch (_) { continue; }
    if (!files.length) continue;
    if (d.dir !== root) { try { d.project = String(fs.readFileSync(path.join(d.dir, 'project'), 'utf8')).trim(); } catch (_) {} }
    if (want && d.dir !== root && d.project !== want) continue;
    for (const f of files) {
      const file = path.join(d.dir, f);
      let rec = null;
      try { rec = readRecord(file); } catch (_) { continue; }
      if (!rec) { try { fs.unlinkSync(file); } catch (_) {} continue; }
      let command = rec.command;
      if (!command) { try { command = String(fs.readFileSync(path.join(d.dir, f.slice(0, -4) + '.cmd'), 'utf8')).trim(); } catch (_) {} }
      out.push({ name: f.slice(0, -4), pid: rec.pid, command, project: d.project, dir: d.dir });
    }
  }
  return out;
}

// Stop everything akron-bg started (each is its own session, so signal the group).
function stopAll() {
  const stopped = [];
  for (const j of list()) {
    try {
      try { process.kill(-j.pid, 'SIGTERM'); } catch (_) { process.kill(j.pid, 'SIGTERM'); }
    } catch (_) {}
    try { fs.unlinkSync(path.join(j.dir, j.name + '.pid')); } catch (_) {}
    stopped.push(j.name);
  }
  return stopped;
}

// What an agent is told. One short paragraph in the system prompt of CLI turns.
const GUIDANCE = 'Long-running processes (dev servers, watchers): a background job started with `&` is killed when your shell command returns. Start it with `akron-bg start <name> -- <command>` (for example `akron-bg start web -- npm start`); it keeps running, prints its first output, and `akron-bg logs <name>` / `akron-bg stop <name>` / `akron-bg list` manage it (names are per project folder; `akron-bg list --all` shows every folder). Then open it at its http://localhost:<port> address, never as a file:// path.';

module.exports = { ensureHelper, list, stopAll, readRecord, startedAt, GUIDANCE, SCRIPT, LOG_MAX_BYTES, stateDir, binDir };
