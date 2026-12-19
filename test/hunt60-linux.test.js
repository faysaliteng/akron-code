'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Hunt round 22 (Linux): launch at login, AppImage relaunch, tar.gz updates, legacy Linux keychain records.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const sys = require('../electron/app-system');

function withPlatform(p, fn) {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: p, configurable: true });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', desc); }
}

test('linux launch at login writes an XDG autostart entry (setLoginItemSettings is a no-op there)', () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60-xdg-'));
  let called = 0;
  const app = { setLoginItemSettings: () => { called++; } };
  try {
    const env = { XDG_CONFIG_HOME: cfg, APPIMAGE: '/home/u/Apps/Akron Code 100%.AppImage' };
    const r = sys.setLaunchAtLogin(true, { platform: 'linux', app, env, execPath: '/tmp/.mount_abc/akronbot', argv: ['/tmp/.mount_abc/akronbot'], defaultApp: false });
    assert.equal(r.ok, true);
    assert.equal(called, 0, 'Electron login item is not used on Linux');
    const file = path.join(cfg, 'autostart', 'akron-code.desktop');
    assert.equal(r.file, file);
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /^\[Desktop Entry\]\n/);
    assert.match(text, /\nType=Application\n/);
    // The AppImage file, never the temporary mount; quoted, and % doubled.
    assert.match(text, /\nExec="\/home\/u\/Apps\/Akron Code 100%%\.AppImage"\n/);
    assert.doesNotMatch(text, /\.mount_/);
    sys.setLaunchAtLogin(false, { platform: 'linux', app, env });
    assert.equal(fs.existsSync(file), false, 'turning it off removes the entry');
    // Off twice is fine (no file).
    assert.equal(sys.setLaunchAtLogin(false, { platform: 'linux', app, env }).ok, true);
  } finally { fs.rmSync(cfg, { recursive: true, force: true }); }
});

