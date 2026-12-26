#!/usr/bin/env node
'use strict';
// Memory at rest of a running copy, counted the same way for Electron and for the Tauri build (docs/RUST-PORT.md, numbers).
//   node scripts/tauri/measure.js <pid of the app>
// Counted: the app's process and everything below it, and the WebKit processes that belong to it. Those run under launchd,
// so they are found by the process macOS holds responsible for them, never by their time or name alone.
const { execFileSync } = require('child_process');

const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return String((e && e.stdout) || ''); } };

function processes() {
  return run('ps', ['-axo', 'pid=,ppid=,rss=,comm=']).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, name: m[4].split('/').pop() }));
}

/** The process macOS holds responsible: `launchctl procinfo` needs root, so ask the library call through the app's own list. */
function responsible(pid) {
  const code = 'import ctypes,sys\nf=ctypes.CDLL(None).responsibility_get_pid_responsible_for_pid\nf.restype=ctypes.c_int\nprint(f(int(sys.argv[1])))';
  return Number(run('/usr/bin/python3', ['-I', '-c', code, String(pid)]).trim()) || 0;
}

function footprint(pid) {
  const m = /phys_footprint:\s*([\d.]+)\s*(KB|MB|GB|B)/i.exec(run('footprint', ['-p', String(pid)])) || /Footprint:\s*([\d.]+)\s*(KB|MB|GB|B)/i.exec(run('footprint', ['-p', String(pid)]));
  return m ? Number(m[1]) * { B: 1, KB: 1024, MB: 1048576, GB: 1073741824 }[m[2].toUpperCase()] : null;
}

function measure(root) {
  const all = processes(); const mine = new Map();
  const add = (pid) => { for (const p of all) if (p.pid === pid && !mine.has(pid)) { mine.set(pid, p); for (const c of all) if (c.ppid === pid) add(c.pid); } };
  add(root);
  for (const p of all) if (/^com\.apple\.WebKit/.test(p.name) && responsible(p.pid) === root) add(p.pid);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const list = [...mine.values()].map((p) => ({ ...p, footprint: footprint(p.pid) })).filter((p) => alive(p.pid)); // without what ended meanwhile
  const sum = (k) => (list.some((p) => p[k] === null) ? null : list.reduce((a, p) => a + p[k], 0)); // no total from a part of them
  return { processes: list, rss: sum('rss'), footprint: sum('footprint') };
}

module.exports = { measure };
if (require.main === module) {
  const root = Number(process.argv[2]);
  if (!root) { console.error('usage: node scripts/tauri/measure.js <pid>'); process.exit(2); }
  const m = measure(root); const mb = (b) => (b === null ? 'not readable' : `${(b / 1048576).toFixed(0)} MB`);
  for (const p of m.processes) console.log(`${String(p.pid).padStart(7)}  ${mb(p.rss).padStart(12)}  ${mb(p.footprint).padStart(12)}  ${p.name}`);
  console.log(`${m.processes.length} processes, resident ${mb(m.rss)}, footprint ${mb(m.footprint)}`);
}
