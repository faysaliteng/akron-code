'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// What Electron's safeStorage sealed opens in the Rust version, and the other way round (src-tauri/native/src/seal). On a
// Mac only with Chromium's mock keychain, which is what the app itself uses there: never the person's own keychain.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-seal-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const NAME = 'Akron Seal Test';
const ours = require('../electron/native/secrets').safeStorage(() => ({ name: NAME, dir: root, mock: true }));
const there = Boolean(require('../electron/native').area('secrets'));
const skip = !there ? 'no Rust library with this area here' : (process.platform === 'linux' ? 'the app does without a keyring on Linux' : false);
const TEXTS = ['made-up-key-123', 'grüße ধন্যবাদ \u{1F511}', 'x'.repeat(5000), '0123456789abcdef'];

test('what is sealed can be opened, and nothing else', { skip }, () => {
  assert.equal(ours.isEncryptionAvailable(), true);
  for (const t of TEXTS) {
    const s = ours.encryptString(t);
    assert.ok(Buffer.isBuffer(s) && s.subarray(0, 3).toString() === 'v10' && !s.includes(t.slice(0, 12)));
    assert.equal(ours.decryptString(s), t);
  }
  assert.throws(() => ours.decryptString(Buffer.from('hello, not sealed')), /no sealed text/);
  const bad = ours.encryptString('0123456789abcdef'); bad[bad.length - 1] ^= 0xff; bad[bad.length - 20] ^= 0xff;
  let opened = null; try { opened = ours.decryptString(bad); } catch (e) { assert.doesNotMatch(e.message, /0123456789abcdef/); }
  assert.notEqual(opened, '0123456789abcdef');
  assert.throws(() => ours.decryptString('text'), TypeError);
  assert.throws(() => ours.encryptString(5), TypeError);
});

// The Electron version is never started, also not here. Its format is written down once more with Node's own cryptography,
// so that our Rust code is not checked against itself; one record is of a real one (43.8.11, 26 Dec 2026, mock keychain).
const RECORD = ['djEwZfFy6YJ1gFByCW2AZjT08w==', 'made-up'];
const mac = {
  key: (password) => crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1'),
  seal: (t, password = 'mock_password') => { const c = crypto.createCipheriv('aes-128-cbc', mac.key(password), Buffer.alloc(16, 0x20)); return Buffer.concat([Buffer.from('v10'), c.update(t, 'utf8'), c.final()]); },
  open: (b) => { const d = crypto.createDecipheriv('aes-128-cbc', mac.key('mock_password'), Buffer.alloc(16, 0x20)); return Buffer.concat([d.update(b.subarray(3)), d.final()]).toString('utf8'); },
};

test('what an Electron version sealed opens here, it could open ours, and the app moves the old record to its own key', { skip: skip || (process.platform !== 'darwin' && 'the format of the Mac') }, () => {
  assert.equal(ours.decryptString(Buffer.from(RECORD[0], 'base64')), RECORD[1]);
  assert.equal(mac.open(Buffer.from(RECORD[0], 'base64')), RECORD[1], 'the format below is the real one');
  for (const t of TEXTS) { assert.equal(ours.decryptString(mac.seal(t)), t); assert.equal(ours.decryptString(mac.seal(t, 'peanuts')), t, 'older versions'); assert.equal(mac.open(ours.encryptString(t)), t); }
  const store = require('../electron/secretstore'); const file = path.join(process.env.AUTOBOT_HOME, 'secrets.json');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ OLD: { enc: 'safeStorage', v: RECORD[0] } }));
  assert.equal(store.migrateLegacySafeStorage().migrated, 1);
  assert.equal(store.get('OLD'), RECORD[1]);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /safeStorage/);
});

test('Windows: a text sealed with the key of an existing data folder opens here, and ours opens with that key', { skip: skip || (process.platform !== 'win32' && 'the format of Windows'), timeout: 60000 }, () => {
  // What an Electron version leaves in its folder: a key that Windows wrapped for this person, in the file "Local State".
  const key = crypto.randomBytes(32); const { execFileSync } = require('node:child_process');
  const wrapped = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String('${key.toString('base64')}'), $null, 'CurrentUser'))`], { encoding: 'utf8' }).trim();
  const dir = path.join(root, 'windows'); fs.mkdirSync(dir); const state = path.join(dir, 'Local State');
  fs.writeFileSync(state, JSON.stringify({ os_crypt: { audit_enabled: true, encrypted_key: Buffer.concat([Buffer.from('DPAPI'), Buffer.from(wrapped, 'base64')]).toString('base64') }, other: { kept: 1 } }));
  const before = fs.readFileSync(state, 'utf8');
  const box = require('../electron/native/secrets').safeStorage(() => ({ name: NAME, dir, mock: false }));
  for (const t of TEXTS) {
    const nonce = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
    assert.equal(box.decryptString(Buffer.concat([Buffer.from('v10'), nonce, c.update(t, 'utf8'), c.final(), c.getAuthTag()])), t);
    const s = box.encryptString(t); const d = crypto.createDecipheriv('aes-256-gcm', key, s.subarray(3, 15)); d.setAuthTag(s.subarray(-16));
    assert.equal(Buffer.concat([d.update(s.subarray(15, -16)), d.final()]).toString('utf8'), t);
  }
  assert.equal(fs.readFileSync(state, 'utf8'), before, 'the key of the old version is used, not replaced');
});

test('without the library it says so, as Electron does where it cannot seal', () => {
  const { execFileSync } = require('node:child_process');
  const out = execFileSync(process.execPath, ['-e', "const s = require('./electron/native/secrets').safeStorage(() => ({ name: 'x', dir: '/', mock: true })); let e = ''; try { s.encryptString('a'); } catch (x) { e = x.message; } console.log(s.isEncryptionAvailable(), /not available/.test(e))"], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, AKRON_NATIVE: '0' } });
  assert.equal(out.trim(), 'false true');
});
