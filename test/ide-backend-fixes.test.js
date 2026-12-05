'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Main-process IDE fixes: safe discard, async git with unchanged shapes,
// zero-context stagePatch, search Replace All semantics, debugger helpers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const git = require('../electron/git');
const search = require('../electron/ide/search');
const debuggerMod = require('../electron/ide/debugger');
const fsWatcher = require('../electron/ide/fs-watcher');

const tmpDirs = [];
function tmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}
test.after(() => {
  for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
});

function makeRepo() {
  const dir = tmp('akron-ide-fix-git-');
  const g = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Akron Test');
  g('config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(dir, 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), '*.log\nsecret/\n');
  fs.writeFileSync(path.join(dir, 'app.js'), 'line1\nline2\nline3\n');
  fs.writeFileSync(path.join(dir, 'pkg', 'mod.js'), 'a\nb\nc\n');
  g('add', '-A');
  g('commit', '-q', '-m', 'init');
  return { dir, g };
}

// ---- 1. discardFiles ---------------------------------------------------

test('discard never deletes an ignored file', async () => {
  const { dir } = makeRepo();
  fs.writeFileSync(path.join(dir, 'debug.log'), 'keep me');
  fs.mkdirSync(path.join(dir, 'secret'));
  fs.writeFileSync(path.join(dir, 'secret', 'key.txt'), 'keep');
  const res = await git.discardFiles(dir, ['debug.log', 'secret', path.join(dir, 'secret', 'key.txt')]);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.errors.length, 3);
  assert.ok(fs.existsSync(path.join(dir, 'debug.log')));
  assert.ok(fs.existsSync(path.join(dir, 'secret', 'key.txt')));
});

test('discard of an untracked folder keeps the ignored files inside it', async () => {
  const { dir } = makeRepo();
  fs.mkdirSync(path.join(dir, 'newdir'));
  fs.writeFileSync(path.join(dir, 'newdir', 'a.js'), '1');
  fs.writeFileSync(path.join(dir, 'newdir', 'out.log'), 'ignored');
  const res = await git.discardFiles(dir, ['newdir/']);
  assert.ok(res.ok, JSON.stringify(res.errors));
  assert.ok(!fs.existsSync(path.join(dir, 'newdir', 'a.js')));
  assert.ok(fs.existsSync(path.join(dir, 'newdir', 'out.log')));
});

test('discard deletes an untracked file and restores a tracked one', async () => {
  const { dir } = makeRepo();
  fs.writeFileSync(path.join(dir, 'new.js'), 'console.log(1);\n');
  fs.writeFileSync(path.join(dir, 'app.js'), 'changed\n');
  const res = await git.discardFiles(dir, ['new.js', 'app.js']);
  assert.ok(res.ok, JSON.stringify(res.errors));
  assert.ok(!fs.existsSync(path.join(dir, 'new.js')));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'), 'line1\nline2\nline3\n');
  assert.deepStrictEqual(res.restored, ['app.js']);
  assert.deepStrictEqual(res.trashed, ['new.js']);
  assert.strictEqual(res.status.isRepo, true);
});

test('discard works when cwd is a subfolder (workspace-relative and absolute paths)', async () => {
  const { dir } = makeRepo();
  const sub = path.join(dir, 'pkg');
  fs.writeFileSync(path.join(sub, 'mod.js'), 'edited\n');
  fs.writeFileSync(path.join(sub, 'tmp.js'), 'x');
  fs.writeFileSync(path.join(dir, 'app.js'), 'edited root\n');
  // "mod.js" is relative to the workspace (pkg/), "tmp.js" too; app.js absolute.
  const res = await git.discardFiles(sub, ['mod.js', 'tmp.js', path.join(dir, 'app.js')]);
  assert.ok(res.ok, JSON.stringify(res.errors));
  assert.strictEqual(fs.readFileSync(path.join(sub, 'mod.js'), 'utf8'), 'a\nb\nc\n');
  assert.ok(!fs.existsSync(path.join(sub, 'tmp.js')));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'), 'line1\nline2\nline3\n');
  // A repo-root-relative path from a subfolder cwd still works (GitPanel sends these).
  fs.writeFileSync(path.join(sub, 'mod.js'), 'edited again\n');
  const res2 = await git.discardFiles(sub, ['pkg/mod.js']);
  assert.ok(res2.ok, JSON.stringify(res2.errors));
  assert.strictEqual(fs.readFileSync(path.join(sub, 'mod.js'), 'utf8'), 'a\nb\nc\n');
});

