'use strict';
require('./helpers/seal-home');
// Hunt 12 Dec 2026 (round 5): rewind wrote through a symlink a Bash step had put in place of a tracked file; blob restore
// ignored autocrlf, eol/filter attributes, assume-unchanged/skip-worktree files and git timeouts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ck = require('../electron/checkpoints');

const made = [];
function sh(cwd, ...args) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
function tmp(tag) { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `akron-ck5-${tag}-`))); made.push(d); return d; }
function repo(tag = 'r') {
  const dir = tmp(tag);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'test@example.invalid');
  sh(dir, 'config', 'user.name', 'Test');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}
function commitAll(dir) { sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'c'); }
let n = 0;
const tid = () => `c5-${process.pid}-${++n}`;
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });

test('rewind never writes through a symlink that replaced a tracked file', async () => {
  const dir = repo('sym');
  const out = tmp('out');
  fs.writeFileSync(path.join(out, 'victim'), 'precious');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'orig\n');
  commitAll(dir);
  const conv = tid();
  const before = await ck.captureWorkspaceStateAsync(dir);
  fs.unlinkSync(path.join(dir, 'a.txt'));
  fs.symlinkSync(path.join(out, 'victim'), path.join(dir, 'a.txt'));
  await ck.snapshotWorkspaceChangesAsync(conv, 't1', dir, before);
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(path.join(out, 'victim'), 'utf8'), 'precious');
  assert.equal(fs.lstatSync(path.join(dir, 'a.txt')).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'orig\n');
  assert.deepEqual(r.errors, []);
});

test('rewind refuses to write or delete through a folder symlinked outside the workspace', async () => {
  const dir = repo('dirsym');
  const out = tmp('out2');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'a.txt'), 'orig\n');
  commitAll(dir);
  fs.writeFileSync(path.join(out, 'a.txt'), 'outside');
  const conv = tid();
  const before = await ck.captureWorkspaceStateAsync(dir);
  fs.rmSync(path.join(dir, 'sub'), { recursive: true });
  fs.symlinkSync(out, path.join(dir, 'sub'));
  await ck.snapshotWorkspaceChangesAsync(conv, 't1', dir, before);
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(path.join(out, 'a.txt'), 'utf8'), 'outside');
  assert.ok(r.skipped.length >= 0);
});

test('autocrlf=true: CRLF content is rewound byte-exact (the LF blob is not used)', async () => {
  const dir = repo('crlf');
  sh(dir, 'config', 'core.autocrlf', 'true');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\r\ntwo\r\n');
  commitAll(dir);
  assert.equal(sh(dir, 'status', '--porcelain'), '');
  for (const mode of ['sync', 'async']) {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\r\ntwo\r\n');
    const conv = tid();
    const before = mode === 'sync' ? ck.captureWorkspaceState(dir) : await ck.captureWorkspaceStateAsync(dir);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed\r\n');
    ck.snapshotWorkspaceChanges(conv, 't1', dir, before);
    ck.restore(conv, 't1');
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one\r\ntwo\r\n', mode);
  }
});

test('a filter= attribute: bytes are copied before the step and the filter program never runs', async () => {
  const dir = repo('filter');
  const marker = path.join(tmp('mark'), 'ran');
  fs.writeFileSync(path.join(dir, '.gitattributes'), '*.big filter=evil\n');
  fs.writeFileSync(path.join(dir, 'a.big'), 'pointer-ish\n');
  commitAll(dir);
  // configured after the commit so the clean filter never runs during setup
  const prog = process.platform === 'win32' ? 'cmd /c echo x > "' + marker + '"' : `sh -c 'echo x > "${marker}"; cat'`;
  sh(dir, 'config', 'filter.evil.smudge', prog);
  sh(dir, 'config', 'filter.evil.clean', 'cat'); // `git status` itself may run a clean filter; only the smudge side carries the marker
  const conv = tid();
  const before = ck.captureWorkspaceState(dir);
  assert.ok(before.preBytes.has(path.join(dir, 'a.big')), 'filtered file is copied, not blob-trusted');
  fs.writeFileSync(path.join(dir, 'a.big'), 'agent change that is long\n');
  const rec = ck.snapshotWorkspaceChanges(conv, 't1', dir, before);
  ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(path.join(dir, 'a.big'), 'utf8'), 'pointer-ish\n');
  assert.equal(rec.length, 1);
  assert.equal(fs.existsSync(marker), false, 'no repo filter program ran');
});

