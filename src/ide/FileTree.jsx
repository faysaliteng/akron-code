import React, { useCallback, useEffect, useState, useMemo, useRef, useSyncExternalStore } from 'react';
import { useSteadyHandlers } from '../hooks/useChatTail.js';
import { useDismiss } from '../utils/appHelpers.jsx';
import { shortcutLabels } from './shortcuts';
import { tf } from '../i18n-dom.js';
import { getActiveIconTheme, getFileIcon, getIconThemeVersion, onIconThemeChanged } from './extensions/extensionHost.js';
import './extensions/extensions.css';

import { AkronFileIcon } from './fileIcons.jsx';
import { isActivationKey } from '../utils/a11y.js';
import { isComposingEvent } from '../utils/imeGuard.js';

/** Explorer icon: the chosen file icon theme's (IDE › Themes), else Akron's own. */
function EntryIcon({ node, isOpen }) {
  const ic = getFileIcon({ name: node.name, isDir: !!node.isDir, expanded: isOpen });
  if (ic && ic.src) return <img className="ide-tree-ico ide-tree-ico-img" src={ic.src} alt="" draggable={false} />;
  if (ic && ic.char) return <span className="ide-tree-ico ide-tree-ico-font" style={{ fontFamily: ic.font || undefined, color: ic.color || undefined, fontSize: ic.size || undefined }}>{ic.char}</span>;
  if (ic && ic.loading) return <span className="ide-tree-ico ide-tree-ico-img" />;
  return <AkronFileIcon name={node.name} isDir={!!node.isDir} isOpen={isOpen} />;
}

/** relPath in the workspace -> git status. git names files from the repository's root, so in a workspace that is
 *  a folder of the repository no file had its badge, or a file of the same name elsewhere gave it one (hunt 61). */
export function treeStatusMap(cwd, gitStatus) {
  const m = new Map();
  if (!gitStatus) return m;
  const norm = (p) => { const s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, ''); return /^[a-z]:/i.test(s) ? s.toLowerCase() : s; };
  const slash = (p) => String(p || '').replace(/\\/g, '/');
  const base = norm(cwd);
  const root = norm(gitStatus.root);
  const sub = base && root && base !== root && base.startsWith(root + '/') ? slash(cwd).replace(/\/+$/, '').slice(root.length + 1) + '/' : '';
  const put = (f, status) => {
    const rel = slash(f.relPath);
    if (!sub) m.set(rel, status);
    else if (rel.startsWith(sub)) m.set(rel.slice(sub.length), status);
  };
  for (const f of gitStatus.untracked || []) put(f, 'U');
  for (const f of gitStatus.staged || []) put(f, f.status || 'M');
  for (const f of gitStatus.unstaged || []) put(f, f.status || 'M');
  return m;
}

function badgeForRel(relPath, statusMap) {
  if (!relPath || !statusMap) return null;
  return statusMap.get(String(relPath).replace(/\\/g, '/')) || null;
}

