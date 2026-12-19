'use strict';
require('./helpers/seal-home');
// Re-hunt 7: a failed resumed worker keeps its WIP branch, a late spare is not orphaned,
// a preserved sub-agent worktree still gives its lane back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

process.env.AKRON_WORKTREE_POOL = '1';
const swarm = require('../electron/swarm');
const pool = require('../electron/worktree-pool');
const lanes = require('../electron/lanes');

function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh7-')));
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(dir, 'init', '-q'); g(dir, 'config', 'user.email', 't@akron.local'); g(dir, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'one');
  return { dir, g, base: g(dir, 'rev-parse', 'HEAD') };
}
const branchExists = (g, dir, b) => { try { g(dir, 'rev-parse', '--verify', b); return true; } catch (_) { return false; } };

test('a resumed worker with WIP commits that then fails keeps its branch and folder', async () => {
  const { dir, g, base } = repo();
  const wt = path.join(os.tmpdir(), `akron-rh7-wt-${Date.now().toString(36)}`);
  try {
    g(dir, 'worktree', 'add', '-b', 'swm-first', wt, base);
    fs.writeFileSync(path.join(wt, 'b.txt'), 'wip\n');
    const kept = await swarm.keepWorktree({ wtDir: wt, wtBranch: 'swm-first', gitRoot: dir, baseHead: base }, 'w');
    assert.ok(kept, 'first run left a WIP commit');
    const info = { gitRoot: dir, wtDir: wt, wtBranch: 'swm-first', baseHead: base };
    const r = await swarm.settleWorkerWorktree(info, 'w', { abandoned: true });
    assert.equal(r.discarded, false);
    assert.equal(r.kept.branch, 'swm-first');
    assert.ok(fs.existsSync(path.join(wt, 'b.txt')));
    assert.ok(branchExists(g, dir, 'swm-first'));
    assert.equal(g(dir, 'rev-list', '--count', `${base}..swm-first`), '1');
  } finally { try { g(dir, 'worktree', 'remove', '--force', wt); } catch (_) {} fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(wt, { recursive: true, force: true }); }
});

test('a fresh worker with edits that timed out is kept (WIP-committed), a worker with nothing is discarded', async () => {
  const { dir, g, base } = repo();
  const wt1 = path.join(os.tmpdir(), `akron-rh7-a-${Date.now().toString(36)}`);
  const wt2 = path.join(os.tmpdir(), `akron-rh7-b-${Date.now().toString(36)}`);
  try {
    g(dir, 'worktree', 'add', '-b', 'swm-edits', wt1, base);
    fs.writeFileSync(path.join(wt1, 'c.txt'), 'x\n');
    const r1 = await swarm.settleWorkerWorktree({ gitRoot: dir, wtDir: wt1, wtBranch: 'swm-edits', baseHead: base }, 'w', { abandoned: true });
    assert.equal(r1.discarded, false);
    assert.ok(branchExists(g, dir, 'swm-edits'));
    assert.equal(g(dir, 'rev-list', '--count', `${base}..swm-edits`), '1');

    g(dir, 'worktree', 'add', '-b', 'swm-empty', wt2, base);
    const r2 = await swarm.settleWorkerWorktree({ gitRoot: dir, wtDir: wt2, wtBranch: 'swm-empty', baseHead: base }, 'w', { abandoned: true });
    assert.equal(r2.discarded, true);
    assert.equal(r2.kept, null);
    assert.ok(!fs.existsSync(wt2));
    assert.ok(!branchExists(g, dir, 'swm-empty'));
  } finally { try { g(dir, 'worktree', 'remove', '--force', wt1); } catch (_) {} fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(wt1, { recursive: true, force: true }); }
});

test('a successful worker with work is left alone for the reconcile step', async () => {
  const { dir, g, base } = repo();
  const wt = path.join(os.tmpdir(), `akron-rh7-ok-${Date.now().toString(36)}`);
  try {
    g(dir, 'worktree', 'add', '-b', 'swm-ok', wt, base);
    fs.writeFileSync(path.join(wt, 'd.txt'), 'x\n');
    const r = await swarm.settleWorkerWorktree({ gitRoot: dir, wtDir: wt, wtBranch: 'swm-ok', baseHead: base }, 'w', { abandoned: false });
    assert.deepEqual(r, { kept: null, discarded: false });
    assert.ok(fs.existsSync(path.join(wt, 'd.txt')));
  } finally { try { g(dir, 'worktree', 'remove', '--force', wt); } catch (_) {} fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(wt, { recursive: true, force: true }); }
});

test('a spare that finishes after take() gave up is removed, not orphaned', async () => {
  const { dir, g } = repo();
  pool._setTakeWaitMs(20);
  try {
    const spareDir = path.join(os.tmpdir(), `akron-spare-rh7-${Date.now().toString(36)}`);
    let release;
    const gate = new Promise((r) => { release = r; });
    // A slow spare: the worktree is created only after take() stopped waiting.
    const ready = gate.then(() => { g(dir, 'worktree', 'add', '--detach', spareDir, 'HEAD'); return spareDir; });
    pool._spares.set(dir, { dir: spareDir, ready });
    const out = await pool.take({ gitRoot: dir, branch: 'akron/rh7', refillAfter: false });
    assert.equal(out.reused, false);
    release();
    await ready;
    for (let i = 0; i < 50 && fs.existsSync(spareDir); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!fs.existsSync(spareDir), 'late spare folder removed');
    assert.ok(!g(dir, 'worktree', 'list').includes(path.basename(spareDir)), 'no worktree entry left');
    g(dir, 'worktree', 'remove', '--force', out.dir);
  } finally { pool._setTakeWaitMs(2000); await pool.drain(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('sub-agent worktree finally releases the lane before and regardless of the clean check; releaseLane leaves the folder', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop-parts.js'), 'utf8');
  const fin = src.slice(src.indexOf('if (liveUnreg) liveUnreg();'));
  const iRelease = fin.indexOf("releaseLane(worktreeInfo.lane)");
  const iClean = fin.indexOf('if (!dirtyOrCommitted)');
  assert.ok(iRelease > 0 && iRelease < iClean, 'releaseLane is called before the clean-only branch');
  assert.ok(!fin.slice(iClean, fin.indexOf('branch', iClean + 400)).includes('releaseLane'), 'no longer only in the clean branch');
  const ok = src.slice(src.indexOf('[Worktree preserved'), src.indexOf('worktreeInfo = null;', src.indexOf('[Worktree preserved')));
  assert.match(ok, /releaseLane/, 'the preserved success path releases too');
  // The real releaseLane gives the port back and never removes the worktree folder.
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh7-lane-'));
  try {
    const port = await lanes.freePort();
    const lane = { index: 90001, port, linked: [], databases: [], hooks: [] };
    await lanes.releaseLane(lane);
    assert.ok(fs.existsSync(wt));
  } finally { fs.rmSync(wt, { recursive: true, force: true }); }
});
