'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The Tauri build's Microsoft Store package (scripts/tauri/msix.js, docs/RUST-PORT.md): the AppxManifest it
// writes uses the same Partner Center identity as the Electron Store build and declares a full-trust desktop app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { appxManifest, msixVersion, storeDisplayName, makeappx, layout } = require('../scripts/tauri/msix');
const { storeIdentity, DEV_IDENTITY } = require('../scripts/release/store');

test('MSIX version: four numeric parts, the last 0 (Store rule)', () => {
  assert.match(msixVersion('1.8.49'), /^1\.8\.49\.0$/);
  assert.match(msixVersion('2.0.0-beta.3'), /^2\.0\.0\.0$/);
  assert.match(msixVersion('3'), /^3\.0\.0\.0$/);
});

test('AppxManifest: Partner Center identity, full trust, the shell as entry point, escaped values', () => {
  const env = { AKRON_STORE_IDENTITY_NAME: 'AkronLogic.AkronCode', AKRON_STORE_PUBLISHER: 'CN=ABC-123', AKRON_STORE_PUBLISHER_DISPLAY: 'Akron & Logic' };
  const m = appxManifest({ identity: storeIdentity(env), version: '1.8.49', arch: 'arm64' });
  assert.match(m, /<Identity Name="AkronLogic\.AkronCode" Publisher="CN=ABC-123" Version="1\.8\.49\.0" ProcessorArchitecture="arm64" \/>/);
  assert.match(m, /<PublisherDisplayName>Akron &amp; Logic<\/PublisherDisplayName>/);
  assert.match(m, /Executable="akron-code\.exe" EntryPoint="Windows\.FullTrustApplication"/);
  assert.match(m, /<rescap:Capability Name="runFullTrust" \/>/);
  assert.doesNotMatch(m, /Extension/, 'a test build takes no links from the installed app');
  // The released one replaces the Electron version in the Store: the same application id, the program's old name, its links.
  const { storeBuildConfig } = require('../scripts/release/store');
  const old = storeBuildConfig(require('../package.json').build, env); const conf = require('../scripts/tauri/conf').read(['--config', 'src-tauri/release.conf.json'], { cwd: path.join(__dirname, '..') });
  const released = appxManifest({ identity: storeIdentity(env), version: '1.9.0', program: 'Akron Code', schemes: conf.plugins['deep-link'].desktop.schemes });
  assert.ok(released.includes(`<Application Id="${old.appx.applicationId}" Executable="Akron Code.exe"`));
  assert.ok(released.includes(`<Identity Name="${old.appx.identityName}" Publisher="${old.appx.publisher}" Version="1.9.0.0"`));
  assert.deepEqual([...released.matchAll(/Category="windows\.protocol"><uap:Protocol Name="([^"]+)"/g)].map((x) => x[1]), old.protocols.flatMap((p) => p.schemes));
  assert.ok(released.indexOf('</uap:VisualElements>') < 0 && released.indexOf('<Extensions>') > released.indexOf('Square44x44Logo.png" />'), 'Extensions come after VisualElements');
  // without the three values: the dev identity, which Partner Center refuses
  const dev = appxManifest({ identity: storeIdentity({}), version: '1.0.0' });
  assert.ok(dev.includes(`Name="${DEV_IDENTITY.identityName}"`));
  // the reserved Store name ("Akron Code" was taken in Partner Center) goes into both display names
  assert.equal(storeDisplayName({ AKRON_STORE_DISPLAY_NAME: ' Akron Code App ' }), 'Akron Code App');
  assert.equal(storeDisplayName({}), 'Akron Code');
  const named = appxManifest({ identity: storeIdentity(env), version: '1.8.50', displayName: 'Akron Code App' });
  assert.match(named, /<DisplayName>Akron Code App<\/DisplayName>/);
  assert.match(named, /<uap:VisualElements DisplayName="Akron Code App"/);
});

test('the package holds the app, its seal and everything that lies beside the program', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-msix-'));
  const put = (rel) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, rel); };
  for (const f of ['target/release/akron-code.exe', 'target/release/akron-node.exe', 'stage/app/electron/main.js', 'stage/res/app.seal', 'stage/res/licenses/README.txt', 'stage/res/runtimes/node/node.exe']) put(f);
  const made = layout({ targetDir: path.join(dir, 'target'), out: path.join(dir, 'out'), arch: 'x64', identity: storeIdentity({}), version: '1.0.0', stage: path.join(dir, 'stage') });
  for (const f of ['akron-code.exe', 'akron-node.exe', 'app/electron/main.js', 'app.seal', 'licenses/README.txt', 'runtimes/node/node.exe', 'AppxManifest.xml', 'Assets/StoreLogo.png']) assert.ok(fs.existsSync(path.join(made, f)), f);
});

test('makeappx comes from the newest Windows SDK, compared by number', () => {
  const kits = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-kits-'));
  for (const v of ['10.0.9600.0', '10.0.26100.0', '10.0.22621.0', 'x64']) { fs.mkdirSync(path.join(kits, v, 'x64'), { recursive: true }); fs.writeFileSync(path.join(kits, v, 'x64', 'makeappx.exe'), ''); }
  assert.equal(makeappx(kits, 'x64'), path.join(kits, '10.0.26100.0', 'x64', 'makeappx.exe'));
  assert.equal(makeappx(path.join(kits, 'none'), 'x64'), 'makeappx');
});
