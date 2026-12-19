'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt 43: storage and compaction fixes (trash purge limit, tool-call size, unicode search,
// compaction notes folded, WAL size/replay, transcript folder names).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../electron/session-db');

const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
// Large limits: no checkpoint fires on its own during a test (custom limits keep checkpoints synchronous).
const mk = (extra = {}) => ({ dbPath: path.join(tmpDir('sdb43-'), 'chats.sqlite'), checkpointThreshold: 1e9, idleMs: 600000, ...extra });
const conv = (id, text, extra = {}) => ({ id, title: 'T ' + id, updatedAt: 10, messages: [{ role: 'user', content: text }, { role: 'assistant', content: 'ok' }], ...extra });

// ---- 1. purgeTrash is not limited to listTrash's newest 2000 ----------------------------------

test('re-hunt 43: purgeTrash reaches chats past the newest 2000 in Recently deleted', async () => {
  const o = mk();
  const N = 2010;
  for (let k = 0; k < N; k++) {
    const id = 'c' + k;
    await db.upsertConversation({ id, title: id, updatedAt: 10, messages: [] }, o);
    await db.trashConversation(id, null, { ...o, now: 1000 + k }); // c0 is the oldest
  }
  assert.equal((await db.listTrash(o)).length, 2000, 'the UI list stays capped');
  assert.ok(!(await db.listTrash(o)).some((r) => r.id === 'c0'), 'the oldest is past the UI cap');
  // Only the oldest by id: it is outside listTrash's 2000 and was skipped before.
  const one = await db.purgeTrash({ ...o, all: true, ids: ['c0'] });
  assert.deepEqual(one.ids, ['c0']);
  // Old enough by date: c1..c4 (deleted_at 1001..1004), all outside the newest 2000.
  const byAge = await db.purgeTrash({ ...o, now: 1004 + 30 * 24 * 3600 * 1000 });
  assert.deepEqual(byAge.ids.sort(), ['c1', 'c2', 'c3', 'c4']);
  const all = await db.purgeTrash({ ...o, all: true });
  assert.equal(all.purged, N - 5);
  assert.equal((await db.listTrash(o)).length, 0);
  db.closeSessionDb(o.dbPath);
});

// ---- 3. non-ASCII words are searchable; trailing punctuation does not hide a word --------------

test('re-hunt 43: Polish, Cyrillic and CJK words are searchable; "done." matches "done"', async () => {
  const o = mk();
  await db.upsertConversation(conv('pl', 'Proszę naprawić błąd w zażółć gęślą jaźń'), o);
  await db.upsertConversation(conv('ru', 'Нужно исправить ошибку в модуле'), o);
  await db.upsertConversation(conv('zh', '我们需要修复数据库连接问题'), o);
  await db.upsertConversation(conv('en', 'The migration is done. Next: tests/unit.js passes.'), o);
  const ids = async (q) => [...new Set((await db.searchMessages(q, o)).map((r) => r.convId))];
  assert.deepEqual(await ids('błąd'), ['pl']);
  assert.deepEqual(await ids('BŁĄD'), ['pl'], 'case-folded');
  assert.deepEqual(await ids('ошибку'), ['ru']);
  assert.ok((await ids('数据库')).includes('zh'), 'a CJK word inside a sentence is found');
  assert.deepEqual(await ids('done'), ['en']);
  assert.deepEqual(await ids('done.'), ['en'], 'query punctuation stripped the same way');
  assert.deepEqual(await ids('tests/unit.js'), ['en'], 'paths stay whole tokens');
  // Punctuation-only and quote-heavy queries never throw (FTS MATCH stays well-formed).
  for (const q of ['"', '...', '-- :: //', 'a"b OR NOT', '"błąd"*', '(数据']) {
    await assert.doesNotReject(db.searchMessages(q, o));
  }
  db.closeSessionDb(o.dbPath);
});

// ---- 5. WAL: size-triggered checkpoint, chunked replay, no truncation after a failed replay ----

test('re-hunt 43: the log is checkpointed once it passes the byte limit, whatever the frame count', async () => {
  const o = mk({ walMaxBytes: 200 * 1024 });
  const big = 'x'.repeat(60 * 1024);
  for (let k = 0; k < 8; k++) await db.upsertConversation(conv('big', big + k, { updatedAt: 10 + k }), o);
  const size = fs.statSync(db.walPathFor(o.dbPath)).size;
  assert.ok(size < 200 * 1024, `log stays under its limit (was ${size} bytes)`);
  const got = await db.getConversation('big', o);
  assert.equal((got.conv || got).messages[0].content, big + 7);
  db.closeSessionDb(o.dbPath);
});

