'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 45: chat storage fixes (stale copies, torn WAL tail, migration marker, archive ids, id checks,
// search token cap, export dates).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../electron/session-db');
const archive = require('../electron/chat-archive');

const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const mk = (extra = {}) => ({ dbPath: path.join(tmpDir('sdb45-'), 'chats.sqlite'), checkpointThreshold: 1e9, idleMs: 600000, ...extra });
const msgs = (n) => Array.from({ length: n }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: 'word' + i }));
const get = async (o, id) => (await db.getConversation(id, o));

// 2 ---------------------------------------------------------------------------------------------
test('stale copies: older and not longer is kept out; older but longer saves (a window keeps its loaded updatedAt)', async () => {
  const o = mk();
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 100, messages: msgs(6) }, o);
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 200, messages: msgs(3) }, o); // row stamped later (sync)
  const stale = await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 150, messages: msgs(3) }, o);
  assert.equal(stale.kept, 'newer');
  // Hunt 46: a window whose loaded updatedAt is older than the row's still saves its new messages.
  const grown = await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 150, messages: msgs(8) }, o);
  assert.ok(!grown.kept);
  assert.equal((await get(o, 'a')).messages.length, 8);
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 200, messages: msgs(3) }, o);
  // A newer copy still applies, even when shorter.
  await db.upsertConversation({ id: 'a', title: 'A2', updatedAt: 300, messages: msgs(2) }, o);
  assert.equal((await get(o, 'a')).messages.length, 2);
  // Equal time and length: a normal save (rename).
  const ok = await db.upsertConversation({ id: 'a', title: 'Renamed', updatedAt: 300, messages: msgs(2) }, o);
  assert.ok(!ok.kept);
  assert.equal((await get(o, 'a')).title, 'Renamed');
  // Equal time, shorter copy: a rewind or compaction in the same window (updatedAt is not bumped) must save.
  const rew = await db.upsertConversation({ id: 'a', title: 'Renamed', updatedAt: 300, messages: msgs(1) }, o);
  assert.ok(!rew.kept);
  assert.equal((await get(o, 'a')).messages.length, 1);
  db.closeSessionDb(o.dbPath);
});

// 3 ---------------------------------------------------------------------------------------------
test('hunt 45: a frame appended after a torn WAL tail is not lost', async () => {
  const o = mk();
  await db.upsertConversation({ id: 'keep', title: 'Keep', updatedAt: 1, messages: msgs(2) }, o);
  const wal = db.walPathFor(o.dbPath);
  db.closeSessionDb(o.dbPath);
  fs.writeFileSync(wal, JSON.stringify({ v: 1, op: 'upsert_conv', conv: { id: 'w1', title: 'W1', updatedAt: 5, messages: msgs(2) } }) + '\n{"op":"upsert_conv","conv":{"id":"torn","ti', { mode: 0o600 });
  await db.upsertConversation({ id: 'after', title: 'After', updatedAt: 6, messages: msgs(2) }, o); // opens (repairs), then appends
  assert.ok(fs.readFileSync(wal, 'utf8').split('\n').every((l, i, a) => !l || l.startsWith('{"v":1') || i === a.length), 'no glued line');
  // Replay from the log alone (the crashed process never checkpointed).
  const copy = path.join(tmpDir('sdb45c-'), 'chats.sqlite');
  fs.copyFileSync(wal, db.walPathFor(copy));
  const o2 = { ...o, dbPath: copy };
  assert.ok(await get(o2, 'after'), 'the frame after the torn tail replays');
  assert.ok(await get(o, 'w1'), 'the complete frame before the torn line replayed on open');
  assert.ok(!(await get(o2, 'torn')));
  db.closeSessionDb(o.dbPath); db.closeSessionDb(copy);
});

test('hunt 45: a complete last frame without a newline is kept', async () => {
  const o = mk();
  const wal = db.walPathFor(o.dbPath);
  fs.mkdirSync(path.dirname(wal), { recursive: true });
  fs.writeFileSync(wal, JSON.stringify({ v: 1, op: 'upsert_conv', conv: { id: 'nl', title: 'NL', updatedAt: 5, messages: msgs(2) } }), { mode: 0o600 });
  await db.upsertConversation({ id: 'next', title: 'Next', updatedAt: 6, messages: msgs(2) }, o);
  assert.ok(await get(o, 'nl'));
  assert.ok(await get(o, 'next'));
  db.closeSessionDb(o.dbPath);
});

// 4 ---------------------------------------------------------------------------------------------
test('hunt 45: migration marker is set only after a real migration', async () => {
  const o = mk();
  const empty = await db.migrateFromLocalStorage([], o);
  assert.equal(empty.migrated, 0);
  const slim = await db.migrateFromLocalStorage([{ id: 's', slim: true }], o);
  assert.equal(slim.migrated, 0);
  const real = await db.migrateFromLocalStorage([{ id: 'r', title: 'R', updatedAt: 5, messages: msgs(2) }], o);
  assert.equal(real.migrated, 1, 'a later real list still migrates');
  assert.equal((await db.migrateFromLocalStorage([{ id: 'r2', title: 'R2', updatedAt: 5, messages: msgs(2) }], o)).skipped, 'done');
  db.closeSessionDb(o.dbPath);
});