test('linux autostart: a package install points at its own binary; macOS/Windows keep the login item', () => {
  const entry = sys.linuxAutostartEntry({ env: {}, execPath: '/opt/Akron Code/akronbot', argv: ['/opt/Akron Code/akronbot'], defaultApp: false });
  assert.match(entry, /\nExec="\/opt\/Akron Code\/akronbot"\n/);
  assert.equal(sys.desktopExecArg('/a/$x`y"z\\w'), '"/a/\\\\$x\\\\`y\\\\"z\\\\\\\\w"');
  assert.throws(() => sys.desktopExecArg('/a\nb'), /line break/);
  const calls = [];
  const app = { setLoginItemSettings: (o) => calls.push(o) };
  sys.setLaunchAtLogin(true, { platform: 'darwin', app });
  sys.setLaunchAtLogin(false, { platform: 'win32', app });
  assert.deepEqual(calls, [{ openAtLogin: true, openAsHidden: false }, { openAtLogin: false, openAsHidden: false }]);
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  assert.match(ipc, /require\('\.\.\/app-system'\)\.setLaunchAtLogin\(!!patch\.launchAtLogin, \{ app \}\)/);
  assert.doesNotMatch(ipc, /app\.setLoginItemSettings\(\{ openAtLogin: !!patch\.launchAtLogin/);
});

test('AppImage relaunch starts the AppImage file, not the vanished /tmp/.mount_ binary', () => {
  assert.deepEqual(sys.relaunchOptions({ env: {}, argv: ['/opt/x/akronbot'] }), {});
  assert.deepEqual(sys.relaunchOptions({ env: { APPIMAGE: '/home/u/A.AppImage' }, argv: ['/tmp/.mount_q/akronbot', '--no-sandbox'] }),
    { execPath: '/home/u/A.AppImage', args: ['--no-sandbox'] });
  const handlers = {};
  require('../electron/ipc/ipc-statusbar')({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, app: { relaunch(o) { handlers.got = o; }, quit() {} } });
  const old = process.env.APPIMAGE;
  process.env.APPIMAGE = '/home/u/A.AppImage';
  try { assert.equal(handlers['autobot:relaunchApp']().ok, true); } finally { if (old === undefined) delete process.env.APPIMAGE; else process.env.APPIMAGE = old; }
  assert.equal(handlers.got.execPath, '/home/u/A.AppImage');
  const gpu = fs.readFileSync(path.join(__dirname, '..', 'electron', 'gpu-safe.js'), 'utf8');
  assert.match(gpu, /app\.relaunch\(require\('\.\/app-system'\)\.relaunchOptions\(\)\)/);
});

test('updater: a tar.gz install on a Debian/Fedora system is not offered a .deb/.rpm', () => {
  const u = require('../electron/updater');
  const dpkg = (p) => p === '/usr/bin/dpkg';
  assert.equal(u.detectLinuxInstallKind({}, dpkg, '/home/u/AkronCode-1.0.0/akronbot'), 'other');
  assert.equal(u.detectLinuxInstallKind({}, dpkg, '/opt/Akron Code/akronbot'), 'deb');
  assert.equal(u.detectLinuxInstallKind({ APPIMAGE: '/x.AppImage' }, dpkg, '/tmp/.mount_x/akronbot'), 'appimage');
  assert.equal(u.detectLinuxInstallKind({}, dpkg), 'deb', 'no execPath: old behaviour');
  const assets = ['AkronCode-2.0.0-linux-x86_64.AppImage', 'AkronCode-2.0.0-linux-amd64.deb', 'AkronCode-2.0.0-linux-arm64.tar.gz', 'AkronCode-2.0.0-linux-x64.tar.gz', 'SHA256SUMS.txt'].map((name) => ({ name }));
  const old = process.env.APPIMAGE; delete process.env.APPIMAGE;
  try {
    assert.equal(u.selectAssetForPlatform(assets, 'linux', 'x64', { linuxPackage: 'other' }).installer.name, 'AkronCode-2.0.0-linux-x64.tar.gz');
    assert.match(u.selectAssetForPlatform(assets, 'linux', 'x64', { linuxPackage: 'deb' }).installer.name, /\.deb$/);
    assert.match(u.selectAssetForPlatform(assets, 'linux', 'x64', {}).installer.name, /AppImage$/);
    assert.match(u.selectAssetForPlatform(assets.filter((a) => !/tar\.gz$/.test(a.name)), 'linux', 'x64', { linuxPackage: 'other' }).installer.name, /AppImage$/);
    assert.match(u.selectAssetForPlatform(assets, 'linux', 'x64', { linuxPackage: 'other', appImagePath: '/x.AppImage' }).installer.name, /AppImage$/);
  } finally { if (old !== undefined) process.env.APPIMAGE = old; }
});

function chromiumLinuxRecord(plain, password, iterations, prefix) {
  const key = crypto.pbkdf2Sync(password, 'saltysalt', iterations, 16, 'sha1');
  const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
  return Buffer.concat([Buffer.from(prefix), c.update(plain, 'utf8'), c.final()]).toString('base64');
}

test('secretstore: a legacy Linux v10 keychain record is read under --password-store=basic and moved to AES', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60-ss-'));
  const oldHome = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  delete process.env.AKRON_USE_SAFE_STORAGE;
  try {
    const file = path.join(home, 'secrets.json');
    fs.writeFileSync(file, JSON.stringify({
      OPENAI: { enc: 'safeStorage', v: chromiumLinuxRecord('sk-linux-v10', 'peanuts', 1, 'v10') },
      KEYRING: { enc: 'safeStorage', v: chromiumLinuxRecord('sk-keyring', 'some-keyring-pass', 1, 'v11') },
    }), { mode: 0o600 });
    delete require.cache[require.resolve('../electron/secretstore')];
    const store = require('../electron/secretstore');
    withPlatform('linux', () => {
      assert.equal(store.get('OPENAI'), 'sk-linux-v10');
      const db = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(db.OPENAI.enc, 'aes-256-gcm', 'moved to the app key');
      // A keyring (v11) record is never "opened" with the basic password (that would return garbage).
      assert.equal(store.get('KEYRING'), null);
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).KEYRING.enc, 'safeStorage', 'left for the keyring');
    });
    assert.equal(store.get('OPENAI'), 'sk-linux-v10', 'still readable after the move');
  } finally {
    if (oldHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = oldHome;
    delete require.cache[require.resolve('../electron/secretstore')];
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('secretstore on Linux: a mock-keychain v10 record (1003 rounds) is opened too, and moved to AES', () => {
  const { spawnSync } = require('node:child_process');
  const crypto = require('node:crypto');
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-sec-linux-'));
  const rec = (it, text) => {
    const key = crypto.pbkdf2Sync('peanuts', 'saltysalt', it, 16, 'sha1');
    const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
    return Buffer.concat([Buffer.from('v10'), c.update(text), c.final()]).toString('base64');
  };
  fs.writeFileSync(path.join(home, 'secrets.json'), JSON.stringify({ mock: { enc: 'safeStorage', v: rec(1003, 'mock-secret') }, linux: { enc: 'safeStorage', v: rec(1, 'linux-secret') } }));
  const script = `Object.defineProperty(process, 'platform', { value: 'linux' });
    const ss = require('./electron/secretstore');
    const first = ss.migrateLegacySafeStorage();
    console.log(JSON.stringify({ first, mock: ss.get('mock'), linux: ss.get('linux') }));`;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, AUTOBOT_HOME: home }, encoding: 'utf8' });
  fs.rmSync(home, { recursive: true, force: true });
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.deepStrictEqual(out.first, { migrated: 2, remaining: 0 });
  assert.strictEqual(out.mock, 'mock-secret');
  assert.strictEqual(out.linux, 'linux-secret');
});
