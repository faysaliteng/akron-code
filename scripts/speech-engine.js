#!/usr/bin/env node
'use strict';
// The speech engine (sherpa-onnx, Apache 2.0) that live voice typing, reading aloud and the standby run on
// (electron/voice/engine.js). It is a native part per platform and processor, and one Mac builds the app for more than
// one, so it is no npm dependency: the packages below, pinned by version and checksum (the same ones SwoopDive uses),
// go into Resources/speech-engine of each built app. scripts/harden-fuses.js calls put() before it signs.
//
//   node scripts/speech-engine.js            fetch it for this computer into vendor/speech-engine (what `npm start` uses)
//   node scripts/speech-engine.js --check    verify only, nothing is fetched
//   --platform <darwin|linux|win32> --arch <arm64|x64>   for another computer
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { nameFor, NAME } = require('../electron/voice/engine');

const VERSION = '2.0.4';
const MAIN = 'sherpa-onnx-node';
const SHA512 = {
  [MAIN]: 'VAwp1vsgjFH7k9OyLiAldKujzEGW7fUqXxBLgYfxIA4nQoJL5sHbpuMA+xfT0bo6XIIlOMPQUMTHaVR96++BhA==',
  'sherpa-onnx-darwin-arm64': 's4NckU2HXB+cdWVELMnSGcTEzPUXB4lHGipESIuCWnUdsLWE68YmGuxczykgaWqci5uHFp2Szd19YRcjsSAv4Q==',
  'sherpa-onnx-darwin-x64': '5xy7EAeHETMxumpvH9XVNCu6ObK9SuSdqgYUoU73Ov3POAh7VM0axUGjPrfenRrdfkoomcs2jaTg48NvHama1Q==',
  'sherpa-onnx-linux-arm64': 'iou2bxfwlEhQ+mx5D44dBL3RtpkZGdPmpFUrNEy2wORZRVJHZKSI4o+GyafWw/IkCpRF9eCGGZtFM0K1Nx6eMA==',
  'sherpa-onnx-linux-x64': 'jN2ZD8zg7WNLJtE9+qBytyQ6okyppEEfnjOZYE2dRQL1fLlfCwpA94y2W1RoF99dI6KxYHanvWILIqs0jsRSBQ==',
  'sherpa-onnx-win-arm64': 'kYLuNMj2Gl+smZhqwrxeVa1t+TyM4Q/flcQ05aAWgt9xZp82augzRZCOozrROZ+Ez/z4teI1d92KmNp5tB/lww==',
  'sherpa-onnx-win-x64': 'Lf1A2KpglbuiGpGDZYmZmsCmo52VzpKJD/3UU2ZGbva1vx2SdrOy6regSTJEJ5+qLS+eyJTYZ6O78gwWNFPR3g==',
};
const ARCH = ['ia32', 'x64', 'armv7l', 'arm64']; // electron-builder's numbers
const VENDOR = path.join(__dirname, '..', 'vendor', NAME);
const urlOf = (name) => `https://registry.npmjs.org/${name}/-/${name}-${VERSION}.tgz`;

