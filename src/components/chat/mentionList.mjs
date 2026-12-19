// The rows of the composer's @ list (Cursor parity, 11 Dec 2026). Pure, so test/mention-list.test.js
// can check it. The query is what follows "@" in the composer:
//   ""  or a word     → the kinds (web, git, past chats, docs, rules, notepads), agents, folders and files
//   "git:…"           → working changes, recent commits, each commit and branch (filtered by the rest)
//   "chat:…"          → past chats (recent ones, or a search)
//   "docs:…"          → indexed docs sites and "+ Add docs"
//   "rule:…"          → the project's rules
//   "notepad:…"       → this project's and the global notepads (Notepads panel)
// A row with `drill` puts its prefix in the composer and keeps the list open; `action` rows open a dialog.

export const MENTION_KINDS = [
  { id: 'kind:web', kind: 'web', label: '@web', insert: '@web ', sub: 'Search the web for what you write after it', words: 'web internet search online' },
  { id: 'kind:git', kind: 'git', label: '@git', insert: '@git:', drill: true, sub: 'Working changes, commits and branches', words: 'git commit branch diff log changes' },
  { id: 'kind:chat', kind: 'chat', label: '@chat', insert: '@chat:', drill: true, sub: 'Attach a summary of a past chat', words: 'chat past history conversation session' },
  { id: 'kind:docs', kind: 'docs', label: '@docs', insert: '@docs:', drill: true, sub: 'Search indexed documentation sites', words: 'docs documentation library reference' },
  { id: 'kind:rule', kind: 'rule', label: '@rule', insert: '@rule:', drill: true, sub: 'Attach a project rule', words: 'rule rules cursor mdc' },
  { id: 'kind:notepad', kind: 'notepad', label: '@notepad', insert: '@notepad:', drill: true, sub: 'Attach a notepad', words: 'notepad notepads note notes' },
];

