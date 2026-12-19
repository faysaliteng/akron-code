'use strict';
// Item 57: IPC for the agent features from Orca (ideas only): the Cmd+J palette's ports,
// full-text search of old sessions with "Resume in a new chat", and safe delete / sleep / wake
// for worktrees. Every handler answers { ok, ... } and never throws to the renderer.

const wrap = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
};

module.exports = function registerAgentHubIpc({ ipcMain }) {
  // Hunt 57: handlers that change a worktree (wake = checkout, merge = commit into the main branch) take only
  // the app's own window as a caller, like worktreeSafeRemove / worktreeSleep below.
  const trusted = (e) => { try { return require('../window-security').isTrustedRendererEvent(e); } catch (_) { return false; } };
  const ownWindow = (fn) => wrap(async (e, ...args) => {
    if (!trusted(e)) return { ok: false, error: 'Untrusted renderer origin' };
    return fn(e, ...args);
  });
  ipcMain.handle('autobot:jumpPorts', wrap(async (_e, folders) => await require('../jump-targets').listPorts(Array.isArray(folders) ? folders.map(String).slice(0, 200) : [])));
  ipcMain.handle('autobot:sessionSearch', wrap((_e, query, opts) => require('../session-search').searchSessions(String(query || ''), { limit: opts && opts.limit })));
  ipcMain.handle('autobot:sessionResume', wrap((_e, id) => require('../session-search').resumeSession(String(id || ''))));
  ipcMain.handle('autobot:worktreeCheck', wrap((_e, dir) => require('../worktree-safety').checkWorktree(String(dir || ''))));
  // A forced remove / sleep loses uncommitted work: only our own window may ask, and { force: true } needs the
  // owner's yes in a native box (same as autobot:worktreeRemove).
  const guarded = (what, call) => wrap(async (e, dir, opts) => {
    if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
    const force = Boolean(opts && opts.force === true);
    if (force) {
      const ok = await require('../ipc-confirm').confirm(e, { lines: [`${what} worktree ${String(dir || '')} even if it has work that is not saved elsewhere`, 'This cannot be undone.'] });
      if (!ok) return { ok: false, needsConfirm: true, declined: true, reason: `Cancelled: the worktree was not ${what === 'Remove' ? 'removed' : 'put to sleep'}.` };
    }
    return call(String(dir || ''), { force });
  });
  ipcMain.handle('autobot:worktreeSafeRemove', guarded('Remove', (dir, o) => require('../worktree-safety').safeRemove(dir, o)));
  ipcMain.handle('autobot:worktreeSleep', guarded('Sleep', (dir, o) => require('../worktree-safety').sleepWorktree(dir, o)));
  ipcMain.handle('autobot:worktreeWake', ownWindow((_e, dir) => require('../worktree-safety').wakeWorktree(String(dir || ''))));
  // Item 46c: Specs (requirements, design and tasks files in .akron/specs of the project).
  ipcMain.handle('autobot:specsList', wrap((_e, cwd) => require('../specs').list(String(cwd || ''))));
  ipcMain.handle('autobot:specsCreate', wrap((_e, cwd, o) => require('../specs').create(String(cwd || ''), { title: o && o.title, idea: o && o.idea })));
  ipcMain.handle('autobot:specsRead', wrap((_e, cwd, slug) => require('../specs').read(String(cwd || ''), String(slug || ''))));
  ipcMain.handle('autobot:specsWrite', wrap((_e, cwd, slug, file, text) => require('../specs').write(String(cwd || ''), String(slug || ''), String(file || ''), String(text == null ? '' : text))));
  ipcMain.handle('autobot:specsSetTask', wrap((_e, cwd, slug, line, done) => require('../specs').setTask(String(cwd || ''), String(slug || ''), Number(line), Boolean(done))));
  // Item 46k: merge a chat's worktree branch back into the main checkout's branch.
  ipcMain.handle('autobot:worktreeMergePreview', wrap((_e, dir) => require('../worktree-merge').mergePreview(String(dir || ''))));
  ipcMain.handle('autobot:worktreeMerge', ownWindow((_e, dir) => require('../worktree-merge').mergeWorktree(String(dir || ''))));
  ipcMain.handle('autobot:worktreeSleeping', wrap(async (_e, dir) => ({ ok: true, list: await require('../worktree-safety').listSleeping(dir ? String(dir) : '') })));
};
