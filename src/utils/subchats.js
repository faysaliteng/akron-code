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

/** parentId -> children (newest first), only for parents that still exist. */
export function childrenByParent(convs) {
  const ids = new Set((convs || []).map((c) => c && c.id));
  const map = new Map();
  for (const c of convs || []) {
    if (!c || !c.parentId || !ids.has(c.parentId) || c.archived) continue;
    if (!map.has(c.parentId)) map.set(c.parentId, []);
    map.get(c.parentId).push(c);
  }
  for (const list of map.values()) list.sort((a, b) => (b.updatedAt || b.ts || 0) - (a.updatedAt || a.ts || 0));
  return map;
}

/** A parent that is deleted leaves its sub-chats as normal chats (never deleted with it). */
export function orphanChildren(convs, deletedId) {
  return (convs || []).map((c) => (c && c.parentId === deletedId ? { ...c, parentId: undefined } : c));
}
