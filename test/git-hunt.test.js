'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: git checkout of a "-f" branch, glob pathspecs, quoted non-ASCII names.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const git = require('../electron/git');

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-hunt-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'commit.gpgsign', 'false');
  return { dir, g };
}

test('a branch named -f is refused and unsaved work stays', async () => {
  const { dir, g } = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n'); g('add', '.'); g('commit', '-qm', 'x');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'unsaved\n');
  const r = await git.checkoutBranch(dir, '-f');
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'unsaved\n');
});

test('discarding app/[id]/page.tsx leaves app/d/page.tsx alone', async () => {
  const { dir, g } = repo();
  for (const d of ['[id]', 'd']) { fs.mkdirSync(path.join(dir, 'app', d), { recursive: true }); fs.writeFileSync(path.join(dir, 'app', d, 'page.tsx'), 'v1\n'); }
  g('add', '.'); g('commit', '-qm', 'x');
  for (const d of ['[id]', 'd']) fs.writeFileSync(path.join(dir, 'app', d, 'page.tsx'), 'v2\n');
  await git.discardFiles(dir, ['app/[id]/page.tsx']);
  assert.equal(fs.readFileSync(path.join(dir, 'app', '[id]', 'page.tsx'), 'utf8'), 'v1\n');
  assert.equal(fs.readFileSync(path.join(dir, 'app', 'd', 'page.tsx'), 'utf8'), 'v2\n', 'the other file keeps its edit');
});

test('Review shows non-ASCII file names (changed and new)', async () => {
  const { dir, g } = repo();
  fs.writeFileSync(path.join(dir, 'café.js'), 'a\n'); g('add', '.'); g('commit', '-qm', 'x');
  fs.writeFileSync(path.join(dir, 'café.js'), 'b\n');
  fs.writeFileSync(path.join(dir, 'naïve.txt'), 'new\n');
  const files = await git.gitDiffFilesAsync(dir);
  const names = (Array.isArray(files) ? files : (files.files || [])).map((f) => f.relPath || f.path || f.file);
  assert.ok(names.some((n) => n && n.includes('café.js')), JSON.stringify(names));
  assert.ok(names.some((n) => n && n.includes('naïve.txt')), JSON.stringify(names));
});