test('re-hunt 43: a background checkpoint keeps only the frames written after its export', async () => {
  const dbPath = path.join(tmpDir('sdb43bg-'), 'chats.sqlite');
  const o = { dbPath };
  await db.upsertConversation(conv('a', 'first'), o);
  const inst = db._instanceFor(dbPath);
  assert.equal(db._autoCheckpoint(inst, true), true);
  await db.upsertConversation(conv('b', 'written during the background write'), o); // lands after the export
  for (let k = 0; k < 100 && inst.checkpointing; k++) await new Promise((r) => setTimeout(r, 10));
  const wal = fs.readFileSync(db.walPathFor(dbPath), 'utf8').trim().split('\n');
  assert.equal(wal.length, 1, 'the older frame left the log, the newer one stays');
  assert.equal(JSON.parse(wal[0]).conv.id, 'b');
  assert.equal(inst.walFrames, 1);
  db.closeSessionDb(dbPath);
  const again = await db.listConversations(o);
  assert.deepEqual(again.map((c) => c.id).sort(), ['a', 'b']);
  db.closeSessionDb(dbPath);
});

test('re-hunt 43: replay reads a log bigger than one chunk line by line', async () => {
  const dbPath = path.join(tmpDir('sdb43wal-'), 'chats.sqlite');
  const big = 'y'.repeat(700 * 1024); // two frames span several 1 MB chunks, split mid-line
  const frames = [
    { v: 1, ts: 1, op: 'upsert_conv', conv: conv('w1', big + '1') },
    { v: 1, ts: 2, op: 'upsert_conv', conv: conv('w2', 'żółw ' + big + '2') },
    { v: 1, ts: 3, op: 'upsert_conv', conv: conv('w3', 'small') },
  ];
  fs.writeFileSync(db.walPathFor(dbPath), frames.map((f) => JSON.stringify(f)).join('\n') + '\n{"v":1,"op":"upsert_co'); // torn tail
  const list = await db.listConversations({ dbPath });
  assert.deepEqual(list.map((c) => c.id).sort(), ['w1', 'w2', 'w3']);
  const w2 = await db.getConversation('w2', { dbPath });
  assert.equal((w2.conv || w2).messages[0].content, 'żółw ' + big + '2', 'multi-byte text split across chunks survives');
  assert.equal(fs.statSync(db.walPathFor(dbPath)).size, 0, 'a full replay is checkpointed and the log emptied');
  db.closeSessionDb(dbPath);
});

test('re-hunt 43: a replay that fails part way never truncates the log', async () => {
  const dbPath = path.join(tmpDir('sdb43fail-'), 'chats.sqlite');
  const walPath = db.walPathFor(dbPath);
  const pad = 'z'.repeat(1200 * 1024); // first frame fills more than the first 1 MB chunk
  const frames = [
    { v: 1, ts: 1, op: 'upsert_conv', conv: conv('f1', pad) },
    { v: 1, ts: 2, op: 'upsert_conv', conv: conv('f2', 'second frame') },
  ];
  fs.writeFileSync(walPath, frames.map((f) => JSON.stringify(f)).join('\n') + '\n');
  const before = fs.statSync(walPath).size;
  const realReadSync = fs.readSync;
  let calls = 0;
  fs.readSync = function (fd, ...rest) {
    let isWal = false;
    try { isWal = fs.fstatSync(fd).size === before; } catch (_) {}
    if (isWal && ++calls === 3) { const e = new Error('EIO: simulated read failure'); e.code = 'EIO'; throw e; }
    return realReadSync.call(this, fd, ...rest);
  };
  try {
    await db.initSessionDb({ dbPath });
  } finally { fs.readSync = realReadSync; }
  const inst = db._instanceFor(dbPath);
  assert.equal(inst.walReplayFailed, true);
  assert.equal(fs.statSync(walPath).size, before, 'the log is kept after the failed replay');
  db.checkpointSessionDb(dbPath);
  assert.ok(fs.statSync(walPath).size >= before, 'an explicit checkpoint keeps it too');
  db.closeSessionDb(dbPath);
  // The next start replays it all and only then empties it.
  const list = await db.listConversations({ dbPath });
  assert.deepEqual(list.map((c) => c.id).sort(), ['f1', 'f2']);
  assert.equal(fs.statSync(walPath).size, 0);
  db.closeSessionDb(dbPath);
});

