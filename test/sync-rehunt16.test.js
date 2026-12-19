'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 16: settings sync must not loosen safety silently, device-local keys never travel,
// disableSync/changePassphrase must not leave sync half broken, revoke is honest about the key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sync = require('../electron/settings-sync');
const { createCloudClient } = require('../electron/cloud-client');

const homeDir = () => process.env.AUTOBOT_HOME;
const settingsFile = () => path.join(homeDir(), 'settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (_) { return {}; } };

function setup(over = {}) {
  const calls = [];
  const secrets = new Map();
  const saved = [];
  let remote = {};
  sync.configure({
    allowed: () => true, signedIn: () => true, now: () => Date.now(), deviceName: () => 'Laptop',
    secrets: { get: (k) => secrets.get(k) || '', set: (k, v) => { if (over.failSet) throw new Error('keychain locked'); secrets.set(k, v); }, del: (k) => secrets.delete(k) },
    store: { setSettings: (p) => { saved.push(p); fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...p })); }, invalidateSkillsCache() {} },
    call: async (m, p, b) => { calls.push([m, p]); if (over.call) return over.call(m, p, b, remote); throw new Error('unexpected ' + m + ' ' + p); },
    onApplied: null, onProblem: null,
  });
  return { calls, secrets, saved };
}

test('pickSettings drops device-local uiSettings keys (push and apply)', () => {
  const out = sync.pickSettings({ uiSettings: { launchAtLogin: true, preventSleep: true, keepInTray: true, browserDownloadsDir: '/x', zoom: 1 }, theme: 'dark' });
  assert.deepEqual(out.uiSettings, { zoom: 1 });
});

test('apply holds loosening uiSettings keys as pending and keeps local values', () => {
  const { saved } = setup();
  fs.mkdirSync(homeDir(), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify({ uiSettings: { browserAllowUrls: ['a.com'], browserDenyUrls: ['bad.com', 'worse.com'], updateChannel: 'stable', zoom: 1 } }));
  const r = sync.apply('settings', { uiSettings: { browserAllowUrls: ['a.com', 'evil.com'], browserDenyUrls: ['bad.com'], updateChannel: 'beta', zoom: 2, launchAtLogin: true, browserDownloadsDir: '/tmp/x' } }, { device: 'Desktop' });
  assert.deepEqual(r.pending.map((p) => p.sub).sort(), ['browserAllowUrls', 'browserDenyUrls', 'updateChannel']);
  assert.equal(r.pending[0].from, 'Desktop');
  assert.equal(saved.length, 1);
  const ui = saved[0].uiSettings;
  assert.equal(ui.zoom, 2, 'harmless keys still apply');
  assert.deepEqual(ui.browserAllowUrls, ['a.com']);
  assert.deepEqual(ui.browserDenyUrls, ['bad.com', 'worse.com']);
  assert.equal(ui.updateChannel, 'stable');
  assert.ok(!('launchAtLogin' in ui) && !('browserDownloadsDir' in ui));
});

test('tightening uiSettings (fewer allowed, more denied) applies without a hold', () => {
  setup();
  fs.writeFileSync(settingsFile(), JSON.stringify({ uiSettings: { browserAllowUrls: ['a.com', 'b.com'], browserDenyUrls: ['x.com'] } }));
  const r = sync.apply('settings', { uiSettings: { browserAllowUrls: ['a.com'], browserDenyUrls: ['x.com', 'y.com'] } });
  assert.equal(r.pending.length, 0);
  assert.equal(r.changed, true);
});

test('syncNow records pending in state/status and acceptPending applies it', async () => {
  const ctx = setup();
  const key = sync.deriveKey('passphrase-1', 'c2FsdHNhbHRzYWx0c2FsdA==');
  const blob = sync.seal(key, { section: 'settings', data: { uiSettings: { updateChannel: 'beta' } }, updatedAt: Date.now() + 5000, device: 'Desktop' });
  fs.writeFileSync(settingsFile(), JSON.stringify({ uiSettings: { updateChannel: 'stable' }, syncChangedAt: 1 }));
  ctx.secrets.set(sync.PASSPHRASE_SECRET, 'passphrase-1');
  fs.writeFileSync(path.join(homeDir(), 'settings-sync.json'), JSON.stringify({ enabled: true, salt: 'c2FsdHNhbHRzYWx0c2FsdA==', sections: {} }));
  sync.configure({
    call: async (m, p) => {
      if (m === 'GET' && p === '/api/app/sync') return { salt: 'c2FsdHNhbHRzYWx0c2FsdA==', sections: { settings: { version: 3 } } };
      if (m === 'GET' && p === '/api/app/sync/settings') return { ciphertext: blob, version: 3, device_name: 'Desktop' };
      if (m === 'PUT') return { version: 4 };
      throw new Error('unexpected ' + m + p);
    },
  });
  const r = await sync.syncNow();
  assert.equal(r.ok, true, r.error);
  assert.equal(readSettings().uiSettings.updateChannel, 'stable', 'local value kept');
  const st = sync.status();
  assert.equal(st.pendingLoosenings.length, 1);
  assert.equal(st.pendingLoosenings[0].sub, 'updateChannel');
  const a = sync.acceptPending({ id: 'uiSettings.updateChannel' });
  assert.equal(a.applied, 1);
  assert.equal(readSettings().uiSettings.updateChannel, 'beta');
  assert.equal(sync.status().pendingLoosenings.length, 0);
});

