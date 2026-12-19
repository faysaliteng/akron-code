require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46k, scripted round 30 on 1.7.55 (5 Dec): two merges started at the same moment (a double click
// on Merge) both passed the preview and ran `git merge` in the main checkout at once. The second one
// failed ("Your local changes … would be overwritten by merge") and left the main checkout with the
// merged files staged as deleted, so the user's next commit would have removed them. Real git in a temp folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mergeWorktree } = require('../electron/worktree-merge');

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

function repo() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-merge-dc-')));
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

test('two merges at once: one merge commit, the other says up to date, main checkout left clean', async () => {
  const r = repo();
  try {
    commit(r.wt, 'b.txt', 'x\n', 'add b');
    commit(r.wt, 'c.txt', 'y\n', 'add c');
    const [a, b] = await Promise.all([mergeWorktree(r.wt), mergeWorktree(r.wt)]);
    assert.equal(a.ok, true, a.error);
    assert.equal(a.commits, 2);
    assert.equal(b.ok, true, b.error);
    assert.equal(b.upToDate, true);
    assert.equal(sh(r.main, 'rev-list', '--merges', '--count', 'HEAD'), '1');
    assert.equal(sh(r.main, 'status', '--porcelain'), '', 'nothing staged or changed in the main checkout');
    assert.equal(fs.readFileSync(path.join(r.main, 'b.txt'), 'utf8'), 'x\n');
  } finally { r.done(); }
});

test('merges from two worktrees of one repository run one after the other, both land', async () => {
  const r = repo();
  try {
    const wt2 = path.join(r.base, 'wt2');
    sh(r.main, 'worktree', 'add', '-q', '-b', 'other', wt2);
    commit(r.wt, 'b.txt', 'x\n', 'add b');
    commit(wt2, 'd.txt', 'z\n', 'add d');
    const [a, b] = await Promise.all([mergeWorktree(r.wt), mergeWorktree(wt2)]);
    assert.equal(a.ok, true, a.error);
    assert.equal(b.ok, true, b.error);
    assert.equal(sh(r.main, 'rev-list', '--merges', '--count', 'HEAD'), '2');
    assert.equal(sh(r.main, 'status', '--porcelain'), '');
  } finally { r.done(); }
});

test('merges join the queue before anything is awaited, so they run in the order they were asked for', () => {
  // Release runner v1.7.56 (Linux): the queue key came from an awaited preview, so the second of two
  // merges started together could reach the queue first and do the merge.
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'worktree-merge.js'), 'utf8');
  const start = src.indexOf('async function mergeWorktree(');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  const join = body.indexOf('mergeChain.then(');
  assert.ok(join > 0, 'mergeWorktree joins the queue');
  assert.equal(body.slice(0, join).includes('await'), false, 'nothing is awaited before joining the queue');
});
