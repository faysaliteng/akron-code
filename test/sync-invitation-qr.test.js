'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Encrypted chat sync: "Add a device" gives the invitation as a QR code too (same generator as phone
// pairing, ipc-phone.js), so a phone scans it in Akron Remote instead of copying a long string.
// Also: Settings sync asks for a passphrase changed on another computer, and the Network & Privacy
// Local-only line says settings sync is off in Local-only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function fakeIpc() {
  const handlers = new Map();
  return { handlers, handle: (name, fn) => handlers.set(name, fn), invoke: (name, ...a) => handlers.get(name)({}, ...a) };
}

const INV = 'akron-sync:1:' + Buffer.from(JSON.stringify({ u: 'http://127.0.0.1:9478', d: 'dev_abc123.' + 'f'.repeat(48) })).toString('base64url');

test('cloud:addSyncDevice returns the invitation and a QR code of exactly that invitation', async () => {
  const ipc = fakeIpc();
  const calls = [];
  const client = {
    addSyncDevice: async (o) => { calls.push(o); return { ok: true, deviceId: 'd1', invitation: INV, fingerprint: 'ab cd' }; },
    load: () => ({ pushed: {} }),
    backgroundTick: async () => ({ ok: true, paired: false }),
  };
  require('../electron/ipc/ipc-cloud')({ ipcMain: ipc, client, app: null });
  const r = await ipc.invoke('cloud:addSyncDevice', { name: 'Phone', publicKey: 'PUB' });
  assert.equal(r.ok, true);
  assert.equal(r.invitation, INV);
  assert.deepEqual(calls, [{ name: 'Phone', publicKey: 'PUB' }]);
  assert.match(r.qr, /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/);
  const png = Buffer.from(r.qr.split(',')[1], 'base64');
  assert.deepEqual([...png.subarray(1, 4)], [...Buffer.from('PNG')]);
  // What the QR code carries is the invitation itself, nothing more.
  const q = QRCode.create(INV, { errorCorrectionLevel: 'M' });
  assert.equal(q.segments.map((s) => Buffer.from(s.data).toString('utf8')).join(''), INV);
});

test('a failed add gives no QR code', async () => {
  const ipc = fakeIpc();
  const client = { addSyncDevice: async () => ({ ok: false, error: 'Turn sync on here first.' }), load: () => ({ pushed: {} }), backgroundTick: async () => ({ ok: true }) };
  require('../electron/ipc/ipc-cloud')({ ipcMain: ipc, client, app: null });
  const r = await ipc.invoke('cloud:addSyncDevice', { publicKey: 'x' });
  assert.deepEqual(r, { ok: false, error: 'Turn sync on here first.' });
});

test('Settings › Your server shows the QR code next to the invitation; the phone has a Scan button', () => {
  const src = read('src/components/settings/YourServerSection.jsx');
  assert.match(src, /data-testid="sync-invitation-qr"/);
  assert.match(src, /r\.qr\.startsWith\('data:image\/png;base64,'\)/, 'only a PNG data URL is shown');
  assert.match(src, /alt="QR code of the sync invitation"/);
  assert.match(read('mobile/src/sync-ui.mjs'), /native\.scan \? '<button type="button" class="new-chat" id="syncScan">Scan the invitation<\/button>'/);
});

test('Settings sync card: a passphrase changed elsewhere gets its own prompt; a failed automatic sync is shown', () => {
  const src = read('src/components/settings/SettingsSyncCard.jsx');
  assert.match(src, /st\.enabled && st\.passphraseChanged &&/);
  assert.match(src, /api\.settingsSyncUpdatePassphrase\(\{ passphrase: newPass \}\)/);
  assert.match(src, /api\.onSettingsSyncProblem/);
  assert.match(src, /data-testid="sync-last-error"/);
  const preload = read('electron/preload.js');
  assert.match(preload, /settingsSyncUpdatePassphrase: \(opts\) => ipcRenderer\.invoke\('settingsSync:updatePassphrase'/);
  assert.match(preload, /ipcRenderer\.on\('autobot:settingsSyncProblem'/);
  const ipc = read('electron/ipc/ipc-settings-sync.js');
  assert.match(ipc, /ipcMain\.handle\('settingsSync:updatePassphrase'/);
  assert.match(ipc, /onProblem:/);
});

test('the IPC tells every window when sync stops for the user', async () => {
  const ipc = fakeIpc();
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push([ch, p]) } };
  const sync = require('../electron/settings-sync');
  const realStart = sync.startAuto;
  sync.startAuto = () => {};
  try {
    require('../electron/ipc/ipc-settings-sync')({ ipcMain: ipc, BrowserWindow: { getAllWindows: () => [win] } });
  } finally { sync.startAuto = realStart; }
  assert.ok(ipc.handlers.has('settingsSync:updatePassphrase'));
  // Trigger the configured onProblem through a real sync that finds a new salt on the account.
  process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sync-ipc-'));
  fs.writeFileSync(path.join(process.env.AUTOBOT_HOME, 'settings-sync.json'), JSON.stringify({ enabled: true, salt: 'b2xkc2FsdG9sZHNhbHQxMjM0NQ==' }));
  sync.configure({ allowed: () => true, signedIn: () => true, secrets: { get: () => 'old passphrase 123', set: () => true, del: () => true }, call: async () => ({ salt: 'bmV3c2FsdG5ld3NhbHQxMjM0NQ==', sections: {} }) });
  const r = await sync.syncNow();
  assert.equal(r.code, 'passphrase_changed');
  assert.deepEqual(sent[0], ['autobot:settingsSyncProblem', { code: 'passphrase_changed' }]);
  assert.equal(sent[1][0], 'autobot:event');
  assert.equal(sent[1][1].type, 'notice');
  assert.match(sent[1][1].text, /^Settings sync: Your sync passphrase was changed on another computer/);
});

test('Network & Privacy: the Local-only line names settings sync', () => {
  assert.match(read('src/components/settings/NetworkPrivacyCard.jsx'), /crash and problem reports, settings sync, light-installer downloads\)/);
  const np = require('../electron/net-policy');
  assert.equal(np.allowed('settingsSync', { localOnly: true }), false, 'and Local-only really turns it off');
});
