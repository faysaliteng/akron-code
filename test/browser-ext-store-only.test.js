'use strict';
require('./helpers/seal-home');
// Chrome and Edge on Windows and macOS install extensions from their stores only. Registering our local package there
// made Edge open with "Extensions that are not supported are turned off" on every new Windows install.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const installer = require('../electron/browser-ext-installer');

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-store-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  return { tmp, home: path.join(tmp, 'home'), keyPath: path.join(tmp, 'key.pem') };
}
function registry(entries) {
  const calls = [];
  return { calls, entries, exec: (cmd) => {
    calls.push(cmd);
    const key = (/reg(?:\.exe)? \w+ "([^"]+)"/.exec(cmd) || [])[1];
    if (/ query /.test(cmd)) { if (!entries[key]) throw new Error('not found'); return `    path    REG_SZ    ${entries[key]}\r\n`; }
    if (/ delete /.test(cmd)) delete entries[key];
    if (/ add /.test(cmd)) entries[key] = (/\/d "([^"]*)"/.exec(cmd) || [])[1];
    return '';
  } };
}

test('Windows: nothing is registered for Edge or Chrome, and an old entry of ours is taken back', (t) => {
  const { home, keyPath } = setup(t);
  const id = installer.installExternalExtension({ platform: 'linux', homeDir: home, keyPath, execSyncImpl: () => '' }).extensionId;
  const edge = `HKCU\\Software\\Microsoft\\Edge\\Extensions\\${id}`;
  const chrome = `HKCU\\Software\\Google\\Chrome\\Extensions\\${id}`;
  const reg = registry({ [edge]: 'C:\\Users\\x\\Akron Browser Bot\\akron-browser-bot.crx', [chrome]: 'C:\\other\\thing.crx' });
  const res = installer.installExternalExtension({ platform: 'win32', homeDir: home, keyPath, execSyncImpl: reg.exec, env: {} });
  assert.strictEqual(res.ok, true);
  assert.ok(!reg.calls.some((c) => / add /.test(c) && /(Edge|Chrome)\\Extensions/.test(c)), 'a store-only browser was given a local package');
  assert.strictEqual(reg.entries[edge], undefined);
  assert.strictEqual(reg.entries[chrome], 'C:\\other\\thing.crx', 'an entry that is not ours was removed');
  assert.deepStrictEqual(res.registeredTargets.map((x) => x.id), ['brave']);
});

test('macOS: the old Chrome entry goes, a foreign file stays', (t) => {
  const { home, keyPath } = setup(t);
  const sup = path.join(home, 'Library', 'Application Support');
  const dirs = [path.join(sup, 'Google', 'Chrome', 'External Extensions'), path.join(sup, 'Microsoft Edge', 'External Extensions')];
  dirs.forEach((d) => fs.mkdirSync(d, { recursive: true }));
  const opts = { platform: 'darwin', homeDir: home, keyPath, execSyncImpl: () => '' };
  const id = installer.installExternalExtension(opts).extensionId;
  const [ours, theirs] = dirs.map((d) => path.join(d, `${id}.json`));
  fs.writeFileSync(ours, JSON.stringify({ external_crx: '/x/akron-browser-bot.crx' }));
  fs.writeFileSync(theirs, JSON.stringify({ external_crx: '/x/other.crx' }));
  const res = installer.installExternalExtension(opts);
  assert.ok(!fs.existsSync(ours));
  assert.ok(fs.existsSync(theirs));
  assert.ok(!res.registeredTargets.some((x) => x.id === 'chrome' || x.id === 'edge'));
});

test('a browser whose folder macOS protects is named for adding by hand, and a folder only we made is no browser', (t) => {
  const { home, keyPath } = setup(t);
  const sup = path.join(home, 'Library', 'Application Support');
  fs.mkdirSync(path.join(sup, 'BraveSoftware', 'Brave-Browser', 'Default'), { recursive: true });
  fs.mkdirSync(path.join(sup, 'Vivaldi', 'External Extensions'), { recursive: true });
  const apps = path.join(home, 'Applications', 'Brave Browser.app', 'Contents', 'MacOS'); fs.mkdirSync(apps, { recursive: true }); fs.writeFileSync(path.join(apps, 'Brave Browser'), '');
  const locked = new Proxy(fs, { get: (o, k) => (k === 'writeFileSync' ? (f, ...a) => { if (/Brave-Browser.External Extensions/.test(String(f))) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return o.writeFileSync(f, ...a); } : o[k]) });
  const res = installer.installExternalExtension({ platform: 'darwin', homeDir: home, keyPath, execSyncImpl: () => '', env: {}, fsMod: locked });
  assert.ok(res.installedBrowsers.some((b) => b.id === 'brave'));
  assert.ok(res.manualTargets.some((x) => x.id === 'brave'));
  assert.deepStrictEqual(res.registeredTargets.map((x) => x.id), []);
});

test('Linux still registers Chrome', (t) => {
  const { home, keyPath } = setup(t);
  fs.mkdirSync(path.join(home, '.config', 'google-chrome'), { recursive: true });
  const res = installer.installExternalExtension({ platform: 'linux', homeDir: home, keyPath, execSyncImpl: () => '', env: {} });
  assert.ok(res.registeredTargets.some((x) => x.id === 'chrome'));
});

test('entries of deleted copies go, live ones and other extensions stay', (t) => {
  const { tmp, home, keyPath } = setup(t);
  const dir = path.join(home, '.config', 'google-chrome', 'External Extensions'); fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(path.join(dir, '..', 'Default'));
  const live = path.join(tmp, 'akron-browser-bot.crx'); fs.writeFileSync(live, 'x');
  const put = (c, crx) => fs.writeFileSync(path.join(dir, `${c.repeat(32)}.json`), JSON.stringify({ external_crx: crx }));
  put('a', '/tmp/gone/browser-bot-extension/akron-browser-bot.crx'); put('b', live); put('c', '/tmp/gone/other.crx');
  const res = installer.installExternalExtension({ platform: 'linux', homeDir: home, keyPath, execSyncImpl: () => '', env: {} });
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), [`${'b'.repeat(32)}.json`, `${'c'.repeat(32)}.json`, `${res.extensionId}.json`].sort());
});

test('a copy with its own data folder writes nothing into the browsers', (t) => {
  const { tmp } = setup(t);
  const real = os.userInfo().homedir; const touched = []; const calls = [];
  const inBrowser = (p) => typeof p === 'string' && /External Extensions/.test(p);
  const spy = new Proxy(fs, { get: (o, k) => (typeof o[k] === 'function' ? (...a) => { if (inBrowser(a[0])) { touched.push(`${String(k)} ${a[0]}`); return undefined; } return o[k](...a); } : o[k]) });
  for (const platform of ['darwin', 'linux', 'win32']) {
    const res = installer.installExternalExtension({ platform, homeDir: real, keyPath: path.join(tmp, 'k.pem'), fsMod: spy, execSyncImpl: (c) => { calls.push(c); return ''; }, env: { AUTOBOT_HOME: path.join(tmp, 'own') } });
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(res.registeredTargets, []);
  }
  assert.deepStrictEqual(touched, []);
  assert.deepStrictEqual(calls.filter((c) => /reg\.exe (add|delete)/.test(c)), []);
});
