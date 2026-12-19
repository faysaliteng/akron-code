// Item 54 (owner, 2 Dec 19:11): sidebar controls like the Claude desktop app.
// Group by, Sort by, Show, and the rules for nesting a chat under another.
// Pure helpers; ProjectsSidebar.jsx draws the menus.

import { containerChoices, wslChoices } from '../../utils/envSwitch.js';
import { appLocale } from '../../utils/intl.js';
export const VIEW_KEY = 'autobot:sidebarView';

export const GROUP_BY = [
  { id: 'project', label: 'Project' },
  { id: 'branch', label: 'Branch' },
  { id: 'section', label: 'Section' },
  { id: 'status', label: 'Status' },
  { id: 'none', label: 'None' },
];

export const SORT_BY = [
  { id: 'updated', label: 'Last updated' },
  { id: 'created', label: 'Created' },
  { id: 'name', label: 'Name' },
  // Item 58 (d): projects in the order they were dragged into (chats inside by last updated).
  { id: 'manual', label: 'Your project order' },
];

export const STATUSES = [
  { id: 'working', label: 'Working' },
  { id: 'blocked', label: 'Needs you' },
  { id: 'review', label: 'Ready for review' },
  { id: 'done', label: 'Done' },
  { id: 'other', label: 'Other' },
];

export const DEFAULT_VIEW = Object.freeze({
  groupBy: 'project',
  sortBy: 'updated',
  showArchived: false,
  showSubchats: true,
  hiddenStatus: [],
});

export function normalizeView(v) {
  const o = v && typeof v === 'object' ? v : {};
  return {
    groupBy: GROUP_BY.some((g) => g.id === o.groupBy) ? o.groupBy : DEFAULT_VIEW.groupBy,
    sortBy: SORT_BY.some((s) => s.id === o.sortBy) ? o.sortBy : DEFAULT_VIEW.sortBy,
    showArchived: o.showArchived === true,
    showSubchats: o.showSubchats !== false,
    hiddenStatus: Array.isArray(o.hiddenStatus) ? o.hiddenStatus.filter((s) => STATUSES.some((x) => x.id === s)) : [],
  };
}

export function loadView(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try { return normalizeView(JSON.parse((storage && storage.getItem(VIEW_KEY)) || 'null')); } catch (_) { return normalizeView(null); }
}

export function saveView(view, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try { if (storage) storage.setItem(VIEW_KEY, JSON.stringify(normalizeView(view))); } catch (_) {}
}

export function isDefaultView(view) {
  const v = normalizeView(view);
  return v.groupBy === DEFAULT_VIEW.groupBy && v.sortBy === DEFAULT_VIEW.sortBy && !v.showArchived && v.showSubchats && !v.hiddenStatus.length;
}

const lastOf = (c) => (c && Array.isArray(c.messages) && c.messages.length ? c.messages[c.messages.length - 1] : null);

/** working | blocked | review | done | other, from what the chat shows (no model call). */
export function statusOf(c, { running = new Set(), waiting = new Set() } = {}) {
  if (!c) return 'other';
  if (running.has(c.id)) return 'working';
  const last = lastOf(c);
  if (waiting.has(c.id) || (last && last.error)) return 'blocked';
  if (last && last.role === 'assistant') {
    const wrote = Array.isArray(last.tools) && last.tools.some((t) => t && /^(Write|Edit|MultiEdit|StrReplace|ApplyPatch)$/.test(String(t.name || '')));
    return wrote ? 'review' : 'done';
  }
  return 'other';
}

// Names sort by the UI's language, not the system's (hunt 59).
const uiLocale = () => { try { return appLocale() || undefined; } catch (_) { return undefined; } };
const created = (c) => Number(c && (c.createdAt || c.ts)) || 0;
const updated = (c) => Number(c && (c.updatedAt || c.ts)) || 0;

/** Pinned chats first, then by the chosen order. */
export function sortConvs(list, sortBy = 'updated') {
  const arr = [...(Array.isArray(list) ? list : [])].filter(Boolean);
  const by = sortBy === 'name'
    ? (a, b) => String(a.title || 'Untitled').localeCompare(String(b.title || 'Untitled'), uiLocale(), { sensitivity: 'base', numeric: true })
    : sortBy === 'created' ? (a, b) => created(b) - created(a) : (a, b) => updated(b) - updated(a);
  return arr.sort((a, b) => (!!b.pinned !== !!a.pinned ? (b.pinned ? 1 : -1) : by(a, b)));
}

/** Which chats the sidebar lists under the Show choices. */
export function visibleConvs(convs, view, ctx = {}) {
  const v = normalizeView(view);
  const hidden = new Set(v.hiddenStatus);
  const ids = new Set((convs || []).map((c) => c && c.id));
  return (convs || []).filter((c) => {
    if (!c) return false;
    if (c.archived && !v.showArchived) return false;
    if (!v.showSubchats && c.parentId && ids.has(c.parentId)) return false;
    if (hidden.size && hidden.has(statusOf(c, ctx))) return false;
    return true;
  });
}

/**
 * Groups for the non-project modes: [{ key, label, convs }].
 * Section: the user's sections in their order, then "No section".
 * Status: in the order of STATUSES. None: one list.
 */
