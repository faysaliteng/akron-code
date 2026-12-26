'use strict';
// One process that uses the chat database, for test/native-db.test.js: node db-child.js <mode> <JSON options>.
// Which SQLite it uses is the caller's choice (AKRON_NATIVE_OFF=db: sql.js). Everything it stores is made up.
require('./seal-home');
const fs = require('fs');
const path = require('path');

const sdb = require('../../electron/session-db');
const [mode, json] = process.argv.slice(2);
const o = JSON.parse(json);
const db = { dbPath: o.dbPath };
const say = (s) => fs.writeSync(1, `${s}\n`);

function random(seed) {
  let s = (seed >>> 0) || 1;
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  const int = (n) => Math.floor(next() * n);
  return { next, int, pick: (a) => a[int(a.length)], chance: (p) => next() < p };
}

const WORDS = ['build', 'test', 'done.', 'Größe', 'żółw', 'привет', '漢字かな', '東京タワー', '/tmp/a-b/c.js', 'https://example.com/x', '😀', 'x', 'the', 'and', 'src/App.jsx:12', '...', 'e\u0301te', "it's", '"quoted"', 'ΣΑΣ', 'İstanbul', '100%', 'a_b', '\ufeffmark', 'nul\0nul', '\ud83d', 'x\udc00y'];
const sentence = (r, n) => Array.from({ length: r.int(n) }, () => r.pick(WORDS)).join(r.pick([' ', ' ', '\n', ', ']));

function message(r, k, now) {
  const m = { id: r.chance(0.9) ? `m${k}` : undefined, role: r.pick(['user', 'assistant', 'assistant', 'system', undefined]), content: sentence(r, 14), ts: now - r.int(100000) };
  if (r.chance(0.1)) m.content = [{ type: 'text', text: sentence(r, 6) }, 'plain', { type: 'image', content: 'x' }, null];
  if (r.chance(0.05)) m.content = r.pick([null, undefined, 7, { a: 1 }, '']);
  if (r.chance(0.1)) m.traces = [{ tool: 'Bash', out: sentence(r, 20) }];
  if (r.chance(0.05)) delete m.ts;
  return m;
}
function chat(r, id, now) {
  const c = { id, title: r.pick([sentence(r, 6), undefined, '', 'x'.repeat(300)]), cwd: r.pick(['/tmp/one', '', undefined]), provider: r.pick([{ model: 'made-up-1' }, undefined]), pinned: r.chance(0.1), archived: r.chance(0.1), createdAt: now - 5000, updatedAt: r.pick([now, now, now, now - 60000, 'no number', undefined, 0]), messages: Array.from({ length: r.int(12) }, (_, k) => message(r, k, now)) };
  if (r.chance(0.05)) c.slim = true;
  if (r.chance(0.03)) c.messages = undefined;
  return c;
}

