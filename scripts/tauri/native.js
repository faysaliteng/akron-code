#!/usr/bin/env node
'use strict';
// Builds the Rust library of the back end (src-tauri/native) and puts it where Node looks for it.
//   node scripts/tauri/native.js [--areas pty,db] [--debug] [--test]     (--test runs the Rust tests instead)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const DIR = path.join(ROOT, 'src-tauri', 'native');

function build({ areas = null, debug = false, test = false, triple = process.env.AKRON_TRIPLE || '' } = {}) {
  const target = path.join(process.env.CARGO_TARGET_DIR || path.join(ROOT, 'src-tauri', 'target'), 'native');
  const args = [test ? 'test' : 'build', '--locked', '--manifest-path', path.join(DIR, 'Cargo.toml'), '--target-dir', target];
  if (!debug && !test) args.push('--release');
  if (triple) args.push('--target', triple);
  if (areas || test) args.push('--no-default-features', '--features', [...(test ? [] : ['node']), ...(areas || ['pty', 'files', 'db', 'secrets', 'os', 'clipboard', 'instance', 'takeover'])].join(','));
  if (process.env.CARGO_JOBS) args.push('-j', process.env.CARGO_JOBS);
  const win = triple ? triple.includes('windows') : process.platform === 'win32';
  const mac = triple ? triple.includes('apple') : process.platform === 'darwin';
  execFileSync('cargo', args, { stdio: 'inherit', env: { ...process.env, ...(win || mac ? {} : { CARGO_PROFILE_RELEASE_STRIP: 'symbols' }) } });
  if (test) return null;
  const from = path.join(target, triple, debug ? 'debug' : 'release', win ? 'akron_native.dll' : `libakron_native.${mac ? 'dylib' : 'so'}`);
  const to = require('../../electron/native').FILE;
  fs.rmSync(to, { force: true }); // a new file, never new bytes in a loaded one (macOS ends the process that has it open)
  fs.copyFileSync(from, to);
  if (mac) {
    // Apple's own strip: one that rustc strips may be refused ("mis-aligned LINKEDIT string pool"). Then a new signature.
    if (!debug) execFileSync('/usr/bin/strip', ['-x', to], { stdio: 'ignore' });
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', to], { stdio: 'ignore' });
  }
  if (!triple || triple.startsWith(process.arch === 'arm64' ? 'aarch64' : 'x86_64')) loads(to);
  return to;
}

/** Loads a finished library in a process of its own and calls into it; throws when the system refuses it. */
function loads(file) {
  const out = execFileSync(process.execPath, ['-e', "const { Native } = require(process.argv[1]); process.stdout.write(new Native(() => {}).callSync('example', 'upper', '{\"text\":\"loads\"}'))", file], { encoding: 'utf8', timeout: 20000 });
  if (JSON.parse(out).text !== 'LOADS') throw new Error(`${file} does not answer: ${out}`);
  return true;
}

module.exports = { build, loads };
if (require.main === module) {
  const a = process.argv.slice(2);
  const i = a.indexOf('--areas');
  const to = build({ areas: i >= 0 ? a[i + 1].split(',') : null, debug: a.includes('--debug'), test: a.includes('--test') });
  if (to) console.log(path.relative(ROOT, to), fs.statSync(to).size, 'bytes');
}
