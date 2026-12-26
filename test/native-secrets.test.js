'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// What Electron's safeStorage sealed opens in the Rust version, and the other way round (src-tauri/native/src/seal). On a
// Mac only with Chromium's mock keychain, which is what the app itself uses there: never the person's own keychain.
const test = require('node:test');
const assert = require('node:assert/strict');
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

// Electron is not started any more, also not in tests: this wants a made-up text that an Electron version sealed, kept with the tests.
test.todo('what an Electron version sealed opens here, and the app moves it to its own key: with a stored record');

test('without the library it says so, as Electron does where it cannot seal', () => {
  const { execFileSync } = require('node:child_process');
  const out = execFileSync(process.execPath, ['-e', "const s = require('./electron/native/secrets').safeStorage(() => ({ name: 'x', dir: '/', mock: true })); let e = ''; try { s.encryptString('a'); } catch (x) { e = x.message; } console.log(s.isEncryptionAvailable(), /not available/.test(e))"], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, AKRON_NATIVE: '0' } });
  assert.equal(out.trim(), 'false true');
});
