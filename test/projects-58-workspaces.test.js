'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 58 (a): "New workspace…" makes a git worktree from a new branch, an existing
// branch (local or remote), a GitHub issue or a pull request, picks a free dev-server
// port (saved, never given twice), copies the project's .env files and remembers the
// workspace on the project. Temp folders and a fake `gh` only; nothing in ~/.autobot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-p58ws-')));
process.env.AUTOBOT_HOME = path.join(base, 'home');
const ps = require('../electron/projects-store');
const pw = require('../electron/project-workspaces');
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, ...a) => String(execFileSync('git', a, { cwd, stdio: 'pipe', env: ENV })).trim();
const alwaysFree = async () => true;

// A fake GitHub CLI: installed and signed in, one issue and one pull request.
function fakeGh({ installed = true, signedIn = true } = {}) {
  const calls = [];
  const runner = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd !== 'gh') throw new Error('only gh is faked');
    if (!installed) return { ok: false, missing: true, stdout: '', stderr: 'not found' };
    if (args[0] === '--version') return { ok: true, stdout: 'gh version 2.60.0', stderr: '' };
    if (args[0] === 'auth') return signedIn ? { ok: true, stdout: '', stderr: '' } : { ok: false, stdout: '', stderr: 'not logged in' };
    if (args[0] === 'issue' && args[1] === 'view') return { ok: true, stdout: JSON.stringify({ number: Number(args[2]), title: 'Login button: does nothing on Safari!' }), stderr: '' };
    if (args[0] === 'issue' && args[1] === 'list') return { ok: true, stdout: JSON.stringify([{ number: 12, title: 'Login button: does nothing on Safari!' }]), stderr: '' };
    if (args[0] === 'pr' && args[1] === 'view') return { ok: true, stdout: JSON.stringify({ number: Number(args[2]), title: 'Faster search', headRefName: 'feature/search' }), stderr: '' };
    if (args[0] === 'pr' && args[1] === 'list') return { ok: true, stdout: JSON.stringify([{ number: 7, title: 'Faster search', headRefName: 'feature/search' }]), stderr: '' };
    return { ok: false, stdout: '', stderr: 'unexpected' };
  };
  return { runner, calls };
}

let repo;
let project;
test('setup: a repository with a remote, a remote-only branch, a PR head and ignored .env files', async () => {
  const origin = path.join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  repo = path.join(base, 'shop');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env\n.env.*\n!.env.example\n');
  fs.writeFileSync(path.join(repo, 'README.md'), '# shop\n');
  fs.writeFileSync(path.join(repo, '.env.example'), 'API=\n');
  fs.mkdirSync(path.join(repo, 'web'));
  fs.writeFileSync(path.join(repo, 'web', 'package.json'), '{}');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  // A branch that only exists on the remote, and a pull request head (refs/pull/7/head).
  git(repo, 'checkout', '-q', '-b', 'remote-only');
  fs.writeFileSync(path.join(repo, 'r.txt'), 'r');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'remote');
  git(repo, 'push', '-q', 'origin', 'remote-only');
  git(repo, 'checkout', '-q', '-b', 'feature/search', 'main');
  fs.writeFileSync(path.join(repo, 'search.txt'), 'fast');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'search');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/pull/7/head');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'branch', '-q', '-D', 'remote-only', 'feature/search');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'branch', '-q', 'existing');
  // The project's own .env files (ignored, so a fresh checkout does not have them).
  fs.writeFileSync(path.join(repo, '.env'), 'API=secret\nPORT=3000\n');
  fs.writeFileSync(path.join(repo, '.env.local'), 'DEBUG=1\n');
  fs.writeFileSync(path.join(repo, 'web', '.env'), 'WEB=1\n');
  const r = await ps.addFolder(repo);
  assert.ok(r.ok);
  project = r.project;
  ps.setSettings(project.id, { branchPrefix: 'sam', setupScript: 'echo "$PORT:$GREETING" > setup-ran.txt', env: { GREETING: 'hi' } });
});