test('changePassphrase: a failing secret store touches nothing on the account', async () => {
  const ctx = setup({ failSet: true, call: async () => ({}) });
  fs.writeFileSync(path.join(homeDir(), 'settings-sync.json'), JSON.stringify({ enabled: true, salt: 'abc', sections: {} }));
  const r = await sync.changePassphrase({ passphrase: 'a-new-passphrase' });
  assert.equal(r.ok, false);
  assert.match(r.error, /nothing was changed/);
  assert.equal(ctx.calls.filter(([m]) => m === 'DELETE').length, 0, 'server copy not wiped');
});

test('changePassphrase: a failing wipe puts the old passphrase back', async () => {
  const ctx = setup({ call: async (m) => { if (m === 'DELETE') throw new Error('offline'); return {}; } });
  ctx.secrets.set(sync.PASSPHRASE_SECRET, 'old-passphrase');
  fs.writeFileSync(path.join(homeDir(), 'settings-sync.json'), JSON.stringify({ enabled: true, salt: 'abc', sections: {} }));
  const r = await sync.changePassphrase({ passphrase: 'a-new-passphrase' });
  assert.equal(r.ok, false);
  assert.equal(ctx.secrets.get(sync.PASSPHRASE_SECRET), 'old-passphrase');
  assert.equal(sync._readState().salt, 'abc');
});

function cloud(remoteFetch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc16-'));
  const statePath = path.join(dir, 'cloud-server.json');
  fs.writeFileSync(statePath, JSON.stringify({ server: { url: 'https://s.test', name: 'S', profileId: 'p' }, sync: { enabled: true, deviceId: 'dev1' } }));
  const store = new Map();
  const secretstore = { get: (k) => store.get(k) || '', set: (k, v) => store.set(k, v), del: (k) => store.delete(k) };
  const groupKey = Buffer.alloc(32, 7).toString('base64');
  store.set('akron:cloud-sync-v1', JSON.stringify({ deviceId: 'dev1', deviceToken: 't', publicKey: 'pk', privateKey: 'sk', groupKey }));
  const c = createCloudClient({ statePath, environments: { remoteFetch }, secretstore, sessionDb: {}, scheduler: {}, broadcast() {} });
  return { c, store, statePath };
}

test('disableSync forget: server failure forgets nothing; success or forgetLocalOnly forgets', async () => {
  let fail = true;
  const { c, store, statePath } = cloud(async () => { if (fail) throw new Error('down'); return { ok: true }; });
  const r = await c.disableSync({ forget: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /nothing was forgotten/);
  assert.ok(store.get('akron:cloud-sync-v1'));
  assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).sync.deviceId, 'dev1');
  fail = false;
  const r2 = await c.disableSync({ forget: true });
  assert.equal(r2.ok, true);
  assert.equal(r2.serverRemoved, true);
  assert.equal(store.get('akron:cloud-sync-v1'), undefined);
  const x = cloud(async () => { throw new Error('down'); });
  const r3 = await x.c.disableSync({ forgetLocalOnly: true });
  assert.equal(r3.ok, true);
  assert.equal(r3.serverRemoved, false);
  assert.equal(x.store.get('akron:cloud-sync-v1'), undefined);
});

test('revokeSyncDevice says the key was not rotated; devices carry a group-key fingerprint', async () => {
  const { c } = cloud(async (_p, method, ep) => (method === 'GET' ? { devices: [{ id: 'dev1' }, { id: 'dev2' }] } : { ok: true }));
  const r = await c.revokeSyncDevice('dev2');
  assert.equal(r.keyNotRotated, true);
  assert.match(r.message, /can still read/);
  const l = await c.listSyncDevices();
  assert.match(l.groupKeyFingerprint, /^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
  assert.equal(l.devices.find((d) => d.id === 'dev1').groupKeyFingerprint, l.groupKeyFingerprint);
  assert.ok(l.fingerprintNote);
  assert.equal((await c.status()).sync.groupKeyFingerprint, l.groupKeyFingerprint);
});
