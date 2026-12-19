'use strict';
// Re-hunt 8: the permission mode of a chat run comes from the window's run payload. A compromised window could ask
// for Bypass on every turn, so a mode MORE permissive than the saved one (settings.permissionMode, default 'auto')
// needs a yes in a native box, once per conversation. Cancel runs the turn with the saved mode. Runs the app starts
// itself (scheduled and server tasks) never come through here.
const ic = require('./ipc-confirm');

// Re-hunt 11: an approval is bound to the chat AND its folder AND the window that was asked (webContents id), so a
// second window, or the same chat id pointed at another folder, asks again. Approvals live in memory only: the
// composer's mode picker keeps its choice in the window's localStorage (App.jsx 'autobot:permissions'), not in
// settings.permissionMode, so a persisted yes could only come from this native box, and it is asked once per launch.
const approved = new Map(); // convId|cwd|sender -> the most permissive mode the user allowed
const refusedPrev = new Map(); // key -> the weakest planPrevMode the user refused (it also covers every looser one) (not asked again this launch)
const MAX_REMEMBERED = 500;

const keyOf = (convId, cwd, senderId) => (convId ? `${String(convId)}\u0000${String(cwd || '')}\u0000${senderId == null ? '' : String(senderId)}` : '');
function forget(convId) { const p = `${String(convId)}\u0000`; for (const k of [...approved.keys()]) if (k.startsWith(p)) approved.delete(k); for (const k of [...refusedPrev.keys()]) if (k.startsWith(p)) refusedPrev.delete(k); }
function reset() { approved.clear(); refusedPrev.clear(); }

// An allowed mode wipes an older refusal of that mode or a weaker one for the same chat/folder/window (re-hunt 13).
function clearRefused(key, allowed) { if (key && refusedPrev.has(key) && !ic.modeLoosens(allowed, refusedPrev.get(key))) refusedPrev.delete(key); }

/** -> { mode, notice? }: the mode this run really uses. */
async function gateRunMode(event, { convId, requested, saved, cwd, senderId }) {
  const base = saved || 'auto';
  const asked = requested || base;
  if (!ic.modeLoosens(base, asked)) return { mode: asked };
  const key = keyOf(convId, cwd, senderId);
  if (key && approved.has(key) && !ic.modeLoosens(approved.get(key), asked)) { clearRefused(key, asked); return { mode: asked }; }
  const ok = await ic.confirm(event, { lines: [`This chat asks to run in "${asked}" mode, which is more permissive than your saved mode "${base}".`] });
  if (ok) {
    if (key) { if (approved.size >= MAX_REMEMBERED) approved.delete(approved.keys().next().value); approved.set(key, asked); clearRefused(key, asked); }
    return { mode: asked };
  }
  return { mode: base, notice: `Permission mode "${asked}" was not allowed, so this turn runs in "${base}" mode. Change the saved mode in Settings to use it.` };
}

/** One-line hook for main.js: returns the mode to run with and tells the window when it was refused. */
async function applyToRun(event, payload, { store, winFor, runId }) {
  const p = payload || {};
  let saved = 'auto';
  try { saved = (store.getSettings() || {}).permissionMode || 'auto'; } catch (_) { /* default */ }
  const senderId = event && event.sender && event.sender.id;
  const r = await gateRunMode(event, { convId: p.convId, requested: p.permissions, saved, cwd: p.cwd, senderId });
  // planPrevMode is the mode the chat returns to when plan mode ends: gate it exactly like the mode itself.
  if (p.planPrevMode !== undefined && p.planPrevMode !== null && p.planPrevMode !== '') {
    const prev = String(p.planPrevMode);
    if (ic.modeLoosens(saved, prev)) {
      const key = keyOf(p.convId, p.cwd, senderId);
      const allowedAlready = key && approved.has(key) && !ic.modeLoosens(approved.get(key), prev); // an explicit yes beats an older refusal
      // Refused before: only that exact mode or a looser one is not asked again. A weaker one that is still looser than saved gets its own question.
      if (!allowedAlready && key && refusedPrev.has(key) && !ic.modeLoosens(prev, refusedPrev.get(key))) { p.planPrevMode = saved; }
      else {
        const g = r.notice ? { mode: saved } : await gateRunMode(event, { convId: p.convId, requested: prev, saved, cwd: p.cwd, senderId }); // a refused turn mode is not asked twice
        if (g.mode !== prev) {
          p.planPrevMode = saved;
          if (key && !r.notice) { if (refusedPrev.size >= MAX_REMEMBERED) refusedPrev.delete(refusedPrev.keys().next().value); if (!refusedPrev.has(key) || ic.modeLoosens(prev, refusedPrev.get(key))) refusedPrev.set(key, prev); /* keep the weakest refused mode: it covers every looser one */ }
          if (g.notice && !r.notice) r.notice = g.notice;
        }
      }
    }
  }
  if (r.notice) { try { const o = winFor(event); if (o && !o.isDestroyed()) o.webContents.send('autobot:event', { runId, convId: payload && payload.convId, type: 'notice', text: r.notice }); } catch (_) { /* window gone */ } }
  return r.mode;
}

module.exports = { gateRunMode, applyToRun, forget, reset };