// ---- 2. tool-call arguments count toward the history size --------------------------------------

test('re-hunt 43: big Write calls with empty content are counted and compacted', () => {
  const { sanitizeHistory } = require('../electron/llm-helpers');
  const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'write the files' }];
  for (let k = 0; k < 12; k++) {
    const id = 'call_' + k;
    msgs.push({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'Write', arguments: JSON.stringify({ file_path: `/p/f${k}.js`, content: 'q'.repeat(5000) }) } }] });
    msgs.push({ role: 'tool', tool_call_id: id, name: 'Write', content: 'ok' });
  }
  let info = null;
  const out = sanitizeHistory(msgs, { maxChars: 20000, onCompact: (x) => { info = x; } });
  assert.ok(info && info.dropped > 0, 'the history was compacted');
  const size = out.reduce((n, m) => n + String(m.content || '').length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0);
  assert.ok(size <= 20000, `fits the budget with tool calls counted (${size})`);
  const note = out.find((m) => m.role === 'user' && /^\[Compacted/.test(String(m.content)));
  assert.match(note.content, /Files created\/modified: \/p\/f0\.js/);
  // Every kept tool result still answers a kept call.
  const callIds = new Set(out.flatMap((m) => (m.tool_calls || []).map((t) => t.id)));
  for (const m of out) if (m.role === 'tool') assert.ok(callIds.has(m.tool_call_id));
});

// ---- 4. earlier compaction notes are folded into the new one -----------------------------------

