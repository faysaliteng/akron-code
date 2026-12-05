import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { findFileLinks, resolveTerminalPath } from './terminalFileLinks.js';
import { SerializeAddon } from '@xterm/addon-serialize';
import '@xterm/xterm/css/xterm.css';
import { shortcutLabels } from './shortcuts';
import { showPtys, hidePtys } from '../components/statusbar/ptyShown.js';
import { normalizeTypography, resolveMonoFontStack } from '../typography.js';
import { useTerminalPalette } from '../orcaPlugins.js';
import {
  OSC_FINAL_TERM,
  OSC_VSCODE,
  parseShellIntegrationOsc,
  eventNeedsAnchor,
  createCommandTracker,
  buildFixErrorPrompt,
  badgeLabel,
  badgeShortLabel,
  placeBadge,
  isFailure,
  capOutput,
  stripAnsi,
  MAX_OUTPUT_BYTES,
} from './shellIntegration.js';

const MAX_TRACKED_COMMANDS = 100;

// Reads buffer text between two absolute positions (wrapped rows are joined without a newline).
function readBufferRange(term, startLine, startX, endLine, endX) {
  const buf = term && term.buffer && term.buffer.active;
  if (!buf || startLine < 0 || endLine < startLine) return '';
  let out = '';
  for (let y = startLine; y <= endLine; y++) {
    const ln = buf.getLine(y);
    if (!ln) continue;
    const from = y === startLine ? Math.max(0, startX || 0) : 0;
    const to = y === endLine && endX != null ? endX : undefined;
    out += ln.translateToString(true, from, to);
    if (y < endLine) {
      const next = buf.getLine(y + 1);
      if (!(next && next.isWrapped)) out += '\n';
    }
  }
  return out;
}

function anchorLine(a) {
  return a && a.marker && !a.marker.isDisposed ? a.marker.line : -1;
}

// Fills in output / command line for a finished command from the xterm buffer.
function collectCommandText(term, rec) {
  const out = rec.anchors.output;
  const end = rec.anchors.end;
  const cmd = rec.anchors.command;
  const outLine = anchorLine(out);
  const endLine = anchorLine(end);
  let output = '';
  if (outLine >= 0 && endLine >= outLine) {
    const lastLine = end.x > 0 ? endLine : endLine - 1;
    const lastX = end.x > 0 ? end.x : undefined;
    if (lastLine >= outLine) output = readBufferRange(term, outLine, out.x, lastLine, lastX);
  }
  let commandLine = rec.commandLine;
  const cmdLine = anchorLine(cmd);
  if (!commandLine && cmdLine >= 0) {
    const stop = outLine > cmdLine ? outLine - 1 : cmdLine;
    commandLine = readBufferRange(term, cmdLine, cmd.x, stop).replace(/\s+$/, '');
  }
  return { output: capOutput(stripAnsi(output), MAX_OUTPUT_BYTES).text, commandLine };
}

