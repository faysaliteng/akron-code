/**
 * Sub-chats (like the Claude app): a chat started from another chat, listed
 * indented under its parent. It works in the parent's project folder with the
 * parent's settings and starts with a short summary of the parent attached, so a
 * side question never loses the thread — and never clutters the parent.
 */

function textOf(m) {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join(' ');
  return '';
}

/** Compact digest of the parent's last messages (newest kept, ~4000 characters). */
export function parentDigest(parent, maxChars = 4000) {
  const msgs = (parent && Array.isArray(parent.messages) ? parent.messages : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => `${m.role === 'user' ? 'User' : 'Akron'}: ${textOf(m).replace(/\s+/g, ' ').trim().slice(0, 600)}`)
    .filter((l) => l.length > 7);
  let out = '';
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (out.length + msgs[i].length + 1 > maxChars) break;
    out = msgs[i] + (out ? '\n' + out : '');
  }
  return out;
}

/** The new sub-chat and the context attachment it starts with. */
export function makeSubchat(parent, id, now = Date.now()) {
  const title = `↳ ${String((parent && parent.title) || 'Untitled').slice(0, 70)}`;
  const conv = { id, title, ts: now, messages: [], parentId: parent.id, ...(parent.cwd ? { cwd: parent.cwd } : {}) };
  const digest = parentDigest(parent);
  const attachment = digest
    ? { name: `Parent chat: ${String(parent.title || 'Untitled').slice(0, 40)}`, path: '', size: digest.length, isText: true, content: `Context from the parent chat "${parent.title || 'Untitled'}" (this is a sub-chat of it):\n${digest}` }
    : null;
  return { conv, attachment };
}

/**
 * What a copy of a chat (fork, split) does not take over. It is a normal chat of its own: it shows in Recents,
 * does not go on with the original's goal by itself, and is neither a teammate's chat nor a worker's.
 */
export const freshCopyFields = () => ({ pinned: false, archived: false, goal: undefined, teammateId: undefined, workerOf: undefined });

/** parentId -> children (newest first), only for parents that still exist. */
export function childrenByParent(convs, { includeArchived = false } = {}) {
  const ids = new Set((convs || []).map((c) => c && c.id));
  const map = new Map();
  for (const c of convs || []) {
    if (!c || !c.parentId || !ids.has(c.parentId) || (c.archived && !includeArchived)) continue;
    if (!map.has(c.parentId)) map.set(c.parentId, []);
    map.get(c.parentId).push(c);
  }
  for (const list of map.values()) list.sort((a, b) => (b.updatedAt || b.ts || 0) - (a.updatedAt || a.ts || 0));
  return map;
}

/**
 * The rows of one drawn list (a section, a status group, a branch card): [{ c, sub, subCount }]. A chat stands under
 * its parent, at any depth, when the parent is in that same list; when it is not (archived, filtered out, in another
 * section) the chat is a row of its own, so every chat of the list is drawn exactly once. Judged by all chats, such
 * sub-chats had no row anywhere. `folded`: parent id -> true hides everything under it.
 */
export function nestedRows(list, folded = {}) {
  const all = (list || []).filter(Boolean);
  const kids = childrenByParent(all, { includeArchived: true });
  const ids = new Set(all.map((c) => c.id));
  const rows = [];
  const seen = new Set();
  const put = (c, sub, hidden) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    const own = kids.get(c.id) || [];
    if (!hidden) rows.push({ c, sub, subCount: own.length });
    for (const k of own) put(k, true, hidden || Boolean(folded[c.id]));
  };
  for (const c of all) if (!c.parentId || c.parentId === c.id || !ids.has(c.parentId)) put(c, false, false);
  for (const c of all) put(c, false, false); // two chats that name each other as parent
  return rows;
}

/** A parent that is deleted leaves its sub-chats as normal chats (never deleted with it). */
export function orphanChildren(convs, deletedId) {
  return (convs || []).map((c) => (c && c.parentId === deletedId ? { ...c, parentId: undefined } : c));
}
