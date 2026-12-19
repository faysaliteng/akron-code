'use strict';
require('./helpers/seal-home');
// Microsoft Store build (19 Dec 2026): the Store signs the package, so the AppX build carries the Partner Center
// identity and no signing of ours; a Store copy of the app never runs the in-app updater.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const store = require('../scripts/release/store');
const base = require('../package.json').build;

test('storeBuildConfig: AppX for x64 and arm64, no NSIS/portable, no signing, Store artifact names', () => {
  const env = { AKRON_STORE_IDENTITY_NAME: 'AkronLogic.AkronCode', AKRON_STORE_PUBLISHER: 'CN=11111111-2222-3333-4444-555555555555', AKRON_STORE_PUBLISHER_DISPLAY: 'AkronLogic', AKRON_BUILD_COMPRESSION: 'normal' };
  const cfg = store.storeBuildConfig(base, env);
  assert.deepEqual(cfg.win.target, [{ target: 'appx', arch: ['x64', 'arm64'] }]);
  assert.equal(cfg.nsis, undefined);
  assert.equal(cfg.portable, undefined);
  assert.equal(cfg.forceCodeSigning, false);
  assert.equal(cfg.directories.output, 'release-store');
  assert.equal(cfg.compression, 'normal');
  for (const k of store.WIN_SIGNING_KEYS) assert.equal(cfg.win[k], undefined, k);
  assert.equal(cfg.appx.identityName, 'AkronLogic.AkronCode');
  assert.equal(cfg.appx.publisher, 'CN=11111111-2222-3333-4444-555555555555');
  assert.equal(cfg.appx.publisherDisplayName, 'AkronLogic');
  assert.equal(cfg.appx.electronUpdaterAware, false);
  assert.match(cfg.appx.artifactName, /-store-\$\{arch\}\.\$\{ext\}$/);
  assert.equal(cfg.win.artifactName, cfg.appx.artifactName);
  // the rest of package.json "build" is kept (asar, fuses, resources)
  assert.equal(cfg.appId, base.appId);
  assert.equal(cfg.afterPack, base.afterPack);
  assert.deepEqual(cfg.win.extraResources, base.win.extraResources);
  // the base object is untouched
  assert.equal(base.win.target[0].target, 'nsis');
});

test('storeIdentity: without the Partner Center values a dev identity is used, with a warning; a bare publisher warns', () => {
  const dev = store.storeIdentity({});
  assert.equal(dev.ready, false);
  assert.deepEqual(dev.missing, store.STORE_ENV);
  assert.equal(dev.identityName, store.DEV_IDENTITY.identityName);
  assert.match(dev.warnings[0], /Partner Center will refuse/);
  const bare = store.storeIdentity({ AKRON_STORE_IDENTITY_NAME: 'A.B', AKRON_STORE_PUBLISHER: 'AkronLogic', AKRON_STORE_PUBLISHER_DISPLAY: 'AkronLogic' });
  assert.equal(bare.ready, true);
  assert.match(bare.warnings[0], /CN=/);
  assert.match(store.describeStorePlan({}).join('\n'), /DEV identity/);
  assert.match(store.describeStorePlan({ AKRON_STORE_IDENTITY_NAME: 'A.B', AKRON_STORE_PUBLISHER: 'CN=x', AKRON_STORE_PUBLISHER_DISPLAY: 'AkronLogic' }).join('\n'), /identity A\.B \(AkronLogic\)/);
});

test('the store config file and the npm script exist and load', () => {
  const cjs = fs.readFileSync(path.join(ROOT, 'build', 'electron-builder.store.cjs'), 'utf8');
  assert.match(cjs, /storeBuildConfig\(require\('\.\.\/package\.json'\)\.build, process\.env\)/);
  const pkg = require('../package.json');
  assert.match(pkg.scripts['dist:store'], /electron-builder --win --config build\/electron-builder\.store\.cjs --publish never/);
  // Loading the config must work wherever the suite runs (a build server included): the identity gate is the
  // Store step's own AKRON_STORE_REQUIRE_IDENTITY=1, so the file is loaded without it here.
  const saved = process.env.AKRON_STORE_REQUIRE_IDENTITY;
  delete process.env.AKRON_STORE_REQUIRE_IDENTITY;
  process.env.GITHUB_ACTIONS = process.env.GITHUB_ACTIONS || 'true';
  let cfg;
  try { cfg = require('../build/electron-builder.store.cjs'); } finally {
    if (saved === undefined) delete process.env.AKRON_STORE_REQUIRE_IDENTITY; else process.env.AKRON_STORE_REQUIRE_IDENTITY = saved;
  }
  assert.equal(cfg.win.target[0].target, 'appx');
});