function XtermInstance({
  ptyId,
  shell = '',
  cwd = '',
  visible = true,
  order = 0,
  theme,
  typography = null,
  initialBuffer = '',
  onSelectionChange,
  registerReader,
  registerSearch,
  onSerialize,
  onOpenSearch,
  onCommandFinished,
  onFixError,
  onOpenFile,
}) {
  const hostRef = useRef(null);
  const fitBoxRef = useRef(null);
  const palette = useTerminalPalette(); // Item 53: an Orca plugin terminal theme, or null for Akron's own
  const openFileRef = useRef(onOpenFile);
  openFileRef.current = onOpenFile;
  const termRef = useRef(null);
  const fitRef = useRef(null);
  const searchRef = useRef(null);
  const serializeRef = useRef(null);
  const onSerializeRef = useRef(onSerialize);
  onSerializeRef.current = onSerialize; // only the active tab persists its buffer
  const cmdCbRef = useRef({ onCommandFinished, onFixError });
  cmdCbRef.current = { onCommandFinished, onFixError };

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !ptyId) return;
    const isLight = theme === 'light';
    const typo = normalizeTypography(typography);
    const term = new Terminal({
      cursorBlink: true,
      fontSize: Math.max(10.5, (typo.monoSize || 13) - 0.5),
      lineHeight: 1.35,
      fontFamily: resolveMonoFontStack(typo),
      theme: palette || (isLight
        ? { background: '#fafafa', foreground: '#18181b', cursor: '#059669', selectionBackground: '#05966933' }
        : { background: '#0e0e11', foreground: '#e4e4ea', cursor: '#10b981', selectionBackground: '#10b98133' }),
      scrollback: 5000,
      allowProposedApi: true, // registerDecoration (command status badges)
    });
    const fit = new FitAddon();
    const searchAddon = new SearchAddon();
    const serializeAddon = new SerializeAddon();
    const webLinks = new WebLinksAddon((_event, uri) => {
      if (uri && window.autobot?.openExternal) {
        window.autobot.openExternal(uri);
      } else if (uri) {
        window.open(uri, '_blank', 'noopener');
      }
    });

    term.loadAddon(fit);
    term.loadAddon(searchAddon);
    term.loadAddon(serializeAddon);
    term.loadAddon(webLinks);
    // The terminal opens in an inner box exactly the size of the visible area. The fit addon
    // measures its parent: with the padded host (border-box) it counted the padding and gave
    // one column too many, so the last column was hidden (owner's screens, 4 Dec 04:05).
    term.open(fitBoxRef.current || el);

    // file.ts:12:5, stack frames and tracebacks open in the editor at that line.
    let fileLinks = null;
    try {
      fileLinks = term.registerLinkProvider({
        provideLinks(y, callback) {
          const ln = term.buffer.active.getLine(y - 1);
          const text = ln ? ln.translateToString(true) : '';
          const found = text ? findFileLinks(text) : [];
          callback(found.length ? found.map((l) => ({
            range: { start: { x: l.start + 1, y }, end: { x: l.end, y } },
            text: l.text,
            decorations: { underline: true, pointerCursor: true },
            activate: () => { if (openFileRef.current) openFileRef.current(resolveTerminalPath(l.path, cwd), l.line || 1, l.col || 1); },
          })) : undefined);
        },
      });
    } catch (_) {}

    if (initialBuffer) {
      try { term.write(initialBuffer + '\r\n\x1b[90m--- restored session ---\x1b[0m\r\n'); } catch (_) {}
    }

    // ---- Shell integration: OSC 133 (A/B/C/D) + OSC 633 (E cmdline, P Cwd) -> per-command badges ----
    const tracker = createCommandTracker({ cwd });
    const tracked = []; // [{ rec, decoration, marker }]
    const makeAnchor = () => {
      try {
        const m = term.registerMarker(0);
        return m ? { marker: m, x: term.buffer.active.cursorX } : null;
      } catch (_) {
        return null;
      }
    };
    const renderBadge = (rec) => {
      const buf = term.buffer.active;
      const cmdLine = anchorLine(rec.anchors.command);
      const outLine = anchorLine(rec.anchors.output);
      const first = cmdLine >= 0 ? cmdLine : (outLine > 0 ? outLine - 1 : anchorLine(rec.anchors.prompt));
      if (first < 0) return null;
      const failed = isFailure(rec);
      const full = badgeLabel(rec) + (failed ? '  Fix ▸' : '');
      // The badge sits at the right end of a row; a long command fills its rows and the badge was
      // drawn over it (owner's check, 4 Dec). placeBadge picks a row with room, or the short mark.
      const lastCmd = cmdLine >= 0 && outLine > cmdLine ? outLine - 1 : first;
      const endLine = anchorLine(rec.anchors.end);
      const room = (row) => {
        try { const l = buf.getLine(row); return l ? term.cols - l.translateToString(true).length : 0; } catch (_) { return 0; }
      };
      const cmdRows = [];
      for (let r = first; r <= lastCmd; r++) cmdRows.push({ row: r, room: room(r) });
      const out = outLine > lastCmd && endLine > outLine ? { row: outLine, room: room(outLine) } : null;
      const spot = placeBadge(cmdRows, out, full, badgeShortLabel(rec, failed));
      if (!spot) return null;
      const target = spot.row;
      const label = spot.label;
      const tight = spot.tight;
      let marker = null;
      try { marker = term.registerMarker(target - (buf.baseY + buf.cursorY)); } catch (_) {}
      if (!marker) return null;
      let deco = null;
      try {
        deco = term.registerDecoration({ marker, anchor: 'right', x: 0, width: Math.min(term.cols, label.length + 1), layer: 'top' });
      } catch (_) {}
      if (!deco) { try { marker.dispose(); } catch (_) {} return null; }
      deco.onRender((el) => {
        if (el.dataset.akronBadge) return;
        el.dataset.akronBadge = '1';
        el.classList.add('ide-term-cmd-badge', failed ? 'fail' : (rec.exitCode === 0 ? 'ok' : 'unknown'));
        if (tight) el.classList.add('tight');
        el.textContent = label;
        el.title = `${rec.commandLine || 'command'}\nexit ${rec.exitCode == null ? '?' : rec.exitCode}` + (failed ? ' — click to fix with the agent' : '');
        if (failed) {
          el.setAttribute('role', 'button');
          el.addEventListener('mousedown', (ev) => { ev.stopPropagation(); ev.preventDefault(); });
          el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const cb = cmdCbRef.current.onFixError;
            if (cb) cb(rec);
          });
        }
      });
      return { decoration: deco, marker };
    };
    const onShellOsc = (ident) => (data) => {
      const evt = parseShellIntegrationOsc(ident, data);
      if (!evt) return ident === OSC_VSCODE; // swallow unknown 633 sub-commands
      const anchor = eventNeedsAnchor(evt) ? makeAnchor() : null;
      const rec = tracker.handle(evt, anchor);
      if (rec) {
        try {
          const text = collectCommandText(term, rec);
          rec.output = text.output;
          rec.commandLine = text.commandLine || rec.commandLine;
          rec.shell = shell;
          const shown = renderBadge(rec);
          tracked.push({ rec, ...(shown || {}) });
          while (tracked.length > MAX_TRACKED_COMMANDS) {
            const old = tracked.shift();
            try { old.decoration && old.decoration.dispose(); } catch (_) {}
            try { old.marker && old.marker.dispose(); } catch (_) {}
          }
          const cb = cmdCbRef.current.onCommandFinished;
          if (cb) cb(ptyId, rec);
        } catch (_) {}
        // Command anchors are only needed until the record is built.
        for (const a of Object.values(rec.anchors)) { try { a && a.marker && a.marker.dispose(); } catch (_) {} }
      }
      return true;
    };
    const osc133 = term.parser.registerOscHandler(OSC_FINAL_TERM, onShellOsc(OSC_FINAL_TERM));
    const osc633 = term.parser.registerOscHandler(OSC_VSCODE, onShellOsc(OSC_VSCODE));

    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = searchAddon;
    serializeRef.current = serializeAddon;

    term.attachCustomKeyEventHandler((e) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === 'f' || e.key === 'F')) {
        if (e.type === 'keydown') onOpenSearch && onOpenSearch();
        return false;
      }
      return true;
    });

    // While the panel is being resized, only the settled size goes to the shell: a full-screen
    // program (an agent CLI) then redraws once, after the screen has its final width, instead
    // of drawing for a width the screen has already left (broken lines, 4 Dec).
    let sizeTimer = null;
    let sizeSent = false;
    const sendSize = () => {
      sizeTimer = null;
      try {
        if (term.cols && term.rows && window.autobot && window.autobot.idePtyResize) {
          window.autobot.idePtyResize({ id: ptyId, cols: term.cols, rows: term.rows });
          sizeSent = true;
        }
      } catch (_) {}
    };
    const doFit = () => {
      try {
        if (!el.clientWidth || !el.clientHeight) return; // hidden (display:none) tab
        fit.fit();
        if (sizeTimer) clearTimeout(sizeTimer);
        sizeTimer = setTimeout(sendSize, sizeSent ? 90 : 0);
      } catch (_) {}
    };
    requestAnimationFrame(doFit);

    const onDataDisp = term.onData((data) => {
      window.autobot && window.autobot.idePtyWrite && window.autobot.idePtyWrite({ id: ptyId, data });
    });
    const onSelDisp = term.onSelectionChange(() => {
      onSelectionChange && onSelectionChange(term.getSelection() || '');
    });

    // <=16ms batched PTY stream writer so heavy builds keep UI responsive
    let pendingBuf = '';
    let flushTimer = null;
    let serTimer = null;
    const scheduleSerialize = () => {
      if (!onSerializeRef.current) return;
      if (serTimer) clearTimeout(serTimer);
      serTimer = setTimeout(() => {
        serTimer = null;
        try { onSerializeRef.current && onSerializeRef.current(serializeAddon.serialize({ scrollback: 250 })); } catch (_) {}
      }, 900);
    };
    const flushWrites = () => {
      flushTimer = null;
      if (!pendingBuf) return;
      const chunk = pendingBuf;
      pendingBuf = '';
      try { term.write(chunk); } catch (_) {}
      scheduleSerialize();
    };

    const offPtyData = window.autobot && window.autobot.onIdePtyData
      ? window.autobot.onIdePtyData((evt) => {
          if (evt && evt.id === ptyId && evt.data) {
            pendingBuf += evt.data;
            if (!flushTimer) flushTimer = setTimeout(flushWrites, 14);
          }
        })
      : () => {};

    const ro = new ResizeObserver(() => doFit());
    ro.observe(el);

    if (registerReader) {
      registerReader(ptyId, (opts = {}) => {
        if (!opts.ignoreSelection) {
          const sel = term.getSelection();
          if (sel && sel.trim()) return sel.trim();
        }
        const buf = term.buffer && term.buffer.active;
        if (!buf) return '';
        const lines = [];
        const start = Math.max(0, buf.length - (opts.lines || 40));
        for (let i = start; i < buf.length; i++) {
          const ln = buf.getLine(i);
          if (ln) lines.push(ln.translateToString(true));
        }
        return lines.join('\n').trim();
      });
    }
    if (registerSearch) {
      registerSearch(ptyId, searchAddon);
    }

    return () => {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      if (serTimer) { clearTimeout(serTimer); serTimer = null; }
      if (sizeTimer) { clearTimeout(sizeTimer); sizeTimer = null; }
      try { if (onSerializeRef.current && serializeRef.current) onSerializeRef.current(serializeRef.current.serialize({ scrollback: 250 })); } catch (_) {}
      try { ro.disconnect(); } catch (_) {}
      try { offPtyData(); } catch (_) {}
      try { onDataDisp.dispose(); } catch (_) {}
      try { onSelDisp.dispose(); } catch (_) {}
      try { osc133.dispose(); } catch (_) {}
      try { fileLinks && fileLinks.dispose(); } catch (_) {}
      try { osc633.dispose(); } catch (_) {}
      try { term.dispose(); } catch (_) {}
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
      serializeRef.current = null;
    };
  }, [ptyId]);

  // Inactive tabs stay mounted (display:none) so their output is kept; refit when shown.
  useEffect(() => {
    if (!visible) return undefined;
    const raf = requestAnimationFrame(() => {
      const term = termRef.current;
      const el = hostRef.current;
      if (!term || !fitRef.current || !el || !el.clientWidth || !el.clientHeight) return;
      try {
        fitRef.current.fit();
        if (term.cols && term.rows && window.autobot && window.autobot.idePtyResize) {
          window.autobot.idePtyResize({ id: ptyId, cols: term.cols, rows: term.rows });
        }
      } catch (_) {}
    });
    return () => cancelAnimationFrame(raf);
  }, [visible, ptyId]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const isLight = theme === 'light';
    term.options.theme = palette || (isLight
      ? { background: '#fafafa', foreground: '#18181b', cursor: '#059669', selectionBackground: '#05966933' }
      : { background: '#0e0e11', foreground: '#e4e4ea', cursor: '#10b981', selectionBackground: '#10b98133' });
  }, [theme, palette]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const typo = normalizeTypography(typography);
    term.options.fontFamily = resolveMonoFontStack(typo);
    term.options.fontSize = Math.max(10.5, (typo.monoSize || 13) - 0.5);
    try { if (fitRef.current) fitRef.current.fit(); } catch (_) {}
  }, [typography]);

  return <div ref={hostRef} className="ide-xterm-host" role="region" aria-label={`Terminal ${shell ? shell.split(/[\\/]/).pop() : ''}`.trim()} style={{ display: visible ? undefined : 'none', order, '--ide-term-bg': (palette && palette.background) || (theme === 'light' ? '#fafafa' : '#0e0e11') }}><div ref={fitBoxRef} className="ide-xterm-fit" /></div>;
}

