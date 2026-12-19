'use strict';
// IPC for the @-mention list (Cursor parity, 11 Dec 2026): git commits and branches, past chats,
// project rules, and the @docs index (add, list, re-index, stop, remove). Every handler answers
// { ok, ... } and never throws to the renderer.

const wrap = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
};

module.exports = function registerMentionsIpc({ ipcMain, cwdFor = (c) => c, resumeDocsAfterMs = 25000 }) {
  const tm = () => require('../turn-mentions');
  const docs = () => require('../docs-index');
  ipcMain.handle('autobot:mentionGit', wrap((_e, cwd) => tm().gitPicker(cwdFor(cwd ? String(cwd) : ''))));
  ipcMain.handle('autobot:mentionChats', wrap((_e, query, opts) => tm().chatPicker(String(query || '').slice(0, 200), { excludeId: String((opts && opts.excludeId) || ''), limit: 20 })));
  ipcMain.handle('autobot:mentionRules', wrap((_e, cwd) => ({ ok: true, rules: require('../live-rules').listRules(cwdFor(cwd ? String(cwd) : '')) })));
  ipcMain.handle('autobot:docsList', wrap(() => ({ ok: true, sources: docs().listSources() })));
  ipcMain.handle('autobot:docsAdd', wrap((_e, o) => docs().addSource({ name: String((o && o.name) || ''), url: String((o && o.url) || ''), maxPages: o && o.maxPages })));
  ipcMain.handle('autobot:docsReindex', wrap((_e, name) => docs().reindexSource(String(name || ''))));
  ipcMain.handle('autobot:docsStop', wrap((_e, name) => docs().stopSource(String(name || ''))));
  ipcMain.handle('autobot:docsRemove', wrap((_e, name) => docs().removeSource(String(name || ''))));
  // A docs crawl that was running when Akron quit carries on shortly after start (when there is an index).
  if (resumeDocsAfterMs != null) { try { docs().scheduleResume(resumeDocsAfterMs); } catch (_) {} }
};
