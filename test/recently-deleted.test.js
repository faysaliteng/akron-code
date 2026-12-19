'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 78b (3 Dec 02:20: all 300 chats went with one bulk delete, and a delete was final; they
// were read back from the browser storage files). A deleted chat now goes to "Recently deleted" for
// 30 days; a bulk delete has an Undo bar; deleting every chat asks for the number to be typed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sessionDb = require('../electron/session-db');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const conv = (id, text, t = 1700000000000) => ({ id, title: `Chat ${id}`, cwd: '/tmp', createdAt: t, updatedAt: t, messages: [{ id: `${id}-m`, role: 'user', content: text }] });

test('delete → Recently deleted → restore, with search and the list following', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-trash-'));
  const dbPath = path.join(dir, 'akron.db');
  try {
    await sessionDb.initSessionDb({ dbPath });
    await sessionDb.upsertConversation(conv('a', 'the quokkaphrase lives here'), { dbPath });
    await sessionDb.upsertConversation(conv('b', 'plain words'), { dbPath });
    const t = await sessionDb.trashConversation('a', null, { dbPath, now: 1000 });
    assert.deepEqual([t.ok, t.deletedAt], [true, 1000]);
    assert.deepEqual((await sessionDb.listConversations({ dbPath })).map((r) => r.id), ['b'], 'gone from the chat list');
    const trash = await sessionDb.listTrash({ dbPath });
    assert.deepEqual(trash.map((r) => [r.id, r.title, r.deleted_at, r.purgeAt]), [['a', 'Chat a', 1000, 1000 + sessionDb.TRASH_KEEP_MS]]);
    assert.equal((await sessionDb.searchMessages('quokkaphrase', { dbPath })).length, 0, 'not found by search while deleted');
    const back = await sessionDb.restoreConversation('a', { dbPath });
    assert.equal(back.ok, true);
    assert.equal(back.conv.messages[0].content, 'the quokkaphrase lives here', 'the whole chat comes back');
    assert.deepEqual((await sessionDb.listConversations({ dbPath })).map((r) => r.id).sort(), ['a', 'b']);
    assert.equal((await sessionDb.listTrash({ dbPath })).length, 0);
    assert.ok((await sessionDb.searchMessages('quokkaphrase', { dbPath })).length >= 1, 'found by search again');
    assert.equal((await sessionDb.restoreConversation('a', { dbPath })).ok, false, 'not in the trash any more');
  } finally {
    sessionDb.closeSessionDb(dbPath);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the window\'s full copy is kept even when the database had not caught up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-trash-'));
  const dbPath = path.join(dir, 'akron.db');
  try {
    await sessionDb.initSessionDb({ dbPath });
    await sessionDb.trashConversation('new1', conv('new1', 'only the window had this'), { dbPath });
    assert.equal((await sessionDb.searchMessages('window', { dbPath })).length, 0, 'not indexed while deleted');
    // A restart replays the WAL frame that carries the copy.
    sessionDb.closeSessionDb(dbPath);
    await sessionDb.initSessionDb({ dbPath });
    assert.deepEqual((await sessionDb.listTrash({ dbPath })).map((r) => r.id), ['new1']);
    const back = await sessionDb.restoreConversation('new1', { dbPath });
    assert.equal(back.conv.messages[0].content, 'only the window had this');
  } finally {
    sessionDb.closeSessionDb(dbPath);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after 30 days a deleted chat goes for good; Empty deletes all; a restart keeps the trash (WAL replay)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-trash-'));
  const dbPath = path.join(dir, 'akron.db');
  try {
    await sessionDb.initSessionDb({ dbPath, checkpointThreshold: 1000, idleMs: 600000 });
    for (const id of ['old', 'recent', 'kept']) await sessionDb.upsertConversation(conv(id, id), { dbPath });
    const day = 24 * 3600 * 1000;
    const now = 100 * day;
    await sessionDb.trashConversation('old', null, { dbPath, now: now - 31 * day });
    await sessionDb.trashConversation('recent', null, { dbPath, now: now - 2 * day });
    // Close without a checkpoint: the trash must survive through the WAL.
    const inst = sessionDb._instanceFor(dbPath);
    assert.ok(fs.readFileSync(inst.walPath, 'utf8').includes('"op":"trash_conv"'));
    sessionDb.closeSessionDb(dbPath);
    await sessionDb.initSessionDb({ dbPath });
    assert.deepEqual((await sessionDb.listTrash({ dbPath })).map((r) => r.id).sort(), ['old', 'recent'], 'kept across a restart');
    const p = await sessionDb.purgeTrash({ dbPath, now });
    assert.deepEqual(p.ids, ['old']);
    assert.deepEqual((await sessionDb.listTrash({ dbPath })).map((r) => r.id), ['recent']);
    assert.deepEqual((await sessionDb.purgeTrash({ dbPath, all: true })).ids, ['recent']);
    assert.deepEqual((await sessionDb.listConversations({ dbPath })).map((r) => r.id), ['kept'], 'the live chat is untouched');
  } finally {
    sessionDb.closeSessionDb(dbPath);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing database gains the column without losing anything', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-trash-'));
  const dbPath = path.join(dir, 'akron.db');
  try {
    const { execFileSync } = require('node:child_process');
    try { execFileSync('sqlite3', [dbPath, "CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, model TEXT, pinned INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, created_at INTEGER, updated_at INTEGER, raw_json TEXT); INSERT INTO conversations VALUES ('x','Old chat','/','m',0,0,1,2,'{\"id\":\"x\",\"title\":\"Old chat\",\"messages\":[]}');"]); } catch (_) { return; }
    await sessionDb.initSessionDb({ dbPath });
    assert.deepEqual((await sessionDb.listConversations({ dbPath })).map((r) => [r.id, r.title]), [['x', 'Old chat']]);
    await sessionDb.trashConversation('x', null, { dbPath });
    assert.equal((await sessionDb.listTrash({ dbPath })).length, 1);
  } finally {
    sessionDb.closeSessionDb(dbPath);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the panel\'s wording', async () => {
  const src = read('src', 'components', 'sidebar', 'RecentlyDeleted.jsx');
  const grab = (name) => new RegExp(`export function ${name}\\([\\s\\S]*?\\n}\\n`).exec(src)[0].replace('export ', '');
  // eslint-disable-next-line no-new-func
  const fns = new Function(`const DAY = 24 * 3600 * 1000; ${grab('agoText')} ${grab('goneInText')} return { agoText, goneInText };`)();
  const now = 50 * 86400000;
  assert.equal(fns.agoText(now - 30000, now), 'just now');
  assert.equal(fns.agoText(now - 5 * 60000, now), '5 min ago');
  assert.equal(fns.agoText(now - 3 * 3600000, now), '3 h ago');
  assert.equal(fns.agoText(now - 86400000, now), '1 day ago');
  assert.equal(fns.goneInText(now + 29.5 * 86400000, now), 'deleted for good in 30 days');
  assert.equal(fns.goneInText(now + 3600000, now), 'deleted for good within a day');
});

