#!/usr/bin/env node
'use strict';
// A release of the Rust version, with the same files under the same names as the Electron one published them: the app that
// people have today finds and installs them with its own updater (electron/updater.js). Nothing here publishes anything.
//   node scripts/tauri/release.js build [more for `tauri build`]   the shell as the released app (src-tauri/release.conf.json)
//   node scripts/tauri/release.js bundle <app|nsis|msix|deb|appimage> [more]
//   node scripts/tauri/release.js program                          where the built program is
//   node scripts/tauri/release.js collect <folder>                 this computer's packages under their published names
//   node scripts/tauri/release.js finish <folder>                  with the packages of all computers in it: latest*.yml, release.json, SHA256SUMS.txt
//   node scripts/tauri/release.js signed <folder> <apple folder>   puts in what scripts/mac-sign-notarize.sh made, and writes these lists again
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { read, program } = require('./conf');

const ROOT = path.join(__dirname, '..', '..');
const VERSION = require('../../package.json').version;
const said = (text) => Object.assign(new Error(text), { said: true });
const target = () => path.join(path.resolve(ROOT, process.env.CARGO_TARGET_DIR || path.join('src-tauri', 'target')), 'release');
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });

/** The arguments that make Tauri build the released app. On a Mac and on Windows the program keeps the name it always had. */
function configs(platform = process.platform) {
  const own = platform === 'linux' ? [] : ['--config', JSON.stringify({ mainBinaryName: 'Akron Code' })];
  return ['--config', 'src-tauri/release.conf.json', ...own];
}

/** What is published for one kind of computer. The first of a Mac, of Windows and of Linux is what `path` names in the yml. */
function names(v = VERSION) {
  const n = `AkronCode-${v}`;
  return {
    'darwin-arm64': [`${n}-arm64.zip`, `${n}-arm64.dmg`],
    'darwin-x64': [`${n}-x64.zip`, `${n}-x64.dmg`],
    'win32-x64': [`${n}-win-setup-x64.exe`, `${n}-win-portable-x64.exe`],
    'win32-arm64': [`${n}-win-setup-arm64.exe`],
    'linux-x64': [`${n}-linux-x86_64.AppImage`, `${n}-linux-x64.tar.gz`],
    'linux-arm64': [`${n}-linux-arm64.AppImage`, `${n}-linux-arm64.tar.gz`],
  };
}
// The file an app asks for, and which computers it is for (electron/updater.js, ymlFilenameForPlatform; the website).
const LISTS = { 'latest-mac.yml': ['darwin-arm64', 'darwin-x64'], 'latest.yml': ['win32-x64', 'win32-arm64'], 'latest-linux.yml': ['linux-x64'], 'latest-linux-arm64.yml': ['linux-arm64'] };
const SUMMED = /\.(?:dmg|zip|exe|AppImage|tar\.gz|blockmap|crx)$/;

const hash = (file, kind, as) => {
  const h = crypto.createHash(kind); const f = fs.openSync(file, 'r'); const b = Buffer.alloc(1 << 22);
  try { for (let n; (n = fs.readSync(f, b, 0, b.length, null)) > 0;) h.update(b.subarray(0, n)); } finally { fs.closeSync(f); }
  return h.digest(as);
};

/** The oldest macOS the app opens on: src-tauri/src/older.rs. From 1.9.0 on the updater offers nothing to an older one. */
const OLDEST_MAC = /OLDEST: \(u32, u32\) = \((\d+), (\d+)\)/.exec(fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'older.rs'), 'utf8')).slice(1).join('.');

/** One latest*.yml. The updater takes version, path and the urls out of it; the form is electron-builder's. */
function yml(dir, files, { version = VERSION, date, mac = false }) {
  const all = files.map((name) => ({ name, sha: hash(path.join(dir, name), 'sha512', 'base64'), size: fs.statSync(path.join(dir, name)).size }));
  return [`version: ${version}`, 'files:', ...all.flatMap((f) => [`  - url: ${f.name}`, `    sha512: ${f.sha}`, `    size: ${f.size}`]), `path: ${all[0].name}`, `sha512: ${all[0].sha}`, `releaseDate: '${date}'`, ...(mac ? [`minimumMacOS: '${OLDEST_MAC}'`] : []), ''].join('\n');
}

