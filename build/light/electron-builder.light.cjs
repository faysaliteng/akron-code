'use strict';
// Item 79d: the light installer (target under 250 MB on every platform). Used only by the dist:light:* scripts
// (electron-builder --config build/light/electron-builder.light.cjs); the normal full build and its releases
// are unchanged. Compared with package.json "build":
//   - no bundled runtimes (Node, Git, Python), language servers, skills or IDE extensions: "Setting up Akron"
//     downloads them for this computer's own platform and architecture after sign-in,
//   - the protected core modules (core-modules.json) are left out: they arrive encrypted for this device,
//   - package.json gets "akronLightBuild": true, which turns on the setup screen and the core gate,
//   - artifacts are named ...-light-..., so both installers can ship in one release (79h).
const base = require('../../package.json').build;
const core = require('../../electron/core-modules.json');

const HEAVY = ['vendor/runtimes', 'vendor/lsp-servers', 'vendor/lsp-servers/node_modules', 'resources/skills', 'resources/ide-extensions'];
const light = (list) => (list || []).filter((r) => !(r && HEAVY.includes(r.from)) && !(r && r.from === 'build/runtimes-on-demand.json'));
const named = (s) => String(s || '').replace('${version}', '${version}-light');

module.exports = {
  ...base,
  extraMetadata: { akronLightBuild: true },
  // protected-core.js comes from build/light/protected/ with the package public key pinned
  // (scripts/light/pin-package-key.js runs first in dist:light:*).
  files: [
    ...base.files,
    'resources/{skills,ide-extensions}/**/*', // until "Setting up Akron" has fetched them
    ...core.modules.map((m) => `!electron/${m}.js`),
    '!electron/protected-core.js',
    { from: 'build/light/protected/electron', to: 'electron', filter: ['protected-core.js'] },
  ],
  extraResources: light(base.extraResources),
  directories: { ...base.directories, output: 'release-light' },
  mac: { ...base.mac, extraResources: light(base.mac.extraResources), artifactName: named(base.mac.artifactName) },
  win: { ...base.win, extraResources: light(base.win.extraResources), artifactName: named(base.win.artifactName) },
  linux: { ...base.linux, extraResources: light(base.linux.extraResources), artifactName: named(base.linux.artifactName) },
  nsis: { ...base.nsis, artifactName: named(base.nsis.artifactName) },
  portable: { ...base.portable, artifactName: named(base.portable.artifactName) },
  // The light installer is not on the update feed yet (79h: the full one stays the default).
  publish: [{ provider: 'generic', url: 'https://akroncode.dev/releases/light/latest/download' }],
};
