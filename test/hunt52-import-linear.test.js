'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 52: import backups are pruned to the newest few; a Linear worktree kept for uncommitted changes
// is surfaced on the run, and the next run for that issue does not build on the stale leftovers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const importer = require('../electron/importer');
const la = require('../electron/linear-agent');

const backupsOf = (dir, name) => fs.readdirSync(dir).filter((n) => n.startsWith(`${name}.bak-`)).sort();

// ---------------------------------------------------------------- 6. importer backups
test('6a. re-imports that change AGENTS.md keep at most 3 backups, newest kept, other files untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-imp-'));
  try {
    const file = path.join(dir, 'AGENTS.md');
    fs.writeFileSync(file, '# Mine\n');
    // Look-alikes that are not this file's backups must survive.
    const keepers = ['AGENTS.md.bak', 'AGENTS.md.bak-notes', 'OTHER.md.bak-2020-01-01T00-00-00-000Z', 'AGENTS.md.orig-2020-01-01T00-00-00-000Z'];
    for (const k of keepers) fs.writeFileSync(path.join(dir, k), 'x');
    fs.mkdirSync(path.join(dir, 'AGENTS.md.bak-2000-01-01T00-00-00-000Z')); // a folder with the pattern: never removed
    const made = [];
    importer.upsertInstructionsBlock(file, 'cursor', 'Cursor rules', 'v0');
    for (let i = 1; i <= 6; i++) {
      const r = importer.upsertInstructionsBlock(file, 'cursor', 'Cursor rules', `v${i}`, { onBackup: (b) => made.push(b) });
      assert.equal(r, 'updated');
      assert.ok(fs.existsSync(made[made.length - 1]), 'the copy just written is never pruned');
    }
    const left = backupsOf(dir, 'AGENTS.md').filter((n) => fs.statSync(path.join(dir, n)).isFile() && /\d{3}Z(-\d+)?$/.test(n));
    assert.equal(left.length, importer.BACKUPS_KEPT);
    assert.deepEqual(left.map((n) => path.join(dir, n)).sort(), made.slice(-3).sort(), 'the three newest are the ones kept');
    // The newest copy holds the text from just before the last import.
    assert.match(fs.readFileSync(made[made.length - 1], 'utf8'), /v5/);
    for (const k of keepers) assert.ok(fs.existsSync(path.join(dir, k)), `${k} is not touched`);
    assert.ok(fs.statSync(path.join(dir, 'AGENTS.md.bak-2000-01-01T00-00-00-000Z')).isDirectory());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('6b. pruneBackups orders by the stamp in the name (and -n suffix), not by file times', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-imp-'));
  try {
    const file = path.join(dir, 'r.md');
    fs.writeFileSync(file, 'x');
    const names = [
      'r.md.bak-2026-12-01T10-00-00-000Z',
      'r.md.bak-2026-12-02T10-00-00-000Z',
      'r.md.bak-2026-12-02T10-00-00-000Z-2',
      'r.md.bak-2026-12-03T10-00-00-000Z',
      'r.md.bak-2026-11-01T10-00-00-000Z', // oldest stamp but written last
    ];
    for (const n of names) fs.writeFileSync(path.join(dir, n), n);
    const justWritten = path.join(dir, names[0]);
    const removed = importer.pruneBackups(file, 'bak', 3, justWritten).map((p) => path.basename(p)).sort();
    assert.deepEqual(removed, ['r.md.bak-2026-11-01T10-00-00-000Z']);
    assert.ok(fs.existsSync(justWritten), 'the copy named as just written stays even though it is old');
    assert.deepEqual(backupsOf(dir, 'r.md'), names.slice(0, 4).sort());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('6c. imported rule copies (imported-rules/) are pruned the same way', () => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-imp-target-'));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-imp-proj-'));
  try {
    const item = (n) => ({ id: 'cursor-rules', source: 'cursor', kind: 'rules', scope: 'project', payload: { filename: 'team.mdc', name: 'Cursor rules', content: `rule v${n}` } });
    for (let i = 0; i < 6; i++) importer.importExternalConfigs({ items: [item(i)], targetDir: target, cwd: project });
    const rulesDir = path.join(target, 'imported-rules');
    const copies = fs.readdirSync(rulesDir).filter((n) => /\.bak-/.test(n));
    assert.equal(copies.length, importer.BACKUPS_KEPT, 'imported-rules/ keeps the newest 3 copies');
    const agentsCopies = fs.readdirSync(project).filter((n) => /^AGENTS\.md\.bak-/.test(n));
    assert.equal(agentsCopies.length, importer.BACKUPS_KEPT, "the project's AGENTS.md keeps the newest 3 copies");
  } finally { fs.rmSync(target, { recursive: true, force: true }); fs.rmSync(project, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 7. Linear: kept worktree
const git = (args, cwd) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
const AKRON = '11111111-1111-4111-8111-111111111111';
const team = { id: '22222222-2222-4222-8222-222222222222', key: 'ENG', name: 'Engineering' };
const mkIssue = (n) => ({ id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, identifier: `ENG-${n}`, title: `Issue ${n}`, description: `Fix thing ${n}`, url: `https://linear.app/x/issue/ENG-${n}`, priority: 0, state: { id: 's1', name: 'Todo', type: 'unstarted' }, team, project: null, comments: { nodes: [] } });

function makeAgent({ dataDir, repoDir, gitOps, runner }) {
  const comments = [];
  const logs = [];
  const cfg = la.normalize({ enabled: true, apiKey: 'lin_api_' + 'x'.repeat(30), akronUserId: AKRON, akronUserName: 'Akron', repos: [{ teamKey: 'ENG', cwd: repoDir }] });
  const agent = la.createLinearAgent({
    dataDir,
    getConfig: () => cfg,
    clientFor: () => ({ createComment: async (_id, body) => { comments.push(body); }, assignedIssues: async () => [] }),
    getRunner: () => runner,
    gitOps,
    log: (...a) => logs.push(a.join(' ')),
    progressEveryMs: 0,
  });
  return { agent, comments, logs };
}

test('7a. cleanup that keeps the worktree is recorded on the run and said on the issue (no local path in Linear)', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-lin-'));
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-lin-repo-'));
  try {
    const wsDir = path.join(dataDir, 'linear-worktrees', 'eng-1');
    const gitOps = {
      async prepare(cwd, { branch, dir }) { return { cwd: dir, isGit: true, worktree: true, root: cwd, branch, baseSha: 'base' }; },
      async finish() { return { commits: 0 }; },
      async openPr() { return { ok: false, error: 'not called' }; },
      async cleanup() { return { kept: true, reason: 'uncommitted changes' }; },
    };
    const { agent, comments } = makeAgent({ dataDir, repoDir, gitOps, runner: async () => ({ output: 'Looked around.' }) });
    agent.startForIssue(mkIssue(1));
    await agent.idle();
    const run = agent.status().runs[0];
    assert.equal(run.status, 'needs-attention', 'not silently "done"');
    assert.equal(run.worktreeKept, wsDir);
    assert.equal(run.note, `worktree kept: it has uncommitted changes at ${wsDir}`);
    const last = comments[comments.length - 1];
    assert.match(last, /was kept on the Akron computer/);
    assert.ok(!last.includes(dataDir), 'no local path is posted to Linear');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(repoDir, { recursive: true, force: true }); }
});

test('7b. a clean cleanup still records done with no note', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-lin-'));
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-lin-repo-'));
  try {
    const gitOps = {
      async prepare(cwd, { branch, dir }) { return { cwd: dir, isGit: true, worktree: true, root: cwd, branch, baseSha: 'base' }; },
      async finish() { return { commits: 0 }; },
      async openPr() { return { ok: true }; },
      async cleanup() { return undefined; },
    };
    const { agent } = makeAgent({ dataDir, repoDir, gitOps, runner: async () => ({ output: 'ok' }) });
    agent.startForIssue(mkIssue(2));
    await agent.idle();
    const run = agent.status().runs[0];
    assert.equal(run.status, 'done');
    assert.equal(run.note, '');
    assert.equal(run.worktreeKept, '');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(repoDir, { recursive: true, force: true }); }
});

test('7c. the next run for the issue does not build on a kept dirty worktree; its changes are untouched', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-lin-real-'));
  const root = path.join(base, 'repo');
  fs.mkdirSync(root);
  git(['init', '-q'], root);
  fs.writeFileSync(path.join(root, 'a.txt'), '1\n');
  git(['add', '-A'], root); git(['commit', '-qm', 'init'], root);
  try {
    const ops = la.defaultGitOps();
    const dir = path.join(base, 'wt', 'eng-3');
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    git(['worktree', 'add', '-q', '-b', 'akron/eng-3', dir], root);

    // Clean leftover worktree: reused as before.
    const clean = await ops.prepare(root, { branch: 'akron/eng-3', dir });
    assert.equal(clean.cwd, dir);
    assert.equal(clean.leftovers, undefined);

    // Dirty leftover worktree: flagged, not reused silently.
    fs.writeFileSync(path.join(dir, 'stale.txt'), 'from the earlier run\n');
    fs.appendFileSync(path.join(dir, 'a.txt'), 'edit\n');
    const dirty = await ops.prepare(root, { branch: 'akron/eng-3', dir });
    assert.equal(dirty.leftovers, '2 uncommitted changes');

    // Through the agent: the run does not start, says why, records the path, touches nothing.
    const dataDir = path.join(base, 'data');
    let ran = 0;
    const gitOps = { ...ops, prepare: (cwd, o) => ops.prepare(cwd, { ...o, dir }) };
    const { agent, comments, logs } = makeAgent({ dataDir, repoDir: root, gitOps, runner: async () => { ran++; return { output: 'x' }; } });
    agent.startForIssue(mkIssue(3));
    await agent.idle();
    assert.equal(ran, 0, 'the agent did not run on the stale leftovers');
    const run = agent.status().runs[0];
    assert.equal(run.status, 'needs-attention');
    assert.equal(run.worktreeKept, dir);
    assert.match(run.note, /^worktree kept: it has uncommitted changes at /);
    assert.match(comments[comments.length - 1], /never committed \(2 uncommitted changes\)/);
    assert.ok(!comments.some((c) => c.includes(base)), 'no local path is posted to Linear');
    assert.ok(logs.some((l) => l.includes(dir)), 'the path is in the local log');
    assert.equal(fs.readFileSync(path.join(dir, 'stale.txt'), 'utf8'), 'from the earlier run\n');
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), '1\nedit\n');
    assert.equal(git(['status', '--porcelain'], dir).trim().split('\n').length, 2, 'nothing was committed or stashed');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
