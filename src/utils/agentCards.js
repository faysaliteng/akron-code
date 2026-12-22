// Item 50: notification cards (Orca-style) for chats you are not looking at:
// an agent finished, failed, or needs you. Pure state helpers; the stack is
// drawn by src/components/AgentCardStack.jsx.

export const MAX_CARDS = 4;
export const CARD_TTL_MS = 12000;

const lastOf = (c) => (c && Array.isArray(c.messages) && c.messages.length ? c.messages[c.messages.length - 1] : null);

/** Item 50: the first line of the finished reply, as plain text (no markdown marks), for a 'done' card. */
export function replyPreview(m) {
  if (!m || m.role !== 'assistant' || typeof m.content !== 'string') return '';
  const line = m.content.replace(/```[\s\S]*?(```|$)/g, ' ').split(/\n+/).map((x) => x
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(?:#{1,6}\s+|[-*•>]\s+|\d+[.)]\s+)/, '').replace(/[*_`~]+/g, '').trim())
    .find((x) => x.length > 1) || '';
  return line.length > 120 ? line.slice(0, 119).trimEnd() + '…' : line;
}

function cardFor(kind, c, now) {
  const last = lastOf(c);
  let model = '';
  for (let i = (c.messages || []).length - 1; i >= 0; i -= 1) { const m = c.messages[i]; if (m && m.role === 'assistant' && m.model) { model = m.model; break; } }
  return {
    id: `${kind}:${c.id}:${now}`,
    convId: c.id,
    kind,
    title: c.title || 'Untitled',
    model: model || c.model || '',
    detail: kind === 'failed' ? String((last && last.error) || 'The last reply failed').slice(0, 140) : kind === 'done' ? replyPreview(last) : '',
    at: now,
  };
}

/**
 * New cards from one change of state. `prev`/`next` are { running: Set, waiting: Set }.
 * A chat that stopped running gives 'done' (or 'failed' when its last message
 * carries an error); a chat that starts waiting for approval gives 'needs-you'.
 * The chat on screen never gets a card.
 */
export function newCards(prev, next, convs, activeId, now = Date.now()) {
  const byId = new Map((Array.isArray(convs) ? convs : []).filter(Boolean).map((c) => [c.id, c]));
  const out = [];
  const pr = (prev && prev.running) || new Set();
  const nr = (next && next.running) || new Set();
  const pw = (prev && prev.waiting) || new Set();
  const nw = (next && next.waiting) || new Set();
  for (const id of pr) {
    if (nr.has(id) || id === activeId) continue;
    const c = byId.get(id);
    if (!c) continue;
    const last = lastOf(c);
    if (last && (last.interrupted || last.stopped)) continue; // stopped by the user
    out.push(cardFor(last && last.error ? 'failed' : 'done', c, now));
  }
  for (const id of nw) {
    if (pw.has(id) || id === activeId) continue;
    const c = byId.get(id);
    if (c) out.push(cardFor('needs-you', c, now));
  }
  return out;
}

/**
 * Item 50: a card under the pointer stays (Orca's cards wait while you read them).
 * `id` is the card the pointer is on ('' when it left); a card that was held gets
 * its full time again from the moment the pointer leaves.
 */
export function holdCard(cards, id, now = Date.now()) {
  const list = Array.isArray(cards) ? cards : [];
  let changed = false;
  const out = list.map((k) => {
    if (!k) return k;
    if (id && k.id === id) { if (k.held) return k; changed = true; return { ...k, held: true }; }
    if (k.held) { changed = true; return { ...k, held: false, at: now }; }
    return k;
  });
  return changed ? out : list;
}

/** Merge new cards in (one card per chat, newest wins), drop old ones. */
export function mergeCards(cards, added, now = Date.now(), waiting = new Set()) {
  const list = [...(Array.isArray(added) ? added : []), ...(Array.isArray(cards) ? cards : [])];
  const seen = new Set();
  const kept = [];
  for (const k of list) {
    if (!k || seen.has(k.convId)) continue;
    seen.add(k.convId);
    const alive = k.kind === 'needs-you' ? waiting.has(k.convId) : (k.held || now - k.at < CARD_TTL_MS);
    if (alive) kept.push(k);
  }
  return kept.slice(0, MAX_CARDS);
}

export const CARD_LABEL = { done: 'Agent finished', failed: 'Agent failed', 'needs-you': 'Needs your approval' };
