'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Akron Doctor: project folders on a vanished drive are found, told to the owner,
// and the doctor re-checks while the app runs (not only at startup).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-docfold-'));
process.env.AUTOBOT_HOME = path.join(tmp, 'home');
const { inspect, createFolderCheck } = require('../electron/doctor-folders');
const selfHeal = require('../electron/self-heal');

test('a folder that links to an unplugged drive is reported, a normal one is fine', async () => {
  const good = path.join(tmp, 'good');
  fs.mkdirSync(good);
  const dangling = path.join(tmp, 'Akron Bot');
  fs.symlinkSync(path.join(tmp, 'NoSuchDrive', 'Akron Bot'), dangling);
  assert.strictEqual(inspect(good).ok, true);
  assert.strictEqual(inspect(path.join(tmp, 'not-yet')).ok, true, 'a missing folder is created on first use');
  const bad = inspect(dangling);
  assert.strictEqual(bad.ok, false);
  assert.match(bad.why, /drive unplugged/);

  const check = createFolderCheck({ folders: [{ label: 'Project folder root', dir: dangling }, { label: 'Plugins', dir: good }] });
  const r = await check.check();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.level, 'fail');
  assert.strictEqual(r.manual, true, 'never deletes the owner\'s link');
  assert.match(r.detail, /Project folder root/);
});

test('the doctor runs the folder check and a turn error about it points there', async () => {
  const dangling = path.join(tmp, 'gone-link');
  fs.symlinkSync(path.join(tmp, 'Gone', 'x'), dangling);
  const doc = selfHeal.createDoctor({ home: path.join(tmp, 'home'), deps: { folders: [{ label: 'Project folder root', dir: dangling }] } });
  assert.ok(doc.list().some((c) => c.id === 'project-folders' && c.auto));
  const res = await doc.run({ ids: ['project-folders'], fix: 'none' });
  assert.strictEqual(res.results[0].status, 'fail');
  assert.deepStrictEqual(selfHeal.classifyEnvError("Project folder: /Users/x/Akron Bot/site is not available (is its drive unplugged?)"), ['project-folders']);
});

test('doctor IPC tells unfixable problems, watches folders while running, hears workspace fallbacks', () => {
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-self-heal.js'), 'utf8');
  assert.match(ipc, /function tellProblems/);
  assert.match(ipc, /setInterval\(watchFolders, FOLDER_WATCH_MS\)/);
  assert.match(ipc, /workspace'\)\.onFallback\(/);
  assert.match(ipc, /new Notification\(/);
});

test('a workspace fallback is announced to listeners', () => {
  const ws = require('../electron/workspace');
  const seen = [];
  ws.onFallback((info) => seen.push(info));
  const blocker = path.join(tmp, 'a-file');
  fs.writeFileSync(blocker, 'x');
  ws.usable(path.join(blocker, 'child'), 'child', { fallbackRoot: path.join(tmp, 'fb') });
  assert.strictEqual(seen.length, 1);
  assert.ok(seen[0].reason);
});
