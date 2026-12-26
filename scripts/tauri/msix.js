#!/usr/bin/env node
'use strict';
// Microsoft Store package (MSIX) of the Tauri build (docs/RUST-PORT.md, "Windows and the Microsoft Store").
//
// Tauri makes NSIS and MSI installers but no MSIX. The Store takes an unsigned MSIX and signs it after
// certification, so this script only lays the built files out the way MSIX wants them and packs them with
// makeappx (Windows SDK). It uses the same Partner Center identity as the Electron Store build
// (scripts/release/store.js: AKRON_STORE_IDENTITY_NAME, AKRON_STORE_PUBLISHER, AKRON_STORE_PUBLISHER_DISPLAY,
// and AKRON_STORE_DISPLAY_NAME for the reserved Store name);
// without them it builds the DEV identity, which the Store refuses.
//
// Run on Windows after `npm run tauri:build:win`:
//   node scripts/tauri/msix.js [--arch x64|arm64] [--target-dir <cargo target dir>] [--out <dir>] [--no-pack] [--config <as for tauri>]
// --no-pack stops after writing the layout (any OS; used by the tests and for inspecting the manifest).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { storeIdentity, describeStorePlan } = require('../release/store');

const ROOT = path.join(__dirname, '..', '..');
const TAURI = path.join(ROOT, 'src-tauri');

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** MSIX versions have four numeric parts, the last one 0 for Store submissions. */
function msixVersion(v) {
  const parts = String(v || '0.0.0').split(/[.+-]/).map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n));
  while (parts.length < 3) parts.push(0);
  return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
}

/** The Store name: must equal the one reserved in Partner Center (same rule as the Electron Store build). */
function storeDisplayName(env = process.env) {
  const v = env.AKRON_STORE_DISPLAY_NAME;
  return typeof v === 'string' && v.trim() ? v.trim() : 'Akron Code';
}

/**
 * AppxManifest.xml for a full-trust desktop app (the Tauri shell starts the Node sidecar itself). Identity and application id
 * are those of the Electron Store build: Windows then takes this package for its next version, and keeps the person's data,
 * the pin on the taskbar and the choice for links. `schemes`: the links that open the app (akron://, helio://).
 */
function appxManifest({ identity, version, arch = 'x64', displayName = 'Akron Code', program = 'akron-code', schemes = [] }) {
  return `<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">
  <Identity Name="${xml(identity.identityName)}" Publisher="${xml(identity.publisher)}" Version="${msixVersion(version)}" ProcessorArchitecture="${xml(arch)}" />
  <Properties>
    <DisplayName>${xml(displayName)}</DisplayName>
    <PublisherDisplayName>${xml(identity.publisherDisplayName)}</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources>
    <Resource Language="en-us" />
  </Resources>
  <Applications>
    <Application Id="AkronCode" Executable="${xml(program)}.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="${xml(displayName)}" Description="Akron Code" BackgroundColor="#0f1115"
        Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png" />
${schemes.length ? `      <Extensions>
${schemes.map((s) => `        <uap:Extension Category="windows.protocol"><uap:Protocol Name="${xml(s)}" /></uap:Extension>\n`).join('')}      </Extensions>
` : ''}    </Application>
  </Applications>
  <Capabilities>
    <Capability Name="internetClient" />
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
`;
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

/** makeappx of the newest Windows SDK on this computer; it stands in no PATH. `kits` is there for the tests. */
function makeappx(kits = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin'), arch = process.arch === 'arm64' ? 'arm64' : 'x64') {
  const number = (v) => v.split('.').reduce((n, x) => n * 100000 + Number(x), 0);
  const versions = fs.existsSync(kits) ? fs.readdirSync(kits).filter((d) => /^\d+(\.\d+){3}$/.test(d)).sort((a, b) => number(b) - number(a)) : [];
  const found = versions.map((v) => path.join(kits, v, arch, 'makeappx.exe')).find((f) => fs.existsSync(f));
  return found || 'makeappx';
}

/** Lays out the package folder: the shell, the Node sidecar, the staged files (.tauri-stage/app and what lies beside it) and the logos. */
function layout({ targetDir, out, arch, identity, version, program = 'akron-code', schemes = [], stage = path.join(ROOT, '.tauri-stage') }) {
  const dir = path.join(out, `layout-${arch}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'Assets'), { recursive: true });
  const rel = path.join(targetDir, 'release');
  for (const exe of [`${program}.exe`, 'akron-node.exe']) {
    const src = path.join(rel, exe);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, exe));
    else console.warn(`[msix] ${src} not found (build with npm run tauri:build:win first)`);
  }
  // `res` lies beside the program, as in every other package: app.seal is in it, without which the app does not start.
  if (fs.existsSync(path.join(stage, 'app'))) { copyDir(path.join(stage, 'app'), path.join(dir, 'app')); copyDir(path.join(stage, 'res'), dir); }
  else console.warn('[msix] .tauri-stage/app not found (npm run tauri:prep -- --release)');
  for (const logo of ['StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png']) {
    fs.copyFileSync(path.join(TAURI, 'icons', logo), path.join(dir, 'Assets', logo));
  }
  fs.writeFileSync(path.join(dir, 'AppxManifest.xml'), appxManifest({ identity, version, arch, program, schemes, displayName: storeDisplayName() }));
  return dir;
}

function main(argv = process.argv.slice(2)) {
  const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
  const arch = opt('--arch', process.arch === 'arm64' ? 'arm64' : 'x64');
  const targetDir = path.resolve(opt('--target-dir', process.env.CARGO_TARGET_DIR || path.join(TAURI, 'target')));
  const out = path.resolve(opt('--out', path.join(ROOT, 'release-store')));
  const version = require(path.join(ROOT, 'package.json')).version;
  for (const line of describeStorePlan(process.env)) console.log('[msix] ' + line);
  const identity = storeIdentity(process.env);
  const conf = require('./conf').read(argv);
  const links = conf.plugins && conf.plugins['deep-link'] && conf.plugins['deep-link'].desktop;
  const dir = layout({ targetDir, out, arch, identity, version, program: require('./conf').program(conf), schemes: [].concat(links || []).flatMap((l) => l.schemes || []) });
  console.log(`[msix] layout written to ${dir}`);
  if (argv.includes('--no-pack')) return dir;
  if (process.platform !== 'win32') throw new Error('makeappx runs on Windows only; use --no-pack elsewhere');
  const pkg = path.join(out, `AkronCode-${version}-store-${arch}.msix`);
  execFileSync(makeappx(), ['pack', '/d', dir, '/p', pkg, '/o'], { stdio: 'inherit' });
  console.log(`[msix] ${pkg} (unsigned: the Store signs it after certification)`);
  return pkg;
}

if (require.main === module) {
  try { main(); } catch (e) { console.error('[msix] ' + e.message); process.exit(1); }
}

module.exports = { appxManifest, msixVersion, storeDisplayName, makeappx, layout, main };
