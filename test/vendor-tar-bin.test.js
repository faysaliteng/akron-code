'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 1.7.18 CI, Windows: Git's GNU tar read "C:\...zip" as a remote host and the
// package step failed. The vendor scripts use Windows' own bsdtar there.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tarBin } = require('../scripts/lib/tar-bin');

test('Windows uses System32\\tar.exe when it exists; elsewhere plain tar', () => {
  assert.equal(tarBin('win32', { SystemRoot: 'C:\\Windows' }, () => true), 'C:\\Windows\\System32\\tar.exe');
  assert.equal(tarBin('win32', { SystemRoot: 'C:\\Windows' }, () => false), 'tar');
  assert.equal(tarBin('darwin', {}, () => true), 'tar');
  assert.equal(tarBin('linux', {}, () => true), 'tar');
});

test('every vendor script extracts with tarBin()', () => {
  for (const f of ['vendor-node.js', 'vendor-git.js', 'vendor-python.js', 'vendor-ffmpeg.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', f), 'utf8');
    assert.match(src, /execFileSync\(require\('\.\/lib\/tar-bin'\)\.tarBin\(\), \['-x/, f);
    assert.doesNotMatch(src, /execFileSync\('tar',/, f);
  }
});

test('python unpacks next to its destination and moves with an EXDEV fallback (1.7.19 Windows CI)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'vendor-python.js'), 'utf8');
  assert.match(src, /const tmp = fs\.mkdtempSync\(path\.join\(path\.dirname\(DEST\), '\.akron-py-'\)\);/);
  assert.match(src, /require\('\.\/lib\/tar-bin'\)\.moveSync\(path\.join\(tmp, 'python'\), stage\);/);
  const os = require('node:os');
  const { moveSync } = require('../scripts/lib/tar-bin');
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-a-'));
  fs.writeFileSync(path.join(a, 'f.txt'), 'x');
  const b = a + '-moved';
  moveSync(a, b);
  assert.equal(fs.readFileSync(path.join(b, 'f.txt'), 'utf8'), 'x');
  assert.equal(fs.existsSync(a), false);
  fs.rmSync(b, { recursive: true, force: true });
});