test('updater: a Store copy neither checks, downloads nor installs; the scheduler skips', async () => {
  const updater = require('../electron/updater');
  assert.equal(updater.isStoreInstall({ windowsStore: true }), true);
  assert.equal(updater.isStoreInstall({ mas: true }), true);
  assert.equal(updater.isStoreInstall({}), false);
  let fetched = 0;
  const chk = await updater.checkForUpdates({ currentVersion: '1.8.48', storeInstall: true, fetchImpl: async () => { fetched++; throw new Error('no network call expected'); } });
  assert.equal(fetched, 0);
  assert.equal(chk.ok, true);
  assert.equal(chk.updateAvailable, false);
  assert.equal(chk.storeManaged, true);
  assert.match(chk.message, /Microsoft Store/);
  const dl = await updater.downloadAndVerifyUpdate({ asset: { downloadUrl: 'https://akroncode.dev/x.exe', name: 'x.exe' }, storeInstall: true, fetchImpl: async () => { fetched++; throw new Error('no'); } });
  assert.equal(fetched, 0);
  assert.equal(dl.ok, false);
  assert.equal(dl.storeManaged, true);
  const ap = updater.applyUpdate('/nonexistent/x.exe', { storeInstall: true });
  assert.equal(ap.ok, false);
  assert.equal(ap.storeManaged, true);
  let checks = 0;
  const sched = updater.createUpdateScheduler({ storeInstall: true, checkFn: async () => { checks++; return { ok: true }; } });
  const r = await sched.runOnce();
  assert.equal(checks, 0);
  assert.equal(r.skipped, true);
  // a normal copy still checks
  const sched2 = updater.createUpdateScheduler({ storeInstall: false, checkFn: async () => { checks++; return { ok: true, updateAvailable: false }; } });
  await sched2.runOnce();
  assert.equal(checks, 1);
});

test('Settings shows the Store message instead of an update offer', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'settings', 'SettingsSections.jsx'), 'utf8');
  assert.match(src, /if \(r && r\.ok && r\.storeManaged\) \{/);
  assert.match(src, /docs\/SIGNING\.md/.test('') ? /x/ : /storeManaged/);
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'SIGNING.md'), 'utf8');
  assert.match(doc, /## Windows: Microsoft Store \(no certificate of ours\)/);
  assert.match(doc, /AKRON_STORE_IDENTITY_NAME/);
  assert.match(doc, /10\.2\.3/);
});

test('the Store package carries the reserved Partner Center name when AKRON_STORE_DISPLAY_NAME is set', () => {
  const { storeBuildConfig } = require('../scripts/release/store');
  const env = { AKRON_STORE_IDENTITY_NAME: 'Example.App', AKRON_STORE_PUBLISHER: 'CN=00000000-0000-0000-0000-000000000000', AKRON_STORE_PUBLISHER_DISPLAY: 'Example' };
  assert.equal(storeBuildConfig({}, env).appx.displayName, 'Akron Code');
  assert.equal(storeBuildConfig({}, { ...env, AKRON_STORE_DISPLAY_NAME: ' Akron Code App ' }).appx.displayName, 'Akron Code App');
});

test('the Store package carries Akron\'s own tiles (build/appx), never electron-builder\'s sample logos', () => {
  const dir = path.join(__dirname, '..', 'build', 'appx');
  const size = (f) => { const b = fs.readFileSync(path.join(dir, f)); assert.equal(b.toString('latin1', 1, 4), 'PNG', f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  for (const [f, w, h] of [['StoreLogo.png', 50, 50], ['Square44x44Logo.png', 44, 44], ['Square150x150Logo.png', 150, 150], ['Wide310x150Logo.png', 310, 150], ['SmallTile.png', 71, 71], ['LargeTile.png', 310, 310], ['SplashScreen.png', 620, 300]]) {
    assert.deepEqual(size(f), [w, h], f);
  }
  // electron-builder reads them from <buildResources>/appx; the Store config must not move buildResources away.
  const cfg = store.storeBuildConfig(base, { AKRON_STORE_IDENTITY_NAME: 'Example.App', AKRON_STORE_PUBLISHER: 'CN=00000000-0000-0000-0000-000000000000', AKRON_STORE_PUBLISHER_DISPLAY: 'Example' });
  assert.ok(!cfg.directories.buildResources || cfg.directories.buildResources === 'build');
});