test('re-hunt 43: a second and third compaction leave exactly one note that carries the earlier summary', () => {
  const { sanitizeHistory } = require('../electron/llm-helpers');
  const big = (n) => 'x'.repeat(n);
  let r = 0;
  const turns = (k) => { const a = []; for (let j = 0; j < k; j++, r++) { a.push({ role: 'user', content: `ask R${r} ` + big(400) }); a.push({ role: 'assistant', content: `did R${r} ` + big(400) }); } return a; };
  const notes = (list) => list.filter((m) => m.role === 'user' && /^(\[Compacted|<conversation_summary>)/.test(String(m.content)));
  const first = sanitizeHistory([{ role: 'system', content: 'sys' }, { role: 'user', content: 'build the app' }, ...turns(12)], { maxChars: 4000 });
  assert.equal(notes(first).length, 1);
  assert.match(notes(first)[0].content, /ask R10 /);
  const second = sanitizeHistory([...first, ...turns(12)], { maxChars: 6000 });
  assert.equal(notes(second).length, 1, 'one note, not one per compaction');
  const n2 = notes(second)[0].content;
  assert.match(n2, /^\[Compacted/);
  assert.match(n2, /Earlier summary \(turns compacted before these\):\n\[Compacted/);
  assert.match(n2, /ask R10 /, 'the first compaction\'s summary text survives');
  assert.equal(second[2], notes(second)[0], 'the note sits right after the opening request');
  const third = sanitizeHistory([...second, ...turns(12)], { maxChars: 9000 });
  assert.equal(notes(third).length, 1);
  const n3 = notes(third)[0].content;
  assert.ok(n3.length < 6000 + 4000, `the folded earlier summary is capped (${n3.length})`);
  assert.match(n3, /ask R2[0-2] /, 'the second compaction\'s summary is in it');
  assert.match(n3, /ask R3[0-4] /, 'and the newest dropped turns');
  // No compaction needed: an existing note stays exactly as it is.
  const quiet = sanitizeHistory(third, { maxChars: 1e6 });
  assert.deepEqual(notes(quiet).map((m) => m.content), [n3]);
});

test('re-hunt 43: a summary note folds the earlier note too', () => {
  const { sanitizeHistory } = require('../electron/llm-helpers');
  const big = (n) => 'x'.repeat(n);
  const turns = (k, tag) => { const a = []; for (let j = 0; j < k; j++) { a.push({ role: 'user', content: `${tag}${j} ` + big(400) }); a.push({ role: 'assistant', content: 'done ' + big(400) }); } return a; };
  const prior = { role: 'user', content: '[Compacted 5 earlier turns to fit. Requests: "OLDEST ASK"\n]' };
  const out = sanitizeHistory([{ role: 'system', content: 'sys' }, { role: 'user', content: 'goal' }, prior, ...turns(12, 'q')], { maxChars: 5000, summaryFor: () => 'SUMMARY OF NEW TURNS' });
  const n = out.filter((m) => /^(\[Compacted|<conversation_summary>)/.test(String(m.content)));
  assert.equal(n.length, 1);
  assert.match(n[0].content, /^<conversation_summary>\n.*Earlier summary \(turns compacted before these\):\n\[Compacted 5 earlier turns to fit\. Requests: "OLDEST ASK"/s);
  assert.match(n[0].content, /Summary of these \d+ turns:\nSUMMARY OF NEW TURNS\n<\/conversation_summary>/);
});

// ---- 6. transcript folders: no two chats share one --------------------------------------------

test('re-hunt 43: cli:abc and cli_abc get separate transcript folders; safe ids keep theirs', () => {
  const ca = require('../electron/compaction-archive');
  assert.equal(ca.safeId('x1y2z3'), 'x1y2z3', 'an already plain id keeps its folder');
  assert.equal(ca.safeId('cli_abc'), 'cli_abc');
  assert.match(ca.safeId('cli:abc'), /^cli_abc-[0-9a-f]{8}$/);
  assert.notEqual(ca.safeId('cli:abc'), ca.safeId('cli;abc'));
  const long = 'a'.repeat(120);
  assert.match(ca.safeId(long), /^a{80}-[0-9a-f]{8}$/, 'a cut id gets the hash too');
  assert.notEqual(ca.safeId(long), ca.safeId('a'.repeat(121)));
  assert.match(ca.safeId('..'), /^_\.\.-[0-9a-f]{8}$/, 'the dot rule still applies, and `..` never shares `_..`\'s folder');
  assert.equal(ca.safeId('_..'), '_..');
  assert.match(ca.safeId('../x'), /^_\.\._x-[0-9a-f]{8}$/);
});

test('re-hunt 43: deleting cli:abc keeps cli_abc\'s history; old folders stay readable', () => {
  const ca = require('../electron/compaction-archive');
  const msgs = [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }];
  const segA = ca.writeSegment({ convId: 'cli:abc', messages: msgs });
  const segB = ca.writeSegment({ convId: 'cli_abc', messages: msgs });
  assert.ok(segA && segB);
  assert.notEqual(path.dirname(segA.file), path.dirname(segB.file));
  ca.removeChatFiles('cli:abc');
  assert.ok(!fs.existsSync(segA.file), 'its own history is gone');
  assert.ok(fs.existsSync(segB.file), 'the other chat\'s history is kept');

  // A chat archived before the hash suffix: its marker in the old folder is still read.
  const legacyMark = path.join(ca.baseDir(), ca.legacySafeId('cli:old'), 'compaction', 'cli-archived.json');
  fs.mkdirSync(path.dirname(legacyMark), { recursive: true });
  fs.writeFileSync(legacyMark, JSON.stringify({ count: 2 }));
  assert.equal(ca.archiveSince({ convId: 'cli:old', messages: msgs }), null, 'the 2 already saved turns are not saved again');
  const seg = ca.archiveSince({ convId: 'cli:old', messages: [...msgs, { role: 'user', content: 'new' }] });
  assert.ok(seg && seg.file.includes(ca.safeId('cli:old')), 'new segments go to the new folder');
  assert.equal(ca.chatDir(ca.baseDir(), 'cli:new', { forRead: true }), path.join(ca.baseDir(), ca.safeId('cli:new')));
});

test('re-hunt 43: purging a chat removes its old shared folder only when no other chat maps to it', async () => {
  const ca = require('../electron/compaction-archive');
  const o = { ...mk(), removeFiles: true };
  const legacyDir = (id) => path.join(ca.baseDir(), ca.legacySafeId(id));
  for (const id of ['cli:p', 'cli_p', 'cli:q']) {
    await db.upsertConversation(conv(id, 'm'), o);
    fs.mkdirSync(path.join(legacyDir(id), 'compaction'), { recursive: true });
  }
  await db.trashConversation('cli:p', null, o);
  await db.trashConversation('cli:q', null, o);
  await db.purgeTrash({ ...o, all: true });
  assert.ok(fs.existsSync(legacyDir('cli:p')), 'cli_p still uses that folder name: kept');
  assert.ok(!fs.existsSync(legacyDir('cli:q')), 'nobody else maps to cli_q: removed');
  db.closeSessionDb(o.dbPath);
});
