import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { findFileLinks, resolveTerminalPath } from './terminalFileLinks.js';
import { SerializeAddon } from '@xterm/addon-serialize';
import '@xterm/xterm/css/xterm.css';
import { shortcutLabels } from './shortcuts';
import { matchesShortcut, shortcutLabel } from './keybindings.js';
import { afterPaint } from './refreshGate.js';
import { TerminalCmdK } from './TerminalCmdK.jsx';
import { showPtys, hidePtys } from '../components/statusbar/ptyShown.js';
import { normalizeTypography, resolveMonoFontStack } from '../typography.js';
import { xtermOptions } from '../editorPrefs.js';
import { tf } from '../i18n-dom.js';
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
  siNonce = '',
  shell = '',
  cwd = '',
  visible = true,
  order = 0,
  theme,
  typography = null,
  initialBuffer = '',
  replayLive = false,
  onSelectionChange,
  onTyped,
  registerReader,
  registerSearch,
  registerInserter,
  onSerialize,
  onOpenSearch,
  onOpenCmdK,
  onCommandFinished,
  onFixError,
  onOpenFile,
  terminalPrefs = null,
}) {
  const hostRef = useRef(null);
  const fitBoxRef = useRef(null);
  const palette = useTerminalPalette(); // Item 53: an Orca plugin terminal theme, or null for Akron's own
  const openFileRef = useRef(onOpenFile);
  openFileRef.current = onOpenFile;
  const onTypedRef = useRef(onTyped);
  onTypedRef.current = onTyped; // what the person types, for the panel beside the chat
  const termRef = useRef(null);
  const fitRef = useRef(null);
  const doFitRef = useRef(null); // fits the screen to its box and tells the shell the new size
  const searchRef = useRef(null);
  const serializeRef = useRef(null);
  const onSerializeRef = useRef(onSerialize);
  onSerializeRef.current = onSerialize; // only the active tab persists its buffer
  const cmdCbRef = useRef({ onCommandFinished, onFixError, onOpenCmdK, onOpenSearch });
  cmdCbRef.current = { onCommandFinished, onFixError, onOpenCmdK, onOpenSearch };

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !ptyId) return;
    const isLight = theme === 'light';
    const typo = normalizeTypography(typography);
    const xo = xtermOptions(resolveMonoFontStack(typo), typo.monoSize, terminalPrefs); // terminal font and cursor (VS Code import)
    const term = new Terminal({
      cursorBlink: xo.cursorBlink,
      cursorStyle: xo.cursorStyle,
      fontSize: xo.fontSize,
      lineHeight: 1.35,
      fontFamily: xo.fontFamily,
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
            activate: () => { if (openFileRef.current) openFileRef.current(resolveTerminalPath(l.path, cwd, (window.autobot && window.autobot.homeDir) || ''), l.line || 1, l.col || 1); },
          })) : undefined);
        },
      });
    } catch (_) {}

    if (initialBuffer && replayLive) {
      // A reattached persistent shell: its own last output, as it was (the shell is still at that prompt).
      try { term.write(initialBuffer); } catch (_) {}
    } else if (initialBuffer) {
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
      const evt = parseShellIntegrationOsc(ident, data, siNonce);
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

    // Find and Cmd-K (plain English → a command) take their chords from Settings › Shortcuts.
    term.attachCustomKeyEventHandler((e) => {
      if (matchesShortcut(e, 'terminalFind')) {
        if (e.type === 'keydown') { const f = cmdCbRef.current.onOpenSearch; if (f) f(); }
        return false;
      }
      if (matchesShortcut(e, 'terminalCmdK')) {
        if (e.type === 'keydown') { const f = cmdCbRef.current.onOpenCmdK; if (f) f(ptyId); }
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
    doFitRef.current = doFit;
    requestAnimationFrame(doFit);

    const onDataDisp = term.onData((data) => {
      if (onTypedRef.current) onTypedRef.current(ptyId, data);
      window.autobot && window.autobot.idePtyWrite && window.autobot.idePtyWrite({ id: ptyId, data });
    });
    const onSelDisp = term.onSelectionChange(() => {
      onSelectionChange && onSelectionChange(term.getSelection() || '');
    });

    // <=16ms batched PTY stream writer so heavy builds keep UI responsive
    let pendingBuf = '';
    let drawn = 0; // characters xterm has dealt with; reported in parts, so that a program in full flow waits for the screen
    const onDrawn = (n) => {
      drawn += n;
      if (drawn < 64 * 1024 || !window.autobot || !window.autobot.idePtyAck) return;
      window.autobot.idePtyAck({ id: ptyId, n: drawn }).catch(() => {});
      drawn = 0;
    };
    let flushTimer = null;
    let serTimer = null;
    const scheduleSerialize = () => {
      if (!onSerializeRef.current) return;
      if (serTimer) clearTimeout(serTimer);
      serTimer = setTimeout(() => {
        serTimer = null;
        try { onSerializeRef.current && onSerializeRef.current(serializeAddon.serialize({ scrollback: 250 }), cwd); } catch (_) {}
      }, 900);
    };
    const flushWrites = () => {
      flushTimer = null;
      if (!pendingBuf) return;
      const chunk = pendingBuf;
      pendingBuf = '';
      try { term.write(chunk, () => onDrawn(chunk.length)); } catch (_) {}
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
    // Terminal Cmd-K: the reviewed command is typed in as a paste (bracketed when the shell asks
    // for it), so it waits at the prompt and never runs by itself.
    if (registerInserter) {
      registerInserter(ptyId, (text) => {
        try { term.paste(String(text || '')); } catch (_) {}
        try { term.focus(); } catch (_) {}
      });
    }

    return () => {
      // Drop this terminal's entries so closed tabs do not keep their xterm and addon alive (null = unregister).
      try { if (registerReader) registerReader(ptyId, null); } catch (_) {}
      try { if (registerSearch) registerSearch(ptyId, null); } catch (_) {}
      try { if (registerInserter) registerInserter(ptyId, null); } catch (_) {}
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      if (serTimer) { clearTimeout(serTimer); serTimer = null; }
      if (sizeTimer) { clearTimeout(sizeTimer); sizeTimer = null; }
      try { if (onSerializeRef.current && serializeRef.current) onSerializeRef.current(serializeRef.current.serialize({ scrollback: 250 }), cwd); } catch (_) {}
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
      doFitRef.current = null;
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
    const xo = xtermOptions(resolveMonoFontStack(typo), typo.monoSize, terminalPrefs);
    term.options.fontFamily = xo.fontFamily;
    term.options.fontSize = xo.fontSize;
    term.options.cursorStyle = xo.cursorStyle;
    term.options.cursorBlink = xo.cursorBlink;
    // Another font size is another number of columns: the shell is told too, or its lines wrap at the old width (hunt 61).
    if (doFitRef.current) doFitRef.current();
  }, [typography, terminalPrefs]);

  return <div ref={hostRef} className="ide-xterm-host" role="region" aria-label={shell ? tf('Terminal {name}', { name: shell.split(/[\\/]/).pop() }) : 'Terminal'} style={{ display: visible ? undefined : 'none', order, '--ide-term-bg': (palette && palette.background) || (theme === 'light' ? '#fafafa' : '#0e0e11') }}><div ref={fitBoxRef} className="ide-xterm-fit" /></div>;
}

// Tab colours (a coloured stripe on the tab), and each tab's name and colour kept per workspace by
// position, so a workspace's terminals look the same after a restart. A persistent shell (pty-host)
// also keeps them with the shell itself.
export const TERM_TAB_COLORS = ['#ef4444', '#f59e0b', '#eab308', '#10b981', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'];
const tabStyleKey = (scope, cwd) => `akron.term.tabs.v1:${scope || 'panel'}:${cwd || ''}`;
export function loadTabStyles(scope, cwd) {
  try { const v = JSON.parse(window.localStorage.getItem(tabStyleKey(scope, cwd)) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; }
}
function saveTabStyles(scope, cwd, tabs) {
  try { window.localStorage.setItem(tabStyleKey(scope, cwd), JSON.stringify(tabs.slice(0, 20).map((t) => ({ title: t.title || '', color: t.color || '' })))); } catch (_) {}
}

export function TerminalPanel({ cwd, theme, typography = null, terminalPrefs = null, initialBuffer = '', onSerializeChange, onSendToAgent, snapshotRef, onOpenFile, Icon, persistScope = '', initialCommand = '', firstTabTitle = '', onStartTab, onTyped }) {
  const [tabs, setTabs] = useState([]); // [{ id, shell, title, color, buffer?, restored? }]
  const [activeId, setActiveId] = useState(null);
  const [splitId, setSplitId] = useState(null);
  const [selection, setSelection] = useState('');
  const [createErr, setCreateErr] = useState(''); // a terminal that could not start (remote URL missing, …)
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
  // Each new tab's shell-integration nonce by pty id (for runStart; a small bounded map).
  const siNonceByIdRef = useRef(new Map());
  // Item 69: tell the status bar which sessions this panel shows (the rest of this window's are stray).
  const shownToken = useRef(null);
  if (!shownToken.current) shownToken.current = 'term-' + Math.random().toString(36).slice(2);
  useEffect(() => { showPtys(shownToken.current, tabs.map((t) => t.id)); }, [tabs]);
  useEffect(() => () => hidePtys(shownToken.current), []);
  const searchInRef = useRef(null);
  const sc = shortcutLabels();
  const findKey = shortcutLabel('terminalFind');

  const registerReader = useCallback((id, fn) => {
    if (fn == null) delete readersRef.current[id]; else readersRef.current[id] = fn;
  }, []);

  const registerSearch = useCallback((id, addon) => {
    if (addon == null) delete searchersRef.current[id]; else searchersRef.current[id] = addon;
  }, []);

  // Terminal Cmd-K: plain English → one command for this shell, reviewed, then typed in.
  const insertersRef = useRef({});
  const registerInserter = useCallback((id, fn) => { if (fn == null) delete insertersRef.current[id]; else insertersRef.current[id] = fn; }, []);
  const [cmdKFor, setCmdKFor] = useState(null); // pty id the box is open for
  const terminalPrefsRef = useRef(terminalPrefs);
  terminalPrefsRef.current = terminalPrefs;
  const openCmdK = useCallback((id) => setCmdKFor(id || null), []);

  const [profilesOpen, setProfilesOpen] = useState(false);
  const [renamingId, setRenamingId] = useState(null);
  const [tabMenu, setTabMenu] = useState(null); // { id, left, bottom }: colour + rename menu
  const [keepAfterQuit, setKeepAfterQuit] = useState(null); // persistent terminals setting (null: unknown)
  const restoredRef = useRef(false);
  // Remember names and colours per workspace (only once this panel has tabs for it).
  useEffect(() => { if (tabs.length && prevCwdRef.current === cwd) saveTabStyles(persistScope, cwd, tabs); }, [tabs, cwd, persistScope]);
  useEffect(() => {
    if (!tabMenu) return undefined;
    const close = (e) => { if (!(e.target.closest && e.target.closest('.ide-term-tab-menu'))) setTabMenu(null); };
    const esc = (e) => { if (e.key === 'Escape') setTabMenu(null); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [tabMenu]);
  // Name / colour change: kept with a persistent shell too.
  const updateTab = useCallback((id, patch) => {
    setTabs((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)));
    try { if (persistScope && window.autobot && window.autobot.idePtySetMeta) window.autobot.idePtySetMeta({ id, meta: patch }); } catch (_) {}
  }, [persistScope]);
  // A tab this panel stops showing: a persistent shell is detached (kept running), any other ended.
  const releaseTab = useCallback((id) => {
    try {
      if (persistScope && window.autobot && window.autobot.idePtyRelease) window.autobot.idePtyRelease({ id });
      else window.autobot?.idePtyKill?.({ id });
    } catch (_) {}
  }, [persistScope]);
  const [shells, setShells] = useState([]);
  useEffect(() => {
    if (!profilesOpen) return undefined;
    const close = (e) => { if (!(e.target.closest && e.target.closest('.ide-term-profiles'))) setProfilesOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setProfilesOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [profilesOpen]);
  // `seed`: only the very first shell the panel opens shows the saved buffer (initialBuffer). A shell
  // made later (after every tab was closed, or for another folder) is new and starts empty (hunt 59).
  const createTab = useCallback(async (asSplit = false, shellArg = '', { seed = false } = {}) => {
    if (!window.autobot || !window.autobot.idePtyCreate) return null;
    let shell = shellArg;
    // terminal.integrated.defaultProfile (VS Code import): a shell name from the profile list.
    const tp = terminalPrefsRef.current;
    const wantProfile = !shell && tp && tp.defaultProfile ? String(tp.defaultProfile).toLowerCase() : '';
    if (wantProfile && window.autobot.idePtyShells) {
      try {
        const list = ((await window.autobot.idePtyShells()) || {}).shells || [];
        const hit = list.find((x) => [x.id, x.label, String(x.label || '').replace(/\s*\(default\)$/, ''), String(x.path || '').split(/[\\/]/).pop()].some((n) => String(n || '').toLowerCase() === wantProfile));
        if (hit) shell = hit.path;
      } catch (_) {}
    }
    const index = tabsRef.current.length;
    const saved = loadTabStyles(persistScope, cwd)[index] || {};
    const res = await window.autobot.idePtyCreate({ cwd, ...(shell ? { shell } : {}), ...(persistScope ? { persist: true, meta: { scope: persistScope, order: Date.now(), title: saved.title || '', color: saved.color || '' } } : {}) });
    // Unmounted or switched workspace while the PTY was starting: nobody owns it, so end it now.
    if (res && res.ok && res.id && (unmountedRef.current || prevCwdRef.current !== cwd)) {
      try { window.autobot.idePtyKill({ id: res.id }); } catch (_) {}
      return null;
    }
    if (res && res.ok === false && res.error) setCreateErr(String(res.error).slice(0, 300));
    if (res && res.ok && res.id) {
      setCreateErr('');
      // Kept by id at once: runStart gets only the id, before the tab list has rendered.
      siNonceByIdRef.current.set(res.id, res.siNonce || '');
      while (siNonceByIdRef.current.size > 32) siNonceByIdRef.current.delete(siNonceByIdRef.current.keys().next().value);
      setTabs((prev) => [...prev, { id: res.id, siNonce: res.siNonce || '', shell: res.shell || 'shell', color: saved.color || '', seedBuffer: !!seed && !prev.length, title: saved.title || ((!prev.length && firstTabTitle) ? firstTabTitle : `${res.shell || 'shell'} #${prev.length + 1}`) }]);
      if (asSplit) setSplitId(res.id);
      else setActiveId(res.id);
      return res.id;
    }
    return null;
  }, [cwd, firstTabTitle, persistScope]);

  // Persistent terminals (IDE panel): reattach this workspace's shells that kept running while the
  // app was closed. Resolves true when it did; the panel then shows them instead of a new shell.
  const restoreTabs = useCallback(async () => {
    if (!persistScope || !window.autobot || !window.autobot.idePtyRestore) return false;
    let r = null;
    try { r = await window.autobot.idePtyRestore({ cwd, scope: persistScope }); } catch (_) { return false; }
    const list = (r && r.sessions) || [];
    if (unmountedRef.current || prevCwdRef.current !== cwd) { for (const x of list) releaseTab(x.id); return false; }
    if (!list.length) return false;
    restoredRef.current = true;
    setTabs(list.map((x, i) => ({ id: x.id, siNonce: x.siNonce || '', shell: x.shell || 'shell', title: x.title || `${x.shell || 'shell'} #${i + 1}`, color: x.color || '', buffer: x.buffer || '', restored: true })));
    setActiveId(list[0].id);
    return true;
  }, [cwd, persistScope, releaseTab]);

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
    // The tab's shell-integration nonce: the owner trusts the command marks (exited / failed) only with it.
    const siNonce = siNonceByIdRef.current.get(id) || '';
    try { if (onStartTabRef.current) onStartTabRef.current(id, siNonce); } catch (_) {}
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
    if (initStartedRef.current || tabs.length > 0) return undefined;
    // After the first paint: the shell host's start used to compete with the tree, git and the editor for the
    // same moment, the first click on IDE.
    return afterPaint(() => {
      if (initStartedRef.current) return;
      initStartedRef.current = true;
      restoreTabs().then((done) => { if (!done) createTab(false, '', { seed: true }).then(runStart); });
    });
  }, [createTab, tabs.length, runStart, restoreTabs]);

  // Reset and kill obsolete PTYs when workspace cwd changes
  useEffect(() => {
    if (prevCwdRef.current === cwd) return;
    prevCwdRef.current = cwd;
    const oldTabs = tabsRef.current || [];
    for (const t of oldTabs) releaseTab(t.id); // persistent: kept for when this workspace opens again
    setTabs([]);
    setActiveId(null);
    setSplitId(null);
    initStartedRef.current = true;
    restoredRef.current = false;
    restoreTabs().then((done) => { if (!done) createTab(false).then(runStart); });
  }, [cwd, createTab, runStart, releaseTab, restoreTabs]);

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

  // Clean up all remaining PTYs on unmount. releaseTab is read from a ref: with it as a dependency a
  // persistScope change ran this cleanup and released every live tab while the panel stayed (hunt 59).
  const releaseTabRef = useRef(releaseTab);
  releaseTabRef.current = releaseTab;
  useEffect(() => {
    unmountedRef.current = false; // StrictMode re-mount
    return () => {
      unmountedRef.current = true;
      for (const t of (tabsRef.current || [])) releaseTabRef.current(t.id);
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
              className={'ide-term-tab' + (t.id === activeId ? ' on' : '') + (t.color ? ' has-color' : '')}
              style={t.color ? { '--ide-term-tab-color': t.color } : undefined}
              onClick={() => setActiveId(t.id)}
              onDoubleClick={() => setRenamingId(t.id)}
              aria-keyshortcuts="Delete"
              onKeyDown={(e) => { if (e.key === 'Delete' && e.target === e.currentTarget && window.confirm(tf('Close the terminal "{name}"? A program running in it is ended.', { name: t.title }))) killTab(t.id, e); }}
              onContextMenu={(e) => {
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                setTabMenu({ id: t.id, left: Math.max(8, Math.min(r.left, window.innerWidth - 200)), bottom: window.innerHeight - r.top + 6 });
              }}
              title="Double-click to rename, right-click for a colour"
            >
              {renamingId === t.id ? (
                <input aria-label="Terminal name"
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
                    if (v && v !== t.title) updateTab(t.id, { title: v });
                    setRenamingId(null);
                  }}
                />
              ) : <span>{t.title}</span>}
              <span className="ide-term-x" aria-hidden="true" onClick={(e) => killTab(t.id, e)}>×</span>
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
                if (window.autobot && window.autobot.idePtyShells) { try { const res = await window.autobot.idePtyShells(); setShells((res && res.shells) || []); } catch (_) { setShells([]); } }
                if (persistScope && window.autobot && window.autobot.idePtyPersistConfig) { try { const c = await window.autobot.idePtyPersistConfig({ action: 'get' }); setKeepAfterQuit(!!(c && c.enabled)); } catch (_) {} }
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
                {persistScope && keepAfterQuit !== null && (
                  <label className="ide-term-profile-check" title="Shells keep running when Akron quits and come back with their output next time. Off: they end when Akron quits.">
                    <input type="checkbox" checked={keepAfterQuit} onChange={async (e) => {
                      const on = e.target.checked;
                      setKeepAfterQuit(on);
                      try { const r = await window.autobot.idePtyPersistConfig({ action: 'set', enabled: on }); if (r && typeof r.enabled === 'boolean') setKeepAfterQuit(r.enabled); } catch (_) {}
                    }} />
                    Keep terminals running after quit
                  </label>
                )}
              </div>
            )}
          </span>
          {tabMenu && (
            <div className="ide-term-tab-menu" role="menu" style={{ left: tabMenu.left, bottom: tabMenu.bottom }}>
              <div className="ide-term-swatches">
                {TERM_TAB_COLORS.map((c) => (
                  <button key={c} type="button" role="menuitem" className="ide-term-swatch" aria-label={c} style={{ background: c }} onClick={() => { updateTab(tabMenu.id, { color: c }); setTabMenu(null); }} />
                ))}
                <button type="button" role="menuitem" className="ide-term-swatch none" title="No colour" onClick={() => { updateTab(tabMenu.id, { color: '' }); setTabMenu(null); }}>×</button>
              </div>
              <button type="button" role="menuitem" onClick={() => { setRenamingId(tabMenu.id); setTabMenu(null); }}>Rename</button>
            </div>
          )}
        </div>

        {searchOpen && (
          <div className="ide-term-find">
            <input aria-label="Find in terminal"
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
          {createErr && <span className="ide-term-create-err" role="alert" title={createErr}>{createErr}</span>}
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
            className={'ide-icon-btn' + (cmdKFor ? ' active' : '')}
            title={`Generate a command from plain English (${sc.terminalCmdK})`}
            aria-label="Generate a command from plain English"
            disabled={!activeId}
            onClick={() => (cmdKFor ? setCmdKFor(null) : openCmdK(activeId))}
          >
            <Icon name="Sparkles" size={12} />
          </button>
          <button
            type="button"
            className={'ide-icon-btn' + (searchOpen ? ' active' : '')}
            title={`Find in Terminal (${findKey})`}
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
        {cmdKFor && tabs.some((t) => t.id === cmdKFor) && (
          <TerminalCmdK
            key={cmdKFor}
            Icon={Icon}
            context={() => {
              const tab = tabs.find((t) => t.id === cmdKFor) || {};
              const last = lastCommand[cmdKFor] || null;
              const reader = readersRef.current[cmdKFor];
              let recentOutput = '';
              if (!last) { try { recentOutput = reader ? reader({ ignoreSelection: true, lines: 40 }) : ''; } catch (_) {} }
              return {
                cwd: (last && last.cwd) || cwd || '',
                shell: tab.shell || '',
                lastCommand: last ? { commandLine: last.commandLine || '', exitCode: typeof last.exitCode === 'number' ? last.exitCode : null, output: last.output || '' } : null,
                recentOutput,
              };
            }}
            onInsert={(text) => {
              const fn = insertersRef.current[cmdKFor];
              setCmdKFor(null);
              if (fn) fn(text);
            }}
            onClose={() => {
              const id = cmdKFor;
              setCmdKFor(null);
              const fn = insertersRef.current[id];
              if (fn) fn(''); // focus back on that terminal
            }}
          />
        )}
        {/* Every terminal stays mounted so switching tabs never loses its scrollback. */}
        {tabs.map((t) => {
          const isActive = t.id === activeId;
          const isSplit = Boolean(splitId) && t.id === splitId && splitId !== activeId;
          return (
            <XtermInstance
              key={t.id}
              ptyId={t.id}
              siNonce={t.siNonce || ''}
              shell={t.shell}
              cwd={cwd}
              visible={isActive || isSplit}
              order={isSplit ? 1 : 0}
              theme={theme}
              typography={typography}
              initialBuffer={t.restored ? t.buffer : (t.seedBuffer ? initialBuffer : '')}
              replayLive={!!t.restored}
              onSelectionChange={setSelection}
              onTyped={onTyped}
              registerReader={registerReader}
              registerSearch={registerSearch}
              registerInserter={registerInserter}
              onOpenCmdK={openCmdK}
              terminalPrefs={terminalPrefs}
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
