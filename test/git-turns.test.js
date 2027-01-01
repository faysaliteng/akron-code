'use strict';
// Worktrees made at the same moment in one repository (git's own race: "failed to read .git/worktrees/x/commondir").
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const turns = require('../electron/git-turns');
const { gitRun } = require('../electron/lanes');

const MADE = [];
test.after(() => { for (const d of MADE) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });
function repo() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-turns-'))); MADE.push(base);
  const root = path.join(base, 'r'); fs.mkdirSync(root);
  const git = (a) => execFileSync('git', a, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  git(['init', '-q']); git(['config', 'user.email', 'a@example.org']); git(['config', 'user.name', 'a']);
  fs.writeFileSync(path.join(root, 'a.txt'), 'x\n'); git(['add', '.']); git(['commit', '-qm', 'one']);
  return { base, root, git };
}
const HALF = "Preparing worktree (new branch 'b')\nfatal: failed to read .git/worktrees/other/commondir: Undefined error: 0";
const fail = (stderr) => Object.assign(new Error('Command failed: git worktree add'), { stderr });

test('worktrees of one repository are made one after the other, those of another one beside them', async () => {
  const a = repo(); const b = repo(); const busy = new Set(); let together = false;
  const once = (name) => async () => { busy.add(name); if (busy.size === 2) together = true; await new Promise((r) => setTimeout(r, 15)); busy.delete(name); return 'ok'; };
  let inA = 0; let mostInA = 0;
  const onceA = async () => { inA++; mostInA = Math.max(mostInA, inA); const r = await once('a')(); inA--; return r; };
  await Promise.all([turns.inTurn(['worktree', 'add', 'x1'], a.root, onceA), turns.inTurn(['worktree', 'add', 'x2'], a.root, onceA), turns.inTurn(['worktree', 'add', 'x3'], path.join(a.root), onceA), turns.inTurn(['worktree', 'add', 'y'], b.root, once('b'))]);
  assert.equal(mostInA, 1); assert.equal(together, true, 'another repository does not wait'); await new Promise((r) => setImmediate(r)); assert.equal(turns._last.size, 0, 'nothing is kept');
});

test("somebody else's half-made worktree: git is asked again, and a branch the first try left is used", async () => {
  const { root } = repo(); const seen = [];
  const out = await turns.inTurn(['worktree', 'add', '-b', 'b', '/tmp/w', 'HEAD'], root, async (a) => { seen.push(a.join(' ')); if (seen.length === 1) throw fail(HALF); if (seen.length === 2) throw fail("fatal: a branch named 'b' already exists"); return 'made'; });
  assert.equal(out, 'made'); assert.deepEqual(seen, ['worktree add -b b /tmp/w HEAD', 'worktree add -b b /tmp/w HEAD', 'worktree add /tmp/w b']);
  let n = 0; await assert.rejects(turns.inTurn(['worktree', 'add', '-b', 'b', '/tmp/w', 'HEAD'], root, async () => { n++; throw fail("fatal: a branch named 'b' already exists"); }), /already exists|Command failed/); assert.equal(n, 1, "a branch of the person's own is never taken over");
  n = 0; await assert.rejects(turns.inTurn(['push'], root, async () => { n++; throw fail('error: could not lock config file .git/config: File exists'); })); assert.equal(n, 1, 'only `git worktree` is asked twice for a lock');
  n = 0; const r = await turns.inTurn(['worktree', 'list'], root, async () => { n++; return n < 3 ? { ok: false, err: HALF } : { ok: true, err: '' }; }, (x) => (x.ok ? '' : x.err)); assert.equal(r.ok, true); assert.equal(n, 3, 'runners that never reject, too');
  n = 0; await assert.rejects(turns.inTurn(['worktree', 'add', '/tmp/w'], root, async () => { n++; throw fail(HALF); })); assert.ok(n > 3 && n < 20, 'it does not go on for ever'); await turns.inTurn(['worktree', 'add', 'z'], root, async () => 'ok');
});

test('the reason is the line that says what went wrong', () => {
  assert.equal(turns.reasonOf(fail(HALF)), 'fatal: failed to read .git/worktrees/other/commondir: Undefined error: 0'); assert.equal(turns.reasonOf(new Error('no git here')), 'no git here'); assert.equal(turns.reasonOf(null), 'unknown error');
});

test('real git: three worktrees at the same moment, again and again, and every one is made', async () => {
  for (let k = 0; k < 25; k++) {
    const { base, root, git } = repo();
    await Promise.all([0, 1, 2].map((i) => gitRun(['worktree', 'add', '-b', `b${i}`, path.join(base, `w${i}`), 'HEAD'], { cwd: root, encoding: 'utf8' })));
    assert.equal(git(['worktree', 'list']).trim().split('\n').length, 4);
  }
});
