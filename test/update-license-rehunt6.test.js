'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');

test('Settings: a missing window.confirm never forces the install', () => {
  const src = fs.readFileSync(path.join(root, 'src/components/settings/SettingsSections.jsx'), 'utf8');
  assert.ok(/const ok = typeof window\.confirm === 'function' && window\.confirm\(/.test(src));
  assert.ok(!/typeof window\.confirm !== 'function' \|\|/.test(src));
});

test('Linux relaunch waits for the old PID to exit before starting the new AppImage', async () => {
  const { LINUX_RELAUNCH_SCRIPT } = require('../electron/updater');
  const src = fs.readFileSync(path.join(root, 'electron/updater.js'), 'utf8');
  assert.ok(/spawn\('\/bin\/sh', \['-c', LINUX_RELAUNCH_SCRIPT, 'sh', String\(process\.pid\), swapped\.target\]/.test(src));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-relaunch-'));
  const marker = path.join(dir, 'marker with space');
  const target = path.join(dir, 'new app.sh');
  fs.writeFileSync(target, `#!/bin/sh\necho started > "${marker}"\n`, { mode: 0o755 });
  const old = spawn('/bin/sh', ['-c', 'sleep 1.5']);
  const pid = old.pid;
  const exited = new Promise((r) => old.on('exit', () => r(Date.now())));
  const sh = spawn('/bin/sh', ['-c', LINUX_RELAUNCH_SCRIPT, 'sh', String(pid), target], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(!fs.existsSync(marker), 'not started while the old process is alive');
  const exitAt = await exited;
  await new Promise((r) => sh.on('exit', r));
  assert.ok(fs.existsSync(marker), 'started after the old process exited');
  assert.ok(fs.statSync(marker).mtimeMs >= exitAt - 50);
  fs.rmSync(dir, { recursive: true, force: true });
});

// License: temp AUTOBOT_HOME only
const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
function sign(payload) {
  const p = Buffer.from(JSON.stringify({ v: 1, uid: 1, em: 'a@b.c', did: 'dev-1', act: true, st: 'trialing', end: Date.now() + 20 * 86400e3, iat: Date.now(), ...payload })).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), kp.privateKey).toString('base64url');
}
function freshHome() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-lic-'));
  process.env.AUTOBOT_HOME = h;
  return h;
}

test('corrupt account.json keeps the device id and a .bad copy', async () => {
  const lic = require('../electron/license');
  const h = freshHome();
  lic.configure({ secretstore: null, fetch: async () => { throw new Error('offline'); } });
  const id1 = (await lic.verifyCode('a@b.c', '1').then(() => null), fs.readFileSync(path.join(h, 'device-id'), 'utf8').trim());
  assert.ok(id1);
  assert.strictEqual(fs.statSync(path.join(h, 'device-id')).mode & 0o777, 0o600);
  fs.writeFileSync(path.join(h, 'account.json'), '{ not json');
  const calls = [];
  lic.configure({ fetch: async (u, o) => { calls.push(JSON.parse(o.body)); throw new Error('offline'); } });
  await lic.verifyCode('a@b.c', '1');
  assert.strictEqual(calls[0].device_id, id1, 'same device id after corruption');
  assert.strictEqual(fs.readFileSync(path.join(h, 'account.json'), 'utf8'), '{ not json', 'bad file not overwritten');
  assert.strictEqual(fs.readFileSync(path.join(h, 'account.json.bad'), 'utf8'), '{ not json');
  // even with the device-id file gone and account.json unreadable, the bad file is not overwritten
  fs.rmSync(path.join(h, 'device-id'));
  await lic.verifyCode('a@b.c', '1');
  assert.strictEqual(fs.readFileSync(path.join(h, 'account.json'), 'utf8'), '{ not json');
  assert.ok(fs.existsSync(path.join(h, 'device-id')));
});

test('refresh adopts a validly signed device id for this account', async () => {
  const lic = require('../electron/license');
  const h = freshHome();
  const store = new Map([['akron:account-token', 'tok']]);
  const secretstore = { get: (k) => store.get(k), set: (k, v) => store.set(k, v), del: (k) => store.delete(k) };
  fs.writeFileSync(path.join(h, 'account.json'), JSON.stringify({ deviceId: 'local-id-xyz', email: 'a@b.c' }));
  const signed = sign({ did: 'server-id-abc' });
  lic.configure({ secretstore, isPackaged: false, testKey: PUB, fetch: async () => ({ ok: true, json: async () => ({ user: { email: 'a@b.c' }, active: true, signed }) }) });
  const r = await lic.refresh();
  assert.strictEqual(fs.readFileSync(path.join(h, 'device-id'), 'utf8').trim(), 'server-id-abc');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(h, 'account.json'), 'utf8')).deviceId, 'server-id-abc');
  assert.strictEqual(r.reason, 'active');
  assert.strictEqual(r.allowed, true);
  // a payload for another account is not adopted
  const h2 = freshHome();
  fs.writeFileSync(path.join(h2, 'account.json'), JSON.stringify({ deviceId: 'local-id-xyz', email: 'a@b.c' }));
  const other = sign({ did: 'evil-id-0000', em: 'z@z.z' });
  lic.configure({ fetch: async () => ({ ok: true, json: async () => ({ user: { email: 'a@b.c' }, active: true, signed: other }) }) });
  await lic.refresh();
  assert.notStrictEqual(JSON.parse(fs.readFileSync(path.join(h2, 'account.json'), 'utf8')).deviceId, 'evil-id-0000');
});