/** The part of CHANGELOG.md about one version. */
function notes(changelog, version) {
  const a = changelog.indexOf(`## [${version}]`); if (a < 0) return '';
  const b = changelog.indexOf('\n## [', a + 5);
  return changelog.slice(changelog.indexOf('\n', a) + 1, b < 0 ? undefined : b).trim();
}

/** Every checksum a person or the updater looks at. The publish script adds latest*.yml and release.json, and signs it. */
function sums(dir) {
  const files = fs.readdirSync(dir).filter((n) => SUMMED.test(n)).sort();
  fs.writeFileSync(path.join(dir, 'SHA256SUMS.txt'), files.map((n) => `${hash(path.join(dir, n), 'sha256', 'hex')}  ${n}\n`).join(''));
  return files;
}

function finish(dir, { version = VERSION, now = new Date(), changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8') } = {}) {
  const all = names(version);
  const missing = Object.values(all).flat().filter((n) => !fs.existsSync(path.join(dir, n)));
  if (missing.length) throw said(`These are missing, and a release without them would leave people without an update: ${missing.join(', ')}`);
  const other = fs.readdirSync(dir).filter((n) => /^AkronCode-/.test(n) && !Object.values(all).flat().includes(n.replace(/\.blockmap$/, '')));
  if (other.length) throw said(`These do not belong to ${version}: ${other.join(', ')}`);
  for (const [file, of] of Object.entries(LISTS)) fs.writeFileSync(path.join(dir, file), yml(dir, of.flatMap((k) => all[k]).filter((x) => !x.includes('-portable-')), { version, date: now.toISOString(), mac: file === 'latest-mac.yml' }));
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ published_at: now.toISOString(), prerelease: version.includes('-'), notes: notes(changelog, version) }));
  return sums(dir);
}

