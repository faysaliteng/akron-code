'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_DB_PATH = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'akron.db');
const DEFAULT_WAL_CHECKPOINT_THRESHOLD = 50;
const DEFAULT_WAL_IDLE_MS = 30_000;
// Item 70 (owner's Windows PC "freezing every 1 minute"): a checkpoint rewrites the whole database file
// (92 MB on the owner's Mac; ~100 ms there, far longer on Windows with Defender scanning the write), and
// it ran 30 s after every burst of chat activity, on the main thread. Automatic checkpoints now write in
// the background, at most every 5 minutes (sooner only when the log gets very long); the log (WAL) keeps
// every change safe in between and is replayed at start. Explicit checkpoints and the one at quit stay
// synchronous.
const MIN_AUTO_CHECKPOINT_GAP_MS = 5 * 60_000;
const HARD_WAL_FRAMES = 500;
// Each upsert frame holds the whole chat, so a few hundred saves of a big chat made a multi-GB log, which
// one readFileSync could not read back at start (re-hunt 43). The log is checkpointed once it passes this
// size whatever the 5-minute gap says, and written synchronously past four times it.
const HARD_WAL_BYTES = 64 * 1024 * 1024;
const WAL_READ_CHUNK = 1024 * 1024;

const { getSqlJs } = require('./sqljs');

/**
 * What `fn` changes in the database, or nothing of it when it throws. With sql.js, which has no such call, a change that
 * fails halfway stays halfway in memory, as it always did.
 */
function whole(inst, fn) { return inst.db.rust ? inst.db.atomic(fn) : fn(); }

const instances = new Map();
// Single-writer design (13 Dec 2026): the running app (or any one process that opens the database as its
// owner) is the only writer of `akron.db` and its log. The `akron` CLI sets this and so never writes
// either file; it saves its chats as files in `<home>/cli-inbox/`, which the owner imports.
let readOnlyProcess = false;
function setReadOnlyProcess(on = true) { readOnlyProcess = on !== false; }
let exitHookRegistered = false;

function registerExitHook() {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once('exit', () => {
    try { flushAll(); } catch (_) {}
  });
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (_) {}
}

function walPathFor(dbPath = DEFAULT_DB_PATH) {
  return `${path.resolve(dbPath || DEFAULT_DB_PATH)}.wal.jsonl`;
}

// Words in any script are searchable (Polish, Cyrillic, CJK...), not only ASCII; a word's trailing or
// leading `.`, `:`, `/`, `-` is dropped so "done." matches "done" while paths and URLs inside stay whole
// (re-hunt 43). Saved chats keep their old tokens until their next save re-indexes them.
// Chinese and Japanese are written without spaces, so a run of those characters also yields its
// two-character pieces: a word inside a sentence is found, not only the whole sentence.
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,}/gu;
function tokenizeAll(text) {
  const out = [];
  for (const raw of String(text || '').toLowerCase().split(/[^\p{L}\p{M}\p{N}_./:-]+/u)) {
    const t = raw.replace(/^[.:/-]+|[.:/-]+$/g, '');
    if (t.length >= 2 && t.length <= 64) out.push(t);
    if (t.length >= 3) {
      for (const run of t.match(CJK_RUN) || []) {
        const chars = [...run];
        for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1]);
      }
    }
  }
  return out;
}

function tokenize(text) {
  return [...new Set(tokenizeAll(text))].slice(0, 180);
}

function safeStr(v, max = 100000) {
  if (v == null) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > max ? s.slice(0, max) : s;
}

function extractMessageText(m) {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) {
    return m.content.map((b) => (typeof b === 'string' ? b : (b && (b.text || b.content)) || '')).filter(Boolean).join('\n');
  }
  return safeStr(m.content || '');
}

function makeSnippet(text, query) {
  const src = String(text || '').replace(/\s+/g, ' ').trim();
  if (!src) return '';
  const q = String(query || '').toLowerCase().trim();
  if (!q) return src.slice(0, 180);
  const idx = src.toLowerCase().indexOf(q);
  if (idx >= 0) {
    const start = Math.max(0, idx - 50);
    return (start > 0 ? '…' : '') + src.slice(start, start + 180);
  }
  const firstTok = tokenize(q)[0];
  if (firstTok) {
    const ti = src.toLowerCase().indexOf(firstTok);
    if (ti >= 0) {
      const start = Math.max(0, ti - 50);
      return (start > 0 ? '…' : '') + src.slice(start, start + 180);
    }
  }
  return src.slice(0, 180);
}

function ensureTokenColumns(db) {
  const cols = new Set();
  const s = db.prepare('PRAGMA table_info(message_tokens)');
  while (s.step()) cols.add(String(s.getAsObject().name || ''));
  s.free();
  if (!cols.has('tf')) {
    try { db.run('ALTER TABLE message_tokens ADD COLUMN tf INTEGER NOT NULL DEFAULT 1'); } catch (_) {}
  }
  if (!cols.has('doc_len')) {
    try { db.run('ALTER TABLE message_tokens ADD COLUMN doc_len INTEGER NOT NULL DEFAULT 1'); } catch (_) {}
  }
}

function indexConvMessages(inst, conv) {
  const { db, hasFts5 } = inst;
  const convId = String(conv.id);
  const title = String(conv.title || 'Untitled');
  const msgs = Array.isArray(conv.messages) ? conv.messages : [];

  db.run('DELETE FROM messages WHERE conv_id = ?', [convId]);
  db.run('DELETE FROM message_tokens WHERE conv_id = ?', [convId]);
  if (hasFts5) {
    try { db.run('DELETE FROM messages_fts WHERE conv_id = ?', [convId]); } catch (_) {}
  }

  const insMsg = db.prepare('INSERT OR REPLACE INTO messages (id, conv_id, idx, role, content, tool_traces_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const INS_TOKEN = 'INSERT INTO message_tokens (token, conv_id, msg_id, title, snippet, tf, doc_len) VALUES (?, ?, ?, ?, ?, ?, ?)';
  const insTok = db.prepare(INS_TOKEN);
  const insFts = hasFts5 ? db.prepare('INSERT INTO messages_fts (msg_id, conv_id, title, content) VALUES (?, ?, ?, ?)') : null;

  try {
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i] || {};
      const msgId = String(m.id || `${convId}:${i}`);
      const text = extractMessageText(m);
      const tracesJson = m.traces || m.tool_calls ? safeStr(m.traces || m.tool_calls, 48000) : '';
      const ts = Number(m.ts || m.createdAt || conv.updatedAt || Date.now());
      // The row key is per chat: a forked chat keeps its messages' ids, and a global key moved the
      // original chat's rows over to the fork (INSERT OR REPLACE), re-hunt 42.
      insMsg.run([`${convId}\u0000${msgId}`, convId, i, String(m.role || 'user'), text, tracesJson, ts]);
      if (insFts) {
        try { insFts.run([msgId, convId, i === 0 ? title : '', text]); } catch (_) {}
      }
      const combined = (i === 0 ? title + ' ' : '') + text;
      const snip = combined.replace(/\s+/g, ' ').trim().slice(0, 320);
      const rawToks = tokenizeAll(combined);
      const tfMap = new Map();
      for (const tok of rawToks) {
        if (!tfMap.has(tok) && tfMap.size >= 240) continue;
        tfMap.set(tok, (tfMap.get(tok) || 0) + 1);
      }
      const docLen = Math.max(1, rawToks.length);
      if (db.rust) db.runMany(INS_TOKEN, [...tfMap].map(([tok, tf]) => [tok, convId, msgId, title, snip, tf, docLen]));
      else for (const [tok, tf] of tfMap.entries()) {
        insTok.run([tok, convId, msgId, title, snip, tf, docLen]);
      }
    }
  } finally {
    insMsg.free();
    insTok.free();
    if (insFts) insFts.free();
  }
}

/**
 * A chat id names folders (transcripts/<id>, attachments/<id>), so it must be a plain name: not empty,
 * not `.`/`..`, no leading dot, no `/`, `\\` or NUL, at most 200 chars (5 Dec 2026 path-traversal audit).
 * Real ids (window `x…`, CLI, imports) are letters, digits, `_`, `-`, `:` and inner dots.
 */
function validConvId(id) {
  if (id == null) return false;
  const s = String(id);
  return s.length > 0 && s.length <= 200 && !s.startsWith('.') && !/[/\\\0]/.test(s);
}
const BAD_ID = 'Conversation id must be a plain name (no slashes, no leading dot, at most 200 characters).';

/**
 * Save one chat. A chat in "Recently deleted" stays there: a sync merge, a late autosave or a task result
 * must not bring it back (12 Dec 2026 hunt). Only an explicit restore (`opts.restore`) clears deleted_at.
 */
