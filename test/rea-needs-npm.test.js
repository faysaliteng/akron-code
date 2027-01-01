'use strict';
// REA is put in with npm. The Node that the Rust version's back end runs on (akron-node, beside the program) has no npm,
// and it is found first: "REA install failed: spawn …/npm ENOENT" on all three systems (GitHub, 1 Jan 2027).
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rea = require('../electron/rea');
const parts = require('../electron/parts');
const paths = require('../electron/paths');

const win = process.platform === 'win32'; const exe = win ? 'node.exe' : 'node'; const npmName = win ? 'npm.cmd' : 'npm';
function place(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rea-npm-')));
  const app = path.join(root, 'app', win ? 'akron-node.exe' : 'akron-node'); const other = path.join(root, 'other', exe); const own = path.join(root, 'part');
  for (const f of [app, other]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); }
  const s = rea._nodeSearch; const was = { ...s, PATH: process.env.PATH, canFetch: parts.canFetch, need: parts.need, dir: paths.bundledNodeDir }; const asked = [];
  s.probe = (c) => ({ nodePath: c, version: 'v24.22.1' }); s.probeAsync = async (c) => { asked.push(c); return s.probe(c); }; process.env.PATH = path.join(root, 'nothing'); paths.bundledNodeDir = () => ''; rea.resetCaches();
  t.after(() => { Object.assign(s, { candidates: was.candidates, probe: was.probe, probeAsync: was.probeAsync }); process.env.PATH = was.PATH; parts.canFetch = was.canFetch; parts.need = was.need; paths.bundledNodeDir = was.dir; rea.resetCaches(); fs.rmSync(root, { recursive: true, force: true }); });
  // What npm is asked for, and a package in its place.
  const npm = (dir) => fs.writeFileSync(path.join(dir, npmName), win ? '@exit /b 0\r\n' : `#!/bin/sh\necho "$0 $*" > "${root}/npm.txt"\nexit 0\n`, { mode: 0o755 });
  return { root, app, other, own, s, npm, asked };
}

test('another Node of this computer that has npm puts REA in', { skip: win && 'the stand-in for npm is a shell script' }, async (t) => {
  const { root, app, other, s, npm } = place(t); s.candidates = () => [app, other]; npm(path.dirname(other)); let fetched = 0; parts.canFetch = () => true; parts.need = async () => { fetched += 1; return { ok: false }; };
  assert.equal(rea.resolveNodeRuntime().nodePath, app, 'the app itself still runs REA with its own Node');
  const r = await rea.installOrUpdate({ userDataDir: path.join(root, 'data') });
  assert.equal(r.ok, true); const said = fs.readFileSync(path.join(root, 'npm.txt'), 'utf8'); assert.ok(said.startsWith(path.join(path.dirname(other), 'npm') + ' install '), said); assert.match(said, /rea-agents@\d/); assert.equal(fetched, 0);
});

test('a computer without one gets the app\'s own, but never for the daily upkeep', async (t) => {
  const { app, own, s, npm } = place(t); s.candidates = () => [app]; let fetched = 0; parts.canFetch = (id) => id === 'node';
  parts.need = async (id) => { fetched += 1; assert.equal(id, 'node'); fs.mkdirSync(own, { recursive: true }); fs.writeFileSync(path.join(own, exe), ''); npm(own); paths.bundledNodeDir = () => own; return { ok: true, dir: own }; };
  await assert.rejects(rea.installOrUpdate({ userDataDir: path.join(own, 'data'), unattended: true }), /with npm is required/); assert.equal(fetched, 0);
  assert.equal((await rea.nodeWithNpm()).nodePath, path.join(own, exe)); assert.equal(fetched, 1); await rea.nodeWithNpm(); assert.equal(fetched, 1, 'once');
});

test('the stand-in for Node on PATH is not asked for its version: that would fetch Node', async (t) => {
  const { app, s, npm, asked } = place(t); s.candidates = () => [app]; const dir = path.join(parts.root(), 'bin', 'node'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, exe), ''); npm(dir); process.env.PATH = dir; parts.canFetch = () => false;
  assert.equal(await rea.nodeWithNpm(), null); assert.ok(!asked.some((c) => c.startsWith(dir)), asked.join(' '));
});
