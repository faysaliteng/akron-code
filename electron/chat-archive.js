'use strict';
/**
 * Chat archive: messages that auto-compaction moved out of a conversation's
 * model context are kept here, on disk, in full and without a cap, one JSONL
 * file per conversation (userData/chat-archive/<convId>.jsonl). The renderer
 * shows them above the compaction summary and can restore them to the chat in
 * one click. Before this they lived inside the single localStorage entry,
 * capped at 400 (100 when storage was tight), and could not be opened.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ID_RE = /^[A-Za-z0-9_-]{1,120}$/;

// Hunt 45: ids the database accepts (`cli:abc`, `a.b`) also archive. A plain name keeps its file; any other
// valid id maps to a safe name plus a hash of the raw id, so `cli:abc` and `cli_abc` stay separate files.
function validId(id) {
  return id.length > 0 && id.length <= 200 && !id.startsWith('.') && !/[/\\\0]/.test(id);
}
function fileName(id) {
  if (ID_RE.test(id)) return id;
  const hash = crypto.createHash('sha1').update(id).digest('hex').slice(0, 8);
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) + '-' + hash;
}
function fileFor(dir, convId) {
  const id = String(convId == null ? '' : convId);
  if (!validId(id)) return null;
  return path.join(dir, fileName(id) + '.jsonl');
}

function append(dir, convId, messages) {
  const f = fileFor(dir, convId);
  const list = Array.isArray(messages) ? messages.filter((m) => m && typeof m === 'object') : [];
  if (!f) return { ok: false, error: 'bad conversation id' };
  if (!list.length) return { ok: true, count: count(dir, convId) };
  fs.mkdirSync(dir, { recursive: true });
  // Hunt 43: a message without an id is matched by role + content + time, so a repeat call does not append it
  // again; `count` is the number of messages in the file (it used to count only the ids).
  const have = load(dir, convId);
  const seen = new Set(have.map(dedupeKey));
  const fresh = [];
  for (const m of list) {
    const k = dedupeKey(m);
    if (seen.has(k)) continue;
    seen.add(k);
    fresh.push(m);
  }
  if (fresh.length) fs.appendFileSync(f, fresh.map((m) => JSON.stringify(m)).join('\n') + '\n', { mode: 0o600 });
  return { ok: true, added: fresh.length, count: have.length + fresh.length };
}

function dedupeKey(m) {
  if (m && m.id) return 'id:' + String(m.id);
  const body = m && (m.content !== undefined ? m.content : m.text);
  const when = m && (m.ts != null ? m.ts : (m.timestamp != null ? m.timestamp : m.createdAt));
  let raw;
  try { raw = JSON.stringify([m && m.role, body === undefined ? null : body, when === undefined ? null : when]); } catch (_) { raw = String(Math.random()); }
  return 'h:' + crypto.createHash('sha256').update(raw).digest('hex');
}

function load(dir, convId) {
  const f = fileFor(dir, convId);
  if (!f) return [];
  let raw = '';
  try { raw = fs.readFileSync(f, 'utf8'); } catch (_) { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch (_) { /* a torn last line after a crash */ }
  }
  return out;
}

function count(dir, convId) { return load(dir, convId).length; }

function clear(dir, convId) {
  const f = fileFor(dir, convId);
  if (!f) return { ok: false };
  try { fs.unlinkSync(f); } catch (_) {}
  return { ok: true };
}

// The folder register() serves, so a chat deleted for good (session-db purge/delete) can take its archive along.
let registeredBase = null;

/** Remove the archive of a chat deleted for good (not on move-to-trash). No-op until register() ran. */
function removeRegistered(convId) {
  if (!registeredBase) return { ok: false };
  return clear(registeredBase, convId);
}

function register({ ipcMain, app, dir } = {}) {
  const base = dir || path.join(app.getPath('userData'), 'chat-archive');
  registeredBase = base;
  const safe = (fn) => async (_e, ...args) => { try { return fn(...args); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };
  ipcMain.handle('autobot:archiveAppend', safe((convId, messages) => append(base, convId, messages)));
  ipcMain.handle('autobot:archiveLoad', safe((convId) => ({ ok: true, messages: load(base, convId) })));
  ipcMain.handle('autobot:archiveClear', safe((convId) => clear(base, convId)));
}

module.exports = { register, append, load, clear, count, removeRegistered };
