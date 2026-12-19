'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 18: changePassphrase vs disable, wipeRemote holds the running slot, concurrent changePassphrase.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sync = require('../electron/settings-sync');

const homeDir = () => process.env.AUTOBOT_HOME;
const stateFile = () => path.join(homeDir(), 'settings-sync.json');
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (_) { return {}; } };
const SALT = 'c2FsdHNhbHRzYWx0c2FsdA==';

function setup(call) {
  const secrets = new Map([['settings-sync:passphrase', 'old-passphrase']]);
  fs.mkdirSync(homeDir(), { recursive: true });
  sync.configure({
    allowed: () => true, signedIn: () => true, now: () => Date.now(), deviceName: () => 'Laptop',
    secrets: { get: (k) => secrets.get(k) || '', set: (k, v) => { secrets.set(k, v); }, del: (k) => secrets.delete(k) },
    store: { setSettings() {}, invalidateSkillsCache() {} },
    call, onApplied: null, onProblem: null,
  });
  fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, salt: SALT, pending: [] }));
  return { secrets };
}
const gate = () => { let go; const p = new Promise((r) => { go = r; }); return { p, go }; };

test('disable during changePassphrase DELETE leaves sync off with no passphrase', async () => {
  const g = gate(); const calls = [];
  const { secrets } = setup(async (m, u) => { calls.push(m + ' ' + u); if (m === 'DELETE') await g.p; return {}; });
  const p = sync.changePassphrase({ passphrase: 'brand-new-phrase' });
  await new Promise((r) => setImmediate(r));
  sync.disable();
  g.go();
  const r = await p;
  assert.equal(r.ok, false);
  assert.match(r.error, /turned off/);
  assert.equal(readState().enabled, false);
  assert.equal(secrets.size, 0, 'no passphrase left behind');
  assert.deepEqual(calls, ['DELETE /api/app/sync'], 'nothing uploaded afterwards');
});

test('disable during a failing changePassphrase DELETE stays off', async () => {
  const g = gate();
  const { secrets } = setup(async () => { await g.p; throw new Error('boom'); });
  const p = sync.changePassphrase({ passphrase: 'brand-new-phrase' });
  await new Promise((r) => setImmediate(r));
  sync.disable();
  g.go();
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(readState().enabled, false);
  assert.equal(secrets.size, 0);
});

test('syncNow answers busy during wipeRemote and does not PUT back', async () => {
  const g = gate(); const calls = [];
  setup(async (m, u) => { calls.push(m + ' ' + u); if (m === 'DELETE') await g.p; return { deleted: 2 }; });
  const w = sync.wipeRemote();
  await new Promise((r) => setImmediate(r));
  const s = await sync.syncNow();
  assert.equal(s.ok, false);
  assert.equal(s.busy, true);
  g.go();
  const r = await w;
  assert.equal(r.ok, true);
  assert.equal(r.deleted, 2);
  assert.deepEqual(calls, ['DELETE /api/app/sync']);
  assert.equal(readState().enabled, false);
  // slot released afterwards
  const again = await sync.syncNow();
  assert.notEqual(again.busy, true);
});

test('two concurrent changePassphrase calls: the second is busy', async () => {
  const g = gate(); let deletes = 0;
  // A running sync holds the slot so both callers reach the wait loop.
  setup(async (m) => { if (m === 'DELETE') deletes++; await g.p; return {}; });
  const first = sync.syncNow();
  await new Promise((r) => setImmediate(r));
  const a = sync.changePassphrase({ passphrase: 'first-new-phrase' });
  const b = sync.changePassphrase({ passphrase: 'second-new-phrase' });
  g.go();
  const [ra, rb] = await Promise.all([a, b]);
  await first;
  const busy = [ra, rb].filter((x) => x.busy);
  assert.equal(busy.length, 1);
  assert.equal(deletes, 1);
});
