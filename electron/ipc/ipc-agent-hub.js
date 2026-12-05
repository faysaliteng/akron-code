'use strict';
// Item 57: IPC for the agent features from Orca (ideas only): the Cmd+J palette's ports,
// full-text search of old sessions with "Resume in a new chat", and safe delete / sleep / wake
// for worktrees. Every handler answers { ok, ... } and never throws to the renderer.

const wrap = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
};

module.exports = function registerAgentHubIpc({ ipcMain }) {
  ipcMain.handle('autobot:jumpPorts', wrap((_e, folders) => require('../jump-targets').listPorts(Array.isArray(folders) ? folders.map(String).slice(0, 200) : [])));
  ipcMain.handle('autobot:sessionSearch', wrap((_e, query, opts) => require('../session-search').searchSessions(String(query || ''), { limit: opts && opts.limit })));
  ipcMain.handle('autobot:sessionResume', wrap((_e, id) => require('../session-search').resumeSession(String(id || ''))));
  ipcMain.handle('autobot:worktreeCheck', wrap((_e, dir) => require('../worktree-safety').checkWorktree(String(dir || ''))));
  ipcMain.handle('autobot:worktreeSafeRemove', wrap((_e, dir, opts) => require('../worktree-safety').safeRemove(String(dir || ''), { force: Boolean(opts && opts.force) })));
  ipcMain.handle('autobot:worktreeSleep', wrap((_e, dir, opts) => require('../worktree-safety').sleepWorktree(String(dir || ''), { force: Boolean(opts && opts.force) })));
  ipcMain.handle('autobot:worktreeWake', wrap((_e, dir) => require('../worktree-safety').wakeWorktree(String(dir || ''))));
  // Item 46c: Specs (requirements, design and tasks files in .akron/specs of the project).
  ipcMain.handle('autobot:specsList', wrap((_e, cwd) => require('../specs').list(String(cwd || ''))));
  ipcMain.handle('autobot:specsCreate', wrap((_e, cwd, o) => require('../specs').create(String(cwd || ''), { title: o && o.title, idea: o && o.idea })));
  ipcMain.handle('autobot:specsRead', wrap((_e, cwd, slug) => require('../specs').read(String(cwd || ''), String(slug || ''))));
  ipcMain.handle('autobot:specsWrite', wrap((_e, cwd, slug, file, text) => require('../specs').write(String(cwd || ''), String(slug || ''), String(file || ''), String(text == null ? '' : text))));
  ipcMain.handle('autobot:specsSetTask', wrap((_e, cwd, slug, line, done) => require('../specs').setTask(String(cwd || ''), String(slug || ''), Number(line), Boolean(done))));
  // Item 46k: merge a chat's worktree branch back into the main checkout's branch.
  ipcMain.handle('autobot:worktreeMergePreview', wrap((_e, dir) => require('../worktree-merge').mergePreview(String(dir || ''))));
  ipcMain.handle('autobot:worktreeMerge', wrap((_e, dir) => require('../worktree-merge').mergeWorktree(String(dir || ''))));
  ipcMain.handle('autobot:worktreeSleeping', wrap(async (_e, dir) => ({ ok: true, list: await require('../worktree-safety').listSleeping(dir ? String(dir) : '') })));
};
