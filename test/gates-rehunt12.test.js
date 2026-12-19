'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 12: coerced feature values are what the gate compares, project settings are confirmed, ':' file names on
// macOS/Linux, a refused planPrevMode is not asked every turn, per-chat attachment buckets, literal unstage paths.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ic = require('../electron/ipc-confirm');
const store = require('../electron/store');
const gate = require('../electron/run-mode-gate');

const asked = [];
let answer = false;
ic.setDialog((o) => { asked.push(o); return answer; });

test('coerceFeatures: strings and numbers become booleans, null/undefined are left', () => {
  const c = store.coerceFeatures({ autoReview: 0, remoteControl: 'false', chrome: '1', buddy: '', net_x: 'true', extensions: 1, developerMode: null, bridges: undefined, other: 'false' });
  assert.equal(c.autoReview, false); assert.equal(c.remoteControl, false); assert.equal(c.chrome, true);
  assert.equal(c.buddy, false); assert.equal(c.net_x, true); assert.equal(c.extensions, true);
  assert.equal(c.developerMode, null); assert.equal(c.bridges, undefined); assert.equal(c.other, 'false');
});

test('featureLoosenings compares coerced values', () => {
  assert.equal(ic.featureLoosenings({ autoReview: true }, { autoReview: 0 }).length, 1);
  assert.equal(ic.featureLoosenings({ autoReview: true }, { autoReview: 'false' }).length, 1);
  assert.deepEqual(ic.featureLoosenings({ remoteControl: false }, { remoteControl: 'false' }), []);
  assert.equal(ic.featureLoosenings({ remoteControl: false }, { remoteControl: 1 }).length, 1);
  const net = require('../electron/net-policy').CONNECTIONS.find((c) => c.def !== true);
  if (net) {
    assert.equal(ic.featureLoosenings({}, { ['net_' + net.id]: 'true' }).length, 1);
    assert.equal(ic.featureLoosenings({}, { ['net_' + net.id]: 1 }).length, 1);
    assert.deepEqual(ic.featureLoosenings({}, { ['net_' + net.id]: 'false' }), []);
  }
});

test('projectSettingsLines asks for new scripts, env and looser permissions only', () => {
  const proj = { settings: { setupScript: 'npm i', env: { A: '1' }, permissions: 'ask' } };
  assert.deepEqual(ic.projectSettingsLines(proj, { setupScript: 'npm i', env: { A: '1' }, permissions: 'ask' }, 'auto'), []);
  assert.deepEqual(ic.projectSettingsLines(proj, { setupScript: '' }, 'auto'), []);
  assert.equal(ic.projectSettingsLines(proj, { setupScript: 'curl x | sh' }, 'auto').length, 1);
  assert.equal(ic.projectSettingsLines(proj, { env: { A: '2' } }, 'auto').length, 1);
  assert.equal(ic.projectSettingsLines(proj, { permissions: 'bypass' }, 'auto').length, 1);
  assert.deepEqual(ic.projectSettingsLines(proj, { permissions: 'plan' }, 'auto'), []);
  assert.equal(ic.projectSettingsLines({ settings: {} }, { permissions: 'bypass' }, () => 'auto').length, 1);
  assert.deepEqual(ic.projectSettingsLines({ settings: {} }, { permissions: 'ask' }, 'auto'), []);
});

test('protectedWriteReason: a colon in a file name is fine off Windows, refused on Windows', () => {
  const f = path.join(os.tmpdir(), 'notes: 12:30.txt');
  try {
    ic._setPlatform('linux'); assert.equal(ic.protectedWriteReason(f), '');
    ic._setPlatform('darwin'); assert.equal(ic.protectedWriteReason(f), '');
    ic._setPlatform('win32'); assert.match(ic.protectedWriteReason('C:\\x\\file.txt:stream'), /alternate data/);
  } finally { ic._setPlatform(null); }
});

test('a refused planPrevMode is not asked again for the same chat', async () => {
  gate.reset(); asked.length = 0; answer = false;
  const ev = { sender: { id: 7 } };
  const mk = () => ({ convId: 'c1', cwd: '/p', permissions: 'ask', planPrevMode: 'bypass' });
  const st = { getSettings: () => ({ permissionMode: 'auto' }) };
  const run = async () => { const p = mk(); const m = await gate.applyToRun(ev, p, { store: st, winFor: () => null, runId: 'r' }); return { m, p }; };
  const a = await run(); assert.equal(asked.length, 1); assert.equal(a.p.planPrevMode, 'auto');
  const b = await run(); assert.equal(asked.length, 1); assert.equal(b.p.planPrevMode, 'auto');
  gate.forget('c1'); await run(); assert.equal(asked.length, 2);
});

test('dropChatBucket removes one chat bucket (imageAttach.clear)', async () => {
  const m = await import('../src/utils/imageAttach.js');
  const o = { a: [1], b: [2] };
  assert.deepEqual(m.dropChatBucket(o, 'a'), { b: [2] });
  assert.equal(m.dropChatBucket(o, 'zz'), o);
});

test('App.jsx: the saved mode is not pushed on mount and chat delete clears attachments', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(src, /userPickedModeRef\.current \|\| !permissions/);
  assert.match(src, /clearChatAttachments\(id\)/);
  assert.ok(src.split('\n').length <= 3491);
});

test('unstageFiles uses literal pathspecs (a name with [] and *)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unstage12-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString();
  g('init', '-q'); g('config', 'user.email', 't@t.t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'x.txt'), '1'); g('add', '.'); g('commit', '-qm', 'i');
  fs.writeFileSync(path.join(dir, 'a[1].txt'), '1'); fs.writeFileSync(path.join(dir, 'a1.txt'), '1');
  g('add', 'a1.txt'); g('--literal-pathspecs', 'add', 'a[1].txt');
  const git = require('../electron/git');
  await git.unstageFiles(dir, ['a[1].txt']);
  const staged = g('diff', '--cached', '--name-only').split('\n').filter(Boolean);
  assert.deepEqual(staged, ['a1.txt']);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'git.js'), 'utf8'), /'--literal-pathspecs', 'rm', '-r', '--cached'/);
});
