'use strict';
// IPC for project trust (project-trust.js): what a folder's own .mcp.json / hooks / permission rules would run or allow, and the
// user's approval. The renderer sends what it showed (with each item's hash); main approves only what still matches.
const trust = require('./project-trust');

function register({ ipcMain, autoConnectMcp, disconnectProject, cwdFor, broadcast }) {
  const dirOf = (cwd) => { try { return typeof cwdFor === 'function' ? cwdFor(cwd) : cwd; } catch (_) { return cwd; } };
  // Re-hunt 8: the stronger sender check too (top frame of the app's own page, never a subframe or remote page).
  const guard = (e) => { try { const ws = require('./window-security'); return ws.isTrustedRendererEvent(e) && ws.isAllowedIpcSender(e); } catch (_) { return false; } };
  ipcMain.handle('autobot:projectTrustList', (e, cwd) => {
    if (!guard(e)) return { ok: false, error: 'Untrusted renderer origin' };
    const dir = dirOf(cwd);
    return { ok: true, cwd: dir, pending: trust.pendingProjectItems(dir), approved: trust.approvedFor(dir) };
  });
  // The page sends what the card showed: { cwd, items: [{ kind, name, hash }] } (the preload passes its one
  // argument through unchanged). Only an item whose definition still hashes the same is approved; the rest come
  // back in `changed` so the card refreshes and asks again. A bare folder string approves nothing.
  ipcMain.handle('autobot:projectTrustApprove', async (e, arg) => {
    if (!guard(e)) return { ok: false, error: 'Untrusted renderer origin' };
    const obj = arg && typeof arg === 'object' ? arg : { cwd: arg };
    const dir = dirOf(obj.cwd);
    const shown = Array.isArray(obj.items) ? obj.items : [];
    // Re-hunt 8: page script can list the hashes and call this itself, so the yes is asked in a native box (default
    // Cancel) that names what runs, taken from what is on disk now, never from what the caller sent.
    const pending = trust.pendingProjectItems(dir);
    const willAllow = shown.filter((it) => it && typeof it.hash === 'string' && pending.some((p) => p.kind === it.kind && p.name === it.name && p.hash === it.hash))
      .map((it) => pending.find((p) => p.kind === it.kind && p.name === it.name && p.hash === it.hash));
    // Only what the box shows is approved: text is flattened (no newlines or padding that hide or fake lines), names and
    // summaries are clipped, and if the detail would be cut, the items past the cut stay pending for the card to ask again.
    let approveItems = shown;
    if (willAllow.length) {
      const ic = require('./ipc-confirm');
      const flat = (v, n) => { const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
      const LIMIT = 3600;
      const head = `Folder: ${flat(dir, 200)}`;
      const itemLine = (p) => { const nm = flat(p.name, 80); return `${flat(p.kind, 40)}${nm && nm !== p.kind ? ' ' + nm : ''}: ${flat(p.summary, 300)}`; };
      const lines = [head];
      let used = head.length; let count = 0;
      for (const p of willAllow) {
        const l = itemLine(p);
        const more = willAllow.length - count - 1;
        if (used + l.length + 1 + (more > 0 ? 40 : 0) > LIMIT && count > 0) break;
        lines.push(l); used += l.length + 1; count++;
      }
      const shownPending = willAllow.slice(0, count);
      if (count < willAllow.length) lines.push(`(${willAllow.length - count} more items not shown)`);
      if (!(await ic.confirm(e, { kind: 'trust', lines }))) return { ok: true, approved: [], changed: [], pending, declined: true };
      if (count < willAllow.length) {
        const ok = new Set(shownPending.map((p) => `${p.kind}\u0000${p.name}\u0000${p.hash}`));
        const matched = new Set(willAllow.map((p) => `${p.kind}\u0000${p.name}\u0000${p.hash}`));
        approveItems = shown.filter((it) => { const k = `${it.kind}\u0000${it.name}\u0000${it.hash}`; return !matched.has(k) || ok.has(k); });
      }
    }
    const r = trust.approveIfUnchanged(dir, approveItems);
    const changed = approveItems.length ? r.changed : trust.pendingProjectItems(dir).map((i) => ({ kind: i.kind, name: i.name }));
    if (r.approved.some((a) => a.kind === 'mcp') && typeof autoConnectMcp === 'function') autoConnectMcp(dir, { budgetMs: 8000, wantRea: false }).catch(() => {});
    return { ok: true, approved: r.approved, changed, pending: trust.pendingProjectItems(dir) };
  });
  ipcMain.handle('autobot:projectTrustRevoke', (e, cwd) => {
    if (!guard(e)) return { ok: false, error: 'Untrusted renderer origin' };
    const dir = dirOf(cwd);
    const revoked = trust.revoke(dir);
    let stopped = [];
    try { if (typeof disconnectProject === 'function') stopped = disconnectProject(dir); } catch (_) {}
    return { ok: true, revoked, stopped };
  });
  /** Called at the start of a chat turn: tells the chat what the folder would run (never blocks the turn). */
  return function notify(cwd, convId) {
    try {
      const items = trust.pendingProjectItems(cwd);
      if (items.length && typeof broadcast === 'function') broadcast({ type: 'project-trust-needed', cwd, convId, items });
    } catch (_) {}
  };
}

module.exports = { register };
