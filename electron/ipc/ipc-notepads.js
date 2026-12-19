'use strict';
// IPC for the Notepads panel and the @notepad list (Cursor parity, electron/notepads.js).
//   notepads:list    (cwd, query)                  every notepad, or those matching the query
//   notepads:read    { name, scope, cwd }
//   notepads:create  { name, scope, cwd, content }
//   notepads:save    { name, scope, cwd, content }
//   notepads:rename  { name, scope, cwd, newName }
//   notepads:remove  { name, scope, cwd }
// Every handler answers { ok, ... } and never throws to the renderer.

const wrap = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
};

module.exports = function registerNotepadsIpc({ ipcMain, cwdFor = (c) => c }) {
  const np = () => require('../notepads');
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const args = (o) => {
    const a = o && typeof o === 'object' ? o : {};
    return { name: str(a.name, 80), scope: a.scope === 'global' ? 'global' : 'project', cwd: cwdFor(str(a.cwd, 4096)) || '', content: typeof a.content === 'string' ? a.content : '', newName: str(a.newName, 80) };
  };
  ipcMain.handle('notepads:list', wrap((_e, cwd, query) => {
    const dir = cwdFor(str(cwd, 4096)) || '';
    const q = str(query, 200).trim();
    return { ok: true, notepads: q ? np().search({ cwd: dir, query: q }) : np().list({ cwd: dir }) };
  }));
  ipcMain.handle('notepads:read', wrap((_e, o) => { const a = args(o); return np().read({ name: a.name, scope: a.scope, cwd: a.cwd }); }));
  ipcMain.handle('notepads:create', wrap((_e, o) => np().create(args(o))));
  ipcMain.handle('notepads:save', wrap((_e, o) => np().save(args(o))));
  ipcMain.handle('notepads:rename', wrap((_e, o) => np().rename(args(o))));
  ipcMain.handle('notepads:remove', wrap((_e, o) => np().remove(args(o))));
};
