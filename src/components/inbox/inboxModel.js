// Item 57e: the activity inbox. Every time a chat needs you (an approval or a question) or a
// turn finishes or fails, one entry lands here and stays until you read it, unlike the corner
// cards (agentCards.js), which fade after a few seconds. Pure helpers; ActivityInbox.jsx draws
// the list. Idea from Orca's inbox (MIT); our own code and wording.

import { plainMath } from '../../utils/sessionBoard.js';

export const INBOX_KEY = 'autobot:inbox:v1';
export const MAX_ITEMS = 120;

export const KIND_LABEL = {
  'needs-you': 'Needs you',
  failed: 'Last turn failed',
  done: 'Finished',
};

const lastOf = (c) => (c && Array.isArray(c.messages) && c.messages.length ? c.messages[c.messages.length - 1] : null);
const textOf = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join(' ') : '');

function oneLine(s, max = 140) {
  const t = plainMath(String(s || '').replace(/```[\s\S]*?```/g, ' [code] ')).replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trim()}…` : t;
}

/**
 * Inbox entries for one change of state. `prev`/`next` are { running, waiting, questions } Sets.
 * A chat that stopped running gives 'done' (or 'failed' when its last message carries an error;
 * nothing when the user stopped it). A chat that starts waiting for an approval or an answer
 * gives 'needs-you'.
 */
export function eventsFrom(prev, next, convs, now = Date.now()) {
  const byId = new Map((Array.isArray(convs) ? convs : []).filter((c) => c && c.id).map((c) => [c.id, c]));
  const set = (s) => (s && typeof s.has === 'function' ? s : new Set());
  const pr = set(prev && prev.running);
  const nr = set(next && next.running);
  const pWait = new Set([...set(prev && prev.waiting), ...set(prev && prev.questions)]);
  const nWait = new Set([...set(next && next.waiting), ...set(next && next.questions)]);
  const out = [];
  for (const id of pr) {
    if (nr.has(id)) continue;
    const c = byId.get(id);
    if (!c) continue;
    const last = lastOf(c);
    if (last && last.interrupted) continue;
    const failed = Boolean(last && last.error);
    out.push({
      kind: failed ? 'failed' : 'done',
      convId: id,
      title: c.title || 'Untitled',
      detail: failed ? oneLine(typeof last.error === 'string' ? last.error : textOf(last.content) || 'The last reply failed') : oneLine(last && last.role === 'assistant' ? textOf(last.content) : ''),
      at: now,
    });
  }
  for (const id of nWait) {
    if (pWait.has(id)) continue;
    const c = byId.get(id);
    if (!c) continue;
    const q = set(next && next.questions).has(id) && !set(next && next.waiting).has(id);
    out.push({ kind: 'needs-you', convId: id, title: c.title || 'Untitled', detail: q ? 'Has a question for you' : 'Waiting for your approval', at: now });
  }
  return out;
}

/**
 * Add new events. One entry per chat and kind: a newer one replaces the older (unread again).
 * A finished or failed turn closes that chat's open "needs you" entry. Newest first, capped.
 */
export function addEvents(list, events, { activeId = null } = {}) {
  let items = Array.isArray(list) ? [...list] : [];
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || !e.convId || !KIND_LABEL[e.kind]) continue;
    if (e.kind !== 'needs-you') items = items.map((x) => (x.convId === e.convId && x.kind === 'needs-you' && !x.read ? { ...x, read: true, resolved: true } : x));
    items = items.filter((x) => !(x.convId === e.convId && x.kind === e.kind));
    // The chat on screen: you are already looking at it, so it lands read.
    const read = Boolean(activeId && e.convId === activeId);
    items.unshift({ id: `${e.kind}:${e.convId}:${e.at}`, ...e, read });
  }
  items.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
  return items.slice(0, MAX_ITEMS);
}

export const markRead = (list, id) => (Array.isArray(list) ? list : []).map((x) => (x.id === id ? { ...x, read: true } : x));
export const markAllRead = (list) => (Array.isArray(list) ? list : []).map((x) => (x.read ? x : { ...x, read: true }));
export const markConvRead = (list, convId) => {
  const arr = Array.isArray(list) ? list : [];
  return arr.some((x) => x.convId === convId && !x.read) ? arr.map((x) => (x.convId === convId && !x.read ? { ...x, read: true } : x)) : arr;
};
export const clearRead = (list) => (Array.isArray(list) ? list : []).filter((x) => !x.read);
/** Chats that were deleted leave the inbox too. */
export const dropMissing = (list, convs) => {
  const ids = new Set((Array.isArray(convs) ? convs : []).map((c) => c && c.id));
  const arr = Array.isArray(list) ? list : [];
  return arr.every((x) => ids.has(x.convId)) ? arr : arr.filter((x) => ids.has(x.convId));
};

/** What the panel shows: unread "needs you" first, then unread finished, then the read ones. */
export function inboxView(list) {
  const arr = Array.isArray(list) ? list : [];
  const needsYou = arr.filter((x) => !x.read && x.kind === 'needs-you');
  const finished = arr.filter((x) => !x.read && x.kind !== 'needs-you');
  const earlier = arr.filter((x) => x.read).slice(0, 30);
  return { needsYou, finished, earlier, unread: needsYou.length + finished.length, caughtUp: needsYou.length + finished.length === 0 };
}

export function loadInbox(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const v = JSON.parse((storage && storage.getItem(INBOX_KEY)) || '[]');
    return Array.isArray(v) ? v.filter((x) => x && x.id && x.convId && KIND_LABEL[x.kind]).slice(0, MAX_ITEMS).map((x) => (typeof x.detail === 'string' && /[$\\]/.test(x.detail) ? { ...x, detail: plainMath(x.detail) } : x)) : []; // entries saved before the math cleanup
  } catch (_) { return []; }
}

export function saveInbox(list, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try { if (storage) storage.setItem(INBOX_KEY, JSON.stringify((Array.isArray(list) ? list : []).slice(0, MAX_ITEMS))); } catch (_) {}
}