test('wired: delete goes to the trash with the full copy; restore clears tombstones; menu, Undo bar and typed confirm', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /const full = convsRef\.current\.find\(\(c\) => c\.id === id\) \|\| null; if \(window\.autobot\?\.dbTrashConv\) await window\.autobot\.dbTrashConv\(id, full\);/);
  assert.match(app, /removeTombstones\(back\.map\(\(c\) => c\.id\)\);/, 'a restored chat is not dropped by another window\'s merge');
  assert.match(app, /<RecentlyDeleted open=\{trashOpen\} onClose=\{\(\) => setTrashOpen\(false\)\} onRestore=\{restoreConvs\} \/>/);
  assert.match(app, /onRestoreConvs=\{restoreConvs\}\s+onOpenTrash=\{\(\) => setTrashOpen\(true\)\}/);
  const sb = read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx');
  assert.match(sb, /data-testid="open-recently-deleted"/);
  assert.match(sb, /if \(allSelected && typedCount\.trim\(\) !== String\(selected\.size\)\) return;/, 'deleting every chat needs the number typed');
  assert.match(sb, /if \(onRestoreConvs\) setUndo\(\{ ids, n: ids\.length \}\);/);
  assert.match(sb, /data-testid="conv-undo"[^>]*onClick=\{async \(\) => \{ const ids = undo\.ids; setUndo\(null\); try \{ await onRestoreConvs\(ids\); \}/);
  assert.match(sb, /const t = setTimeout\(\(\) => setUndo\(null\), 10000\);/, 'the Undo bar stays 10 s');
  const pre = read('electron', 'preload.js');
  for (const ch of ['dbTrashConv', 'dbRestoreConv', 'dbListTrash', 'dbPurgeTrash']) assert.ok(pre.includes(`${ch}: (`), ch);
  const ipc = read('electron', 'ipc', 'ipc-features.js');
  assert.match(ipc, /ipcMain\.handle\('autobot:dbTrashConv', \(e, id, conv\) => \{ stopChatJobs\(id\); return sessionDb\.trashConversation\(id, conv \|\| null\); \}\);/);
  // Guarded since 1.7.49: a stub sessionDb without purgeTrash must not throw a minute after start.
  assert.match(ipc, /sessionDb\.purgeTrash\(\)\)\.catch\(\(\) => \{\}\)[\s\S]{0,120}\}, 60000\)\.unref\(\);/, 'older than 30 days: purged a minute after start');
});

