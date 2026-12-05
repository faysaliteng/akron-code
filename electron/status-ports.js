'use strict';
// Item 69: the status bar's Ports segment. Which dev servers listen, grouped by the project
// they were started from, and a safe "stop" for one of them.
//
// devserver.js answers "is this one project's server up?" synchronously (lsof with
// execFileSync); the status bar asks every minute for every project, so this module reads
// the listeners asynchronously and never blocks the main process. Ownership rules are
// devserver.js's own (insideProject / cmdlineInProject / NOT_A_DEV_SERVER): a port counts
// only when its process runs inside a project folder, agent CLIs and Akron never count.
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const devserver = require('./devserver');

/** lsof -Fpcn output -> [{ pid, port, command }]. */
function parseLsofListen(out) {
  const rows = [];
  const seen = new Set();
  let pid = 0;
  let cmd = '';
  for (const line of String(out || '').split('\n')) {
    if (line[0] === 'p') { pid = Number(line.slice(1)) || 0; cmd = ''; continue; }
    if (line[0] === 'c' && pid) { cmd = line.slice(1); continue; }
    if (line[0] === 'n' && pid) {
      const m = /:(\d+)$/.exec(line);
      const port = m ? Number(m[1]) : 0;
      if (port && !seen.has(pid + ':' + port)) { seen.add(pid + ':' + port); rows.push({ pid, port, command: cmd }); }
    }
  }
  return rows;
}

/** lsof -d cwd -Fpn output -> Map(pid -> cwd). */
function parseLsofCwd(out) {
  const cwdOf = new Map();
  let pid = 0;
  for (const line of String(out || '').split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1)) || 0;
    else if (line[0] === 'n' && pid) cwdOf.set(pid, line.slice(1));
  }
  return cwdOf;
}

function run(cmd, args, timeout) {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      // lsof exits 1 when some descriptors could not be read but still prints the rest.
      resolve(typeof stdout === 'string' && stdout ? stdout : (err ? null : ''));
    });
  });
}

/** Every TCP listener with its owner's folder (POSIX) or command line (Windows); null when unreadable. */
async function listeners({ platform = process.platform, exec = run } = {}) {
  if (platform === 'win32') {
    const out = await exec('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', devserver.WIN_LISTENERS_PS], 8000);
    return out == null ? null : devserver.parseWindowsListeners(out);
  }
  const out = await exec('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], 3000);
  if (out == null) return null;
  const rows = parseLsofListen(out);
  if (!rows.length) return [];
  const pids = [...new Set(rows.map((r) => r.pid))];
  const cwdOut = await exec('lsof', ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fpn'], 3000);
  const cwdOf = parseLsofCwd(cwdOut || '');
  return rows.map((r) => ({ ...r, cwd: cwdOf.get(r.pid) || '', cmdline: '' }));
}

/**
 * Pure: listeners + projects -> [{ name, cwd, ports: [{ port, pid, command, url }] }], one group per
 * project that has a server, projects in the order given, ports ascending. A listener inside two
 * nested projects belongs to the deepest one. Akron's own process and the agent CLIs never count.
 */
function shapePorts(rows, projects, { selfPids = [] } = {}) {
  const projs = (Array.isArray(projects) ? projects : [])
    .map((p) => (typeof p === 'string' ? { cwd: p } : p))
    .filter((p) => p && typeof p.cwd === 'string' && p.cwd.trim())
    // A "project" that is the disk root or the home folder would claim every server on the computer.
    .filter((p) => { const a = path.resolve(p.cwd); return a !== path.parse(a).root && a !== path.resolve(os.homedir()); })
    .map((p) => ({ name: String(p.name || '').trim() || path.basename(p.cwd.replace(/[\\/]+$/, '')) || p.cwd, cwd: p.cwd }));
  const uniq = [];
  for (const p of projs) if (!uniq.some((u) => u.cwd === p.cwd)) uniq.push(p);
  const self = new Set(selfPids.map(Number).filter(Boolean));
  const groups = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !r.pid || !r.port || self.has(Number(r.pid))) continue;
    if (devserver.NOT_A_DEV_SERVER.test(String(r.command || ''))) continue;
    const owners = uniq.filter((p) => devserver.insideProject(r.cwd, p.cwd) || devserver.cmdlineInProject(r.cmdline, p.cwd));
    if (!owners.length) continue;
    const owner = owners.sort((a, b) => b.cwd.length - a.cwd.length)[0];
    if (!groups.has(owner.cwd)) groups.set(owner.cwd, { name: owner.name, cwd: owner.cwd, ports: [] });
    const g = groups.get(owner.cwd);
    if (g.ports.some((x) => x.port === r.port)) continue;
    g.ports.push({ port: r.port, pid: r.pid, command: String(r.command || ''), url: `http://localhost:${r.port}/` });
  }
  return uniq.filter((p) => groups.has(p.cwd)).map((p) => {
    const g = groups.get(p.cwd);
    g.ports.sort((a, b) => a.port - b.port);
    return g;
  });
}

async function list(projects, opts = {}) {
  const rows = await listeners(opts);
  if (rows == null) return { ok: false, groups: [], error: 'Could not read the listening ports on this computer.' };
  return { ok: true, groups: shapePorts(rows, projects, { selfPids: [process.pid, process.ppid] }) };
}

/**
 * Stop one listed server. Re-reads the listeners first and stops the process only when it still
 * holds that port inside one of the projects (never an agent CLI, never Akron itself, never a pid
 * that merely reused the number).
 */
async function stop({ pid, port, projects } = {}, { kill = process.kill.bind(process), ...opts } = {}) {
  const p = Number(pid);
  const n = Number(port);
  if (!Number.isInteger(p) || p <= 1 || !Number.isInteger(n) || n <= 0) return { ok: false, error: 'Not a server Akron listed.' };
  const now = await list(projects, opts);
  const hit = (now.groups || []).some((g) => g.ports.some((x) => x.pid === p && x.port === n));
  if (!hit) return { ok: false, error: 'That server is no longer listening there.' };
  try { kill(p, 'SIGTERM'); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  return { ok: true, pid: p, port: n };
}

module.exports = { parseLsofListen, parseLsofCwd, listeners, shapePorts, list, stop };
