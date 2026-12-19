'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 45: updater fixes. One background scheduler that announces each version once on the saved channel, the
// Settings check on the chosen channel, no installer for another processor, and no install from a source run.
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h45-upd-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const updater = require('../electron/updater');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('7: an Intel Mac is never offered the arm64 build; universal and arch-less names still match', () => {
  const only = (names) => names.map((name) => ({ name, browser_download_url: 'https://example.test/' + name }));
  const arm = only(['AkronCode-2.0.0-arm64.dmg', 'AkronCode-2.0.0-arm64.zip', 'SHA256SUMS.txt']);
  const intel = updater.selectAssetForPlatform(arm, 'darwin', 'x64');
  assert.equal(intel.installer, null, 'no arm64 build for an Intel Mac');
  assert.equal(intel.archMismatch, true);
  assert.equal(updater.selectAssetForPlatform(arm, 'darwin', 'arm64').installer.name, 'AkronCode-2.0.0-arm64.dmg');
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0-universal.dmg']), 'darwin', 'x64').installer.name, 'AkronCode-2.0.0-universal.dmg');
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0.dmg']), 'darwin', 'x64').installer.name, 'AkronCode-2.0.0.dmg', 'a name without a processor is not a mismatch');
  // Windows and Linux too.
  // hunt 46: Windows on arm64 runs x64 programs, so the x64 installer is its last choice (was null here)
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0-win-setup-x64.exe']), 'win32', 'arm64').installer.name, 'AkronCode-2.0.0-win-setup-x64.exe');
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0-linux-x86_64.AppImage']), 'linux', 'arm64').installer, null);
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0-linux-arm64.AppImage']), 'linux', 'arm64').installer.name, 'AkronCode-2.0.0-linux-arm64.AppImage');
});

test('7: the check says there is no build for this processor yet (stubbed feed, no network)', async () => {
  const rel = { tag_name: 'v9.9.9', prerelease: false, assets: [{ name: 'AkronCode-9.9.9-arm64.dmg', browser_download_url: 'https://example.test/a.dmg' }, { name: 'SHA256SUMS.txt', browser_download_url: 'https://example.test/s' }] };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => rel });
  const r = await updater.checkForUpdates({ currentVersion: '1.0.0', platform: 'darwin', arch: 'x64', preferZip: false, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.updateAvailable, true);
  assert.equal(r.asset, null);
  assert.equal(r.noBuildForCpu, true);
  assert.match(r.message, /no build of this version for your computer's processor yet/);
  const fine = await updater.checkForUpdates({ currentVersion: '1.0.0', platform: 'darwin', arch: 'arm64', preferZip: false, fetchImpl });
  assert.equal(fine.asset.name, 'AkronCode-9.9.9-arm64.dmg');
  assert.equal(fine.noBuildForCpu, undefined);
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  assert.match(ipc, /chk\.noBuildForCpu\) return \{ ok: false, error: chk\.message \}/, 'the download says it too');
});

test('6: each version is announced once, across restarts; a newer one is announced again', async () => {
  const file = path.join(process.env.AUTOBOT_HOME, 'update-announced.json');
  let version = '2.0.0';
  const told = [];
  const mk = () => updater.createUpdateScheduler({ checkFn: async () => ({ ok: true, updateAvailable: true, latestVersion: version }), onUpdateAvailable: (r) => told.push(r.latestVersion), announced: updater.announcedVersionStore(file) });
  const a = mk();
  await a.runOnce(); await a.runOnce(); await a.runOnce();
  assert.deepEqual(told, ['2.0.0'], 'not every 4 hours');
  await mk().runOnce(); // a restart
  assert.deepEqual(told, ['2.0.0'], 'kept across restarts');
  version = '2.0.1';
  await a.runOnce(); await a.runOnce();
  assert.deepEqual(told, ['2.0.0', '2.0.1']);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, '2.0.1');
  // Without a store the scheduler behaves as before (tests and callers that pass none).
  const plain = [];
  const p = updater.createUpdateScheduler({ checkFn: async () => ({ ok: true, updateAvailable: true, latestVersion: '3.0.0' }), onUpdateAvailable: (r) => plain.push(r) });
  await p.runOnce(); await p.runOnce();
  assert.equal(plain.length, 2);
});

test('6: one scheduler (ipc-features-2), on the saved channel; Settings Check passes the channel', () => {
  const main = read('electron', 'main.js');
  assert.doesNotMatch(main, /createUpdateScheduler/, 'main.js has no second scheduler');
  assert.ok(main.split('\n').length <= 1598, 'main.js stays under its line budget');
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  assert.equal((ipc.match(/createUpdateScheduler\(/g) || []).length, 1);
  const sched = ipc.slice(ipc.indexOf('updater.createUpdateScheduler('), ipc.indexOf("ipcMain.handle('autobot:tokenBudget'"));
  assert.match(sched, /getOptions: \(\) => \(\{ currentVersion: app\.getVersion\(\), channel: savedUpdateChannel\(\) \}\)/);
  assert.match(sched, /announced: updater\.announcedVersionStore/);
  assert.match(sched, /createNotificationService/, 'the system notification moved here with it');
  const chk = ipc.slice(ipc.indexOf("ipcMain.handle('autobot:updateCheck'"), ipc.indexOf("ipcMain.handle('autobot:updateDownload'"));
  assert.match(chk, /const channel = pickUpdateChannel\(opts\);/);
  assert.match(ipc, /return asked \? \(asked === 'prerelease' \? 'prerelease' : 'stable'\) : savedUpdateChannel\(\);/, 'no channel given → the saved one');
  const settings = read('src', 'components', 'settings', 'SettingsSections.jsx');
  assert.doesNotMatch(settings, /api\.updateCheck\(\)/);
  assert.match(settings, /api\.updateCheck\(chosen \? \{ channel:/);
});

test('9: a source run (not packaged) never applies an update', () => {
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  const apply = ipc.slice(ipc.indexOf("ipcMain.handle('autobot:updateApply'"), ipc.indexOf('// ---- Paradev'));
  const guardAt = apply.indexOf('if (!app.isPackaged) return { ok: false');
  assert.ok(guardAt > 0, 'refuses when not packaged');
  assert.ok(guardAt < apply.indexOf('appBundlePath'), 'before the bundle path is derived from process.execPath');
  assert.ok(guardAt < apply.indexOf("lastVerifiedUpdatePath = ''"), 'and before the verified record is used up');
});

test('9: the updateApply handler itself refuses when not packaged (handler run with stubs)', async () => {
  const handlers = {};
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  const src = ipc.slice(ipc.indexOf("ipcMain.handle('autobot:updateApply'"), ipc.indexOf('// ---- Paradev'));
  const applied = [];
  const fn = new Function('ipcMain', 'app', 'updater', 'path', 'lastVerifiedUpdatePath', 'lastVerifiedUpdateSha', src);
  const stubUpdater = { countRunningWork: () => 0, applyUpdate: (f) => { applied.push(f); return { ok: true }; } };
  fn({ handle: (c, h) => { handlers[c] = h; } }, { isPackaged: false, quit: () => {} }, stubUpdater, path, '/tmp/x.zip', 'abc');
  const r = await handlers['autobot:updateApply']({}, '/tmp/x.zip', {});
  assert.equal(r.ok, false);
  assert.match(r.error, /installed Akron Code app/);
  assert.equal(applied.length, 0);
});
