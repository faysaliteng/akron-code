'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The Tauri build's Microsoft Store package (scripts/tauri/msix.js, docs/RUST-PORT.md): the AppxManifest it
// writes uses the same Partner Center identity as the Electron Store build and declares a full-trust desktop app.
const test = require('node:test');
const assert = require('node:assert/strict');
const { appxManifest, msixVersion, storeDisplayName } = require('../scripts/tauri/msix');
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