/** Runs the operations from..to of a fixed list, and writes one line with the answer of each. */
async function operations() {
  const lines = [];
  const folder = JSON.stringify(path.dirname(o.dbPath)).slice(1, -1); // as it stands in an answer: JSON doubles the backslashes of Windows
  const realNow = Date.now;
  global.setInterval = () => ({ unref() {} }); // the inbox is read when an operation says so, not by the clock
  for (let n = o.from; n < o.to; n++) {
    const r = random(o.seed * 1000003 + n);
    const now = 1766000000000 + n * 7000;
    Date.now = () => now; // the clock stands still during an operation, so both sides store the same times
    const id = r.pick([`c${r.int(40)}`, `c${r.int(40)}`, `cli:${r.int(5)}`, 'żółw']);
    const what = r.pick([
      ['save', () => sdb.upsertConversation(chat(r, id, now), db)], ['save', () => sdb.upsertConversation(chat(r, id, now), db)], ['save', () => sdb.upsertConversation(chat(r, id, now), db)],
      ['longer', async () => { const c = await sdb.getConversation(id, db); if (!c) return null; c.messages = [...(c.messages || []), message(r, 99, now)]; c.updatedAt = now; return sdb.upsertConversation(c, db); }],
      ['force', () => sdb.upsertConversation(chat(r, id, now), { ...db, force: true })],
      ['trash', () => sdb.trashConversation(id, r.chance(0.5) ? chat(r, id, now) : null, db)],
      ['restore', () => sdb.restoreConversation(id, db)],
      ['delete', () => (r.chance(0.4) ? sdb.deleteConversation(id, db) : null)],
      ['pin', () => sdb.pinConversation(id, r.chance(0.6), db)], ['archive', () => sdb.archiveConversation(id, r.chance(0.6), db)],
      ['list', () => sdb.listConversations({ ...db, limit: r.pick([1, 10, 200, 1000]) })], ['trash list', () => sdb.listTrash(db)],
      ['changed', () => sdb.listChangedSince(now - r.int(900000), { ...db, limit: r.pick([2, 50]), afterId: r.pick([undefined, id]) })],
      ['get', () => sdb.getConversation(id, db)], ['exists', async () => [await sdb.conversationExists(id, db), await sdb.isTrashed(id, db)]],
      ['search', () => sdb.searchMessages(sentence(r, 4) || r.pick(WORDS), { ...db, limit: r.pick([3, 30, 100]) })], ['search', () => sdb.searchMessages(r.pick(WORDS), db)],
      ['purge', () => (r.chance(0.2) ? sdb.purgeTrash({ ...db, all: r.chance(0.3), now }) : null)],
      ['inbox', async () => { const c = chat(r, id, now); if (!Array.isArray(c.messages)) return null; const w = sdb.writeInboxChat(c, r.chance(0.5) ? db : { ...db, base: r.pick([{ exists: false }, { exists: true, count: 1 }]) }); return [w.ok, await sdb.importCliInbox(db)]; }],
      ['snapshot', async () => { const s = await sdb.openReadOnlySnapshot(o.dbPath); try { return [await s.listConversations({}), await s.getConversation(id), await s.conversationExists(id)]; } finally { s.close(); } }],
      ['checkpoint', () => sdb.checkpointSessionDb(o.dbPath)],
      ['migrate', () => (r.chance(0.1) ? sdb.migrateFromLocalStorage([chat(r, 'old1', now), chat(r, 'old2', now), { id: 'stub', slim: true }], db) : null)],
      ['again', async () => { sdb.closeSessionDb(o.dbPath); return (await sdb.initSessionDb(db)).fts5; }],
    ]);
    let answer;
    try { answer = await what[1](); } catch (e) { answer = `error: ${(e && e.message) || e}`; }
    lines.push(JSON.stringify([n, what[0], id, answer]).split(folder).join('<dir>'));
  }
  Date.now = realNow;
  sdb.closeSessionDb();
  fs.writeFileSync(o.out, `${lines.join('\n')}\n`);
}

// ---- killed in the middle ---------------------------------------------------------------------------------------
// A chat's content follows from its id and its length, so any loss shows. `journal` has a line before every change
// and one after it; the process that follows checks the database against it, and goes on.
const madeUp = (id, n) => ({ id, title: `Chat ${id}`, updatedAt: 1766000000000 + n, createdAt: 1766000000000, messages: Array.from({ length: n }, (_, k) => ({ id: `m${k}`, role: k % 2 ? 'assistant' : 'user', ts: 1766000000000 + k, content: `${id} says ${k} ${'words to fill the page '.repeat(k % 7)}` })) });

