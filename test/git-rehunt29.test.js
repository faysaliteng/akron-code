'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const git = require('../electron/git');

function mk() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rehunt29-')));
  const g = (...a) => execFileSync('git', a, { cwd: d, stdio: 'ignore' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t.t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(d, 'a.txt'), 'x');
  g('add', '.'); g('commit', '-q', '-m', 'init');
  return { d, g };
}

test('malicious core.fsmonitor/pager/hooksPath never runs', async () => {
  const { d, g } = mk();
  const marker = path.join(d, '..', 'marker-' + path.basename(d));
  for (const k of ['core.fsmonitor', 'core.pager', 'core.hooksPath']) g('config', k, `touch ${marker}`);
  fs.writeFileSync(path.join(d, 'b.txt'), 'y');
  const info = await git.gitInfo(d);
  assert.equal(info.isRepo, true);
  assert.equal(info.branch, 'main');
  assert.equal(info.root, d);
  assert.equal(await git.findRoot(d), d);
  const wt = await git.listWorktrees(d);
  assert.equal(wt.root, d);
  assert.equal(wt.worktrees[0].branch, 'main');
  assert.equal(fs.existsSync(marker), false);
});

test('remote credentials are stripped', async () => {
  const { d, g } = mk();
  g('remote', 'add', 'origin', 'https://user:SECRETTOKEN@example.com/o/r.git');
  let info = await git.gitInfo(d);
  assert.equal(info.remote, 'https://example.com/o/r.git');
  g('remote', 'set-url', 'origin', 'https://SECRETTOKEN@example.com/o/r.git');
  info = await git.gitInfo(d);
  assert.equal(info.remote, 'https://example.com/o/r.git');
  g('remote', 'set-url', 'origin', 'git@example.com:o/r.git');
  assert.equal((await git.gitInfo(d)).remote, 'git@example.com:o/r.git');
});

test('normal repo and non-repo unaffected', async () => {
  const { d } = mk();
  fs.writeFileSync(path.join(d, 'u.txt'), 'u');
  const info = await git.gitInfo(d);
  assert.equal(info.counts.untracked, 1);
  assert.equal(info.commits.length, 1);
  assert.equal(info.remote, '');
  const non = fs.mkdtempSync(path.join(os.tmpdir(), 'rehunt29n-'));
  assert.equal((await git.gitInfo(non)).isRepo, false);
});
