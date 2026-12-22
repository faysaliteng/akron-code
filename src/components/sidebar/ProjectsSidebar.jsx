import React, { useState, useMemo, useEffect, useRef } from 'react';
import { countOf } from '../../utils/plural.js';
import { Icon } from '../Icon.jsx';
import { childrenByParent } from '../../utils/subchats.js';
import { askText } from '../TextPromptDialog.jsx';
import { loadFolders, saveFolders, folderList, renameFolder, deleteFolder, cleanFolderName } from './convFolders.js';
import { ModelLogo, resolveModelBrand } from '../ModelLogo.jsx';
import { shortModel, convModel, convModels, projectKeyOf, projectLabelOf, worktreesOf, cwdsKey } from './workspaceTree.js';
import { branchPills } from './branchPills.js';
import { useInboxUnread } from '../inbox/inboxUnread.js';
// Item 58 (c, d): machine headers and drag to reorder projects.
import { machineOf, machineLabel, machineGroups, moveId } from '../../utils/projectSystem.js';
import '../../styles/projects-58.css';
import { onActivateKey } from '../../utils/a11y.js';

/** One logo per vendor the chat used (up to three, then "+N"), every model named on hover. */
function ConvModelLogos({ models }) {
  const brands = [];
  const seen = new Set();
  for (const m of models) {
    const b = resolveModelBrand({ model: m });
    if (!seen.has(b)) { seen.add(b); brands.push(m); }
  }
  if (!brands.length) return null;
  const shown = brands.slice(0, 3);
  const more = brands.length - shown.length;
  const title = models.length > 1 ? `Models in this chat: ${models.join(', ')}` : models[0];
  return (
    <span className={'conv-logo-stack' + (shown.length > 1 ? ' multi' : '')} title={title} data-testid="conv-logo-stack" aria-label={title} role="img">
      {shown.map((m) => <ModelLogo key={m} model={m} size={12} className="conv-logo" title={title} />)}
      {more > 0 && <span className="conv-logo-more">+{more}</span>}
    </span>
  );
}
import { GROUP_BY, SORT_BY, STATUSES, DEFAULT_VIEW, loadView, saveView, isDefaultView, visibleConvs, groupFlat, sortConvs, nestTargets, MENU_KEYS, moveSection, loadFolded, saveFolded, envChoices } from './sidebarView.js';
import { switchEnvironmentTo, envIcon } from '../../utils/envSwitch.js';
import { isComposingEvent } from '../../utils/imeGuard.js';

const STATUS_TITLE = {
  interrupted: 'Interrupted: Akron closed while this reply was being written — open it and press Retry',
  blocked: 'Blocked: needs your approval or the last reply failed',
  review: 'Ready for review: the last reply changed files',
  done: 'Done',
};