test('port picking: the first free port in the range, skipping saved and busy ones', async () => {
  assert.strictEqual(await pw.pickPort({ start: 3100, end: 3105, taken: [], isFree: alwaysFree }), 3100);
  assert.strictEqual(await pw.pickPort({ start: 3100, end: 3105, taken: [3100, 3101], isFree: alwaysFree }), 3102);
  assert.strictEqual(await pw.pickPort({ start: 3100, end: 3105, taken: [3100], isFree: async (p) => p !== 3101 }), 3102, 'a port something listens on is skipped');
  assert.strictEqual(await pw.pickPort({ start: 3100, end: 3101, taken: [3100, 3101], isFree: alwaysFree }), 0, 'none free: 0');
  // The real check: a port this test holds open is not handed out.
  const net = require('net');
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const busy = srv.address().port;
  const got = await pw.pickPort({ start: busy, end: busy + 20 });
  srv.close();
  assert.notStrictEqual(got, busy);
  assert.ok(got > busy);
});

test('.env copy: the project .env files (root and package folders), never *.example, never over a file', () => {
  const to = path.join(base, 'copy-target');
  fs.mkdirSync(path.join(to, 'web'), { recursive: true });
  fs.writeFileSync(path.join(to, '.env.local'), 'MINE=1\n');
  const copied = pw.copyEnvFiles(repo, to).sort();
  assert.deepStrictEqual(copied, ['.env', path.join('web', '.env')].sort());
  assert.strictEqual(fs.readFileSync(path.join(to, '.env.local'), 'utf8'), 'MINE=1\n', 'an existing file is kept');
  assert.strictEqual(fs.existsSync(path.join(to, '.env.example')), false);
});

test('branch names: prefix, issue and PR names', () => {
  assert.strictEqual(pw.branchNameFor({ kind: 'new', name: 'fix login' }, 'sam'), 'sam/fix-login');
  assert.strictEqual(pw.branchNameFor({ kind: 'new', name: 'sam/x' }, 'sam'), 'sam/x');
  assert.strictEqual(pw.branchNameFor({ kind: 'issue', number: 12, title: 'Login button: does nothing on Safari!' }, ''), 'issue-12-login-button-does-nothing-on-safari');
  assert.strictEqual(pw.branchNameFor({ kind: 'pr', number: 7 }, 'sam'), 'sam/pr-7');
  assert.strictEqual(pw.branchNameFor({ kind: 'new', name: '  ' }, 'sam'), '');
});

test('new branch: a worktree with the prefix, .env copied, a saved port written to its .env, setup script run', async () => {
  const r = await pw.createWorkspace(project.id, { kind: 'new', name: 'fix login' }, { isFree: alwaysFree });
  assert.ok(r.ok, r.error);
  const ws = r.workspace;
  assert.strictEqual(ws.branch, 'sam/fix-login');
  assert.strictEqual(ws.path, path.join(base, 'shop-worktrees', 'sam-fix-login'));
  assert.strictEqual(git(ws.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'sam/fix-login');
  assert.ok(r.copied.includes('.env') && r.copied.includes('.env.local') && r.copied.includes(path.join('web', '.env')));
  assert.strictEqual(ws.port, 3100);
  assert.match(fs.readFileSync(path.join(ws.path, '.env'), 'utf8'), /^PORT=3100$/m);
  assert.match(fs.readFileSync(path.join(repo, '.env'), 'utf8'), /^PORT=3000$/m, "the project's own .env is untouched");
  assert.ok(r.setup && r.setup.ok, JSON.stringify(r.setup));
  assert.strictEqual(fs.readFileSync(path.join(ws.path, 'setup-ran.txt'), 'utf8').trim(), '3100:hi', 'setup script got PORT and the project env');
  // Saved on the project.
  const saved = ps.list().find((p) => p.id === project.id).workspaces;
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].port, 3100);
  // The same branch again is refused with a plain message; a second workspace gets the next port.
  const again = await pw.createWorkspace(project.id, { kind: 'new', name: 'fix login' }, { isFree: alwaysFree });
  assert.strictEqual(again.ok, false);
  assert.match(again.error, /already (exists|checked out)/);
  const two = await pw.createWorkspace(project.id, { kind: 'new', name: 'two', base: 'main' }, { isFree: alwaysFree });
  assert.ok(two.ok, two.error);
  assert.strictEqual(two.port, 3101, 'a saved port is never handed out twice');
});

