#!/usr/bin/env node
'use strict';
// Memory at rest of a running copy, counted the same way for Electron and for the Tauri build (docs/RUST-PORT.md, numbers).
//   node scripts/tauri/measure.js <pid of the app>
// Counted: the app's process and everything below it, and the WebKit processes that draw its pages. Those run under launchd,
// so they are found by the process macOS holds responsible for them. That is the app itself only when the system opened it
// (Finder, `open`) or when it was started with standalone() below; started plainly by a script, the app and its WebKit
// processes answer to whatever the script answers to, together with those of every other such app. Until 26 Dec 2026 they
// were then left out without a word, and the Rust version seemed to need much less than it does. Now that is an error.
const { execFileSync } = require('child_process');

const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return String((e && e.stdout) || ''); } };

function processes() {
  return run('ps', ['-axo', 'pid=,ppid=,rss=,comm=']).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, name: m[4].split('/').pop() }));
}

/** The process macOS holds responsible for another one, as Activity Monitor groups them. */
function responsible(pid) {
  const code = 'import ctypes,sys\nf=ctypes.CDLL(None).responsibility_get_pid_responsible_for_pid\nf.restype=ctypes.c_int\nprint(f(int(sys.argv[1])))';
  return Number(run('/usr/bin/python3', ['-I', '-c', code, String(pid)]).trim()) || 0;
}

function footprint(pid) {
  const m = /phys_footprint:\s*([\d.]+)\s*(KB|MB|GB|B)/i.exec(run('footprint', ['-p', String(pid)])) || /Footprint:\s*([\d.]+)\s*(KB|MB|GB|B)/i.exec(run('footprint', ['-p', String(pid)]));
  return m ? Number(m[1]) * { B: 1, KB: 1024, MB: 1048576, GB: 1073741824 }[m[2].toUpperCase()] : null;
}

const isWebKit = (p) => /^com\.apple\.WebKit/.test(p.name);

/**
 * What to spawn instead of `file`, so that the program answers for itself, as if the system had opened it. The process keeps
 * its number, its input and output; its first line is "AKRON_STARTED <ms>", the moment at which the program really starts.
 */
function standalone(file, args, env) {
  const code = `import ctypes, os, sys, time
L = ctypes.CDLL(None); a = ctypes.c_void_p(); names = set(sys.argv[1].split(',')); argv = sys.argv[2:]
L.posix_spawnattr_init(ctypes.byref(a)); L.posix_spawnattr_setflags(ctypes.byref(a), ctypes.c_short(0x40))  # in place of this process
if L.responsibility_spawnattrs_setdisclaim(ctypes.byref(a), 1): sys.exit('macOS did not let the program answer for itself')
def strings(l): return (ctypes.c_char_p * (len(l) + 1))(*[os.fsencode(x) for x in l], None)
env = strings([k + '=' + v for k, v in os.environ.items() if k in names])
print('AKRON_STARTED', int(time.time() * 1000), flush=True)
sys.exit(os.strerror(L.posix_spawn(None, os.fsencode(argv[0]), None, ctypes.byref(a), strings(argv), env)))`;
  return ['/usr/bin/python3', ['-I', '-c', code, Object.keys(env).join(','), file, ...args]];
}

/** Those of `all` that belong to the app `root`. Throws where that cannot be told, instead of giving a part of them. */
function belonging(all, root, ask = responsible) {
  const mine = new Map();
  const add = (pid) => { for (const p of all) if (p.pid === pid && !mine.has(pid)) { mine.set(pid, p); for (const c of all) if (c.ppid === pid) add(c.pid); } };
  add(root);
  const pages = all.filter(isWebKit); if (!pages.length || !mine.size) return [...mine.values()];
  const own = ask(root);
  if (!own) throw new Error('macOS does not say which process answers for the app');
  for (const p of pages) {
    const by = ask(p.pid);
    if (by === root) add(p.pid);
    else if (by === own) throw new Error(`the app does not answer for itself (process ${own} does), so its WebKit processes cannot be told from others; start it with standalone()`);
  }
  return [...mine.values()];
}

function measure(root) {
  const mine = belonging(processes(), root);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const list = mine.map((p) => ({ ...p, footprint: footprint(p.pid) })).filter((p) => alive(p.pid)); // without what ended meanwhile
  const sum = (k) => (list.some((p) => p[k] === null) ? null : list.reduce((a, p) => a + p[k], 0)); // no total from a part of them
  return { processes: list, rss: sum('rss'), footprint: sum('footprint') };
}

module.exports = { measure, belonging, standalone, isWebKit };
if (require.main === module) {
  const root = Number(process.argv[2]);
  if (!root) { console.error('usage: node scripts/tauri/measure.js <pid>'); process.exit(2); }
  const m = measure(root); const mb = (b) => (b === null ? 'not readable' : `${(b / 1048576).toFixed(0)} MB`);
  for (const p of m.processes) console.log(`${String(p.pid).padStart(7)}  ${mb(p.rss).padStart(12)}  ${mb(p.footprint).padStart(12)}  ${p.name}`);
  console.log(`${m.processes.length} processes, resident ${mb(m.rss)}, footprint ${mb(m.footprint)}`);
}
