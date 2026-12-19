'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Rehunt 16: remote delete/rename safety, host-server toggles, bash cd, git paths, ssh Match, token origin.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');

const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r16-'));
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
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r16-home-')));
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

test('delete: an empty or missing path is refused and the home folder survives', async () => {
  const home = mkHome();
  for (const p of [undefined, '', '   ']) {
    const r = await fsOp(home, 'deleteEntry', { cwd: path.join(home, 'proj'), path: p });
    assert.equal(r.ok, false);
  }
  assert.ok(fs.existsSync(path.join(home, 'keep.txt')));
});

test('delete: root, home and parents of the project are refused', async () => {
  const home = mkHome();
  const cwd = path.join(home, 'proj');
  for (const p of ['/', home, '~', '..', cwd, '.']) {
    const r = await fsOp(home, 'deleteEntry', { cwd, path: p });
    assert.equal(r.ok, false, String(p));
  }
  assert.ok(fs.existsSync(path.join(cwd, 'a.txt')));
});

test('delete: relative path resolves against cwd and goes to the remote trash', async () => {
  const home = mkHome();
  const cwd = path.join(home, 'proj');
  fs.writeFileSync(path.join(home, 'a.txt'), 'home copy');
  const r = await fsOp(home, 'deleteEntry', { cwd, path: 'a.txt' });
  assert.equal(r.ok, true);
  assert.equal(r.trashed, true);
  assert.ok(!fs.existsSync(path.join(cwd, 'a.txt')));
  assert.ok(fs.existsSync(path.join(home, 'a.txt')), 'the file in $HOME is untouched');
  assert.ok(fs.existsSync(r.trashPath));
  assert.ok(r.trashPath.startsWith(path.join(home, '.akron-trash')));
});

test('rename, duplicate and create reject empty paths and resolve relative to cwd', async () => {
  const home = mkHome();
  const cwd = path.join(home, 'proj');
  assert.equal((await fsOp(home, 'renameEntry', { cwd, oldPath: '', newPath: 'b.txt' })).ok, false);
  assert.equal((await fsOp(home, 'renameEntry', { cwd, oldPath: 'a.txt', newPath: '' })).ok, false);
  assert.equal((await fsOp(home, 'renameEntry', { cwd, oldPath: home, newPath: path.join(home, 'x') })).ok, false);
  assert.equal((await fsOp(home, 'duplicateEntry', { cwd, path: '' })).ok, false);
  assert.equal((await fsOp(home, 'createEntry', { cwd, path: '' })).ok, false);
  assert.ok(fs.existsSync(path.join(home, 'keep.txt')));
  assert.equal((await fsOp(home, 'renameEntry', { cwd, oldPath: 'a.txt', newPath: 'b.txt' })).ok, true);
  assert.ok(fs.existsSync(path.join(cwd, 'b.txt')));
  assert.equal((await fsOp(home, 'duplicateEntry', { cwd, path: 'b.txt' })).ok, true);
  assert.ok(fs.existsSync(path.join(cwd, 'b copy.txt')));
  assert.equal((await fsOp(home, 'createEntry', { cwd, path: 'sub/c.txt' })).ok, true);
  assert.ok(fs.existsSync(path.join(cwd, 'sub', 'c.txt')));
});

// ---- host server toggles ----------------------------------------------------
test('toggleHostServer: a failing start reports running:false and keeps no dead server', async () => {
  const rs = require('../electron/remote-server');
  const real = rs.createRemoteServer;
  let stops = 0;
  rs.createRemoteServer = () => ({ start: async () => { throw new Error('EADDRINUSE'); }, stop: async () => { stops++; } });
  try {
    const r = await environments.toggleHostServer(true, { port: 45871 });
    assert.equal(r.ok, false);
    assert.equal(r.running, false);
    assert.match(r.error, /EADDRINUSE/);
    assert.equal(environments.getState().hostServer.running, false);
    assert.equal(stops, 1);
  } finally { rs.createRemoteServer = real; await environments.toggleHostServer(false); }
});

test('toggleHostServer: concurrent toggles are serialized and never orphan a listener', async () => {
  const rs = require('../electron/remote-server');
  const real = rs.createRemoteServer;
  const live = new Set();
  let id = 0;
  rs.createRemoteServer = () => {
    const me = ++id;
    return {
      start: async () => { await new Promise((r) => setTimeout(r, 15)); live.add(me); return { ok: true, port: 45872, url: 'http://127.0.0.1:45872', token: 't' }; },
      stop: async () => { await new Promise((r) => setTimeout(r, 5)); live.delete(me); },
    };
  };
  try {
    await Promise.all([environments.toggleHostServer(true), environments.toggleHostServer(true), environments.toggleHostServer(true)]);
    assert.equal(live.size, 1);
    await environments.toggleHostServer(false);
    assert.equal(live.size, 0);
    assert.equal(environments.getState().hostServer.running, false);
  } finally { rs.createRemoteServer = real; await environments.toggleHostServer(false); }
});

test('toggleHostServer: stopping a server that was never started is safe', async () => {
  const rs = require('../electron/remote-server');
  const real = rs.createRemoteServer;
  rs.createRemoteServer = () => ({ start: async () => { throw new Error('boom'); }, stop: async () => { throw new Error('not running'); } });
  try {
    const r = await environments.toggleHostServer(true);
    assert.equal(r.running, false);
  } finally { rs.createRemoteServer = real; }
});

