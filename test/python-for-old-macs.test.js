'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The Mac packages run on macOS 13.3 and later, and the computers that build them are newer. pip takes what fits the
// computer it runs on: up to 1.8.70 the Python inside brought a numpy made for macOS 14 (found 2 Jan 2027). And what
// the named packages bring along had no fixed version, so a library published the day before could get into a release.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vp = require('../scripts/vendor-python');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** The smallest Mach-O file that names a macOS: header and one load command. */
function macho(major, minor, old = false) {
  const b = Buffer.alloc(32 + 24);
  b.writeUInt32LE(0xfeedfacf, 0); b.writeUInt32LE(1, 16); b.writeUInt32LE(24, 20);
  b.writeUInt32LE(old ? 0x24 : 0x32, 32); b.writeUInt32LE(24, 36);
  b.writeUInt32LE((major << 16) | (minor << 8), old ? 40 : 44);
  return b;
}
function fat(...slices) {
  const head = Buffer.alloc(8 + 20 * slices.length); head.writeUInt32BE(0xcafebabe, 0); head.writeUInt32BE(slices.length, 4);
  let at = head.length;
  slices.forEach((s, i) => { head.writeUInt32BE(at, 16 + 20 * i); head.writeUInt32BE(s.length, 20 + 20 * i); at += s.length; });
  return Buffer.concat([head, ...slices]);
}

test('a file that needs a newer macOS than promised is found, for one chip and for both', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-macho-'));
  const put = (n, b) => { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), b); };
  put('a/new.so', macho(14, 0)); put('a/fits.so', macho(13, 0)); put('b/old.dylib', macho(10, 9, true)); put('b/both.so', fat(macho(11, 0), macho(14, 2)));
  put('b/edge.dylib', macho(13, 3)); put('b/text.py', 'print(1)\n'.repeat(20)); put('b/Java.class', Buffer.from('cafebabe00000041', 'hex')); put('b/empty', '');
  if (process.platform !== 'win32') fs.symlinkSync('..', path.join(dir, 'a', 'round'));
  assert.deepEqual(vp.tooNew(dir, '13.3').sort(), [['a/new.so', '14.0'], ['b/both.so', '14.2']].map(([f, v]) => [path.join(...f.split('/')), v]));
  assert.equal(vp.tooNew(dir, '13.0').length, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the Mac Python takes files for macOS 13.0, and the package and the parts are looked through', () => {
  assert.ok(Number(vp.MACOS) <= 13.3);
  assert.match(read('docs/SYSTEM-REQUIREMENTS.md'), /macOS 13\.3 Ventura or later/);
  assert.match(read('scripts/vendor-python.js'), /'--platform', `macosx_\$\{MACOS\.replace\('\.', '_'\)\}_/);
  assert.match(read('scripts/tauri/prep.js'), /\[STAGE, path\.join\(TAURI, 'binaries'\)\]\.flatMap\(\(d\) => require\('\.\.\/vendor-python'\)\.tooNew\(d, '13\.3'\)\)/);
  assert.match(read('scripts/parts/pack.js'), /tooNew\(dir, '13\.3'\)/);
  const mine = path.join(ROOT, 'vendor', 'runtimes', 'python');
  if (process.platform === 'darwin' && vp.ready()) assert.deepEqual(vp.tooNew(mine), []);
});

test('every package that comes along has one version', () => {
  const list = (f) => read(f).split('\n').filter((l) => l && l[0] !== '#');
  for (const l of [...list('scripts/python-requirements.txt'), ...list('scripts/python-constraints.txt')]) assert.match(l, /^[\w.-]+==[\w.]+(?:; (?:(?:sys_platform|platform_machine) [!=]= "\w+"(?: (?:and|or) )?)+)?$/);
  assert.ok(list('scripts/python-constraints.txt').some((l) => l.startsWith('numpy==')));
  const src = read('scripts/vendor-python.js');
  assert.equal(src.match(/'-r', REQS, '-c', ALONG/g).length, 2);
  assert.match(src, /add to scripts\/python-constraints\.txt/);
});
