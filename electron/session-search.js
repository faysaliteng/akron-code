'use strict';
// Item 57g: full-text search of old sessions, one row per session, and "Resume in a new chat".
// The words come from the session database's index (session-db.js: SQLite FTS5 when sql.js has
// it, else its own token index with BM25), so chats that are no longer loaded in the window are
// found too. Resuming starts a fresh chat from a short seed (the task, where it stood, the last
// exchange) instead of replaying the whole history. Idea from Orca (MIT); our own code.

const sessionDb = require('./session-db');

const clip = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trim()}…` : t;
};

function textOf(m) {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('\n');
  return String(m.text || '');
}

/**
 * Message hits -> one row per session: best score first, with how many messages matched,
 * the best snippet and the session's folder and time from `meta` (id -> { title, cwd, updatedAt }).
 */
function groupHits(hits, meta = new Map(), limit = 20) {
  const rows = new Map();
  for (const h of Array.isArray(hits) ? hits : []) {
    if (!h || !h.convId) continue;
    const id = String(h.convId);
    const info = (meta && typeof meta.get === 'function' ? meta.get(id) : meta[id]) || {};
    let r = rows.get(id);
    if (!r) {
      r = { convId: id, title: info.title || h.title || 'Chat', cwd: info.cwd || '', updatedAt: Number(info.updatedAt) || 0, hits: 0, score: -Infinity, snippet: '', msgId: '' };
      rows.set(id, r);
    }
    r.hits += 1;
    const s = Number(h.score) || 0;
    if (s > r.score) { r.score = s; r.snippet = clip(h.snippet, 220); r.msgId = h.msgId ? String(h.msgId) : ''; }
  }
  // A session where several messages match ranks a little higher than one lucky line.
  return [...rows.values()]
    .map((r) => ({ ...r, score: Number((r.score + Math.log2(1 + r.hits) * 0.5).toFixed(4)) }))
    .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

async function sessionMeta(opts = {}) {
  const meta = new Map();
  try {
    const rows = await sessionDb.listConversations({ limit: 1000, dbPath: opts.dbPath });
    for (const r of rows || []) meta.set(String(r.id), { title: r.title || '', cwd: r.cwd || '', updatedAt: Number(r.updated_at) || 0 });
  } catch (_) {}
  return meta;
}

/** Search every saved session. Returns { ok, results: [{ convId, title, cwd, updatedAt, hits, snippet, msgId, score }] }. */
async function searchSessions(query, opts = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return { ok: true, results: [] };
  const limit = Math.min(Math.max(1, Number(opts.limit) || 20), 50);
  try {
    const hits = await sessionDb.searchMessages(q, { limit: 100, dbPath: opts.dbPath });
    const meta = await sessionMeta(opts);
    return { ok: true, results: groupHits(hits, meta, limit) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), results: [] };
  }
}

/** The opening message of a resumed session: what it was for, where it stood, the last exchange. */
function resumeSeed(conv, { now = Date.now() } = {}) {
  const msgs = conv && Array.isArray(conv.messages) ? conv.messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && textOf(m).trim()) : [];
  const firstUser = msgs.find((m) => m.role === 'user');
  const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant');
  const tail = msgs.slice(-4).filter((m) => m !== firstUser && m !== lastAssistant);
  const at = Number(conv && (conv.updatedAt || conv.ts)) || 0;
  const days = at ? Math.max(0, Math.round((now - at) / 86400000)) : null;
  const when = days == null ? '' : days === 0 ? ' (today)' : days === 1 ? ' (yesterday)' : ` (${days} days ago)`;
  const lines = [
    `Resuming an earlier session: "${clip((conv && conv.title) || 'Untitled', 120)}"${when}${conv && conv.cwd ? ` in ${conv.cwd}` : ''}.`,
    'Check the current state of the files before you change anything; do not redo work that is already done.',
    '',
    `The task: ${clip(textOf(firstUser), 1500) || '(not recorded)'}`,
  ];
  if (tail.length) {
    lines.push('', 'Recent messages:');
    for (const m of tail) lines.push(`- ${m.role === 'user' ? 'User' : 'Assistant'}: ${clip(textOf(m), 400)}`);
  }
  lines.push('', `Where it stood (the last answer): ${clip(textOf(lastAssistant), 2500) || '(no answer yet)'}`, '', 'Continue from here: ');
  return lines.join('\n');
}

/** Load a saved session and build its resume seed. */
async function resumeSession(id, opts = {}) {
  if (!id) return { ok: false, error: 'Session id required.' };
  try {
    const conv = await sessionDb.getConversation(String(id), { dbPath: opts.dbPath });
    if (!conv) return { ok: false, error: 'That session is not in the saved history.' };
    return { ok: true, convId: conv.id, title: conv.title || 'Untitled', cwd: conv.cwd || '', seed: resumeSeed(conv, opts) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

module.exports = { groupHits, searchSessions, resumeSeed, resumeSession };
