// A narrow window shows only the talk (owner, 25 Dec 2026: "see big design issue in akron code while using computer").
//
// The main process makes the window small while SwoopDive works (electron/window-modes.js puts `akron-compact` on <html>),
// and the user can drag it as small. styles/narrow-window.css puts the editor, the terminal, the lists and the status bars
// out of sight at the same widths; nothing is taken down, so all of it stands as it stood when the window is wide again.

/** Below this width there is room for one column: the talk. */
export const NARROW = 760;
/** The IDE's bar, files, editor and talk side by side need this much. */
export const IDE_NARROW = 880;
/** The talk (360) and a side pane (320) at their narrowest; the list of chats (240 or as wide as the user made it) comes on top. */
export const PANE_ROOM = 680;

/** 'compact' | 'narrow' | 'ide-narrow' | 'wide' */
export function windowShape(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return 'wide';
  const root = win.document && win.document.documentElement;
  if (root && root.classList.contains('akron-compact')) return 'compact';
  const w = Number(win.innerWidth) || 0;
  return !w || w >= IDE_NARROW ? 'wide' : w >= NARROW ? 'ide-narrow' : 'narrow';
}

/** A window with room for more than one column, but not for the list, the talk and the side pane, with the pane docked left or right (docked top or bottom it takes no width). */
export function paneIsTight(win = typeof window !== 'undefined' ? window : null, listWidth = 240) {
  if (!win) return false;
  const w = Number(win.innerWidth) || 0; let dock = '';
  try { dock = win.localStorage.getItem('autobot:paneDock') || ''; } catch (_) { dock = ''; }
  return w >= NARROW && w < PANE_ROOM + (Number(listWidth) || 240) && dock !== 'top' && dock !== 'bottom';
}

/** What SwoopDive does now, in its own last sentence: `''` while it has said nothing yet. */
export function doingNow(live) {
  const said = ((live && live.segments) || []).filter((s) => s && s.type === 'text' && String(s.text || s.content || '').trim());
  const text = said.length ? String(said[said.length - 1].text || said[said.length - 1].content) : '';
  const last = text.split(/\n+/).map((l) => l.replace(/[*_`#>]+/g, '').trim()).filter(Boolean).pop() || '';
  return last.length > 180 ? `${last.slice(0, 179)}…` : last;
}
