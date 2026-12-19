'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Rehunt 8: SFTP save safety (rename failures, symlinks, BOM) and server-task results under clock skew.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r8-'));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(envDir, 'environments.json');
process.env.SSH_AUTH_SOCK = path.join(envDir, 'fake-agent.sock');

const fake = { sftpImpl: null };
class FakeClient extends EventEmitter {
  connect() { setImmediate(() => this.emit('ready')); }
  end() {}
  sftp(cb) { setImmediate(() => cb(null, fake.sftpImpl)); }
  exec() {}
}
const ssh2Path = require.resolve('ssh2');
const realSsh2 = require('ssh2');
require.cache[ssh2Path].exports = { ...realSsh2, Client: FakeClient };
const environments = require('../electron/environments');

let n = 0;
function profile() { n++; return { id: 'r8p' + n, host: 'r8host' + n + '.test', username: 'dev', authMethod: 'agent' }; }
async function sshOp(files, op, payload, hooks = {}) {
  environments.closeSshPool();
  fake.sftpImpl = {
    on() {},
    realpath: (p, cb) => cb(null, hooks.links && hooks.links[p] ? hooks.links[p] : '/home/dev'),
    stat: (p, cb) => {
      const real = (hooks.links && hooks.links[p]) || p;
      const b = files[real];
      if (!b) return cb(new Error('nope'));
      cb(null, { size: b.length, mtime: 1, mode: 0o100644, isFile: () => true });
    },
    lstat: (p, cb) => {
      if (hooks.links && hooks.links[p]) return cb(null, { isSymbolicLink: () => true });
      cb(null, { isSymbolicLink: () => false });
    },
    readFile: (p, cb) => cb(null, files[p]),
    writeFile: (p, content, enc, cb) => { files[p] = Buffer.from(content); cb(null); },
    chmod: (p, m, cb) => cb(null),
    unlink: (p, cb) => { if (hooks.noUnlink && !p.includes('.akron-tmp-')) return cb(new Error('denied')); delete files[p]; cb(null); },
    rename: (a, b, cb) => {
      if (hooks.renameFails && hooks.renameFails(a, b)) return cb(new Error('rename refused'));
      files[b] = files[a]; delete files[a]; cb(null);
    },
  };
  const p = profile();
  environments.saveSshProfile({ id: p.id, name: p.id, host: p.host, username: p.username, authMethod: 'agent' });
  environments.setActive({ kind: 'ssh', id: p.id, cwd: '/srv' });
  try { return await environments.sshFsOpForTest(p, op, payload); } finally { environments.setActive({ kind: 'local' }); environments.closeSshPool(); }
}

test('unlink + rename fallback: both renames failing keeps the temp copy and names it', async () => {
  const files = { '/srv/a.txt': Buffer.from('old') };
  const r = await sshOp(files, 'writeFile', { path: '/srv/a.txt', content: 'new text' }, { renameFails: () => true });
  assert.equal(r.ok, false);
  const tmps = Object.keys(files).filter((k) => k.includes('.akron-tmp-'));
  assert.equal(tmps.length, 1, 'temp file survives');
  assert.equal(files[tmps[0]].toString(), 'new text');
  assert.ok(String(r.error).includes(tmps[0]), r.error);
});

test('rename failing while the target still exists removes the temp and keeps the original', async () => {
  const files = { '/srv/b.txt': Buffer.from('old') };
  const hooks = { renameFails: () => true };
  // the server refuses unlink too, so the target is never removed
  const r = await sshOp(files, 'writeFile', { path: '/srv/b.txt', content: 'x' }, { ...hooks, noUnlink: true });
  assert.equal(r.ok, false);
  assert.equal(files['/srv/b.txt'].toString(), 'old');
  assert.equal(Object.keys(files).filter((k) => k.includes('.akron-tmp-')).length, 0);
});

test('a symlink target is written through; the link itself is not replaced', async () => {
  const files = { '/data/real.txt': Buffer.from('old') };
  const renames = [];
  const r = await sshOp(files, 'writeFile', { path: '/srv/link.txt', content: 'through' }, {
    links: { '/srv/link.txt': '/data/real.txt' },
    renameFails: (a, b) => { renames.push(b); return false; },
  });
  assert.equal(r.ok, true);
  assert.equal(files['/data/real.txt'].toString(), 'through');
  assert.ok(renames.every((b) => b === '/data/real.txt'), renames.join(','));
  assert.equal(files['/srv/link.txt'], undefined, 'no regular file created at the link path');
});