test('removeTombstones lets a restored chat stay', async () => {
  const store = new Map([['autobot:convTombstones', JSON.stringify({ a: Date.now(), b: Date.now() })]]);
  global.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  const mod = await import('../src/hooks/useCrossWindowConvSync.js').catch(() => null);
  if (!mod) return; // the hook file imports React; covered by the wiring test above when it cannot load here
  mod.removeTombstones(['a']);
  assert.deepEqual(Object.keys(JSON.parse(store.get('autobot:convTombstones'))), ['b']);
  delete global.localStorage;
});

test('item 45: a chat deleted for good takes its saved turns and pictures; a chat in the trash keeps them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-trash-files-'));
  const prevHome = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = dir;
  const dbPath = path.join(dir, 'akron.db');
  const files = (id) => [path.join(dir, 'transcripts', id, 'compaction', 'segment_001.md'), path.join(dir, 'attachments', id, 'img-1.png')];
  try {
    for (const id of ['gone', 'kept']) for (const f of files(id)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); }
    await sessionDb.initSessionDb({ dbPath });
    await sessionDb.upsertConversation(conv('gone', 'a'), { dbPath });
    await sessionDb.upsertConversation(conv('kept', 'b'), { dbPath });
    await sessionDb.trashConversation('gone', null, { dbPath, now: 1000 });
    await sessionDb.trashConversation('kept', null, { dbPath, now: Date.now() });
    const r = await sessionDb.purgeTrash({ dbPath, removeFiles: true });
    assert.deepEqual(r.ids, ['gone']);
    assert.ok(files('gone').every((f) => !fs.existsSync(f)), 'saved turns and pictures removed');
    assert.ok(files('kept').every((f) => fs.existsSync(f)), 'a chat still in Recently deleted keeps them (it can be restored)');
    assert.equal(require('../electron/compaction-archive').removeChatFiles('../kept'), false, 'a path outside the chat folders is never touched');
    assert.ok(files('kept').every((f) => fs.existsSync(f)));
  } finally {
    sessionDb.closeSessionDb(dbPath);
    if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