async function untilKilled() {
  const write = (s) => fs.appendFileSync(o.journal, `${s}\n`);
  const known = new Map(); // id -> { n, trashed } as it was last confirmed
  let open = null; // what had begun when the last process was killed
  for (const line of (fs.existsSync(o.journal) ? fs.readFileSync(o.journal, 'utf8') : '').split('\n').filter(Boolean)) {
    const v = JSON.parse(line);
    if (v.done) { known.set(open.id, open); open = null; } else open = v;
  }
  await sdb.initSessionDb(db);
  const wrong = [];
  const state = async (id) => { const c = await sdb.getConversation(id, db); return c ? { id, n: c.messages.length, trashed: await sdb.isTrashed(id, db), c } : null; };
  const same = (a, b) => (!a && !b) || (a && b && a.n === b.n && Boolean(a.trashed) === Boolean(b.trashed));
  for (const id of new Set([...known.keys(), ...(open ? [open.id] : [])])) {
    const is = await state(id);
    const was = known.get(id) || null;
    if (!same(is, was) && !(open && open.id === id && same(is, open))) { wrong.push(`${id}: ${JSON.stringify(is && { n: is.n, trashed: is.trashed })} instead of ${JSON.stringify(was)}, begun: ${JSON.stringify(open)}`); continue; }
    if (is && JSON.stringify(is.c) !== JSON.stringify(madeUp(id, is.n))) wrong.push(`${id}: its messages changed`);
    if (is) known.set(id, { id, n: is.n, trashed: is.trashed }); else known.delete(id);
  }
  const inst = sdb._instanceFor(o.dbPath);
  const value = (sql) => (inst.db.exec(sql)[0] || { values: [] }).values;
  if (value('PRAGMA integrity_check')[0][0] !== 'ok') wrong.push('integrity_check');
  for (const [id, rows, deleted] of value('SELECT c.id, (SELECT count(*) FROM messages m WHERE m.conv_id = c.id), c.deleted_at FROM conversations c')) if (rows !== (deleted == null ? known.get(id)?.n : 0)) wrong.push(`${id}: ${rows} rows in the index for ${known.get(id)?.n}`);
  if (wrong.length) { say(`WRONG ${wrong.join('; ')}`); process.exit(3); }
  if (o.last) { say(`right ${known.size}`); sdb.closeSessionDb(); return; }
  if (open) { fs.writeFileSync(o.journal, [...known.values()].map((k) => `${JSON.stringify(k)}\n{"done":1}\n`).join('')); }
  say(`right ${known.size}`);
  const r = random(o.seed);
  for (let i = 0; ; i++) {
    const id = `c${r.int(60)}`;
    const k = known.get(id);
    const next = !k ? { id, n: 1 + r.int(20) } : k.trashed ? { id, n: k.n, trashed: false } : r.chance(0.15) ? { id, n: k.n, trashed: true } : { id, n: k.n + 1 + r.int(8) };
    const opts = r.chance(0.12) ? { ...db, checkpointNow: true } : db;
    write(JSON.stringify(next));
    const res = k && k.trashed ? await sdb.restoreConversation(id, opts) : next.trashed ? await sdb.trashConversation(id, null, opts) : await sdb.upsertConversation(madeUp(id, next.n), opts);
    if (!res.ok || res.kept) { say(`WRONG answer ${JSON.stringify(res)}`); process.exit(3); }
    write('{"done":1}');
    known.set(id, next);
    if (r.chance(0.1)) { inst.lastCheckpointAt = 0; sdb._autoCheckpoint(inst, true); }
    if (r.chance(0.3)) await new Promise((done) => setImmediate(done)); // the background write gets on
  }
}

async function hold() {
  try { await sdb.initSessionDb({ ...db, ownerWaitMs: o.wait || 0 }); } catch (e) { say(`refused ${e.code} ${e.message}`); return; }
  say(`open ${(await sdb.listConversations(db)).length}`);
  if (o.save) say(JSON.stringify(await sdb.upsertConversation(madeUp(o.save, 3), db)));
  if (o.stay) { process.stdin.resume(); process.stdin.on('end', () => { sdb.closeSessionDb(); process.exit(0); }); } else sdb.closeSessionDb();
}

/** As the `akron` command line does it (bin/akron.js): reads the files, and leaves its chat in the inbox. */
async function commandLine() {
  sdb.setReadOnlyProcess(true);
  const snap = await sdb.openReadOnlySnapshot(o.dbPath);
  const seen = (await snap.listConversations({})).length;
  snap.close();
  const listed = (await sdb.listConversations(db)).length;
  say(JSON.stringify({ seen, listed, saved: (await sdb.saveInboxChat(madeUp(o.save, 2), { ...db, base: { exists: false } })).ok }));
}

/** Saves chats until `count`, and tells how each save and the final checkpoint went (the disk is "full": ulimit). */
async function fill() {
  await sdb.initSessionDb(db);
  const answers = [];
  for (let i = 0; i < o.count; i++) {
    let a;
    try { a = (await sdb.upsertConversation(madeUp(`f${i}`, o.length || 30), db)).ok ? 'ok' : 'no'; } catch (e) { a = e.message; }
    answers.push(a);
    await new Promise((done) => setTimeout(done, 2)); // as between two saves of the window: a background write ends, and cleans up
  }
  let end;
  for (const inst = sdb._instanceFor(o.dbPath); inst.checkpointing;) await new Promise((done) => setTimeout(done, 5));
  try { end = sdb.checkpointSessionDb(o.dbPath).ok ? 'ok' : 'no'; } catch (e) { end = e.message; }
  let list = 0;
  try { list = (await sdb.listConversations(db)).length; } catch (_) {}
  say(JSON.stringify({ answers, end, list }));
  process.exit(0);
}

({ operations, untilKilled, hold, fill, commandLine })[mode]().catch((e) => { say(`WRONG ${(e && e.stack) || e}`); process.exit(3); });
