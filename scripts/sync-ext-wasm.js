#!/usr/bin/env node
// One copy of the speech-model runtime in the repository (audit claim 10, item 13d).
//
// The app's voice input (public/whisper) and the Browser Bot extension's offscreen
// page both run Whisper on ONNX Runtime Web. Chrome only loads an extension's files
// from the extension's own folder, so the packaged extension still needs its copy;
// the repository keeps one (public/whisper) and this script places the extension's
// copy before every build and start. `--check` only reports.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'public', 'whisper');
const FILES = [
  ['ort-wasm-simd.wasm', 'ort/ort-wasm-simd.wasm'],
  ['ort-wasm.wasm', 'ort/ort-wasm.wasm'],
  ['transformers.min.js', 'transformers.min.js'],
];
const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');

function sync({ dest = path.join(ROOT, 'resources', 'akron-browser-bot', 'offscreen'), src = SRC, check = false } = {}) {
  const changed = [];
  for (const [from, to] of FILES) {
    const a = path.join(src, from);
    const b = path.join(dest, to);
    if (!fs.existsSync(a)) throw new Error(`missing source ${path.relative(ROOT, a)}`);
    if (fs.existsSync(b) && fs.statSync(b).size === fs.statSync(a).size && md5(a) === md5(b)) continue;
    changed.push(to);
    if (!check) { fs.mkdirSync(path.dirname(b), { recursive: true }); fs.copyFileSync(a, b); }
  }
  return changed;
}

if (require.main === module) {
  const check = process.argv.includes('--check');
  try {
    const changed = sync({ check });
    if (check && changed.length) { console.error(`extension speech files out of date: ${changed.join(', ')} (run node scripts/sync-ext-wasm.js)`); process.exit(1); }
    console.log(changed.length ? `extension speech files placed: ${changed.join(', ')}` : 'extension speech files up to date');
  } catch (e) { console.error(String(e.message || e)); process.exit(1); }
}

module.exports = { sync, FILES };
