// Item 50: the Orca-style sidebar tree, project (repository) -> branch card
// (one per worktree) -> agent rows. Pure helpers; the folder -> repository
// facts come from electron/workspace-map.js through window.autobot.gitWorkspaceMap.

/** 'claude-opus-5-5' -> 'opus-5.5', 'claude-haiku-5-5-20261101' -> 'haiku-5.5', other ids unchanged. */
export function shortModel(id) {
  let s = String(id || '').trim();
  if (!s) return '';
  s = s.replace(/^.*\//, '');            // provider/model -> model
  s = s.replace(/-\d{8}$/, '');           // date suffix
  s = s.replace(/^claude-/, '');
  s = s.replace(/^((?:opus|sonnet|haiku|fable)-\d+)-(\d+)(?=$|-)/, '$1.$2');
  return s;
}

/** The model a chat last answered with (the chat's own setting first). */
export function convModel(c) {
  if (!c) return '';
  if (c.model) return String(c.model);
  const msgs = Array.isArray(c.messages) ? c.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (m && m.role === 'assistant' && m.model) return String(m.model);
  }
  return '';
}

/**
 * Every model a chat used, most recent first: each reply's model, the models it reports using,
 * its team members' and supervisor's models, and its per-model usage. Owner, 3 Dec 11:04: Mission
 * Control showed Claude, Gemini and Grok working on a best-of-N chat while the sidebar showed only
 * the Claude logo.
 */
export function convModels(c) {
  const out = [];
  const add = (m) => { const s = String(m || '').trim(); if (s && !out.includes(s)) out.push(s); };
  const msgs = Array.isArray(c && c.messages) ? c.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || m.role !== 'assistant') continue;
    add(m.model);
    for (const x of (Array.isArray(m.modelsUsed) ? m.modelsUsed : [])) add(x);
    for (const a of (Array.isArray(m.subAgents) ? m.subAgents : [])) add(a && a.model);
    const sup = m.swarmInfo && m.swarmInfo.supervisor;
    if (sup) add(sup.model);
    const bm = m.usage && m.usage.byModel;
    if (bm && typeof bm === 'object') for (const r of Object.values(bm)) add(r && r.model);
  }
  if (!out.length && c && c.model) add(c.model);
  return out;
}

/** Group key for a chat folder: the repository when it is in one, else the folder. */
export function projectKeyOf(cwd, map) {
  const info = map && cwd ? map[cwd] : null;
  return info && info.repo ? info.repo : (cwd || '');
}

export function projectLabelOf(cwd, map, fallback) {
  const info = map && cwd ? map[cwd] : null;
  return (info && info.name) || fallback || '';
}

const lastActive = (c) => (c && (c.updatedAt || c.ts)) || 0;

/**
 * The most recent chat that is not archived and works in `dir` (trailing slashes ignored; chats with
 * messages first), or null.
 * Projects › a worktree's "Open chat" opens it; only a worktree with no chat starts a new one
 * (hand test 5 Dec: "Open chat" on ws-test-58 started an empty chat although it had two).
 */
export function latestChatIn(convs, dir) {
  const norm = (p) => String(p || '').replace(/[\\/]+$/, '');
  const want = norm(dir);
  if (!want) return null;
  let best = null;
  for (const c of Array.isArray(convs) ? convs : []) {
    if (!c || c.archived || norm(c.cwd) !== want) continue;
    // A chat with messages beats an empty one (an empty "New Conversation" left open there).
    const used = (x) => (Array.isArray(x.messages) && x.messages.length > 0 ? 1 : 0);
    if (!best || used(c) > used(best) || (used(c) === used(best) && lastActive(c) > lastActive(best))) best = c;
  }
  return best;
}

/**
 * Split one project's chats into branch cards. Returns null when none of the
 * chats is in a git repository (the project then shows plain rows).
 * Cards: the main checkout first, then the most recently active.
 */
export function worktreesOf(convs, map) {
  const list = Array.isArray(convs) ? convs : [];
  if (!map || !list.some((c) => c && map[c.cwd])) return null;
  const byTop = new Map();
  for (const c of list) {
    const info = (c && map[c.cwd]) || null;
    const key = info ? info.top : (c && c.cwd) || '';
    if (!byTop.has(key)) {
      byTop.set(key, {
        key,
        top: info ? info.top : (c && c.cwd) || '',
        branch: info ? (info.branch || (info.detached ? 'detached HEAD' : '')) : '',
        primary: Boolean(info && info.primary),
        convs: [],
        last: 0,
      });
    }
    const card = byTop.get(key);
    card.convs.push(c);
    card.last = Math.max(card.last, lastActive(c));
  }
  return [...byTop.values()].sort((a, b) => {
    if (a.primary !== b.primary) return a.primary ? -1 : 1;
    return b.last - a.last;
  });
}

/** The cwds the sidebar needs facts for, as a stable key for effects. */
export function cwdsKey(convs, projects) {
  const set = new Set();
  for (const c of Array.isArray(convs) ? convs : []) if (c && c.cwd) set.add(String(c.cwd));
  for (const p of Array.isArray(projects) ? projects : []) if (p && p.cwd) set.add(String(p.cwd));
  return [...set].sort().join('\n');
}
