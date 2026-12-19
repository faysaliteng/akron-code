'use strict';
require('./helpers/seal-home');
// Hunt round, 12 Dec 2026 (storage): concurrent first open, trashed chats resurrected by sync,
// long sync logs cut at 1000 events, JSON read errors turned into "use defaults and overwrite".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../electron/session-db');
const se = require('../electron/sync-engine');
const cc = require('../electron/cloud-crypto');

const tmpDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rehunt-')), 'chats.sqlite');

test('two concurrent first calls share one instance and lose no chat', async () => {
  const o = { dbPath: tmpDb() };
  await Promise.all([
    db.upsertConversation({ id: 'c1', title: 'one', messages: [] }, o),
    db.listConversations(o),
    db.upsertConversation({ id: 'c2', title: 'two', messages: [] }, o),
  ]);
  await db.upsertConversation({ id: 'c3', title: 'three', messages: [] }, o);
  db.checkpointSessionDb(o.dbPath);
  const ids = (await db.listConversations(o)).map((r) => r.id).sort();
  assert.deepEqual(ids, ['c1', 'c2', 'c3']);
  db.closeSessionDb(o.dbPath);
});

test('a trashed chat stays in trash after an upsert; an explicit restore brings it back', async () => {
  const o = { dbPath: tmpDb() };
  const conv = { id: 't1', title: 'trash me', updatedAt: 1000, messages: [{ id: 'm1', role: 'user', content: 'hello', ts: 1 }] };
  await db.upsertConversation(conv, o);
  await db.trashConversation('t1', conv, o);
  await db.upsertConversation({ ...conv, title: 'synced title', updatedAt: 2000 }, o); // what sync / a late autosave does
  assert.equal((await db.listConversations(o)).length, 0);
  assert.equal(await db.isTrashed('t1', o), true);
  const trash = await db.listTrash(o);
  assert.equal(trash.length, 1);
  assert.equal((await db.getConversation('t1', o)).title, 'synced title'); // saved copy still updated
  const r = await db.restoreConversation('t1', o);
  assert.equal(r.ok, true);
  assert.equal(await db.isTrashed('t1', o), false);
  assert.deepEqual((await db.listConversations(o)).map((x) => x.id), ['t1']);
  db.closeSessionDb(o.dbPath);
});

test('a trashed chat also stays trashed after a reopen that replays the log', async () => {
  const o = { dbPath: tmpDb() };
  const conv = { id: 't2', title: 'x', messages: [] };
  await db.upsertConversation(conv, o);
  await db.trashConversation('t2', conv, o);
  await db.upsertConversation({ ...conv, title: 'y' }, o);
  db.closeSessionDb(o.dbPath);
  assert.equal(await db.isTrashed('t2', o), true);
  db.closeSessionDb(o.dbPath);
});

test('a 2500-event log is pulled completely over several pages', async () => {
  const groupKey = crypto.randomBytes(32);
  const chatId = 'big';
  const logId = cc.opaqueId(groupKey, chatId);
  const all = [];
  for (let i = 1; i <= 2500; i++) {
    const ev = { eid: 'e' + i, chatId, type: 'message', ts: 1000 + i, device: 'other', message: { id: 'm' + i, role: 'user', content: 'msg ' + i, ts: 1000 + i } };
    all.push({ seq: i, ts: 1, device: 'other', eid: ev.eid, ct: se.encryptEvent(groupKey, logId, ev) });
  }
  const seen = [];
  const request = async (method, p) => {
    if (p.startsWith('/v1/sync/changes')) return { ok: true, logs: [{ logId, seq: 2500 }], now: 9999 };
    const after = Number(/after=(\d+)/.exec(p)[1]);
    seen.push(after);
    return { ok: true, events: all.filter((e) => e.seq > after).slice(0, 1000) }; // the server's page cap
  };
  let saved = null;
  const local = { batch: 500, listChanged: async () => [], get: async () => null, upsert: async (c) => { saved = c; } };
  const eng = se.createSyncEngine({ request, keys: { deviceId: 'me', groupKey }, state: {}, local, now: () => 5000 });
  await eng.pullRemote();
  assert.equal(saved.messages.length, 2500);
  assert.equal(eng.state.logs[logId].seq, 2500);
  assert.deepEqual(seen, [0, 1000, 2000]);
});

test('EBUSY on read: setSettings and addMemory throw and leave the real files alone', () => {
  const store = require('../electron/store');
  store.setSettings({ theme: 'light', marker: 'keep' });
  store.addMemory('remember this');
  const sFile = path.join(process.env.AUTOBOT_HOME, 'settings.json');
  const mFile = path.join(process.env.AUTOBOT_HOME, 'memory.json');
  const sBefore = fs.readFileSync(sFile, 'utf8');
  const mBefore = fs.readFileSync(mFile, 'utf8');
  const real = fs.readFileSync;
  fs.readFileSync = function (f, ...rest) {
    if (f === sFile || f === mFile) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
    return real.call(this, f, ...rest);
  };
  try {
    assert.throws(() => store.setSettings({ theme: 'dark' }), /Could not read settings\.json/);
    assert.throws(() => store.addMemory('another'), /Could not read memory\.json/);
    assert.deepEqual(store.getMemory(), { entries: [] }); // a plain reader falls back for this call only
  } finally { fs.readFileSync = real; }
  assert.equal(fs.readFileSync(sFile, 'utf8'), sBefore);
  assert.equal(fs.readFileSync(mFile, 'utf8'), mBefore);
  assert.equal(store.getSettings().marker, 'keep');
});

test('a missing file is a quiet fallback; corrupt JSON is copied to .corrupt-<time> once', () => {
  const store = require('../electron/store');
  const mFile = path.join(process.env.AUTOBOT_HOME, 'memory.json');
  fs.rmSync(mFile, { force: true });
  assert.deepEqual(store.getMemory(true), { entries: [] }); // ENOENT does not throw, even strict
  fs.writeFileSync(mFile, '{"entries": [ {"content": "half');
  assert.deepEqual(store.getMemory(), { entries: [] });
  store.getMemory();
  const copies = fs.readdirSync(process.env.AUTOBOT_HOME).filter((f) => f.startsWith('memory.json.corrupt-'));
  assert.equal(copies.length, 1);
  assert.equal(fs.readFileSync(path.join(process.env.AUTOBOT_HOME, copies[0]), 'utf8'), '{"entries": [ {"content": "half');
});
