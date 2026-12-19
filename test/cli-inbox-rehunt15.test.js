'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 15 re-hunt of the CLI inbox: trashed chats starving others, lost slices, unreadable rows, same-ms order.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-inbox15-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'home');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });

const sdb = require('../electron/session-db');

const msgs = (n, tag = 'm') => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${tag}${i}`, ts: 1000 + i }));
let seq = 0;
function dirs() { const d = path.join(TMP, `d${++seq}`); fs.mkdirSync(d, { recursive: true }); return { dbPath: path.join(d, 'akron.db'), inbox: path.join(d, 'cli-inbox'), d }; }
const jsonFiles = (inbox) => (fs.existsSync(inbox) ? fs.readdirSync(inbox).filter((f) => f.endsWith('.json')) : []);
const badFiles = (inbox) => (fs.existsSync(path.join(inbox, 'bad')) ? fs.readdirSync(path.join(inbox, 'bad')) : []);
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

test('1: files kept for a trashed chat never starve other chats (import and snapshot)', async () => {
  const { dbPath, inbox } = dirs();
  await sdb.upsertConversation({ id: 'tr', title: 'T', cwd: '/p', updatedAt: 1, messages: msgs(2) }, { dbPath });
  await sdb.trashConversation('tr', null, { dbPath });
  fs.mkdirSync(inbox, { recursive: true });
  for (let i = 0; i < 260; i++) {
    fs.writeFileSync(path.join(inbox, `tr-${1700000000000 + i}-1-aabbccdd.json`), JSON.stringify({ id: 'tr', title: 'T', cwd: '/p', updatedAt: 2, messages: msgs(2) }));
  }
  for (let i = 0; i < 5; i++) {
    const id = `live${i}`;
    fs.writeFileSync(path.join(inbox, `${id}-${1700000100000 + i}-1-aabbccdd.json`), JSON.stringify({ id, title: id, cwd: '/p', updatedAt: 2, messages: msgs(1) }));
  }
  const snap = await sdb.openReadOnlySnapshot(dbPath);
  assert.equal(await snap.conversationExists('live4'), true, 'snapshot sees them');
  snap.close();
  await sdb.importCliInbox({ dbPath });
  for (let i = 0; i < 5; i++) assert.equal(await sdb.conversationExists(`live${i}`, { dbPath }), true);
  assert.equal(jsonFiles(inbox).length, 260, 'trashed chat files are kept');
  sdb.closeSessionDb(dbPath);
});

// Round 16 replaced the count/head gap check (2a-2c): a lone slice for a chat the app lacks is kept, and the
// CLI sends the whole chat with its next save (see cli-inbox-rehunt16.test.js).
test('2a: a lone exists:true slice for a chat the app lacks is kept, never created partial', async () => {
  const { dbPath, inbox } = dirs();
  const all = msgs(6);
  sdb.writeInboxChat({ id: 'g1', title: 'T', cwd: '/p', updatedAt: 5, messages: all }, { dbPath, base: sdb.inboxBaseFor({ id: 'g1', title: 'T', messages: all.slice(0, 4) }) });
  await quiet(() => sdb.importCliInbox({ dbPath }));
  assert.equal(jsonFiles(inbox).length, 1, 'kept');
  assert.equal(await sdb.conversationExists('g1', { dbPath }), false);
  // a compacted chat (different head, fewer messages) takes the new messages
  await sdb.upsertConversation({ id: 'g2', title: 'T', cwd: '/p', updatedAt: 1, messages: [{ role: 'assistant', content: 'SUMMARY', ts: 1 }] }, { dbPath });
  sdb.writeInboxChat({ id: 'g2', title: 'T', cwd: '/p', updatedAt: 5, messages: [...msgs(5), { role: 'user', content: 'new', ts: 9 }] }, { dbPath, base: sdb.inboxBaseFor({ id: 'g2', title: 'T', messages: msgs(5) }) });
  await sdb.importCliInbox({ dbPath });
  assert.deepEqual((await sdb.getConversation('g2', { dbPath })).messages.map((m) => m.content), ['SUMMARY', 'new']);
  sdb.closeSessionDb(dbPath);
});

test('2b: the next CLI save re-sends what a lost file carried (the app moved it to bad/)', async () => {
  const { dbPath, inbox } = dirs();
  const c = (n) => ({ id: 'rs', title: 'T', cwd: '/p', updatedAt: n, messages: msgs(n) });
  await sdb.saveInboxChat(c(2), { dbPath, base: { exists: false, count: 0 } });
  await sdb.importCliInbox({ dbPath }); // file 1 imported
  const f2 = (await sdb.saveInboxChat(c(4), { dbPath, base: sdb.inboxBaseFor(c(2)) })).file;
  fs.mkdirSync(path.join(inbox, 'bad'), { recursive: true });
  fs.renameSync(f2, path.join(inbox, 'bad', `${path.basename(f2)}.123`));
  await sdb.saveInboxChat(c(6), { dbPath, base: sdb.inboxBaseFor(c(4)) });
  const body = JSON.parse(fs.readFileSync(path.join(inbox, jsonFiles(inbox)[0]), 'utf8'));
  assert.equal(body._inbox.base.count, 2, 'based on what the app really has');
  assert.equal(body.messages.length, 4);
  await sdb.importCliInbox({ dbPath });
  assert.deepEqual((await sdb.getConversation('rs', { dbPath })).messages.map((m) => m.content), msgs(6).map((m) => m.content));
  sdb.closeSessionDb(dbPath);
});

test('2c: a purged chat (tombstone) stays gone even for a slice', async () => {
  const { dbPath } = dirs();
  sdb.writeInboxChat({ id: 'nf', title: 'T', cwd: '/p', updatedAt: 5, messages: msgs(3) }, { dbPath, base: { exists: false, count: 0 } });
  await sdb.importCliInbox({ dbPath });
  assert.equal(await sdb.conversationExists('nf', { dbPath }), true);
  await sdb.deleteConversation('nf', { dbPath });
  sdb.writeInboxChat({ id: 'nf', title: 'T', cwd: '/p', updatedAt: 6, messages: msgs(4) }, { dbPath, base: { exists: true, count: 3, lastKey: '', meta: {} } });
  await quiet(() => sdb.importCliInbox({ dbPath }));
  assert.equal(await sdb.conversationExists('nf', { dbPath }), false);
  sdb.closeSessionDb(dbPath);
});

test('3: an unreadable saved row keeps the file instead of deleting it', async () => {
  const { dbPath, inbox } = dirs();
  await sdb.upsertConversation({ id: 'cr', title: 'T', cwd: '/p', updatedAt: 1, messages: msgs(2) }, { dbPath });
  await sdb.checkpointSessionDb(dbPath);
  sdb.closeSessionDb(dbPath);
  // corrupt the saved row in the file itself
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const db = new SQL.Database(fs.readFileSync(dbPath));
  db.run("UPDATE conversations SET raw_json = '{not json' WHERE id = 'cr'");
  fs.writeFileSync(dbPath, Buffer.from(db.export()));
  db.close();
  try { fs.unlinkSync(`${dbPath}.wal.jsonl`); } catch (_) {}
  sdb.writeInboxChat({ id: 'cr', title: 'T', cwd: '/p', updatedAt: 5, messages: [...msgs(2), { role: 'user', content: 'x', ts: 9 }] }, { dbPath, base: sdb.inboxBaseFor({ id: 'cr', title: 'T', messages: msgs(2) }) });
  await quiet(() => sdb.importCliInbox({ dbPath }));
  await quiet(() => sdb.importCliInbox({ dbPath }));
  assert.equal(jsonFiles(inbox).length, 1, 'kept');
  assert.equal(badFiles(inbox).length, 0);
  sdb.closeSessionDb(dbPath);
});

test('4: files of one process keep write order even with equal timestamps', async () => {
  const { dbPath, inbox } = dirs();
  const realNow = Date.now;
  Date.now = () => 1800000000000; // every write in the same millisecond
  try {
    sdb.writeInboxChat({ id: 'ord', title: 'T', cwd: '/p', updatedAt: 1, messages: msgs(1) }, { dbPath, base: { exists: false, count: 0 } });
    for (let n = 2; n <= 12; n++) {
      sdb.writeInboxChat({ id: 'ord', title: 'T', cwd: '/p', updatedAt: n, messages: msgs(n) }, { dbPath, base: sdb.inboxBaseFor({ id: 'ord', title: 'T', messages: msgs(n - 1) }) });
    }
  } finally { Date.now = realNow; }
  const names = jsonFiles(inbox);
  assert.equal(names.length, 12);
  const read = sdb.readInboxChats('ord', dbPath);
  assert.deepEqual(read.map((f) => f.conv.messages.length), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(read.map((f) => f.conv.messages[0].content), Array(12).fill('m0').map((v, i) => (i === 0 ? 'm0' : `m${i}`)));
  await sdb.importCliInbox({ dbPath });
  assert.deepEqual((await sdb.getConversation('ord', { dbPath })).messages.map((m) => m.content), msgs(12).map((m) => m.content));
  assert.equal(jsonFiles(inbox).length, 0);
  sdb.closeSessionDb(dbPath);
});
