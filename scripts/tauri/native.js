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
  if (areas || test) args.push('--no-default-features', '--features', [...(test ? [] : ['node']), ...(areas || ['pty', 'files', 'db', 'secrets'])].join(','));
  if (process.env.CARGO_JOBS) args.push('-j', process.env.CARGO_JOBS);
  execFileSync('cargo', args, { stdio: 'inherit' });
  if (test) return null;
  const win = triple ? triple.includes('windows') : process.platform === 'win32';
  const mac = triple ? triple.includes('apple') : process.platform === 'darwin';
  const from = path.join(target, triple, debug ? 'debug' : 'release', win ? 'akron_native.dll' : `libakron_native.${mac ? 'dylib' : 'so'}`);
  const to = require('../../electron/native').FILE;
  fs.rmSync(to, { force: true }); // a new file, never new bytes in a loaded one (macOS ends the process that has it open)
  fs.copyFileSync(from, to);
  return to;
}

module.exports = { build };
if (require.main === module) {
  const a = process.argv.slice(2);
  const i = a.indexOf('--areas');
  const to = build({ areas: i >= 0 ? a[i + 1].split(',') : null, debug: a.includes('--debug'), test: a.includes('--test') });
  if (to) console.log(path.relative(ROOT, to), fs.statSync(to).size, 'bytes');
}
