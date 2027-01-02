#!/usr/bin/env node
'use strict';
// Ships our own ffmpeg and ffprobe inside the app, at resources/runtimes/ffmpeg, where electron/media-bins.js looks.
//
// They are built by .github/workflows/ffmpeg.yml from the unchanged sources in scripts/ffmpeg/sources.txt, under the
// GPL (version 3 or later); the licence of everything in them lies beside them. The ready-made programs used before
// were from 2018 on most systems, and the one for Macs with an Apple chip says of itself that it may not be passed on.
//
// Download: the release named in scripts/ffmpeg/builds.json, each file checked against the SHA-256 there.
//   node scripts/vendor-ffmpeg.js            # host platform/arch
//   node scripts/vendor-ffmpeg.js --check    # verify only
//   AKRON_FFMPEG_TARGET=win32-x64 node scripts/vendor-ffmpeg.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DEST = path.join(ROOT, 'vendor', 'runtimes', 'ffmpeg');
const LIST = require('./ffmpeg/builds.json');
const HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);

function target() {
  const t = String(process.env.AKRON_FFMPEG_TARGET || `${process.platform}-${process.arch}`);
  // Windows on ARM runs the x64 programs, as it does with the other tools in that package.
  const key = t === 'win32-arm64' ? 'win32-x64' : t;
  if (!LIST.builds[key]) throw new Error('no ffmpeg for ' + t);
  return key;
}
const exe = (key) => (key.startsWith('win32') ? '.exe' : '');
const mark = (key) => `${LIST.version} ${key} ${LIST.builds[key].sha256.slice(0, 8)}`;

function ready(key = target()) {
  try {
    return fs.readFileSync(path.join(DEST, 'VERSION'), 'utf8').trim() === mark(key)
      && ['ffmpeg', 'ffprobe'].every((n) => fs.statSync(path.join(DEST, n + exe(key))).size > 1e6)
      && fs.existsSync(path.join(DEST, 'licenses', 'ffmpeg.txt'));
  } catch (_) { return false; }
}

function get(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) return reject(new Error('refusing ' + url));
    https.get(u, { headers: { 'user-agent': 'akron-code-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 4) { res.resume(); return resolve(get(new URL(res.headers.location, url).href, redirects + 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} for ${url}`)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

async function main() {
  const key = target();
  if (process.argv.includes('--check')) {
    if (!ready(key)) { console.error(`vendor/runtimes/ffmpeg is not ${mark(key)}`); process.exit(1); }
    console.log(`vendor/runtimes/ffmpeg ready: ${mark(key)}`);
    return;
  }
  if (ready(key)) { console.log(`vendor/runtimes/ffmpeg already ${mark(key)}`); return; }
  const b = LIST.builds[key];
  console.log('Downloading ' + LIST.base + b.file);
  const buf = await get(LIST.base + b.file);
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== b.sha256) throw new Error(`checksum mismatch for ${b.file}: ${got} != ${b.sha256}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ffmpeg-'));
  try {
    const file = path.join(tmp, 'ffmpeg.tar');
    fs.writeFileSync(file, zlib.gunzipSync(buf));
    const stage = DEST + '.staging';
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    execFileSync(require('./lib/tar-bin').tarBin(), ['-xf', file, '-C', stage], { stdio: 'inherit' });
    for (const n of ['ffmpeg', 'ffprobe']) fs.chmodSync(path.join(stage, n + exe(key)), 0o755);
    fs.writeFileSync(path.join(stage, 'VERSION'), mark(key) + '\n');
    fs.rmSync(DEST, { recursive: true, force: true });
    fs.renameSync(stage, DEST);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (!ready(key)) throw new Error('the download did not contain ffmpeg, ffprobe and their licences');
  if (key === `${process.platform}-${process.arch}`) {
    const v = execFileSync(path.join(DEST, 'ffmpeg' + exe(key)), ['-hide_banner', '-version']).toString();
    if (!v.includes(`version ${LIST.version}`) || /enable-nonfree/.test(v)) throw new Error('the built-in ffmpeg says: ' + v.split('\n').slice(0, 2).join(' '));
  }
  console.log(`vendor/runtimes/ffmpeg ready: ${mark(key)}`);
}

if (require.main === module) main().catch((e) => { console.error('vendor-ffmpeg: ' + (e && e.message || e)); process.exit(1); });
module.exports = { target, ready, mark, DEST, LIST };
