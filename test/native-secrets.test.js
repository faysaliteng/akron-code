'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// What Electron's safeStorage sealed opens in the Rust version, and the other way round (src-tauri/native/src/seal). On a
// Mac only with Chromium's mock keychain, which is what the app itself uses there: never the person's own keychain.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { electron } = require('./helpers/electron-profile');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-seal-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const NAME = 'Akron Seal Test';
const ours = require('../electron/native/secrets').safeStorage(() => ({ name: NAME, dir: root, mock: true }));
const there = Boolean(require('../electron/native').area('secrets'));
const skip = !there ? 'no Rust library with this area here' : (process.platform === 'linux' ? 'the app does without a keyring on Linux' : false);
const TEXTS = ['made-up-key-123', 'grüße ধন্যবাদ \u{1F511}', 'x'.repeat(5000), '0123456789abcdef'];

/** A real Electron without a window: it opens our texts and seals its own. */
function theirs(sealed) {
  const main = path.join(root, 'main.js');
  fs.writeFileSync(main, `const { app, safeStorage } = require('electron'); if (app.setActivationPolicy) app.setActivationPolicy('prohibited');
    app.commandLine.appendSwitch('use-mock-keychain'); app.setName(${JSON.stringify(NAME)}); app.setPath('userData', ${JSON.stringify(root)});
    app.whenReady().then(() => { let r; try { r = { opened: ${JSON.stringify(sealed)}.map((s) => safeStorage.decryptString(Buffer.from(s, 'base64'))), sealed: ${JSON.stringify(TEXTS)}.map((t) => safeStorage.encryptString(t).toString('base64')) }; } catch (e) { r = { error: e.message }; }
      console.log('RESULT ' + JSON.stringify(r)); app.quit(); });`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(electron(), [main], { cwd: root, env, encoding: 'utf8', timeout: 40000 });
  const m = /^RESULT (.*)$/m.exec(r.stdout || ''); assert.ok(m, `Electron said nothing: ${r.stderr}`);
  return JSON.parse(m[1]);
}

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

test('a real Electron opens what we sealed, and we open what it sealed', { skip: skip || (!electron() && 'no Electron here'), timeout: 60000 }, () => {
  const r = theirs(TEXTS.map((t) => ours.encryptString(t).toString('base64')));
  assert.equal(r.error, undefined);
  assert.deepEqual(r.opened, TEXTS);
  assert.deepEqual(r.sealed.map((s) => ours.decryptString(Buffer.from(s, 'base64'))), TEXTS);
  if (process.platform !== 'darwin') return;
  // An old record of the app's own store that Electron had sealed: opened and moved to the app's key (secretstore.js).
  const store = require('../electron/secretstore'); const file = path.join(process.env.AUTOBOT_HOME, 'secrets.json');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ OLD: { enc: 'safeStorage', v: r.sealed[1] } }));
  assert.equal(store.migrateLegacySafeStorage().migrated, 1);
  assert.equal(store.get('OLD'), TEXTS[1]);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /safeStorage/);
});

test('without the library it says so, as Electron does where it cannot seal', () => {
  const { execFileSync } = require('node:child_process');
  const out = execFileSync(process.execPath, ['-e', "const s = require('./electron/native/secrets').safeStorage(() => ({ name: 'x', dir: '/', mock: true })); let e = ''; try { s.encryptString('a'); } catch (x) { e = x.message; } console.log(s.isEncryptionAvailable(), /not available/.test(e))"], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, AKRON_NATIVE: '0' } });
  assert.equal(out.trim(), 'false true');
});
