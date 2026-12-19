'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const git = (args, cwd) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

test('hunt 51: Linear cleanup keeps a worktree that still has uncommitted work, removes a clean one', async () => {
  const { defaultGitOps } = require('../electron/linear-agent');
  const ops = defaultGitOps();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'h51-linear-'));
  const root = path.join(base, 'repo');
  fs.mkdirSync(root);
  git(['init', '-q'], root);
  fs.writeFileSync(path.join(root, 'a.txt'), '1\n');
  git(['add', '-A'], root); git(['commit', '-qm', 'init'], root);
  try {
    const dirty = path.join(base, 'wt-dirty');
    git(['worktree', 'add', '-q', '-b', 'h51-dirty', dirty], root);
    fs.writeFileSync(path.join(dirty, 'work.txt'), 'unsaved\n');
    const r1 = await ops.cleanup({ worktree: true, root, cwd: dirty, branch: 'h51-dirty' }, { dropBranch: true });
    assert.equal(r1 && r1.kept, true);
    assert.equal(fs.readFileSync(path.join(dirty, 'work.txt'), 'utf8'), 'unsaved\n', 'the work is still there');

    const clean = path.join(base, 'wt-clean');
    git(['worktree', 'add', '-q', '-b', 'h51-clean', clean], root);
    await ops.cleanup({ worktree: true, root, cwd: clean, branch: 'h51-clean' }, { dropBranch: true });
    assert.equal(fs.existsSync(clean), false, 'a clean worktree is removed');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
