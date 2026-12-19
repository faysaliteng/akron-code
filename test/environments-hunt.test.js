'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-env-hunt-'));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(envDir, 'environments.json');
process.env.SSH_AUTH_SOCK = path.join(envDir, 'fake-agent.sock'); // only needs to be non-empty

// ---- fake ssh2 -------------------------------------------------------------
const fake = { execs: [], handler: null, sftpImpl: null, conns: [] };

class FakeStream extends EventEmitter {
  constructor() { super(); this.stderr = new EventEmitter(); this.signals = []; this.closed = false; }
  signal(s) { this.signals.push(s); }
  close() { this.closed = true; }
}
class FakeClient extends EventEmitter {
  constructor() { super(); this.ended = false; fake.conns.push(this); }
  connect() { setImmediate(() => this.emit('ready')); }
  end() { this.ended = true; }
  exec(cmd, cb) {
    fake.execs.push(cmd);
    const stream = new FakeStream();
    setImmediate(() => { cb(null, stream); if (fake.handler) fake.handler(cmd, stream); });
  }
  sftp(cb) { setImmediate(() => cb(null, fake.sftpImpl)); }
}
const ssh2Path = require.resolve('ssh2');
const realSsh2 = require('ssh2');
require.cache[ssh2Path].exports = { ...realSsh2, Client: FakeClient };

const environments = require('../electron/environments');
const { execOnConn, touchPoolEntry, editBlockReason, remoteCd, sshPool } = environments._internal;

let n = 0;
const newProfile = () => ({ id: 'p' + (++n), host: 'host' + n + '.test', username: 'dev', authMethod: 'agent' });
function reset() { environments.closeSshPool(); fake.execs.length = 0; fake.handler = null; fake.sftpImpl = null; fake.conns.length = 0; }

function replyOk(stdout) {
  return (cmd, stream) => { stream.emit('data', Buffer.from(stdout)); stream.emit('close', 0); };
}

test('branches: the --format argument is quoted as one shell word', async () => {
  reset();
  fake.handler = replyOk('*|main\n |dev\n');
  const r = await environments._internal.sshGitOp(newProfile(), 'branches', { cwd: '/srv/app' });
  assert.equal(r.ok, true);
  assert.equal(r.current, 'main');
  assert.deepEqual(r.branches.map((b) => b.name), ['main', 'dev']);
  const cmd = fake.execs[0];
  assert.ok(cmd.includes("git branch '--format=%(HEAD)|%(refname:short)'"), cmd);
  assert.ok(!cmd.includes("%(HEAD)'|'"), cmd);
});

test('git ops cd with the tilde outside the quotes', async () => {
  reset();
  fake.handler = replyOk('');
  const p = newProfile();
  await environments._internal.sshGitOp(p, 'status', {});
  await environments._internal.sshGitOp(p, 'status', { cwd: '~/my proj' });
  await environments._internal.sshGitOp(p, 'commit', { cwd: '~/x', message: 'm' });
  assert.ok(fake.execs[0].startsWith('cd ~ && '), fake.execs[0]);
  assert.ok(fake.execs[1].startsWith("cd ~/'my proj' && "), fake.execs[1]);
  assert.ok(fake.execs[2].startsWith("cd ~/'x' && "), fake.execs[2]);
  for (const c of fake.execs) assert.ok(!c.includes("cd '~"), c);
  assert.equal(remoteCd('/a b'), "cd '/a b'");
});

test('exec: a null exit code is a failure, not success', async () => {
  const conn = new FakeClient();
  fake.handler = (cmd, stream) => { stream.emit('data', Buffer.from('partial')); stream.emit('close', null, 'KILL'); };
  const r = await execOnConn(conn, 'sleep 99', 1000);
  assert.equal(r.ok, false);
  assert.equal(r.stdout, 'partial');
  assert.match(r.stderr, /killed by signal KILL/);

  fake.handler = (cmd, stream) => stream.emit('close', undefined, undefined);
  const r2 = await execOnConn(conn, 'x', 1000);
  assert.equal(r2.ok, false);
  assert.match(r2.stderr, /connection was lost/);

  fake.handler = (cmd, stream) => stream.emit('close', 0);
  assert.equal((await execOnConn(conn, 'true', 1000)).ok, true);
  fake.handler = (cmd, stream) => stream.emit('close', 3);
  const r3 = await execOnConn(conn, 'false', 1000);
  assert.equal(r3.code, 3);
  assert.equal(r3.ok, false);
});

test('exec: a timeout sends KILL to the remote process before closing', async () => {
  const conn = new FakeClient();
  let st = null;
  fake.handler = (cmd, stream) => { st = stream; }; // never finishes
  const r = await execOnConn(conn, 'sleep 99', 30);
  assert.equal(r.timedOut, true);
  assert.equal(r.ok, false);
  assert.deepEqual(st.signals, ['KILL']);
  assert.equal(st.closed, true);
});

