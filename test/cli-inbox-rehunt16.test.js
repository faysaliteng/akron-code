'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 16: the CLI sends what the app lacks (read from the app's own view), the app just appends what it
// does not have; retry counts survive restarts and quarantine needs 24 h.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-inbox16-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'home');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });

let sdb = require('../electron/session-db');

const msgs = (n, tag = 'm') => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${tag}${i}`, ts: 1000 + i }));
let seq = 0;
function dirs() { const d = path.join(TMP, `d${++seq}`); fs.mkdirSync(d, { recursive: true }); return { dbPath: path.join(d, 'akron.db'), inbox: path.join(d, 'cli-inbox') }; }
const jsonFiles = (inbox) => (fs.existsSync(inbox) ? fs.readdirSync(inbox).filter((f) => f.endsWith('.json')).sort() : []);
const badFiles = (inbox) => (fs.existsSync(path.join(inbox, 'bad')) ? fs.readdirSync(path.join(inbox, 'bad')) : []);
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };
const conv = (id, n) => ({ id, title: 'T', cwd: '/p', updatedAt: n, messages: msgs(n) });
const texts = async (id, dbPath) => (await sdb.getConversation(id, { dbPath })).messages.map((m) => m.content);

test('1: after the user deletes messages in the app, later CLI turns still import and nothing is quarantined', async () => {
  const { dbPath, inbox } = dirs();
  await sdb.saveInboxChat(conv('del', 6), { dbPath, base: { exists: false, count: 0 } });
  await sdb.importCliInbox({ dbPath });
  const cur = await sdb.getConversation('del', { dbPath });
  await sdb.upsertConversation({ ...cur, messages: cur.messages.filter((m) => m.content !== 'm2' && m.content !== 'm3'), updatedAt: 99 }, { dbPath, force: true });
  const base = sdb.inboxBaseFor(conv('del', 6));
  for (const n of [7, 8]) {
    await sdb.saveInboxChat(conv('del', n), { dbPath, base: n === 7 ? base : sdb.inboxBaseFor(conv('del', 7)) });
    await sdb.importCliInbox({ dbPath });
  }
  assert.deepEqual(await texts('del', dbPath), ['m0', 'm1', 'm4', 'm5', 'm6', 'm7'], 'deleted ones stay deleted, new ones arrive in order');
  assert.equal(jsonFiles(inbox).length, 0);
  assert.equal(badFiles(inbox).length, 0);
  sdb.closeSessionDb(dbPath);
});

test('2: a lost first file: the next CLI save recreates the whole chat in order, and the kept slice joins it', async () => {
  const { dbPath, inbox } = dirs();
  const a = (await sdb.saveInboxChat(conv('lf', 2), { dbPath, base: { exists: false, count: 0 } })).file;
  await sdb.saveInboxChat(conv('lf', 4), { dbPath, base: sdb.inboxBaseFor(conv('lf', 2)) }); // a slice: the snapshot saw file a
  fs.unlinkSync(a); // lost
  await quiet(() => sdb.importCliInbox({ dbPath }));
  assert.equal(await sdb.conversationExists('lf', { dbPath }), false, 'no partial chat from the lone slice');
  assert.equal(jsonFiles(inbox).length, 1);
  const w = await sdb.saveInboxChat(conv('lf', 6), { dbPath, base: sdb.inboxBaseFor(conv('lf', 4)) });
  const body = JSON.parse(fs.readFileSync(w.file, 'utf8'));
  assert.equal(body._inbox.base.exists, false);
  assert.equal(body.messages.length, 6);
  await quiet(() => sdb.importCliInbox({ dbPath }));
  await quiet(() => sdb.importCliInbox({ dbPath }));
  assert.deepEqual(await texts('lf', dbPath), msgs(6).map((m) => m.content));
  assert.equal(jsonFiles(inbox).length, 0, 'the slice deduped in and left');
  sdb.closeSessionDb(dbPath);
});

test('3: a file moved to bad/ and pruned: the next save re-sends the missing messages in order', async () => {
  const { dbPath, inbox } = dirs();
  await sdb.saveInboxChat(conv('pr', 2), { dbPath, base: { exists: false, count: 0 } });
  await sdb.importCliInbox({ dbPath });
  const f = (await sdb.saveInboxChat(conv('pr', 4), { dbPath, base: sdb.inboxBaseFor(conv('pr', 2)) })).file;
  fs.mkdirSync(path.join(inbox, 'bad'), { recursive: true });
  fs.renameSync(f, path.join(inbox, 'bad', `${path.basename(f)}.1`));
  for (const x of badFiles(inbox)) fs.unlinkSync(path.join(inbox, 'bad', x)); // pruned
  await sdb.saveInboxChat(conv('pr', 6), { dbPath, base: sdb.inboxBaseFor(conv('pr', 4)) });
  await sdb.importCliInbox({ dbPath });
  assert.deepEqual(await texts('pr', dbPath), msgs(6).map((m) => m.content));
  sdb.closeSessionDb(dbPath);
});

function keptSlice(dbPath, id) { // a file for a chat the app lacks
  return sdb.writeInboxChat(conv(id, 3), { dbPath, base: { exists: true, count: 1, lastKey: '', meta: {} } }).file;
}

test('4: retry counts survive a module reload', async () => {
  const { dbPath, inbox } = dirs();
  const file = keptSlice(dbPath, 'at');
  await quiet(() => sdb.importCliInbox({ dbPath }));
  const af = path.join(inbox, '.attempts');
  const first = JSON.parse(fs.readFileSync(af, 'utf8'))[path.basename(file)];
  assert.equal(first.n, 1);
  sdb.closeSessionDb(dbPath);
  delete require.cache[require.resolve('../electron/session-db')];
  sdb = require('../electron/session-db');
  for (let i = 0; i < 9; i++) await quiet(() => sdb.importCliInbox({ dbPath }));
  const now = JSON.parse(fs.readFileSync(af, 'utf8'))[path.basename(file)];
  assert.equal(now.n, 10, 'counted on from the saved value');
  assert.equal(now.first, first.first);
  sdb.closeSessionDb(dbPath);
});

test('5: a transient failure is not quarantined within 24 h, however often it is retried', async () => {
  const { dbPath, inbox } = dirs();
  const file = keptSlice(dbPath, 'tr');
  for (let i = 0; i < 40; i++) await quiet(() => sdb.importCliInbox({ dbPath }));
  assert.equal(jsonFiles(inbox).length, 1);
  assert.equal(badFiles(inbox).length, 0);
  // 25 hours after the first attempt, with enough attempts, it goes to bad/
  const af = path.join(inbox, '.attempts');
  fs.writeFileSync(af, JSON.stringify({ [path.basename(file)]: { n: 30, first: Date.now() - 25 * 3600 * 1000 } }));
  sdb.closeSessionDb(dbPath);
  delete require.cache[require.resolve('../electron/session-db')];
  sdb = require('../electron/session-db');
  await quiet(() => sdb.importCliInbox({ dbPath }));
  assert.equal(jsonFiles(inbox).length, 0);
  assert.equal(badFiles(inbox).length, 1);
  sdb.closeSessionDb(dbPath);
});