test('discard refuses paths outside the repository', async () => {
  const { dir } = makeRepo();
  const outside = tmp('akron-ide-fix-outside-');
  fs.writeFileSync(path.join(outside, 'x.txt'), 'x');
  const res = await git.discardFiles(dir, [path.join(outside, 'x.txt'), '../x.txt']);
  assert.strictEqual(res.ok, false);
  assert.ok(fs.existsSync(path.join(outside, 'x.txt')));
});

// ---- 3. async git keeps the same shapes ---------------------------------

test('status, commit and checkout -b keep their return shapes', async () => {
  const { dir } = makeRepo();
  fs.writeFileSync(path.join(dir, 'app.js'), 'line1\nline2_mod\nline3\n');
  fs.writeFileSync(path.join(dir, 'new.js'), 'n\n');

  const st = await git.gitStatusDetailed(dir);
  assert.deepStrictEqual(Object.keys(st).sort(), ['ahead', 'behind', 'branch', 'isRepo', 'root', 'staged', 'unstaged', 'untracked']);
  assert.strictEqual(st.isRepo, true);
  assert.strictEqual(st.branch, 'main');
  assert.deepStrictEqual(st.unstaged.map((f) => [f.relPath, f.status]), [['app.js', 'M']]);
  assert.deepStrictEqual(st.untracked.map((f) => [f.relPath, f.status]), [['new.js', 'U']]);
  assert.strictEqual(st.unstaged[0].path, path.join(st.root, 'app.js'));

  const staged = await git.stageFiles(dir, ['app.js']);
  assert.strictEqual(staged.ok, true);
  assert.strictEqual(staged.status.staged.length, 1);

  const c = await git.commitChanges(dir, 'feat: change');
  assert.strictEqual(c.ok, true);
  assert.strictEqual(c.status.isRepo, true);
  assert.strictEqual(c.status.staged.length, 0);

  const empty = await git.commitChanges(dir, 'nothing staged');
  assert.strictEqual(empty.ok, false);
  assert.strictEqual(typeof empty.error, 'string');

  const b = await git.checkoutBranch(dir, 'feature/x', true);
  assert.strictEqual(b.ok, true);
  assert.strictEqual(b.current, 'feature/x');
  assert.ok(Array.isArray(b.branches) && b.branches.some((x) => x.name === 'main'));
  assert.strictEqual(b.status.branch, 'feature/x');

  const bad = await git.checkoutBranch(dir, 'does-not-exist');
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.error.length > 0);

  const head = await git.fileAtHead(dir, path.join(dir, 'app.js'));
  assert.strictEqual(head.ok, true);
  assert.strictEqual(head.existsAtHead, true);
  assert.strictEqual(head.relPath, 'app.js');

  const notRepo = await git.gitStatusDetailed(tmp('akron-ide-fix-norepo-'));
  assert.strictEqual(notRepo.isRepo, false);
});

// ---- 4. stagePatch with zero context ------------------------------------

test('stagePatch stages a zero-context hunk', async () => {
  const { dir, g } = makeRepo();
  fs.writeFileSync(path.join(dir, 'app.js'), 'line1\nline2_mod\nline3\nline4\n');
  const patch = [
    'diff --git a/app.js b/app.js',
    '--- a/app.js',
    '+++ b/app.js',
    '@@ -2,1 +2,1 @@',
    '-line2',
    '+line2_mod',
    '',
  ].join('\n');
  const res = await git.stagePatch(dir, patch);
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(g('show', ':app.js'), 'line1\nline2_mod\nline3\n');
});