test('UTF-8 BOM survives a read and a write', async () => {
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello')]);
  const files = { '/srv/c.txt': bytes };
  const rd = await sshOp(files, 'readFile', { path: '/srv/c.txt' });
  assert.equal(rd.content.charCodeAt(0), 0xfeff);
  assert.equal(rd.invalidUtf8, false);
  const wr = await sshOp(files, 'writeFile', { path: '/srv/c.txt', content: rd.content });
  assert.equal(wr.ok, true);
  assert.deepEqual([...files['/srv/c.txt']], [...bytes]);
});

// ---- cloud collect under clock skew -----------------------------------------
const { createCloudClient } = require('../electron/cloud-client');
const sdb = require('../electron/session-db');

function cloud({ tasks, wrapDb }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r8c-'));
  const dbPath = path.join(dir, 'chats.sqlite');
  const statePath = path.join(dir, 'cloud-server.json');
  fs.writeFileSync(statePath, JSON.stringify({ server: { profileId: 'p', url: 'http://127.0.0.1:1', name: 'S' }, keysSent: [], pushed: {}, tasks: {}, runsSince: 0, sync: {} }));
  const acks = [];
  const real = {
    upsertConversation: (c) => sdb.upsertConversation(c, { dbPath }),
    getConversation: async (id) => { const r = await sdb.getConversation(id, { dbPath }); return r && (r.conv || r); },
    isTrashed: async () => false,
  };
  const db = wrapDb ? wrapDb(real) : real;
  const env = {
    remoteFetch: async (_p, method, ep) => {
      if (method === 'GET' && ep.startsWith('/v1/tasks')) return { tasks };
      if (method === 'POST' && /\/ack$/.test(ep)) { acks.push(ep); return { ok: true }; }
      return { ok: true };
    },
  };
  const c = createCloudClient({ statePath, environments: env, sessionDb: db, secretstore: {}, scheduler: {}, broadcast() {} });
  return { c, db, dbPath, acks, statePath };
}

test('collect with a skewed (old) finishedAt still replaces the placeholder in the stored chat', async () => {
  const now = Date.now();
  const task = { id: 't1', status: 'succeeded', title: 'T', chatId: 'chat1', finishedAt: now - 3600 * 1000, result: { text: 'RESULT TEXT' } };
  // The chat read for the merge carries no newer updatedAt than the server's skewed finishedAt (a concurrent
  // save landed between the read and the write), while the stored row is newer: only a monotonic stamp wins.
  const { c, db, acks, statePath } = cloud({
    tasks: [task],
    wrapDb: (real) => ({ ...real, getConversation: async (id) => { const r = await real.getConversation(id); return r ? { ...r, updatedAt: now - 7200 * 1000 } : r; } }),
  });
  await db.upsertConversation({ id: 'chat1', title: 'T', updatedAt: now - 1000, messages: [
    { id: 't1_u', role: 'user', content: 'go', ts: now - 2000 },
    { id: 't1_a', role: 'assistant', content: 'placeholder text here', ts: now - 1000 },
  ] });
  const r = await c.collectResults();
  assert.equal(r.collected, 1);
  const stored = await db.getConversation('chat1');
  assert.ok(JSON.stringify(stored).includes('RESULT TEXT'), 'result stored');
  assert.equal(acks.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).tasks.t1.collected, true);
});

test('a kept (not stored) result is neither acked nor marked collected', async () => {
  const now = Date.now();
  const task = { id: 't2', status: 'succeeded', title: 'T', chatId: 'chat2', finishedAt: now, result: { text: 'R2' } };
  const { c, acks, statePath } = cloud({
    tasks: [task],
    wrapDb: (real) => ({ ...real, upsertConversation: async (conv) => (conv.id === 'chat2' ? { ok: true, id: 'chat2', kept: 'newer' } : real.upsertConversation(conv)) }),
  });
  const r = await c.collectResults();
  assert.equal(r.collected, 0);
  assert.equal(acks.length, 0);
  const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.ok(!st.tasks.t2 || st.tasks.t2.collected !== true);
});

test('useAppResilience treats kept upserts as unconfirmed', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useAppResilience.js'), 'utf8');
  assert.match(src, /r\.kept\) savedSigRef\.current\.delete/);
  assert.ok(!/else confirmedRef\.current\.add\(c\.id\);\s*\n\s*\}\)\.catch/.test(src) || /r\.kept/.test(src));
});
