require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46k: "Merge into main" from a chat's worktree. Real git in a temp folder (never the user's data).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mergePreview, mergeWorktree } = require('../electron/worktree-merge');

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

function repo() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-merge-')));
  const main = path.join(base, 'app');
  fs.mkdirSync(main);
  sh(main, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, 'a.txt'), 'one\n');
  sh(main, 'add', '.'); sh(main, 'commit', '-qm', 'first');
  const wt = path.join(base, 'wt');
  sh(main, 'worktree', 'add', '-q', '-b', 'feature', wt);
  return { base, main, wt, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}
const commit = (cwd, file, text, msg) => { fs.writeFileSync(path.join(cwd, file), text); sh(cwd, 'add', '.'); sh(cwd, 'commit', '-qm', msg); };

test('merges the worktree branch into the main checkout branch with a merge commit', async () => {
  const r = repo();
  try {
    commit(r.wt, 'b.txt', 'new\n', 'add b');
    const p = await mergePreview(r.wt);
    assert.equal(p.ok, true); assert.equal(p.branch, 'feature'); assert.equal(p.into, 'main'); assert.equal(p.ahead, 1); assert.equal(p.canMerge, true);
    const m = await mergeWorktree(r.wt);
    assert.equal(m.ok, true, m.error); assert.equal(m.commits, 1); assert.ok(m.commit);
    assert.equal(fs.readFileSync(path.join(r.main, 'b.txt'), 'utf8'), 'new\n');
    assert.match(sh(r.main, 'log', '-1', '--format=%s'), /Merge branch 'feature' into main/);
    assert.ok(fs.existsSync(r.wt), 'the worktree is kept');
  } finally { r.done(); }
});

test('nothing to merge says so and changes nothing', async () => {
  const r = repo();
  try {
    const before = sh(r.main, 'rev-parse', 'HEAD');
    const m = await mergeWorktree(r.wt);
    assert.equal(m.ok, true); assert.equal(m.upToDate, true);
    assert.equal(sh(r.main, 'rev-parse', 'HEAD'), before);
  } finally { r.done(); }
});

test('refuses while the worktree has uncommitted work', async () => {
  const r = repo();
  try {
    commit(r.wt, 'b.txt', 'new\n', 'add b');
    fs.writeFileSync(path.join(r.wt, 'c.txt'), 'draft\n');
    const before = sh(r.main, 'rev-parse', 'HEAD');
    const m = await mergeWorktree(r.wt);
    assert.equal(m.ok, false); assert.equal(m.reason, 'uncommitted');
    assert.match(m.error, /1 file in this worktree is not committed/);
    assert.equal(sh(r.main, 'rev-parse', 'HEAD'), before);
  } finally { r.done(); }
});

test('refuses while the main checkout has uncommitted changes', async () => {
  const r = repo();
  try {
    commit(r.wt, 'b.txt', 'new\n', 'add b');
    fs.writeFileSync(path.join(r.main, 'a.txt'), 'edited\n');
    const m = await mergeWorktree(r.wt);
    assert.equal(m.ok, false); assert.match(m.error, /main checkout \(main\) has 1 uncommitted change/);
    assert.equal(fs.readFileSync(path.join(r.main, 'a.txt'), 'utf8'), 'edited\n');
  } finally { r.done(); }
});

test('a conflict is aborted, main is left as it was and the files are named', async () => {
  const r = repo();
  try {
    commit(r.wt, 'a.txt', 'from feature\n', 'feature edit');
    commit(r.main, 'a.txt', 'from main\n', 'main edit');
    const before = sh(r.main, 'rev-parse', 'HEAD');
    const m = await mergeWorktree(r.wt);
    assert.equal(m.ok, false); assert.equal(m.conflict, true); assert.deepEqual(m.files, ['a.txt']);
    assert.match(m.error, /main is unchanged/);
    assert.equal(sh(r.main, 'rev-parse', 'HEAD'), before);
    assert.equal(sh(r.main, 'status', '--porcelain'), '');
    assert.equal(fs.readFileSync(path.join(r.main, 'a.txt'), 'utf8'), 'from main\n');
  } finally { r.done(); }
});

test('the main checkout itself has nothing to merge back', async () => {
  const r = repo();
  try {
    const p = await mergePreview(r.main);
    assert.equal(p.ok, false); assert.equal(p.reason, 'primary');
  } finally { r.done(); }
});

test('the IPC and preload bridges exist', () => {
  const hub = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-agent-hub.js'), 'utf8');
  const pre = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(hub, /'autobot:worktreeMerge'/); assert.match(hub, /'autobot:worktreeMergePreview'/);
  assert.match(pre, /worktreeMerge: \(dir\) =>/); assert.match(pre, /worktreeMergePreview: \(dir\) =>/);
});
