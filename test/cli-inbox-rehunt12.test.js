'use strict';
require('./helpers/seal-home');
// Single-writer chat database (13 Dec 2026): the app owns `akron.db` and its log; the `akron` CLI only
// reads a private copy and drops each saved chat into `<home>/cli-inbox/`, which the app imports.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-inbox12-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'home');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });

const sdb = require('../electron/session-db');
const { runAgentCliTurn } = require('../electron/cli');

function quiet(fn) {
  const w = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = () => true; process.stderr.write = () => true;
  return Promise.resolve().then(fn).finally(() => { process.stdout.write = w; process.stderr.write = e; });
}
const md5 = (f) => (fs.existsSync(f) ? crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex') : 'none');
const msgs = (n, tag = 'm') => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${tag}${i}`, ts: 1000 + i }));
let seq = 0;
function dirs() { const d = path.join(TMP, `d${++seq}`); fs.mkdirSync(d, { recursive: true }); return { dbPath: path.join(d, 'akron.db'), inbox: path.join(d, 'cli-inbox'), d }; }
const run = (o) => quiet(() => runAgentCliTurn({ json: true, permissionMode: 'ask', providerOverride: { model: 'm' }, runAgentImpl: async () => [{ role: 'assistant', content: 'done' }], ...o }));

test('a CLI save writes one private inbox file and leaves the database and log untouched', async () => {
  const { dbPath, inbox, d } = dirs();
  await sdb.upsertConversation({ id: 'seed', title: 's', cwd: '/p', updatedAt: 5, messages: msgs(1) }, { dbPath, checkpointNow: true });
  sdb.closeSessionDb(dbPath);
  const before = md5(dbPath);
  await run({ prompt: 'hello cli', cwd: d, sessionDbPath: dbPath, convId: 'cli_one' });
  assert.equal(md5(dbPath), before, 'database file unchanged');
  assert.equal(fs.existsSync(`${dbPath}.wal.jsonl`) && fs.statSync(`${dbPath}.wal.jsonl`).size > 0, false, 'no log frames');
  assert.equal(fs.existsSync(`${dbPath}.lock`), false);
  const files = fs.readdirSync(inbox).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 1);
  assert.match(files[0], /^cli_one-\d+-\d+-[0-9a-f]+\.json$/);
  assert.equal(fs.readdirSync(inbox).some((f) => f.endsWith('.tmp')), false, 'no temp leftovers');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(inbox).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(inbox, files[0])).mode & 0o777, 0o600);
  }
  // Round 14: each file carries only what came after the previous save, so read them all together.
  const all = files.map((f) => JSON.parse(fs.readFileSync(path.join(inbox, f), 'utf8')));
  assert.ok(all.every((c) => c.id === 'cli_one'));
  const contents = all.flatMap((c) => c.messages.map((m) => m.content));
  assert.ok(contents.includes('hello cli'));
  assert.ok(contents.includes('done'));
});

test('the app imports inbox chats on open: new chats are added, the file is deleted', async () => {
  const { dbPath, inbox } = dirs();
  sdb.writeInboxChat({ id: 'cli_new', title: 'N', cwd: '/p', updatedAt: 50, messages: msgs(2) }, { dbPath });
  assert.equal(fs.readdirSync(inbox).length, 1);
  await sdb.initSessionDb({ dbPath });
  assert.equal((await sdb.getConversation('cli_new', { dbPath })).messages.length, 2);
  assert.equal(fs.readdirSync(inbox).filter((f) => f.endsWith('.json')).length, 0);
  sdb.closeSessionDb(dbPath);
});

test('import merges into an existing chat by appending messages the database lacks', async () => {
  const { dbPath, inbox } = dirs();
  await sdb.upsertConversation({ id: 'c1', title: 'Mine', cwd: '/p', updatedAt: 100, messages: msgs(3) }, { dbPath });
  // the app got one more message meanwhile; the CLI resumed the 3-message copy and added two
  await sdb.upsertConversation({ id: 'c1', title: 'Mine', cwd: '/p', updatedAt: 120, messages: [...msgs(3), { role: 'user', content: 'from app', ts: 2000 }] }, { dbPath });
  sdb.writeInboxChat({ id: 'c1', title: 'Mine', cwd: '/p', updatedAt: 110, messages: [...msgs(3), { role: 'user', content: 'cli q', ts: 3000 }, { role: 'assistant', content: 'cli a', ts: 3001 }] }, { dbPath });
  assert.equal((await sdb.importCliInbox({ dbPath })).imported, 1);
  const c = await sdb.getConversation('c1', { dbPath });
  assert.deepEqual(c.messages.map((m) => m.content), ['m0', 'm1', 'm2', 'from app', 'cli q', 'cli a']);
  assert.equal(c.updatedAt, 120);
  assert.equal(fs.readdirSync(inbox).filter((f) => f.endsWith('.json')).length, 0);
  // importing the same copy again changes nothing
  sdb.writeInboxChat({ id: 'c1', title: 'Mine', cwd: '/p', updatedAt: 110, messages: [...msgs(3), { role: 'user', content: 'cli q', ts: 3000 }] }, { dbPath });
  await sdb.importCliInbox({ dbPath });
  assert.equal((await sdb.getConversation('c1', { dbPath })).messages.length, 6);
  sdb.closeSessionDb(dbPath);
});

test('a deleted chat cannot come back: the inbox file is gone after import, a trashed chat stays trashed', async () => {
  const { dbPath, inbox } = dirs();
  sdb.writeInboxChat({ id: 'gone', title: 'g', cwd: '/p', updatedAt: 10, messages: msgs(2) }, { dbPath });
  await sdb.importCliInbox({ dbPath });
  assert.equal(fs.readdirSync(inbox).filter((f) => f.endsWith('.json')).length, 0, 'nothing is left to replay');
  await sdb.deleteConversation('gone', { dbPath });
  await sdb.importCliInbox({ dbPath });
  assert.equal(await sdb.conversationExists('gone', { dbPath }), false);
  // a chat in "Recently deleted" stays trashed; round 14: its inbox copy waits (kept) until restore or purge
  await sdb.upsertConversation({ id: 'tr', title: 't', cwd: '/p', updatedAt: 10, messages: msgs(2) }, { dbPath });
  await sdb.trashConversation('tr', null, { dbPath });
  sdb.writeInboxChat({ id: 'tr', title: 't', cwd: '/p', updatedAt: 99, messages: msgs(4) }, { dbPath });
  await sdb.importCliInbox({ dbPath });
  assert.equal(await sdb.conversationExists('tr', { dbPath }), false);
  assert.equal(await sdb.isTrashed('tr', { dbPath }), true);
  assert.equal(fs.readdirSync(inbox).filter((f) => f.endsWith('.json')).length, 1, 'kept until the chat is restored or purged');
  sdb.closeSessionDb(dbPath);
});

test('malformed, huge and non-regular inbox files go to bad/ and never crash the app', async () => {
  const { dbPath, inbox } = dirs();
  fs.mkdirSync(inbox, { recursive: true });
  fs.writeFileSync(path.join(inbox, 'a-1.json'), '{not json');
  fs.writeFileSync(path.join(inbox, 'b-2.json'), JSON.stringify({ id: '../x', messages: [] }));
  fs.writeFileSync(path.join(inbox, 'c-3.json'), JSON.stringify({ id: 'c', messages: 'no' }));
  const big = path.join(inbox, 'huge-4.json');
  const fd = fs.openSync(big, 'w'); fs.ftruncateSync(fd, sdb.INBOX_MAX_BYTES + 1); fs.closeSync(fd);
  sdb.writeInboxChat({ id: 'ok', title: 'ok', cwd: '/p', updatedAt: 1, messages: msgs(1) }, { dbPath });
  await sdb.initSessionDb({ dbPath });
  assert.equal(await sdb.conversationExists('ok', { dbPath }), true);
  const left = fs.readdirSync(inbox).filter((f) => f.endsWith('.json'));
  assert.deepEqual(left, []);
  assert.equal(fs.readdirSync(path.join(inbox, 'bad')).length, 4);
  sdb.closeSessionDb(dbPath);
});

test('-c / --resume see the CLI\'s own not-yet-imported chats, and later turns append to them', async () => {
  const { dbPath, d } = dirs();
  const cwd = path.join(d, 'proj'); fs.mkdirSync(cwd);
  await sdb.upsertConversation({ id: 'db_old', title: 'old', cwd, updatedAt: 10, messages: msgs(2) }, { dbPath, checkpointNow: true });
  sdb.closeSessionDb(dbPath);
  let r = await run({ prompt: 'first', cwd, sessionDbPath: dbPath, continueLast: true });
  assert.equal(r.summary.convId, 'db_old');
  let seen = null;
  r = await run({ prompt: 'second', cwd, sessionDbPath: dbPath, continueLast: true, runAgentImpl: async ({ messages }) => { seen = messages.map((m) => m.content); return [{ role: 'assistant', content: 'r2' }]; } });
  assert.equal(r.summary.convId, 'db_old');
  assert.ok(seen.includes('first') && seen.includes('m0'), 'the first turn (still in the inbox) is part of the history');
  const r2 = await run({ prompt: 'by id', cwd, sessionDbPath: dbPath, resumeId: 'db_old' });
  assert.equal(r2.exitCode, 0);
  // the app finally imports: one chat with every message exactly once
  await sdb.importCliInbox({ dbPath });
  const c = await sdb.getConversation('db_old', { dbPath });
  const contents = c.messages.map((m) => m.content);
  for (const t of ['m0', 'first', 'second', 'by id', 'r2']) assert.equal(contents.filter((x) => x === t).length, 1, t);
  sdb.closeSessionDb(dbPath);
});

test('a read-only process (the CLI) never writes the database or its log, even through the normal API', () => {
  const { dbPath } = dirs();
  const script = `
    const sdb = require(${JSON.stringify(path.join(__dirname, '../electron/session-db'))});
    sdb.setReadOnlyProcess(true);
    (async () => {
      await sdb.upsertConversation({ id: 'x', title: 'x', cwd: '/p', updatedAt: 1, messages: [] }, { dbPath: ${JSON.stringify(dbPath)}, checkpointNow: true });
      sdb.flushAll(); sdb.closeSessionDb();
    })().then(() => process.exit(0));`;
  const r = spawnSync(process.execPath, ['-e', script], { env: { ...process.env } });
  assert.equal(r.status, 0, String(r.stderr));
  assert.equal(fs.existsSync(dbPath), false);
  assert.equal(fs.existsSync(`${dbPath}.wal.jsonl`), false);
});

test('round 12: an imported CLI chat is announced to the app windows', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(src, /sessionDb\.setInboxListener\(\(convs\) => broadcast\(\{ type: 'conversations-imported', source: 'cli-inbox', conversations: convs \}\)\)/);
  assert.equal(typeof require('../electron/session-db').setInboxListener, 'function');
});