test('existing branch: local and remote-only; a bad base and an unknown branch are refused', async () => {
  const local = await pw.createWorkspace(project.id, { kind: 'branch', branch: 'existing' }, { isFree: alwaysFree });
  assert.ok(local.ok, local.error);
  assert.strictEqual(git(local.workspace.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'existing');
  const remote = await pw.createWorkspace(project.id, { kind: 'branch', branch: 'origin/remote-only' }, { isFree: alwaysFree });
  assert.ok(remote.ok, remote.error);
  assert.strictEqual(remote.workspace.branch, 'remote-only');
  assert.ok(fs.existsSync(path.join(remote.workspace.path, 'r.txt')));
  assert.strictEqual(git(repo, 'rev-parse', '--abbrev-ref', 'remote-only@{upstream}'), 'origin/remote-only', 'tracks the remote branch');
  assert.match((await pw.createWorkspace(project.id, { kind: 'branch', branch: 'nope' })).error, /No branch named/);
  assert.match((await pw.createWorkspace(project.id, { kind: 'new', name: 'x', base: 'no-such-base' })).error, /Base "no-such-base" not found/);
  assert.match((await pw.createWorkspace('missing-id', { kind: 'new', name: 'x' })).error, /No such project/);
});

test('issue and pull request: through gh when signed in; refused (no token asked) without it', async () => {
  const { runner } = fakeGh();
  const src = await pw.sources(project.id, { runner });
  assert.ok(src.ok);
  assert.strictEqual(src.gh.signedIn, true);
  assert.deepStrictEqual(src.issues.map((i) => i.number), [12]);
  assert.deepStrictEqual(src.prs.map((i) => i.number), [7]);
  assert.ok(src.branches.some((b) => b.name === 'existing' && b.checkedOutAt), 'a checked-out branch is flagged');
  assert.strictEqual(src.prefix, 'sam');

  const issue = await pw.createWorkspace(project.id, { kind: 'issue', number: 12 }, { runner, isFree: alwaysFree });
  assert.ok(issue.ok, issue.error);
  assert.strictEqual(issue.workspace.branch, 'sam/issue-12-login-button-does-nothing-on-safari');
  assert.deepStrictEqual({ kind: issue.workspace.source.kind, number: issue.workspace.source.number }, { kind: 'issue', number: 12 });

  const pr = await pw.createWorkspace(project.id, { kind: 'pr', number: 7 }, { runner, isFree: alwaysFree });
  assert.ok(pr.ok, pr.error);
  assert.strictEqual(pr.workspace.branch, 'sam/pr-7');
  assert.strictEqual(fs.readFileSync(path.join(pr.workspace.path, 'search.txt'), 'utf8'), 'fast', "the PR's head is checked out");

  for (const gh of [fakeGh({ installed: false }), fakeGh({ signedIn: false })]) {
    const s = await pw.sources(project.id, { runner: gh.runner });
    assert.strictEqual(s.gh.signedIn, false);
    assert.deepStrictEqual([s.issues, s.prs], [[], []]);
    assert.match(s.gh.note, /branch still works/);
    assert.doesNotMatch(s.gh.note, /token/i);
    const r = await pw.createWorkspace(project.id, { kind: 'issue', number: 12 }, { runner: gh.runner });
    assert.strictEqual(r.ok, false);
    assert.ok(!gh.calls.some((c) => /issue view/.test(c)), 'no issue call without a signed-in gh');
  }
});

test('a folder that is not a git repository cannot have workspaces', async () => {
  const plain = path.join(base, 'plain');
  fs.mkdirSync(plain);
  const r = await ps.addFolder(plain);
  const w = await pw.createWorkspace(r.project.id, { kind: 'new', name: 'x' });
  assert.strictEqual(w.ok, false);
  assert.match(w.error, /not a git repository/);
});
