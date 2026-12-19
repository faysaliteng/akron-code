'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { EventEmitter } = require('events');

function load(log) {
  const orig = cp.spawn;
  cp.spawn = (cmd, args) => { log.push([cmd, args]); const c = new EventEmitter(); c.unref = () => {}; return c; };
  delete require.cache[require.resolve('../electron/updater')];
  const u = require('../electron/updater');
  cp.spawn = orig;
  return u;
}
const assets = ['AkronCode-2.0.0-linux-x86_64.AppImage', 'AkronCode-2.0.0-linux-amd64.deb', 'AkronCode-2.0.0-linux-x86_64.rpm', 'AkronCode-2.0.0-linux-x64.tar.gz', 'SHA256SUMS.txt'].map((name) => ({ name }));

test('detectLinuxInstallKind', () => {
  const u = load([]);
  assert.equal(u.detectLinuxInstallKind({ APPIMAGE: '/x.AppImage' }, () => false), 'appimage');
  assert.equal(u.detectLinuxInstallKind({}, (p) => p === '/usr/bin/dpkg'), 'deb');
  assert.equal(u.detectLinuxInstallKind({}, (p) => p === '/usr/bin/rpm'), 'rpm');
  assert.equal(u.detectLinuxInstallKind({}, () => false), 'other');
});

test('selectAsset picks deb/rpm for package installs, AppImage otherwise', () => {
  const u = load([]);
  const old = process.env.APPIMAGE; delete process.env.APPIMAGE;
  try {
    assert.match(u.selectAssetForPlatform(assets, 'linux', 'x64', { linuxPackage: 'deb' }).installer.name, /\.deb$/);
    assert.match(u.selectAssetForPlatform(assets, 'linux', 'x64', { linuxPackage: 'rpm' }).installer.name, /\.rpm$/);
    assert.match(u.selectAssetForPlatform(assets, 'linux', 'x64', {}).installer.name, /AppImage$/);
    const noDeb = assets.filter((a) => !/deb$/.test(a.name));
    assert.match(u.selectAssetForPlatform(noDeb, 'linux', 'x64', { linuxPackage: 'deb' }).installer.name, /AppImage$/);
  } finally { if (old !== undefined) process.env.APPIMAGE = old; }
});

for (const ext of ['deb', 'rpm', 'AppImage']) {
  test('applyUpdate on a non-AppImage Linux install never quits or launches (' + ext + ')', async () => {
    const log = []; const u = load(log);
    const old = process.env.APPIMAGE; delete process.env.APPIMAGE;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-t34-'));
    const f = path.join(dir, 'AkronCode-2.0.0-linux-x64.' + ext);
    fs.writeFileSync(f, 'x');
    let quit = 0;
    try {
      const r = await u.applyUpdate(f, { platform: 'linux', quitApp: () => { quit++; } });
      assert.equal(r.ok, true); assert.equal(r.manualInstall, true); assert.equal(r.path, f);
      assert.match(r.message, /Install it with your package manager/);
      assert.equal(quit, 0);
      assert.ok(!log.some(([c]) => c === f), 'must not execute the download');
    } finally { if (old !== undefined) process.env.APPIMAGE = old; fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
