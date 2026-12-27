// Chats keep saving when the window's storage is full.
//
// Hand test 3 Dec 00:12 (installed 1.7.40, about 300 chats): "Chats could not be saved: app storage is
// full." Every chat lives in one localStorage entry (a few MB at most), so with many long chats even the
// trimmed copy no longer fit. Only the open chat was written to Akron's database, and at start only
// chats missing from the last two days came back from it: new messages in other chats, or in chats that
// finished in the background, could be lost after a restart.
//
// Now every chat that changes is written to the database, and when storage is full the oldest chats the
// database has confirmed are kept in localStorage as a short stub (title, folder, the last two messages,
// `slim: true`); opening one loads the whole chat from the database.

/** Cheap fingerprint of a chat: changes whenever something worth saving changes. */
export function convSignature(c) {
  if (!c) return '';
  const msgs = Array.isArray(c.messages) ? c.messages : [];
  const last = msgs[msgs.length - 1];
  const lastLen = last ? (typeof last.content === 'string' ? last.content.length : JSON.stringify(last.content || '').length) + (Array.isArray(last.tools) ? last.tools.length * 7 : 0) : 0;
  return [msgs.length, lastLen, c.title || '', c.pinned ? 1 : 0, c.archived ? 1 : 0, c.folderId || '', c.updatedAt || ''].join('|');
}

function recency(c) {
  const msgs = Array.isArray(c && c.messages) ? c.messages : [];
  const last = msgs[msgs.length - 1];
  return Number((c && (c.updatedAt || c.ts)) || 0) || Number((last && (last.ts || last.createdAt)) || 0) || 0;
}

/**
 * The newest `keepFull` chats stay whole; older ones the database has (`confirmed`) become stubs.
 * A chat the database has not confirmed is never cut down. Pure.
 */
export function slimConvsForStorage(convs, { keepFull = 30, confirmed = new Set(), keepId = '' } = {}) {
  const list = Array.isArray(convs) ? convs : [];
  const order = list.map((c, i) => ({ i, r: recency(c) })).sort((a, b) => b.r - a.r);
  const full = new Set(order.slice(0, keepFull).map((x) => x.i));
  return list.map((c, i) => {
    if (!c || !c.id || full.has(i) || c.id === keepId || c.slim || !confirmed.has(c.id)) return c;
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    const tail = msgs.slice(-2).map((m) => (m ? { role: m.role, content: typeof m.content === 'string' ? m.content.slice(0, 600) : '', ts: m.ts } : m));
    const { messages, archivedMessages, ...meta } = c; // eslint-disable-line no-unused-vars
    return { ...meta, messages: tail, slim: true, messageCount: msgs.length };
  });
}

/** The chat to show after reading the database copy: the database wins when ours is a stub or behind. Pure. */
export function mergeFullConv(local, db) {
  if (!db || !db.id || !Array.isArray(db.messages)) return local;
  if (!local) return db.slim ? local : db;
  if (db.slim) return local;
  const lm = Array.isArray(local.messages) ? local.messages.length : 0;
  if (local.slim || db.messages.length > lm) {
    const { slim, messageCount, ...rest } = { ...local, ...db }; // eslint-disable-line no-unused-vars
    return rest;
  }
  return local;
}

/** Which chats changed since the last database write (by signature), skipping stubs and streaming chats. */
export function changedConvs(convs, savedSig, busyIds = new Set()) {
  const out = [];
  for (const c of Array.isArray(convs) ? convs : []) {
    if (!c || !c.id || c.slim || busyIds.has(c.id)) continue;
    if (savedSig.get(c.id) !== convSignature(c)) out.push(c);
  }
  return out;
}

/**
 * Chats this window holds and the database does not, or only an older state of them: the app ended before the save that
 * comes 1.5 s after a change. `rows` is the database's list (newest first, at most `limit`), `trash` what was deleted
 * there, also on another device: that stays deleted. Pure. One the database has too may be longer there: compare first.
 */
export function unsavedChats(convs, rows, trash = [], limit = 1000) {
  const at = new Map(rows.map((r) => [String(r.id), Number(r.updated_at) || 0])); const gone = new Set(trash.map((r) => String(r.id)));
  const oldest = rows.length < limit ? -1 : Math.min(...rows.filter((r) => !r.pinned).map((r) => Number(r.updated_at) || 0));
  return convs.filter((c) => {
    if (!c || !c.id || c.slim || !Array.isArray(c.messages) || !c.messages.length || gone.has(String(c.id))) return false;
    const last = c.messages[c.messages.length - 1] || {}; const mine = Math.max(Number(c.updatedAt) || 0, Number(c.ts) || 0, Number(last.ts || last.createdAt) || 0); const theirs = at.get(String(c.id));
    return theirs === undefined ? mine > oldest : mine > theirs;
  });
}