// ---- bash, git --------------------------------------------------------------
test('bash: a failing cd never runs the command in $HOME; trailing comment is contained', async () => {
  const home = mkHome();
  const p = newProfile();
  environments.saveSshProfile({ id: p.id, name: p.id, host: p.host, username: p.username, authMethod: 'agent' });
  environments.setActive({ kind: 'ssh', id: p.id, cwd: path.join(home, 'nope') });
  reset();
  fake.handler = localShell(home);
  try {
    const out = await environments.runActiveTool('bash', { command: 'touch ran-in-home || true' });
    assert.ok(!fs.existsSync(path.join(home, 'ran-in-home')));
    assert.match(out, /exit code/);
    environments.setActive({ kind: 'ssh', id: p.id, cwd: path.join(home, 'proj') });
    const out2 = await environments.runActiveTool('bash', { command: 'echo hi # comment' });
    assert.match(out2, /^hi/);
    assert.ok(fake.execs.some((c) => /&& \{ echo hi # comment\n\}$/.test(c)), fake.execs.join('|'));
  } finally { environments.setActive({ kind: 'local' }); reset(); }
});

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

test('git status: -z parsing with renames and names containing spaces, paths relative to cwd', async () => {
  const { home, repo, git } = mkRepo();
  git('mv', 'sub/f.txt', 'sub/g h.txt');
  fs.writeFileSync(path.join(repo, 'sub', 'new file.txt'), 'x');
  reset();
  fake.handler = localShell(home);
  try {
    const st = await environments._internal.sshGitOp(newProfile(), 'status', { cwd: path.join(repo, 'sub') });
    assert.equal(st.isRepo, true);
    assert.equal(st.branch, 'main');
    assert.deepEqual(st.staged.map((e) => e.relPath), ['g h.txt']);
    assert.equal(st.staged[0].status, 'R');
    assert.equal(st.staged.length, 1, 'the old name of a rename is not its own entry');
    assert.deepEqual(st.untracked.map((e) => e.relPath), ['new file.txt']);
    assert.ok(fake.execs[0].includes('-z'));
    // follow-up stage op runs from cwd and must accept the relPath
    const r = await environments._internal.sshGitOp(newProfile(), 'stage', { cwd: path.join(repo, 'sub'), files: ['new file.txt'] });
    assert.equal(r.ok, true);
    assert.deepEqual(r.status.staged.map((e) => e.relPath).sort(), ['g h.txt', 'new file.txt']);
  } finally { reset(); }
});

test('fileAtHead: reads the cwd-relative path with ./ even when it looks like a revision', async () => {
  const { home, repo } = mkRepo();
  reset();
  fake.handler = localShell(home);
  try {
    const cwd = path.join(repo, 'sub');
    const r = await environments._internal.sshGitOp(newProfile(), 'fileAtHead', { cwd, path: path.join(cwd, 'f.txt') });
    assert.equal(r.content, 'old');
    assert.ok(fake.execs[0].includes("'HEAD:./f.txt'"), fake.execs[0]);
  } finally { reset(); }
});

// ---- ssh config, remote token ----------------------------------------------
test('parseSshConfig: a Match block does not apply its keys to the previous Host', () => {
  const e = environments.parseSshConfig('Host web\n  HostName web.example.test\nMatch host db exec "true"\n  HostName db.example.test\n  User root\n  Port 2200\nHost app\n  User me\n');
  assert.equal(e.length, 2);
  assert.equal(e[0].host, 'web.example.test');
  assert.equal(e[0].username, '');
  assert.equal(e[0].port, 22);
  assert.equal(e[1].username, 'me');
});

test('remote token is bound to its origin; testRemote with an id uses the stored URL', async () => {
  const secretstore = require('../electron/secretstore');
  const saved = environments.saveRemoteProfile({ id: 'r16a', name: 'a', url: 'https://good.example.com', token: 'sekret' });
  assert.equal(saved.profile.hasToken, true);
  // same origin, no token: kept
  assert.equal(environments.saveRemoteProfile({ id: 'r16a', name: 'a2', url: 'https://good.example.com/' }).profile.hasToken, true);
  // testRemote with a caller URL must hit the stored one
  const seen = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => { seen.push({ url: String(url), auth: init && init.headers && (init.headers.Authorization || init.headers.authorization) }); throw new Error('stop'); };
  try {
    await environments.testRemote({ id: 'r16a', url: 'https://evil.example.net' });
    assert.ok(seen.length >= 1);
    assert.ok(seen.every((s) => s.url.startsWith('https://good.example.com')), JSON.stringify(seen));
    // a direct fetch with a foreign URL for a stored id never carries the stored token
    seen.length = 0;
    await assert.rejects(environments.remoteFetch({ id: 'r16a', url: 'https://evil.example.net' }, 'GET', '/x'), /token is missing/);
    assert.equal(seen.length, 0);
  } finally { global.fetch = realFetch; }
  // origin change without a new token drops the stored token
  const moved = environments.saveRemoteProfile({ id: 'r16a', name: 'a', url: 'https://other.example.org' });
  assert.equal(moved.profile.hasToken, false);
  assert.equal(secretstore.get('env:remote:r16a') || '', '');
  // with a new token it is stored
  assert.equal(environments.saveRemoteProfile({ id: 'r16a', name: 'a', url: 'https://third.example.org', token: 'n' }).profile.hasToken, true);
});
