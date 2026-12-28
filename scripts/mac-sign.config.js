'use strict';
// What scripts/mac-sign.js has to know about Akron Code.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { MAC_USAGE } = require('./release/signing');
const seal = require('./tauri/seal');

const TOOLS = 'Contents\\/Resources\\/runtimes';
// A tool that the app fetches when it is first needed (its own electron/parts.json has a download for this Mac) is not in the
// package; any other has to be there.
const archOf = (app) => ({ arm64: 'arm64', x86_64: 'x64' })[execFileSync('lipo', ['-archs', path.join(app, 'Contents', 'MacOS', 'Akron Code')], { encoding: 'utf8' }).trim()];
const fetched = (id) => (app) => {
  const file = path.join(app, 'Contents', 'Resources', 'app', 'electron', 'parts.json'); if (!fs.existsSync(file)) return false;
  const part = JSON.parse(fs.readFileSync(file, 'utf8')).parts[id]; return Boolean(part && part[`darwin-${archOf(app)}`]) && !fs.existsSync(path.join(app, 'Contents', 'Resources', 'runtimes', id));
};
const { NSMicrophoneUsageDescription, NSAppleEventsUsageDescription } = MAC_USAGE;

module.exports = {
  // Which program may do what: the first line that fits its path in the app. A program that no line names gets
  // nothing, because it needs nothing: Git, Git LFS, ripgrep, esbuild, ffmpeg, the terminal's spawn-helper, the
  // Computer Use helper. The other files in build/ (entitlements.mac*.plist) are for ad-hoc and local builds.
  entitlements: [
    [/^$/, 'build/apple/app.plist'],
    [/^Contents\/MacOS\/akron-node$/, 'build/apple/backend.plist'],
    [new RegExp(`^${TOOLS}\\/node\\/bin\\/node$`), 'build/apple/node.plist', fetched('node')],
    [new RegExp(`^${TOOLS}\\/python\\/bin\\/python3[.\\d]*$`), 'build/apple/python.plist', fetched('python')],
    [new RegExp(`^${TOOLS}\\/git\\/libexec\\/git-core\\/git-credential-manager$`), 'build/apple/credentials.plist', fetched('git')],
  ],
  // Why macOS should ask the user for these: without the lines it refuses them without a question.
  usage: { NSMicrophoneUsageDescription, NSAppleEventsUsageDescription },
  // The app starts only with the files it was built with (scripts/tauri/seal.js), and a signature changes program files.
  last: (app) => seal.renew(app),
  look: (app) => seal.faults(app),
  // The .dmg and .zip as every release has them ("Akron Browser Bot" beside the app).
  pack(app, out) {
    const { packMac } = require('./inject-mac-ext-folder');
    const version = require('../package.json').version;
    const built = execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
    if (built !== version) throw Object.assign(new Error(`The app is version ${built}, and this source is ${version}: take the source of that version.`), { said: true });
    const arch = archOf(app);
    if (!arch) throw new Error('an app for one processor is expected');
    const { zip, dmg } = packMac({ macApp: app, arch, outDir: out, output: 2, notarizeDmg: false });
    return [dmg, zip];
  },
  // latest-mac.yml holds the checksums, so it is written when the .dmg has its ticket.
  finish(folder) {
    const { writeLatest } = require('./inject-mac-ext-folder');
    const zip = fs.readdirSync(folder).find((n) => /^AkronCode-.+-(?:arm64|x64)\.zip$/.test(n));
    writeLatest(folder, zip, zip.replace(/\.zip$/, '.dmg'));
  },
};