function TreeNode({
  node,
  depth,
  activeFile,
  statusMap,
  expanded,
  onToggleDir,
  onOpenFile,
  onContextMenu,
  onMoveEntry,
  readFolders,
  onReadFolder,
}) {
  const [dropOver, setDropOver] = useState(false);
  useSyncExternalStore(onIconThemeChanged, getIconThemeVersion, getIconThemeVersion); // re-render when icons load or the theme changes
  const iconTheme = getActiveIconTheme();
  const isOpen = !!expanded[node.path];
  const isActive = !node.isDir && activeFile === node.path;
  const gitStatus = !node.isDir ? badgeForRel(node.relPath, statusMap) : null;
  // A folder the tree has not read (a large project, or a deep one): read when it is opened, and again after a refresh.
  const isUnread = !!(node.isDir && node.unread);
  useEffect(() => { if (isUnread && isOpen && onReadFolder) onReadFolder(node.relPath); }, [node, isUnread, isOpen, onReadFolder]);
  const own = isUnread ? readFolders && readFolders[node.relPath] : { nodes: node.children, cut: 0 };

  return (
    <div>
      <div
        className={'ide-tree-row' + (isActive ? ' active' : '') + (dropOver ? ' drop-target' : '') + (gitStatus ? ` git-${gitStatus.toLowerCase()}` : '')}
        style={{ paddingLeft: `${8 + depth * 13}px` }}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('text/akron-file', JSON.stringify({ path: node.path, relPath: node.relPath, name: node.name, isDir: !!node.isDir }));
          if (!node.isDir) e.dataTransfer.setData('text/plain', `@${node.relPath}`);
          e.dataTransfer.effectAllowed = 'copyMove';
        }}
        // Drop a file or folder on a folder to move it there (VS Code Explorer).
        onDragOver={(e) => { if (node.isDir && e.dataTransfer.types.includes('text/akron-file')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (!dropOver) setDropOver(true); } }}
        onDragLeave={() => dropOver && setDropOver(false)}
        onDrop={(e) => {
          setDropOver(false);
          if (!node.isDir) return;
          let src = null;
          try { src = JSON.parse(e.dataTransfer.getData('text/akron-file')); } catch (_) {}
          if (!src || !src.path) return;
          e.preventDefault();
          onMoveEntry && onMoveEntry(src, node);
        }}
        onClick={() => (node.isDir ? onToggleDir(node.path) : onOpenFile(node.path))}
        onContextMenu={(e) => onContextMenu(e, node)}
        title={node.relPath}
        // A tree item: Enter/Space opens, Right/Left unfold/fold a folder, Up/Down move (src/utils/a11yKeyboard.js),
        // the context-menu key or Shift+F10 opens the same menu as a right-click.
        role="treeitem"
        tabIndex={0}
        aria-level={depth + 1}
        aria-expanded={node.isDir ? Boolean(isOpen) : undefined}
        aria-selected={isActive}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (isActivationKey(e)) { e.preventDefault(); if (node.isDir) onToggleDir(node.path); else onOpenFile(node.path); }
          else if (node.isDir && ((e.key === 'ArrowRight' && !isOpen) || (e.key === 'ArrowLeft' && isOpen))) { e.preventDefault(); onToggleDir(node.path); }
          else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            onContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: r.left + 24, clientY: r.bottom }, node);
          }
        }}
      >
        <span className="ide-tree-caret">{node.isDir && !(iconTheme && iconTheme.hidesExplorerArrows) ? (isOpen ? '▾' : '▸') : ''}</span>
        <EntryIcon node={node} isOpen={isOpen} />
        <span className="ide-tree-name">{node.name}</span>
        {gitStatus && <span className={'ide-git-badge ' + gitStatus.toLowerCase()}>{gitStatus}</span>}
      </div>
      {node.isDir && isOpen && own && Array.isArray(own.nodes) && (
        <Rows nodes={own.nodes} depth={depth + 1} activeFile={activeFile} statusMap={statusMap} expanded={expanded} onToggleDir={onToggleDir} onOpenFile={onOpenFile}
          onContextMenu={onContextMenu} onMoveEntry={onMoveEntry} readFolders={readFolders} onReadFolder={onReadFolder} />
      )}
      {node.isDir && isOpen && own && <CutNote cut={own.cut} depth={depth + 1} />}
    </div>
  );
}

const ROWS_AT_ONCE = 300;
const ROW_HEIGHT = 24; // .ide-tree-row

/** The entries of one folder, 300 at a time: the rest is drawn as the list comes near it. 3,500 rows in one go held the
 *  whole window for up to a second on a busy computer, and for a fifth of a second at every click. The space of the
 *  rows not drawn yet is kept, so the scroll bar tells the true length. */
