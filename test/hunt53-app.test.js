'use strict';
require('./helpers/seal-home');
// Hunt 53: import backups kept for the whole run, LSP servers that never answer `initialize`, a
// terminal's real exit code when the tab closes right after it, and Linear's wording when a kept
// work folder could not be checked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const isWin = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, { timeout = 6000, every = 20 } = {}) {
  const t0 = Date.now();
  for (;;) {
    if (await fn()) return true;
    if (Date.now() - t0 > timeout) return false;
    await sleep(every);
  }
}

// ---------------------------------------------------------------- 1. importer: one run never prunes its own backups

test('1. five blocks updated in one import run: every backup path reported still exists; older runs\' extras are pruned', () => {
  const importer = require('../electron/importer');
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'h53-imp-'));
  try {
    const agentsMd = path.join(target, 'AGENTS.md');
    fs.writeFileSync(agentsMd, '# Mine\n\nKeep this line.\n');
    const files = (v) => [1, 2, 3, 4, 5].map((i) => ({ filename: `rule-${i}.md`, name: `rule ${i}`, content: `Rule ${i}, version ${v}.` }));
    const item = (v) => ({ id: 'cursor:rules', kind: 'rules', source: 'cursor', scope: 'global', payload: { files: files(v) } });
    const first = importer.importExternalConfigs({ items: [item(1)], targetDir: target, globalAgentsFile: agentsMd });
    assert.equal(first.backups.length, 0, 'appending blocks makes no copy');
    // Two copies from "older runs", older than anything this run can write.
    const old1 = `${agentsMd}.bak-2020-01-01T00-00-00-000Z`;
    const old2 = `${agentsMd}.bak-2020-01-02T00-00-00-000Z`;
    fs.writeFileSync(old1, 'old 1'); fs.writeFileSync(old2, 'old 2');
    const before = fs.readFileSync(agentsMd, 'utf8');

    const second = importer.importExternalConfigs({ items: [item(2)], targetDir: target, globalAgentsFile: agentsMd });
    const agentsBackups = second.backups.filter((b) => b.file === agentsMd).map((b) => b.backup);
    assert.equal(agentsBackups.length, 5, 'one copy of AGENTS.md per updated block');
    assert.equal(new Set(agentsBackups).size, 5, 'five distinct paths');
    for (const b of agentsBackups) assert.ok(fs.existsSync(b), `reported backup still exists: ${path.basename(b)}`);
    // The first copy of this run is the user's pre-import text (the bug deleted exactly this one).
    assert.equal(fs.readFileSync(agentsBackups[0], 'utf8'), before);
    assert.ok(second.summary[0].backups.every((b) => fs.existsSync(b.backup)), 'the per-item list is true too');
    // Older runs' copies beyond the kept count are gone; nothing of this run is.
    assert.ok(!fs.existsSync(old1) && !fs.existsSync(old2), 'the two older copies were pruned');
    const left = fs.readdirSync(target).filter((n) => n.startsWith('AGENTS.md.bak-'));
    assert.equal(left.length, 5);
    assert.match(fs.readFileSync(agentsMd, 'utf8'), /Rule 5, version 2\./);
    assert.match(fs.readFileSync(agentsMd, 'utf8'), /Keep this line\./);
  } finally { fs.rmSync(target, { recursive: true, force: true }); }
});