export function TerminalPanel({ cwd, theme, typography = null, initialBuffer = '', onSerializeChange, onSendToAgent, snapshotRef, onOpenFile, Icon, initialCommand = '', firstTabTitle = '', onStartTab }) {
  const [tabs, setTabs] = useState([]); // [{ id, shell, title }]
  const [activeId, setActiveId] = useState(null);
  const [splitId, setSplitId] = useState(null);
  const [selection, setSelection] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [lastCommand, setLastCommand] = useState({}); // ptyId -> last finished command record
  const readersRef = useRef({});
  const recentCommandsRef = useRef([]); // [{ tab, rec }] newest last, for the agent's IdeState view
  const searchersRef = useRef({});
  const initStartedRef = useRef(false);
  const prevCwdRef = useRef(cwd);
  const unmountedRef = useRef(false);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  // Item 69: tell the status bar which sessions this panel shows (the rest of this window's are stray).
  const shownToken = useRef(null);
  if (!shownToken.current) shownToken.current = 'term-' + Math.random().toString(36).slice(2);
  useEffect(() => { showPtys(shownToken.current, tabs.map((t) => t.id)); }, [tabs]);
  useEffect(() => () => hidePtys(shownToken.current), []);
  const searchInRef = useRef(null);
  const sc = shortcutLabels();

  const registerReader = useCallback((id, fn) => {
    readersRef.current[id] = fn;
  }, []);

  const registerSearch = useCallback((id, addon) => {
    searchersRef.current[id] = addon;
  }, []);

  const [profilesOpen, setProfilesOpen] = useState(false);
  const [renamingId, setRenamingId] = useState(null);
  const [shells, setShells] = useState([]);
  useEffect(() => {
    if (!profilesOpen) return undefined;
    const close = (e) => { if (!(e.target.closest && e.target.closest('.ide-term-profiles'))) setProfilesOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setProfilesOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [profilesOpen]);
  const createTab = useCallback(async (asSplit = false, shell = '') => {
    if (!window.autobot || !window.autobot.idePtyCreate) return null;
    const res = await window.autobot.idePtyCreate({ cwd, ...(shell ? { shell } : {}) });
    // Unmounted or switched workspace while the PTY was starting: nobody owns it, so end it now.
    if (res && res.ok && res.id && (unmountedRef.current || prevCwdRef.current !== cwd)) {
      try { window.autobot.idePtyKill({ id: res.id }); } catch (_) {}
      return null;
    }
    if (res && res.ok && res.id) {
      setTabs((prev) => [...prev, { id: res.id, shell: res.shell || 'shell', title: (!prev.length && firstTabTitle) ? firstTabTitle : `${res.shell || 'shell'} #${prev.length + 1}` }]);
      if (asSplit) setSplitId(res.id);
      else setActiveId(res.id);
      return res.id;
    }
    return null;
  }, [cwd, firstTabTitle]);

  // Item 63 (Terminal surface): the first tab starts the agent's own CLI. Typed into the
  // shell (not exec'd) so the user lands back at a prompt when the agent exits.
  const startCmdRef = useRef(initialCommand);
  startCmdRef.current = initialCommand;
  // The owner of the start command (the agent terminal) follows that tab's output for its status.
  const onStartTabRef = useRef(onStartTab);
  onStartTabRef.current = onStartTab;
  const runStart = useCallback((id) => {
    const cmd = startCmdRef.current;
    if (!id || !cmd || !window.autobot || !window.autobot.idePtyWrite) return;
    try { if (onStartTabRef.current) onStartTabRef.current(id); } catch (_) {}
    setTimeout(() => { try { window.autobot.idePtyWrite({ id, data: cmd + '\r' }); } catch (_) {} }, 450);
  }, []);

  const killTab = useCallback(async (id, e) => {
    if (e) e.stopPropagation();
    try { await window.autobot.idePtyKill({ id }); } catch (_) {}
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      setActiveId((cur) => (cur === id ? (next[0] ? next[0].id : null) : cur));
      setSplitId((cur) => (cur === id ? null : cur));
      return next;
    });
  }, []);

  useEffect(() => {
    if (initStartedRef.current || tabs.length > 0) return;
    initStartedRef.current = true;
    createTab(false).then(runStart);
  }, [createTab, tabs.length, runStart]);

  // Reset and kill obsolete PTYs when workspace cwd changes
  useEffect(() => {
    if (prevCwdRef.current === cwd) return;
    prevCwdRef.current = cwd;
    const oldTabs = tabsRef.current || [];
    for (const t of oldTabs) {
      try { window.autobot?.idePtyKill?.({ id: t.id }); } catch (_) {}
    }
    setTabs([]);
    setActiveId(null);
    setSplitId(null);
    initStartedRef.current = true;
    createTab(false).then(runStart);
  }, [cwd, createTab, runStart]);

  // A clone (or any tool) replaced this folder on disk: shells still sit in the deleted
  // directory ("Unable to read current working directory"), so start fresh ones.
  useEffect(() => {
    const onReplaced = (e) => {
      if (!e || !e.detail || e.detail.dir !== cwd) return;
      for (const t of (tabsRef.current || [])) {
        try { window.autobot?.idePtyKill?.({ id: t.id }); } catch (_) {}
      }
      setTabs([]); setActiveId(null); setSplitId(null);
      initStartedRef.current = true;
      createTab(false);
    };
    window.addEventListener('akron:workspace-replaced', onReplaced);
    return () => window.removeEventListener('akron:workspace-replaced', onReplaced);
  }, [cwd, createTab]);

  // Clean up all remaining PTYs on unmount
  useEffect(() => {
    unmountedRef.current = false; // StrictMode re-mount
    return () => {
      unmountedRef.current = true;
      for (const t of (tabsRef.current || [])) {
        try { window.autobot?.idePtyKill?.({ id: t.id }); } catch (_) {}
      }
    };
  }, []);

  useEffect(() => {
    if (!window.autobot || !window.autobot.onIdePtyExit) return undefined;
    return window.autobot.onIdePtyExit((evt) => {
      if (!evt || !evt.id) return;
      setTabs((prev) => {
        const next = prev.filter((t) => t.id !== evt.id);
        setActiveId((cur) => (cur === evt.id ? (next[0] ? next[0].id : null) : cur));
        setSplitId((cur) => (cur === evt.id ? null : cur));
        return next;
      });
    });
  }, []);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    setTimeout(() => searchInRef.current && searchInRef.current.focus(), 20);
  }, []);

  const findInTerm = (dir) => {
    const addon = searchersRef.current[activeId];
    if (!addon || !searchQuery) return;
    if (dir === 'prev') addon.findPrevious(searchQuery);
    else addon.findNext(searchQuery);
  };

  const onCommandFinished = useCallback((id, rec) => {
    recentCommandsRef.current = [...recentCommandsRef.current, { tab: id, rec }].slice(-20);
    setLastCommand((prev) => ({ ...prev, [id]: rec }));
  }, []);

  // "Fix Error with Agent": command, cwd, exit code and the command's own output (capped ~8KB).
  const fixErrorWithAgent = useCallback((rec) => {
    if (!rec || !onSendToAgent) return;
    onSendToAgent(buildFixErrorPrompt({ ...rec, cwd: rec.cwd || cwd }), { raw: true, kind: 'terminal-error' });
  }, [onSendToAgent, cwd]);

  const activeFailure = activeId && isFailure(lastCommand[activeId]) ? lastCommand[activeId] : null;

  // The agent's view of the terminal (IdeState tool): every tab's recent output and the
  // last finished commands with their exit codes. Read on demand by IdeWorkbench.
  if (snapshotRef) {
    snapshotRef.current = () => ({
      tabs: tabs.map((t) => {
        const reader = readersRef.current[t.id];
        let text = '';
        try { text = reader ? reader({ ignoreSelection: true, lines: 200 }) : ''; } catch (_) {}
        return { id: t.id, title: t.title, shell: t.shell, active: t.id === activeId, lines: text ? text.split('\n') : [] };
      }),
      commands: recentCommandsRef.current.map(({ tab, rec }) => ({
        tab, command: rec.commandLine || '', exitCode: typeof rec.exitCode === 'number' ? rec.exitCode : null, cwd: rec.cwd || '',
        durationMs: typeof rec.durationMs === 'number' ? rec.durationMs : null, finishedAt: rec.finishedAt || null, output: rec.output || '',
      })),
    });
  }

  const sendSnippetToAgent = () => {
    const reader = readersRef.current[activeId];
    const txt = (selection && selection.trim()) || (reader ? reader() : '');
    if (txt && onSendToAgent) onSendToAgent(txt);
  };

  return (
    <div className="ide-term-root">
      <div className="ide-term-toolbar">
        <div className="ide-term-tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={'ide-term-tab' + (t.id === activeId ? ' on' : '')}
              onClick={() => setActiveId(t.id)}
              onDoubleClick={() => setRenamingId(t.id)}
              title="Double-click to rename"
            >
              {renamingId === t.id ? (
                <input
                  className="ide-term-rename"
                  autoFocus
                  defaultValue={t.title}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') { e.currentTarget.value = t.title; e.currentTarget.blur(); }
                  }}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim().slice(0, 40);
                    if (v) setTabs((prev) => prev.map((x) => (x.id === t.id ? { ...x, title: v } : x)));
                    setRenamingId(null);
                  }}
                />
              ) : <span>{t.title}</span>}
              <span className="ide-term-x" onClick={(e) => killTab(t.id, e)}>×</span>
            </button>
          ))}
          <button type="button" className="ide-icon-btn" title="New Terminal" onClick={() => createTab(false)}>
            <Icon name="Add" size={12} />
          </button>
          {/* Terminal profiles: every shell installed on this computer (zsh, bash, fish, PowerShell, cmd, Git Bash, WSL). */}
          <span className="ide-term-profiles">
            <button type="button" className="ide-icon-btn" title="New terminal with…" aria-haspopup="menu" aria-expanded={profilesOpen}
              onClick={async (e) => {
                if (profilesOpen) { setProfilesOpen(false); return; }
                // The tab strip scrolls (overflow: auto) and the panel sits at the bottom of the
                // window, so the menu is a fixed popover that opens upward from this button.
                const r = e.currentTarget.getBoundingClientRect();
                const pos = { left: Math.max(8, Math.min(r.left, window.innerWidth - 210)), bottom: window.innerHeight - r.top + 6 };
                if (window.autobot && window.autobot.idePtyShells) { const res = await window.autobot.idePtyShells(); setShells((res && res.shells) || []); }
                setProfilesOpen(pos);
              }}>
              <Icon name="CaretDown" size={11} />
            </button>
            {profilesOpen && (
              <div className="ide-term-profile-menu" role="menu" style={{ left: profilesOpen.left, bottom: profilesOpen.bottom }} onMouseLeave={() => setProfilesOpen(false)}>
                {shells.map((sh) => (
                  <button key={sh.path} type="button" role="menuitem" title={sh.path} onClick={() => { setProfilesOpen(false); createTab(false, sh.path); }}>{sh.label}</button>
                ))}
                {!shells.length && <div className="ide-term-profile-empty">No other shells found</div>}
                <div className="ide-term-profile-sep" />
                <button type="button" role="menuitem" onClick={() => { setProfilesOpen(false); createTab(true); }}>Split terminal</button>
              </div>
            )}
          </span>
        </div>

        {searchOpen && (
          <div className="ide-term-find">
            <input
              ref={searchInRef}
              value={searchQuery}
              onChange={(e) => {
                const q = e.target.value;
                setSearchQuery(q);
                const addon = searchersRef.current[activeId];
                if (addon && q) addon.findNext(q);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.preventDefault(); setSearchOpen(false); }
                if (e.key === 'Enter') { e.preventDefault(); findInTerm(e.shiftKey ? 'prev' : 'next'); }
              }}
              placeholder="Find in terminal…"
            />
            <button type="button" className="ide-icon-btn" title="Previous Match" onClick={() => findInTerm('prev')}>↑</button>
            <button type="button" className="ide-icon-btn" title="Next Match" onClick={() => findInTerm('next')}>↓</button>
            <button type="button" className="ide-icon-btn" title="Close Find" onClick={() => setSearchOpen(false)}>×</button>
          </div>
        )}

        <div className="ide-term-actions">
          {activeFailure && (
            <button
              type="button"
              className="ide-mini-action ide-term-fix-error"
              title={`Send "${(activeFailure.commandLine || 'command').slice(0, 80)}" (exit ${activeFailure.exitCode}), its output and cwd to the agent`}
              onClick={() => fixErrorWithAgent(activeFailure)}
            >
              <Icon name="Sparkles" size={11} /> Fix Error with Agent
            </button>
          )}
          <button
            type="button"
            className={'ide-icon-btn' + (searchOpen ? ' active' : '')}
            title={`Find in Terminal (${sc.find})`}
            onClick={() => (searchOpen ? setSearchOpen(false) : openSearch())}
          >
            <Icon name="Search" size={12} />
          </button>
          <button
            type="button"
            className="ide-mini-action"
            title="Send terminal selection or recent output to Akron Code Agent"
            onClick={sendSnippetToAgent}
          >
            <Icon name="Sparkles" size={11} /> Send to Agent
          </button>
          <button
            type="button"
            className={'ide-icon-btn' + (splitId ? ' active' : '')}
            title={splitId ? 'Close split terminal' : 'Split Terminal'}
            onClick={() => (splitId ? killTab(splitId) : createTab(true))}
          >
            <Icon name="ArrowSplitRight" size={13} />
          </button>
        </div>
      </div>

      <div className={'ide-term-panes' + (splitId ? ' split' : '')}>
        {/* Every terminal stays mounted so switching tabs never loses its scrollback. */}
        {tabs.map((t, idx) => {
          const isActive = t.id === activeId;
          const isSplit = Boolean(splitId) && t.id === splitId && splitId !== activeId;
          return (
            <XtermInstance
              key={t.id}
              ptyId={t.id}
              shell={t.shell}
              cwd={cwd}
              visible={isActive || isSplit}
              order={isSplit ? 1 : 0}
              theme={theme}
              typography={typography}
              initialBuffer={idx === 0 ? initialBuffer : ''}
              onSelectionChange={setSelection}
              registerReader={registerReader}
              registerSearch={registerSearch}
              onSerialize={isActive ? onSerializeChange : undefined}
              onOpenSearch={openSearch}
              onCommandFinished={onCommandFinished}
              onFixError={fixErrorWithAgent}
              onOpenFile={onOpenFile}
            />
          );
        })}
        {!activeId && (
          <div className="ide-empty-note">Click + to launch a terminal.</div>
        )}
      </div>
    </div>
  );
}
