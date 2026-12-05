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

const ID_RE = /^[A-Za-z0-9_-]{1,120}$/;

function fileFor(dir, convId) {
  const id = String(convId || '');
  if (!ID_RE.test(id)) return null;
  return path.join(dir, id + '.jsonl');
}

function append(dir, convId, messages) {
  const f = fileFor(dir, convId);
  const list = Array.isArray(messages) ? messages.filter((m) => m && typeof m === 'object') : [];
  if (!f) return { ok: false, error: 'bad conversation id' };
  if (!list.length) return { ok: true, count: count(dir, convId) };
  fs.mkdirSync(dir, { recursive: true });
  const seen = new Set(load(dir, convId).map((m) => m.id).filter(Boolean));
  const fresh = list.filter((m) => !m.id || !seen.has(m.id));
  if (fresh.length) fs.appendFileSync(f, fresh.map((m) => JSON.stringify(m)).join('\n') + '\n', { mode: 0o600 });
  return { ok: true, added: fresh.length, count: seen.size + fresh.length };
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

function register({ ipcMain, app, dir } = {}) {
  const base = dir || path.join(app.getPath('userData'), 'chat-archive');
  const safe = (fn) => async (_e, ...args) => { try { return fn(...args); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };
  ipcMain.handle('autobot:archiveAppend', safe((convId, messages) => append(base, convId, messages)));
  ipcMain.handle('autobot:archiveLoad', safe((convId) => ({ ok: true, messages: load(base, convId) })));
  ipcMain.handle('autobot:archiveClear', safe((convId) => clear(base, convId)));
}

module.exports = { register, append, load, clear, count };
