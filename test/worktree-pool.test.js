'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('worktree-pool (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Item 35: prepared worktrees (electron/worktree-pool.js). A real git repo in a
// temp folder; nothing outside it is touched.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

process.env.AKRON_WORKTREE_POOL = '1'; // the pool is off under the test runner unless a test asks for it
const pool = require('../electron/worktree-pool');

function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pool-')));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  g('init', '-q'); g('config', 'user.email', 't@akron.local'); g('config', 'user.name', 'T');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  g('add', '-A'); g('commit', '-qm', 'one');
  return { dir, g };
}

test('first take makes a worktree and starts a spare; the second take reuses the spare at the right commit', async () => {
  const { dir, g } = repo();
  try {
    const first = await pool.take({ gitRoot: dir, branch: 'akron/w1' });
    assert.strictEqual(first.reused, false);
    assert.strictEqual(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: first.dir, encoding: 'utf8' }).trim(), 'akron/w1');
    const spare = pool._spares.get(dir);
    assert.ok(spare, 'a spare is on its way');
    const spareDir = await spare.ready;
    assert.ok(spareDir && fs.existsSync(path.join(spareDir, 'a.txt')));
    assert.match(path.basename(spareDir), /^akron-spare-/);

    // The project moves on before the next worker starts: the spare must follow.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
    g('commit', '-qam', 'two');
    const head = g('rev-parse', 'HEAD');
    const second = await pool.take({ gitRoot: dir, branch: 'akron/w2' });
    assert.strictEqual(second.reused, true);
    assert.strictEqual(second.dir, spareDir);
    assert.strictEqual(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: second.dir, encoding: 'utf8' }).trim(), head);
    assert.strictEqual(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: second.dir, encoding: 'utf8' }).trim(), 'akron/w2');
    assert.strictEqual(fs.readFileSync(path.join(second.dir, 'a.txt'), 'utf8'), 'two\n');
    assert.ok(pool.stats.reused >= 1);
  } finally {
    await pool.drain();
    for (const w of execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: dir, encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).filter((w) => w !== dir)) fs.rmSync(w, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a dirty spare is never handed out', async () => {
  const { dir } = repo();
  try {
    pool.refill(dir);
    const spareDir = await pool._spares.get(dir).ready;
    fs.writeFileSync(path.join(spareDir, 'stray.txt'), 'left behind\n');
    const t = await pool.take({ gitRoot: dir, branch: 'akron/w3', refillAfter: false });
    assert.strictEqual(t.reused, false);
    assert.notStrictEqual(t.dir, spareDir);
    assert.ok(!fs.existsSync(path.join(t.dir, 'stray.txt')));
    fs.rmSync(t.dir, { recursive: true, force: true });
  } finally {
    await pool.drain();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('drain removes every spare; AKRON_WORKTREE_POOL=0 turns the pool off', async () => {
  const { dir } = repo();
  try {
    pool.refill(dir);
    const spareDir = await pool._spares.get(dir).ready;
    await pool.drain();
    assert.strictEqual(pool._spares.size, 0);
    assert.ok(!fs.existsSync(spareDir));
    assert.strictEqual(pool.refill(dir, { enabled: false }), null);
    assert.strictEqual(pool._spares.size, 0);
  } finally {
    await pool.drain();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sub-agent and Swarm worktrees come from the pool; sub-agents get a lane', () => {
  const parts = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop-parts.js'), 'utf8');
  assert.match(parts, /require\('\.\/worktree-pool'\)\.take\(\{ gitRoot, branch: wtBranch, base: baseHead/);
  // 1.8.17: lane ids are process-unique (two runs never share a Redis or Postgres database).
  assert.match(parts, /lanes\.prepareLane\(\{ gitRoot, wtDir, index: lanes\.nextLaneId\(\)/);
  assert.doesNotMatch(parts, /execFileSync\('git', \['worktree', 'add'/, 'no blocking worktree add left');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(sw, /require\('\.\/worktree-pool'\)\.take\(\{ gitRoot, branch: wtBranch, base: baseHead, dir: wtDir \}\)/);
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /require\('\.\/worktree-pool'\)\.drain\(\)/);
});

test('under the test runner the pool is off unless asked for', () => {
  assert.strictEqual(pool.poolEnabled({ AKRON_TEST: '1' }), false);
  assert.strictEqual(pool.poolEnabled({ AKRON_TEST: '1', AKRON_WORKTREE_POOL: '1' }), true);
  assert.strictEqual(pool.poolEnabled({}), true);
  assert.strictEqual(pool.poolEnabled({ AKRON_WORKTREE_POOL: '0' }), false);
});
