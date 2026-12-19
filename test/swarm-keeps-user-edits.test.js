'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: when `git merge` refused because of the user's uncommitted edits, the swarm
// wrote the worker's copy over the file. Now the per-file 3-way merge keeps both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });

test('a worker change merges into a file the user is editing without losing the user edit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-user-'));
  git(dir, 'init', '-q');
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(dir, 'app.txt'), lines.join('\n') + '\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'base');
  git(dir, 'checkout', '-qb', 'worker');
  const w = [...lines]; w[17] = 'line 18 WORKER';
  fs.writeFileSync(path.join(dir, 'app.txt'), w.join('\n') + '\n');
  git(dir, 'commit', '-qam', 'worker');
  git(dir, 'checkout', '-q', '-');
  const u = [...lines]; u[1] = 'line 2 USER';
  fs.writeFileSync(path.join(dir, 'app.txt'), u.join('\n') + '\n'); // uncommitted
  const r = await require('../electron/swarm-merge3').mergeBranchFiles(dir, { branch: 'worker', files: ['app.txt'] });
  assert.equal(r.ok, true);
  const out = fs.readFileSync(path.join(dir, 'app.txt'), 'utf8');
  assert.match(out, /line 2 USER/);
  assert.match(out, /line 18 WORKER/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.doesNotMatch(src, /fs\.writeFileSync\(dst, buf\)/, 'the overwrite shortcut is gone');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a conflicted file over 60,000 characters is left for the person, never sent cut short to the resolver', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-big-'));
  git(dir, 'init', '-q');
  const filler = 'x'.repeat(70000);
  fs.writeFileSync(path.join(dir, 'big.css'), 'a {}\n' + filler + '\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'base');
  git(dir, 'checkout', '-qb', 'worker');
  fs.writeFileSync(path.join(dir, 'big.css'), 'a { color: red }\n' + filler + '\n');
  git(dir, 'commit', '-qam', 'worker');
  git(dir, 'checkout', '-q', '-');
  const before = 'a { color: blue }\n' + filler + '\n';
  fs.writeFileSync(path.join(dir, 'big.css'), before);
  let called = false;
  const r = await require('../electron/swarm-merge3').mergeBranchFiles(dir, { branch: 'worker', files: ['big.css'], resolver: async () => { called = true; return ''; } });
  assert.equal(r.ok, false);
  assert.equal(called, false);
  assert.match(r.failed[0].why, /too large/);
  assert.equal(fs.readFileSync(path.join(dir, 'big.css'), 'utf8'), before, 'the file is restored');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Windows CRLF checkout: a worker-only change is not one big conflict, and CRLF is kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-crlf-'));
  git(dir, 'init', '-q');
  const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(dir, 'a.txt'), lines.join('\n') + '\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'base');
  git(dir, 'checkout', '-qb', 'worker');
  const w = [...lines]; w[8] = 'line 9 WORKER';
  fs.writeFileSync(path.join(dir, 'a.txt'), w.join('\n') + '\n');
  git(dir, 'commit', '-qam', 'worker');
  git(dir, 'checkout', '-q', '-');
  fs.writeFileSync(path.join(dir, 'a.txt'), lines.join('\r\n') + '\r\n'); // as autocrlf checks it out
  let r = await require('../electron/swarm-merge3').mergeBranchFiles(dir, { branch: 'worker', files: ['a.txt'] });
  assert.equal(r.ok, true, JSON.stringify(r.failed));
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), w.join('\r\n') + '\r\n');
  const u = [...lines]; u[0] = 'line 1 USER';
  fs.writeFileSync(path.join(dir, 'a.txt'), u.join('\r\n') + '\r\n');
  r = await require('../electron/swarm-merge3').mergeBranchFiles(dir, { branch: 'worker', files: ['a.txt'] });
  assert.equal(r.ok, true, JSON.stringify(r.failed));
  const both = [...u]; both[8] = 'line 9 WORKER';
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), both.join('\r\n') + '\r\n');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('file names with non-ASCII letters are listed unquoted, so they merge and get checked', () => {
  for (const f of ['swarm.js', 'swarm-verify.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8');
    for (const m of src.match(/gitRun\(\[[^\]]*'(?:--name-only|--others)'/g) || []) assert.match(m, /core\.quotePath=false/, f + ': ' + m);
  }
});
