// Item 69: which terminal sessions this window shows. Each mounted terminal panel reports its
// tabs here; the status bar's Resources segment calls a session this window owns but shows
// nowhere "stray" (electron/ide/ipc.js ide:ptyStatus says which sessions are this window's).
const shown = new Map(); // panel token -> Set(pty id)

export function showPtys(token, ids) {
  if (!token) return;
  shown.set(token, new Set((Array.isArray(ids) ? ids : []).filter(Boolean)));
}

export function hidePtys(token) {
  shown.delete(token);
}

export function shownPtyIds() {
  const all = new Set();
  for (const set of shown.values()) for (const id of set) all.add(id);
  return all;
}
