'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Rehunt 17: trash never falls back to permanent delete, git option injection, ssh config Key=value.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');

const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r17-'));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(envDir, 'environments.json');
process.env.SSH_AUTH_SOCK = path.join(envDir, 'fake-agent.sock');

const fake = { execs: [], handler: null, home: null };
class FakeStream extends EventEmitter { constructor() { super(); this.stderr = new EventEmitter(); } signal() {} close() {} }
class FakeClient extends EventEmitter {
  connect() { setImmediate(() => this.emit('ready')); }
  end() {}
  exec(cmd, cb) {
    fake.execs.push(cmd);
    const stream = new FakeStream();
    setImmediate(() => { cb(null, stream); if (fake.handler) fake.handler(cmd, stream); });
  }
}
const realSsh2 = require('ssh2');
const ssh2Path = require.resolve('ssh2');
require.cache[ssh2Path].exports = { ...realSsh2, Client: FakeClient };
const environments = require('../electron/environments');

let n = 0;
const newProfile = () => ({ id: 'q' + (++n), host: 'q' + n + '.test', username: 'dev', authMethod: 'agent' });
function reset() { environments.closeSshPool(); fake.execs.length = 0; fake.handler = null; }
// Run the exec'd command for real in a local shell with HOME pointed at a temp folder.
function localShell(home) {
  return (cmd, stream) => {
    const r = cp.spawnSync('sh', ['-c', cmd], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    if (r.stdout) stream.emit('data', Buffer.from(r.stdout));
    if (r.stderr) stream.stderr.emit('data', Buffer.from(r.stderr));
    stream.emit('close', r.status == null ? 1 : r.status);
  };
}
function mkHome() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r17-home-')));
  fs.mkdirSync(path.join(home, 'proj'));
  fs.writeFileSync(path.join(home, 'proj', 'a.txt'), 'a');
  fs.writeFileSync(path.join(home, 'keep.txt'), 'k');
  return home;
}
async function fsOp(home, op, payload) {
  reset();
  fake.handler = localShell(home);
  try { return await environments.sshFsOpForTest(newProfile(), op, payload); } finally { reset(); }
}


test('delete: a failing move to the trash never falls back to a permanent delete', async () => {
  if (process.getuid && process.getuid() === 0) return;
  const home = mkHome();
  const cwd = path.join(home, 'proj');
  const trash = path.join(home, '.akron-trash');
  fs.mkdirSync(trash);
  fs.chmodSync(trash, 0o555);
  try {
    const r = await fsOp(home, 'deleteEntry', { cwd, path: 'a.txt' });
    assert.equal(r.ok, false);
    assert.match(r.error, /Could not move to the trash/);
    assert.ok(fs.existsSync(path.join(cwd, 'a.txt')), 'the file survives');
    assert.deepEqual(fs.readdirSync(trash), []);
  } finally { fs.chmodSync(trash, 0o755); }
});

test('delete: the trash folder and its contents need permanent:true, also via symlinked home and ..', async () => {
  const home = mkHome();
  const cwd = path.join(home, 'proj');
  const trash = path.join(home, '.akron-trash');
  fs.mkdirSync(trash);
  fs.writeFileSync(path.join(trash, 'old.txt'), 'x');
  const link = path.join(os.tmpdir(), 'akron-r17-link-' + process.pid);
  fs.symlinkSync(path.join(home, 'proj'), link);
  try {
    for (const p of [trash, path.join(trash, 'old.txt'), path.join(cwd, '..', '.akron-trash', 'old.txt'), path.join(link, '..', '.akron-trash', 'old.txt')]) {
      const r = await fsOp(home, 'deleteEntry', { cwd, path: p });
      assert.equal(r.ok, false, p);
    }
    assert.ok(fs.existsSync(path.join(trash, 'old.txt')));
    const r = await fsOp(home, 'deleteEntry', { cwd, path: path.join(cwd, '..', '.akron-trash', 'old.txt'), permanent: true });
    assert.equal(r.ok, true);
    assert.equal(r.trashed, false);
    assert.ok(!fs.existsSync(path.join(trash, 'old.txt')));
  } finally { fs.unlinkSync(link); }
});