/** Apple's signature is made on the owner's Mac, after the build: these files take the place of the unsigned ones. */
function signed(dir, apple, { version = VERSION } = {}) {
  const mac = [...names(version)['darwin-arm64'], ...names(version)['darwin-x64']];
  const missing = mac.filter((n) => !fs.existsSync(path.join(apple, n)));
  if (missing.length) throw said(`Not signed yet: ${missing.join(', ')}`);
  const date = (/^releaseDate: '(.+)'$/m.exec(fs.readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8')) || [])[1] || new Date().toISOString();
  for (const n of mac) { fs.copyFileSync(path.join(apple, n), path.join(dir, `.${n}`)); fs.renameSync(path.join(dir, `.${n}`), path.join(dir, n)); fs.rmSync(path.join(dir, `${n}.blockmap`), { force: true }); }
  fs.writeFileSync(path.join(dir, 'latest-mac.yml'), yml(dir, mac, { version, date, mac: true }));
  return sums(dir);
}

/** A .blockmap beside every file an update may take, so that it fetches only what has changed (electron/update-delta.js); then the checksums, which name them too. */
async function maps(dir) { const made = await require('../release/make-blockmaps').makeBlockmaps(dir); sums(dir); return made.map((m) => m.name); }

/** The one file of a kind that Tauri has made. */
function made(kind, end) {
  const dir = path.join(target(), 'bundle', kind); const all = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(end)) : [];
  if (all.length !== 1) throw said(`one ${end} is expected in ${dir}, and there are ${all.length}`);
  return path.join(dir, all[0]);
}

/**
 * The .tar.gz for those who unpack it themselves, out of the .deb: the same files, in one folder. The program looks for
 * its app in ../lib beside its own folder, so "bin" and "lib" stay together.
 */
function tarball(deb, out, top) {
  const tmp = fs.mkdtempSync(path.join(path.dirname(out), '.tar-'));
  try {
    execFileSync('dpkg-deb', ['-x', deb, path.join(tmp, 'x')]);
    fs.renameSync(path.join(tmp, 'x', 'usr'), path.join(tmp, top));
    execFileSync('tar', ['--owner=0', '--group=0', '--sort=name', '-czf', out, '-C', tmp, top]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function collect(dir, { platform = process.platform, arch = process.arch } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const mine = names()[`${platform}-${arch}`]; const put = (from, name) => { fs.copyFileSync(from, path.join(dir, name)); return name; };
  if (!mine) throw said(`nothing is published for ${platform}-${arch}`);
  if (platform === 'darwin') {
    require('../inject-mac-ext-folder').packMac({ macApp: path.join(target(), 'bundle', 'macos', 'Akron Code.app'), arch, outDir: dir, notarizeDmg: false });
    fs.rmSync(path.join(dir, 'latest-mac.yml')); // it would know one processor only
    if (arch !== 'arm64') for (const n of fs.readdirSync(dir).filter((f) => /^AkronBrowserBot-/.test(f))) fs.rmSync(path.join(dir, n)); // the same on both, and published once
  } else if (platform === 'win32') {
    put(made('nsis', '-setup.exe'), mine[0]);
    if (mine[1]) require('./portable').main([...configs(platform), '--arch', arch, '--out', path.join(dir, mine[1])]); // for whoever has the portable copy (electron/updater.js); never in latest.yml, which is for the installed app
  }
  else {
    put(made('appimage', '.AppImage'), mine[0]); fs.chmodSync(path.join(dir, mine[0]), 0o755);
    const deb = made('deb', '.deb'); tarball(deb, path.join(dir, mine[1]), mine[1].replace(/\.tar\.gz$/, ''));
    // Not among the published files: the website's receiver takes no .deb, and its package repositories are not open yet.
    fs.mkdirSync(path.join(dir, 'deb'), { recursive: true }); put(deb, path.join('deb', `AkronCode-${VERSION}-linux-${arch === 'x64' ? 'amd64' : arch}.deb`));
  }
  const missing = mine.filter((n) => !fs.existsSync(path.join(dir, n))); if (missing.length) throw said(`not made: ${missing.join(', ')}`);
  return mine;
}

/** A published package has every licence page; a test build may lack those of tools that were not fetched for it (scripts/licenses.js). */
function licences(stage = path.join(ROOT, '.tauri-stage'), platform = process.platform) {
  const missing = require('../licenses').faults(path.join(stage, 'res', 'licenses'), platform);
  if (missing.length) throw said(`These licence pages are missing in the package: ${missing.join(', ')}. Fetch what belongs in vendor/ (scripts/vendor-*.js) and run prep.js --release again.`);
}

async function main([what, ...rest]) {
  const tauri = require.resolve('@tauri-apps/cli/tauri.js'); const conf = configs(); const [a, b] = rest;
  if (what === 'build') { licences(); run(process.execPath, [tauri, 'build', '--ci', ...conf, '--no-bundle', ...rest]); }
  else if (what === 'bundle' && a === 'msix') run(process.execPath, [path.join(__dirname, 'msix.js'), ...conf, ...rest.slice(1)]);
  else if (what === 'bundle' && a === 'appimage') run(process.execPath, [path.join(__dirname, 'appimage.js'), '--ci', ...conf, ...rest.slice(1)]);
  else if (what === 'bundle' && a) run(process.execPath, [tauri, 'bundle', '--ci', ...conf, '--bundles', a, ...rest.slice(1)]);
  else if (what === 'program') console.log(path.join(target(), program(read(conf, { cwd: ROOT })) + (process.platform === 'win32' ? '.exe' : '')));
  else if (what === 'collect' && a) console.log(collect(path.resolve(a)).join('\n'));
  else if (what === 'finish' && a) { finish(path.resolve(a)); await maps(path.resolve(a)); console.log(fs.readFileSync(path.join(a, 'SHA256SUMS.txt'), 'utf8')); }
  else if (what === 'signed' && a && b) { signed(path.resolve(a), path.resolve(b)); await maps(path.resolve(a)); console.log(fs.readFileSync(path.join(a, 'SHA256SUMS.txt'), 'utf8')); }
  else throw said('usage: node scripts/tauri/release.js build | bundle <app|nsis|msix|deb|appimage> | program | collect <folder> | finish <folder> | signed <folder> <apple folder>');
}

module.exports = { VERSION, configs, names, LISTS, yml, notes, sums, finish, signed, maps, tarball, collect, licences };
if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.said ? `[release] ${e.message}` : e.stack); process.exit(1); });
}
