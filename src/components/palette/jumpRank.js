// Item 57f: the Cmd+J jump palette. One list of every place you can go: chats, branches
// (worktrees), open pull requests and local ports that a project is serving. Pure helpers:
// building the items from what the app already knows, and ranking them for a query.
// Idea from Orca's quick switcher (MIT); our own code.

export const KIND_ORDER = { chat: 0, branch: 1, pr: 2, port: 3, session: 4 };
export const KIND_LABEL = { chat: 'Chat', branch: 'Branch', pr: 'Pull request', port: 'Port', session: 'Past session' };
// Typing one of these first narrows the list to that kind ("pr 12", "port 5173", "branch fix").
const KIND_PREFIX = { chat: 'chat', chats: 'chat', branch: 'branch', branches: 'branch', br: 'branch', pr: 'pr', prs: 'pr', mr: 'pr', port: 'port', ports: 'port' };

const folderOf = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
const lastAt = (c) => {
  const msgs = c && Array.isArray(c.messages) ? c.messages : [];
  const last = msgs.length ? msgs[msgs.length - 1] : null;
  return Math.max(Number(c && c.updatedAt) || 0, Number(c && c.ts) || 0, Number(last && (last.ts || last.createdAt)) || 0);
};

/**
 * Items from what the renderer has:
 *   convs   the chats
 *   wsMap   { cwd: { top, repo, name, branch, primary } } from window.autobot.gitWorkspaceMap
 *   prs     [{ top, branch, pr: { number, title, url, draft, kind } }]
 *   ports   [{ port, command, cwd, pid }]
 */
export function buildJumpItems({ convs = [], wsMap = {}, prs = [], ports = [] } = {}) {
  const items = [];
  const byTop = new Map();
  for (const c of Array.isArray(convs) ? convs : []) {
    if (!c || !c.id) continue;
    const at = lastAt(c);
    items.push({
      kind: 'chat',
      key: 'chat:' + c.id,
      convId: c.id,
      label: c.title || 'Untitled',
      sub: [folderOf(c.cwd), c.archived ? 'archived' : ''].filter(Boolean).join(' · '),
      at,
      archived: Boolean(c.archived),
    });
    const info = wsMap && c.cwd ? wsMap[c.cwd] : null;
    if (info && info.top) {
      const b = byTop.get(info.top) || { info, convId: '', at: 0 };
      if (!c.archived && at >= b.at) { b.convId = c.id; b.at = at; }
      byTop.set(info.top, b);
    }
  }
  // Worktrees no chat is in yet still count (the map may hold project folders).
  for (const info of Object.values(wsMap || {})) {
    if (info && info.top && !byTop.has(info.top)) byTop.set(info.top, { info, convId: '', at: 0 });
  }
  for (const [top, b] of byTop) {
    const branch = b.info.branch || (b.info.detached ? 'detached HEAD' : folderOf(top));
    items.push({
      kind: 'branch',
      key: 'branch:' + top,
      top,
      convId: b.convId,
      label: branch,
      sub: [b.info.name || folderOf(b.info.repo), b.info.primary ? 'main checkout' : folderOf(top)].filter(Boolean).join(' · '),
      at: b.at,
    });
  }
  for (const p of Array.isArray(prs) ? prs : []) {
    if (!p || !p.pr || !p.pr.number) continue;
    const word = p.pr.kind === 'merge request' ? '!' : '#';
    items.push({
      kind: 'pr',
      key: 'pr:' + (p.pr.url || `${p.top}#${p.pr.number}`),
      url: p.pr.url || '',
      top: p.top || '',
      label: `${word}${p.pr.number} ${p.pr.title || ''}`.trim(),
      sub: [p.branch, p.pr.draft ? 'draft' : '', p.summary && p.summary.overall && p.summary.overall !== 'none' ? `checks ${p.summary.overall}` : ''].filter(Boolean).join(' · '),
      at: 0,
    });
  }
  for (const p of Array.isArray(ports) ? ports : []) {
    const port = Number(p && p.port);
    if (!port) continue;
    items.push({
      kind: 'port',
      key: 'port:' + port,
      port,
      url: `http://localhost:${port}`,
      label: `localhost:${port}`,
      sub: [p.command, folderOf(p.cwd)].filter(Boolean).join(' · '),
      at: 0,
    });
  }
  return items;
}

/**
 * How well `q` matches `text`, 0 when it does not. Whole text > start > start of a word >
 * inside > letters in order (with a bonus for runs of letters together).
 */