/** The files of an npm package (.tgz), flat: { name: Buffer }. */
function untgz(tgz) {
  const tar = zlib.gunzipSync(tgz); const out = {};
  for (let i = 0; i + 512 <= tar.length && tar[i];) {
    const text = (a, b) => tar.subarray(i + a, i + b).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(text(124, 136).trim() || '0', 8); const name = text(0, 100); const kind = tar[i + 156];
    if ((kind === 48 || kind === 0) && /^package\/[\w.-]+$/.test(name)) out[name.slice(8)] = tar.subarray(i + 512, i + 512 + size);
    i += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
/** What processor a program file is for: 'arm64', 'x64' or '?'. */
function archOf(b) {
  if (b.length > 8 && b.readUInt32LE(0) === 0xfeedfacf) return { 0x0100000c: 'arm64', 0x01000007: 'x64' }[b.readUInt32LE(4)] || '?';
  if (b.length > 64 && b.toString('latin1', 0, 2) === 'MZ') { const at = b.readUInt32LE(60); return at + 6 <= b.length ? { 0xaa64: 'arm64', 0x8664: 'x64' }[b.readUInt16LE(at + 4)] || '?' : '?'; }
  if (b.length > 20 && b.readUInt32BE(0) === 0x7f454c46) return { 183: 'arm64', 62: 'x64' }[b.readUInt16LE(18)] || '?'; // ELF
  return '?';
}
const isNative = (f) => /\.(?:node|dylib|dll|so)(?:\.[\d.]+)?$/.test(f);
const sum = (b) => crypto.createHash('sha512').update(b).digest('base64');

/** The package as it was published: from the store in vendor/ when its checksum is right, else from the npm registry. */
async function tgzOf(name, { store = path.join(VENDOR, 'packages'), get = fetch, log = console.log, pause = 2000 } = {}) {
  if (!SHA512[name]) throw new Error(`The speech engine has no build called ${name}.`);
  const file = path.join(store, `${name}-${VERSION}.tgz`);
  try { const b = fs.readFileSync(file); if (sum(b) === SHA512[name]) return b; } catch (_) { /* not fetched yet */ }
  log(`[speech-engine] fetching ${name} ${VERSION}`);
  let b = null; // a connection that breaks off is no reason to stop a build: three tries
  for (let k = 1; !b; k++) {
    try { const r = await get(urlOf(name)); if (!r.ok) throw Object.assign(new Error(`${name}: the registry answered ${r.status}`), { final: r.status < 500 }); b = Buffer.from(await r.arrayBuffer()); }
    catch (e) { if (e.final || k >= 3) throw e; log(`[speech-engine] ${e.message}; once more`); await new Promise((go) => { setTimeout(go, pause * k); }); }
  }
  if (sum(b) !== SHA512[name]) throw new Error(`${name}: the download has another checksum than the pinned one`);
  fs.mkdirSync(store, { recursive: true }); fs.writeFileSync(file, b);
  return b;
}
/** Puts the engine for one platform and processor into `to`; anything that does not fit stops the build. */
async function put({ to, platform, arch, ...o }) {
  const name = nameFor(platform, arch); const parts = {};
  for (const n of [MAIN, name]) parts[n] = untgz(await tgzOf(n, o));
  if (!parts[MAIN]['addon.js'] || !parts[name]['sherpa-onnx.node']) throw new Error(`${name}: a part of the speech engine is missing`);
  for (const [f, b] of Object.entries(parts[name])) if (isNative(f) && archOf(b) !== arch) throw new Error(`${name}: ${f} is for ${archOf(b)}, not ${arch}`);
  for (const [n, files] of Object.entries(parts)) {
    fs.mkdirSync(path.join(to, n), { recursive: true });
    for (const [f, b] of Object.entries(files)) { const at = path.join(to, n, f); fs.writeFileSync(at, b); fs.chmodSync(at, isNative(f) ? 0o755 : 0o644); }
  }
  return name;
}
const nativeIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((d) => fs.readdirSync(path.join(dir, d)).filter(isNative).map((f) => path.join(dir, d, f))) : []);

/** From electron-builder's afterPack: the engine for the computer this package is made for. */
async function intoPackage(context, resources, o = {}) {
  const platform = context.electronPlatformName; const arch = ARCH[context.arch];
  if (!arch) throw new Error('One processor at a time: the speech engine has no universal build.');
  const name = await put({ to: path.join(resources, NAME), platform, arch, ...o });
  console.log(`[speech-engine] ${name} ${VERSION} is in the app`);
}
/** Plain native files in Resources are not reached by codesign --deep: each is signed on its own, before the bundle. */
function sign(resources, identity, run = execFileSync) {
  for (const f of nativeIn(path.join(resources, NAME))) run('codesign', ['--force', '--sign', identity, f], { stdio: 'inherit' });
}
module.exports = { put, untgz, archOf, tgzOf, intoPackage, sign, nativeIn, VERSION, SHA512, MAIN };

if (require.main === module) (async () => {
  const arg = (n, or) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : or; };
  const platform = arg('--platform', process.platform); const arch = arg('--arch', process.arch); const to = path.join(VENDOR, `${platform}-${arch}`);
  if (process.argv.includes('--check')) {
    const files = nativeIn(to); if (!files.length || files.some((f) => archOf(fs.readFileSync(f)) !== arch)) throw new Error(`no speech engine for ${platform}-${arch} in ${to}`);
    console.log(`[speech-engine] ok: ${platform}-${arch}, ${files.length} native files`); return;
  }
  console.log(`[speech-engine] ${await put({ to, platform, arch })} ${VERSION} is in ${to}`);
})().catch((e) => { console.error(`[speech-engine] ${e.message}`); process.exit(1); });
