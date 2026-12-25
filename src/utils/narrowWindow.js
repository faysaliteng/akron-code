// A narrow window shows only the talk (owner, 25 Dec 2026: "see big design issue in akron code while using computer").
//
// The main process makes the window small while SwoopDive works (electron/window-modes.js puts `akron-compact` on <html>),
// and the user can drag it as small. styles/narrow-window.css puts the editor, the terminal, the lists and the status bars
// out of sight at the same widths; nothing is taken down, so all of it stands as it stood when the window is wide again.

/** Below this width there is room for one column: the talk. */
export const NARROW = 760;
/** The IDE's bar, files, editor and talk side by side need this much. */
export const IDE_NARROW = 880;

/** 'compact' | 'narrow' | 'ide-narrow' | 'wide' */
export function windowShape(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return 'wide';
  const root = win.document && win.document.documentElement;
  if (root && root.classList.contains('akron-compact')) return 'compact';
  const w = Number(win.innerWidth) || 0;
  return !w || w >= IDE_NARROW ? 'wide' : w >= NARROW ? 'ide-narrow' : 'narrow';
}

/** The talk is never narrower than 360 px beside a side pane, the pane never narrower than 320 (app-4-team-ide.css, app-3-panels.css). */
const TALK_AND_PANE = 360 + 320;
/** No room for the list of chats, the talk and a pane side by side: the pane ran up to 176 px past the window's edge, its close
 *  button with it. The list folds to its narrow bar while the pane is open. A pane above or below the talk needs no room beside it. */
export function listGivesWay(listWidth, win = typeof window !== 'undefined' ? window : null) {
  const w = Number(win && win.innerWidth) || 0;
  let dock = ''; try { dock = win.localStorage.getItem('autobot:paneDock') || ''; } catch (_) {}
  return w >= NARROW && w < listWidth + TALK_AND_PANE && dock !== 'top' && dock !== 'bottom';
}

/** What SwoopDive does now, in its own last sentence: `''` while it has said nothing yet. */
export function doingNow(live) {
  const said = ((live && live.segments) || []).filter((s) => s && s.type === 'text' && String(s.text || s.content || '').trim());
  const text = said.length ? String(said[said.length - 1].text || said[said.length - 1].content) : '';
  const last = text.split(/\n+/).map((l) => l.replace(/[*_`#>]+/g, '').trim()).filter(Boolean).pop() || '';
  return last.length > 180 ? `${last.slice(0, 179)}…` : last;
}