export function matchScore(text, q) {
  const t = String(text || '').toLowerCase();
  const s = String(q || '').toLowerCase().trim();
  if (!s) return 1;
  if (!t) return 0;
  if (t === s) return 100;
  if (t.startsWith(s)) return 80;
  const at = t.indexOf(s);
  if (at > 0) return /[^a-z0-9]/.test(t[at - 1]) ? 65 : 50;
  // Letters in order.
  let ti = 0; let run = 0; let best = 0; let gaps = 0;
  for (const ch of s) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return 0;
    if (found === ti) run += 1; else { gaps += found - ti; run = 1; }
    best = Math.max(best, run);
    ti = found + 1;
  }
  return Math.max(1, Math.min(40, 20 + best * 3 - Math.min(gaps, 30) * 0.5));
}

/** Split "pr 12" into { kind: 'pr', words: ['12'] }. */
export function parseQuery(query) {
  const words = String(query || '').trim().split(/\s+/).filter(Boolean);
  let kind = '';
  if (words.length > 1 && KIND_PREFIX[words[0].toLowerCase()]) kind = KIND_PREFIX[words.shift().toLowerCase()];
  else if (words.length === 1 && /^:\d+$/.test(words[0])) { kind = 'port'; words[0] = words[0].slice(1); }
  else if (words.length === 1 && /^[#!]\d+$/.test(words[0])) kind = 'pr';
  return { kind, words };
}

/**
 * Rank items for a query. Every word has to match the label or the sub line (the label counts
 * more). Ties: the kind order (chats first), then the most recent. An empty query lists chats
 * by recency first, then branches, PRs and ports; archived chats go last.
 */
export function rankJump(items, query, { limit = 60 } = {}) {
  const { kind, words } = parseQuery(query);
  // A lone kind word ("branch", "prs", "ports") is still a search, and also lists every item of that
  // kind: typing "branch" showed nothing when no branch name held the word (hand test 5 Dec).
  const loneKind = !kind && words.length === 1 ? KIND_PREFIX[words[0].toLowerCase()] || '' : '';
  const scored = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue;
    if (kind && it.kind !== kind) continue;
    if (loneKind && it.kind === loneKind) { scored.push({ it, score: 100 + (it.archived ? -15 : 0) }); continue; }
    let score = 0;
    let ok = true;
    for (const w of words) {
      const sl = matchScore(it.label, w);
      const ss = matchScore(it.sub, w) * 0.6;
      const best = Math.max(sl, ss);
      // A lone kind word means that kind: other rows count only when they hold the word itself,
      // not its letters scattered ("prs" listed "Akron Browser Bot task: open httpbin.org/forms/p…").
      if (!best || (loneKind && best < 50)) { ok = false; break; }
      score += best;
    }
    if (!ok) continue;
    if (it.archived) score -= 15;
    scored.push({ it, score });
  }
  scored.sort((a, b) => (b.score - a.score)
    || ((KIND_ORDER[a.it.kind] ?? 9) - (KIND_ORDER[b.it.kind] ?? 9))
    || ((Number(b.it.at) || 0) - (Number(a.it.at) || 0))
    || String(a.it.label).localeCompare(String(b.it.label)));
  return scored.slice(0, limit).map((x) => x.it);
}

/**
 * What to say when nothing is listed. Asking for a whole kind ("ports", "pr 12") says what is
 * missing instead of a bare "nothing matches" (hand test 5 Dec: "ports" read as a failed search).
 */
const EMPTY_KIND = {
  chat: 'No chats yet.',
  branch: 'No branches yet: open a chat in a git folder or make a worktree.',
  pr: 'No open pull requests on the branches of your recent chats.',
  port: 'No local ports are being served by a project right now.',
};
/** True when the query asks for one kind ("ports", "pr 12", "#12", ":5173"), not a plain search. */
export function asksForKind(query) {
  const { kind, words } = parseQuery(query);
  return Boolean(kind || (words.length === 1 && KIND_PREFIX[words[0].toLowerCase()]));
}
export function emptyNote(query) {
  const q = String(query || '').trim();
  if (!q) return 'No chats yet.';
  const { kind, words } = parseQuery(q);
  const lone = !kind && words.length === 1 ? KIND_PREFIX[words[0].toLowerCase()] || '' : '';
  if (lone) return EMPTY_KIND[lone];
  if (kind && words.length) return `No ${KIND_LABEL[kind].toLowerCase()} matches “${words.join(' ')}”.`;
  return `Nothing matches “${q}”.`;
}

/** The worktree tops whose open pull request is worth asking about (most recent first, capped). */
export function prLookupTops(wsMap, convs, max = 6) {
  const at = new Map();
  for (const c of Array.isArray(convs) ? convs : []) {
    const info = c && wsMap && wsMap[c.cwd];
    if (!info || !info.top || !info.branch) continue;
    at.set(info.top, Math.max(at.get(info.top) || 0, lastAt(c)));
  }
  return [...at.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([top]) => top);
}
