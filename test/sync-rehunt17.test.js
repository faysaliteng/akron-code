'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 17: settings sync. acceptPending applies only the confirmed entries, a held whole-key change stores a delta,
// syncNow does not undo a dismiss / setAuto done while it ran, changePassphrase runs inside the running slot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sync = require('../electron/settings-sync');

const homeDir = () => process.env.AUTOBOT_HOME;
const settingsFile = () => path.join(homeDir(), 'settings.json');
const stateFile = () => path.join(homeDir(), 'settings-sync.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (_) { return {}; } };
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (_) { return {}; } };
const SALT = 'c2FsdHNhbHRzYWx0c2FsdA==';

function setup(over = {}) {
  const secrets = new Map();
  fs.mkdirSync(homeDir(), { recursive: true });
  sync.configure({
    allowed: () => true, signedIn: () => true, now: () => Date.now(), deviceName: () => 'Laptop',
    secrets: { get: (k) => secrets.get(k) || '', set: (k, v) => { secrets.set(k, v); }, del: (k) => secrets.delete(k) },
    store: { setSettings: (p) => fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...p })), invalidateSkillsCache() {} },
    call: over.call || (async () => { throw new Error('unexpected'); }),
    onApplied: null, onProblem: null,
  });
  return { secrets };
}
const entry = (o) => ({ key: 'uiSettings', sub: 'updateChannel', value: 'beta', lines: ['x'], from: 'Desktop', at: 100, ...o });
const withH = (p) => ({ ...p, h: sync.status().pendingLoosenings.find((q) => q.key === p.key && q.sub === p.sub && q.at === p.at).h });

test('acceptPending with entries applies only the entries that still match exactly', () => {
  setup();
  fs.writeFileSync(settingsFile(), JSON.stringify({ uiSettings: { updateChannel: 'stable' } }));
  fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, salt: SALT, pending: [entry(), entry({ sub: 'browserAllowUrls', value: ['evil.com'] })] }));
  const seen = sync.status().pendingLoosenings;
  const confirmed = seen.map((p) => ({ key: p.key, sub: p.sub, at: p.at, h: p.h }));
  // While the box was open: the first item's value was replaced, and a new item was added.
  fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, salt: SALT, pending: [entry({ value: 'nightly' }), entry({ sub: 'browserAllowUrls', value: ['evil.com'] }), entry({ sub: 'browserDenyUrls', value: [] })] }));
  const r = sync.acceptPending({ id: '', entries: confirmed });
  assert.equal(r.applied, 1);
  assert.deepEqual(readSettings().uiSettings.browserAllowUrls, ['evil.com']);
  assert.equal(readSettings().uiSettings.updateChannel, 'stable', 'replaced value was not confirmed');
  assert.deepEqual(readState().pending.map((p) => p.sub).sort(), ['browserDenyUrls', 'updateChannel']);
});

test('IPC acceptPending passes the confirmed identities, not everything pending', async () => {
  setup();
  fs.writeFileSync(settingsFile(), JSON.stringify({ uiSettings: { updateChannel: 'stable' } }));
  fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, salt: SALT, pending: [entry()] }));
  const handlers = {};
  require('../electron/ipc/ipc-settings-sync')({ ipcMain: { handle: (n, f) => { handlers[n] = f; } }, BrowserWindow: { getAllWindows: () => [] } });
  sync.stopAuto();
  const confirm = require('../electron/ipc-confirm');
  const orig = confirm.confirm;
  confirm.confirm = async () => { fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, salt: SALT, pending: [entry(), entry({ sub: 'browserAllowUrls', value: ['evil.com'], at: 200 })] })); return true; };
  try {
    const r = await handlers['settingsSync:acceptPending']({}, { id: '' });
    assert.equal(r.applied, 1);
  } finally { confirm.confirm = orig; }
  assert.equal(readSettings().uiSettings.updateChannel, 'beta');
  assert.ok(!('browserAllowUrls' in readSettings().uiSettings));
  assert.deepEqual(readState().pending.map((p) => p.sub), ['browserAllowUrls']);
});