test('1b. pruneBackups protects a Set of paths, not only the copy just written', () => {
  const importer = require('../electron/importer');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h53-prune-'));
  try {
    const f = path.join(dir, 'X.md');
    fs.writeFileSync(f, 'x');
    const names = ['2021-01-01T00-00-00-000Z', '2021-01-02T00-00-00-000Z', '2021-01-03T00-00-00-000Z', '2021-01-04T00-00-00-000Z', '2021-01-05T00-00-00-000Z', '2021-01-06T00-00-00-000Z'].map((s) => `${f}.bak-${s}`);
    for (const n of names) fs.writeFileSync(n, 'b');
    const removed = importer.pruneBackups(f, 'bak', 3, new Set([names[0], names[1]]));
    assert.deepStrictEqual(removed.sort(), [names[2]].sort(), 'only the unprotected copy past the newest three goes');
    for (const n of [names[0], names[1], names[3], names[4], names[5]]) assert.ok(fs.existsSync(n), path.basename(n));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 2. LSP: a server that never answers initialize is stopped

// Logs one line per start, answers nothing, exits when stdin ends or on `exit`.
function silentServer(dir) {
  const starts = path.join(dir, 'starts.log');
  const script = path.join(dir, 'server.js');
  fs.writeFileSync(script, `
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(starts)}, process.pid + '\\n');
let buf = '';
process.stdin.on('data', (c) => { buf += c.toString(); if (/"method":"exit"/.test(buf)) process.exit(0); });
process.stdin.on('end', () => process.exit(0));
setInterval(() => {}, 1000);
`);
  return { script, count: () => (fs.existsSync(starts) ? fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean).length : 0) };
}

test('2. initialize times out while the server lives: the process is stopped, and the next start() spawns exactly one new server', { skip: isWin }, async () => {
  const { LspClient } = require('../electron/ide/lsp');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h53-lsp-'));
  const srv = silentServer(dir);
  const c = new LspClient('h53', process.execPath, [srv.script], dir, null, { initTimeoutMs: 300 });
  try {
    const first = c.start();
    first.catch(() => {});
    const proc1 = c.proc;
    assert.ok(proc1 && proc1.pid > 0);
    const closed1 = new Promise((r) => proc1.once('close', r));
    await assert.rejects(first, /timed out|timeout/i);
    assert.equal(c.initPromise, null, 'the failed start is not cached');
    assert.equal(c.proc, null, 'the hung server is detached');
    assert.ok(await Promise.race([closed1.then(() => true), sleep(5000).then(() => false)]), 'the hung server process was ended');
    assert.ok(proc1.exitCode != null || proc1.signalCode != null);

    const second = c.start();
    second.catch(() => {});
    assert.notEqual(second, first);
    assert.ok(await waitFor(() => srv.count() === 2), 'exactly one new server after the retry');
    await sleep(100);
    assert.equal(srv.count(), 2, 'no duplicate server');
    await assert.rejects(second);
  } finally { await c.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 3. terminal: kill() after the shell already exited keeps its exit code

test('3. a shell that exited with 1 by itself still reports 1 when the tab is killed before its close fires', { skip: isWin }, async () => {
  const { _internal } = require('../electron/ide/pty');
  // The "shell" starts a detached grandchild that keeps stdout open, then exits 1: `exit` fires at
  // once, `close` only when the grandchild lets go (the window where the bug lived).
  const script = "require('child_process').spawn('sleep', ['1.5'], { stdio: 'inherit', detached: true }).unref(); process.exit(1);";
  let exit = null;
  const rec = _internal.startPipeOrPythonSession('h53-pty-1', { forcePipe: true }, {
    cwd: os.tmpdir(), cols: 80, rows: 24, shellBin: process.execPath, shellArgs: ['-e', script], env: process.env,
    onData() {}, onExit(id, code) { exit = { id, code }; },
  });
  assert.equal(rec.backend, 'pipe');
  const gone = () => { try { process.kill(rec.pid, 0); return false; } catch (_) { return true; } };
  assert.ok(await waitFor(gone), 'the shell process exited');
  assert.equal(exit, null, 'close has not fired yet: the grandchild holds stdout');
  rec.kill();
  assert.ok(await waitFor(() => exit != null, { timeout: 8000 }), 'close fired');
  assert.equal(exit.code, 1, 'the real exit code, not 0');
});

test('3b. a live shell the app kills still reports 0', { skip: isWin }, async () => {
  const { _internal } = require('../electron/ide/pty');
  let exit = null;
  const rec = _internal.startPipeOrPythonSession('h53-pty-2', { forcePipe: true }, {
    cwd: os.tmpdir(), cols: 80, rows: 24, shellBin: process.execPath, shellArgs: ['-e', 'setInterval(() => {}, 1000)'], env: process.env,
    onData() {}, onExit(id, code) { exit = { id, code }; },
  });
  await sleep(50);
  rec.kill();
  assert.ok(await waitFor(() => exit != null), 'close fired');
  assert.equal(exit.code, 0);
});

// ---------------------------------------------------------------- 4. Linear: "could not check" is not "has changes"

const la = require('../electron/linear-agent');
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

test('4. cleanup kept the folder because git status failed: Linear and the note say it could not be checked', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h53-lin-'));
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h53-lin-repo-'));
  try {
    const wsDir = path.join(dataDir, 'linear-worktrees', 'eng-1');
    const gitOps = {
      async prepare(cwd, { branch, dir }) { return { cwd: dir, isGit: true, worktree: true, root: cwd, branch, baseSha: 'base' }; },
      async finish() { return { commits: 0 }; },
      async openPr() { return { ok: false, error: 'not called' }; },
      async cleanup() { return { kept: true, reason: 'git status failed' }; },
    };
    const { agent, comments } = makeAgent({ dataDir, repoDir, gitOps, runner: async () => ({ output: 'Looked around.' }) });
    agent.startForIssue(mkIssue(1));
    await agent.idle();
    const run = agent.status().runs[0];
    assert.equal(run.status, 'needs-attention');
    assert.equal(run.worktreeKept, wsDir);
    assert.equal(run.note, `worktree kept: Akron could not check it for uncommitted changes (git status failed) at ${wsDir}`);
    const last = comments[comments.length - 1];
    assert.match(last, /could not check it for uncommitted changes \(git status failed\)/);
    assert.doesNotMatch(last, /still has changes that are not committed/);
    assert.ok(!last.includes(dataDir), 'no local path is posted to Linear');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(repoDir, { recursive: true, force: true }); }
});

test('4b. cleanup that throws is "could not check" too; a real "uncommitted changes" still reads as changes', async () => {
  for (const [cleanup, re, not] of [
    [async () => { throw new Error('index.lock is held'); }, /could not check it for uncommitted changes \(git cleanup failed: index\.lock is held\)/, /still has changes/],
    [async () => ({ kept: true, reason: 'uncommitted changes' }), /still has changes that are not committed/, /could not check/],
  ]) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h53-lin-'));
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h53-lin-repo-'));
    try {
      const gitOps = {
        async prepare(cwd, { branch, dir }) { return { cwd: dir, isGit: true, worktree: true, root: cwd, branch, baseSha: 'base' }; },
        async finish() { return { commits: 0 }; },
        async openPr() { return { ok: false, error: 'not called' }; },
        cleanup,
      };
      const { agent, comments } = makeAgent({ dataDir, repoDir, gitOps, runner: async () => ({ output: 'ok' }) });
      agent.startForIssue(mkIssue(2));
      await agent.idle();
      const last = comments[comments.length - 1];
      assert.match(last, re);
      assert.doesNotMatch(last, not);
      assert.equal(agent.status().runs[0].status, 'needs-attention');
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(repoDir, { recursive: true, force: true }); }
  }
});

test('4c. an earlier run\'s folder whose git status failed: the run does not start and says it could not check, not "has changes"', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h53-lin-'));
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h53-lin-repo-'));
  try {
    let ran = 0;
    const gitOps = {
      async prepare(cwd, { branch, dir }) { return { cwd: dir, isGit: true, worktree: true, root: cwd, branch, baseSha: 'base', leftovers: 'git status failed: fatal: index file corrupt' }; },
      async finish() { ran++; return { commits: 0 }; },
      async openPr() { return { ok: false }; },
      async cleanup() { return undefined; },
    };
    const { agent, comments } = makeAgent({ dataDir, repoDir, gitOps, runner: async () => { ran++; return { output: 'x' }; } });
    agent.startForIssue(mkIssue(3));
    await agent.idle();
    assert.equal(ran, 0, 'nothing ran');
    const last = comments[comments.length - 1];
    assert.match(last, /could not check whether the work folder .* still has uncommitted changes \(git status failed: fatal: index file corrupt\)/);
    assert.doesNotMatch(last, /still has changes that were never committed/);
    const run = agent.status().runs[0];
    assert.equal(run.status, 'needs-attention');
    assert.match(run.note, /^worktree kept: Akron could not check it for uncommitted changes at /);
    assert.ok(!last.includes(dataDir));
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(repoDir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 7. stale text

test('7. CI no longer points at a publish script this repository does not have; the robot finds the website outside the repo', async () => {
  const ROOT = path.join(__dirname, '..');
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'build-desktop.yml'), 'utf8');
  assert.doesNotMatch(wf, /publish-from-runner/);
  assert.match(wf, /publishing happens from their machine, never here/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'scripts', 'perf', 'first-token.js'), 'utf8'), /akron-public-core-placeholder/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'electron', 'protected-core.js'), 'utf8'), /public-core-stubs/);
  const { pathToFileURL } = require('node:url');
  const sc = await import(pathToFileURL(path.join(ROOT, 'e2e', 'robot', 'scenarios.mjs')).href);
  const saved = { w: process.env.AKRON_WEBSITE, f: process.env.AKRON_E2E_ACCOUNT_FILE };
  try {
    delete process.env.AKRON_E2E_ACCOUNT_FILE;
    process.env.AKRON_WEBSITE = path.join(os.tmpdir(), 'h53-site');
    assert.equal(sc.testAccountFile(), path.join(os.tmpdir(), 'h53-site', 'website', 'app', 'dev', 'test-account.env'));
    delete process.env.AKRON_WEBSITE;
    assert.equal(sc.websiteRoot(), path.resolve(ROOT, '..', 'akron-website'));
  } finally {
    if (saved.w == null) delete process.env.AKRON_WEBSITE; else process.env.AKRON_WEBSITE = saved.w;
    if (saved.f == null) delete process.env.AKRON_E2E_ACCOUNT_FILE; else process.env.AKRON_E2E_ACCOUNT_FILE = saved.f;
  }
  const src = fs.readFileSync(path.join(ROOT, 'e2e', 'robot', 'scenarios.mjs'), 'utf8');
  assert.match(src, /if \(!fs\.existsSync\(credFile\)\) ctx\.skip\(`no test account file/, 'a missing account file is a skip, never a passing step');
});
