import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { FileTree } from './FileTree';
import { SearchPanel } from './SearchPanel';
import { GitPanel } from './GitPanel';
import { CloneDialog } from './CloneDialog';
import { loadIdeExtensions } from './extensions/extensionHost.js';
import { AgentChangesPanel } from './AgentChangesPanel';
import { MonacoPane, extractSymbolsFromText, tabPathForUri } from './MonacoPane';
import { NotebookPane } from './NotebookPane';
import { DebugView } from './debug/DebugView';
import { useDebugController } from './debug/useDebugController';
import { registerLspBridgeProviders } from './monacoSetup';
import { TerminalPanel } from './TerminalPanel';
import { matchesShortcut } from './keybindings.js';
import { normalizeEditorPrefs, excludeMatcher } from '../editorPrefs.js';
import { ProblemsPanel } from './ProblemsPanel';
import { QuickOpenModal } from './QuickOpenModal';
import { IdeStatusBar } from './IdeStatusBar';
import { ThemesPanel } from './ThemesPanel.jsx';
import { MindMapView } from './MindMapView';
import { ScmEditorHost } from './scm/ScmEditorHost.jsx';
import { LivePreviewPane } from './preview/LivePreviewPane.jsx';
import { shortcutLabels } from './shortcuts';
import './ide.css';
import { ActivityIcon } from './ActivityIcons.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../utils/visibilityTimers.js';
import { isReload } from '../utils/reloadPage.js';
import { useWorkbenchHiddenRef } from '../components/KeepAlive.jsx';
import { useWindowShape } from '../hooks/useWindowShape.js';
import { windowShape } from '../utils/narrowWindow.js';
import { createRefreshGate } from './refreshGate.js';
import { tf } from '../i18n-dom.js'; // sentences with a file name in them, translated as one string (hunt 57 item 7)

function relPathOf(cwd, filePath) {
  if (!cwd || !filePath) return String(filePath || '');
  const a = String(cwd).replace(/\\/g, '/').replace(/\/+$/, '');
  const b = String(filePath).replace(/\\/g, '/');
  if (b.startsWith(a + '/')) return b.slice(a.length + 1);
  return b.split('/').pop() || b;
}

// Path key for comparisons: forward slashes; Windows drive paths compared case-insensitively.
function normPath(p) {
  const s = String(p || '').replace(/\\/g, '/');
  return /^[A-Za-z]:\//.test(s) ? s.toLowerCase() : s;
}

function isInsideDir(filePath, dir) {
  const a = normPath(dir).replace(/\/+$/, '');
  return Boolean(a) && normPath(filePath).startsWith(a + '/');
}

function dedupeProblems(list) {
  const seen = new Set();
  return list.filter((p) => { const k = `${p.file}|${p.line}|${p.col}|${p.message}`; return !seen.has(k) && seen.add(k); });
}

function readExtCommands() {
  try {
    const list = typeof window !== 'undefined' ? window.__akronIdeCommands : null;
    return Array.isArray(list) ? list.filter((c) => c && c.title && typeof c.run === 'function') : [];
  } catch (_) {
    return [];
  }
}

// External open requests already handled (survives IdeWorkbench remounts).
const HANDLED_OPEN_REQUESTS = new WeakSet();