test('delete: normal delete still moves into the trash', async () => {
  const home = mkHome();
  const r = await fsOp(home, 'deleteEntry', { cwd: path.join(home, 'proj'), path: 'a.txt' });
  assert.equal(r.ok, true);
  assert.equal(r.trashed, true);
  assert.equal(fs.readFileSync(r.trashPath, 'utf8'), 'a');
});

// ---- git option injection ---------------------------------------------------
function mkRepo() {
  const home = mkHome();
  const repo = path.join(home, 'proj');
  const git = (...a) => cp.execFileSync('git', a, { cwd: repo, env: { ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }, encoding: 'utf8' });
  git('init', '-q'); git('checkout', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, 'sub'));
  fs.writeFileSync(path.join(repo, 'sub', 'f.txt'), 'old');
  fs.writeFileSync(path.join(repo, 'top.txt'), 'top');
  git('add', '.'); git('commit', '-q', '-m', 'init');
  return { home, repo, git };
}

async function gitOp(home, op, payload) {
  reset();
  fake.handler = localShell(home);
  try { return await environments._internal.sshGitOp(newProfile(), op, payload); } finally { reset(); }
}

test('git checkout: branch names starting with - are rejected and nothing runs', async () => {
  const { home, repo, git } = mkRepo();
  fs.writeFileSync(path.join(repo, 'dirty.txt'), 'edit');
  git('add', 'dirty.txt');
  for (const b of ['-f', '--force', '-b', '', '  ', 'a\nb']) {
    reset(); fake.handler = localShell(home);
    const r = await environments._internal.sshGitOp(newProfile(), 'checkout', { cwd: repo, branch: b });
    assert.equal(r.ok, false, JSON.stringify(b));
    assert.equal(fake.execs.length, 0);
    reset();
  }
  assert.equal(git('status', '--porcelain').includes('dirty.txt'), true);
});

test('git checkout: invalid ref names fail, valid ones switch and create', async () => {
  const { home, repo, git } = mkRepo();
  let r = await gitOp(home, 'checkout', { cwd: repo, branch: 'bad..name', createNew: true });
  assert.equal(r.ok, false);
  r = await gitOp(home, 'checkout', { cwd: repo, branch: 'feat/x', createNew: true });
  assert.equal(r.ok, true);
  assert.equal(r.current, 'feat/x');
  r = await gitOp(home, 'checkout', { cwd: repo, branch: 'main' });
  assert.equal(r.ok, true);
  assert.equal(r.current, 'main');
  assert.ok(git('branch', '--show-current').trim() === 'main');
});

test('git checkout: a branch that is also a file name is checked out as a branch (-- ends options)', async () => {
  const { home, repo, git } = mkRepo();
  git('branch', 'sub');
  const r = await gitOp(home, 'checkout', { cwd: repo, branch: 'sub' });
  assert.equal(r.ok, true);
  assert.equal(r.current, 'sub');
});

test('git stage/unstage/discard/commit: dash-leading paths and messages are values, not options', async () => {
  const { home, repo, git } = mkRepo();
  fs.writeFileSync(path.join(repo, '-n'), 'dash');
  let r = await gitOp(home, 'stage', { cwd: repo, files: ['-n'] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.status.staged.map((e) => e.relPath), ['-n']);
  r = await gitOp(home, 'commit', { cwd: repo, message: '--amend' });
  assert.equal(r.ok, true);
  assert.equal(git('log', '-1', '--format=%s').trim(), '--amend');
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '2');
  fs.writeFileSync(path.join(repo, '-n'), 'changed');
  r = await gitOp(home, 'discard', { cwd: repo, files: ['-n'] });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(path.join(repo, '-n'), 'utf8'), 'dash');
});

// ---- ssh config -------------------------------------------------------------
test('parseSshConfig: Key=value, Key = value and quoted values', () => {
  const out = environments.parseSshConfig([
    'Host=eq',
    '  HostName=eq.example.test',
    '  User = bob',
    '  Port=2222',
    '  IdentityFile = "~/.ssh/my key"',
    'Host sp',
    '  HostName "sp.example.test"',
    '  Port 22',
  ].join('\n'));
  assert.equal(out.length, 2);
  assert.equal(out[0].name, 'eq');
  assert.equal(out[0].host, 'eq.example.test');
  assert.equal(out[0].username, 'bob');
  assert.equal(out[0].port, 2222);
  assert.equal(out[0].identityFile, '~/.ssh/my key');
  assert.equal(out[1].host, 'sp.example.test');
});
