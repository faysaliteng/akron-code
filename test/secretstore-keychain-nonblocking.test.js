require('./helpers/seal-home');
// 5 Dec: a new build's first start showed a black window until a restart (110 s on 1.7.57, 10 min
// on 1.7.59). One old secret was still encrypted with the macOS keychain; reading it called the
// keychain on the main thread and the app froze while macOS's prompt was open. Now the keychain is
// never read on the main thread: Chromium uses the mock keychain, and an old record is moved in the
// background by asking Apple's `security` tool (a child process) for the password.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-kc-'));
process.env.AUTOBOT_HOME = home;
const store = require('../electron/secretstore');
const FILE = path.join(home, 'secrets.json');
const TRY = path.join(home, '.legacy-keychain-migration');

// A record as Chromium/Electron writes it with the real keychain: "v10" + AES-128-CBC.
function chromiumV10(plain, password) {
  const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
  return Buffer.concat([Buffer.from('v10'), c.update(plain, 'utf8'), c.final()]).toString('base64');
}
function seed(records) { fs.writeFileSync(FILE, JSON.stringify(records)); try { fs.unlinkSync(TRY); } catch (_) {} }

test('an old keychain record moves to the AES key through the background password read', async () => {
  seed({ 'autobot.orch_base_key.x': { enc: 'safeStorage', v: chromiumV10('sk-test-123', 'pw-from-keychain') } });
  let asked = 0;
  const r = await store.migrateLegacyFromKeychain({ readPassword: async () => { asked++; return 'pw-from-keychain'; } });
  assert.deepStrictEqual([r.migrated, r.remaining, asked], [1, 0, 1]);
  const rec = JSON.parse(fs.readFileSync(FILE, 'utf8'))['autobot.orch_base_key.x'];
  assert.strictEqual(rec.enc, 'aes-256-gcm');
  assert.strictEqual(store.get('autobot.orch_base_key.x'), 'sk-test-123');
  assert.strictEqual(store.hasLegacySafeStorage(), false);
});

test('a refused keychain prompt leaves the record as it was, and the next try waits a week', async () => {
  const v = chromiumV10('sk-test-456', 'pw');
  seed({ k: { enc: 'safeStorage', v } });
  const r = await store.migrateLegacyFromKeychain({ readPassword: async () => { throw new Error('User canceled'); } });
  assert.strictEqual(r.refused, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(FILE, 'utf8')).k.v, v);
  let asked = 0;
  const again = await store.migrateLegacyFromKeychain({ readPassword: async () => { asked++; return 'pw'; } });
  assert.deepStrictEqual([again.skipped, asked], [true, 0]);
  const forced = await store.migrateLegacyFromKeychain({ force: true, readPassword: async () => 'pw' });
  assert.strictEqual(forced.migrated, 1);
});

test('nothing to move asks nothing', async () => {
  seed({});
  let asked = 0;
  const r = await store.migrateLegacyFromKeychain({ readPassword: async () => { asked++; return 'pw'; } });
  assert.deepStrictEqual([r.migrated, r.remaining, asked], [0, 0, 0]);
});

test('source: no keychain read on the main thread on macOS, and Chromium always uses the mock keychain', () => {
  const ss = fs.readFileSync(path.join(__dirname, '..', 'electron', 'secretstore.js'), 'utf8');
  const dec = ss.slice(ss.indexOf('function decrypt(rec)'), ss.indexOf("if (rec.enc === 'aes-256-gcm')", ss.indexOf('function decrypt(rec)')));
  assert.ok(dec.indexOf("process.platform === 'darwin'") < dec.indexOf('decryptString'), 'macOS returns before any keychain decrypt');
  assert.ok(!/realSafeStorage\(\)/.test(dec), 'decrypt never reaches for the real keychain');
  assert.match(ss, /locked\.length && process\.platform !== 'darwin' &&/, 'the startup migration skips the keychain on macOS');
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.ok(!/hasLegacySafeStorage\(\)/.test(main), 'an old record no longer switches Chromium to the real keychain');
  assert.match(main, /AKRON_USE_SAFE_STORAGE !== '1'\) \{ try \{ app\.commandLine\.appendSwitch\('use-mock-keychain'\)/);
  assert.match(main, /setTimeout\(\(\) => \{ secretstore\.migrateLegacyFromKeychain\(\{ service: `\$\{app\.getName\(\)\} Safe Storage`, account: `\$\{app\.getName\(\)\} Key` \}\)/);
});