test('pool: idle timer does not close a connection with a command in flight', async () => {
  reset();
  const closed = [];
  const ent = { conn: { end: () => closed.push('end') }, timer: null, inflight: 1, _idleMs: 20 };
  touchPoolEntry(ent);
  await new Promise((r) => setTimeout(r, 90));
  assert.deepEqual(closed, [], 'still in use: must stay open');
  ent.inflight = 0;
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(closed, ['end'], 'idle: closed');
  clearTimeout(ent.timer);
});

test('pool: execSsh counts the command in flight and releases it', async () => {
  reset();
  const p = newProfile();
  let release;
  fake.handler = (cmd, stream) => { release = () => stream.emit('close', 0); };
  const pending = environments.execSsh(p, 'long', { timeoutMs: 5000 });
  await new Promise((r) => setTimeout(r, 30));
  const ent = [...sshPool.values()][0];
  assert.equal(ent.inflight, 1);
  release();
  const r = await pending;
  assert.equal(r.ok, true);
  assert.equal(ent.inflight, 0);
  reset();
});

// ---- edits through the SFTP read path --------------------------------------
function fakeSftp(files) {
  return {
    on() {},
    realpath: (p, cb) => cb(null, '/home/dev'),
    stat: (p, cb) => {
      const b = files[p];
      if (!b) return cb(new Error('nope'));
      cb(null, { size: b.length, mtime: 1, isFile: () => true });
    },
    readFile: (p, cb) => cb(null, files[p]),
    writeFile: (p, content, enc, cb) => { files[p] = Buffer.from(content); files.__writes = (files.__writes || 0) + 1; cb(null); },
    chmod: (p, m, cb) => cb(null),
    unlink: (p, cb) => { delete files[p]; cb(null); },
    rename: (a, b, cb) => { files[b] = files[a]; delete files[a]; cb(null); },
  };
}
async function activeTool(files, name, args) {
  reset();
  fake.sftpImpl = fakeSftp(files);
  const p = newProfile();
  // runActiveTool resolves the active profile; stub the lookup by saving a real profile.
  environments.saveSshProfile({ id: p.id, name: p.id, host: p.host, username: p.username, authMethod: 'agent' });
  environments.setActive({ kind: 'ssh', id: p.id, cwd: '/srv' });
  try { return await environments.runActiveTool(name, args); } finally { environments.setActive({ kind: 'local' }); reset(); }
}

test('sftp read flags non-UTF-8 bytes; edit_file refuses them and writes nothing', async () => {
  const files = { '/srv/a.txt': Buffer.from([0x68, 0x69, 0xff, 0xfe, 0x0a]) };
  const out = await activeTool(files, 'edit_file', { path: '/srv/a.txt', old_string: 'hi', new_string: 'yo' });
  assert.match(out, /not valid UTF-8/);
  assert.equal(files.__writes, undefined);
  assert.deepEqual([...files['/srv/a.txt']], [0x68, 0x69, 0xff, 0xfe, 0x0a]);
});

test('edit_file and multi_edit refuse binary and too-large files', async () => {
  const bin = { '/srv/b.bin': Buffer.from([1, 0, 2, 0]) };
  assert.match(await activeTool(bin, 'edit_file', { path: '/srv/b.bin', old_string: 'x', new_string: 'y' }), /binary/);
  assert.match(await activeTool(bin, 'multi_edit', { path: '/srv/b.bin', edits: [{ old_string: 'x', new_string: 'y' }] }), /binary/);
  assert.equal(bin.__writes, undefined);
  assert.match(editBlockReason({ ok: true, tooLarge: true }), /too large/);
  assert.equal(editBlockReason({ ok: true, content: 'ok' }), '');
});

test('empty old_string is rejected instead of replacing the whole file', async () => {
  const files = { '/srv/c.txt': Buffer.from('hello') };
  assert.match(await activeTool(files, 'edit_file', { path: '/srv/c.txt', old_string: '', new_string: 'X' }), /must not be empty/);
  assert.match(await activeTool(files, 'multi_edit', { path: '/srv/c.txt', edits: [{ old_string: '', new_string: 'X' }] }), /must not be empty/);
  assert.equal(files.__writes, undefined);
  assert.equal(files['/srv/c.txt'].toString(), 'hello');
});

test('a valid UTF-8 file still edits normally', async () => {
  const files = { '/srv/d.txt': Buffer.from('café one') };
  const out = await activeTool(files, 'edit_file', { path: '/srv/d.txt', old_string: 'one', new_string: 'two' });
  assert.match(out, /Edited/);
  assert.equal(files['/srv/d.txt'].toString(), 'café two');
});
