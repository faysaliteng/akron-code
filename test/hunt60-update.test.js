'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const u = require('../electron/updater');

const hdrs = (o = {}) => ({ get: (k) => o[String(k).toLowerCase()] || null });

test('hunt60 update: the zip-or-dmg choice looks at the running bundle, not /Applications', () => {
  assert.equal(u.runningMacBundle('darwin', '/Volumes/Akron Code 1.8.50/Akron Code.app/Contents/MacOS/Akron Code', 'darwin'), '/Volumes/Akron Code 1.8.50/Akron Code.app');
  assert.equal(u.runningMacBundle('darwin', '/private/var/folders/x/AppTranslocation/ABC/d/Akron Code.app/Contents/MacOS/Akron Code', 'darwin'), '/private/var/folders/x/AppTranslocation/ABC/d/Akron Code.app');
  // a source run (node / Electron's own binary outside an Akron bundle) and other hosts keep the /Applications default
  assert.equal(u.runningMacBundle('darwin', '/usr/local/bin/node', 'darwin'), '/Applications/Akron Code.app');
  assert.equal(u.runningMacBundle('darwin', '/x/Akron Code.app/Contents/MacOS/Akron Code', 'win32'), '/Applications/Akron Code.app');
});

test('hunt60 update: a 200 answer that is not JSON falls back instead of reporting a parser error', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (/\/api\/releases\/latest/.test(url)) return { ok: true, status: 200, headers: hdrs(), json: async () => { throw new SyntaxError("Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON"); } };
    return { ok: false, status: 503, headers: hdrs(), text: async () => '' };
  };
  const r = await u.checkForUpdates({ currentVersion: '1.8.50', platform: 'win32', arch: 'x64', fetchImpl, storeInstall: false });
  assert.equal(r.ok, false);
  assert.doesNotMatch(String(r.error), /Unexpected token|JSON/);
  assert.match(r.error, /not a release list/);
  assert.ok(calls.some((c) => /latest\.yml/.test(c)), 'the web fallback was tried');
});

test('hunt60 update: HTML from the API with a working fallback still finds the update', async () => {
  const fetchImpl = async (url, init = {}) => {
    if (/\/api\/releases\/latest/.test(url)) return { ok: true, status: 200, headers: hdrs(), json: async () => { throw new SyntaxError('bad'); } };
    if (/latest\.yml/.test(url)) return { ok: true, status: 200, headers: hdrs(), text: async () => 'version: 1.8.51\npath: AkronCode-1.8.51-win-setup-x64.exe\n' };
    if (init.method === 'HEAD') return { ok: true, status: 200, headers: hdrs() };
    return { ok: false, status: 404, headers: hdrs(), text: async () => '' };
  };
  const r = await u.checkForUpdates({ currentVersion: '1.8.50', platform: 'win32', arch: 'x64', fetchImpl, storeInstall: false });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'github-web-fallback');
  assert.equal(r.latestVersion, '1.8.51');
  assert.equal(r.updateAvailable, true);
});

const winAssets = ['AkronCode-1.8.51-win-setup-x64.exe', 'AkronCode-1.8.51-win-portable-x64.exe', 'SHA256SUMS.txt'].map((name) => ({ name, browser_download_url: 'https://akroncode.dev/' + name }));

test('hunt60 update: a portable copy is offered the portable build, an installed copy the setup', () => {
  assert.match(u.selectAssetForPlatform(winAssets, 'win32', 'x64', { winPortable: true }).installer.name, /portable/);
  assert.match(u.selectAssetForPlatform(winAssets, 'win32', 'x64', {}).installer.name, /setup/);
  // no portable build published: the setup is still offered
  assert.match(u.selectAssetForPlatform(winAssets.filter((a) => !/portable/.test(a.name)), 'win32', 'x64', { winPortable: true }).installer.name, /setup/);
});

test('hunt60 update: applying the portable build never runs it or quits the app', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60-'));
  const f = path.join(dir, 'AkronCode-1.8.51-win-portable-x64.exe');
  fs.writeFileSync(f, 'portable');
  const spawned = []; let quit = 0;
  const spawnFn = (cmd, args) => { spawned.push([cmd, args]); return { on() { return this; }, once() {}, unref() {} }; };
  try {
    const r = await u.applyUpdate(f, { platform: 'win32', storeInstall: false, spawn: spawnFn, startCheckMs: 5, quitApp: () => { quit++; } });
    assert.equal(r.ok, true);
    assert.equal(r.manualInstall, true);
    assert.equal(r.strategy, 'win-portable');
    assert.equal(quit, 0);
    assert.ok(!spawned.some(([c]) => c === f), 'the portable .exe is never started');
    assert.deepEqual(spawned[0], ['explorer.exe', ['/select,' + f]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('hunt60 update: the setup installer on Windows is still launched and the app quits', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60-'));
  const f = path.join(dir, 'AkronCode-1.8.51-win-setup-x64.exe');
  fs.writeFileSync(f, 'setup');
  const spawned = []; let quit = 0;
  const spawnFn = (cmd) => { spawned.push(cmd); return { once() {}, unref() {} }; };
  try {
    const r = await u.applyUpdate(f, { platform: 'win32', storeInstall: false, spawn: spawnFn, startCheckMs: 5, quitApp: () => { quit++; } });
    assert.equal(r.ok, true); assert.equal(r.strategy, 'win-nsis'); assert.equal(quit, 1); assert.deepEqual(spawned, [f]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('hunt60 update: a Store copy never checks, downloads or installs', async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched++; return { ok: false, status: 500 }; };
  const c = await u.checkForUpdates({ currentVersion: '1.8.50', fetchImpl, storeInstall: true });
  assert.equal(c.storeManaged, true); assert.equal(c.updateAvailable, false);
  const d = await u.downloadAndVerifyUpdate({ asset: { name: 'AkronCode-1.8.51-win-setup-x64.exe', downloadUrl: 'https://akroncode.dev/x.exe' }, fetchImpl, storeInstall: true });
  assert.equal(d.ok, false); assert.equal(d.storeManaged, true);
  assert.equal(u.applyUpdate('C:\\x.exe', { storeInstall: true }).storeManaged, true);
  assert.equal(fetched, 0);
  assert.equal(u.isStoreInstall({ windowsStore: true }), true);
  assert.equal(u.isStoreInstall({}), false);
});

test('hunt60 update: versions compare as numbers (1.8.50 is newer than 1.8.9)', () => {
  assert.equal(u.isNewerVersion('1.8.50', '1.8.9'), true);
  assert.equal(u.isNewerVersion('1.8.9', '1.8.50'), false);
  assert.equal(u.isNewerVersion('1.10.0', '1.9.99'), true);
  assert.equal(u.versionFromAssetName('AkronCode-1.8.50-win-portable-x64.exe'), '1.8.50');
});
