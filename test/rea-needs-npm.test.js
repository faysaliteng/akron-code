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

test('what REA says of itself reaches the person in sentences: a missing extra is no fault, a real one is named', () => {
  // As rea-agents 6.10.1 wrote it in an empty home (1 Jan 2027). The app showed it as it came: "healthy: false environment_healthy: false scope: …".
  const report = (more = []) => JSON.stringify({ healthy: false, environment_healthy: false, scope: { mode: 'audit-wide' }, scope_checks: [
    { name: 'node', ok: true, classification: 'healthy', detail: '22.23.5' }, { name: 'host', ok: true, classification: 'healthy', detail: '27.2.1' },
    { name: 'ghidra', ok: false, classification: 'missing_analysis_engine', detail: 'GHIDRA_INSTALL_DIR is not set', remediation: 'Set GHIDRA_INSTALL_DIR to an extracted Ghidra 12.x (>=12.2) release directory.' },
    { name: 'skill:identity', ok: false, classification: 'config_drift', detail: 'Installed REA skill identity is missing.', remediation: 'Run rea setup to update the installed REA skill.' },
    // On a computer with Claude Code and Codex, and on Linux: REA inside those programs is not Akron's matter.
    { name: 'registration:claude_code', ok: false, classification: 'config_drift', detail: '/home/a/.claude.json', remediation: 'Run rea setup to refresh this registration, then restart the client.' }, { name: 'registration_environment:codex', ok: true, classification: 'unknown', detail: 'unknown' },
    { name: 'hopper', ok: false, classification: 'missing_analysis_engine', remediation: 'Run rea setup to install Hopper.' }, { name: 'hopper-demo-runtime', ok: false, classification: 'missing_dependency', remediation: 'Install Xvfb.' }, ...more] });
  const r = rea.doctorWords(report()); assert.equal(r.ok, true); assert.match(r.output, /^REA works\.\nChecked and fine: Node 22\.23\.5, this computer \(27\.2\.1\)\./); assert.match(r.output, /works without them[\s\S]*- Ghidra: Set GHIDRA_INSTALL_DIR/); assert.doesNotMatch(r.output, /healthy|scope|skill|registration|Xvfb/);
  const bad = rea.doctorWords(report([{ name: 'ilspy', ok: false, classification: 'config_drift', remediation: 'Unset REA_ILSPY_CMD_PATH.' }])); assert.equal(bad.ok, false); assert.match(bad.output, /^REA runs, but something needs a look:\n- ilspy: Unset REA_ILSPY_CMD_PATH\./);
  for (const other of ['', 'rea: command not found', '{}', '{"scope_checks":[]}', 'null']) assert.equal(rea.doctorWords(other), null, other);
});
