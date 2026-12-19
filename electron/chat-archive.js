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

/** The archived messages of a chat from the registered folder (or `dir`); [] when there are none. */
function loadRegistered(convId, dir) {
  const base = dir || registeredBase;
  if (!base) return [];
  try { return load(base, convId); } catch (_) { return []; }
}

const DATA_URL_RE = /^data:[^,]{0,120};base64,/i;

// An attachment without its payload: name, type and size stay; the base64 body (dataUrl, data,
// base64, content of an image) is replaced by its size in a note.
function stripPayloads(value, depth = 0) {
  if (depth > 12 || value == null) return value;
  if (typeof value === 'string') {
    if (value.length > 64 && DATA_URL_RE.test(value)) return `[inline data omitted: ${value.length} chars]`;
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => stripPayloads(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if ((k === 'dataUrl' || k === 'data' || k === 'base64') && typeof v === 'string' && v.length > 64) {
        out[k + 'Omitted'] = `${v.length} chars`;
        continue;
      }
      out[k] = stripPayloads(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Absolute paths under the home folder become `~/…` (both slash styles, and the JSON-escaped form). */
function hideHome(text, home) {
  const h = String(home || '').replace(/[\\/]+$/, '');
  if (!h || h === '/') return text;
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const forms = [h];
  if (h.includes('\\')) { forms.push(h.replace(/\\/g, '\\\\')); forms.push(h.replace(/\\/g, '/')); }
  let out = text;
  for (const f of forms) out = out.replace(new RegExp(esc(f) + '(?=$|[\\\\/"\'\\s:,;)\\]])', 'g'), '~');
  return out;
}

/**
 * Hunt 53: a conversation export held only the in-memory messages (what auto-compaction had moved to
 * the archive was silently missing), full base64 attachments and absolute paths under the home
 * folder. For a JSON export of a conversation (an object with `id` and `messages`), the archived
 * messages are put first, in order, each marked `archived: true`, attachment payloads are dropped
 * (name, type and size stay), and in every format the home folder in paths becomes `~`.
 * Pure (the archive folder and home can be passed for tests); never throws: a text it cannot parse
 * is returned with only the home folder hidden.
 */
function exportContent(content, { defaultName = '', home = require('os').homedir(), archiveDir = null, archived = null } = {}) {
  let text = String(content == null ? '' : content);
  const wantsJson = /\.json$/i.test(String(defaultName || '')) || /^\s*\{/.test(text);
  if (wantsJson) {
    let conv = null;
    try { conv = JSON.parse(text); } catch (_) { conv = null; }
    if (conv && typeof conv === 'object' && !Array.isArray(conv) && Array.isArray(conv.messages)) {
      const older = conv.id != null ? (Array.isArray(archived) ? archived : loadRegistered(conv.id, archiveDir)) : [];
      if (older.length) {
        const have = new Set(conv.messages.map(dedupeKey));
        const add = older.filter((m) => m && typeof m === 'object' && !have.has(dedupeKey(m))).map((m) => ({ ...m, archived: true }));
        conv.messages = add.concat(conv.messages);
        conv.archivedCount = add.length;
      }
      conv.messages = conv.messages.map((m) => stripPayloads(m));
      text = JSON.stringify(conv, null, 2);
    }
  }
  return hideHome(text, home);
}

function register({ ipcMain, app, dir } = {}) {
  const base = dir || path.join(app.getPath('userData'), 'chat-archive');
  registeredBase = base;
  const safe = (fn) => async (_e, ...args) => { try { return fn(...args); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };
  ipcMain.handle('autobot:archiveAppend', safe((convId, messages) => append(base, convId, messages)));
  ipcMain.handle('autobot:archiveLoad', safe((convId) => ({ ok: true, messages: load(base, convId) })));
  ipcMain.handle('autobot:archiveClear', safe((convId) => clear(base, convId)));
}

module.exports = { register, append, load, clear, count, removeRegistered, loadRegistered, exportContent, stripPayloads, hideHome };