test('stagePatch accepts a workspace-relative path when cwd is a subfolder', async () => {
  const { dir, g } = makeRepo();
  const sub = path.join(dir, 'pkg');
  fs.writeFileSync(path.join(sub, 'mod.js'), 'a\nb\nB2\nc\n');
  const patch = [
    'diff --git a/mod.js b/mod.js',
    '--- a/mod.js',
    '+++ b/mod.js',
    '@@ -2,0 +3,1 @@',
    '+B2',
    '',
  ].join('\n');
  const res = await git.stagePatch(sub, patch);
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(g('show', ':pkg/mod.js'), 'a\nb\nB2\nc\n');
});

test('stagePatch returns { ok:false, error } for a bad patch', async () => {
  const { dir } = makeRepo();
  const res = await git.stagePatch(dir, '--- a/nope.js\n+++ b/nope.js\n@@ -1,1 +1,1 @@\n-x\n+y\n');
  assert.strictEqual(res.ok, false);
  assert.ok(typeof res.error === 'string' && res.error.length > 0);
  const empty = await git.stagePatch(dir, '');
  assert.strictEqual(empty.ok, false);
});

// ---- 5. Replace All ------------------------------------------------------

test('regex ^ replace applies at every line', async () => {
  const dir = tmp('akron-ide-fix-search-');
  const f = path.join(dir, 'a.txt');
  fs.writeFileSync(f, 'one\ntwo\nthree\n');
  const res = await search.replaceInWorkspace({ cwd: dir, query: '^', replacement: '> ', isRegex: true, files: ['a.txt'] });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '> one\n> two\n> three\n> ');
  fs.writeFileSync(f, 'one\ntwo\n');
  await search.replaceInWorkspace({ cwd: dir, query: '(\\w+)$', replacement: '[$1]', isRegex: true, files: ['a.txt'] });
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '[one]\n[two]\n');
});

test('literal replacement inserts "$1" and "$&" verbatim', async () => {
  const dir = tmp('akron-ide-fix-search-');
  const f = path.join(dir, 'b.txt');
  fs.writeFileSync(f, 'price = cost;\nprice again\n');
  const res = await search.replaceInWorkspace({ cwd: dir, query: 'price', replacement: '$1 $& $$', forceJs: true });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.replacements, 2);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '$1 $& $$ = cost;\n$1 $& $$ again\n');
});

test('case-sensitive and whole-word options still apply', async () => {
  const dir = tmp('akron-ide-fix-search-');
  const f = path.join(dir, 'c.txt');
  fs.writeFileSync(f, 'Foo foo food\n');
  await search.replaceInWorkspace({ cwd: dir, query: 'foo', replacement: 'X', caseSensitive: true, files: ['c.txt'] });
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'Foo X Xd\n');
  fs.writeFileSync(f, 'Foo foo food\n');
  await search.replaceInWorkspace({ cwd: dir, query: 'foo', replacement: 'X', wholeWord: true, files: ['c.txt'] });
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'X X food\n');
  const js = await search.searchWorkspace({ cwd: dir, query: 'X', forceJs: true, caseSensitive: true });
  assert.strictEqual(js.matches.length, 1);
});

// ---- 2 / 6. small helpers ------------------------------------------------

test('deleteEntry returns ok (falls back to rm without Electron)', async () => {
  const dir = tmp('akron-ide-fix-del-');
  const f = path.join(dir, 'gone.txt');
  fs.writeFileSync(f, 'x');
  const res = await fsWatcher.deleteEntry(f);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(typeof res.trashed, 'boolean');
  assert.ok(!fs.existsSync(f));
});

test('debugger breakpoint lines are numbers for this file only; a system node is found', () => {
  const file = path.join(tmp('akron-ide-fix-dbg-'), 'a.js');
  fs.writeFileSync(file, '1\n');
  const lines = debuggerMod.breakpointLinesFor(file, [{ file, line: 3 }, { file: '/elsewhere/b.js', line: 9 }, 5, '7']);
  assert.deepStrictEqual(lines, [3, 5, 7]);
  const bin = debuggerMod.resolveNodeForDebug();
  assert.ok(bin && fs.existsSync(bin), 'expected a node binary on this machine');
});