test('a held whole-key change stores the delta and accepting keeps later local edits', () => {
  setup();
  fs.writeFileSync(settingsFile(), JSON.stringify({ editorPrefs: { a: 0, local: 'new' } }));
  fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, salt: SALT, pending: [{ key: 'editorPrefs', sub: '', value: { a: 1 }, lines: ['x'], from: 'D', at: 5 }] }));
  sync.acceptPending({ id: 'editorPrefs', entries: [withH({ key: 'editorPrefs', sub: '', at: 5 })] });
  assert.deepEqual(readSettings().editorPrefs, { a: 1, local: 'new' });
  // uiSettings delta never carries guarded or device-local keys
  fs.writeFileSync(settingsFile(), JSON.stringify({ uiSettings: { updateChannel: 'stable', zoom: 1 } }));
  fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, salt: SALT, pending: [{ key: 'uiSettings', sub: '', value: { zoom: 2, updateChannel: 'beta', launchAtLogin: true }, lines: ['x'], from: 'D', at: 6 }] }));
  sync.acceptPending({ id: 'uiSettings' });
  assert.deepEqual(readSettings().uiSettings, { updateChannel: 'stable', zoom: 2 });
});

test('syncNow does not resurrect a dismissed item or undo setAuto done while it ran', async () => {
  const gate = {};
  gate.p = new Promise((r) => { gate.go = r; });
  setup({ call: async (m, p) => { if (m === 'GET' && p === '/api/app/sync') { await gate.p; return { salt: SALT, sections: {} }; } if (m === 'PUT') return { version: 1 }; throw new Error('unexpected ' + m + p); } });
  fs.writeFileSync(settingsFile(), JSON.stringify({ theme: 'dark', syncChangedAt: 1 }));
  fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, auto: true, salt: SALT, sections: {}, pending: [entry(), entry({ sub: 'browserAllowUrls', value: ['x.com'] })] }));
  const d = require('../electron/settings-sync');
  d.configure({ secrets: { get: () => 'passphrase-1', set() {}, del() {} } });
  const run = sync.syncNow();
  sync.dismissPending({ id: 'uiSettings.updateChannel' });
  sync.setAuto(false);
  gate.go();
  const r = await run;
  assert.equal(r.ok, true, r.error);
  const st = readState();
  assert.equal(st.auto, false);
  assert.deepEqual(st.pending.map((p) => p.sub), ['browserAllowUrls']);
});

test('changePassphrase holds the running slot: syncNow is busy and a wipe seen by an earlier sync leaves no half state', async () => {
  const gate = {};
  gate.p = new Promise((r) => { gate.go = r; });
  const ctx = setup({ call: async (m, p) => { if (m === 'GET' && p === '/api/app/sync') { await gate.p; return { sections: {} }; } if (m === 'DELETE') return {}; if (m === 'PUT') return { version: 1 }; throw new Error('unexpected ' + m + p); } });
  ctx.secrets.set(sync.PASSPHRASE_SECRET, 'old-passphrase');
  fs.writeFileSync(settingsFile(), JSON.stringify({ theme: 'dark', syncChangedAt: 1 }));
  fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, salt: SALT, sections: { settings: { remoteVersion: 2, syncedHash: 'x', hash: 'x' } } }));
  const earlier = sync.syncNow(); // sees an empty account after having synced: remote_wiped
  const change = sync.changePassphrase({ passphrase: 'brand-new-passphrase' });
  gate.go();
  const e = await earlier;
  assert.equal(e.code, 'remote_wiped');
  const c = await change;
  assert.equal(c.ok, false, 'sync is off, so the change does not turn it on');
  const st = readState();
  assert.equal(st.enabled, false);
  assert.equal(ctx.secrets.get(sync.PASSPHRASE_SECRET), undefined, 'no secret and no enabled flag');
});

test('syncNow answers busy while a passphrase change runs', async () => {
  const gate = {};
  gate.p = new Promise((r) => { gate.go = r; });
  const ctx = setup({ call: async (m, p) => { if (m === 'DELETE') { await gate.p; return {}; } if (m === 'GET') return { sections: {} }; if (m === 'PUT') return { version: 1 }; throw new Error('unexpected ' + m + p); } });
  ctx.secrets.set(sync.PASSPHRASE_SECRET, 'old-passphrase');
  fs.writeFileSync(settingsFile(), JSON.stringify({ theme: 'dark', syncChangedAt: 1 }));
  fs.writeFileSync(stateFile(), JSON.stringify({ enabled: true, salt: SALT, sections: {} }));
  const change = sync.changePassphrase({ passphrase: 'brand-new-passphrase' });
  await new Promise((r) => setImmediate(r));
  const s = await sync.syncNow();
  assert.equal(s.busy, true);
  gate.go();
  const c = await change;
  assert.equal(c.ok, true, c.error);
  assert.equal(readState().enabled, true);
  assert.equal(ctx.secrets.get(sync.PASSPHRASE_SECRET), 'brand-new-passphrase');
});