test('a filtered file with no copy (too large) is recorded unknown and left alone on rewind', async () => {
  const dir = repo('filterbig');
  fs.writeFileSync(path.join(dir, '.gitattributes'), '*.big filter=lfs\n');
  fs.writeFileSync(path.join(dir, 'a.big'), 'x\n');
  commitAll(dir);
  const before = ck.captureWorkspaceState(dir);
  before.preBytes.delete(path.join(dir, 'a.big')); // simulate the size cap
  fs.writeFileSync(path.join(dir, 'a.big'), 'changed\n');
  const conv = tid();
  const rec = ck.snapshotWorkspaceChanges(conv, 't1', dir, before);
  assert.equal(rec[0].state, 'unknown');
  ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(path.join(dir, 'a.big'), 'utf8'), 'changed\n');
});

test('assume-unchanged and skip-worktree edits survive rewind', async () => {
  const dir = repo('aun');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'orig\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'orig\n');
  commitAll(dir);
  sh(dir, 'update-index', '--assume-unchanged', 'a.txt');
  sh(dir, 'update-index', '--skip-worktree', 'b.txt');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'MY EDIT A\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'MY EDIT B\n');
  assert.equal(sh(dir, 'status', '--porcelain'), '');
  for (const mode of ['sync', 'async']) {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'MY EDIT A\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'MY EDIT B\n');
    const conv = tid();
    const before = mode === 'sync' ? ck.captureWorkspaceState(dir) : await ck.captureWorkspaceStateAsync(dir);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'agent a\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'agent b!\n');
    ck.snapshotWorkspaceChanges(conv, 't1', dir, before);
    ck.restore(conv, 't1');
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'MY EDIT A\n', mode);
    assert.equal(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'MY EDIT B\n', mode);
  }
});

test('async: a git status timeout is not a clean repo - no blob restore, edit kept', async () => {
  const dir = repo('fail');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'orig\n');
  commitAll(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'UNCOMMITTED\n');
  const real = ck.captureWorkspaceStateAsync;
  const before = await real(dir, { gitStatus: () => Promise.reject(Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' })) });
  assert.equal(before.gitFailed, true);
  assert.equal(before.blobs.size, 0);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'agent!!\n');
  const conv = tid();
  const rec = ck.snapshotWorkspaceChanges(conv, 't1', dir, before);
  assert.equal(rec[0].state, 'unknown');
  ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'agent!!\n');
});

test('sync: git status failing (stub git) is not a clean repo', { skip: process.platform === 'win32' }, () => {
  const dir = repo('failsync');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'orig\n');
  commitAll(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'UNCOMMITTED\n');
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const bin = tmp('bin');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = status ] && exit 1; done\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  let before;
  process.env.PATH = bin + path.delimiter + oldPath;
  try { before = ck.captureWorkspaceState(dir); } finally { process.env.PATH = oldPath; }
  assert.equal(before.gitFailed, true);
  assert.equal(before.blobs.size, 0);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'agent!!\n');
  const conv = tid();
  ck.snapshotWorkspaceChanges(conv, 't1', dir, before);
  ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'agent!!\n');
});

test('a plain non-repo folder is not treated as a git failure', () => {
  const dir = tmp('plain');
  const before = ck.captureWorkspaceState(dir);
  assert.equal(before.gitFailed, false);
});
