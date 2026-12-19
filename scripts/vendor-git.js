#!/usr/bin/env node
'use strict';
// Ships a portable Git inside the app, at resources/runtimes/git: GitHub
// Desktop's dugite-native build (the Git that GitHub Desktop itself ships).
//
// Windows has no Git, and a Mac without the developer tools has only a stub at
// /usr/bin/git that opens an install dialog. Team runs (worktrees), checkpoints,
// the review panel and the IDE's source control all need Git. At start-up the
// app uses this one only when the computer's own Git cannot run
// (paths.ensureGit), so an installed Git always wins.
//
// Download: github.com release assets only, each archive checked against the
// .sha256 file published beside it. Version pinned (at least two weeks old).
//   node scripts/vendor-git.js            # host platform/arch
//   node scripts/vendor-git.js --check
//   AKRON_GIT_TARGET=win32-x64 node scripts/vendor-git.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const TAG = 'v2.56.1';
const BUILD = '238326e';
const ROOT = path.join(__dirname, '..');
const DEST = path.join(ROOT, 'vendor', 'runtimes', 'git');
const HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);

function target() {
  const t = String(process.env.AKRON_GIT_TARGET || `${process.platform}-${process.arch}`);
  const [platform, arch] = t.split('-');
  if (!['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('unsupported target ' + t);
  return { platform, arch };
}

function assetName({ platform, arch }) {
  const os_ = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'windows' : 'ubuntu';
  return `dugite-native-${TAG}-${BUILD}-${os_}-${arch}.tar.gz`;
}

function gitBinIn(dir, platform) { return platform === 'win32' ? path.join(dir, 'cmd', 'git.exe') : path.join(dir, 'bin', 'git'); }

function ready(t = target()) {
  try {
    return fs.readFileSync(path.join(DEST, 'VERSION'), 'utf8').trim() === `${TAG} ${t.platform}-${t.arch}` && fs.existsSync(gitBinIn(DEST, t.platform));
  } catch (_) { return false; }
}

function get(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) return reject(new Error('refusing ' + url));
    https.get(u, { headers: { 'user-agent': 'akron-code-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).href, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} for ${url}`)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

async function main() {
  const t = target();
  if (process.argv.includes('--check')) {
    if (!ready(t)) { console.error(`vendor/runtimes/git is not ${TAG} ${t.platform}-${t.arch}`); process.exit(1); }
    console.log(`vendor/runtimes/git ready: ${TAG} ${t.platform}-${t.arch}`);
    return;
  }
  if (ready(t)) { console.log(`vendor/runtimes/git already ${TAG} ${t.platform}-${t.arch}`); return; }
  const name = assetName(t);
  const base = `https://github.com/desktop/dugite-native/releases/download/${TAG}/`;
  console.log('Downloading ' + base + name);
  const want = (await get(base + name + '.sha256')).toString('utf8').trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{64}$/.test(want)) throw new Error('bad checksum file for ' + name);
  const buf = await get(base + name);
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== want) throw new Error(`checksum mismatch for ${name}: ${got} != ${want}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-git-'));
  const stage = DEST + '.staging';
  try {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, buf);
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    execFileSync(require('./lib/tar-bin').tarBin(), ['-xzf', file, '-C', stage], { stdio: 'inherit' });
    fs.writeFileSync(path.join(stage, 'VERSION'), `${TAG} ${t.platform}-${t.arch}\n`);
    if (!fs.existsSync(gitBinIn(stage, t.platform))) throw new Error('archive did not contain git');
    fs.rmSync(DEST, { recursive: true, force: true });
    fs.renameSync(stage, DEST);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(stage, { recursive: true, force: true });
  }
  if (`${process.platform}-${process.arch}` === `${t.platform}-${t.arch}`) {
    const env = require('../electron/paths').bundledGitEnv(DEST, { ...process.env });
    const v = execFileSync(gitBinIn(DEST, t.platform), ['--version'], { env }).toString().trim();
    if (!v.startsWith('git version ' + TAG.slice(1))) throw new Error(`bundled git says "${v}"`);
  }
  console.log(`vendor/runtimes/git ready: ${TAG} ${t.platform}-${t.arch}`);
}

if (require.main === module) main().catch((e) => { console.error('vendor-git: ' + (e && e.message || e)); process.exit(1); });
module.exports = { TAG, BUILD, assetName, target, ready, DEST, gitBinIn };