export function formatRelativeAge(ts, now = Date.now()) {
  const n = Number(ts) || 0;
  if (!n) return '';
  const diffSec = Math.max(0, Math.floor((now - n) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d`;
  return `${Math.floor(days / 30)}mo`;
}

function projectNameFromCwd(cwd) {
  if (!cwd) return 'General Workspace';
  const clean = String(cwd).replace(/[\\/]+$/, '');
  const seg = clean.split(/[\\/]/).pop();
  return seg || clean;
}

export function ProjectsSidebar({
  convs = [],
  projects = [],
  activeId,
  panel,
  collapsed = false,
  streaming,
  streamingConvId,
  streamingConvIds,
  sessionHealthMap = {},
  waitingPermissionConvIds = new Set(),
  pinnedProjectCwds = [],
  onTogglePinProject,
  onSelectConv,
  onNewChatInProject,
  onDeleteConv,
  onRestoreConvs = null, // plan item 78b: Undo after a bulk delete
  onOpenTrash = null, // plan item 78b: "Recently deleted"
  onTogglePinConv,
  onRenameConv,
  onArchiveConv,
  onNewSubchat,
  onOpenProjectSettings,
  onUnstickConv,
  onUpdateConvs, // (fn: convs => convs) — sections write the conversation's `folder`
  onForkConv, // item 54: fork the whole chat
  onViewAll, // item 54: open the full list (Search)
  hiddenProjectPaths = [], // item 58: projects hidden on the Projects page
  onOpenProjects,
  onReorderProjects = null, // item 58 (d): (ids) => save the dragged order
  onNewWorkspace = null, // item 58 (a): open "New workspace…" for a project
  recentsLabel = 'Recents',
}) {
  const [projDrag, setProjDrag] = useState(''); // id of the project head being dragged
  const [projDropOn, setProjDropOn] = useState('');
  const [menuConvId, setMenuConvId] = useState(null);
  // Sub-chats sit under their parent (folded state per parent; open by default).
  const kids = useMemo(() => childrenByParent(convs), [convs]);
  const convIds = useMemo(() => new Set((convs || []).map((c) => c && c.id)), [convs]);
  const [foldedKids, setFoldedKids] = useState({});
  const [renamingConvId, setRenamingConvId] = useState(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [hoverInfo, setHoverInfo] = useState(null);
  // Hand test of item 82, 4 Dec 06:06: a chat's preview card stayed over the composer for minutes.
  // The row under the pointer was removed when the list re-sorted after launch, and a removed row
  // never gets "pointer left". While a card shows, it closes once its row is gone or no longer hovered.
  useEffect(() => {
    const el = hoverInfo && hoverInfo.el;
    if (!el) return undefined;
    const t = setInterval(() => {
      let still = false;
      try { still = el.isConnected && el.matches(':hover'); } catch (_) { still = el.isConnected; }
      if (!still) setHoverInfo(null);
    }, 400);
    return () => clearInterval(t);
  }, [hoverInfo]);
  const [collapsedGroups, setCollapsedGroups] = useState(() => loadFolded()); // item 54 (c): folds are remembered
  useEffect(() => { saveFolded(collapsedGroups); }, [collapsedGroups]);
  const treeRef = useRef(null);
  // Select several conversations and delete them together. Selection mode
  // starts from a row's menu ("Select…") or a Cmd/Ctrl/Shift-click on a row.
  const [selected, setSelected] = useState(() => new Set());
  const [selecting, setSelecting] = useState(false);
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const toggleSelected = (id) => { setConfirmBulk(false); setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; }); };
  const endSelecting = () => { setSelecting(false); setSelected(new Set()); setConfirmBulk(false); };
  // Deleting every chat (or more than ten when that is all of them) asks for the number to be typed.
  const [typedCount, setTypedCount] = useState('');
  const [undo, setUndo] = useState(null); // { ids, n } for 10 s after a bulk delete
  useEffect(() => {
    if (!undo) return undefined;
    const t = setTimeout(() => setUndo(null), 10000);
    return () => clearTimeout(t);
  }, [undo]);
  const deleteSelected = async () => {
    if (!confirmBulk) { setConfirmBulk(true); setTypedCount(''); return; }
    if (allSelected && typedCount.trim() !== String(selected.size)) return;
    setBulkBusy(true);
    // One at a time: each delete runs the same checks as a single delete
    // (compliance gate, stopping a running agent, clearing its queue). Each goes to
    // "Recently deleted" for 30 days, and the Undo bar brings the whole batch back.
    const ids = [...selected];
    for (const id of ids) { try { await onDeleteConv(id); } catch (_) {} }
    setBulkBusy(false);
    endSelecting();
    if (onRestoreConvs) setUndo({ ids, n: ids.length });
  };
  // User folders (convFolders.js).
  const [savedFolders, setSavedFolders] = useState(() => loadFolders());
  const folders = useMemo(() => folderList(savedFolders, convs), [savedFolders, convs]);
  const [menuMode, setMenuMode] = useState(''); // '' | 'move' (row menu shows the folder list)
  const [menuUp, setMenuUp] = useState(false); // near the bottom of the window the menu opens upward
  // Menus are fixed to the window (not inside the scrolling list), so they are never clipped.
  const [menuAt, setMenuAt] = useState(null);
  const menuAnchorRef = useRef(null); // { el, top } of the ⋮ that opened the menu
  const [nestQuery, setNestQuery] = useState('');
  // Item 54: Group by / Sort by / Show, remembered (sidebarView.js).
  const [view, setViewState] = useState(() => loadView());
  const setView = (patch) => setViewState((v) => { const n = { ...v, ...patch }; saveView(n); return n; });
  const [viewMenu, setViewMenu] = useState(null); // { top, left } when open
  const [viewSub, setViewSub] = useState('');
  const placeMenu = (el, width = 236, height = 340) => {
    try {
      const r = el.getBoundingClientRect();
      const up = window.innerHeight - r.bottom < height;
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, r.right - width));
      return up ? { up, left, bottom: Math.max(8, window.innerHeight - r.top + 4), maxHeight: Math.max(160, r.top - 56) } : { up, left, top: r.bottom + 4, maxHeight: Math.max(160, window.innerHeight - r.bottom - 34) };
    } catch (_) { return { up: false, left: 8, top: 60, maxHeight: 400 }; }
  };
  const [dropKey, setDropKey] = useState('');
  const setFolders = (list) => { setSavedFolders(list); saveFolders(list); };
  const moveTo = (ids, name) => {
    if (!onUpdateConvs || !ids || !ids.length) return;
    const f = name ? cleanFolderName(name) : undefined;
    if (f && !savedFolders.includes(f)) setFolders([...savedFolders, f]);
    const set = new Set(ids);
    onUpdateConvs((cs) => cs.map((c) => (c && set.has(c.id) ? { ...c, folder: f } : c)));
  };
  const newFolder = async (thenMove) => {
    const name = cleanFolderName(await askText('New section name'));
    if (!name) return;
    if (!savedFolders.includes(name)) setFolders([...savedFolders, name]);
    if (thenMove && thenMove.length) moveTo(thenMove, name);
  };
  const renameUserFolder = async (name) => {
    const to = cleanFolderName(await askText('Rename section', name));
    if (!to || to === name) return;
    setFolders(renameFolder(folders, [], name, to).folders);
    if (onUpdateConvs) onUpdateConvs((cs) => renameFolder([], cs, name, to).convs);
  };
  // Item 54 (c): sections in the user's order, and a new chat straight into a section. The
  // chat exists only once its first message is sent ('akron:draft-chat-created'); it is put in
  // the section then. Opening another chat first cancels it.
  const moveUserFolder = (name, delta) => setFolders(moveSection(folders, name, delta));
  const sectionDraftRef = useRef('');
  const [sectionAssign, setSectionAssign] = useState(null); // { id, name }
  const newChatInSection = (name) => { if (!onNewChatInProject) return; onNewChatInProject(''); sectionDraftRef.current = name; };
  useEffect(() => {
    const on = (e) => { const name = sectionDraftRef.current; sectionDraftRef.current = ''; const id = e && e.detail && e.detail.convId; if (name && id) setSectionAssign({ id, name }); };
    window.addEventListener('akron:draft-chat-created', on);
    return () => window.removeEventListener('akron:draft-chat-created', on);
  }, []);
  useEffect(() => { if (activeId) sectionDraftRef.current = ''; }, [activeId]);
  useEffect(() => {
    if (!sectionAssign || !(convs || []).some((c) => c && c.id === sectionAssign.id)) return;
    moveTo([sectionAssign.id], sectionAssign.name);
    setSectionAssign(null);
  }, [convs, sectionAssign]); // eslint-disable-line react-hooks/exhaustive-deps
  // Item 54 (b): Run elsewhere: this chat on another computer (an SSH host, a VM reached over SSH, a remote server).
  const [envList, setEnvList] = useState(null);
  const openRunElsewhere = async () => {
    setMenuMode('run'); setEnvList(null);
    try { const st = window.autobot && window.autobot.envGetState ? await window.autobot.envGetState() : null; setEnvList(envChoices(st)); } catch (_) { setEnvList(envChoices(null)); }
  };
  const runElsewhere = async (c, env) => {
    setMenuConvId(null); setMenuMode('');
    onSelectConv(c.id);
    const say = (text) => { try { window.dispatchEvent(new CustomEvent('akron:notice', { detail: { text } })); } catch (_) {} };
    try {
      // A dev container is brought up first (utils/envSwitch.js); the rest switch directly.
      const r = env.kind === 'container'
        ? await switchEnvironmentTo({ kind: 'container', id: env.id }, { api: window.autobot })
        : await window.autobot.envSetActive(env.kind === 'local' ? { kind: 'local' } : { kind: env.kind, id: env.id, cwd: env.cwd || '' });
      if (r && r.ok) say(env.kind === 'local' ? `“${c.title || 'Untitled'}” runs on this computer.` : `“${c.title || 'Untitled'}” now runs on ${env.label}${env.cwd ? '' : '. Pick its folder there with the folder button under the message box'}.`);
      else say((r && r.error) || 'Could not switch where this chat runs.');
    } catch (e) { say(String((e && e.message) || e)); }
  };
  const deleteUserFolder = (name) => {
    setFolders(folders.filter((f) => f !== name));
    if (onUpdateConvs) onUpdateConvs((cs) => deleteFolder([], cs, name).convs);
  };
  const dragIds = (e) => { try { const a = JSON.parse(e.dataTransfer.getData('text/akron-convs') || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch (_) { return []; } };
  const isConvDrag = (e) => Array.from((e.dataTransfer && e.dataTransfer.types) || []).includes('text/akron-convs');

  useEffect(() => {
    if (!selecting) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') endSelecting(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selecting]);

  useEffect(() => {
    if (!menuConvId) return undefined;
    const onDocDown = (e) => {
      if (e.target && e.target.closest && e.target.closest('.conv-menu-pop, .conv-menu-trigger')) return;
      setMenuConvId(null);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { if (menuMode) setMenuMode(''); else setMenuConvId(null); return; }
      // Item 54: single-key shortcuts while the menu is open (not while typing in its search box).
      if (menuMode || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const act = MENU_KEYS[String(e.key || '').toLowerCase()];
      if (act) { e.preventDefault(); runMenuAction(act, menuConvId); }
    };
    // The menu is fixed to the window: close it when the list scrolls under it.
    // A tiny scroll (the list bringing the focused ⋮ into view) must not close it.
    const onScroll = (e) => {
      if (e.target && e.target.closest && e.target.closest('.conv-menu-pop')) return;
      const a = menuAnchorRef.current;
      try { if (a && a.el && a.el.isConnected && Math.abs(a.el.getBoundingClientRect().top - a.top) < 8) return; } catch (_) {}
      setMenuConvId(null);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menuConvId, menuMode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!viewMenu) return undefined;
    const close = () => { setViewMenu(null); setViewSub(''); };
    const onDocDown = (e) => { if (e.target && e.target.closest && e.target.closest('.view-menu, .recents-view')) return; close(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const onScroll = (e) => { if (e.target && e.target.closest && e.target.closest('.view-menu')) return; close(); };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => { document.removeEventListener('mousedown', onDocDown); document.removeEventListener('keydown', onKey); window.removeEventListener('scroll', onScroll, true); };
  }, [viewMenu]);

  // Item 54: one place for every row action (menu clicks and single-key shortcuts).
  const patchConv = (id, patch) => { if (onUpdateConvs) onUpdateConvs((cs) => cs.map((x) => (x && x.id === id ? { ...x, ...patch } : x))); };
  const runMenuAction = (act, id) => {
    const c = (convs || []).find((x) => x && x.id === id);
    if (!c) return;
    setMenuConvId(null); setMenuMode(''); setHoverInfo(null);
    if (act === 'pin' && onTogglePinConv) onTogglePinConv(id);
    else if (act === 'unread') patchConv(id, { unread: !c.unread });
    else if (act === 'rename' && onRenameConv) { setRenameDraft(c.title || ''); setRenamingConvId(id); }
    else if (act === 'fork' && onForkConv) onForkConv(id);
    else if (act === 'archive' && onArchiveConv) onArchiveConv(id);
    else if (act === 'delete' && onDeleteConv) onDeleteConv(id);
  };

  const commitRename = (cid) => {
    const trimmed = String(renameDraft || '').trim();
    if (trimmed && onRenameConv) onRenameConv(cid, trimmed);
    setRenamingConvId(null);
    setRenameDraft('');
  };

  const pinnedSet = useMemo(() => new Set(Array.isArray(pinnedProjectCwds) ? pinnedProjectCwds : []), [pinnedProjectCwds]);

  // Item 50 (Orca-style tree): which repository, worktree and branch each
  // chat folder is in (electron/workspace-map.js). Refreshed when the folders
  // change and when a turn ends (an agent may have switched branch).
  const [wsMap, setWsMap] = useState({});
  const folderKey = useMemo(() => cwdsKey(convs, projects), [convs, projects]);
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (!api || !api.gitWorkspaceMap || !folderKey) return undefined;
    let alive = true;
    const t = setTimeout(() => {
      api.gitWorkspaceMap({ cwds: folderKey.split('\n') }).then((m) => { if (alive && m && typeof m === 'object' && m.ok !== false) setWsMap(m); }).catch(() => {});
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [folderKey, streaming]);

  const runningSet = useMemo(() => (streamingConvIds && typeof streamingConvIds.has === 'function' ? streamingConvIds : new Set()), [streamingConvIds]);
  const inboxUnread = useInboxUnread(); // item 57d: results finished while you were elsewhere
  const shownConvs = useMemo(() => visibleConvs(convs, view, { running: runningSet, waiting: waitingPermissionConvIds }), [convs, view, runningSet, waitingPermissionConvIds]);

  const groups = useMemo(() => {
    if (view.groupBy !== 'project') {
      // Item 54: Section, Status or None. Sections keep their header actions.
      return groupFlat(shownConvs, view, { sections: folders, running: runningSet, waiting: waitingPermissionConvIds, wsMap })
        .map((g) => ({ key: g.key, label: g.label, cwd: view.groupBy === 'branch' ? ((g.convs[0] && g.convs[0].cwd) || '') : '', pinned: false, project: null, userFolder: Boolean(g.section), flat: true, status: g.status || '', branch: g.branch || '', convs: g.convs }));
    }
    const byKey = new Map();
    const ensureGroup = (key, label, cwd, projectObj = null, userFolder = false) => {
      if (!byKey.has(key)) {
        byKey.set(key, {
          key,
          label,
          cwd: cwd || '',
          pinned: pinnedSet.has(key) || !!(projectObj && projectObj.pinned),
          project: projectObj,
          userFolder,
          convs: [],
        });
      }
      return byKey.get(key);
    };
    for (const f of folders) ensureGroup('folder:' + f, f, '', null, true);

    for (const p of (Array.isArray(projects) ? projects : [])) {
      if (!p) continue;
      const key = projectKeyOf(p.cwd, wsMap) || p.id || p.name;
      const g = ensureGroup(key, p.name || projectNameFromCwd(p.cwd), p.cwd || '', p);
      if (p.cwd && pinnedSet.has(p.cwd)) g.pinned = true;
    }

    const sortedConvs = sortConvs(shownConvs, view.sortBy);

    for (const c of sortedConvs) {
      const fname = cleanFolderName(c.folder);
      if (fname) { ensureGroup('folder:' + fname, fname, '', null, true).convs.push(c); continue; }
      // Every worktree of one repository lands in the same project.
      const info = c.cwd ? wsMap[c.cwd] : null;
      const key = (c.cwd && projectKeyOf(c.cwd, wsMap)) || c.projectId || '__general__';
      const label = c.projectName || (c.cwd ? projectLabelOf(c.cwd, wsMap, projectNameFromCwd(c.cwd)) : 'Conversations');
      const g = ensureGroup(key, label, info ? info.repo : (c.cwd || ''), null);
      if (c.cwd && pinnedSet.has(c.cwd)) g.pinned = true;
      g.convs.push(c);
    }

    const hiddenSet = new Set((hiddenProjectPaths || []).map(String));
    return [...byKey.values()].filter((g) => g.userFolder || !(hiddenSet.has(g.key) || (g.cwd && hiddenSet.has(g.cwd)))).sort((a, b) => {
      // The user's own folders first, in the order they were made.
      if (a.userFolder !== b.userFolder) return a.userFolder ? -1 : 1;
      if (a.userFolder) return folders.indexOf(a.label) - folders.indexOf(b.label);
      // Item 58 (c): projects under their machine, this computer first.
      const ma = machineOf(a); const mb = machineOf(b);
      if (ma !== mb) return ma === 'local' ? -1 : mb === 'local' ? 1 : ma.localeCompare(mb);
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      // Item 58 (d): "Your project order": dragged projects in their saved order, the rest after.
      if (view.sortBy === 'manual') {
        const oa = a.project && Number.isFinite(a.project.storeOrder) ? a.project.storeOrder : Infinity;
        const ob = b.project && Number.isFinite(b.project.storeOrder) ? b.project.storeOrder : Infinity;
        if (oa !== ob) return oa - ob;
      }
      // Item 54: projects follow Sort by, like the chats inside them.
      if (!a.convs.length !== !b.convs.length) return a.convs.length ? -1 : 1;
      if (view.sortBy === 'name') return String(a.label).localeCompare(String(b.label), undefined, { sensitivity: 'base', numeric: true });
      const when = (g) => g.convs.reduce((m, c) => Math.max(m, Number(view.sortBy === 'created' ? (c.createdAt || c.ts) : (c.updatedAt || c.ts)) || 0), 0);
      return when(b) - when(a);
    });
  }, [shownConvs, projects, pinnedSet, folders, wsMap, view, runningSet, waitingPermissionConvIds, hiddenProjectPaths]);
  // "All" means the chats this list shows: archived and filtered-out ones were ticked, and deleted, unseen (hunt 61).
  const listedIds = [...new Set(groups.flatMap((g) => g.convs.map((c) => c.id)))];
  const allSelected = selected.size > 10 && selected.size >= listedIds.length;

  // Item 69: "Show current chat" (sidebar foot) asks for a row: unfold its project, branch card and
  // parent chat, scroll it into view and flash it. detail.found tells the button it was there.
  useEffect(() => {
    const onReveal = (e) => {
      const id = e && e.detail && e.detail.id;
      if (!id) return;
      const grp = groups.find((g) => (g.convs || []).some((c) => c && c.id === id));
      if (!grp) return;
      e.detail.found = true;
      const open = { [grp.key]: false };
      const cards = !grp.userFolder && !grp.flat ? worktreesOf(grp.convs, wsMap) : null;
      const card = cards && cards.find((cd) => cd.convs.some((c) => c && c.id === id));
      if (card) open['wt:' + card.key] = false;
      setCollapsedGroups((m) => ({ ...m, ...open }));
      const conv = (convs || []).find((c) => c && c.id === id);
      if (conv && conv.parentId) setFoldedKids((m) => ({ ...m, [conv.parentId]: false }));
      setTimeout(() => {
        const root = treeRef.current || document;
        const row = root.querySelector(`[data-conv-id="${String(id).replace(/["\\]/g, '\\$&')}"]`);
        if (!row) return;
        try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) { row.scrollIntoView(); }
        row.classList.remove('sbc-flash');
        void row.offsetWidth; // restart the flash
        row.classList.add('sbc-flash');
        setTimeout(() => row.classList.remove('sbc-flash'), 1300);
      }, 40);
    };
    window.addEventListener('akron:reveal-conv', onReveal);
    return () => window.removeEventListener('akron:reveal-conv', onReveal);
  }, [groups, wsMap, convs]);

  // One agent row (also used inside the branch cards).
  const renderConv = (c, grp) => {
              const isSub = Boolean(c.parentId && convIds.has(c.parentId));
              const subCount = (kids.get(c.id) || []).length;
              const isWorking = !!(
                (streamingConvIds && typeof streamingConvIds.has === 'function' && streamingConvIds.has(c.id))
                || (streaming && (streamingConvId === c.id || (!streamingConvId && c.id === activeId)))
              );
              const sh = sessionHealthMap[c.id];
              const hStatus = sh && (sh.status === 'bad' || sh.status === 'warn' || sh.status === 'ok') ? sh.status : 'ok';
              const lastMsg = Array.isArray(c.messages) && c.messages.length ? c.messages[c.messages.length - 1] : null;
              const relTime = formatRelativeAge(c.updatedAt || c.ts);
              // Claude-style status, derived locally (no model call).
              const statusLabel = (() => {
                if (isWorking) return '';
                try { if (localStorage.getItem('autobot:statusLabels') === '0') return ''; } catch (_) {}
                const blocked = waitingPermissionConvIds.has(c.id) || Boolean(lastMsg && lastMsg.error);
                const wrote = lastMsg && lastMsg.role === 'assistant' && Array.isArray(lastMsg.tools)
                  && lastMsg.tools.some((t) => t && /^(Write|Edit|MultiEdit|StrReplace|ApplyPatch)$/.test(String(t.name || '')));
                return lastMsg && lastMsg.interrupted && !waitingPermissionConvIds.has(c.id) ? 'interrupted' : blocked ? 'blocked' : (wrote ? 'review' : (lastMsg && lastMsg.role === 'assistant' ? 'done' : ''));
              })();
              return (
                <div
                  key={c.id}
                  data-conv-id={c.id}
                  className={'conv proj-conv-row ' + (isSub ? 'sub ' : '') + (c.id === activeId && panel === 'chats' ? 'on ' : '') + (menuConvId === c.id ? 'menu-open' : '')}
                  role="button"
                  tabIndex={0}
                  aria-current={c.id === activeId && panel === 'chats' ? 'page' : undefined}
                  aria-pressed={selecting ? selected.has(c.id) : undefined}
                  onKeyDown={onActivateKey(() => { if (renamingConvId === c.id) return; if (selecting) { toggleSelected(c.id); return; } if (c.unread) patchConv(c.id, { unread: false }); onSelectConv(c.id); })}
                  draggable={Boolean(onUpdateConvs) && renamingConvId !== c.id}
                  onDragStart={(e) => { setHoverInfo(null); setMenuConvId(null); const ids = selecting && selected.has(c.id) ? [...selected] : [c.id]; e.dataTransfer.setData('text/akron-convs', JSON.stringify(ids)); e.dataTransfer.effectAllowed = 'move'; }}
                  onDragEnd={() => setDropKey('')}
                  onClick={(e) => {
                    if (renamingConvId === c.id) return;
                    if (selecting || e.metaKey || e.ctrlKey || e.shiftKey) { e.preventDefault(); setHoverInfo(null); setSelecting(true); toggleSelected(c.id); return; }
                    if (c.unread) patchConv(c.id, { unread: false });
                    onSelectConv(c.id);
                  }}
                  onMouseEnter={(e) => {
                    if (menuConvId || renamingConvId) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHoverInfo({
                      el: e.currentTarget,
                      top: Math.max(48, Math.min(window.innerHeight - 160, rect.top)),
                      title: c.title || 'Untitled',
                      cwd: c.cwd || grp.label,
                      model: c.model || '',
                      msgCount: Array.isArray(c.messages) ? c.messages.length : 0,
                      snippet: lastMsg && typeof lastMsg.content === 'string' ? lastMsg.content.slice(0, 120) : 'Empty conversation',
                      working: isWorking,
                    });
                  }}
                  onMouseLeave={() => setHoverInfo(null)}
                >
                  {selecting && <input type="checkbox" className="conv-check" checked={selected.has(c.id)} readOnly tabIndex={-1} aria-label={'Select ' + (c.title || 'conversation')} />}
                  {isWorking ? (
                    <span className="pulse-4dot" title="Agent working">
                      <span /><span /><span /><span />
                    </span>
                  ) : (
                    <>
                      {c.pinned && <span className="conv-pin" title="Pinned"><Icon name="Pin" size={11} /></span>}
                      {/* Item 50 (Orca-style): the state is the mark at the start of the row, so the title keeps its room. */}
                      {hStatus === 'ok' && statusLabel
                        ? <span className={'conv-st ' + statusLabel} role="img" aria-label={statusLabel} title={STATUS_TITLE[statusLabel]} data-status={statusLabel} />
                        : <span className={'health-dot ' + hStatus} title={sh ? `Health: ${hStatus} (${sh.score})` : 'Healthy'} />}
                    </>
                  )}
                  {convModels(c).length > 0 && <ConvModelLogos models={convModels(c)} />}
                  {renamingConvId === c.id ? (
                    <input aria-label="Chat name"
                      type="text"
                      className="conv-rename-input"
                      data-testid="conv-rename-input"
                      value={renameDraft}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (isComposingEvent(e)) return;
                        if (e.key === 'Enter') { e.preventDefault(); commitRename(c.id); }
                        else if (e.key === 'Escape') { e.preventDefault(); setRenamingConvId(null); setRenameDraft(''); }
                      }}
                      onBlur={() => commitRename(c.id)}
                    />
                  ) : (
                    <div className={'conv-title' + (c.unread ? ' unread' : '')}>{c.title || 'Untitled'}</div>
                  )}
                  {subCount > 0 && (
                    <button type="button" className="conv-sub-toggle" title={foldedKids[c.id] ? `Show ${subCount} sub-chat${subCount === 1 ? '' : 's'}` : 'Hide sub-chats'} aria-expanded={!foldedKids[c.id]}
                      onClick={(e) => { e.stopPropagation(); setFoldedKids((f) => ({ ...f, [c.id]: !f[c.id] })); }}>
                      <Icon name={foldedKids[c.id] ? 'CaretRight' : 'CaretDown'} size={10} />{subCount}
                    </button>
                  )}
                  {(hStatus === 'bad' || hStatus === 'warn') && onUnstickConv && (
                    <button
                      type="button"
                      className="btn-mini"
                      style={{ padding: '1px 5px', fontSize: 10 }}
                      onClick={(e) => { e.stopPropagation(); onUnstickConv(c.id, sh); }}
                    >Unstick</button>
                  )}
                  {waitingPermissionConvIds.has(c.id) && (
                    <span className="conv-perm-bell" title="Waiting for approval">
                      <Icon name="Notification" size={11} />
                    </span>
                  )}
                  {c.unread && <span className="conv-unread" title="Unread" aria-label="Unread" />}
                  {c.archived && <span className="conv-archived" title="Archived">archived</span>}
                  {convModel(c) && convModel(c) !== 'default' && <span className="conv-model" title={convModels(c).length > 1 ? `Models in this chat: ${convModels(c).join(', ')}` : convModel(c)}>{shortModel(convModel(c))}</span>}
                  {relTime && <span className="conv-rel-time">{relTime}</span>}
                  <button
                    type="button"
                    className="proj-mini-btn conv-menu-trigger"
                    title="Conversation options"
                    aria-label="Conversation options"
                    aria-expanded={menuConvId === c.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      setHoverInfo(null);
                      setMenuMode('');
                      const at = placeMenu(e.currentTarget, 240, 420);
                      try { menuAnchorRef.current = { el: e.currentTarget, top: e.currentTarget.getBoundingClientRect().top }; } catch (_) { menuAnchorRef.current = null; }
                      setMenuUp(at.up); setMenuAt(at); setNestQuery('');
                      setMenuConvId((cur) => (cur === c.id ? null : c.id));
                    }}
                  >
                    <Icon name="DotsVertical" size={12} />
                  </button>
                  {menuConvId === c.id && (() => {
                    const pos = menuAt || {};
                    const style = { position: 'fixed', left: pos.left, top: pos.up ? 'auto' : pos.top, bottom: pos.up ? pos.bottom : 'auto', right: 'auto', maxHeight: pos.maxHeight, overflowY: 'auto', zIndex: 400 };
                    const key = (k) => <kbd className="conv-menu-key">{k}</kbd>;
                    const back = <button type="button" role="menuitem" className="conv-menu-back" onClick={() => setMenuMode('')}><Icon name="ArrowLeft" size={13} /><span>Back</span></button>;
                    if (menuMode === 'move') return (
                      <div className={'conv-menu-pop fixed' + (menuUp ? ' up' : '')} style={style} role="menu" aria-label="Move to section" onClick={(e) => e.stopPropagation()}>
                        {back}
                        <div className="conv-menu-title">Move to section</div>
                        {folders.filter((f) => f !== c.folder).map((f) => (
                          <button key={f} type="button" role="menuitem" onClick={() => { setMenuConvId(null); setMenuMode(''); moveTo([c.id], f); }}>
                            <Icon name="Folder" size={13} />
                            <span>{f}</span>
                          </button>
                        ))}
                        <button type="button" role="menuitem" onClick={() => { setMenuConvId(null); setMenuMode(''); newFolder([c.id]); }}>
                          <Icon name="FolderPlus" size={13} />
                          <span>New section…</span>
                        </button>
                        {c.folder && (
                          <button type="button" role="menuitem" onClick={() => { setMenuConvId(null); setMenuMode(''); moveTo([c.id], null); }}>
                            <Icon name="FolderOpen" size={13} />
                            <span>Remove from “{c.folder}”</span>
                          </button>
                        )}
                      </div>
                    );
                    if (menuMode === 'run') return (
                      <div className={'conv-menu-pop fixed' + (menuUp ? ' up' : '')} style={{ ...style, width: 280 }} role="menu" aria-label="Run elsewhere" data-testid="run-elsewhere" onClick={(e) => e.stopPropagation()}>
                        {back}
                        <div className="conv-menu-title">Run this chat on</div>
                        {!envList && <div className="conv-menu-title">Loading…</div>}
                        {(envList || []).map((env) => (
                          <button key={env.kind + ':' + (env.id || '')} type="button" role="menuitemradio" aria-checked={env.on} onClick={() => runElsewhere(c, env)}>
                            <Icon name={env.kind === 'local' ? 'Laptop' : envIcon(env.kind)} size={13} />
                            <span className="conv-menu-grow">{env.label}</span>
                            {env.sub && <em className="conv-menu-hint">{env.sub}</em>}
                            {env.on && <Icon name="Check" size={12} />}
                          </button>
                        ))}
                        {envList && envList.length < 2 && <div className="conv-menu-title">No other computer yet.</div>}
                        <div className="conv-menu-sep" />
                        <button type="button" role="menuitem" onClick={() => { setMenuConvId(null); setMenuMode(''); try { window.dispatchEvent(new CustomEvent('akron:open-settings', { detail: { section: 'environments' } })); } catch (_) {} }}>
                          <Icon name="Add" size={13} />
                          <span>Add an SSH host, VM or server…</span>
                        </button>
                      </div>
                    );
                    if (menuMode === 'nest') {
                      const targets = nestTargets(convs, c.id, nestQuery).slice(0, 30);
                      return (
                        <div className={'conv-menu-pop fixed nest' + (menuUp ? ' up' : '')} style={{ ...style, width: 300 }} role="menu" aria-label="Nest under" onClick={(e) => e.stopPropagation()}>
                          {back}
                          <input className="conv-menu-search" autoFocus placeholder="Search chats" value={nestQuery} aria-label="Search chats" onChange={(e) => setNestQuery(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setMenuMode(''); }} />
                          {!targets.length && <div className="conv-menu-title">No chats match.</div>}
                          {targets.map((t) => (
                            <button key={t.id} type="button" role="menuitem" onClick={() => { patchConv(c.id, { parentId: t.id }); setFoldedKids((f) => ({ ...f, [t.id]: false })); setMenuConvId(null); setMenuMode(''); }}>
                              <span className="conv-menu-grow">{t.title || 'Untitled'}</span>
                              <em className="conv-menu-hint">{t.cwd ? projectNameFromCwd(t.cwd) : 'No folder'}</em>
                            </button>
                          ))}
                        </div>
                      );
                    }
                    return (
                      <div className={'conv-menu-pop fixed' + (menuUp ? ' up' : '')} style={style} role="menu" onClick={(e) => e.stopPropagation()}>
                        {window.autobot && window.autobot.openSplit && (
                          <button type="button" role="menuitem" onClick={() => { setMenuConvId(null); window.autobot.openSplit(c.id); }}>
                            <Icon name="ArrowSplitRight" size={13} />
                            <span>Open in split view</span>
                          </button>
                        )}
                        {window.autobot && window.autobot.openChatWindow && (
                          <button type="button" role="menuitem" onClick={() => { setMenuConvId(null); window.autobot.openChatWindow(c.id); }}>
                            <Icon name="WindowNew" size={13} />
                            <span>Open in new window</span>
                          </button>
                        )}
                        {window.autobot && window.autobot.envSetActive && (
                          <button type="button" role="menuitem" aria-haspopup="menu" onClick={openRunElsewhere}>
                            <Icon name="Laptop" size={13} />
                            <span>Run elsewhere</span><Icon name="CaretRight" size={11} />
                          </button>
                        )}
                        <div className="conv-menu-sep" />
                        {onTogglePinConv && (
                          <button type="button" role="menuitem" onClick={() => runMenuAction('pin', c.id)}>
                            <Icon name={c.pinned ? 'PinSlash' : 'Pin'} size={13} />
                            <span>{c.pinned ? 'Unpin' : 'Pin'}</span>{key('P')}
                          </button>
                        )}
                        {onUpdateConvs && (
                          <button type="button" role="menuitem" onClick={() => runMenuAction('unread', c.id)}>
                            <Icon name={c.unread ? 'Circle' : 'CircleFilled'} size={13} />
                            <span>{c.unread ? 'Mark as read' : 'Mark as unread'}</span>{key('U')}
                          </button>
                        )}
                        {onRenameConv && (
                          <button type="button" role="menuitem" onClick={() => runMenuAction('rename', c.id)}>
                            <Icon name="Edit" size={13} />
                            <span>Rename…</span>{key('R')}
                          </button>
                        )}
                        {onForkConv && (
                          <button type="button" role="menuitem" onClick={() => runMenuAction('fork', c.id)}>
                            <Icon name="GitBranch" size={13} />
                            <span>Fork</span>{key('F')}
                          </button>
                        )}
                        <div className="conv-menu-sep" />
                        {onNewSubchat && (
                          <button type="button" role="menuitem" onClick={() => { setMenuConvId(null); setHoverInfo(null); onNewSubchat(c.id); }}>
                            <Icon name="Add" size={13} />
                            <span>New sub-chat</span>
                          </button>
                        )}
                        {onUpdateConvs && (
                          <button type="button" role="menuitem" aria-haspopup="menu" onClick={() => setMenuMode('move')}>
                            <Icon name="Folder" size={13} />
                            <span>Move to section</span><Icon name="CaretRight" size={11} />
                          </button>
                        )}
                        {onUpdateConvs && (
                          <button type="button" role="menuitem" aria-haspopup="menu" onClick={() => { setNestQuery(''); setMenuMode('nest'); }}>
                            <Icon name="GitBranch" size={13} />
                            <span>Nest under</span><Icon name="CaretRight" size={11} />
                          </button>
                        )}
                        {onUpdateConvs && c.parentId && (
                          <button type="button" role="menuitem" onClick={() => { patchConv(c.id, { parentId: null }); setMenuConvId(null); }}>
                            <Icon name="ArrowUp" size={13} />
                            <span>Detach to top level</span>
                          </button>
                        )}
                        <button type="button" role="menuitem" onClick={() => { setMenuConvId(null); setHoverInfo(null); setSelecting(true); setConfirmBulk(false); setSelected(new Set([c.id])); }}>
                          <Icon name="CheckCircle" size={13} />
                          <span>Select…</span>
                        </button>
                        <div className="conv-menu-sep" />
                        {onArchiveConv && (
                          <button type="button" role="menuitem" onClick={() => runMenuAction('archive', c.id)}>
                            <Icon name="Archive" size={13} />
                            <span>{c.archived ? 'Unarchive' : 'Archive'}</span>{key('A')}
                          </button>
                        )}
                        <button type="button" role="menuitem" className="danger" onClick={() => runMenuAction('delete', c.id)}>
                          <Icon name="Trash" size={13} />
                          <span>Delete</span>{key('D')}
                        </button>
                      </div>
                    );
                  })()}
                </div>
              );
  };

  return (
    <div ref={treeRef} className={'proj-tree' + (selecting ? ' selecting' : '')} data-testid="projects-sidebar">
      {!collapsed && (
        <div className="section-label recents-head">
          <span>{recentsLabel}</span>
          <span className="recents-tools">
            {onUpdateConvs && (
              <button type="button" className="proj-mini-btn recents-btn" title="New section" aria-label="New section" data-testid="recents-new-folder" onClick={() => newFolder(selecting ? [...selected] : null)}>
                <Icon name="FolderPlus" size={12} />
              </button>
            )}
            <button type="button" className={'proj-mini-btn recents-btn recents-view' + (viewMenu ? ' on' : '') + (isDefaultView(view) ? '' : ' changed')} title="Group, sort and filter chats" aria-label="Group, sort and filter chats" aria-haspopup="menu" aria-expanded={Boolean(viewMenu)} data-testid="recents-view"
              onClick={(e) => { if (viewMenu) { setViewMenu(null); setViewSub(''); return; } setHoverInfo(null); setMenuConvId(null); setViewMenu(placeMenu(e.currentTarget, 230, 300)); setViewSub(''); }}>
              <Icon name="Filter" size={12} />
            </button>
            <button type="button" className={'proj-mini-btn recents-btn' + (selecting ? ' on' : '')} title={selecting ? 'Stop selecting' : 'Select conversations (to delete or move several)'} aria-label="Select conversations" aria-pressed={selecting} data-testid="recents-select"
              onClick={() => { if (selecting) endSelecting(); else { setHoverInfo(null); setSelecting(true); setSelected(new Set()); setConfirmBulk(false); } }}>
              <Icon name="Select" size={12} />
            </button>
            {shownConvs.length > 0 && <span className="recents-count" title={shownConvs.length === convs.length ? countOf(convs.length, 'chat') : `${shownConvs.length} of ${countOf(convs.length, 'chat')} shown`}>{shownConvs.length}</span>}
          </span>
        </div>
      )}
      {viewMenu && (() => {
        const st = { position: 'fixed', left: viewMenu.left, top: viewMenu.up ? 'auto' : viewMenu.top, bottom: viewMenu.up ? viewMenu.bottom : 'auto', right: 'auto', zIndex: 400 };
        const g = GROUP_BY.find((x) => x.id === view.groupBy);
        const so = SORT_BY.find((x) => x.id === view.sortBy);
        const row = (id, label, value) => (
          <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={viewSub === id} className={viewSub === id ? 'on' : ''} onMouseEnter={() => setViewSub(id)} onClick={() => setViewSub(id)}>
            <span className="conv-menu-grow">{label}</span>{value && <em className="conv-menu-hint">{value}</em>}<Icon name="CaretRight" size={11} />
          </button>
        );
        const tick = (on) => <span className="conv-menu-tick">{on ? <Icon name="Check" size={12} /> : null}</span>;
        const hidden = new Set(view.hiddenStatus);
        return (
          <div className="conv-menu-pop fixed view-menu" style={st} role="menu" aria-label="Sidebar view" data-testid="view-menu">
            {row('group', 'Group by', g && g.label)}
            {row('sort', 'Sort by', so && so.label)}
            {row('show', 'Show', '')}
            <div className="conv-menu-sep" />
            {onUpdateConvs && <button type="button" role="menuitem" onMouseEnter={() => setViewSub('')} onClick={() => { setViewMenu(null); setViewSub(''); newFolder(null); }}><Icon name="FolderPlus" size={13} /><span>New section</span></button>}
            <div className="conv-menu-sep" />
            <button type="button" role="menuitem" disabled={isDefaultView(view)} onMouseEnter={() => setViewSub('')} onClick={() => { setView({ ...DEFAULT_VIEW, hiddenStatus: [] }); setViewSub(''); }}><span>Reset to defaults</span></button>
            {onViewAll && <button type="button" role="menuitem" onMouseEnter={() => setViewSub('')} onClick={() => { setViewMenu(null); setViewSub(''); onViewAll(); }}><span>View all</span></button>}
            {viewSub && (
              <div className={'conv-menu-pop view-sub sub-' + viewSub} role="menu" aria-label={viewSub === 'group' ? 'Group by' : viewSub === 'sort' ? 'Sort by' : 'Show'}>
                {viewSub === 'group' && GROUP_BY.map((x) => (
                  <button key={x.id} type="button" role="menuitemradio" aria-checked={view.groupBy === x.id} onClick={() => setView({ groupBy: x.id })}>{tick(view.groupBy === x.id)}<span>{x.label}</span></button>
                ))}
                {viewSub === 'sort' && SORT_BY.map((x) => (
                  <button key={x.id} type="button" role="menuitemradio" aria-checked={view.sortBy === x.id} onClick={() => setView({ sortBy: x.id })}>{tick(view.sortBy === x.id)}<span>{x.label}</span></button>
                ))}
                {viewSub === 'show' && (
                  <>
                    <button type="button" role="menuitemcheckbox" aria-checked={view.showArchived} onClick={() => setView({ showArchived: !view.showArchived })}>{tick(view.showArchived)}<span>Archived chats</span></button>
                    <button type="button" role="menuitemcheckbox" aria-checked={view.showSubchats} onClick={() => setView({ showSubchats: !view.showSubchats })}>{tick(view.showSubchats)}<span>Sub-chats</span></button>
                    {onOpenTrash && <button type="button" role="menuitem" data-testid="open-recently-deleted" onClick={() => { setViewMenu(null); onOpenTrash(); }}>{tick(false)}<span>Recently deleted…</span></button>}
                    <div className="conv-menu-sep" />
                    {STATUSES.map((x) => (
                      <button key={x.id} type="button" role="menuitemcheckbox" aria-checked={!hidden.has(x.id)} onClick={() => setView({ hiddenStatus: hidden.has(x.id) ? view.hiddenStatus.filter((y) => y !== x.id) : [...view.hiddenStatus, x.id] })}>{tick(!hidden.has(x.id))}<span>{x.label}</span></button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        );
      })()}
      {selecting && (
        <div className="conv-bulk-bar" role="toolbar" aria-label="Selected conversations">
          <span className="conv-bulk-count">{selected.size} selected</span>
          <button type="button" className="btn-mini" onClick={() => { setConfirmBulk(false); setSelected(new Set(listedIds)); }}>All</button>
          {confirmBulk && allSelected && !bulkBusy && (
            <input className="conv-bulk-typed" data-testid="conv-bulk-typed" aria-label={`Type ${selected.size} to delete every chat`} placeholder={`Type ${selected.size}`} value={typedCount} onChange={(e) => setTypedCount(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') deleteSelected(); }} autoFocus />
          )}
          <button type="button" className={'btn-mini danger' + (confirmBulk ? ' confirm' : '')} data-testid="conv-bulk-delete" disabled={!selected.size || bulkBusy || (confirmBulk && allSelected && typedCount.trim() !== String(selected.size))} onClick={deleteSelected}>
            {bulkBusy ? 'Deleting…' : confirmBulk ? (allSelected ? `Delete all ${selected.size}` : `Really delete ${selected.size}?`) : 'Delete'}
          </button>
          {onUpdateConvs && (
            <select className="conv-bulk-move" aria-label="Move selected to section" data-testid="conv-bulk-move" value="" disabled={!selected.size}
              onChange={(e) => { const v = e.target.value; if (v === '__new__') newFolder([...selected]); else if (v === '__none__') moveTo([...selected], null); else if (v) moveTo([...selected], v); }}>
              <option value="">Move…</option>
              {folders.map((f) => <option key={f} value={f}>{f}</option>)}
              <option value="__new__">New section…</option>
              <option value="__none__">No section</option>
            </select>
          )}
          <button type="button" className="btn-mini" onClick={endSelecting}>Cancel</button>
        </div>
      )}
      {undo && (
        <div className="conv-undo-bar" role="status" data-testid="conv-undo-bar">
          <span>Deleted {undo.n} chat{undo.n === 1 ? '' : 's'} · kept 30 days in Recently deleted</span>
          <button type="button" className="btn-mini" data-testid="conv-undo" onClick={async () => { const ids = undo.ids; setUndo(null); try { await onRestoreConvs(ids); } catch (_) {} }}>Undo</button>
        </div>
      )}
      {groups.map((grp, gi) => {
        const isCollapsed = !!collapsedGroups[grp.key];
        const showRows = collapsed ? true : !isCollapsed;
        // Item 58 (c): a machine line above the first project of each machine ("This Mac · 4").
        const isProject = !grp.userFolder && !grp.flat;
        const prev = gi > 0 ? groups[gi - 1] : null;
        const machineHead = isProject && !collapsed && (!prev || prev.userFolder || prev.flat || machineOf(prev) !== machineOf(grp));
        const machineCount = machineHead ? (machineGroups(groups).find((m) => m.machine === machineOf(grp)) || { count: 0 }).count : 0;
        // Item 58 (d): a project from the Projects page can be dragged by its header.
        const storeId = isProject && grp.project && Number.isFinite(grp.project.storeOrder) ? grp.project.id : '';
        return (
          <React.Fragment key={grp.key}>
          {machineHead && (
            <div className="proj-machine-head" data-testid="proj-machine-head">
              <Icon name="Laptop" size={11} /><span>{machineLabel(machineOf(grp))}</span><span className="recents-count">{machineCount}</span>
            </div>
          )}
          <div className={'proj-group' + (grp.userFolder ? ' user-folder' : '') + (dropKey === grp.key ? ' drop-over' : '') + (storeId && projDropOn === storeId && projDrag && projDrag !== storeId ? ' proj-drop-before' : '')}
            onDragOver={(e) => { if (!onUpdateConvs || !isConvDrag(e) || (grp.flat && !grp.userFolder && grp.key !== 'nosection')) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropKey !== grp.key) setDropKey(grp.key); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDropKey((k) => (k === grp.key ? '' : k)); }}
            onDrop={(e) => { if (!isConvDrag(e)) return; e.preventDefault(); setDropKey(''); moveTo(dragIds(e), grp.userFolder ? grp.label : null); }}>
            {!collapsed && (
              <div
                className="proj-group-head"
                role="button"
                tabIndex={0}
                aria-expanded={!collapsedGroups[grp.key]}
                onKeyDown={onActivateKey(() => setCollapsedGroups((m) => ({ ...m, [grp.key]: !m[grp.key] })))}
                onClick={() => setCollapsedGroups((m) => ({ ...m, [grp.key]: !m[grp.key] }))}
                draggable={Boolean(storeId && onReorderProjects)}
                onDragStart={(e) => { if (!storeId) return; setProjDrag(storeId); try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/akron-project', storeId); } catch (_) {} }}
                onDragEnd={() => { setProjDrag(''); setProjDropOn(''); }}
                onDragOver={(e) => { if (!projDrag || !storeId || machineOf(grp) !== machineOf(groups.find((g) => g.project && g.project.id === projDrag))) return; e.preventDefault(); if (projDropOn !== storeId) setProjDropOn(storeId); }}
                onDrop={(e) => {
                  if (!projDrag || !storeId) return;
                  e.preventDefault(); e.stopPropagation();
                  const from = projDrag;
                  setProjDrag(''); setProjDropOn('');
                  if (from === storeId) return;
                  const ids = (projects || []).filter((p) => p && Number.isFinite(p.storeOrder)).sort((x, y) => x.storeOrder - y.storeOrder).map((p) => p.id);
                  onReorderProjects(moveId(ids, from, storeId));
                  if (view.sortBy !== 'manual') setView({ sortBy: 'manual' });
                }}
                title={storeId && onReorderProjects ? 'Drag to reorder projects' : undefined}
              >
                {grp.status ? <span className={'conv-st ' + (grp.status === 'blocked' ? 'blocked' : grp.status === 'other' ? 'interrupted' : grp.status === 'working' ? 'working' : grp.status)} aria-hidden="true" />
                  : <Icon name={grp.userFolder ? (isCollapsed ? 'FolderFilled' : 'FolderOpenFilled') : grp.branch ? 'GitBranch' : grp.flat ? 'Chat' : (grp.pinned ? 'FolderFilled' : 'Folder')} size={13} />}
                <span data-no-i18n style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{grp.label}</span>
                {(grp.userFolder || grp.flat) && <span className="recents-count">{grp.convs.length}</span>}
                <div className="proj-group-actions" onClick={(e) => e.stopPropagation()}>
                  {grp.userFolder && (
                    <>
                      {folders.indexOf(grp.label) > 0 && <button type="button" className="proj-mini-btn" title="Move section up" aria-label={'Move section ' + grp.label + ' up'} onClick={() => moveUserFolder(grp.label, -1)}><Icon name="ArrowUp" size={11} /></button>}
                      {folders.indexOf(grp.label) < folders.length - 1 && <button type="button" className="proj-mini-btn" title="Move section down" aria-label={'Move section ' + grp.label + ' down'} onClick={() => moveUserFolder(grp.label, 1)}><Icon name="ArrowDown" size={11} /></button>}
                      <button type="button" className="proj-mini-btn" title="Rename section" aria-label={'Rename section ' + grp.label} onClick={() => renameUserFolder(grp.label)}><Icon name="Edit" size={11} /></button>
                      <button type="button" className="proj-mini-btn" title="Delete section (its chats stay, back in their projects)" aria-label={'Delete section ' + grp.label} onClick={() => deleteUserFolder(grp.label)}><Icon name="Trash" size={11} /></button>
                      {onNewChatInProject && <button type="button" className="proj-mini-btn" title={`New chat in ${grp.label}`} aria-label={`New chat in section ${grp.label}`} data-testid="section-new-chat" onClick={() => newChatInSection(grp.label)}><Icon name="Add" size={12} /></button>}
                    </>
                  )}
                  {onTogglePinProject && !grp.userFolder && !grp.flat && (
                    <button
                      type="button"
                      className="proj-mini-btn"
                      title={grp.pinned ? 'Unpin project' : 'Pin project'}
                      onClick={() => onTogglePinProject(grp.key)}
                    >
                      <Icon name={grp.pinned ? 'PinFilled' : 'Pin'} size={11} />
                    </button>
                  )}
                  {onOpenProjectSettings && !grp.userFolder && !grp.flat && (
                    <button
                      type="button"
                      className="proj-mini-btn"
                      title="Project Settings & 20k Token Budget"
                      onClick={() => onOpenProjectSettings(grp)}
                    >
                      <Icon name="Settings" size={11} />
                    </button>
                  )}
                  {onNewWorkspace && storeId && grp.project.git && (
                    <button
                      type="button"
                      className="proj-mini-btn"
                      title={`New workspace in ${grp.label}: a worktree from a branch, an issue or a pull request`}
                      aria-label={`New workspace in ${grp.label}`}
                      data-testid="proj-new-workspace-btn"
                      onClick={() => onNewWorkspace(grp.project)}
                    >
                      <Icon name="GitBranch" size={11} />
                    </button>
                  )}
                  {onNewChatInProject && grp.branch && grp.cwd && (
                    <button type="button" className="proj-mini-btn" title={`New chat on ${grp.label}`} aria-label={`New chat on ${grp.label}`} onClick={() => onNewChatInProject(grp.cwd, null)}><Icon name="Add" size={12} /></button>
                  )}
                  {onNewChatInProject && !grp.userFolder && !grp.flat && (
                    <button
                      type="button"
                      className="proj-mini-btn"
                      title={`New conversation in ${grp.label}`}
                      data-testid="proj-new-chat-btn"
                      onClick={() => onNewChatInProject(grp.cwd, grp.project)}
                    >
                      <Icon name="Add" size={12} />
                    </button>
                  )}
                </div>
              </div>
            )}

            {showRows && grp.userFolder && !grp.convs.length && !collapsed && (
              <div className="muted folder-empty">Empty. Drag chats here, or use ⋮ → Move to section.</div>
            )}
            {showRows && (() => {
              const rowsOf = (list) => list
                .filter((c) => !(c.parentId && convIds.has(c.parentId)))
                .flatMap((top) => [top, ...(foldedKids[top.id] ? [] : (kids.get(top.id) || []))])
                .map((c) => renderConv(c, grp));
              // Item 50 (Orca-style): a git project shows one card per worktree,
              // the branch on top, its agents inside.
              const cards = !grp.userFolder && !grp.flat && !collapsed ? worktreesOf(grp.convs, wsMap) : null;
              if (!cards) return rowsOf(grp.convs);
              return cards.map((card) => {
                const wtKey = 'wt:' + card.key;
                const folded = !!collapsedGroups[wtKey];
                const running = card.convs.filter((c) => streamingConvIds && typeof streamingConvIds.has === 'function' && streamingConvIds.has(c.id)).length;
                const folder = projectNameFromCwd(card.top);
                return (
                  <div key={card.key} className={'wt-card' + (card.convs.some((c) => c.id === activeId) && panel === 'chats' ? ' on' : '') + (folded ? ' folded' : '')} data-testid="wt-card">
                    <div className="wt-card-head" title={card.top} role="button" tabIndex={0} aria-expanded={!folded} onKeyDown={onActivateKey(() => setCollapsedGroups((m) => ({ ...m, [wtKey]: !m[wtKey] })))} onClick={() => setCollapsedGroups((m) => ({ ...m, [wtKey]: !m[wtKey] }))}>
                      <Icon name="GitBranch" size={12} />
                      <span className="wt-branch">{card.branch || folder}</span>
                      {card.primary && <span className="wt-tag">primary</span>}
                      {running > 0 && <span className="wt-running" title={`${running} agent${running === 1 ? '' : 's'} working`}><span className="wt-ring" />{running}</span>}
                      {folded && !running && <span className="recents-count">{card.convs.length}</span>}
                      {/* Item 57d: what on this branch needs a look (waiting, failed, unread). */}
                      {branchPills(card.convs, { running: runningSet, waiting: waitingPermissionConvIds, unread: inboxUnread }).map((p) => (
                        <span key={p.id} className={'wt-pill wt-pill-' + p.id} title={p.title} data-testid={'wt-pill-' + p.id}>{p.label}{p.count > 1 ? ' ' + p.count : ''}</span>
                      ))}
                      {onNewChatInProject && (
                        <button type="button" className="proj-mini-btn wt-new" title={`New chat on ${card.branch || folder}`} aria-label={`New chat on ${card.branch || folder}`}
                          onClick={(e) => { e.stopPropagation(); onNewChatInProject(card.top, grp.project); }}>
                          <Icon name="Add" size={11} />
                        </button>
                      )}
                    </div>
                    {!card.primary && folder !== card.branch && <div className="wt-folder">{folder}</div>}
                    {!folded && <div className="wt-card-rows">{rowsOf(card.convs)}</div>}
                  </div>
                );
              });
            })()}
          </div>
          </React.Fragment>
        );
      })}

      {!collapsed && hiddenProjectPaths.length > 0 && onOpenProjects && (
        <button type="button" className="proj-hidden-link" data-testid="sidebar-hidden-projects" onClick={onOpenProjects}>Hidden projects ({hiddenProjectPaths.length})</button>
      )}
      {hoverInfo && !menuConvId && !renamingConvId && (
        <div className="proj-hover-card" style={{ top: hoverInfo.top, left: collapsed ? 60 : undefined }} data-testid="proj-hover-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 4 }}>
            <strong style={{ fontSize: 12.5, color: 'var(--text-000)' }}>{hoverInfo.title}</strong>
            {hoverInfo.working && <span className="token-badge-scope global">Active</span>}
          </div>
          <div className="muted" style={{ fontSize: 11, margin: '0 0 6px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {hoverInfo.cwd} · {hoverInfo.msgCount} msg{hoverInfo.msgCount === 1 ? '' : 's'}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-200)', lineHeight: 1.4 }}>{hoverInfo.snippet}</div>
        </div>
      )}
    </div>
  );
}