export function Rows({ nodes, ...row }) {
  const [drawn, setDrawn] = useState(ROWS_AT_ONCE);
  const rest = useRef(null);
  const left = Math.max(0, nodes.length - drawn);
  useEffect(() => {
    const el = rest.current;
    if (!el) return undefined;
    const io = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) setDrawn((n) => n + ROWS_AT_ONCE); }, { root: el.closest('.ide-tree-scroll'), rootMargin: '1200px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [drawn, left]);
  return (
    <>
      {nodes.slice(0, drawn).map((n) => <TreeNode key={n.path} node={n} {...row} />)}
      {left > 0 && <div ref={rest} aria-hidden="true" style={{ height: `${left * ROW_HEIGHT}px` }} />}
    </>
  );
}

/** The last line of a folder with more entries than the tree draws. */
function CutNote({ cut, depth }) {
  if (!cut) return null;
  return <div className="ide-tree-cut" style={{ paddingLeft: `${22 + depth * 13}px` }}>{tf('{count} more are not shown here. Quick open finds every file.', { count: cut.toLocaleString() })}</div>;
}

function FileTreeView({
  cwd,
  nodes = [],
  cut = 0,
  onReadFolder,
  gitStatus = null,
  activeFile = null,
  onOpenFile,
  onRefresh,
  onPickFolder,
  onClone,
  onAddToChat,
  onEntryRenamed,
  onEntryDeleted,
  onNotify,
  Icon,
}) {
  const [expanded, setExpanded] = useState({});
  const [ctxMenu, setCtxMenu] = useState(null); // { x, y, node }
  const ctxMenuRef = useRef(null);
  useDismiss(!!ctxMenu, [ctxMenuRef], () => setCtxMenu(null));
  const [modalPrompt, setModalPrompt] = useState(null); // { kind: 'newFile'|'newFolder'|'rename', targetPath, parentDir, value }

  const statusMap = useMemo(() => treeStatusMap(cwd, gitStatus), [cwd, gitStatus]);

  const [readFolders, setReadFolders] = useState({}); // relPath -> { nodes, cut } of the folders read on opening
  useEffect(() => { setReadFolders({}); }, [cwd]);
  const readFolder = useCallback(async (relPath) => {
    const got = onReadFolder ? await onReadFolder(relPath).catch(() => null) : null;
    if (got) setReadFolders((m) => ({ ...m, [relPath]: got }));
  }, [onReadFolder]);

  const toggleDir = (p) => setExpanded((prev) => ({ ...prev, [p]: !prev[p] }));

  const handleContext = (e, node) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY, node });
  };

  const parentOf = (node) => {
    if (!node) return cwd;
    if (node.isDir) return node.path;
    const idx = Math.max(node.path.lastIndexOf('/'), node.path.lastIndexOf('\\'));
    return idx > 0 ? node.path.slice(0, idx) : cwd;
  };

  const submitPrompt = async () => {
    if (!modalPrompt || !modalPrompt.value.trim()) { setModalPrompt(null); return; }
    const val = modalPrompt.value.trim();
    if (modalPrompt.kind === 'newFile' || modalPrompt.kind === 'newFolder') {
      const sep = modalPrompt.parentDir.includes('\\') ? '\\' : '/';
      const target = `${modalPrompt.parentDir}${sep}${val}`;
      const r = await window.autobot.ideCreateEntry({ path: target, kind: modalPrompt.kind === 'newFolder' ? 'dir' : 'file' });
      if (r && r.ok) {
        if (modalPrompt.kind === 'newFile' && onOpenFile) onOpenFile(r.path);
        onRefresh && onRefresh();
      } else onNotify && onNotify('❌ ' + (r?.error || 'Create failed'));
    } else if (modalPrompt.kind === 'rename') {
      const idx = Math.max(modalPrompt.targetPath.lastIndexOf('/'), modalPrompt.targetPath.lastIndexOf('\\'));
      const dir = idx > 0 ? modalPrompt.targetPath.slice(0, idx) : cwd;
      const sep = modalPrompt.targetPath.includes('\\') ? '\\' : '/';
      const next = `${dir}${sep}${val}`;
      const r = await window.autobot.ideRenameEntry({ oldPath: modalPrompt.targetPath, newPath: next });
      if (r && r.ok) {
        onEntryRenamed && onEntryRenamed(modalPrompt.targetPath, r.path || next);
        onRefresh && onRefresh();
      } else onNotify && onNotify('❌ ' + (r?.error || 'Rename failed'));
    }
    setModalPrompt(null);
  };

  const moveEntry = async (src, dir) => {
    const sep = dir.path.includes('\\') ? '\\' : '/';
    const parentOfSrc = src.path.slice(0, Math.max(src.path.lastIndexOf('/'), src.path.lastIndexOf('\\')));
    if (parentOfSrc === dir.path || dir.path === src.path || dir.path.startsWith(src.path + sep)) return; // same folder, or into itself
    const target = dir.path + sep + src.name;
    const r = await window.autobot.ideRenameEntry({ oldPath: src.path, newPath: target });
    if (r && r.ok !== false) {
      onEntryRenamed && onEntryRenamed(src.path, target);
      setExpanded((m) => ({ ...m, [dir.path]: true }));
      onRefresh && onRefresh();
    } else onNotify && onNotify('❌ ' + ((r && r.error) || 'Move failed'));
  };

  const wsName = String(cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Workspace';

  return (
    <div className="ide-panel" onClick={() => ctxMenu && setCtxMenu(null)}>
      <div className="ide-panel-head">
        <span className="ide-panel-title" title={cwd}>{wsName}</span>
        <div className="ide-panel-actions">
          <button
            type="button"
            className="ide-icon-btn"
            title="New File"
            onClick={() => setModalPrompt({ kind: 'newFile', parentDir: cwd, value: '' })}
          >
            <Icon name="FileAdd" size={13} />
          </button>
          <button
            type="button"
            className="ide-icon-btn"
            title="New Folder"
            onClick={() => setModalPrompt({ kind: 'newFolder', parentDir: cwd, value: '' })}
          >
            <Icon name="FolderPlus" size={13} />
          </button>
          <button type="button" className="ide-icon-btn" title="Refresh Explorer" onClick={onRefresh}>
            <Icon name="Refresh" size={13} />
          </button>
          <button type="button" className="ide-icon-btn" title="Collapse All" onClick={() => setExpanded({})}>
            <Icon name="Collapse" size={13} />
          </button>
          {onClone && (
            <button type="button" className="ide-icon-btn" title="Clone Repository…" onClick={onClone}>
              <Icon name="Download" size={13} />
            </button>
          )}
          <button type="button" className="ide-icon-btn" title="Open Folder…" onClick={onPickFolder}>
            <Icon name="FolderOpen" size={13} />
          </button>
        </div>
      </div>

      {modalPrompt && (
        <div className="ide-inline-prompt">
          <input aria-label="Name"
            autoFocus
            value={modalPrompt.value}
            placeholder={modalPrompt.kind === 'rename' ? 'New name…' : (modalPrompt.kind === 'newFolder' ? 'folder-name' : 'file.js')}
            onChange={(e) => setModalPrompt((p) => ({ ...p, value: e.target.value }))}
            onKeyDown={(e) => {
              if (isComposingEvent(e)) return;
              if (e.key === 'Enter') submitPrompt();
              if (e.key === 'Escape') setModalPrompt(null);
            }}
          />
          <button type="button" onClick={submitPrompt}>OK</button>
          <button type="button" aria-label="Cancel" title="Cancel" onClick={() => setModalPrompt(null)}>×</button>
        </div>
      )}

      <div
        className="ide-tree-scroll"
        role="tree"
        aria-label="Explorer"
        onContextMenu={(e) => handleContext(e, { isDir: true, path: cwd, name: wsName, relPath: '' })}
      >
        {nodes.length === 0 ? (
          <div className="ide-empty-note">Empty folder or no workspace open.</div>
        ) : (
          <Rows key={cwd} nodes={nodes} depth={0} activeFile={activeFile} statusMap={statusMap} expanded={expanded} onToggleDir={toggleDir} onOpenFile={onOpenFile}
            onContextMenu={handleContext} onMoveEntry={moveEntry} readFolders={readFolders} onReadFolder={readFolder} />
        )}
        <CutNote cut={cut} depth={0} />
      </div>

      {ctxMenu && (
        <div
          className="ide-ctx-menu"
          role="menu"
          aria-label="File actions"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setCtxMenu(null); } }}
          ref={ctxMenuRef}
          style={{ left: Math.min(ctxMenu.x, window.innerWidth - 190), top: Math.min(ctxMenu.y, window.innerHeight - 250) }}
          onClick={(e) => e.stopPropagation()}
        >
          <button type="button" onClick={() => { const pd = parentOf(ctxMenu.node); setCtxMenu(null); setModalPrompt({ kind: 'newFile', parentDir: pd, value: '' }); }}>New File…</button>
          <button type="button" onClick={() => { const pd = parentOf(ctxMenu.node); setCtxMenu(null); setModalPrompt({ kind: 'newFolder', parentDir: pd, value: '' }); }}>New Folder…</button>
          {ctxMenu.node.relPath && (
            <>
              <div className="ide-ctx-sep" />
              <button type="button" onClick={() => { const n = ctxMenu.node; setCtxMenu(null); setModalPrompt({ kind: 'rename', targetPath: n.path, value: n.name }); }}>Rename…</button>
              <button type="button" onClick={async () => { const p = ctxMenu.node.path; setCtxMenu(null); const r = await window.autobot.ideDuplicateEntry({ path: p }); if (r && r.ok === false && onNotify) onNotify('❌ ' + (r.error || 'Create failed')); onRefresh && onRefresh(); }}>Duplicate</button>
              <button type="button" className="danger" onClick={async () => { const p = ctxMenu.node.path; const nm = ctxMenu.node.name; setCtxMenu(null); if (!window.confirm(`Move ${nm} to the Trash?`)) return; const r = await window.autobot.ideDeleteEntry({ path: p }); if (r && r.ok !== false) { onEntryDeleted && onEntryDeleted(p); onRefresh && onRefresh(); } }}>Delete</button>
              <div className="ide-ctx-sep" />
              <button type="button" onClick={() => { navigator.clipboard?.writeText(ctxMenu.node.path).catch(() => {}); setCtxMenu(null); }}>Copy Path</button>
              <button type="button" onClick={() => { navigator.clipboard?.writeText(ctxMenu.node.relPath || ctxMenu.node.path).catch(() => {}); setCtxMenu(null); }}>Copy Relative Path</button>
              <button type="button" onClick={() => { window.autobot.ideRevealInOS({ path: ctxMenu.node.path }); setCtxMenu(null); }}>{shortcutLabels().revealLabel}</button>
              {!ctxMenu.node.isDir && (
                <button type="button" onClick={() => { onAddToChat && onAddToChat(ctxMenu.node); setCtxMenu(null); }}>Add @file to Agent</button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const TreeOfToday = React.memo(FileTreeView);

/** The list is drawn again when something in it changed, not at every letter typed into the editor beside it: in a project
 *  with thousands of files that was most of the time between a letter and its picture. */
export function FileTree({ cwd, nodes, cut, gitStatus, activeFile, Icon, ...handlers }) {
  return <TreeOfToday cwd={cwd} nodes={nodes} cut={cut} gitStatus={gitStatus} activeFile={activeFile} Icon={Icon} {...useSteadyHandlers(handlers)} />;
}