// 5 ---------------------------------------------------------------------------------------------
test('hunt 45: chats with ":" or "." ids archive, with safe separate files', () => {
  const dir = tmpDir('arch45-');
  assert.equal(archive.append(dir, 'cli:abc', [{ id: 'x', role: 'user', content: 'hi' }]).ok, true);
  assert.equal(archive.append(dir, 'cli_abc', [{ id: 'y', role: 'user', content: 'yo' }]).ok, true);
  assert.deepEqual(archive.load(dir, 'cli:abc').map((m) => m.id), ['x']);
  assert.deepEqual(archive.load(dir, 'cli_abc').map((m) => m.id), ['y']);
  assert.equal(archive.append(dir, 'plain-1', [{ id: 'p', content: 'a' }]).ok, true);
  assert.ok(fs.existsSync(path.join(dir, 'plain-1.jsonl')), 'a plain id keeps its file name');
  for (const bad of ['../x', 'a/b', 'a\\b', '.hidden', '', 'x'.repeat(201)]) assert.equal(archive.append(dir, bad, [{ id: 'z' }]).ok, false, bad);
  for (const f of fs.readdirSync(dir)) assert.match(f, /^[A-Za-z0-9_-]+\.jsonl$/);
  archive.clear(dir, 'cli:abc');
  assert.deepEqual(archive.load(dir, 'cli:abc'), []);
});

// 6 ---------------------------------------------------------------------------------------------
test('hunt 45: delete, pin, archive and restore refuse unsafe ids', async () => {
  const o = mk();
  for (const bad of ['../x', 'a/b', '.hidden', 'x'.repeat(201)]) {
    assert.equal((await db.deleteConversation(bad, o)).ok, false, 'delete ' + bad);
    assert.equal((await db.pinConversation(bad, true, o)).ok, false, 'pin ' + bad);
    assert.equal((await db.archiveConversation(bad, true, o)).ok, false, 'archive ' + bad);
    assert.equal((await db.restoreConversation(bad, o)).ok, false, 'restore ' + bad);
  }
  await db.upsertConversation({ id: 'cli:ok', title: 'ok', updatedAt: 1, messages: msgs(2) }, o);
  assert.equal((await db.pinConversation('cli:ok', true, o)).ok, true);
  db.closeSessionDb(o.dbPath);
});

// 7 ---------------------------------------------------------------------------------------------
test('hunt 45: a search with thousands of words answers [] or hits, never throws', async () => {
  const o = mk();
  await db.upsertConversation({ id: 's', title: 'S', updatedAt: 1, messages: [{ id: 'm', role: 'user', content: 'alpha beta gamma' }] }, o);
  const huge = Array.from({ length: 5000 }, (_, i) => 'w' + i).join(' ') + ' alpha';
  const r = await db.searchConversationsDb(huge, o);
  assert.ok(Array.isArray(r));
  const small = await db.searchConversationsDb('alpha', o);
  assert.ok(small.length >= 1);
  db.closeSessionDb(o.dbPath);
});

// 1 ---------------------------------------------------------------------------------------------
test('hunt 45: dbListConvs and dbSearch forward only a clamped limit', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/ipc/ipc-features.js'), 'utf8');
  const list = src.split('\n').find((l) => l.includes("'autobot:dbListConvs'"));
  const search = src.split('\n').find((l) => l.includes("'autobot:dbSearch'"));
  assert.match(list, /listConversations\(\{ limit: dbLimit\(opts, 200, 5000\) \}\)/);
  assert.match(search, /searchConversationsDb\(.*\{ limit: dbLimit\(opts, 30, 100\) \}\)/);
  assert.ok(!/dbPath/.test(list + search));
  const m = src.match(/const dbLimit = [^\n]+/);
  const dbLimit = new Function(m[0].replace(/^const dbLimit = /, 'return ') )();
  assert.equal(dbLimit({ dbPath: '/tmp/evil', limit: 99999 }, 200, 5000), 5000);
  assert.equal(dbLimit({ limit: -4 }, 200, 5000), 200);
  assert.equal(dbLimit({ limit: 'x' }, 30, 100), 30);
  assert.equal(dbLimit(null, 30, 100), 30);
  assert.equal(dbLimit({ limit: 12.9 }, 30, 100), 12);
});

// 8 ---------------------------------------------------------------------------------------------
test('hunt 45: export does not throw on a bad ts and collapses a multi-line title', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/utils/appHelpers.jsx'), 'utf8');
  const iso = src.match(/function exportIso[\s\S]*?\n}\n/)[0];
  const md = src.match(/export function convToMarkdown[\s\S]*?\n}\n/)[0].replace('export ', '');
  const fmtSize = () => '1 KB';
  const convToMarkdown = new Function('fmtSize', iso + md + '\nreturn convToMarkdown;')(fmtSize);
  const out = convToMarkdown({ title: 'Line one\n## Injected\r\n  two', ts: 'not-a-number', messages: [] });
  assert.equal(out.split('\n')[0], '# Line one ## Injected two');
  assert.match(out, /Exported from Akron Code — \d{4}-/);
  assert.doesNotThrow(() => convToMarkdown({ ts: 8.64e15 + 1, messages: [] }));
  assert.match(convToMarkdown({ title: '  \n ', messages: [] }), /^# Untitled conversation/);
});
