'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Rehunt 7: a window start replaced full chat history with a localStorage stub or a stale copy.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../electron/session-db');

const mk = () => ({ dbPath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdb7-')), 'chats.sqlite') });
const msgs = (n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'm' + i }));
const stored = async (id, o) => (await db.listConversations(o)).find((c) => c.id === id);
const raw = async (id, o) => {
  const r = await db.getConversation(id, o);
  return r && (r.conv || r);
};

test('migrate twice: the second run is a no-op', async () => {
  const o = mk();
  const a = await db.migrateFromLocalStorage([{ id: 'a', title: 'A', updatedAt: 10, messages: msgs(4) }], o);
  assert.equal(a.migrated, 1);
  const b = await db.migrateFromLocalStorage([{ id: 'b', title: 'B', updatedAt: 10, messages: msgs(2) }], o);
  assert.equal(b.skipped, 'done');
  assert.equal(b.migrated, 0);
  assert.equal(await stored('b', o), undefined);
});

test('a slim stub never replaces a full row (migrate and upsert)', async () => {
  const o = mk();
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 10, messages: msgs(10) }, o);
  const r = await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 99, slim: true, messages: msgs(2) }, o);
  assert.equal(r.kept, 'newer');
  const m = await db.migrateFromLocalStorage([{ id: 'a', title: 'A', updatedAt: 99, slim: true, messages: msgs(2) }], o);
  assert.equal(m.migrated, 0);
  assert.equal((await raw('a', o)).messages.length, 10);
});

test('an older shorter copy does not replace a newer longer one; a newer one does', async () => {
  const o = mk();
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 100, messages: msgs(10) }, o);
  const r = await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 50, messages: msgs(3) }, o);
  assert.equal(r.kept, 'newer');
  assert.equal((await raw('a', o)).messages.length, 10);
  // older but longer is allowed (hunt 46: a window keeps the updatedAt it loaded; a sync can stamp the row later)
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 60, messages: msgs(12) }, o);
  assert.equal((await raw('a', o)).messages.length, 12);
  // force overrides
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 1, messages: msgs(1) }, { ...o, force: true });
  assert.equal((await raw('a', o)).messages.length, 1);
});

test('migrate replaces only with a strictly newer, not shorter copy', async () => {
  const o = mk();
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 100, messages: msgs(5) }, o);
  await db.upsertConversation({ id: 'c', title: 'C', updatedAt: 100, messages: msgs(5) }, o);
  await db.upsertConversation({ id: 'd', title: 'D', updatedAt: 100, messages: msgs(5) }, o);
  const m = await db.migrateFromLocalStorage([
    { id: 'a', title: 'A2', updatedAt: 100, messages: msgs(5) },   // equal: kept
    { id: 'c', title: 'C2', updatedAt: 200, messages: msgs(2) },   // newer but shorter: kept
    { id: 'd', title: 'D2', updatedAt: 200, messages: msgs(6) },   // newer and longer: applied
  ], o);
  assert.equal(m.migrated, 1);
  assert.equal((await stored('a', o)).title, 'A');
  assert.equal((await stored('c', o)).title, 'C');
  assert.equal((await stored('d', o)).title, 'D2');
});

test('same-version metadata change (rename, pin flag) still applies', async () => {
  const o = mk();
  await db.upsertConversation({ id: 'a', title: 'Old', updatedAt: 100, messages: msgs(4) }, o);
  const r = await db.upsertConversation({ id: 'a', title: 'New', pinned: true, updatedAt: 100, messages: msgs(4) }, o);
  assert.equal(r.kept, undefined);
  const c = await stored('a', o);
  assert.equal(c.title, 'New');
  assert.ok(c.pinned);
});

test('meta_changed_at survives a replacing upsert; trash and restore still work', async () => {
  const o = mk();
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 100, messages: msgs(4) }, o);
  const before = Date.now();
  await db.pinConversation('a', true, o);
  const changed = await db.listChangedSince(before - 1, o);
  assert.equal(changed.length, 1);
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 200, pinned: true, messages: msgs(5) }, o);
  assert.equal((await db.listChangedSince(before - 1, o)).length, 1, 'pin time kept');
  await db.trashConversation('a', null, o);
  assert.equal(await db.isTrashed('a', o), true);
  const rr = await db.restoreConversation('a', o);
  assert.equal(rr.ok, true);
  assert.equal(await db.isTrashed('a', o), false);
});

test('re-hunt 42: a forked chat with the same message ids does not take the original chat\'s rows', async () => {
  const o = mk();
  const ms = [{ id: 'm1', role: 'user', content: 'alpha one', ts: 1 }, { id: 'm2', role: 'assistant', content: 'beta two', ts: 2 }];
  await db.upsertConversation({ id: 'orig', title: 'O', updatedAt: 10, messages: ms }, o);
  await db.upsertConversation({ id: 'fork', title: 'F', updatedAt: 11, messages: ms }, o);
  const inst = db._instanceFor(o.dbPath);
  const rows = inst.db.exec('SELECT conv_id, COUNT(*) FROM messages GROUP BY conv_id ORDER BY conv_id')[0].values;
  assert.deepEqual(rows, [['fork', 2], ['orig', 2]]);
});
