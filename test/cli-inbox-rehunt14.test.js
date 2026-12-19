'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 14 re-hunt of the CLI inbox: a CLI-created chat's later saves, tombstones that clear, turns written
// while a chat is in the trash, and a compaction between the two files of one turn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-inbox14-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'home');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });

const sdb = require('../electron/session-db');
const cli = require('../electron/cli');

const msgs = (n, tag = 'm') => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${tag}${i}`, ts: 1000 + i }));
let seq = 0;
function dirs() { const d = path.join(TMP, `d${++seq}`); fs.mkdirSync(d, { recursive: true }); return { dbPath: path.join(d, 'akron.db'), inbox: path.join(d, 'cli-inbox'), d }; }
const jsonFiles = (inbox) => (fs.existsSync(inbox) ? fs.readdirSync(inbox).filter((f) => f.endsWith('.json')) : []);
const badFiles = (inbox) => (fs.existsSync(path.join(inbox, 'bad')) ? fs.readdirSync(path.join(inbox, 'bad')) : []);
function quiet(fn) {
  const w = process.stderr.write; const o = process.stdout.write; const cw = console.warn;
  process.stderr.write = () => true; process.stdout.write = () => true; console.warn = () => {};
  return Promise.resolve().then(fn).finally(() => { process.stderr.write = w; process.stdout.write = o; console.warn = cw; });
}

test('1a: writes of one run after the first use a base derived from the last save', () => {
  const { dbPath, inbox } = dirs();
  const c = { id: 'n1', title: 'T', cwd: '/p', updatedAt: 1, messages: msgs(1) };
  assert.ok(sdb.writeInboxChat(c, { dbPath, base: { exists: false, count: 0 } }).ok);
  const base2 = sdb.inboxBaseFor(c);
  assert.equal(base2.exists, true);
  assert.equal(base2.count, 1);
  assert.ok(base2.meta.title);
  assert.equal(jsonFiles(inbox).length, 1);
});

test('1b: a CLI turn on a new chat keeps a title the app changed between its two files', async () => {
  const { dbPath, d } = dirs();
  let id = '';
  await quiet(async () => {
    const out = await cli.runAgentCliTurn({
      prompt: 'hello there', cwd: d, sessionDbPath: dbPath, json: true, permissionMode: 'ask', providerOverride: { model: 'm' },
      runAgentImpl: async () => {
        // the start-of-turn file is imported, then the user renames the chat in the app
        await sdb.importCliInbox({ dbPath });
        const files = jsonFiles(sdb.inboxDirFor(dbPath));
        assert.equal(files.length, 0);
        const all = await sdb.listConversations({ dbPath });
        id = all[0].id;
        const cur = await sdb.getConversation(id, { dbPath });
        await sdb.upsertConversation({ ...cur, title: 'Renamed in app', updatedAt: Date.now() + 5 }, { dbPath });
        return [{ role: 'assistant', content: 'done' }];
      },
    });
    assert.equal(out.exitCode, 0);
  });
  await sdb.importCliInbox({ dbPath });
  const got = await sdb.getConversation(id, { dbPath });
  assert.equal(got.title, 'Renamed in app');
  assert.deepEqual(got.messages.map((m) => m.role), ['user', 'assistant']);
  sdb.closeSessionDb(dbPath);
});

test('1c: base.exists false for an existing chat applies only metadata the app lacks', async () => {
  const { dbPath } = dirs();
  await sdb.upsertConversation({ id: 'e1', title: 'App title', cwd: '/p', updatedAt: 100, messages: msgs(1) }, { dbPath });
  sdb.writeInboxChat({ id: 'e1', title: 'CLI title', cwd: '/p', folder: 'F', model: 'x', updatedAt: 200, messages: [...msgs(1), { role: 'assistant', content: 'a', ts: 2000 }] }, { dbPath, base: { exists: false, count: 0 } });
  await sdb.importCliInbox({ dbPath });
  const got = await sdb.getConversation('e1', { dbPath });
  assert.equal(got.title, 'App title');
  assert.equal(got.folder, 'F', 'a field absent in the app is taken');
  assert.equal(got.messages.length, 2);
  sdb.closeSessionDb(dbPath);
});

test('2a: a re-created chat clears its tombstone, so a later CLI turn imports', async () => {
  const { dbPath, inbox } = dirs();
  await sdb.upsertConversation({ id: 't1', title: 'T', cwd: '/p', updatedAt: 1, messages: msgs(2) }, { dbPath });
  await sdb.deleteConversation('t1', { dbPath });
  await sdb.upsertConversation({ id: 't1', title: 'Back', cwd: '/p', updatedAt: 5, messages: msgs(2) }, { dbPath });
  const base = sdb.inboxBaseFor({ id: 't1', title: 'Back', cwd: '/p', messages: msgs(2) });
  sdb.writeInboxChat({ id: 't1', title: 'Back', cwd: '/p', updatedAt: 9, messages: [...msgs(2), { role: 'user', content: 'more', ts: 3000 }] }, { dbPath, base });
  await sdb.importCliInbox({ dbPath });
  assert.equal(jsonFiles(inbox).length, 0);
  assert.equal((await sdb.getConversation('t1', { dbPath })).messages.length, 3);
  sdb.closeSessionDb(dbPath);
});

test('2b: WAL replay of [delete X, upsert X] ends untombstoned', async () => {
  const { dbPath } = dirs();
  await sdb.upsertConversation({ id: 'w1', title: 'T', cwd: '/p', updatedAt: 1, messages: msgs(2) }, { dbPath });
  await sdb.deleteConversation('w1', { dbPath });
  await sdb.upsertConversation({ id: 'w1', title: 'T2', cwd: '/p', updatedAt: 5, messages: msgs(2) }, { dbPath });
  await sdb.flushAll();
  sdb.closeSessionDb(dbPath);
  // reopen: the log is replayed over the last checkpoint
  sdb.writeInboxChat({ id: 'w1', title: 'T2', cwd: '/p', updatedAt: 9, messages: [...msgs(2), { role: 'user', content: 'late', ts: 4000 }] }, { dbPath, base: { exists: true, count: 2, lastKey: '', meta: {} } });
  await sdb.importCliInbox({ dbPath });
  assert.equal((await sdb.getConversation('w1', { dbPath })).messages.length, 3);
  sdb.closeSessionDb(dbPath);
});

test('2c: a file refused because of a tombstone moves to bad/, not deleted silently', async () => {
  const { dbPath, inbox } = dirs();
  await sdb.upsertConversation({ id: 'g1', title: 'T', cwd: '/p', updatedAt: 1, messages: msgs(2) }, { dbPath });
  await sdb.deleteConversation('g1', { dbPath });
  sdb.writeInboxChat({ id: 'g1', title: 'T', cwd: '/p', updatedAt: 9, messages: msgs(3) }, { dbPath, base: { exists: false } });
  await quiet(() => sdb.importCliInbox({ dbPath }));
  assert.equal(jsonFiles(inbox).length, 0);
  assert.equal(badFiles(inbox).length, 1);
  assert.equal(await sdb.conversationExists('g1', { dbPath }), false);
  sdb.closeSessionDb(dbPath);
});

test('3: a turn written while the chat is trashed is kept, imported on restore, dropped on purge', async () => {
  const { dbPath, inbox } = dirs();
  const conv = { id: 'r1', title: 'T', cwd: '/p', updatedAt: 1, messages: msgs(2) };
  await sdb.upsertConversation(conv, { dbPath });
  await sdb.trashConversation('r1', null, { dbPath });
  const base = sdb.inboxBaseFor(conv);
  sdb.writeInboxChat({ ...conv, updatedAt: 9, messages: [...conv.messages, { role: 'user', content: 'while trashed', ts: 5000 }] }, { dbPath, base });
  await sdb.importCliInbox({ dbPath });
  assert.equal(jsonFiles(inbox).length, 1, 'kept');
  await sdb.importCliInbox({ dbPath });
  assert.equal(jsonFiles(inbox).length, 1, 'still kept');
  await sdb.restoreConversation('r1', { dbPath });
  await sdb.importCliInbox({ dbPath });
  assert.equal(jsonFiles(inbox).length, 0);
  assert.equal((await sdb.getConversation('r1', { dbPath })).messages.length, 3);

  // purge case
  await sdb.upsertConversation({ id: 'r2', title: 'T', cwd: '/p', updatedAt: 1, messages: msgs(2) }, { dbPath });
  await sdb.trashConversation('r2', null, { dbPath });
  sdb.writeInboxChat({ id: 'r2', title: 'T', cwd: '/p', updatedAt: 9, messages: [...msgs(2), { role: 'user', content: 'x', ts: 6000 }] }, { dbPath, base: { exists: true, count: 2, lastKey: '', meta: {} } });
  await sdb.importCliInbox({ dbPath });
  assert.equal(jsonFiles(inbox).length, 1);
  await sdb.purgeTrash({ dbPath, all: true });
  await quiet(() => sdb.importCliInbox({ dbPath }));
  assert.equal(jsonFiles(inbox).length, 0);
  assert.equal(await sdb.conversationExists('r2', { dbPath }), false);
  sdb.closeSessionDb(dbPath);
});

test('4: a compaction between the two files of one turn does not bring the user message back', async () => {
  const { dbPath, d } = dirs();
  let id = '';
  await quiet(async () => {
    await cli.runAgentCliTurn({
      prompt: 'compact me', cwd: d, sessionDbPath: dbPath, json: true, permissionMode: 'ask', providerOverride: { model: 'm' },
      runAgentImpl: async () => {
        await sdb.importCliInbox({ dbPath });
        id = (await sdb.listConversations({ dbPath }))[0].id;
        const cur = await sdb.getConversation(id, { dbPath });
        // in-app compaction replaces the history with a summary
        await sdb.upsertConversation({ ...cur, messages: [{ role: 'assistant', content: 'SUMMARY', ts: 1 }], updatedAt: Date.now() + 5 }, { dbPath, force: true });
        return [{ role: 'assistant', content: 'done' }];
      },
    });
  });
  await sdb.importCliInbox({ dbPath });
  const got = await sdb.getConversation(id, { dbPath });
  assert.deepEqual(got.messages.map((m) => m.content), ['SUMMARY', 'done']);
  sdb.closeSessionDb(dbPath);
});
