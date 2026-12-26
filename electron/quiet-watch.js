'use strict';
// Owner, 7 Dec 2026: "when i give a prompt i do not sure or do not see what is going on".
// A command that prints nothing (a model download, a build with quiet output) showed
// "Running… mkdir -p …/Qwen4-35B-A3B-GGUF … 2m 54s" and nothing else for minutes.
// While a command is quiet, this watcher says what it can see from outside: how long it
// has been quiet, which folder or file named in the command is growing and how fast,
// and how much CPU the command's processes use. Nothing is run inside the command.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const QUIET_AFTER_MS = 4000;
const EVERY_MS = 3000;
const MAX_WALK = 4000; // files counted per folder per check; a huge tree reports "at least"

function fmtBytes(n) {
  const b = Math.max(0, Number(n) || 0);
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(b >= 10 * 1024 ** 3 ? 1 : 2) + ' GB';
  if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(b >= 100 * 1024 ** 2 ? 0 : 1) + ' MB';
  if (b >= 1024) return Math.round(b / 1024) + ' KB';
  return b + ' B';
}

function fmtSince(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

// Paths a command names: absolute, ~/…, or relative with a slash; also the word after
// -o / --output / --local-dir / --dir / > and >>. Resolved against the command's folder.
function pathsInCommand(command, cwd) {
  const cmd = String(command || '');
  const words = cmd.match(/"[^"]*"|'[^']*'|[^\s;|&()<>]+|>>?/g) || [];
  const clean = (w) => w.replace(/^["']|["']$/g, '').replace(/[,;]+$/, '');
  const out = new Set();
  // Simple shell variables set in the command (DIR="/x/models"; curl -o "$DIR/$F1"): the owner's
  // agy download named its folder only this way, so nothing was watched.
  const vars = {};
  for (const m of cmd.matchAll(/(?:^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)=("[^"$`]*"|'[^']*'|[^\s;&|()$`'"]+)/g)) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
  const expand = (s) => s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (all, a, b) => (vars[a || b] != null ? vars[a || b] : all));
  const add = (w) => {
    let p = expand(clean(w)).replace(/^[A-Za-z_][A-Za-z0-9_]*=/, '').replace(/^["']|["']$/g, '');
    if (!p || p.startsWith('-') || /^[a-z]+:\/\//i.test(p) || /[*?$`{}]/.test(p)) return;
    if (p.startsWith('~')) p = path.join(os.homedir(), p.slice(1));
    else if (!path.isAbsolute(p)) {
      if (!p.includes('/')) return;
      p = path.resolve(cwd || process.cwd(), p);
    }
    if (p === '/' || p === os.homedir()) return; // the whole disk or home: far too big to watch
    if (/^\/dev(?:\/|$)/.test(p)) return; // "2>/dev/null" is no download
    out.add(p);
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^(-o|-O|--output|--output-dir|--local-dir|--dir|--target|--dest|-C|>|>>)$/.test(w) && words[i + 1]) {
      const next = expand(clean(words[i + 1]));
      if (next && !next.startsWith('-') && !/[*?$`{}]/.test(next)) {
        const abs = next.startsWith('~') ? path.join(os.homedir(), next.slice(1)) : path.resolve(cwd || process.cwd(), next);
        if (abs !== '/' && abs !== os.homedir() && !/^\/dev(?:\/|$)/.test(abs)) out.add(abs);
      }
      i += 1;
      continue;
    }
    const eq = /^--(?:output|output-dir|local-dir|dir|target|dest)=(.+)$/.exec(w);
    if (eq) { add(eq[1]); continue; }
    add(w);
  }
  // Downloads that land in a cache the command does not name.
  if (/\b(huggingface-cli|hf)\s+download\b|snapshot_download|hf_hub_download/.test(cmd)) out.add(path.join(os.homedir(), '.cache', 'huggingface'));
  if (/\bollama\s+pull\b/.test(cmd)) out.add(path.join(os.homedir(), '.ollama', 'models'));
  return [...out].slice(0, 8);
}

// Size of a file, or of a folder's files (hidden ones too: partial downloads hide there).
function sizeOf(p) {
  let st;
  try { st = fs.lstatSync(p); } catch (_) { return null; }
  if (!st.isDirectory()) return { bytes: st.size, partial: false };
  let bytes = 0;
  let seen = 0;
  const stack = [p];
  while (stack.length) {
    const d = stack.pop();
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of ents) {
      if (++seen > MAX_WALK) return { bytes, partial: true };
      const f = path.join(d, e.name);
      if (e.isDirectory()) stack.push(f);
      else if (e.isFile()) { try { bytes += fs.lstatSync(f).size; } catch (_) {} }
    }
  }
  return { bytes, partial: false };
}

// CPU % of every process in the command's process group (POSIX; the command is detached).
function groupCpu(pgid) {
  return new Promise((resolve) => {
    if (process.platform === 'win32' || !pgid) return resolve(null);
    execFile('ps', ['-axo', 'pgid=,pcpu='], { timeout: 2000 }, (err, stdout) => {
      if (err) return resolve(null);
      let sum = 0;
      let n = 0;
      for (const line of String(stdout).split('\n')) {
        const m = /^\s*(\d+)\s+([\d.]+)/.exec(line);
        if (m && Number(m[1]) === pgid) { sum += Number(m[2]); n += 1; }
      }
      resolve(n ? Math.round(sum) : null);
    });
  });
}

// The sentence shown under a quiet command, from one check and the one before it.
function describeQuiet({ quietMs, growth, cpu }) {
  const parts = [`No output for ${fmtSince(quietMs)}`];
  if (growth) {
    const name = growth.path.split(path.sep).filter(Boolean).slice(-2).join('/');
    const rate = growth.rate > 0 ? `, +${fmtBytes(growth.rate)}/s` : ', not growing';
    parts.push(`${name} ${growth.partial ? 'at least ' : ''}${fmtBytes(growth.bytes)}${rate}`);
  }
  if (cpu != null) parts.push(cpu >= 1 ? `CPU ${cpu}%` : 'CPU idle (waiting)');
  return parts.join(' · ');
}

// start({ pid, command, cwd, lastOutputAt: () => ms, onNote: (text, info) => void })
// Returns stop(). Checks every 3 s; reports only while the command has been quiet 4 s or more.
function start({ pid, command, cwd, lastOutputAt, onNote, everyMs = EVERY_MS, quietAfterMs = QUIET_AFTER_MS }) {
  const watched = pathsInCommand(command, cwd);
  const prev = new Map(); // path -> { bytes, at }
  let stopped = false;
  let busy = false;
  const startedAt = Date.now();
  const check = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      const now = Date.now();
      const quietMs = now - (Number(lastOutputAt && lastOutputAt()) || startedAt);
      let growth = null;
      for (const p of watched) {
        const s = sizeOf(p);
        if (!s) continue;
        const before = prev.get(p);
        prev.set(p, { bytes: s.bytes, at: now });
        const rate = before ? Math.max(0, (s.bytes - before.bytes) / Math.max(0.001, (now - before.at) / 1000)) : 0;
        // The busiest path wins; before any rate is known, the biggest one that exists.
        if (!growth || rate > growth.rate || (rate === growth.rate && s.bytes > growth.bytes)) growth = { path: p, bytes: s.bytes, rate, partial: s.partial };
      }
      if (quietMs < quietAfterMs || stopped) return;
      const cpu = await groupCpu(pid);
      if (stopped) return;
      onNote(describeQuiet({ quietMs, growth, cpu }), { quietMs, growth, cpu });
    } catch (_) {
      /* a failed check only skips one note */
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(check, everyMs);
  if (timer.unref) timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}

module.exports = { start, pathsInCommand, sizeOf, describeQuiet, fmtBytes, fmtSince };