export function IdeWorkbench({
  cwd,
  setCwd,
  theme = 'dark',
  typography = null,
  editorPrefs = null,
  terminalPrefs = null,
  provider,
  orchestrator,
  envState,
  contextPct = null,
  setError,
  setNotice,
  onAttachToChat,
  onSendToAgent,
  onOpenSettings,
  onOpenEnvironments,
  onOpenRuntimes,
  onSwitchToAgent,
  renderAgentDock,
  editorContextRef, // holds a function: what the editor shows now, asked for when a message is sent
  externalOpenFile = null, // { path, diff, at } when Agent Review opens a file in IDE
  Icon,
}) {
  const [leftTab, setLeftTab] = useState('explorer'); // 'explorer' | 'search' | 'git' | 'changes' | null
  const [leftW, setLeftW] = useState(244);
  const [cloneOpen, setCloneOpen] = useState(false);
  // IDE extensions (themes, snippets, languages, Akron extension code): load once per IDE mount.
  useEffect(() => { loadIdeExtensions({ appTheme: theme, notify: (m) => setNotice && setNotice(m) }).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { window.__akronIdeCwd = cwd || ''; }, [cwd]);
  const [bottomTab, setBottomTab] = useState('terminal'); // 'terminal' | 'problems' | 'output' | null
  const [bottomH, setBottomH] = useState(210);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightW, setRightW] = useState(390);
  const { ideNarrow } = useWindowShape(); // only the talk has room: the rest keeps its size out of sight (styles/narrow-window.css)

  const [treeNodes, setTreeNodes] = useState([]);
  const [gitStatus, setGitStatus] = useState(null);
  const [tabs, setTabs] = useState([]); // { path, name, relPath, language, content, savedContent, dirty, pinned }
  const [activeTabPath, setActiveTabPath] = useState(null);
  const [splitTabPath, setSplitTabPath] = useState(null);
  const [diffState, setDiffState] = useState(null); // { path, original, title }
  const [scmView, setScmView] = useState(null); // Source Control diff / merge view (src/ide/scm)
  useEffect(() => { setScmView(null); }, [activeTabPath, cwd]);
  const [pendingReveal, setPendingReveal] = useState(null);

  const [quickOpen, setQuickOpen] = useState(null); // { mode: 'files'|'symbols'|'commands'|'line', initialQuery, symbols }
  const [extCommands, setExtCommands] = useState(readExtCommands); // window.__akronIdeCommands: [{ id, title, run }]
  const [ghostEnabled, setGhostEnabled] = useState(false);
  const [showMindMap, setShowMindMap] = useState(false);
  const [livePreview, setLivePreview] = useState(null); // null (closed) | { max: boolean }
  const [monacoMarkers, setMonacoMarkers] = useState([]);
  const [lspMarkers, setLspMarkers] = useState([]);
  const [lspInfo, setLspInfo] = useState(null); // { language: { available, running } }, null until asked for
  const [outputLogs, setOutputLogs] = useState([]);
  const [cursorCtx, setCursorCtx] = useState(null);
  const [ctxFlags, setCtxFlags] = useState({ file: true, selection: true, problems: false });
  const [viewStates, setViewStates] = useState({});
  const [initialTermBuffer, setInitialTermBuffer] = useState('');
  const [layoutLoadedCwd, setLayoutLoadedCwd] = useState(null);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  // Invariant: when tabs are open, one of them is active (no tab bar over the welcome page).
  useEffect(() => {
    if (tabs.length && !tabs.some((t) => t.path === activeTabPath)) setActiveTabPath(tabs[tabs.length - 1].path);
  }, [tabs, activeTabPath]);
  const rootRef = useRef(null);
  // The editor and the terminal keep the size they had in the wide window while a narrow one shows only the talk: no line is
  // wrapped anew, nothing scrolls away, and they stand as they stood when the window is wide again.
  useEffect(() => {
    const root = rootRef.current; const col = root && root.querySelector('.ide-center-col');
    if (!col || typeof ResizeObserver === 'undefined') return undefined;
    const seen = new ResizeObserver(() => {
      if (windowShape() !== 'wide' || !col.offsetWidth) return;
      root.style.setProperty('--ide-center-w', `${col.offsetWidth}px`); root.style.setProperty('--ide-center-h', `${col.offsetHeight}px`);
    });
    seen.observe(col);
    return () => seen.disconnect();
  }, []);
  const wbHiddenRef = useWorkbenchHiddenRef(); // item 117: this view stays mounted behind the chat
  const wbHidden = wbHiddenRef.current;
  const closedTabsRef = useRef([]); // most recently closed last, for Reopen Closed Editor
  const allowUnloadRef = useRef(false);
  const reloadKeyAtRef = useRef(0);
  const termSerializedRef = useRef('');
  const layoutSaveTimerRef = useRef(null);
  const sc = shortcutLabels();

  const logOutput = useCallback((line) => {
    setOutputLogs((prev) => [...prev.slice(-120), `[${new Date().toLocaleTimeString()}] ${line}`]);
  }, []);
  const openFileRef = useRef(null);

  // files.exclude / search.exclude, cursor, rulers, format on save, auto save (Settings, VS Code import).
  const edPrefs = normalizeEditorPrefs(editorPrefs);
  const filesExcludeKey = edPrefs.filesExclude.join('\n');
  // Project search leaves out search.exclude and, as in VS Code, files.exclude too (hidden files stay hidden).
  const searchExcludeGlobs = useMemo(() => [...new Set([...edPrefs.filesExclude, ...edPrefs.searchExclude])], [filesExcludeKey, edPrefs.searchExclude.join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps
  const filesExcludeRef = useRef(filesExcludeKey);
  filesExcludeRef.current = filesExcludeKey;
  const treeReqRef = useRef(0);
  const [treeLeft, setTreeLeft] = useState({ partial: false, cut: 0 }); // a large project: what the tree has not read
  // The tree, or a part of it (`under`: one folder; `maxEntries`: all files, for quick open).
  const readNodes = useCallback(async (more = {}) => {
    if (!cwd || !window.autobot?.ideReadTree) return null;
    const key = filesExcludeRef.current;
    const res = await window.autobot.ideReadTree({ cwd, exclude: key ? key.split('\n') : [], ...more });
    if (!res || !res.ok) return null;
    if (more.under && res.under !== more.under) return null; // an older Akron on the other computer sent the whole tree
    const now = filesExcludeRef.current;
    const hidden = excludeMatcher(now ? now.split('\n') : []);
    const prune = (nodes) => (nodes || []).filter((n) => !hidden(n.relPath || '')).map((n) => (Array.isArray(n.children) ? { ...n, children: prune(n.children) } : n));
    return { nodes: now ? prune(res.nodes) : (res.nodes || []), cut: res.cut || 0, partial: !!(res.truncated || res.deeper) };
  }, [cwd]);
  const refreshTree = useCallback(async () => {
    const req = ++treeReqRef.current;
    const got = await readNodes();
    if (req !== treeReqRef.current || !got) return;
    setTreeNodes(got.nodes);
    setTreeLeft({ partial: got.partial, cut: got.cut });
  }, [readNodes]);
  const readFolder = useCallback((relPath) => readNodes({ under: relPath }), [readNodes]);
  const readAllFiles = useCallback(() => readNodes({ maxEntries: 200000, maxDepth: 24 }), [readNodes]);
  const filesExcludeSeen = useRef(filesExcludeKey);
  useEffect(() => {
    if (filesExcludeSeen.current === filesExcludeKey) return;
    filesExcludeSeen.current = filesExcludeKey;
    refreshTree();
  }, [filesExcludeKey, refreshTree]);

  // Only the reply for the folder that is open now may land: an older, slower
  // status call (from the previous workspace) used to overwrite the new one.
  const gitReqRef = useRef(0);
  const refreshGit = useCallback(async () => {
    if (!cwd || !window.autobot?.ideGitStatus) return;
    const req = ++gitReqRef.current;
    const st = await window.autobot.ideGitStatus({ cwd });
    if (req === gitReqRef.current) setGitStatus(st);
  }, [cwd]);

  // Same path, new contents (re-clone into a deleted folder): reload tree and git state.
  useEffect(() => {
    const onReplaced = (e) => {
      if (!e || !e.detail || e.detail.dir !== cwd) return;
      setTimeout(() => { refreshTree(); refreshGit(); }, 200);
    };
    window.addEventListener('akron:workspace-replaced', onReplaced);
    return () => window.removeEventListener('akron:workspace-replaced', onReplaced);
  }, [cwd, refreshTree, refreshGit]);

  const openFile = useCallback(async (filePath, line = null, col = null, opts = {}) => {
    if (!filePath || !window.autobot?.ideReadFile) return;
    // The file opens in the editor: a Source Control diff or the mind map still over it hid the file (hunt 61).
    if (!opts.silent) { setScmView(null); setShowMindMap(false); }
    const existing = tabsRef.current.find((t) => normPath(t.path) === normPath(filePath));
    if (existing) {
      if (!opts.silent) setActiveTabPath(existing.path);
      setDiffState(null);
      if (line) setPendingReveal({ path: existing.path, line, col: col || 1, at: Date.now() });
      return;
    }
    const r = await window.autobot.ideReadFile({ path: filePath });
    if (opts.stale && opts.stale()) return; // the workspace changed meanwhile: not a tab of the new one
    if (!r || !r.ok) {
      const missing = /ENOENT|no such file/i.test(String((r && r.error) || ''));
      if (missing) { if (!opts.silent) setNotice && setNotice(`${String(filePath).split(/[\\/]/).pop()} was moved or deleted, so it can't be opened.`); }
      else if (!opts.silent) setError && setError('❌ ' + (r?.error || 'Could not open file'));
      return;
    }
    if (r.binary) {
      if (!opts.silent) setNotice && setNotice(`Binary file (${r.size} bytes) cannot be edited in text mode.`);
      return;
    }
    if (r.tooLarge) {
      if (!opts.silent) setNotice && setNotice(`File too large (${(Number(r.size || 0) / (1024 * 1024)).toFixed(1)} MB > 2 MB limit) — cannot load into editor.`);
      return;
    }
    const name = filePath.split(/[\\/]/).pop() || filePath;
    const tab = {
      path: r.path,
      name,
      relPath: relPathOf(cwd, r.path),
      language: r.language || 'plaintext',
      content: r.content || '',
      savedContent: r.content || '',
      dirty: false,
      pinned: !!opts.pinned,
      mtimeMs: r.mtimeMs, size: r.size, hash: r.hash, encoding: r.encoding, readOnly: !!r.readOnly,
    };
    if (r.readOnly && !opts.silent) setNotice && setNotice(tf('{name} is in an encoding Akron cannot write back safely, so it is read-only.', { name }));
    setTabs((prev) => (prev.some((t) => t.path === r.path) ? prev : [...prev, tab]));
    if (!opts.silent) setActiveTabPath(r.path);
    setDiffState(null);
    if (line) setPendingReveal({ path: r.path, line, col: col || 1, at: Date.now() });
    window.autobot?.ideLspNotify?.({
      cwd,
      language: tab.language,
      method: 'textDocument/didOpen',
      params: { file: tab.path, textDocument: { languageId: tab.language, version: 1, text: tab.content } },
    }).catch(() => {});
  }, [cwd, setError, setNotice]);
  openFileRef.current = openFile;

  // Workspace bootstrap + layout restoration
  useEffect(() => {
    if (!cwd) return undefined;
    let cancelled = false;
    setLayoutLoadedCwd(null);
    // Never drop unsaved edits on a workspace switch: carry dirty tabs over (they still show ●).
    const keptDirty = tabsRef.current.filter((t) => t.dirty);
    if (keptDirty.length) setTabs((prev) => prev.filter((t) => t.dirty).map((t) => ({ ...t, relPath: relPathOf(cwd, t.path) })));
    else setTabs([]);
    setActiveTabPath(keptDirty.length ? keptDirty[0].path : null);
    setSplitTabPath(null);
    setDiffState(null);
    setLspMarkers([]);
    setMonacoMarkers([]);
    setCursorCtx(null);
    setInitialTermBuffer('');
    termSerializedRef.current = '';
    setGitStatus(null); // never show the previous folder's git state while the new one loads
    refreshTree();
    refreshGit();
    const disposeLspBridge = registerLspBridgeProviders(() => ({
      cwd,
      onOpenLocation: (fp, ln, col) => openFile(fp, ln, col),
      pathForUri: (uri) => tabPathForUri(tabsRef.current, uri),
      notify: (msg) => setNotice && setNotice(msg),
    }));
    setLspInfo(null);
    window.autobot?.ideWatchWorkspace?.({ cwd }).catch(() => {});

    (async () => {
      try {
        if (!window.autobot?.ideLoadLayout) {
          if (!cancelled) setLayoutLoadedCwd(cwd);
          return;
        }
        const res = await window.autobot.ideLoadLayout({ cwd });
        const ly = res && res.layout;
        if (!cancelled && ly) {
          if (ly.leftTab !== undefined) setLeftTab(ly.leftTab);
          if (typeof ly.leftW === 'number') setLeftW(Math.max(170, Math.min(460, ly.leftW))); // same bounds as the drag handle
          if (ly.bottomTab !== undefined) setBottomTab(ly.bottomTab);
          if (typeof ly.bottomH === 'number') setBottomH(ly.bottomH);
          if (typeof ly.rightOpen === 'boolean') setRightOpen(ly.rightOpen);
          if (typeof ly.rightW === 'number') setRightW(ly.rightW);
          if (typeof ly.ghostEnabled === 'boolean') setGhostEnabled(ly.ghostEnabled);
          if (ly.viewStates) setViewStates(ly.viewStates);
          if (typeof ly.terminalSerialized === 'string') {
            setInitialTermBuffer(ly.terminalSerialized);
            termSerializedRef.current = ly.terminalSerialized;
          }
          if (Array.isArray(ly.openTabs) && ly.openTabs.length) {
            for (const ot of ly.openTabs) {
              if (cancelled) break;
              await openFile(ot.path, null, null, { silent: true, pinned: !!ot.pinned, stale: () => cancelled });
            }
            if (!cancelled) {
              // Never leave a restored tab showing the welcome page: fall back to the last tab
              // that actually reopened when the saved active one is gone.
              const open = tabsRef.current || [];
              const want = ly.activeTabPath && open.some((t) => t.path === ly.activeTabPath) ? ly.activeTabPath : (open.length ? open[open.length - 1].path : null);
              if (want) setActiveTabPath(want);
            }
            if (!cancelled && ly.splitTabPath) setSplitTabPath(ly.splitTabPath);
          }
        }
      } catch (_) {}
      if (!cancelled) setLayoutLoadedCwd(cwd);
    })();

    return () => {
      cancelled = true;
      try { disposeLspBridge && disposeLspBridge(); } catch (_) {}
      window.autobot?.ideUnwatchWorkspace?.({ cwd }).catch(() => {});
    };
  }, [cwd, refreshTree, refreshGit]);

  const scheduleLayoutSave = useCallback(() => {
    if (!cwd || layoutLoadedCwd !== cwd || !window.autobot?.ideSaveLayout) return;
    if (layoutSaveTimerRef.current) clearTimeout(layoutSaveTimerRef.current);
    layoutSaveTimerRef.current = setTimeout(() => {
      layoutSaveTimerRef.current = null;
      const payload = {
        openTabs: tabsRef.current.map((t) => ({ path: t.path, pinned: !!t.pinned })),
        activeTabPath,
        splitTabPath,
        viewStates,
        leftTab,
        leftW,
        bottomTab,
        bottomH,
        rightOpen,
        rightW,
        ghostEnabled,
        terminalSerialized: termSerializedRef.current || '',
      };
      window.autobot.ideSaveLayout({ cwd, layout: payload }).catch(() => {});
    }, 450);
  }, [cwd, layoutLoadedCwd, activeTabPath, splitTabPath, viewStates, leftTab, leftW, bottomTab, bottomH, rightOpen, rightW, ghostEnabled]);

  useEffect(() => {
    scheduleLayoutSave();
    return () => {
      if (layoutSaveTimerRef.current) clearTimeout(layoutSaveTimerRef.current);
    };
  }, [tabs, activeTabPath, splitTabPath, viewStates, leftTab, leftW, bottomTab, bottomH, rightOpen, rightW, ghostEnabled, scheduleLayoutSave]);

  const openDiffForFile = useCallback(async (filePath, relPath) => {
    await openFile(filePath);
    if (!cwd || !window.autobot?.ideGitFileAtHead) return;
    const head = await window.autobot.ideGitFileAtHead({ cwd, path: filePath });
    setDiffState({
      path: filePath,
      original: (head && head.content) || '',
      title: `HEAD ↔ ${relPath || relPathOf(cwd, filePath)}`,
    });
  }, [cwd, openFile]);

  useEffect(() => {
    if (!externalOpenFile || !externalOpenFile.path) return;
    // One request opens once: the IDE remounts when you switch views or chats, and replaying
    // an old request re-opened files that may since have been deleted (ENOENT banner).
    if (HANDLED_OPEN_REQUESTS.has(externalOpenFile)) return;
    HANDLED_OPEN_REQUESTS.add(externalOpenFile);
    if (externalOpenFile.diff) openDiffForFile(externalOpenFile.path);
    else openFile(externalOpenFile.path, externalOpenFile.line || null, 1);
  }, [externalOpenFile, openFile, openDiffForFile]);

  const reloadOpenFile = useCallback(async (filePath) => {
    const r = await window.autobot?.ideReadFile?.({ path: filePath });
    if (r && r.ok && r.tooLarge) {
      setTabs((prev) => prev.map((t) => (t.path === filePath ? { ...t, readOnly: true, tooLarge: true } : t)));
    } else if (r && r.ok && !r.binary) {
      setTabs((prev) => prev.map((t) => (t.path === filePath ? { ...t, content: r.content, savedContent: r.content, dirty: false, mtimeMs: r.mtimeMs, size: r.size, hash: r.hash, encoding: r.encoding, readOnly: !!r.readOnly } : t)));
    } else if (r && !r.ok) {
      setTabs((prev) => prev.filter((t) => t.path !== filePath));
    }
  }, []);

  // Run & Debug (DAP): breakpoints, session, panel state. See src/ide/debug/.
  const { breakpoints, toggleBreakpoint, debugState, panel: debugPanel } = useDebugController({
    cwd, activeTab: tabs.find((t) => t.path === activeTabPath) || null, openFile, setBottomTab, setError,
  });

  // What the agent sees of the IDE: terminal tabs, finished commands and the debugger,
  // pushed to the main process (IdeState tool + per-turn context) when it changes.
  const termSnapRef = useRef(null);
  const agentSnapRef = useRef({ last: '', debug: null });
  agentSnapRef.current.debug = { debugState, breakpoints, logs: debugPanel.logs, watchExpressions: debugPanel.watchExpressions, watchValues: debugPanel.watchValues };
  useEffect(() => {
    if (!window.autobot?.ideAgentSnapshot) return undefined;
    const publish = () => {
      const d = agentSnapRef.current.debug || {};
      const ds = d.debugState || {};
      const firstScope = (ds.scopes || []).find((sc) => Array.isArray(sc.variables) && sc.variables.length);
      const snap = {
        cwd,
        terminal: termSnapRef.current ? termSnapRef.current() : { tabs: [], commands: [] },
        debug: {
          active: !!ds.active, paused: !!ds.paused, adapter: ds.adapter || '', configName: ds.configName || '',
          reason: ds.reason || '', description: ds.description || '', file: ds.filePath || '', line: ds.pausedLine || null,
          callStack: (ds.callStack || []).map((f) => ({ name: f.name, file: f.file, line: f.line })),
          variables: firstScope ? firstScope.variables.map((v) => ({ scope: firstScope.name, name: v.name, value: v.value, type: v.type })) : [],
          watches: (d.watchExpressions || []).map((e) => ({ expression: e, value: (d.watchValues && d.watchValues[e] && (d.watchValues[e].result ?? d.watchValues[e].error)) || '' })),
          breakpoints: (d.breakpoints || []).map((b) => ({ file: b.file, line: b.line, condition: b.condition || '' })),
          console: (d.logs || []).slice(-80).map((l) => ({ category: l.category, text: l.text })),
        },
      };
      let key = '';
      try { key = JSON.stringify(snap); } catch (_) { return; }
      if (key === agentSnapRef.current.last) return;
      agentSnapRef.current.last = key;
      window.autobot.ideAgentSnapshot(snap).catch(() => {});
    };
    publish();
    // Item 46r: the agent still reads this while the window is hidden, so it slows down then instead of stopping.
    const t = setVisibleInterval(publish, 1500, { hiddenMs: 6000 });
    return () => clearVisibleInterval(t);
  }, [cwd]);

  // The language servers are looked up on disk, which can take a second or two on Windows: only the Output tab
  // shows them, so they are asked for while it is open, not on the way into the IDE.
  const outputShown = bottomTab === 'output' && !wbHidden;
  useEffect(() => {
    if (!outputShown || !cwd || !window.autobot?.ideLspStatus) return undefined;
    let cancelled = false;
    window.autobot.ideLspStatus({ cwd }).then((st) => { if (!cancelled) setLspInfo(st || {}); }).catch(() => { if (!cancelled) setLspInfo({}); });
    return () => { cancelled = true; };
  }, [outputShown, cwd]);

  // Tree and git after changes on disk: one refresh per burst, none while hidden (refreshGate.js).
  const diskGateRef = useRef(null);
  useEffect(() => {
    const gate = createRefreshGate({ run: () => Promise.all([refreshTree(), refreshGit()]), isHidden: () => wbHiddenRef.current });
    diskGateRef.current = gate;
    return () => gate.stop();
  }, [refreshTree, refreshGit]);
  useEffect(() => { if (!wbHidden && diskGateRef.current) diskGateRef.current.shown(); }, [wbHidden]);

  // Auto-reload clean tabs when disk changes (e.g. Agent/Swarm wrote files)
  useEffect(() => {
    if (!window.autobot?.onIdeFsChanged) return undefined;
    return window.autobot.onIdeFsChanged(async (evt) => {
      if (!evt || evt.cwd !== cwd) return;
      if (diskGateRef.current) diskGateRef.current.changed();
      const changed = new Set((evt.events || []).map((e) => normPath(e.path)));
      for (const tab of tabsRef.current) {
        if (!changed.has(normPath(tab.path))) continue;
        const r = await window.autobot.ideReadFile({ path: tab.path });
        if (!r || !r.ok || r.binary) continue;
        if (r.tooLarge) {
          // Grew past the size limit: keep what the tab holds, never blank it, and stop saves from overwriting the big file.
          if (!tab.tooLarge) {
            setTabs((prev) => prev.map((t) => (t.path === tab.path ? { ...t, readOnly: true, tooLarge: true } : t)));
            logOutput(tf('Too large to reload, now read-only: {path}', { path: tab.relPath }));
          }
          continue;
        }
        if (!tab.dirty) {
          setTabs((prev) => prev.map((t) => (t.path === tab.path && !t.dirty
            ? { ...t, content: r.content, savedContent: r.content, conflict: false, mtimeMs: r.mtimeMs, size: r.size, hash: r.hash, encoding: r.encoding, readOnly: !!r.readOnly }
            : t)));
          logOutput(`Reloaded from disk: ${tab.relPath}`);
        } else if (r.content !== tab.savedContent) {
          // Unsaved edits + a different file on disk: flag it; saving will ask before overwriting.
          setTabs((prev) => prev.map((t) => (t.path === tab.path && t.dirty ? { ...t, conflict: true } : t)));
          logOutput(`Changed on disk while you have unsaved edits: ${tab.relPath}`);
        }
      }
    });
  }, [cwd, logOutput]);

  useEffect(() => {
    if (!window.autobot?.onIdeLspDiagnostics) return undefined;
    return window.autobot.onIdeLspDiagnostics((evt) => {
      if (!evt || !evt.file) return;
      const mapped = (evt.diagnostics || []).filter((d) => d && d.severity !== 4).map((d) => ({ // 4 = a hint, no problem
        file: evt.file,
        relPath: relPathOf(cwd, evt.file),
        line: ((d.range && d.range.start && d.range.start.line) || 0) + 1,
        col: ((d.range && d.range.start && d.range.start.character) || 0) + 1,
        message: d.message || 'LSP diagnostic',
        severity: d.severity === 1 ? 'error' : 'warning',
      }));
      setLspMarkers((prev) => [...prev.filter((p) => p.file !== evt.file), ...mapped]);
    });
  }, [cwd]);

  const lspChangeTimersRef = useRef(new Map());
  const lspVersionRef = useRef(new Map());

  // contentOverride: the editor's text after format-on-save (the tab state catches up a render later).
  // Saves are serialized per path: autosave + Cmd+S used to send the same stale expected mtime/hash
  // and the second one hit a false conflict. lastSavedMetaRef bridges the render gap after a save.
  const saveChainRef = useRef(new Map());
  const lastSavedMetaRef = useRef(new Map());
  const saveTabNow = useCallback(async (filePath, contentOverride, saveOpts = {}) => {
    let tab = tabsRef.current.find((t) => t.path === filePath);
    if (!tab || !window.autobot?.ideWriteFile) return false;
    const bridged = lastSavedMetaRef.current.get(filePath);
    if (bridged && tab.hash === bridged.from.hash && tab.mtimeMs === bridged.from.mtimeMs) tab = { ...tab, ...bridged.to };
    if (tab.readOnly) {
      if (!saveOpts.auto && tab.tooLarge) setNotice && setNotice(tf('{name} grew too large to edit here, so it was not saved over.', { name: tab.name }));
      else if (!saveOpts.auto) setNotice && setNotice(tf('{name} is read-only (its encoding cannot be written back safely), so it was not saved.', { name: tab.name }));
      return false;
    }
    const written = typeof contentOverride === 'string' ? contentOverride : tab.content;
    const payload = { path: tab.path, content: written, encoding: tab.encoding, expectedMtimeMs: tab.mtimeMs, expectedSize: tab.size, expectedHash: tab.hash };
    let force = false;
    if (tab.conflict) {
      if (saveOpts.auto || !window.confirm(`The file ${tab.name} changed on disk. Overwrite?`)) return false;
      force = true;
    }
    let r = await window.autobot.ideWriteFile(force ? { ...payload, force: true } : payload);
    if (r && r.conflict) {
      // The disk copy is newer than what this tab loaded (the watcher can miss it): ask before overwriting.
      setTabs((prev) => prev.map((t) => (t.path === filePath ? { ...t, conflict: true } : t)));
      if (saveOpts.auto || !window.confirm(`The file ${tab.name} changed on disk. Overwrite?`)) {
        logOutput(`Changed on disk while you have unsaved edits: ${tab.relPath}`);
        return false;
      }
      force = true;
      r = await window.autobot.ideWriteFile({ ...payload, force: true });
    }
    if (r && r.readOnlyFile) {
      // "force" only skips the changed-on-disk check; a read-only file needs its own, explicit yes.
      if (saveOpts.auto || !window.confirm(tf('{name} is read-only. Save anyway?', { name: tab.name }))) {
        if (!saveOpts.auto) logOutput(tf('Not saved, read-only: {path}', { path: tab.relPath }));
        return false;
      }
      r = await window.autobot.ideWriteFile({ ...payload, ...(force ? { force: true } : {}), allowReadOnly: true });
    }
    if (r && r.ok) {
      // Only what was written is saved; anything typed during the write stays dirty.
      setTabs((prev) => prev.map((t) => {
        if (t.path !== filePath) return t;
        const content = typeof contentOverride === 'string' && t.content === tab.content ? written : t.content;
        return { ...t, content, savedContent: written, dirty: content !== written, conflict: false, mtimeMs: r.mtimeMs, size: r.size, hash: r.hash };
      }));
      lastSavedMetaRef.current.set(filePath, { from: { hash: tab.hash, mtimeMs: tab.mtimeMs }, to: { mtimeMs: r.mtimeMs, size: r.size, hash: r.hash } });
      refreshGit();
      logOutput(`Saved ${tab.relPath}`);
      window.autobot?.ideLspNotify?.({
        cwd,
        language: tab.language,
        method: 'textDocument/didSave',
        params: { file: tab.path, text: written },
      }).catch(() => {});
      return true;
    }
    setError && setError('❌ Save failed: ' + (r?.error || 'unknown'));
    return false;
  }, [cwd, refreshGit, logOutput, setError, setNotice]);

  const saveTab = useCallback((filePath, contentOverride, saveOpts = {}) => {
    const prevP = saveChainRef.current.get(filePath) || Promise.resolve();
    const run = prevP.catch(() => {}).then(() => saveTabNow(filePath, contentOverride, saveOpts));
    const tail = run.catch(() => {});
    saveChainRef.current.set(filePath, tail);
    tail.then(() => { if (saveChainRef.current.get(filePath) === tail) saveChainRef.current.delete(filePath); });
    return run;
  }, [saveTabNow]);

  const saveAll = useCallback(async () => {
    let ok = true;
    for (const t of tabsRef.current.filter((x) => x.dirty)) {
      if (!(await saveTab(t.path))) ok = false;
    }
    return ok;
  }, [saveTab]);

  // Auto save (files.autoSave): after a pause in typing, when the editor loses focus, or when the
  // window does. A file changed on disk (conflict) is never saved over without asking.
  const autoSaveDirty = useCallback(() => {
    for (const t of tabsRef.current.filter((x) => x.dirty && !x.conflict && !x.readOnly)) saveTab(t.path, undefined, { auto: true });
  }, [saveTab]);
  const dirtyKey = tabs.filter((t) => t.dirty && !t.conflict).map((t) => t.path + ':' + (t.content || '').length).join('|');
  useEffect(() => {
    if (edPrefs.autoSave !== 'afterDelay' || !dirtyKey) return undefined;
    const timer = setTimeout(autoSaveDirty, edPrefs.autoSaveDelay);
    return () => clearTimeout(timer);
  }, [edPrefs.autoSave, edPrefs.autoSaveDelay, dirtyKey, autoSaveDirty]);
  useEffect(() => {
    if (edPrefs.autoSave !== 'onFocusChange' && edPrefs.autoSave !== 'onWindowChange') return undefined;
    const onWinBlur = () => autoSaveDirty();
    const onFocusOut = (e) => {
      const from = e.target && e.target.closest && e.target.closest('.monaco-editor');
      const to = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.monaco-editor');
      if (from && from !== to) setTimeout(autoSaveDirty, 0); // let the last keystroke reach the tab first
    };
    window.addEventListener('blur', onWinBlur);
    if (edPrefs.autoSave === 'onFocusChange') document.addEventListener('focusout', onFocusOut, true);
    return () => { window.removeEventListener('blur', onWinBlur); document.removeEventListener('focusout', onFocusOut, true); };
  }, [edPrefs.autoSave, autoSaveDirty]);

  // Before the workbench itself switches workspace (folder picker, clone, worktree):
  // save, discard, or cancel. Returns true when it is OK to switch.
  const confirmLeaveDirty = useCallback(async () => {
    const dirty = tabsRef.current.filter((t) => t.dirty);
    if (!dirty.length) return true;
    const names = dirty.slice(0, 3).map((t) => t.name).join(', ') + (dirty.length > 3 ? ` and ${dirty.length - 3} more` : '');
    if (window.confirm(`Save changes to ${names} before switching workspace?`)) return saveAll();
    if (!window.confirm(`Switch without saving? Unsaved changes to ${names} will be lost.`)) return false;
    setTabs((prev) => prev.filter((t) => !t.dirty));
    return true;
  }, [saveAll]);

  const switchWorkspace = useCallback(async (dir) => {
    if (!dir || !setCwd || dir === cwd) return false;
    if (!(await confirmLeaveDirty())) return false;
    setCwd(dir);
    return true;
  }, [cwd, setCwd, confirmLeaveDirty]);

  // Electron silently cancels an unload that beforeunload blocks (no native prompt),
  // so block it, then ask here and finish the close/reload ourselves.
  useEffect(() => {
    const onKeyCapture = (e) => {
      if (e.key === 'F5' || ((e.metaKey || e.ctrlKey) && (e.key === 'r' || e.key === 'R'))) reloadKeyAtRef.current = Date.now();
    };
    const onBeforeUnload = (e) => {
      if (allowUnloadRef.current) return undefined;
      const dirty = tabsRef.current.filter((t) => t.dirty);
      if (!dirty.length) return undefined;
      e.preventDefault();
      e.returnValue = '';
      const reloading = isReload(reloadKeyAtRef.current);
      setTimeout(async () => {
        const names = dirty.slice(0, 3).map((t) => t.name).join(', ') + (dirty.length > 3 ? ` and ${dirty.length - 3} more` : '');
        if (window.confirm(`Save changes to ${names} before ${reloading ? 'reloading' : 'closing'}?`)) {
          if (!(await saveAll())) return;
        } else if (!window.confirm(`${reloading ? 'Reload' : 'Close'} without saving? Unsaved changes to ${names} will be lost.`)) {
          return;
        }
        allowUnloadRef.current = true;
        setTimeout(() => { allowUnloadRef.current = false; }, 5000); // in case the close is intercepted
        if (reloading) window.location.reload();
        else window.close();
      }, 0);
      return '';
    };
    window.addEventListener('keydown', onKeyCapture, true);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('keydown', onKeyCapture, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [saveAll]);

  // Extension point: other code registers palette commands on window.__akronIdeCommands
  // and dispatches 'akron:ide-commands-changed'.
  useEffect(() => {
    const refresh = () => setExtCommands(readExtCommands());
    refresh();
    window.addEventListener('akron:ide-commands-changed', refresh);
    return () => window.removeEventListener('akron:ide-commands-changed', refresh);
  }, []);

  const closeTab = useCallback((filePath, opts = {}) => {
    const closing = tabsRef.current.find((t) => t.path === filePath);
    if (closing && closing.dirty && !opts.force
      && !window.confirm(`${closing.name} has unsaved changes. Close without saving?`)) return false;
    if (closing) {
      closedTabsRef.current = [...closedTabsRef.current.filter((p) => p !== filePath), filePath].slice(-30);
      // A pending debounced didChange would re-open the closed doc in the server (diagnostics forever).
      const pendingChange = lspChangeTimersRef.current.get(filePath);
      if (pendingChange) clearTimeout(pendingChange);
      lspChangeTimersRef.current.delete(filePath);
      lspVersionRef.current.delete(filePath);
      window.autobot?.ideLspNotify?.({
        cwd,
        language: closing.language,
        method: 'textDocument/didClose',
        params: { file: closing.path },
      }).catch(() => {});
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.path !== filePath);
      if (activeTabPath === filePath) {
        setActiveTabPath(next.length ? next[next.length - 1].path : null);
        setDiffState(null);
      }
      if (splitTabPath === filePath) setSplitTabPath(null);
      return next;
    });
    return true;
  }, [cwd, activeTabPath, splitTabPath]);

  const changeTabContent = useCallback((filePath, content) => {
    let tabLang = 'plaintext';
    setTabs((prev) => prev.map((t) => {
      if (t.path !== filePath) return t;
      tabLang = t.language || 'plaintext';
      return { ...t, content, dirty: content !== t.savedContent };
    }));
    if (window.autobot?.ideLspNotify && cwd) {
      const prevTimer = lspChangeTimersRef.current.get(filePath);
      if (prevTimer) clearTimeout(prevTimer);
      lspChangeTimersRef.current.set(filePath, setTimeout(() => {
        lspChangeTimersRef.current.delete(filePath);
        const ver = (lspVersionRef.current.get(filePath) || 1) + 1;
        lspVersionRef.current.set(filePath, ver);
        window.autobot.ideLspNotify({
          cwd,
          language: tabLang,
          method: 'textDocument/didChange',
          params: { file: filePath, textDocument: { version: ver }, contentChanges: [{ text: content }] },
        }).catch(() => {});
      }, 250));
    }
  }, [cwd]);

  const handleViewStateChange = useCallback((filePath, vs) => {
    setViewStates((prev) => ({ ...prev, [filePath]: vs }));
  }, []);

  const pickFolder = async () => {
    if (!window.autobot?.pickFolder) return;
    const dir = await window.autobot.pickFolder();
    if (dir) await switchWorkspace(dir);
  };

  const cycleTab = (dir) => {
    const list = tabsRef.current;
    if (list.length < 2) return;
    const idx = list.findIndex((t) => t.path === activeTabPath);
    const next = list[(idx + dir + list.length) % list.length];
    if (next) { setActiveTabPath(next.path); setDiffState(null); }
  };

  const reopenClosedTab = () => {
    const p = closedTabsRef.current.pop();
    if (p) openFile(p);
  };

  const openGoToLine = () => {
    if (activeTabPath) setQuickOpen({ mode: 'line', initialQuery: ':', symbols: [] });
  };

  const startDrag = (axis, initialVal, setter, minVal, maxVal, invert = false) => (e) => {
    e.preventDefault();
    const start = axis === 'x' ? e.clientX : e.clientY;
    // Right to left the columns are mirrored, so the same drag means the opposite.
    const rtl = axis === 'x' && getComputedStyle(e.currentTarget.parentElement).direction === 'rtl';
    // While dragging, webviews/iframes and the editor must not swallow mousemove.
    document.body.classList.add(axis === 'x' ? 'ide-dragging-x' : 'ide-dragging-y');
    const onMove = (ev) => {
      const cur = axis === 'x' ? ev.clientX : ev.clientY;
      const delta = invert !== rtl ? (start - cur) : (cur - start);
      const max = typeof maxVal === 'function' ? maxVal() : maxVal;
      setter(Math.max(minVal, Math.min(Math.max(minVal, max), initialVal + delta)));
    };
    const onUp = () => {
      document.body.classList.remove('ide-dragging-x', 'ide-dragging-y');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // IDE shortcuts (Ctrl/Cmd + P, Shift+O, Shift+F, J, B)
  useEffect(() => {
    const onKey = (e) => {
      if (wbHiddenRef.current) return; // item 117: this view is mounted but hidden
      // Shortcuts need a modifier (or are F-keys): plain typing never gets this far.
      if (!(e.metaKey || e.ctrlKey || e.altKey) && !/^F\d{1,2}$/.test(String(e.key || ''))) return;
      const curTab = tabsRef.current.find((t) => t.path === activeTabPath) || null;
      const syms = () => (curTab ? extractSymbolsFromText(curTab.content) : []);
      const ae = document.activeElement;
      const focusInIde = !ae || ae === document.body
        || Boolean(rootRef.current && rootRef.current.contains(ae) && !(ae.closest && ae.closest('.ide-agent-dock')));
      // Chords come from Settings › Shortcuts (src/ide/keybindings.js); defaults as in VS Code.
      const is = (id) => matchesShortcut(e, id);
      if (is('nextTab') || is('prevTab')) {
        e.preventDefault();
        cycleTab(is('prevTab') ? -1 : 1);
      } else if (is('saveAll')) {
        e.preventDefault();
        saveAll();
      } else if (is('save') && focusInIde && curTab && !e.defaultPrevented) {
        // The code editor saves by itself and stops the key there. The diff view, a notebook and the
        // Markdown preview had no save key, though the button beside them shows it (hunt 61).
        e.preventDefault();
        saveTab(curTab.path);
      } else if (is('goToLine')) {
        e.preventDefault();
        openGoToLine();
      } else if (is('closeTab') && focusInIde) {
        if (curTab) { e.preventDefault(); closeTab(curTab.path); }
      } else if (is('reopenTab') && focusInIde) {
        e.preventDefault();
        reopenClosedTab();
      } else if (is('commandPalette')) {
        e.preventDefault();
        setQuickOpen({ mode: 'commands', initialQuery: '>', symbols: syms() });
      } else if (is('quickOpen')) {
        e.preventDefault();
        setQuickOpen({ mode: 'files', initialQuery: '', symbols: syms() });
      } else if (is('goToSymbol')) {
        e.preventDefault();
        setQuickOpen({ mode: 'symbols', initialQuery: '@', symbols: syms() });
      } else if (is('globalSearch')) {
        e.preventDefault();
        setLeftTab('search');
      } else if (is('toggleTerminal')) {
        e.preventDefault();
        setBottomTab((b) => (b ? null : 'terminal'));
      } else if (is('toggleAgent')) {
        e.preventDefault();
        setRightOpen((r) => !r);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTabPath, closeTab, saveAll, saveTab, openFile]);

  // LSP diagnostics also land on open models as 'lsp' markers, so drop the duplicates.
  const allProblems = dedupeProblems([...monacoMarkers, ...lspMarkers]);
  const activeTab = tabs.find((t) => t.path === activeTabPath) || null;
  const gitBadgeCount = gitStatus && gitStatus.isRepo
    ? (gitStatus.staged?.length || 0) + (gitStatus.unstaged?.length || 0) + (gitStatus.untracked?.length || 0)
    : 0;
  const changesBadgeCount = gitBadgeCount + tabs.filter((t) => t.dirty).length;

  const toggleActiveTabEol = () => {
    if (!activeTab) return;
    const isCrlf = /\r\n/.test(activeTab.content || '');
    const next = isCrlf
      ? String(activeTab.content || '').replace(/\r\n/g, '\n')
      : String(activeTab.content || '').replace(/\r?\n/g, '\r\n');
    changeTabContent(activeTab.path, next);
    setNotice && setNotice(`Converted ${activeTab.name} line endings to ${isCrlf ? 'LF' : 'CRLF'}.`);
  };

  const buildEditorContext = () => {
    const parts = [`IDE workspace: ${cwd} (the IdeState tool shows its terminal and debugger)`];
    if (ctxFlags.file && activeTab) {
      parts.push(`Active file: ${activeTab.relPath} (${activeTab.language})`);
      if (cursorCtx && cursorCtx.file === activeTab.path) {
        parts.push(`Cursor: L${cursorCtx.line}:C${cursorCtx.column}`);
      }
    }
    if (ctxFlags.selection && cursorCtx && cursorCtx.selection) {
      parts.push(`Selected lines L${cursorCtx.startLine}-L${cursorCtx.endLine}:\n\`\`\`${cursorCtx.language || ''}\n${cursorCtx.selection}\n\`\`\``);
    }
    if (ctxFlags.problems && allProblems.length) {
      const lines = allProblems.slice(0, 12).map((p) => `- [${p.severity}] ${p.relPath || p.file}:${p.line}:${p.col} ${p.message}`);
      parts.push(`Diagnostics (${allProblems.length}):\n${lines.join('\n')}`);
    }
    return parts.length ? `<editor_context>\n${parts.join('\n')}\n</editor_context>` : '';
  };
  if (editorContextRef) editorContextRef.current = buildEditorContext;
  // The chat in the dock is the app's, not the editor's: it is drawn again when the app is, not at every letter in the
  // editor (with a chat of 2,000 messages beside it a letter took 65 ms, two thirds of that for the chat).
  const openDiffNow = useRef(openDiffForFile);
  openDiffNow.current = openDiffForFile;
  const agentDock = useMemo(() => renderAgentDock && renderAgentDock({ onOpenFileDiff: (fp) => openDiffNow.current(fp) }), [renderAgentDock]);

  const fixProblemWithAgent = (prob) => {
    const prompt = `Fix this diagnostic in \`${prob.relPath || prob.file}\` at line ${prob.line}:${prob.col}:\n[${prob.severity}] ${prob.message}`;
    setRightOpen(true);
    onSendToAgent && onSendToAgent(prompt);
  };

  const fixAllProblemsWithAgent = (list) => {
    const summary = list.slice(0, 15).map((p) => `- ${p.relPath || p.file}:${p.line} [${p.severity}] ${p.message}`).join('\n');
    setRightOpen(true);
    onSendToAgent && onSendToAgent(`Fix these ${list.length} workspace diagnostics:\n${summary}`);
  };

  const ideCommands = [
    { id: 'toggle-term', title: 'Toggle Terminal Panel', shortcut: sc.toggleTerminal, run: () => setBottomTab((b) => (b ? null : 'terminal')) },
    { id: 'toggle-agent', title: 'Toggle Akron Agent Dock', shortcut: sc.toggleAgent, run: () => setRightOpen((r) => !r) },
    { id: 'search', title: 'Project Search & Replace', shortcut: sc.globalSearch, run: () => setLeftTab('search') },
    { id: 'changes', title: 'Review Agent Changes', shortcut: '', run: () => setLeftTab('changes') },
    { id: 'git', title: 'Source Control (Git)', shortcut: '', run: () => setLeftTab('git') },
    { id: 'mindmap', title: 'Toggle Interactive Mind Map', shortcut: '', run: () => setShowMindMap((v) => !v) },
    { id: 'live-preview', title: 'Toggle Live Preview', shortcut: '', run: () => setLivePreview((v) => (v ? null : { max: false })) },
    { id: 'ghost', title: 'Toggle AI Ghost Autocomplete', shortcut: '', run: () => setGhostEnabled((v) => !v) },
    ...(activeTab ? [{ id: 'save', title: `Save ${activeTab.name}`, shortcut: sc.save, run: () => saveTab(activeTab.path) }] : []),
    { id: 'save-all', title: 'Save All', shortcut: sc.saveAll, run: () => saveAll() },
    ...(activeTab ? [{ id: 'close-editor', title: `Close Editor (${activeTab.name})`, shortcut: sc.closeTab, run: () => closeTab(activeTab.path) }] : []),
    { id: 'reopen-editor', title: 'Reopen Closed Editor', shortcut: sc.reopenTab, run: reopenClosedTab },
    { id: 'next-editor', title: 'Next Editor Tab', shortcut: sc.nextTab, run: () => cycleTab(1) },
    { id: 'prev-editor', title: 'Previous Editor Tab', shortcut: sc.prevTab, run: () => cycleTab(-1) },
    ...(activeTab ? [{ id: 'goto-line', title: 'Go to Line…', shortcut: sc.goToLine, run: openGoToLine }] : []),
    { id: 'quick-open', title: 'Go to File…', shortcut: sc.quickOpen, run: () => setQuickOpen({ mode: 'files', initialQuery: '', symbols: [] }) },
    ...(activeTab ? [{ id: 'goto-symbol', title: 'Go to Symbol in Editor…', shortcut: sc.goToSymbol, run: () => setQuickOpen({ mode: 'symbols', initialQuery: '@', symbols: extractSymbolsFromText(activeTab.content) }) }] : []),
    ...(onOpenEnvironments ? [{ id: 'envs', title: 'Open Execution Environments (Local / SSH / Remote)', shortcut: '', run: onOpenEnvironments }] : []),
    ...(onOpenRuntimes ? [{ id: 'runtimes', title: 'Open Runtimes & Updates', shortcut: '', run: onOpenRuntimes }] : []),
    ...(onOpenSettings ? [{ id: 'settings', title: 'Open Settings', shortcut: sc.settings, run: onOpenSettings }] : []),
    ...(onSwitchToAgent ? [{ id: 'agent-mode', title: 'Switch to Full Agent Workspace', shortcut: '', run: onSwitchToAgent }] : []),
    ...extCommands.map((c, i) => ({
      id: 'ext:' + (c.id || i),
      title: c.title,
      shortcut: c.shortcut || '',
      disabled: Boolean(c.disabled), // VS Code extension commands Akron cannot run (shown, labelled)
      run: () => { try { c.run(); } catch (err) { setError && setError('❌ ' + ((err && err.message) || String(err))); } },
    })),
  ];

  return (
    <div className="ide-workbench" ref={rootRef}>
      <div className="ide-workbench-body">
        {/* Zone 1: Left Activity Bar + Sidebar */}
        <div className="ide-activity-bar">
          <button
            type="button"
            className={'ide-act-btn' + (leftTab === 'explorer' && !showMindMap ? ' on' : '')}
            title="Explorer"
            onClick={() => { setShowMindMap(false); setLeftTab((t) => (t === 'explorer' ? null : 'explorer')); }}
          >
            <ActivityIcon name="explorer" />
          </button>
          <button
            type="button"
            className={'ide-act-btn' + (leftTab === 'search' && !showMindMap ? ' on' : '')}
            title={`Search & Replace (${sc.globalSearch})`}
            onClick={() => { setShowMindMap(false); setLeftTab((t) => (t === 'search' ? null : 'search')); }}
          >
            <ActivityIcon name="search" />
          </button>
          <button
            type="button"
            className={'ide-act-btn' + (leftTab === 'git' && !showMindMap ? ' on' : '')}
            title="Source Control (Git)"
            onClick={() => { setShowMindMap(false); setLeftTab((t) => (t === 'git' ? null : 'git')); }}
          >
            <ActivityIcon name="git" />
            {gitBadgeCount > 0 && <span className="ide-act-badge">{gitBadgeCount}</span>}
          </button>
          <button
            type="button"
            className={'ide-act-btn' + (leftTab === 'changes' && !showMindMap ? ' on' : '')}
            title="Agent Changes (Accept / Reject)"
            onClick={() => { setShowMindMap(false); setLeftTab((t) => (t === 'changes' ? null : 'changes')); }}
          >
            <ActivityIcon name="changes" />
            {changesBadgeCount > 0 && <span className="ide-act-badge">{changesBadgeCount}</span>}
          </button>
          <button
            type="button"
            className={'ide-act-btn' + (leftTab === 'extensions' && !showMindMap ? ' on' : '')}
            title="Themes (colour and file icons)"
            onClick={() => { setShowMindMap(false); setLeftTab((t) => (t === 'extensions' ? null : 'extensions')); }}
          >
            <ActivityIcon name="themes" />
          </button>
          <div className="ide-act-sep" role="separator" />
          <button
            type="button"
            className={'ide-act-btn' + (showMindMap ? ' toggled' : '')}
            title="Interactive Project Mind Map"
            data-testid="ide-mindmap-btn"
            onClick={() => setShowMindMap((v) => !v)}
          >
            <ActivityIcon name="mindmap" />
          </button>
          <button
            type="button"
            className={'ide-act-btn' + (livePreview ? ' toggled' : '')}
            title="Live Preview (Inspect Element → Send to Agent)"
            data-testid="ide-live-preview-btn"
            onClick={() => setLivePreview((v) => (v ? null : { max: false }))}
          >
            <ActivityIcon name="preview" />
          </button>
          <button
            type="button"
            className={'ide-act-btn' + (bottomTab === 'debug' ? ' toggled' : '')}
            title="Run & Debug"
            data-testid="ide-debug-btn"
            onClick={() => setBottomTab((b) => (b === 'debug' ? null : 'debug'))}
          >
            <ActivityIcon name="debug" />
          </button>

          <div className="ide-act-spacer" />

          <button
            type="button"
            className={'ide-act-btn' + (bottomTab ? ' toggled' : '')}
            title={`Toggle Terminal / Problems (${sc.toggleTerminal})`}
            onClick={() => setBottomTab((b) => (b ? null : 'terminal'))}
          >
            <ActivityIcon name="terminal" />
          </button>
          <button
            type="button"
            className={'ide-act-btn' + (rightOpen ? ' toggled' : '')}
            title={`Toggle Akron Code Agent (${sc.toggleAgent})`}
            onClick={() => setRightOpen((r) => !r)}
          >
            <ActivityIcon name="agent" />
          </button>
          {onOpenSettings && (
            <button
              type="button"
              className="ide-act-btn"
              title={`Settings (${sc.settings})`}
              aria-label="Settings"
              onClick={onOpenSettings}
            >
              <ActivityIcon name="settings" />
            </button>
          )}
        </div>

        {leftTab && (
          <>
            <aside className="ide-left-sidebar" style={{ width: leftW }}>
              {leftTab === 'explorer' && (
                <FileTree
                  cwd={cwd}
                  nodes={treeNodes}
                  cut={treeLeft.cut}
                  onReadFolder={readFolder}
                  gitStatus={gitStatus}
                  activeFile={activeTabPath}
                  onOpenFile={(p) => openFile(p)}
                  onRefresh={() => { refreshTree(); refreshGit(); }}
                  onPickFolder={pickFolder}
                  onClone={() => setCloneOpen(true)}
                  onAddToChat={(node) => {
                    setRightOpen(true);
                    onAttachToChat && onAttachToChat({ name: node.name, path: node.path, relPath: node.relPath });
                  }}
                  onEntryRenamed={(oldPath, newPath) => {
                    // Renaming a folder moves every open tab inside it too.
                    const moved = (p) => {
                      if (!p) return p;
                      if (p === oldPath) return newPath;
                      if (isInsideDir(p, oldPath)) return newPath + p.slice(String(oldPath).replace(/[\\/]+$/, '').length);
                      return p;
                    };
                    setTabs((prev) => prev.map((t) => {
                      const np = moved(t.path);
                      if (np === t.path) return t;
                      return { ...t, path: np, name: np.split(/[\\/]/).pop() || np, relPath: relPathOf(cwd, np) };
                    }));
                    setActiveTabPath(moved);
                    setSplitTabPath(moved);
                  }}
                  onEntryDeleted={(deletedPath) => {
                    const gone = (p) => Boolean(p) && (p === deletedPath || isInsideDir(p, deletedPath));
                    setTabs((prev) => prev.filter((t) => !gone(t.path)));
                    setActiveTabPath((cur) => {
                      if (!gone(cur)) return cur;
                      const rest = tabsRef.current.filter((t) => !gone(t.path));
                      return rest.length ? rest[rest.length - 1].path : null;
                    });
                    setSplitTabPath((cur) => (gone(cur) ? null : cur));
                    setDiffState((d) => (d && gone(d.path) ? null : d));
                  }}
                  onNotify={(msg) => setNotice && setNotice(msg)}
                  Icon={Icon}
                />
              )}
              {leftTab === 'search' && (
                <SearchPanel
                  cwd={cwd}
                  excludeGlobs={searchExcludeGlobs}
                  onOpenMatch={(f, l, c) => openFile(f, l, c)}
                  onNotify={(m) => setNotice && setNotice(m)}
                  onFilesMutated={() => { refreshTree(); refreshGit(); }}
                  Icon={Icon}
                />
              )}
              {leftTab === 'git' && (
                <GitPanel
                  cwd={cwd}
                  gitStatus={gitStatus}
                  onRefreshGit={refreshGit}
                  onOpenDiff={(p, rel) => openDiffForFile(p, rel)}
                  onOpenScmView={setScmView}
                  onNotify={(m) => setNotice && setNotice(m)}
                  onSwitchWorkspace={switchWorkspace}
                  onClone={() => setCloneOpen(true)}
                  provider={provider}
                  orchestrator={orchestrator}
                  Icon={Icon}
                />
              )}
              {leftTab === 'extensions' && (
                <ThemesPanel appTheme={theme} />
              )}
              {leftTab === 'changes' && (
                <AgentChangesPanel
                  cwd={cwd}
                  gitStatus={gitStatus}
                  tabs={tabs}
                  onOpenDiff={(p, rel) => openDiffForFile(p, rel)}
                  onSaveTab={saveTab}
                  onReloadFile={reloadOpenFile}
                  onRefreshGit={() => { refreshTree(); refreshGit(); }}
                  onNotify={(m) => setNotice && setNotice(m)}
                  Icon={Icon}
                />
              )}
            </aside>
            <div className="ide-resizer-v" onMouseDown={startDrag('x', leftW, setLeftW, 170, 460)} />
          </>
        )}

        {/* Zone 2 & 3: Center Editor + Bottom Terminal/Problems Drawer */}
        <div className="ide-center-col">
          <div className={'ide-editor-area' + (livePreview ? ' has-live-preview' + (livePreview.max ? ' preview-max' : '') : '')}>
            {scmView ? (
              <ScmEditorHost
                view={scmView}
                cwd={cwd}
                theme={theme}
                typography={typography}
                refreshKey={gitStatus}
                onClose={() => setScmView(null)}
                onOpenFile={(p) => { setScmView(null); openFile(p); }}
                onOpenEditableDiff={(p, rel) => { setScmView(null); openDiffForFile(p, rel); }}
                onRefreshGit={refreshGit}
                onNotify={(m) => setNotice && setNotice(m)}
                onSendToAgent={(prompt) => { setRightOpen(true); onSendToAgent && onSendToAgent(prompt); }}
              />
            ) : showMindMap ? (
              <MindMapView
                cwd={cwd}
                theme={theme}
                onOpenFile={(fp, ln) => {
                  setShowMindMap(false);
                  openFile(fp, ln || null);
                }}
                onClose={() => setShowMindMap(false)}
              />
            ) : (
            <MonacoPane
              editorPrefs={editorPrefs}
              cwd={cwd}
              theme={theme}
              typography={typography}
              tabs={tabs}
              activeTabPath={activeTabPath}
              onSelectTab={(p) => { setActiveTabPath(p); setDiffState(null); }}
              onCloseTab={closeTab}
              onPinTab={(p) => setTabs((prev) => prev.map((t) => (t.path === p ? { ...t, pinned: !t.pinned } : t)))}
              onChangeTabContent={changeTabContent}
              onSaveTab={saveTab}
              diffMode={Boolean(diffState && activeTab && diffState.path === activeTab.path)}
              diffOriginal={diffState?.original || ''}
              diffTitle={diffState?.title || ''}
              onCloseDiff={() => setDiffState(null)}
              onDiffOriginalChange={(p, content, title) => setDiffState((s) => (s && s.path === p ? { ...s, original: content, title: title || s.title } : s))}
              onAcceptAllDiff={() => activeTab && saveTab(activeTab.path).then(() => setDiffState(null))}
              onRejectAllDiff={async () => {
                if (!activeTab || !gitStatus?.root) return;
                if (!window.confirm(`Discard changes to ${activeTab.name || relPathOf(cwd, activeTab.path)}? This can't be undone.`)) return;
                await window.autobot.ideGitDiscard({ cwd, files: [activeTab.path] });
                await reloadOpenFile(activeTab.path);
                refreshGit();
                setDiffState(null);
              }}
              splitTabPath={splitTabPath}
              onSetSplitTab={setSplitTabPath}
              ghostEnabled={ghostEnabled}
              onToggleGhost={() => setGhostEnabled((v) => !v)}
              onCursorContext={setCursorCtx}
              onMarkersChange={setMonacoMarkers}
              onFixWithAgent={fixProblemWithAgent}
              onSendPrompt={(prompt) => { setRightOpen(true); onSendToAgent && onSendToAgent(prompt); }}
              onOpenQuickOpen={() => setQuickOpen({ mode: 'files', initialQuery: '', symbols: activeTab ? extractSymbolsFromText(activeTab.content) : [] })}
              onOpenCommandCenter={() => setQuickOpen({ mode: 'files', initialQuery: '>', symbols: activeTab ? extractSymbolsFromText(activeTab.content) : [] })}
              onOpenSymbols={(syms) => setQuickOpen({ mode: 'symbols', initialQuery: '@', symbols: syms || (activeTab ? extractSymbolsFromText(activeTab.content) : []) })}
              pendingReveal={pendingReveal}
              viewStates={viewStates}
              onViewStateChange={handleViewStateChange}
              breakpoints={breakpoints}
              onToggleBreakpoint={toggleBreakpoint}
              repoRoot={gitStatus?.root || null}
              pausedDebugLine={
                debugState.active && debugState.paused && debugState.filePath === activeTabPath
                  ? debugState.pausedLine
                  : null
              }
              renderCustomTabBody={(tab) => (
                tab && tab.path && tab.path.toLowerCase().endsWith('.ipynb') && !diffState
                  ? (
                    <NotebookPane
                      key={tab.path} // a cell that ends after a switch to another notebook wrote that one's cells into this file (hunt 61)
                      tab={tab}
                      cwd={cwd}
                      onChangeContent={changeTabContent}
                      onSaveTab={saveTab}
                      onNotify={(m) => setNotice && setNotice(m)}
                      Icon={Icon}
                    />
                  )
                  : null
              )}
              provider={provider}
              orchestrator={orchestrator}
              Icon={Icon}
            />
            )}
            {livePreview && (
              <LivePreviewPane
                cwd={cwd}
                Icon={Icon}
                setNotice={setNotice}
                maximized={livePreview.max}
                onToggleMaximize={() => setLivePreview((v) => (v ? { max: !v.max } : v))}
                onClose={() => setLivePreview(null)}
                onSendToAgent={(prompt) => { setRightOpen(true); onSendToAgent && onSendToAgent(prompt); }}
                onOpenInBrowserPane={onSwitchToAgent && window.autobot?.browserLoadURL ? (u) => { onSwitchToAgent(); window.autobot.browserLoadURL(u).catch(() => {}); } : undefined}
              />
            )}
          </div>

          <div className="ide-resizer-h" style={{ display: bottomTab ? undefined : 'none' }} onMouseDown={startDrag('y', bottomH, setBottomH, 110, 460, true)} />
          <div className="ide-bottom-drawer" style={{ height: bottomH, display: bottomTab ? 'flex' : 'none' }}>
            <div className="ide-drawer-head">
              <div className="ide-drawer-tabs">
                <button type="button" className={bottomTab === 'terminal' ? 'on' : ''} onClick={() => setBottomTab('terminal')}>
                  Terminal
                </button>
                <button type="button" className={bottomTab === 'problems' ? 'on' : ''} onClick={() => setBottomTab('problems')}>
                  Problems {allProblems.length > 0 && <span className="ide-prob-pill">{allProblems.length}</span>}
                </button>
                <button type="button" className={bottomTab === 'output' ? 'on' : ''} onClick={() => setBottomTab('output')}>
                  Output
                </button>
                <button type="button" className={bottomTab === 'debug' ? 'on' : ''} onClick={() => setBottomTab('debug')}>
                  Debug {debugState.active && <span className="ide-prob-pill">{debugState.paused ? 'Paused' : 'Run'}</span>}
                </button>
              </div>
              <button type="button" className="ide-icon-btn" title={`Close Panel (${sc.toggleTerminal})`} onClick={() => setBottomTab(null)}>
                <Icon name="X" size={12} />
              </button>
            </div>
            <div className="ide-drawer-body">
              <div style={{ display: bottomTab === 'terminal' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, height: '100%' }}>
                <TerminalPanel
                  cwd={cwd}
                  terminalPrefs={terminalPrefs}
                  persistScope="ide"
                  snapshotRef={termSnapRef}
                  onOpenFile={(fp, ln, col) => openFile(fp, ln, col)}
                  theme={theme}
                  typography={typography}
                  initialBuffer={initialTermBuffer}
                  onSerializeChange={(s, from) => {
                    if (from !== undefined && from !== cwd) return; // the last text of the previous workspace's terminal
                    termSerializedRef.current = s || '';
                  }}
                  onSendToAgent={(snippet, opts) => {
                    setRightOpen(true);
                    onSendToAgent && onSendToAgent(opts && opts.raw ? snippet : `Explain or fix this terminal output:\n\`\`\`\n${snippet}\n\`\`\``);
                  }}
                  Icon={Icon}
                />
              </div>
              {bottomTab === 'problems' && (
                <ProblemsPanel
                  problems={allProblems}
                  onSelectProblem={(p) => openFile(p.file, p.line, p.col)}
                  onFixProblem={fixProblemWithAgent}
                  onFixAll={fixAllProblemsWithAgent}
                  Icon={Icon}
                />
              )}
              {bottomTab === 'output' && (
                <div className="ide-output-panel">
                  <div className="ide-output-lsp">
                    LSP Bridges: {!lspInfo ? '…' : Object.entries(lspInfo).filter(([, v]) => v.available).map(([k, v]) => `${k}: ${v.running ? 'running' : 'ready'}`).join(' · ') || 'none installed (built-in Monaco active; palette → Language Server: Install for Current File)'}
                  </div>
                  <pre>{outputLogs.join('\n') || 'Workspace watcher and Monaco workers ready.'}</pre>
                </div>
              )}
              {bottomTab === 'debug' && (
                <DebugView {...debugPanel} />
              )}
            </div>
          </div>
        </div>

        {/* Zone 4: Right Akron Code Agent & Swarm Dock */}
        {(rightOpen || ideNarrow) && (
          <>
            <div className="ide-resizer-v" onMouseDown={startDrag('x', rightW, setRightW, 300, (() => { const c = rootRef.current && rootRef.current.querySelector('.ide-center-col'); const room = rightW + ((c && c.clientWidth) || 800) - 380; return () => Math.min(720, room); })(), true)} />
            <aside className="ide-agent-dock" style={{ width: rightW }}>
              <div className="ide-dock-head">
                <div className="ide-dock-title">
                  <Icon name="Agent" size={14} /> <span>Akron Code Agent</span>
                </div>
                <div className="ide-ctx-pills" title="Toggle editor context shared with Agent">
                  <button
                    type="button"
                    className={'ide-ctx-pill' + (ctxFlags.file && activeTab ? ' on' : '')}
                    onClick={() => setCtxFlags((f) => ({ ...f, file: !f.file }))}
                    disabled={!activeTab}
                  >
                    {activeTab ? `@${activeTab.name}` : '@file'}
                  </button>
                  <button
                    type="button"
                    className={'ide-ctx-pill' + (ctxFlags.selection && cursorCtx?.selection ? ' on' : '')}
                    onClick={() => setCtxFlags((f) => ({ ...f, selection: !f.selection }))}
                  >
                    {cursorCtx?.selection ? `L${cursorCtx.startLine}-${cursorCtx.endLine}` : 'Cursor'}
                  </button>
                  <button
                    type="button"
                    className={'ide-ctx-pill' + (ctxFlags.problems && allProblems.length ? ' on' : '')}
                    onClick={() => setCtxFlags((f) => ({ ...f, problems: !f.problems }))}
                  >
                    {allProblems.length} {allProblems.length === 1 ? 'problem' : 'problems'}
                  </button>
                </div>
                <button type="button" className="ide-icon-btn" title={`Collapse Agent Dock (${sc.toggleAgent})`} onClick={() => setRightOpen(false)}>
                  <Icon name="X" size={12} />
                </button>
              </div>
              <div className="ide-dock-body">
                {agentDock}
              </div>
            </aside>
          </>
        )}
      </div>


      <IdeStatusBar
        cwd={cwd}
        envState={envState}
        onOpenEnvironments={onOpenEnvironments}
        gitStatus={gitStatus}
        onRefreshGit={refreshGit}
        onNotify={(m) => setNotice && setNotice(m)}
        problems={allProblems}
        onOpenProblems={() => setBottomTab((b) => (b === 'problems' ? null : 'problems'))}
        activeTab={activeTab}
        cursorCtx={cursorCtx}
        onToggleEol={toggleActiveTabEol}
        ghostEnabled={ghostEnabled}
        onToggleGhost={() => setGhostEnabled((v) => !v)}
        modelLabel={(provider && provider.routingMode === 'auto') ? 'Auto' : ((provider && provider.model) || 'auto')}
        contextPct={contextPct}
        onOpenProviders={onOpenSettings}
        Icon={Icon}
      />

      <CloneDialog open={cloneOpen} onClose={() => setCloneOpen(false)} onCloned={async (dir) => { await switchWorkspace(dir); setNotice && setNotice('✅ Cloned into ' + dir); setTimeout(() => { refreshTree(); refreshGit(); }, 300); }} Icon={Icon} />
      {quickOpen && (
        <QuickOpenModal
          mode={quickOpen.mode}
          initialQuery={quickOpen.initialQuery || ''}
          treeNodes={treeNodes}
          loadFiles={treeLeft.partial ? readAllFiles : null}
          symbols={quickOpen.symbols}
          commands={ideCommands}
          onSelectFile={(p) => openFile(p)}
          onGoToLine={(ln, col) => activeTabPath && setPendingReveal({ path: activeTabPath, line: ln, col: col || 1, at: Date.now() })}
          onSelectSymbol={(s) => activeTabPath && setPendingReveal({ path: activeTabPath, line: s.line, col: s.col || 1, at: Date.now() })}
          onClose={() => setQuickOpen(null)}
        />
      )}
    </div>
  );
}
