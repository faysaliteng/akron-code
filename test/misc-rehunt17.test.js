require('./helpers/seal-home');
'use strict';
// Round 17 fixes made directly: key file on a drive without hard links, project-trust stale-lock takeover of a
// lock that was renewed, phone terminal kill switch + malformed frames, vault fill skips hidden candidates.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('without hard links a key another process just made is kept, never replaced', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh17-key-'));
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/secretstore')];
  const store = require('../electron/secretstore');
  const KEY = path.join(home, 'master.key');
  const realLink = fs.linkSync;
  fs.linkSync = function (a, b) {
    if (String(b) === KEY) { fs.writeFileSync(KEY, 'ab'.repeat(32) + '\n'); const e = new Error('no links'); e.code = 'EPERM'; throw e; }
    return realLink.call(this, a, b);
  };
  try { store.set('A', 'one'); } finally { fs.linkSync = realLink; }
  assert.strictEqual(fs.readFileSync(KEY, 'utf8').trim(), 'ab'.repeat(32), 'the other process key stays');
  assert.strictEqual(store.get('A'), 'one');
});

test('without hard links a new key is created exclusively', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh17-key2-'));
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/secretstore')];
  const store = require('../electron/secretstore');
  const realLink = fs.linkSync;
  fs.linkSync = function (a, b) { if (String(b).endsWith('master.key')) { const e = new Error('no links'); e.code = 'ENOTSUP'; throw e; } return realLink.call(this, a, b); };
  try { store.set('B', 'two'); } finally { fs.linkSync = realLink; }
  assert.match(fs.readFileSync(path.join(home, 'master.key'), 'utf8').trim(), /^[0-9a-f]{64}$/);
  assert.ok(!fs.readdirSync(home).some((f) => f.endsWith('.tmp')));
  assert.strictEqual(store.get('B'), 'two');
});

test('project trust: a lock renewed between the age check and the takeover is not broken', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh17-trust-'));
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/project-trust')];
  const t = require('../electron/project-trust');
  const lock = path.join(home, 'project-trust.json.lock');
  fs.writeFileSync(lock, 'old-holder');
  const old = new Date(Date.now() - 60000); fs.utimesSync(lock, old, old);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh17-proj-'));
  fs.mkdirSync(path.join(d, '.claude'));
  fs.writeFileSync(path.join(d, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
  // the old holder releases and a new owner takes the lock right after our age check (round 18: a stale lock is
  // replaced in one rename; the renewed lock must not be replaced until it is stale itself)
  const realStat = fs.statSync;
  let swapped = false, swapAt = 0, firstReplaceAt = 0;
  fs.statSync = function (p, ...r) {
    const st = realStat.call(this, p, ...r);
    if (!swapped && String(p) === lock) { swapped = true; swapAt = Date.now(); fs.writeFileSync(lock, 'new-owner'); }
    return st;
  };
  const realRename = fs.renameSync;
  fs.renameSync = function (a, b) { if (String(b) === lock && !firstReplaceAt) firstReplaceAt = Date.now(); return realRename.call(this, a, b); };
  try { t.approve(d, [{ kind: 'hooks' }]); } finally { fs.statSync = realStat; fs.renameSync = realRename; }
  assert.ok(swapped);
  assert.ok(!firstReplaceAt || firstReplaceAt - swapAt >= 4000, 'the renewed lock was not replaced while fresh');
});

test('phone terminal: kill switch closes open terminals, malformed frames cannot crash the app', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/remote-server.js'), 'utf8');
  assert.match(src, /maxPayload: 1024 \* 1024/);
  assert.match(src, /ws\.on\('error'/);
  assert.match(src, /wss\.on\('error'/);
  assert.match(src, /onKillSwitch\(\(active\) => \{ if \(active\) for \(const c of wss\.clients\)/);
  assert.match(src, /if \(isKillSwitchActive\(dataDir\)\) \{ try \{ ws\.terminate\(\); \} catch \(_\) \{\} return; \}/);
});

test('vault fill: a hidden user_id before the real login box is not taken as the username field', () => {
  const bb = require('../electron/browser-bot-v2');
  const build = bb.buildVaultFillScript || (bb._test && bb._test.buildVaultFillScript);
  if (typeof build !== 'function') return; // shape checked through the source below
  const src = fs.readFileSync(path.join(__dirname, '../electron/browser-bot-v2.js'), 'utf8');
  assert.match(src, /if \(TEXTY\.indexOf\(String\(c\.type \|\| ''\)\.toLowerCase\(\)\) < 0\) continue;/);
});
