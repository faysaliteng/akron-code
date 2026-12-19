'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 13 re-hunt of the CLI inbox: base-aware merge (no lost app edits, no duplicates), tombstones,
// transient failures, snapshot order, caps and the CLI's flags.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-inbox13-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'home');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });

const sdb = require('../electron/session-db');
const cli = require('../electron/cli');

const msgs = (n, tag = 'm') => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${tag}${i}`, ts: 1000 + i }));
let seq = 0;
function dirs() { const d = path.join(TMP, `d${++seq}`); fs.mkdirSync(d, { recursive: true }); return { dbPath: path.join(d, 'akron.db'), inbox: path.join(d, 'cli-inbox'), d }; }
const jsonFiles = (inbox) => fs.readdirSync(inbox).filter((f) => f.endsWith('.json'));
function capture(fn) {
  let err = ''; let out = '';
  const w = process.stderr.write; const o = process.stdout.write;
  process.stderr.write = (s) => { err += String(s); return true; };
  process.stdout.write = (s) => { out += String(s); return true; };
  return Promise.resolve().then(fn).then((r) => ({ r, err, out })).finally(() => { process.stderr.write = w; process.stdout.write = o; });
}

test('1: one broadcast per chat per pass, carrying only the new messages; a new chat carries its whole copy', async () => {
  const { dbPath } = dirs();
  await sdb.upsertConversation({ id: 'c1', title: 'T', cwd: '/p', updatedAt: 100, messages: msgs(3) }, { dbPath });
  const calls = [];
  sdb.setInboxListener((list) => calls.push(list));
  const base = sdb.inboxBaseFor({ id: 'c1', title: 'T', cwd: '/p', updatedAt: 100, messages: msgs(3) });
  const mk = (n) => ({ id: 'c1', title: 'T', cwd: '/p', updatedAt: 200 + n, messages: [...msgs(3), ...Array.from({ length: n }, (_, i) => ({ role: 'user', content: `new${i}`, ts: 5000 + i }))] });
  sdb.writeInboxChat(mk(1), { dbPath, base });
  sdb.writeInboxChat(mk(2), { dbPath, base });
  sdb.writeInboxChat({ id: 'fresh', title: 'F', cwd: '/p', updatedAt: 9, messages: msgs(2) }, { dbPath, base: { exists: false } });
  await sdb.importCliInbox({ dbPath });
  sdb.setInboxListener(null);
  assert.equal(calls.length, 1);
  const list = calls[0];
  assert.equal(list.filter((e) => e.id === 'c1').length, 1, 'coalesced per chat');
  const e = list.find((x) => x.id === 'c1');
  assert.deepEqual(e.appended.map((m) => m.content), ['new0', 'new1']);
  assert.equal(e.conv, undefined, 'an existing chat is not broadcast whole');
  assert.equal(list.find((x) => x.id === 'fresh').conv.messages.length, 2);
  assert.equal((await sdb.getConversation('c1', { dbPath })).messages.length, 5);
  sdb.closeSessionDb(dbPath);
  const hook = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useAutobotEventStream.js'), 'utf8');
  assert.match(hook, /evt\.source === 'cli-inbox'/);
  assert.match(hook, /inc\.appended/);
});

test('2: the app\'s newer title and pin survive a CLI file that only carries the old values', async () => {
  const { dbPath } = dirs();
  const orig = { id: 'm1', title: 'Old', cwd: '/p', pinned: false, updatedAt: 100, messages: msgs(2) };
  await sdb.upsertConversation(orig, { dbPath });
  const base = sdb.inboxBaseFor(orig);
  await sdb.upsertConversation({ ...orig, title: 'Renamed in app', pinned: true, updatedAt: 150 }, { dbPath });
  sdb.writeInboxChat({ ...orig, updatedAt: 999, model: 'x', messages: [...orig.messages, { role: 'user', content: 'q', ts: 7000 }] }, { dbPath, base });
  await sdb.importCliInbox({ dbPath });
  const c = await sdb.getConversation('m1', { dbPath });
  assert.equal(c.title, 'Renamed in app');
  assert.equal(c.pinned, true);
  assert.equal(c.model, 'x', 'a field the CLI really changed is applied');
  assert.equal(c.messages.length, 3);
  // a title the CLI changed on purpose is applied
  sdb.writeInboxChat({ ...orig, title: 'CLI title', updatedAt: 1000, messages: orig.messages }, { dbPath, base });
  await sdb.importCliInbox({ dbPath });
  assert.equal((await sdb.getConversation('m1', { dbPath })).title, 'CLI title');
  sdb.closeSessionDb(dbPath);
});

test('3: messages the app edited or deleted during a CLI run do not come back as duplicates', async () => {
  const { dbPath, inbox } = dirs();
  const orig = { id: 'e1', title: 'E', cwd: '/p', updatedAt: 100, messages: msgs(4) };
  await sdb.upsertConversation(orig, { dbPath });
  const base = sdb.inboxBaseFor(orig);
  // the app regenerated the last answer and deleted the first pair
  await sdb.upsertConversation({ ...orig, updatedAt: 120, messages: [orig.messages[2], { role: 'assistant', content: 'regenerated', ts: 1900 }] }, { dbPath, force: true });
  sdb.writeInboxChat({ ...orig, updatedAt: 130, messages: [...orig.messages, { role: 'user', content: 'cli q', ts: 6000 }, { role: 'assistant', content: 'cli a', ts: 6001 }] }, { dbPath, base });
  const file = JSON.parse(fs.readFileSync(path.join(inbox, jsonFiles(inbox)[0]), 'utf8'));
  assert.equal(file.messages.length, 2, 'the file holds only what the CLI added');
  assert.equal(file._inbox.base.count, 4);
  await sdb.importCliInbox({ dbPath });
  const c = await sdb.getConversation('e1', { dbPath });
  assert.deepEqual(c.messages.map((m) => m.content), ['m2', 'regenerated', 'cli q', 'cli a']);
  sdb.closeSessionDb(dbPath);
});

test('4: a chat deleted for good is not recreated; a CLI-created chat is; a base chat missing from the app is created from its file', async () => {
  const { dbPath, inbox } = dirs();
  await sdb.upsertConversation({ id: 'dead', title: 'D', cwd: '/p', updatedAt: 1, messages: msgs(2) }, { dbPath });
  const base = sdb.inboxBaseFor({ id: 'dead', messages: msgs(2), title: 'D' });
  await sdb.deleteConversation('dead', { dbPath });
  sdb.writeInboxChat({ id: 'dead', title: 'D', cwd: '/p', updatedAt: 9, messages: [...msgs(2), { role: 'user', content: 'late', ts: 9000 }] }, { dbPath, base });
  sdb.writeInboxChat({ id: 'dead', title: 'D', cwd: '/p', updatedAt: 9, messages: msgs(2) }, { dbPath, base: { exists: false } });
  sdb.writeInboxChat({ id: 'ghost', title: 'G', cwd: '/p', updatedAt: 9, messages: [...msgs(2), { role: 'user', content: 'x', ts: 9100 }] }, { dbPath, base });
  sdb.writeInboxChat({ id: 'made', title: 'M', cwd: '/p', updatedAt: 9, messages: msgs(1) }, { dbPath, base: { exists: false } });
  await sdb.importCliInbox({ dbPath });
  assert.equal(await sdb.conversationExists('dead', { dbPath }), false);
  // round 16: a lone slice (base.exists true) for a chat the app lacks is kept, not created as a partial chat
  assert.equal(await sdb.conversationExists('ghost', { dbPath }), false);
  assert.equal(await sdb.conversationExists('made', { dbPath }), true);
  assert.equal(jsonFiles(inbox).length, 1);
  // the tombstone survives a restart (checkpoint + reopen) and the purge of the trash also leaves one
  await sdb.upsertConversation({ id: 'tr', title: 't', cwd: '/p', updatedAt: 1, messages: msgs(1) }, { dbPath });
  await sdb.trashConversation('tr', null, { dbPath });
  await sdb.purgeTrash({ dbPath, all: true });
  sdb.closeSessionDb(dbPath);
  sdb.writeInboxChat({ id: 'tr', title: 't', cwd: '/p', updatedAt: 9, messages: msgs(1) }, { dbPath, base: { exists: false } });
  sdb.writeInboxChat({ id: 'dead', title: 'D', cwd: '/p', updatedAt: 9, messages: msgs(1) }, { dbPath, base: { exists: false } });
  await sdb.importCliInbox({ dbPath });
  assert.equal(await sdb.conversationExists('tr', { dbPath }), false);
  assert.equal(await sdb.conversationExists('dead', { dbPath }), false);
  sdb.closeSessionDb(dbPath);
});

test('5: a chat over the cap is refused with a clear error, the CLI prints it, and bad/ keeps only the newest 50', async () => {
  const { dbPath, inbox, d } = dirs();
  const huge = { id: 'big', title: 'B', cwd: '/p', updatedAt: 1, messages: [{ role: 'user', content: 'x'.repeat(sdb.INBOX_MAX_BYTES + 10), ts: 1 }] };
  const w = sdb.writeInboxChat(huge, { dbPath });
  assert.equal(w.ok, false);
  assert.match(w.error, /too large/);
  assert.equal(fs.existsSync(inbox) ? jsonFiles(inbox).length : 0, 0);
  const { r, err } = await capture(() => cli.runAgentCliTurn({ prompt: 'y'.repeat(sdb.INBOX_MAX_BYTES + 10), cwd: d, sessionDbPath: dbPath, json: true, permissionMode: 'ask', providerOverride: { model: 'm' }, runAgentImpl: async () => [{ role: 'assistant', content: 'done' }] }));
  assert.equal(r.exitCode, 0);
  assert.match(err, /not saved.*too large/);
  // bad/ is capped
  fs.mkdirSync(path.join(inbox, 'bad'), { recursive: true });
  for (let i = 0; i < 560; i++) fs.writeFileSync(path.join(inbox, 'bad', `old${i}.json.1`), '{}');
  fs.writeFileSync(path.join(inbox, 'junk-1700000000000-1-aa.json'), '{nope');
  await sdb.importCliInbox({ dbPath });
  assert.ok(fs.readdirSync(path.join(inbox, 'bad')).length <= 500); // round 16: cap 500 (and 30 days)
  sdb.closeSessionDb(dbPath);
});

test('6: a transient failure keeps the file for the next tick; closing clears the timer first and nulls the db', async () => {
  const { dbPath, inbox, d } = dirs();
  await sdb.initSessionDb({ dbPath });
  const inst = sdb._instanceFor(dbPath);
  assert.ok(inst.inboxTimer);
  sdb.writeInboxChat({ id: 'later', title: 'L', cwd: '/p', updatedAt: 5, messages: msgs(2) }, { dbPath, base: { exists: false } });
  const goodWal = inst.walPath;
  const blocker = path.join(d, 'blocker'); fs.writeFileSync(blocker, 'x');
  inst.walPath = path.join(blocker, 'x.wal'); // appending to the log fails (a full or broken disk)
  await sdb.importCliInbox({ dbPath });
  assert.equal(jsonFiles(inbox).length, 1, 'the valid file stays for a retry');
  assert.equal(fs.existsSync(path.join(inbox, 'bad')), false, 'and is not quarantined');
  inst.walPath = goodWal;
  await sdb.importCliInbox({ dbPath });
  assert.equal(jsonFiles(inbox).length, 0);
  assert.equal(await sdb.conversationExists('later', { dbPath }), true);
  sdb.closeSessionDb(dbPath);
  assert.equal(inst.inboxTimer, null);
  assert.equal(inst.db, null);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'session-db.js'), 'utf8');
  const fn = src.slice(src.indexOf('function closeSessionDb'));
  assert.ok(fn.indexOf('clearInterval(inst.inboxTimer)') < fn.indexOf('checkpointInstance(inst)'), 'timer cleared before the checkpoint that may throw');
});

test('7: the snapshot reads the inbox before the log and the database', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'session-db.js'), 'utf8');
  const fn = src.slice(src.indexOf('async function openReadOnlySnapshot'), src.indexOf('/** Automatic checkpoint'));
  // The log is read line by line since re-hunt 43 (forEachWalLine), still between the inbox and the database.
  assert.ok(fn.indexOf('readInbox(') < fn.indexOf('forEachWalLine(walPathFor'));
  assert.ok(fn.indexOf('forEachWalLine(walPathFor') < fn.indexOf('readFileSync(resolved)'));
  const { dbPath } = dirs();
  sdb.writeInboxChat({ id: 'snap', title: 'S', cwd: '/p', updatedAt: 5, messages: msgs(2) }, { dbPath, base: { exists: false } });
  const snap = await sdb.openReadOnlySnapshot(dbPath);
  assert.equal((await snap.getConversation('snap')).messages.length, 2);
  snap.close();
});

test('8: the oldest 200 files go first, names never collide, stale temp files go, bad -r values error', async () => {
  const { dbPath, inbox } = dirs();
  fs.mkdirSync(inbox, { recursive: true });
  // 210 files whose alphabetical order is the reverse of their age
  for (let i = 0; i < 210; i++) {
    const id = `z${String(1000 - i)}`;
    fs.writeFileSync(path.join(inbox, `${id}-${1700000000000 + i}-1-aabbccdd.json`), JSON.stringify({ id, title: id, cwd: '/p', updatedAt: i + 1, messages: msgs(1) }));
  }
  const a = sdb.writeInboxChat({ id: 'same', messages: [] }, { dbPath }).file;
  const b = sdb.writeInboxChat({ id: 'same', messages: [] }, { dbPath }).file;
  assert.notEqual(a, b);
  assert.match(path.basename(a), new RegExp(`-${process.pid}-[0-9a-f]+\\.json$`));
  fs.unlinkSync(a); fs.unlinkSync(b);
  const stale = path.join(inbox, '.old.json.1.tmp'); const fresh = path.join(inbox, '.new.json.2.tmp');
  fs.writeFileSync(stale, 'x'); fs.writeFileSync(fresh, 'x');
  const old = new Date(Date.now() - 2 * 3600 * 1000); fs.utimesSync(stale, old, old);
  await sdb.initSessionDb({ dbPath });
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(fresh), true);
  const left = jsonFiles(inbox);
  assert.equal(left.length, 10);
  assert.ok(left.every((f) => Number(/-(\d{13})-/.exec(f)[1]) >= 1700000000000 + 200), 'the newest ten are left');
  sdb.closeSessionDb(dbPath);
  for (const argv of [['-r', 'no_such_chat'], ['-r', ''], ['-r', '-c'], ['--resume', '../x']]) {
    const { r, err } = await capture(() => cli.main(argv));
    assert.equal(r, 1, argv.join(' '));
    assert.match(err, /session|needs/i);
  }
});