/** A positive finite time stamp, else `fallback`: Number('x'), NaN, Infinity, 0 and undefined all fall back. */
function finiteStamp(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function applyUpsertToDb(inst, conv, opts = {}) { return whole(inst, () => upsertRows(inst, conv, opts)); }
function upsertRows(inst, conv, opts) {
  const now = Date.now();
  const id = String(conv.id);
  const title = String(conv.title || 'New chat').slice(0, 240);
  const cwd = String(conv.cwd || '');
  const model = String((conv.provider && conv.provider.model) || conv.model || '');
  const pinned = conv.pinned ? 1 : 0;
  const archived = conv.archived ? 1 : 0;
  // Hunt 53: a non-numeric stamp made NaN, which skipped the stale check below (NaN < x is false) and stored NULL.
  const createdAt = finiteStamp(conv.createdAt, finiteStamp(conv.ts, now));
  const updatedAt = finiteStamp(conv.updatedAt, now);
  const rawJson = JSON.stringify(conv);

  // Never let a stub or a stale copy replace a fuller, newer saved chat (13 Dec 2026: a window start
  // replaced full history with the localStorage stub). Rejected: a `slim` stub, or a strictly older copy
  // that is not longer. Equal updatedAt with the same length still applies (pin, rename, archive).
  if (opts.restore !== true && opts.force !== true) {
    const gs = inst.db.prepare('SELECT updated_at, raw_json FROM conversations WHERE id = ? LIMIT 1');
    let old = null;
    try { gs.bind([id]); if (gs.step()) old = gs.getAsObject(); } finally { gs.free(); }
    if (old) {
      let oldLen = 0;
      try { const o = JSON.parse(old.raw_json); oldLen = Array.isArray(o && o.messages) ? o.messages.length : 0; } catch (_) {}
      const newLen = Array.isArray(conv.messages) ? conv.messages.length : 0;
      const oldAt = Number(old.updated_at || 0);
      // A strictly older copy that is not longer is stale. An older but longer copy still saves: a window keeps
      // the updatedAt it loaded, while a sync, cloud pull or inbox merge (or another device's clock) can stamp
      // the row later, and rejecting by time alone silently dropped every new message from that window
      // (hunt 46, reverting hunt 45's stricter rule). Equal updatedAt always applies (rewind, rename, compaction).
      if (conv.slim || (updatedAt < oldAt && newLen <= oldLen)) return { kept: 'newer' };
    }
  }

  let trashedAt = null;
  if (opts.restore !== true) {
    const st = inst.db.prepare('SELECT deleted_at FROM conversations WHERE id = ? AND deleted_at IS NOT NULL LIMIT 1');
    try { st.bind([id]); if (st.step()) trashedAt = Number(st.getAsObject().deleted_at) || Date.now(); } finally { st.free(); }
  }
  inst.db.run(
    `INSERT INTO conversations (id, title, cwd, model, pinned, archived, created_at, updated_at, raw_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, cwd = excluded.cwd, model = excluded.model,
       pinned = excluded.pinned, archived = excluded.archived, created_at = excluded.created_at,
       updated_at = excluded.updated_at, raw_json = excluded.raw_json, deleted_at = NULL`,
    [id, title, cwd, model, pinned, archived, createdAt, updatedAt, rawJson]
  );
  if (trashedAt != null) {
    // Still deleted: keep the time and leave the search index empty.
    inst.db.run('UPDATE conversations SET deleted_at = ? WHERE id = ?', [trashedAt, id]);
    inst.dirty = true;
    return;
  }
  indexConvMessages(inst, conv);
  // A real (non-inbox) save of this id means it exists again: a purge's tombstone must not block it for good.
  if (opts.inbox !== true) removeTombstone(inst, id);
  inst.dirty = true;
  return { kept: null };
}

function applyDeleteToDb(inst, convId) { whole(inst, () => deleteRows(inst, convId)); }
function deleteRows(inst, convId) {
  const cid = String(convId);
  addTombstone(inst, cid); // deleted for good: a late CLI inbox file must not recreate it
  inst.db.run('DELETE FROM conversations WHERE id = ?', [cid]);
  inst.db.run('DELETE FROM messages WHERE conv_id = ?', [cid]);
  inst.db.run('DELETE FROM message_tokens WHERE conv_id = ?', [cid]);
  if (inst.hasFts5) {
    try { inst.db.run('DELETE FROM messages_fts WHERE conv_id = ?', [cid]); } catch (_) {}
  }
  inst.dirty = true;
}

// Plan item 78b (3 Dec 02:20: 300 chats removed by one bulk delete, and a delete was final): a
// deleted chat now goes to "Recently deleted". Its row and full saved copy (raw_json) stay with a
// deletion time; only its search index goes. Restore puts it back; after 30 days it is purged.
const TRASH_KEEP_MS = 30 * 24 * 3600 * 1000;

function ensureTrashColumn(db) {
  try {
    const cols = db.exec("PRAGMA table_info('conversations')");
    const names = cols && cols[0] ? cols[0].values.map((r) => r[1]) : [];
    if (!names.includes('deleted_at')) db.run('ALTER TABLE conversations ADD COLUMN deleted_at INTEGER');
    // Pin/archive/restore time, kept apart from updated_at so the list order stays; sync reads both
    // (a pinned or restored chat was never pushed: hunt, 12 Dec 2026).
    if (!names.includes('meta_changed_at')) db.run('ALTER TABLE conversations ADD COLUMN meta_changed_at INTEGER');
  } catch (_) {}
}

/**
 * Does the saved row beat the supplied copy? True for a slim stub, or a strictly older copy that is
 * not longer (the same test applyUpsertToDb uses). Deleting an unopened chat sends the stub; it must
 * never replace the full saved history (hunt 20, 13 Dec 2026).
 */
function savedRowBeatsSupplied(inst, conv) {
  const id = String(conv.id);
  const gs = inst.db.prepare('SELECT updated_at, raw_json FROM conversations WHERE id = ? LIMIT 1');
  let old = null;
  try { gs.bind([id]); if (gs.step()) old = gs.getAsObject(); } finally { gs.free(); }
  if (!old) return { exists: false, beats: false };
  if (conv.slim) return { exists: true, beats: true };
  let oldLen = 0;
  try { const o = JSON.parse(old.raw_json); oldLen = Array.isArray(o && o.messages) ? o.messages.length : 0; } catch (_) {}
  const newLen = Array.isArray(conv.messages) ? conv.messages.length : 0;
  const updatedAt = Number(conv.updatedAt || Date.now());
  return { exists: true, beats: updatedAt < Number(old.updated_at || 0) && newLen <= oldLen };
}

/** The chat's row and full copy only (no search index), already marked deleted. */
function applyTrashedRowToDb(inst, conv, at, exists = false) {
  const id = String(conv.id);
  const now = Date.now();
  const vals = [String(conv.title || 'New chat').slice(0, 240), String(conv.cwd || ''), String((conv.provider && conv.provider.model) || conv.model || ''),
    conv.pinned ? 1 : 0, conv.archived ? 1 : 0, Number(conv.createdAt || conv.ts || now), Number(conv.updatedAt || now), JSON.stringify(conv), Number(at) || now];
  if (exists) {
    // UPDATE keeps meta_changed_at (INSERT OR REPLACE would reset it).
    inst.db.run('UPDATE conversations SET title = ?, cwd = ?, model = ?, pinned = ?, archived = ?, created_at = ?, updated_at = ?, raw_json = ?, deleted_at = ? WHERE id = ?', [...vals, id]);
    return;
  }
  inst.db.run(
    `INSERT OR REPLACE INTO conversations (id, title, cwd, model, pinned, archived, created_at, updated_at, raw_json, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ...vals]
  );
}

/** Returns true when the supplied copy was written (so the WAL frame may carry it). */
function applyTrashToDb(inst, convId, at, conv = null) { return whole(inst, () => trashRows(inst, convId, at, conv)); }
function trashRows(inst, convId, at, conv) {
  const cid = String(convId);
  let used = false;
  if (conv && typeof conv === 'object' && String(conv.id) === cid) {
    const { exists, beats } = savedRowBeatsSupplied(inst, conv);
    if (!beats) { applyTrashedRowToDb(inst, conv, at, exists); used = true; }
  }
  inst.db.run('UPDATE conversations SET deleted_at = ? WHERE id = ?', [Number(at) || Date.now(), cid]);
  inst.db.run('DELETE FROM messages WHERE conv_id = ?', [cid]);
  inst.db.run('DELETE FROM message_tokens WHERE conv_id = ?', [cid]);
  if (inst.hasFts5) {
    try { inst.db.run('DELETE FROM messages_fts WHERE conv_id = ?', [cid]); } catch (_) {}
  }
  inst.dirty = true;
  return used;
}

/** Back from "Recently deleted": the saved copy is indexed again. Returns it, or null. */
function applyRestoreToDb(inst, convId) { return whole(inst, () => restoreRows(inst, convId)); }
function restoreRows(inst, convId) {
  const cid = String(convId);
  const stmt = inst.db.prepare('SELECT raw_json FROM conversations WHERE id = ? AND deleted_at IS NOT NULL LIMIT 1');
  stmt.bind([cid]);
  let conv = null;
  if (stmt.step()) {
    try { conv = JSON.parse(stmt.getAsObject().raw_json); } catch (_) { conv = null; }
  }
  stmt.free();
  if (!conv || !conv.id) return null;
  applyUpsertToDb(inst, conv, { restore: true }); // INSERT OR REPLACE leaves deleted_at empty
  try { inst.db.run('UPDATE conversations SET meta_changed_at = ? WHERE id = ?', [Date.now(), cid]); } catch (_) {}
  return conv;
}

function applyFlagToDb(inst, convId, field, value) {
  const cid = String(convId);
  const flag = value ? 1 : 0;
  const stmt = inst.db.prepare('SELECT raw_json FROM conversations WHERE id = ? LIMIT 1');
  stmt.bind([cid]);
  let raw = null;
  if (stmt.step()) {
    try { raw = JSON.parse(stmt.getAsObject().raw_json); } catch (_) {}
  }
  stmt.free();
  if (raw && typeof raw === 'object') {
    raw[field] = Boolean(value);
    raw.updatedAt = raw.updatedAt || Date.now();
    inst.db.run(`UPDATE conversations SET ${field} = ?, raw_json = ?, meta_changed_at = ? WHERE id = ?`, [flag, JSON.stringify(raw), Date.now(), cid]);
  } else {
    inst.db.run(`UPDATE conversations SET ${field} = ?, meta_changed_at = ? WHERE id = ?`, [flag, Date.now(), cid]);
  }
  inst.dirty = true;
}

/** Write a file and fsync it, since the WAL is truncated right after the rename that follows. */
function writeFileDurable(file, data) {
  const fd = fs.openSync(file, 'w', 0o600);
  try {
    let off = 0;
    while (off < data.length) off += fs.writeSync(fd, data, off, data.length - off);
    try { fs.fsyncSync(fd); } catch (_) {}
  } finally {
    fs.closeSync(fd);
  }
}

/** Background twin of writeFileDurable (hunt 53): the bytes are on disk before the rename that follows. */
async function writeFileDurableAsync(file, data) {
  const fh = await fs.promises.open(file, 'w', 0o600);
  try {
    await fh.writeFile(data);
    try { await fh.sync(); } catch (_) {}
  } finally {
    await fh.close();
  }
}

/** fsync a directory so a rename inside it survives a power loss (a no-op where directories cannot be opened). */
function fsyncDirSync(dir) {
  let fd;
  try { fd = fs.openSync(dir, 'r'); fs.fsyncSync(fd); } catch (_) {} finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} } }
}

/** Remove `<db>.tmp.*` files an earlier crash or full disk left next to the database. */
function sweepStaleTmp(dbPath, maxAgeMs = 10 * 60 * 1000) {
  try {
    const dir = path.dirname(dbPath);
    const prefix = path.basename(dbPath) + '.tmp.';
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(prefix)) continue;
      const f = path.join(dir, name);
      try { if (Date.now() - fs.statSync(f).mtimeMs > maxAgeMs) fs.unlinkSync(f); } catch (_) {}
    }
  } catch (_) {}
}


function applyFrame(inst, frame) {
  if (!frame || typeof frame !== 'object') return false;
  if (frame.op === 'upsert_conv' && frame.conv && frame.conv.id) applyUpsertToDb(inst, frame.conv);
  else if (frame.op === 'delete_conv' && frame.id) applyDeleteToDb(inst, frame.id);
  else if (frame.op === 'pin_conv' && frame.id) applyFlagToDb(inst, frame.id, 'pinned', Boolean(frame.pinned));
  else if (frame.op === 'archive_conv' && frame.id) applyFlagToDb(inst, frame.id, 'archived', Boolean(frame.archived));
  else if (frame.op === 'trash_conv' && frame.id) applyTrashToDb(inst, frame.id, frame.at || frame.ts, frame.conv || null);
  else if (frame.op === 'restore_conv' && frame.id) applyRestoreToDb(inst, frame.id);
  else return false;
  return true;
}

function checkpointInstance(inst) {
  if (!inst || !inst.db) return { ok: false };
  if (readOnlyProcess || inst.readOnly) return { ok: false, readOnly: true }; // the CLI never writes the app's database
  if (inst.idleTimer) {
    clearTimeout(inst.idleTimer);
    inst.idleTimer = null;
  }
  inst.ckptGen = (inst.ckptGen || 0) + 1; // a background write still in flight must not replace this newer file
  inst.lastCheckpointAt = Date.now();
  ensureDir(path.dirname(inst.dbPath));
  const data = inst.db.rust ? null : Buffer.from(inst.db.export());
  const tmp = `${inst.dbPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 7)}`;
  try {
    if (inst.db.rust) inst.db.saveTo(tmp); else writeFileDurable(tmp, data);
    fs.renameSync(tmp, inst.dbPath);
    fsyncDirSync(path.dirname(inst.dbPath));
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {} // a full disk must not leave a partial temp file behind
    throw e;
  }
  try { fs.chmodSync(inst.dbPath, 0o600); } catch (_) {}
  // A log whose replay failed at start is kept whole: its frames may not all be in the database yet, and
  // the next start replays it again (replay is idempotent).
  if (!inst.walReplayFailed) {
    try {
      if (fs.existsSync(inst.walPath)) {
        fs.writeFileSync(inst.walPath, '', { encoding: 'utf8', mode: 0o600 });
      }
      inst.walTorn = false;
    } catch (_) {}
    inst.walFrames = 0;
    inst.walBytes = 0;
  }
  inst.dirty = false;
  return { ok: true, dbPath: inst.dbPath, walPath: inst.walPath };
}

/**
 * Read a log file line by line in fixed-size chunks, so its size is not limited by one string.
 * Calls fn(lineText) per non-empty line. Returns { ok: true } or { ok: false, error } on a read failure
 * (a line that could not be decoded counts as a failure; one that is not JSON is the caller's business).
 */
function forEachWalLine(file, fn) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (e) { return { ok: e && e.code === 'ENOENT', error: e }; }
  try {
    const buf = Buffer.alloc(WAL_READ_CHUNK);
    let rest = [];
    let restLen = 0;
    const emit = (b) => {
      if (!b.length) return;
      const line = b.toString('utf8').trim(); // may throw past the max string length (one huge frame)
      if (line) fn(line);
    };
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      let start = 0;
      for (let i = 0; i < n; i++) {
        if (buf[i] !== 0x0a) continue;
        const piece = Buffer.from(buf.subarray(start, i));
        if (restLen) { emit(Buffer.concat([...rest, piece], restLen + piece.length)); rest = []; restLen = 0; } else emit(piece);
        start = i + 1;
      }
      if (start < n) { const tail = Buffer.from(buf.subarray(start, n)); rest.push(tail); restLen += tail.length; }
    }
    if (restLen) emit(Buffer.concat(rest, restLen));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e };
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }
}

function walFileSize(inst) {
  try { return fs.statSync(inst.walPath).size; } catch (_) { return 0; }
}

// ---- CLI inbox ----------------------------------------------------------------------------------
// `akron` writes one JSON file per saved chat into `<home>/cli-inbox/` (dir 0700, files 0600, temp file
// then rename). The database's owner imports them: on open and on a short timer. A file is deleted after
// it is imported; one that is malformed moves to `cli-inbox/bad/` (newest INBOX_BAD_KEEP kept). A file the
// app could not merge for a transient reason (closed database, full disk) stays for the next tick.
//
// File format 2 (`_inbox` key): the file holds only the messages the CLI added after the copy it started
// from, plus that base: `{ v: 2, base: { exists, count, lastKey, meta } }`, where `meta` maps each chat
// field to a short hash of its value at the start. The import appends only those new messages and applies
// only the fields the CLI really changed, so the app's own edits made during a CLI run are never undone.
// A file without `_inbox` is the old whole-chat format and is merged as before.
const INBOX_MAX_BYTES = 20 * 1024 * 1024;
const INBOX_POLL_MS = 3000;
const INBOX_MAX_PER_PASS = 200;
const INBOX_SNAPSHOT_MAX = 1000;
const INBOX_BAD_KEEP = 500; // cap
const INBOX_BAD_MIN_AGE_MS = 30 * 24 * 60 * 60 * 1000; // a quarantined file is kept this long (up to the cap)
const INBOX_TMP_MAX_AGE_MS = 60 * 60 * 1000;
const INBOX_RETRY_ATTEMPTS = 20; // a file that cannot be merged goes to bad/ only after this many tries AND
const INBOX_RETRY_MS = 24 * 60 * 60 * 1000; // this long since the first one
const TOMBSTONE_MAX = 2000;
const INBOX_SKIP_META = new Set(['messages', 'id', '_inbox', 'updatedAt', 'createdAt']);

function inboxDirFor(dbPath) {
  if (dbPath) return path.join(path.dirname(path.resolve(dbPath)), 'cli-inbox');
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'cli-inbox');
}

function msgKey(m) { return `${m && m.role}|${m && m.ts}|${safeStr(m && m.content, 4000)}`; }
function metaHash(v) {
  let s; try { s = JSON.stringify(v); } catch (_) { s = 'x'; }
  return require('crypto').createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
}

/** CLI side: what the CLI starts from, for a chat it read from the app's copy. */
function inboxBaseFor(conv) {
  const msgs = conv && Array.isArray(conv.messages) ? conv.messages : [];
  const meta = {};
  for (const k of Object.keys(conv || {})) if (!INBOX_SKIP_META.has(k)) meta[k] = metaHash(conv[k]);
  return { exists: true, count: msgs.length, lastKey: msgs.length ? msgKey(msgs[msgs.length - 1]) : '', headKey: msgs.length ? msgKey(msgs[0]) : '', meta };
}

// Per-process write order: files of one process import in write order even when their timestamps tie
// (names carry `<ts>-<pid>-<session><seq>`; the timestamp never goes backwards inside a process).
const INBOX_SESSION = require('crypto').randomBytes(2).toString('hex');
/**
 * The id as part of a file name. Windows takes no `:` there (it makes a hidden stream of another file, and the chat never
 * arrived) nor `< > " | ? *`; they are written as %3a. Elsewhere the id stands as it is.
 */
const idInName = (id, win = process.platform === 'win32') => (win ? String(id).replace(/[%<>:"|?*\x01-\x1f]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`) : String(id));
const idFromName = (s, win = process.platform === 'win32') => (win ? s.replace(/%([0-9a-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) : s);
let inboxSeq = 0;
let inboxLastTs = 0;
function normBase(base) {
  return { exists: Boolean(base.exists), count: base.exists ? Math.max(0, Math.floor(Number(base.count) || 0)) : 0, lastKey: String(base.lastKey || ''), headKey: String(base.headKey || ''), meta: base.meta && typeof base.meta === 'object' ? base.meta : {} };
}

/**
 * CLI side: store one chat for the app to import. Never touches the database. With `opts.base` (from
 * inboxBaseFor, or `{ exists: false }` for a chat the CLI created) the file carries only the messages after
 * the base. A file over INBOX_MAX_BYTES is refused with a clear error.
 */
function writeInboxChat(conv, opts = {}) {
  if (!conv || !validConvId(conv.id)) return { ok: false, error: BAD_ID };
  const dir = inboxDirFor(opts.dbPath);
  try {
    let out = conv;
    let base = opts.base && typeof opts.base === 'object' ? opts.base : null;
    if (base) base = normBase(base);
    const ts = Math.max(Date.now(), inboxLastTs);
    const seq = ++inboxSeq;
    if (base) {
      const all = Array.isArray(conv.messages) ? conv.messages : [];
      out = {
        ...conv,
        messages: all.slice(Number.isInteger(opts.sliceFrom) && opts.sliceFrom >= 0 ? opts.sliceFrom : base.count),
        _inbox: { v: 2, seq, base },
      };
    }
    const data = Buffer.from(JSON.stringify(out));
    if (data.length > INBOX_MAX_BYTES) {
      return { ok: false, error: `This chat is too large to hand to the app (${(data.length / 1048576).toFixed(1)} MB; the limit is ${INBOX_MAX_BYTES / 1048576} MB). It was not saved; start a new session for further work.` };
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch (_) {}
    const name = `${idInName(conv.id)}-${ts}-${process.pid}-${INBOX_SESSION}${seq.toString(16).padStart(8, '0')}.json`;
    const tmp = path.join(dir, `.${name}.tmp`);
    try {
      writeFileDurable(tmp, data);
      fs.renameSync(tmp, path.join(dir, name));
    } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
    inboxLastTs = ts;
    return { ok: true, file: path.join(dir, name) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * CLI side: store one chat for the app, sending what the app LACKS. The app's current view (database, log
 * and not-yet-imported inbox files) is read first and the file carries only the messages after the last
 * one both sides have, so a lost, quarantined or pruned earlier file heals itself with the next save, and
 * messages the user deleted in the app are never sent back. A chat the app does not have is sent whole
 * (`exists: false`). `opts.base` supplies the field hashes the CLI started from (to detect its own edits).
 */
async function saveInboxChat(conv, opts = {}) {
  if (!conv || !validConvId(conv.id)) return { ok: false, error: BAD_ID };
  const all = Array.isArray(conv.messages) ? conv.messages : [];
  let view = null;
  try {
    const snap = await openReadOnlySnapshot(opts.dbPath || DEFAULT_DB_PATH);
    try { view = await snap.getConversation(String(conv.id)); } finally { snap.close(); }
  } catch (_) { return writeInboxChat(conv, opts); } // cannot read the app's copy: fall back to the caller's base
  if (!view || !Array.isArray(view.messages)) return writeInboxChat(conv, { ...opts, base: { exists: false, count: 0 } });
  const have = new Set(view.messages.map(msgKey));
  let last = -1;
  for (let i = all.length - 1; i >= 0; i--) if (have.has(msgKey(all[i]))) { last = i; break; }
  const mine = opts.base && opts.base.exists && opts.base.meta ? opts.base.meta : inboxBaseFor(view).meta;
  const base = { ...inboxBaseFor(view), meta: mine };
  let from = last + 1;
  if (last < 0) {
    // Nothing shared: the app's copy was compacted or replaced. What the CLI itself already delivered
    // (its own base count) must not come back; with no such knowledge the whole list is sent.
    const delivered = opts.base && opts.base.exists ? Math.max(0, Math.min(all.length, Math.floor(Number(opts.base.count) || 0))) : 0;
    from = delivered;
    base.count = delivered; base.lastKey = ''; base.headKey = '';
  } else { base.count = last + 1; base.lastKey = msgKey(all[last]); base.headKey = msgKey(all[0]); }
  return writeInboxChat(conv, { ...opts, base, sliceFrom: from });
}

function pruneBad(dir) {
  try {
    const bad = path.join(dir, 'bad');
    const names = fs.readdirSync(bad).map((n) => { let t = 0; try { t = fs.statSync(path.join(bad, n)).mtimeMs; } catch (_) {} return { n, t }; });
    names.sort((a, b) => b.t - a.t || (a.n < b.n ? 1 : -1)); // newest first
    const now = Date.now();
    // older than the minimum age go; and the cap holds even for younger ones
    names.forEach((x, i) => { if (i >= INBOX_BAD_KEEP || now - x.t > INBOX_BAD_MIN_AGE_MS) { try { fs.unlinkSync(path.join(bad, x.n)); } catch (_) {} } });
  } catch (_) {}
}

// Retry bookkeeping lives next to the inbox, so restarts neither reset it nor let transient errors quarantine.
const attemptsCache = new Map(); // dir -> { map: name -> { n, first }, loaded: true }
function attemptsFile(dir) { return path.join(dir, '.attempts'); }
function loadAttempts(dir) {
  let e = attemptsCache.get(dir);
  if (e) return e;
  e = { map: new Map() };
  try {
    const raw = JSON.parse(fs.readFileSync(attemptsFile(dir), 'utf8'));
    if (raw && typeof raw === 'object') for (const [k, v] of Object.entries(raw)) if (v && Number(v.first) > 0) e.map.set(k, { n: Math.max(0, Number(v.n) || 0), first: Number(v.first) });
  } catch (_) {}
  attemptsCache.set(dir, e);
  return e;
}
function saveAttempts(dir, e) {
  try {
    const obj = {};
    for (const [k, v] of e.map) obj[k] = v;
    if (!e.map.size) { try { fs.unlinkSync(attemptsFile(dir)); } catch (_) {} return; }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${attemptsFile(dir)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
    fs.renameSync(tmp, attemptsFile(dir));
  } catch (_) {}
}
/** Count one failed try for `name`; true when it has failed often enough AND long enough to be quarantined. */
function noteInboxAttempt(dir, name) {
  const e = loadAttempts(dir);
  const now = Date.now();
  const v = e.map.get(name) || { n: 0, first: now };
  v.n++;
  e.map.set(name, v);
  if (v.n === 1 || v.n % 10 === 0) saveAttempts(dir, e);
  return v.n >= INBOX_RETRY_ATTEMPTS && now - v.first >= INBOX_RETRY_MS;
}
function clearInboxAttempt(dir, name) {
  const e = loadAttempts(dir);
  if (e.map.delete(name)) saveAttempts(dir, e);
}

function moveToBad(dir, name) {
  try {
    const bad = path.join(dir, 'bad');
    fs.mkdirSync(bad, { recursive: true, mode: 0o700 });
    fs.renameSync(path.join(dir, name), path.join(bad, `${name}.${Date.now()}`));
  } catch (_) { try { fs.unlinkSync(path.join(dir, name)); } catch (_) {} }
  pruneBad(dir);
}

/** Delete temp files a crashed CLI left in the inbox (older than an hour). */
function sweepInboxTmp(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of names) {
    if (!name.endsWith('.tmp')) continue;
    const f = path.join(dir, name);
    try { const st = fs.lstatSync(f); if (st.isFile() && Date.now() - st.mtimeMs > INBOX_TMP_MAX_AGE_MS) fs.unlinkSync(f); } catch (_) {}
  }
}

function inboxNameTs(name) {
  const m = /-(\d{10,})(?:-\d+-[0-9a-f]+)?\.json$/.exec(name) || /-(\d+)(?:-\d+)?\.json$/.exec(name);
  return m ? Number(m[1]) : null;
}

/** `{ id, ts, pid, rand }` from `<id>-<ts>-<pid>-<session+seq>.json`, or null for an unusual name. */
function inboxNameParts(name) {
  const m = /^(.+)-(\d{10,})-(\d+)-([0-9a-f]+)\.json$/.exec(name);
  return m ? { id: idFromName(m[1]), ts: Number(m[2]), pid: Number(m[3]), rand: m[4] } : null;
}

function inboxCompare(a, b) {
  const ta = a.ts == null ? Infinity : a.ts; const tb = b.ts == null ? Infinity : b.ts;
  if (ta !== tb) return ta - tb;
  const pa = a.parts; const pb = b.parts;
  if (pa && pb) {
    if (pa.pid !== pb.pid) return pa.pid - pb.pid;
    if (pa.rand.length === 12 && pb.rand.length === 12 && pa.rand !== pb.rand) return pa.rand < pb.rand ? -1 : 1; // session, then write order
  }
  return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
}

/**
 * Read the inbox: [{ name, file, conv, inbox, ts }] oldest first, at most `max` (INBOX_MAX_PER_PASS) chats.
 * The names are ordered by (timestamp, process, write order) before the cap, and only the files that are
 * used are parsed. Files the caller already knows it must keep (`skipNames`, or a chat for which
 * `skipId(id)` is true: trashed, waiting) are passed over without counting toward the cap, so they can
 * never starve other chats. Bad files are moved aside when `quarantine` is set.
 */
function readInbox(dir, { quarantine = false, onlyId = null, max = INBOX_MAX_PER_PASS, skipId = null, skipNames = null } = {}) {
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  const cands = [];
  for (const name of names) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    if (skipNames && skipNames.has(name)) continue;
    const parts = inboxNameParts(name);
    if (onlyId && !(parts ? parts.id === onlyId : name.startsWith(`${idInName(onlyId)}-`))) continue;
    if (skipId && parts && skipId(parts.id)) continue;
    cands.push({ name, ts: inboxNameTs(name), parts });
  }
  cands.sort(inboxCompare);
  const out = [];
  for (const c of cands) {
    if (out.length >= max) break;
    const { name } = c;
    const file = path.join(dir, name);
    let st;
    try { st = fs.lstatSync(file); } catch (_) { continue; }
    const bad = () => { if (quarantine) moveToBad(dir, name); };
    if (!st.isFile()) { if (quarantine) { try { fs.unlinkSync(file); } catch (_) {} } continue; }
    if (st.size > INBOX_MAX_BYTES) { bad(); continue; }
    let conv;
    try { conv = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
      if (e instanceof SyntaxError) bad();
      continue; // a read error (busy, permissions) is not the file's fault: try again next time
    }
    if (!conv || typeof conv !== 'object' || !validConvId(conv.id) || !Array.isArray(conv.messages)) { bad(); continue; }
    let inbox = null;
    if (conv._inbox !== undefined) {
      const raw = conv._inbox;
      const b = raw && typeof raw === 'object' && raw.base && typeof raw.base === 'object' ? raw.base : null;
      if (b) inbox = { exists: Boolean(b.exists), count: Math.max(0, Math.floor(Number(b.count) || 0)), lastKey: String(b.lastKey || ''), headKey: String(b.headKey || ''), meta: b.meta && typeof b.meta === 'object' ? b.meta : {} };
      delete conv._inbox;
    }
    out.push({ name, file, conv, inbox, ts: c.ts != null ? c.ts : st.mtimeMs });
  }
  return out;
}

// ---- tombstones: ids of chats deleted for good (so a late CLI file cannot bring one back) -------
function readTombstones(inst) {
  try {
    const st = inst.db.prepare("SELECT value FROM meta WHERE key = 'tombstones' LIMIT 1");
    try {
      if (st.step()) { const v = JSON.parse(st.getAsObject().value); if (Array.isArray(v)) return v.map(String); }
    } finally { st.free(); }
  } catch (_) {}
  return [];
}
function addTombstone(inst, id) {
  try {
    const list = readTombstones(inst).filter((x) => x !== id);
    list.push(id);
    inst.db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('tombstones', ?)", [JSON.stringify(list.slice(-TOMBSTONE_MAX))]);
  } catch (_) {}
}

function removeTombstone(inst, id) {
  try {
    const list = readTombstones(inst);
    if (!list.includes(id)) return;
    inst.db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('tombstones', ?)", [JSON.stringify(list.filter((x) => x !== id))]);
  } catch (_) {}
}

/** Why an inbox file for this chat cannot be imported now: 'tombstone' (purged), 'trashed', or null. */
function inboxRefusal(inst, id) {
  if (readTombstones(inst).includes(id)) return 'tombstone';
  const have = savedConv(inst, id);
  return have && have.trashed ? 'trashed' : null;
}

/** The chat as saved, or null. */
function savedConv(inst, id) {
  const gs = inst.db.prepare('SELECT raw_json, deleted_at FROM conversations WHERE id = ? LIMIT 1');
  try {
    gs.bind([String(id)]);
    if (!gs.step()) return null;
    const row = gs.getAsObject();
    let conv = null;
    try { conv = JSON.parse(row.raw_json); } catch (_) {}
    if (!conv || typeof conv !== 'object' || !Array.isArray(conv.messages)) conv = null; // a row is there but unreadable
    return { conv, trashed: row.deleted_at != null };
  } finally { gs.free(); }
}

/**
 * Merge one inbox chat into `inst`'s database. `inbox` is the file's base (null for the old whole-chat
 * format). A chat the CLI created is added; a chat that was deleted for good or is in "Recently deleted"
 * is never brought back; for an existing chat only the messages the database lacks are appended, and (format
 * 2) only the fields the CLI changed from its base are applied. Returns { conv, appended, meta, isNew } when
 * something changed, else null.
 */
function mergeInboxConv(inst, inConv, inbox = null) {
  const id = String(inConv.id);
  if (readTombstones(inst).includes(id)) return null;
  const have = savedConv(inst, id);
  if (have && have.trashed) return null;
  if (have && !have.conv) throw new Error(`saved chat ${id} is unreadable`); // not "gone": keep the file, retry
  if (!have) {
    // No row and no tombstone. A file the CLI wrote for a chat it thought the app had (exists: true) is a
    // slice: the chat's first file is still pending or lost, so creating the chat from it would leave it
    // partial and out of order. Keep it; the CLI's next save sends the whole chat, which the slice then joins.
    if (inbox && inbox.exists) return { keep: true };
    applyUpsertToDb(inst, inConv, { force: true, inbox: true });
    return { conv: inConv, appended: [], meta: {}, isNew: true };
  }
  const ex = have.conv;
  const counts = new Map();
  for (const m of ex.messages) { const k = msgKey(m); counts.set(k, (counts.get(k) || 0) + 1); }
  const extra = [];
  for (const m of inConv.messages) {
    const k = msgKey(m);
    const n = counts.get(k) || 0;
    if (n > 0) counts.set(k, n - 1); else extra.push(m);
  }
  if (!inbox) { // old whole-chat file
    const inNewer = Number(inConv.updatedAt || 0) > Number(ex.updatedAt || 0);
    if (!extra.length && !inNewer) return null;
    const merged = {
      ...(inNewer ? { ...ex, ...inConv } : { ...inConv, ...ex }),
      messages: [...ex.messages, ...extra],
      updatedAt: Math.max(Number(ex.updatedAt || 0), Number(inConv.updatedAt || 0)) || Date.now(),
    };
    applyUpsertToDb(inst, merged, { force: true, inbox: true });
    return { conv: merged, appended: extra, meta: {}, isNew: false };
  }
  const meta = {};
  for (const k of Object.keys(inConv)) {
    if (INBOX_SKIP_META.has(k)) continue;
    // A chat the CLI created (base.exists false) that the app already has: the app may have edited the
    // fields since the first file, so only fields the app's copy lacks are taken.
    if (!inbox.exists && ex[k] !== undefined) continue;
    if (inbox.meta[k] !== undefined && inbox.meta[k] === metaHash(inConv[k])) continue; // not changed by the CLI
    if (JSON.stringify(ex[k]) === JSON.stringify(inConv[k])) continue;
    meta[k] = inConv[k];
  }
  if (!extra.length && !Object.keys(meta).length) return null;
  const merged = {
    ...ex,
    ...meta,
    messages: extra.length ? [...ex.messages, ...extra] : ex.messages,
    updatedAt: Math.max(Number(ex.updatedAt || 0), extra.length ? Number(inConv.updatedAt || 0) : 0) || Date.now(),
  };
  applyUpsertToDb(inst, merged, { force: true, inbox: true });
  return { conv: merged, appended: extra, meta, isNew: false };
}

/** Owner side: import and delete every inbox file. Returns how many chats were imported. */
// The app sets this so an imported CLI chat shows in open windows at once (main.js broadcasts it). It is
// called once per pass with one entry per chat: { id, title, updatedAt, appended, meta, conv? } (`conv` only
// for a chat that is new to the app).
let inboxListener = null;
function setInboxListener(fn) { inboxListener = typeof fn === 'function' ? fn : null; }

function importInboxInto(inst) {
  if (!inst || !inst.db || readOnlyProcess || inst.readOnly) return 0;
  const dir = inboxDirFor(inst.dbPath);
  sweepInboxTmp(dir);
  let n = 0;
  const byId = new Map();
  const blocked = new Set();
  const skipIds = new Set(); // chats whose files stay for now (trashed, failing): never count toward the pass cap
  const skipNames = new Set(); // files already looked at in this call and kept
  let handled = 0; // files imported or dropped this call: only these count toward the cap
  for (let round = 0; round < 50 && handled < INBOX_MAX_PER_PASS; round++) {
    const files = readInbox(dir, { quarantine: true, max: INBOX_MAX_PER_PASS - handled, skipNames, skipId: (id) => skipIds.has(id) });
    if (!files.length) break;
    for (const f of files) {
      if (!inst.db) break; // closed meanwhile: the rest stays for the next owner
      const id = String(f.conv.id);
      skipNames.add(f.name);
      if (blocked.has(id)) continue; // an earlier file of this chat failed: keep the order
      try {
        const refusal = inboxRefusal(inst, id);
        if (refusal === 'trashed') { blocked.add(id); skipIds.add(id); continue; } // keep it: imported if restored, dropped when the purge tombstones the id
        if (refusal === 'tombstone') {
          try { console.warn(`[session-db] inbox file ${f.name} refused: chat was deleted for good; moved to bad/`); } catch (_) {}
          clearInboxAttempt(dir, f.name);
          moveToBad(dir, f.name);
          handled++;
          continue;
        }
        const r = mergeInboxConv(inst, f.conv, f.inbox);
        if (r && r.keep) {
          // A slice for a chat the app does not have yet: keep it (it never blocks other chats or files).
          if (noteInboxAttempt(dir, f.name)) { clearInboxAttempt(dir, f.name); moveToBad(dir, f.name); handled++; }
          continue;
        }
        if (r) {
          appendWalFrame(inst, { op: 'upsert_conv', conv: r.conv });
          n++;
          let e = byId.get(id);
          if (!e) { e = { id, title: '', updatedAt: 0, appended: [], meta: {}, isNew: false }; byId.set(id, e); }
          e.title = r.conv.title; e.updatedAt = r.conv.updatedAt;
          e.appended.push(...r.appended);
          Object.assign(e.meta, r.meta);
          if (r.isNew) e.isNew = true;
          if (e.isNew) e.conv = r.conv;
        }
        clearInboxAttempt(dir, f.name);
        try { fs.unlinkSync(f.file); } catch (_) {}
        handled++;
      } catch (_) {
        blocked.add(id); skipIds.add(id);
        if (noteInboxAttempt(dir, f.name)) { clearInboxAttempt(dir, f.name); moveToBad(dir, f.name); handled++; }
      }
    }
  }
  try { // forget retry records of files that are gone
    const e = loadAttempts(dir);
    if (e.map.size) {
      const present = new Set(fs.readdirSync(dir));
      let changed = false;
      for (const k of [...e.map.keys()]) if (!present.has(k)) { e.map.delete(k); changed = true; }
      if (changed) saveAttempts(dir, e);
    }
  } catch (_) {}
  if (byId.size && inboxListener) {
    const list = [...byId.values()].map((e) => (e.isNew ? e : { id: e.id, title: e.title, updatedAt: e.updatedAt, appended: e.appended, meta: e.meta }));
    try { inboxListener(list); } catch (_) {}
  }
  return n;
}

/** CLI side: this chat's not-yet-imported inbox copies, oldest first. */
function readInboxChats(id, dbPath) {
  return readInbox(inboxDirFor(dbPath), { onlyId: String(id) }).filter((f) => String(f.conv.id) === String(id));
}

async function importCliInbox(opts = {}) {
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  return { ok: true, imported: importInboxInto(inst) };
}

/**
 * CLI side: a private, read-only, in-memory copy of the database (file plus its log, plus this home's
 * not-yet-imported inbox chats). Never writes anything and is not shared with the process's open instances.
 */
async function openReadOnlySnapshot(dbPath = DEFAULT_DB_PATH) {
  const resolved = path.resolve(dbPath || DEFAULT_DB_PATH);
  const SQL = await getSqlJs();
  // The inbox first, then the log, then the database: the app imports a file and then deletes it, so a file
  // read first is never missing from what is read after it (the merge is idempotent if both have it).
  const inboxFiles = readInbox(inboxDirFor(resolved), { max: INBOX_SNAPSHOT_MAX });
  // Lines are read now (a checkpoint between the two reads only repeats frames) and applied after the schema.
  const walLines = [];
  forEachWalLine(walPathFor(resolved), (line) => walLines.push(line));
  let buf = null;
  let db = null;
  if (SQL.rust) try { db = SQL.Database.open(resolved); } catch (_) {}
  if (!SQL.rust) try { buf = fs.readFileSync(resolved); } catch (_) {}
  if (!db) db = buf ? new SQL.Database(buf) : new SQL.Database();
  const inst = { db, SQL, dbPath: resolved, walPath: walPathFor(resolved), readOnly: true, hasFts5: false, dirty: false, walFrames: 0 };
  prepareSchema(db); // in memory only
  for (const t of walLines) {
    try { applyFrame(inst, JSON.parse(t)); } catch (_) {}
  }
  const seen = new Set(inboxFiles.map((f) => f.name));
  const trashedIds = new Set();
  const mergeAll = (list) => {
    for (const f of list) {
      const id = String(f.conv.id);
      try { if (inboxRefusal(inst, id) === 'trashed') trashedIds.add(id); } catch (_) {}
      try { mergeInboxConv(inst, f.conv, f.inbox); } catch (_) {}
    }
  };
  mergeAll(inboxFiles);
  // A full first batch may hold files kept for trashed chats: read on past them (the inbox is read again
  // after the database here, which can only make this copy a little stale, never wrong).
  for (let round = 0; round < 20 && seen.size >= INBOX_SNAPSHOT_MAX; round++) {
    const more = readInbox(inboxDirFor(resolved), { max: INBOX_SNAPSHOT_MAX, skipNames: seen, skipId: (id) => trashedIds.has(id) });
    if (!more.length) break;
    for (const f of more) seen.add(f.name);
    mergeAll(more);
    if (more.length < INBOX_SNAPSHOT_MAX) break;
  }
  return {
    close() { try { db.close(); } catch (_) {} },
    async listConversations(o = {}) { return queryList(inst, o); },
    async getConversation(id) { return queryGet(inst, id); },
    async conversationExists(id) { return queryExists(inst, id); },
  };
}

/** Automatic checkpoint: serialize now, write in the background, keep the WAL if it grew meanwhile. */
function autoCheckpoint(inst, force = false) {
  if (!inst || !inst.db || inst.checkpointing || readOnlyProcess || inst.readOnly) return false;
  const since = Date.now() - (inst.lastCheckpointAt || 0);
  if (!force && inst.lastCheckpointAt && since < MIN_AUTO_CHECKPOINT_GAP_MS) {
    if (inst.idleTimer) clearTimeout(inst.idleTimer);
    inst.idleTimer = setTimeout(() => { inst.idleTimer = null; try { autoCheckpoint(inst); } catch (_) {} }, MIN_AUTO_CHECKPOINT_GAP_MS - since);
    if (inst.idleTimer.unref) inst.idleTimer.unref();
    return false;
  }
  if (inst.idleTimer) { clearTimeout(inst.idleTimer); inst.idleTimer = null; }
  mendWal(inst); // before the log is measured: what is cut off later must lie behind that point
  let data;
  try { data = inst.db.rust ? inst.db.snapshot() : Buffer.from(inst.db.export()); } catch (_) { return false; }
  const gen = inst.ckptGen = (inst.ckptGen || 0) + 1;
  const framesAtExport = inst.walFrames || 0;
  const bytesAtExport = walFileSize(inst); // appends are synchronous on this thread: nothing lands in between
  inst.checkpointing = true;
  inst.lastCheckpointAt = Date.now();
  const tmp = `${inst.dbPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 7)}`;
  try { ensureDir(path.dirname(inst.dbPath)); } catch (_) {}
  // Hunt 53: a plain writeFile left the bytes in the page cache; after the rename the WAL was emptied, so a
  // power loss could truncate the new database with the log already gone. fsync the file, then the directory.
  (inst.db.rust ? data.writeTo(tmp) : writeFileDurableAsync(tmp, data))
    .then(() => {
      if (inst.ckptGen !== gen) { try { fs.unlinkSync(tmp); } catch (_) {} return; } // a newer checkpoint won
      fs.renameSync(tmp, inst.dbPath);
      fsyncDirSync(path.dirname(inst.dbPath));
      try { fs.chmodSync(inst.dbPath, 0o600); } catch (_) {}
      if (inst.walReplayFailed) return; // keep the whole log for the next start's replay
      if ((inst.walFrames || 0) === framesAtExport) {
        try { if (fs.existsSync(inst.walPath)) fs.writeFileSync(inst.walPath, '', { encoding: 'utf8', mode: 0o600 }); } catch (_) {}
        inst.walFrames = 0;
        inst.walBytes = 0;
        inst.dirty = false;
      } else {
        // Frames written meanwhile: keep only those (the bytes past the export point), so a chat saved
        // without pause still lets the log shrink.
        keepWalTail(inst, bytesAtExport, framesAtExport);
      }
    })
    .catch(() => { try { fs.unlinkSync(tmp); } catch (_) {} })
    .finally(() => { inst.checkpointing = false; });
  return true;
}

/** Replace the log with its bytes from `offset` on (the frames appended after a background export). */
function keepWalTail(inst, offset, framesBefore) {
  const tmp = `${inst.walPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 7)}`;
  let fdIn;
  let fdOut;
  try {
    const size = walFileSize(inst);
    if (!(offset > 0) || offset > size) return;
    fdIn = fs.openSync(inst.walPath, 'r');
    fdOut = fs.openSync(tmp, 'w', 0o600);
    const buf = Buffer.alloc(WAL_READ_CHUNK);
    let pos = offset;
    while (pos < size) {
      const n = fs.readSync(fdIn, buf, 0, Math.min(buf.length, size - pos), pos);
      if (n <= 0) break;
      let off = 0;
      while (off < n) off += fs.writeSync(fdOut, buf, off, n - off);
      pos += n;
    }
    try { fs.fsyncSync(fdOut); } catch (_) {}
    fs.closeSync(fdOut); fdOut = undefined;
    fs.closeSync(fdIn); fdIn = undefined;
    fs.renameSync(tmp, inst.walPath);
    inst.walBytes = size - offset;
    inst.walFrames = Math.max(0, (inst.walFrames || 0) - (framesBefore || 0));
  } catch (_) {
    try { fs.unlinkSync(tmp); } catch (_) {} // the whole log stays: replaying old frames is harmless
  } finally {
    if (fdOut !== undefined) { try { fs.closeSync(fdOut); } catch (_) {} }
    if (fdIn !== undefined) { try { fs.closeSync(fdIn); } catch (_) {} }
  }
}

/**
 * Hunt 45: a crash can leave the log ending in a torn line with no newline; the next appended frame would be
 * glued onto it and lost on replay. A complete last frame just gets its newline; a torn one is cut off.
 */
function repairWalTail(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r+');
    const size = fs.fstatSync(fd).size;
    if (!size) return true;
    const one = Buffer.alloc(1);
    fs.readSync(fd, one, 0, 1, size - 1);
    if (one[0] === 0x0a) return true;
    // Find the last newline, reading backwards in chunks.
    const CH = 65536;
    let pos = size;
    let cut = 0;
    const buf = Buffer.alloc(CH);
    while (pos > 0) {
      const n = Math.min(CH, pos);
      pos -= n;
      fs.readSync(fd, buf, 0, n, pos);
      const i = buf.subarray(0, n).lastIndexOf(0x0a);
      if (i >= 0) { cut = pos + i + 1; break; }
    }
    const tailLen = size - cut;
    let complete = false;
    if (tailLen > 0 && tailLen <= 64 * 1024 * 1024) {
      const tail = Buffer.alloc(tailLen);
      fs.readSync(fd, tail, 0, tailLen, cut);
      try { JSON.parse(tail.toString('utf8')); complete = true; } catch (_) {}
    }
    if (complete) fs.writeSync(fd, '\n', size);
    else fs.ftruncateSync(fd, cut);
    return true;
  } catch (_) { return false; /* best effort: replay still skips a bad line */ } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {}
  }
}

/** A disk that got full in the middle of a frame leaves half a line; the next frame must not be glued to it. */
function mendWal(inst) {
  if (inst.walTorn && repairWalTail(inst.walPath)) inst.walTorn = false;
}

function replayWal(inst) {
  if (!inst || !inst.walPath || !fs.existsSync(inst.walPath)) return 0;
  if (!readOnlyProcess && !inst.readOnly) repairWalTail(inst.walPath);
  let replayed = 0;
  const res = forEachWalLine(inst.walPath, (line) => {
    let frame;
    try { frame = JSON.parse(line); } catch (_) { return; } // ignore truncated/corrupt tail safely
    if (applyFrame(inst, frame)) replayed++;
  });
  // A replay that could not read the whole log must never be followed by a truncation: the frames it did
  // not reach would be lost (a WAL past ~512 MB once threw here and the next checkpoint emptied it).
  if (!res.ok) inst.walReplayFailed = true;
  inst.walBytes = walFileSize(inst);
  if (replayed > 0) checkpointInstance(inst);
  return replayed;
}

function appendWalFrame(inst, frame, opts = {}) {
  if (readOnlyProcess || inst.readOnly) return; // in-memory only: the app owns the log
  ensureDir(path.dirname(inst.walPath));
  const payload = JSON.stringify({ v: 1, ts: Date.now(), ...frame }) + '\n';
  mendWal(inst);
  // (a half line that could not be cut off gets its end here: the replay skips it)
  try { fs.appendFileSync(inst.walPath, inst.walTorn ? `\n${payload}` : payload, { encoding: 'utf8', mode: 0o600 }); } catch (e) { inst.walTorn = true; throw e; }
  inst.walTorn = false;
  try { fs.chmodSync(inst.walPath, 0o600); } catch (_) {}
  inst.walFrames = (inst.walFrames || 0) + 1;
  inst.walBytes = (inst.walBytes || 0) + Buffer.byteLength(payload);

  const threshold = Number(opts.checkpointThreshold || inst.checkpointThreshold || DEFAULT_WAL_CHECKPOINT_THRESHOLD);
  const idleMs = Number(opts.idleMs != null ? opts.idleMs : inst.idleMs);
  if (opts.checkpointNow === true) {
    checkpointInstance(inst);
    return;
  }
  // A caller that set its own small limits (tests, tools) keeps the old synchronous behaviour.
  const custom = Boolean(opts.checkpointThreshold || opts.idleMs != null || inst.customLimits);
  // Size limit, whatever the frame count and the 5-minute gap say (a log kept for a failed replay cannot
  // shrink, so it does not force checkpoints).
  const walMax = Number(inst.walMaxBytes) > 0 ? Number(inst.walMaxBytes) : HARD_WAL_BYTES;
  if (!inst.walReplayFailed && inst.walBytes >= walMax) {
    if (custom || inst.walBytes >= walMax * 4) { checkpointInstance(inst); return; }
    if (autoCheckpoint(inst, true)) return;
  }
  if (inst.walFrames >= threshold) {
    if (custom) { checkpointInstance(inst); return; }
    if (autoCheckpoint(inst, inst.walFrames >= HARD_WAL_FRAMES)) return;
    if (inst.idleTimer) return; // autoCheckpoint scheduled the next one
  }
  if (inst.idleTimer) clearTimeout(inst.idleTimer);
  inst.idleTimer = setTimeout(() => {
    inst.idleTimer = null;
    try { if (custom) checkpointInstance(inst); else autoCheckpoint(inst); } catch (_) {}
  }, Number.isFinite(idleMs) && idleMs >= 10 ? idleMs : DEFAULT_WAL_IDLE_MS);
  if (inst.idleTimer.unref) inst.idleTimer.unref();
}

function prepareSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT,
      cwd TEXT,
      model TEXT,
      pinned INTEGER DEFAULT 0,
      archived INTEGER DEFAULT 0,
      created_at INTEGER,
      updated_at INTEGER,
      raw_json TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conv_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      role TEXT,
      content TEXT,
      tool_traces_json TEXT,
      created_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conv_id, idx);
    CREATE INDEX IF NOT EXISTS idx_convs_updated ON conversations(updated_at DESC);
    CREATE TABLE IF NOT EXISTS message_tokens (
      token TEXT NOT NULL,
      conv_id TEXT NOT NULL,
      msg_id TEXT NOT NULL,
      title TEXT,
      snippet TEXT,
      tf INTEGER NOT NULL DEFAULT 1,
      doc_len INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_message_tokens_tok ON message_tokens(token);
    CREATE INDEX IF NOT EXISTS idx_message_tokens_conv ON message_tokens(conv_id);
  `);
  ensureTokenColumns(db);
  ensureTrashColumn(db);

  let hasFts5 = false;
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(msg_id UNINDEXED, conv_id UNINDEXED, title, content);`);
    hasFts5 = true;
  } catch (_) {
    hasFts5 = false;
  }
  return hasFts5;
}

// In-flight opens by path: two first calls at once must share one instance, or writes through the
// orphan are lost at the next checkpoint (12 Dec 2026 hunt).
const opening = new Map();

async function openInstance(dbPath = DEFAULT_DB_PATH, opts = {}) {
  const resolved = path.resolve(dbPath || DEFAULT_DB_PATH);
  if (instances.has(resolved)) {
    const existing = instances.get(resolved);
    if (opts.checkpointThreshold) existing.checkpointThreshold = Number(opts.checkpointThreshold);
    if (opts.idleMs != null) existing.idleMs = Number(opts.idleMs);
    return existing;
  }
  if (opening.has(resolved)) {
    const inst = await opening.get(resolved);
    if (opts.checkpointThreshold) inst.checkpointThreshold = Number(opts.checkpointThreshold);
    if (opts.idleMs != null) inst.idleMs = Number(opts.idleMs);
    return inst;
  }
  const p = openInstanceFresh(resolved, opts);
  opening.set(resolved, p);
  try { return await p; } finally { opening.delete(resolved); }
}

/** The database file in memory; a new one when there is none. */
function readDatabase(SQL, file) {
  if (SQL.rust) return SQL.Database.open(file);
  const buf = fs.existsSync(file) ? fs.readFileSync(file) : null;
  return buf ? new SQL.Database(buf) : new SQL.Database();
}

// The app is the only writer, and each copy keeps the whole database in memory: the one that saves last would undo the
// chats of the other. In the Rust version (only there; docs/RUST-PORT.md lists who opens the file) the writer holds a
// lock that the system takes back when it ends. A copy that is just quitting is waited for; after that, opening fails,
// and the window keeps its chats and tries again with the next save.
const OWNER_WAIT_MS = 10_000;
let refusedAt = 0;
async function becomeOwner(dbPath, opts) {
  const native = require('./native/db');
  const file = `${dbPath}.writer`; // (not .lock: a version of before 13 Dec 2026 may have read that name as "in use")
  const wait = opts.ownerWaitMs != null ? Number(opts.ownerWaitMs) : (Date.now() - refusedAt < 60_000 ? 0 : OWNER_WAIT_MS);
  for (const until = Date.now() + wait; ;) {
    const r = native.lock(file);
    if (r.none) try { require('./debug-logger').record('warn', 'db', 'no-lock', { why: r.none }); } catch (_) {} // a drive that knows no locks: as before
    if (r.held) return () => native.unlock(file);
    if (Date.now() >= until) {
      refusedAt = Date.now();
      try { require('./debug-logger').record('error', 'db', 'in-use', { by: r.by }); } catch (_) {}
      throw Object.assign(new Error(`Your chats are open in another copy of Akron Code${r.by ? ` (process ${r.by})` : ''}. Quit that one first; nothing was changed.`), { code: 'EDBINUSE' });
    }
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function openInstanceFresh(resolved, opts = {}) {

  registerExitHook();
  const SQL = await getSqlJs();
  if (!readOnlyProcess) ensureDir(path.dirname(resolved));
  const release = readOnlyProcess || !SQL.rust ? () => {} : await becomeOwner(resolved, opts);
  try { return openOwned(SQL, resolved, opts, release); } catch (e) { if (!instances.has(resolved)) release(); throw e; }
}

function openOwned(SQL, resolved, opts, release) {
  if (!readOnlyProcess) sweepStaleTmp(resolved);
  const db = readDatabase(SQL, resolved);

  let hasFts5;
  try { hasFts5 = prepareSchema(db); } catch (e) { try { db.close(); } catch (_) {} throw e; } // a damaged file: it stays as it is

  const inst = {
    db,
    SQL,
    dbPath: resolved,
    walPath: walPathFor(resolved),
    hasFts5,
    dirty: false,
    walFrames: 0,
    idleTimer: null,
    checkpointThreshold: Number(opts.checkpointThreshold || DEFAULT_WAL_CHECKPOINT_THRESHOLD),
    idleMs: opts.idleMs != null ? Number(opts.idleMs) : DEFAULT_WAL_IDLE_MS,
    customLimits: Boolean(opts.checkpointThreshold || opts.idleMs != null), // tests and tools that ask for their own limits keep synchronous checkpoints
    walBytes: 0,
    walMaxBytes: Number(opts.walMaxBytes) > 0 ? Number(opts.walMaxBytes) : HARD_WAL_BYTES,
    walReplayFailed: false,
    release,
  };
  instances.set(resolved, inst);
  replayWal(inst);
  if (!readOnlyProcess) {
    try { importInboxInto(inst); } catch (_) {}
    inst.inboxTimer = setInterval(() => { try { importInboxInto(inst); } catch (_) {} }, INBOX_POLL_MS);
    if (inst.inboxTimer.unref) inst.inboxTimer.unref();
  }
  return inst;
}

function saveAtomic(inst) {
  return checkpointInstance(inst);
}

async function initSessionDb(opts = {}) {
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  if (!fs.existsSync(inst.dbPath)) checkpointInstance(inst);
  return { ok: true, dbPath: inst.dbPath, walPath: inst.walPath, fts5: inst.hasFts5 };
}

async function upsertConversation(conv, opts = {}) {
  if (!conv || !conv.id) return { ok: false, error: 'Conversation id required.' };
  if (!validConvId(conv.id)) return { ok: false, error: BAD_ID };
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const res = applyUpsertToDb(inst, conv, { force: opts.force === true });
  if (res && res.kept) return { ok: true, id: String(conv.id), kept: res.kept };
  if (opts.deferSave !== true) {
    appendWalFrame(inst, { op: 'upsert_conv', conv }, opts);
  }
  return { ok: true, id: String(conv.id), walFrames: inst.walFrames };
}

/**
 * Folder names chats used before re-hunt 43 (`cli:abc` and `cli_abc` shared one), for every saved chat
 * except `skip`: a deleted chat's old folder is removed only when no other chat maps to it.
 */
function legacyFolderNames(inst, skip) {
  const ca = require('./compaction-archive');
  const names = new Set();
  const st = inst.db.prepare('SELECT id FROM conversations');
  try {
    while (st.step()) {
      const id = String(st.getAsObject().id);
      if (!skip.has(id)) names.add(ca.legacySafeId(id));
    }
  } finally { st.free(); }
  return names;
}

function removeFilesFor(inst, cids) {
  const ca = require('./compaction-archive');
  let others = null;
  for (const cid of cids) {
    if (!validConvId(cid)) continue;
    let legacyShared = true;
    try {
      if (ca.legacySafeId(cid) !== ca.safeId(cid)) {
        if (!others) others = legacyFolderNames(inst, new Set(cids));
        legacyShared = others.has(ca.legacySafeId(cid));
      }
    } catch (_) { legacyShared = true; }
    try { ca.removeChatFiles(cid, { legacyShared }); } catch (_) {}
    // Hunt 58: the pictures saved for the CLI agents (attachments/<chat>) go with the chat too.
    try { require('./cli-images').removeChat(cid); } catch (_) {}
    // Hunt 43: its file checkpoints (copies of the user's files) and its compaction archive (the full message
    // history) go too. A checkpoint folder another saved chat's id also maps to (`a:b` and `a__b`) is kept.
    try {
      const ck = require('./checkpoints');
      let shared = false;
      if (ck.safeSeg(cid, 'default') !== cid) {
        const skip = new Set(cids);
        const st = inst.db.prepare('SELECT id FROM conversations');
        try {
          while (st.step()) {
            const other = String(st.getAsObject().id);
            if (!skip.has(other) && ck.safeSeg(other, 'default') === ck.safeSeg(cid, 'default')) { shared = true; break; }
          }
        } finally { st.free(); }
      }
      if (!shared) ck.removeConversation(cid);
    } catch (_) {}
    try { require('./chat-archive').removeRegistered(cid); } catch (_) {}
  }
}

async function deleteConversation(id, opts = {}) {
  if (!id) return { ok: false, error: 'id required' };
  if (!validConvId(id)) return { ok: false, error: BAD_ID };
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const cid = String(id);
  applyDeleteToDb(inst, cid);
  appendWalFrame(inst, { op: 'delete_conv', id: cid }, opts);
  // Its saved turns, run logs and pictures go with it (a test with its own database keeps files).
  if (!opts.dbPath || opts.removeFiles) removeFilesFor(inst, [cid]);
  return { ok: true, id: cid };
}

async function pinConversation(id, pinned = true, opts = {}) {
  if (!id) return { ok: false, error: 'id required' };
  if (!validConvId(id)) return { ok: false, error: BAD_ID };
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const cid = String(id);
  applyFlagToDb(inst, cid, 'pinned', Boolean(pinned));
  appendWalFrame(inst, { op: 'pin_conv', id: cid, pinned: Boolean(pinned) }, opts);
  return { ok: true, id: cid, pinned: Boolean(pinned) };
}

async function archiveConversation(id, archived = true, opts = {}) {
  if (!id) return { ok: false, error: 'id required' };
  if (!validConvId(id)) return { ok: false, error: BAD_ID };
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const cid = String(id);
  applyFlagToDb(inst, cid, 'archived', Boolean(archived));
  appendWalFrame(inst, { op: 'archive_conv', id: cid, archived: Boolean(archived) }, opts);
  return { ok: true, id: cid, archived: Boolean(archived) };
}

/**
 * Move a chat to "Recently deleted". `conv` (the window's full copy) is saved first, so a chat the
 * database had not caught up with is kept whole.
 */
async function trashConversation(id, conv = null, opts = {}) {
  if (!id) return { ok: false, error: 'id required' };
  if (!validConvId(id)) return { ok: false, error: BAD_ID };
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const cid = String(id);
  const full = conv && typeof conv === 'object' && String(conv.id) === cid ? conv : null;
  const at = Number(opts.now) || Date.now();
  const used = applyTrashToDb(inst, cid, at, full);
  appendWalFrame(inst, full && used ? { op: 'trash_conv', id: cid, at, conv: full } : { op: 'trash_conv', id: cid, at }, opts);
  return { ok: true, id: cid, deletedAt: at };
}

async function restoreConversation(id, opts = {}) {
  if (!id) return { ok: false, error: 'id required' };
  if (!validConvId(id)) return { ok: false, error: BAD_ID };
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const conv = applyRestoreToDb(inst, String(id));
  if (!conv) return { ok: false, error: 'Not in Recently deleted.' };
  appendWalFrame(inst, { op: 'restore_conv', id: String(id) }, opts);
  return { ok: true, id: String(id), conv };
}

async function listTrash(opts = {}) {
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const stmt = inst.db.prepare('SELECT id, title, cwd, model, updated_at, deleted_at, length(raw_json) AS size FROM conversations WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 2000');
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  const keep = Number(opts.keepMs) || TRASH_KEEP_MS;
  return rows.map((r) => ({ ...r, purgeAt: Number(r.deleted_at) + keep }));
}

/** Delete for good: chats deleted more than 30 days ago (or every one with `all`). */
async function purgeTrash(opts = {}) {
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const cutoff = opts.all ? Infinity : (Number(opts.now) || Date.now()) - (Number(opts.keepMs) || TRASH_KEEP_MS);
  // Its own query, with no row limit: listTrash shows the newest 2000 only, and reusing it left the oldest
  // chats in "Recently deleted" for ever once more than 2000 were there (re-hunt 43).
  const wanted = Array.isArray(opts.ids) ? new Set(opts.ids.map(String)) : null;
  const ids = [];
  const stmt = Number.isFinite(cutoff)
    ? inst.db.prepare('SELECT id FROM conversations WHERE deleted_at IS NOT NULL AND deleted_at <= ? ORDER BY deleted_at ASC')
    : inst.db.prepare('SELECT id FROM conversations WHERE deleted_at IS NOT NULL ORDER BY deleted_at ASC');
  try {
    if (Number.isFinite(cutoff)) stmt.bind([cutoff]);
    while (stmt.step()) {
      const id = String(stmt.getAsObject().id);
      if (!wanted || wanted.has(id)) ids.push(id);
    }
  } finally { stmt.free(); }
  for (const cid of ids) {
    applyDeleteToDb(inst, cid);
    appendWalFrame(inst, { op: 'delete_conv', id: cid }, opts);
  }
  // Their saved turns and pictures go too (plan item 45); a test with its own database keeps files.
  if (!opts.dbPath || opts.removeFiles) removeFilesFor(inst, ids);
  return { ok: true, purged: ids.length, ids };
}

function queryList(inst, opts = {}) {
  const limit = Math.min(Math.max(1, Number(opts.limit) || 200), 1000);
  const stmt = inst.db.prepare('SELECT id, title, cwd, model, pinned, archived, created_at, updated_at FROM conversations WHERE deleted_at IS NULL ORDER BY pinned DESC, updated_at DESC LIMIT ?');
  const rows = [];
  stmt.bind([limit]);
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

async function listConversations(opts = {}) {
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  return queryList(inst, opts);
}

/** Chats changed after `sinceMs`, oldest first, at most `limit` (sync walks them in batches).
 *  With `opts.afterId` the page is keyset-ordered by (time, id) and starts after that exact row, so
 *  any number of chats sharing one timestamp are still reached; without it, strictly newer chats. */
async function listChangedSince(sinceMs, opts = {}) {
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const limit = Math.min(Math.max(1, Number(opts.limit) || 200), 1000);
  const ts = 'MAX(updated_at, COALESCE(meta_changed_at, 0))';
  const since = Number(sinceMs) || 0;
  const afterId = opts.afterId != null && opts.afterId !== '' ? String(opts.afterId) : null;
  const where = afterId == null ? `${ts} > ?` : `(${ts} > ? OR (${ts} = ? AND id > ?))`;
  const stmt = inst.db.prepare(`SELECT id, ${ts} AS updated_at FROM conversations WHERE deleted_at IS NULL AND ${where} ORDER BY 2 ASC, id ASC LIMIT ?`);
  const rows = [];
  stmt.bind(afterId == null ? [since, limit] : [since, since, afterId, limit]);
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function queryGet(inst, id) {
  const stmt = inst.db.prepare('SELECT raw_json FROM conversations WHERE id = ? LIMIT 1');
  stmt.bind([String(id)]);
  let row = null;
  if (stmt.step()) {
    const obj = stmt.getAsObject();
    try { row = JSON.parse(obj.raw_json); } catch (_) { row = null; }
  }
  stmt.free();
  return row;
}

async function getConversation(id, opts = {}) {
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  return queryGet(inst, id);
}

/**
 * Is chat `id` in the saved history and NOT in "Recently deleted"? getConversation() also returns a
 * deleted chat's saved copy (Restore needs it), so "does this chat still exist" asks here instead.
 */
async function conversationExists(id, opts = {}) {
  if (!id) return false;
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts); // adds deleted_at on open
  return queryExists(inst, id);
}

function queryExists(inst, id) {
  const stmt = inst.db.prepare('SELECT 1 FROM conversations WHERE id = ? AND deleted_at IS NULL LIMIT 1');
  stmt.bind([String(id)]);
  const found = stmt.step();
  stmt.free();
  return found;
}

/** Is chat `id` in "Recently deleted"? */
async function isTrashed(id, opts = {}) {
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const stmt = inst.db.prepare('SELECT 1 FROM conversations WHERE id = ? AND deleted_at IS NOT NULL LIMIT 1');
  stmt.bind([String(id)]);
  const found = stmt.step();
  stmt.free();
  return found;
}

async function migrateFromLocalStorage(convsArray, opts = {}) {
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);
  const list = Array.isArray(convsArray) ? convsArray : [];
  // Done once: a later window start must not push its (possibly stub or stale) localStorage copy again.
  const ms = inst.db.prepare("SELECT 1 FROM meta WHERE key = 'migrated_v1' LIMIT 1");
  let done = false;
  try { done = ms.step(); } finally { ms.free(); }
  if (done) return { ok: true, migrated: 0, skipped: 'done', total: list.length, dbPath: inst.dbPath };
  let migrated = 0;
  let processed = 0;
  for (const c of list) {
    if (!c || !c.id || c.slim) continue;
    processed++;
    // An existing row is replaced only by a strictly newer copy that is not shorter.
    const gs = inst.db.prepare('SELECT updated_at, raw_json FROM conversations WHERE id = ? LIMIT 1');
    let old = null;
    try { gs.bind([String(c.id)]); if (gs.step()) old = gs.getAsObject(); } finally { gs.free(); }
    if (old) {
      let oldLen = 0;
      try { const o = JSON.parse(old.raw_json); oldLen = Array.isArray(o && o.messages) ? o.messages.length : 0; } catch (_) {}
      const newLen = Array.isArray(c.messages) ? c.messages.length : 0;
      if (!(Number(c.updatedAt || 0) > Number(old.updated_at || 0) && newLen >= oldLen)) continue;
    }
    const r = await upsertConversation(c, { dbPath: inst.dbPath, deferSave: true });
    if (r && r.ok && !r.kept) migrated++;
  }
  // Hunt 45: the marker means "localStorage was imported". An empty list or one with only slim stubs
  // imported nothing, so a later start with real chats must still migrate.
  if (!processed) return { ok: true, migrated: 0, skipped: 'nothing', total: list.length, dbPath: inst.dbPath };
  inst.db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('migrated_v1', ?)", [String(Date.now())]);
  checkpointInstance(inst);
  return { ok: true, migrated, total: list.length, dbPath: inst.dbPath };
}

/**
 * Full-text search across conversations using Okapi BM25 (k1=1.5, b=0.75) +
 * optional FTS5 + exact-phrase, title, and recency tie-break boosts.
 */
async function searchMessages(query, opts = {}) {
  // Hunt 45: a failing query (oversized, odd tokens) answers "no hits", never an IPC error.
  try { return await searchMessagesImpl(query, opts); } catch (_) { return []; }
}
async function searchMessagesImpl(query, opts = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const limit = Math.min(Math.max(1, Number(opts.limit) || 30), 100);
  const inst = await openInstance(opts.dbPath || DEFAULT_DB_PATH, opts);

  const byKey = new Map();

  // Load conversation titles + updated_at for title & recency tie-breaks
  const convInfo = new Map();
  let maxUpdated = 1;
  const cStmt = inst.db.prepare('SELECT id, title, updated_at FROM conversations WHERE deleted_at IS NULL');
  while (cStmt.step()) {
    const r = cStmt.getAsObject();
    const u = Number(r.updated_at || 0);
    if (u > maxUpdated) maxUpdated = u;
    convInfo.set(String(r.id), { title: r.title || 'Chat', updatedAt: u });
  }
  cStmt.free();

  // 1. Native FTS5 bm25() when available
  if (inst.hasFts5) {
    try {
      // Same tokenizer as the index; a token with no letter or digit would be an empty FTS phrase.
      const ftsQ = tokenize(q).filter((t) => /[\p{L}\p{N}]/u.test(t)).slice(0, 32).map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND ');
      if (ftsQ) {
        const stmt = inst.db.prepare(`SELECT msg_id, conv_id, title, content, bm25(messages_fts) AS rank FROM messages_fts WHERE messages_fts MATCH ? ORDER BY rank LIMIT ?`);
        stmt.bind([ftsQ, limit * 2]);
        while (stmt.step()) {
          const r = stmt.getAsObject();
          const key = `${r.conv_id}:${r.msg_id}`;
          byKey.set(key, {
            convId: r.conv_id,
            msgId: r.msg_id,
            title: r.title || (convInfo.get(r.conv_id)?.title) || 'Chat',
            snippet: makeSnippet(r.content, q),
            score: 10 - (Number(r.rank) || 0),
          });
        }
        stmt.free();
      }
    } catch (_) {}
  }

  // 2. True Okapi BM25 across message_tokens
  const qToks = tokenize(q).slice(0, 32); // Hunt 45: a huge query must not build an oversized IN (...)
  if (qToks.length) {
    let totalDocs = 1;
    let avgDocLen = 12;
    try {
      const statStmt = inst.db.prepare('SELECT COUNT(DISTINCT msg_id) AS n, AVG(doc_len) AS avdl FROM message_tokens');
      if (statStmt.step()) {
        const st = statStmt.getAsObject();
        totalDocs = Math.max(1, Number(st.n) || 1);
        avgDocLen = Math.max(1, Number(st.avdl) || 12);
      }
      statStmt.free();
    } catch (_) {}

    const dfMap = new Map();
    const ph = qToks.map(() => '?').join(',');
    try {
      const dfStmt = inst.db.prepare(`SELECT token, COUNT(DISTINCT msg_id) AS df FROM message_tokens WHERE token IN (${ph}) GROUP BY token`);
      dfStmt.bind(qToks);
      while (dfStmt.step()) {
        const r = dfStmt.getAsObject();
        dfMap.set(r.token, Number(r.df) || 0);
      }
      dfStmt.free();
    } catch (_) {}

    const k1 = 1.5;
    const b = 0.75;
    const msgBuckets = new Map();
    const rowStmt = inst.db.prepare(
      `SELECT conv_id, msg_id, token, title, snippet, tf, doc_len
       FROM message_tokens
       WHERE token IN (${ph})`
    );
    rowStmt.bind(qToks);
    while (rowStmt.step()) {
      const r = rowStmt.getAsObject();
      const key = `${r.conv_id}:${r.msg_id}`;
      let bucket = msgBuckets.get(key);
      if (!bucket) {
        bucket = {
          convId: r.conv_id,
          msgId: r.msg_id,
          title: r.title || (convInfo.get(r.conv_id)?.title) || 'Chat',
          snippet: r.snippet || '',
          docLen: Math.max(1, Number(r.doc_len) || 12),
          bm25: 0,
        };
        msgBuckets.set(key, bucket);
      }
      const df = dfMap.get(r.token) || 0;
      const tf = Math.max(1, Number(r.tf) || 1);
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      bucket.bm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (bucket.docLen / avgDocLen))));
    }
    rowStmt.free();

    const qLower = q.toLowerCase();
    for (const [key, bucket] of msgBuckets.entries()) {
      const info = convInfo.get(bucket.convId) || { title: bucket.title, updatedAt: 0 };
      const titleLower = String(info.title || bucket.title || '').toLowerCase();
      const phraseBoost = String(bucket.snippet || '').toLowerCase().includes(qLower) ? 4.0 : 0;
      const titleBoost = (titleLower.includes(qLower) || qToks.some((t) => titleLower.includes(t))) ? 3.0 : 0;
      const recencyBoost = maxUpdated > 0 ? Math.min(0.35, Math.max(0, (info.updatedAt / maxUpdated) * 0.35)) : 0;
      const score = Number((bucket.bm25 + phraseBoost + titleBoost + recencyBoost).toFixed(4));
      const existing = byKey.get(key);
      if (!existing || score > existing.score) {
        byKey.set(key, {
          convId: bucket.convId,
          msgId: bucket.msgId,
          title: info.title || bucket.title || 'Chat',
          snippet: makeSnippet(bucket.snippet, q),
          score,
        });
      }
    }
  }

  return [...byKey.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

const searchConversationsDb = searchMessages;

function checkpointSessionDb(dbPath = DEFAULT_DB_PATH) {
  const resolved = path.resolve(dbPath || DEFAULT_DB_PATH);
  const inst = instances.get(resolved);
  if (!inst) return { ok: false, error: 'Instance not open' };
  return checkpointInstance(inst);
}

function flushAll() {
  let count = 0;
  for (const inst of instances.values()) {
    try {
      checkpointInstance(inst);
      count++;
    } catch (_) {}
  }
  return { ok: true, flushed: count };
}

function closeSessionDb(dbPath = null) {
  if (dbPath) {
    const resolved = path.resolve(dbPath);
    const inst = instances.get(resolved);
    if (inst) {
      if (inst.inboxTimer) { clearInterval(inst.inboxTimer); inst.inboxTimer = null; }
      if (inst.idleTimer) { clearTimeout(inst.idleTimer); inst.idleTimer = null; }
      try { if (inst.dirty || inst.walFrames > 0) checkpointInstance(inst); } catch (_) {}
      try { inst.db.close(); } catch (_) {}
      inst.db = null;
      inst.release();
      instances.delete(resolved);
    }
    return;
  }
  for (const [k, inst] of instances.entries()) {
    if (inst.inboxTimer) { clearInterval(inst.inboxTimer); inst.inboxTimer = null; }
    if (inst.idleTimer) { clearTimeout(inst.idleTimer); inst.idleTimer = null; }
    try { if (inst.dirty || inst.walFrames > 0) checkpointInstance(inst); } catch (_) {}
    try { inst.db.close(); } catch (_) {}
    inst.db = null;
    inst.release();
    instances.delete(k);
  }
}

function verifyWithHostSqlite(dbPath = DEFAULT_DB_PATH) {
  const resolved = path.resolve(dbPath || DEFAULT_DB_PATH);
  let mod;
  try { mod = require('node:sqlite'); } catch (_) {
    return { ok: false, supported: false, reason: 'node:sqlite unavailable on this runtime' };
  }
  if (!mod || typeof mod.DatabaseSync !== 'function') {
    return { ok: false, supported: false, reason: 'DatabaseSync missing' };
  }
  const hostDb = new mod.DatabaseSync(resolved, { readOnly: true });
  try {
    const row = hostDb.prepare('SELECT COUNT(*) AS count FROM conversations').get();
    return { ok: true, supported: true, conversationsCount: Number(row && row.count) || 0 };
  } finally {
    try { hostDb.close(); } catch (_) {}
  }
}

module.exports = {
  tokenizeAll,
  setInboxListener,
  _autoCheckpoint: autoCheckpoint, MIN_AUTO_CHECKPOINT_GAP_MS, _instanceFor: (p) => instances.get(path.resolve(p || DEFAULT_DB_PATH)) || null,
  DEFAULT_DB_PATH, validConvId, idInName, idFromName,
  setReadOnlyProcess, openReadOnlySnapshot, writeInboxChat, saveInboxChat, inboxBaseFor, readInboxChats, importCliInbox, inboxDirFor, INBOX_MAX_BYTES,
  walPathFor,
  initSessionDb,
  migrateFromLocalStorage,
  upsertConversation,
  conversationExists,
  isTrashed,
  deleteConversation,
  trashConversation,
  restoreConversation,
  listTrash,
  purgeTrash,
  TRASH_KEEP_MS,
  pinConversation,
  archiveConversation,
  listConversations,
  listChangedSince,
  getConversation,
  searchMessages,
  searchConversationsDb,
  checkpointSessionDb,
  flushAll,
  closeSessionDb,
  verifyWithHostSqlite,
};