export function groupFlat(convs, view, { sections = [], running, waiting, wsMap = {} } = {}) {
  const v = normalizeView(view);
  const list = sortConvs(convs, v.sortBy);
  if (v.groupBy === 'none') return [{ key: 'all', label: 'All chats', convs: list }];
  if (v.groupBy === 'branch') {
    // One group per repository branch (a worktree is its branch), then plain folders, then chats with none.
    const by = new Map();
    for (const c of list) {
      const b = branchOf(c, wsMap);
      if (!by.has(b.key)) by.set(b.key, { key: b.key, label: b.label, branch: b.branch, convs: [] });
      by.get(b.key).convs.push(c);
    }
    const out = [...by.values()];
    const rank = (g) => (g.key === 'nobranch' ? 2 : g.branch ? 0 : 1);
    return out.sort((a, b) => rank(a) - rank(b) || (v.sortBy === 'name' ? a.label.localeCompare(b.label, uiLocale(), { sensitivity: 'base', numeric: true }) : 0));
  }
  if (v.groupBy === 'status') {
    return STATUSES.map((s) => ({ key: 'status:' + s.id, label: s.label, status: s.id, convs: list.filter((c) => statusOf(c, { running, waiting }) === s.id) }))
      .filter((g) => g.convs.length);
  }
  // section
  const out = sections.map((name) => ({ key: 'folder:' + name, label: name, section: name, convs: list.filter((c) => c.folder === name) }));
  const rest = list.filter((c) => !c.folder || !sections.includes(c.folder));
  if (rest.length) out.push({ key: 'nosection', label: 'No section', convs: rest });
  return out;
}

/** Chats a chat may be nested under: not itself and not one of its own sub-chats. */
export function nestTargets(convs, id, query = '') {
  const all = (convs || []).filter(Boolean);
  const kids = new Map();
  for (const c of all) if (c.parentId) { if (!kids.has(c.parentId)) kids.set(c.parentId, []); kids.get(c.parentId).push(c.id); }
  const blocked = new Set([id]);
  const stack = [id];
  while (stack.length) { const k = stack.pop(); for (const x of kids.get(k) || []) if (!blocked.has(x)) { blocked.add(x); stack.push(x); } }
  const q = String(query || '').trim().toLowerCase();
  // The title or the chat's folder ("astro" finds the chats in astrology-site).
  return sortConvs(all.filter((c) => !blocked.has(c.id) && !c.archived && (!q || `${c.title || ''} ${c.cwd || ''}`.toLowerCase().includes(q))), 'updated');
}

/** Single-key shortcuts while a chat's menu is open. */
export const MENU_KEYS = { p: 'pin', u: 'unread', r: 'rename', f: 'fork', a: 'archive', d: 'delete' };

// ---- Item 54, second pass (5 Dec): Group by Branch, sections in your order, folds remembered, Run elsewhere.

const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p || '');

/** The branch group of a chat, from the workspace map (electron/workspace-map.js) of its folder. */
export function branchOf(c, map = {}) {
  const info = c && c.cwd && map ? map[c.cwd] : null;
  if (info && (info.branch || info.detached)) {
    const br = info.branch || 'detached HEAD';
    const repo = info.name || baseName(info.repo || info.top || c.cwd);
    return { key: `branch:${info.repo || info.top || c.cwd}#${br}`, label: `${repo} · ${br}`, branch: br };
  }
  if (c && c.cwd) return { key: 'dir:' + c.cwd, label: baseName(c.cwd), branch: '' };
  return { key: 'nobranch', label: 'No folder', branch: '' };
}

/** A section moved one place up (delta -1) or down (+1) in the list. */
export function moveSection(list, name, delta) {
  const a = Array.isArray(list) ? [...list] : [];
  const i = a.indexOf(name);
  const j = i + (delta < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= a.length) return a;
  [a[i], a[j]] = [a[j], a[i]];
  return a;
}

export const FOLD_KEY = 'autobot:sidebarFolded';
/** Folded projects, branch cards and sections, remembered across restarts (only the folded ones). */
export function loadFolded(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const o = JSON.parse((storage && storage.getItem(FOLD_KEY)) || '{}');
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    return Object.fromEntries(Object.entries(o).filter(([k, v]) => v === true && typeof k === 'string' && k.length < 600).slice(0, 400));
  } catch (_) { return {}; }
}
export function saveFolded(map, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const kept = Object.fromEntries(Object.entries(map || {}).filter(([, v]) => v === true).slice(-400));
    if (storage) storage.setItem(FOLD_KEY, JSON.stringify(kept));
  } catch (_) {}
}

/** Where a chat can run (Settings › Environments): this computer, SSH hosts (saved and from ~/.ssh/config), remote servers, dev containers, WSL distros. */
export function envChoices(st) {
  const s = st && typeof st === 'object' ? st : {};
  const act = s.active || { kind: 'local' };
  const on = (kind, id) => act.kind === kind && (kind === 'local' || act.id === id);
  const out = [{ kind: 'local', id: null, label: 'This computer', sub: '', cwd: '', on: on('local') }];
  const seen = new Set();
  for (const h of [...(s.sshProfiles || []), ...(s.sshConfigHosts || [])]) {
    if (!h || !h.id || seen.has(h.id)) continue;
    seen.add(h.id);
    out.push({ kind: 'ssh', id: h.id, label: h.name || h.host || h.id, sub: `${h.username ? h.username + '@' : ''}${h.host || ''}`, cwd: h.remoteCwd || '', on: on('ssh', h.id) });
  }
  for (const r of s.remoteProfiles || []) {
    if (!r || !r.id) continue;
    out.push({ kind: 'remote', id: r.id, label: r.name || r.url || r.id, sub: r.url || '', cwd: r.remoteCwd || '', on: on('remote', r.id) });
  }
  // Dev containers and WSL distros (1.8.1): files stay here, the shell runs inside.
  for (const c of [...containerChoices(s), ...wslChoices(s)]) out.push({ kind: c.kind, id: c.id, label: c.label, sub: c.sub, cwd: c.cwd, on: c.on });
  return out;
}
