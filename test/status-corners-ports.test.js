'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 69: the status bar's Ports segment (electron/status-ports.js). Port list shaping by
// project, lsof parsing, and "stop" refusing anything it would not list itself.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');

const sp = require('../electron/status-ports');

const W = path.join(os.tmpdir(), 'akron-sc-ports');
const P = (...p) => path.join(W, ...p);

test('lsof parsing: listeners with their command, one row per pid and port; owner folders', () => {
  const out = ['p101', 'cnode', 'n*:5173', 'n127.0.0.1:5173', 'n[::1]:24678', 'p202', 'cclaude', 'n127.0.0.1:41000', 'p303', 'cpython3', 'nlocalhost:8000', ''].join('\n');
  assert.deepStrictEqual(sp.parseLsofListen(out), [
    { pid: 101, port: 5173, command: 'node' }, { pid: 101, port: 24678, command: 'node' },
    { pid: 202, port: 41000, command: 'claude' }, { pid: 303, port: 8000, command: 'python3' },
  ]);
  assert.deepStrictEqual(sp.parseLsofListen(''), []);
  assert.deepStrictEqual(sp.parseLsofListen(null), []);
  const cwd = sp.parseLsofCwd(['p101', 'fcwd', `n${P('web')}`, 'p303', 'fcwd', `n${P('api', 'srv')}`].join('\n'));
  assert.strictEqual(cwd.get(101), P('web'));
  assert.strictEqual(cwd.get(303), P('api', 'srv'));
});

test('shaping: grouped by project in the order given, ports ascending, deepest project wins', () => {
  const rows = [
    { pid: 11, port: 5174, command: 'node', cwd: P('web') },
    { pid: 10, port: 3000, command: 'node', cwd: P('web') },
    { pid: 12, port: 8000, command: 'python3', cwd: P('api', 'server') },
    { pid: 13, port: 4321, command: 'node', cwd: P('mono', 'packages', 'site') },
    { pid: 14, port: 9999, command: 'node', cwd: P('elsewhere') },
  ];
  const projects = [{ name: 'API', cwd: P('api') }, P('web'), { cwd: P('mono') }, { name: 'Site', cwd: P('mono', 'packages', 'site') }];
  const g = sp.shapePorts(rows, projects);
  assert.deepStrictEqual(g.map((x) => [x.name, x.ports.map((p) => p.port)]), [['API', [8000]], ['web', [3000, 5174]], ['Site', [4321]]]);
  assert.deepStrictEqual(g[1].ports[0], { port: 3000, pid: 10, command: 'node', url: 'http://localhost:3000/' });
  assert.deepStrictEqual(sp.shapePorts(rows, []), [], 'no projects: nothing listed');
  assert.deepStrictEqual(sp.shapePorts(null, projects), []);
});

test('shaping: agent CLIs, Akron itself, a home-folder or root "project" and duplicates never count', () => {
  const rows = [
    { pid: 20, port: 41000, command: 'claude', cwd: P('web') },
    { pid: 21, port: 41001, command: 'codex', cwd: P('web') },
    { pid: 22, port: 9229, command: 'Electron', cwd: P('web') },
    { pid: 23, port: 5173, command: 'node', cwd: P('web') },
    { pid: 23, port: 5173, command: 'node', cwd: P('web') },
    { pid: 24, port: 7000, command: 'node', cwd: P('web') },
    { pid: 25, port: 6000, command: 'node', cwd: path.join(os.homedir(), 'some-folder') },
  ];
  const g = sp.shapePorts(rows, [P('web'), os.homedir(), path.parse(W).root], { selfPids: [24] });
  assert.deepStrictEqual(g.map((x) => x.ports.map((p) => p.pid + ':' + p.port)), [['23:5173']]);
});

test('shaping: Windows rows (no folder) count by the command line inside the project', () => {
  const rows = [
    { pid: 30, port: 5173, command: 'node', cwd: '', cmdline: `node "${P('web', 'node_modules', 'vite', 'bin', 'vite.js')}"` },
    { pid: 31, port: 5000, command: 'node', cwd: '', cmdline: `node ${P('webapp', 'x.js')}` },
  ];
  const g = sp.shapePorts(rows, [P('web')]);
  assert.deepStrictEqual(g.map((x) => x.ports.map((p) => p.pid)), [[30]], 'web-app is not inside web');
});

test('listeners: lsof is read asynchronously and unreadable output means "unknown", not "none"', async () => {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, args[args.length - 1]]);
    if (args.includes('-iTCP')) return ['p40', 'cnode', 'n*:5173'].join('\n');
    return ['p40', 'fcwd', `n${P('web')}`].join('\n');
  };
  const rows = await sp.listeners({ platform: 'darwin', exec });
  assert.deepStrictEqual(rows, [{ pid: 40, port: 5173, command: 'node', cwd: P('web'), cmdline: '' }]);
  assert.deepStrictEqual(calls.map((c) => c[0]), ['lsof', 'lsof']);
  assert.strictEqual(await sp.listeners({ platform: 'darwin', exec: async () => null }), null);
  assert.deepStrictEqual(await sp.listeners({ platform: 'darwin', exec: async () => '' }), []);
  // Windows (12 Dec): netstat for the listeners, PowerShell only for the new process id.
  require('../electron/devserver').winProcCache.clear();
  const win = await sp.listeners({ platform: 'win32', exec: async (cmd) => (cmd === 'netstat.exe' ? '  TCP    0.0.0.0:5173    0.0.0.0:0    LISTENING    50' : JSON.stringify({ ProcessId: 50, Name: 'node.exe', CommandLine: 'node vite.js' })) });
  assert.deepStrictEqual(win, [{ pid: 50, port: 5173, cwd: '', command: 'node', cmdline: 'node vite.js' }]);
});

test('stop: only a server it lists right now; refuses bad input, agent CLIs and a reused pid', async () => {
  const exec = async (cmd, args) => (args.includes('-iTCP')
    ? ['p60', 'cnode', 'n*:5173', 'p61', 'cclaude', 'n*:41000'].join('\n')
    : ['p60', 'fcwd', `n${P('web')}`, 'p61', 'fcwd', `n${P('web')}`].join('\n'));
  const killed = [];
  const kill = (pid, sig) => killed.push([pid, sig]);
  const opts = { kill, platform: 'darwin', exec };
  assert.deepStrictEqual(await sp.stop({ pid: 60, port: 5173, projects: [P('web')] }, opts), { ok: true, pid: 60, port: 5173 });
  assert.deepStrictEqual(killed, [[60, 'SIGTERM']]);
  for (const bad of [
    { pid: 61, port: 41000, projects: [P('web')] }, // an agent CLI
    { pid: 60, port: 3000, projects: [P('web')] }, // not that port
    { pid: 60, port: 5173, projects: [P('other')] }, // not in these projects
    { pid: 1, port: 5173, projects: [P('web')] },
    { pid: 'x', port: 5173, projects: [P('web')] },
    { pid: 60, port: -1, projects: [P('web')] },
    {},
  ]) {
    const r = await sp.stop(bad, opts);
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
  }
  assert.strictEqual(killed.length, 1, 'nothing else was signalled');
  const r = await sp.stop({ pid: 60, port: 5173, projects: [P('web')] }, { ...opts, kill: () => { throw new Error('EPERM'); } });
  assert.deepStrictEqual(r, { ok: false, error: 'EPERM' });
});