const has = (hay, q) => String(hay || '').toLowerCase().includes(q);
const uiLang = () => { try { return (typeof document !== 'undefined' && document.documentElement.lang) || 'en'; } catch (_) { return 'en'; } };
const ago = (ms) => {
  if (!ms) return '';
  const d = Math.floor((Date.now() - ms) / 86400000);
  // "today", "yesterday", "3 days ago" in the UI's language (hunt 57 item 10). Node tests import this file as
  // ESM while src/utils/intl.js is CommonJS to Node, so the formatter is used here directly.
  try { return new Intl.RelativeTimeFormat(uiLang(), { numeric: 'auto' }).format(-Math.max(0, d), 'day'); } catch (_) {}
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

export function mentionMode(query) {
  const q = String(query || '');
  const m = /^(git|chat|docs|rule|notepad):(.*)$/i.exec(q);
  return m ? { mode: m[1].toLowerCase(), rest: m[2] } : { mode: 'root', rest: q };
}

/**
 * data: { agents: [{ name, description }], files: [{ name, path, dir? }], git: { branch, commits, branches, changed } | null,
 *         chats: [{ convId, title, updatedAt, snippet }], docs: [{ name, url, status, pages }], rules: [{ name, rel, description, type }],
 *         notepads: [{ name, scope, preview }] }
 */
export function buildMentionItems(query, data = {}) {
  if (query === null || query === undefined) return [];
  const { mode, rest } = mentionMode(query);
  const f = rest.toLowerCase();
  if (mode === 'git') {
    const g = data.git;
    if (!g) return [{ id: 'git:none', kind: 'git', label: 'Not a git repository', sub: 'Open a folder that is a git repository', disabled: true }];
    const rows = [
      { id: 'git:diff', kind: 'git', icon: 'GitDiff', label: '@git:diff', insert: '@git:diff ', sub: 'Working changes (not committed yet)', badge: g.changed ? String(g.changed) : '', mentionLabel: 'git: working changes' },
      { id: 'git:log', kind: 'git', icon: 'History', label: '@git:log', insert: '@git:log ', sub: 'Recent commits', mentionLabel: 'git: recent commits' },
      ...(g.commits || []).map((c) => ({ id: 'git:c:' + c.sha, kind: 'git', icon: 'History', label: c.sha + ' ' + c.subject, insert: '@git:' + c.sha + ' ', sub: [c.author, c.date].filter(Boolean).join(' · '), mentionLabel: 'git: ' + c.sha + ' ' + String(c.subject || '').slice(0, 50), noI18n: true })),
      ...(g.branches || []).map((b) => ({ id: 'git:b:' + b, kind: 'git', label: 'Branch ' + b, insert: '@git:branch:' + b + ' ', sub: 'Its commits and changes against ' + (g.branch || 'HEAD'), mentionLabel: 'git: ' + b, noI18n: true })),
    ];
    return (f ? rows.filter((r) => has(r.label, f) || has(r.sub, f) || has(r.insert, f)) : rows).slice(0, 30);
  }
  if (mode === 'chat') {
    const rows = (data.chats || []).map((c) => ({ id: 'chat:' + c.convId, kind: 'chat', label: c.title || 'Untitled', insert: '@chat:' + c.convId + ' ', sub: [ago(c.updatedAt), c.snippet].filter(Boolean).join(' · '), mentionLabel: 'chat: ' + String(c.title || 'Untitled').slice(0, 60), noI18n: true }));
    if (!rows.length) return [{ id: 'chat:none', kind: 'chat', label: f.length >= 2 ? 'No past chat matches' : 'No saved chats yet', sub: 'Past chats are searched by their words', disabled: true }];
    return rows.slice(0, 20);
  }
  if (mode === 'docs') {
    const rows = (data.docs || [])
      .filter((d) => !f || has(d.name, f) || has(d.url, f))
      .map((d) => ({ id: 'docs:' + d.name, kind: 'docs', label: '@docs:' + d.name, insert: '@docs:' + d.name + ' ', sub: (d.status === 'ready' ? d.pages + ' pages' : d.status) + ' · ' + d.url, mentionLabel: 'docs: ' + d.name, noI18n: true }));
    return [...rows, { id: 'action:addDocs', kind: 'docs', icon: 'Plus', label: '+ Add docs', action: 'addDocs', sub: 'Index a documentation site by its URL' }];
  }
  if (mode === 'rule') {
    const rows = (data.rules || [])
      .filter((r) => !f || has(r.name, f) || has(r.description, f))
      .map((r) => ({ id: 'rule:' + r.name, kind: 'rule', label: '@rule:' + r.name, insert: '@rule:' + r.name + ' ', sub: r.description || r.rel, mentionLabel: 'rule: ' + r.name, noI18n: true }));
    if (!rows.length) return [{ id: 'rule:none', kind: 'rule', label: 'No project rules', sub: 'Add .mdc files to .cursor/rules or .md files to .akron/rules', disabled: true }];
    return rows.slice(0, 30);
  }
  if (mode === 'notepad') {
    const rows = (data.notepads || [])
      .filter((n) => !f || has(n.name, f) || has(n.preview, f))
      .map((n) => ({ id: 'notepad:' + n.scope + ':' + n.name, kind: 'notepad', label: '@notepad:' + n.name, insert: '@notepad:' + n.name + ' ', sub: (n.scope === 'global' ? 'Global' : 'This project') + (n.preview ? ' · ' + n.preview : ''), mentionLabel: 'notepad: ' + n.name, noI18n: true }));
    if (!rows.length) return [{ id: 'notepad:none', kind: 'notepad', label: f ? 'No notepad matches' : 'No notepads yet', sub: 'Make one in Notepads (Workspace in the sidebar)', disabled: true }];
    return rows.slice(0, 30);
  }
  // Root: kinds first (only those that match a typed word), then agents, folders and files.
  const kinds = MENTION_KINDS.filter((k) => !f || k.label.slice(1).startsWith(f) || k.words.split(' ').some((w) => w.startsWith(f)));
  const agents = (data.agents || [])
    .filter((a) => !f || has(a.name, f) || has(a.description, f))
    .map((a) => ({ id: 'agent:' + a.name, kind: 'agent', label: '@' + a.name, insert: '@' + a.name + ' ', sub: a.description, noI18n: true }));
  const files = (data.files || []).map((x) => ({
    id: (x.dir ? 'folder:' : 'file:') + x.path,
    kind: x.dir ? 'folder' : 'file',
    label: x.path,
    insert: '@' + x.path + ' ',
    sub: x.dir ? 'Folder' : x.name,
    fileObj: x,
    noI18n: true,
  }));
  const folders = files.filter((x) => x.kind === 'folder');
  const plain = files.filter((x) => x.kind === 'file');
  return [...kinds, ...agents.slice(0, 8), ...folders.slice(0, 6), ...plain].slice(0, 30);
}
