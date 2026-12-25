import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { AkronFileIcon } from './fileIcons.jsx';
import {
  ensureMonaco,
  setMonacoTheme,
  resolveMonacoTheme,
  registerGhostTextProvider,
  registerFixWithAkronAction,
  monaco,
} from './monacoSetup';
import { InlineEditWidget } from './InlineEditWidget';
import { createNextEditController } from './nextEditGhost';
import { shortcutLabels } from './shortcuts';
import { bindEditorShortcuts } from './editorKeys.js';
import { normalizeEditorPrefs, monacoEditorOptions } from '../editorPrefs.js';

// Full text of a model or editor for saving / syncing the tab. preserveBOM keeps the UTF-8 BOM
// that Monaco strips from the buffer (fs-watcher keeps \uFEFF in file content on purpose, so
// a plain getValue() would drop the BOM on the next save). EOL: the buffer keeps the file's
// dominant EOL (CRLF stays CRLF) and getValue() uses it.
export function modelText(x) {
  const m = x && typeof x.getModel === 'function' ? x.getModel() : x;
  return m ? m.getValue(0, true) : '';
}

// Does the model show this file text already? A file with mixed line endings (or old Mac ones) is held with
// one kind, so it can never be equal letter by letter: comparing it like that set the text again and marked
// the file as edited as soon as it was opened (hunt 61).
export function modelHasText(model, content) {
  const now = modelText(model);
  const want = String(content || '');
  if (now === want) return true;
  const mixed = /\r(?!\n)/.test(want) || (/\r\n/.test(want) && /(^|[^\r])\n/.test(want));
  const lf = (s) => s.replace(/\r\n?/g, '\n');
  return mixed && lf(now) === lf(want);
}

// Save with format on save (editor.formatOnSave): format through the language's formatter when
// it has one, then save exactly what the editor shows.
async function saveWithFormat(ed, path, r) {
  const m = ed.getModel();
  if (!m || !path || !r.onSaveTab) return;
  if (normalizeEditorPrefs(r.editorPrefs).formatOnSave) {
    try {
      const action = ed.getAction && ed.getAction('editor.action.formatDocument');
      if (action && action.isSupported()) await action.run();
    } catch (_) {}
    const text = modelText(m);
    r.onChangeTabContent && r.onChangeTabContent(path, text);
    return r.onSaveTab(path, text);
  }
  return r.onSaveTab(path);
}
import { normalizeTypography, resolveMonoFontStack } from '../typography.js';
import { renderMarkdown, Logo } from '../utils/appHelpers.jsx';
import { isMarkdownPath } from '../utils/linkAndFileHelpers.js';
import { useTestGutter, isTestGlyphTarget } from './tests/useTestGutter.js';
import { TestGutterBar } from './tests/TestGutterBar.jsx';
import { isActivationKey } from '../utils/a11y.js';

export function extractSymbolsFromText(text) {
  if (!text) return [];
  const lines = String(text).split('\n');
  const syms = [];
  const patterns = [
    { re: /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: 'function' },
    { re: /^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
    { re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, kind: 'fn' },
    { re: /^\s*def\s+([A-Za-z_][\w]*)\s*\(/, kind: 'def' },
    { re: /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_][\w]*)/, kind: 'func' },
  ];
  for (let i = 0; i < lines.length; i++) {
    for (const p of patterns) {
      const m = p.re.exec(lines[i]);
      if (m) {
        syms.push({ name: m[1], kind: p.kind, line: i + 1, col: 1 });
        break;
      }
    }
  }
  return syms;
}

export function extractSymbolsFromModel(model) {
  if (!model) return [];
  return extractSymbolsFromText(model.getValue());
}

// Find the tab that owns a Monaco model. Compare URIs, not uri.fsPath: fsPath
// lowercases the Windows drive letter so it never equals tab.path there.
export function tabPathForUri(tabs, uri) {
  if (!uri) return null;
  const key = uri.toString();
  const hit = (tabs || []).find((t) => monaco.Uri.file(t.path).toString() === key);
  return hit ? hit.path : null;
}

function repoRelPath(root, filePath) {
  const a = String(root || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const b = String(filePath || '').replace(/\\/g, '/');
  if (!a) return null;
  const win = /^[A-Za-z]:/.test(b);
  if ((win ? b.toLowerCase() : b).startsWith((win ? a.toLowerCase() : a) + '/')) return b.slice(a.length + 1);
  return null;
}

// Tab size from Settings › Typography (editorTabSize); new file models get it too.
let modelTabSize = 2;

export function getOrCreateFileModel(tab) {
  if (!tab || !tab.path) return null;
  const uri = monaco.Uri.file(tab.path);
  let model = monaco.editor.getModel(uri);
  if (!model) {
    model = monaco.editor.createModel(tab.content || '', tab.language || 'plaintext', uri);
    try { model.updateOptions({ tabSize: modelTabSize }); } catch (_) {}
  }
  return model;
}

// Mirrors electron/ide/secret-paths.js (the main process re-checks); skips the request early.
const SENSITIVE_NAME_RE = [/^\.env(\..*)?$/i, /^\.envrc$/i, /^\.npmrc$/i, /^\.pypirc$/i, /^\.netrc$/i, /^\.git-credentials$/i, /^\.htpasswd$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, /\.(pem|key|p12|pfx|keystore|jks|kdbx|gpg|asc)$/i, /^credentials?(\.[a-z0-9]+)?$/i, /^secrets?(\.[a-z0-9]+)?$/i, /^service[-_]?account.*\.json$/i, /^auth\.json$/i, /^\.aws$/i];
function looksSensitive(p) {
  const s = String(p || '');
  if (/(^|[\\/])(\.ssh|\.aws|\.gnupg|\.autobot[\\/]secrets?)([\\/]|$)/i.test(s)) return true;
  const base = s.split(/[\\/]/).pop() || '';
  return SENSITIVE_NAME_RE.some((re) => re.test(base));
}

// 1-based line where `block` occurs in `lines`, nearest to `hint`; -1 if absent.
function locateBlock(lines, block, hint) {
  let best = -1;
  for (let i = 0; i + block.length <= lines.length; i++) {
    let ok = true;
    for (let j = 0; j < block.length; j++) if (lines[i + j] !== block[j]) { ok = false; break; }
    if (ok && (best < 0 || Math.abs(i + 1 - hint) < Math.abs(best - hint))) best = i + 1;
  }
  return best;
}
const splitLines = (t) => { const a = String(t || '').split('\n'); if (a.length && a[a.length - 1] === '') a.pop(); return a; };

/**
 * The patch that stages one hunk, against the index text. git compares bytes, so the lines keep the index's
 * own line endings (a CRLF file could not be staged by hunk), and a last line without a newline is marked
 * as one, on both sides (hunt 61). oldStart: the first removed line, or the line an insertion follows.
 * atEnd: the hunk reaches the editor's last line; modOpenEnd: that file does not end with a newline. The
 * empty last line an editor shows after a final newline is not a line for git.
 */
export function buildHunkPatch({ rel, indexText = '', oldStart = 0, origLines = [], newStart = 0, modLines = [], atEnd = false, modOpenEnd = false }) {
  const raw = splitLines(indexText);
  const cr = /\r\n/.test(indexText) ? '\r' : '';
  const openEnd = raw.length > 0 && !String(indexText).endsWith('\n');
  const last = raw.length ? raw[raw.length - 1] : '';
  const mark = '\\ No newline at end of file';
  let from = oldStart;
  let to = newStart;
  let olds = origLines.map((l, i) => raw[from - 1 + i]).filter((l) => l !== undefined);
  if (origLines.length && !olds.length) from = Math.max(0, from - 1);
  let news = (atEnd && !modOpenEnd ? modLines.slice(0, -1) : modLines).map((l) => l + cr);
  let newMark = atEnd && modOpenEnd && news.length > 0;
  if (newMark) news[news.length - 1] = modLines[modLines.length - 1];
  if (!olds.length && raw.length && from === raw.length && openEnd) { // text (or just a newline) added after a last line without one
    olds = [last];
    news = [last + cr, ...news];
    to = from;
  } else if (!olds.length && !news.length && raw.length && modOpenEnd) { // only the final newline was removed
    olds = [last];
    news = [last.replace(/\r$/, '')];
    newMark = true;
    from = raw.length;
    to = from;
  }
  const oldMark = openEnd && olds.length > 0 && from - 1 + olds.length === raw.length;
  return [
    `diff --git a/${rel} b/${rel}`, `--- a/${rel}`, `+++ b/${rel}`, `@@ -${from},${olds.length} +${to},${news.length} @@`,
    ...olds.map((l) => '-' + l), ...(oldMark ? [mark] : []),
    ...news.map((l) => '+' + l), ...(newMark ? [mark] : []), '',
  ].join('\n');
}

export function MonacoPane({
  cwd,
  theme,
  typography = null,
  tabs = [],
  activeTabPath,
  onSelectTab,
  onCloseTab,
  onPinTab,
  onChangeTabContent,
  onSaveTab,
  editorPrefs = null, // cursor, whitespace, rulers, format on save (src/editorPrefs.js)
  diffMode = false, // boolean: show diff editor against diffOriginal
  diffOriginal = '',
  diffTitle = '',
  onCloseDiff,
  onDiffOriginalChange,
  onAcceptAllDiff,
  onRejectAllDiff,
  splitTabPath = null,
  onSetSplitTab,
  ghostEnabled = false,
  onToggleGhost,
  onCursorContext,
  onMarkersChange,
  onFixWithAgent,
  onSendPrompt, // raw prompt to the agent (Fix Failing Test)
  onOpenQuickOpen,
  onOpenCommandCenter,
  onOpenSymbols,
  pendingReveal = null, // { path, line, col }
  viewStates = {},
  onViewStateChange,
  breakpoints = [],
  onToggleBreakpoint,
  pausedDebugLine = null,
  renderCustomTabBody = null,
  repoRoot = null,
  provider,
  orchestrator,
  Icon,
}) {
  const editorContainerRef = useRef(null);
  const splitContainerRef = useRef(null);
  const diffContainerRef = useRef(null);
  const editorRef = useRef(null);
  const splitEditorRef = useRef(null);
  const diffEditorRef = useRef(null);
  const debugDecosRef = useRef([]);
  const nextEditTimerRef = useRef(null);
  const nextEditCtrlRef = useRef(null);
  const requestNextEditRef = useRef(null);
  const baselineContentRef = useRef({});

  const [minimap, setMinimap] = useState(() => normalizeTypography(typography).editorMinimap);
  const [mdPreviewOn, setMdPreviewOn] = useState(false);
  const [inlineEdit, setInlineEdit] = useState(null);
  const [nextEdit, setNextEdit] = useState(null);
  const [activeSymbol, setActiveSymbol] = useState('');
  const [lineChanges, setLineChanges] = useState([]);
  const [activeHunkIdx, setActiveHunkIdx] = useState(0);
  const sc = shortcutLabels();

  const activeTab = tabs.find((t) => t.path === activeTabPath) || null;
  const splitTab = splitTabPath ? tabs.find((t) => t.path === splitTabPath) : null;
  const hasActiveTab = Boolean(activeTab);
  const customBody = !diffMode && activeTab && renderCustomTabBody ? renderCustomTabBody(activeTab) : null;
  const showMdPreview = Boolean(mdPreviewOn && activeTab && isMarkdownPath(activeTab.path) && !diffMode && !customBody);
  const hasMonacoHost = Boolean(activeTab && !customBody && !showMdPreview);
  // Markdown preview HTML once per text (renderMarkdown takes a fresh nonce each call; inline it rebuilt the
  // preview DOM on every render of the pane, hunt 57 item 8).
  const mdPreviewText = showMdPreview ? (activeTab.content || '') : '';
  const mdPreviewHtml = useMemo(() => (showMdPreview ? renderMarkdown(mdPreviewText) : ''), [showMdPreview, mdPreviewText]);

  const applyNextEdit = useCallback(() => {
    const ed = editorRef.current;
    const pred = nextEdit;
    if (!ed || !pred || !pred.line) return;
    const model = ed.getModel();
    if (!model) return;
    const lineNum = Math.max(1, Math.min(model.getLineCount(), Number(pred.line)));
    const maxCol = model.getLineMaxColumn(lineNum);
    if (typeof pred.replacementLineText === 'string' && pred.replacementLineText.length > 0) {
      ed.executeEdits('akron-next-edit', [{
        range: new monaco.Range(lineNum, 1, lineNum, maxCol),
        text: pred.replacementLineText,
      }]);
    }
    ed.revealLineInCenter(lineNum);
    ed.setPosition({ lineNumber: lineNum, column: pred.column || 1 });
    ed.focus();
    setNextEdit(null);
  }, [nextEdit]);

  const openCmdK = useCallback((ed, initialInstruction = '') => {
    const curTab = latestRef.current.activeTab;
    if (!ed || !curTab) return;
    const model = ed.getModel();
    if (!model) return;
    const sel = ed.getSelection();
    const pos = ed.getPosition() || { lineNumber: 1, column: 1 };
    const selectionText = sel ? model.getValueInRange(sel) : '';
    const range = sel || new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column);
    const prefix = model.getValueInRange(new monaco.Range(1, 1, range.startLineNumber, range.startColumn));
    const lastLn = model.getLineCount();
    const suffix = model.getValueInRange(new monaco.Range(range.endLineNumber, range.endColumn, lastLn, model.getLineMaxColumn(lastLn)));
    setInlineEdit({
      filePath: curTab.path,
      language: curTab.language || model.getLanguageId(),
      lineNumber: range.startLineNumber,
      selectionText,
      prefix,
      suffix,
      range,
      initialInstruction,
    });
  }, []);

  const latestRef = useRef({});
  // While the text from disk is put into a model: that text itself, so the change event reports it as it is on
  // disk and not with Monaco's one kind of line ending, which marked the file as edited (hunt 61).
  const syncTextRef = useRef(null);
  const putText = (m, text) => { syncTextRef.current = text || ''; try { m.setValue(text || ''); } finally { syncTextRef.current = null; } };
  latestRef.current = {
    tabs,
    viewStates,
    activeTab,
    activeTabPath,
    onSaveTab,
    onChangeTabContent,
    onCursorContext,
    onMarkersChange,
    onOpenQuickOpen,
    onOpenSymbols,
    onViewStateChange,
    onToggleBreakpoint,
    applyNextEdit,
    openCmdK,
    provider,
    orchestrator,
    ghostEnabled,
    editorPrefs,
  };

  useEffect(() => {
    setMonacoTheme(theme);
  }, [theme]);

  // Next-edit prediction is opt-in under the Ghost toggle.
  useEffect(() => {
    if (!ghostEnabled) setNextEdit(null);
  }, [ghostEnabled]);
  useEffect(() => {
    const ctrl = nextEditCtrlRef.current;
    if (ctrl) ctrl.set(ghostEnabled && nextEdit && nextEdit.path === activeTabPath && !diffMode ? nextEdit : null);
  }, [nextEdit, activeTabPath, ghostEnabled, diffMode]);

  // Ghost text (FIM) registration when enabled. Windows are wide; the main-process
  // FIM pipeline trims them, caches, debounces (~150 ms) and aborts stale requests.
  useEffect(() => {
    if (!ghostEnabled) return undefined;
    return registerGhostTextProvider(async (model, position, token) => {
      if (!window.autobot || !window.autobot.ideInlineComplete) return '';
      // Path comes from the model being completed (split/merge editors share this provider).
      const modelPath = model.uri && model.uri.scheme === 'file' ? String(model.uri.fsPath || model.uri.path || '') : '';
      if (!modelPath || looksSensitive(modelPath)) return '';
      const lineCount = model.getLineCount();
      const endLn = Math.min(lineCount, position.lineNumber + 60);
      const prefix = model.getValueInRange(new monaco.Range(Math.max(1, position.lineNumber - 150), 1, position.lineNumber, position.column));
      const suffix = model.getValueInRange(new monaco.Range(position.lineNumber, position.column, endLn, model.getLineMaxColumn(endLn)));
      const onCancel = token && token.onCancellationRequested
        ? token.onCancellationRequested(() => { try { window.autobot.ideInlineCompleteCancel && window.autobot.ideInlineCompleteCancel(); } catch (_) {} })
        : null;
      try {
        const res = await window.autobot.ideInlineComplete({
          provider,
          orchestrator,
          filePath: modelPath,
          language: model.getLanguageId(),
          prefix,
          suffix,
        });
        return (res && res.insertText) || '';
      } finally {
        if (onCancel) { try { onCancel.dispose(); } catch (_) {} }
      }
    }, {
      debounceMs: 25,
      // An accepted completion is a strong signal: look for the next related edit right away.
      onAccept: () => { const fn = requestNextEditRef.current; if (fn) fn(0); },
    });
  }, [ghostEnabled, provider, orchestrator, activeTabPath]);

  // Register "Fix with Akron Code" code action
  useEffect(() => {
    return registerFixWithAkronAction(({ model, primary }) => {
      if (onFixWithAgent) {
        onFixWithAgent({
          file: activeTabPath || model.uri.fsPath || '',
          line: primary.startLineNumber,
          col: primary.startColumn,
          message: primary.message,
          severity: primary.severity === monaco.MarkerSeverity.Error ? 'error' : 'warning',
        });
      }
    });
  }, [onFixWithAgent, activeTabPath]);

  // Primary Single Editor Lifecycle
  useEffect(() => {
    if (diffMode || !hasMonacoHost) {
      if (editorRef.current) { try { editorRef.current.dispose(); } catch (_) {} editorRef.current = null; }
      return undefined;
    }
    const container = editorContainerRef.current;
    if (!container) return undefined;
    ensureMonaco();
    const typo = normalizeTypography(typography);
    const monoFont = resolveMonoFontStack(typo);
    const codeFontSize = typo.monoSize || 13.5;
    modelTabSize = typo.editorTabSize;
    const initTab = latestRef.current.activeTab;
    if (initTab && baselineContentRef.current[initTab.path] === undefined) {
      baselineContentRef.current[initTab.path] = initTab.savedContent ?? initTab.content ?? '';
    }
    const initModel = getOrCreateFileModel(initTab);
    const ed = monaco.editor.create(container, {
      model: initModel || undefined,
      theme: resolveMonacoTheme(theme), // creating an editor sets Monaco's global theme
      automaticLayout: true,
      minimap: { enabled: minimap },
      glyphMargin: true,
      fontSize: codeFontSize,
      lineHeight: Math.round(codeFontSize * 1.55),
      fontFamily: monoFont,
      fontLigatures: !!typo.ligatures,
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      tabSize: typo.editorTabSize,
      lineNumbers: typo.editorLineNumbers,
      ...monacoEditorOptions(editorPrefs), // cursor style and blinking, whitespace, rulers
      inlineSuggest: { enabled: true },
      wordWrap: typo.editorWordWrap, // 'on' by default: code reflows when the agent dock or window is resized
      wrappingIndent: 'indent',
    });
    editorRef.current = ed;

    const bindEditorKeys = (targetEd) => {
      // Save, Cmd-K inline edit, Quick Open and Go to Symbol follow Settings › Shortcuts.
      bindEditorShortcuts(targetEd, monaco, {
        save: async () => {
          const r = latestRef.current;
          const m = targetEd.getModel();
          const p = (m && tabPathForUri(r.tabs, m.uri)) || r.activeTabPath;
          await saveWithFormat(targetEd, p, r);
          if (p && m) baselineContentRef.current[p] = modelText(m);
        },
        inlineEdit: () => latestRef.current.openCmdK(targetEd),
        quickOpen: () => latestRef.current.onOpenQuickOpen && latestRef.current.onOpenQuickOpen(),
        goToSymbol: () => latestRef.current.onOpenSymbols && latestRef.current.onOpenSymbols(extractSymbolsFromModel(targetEd.getModel())),
      });
      targetEd.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.BracketRight, () => latestRef.current.applyNextEdit && latestRef.current.applyNextEdit());
    };
    bindEditorKeys(ed);

    const dMouse = ed.onMouseDown((ev) => {
      const r = latestRef.current;
      if (ev.target && ev.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && ev.target.position?.lineNumber && !isTestGlyphTarget(ev)) {
        r.onToggleBreakpoint && r.activeTabPath && r.onToggleBreakpoint(r.activeTabPath, ev.target.position.lineNumber);
      }
    });

    nextEditCtrlRef.current = createNextEditController(ed, monaco, { onDone: () => setNextEdit(null) });
    const requestNextEdit = (delayMs) => {
      if (nextEditTimerRef.current) clearTimeout(nextEditTimerRef.current);
      if (!latestRef.current.ghostEnabled) return;
      nextEditTimerRef.current = setTimeout(async () => {
        const r = latestRef.current;
        const m = ed.getModel();
        const targetPath = (m && tabPathForUri(r.tabs, m.uri)) || r.activeTabPath;
        if (!r.ghostEnabled || !targetPath || !m || !window.autobot?.idePredictNextEdit) return;
        const newVal = modelText(m);
        const oldVal = baselineContentRef.current[targetPath];
        if (!oldVal || oldVal === newVal) { setNextEdit(null); return; }
        const pos = ed.getPosition() || { lineNumber: 1 };
        try {
          const predRes = await window.autobot.idePredictNextEdit({
            filePath: targetPath,
            language: m.getLanguageId(),
            oldContent: oldVal,
            newContent: newVal,
            editLine: pos.lineNumber,
            provider: r.provider,
            orchestrator: r.orchestrator,
          });
          if (modelText(m) !== newVal) return; // the user kept typing; a newer request owns the result
          if (predRes && predRes.ok && predRes.prediction && predRes.prediction.line) {
            setNextEdit({ ...predRes.prediction, path: targetPath });
          } else {
            setNextEdit(null);
          }
        } catch (_) {}
      }, Math.max(0, delayMs || 0));
    };
    requestNextEditRef.current = requestNextEdit;

    const dContent = ed.onDidChangeModelContent(() => {
      const r = latestRef.current;
      const m = ed.getModel();
      const targetPath = (m && tabPathForUri(r.tabs, m.uri)) || r.activeTabPath;
      const newVal = syncTextRef.current ?? modelText(ed);
      if (targetPath && r.onChangeTabContent) {
        r.onChangeTabContent(targetPath, newVal);
      }
      requestNextEdit(450);
    });
    const dCursor = ed.onDidChangeCursorSelection(() => {
      const r = latestRef.current;
      const model = ed.getModel();
      const sel = ed.getSelection();
      const pos = ed.getPosition();
      if (model && pos) {
        const syms = extractSymbolsFromModel(model);
        let curSym = '';
        for (const s of syms) if (s.line <= pos.lineNumber) curSym = s.name;
        setActiveSymbol(curSym);
      }
      if (r.onCursorContext && model && pos) {
        const selectionText = sel && !sel.isEmpty() ? model.getValueInRange(sel) : '';
        r.onCursorContext({
          file: r.activeTabPath,
          line: pos.lineNumber,
          column: pos.column,
          startLine: sel ? sel.startLineNumber : pos.lineNumber,
          endLine: sel ? sel.endLineNumber : pos.lineNumber,
          selection: selectionText.slice(0, 4000),
          language: model.getLanguageId(),
        });
      }
      if (r.onViewStateChange && r.activeTabPath && pos) {
        r.onViewStateChange(r.activeTabPath, {
          line: pos.lineNumber,
          column: pos.column,
          scrollTop: ed.getScrollTop(),
        });
      }
    });
    const dScroll = ed.onDidScrollChange(() => {
      const r = latestRef.current;
      const pos = ed.getPosition();
      if (r.onViewStateChange && r.activeTabPath) {
        r.onViewStateChange(r.activeTabPath, {
          line: pos ? pos.lineNumber : 1,
          column: pos ? pos.column : 1,
          scrollTop: ed.getScrollTop(),
        });
      }
    });

    const dMarkers = monaco.editor.onDidChangeMarkers(() => {
      const r = latestRef.current;
      if (!r.onMarkersChange) return;
      const all = monaco.editor.getModelMarkers({}).filter((m) => m.severity !== monaco.MarkerSeverity.Hint); // a hint ("may be converted to an ES module") is no problem
      const mapped = all.map((m) => {
        const resUri = m.resource ? m.resource.toString() : '';
        const matchedTab = (r.tabs || []).find((t) => monaco.Uri.file(t.path).toString() === resUri);
        const fsPath = matchedTab ? matchedTab.path : ((m.resource && (m.resource.fsPath || m.resource.path)) || r.activeTabPath || '');
        return {
          file: fsPath,
          relPath: matchedTab ? matchedTab.relPath : ((m.resource && (m.resource.fsPath || m.resource.path)) || '').split(/[\\/]/).pop() || '',
          line: m.startLineNumber,
          col: m.startColumn,
          message: m.message,
          severity: m.severity === monaco.MarkerSeverity.Error ? 'error' : 'warning',
        };
      });
      r.onMarkersChange(mapped);
    });

    return () => {
      if (nextEditTimerRef.current) clearTimeout(nextEditTimerRef.current);
      requestNextEditRef.current = null;
      if (nextEditCtrlRef.current) { try { nextEditCtrlRef.current.dispose(); } catch (_) {} nextEditCtrlRef.current = null; }
      try { dMouse.dispose(); } catch (_) {}
      try { dContent.dispose(); } catch (_) {}
      try { dCursor.dispose(); } catch (_) {}
      try { dScroll.dispose(); } catch (_) {}
      try { dMarkers.dispose(); } catch (_) {}
      try { ed.dispose(); } catch (_) {}
      debugDecosRef.current = [];
      editorRef.current = null;
    };
  }, [diffMode, hasMonacoHost]);

  // Inline test runner: gutter glyphs, Run test on glyph click, Fix Failing Test (logic in ./tests/).
  const testGutter = useTestGutter({
    editorRef,
    editorKey: `${diffMode}:${hasMonacoHost}`,
    filePath: hasMonacoHost && !diffMode && activeTab ? activeTab.path : null,
    relPath: activeTab ? activeTab.relPath : '',
    cwd,
    onSendPrompt,
  });

  // Breakpoint & Debug paused line decorations
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || diffMode || customBody) return;
    const decos = [];
    if (activeTabPath && Array.isArray(breakpoints)) {
      for (const bp of breakpoints) {
        if (bp.file === activeTabPath && bp.line > 0) {
          decos.push({
            range: new monaco.Range(bp.line, 1, bp.line, 1),
            options: { isWholeLine: false, glyphMarginClassName: 'ide-bp-glyph', glyphMarginHoverMessage: { value: 'Breakpoint' } },
          });
        }
      }
    }
    if (pausedDebugLine && pausedDebugLine > 0) {
      decos.push({
        range: new monaco.Range(pausedDebugLine, 1, pausedDebugLine, 1),
        options: { isWholeLine: true, className: 'ide-debug-paused-line' },
      });
    }
    try {
      debugDecosRef.current = ed.deltaDecorations(debugDecosRef.current || [], decos);
    } catch (_) {}
  }, [breakpoints, pausedDebugLine, activeTabPath, diffMode, customBody]);

  // Switch attached per-file Monaco model & restore cursor/scroll ONLY on tab switch
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !activeTab) return;
    const model = getOrCreateFileModel(activeTab);
    if (!model) return;
    if (ed.getModel() !== model) {
      ed.setModel(model);
    }
    if (model.getLanguageId() !== (activeTab.language || 'plaintext')) {
      monaco.editor.setModelLanguage(model, activeTab.language || 'plaintext');
    }
    const vs = latestRef.current.viewStates && latestRef.current.viewStates[activeTab.path];
    if (vs) {
      try {
        if (vs.line) ed.setPosition({ lineNumber: vs.line, column: vs.column || 1 });
        if (typeof vs.scrollTop === 'number') ed.setScrollTop(vs.scrollTop);
      } catch (_) {}
    }
  }, [activeTab?.path]);

  // Sync external disk reloads without resetting cursor during normal typing
  useEffect(() => {
    if (!activeTab) return;
    const model = getOrCreateFileModel(activeTab);
    if (!model) return;
    if (model.getLanguageId() !== (activeTab.language || 'plaintext')) {
      monaco.editor.setModelLanguage(model, activeTab.language || 'plaintext');
    }
    if (!modelHasText(model, activeTab.content)) {
      const ed = editorRef.current;
      const prevSel = ed && ed.getModel() === model ? ed.getSelection() : null;
      putText(model, activeTab.content);
      if (ed && prevSel) {
        try { ed.setSelection(prevSel); } catch (_) {}
      }
    }
  }, [activeTab?.content, activeTab?.language]);

  // A rename (language server) edits the other open files too. Their models are not in an editor, so nothing
  // told their tabs, and the next look at such a tab put the old text back (hunt 61).
  const openTabsKey = tabs.map((t) => t.path).join('|');
  useEffect(() => {
    const subs = [];
    for (const t of tabs) {
      const m = monaco.editor.getModel(monaco.Uri.file(t.path));
      if (!m) continue;
      subs.push(m.onDidChangeContent(() => {
        if (editorRef.current?.getModel() === m || splitEditorRef.current?.getModel() === m) return; // that editor tells
        const r = latestRef.current;
        const cur = (r.tabs || []).find((x) => x.path === t.path);
        if (cur && !modelHasText(m, cur.content) && r.onChangeTabContent) r.onChangeTabContent(t.path, modelText(m));
      }));
    }
    return () => { for (const s of subs) { try { s.dispose(); } catch (_) {} } };
  }, [openTabsKey, activeTabPath, splitTabPath, hasMonacoHost, diffMode]);

  // Dispose per-file Monaco models when their tabs close
  useEffect(() => {
    const openUris = new Set(tabs.map((t) => monaco.Uri.file(t.path).toString()));
    try {
      for (const m of monaco.editor.getModels()) {
        if (m && m.uri && m.uri.scheme === 'file' && !openUris.has(m.uri.toString())) {
          if (editorRef.current?.getModel() === m || splitEditorRef.current?.getModel() === m) continue;
          try { m.dispose(); } catch (_) {}
        }
      }
    } catch (_) {}
  }, [openTabsKey]);

  useEffect(() => {
    const ed = editorRef.current;
    if (ed) ed.updateOptions({ minimap: { enabled: minimap } });
  }, [minimap]);

  useEffect(() => {
    const typo = normalizeTypography(typography);
    const fontFamily = resolveMonoFontStack(typo);
    const fontSize = typo.monoSize || 13.5;
    const lineHeight = Math.round(fontSize * 1.55);
    const opts = { fontFamily, fontSize, lineHeight, fontLigatures: !!typo.ligatures, wordWrap: typo.editorWordWrap, lineNumbers: typo.editorLineNumbers, ...monacoEditorOptions(editorPrefs) };
    if (editorRef.current) editorRef.current.updateOptions(opts);
    if (splitEditorRef.current) splitEditorRef.current.updateOptions(opts);
    if (diffEditorRef.current) diffEditorRef.current.updateOptions(opts);
    // Tab size lives on each open file's model.
    modelTabSize = typo.editorTabSize;
    try { for (const m of monaco.editor.getModels()) m.updateOptions({ tabSize: typo.editorTabSize }); } catch (_) {}
    setMinimap(typo.editorMinimap);
  }, [typography, editorPrefs]);

  // Jump to line/column when Search/Problems/QuickOpen requests
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !pendingReveal || !pendingReveal.line) return;
    if (pendingReveal.path && pendingReveal.path !== activeTabPath) return;
    ed.revealLineInCenter(pendingReveal.line);
    ed.setPosition({ lineNumber: pendingReveal.line, column: pendingReveal.col || 1 });
    ed.focus();
  }, [pendingReveal, activeTabPath]);

  // Secondary Split Editor
  useEffect(() => {
    const container = splitContainerRef.current;
    if (!splitTab || diffMode || !container) {
      if (splitEditorRef.current) { try { splitEditorRef.current.dispose(); } catch (_) {} splitEditorRef.current = null; }
      return undefined;
    }
    ensureMonaco();
    const typo = normalizeTypography(typography);
    const codeFontSize = typo.monoSize || 13.5;
    const sharedModel = getOrCreateFileModel(splitTab);
    const ed = monaco.editor.create(container, {
      model: sharedModel || undefined,
      theme: resolveMonacoTheme(theme), // creating an editor sets Monaco's global theme
      automaticLayout: true,
      minimap: { enabled: false },
      wordWrap: typo.editorWordWrap,
      lineNumbers: typo.editorLineNumbers,
      tabSize: typo.editorTabSize,
      ...monacoEditorOptions(editorPrefs),
      wrappingIndent: 'indent',
      fontSize: codeFontSize,
      lineHeight: Math.round(codeFontSize * 1.55),
      fontFamily: resolveMonoFontStack(typo),
      fontLigatures: !!typo.ligatures,
      scrollBeyondLastLine: false,
      readOnly: false,
    });
    splitEditorRef.current = ed;
    bindEditorShortcuts(ed, monaco, {
      save: () => {
        const r = latestRef.current;
        if (splitTab) saveWithFormat(ed, splitTab.path, r);
      },
      inlineEdit: () => latestRef.current.openCmdK(ed),
      quickOpen: () => latestRef.current.onOpenQuickOpen && latestRef.current.onOpenQuickOpen(),
      goToSymbol: () => latestRef.current.onOpenSymbols && latestRef.current.onOpenSymbols(extractSymbolsFromModel(ed.getModel())),
    });
    const d = ed.onDidChangeModelContent(() => {
      const r = latestRef.current;
      if (r.activeTabPath !== splitTab.path && r.onChangeTabContent) {
        r.onChangeTabContent(splitTab.path, modelText(ed));
      }
    });
    return () => {
      try { d.dispose(); } catch (_) {}
      try { ed.dispose(); } catch (_) {}
      splitEditorRef.current = null;
    };
  }, [splitTab?.path, diffMode, hasMonacoHost]); // hasMonacoHost: the Markdown preview or a notebook takes the split's box away (hunt 61)

  // Diff Editor (Git HEAD or Agent Change Review with per-hunk accept/reject!)
  useEffect(() => {
    const container = diffContainerRef.current;
    if (!diffMode || !container || !activeTab) {
      if (diffEditorRef.current) { try { diffEditorRef.current.dispose(); } catch (_) {} diffEditorRef.current = null; }
      return undefined;
    }
    ensureMonaco();
    const typo = normalizeTypography(typography);
    const codeFontSize = typo.monoSize || 13.5;
    const origModel = monaco.editor.createModel(diffOriginal || '', activeTab.language || 'plaintext');
    const modModel = monaco.editor.createModel(activeTab.content || '', activeTab.language || 'plaintext');
    const ded = monaco.editor.createDiffEditor(container, {
      theme: resolveMonacoTheme(theme), // creating an editor sets Monaco's global theme
      automaticLayout: true,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: true,
      wordWrap: 'on',
      readOnly: false,
      fontSize: codeFontSize,
      lineHeight: Math.round(codeFontSize * 1.55),
      fontFamily: resolveMonoFontStack(typo),
      fontLigatures: !!typo.ligatures,
    });
    ded.setModel({ original: origModel, modified: modModel });
    diffEditorRef.current = ded;
    const dDiff = ded.onDidUpdateDiff(() => {
      try { setLineChanges(ded.getLineChanges() || []); } catch (_) {}
    });
    const dMod = modModel.onDidChangeContent(() => {
      onChangeTabContent && onChangeTabContent(activeTab.path, syncTextRef.current ?? modelText(modModel));
    });
    return () => {
      try { dDiff.dispose(); } catch (_) {}
      try { dMod.dispose(); } catch (_) {}
      try { ded.dispose(); } catch (_) {}
      try { origModel.dispose(); } catch (_) {}
      try { modModel.dispose(); } catch (_) {}
      diffEditorRef.current = null;
      setLineChanges([]);
    };
  }, [diffMode, activeTab?.path, diffOriginal]);

  // The file changed on disk while its diff is open (the agent wrote it): show that text. The diff kept the old
  // one, and the next edit or Reject Hunk there wrote the old text over the agent's (hunt 61).
  useEffect(() => {
    const mod = diffMode && diffEditorRef.current ? diffEditorRef.current.getModifiedEditor().getModel() : null;
    if (mod && activeTab && !modelHasText(mod, activeTab.content)) putText(mod, activeTab.content);
  }, [diffMode, activeTab?.content]);

  const navigateHunk = (dir) => {
    const ded = diffEditorRef.current;
    if (!ded || !lineChanges.length) return;
    const nextIdx = (activeHunkIdx + dir + lineChanges.length) % lineChanges.length;
    setActiveHunkIdx(nextIdx);
    const h = lineChanges[nextIdx];
    const line = Math.max(1, h.modifiedStartLineNumber || h.originalStartLineNumber || 1);
    try { ded.getModifiedEditor().revealLineInCenter(line); } catch (_) {}
  };

  const applyHunk = async (hunkIdx, action) => {
    const ded = diffEditorRef.current;
    if (!ded) return;
    const orig = ded.getOriginalEditor().getModel();
    const mod = ded.getModifiedEditor().getModel();
    const changes = ded.getLineChanges() || [];
    const safeIdx = Math.max(0, Math.min(changes.length - 1, hunkIdx));
    const h = changes[safeIdx];
    if (!orig || !mod || !h) return;
    if (action === 'reject') {
      const hasOrig = h.originalEndLineNumber >= h.originalStartLineNumber && h.originalStartLineNumber > 0 && h.originalEndLineNumber > 0;
      const hasMod = h.modifiedEndLineNumber >= h.modifiedStartLineNumber && h.modifiedStartLineNumber > 0 && h.modifiedEndLineNumber > 0;
      const modLines = mod.getLineCount();

      if (!hasOrig && hasMod) {
        // Pure insertion in modified -> delete full modified line block cleanly
        const delRange = h.modifiedEndLineNumber < modLines
          ? new monaco.Range(h.modifiedStartLineNumber, 1, h.modifiedEndLineNumber + 1, 1)
          : h.modifiedStartLineNumber > 1
            ? new monaco.Range(h.modifiedStartLineNumber - 1, mod.getLineMaxColumn(h.modifiedStartLineNumber - 1), h.modifiedEndLineNumber, mod.getLineMaxColumn(h.modifiedEndLineNumber))
            : new monaco.Range(1, 1, h.modifiedEndLineNumber, mod.getLineMaxColumn(h.modifiedEndLineNumber));
        mod.pushEditOperations([], [{ range: delRange, text: '' }], () => null);
      } else if (hasOrig && !hasMod) {
        // Pure deletion in modified -> insert original lines with proper newline
        const origLinesText = orig.getValueInRange(new monaco.Range(h.originalStartLineNumber, 1, h.originalEndLineNumber, orig.getLineMaxColumn(h.originalEndLineNumber)));
        const afterLine = Math.max(0, Math.min(modLines, h.modifiedStartLineNumber));
        if (afterLine === 0 || h.modifiedStartLineNumber <= 1) {
          mod.pushEditOperations([], [{ range: new monaco.Range(1, 1, 1, 1), text: origLinesText + '\n' }], () => null);
        } else {
          const prevCol = mod.getLineMaxColumn(afterLine);
          mod.pushEditOperations([], [{ range: new monaco.Range(afterLine, prevCol, afterLine, prevCol), text: '\n' + origLinesText }], () => null);
        }
      } else if (hasOrig && hasMod) {
        const origText = orig.getValueInRange(new monaco.Range(h.originalStartLineNumber, 1, h.originalEndLineNumber, orig.getLineMaxColumn(h.originalEndLineNumber)));
        const targetRange = new monaco.Range(h.modifiedStartLineNumber, 1, h.modifiedEndLineNumber, mod.getLineMaxColumn(h.modifiedEndLineNumber));
        mod.pushEditOperations([], [{ range: targetRange, text: origText }], () => null);
      }
    } else if (action === 'accept' && activeTab) {
      await onSaveTab(activeTab.path);
      // Saving can re-diff: re-read the hunk instead of trusting the pre-save numbers.
      const h2 = (ded.getLineChanges() || [])[safeIdx];
      if (!h2) return;
      // git applies the patch at the repo root, so the header needs a root-relative path.
      const rel = repoRelPath(repoRoot, activeTab.path) || String(activeTab.relPath || '').replace(/\\/g, '/');
      const fail = (msg) => { try { window.alert(`Could not stage hunk: ${msg}`); } catch (_) {} };
      if (!cwd || !rel) return fail('file is not in a git repository');
      if (!window.autobot?.ideGitStagePatch || !window.autobot?.ideGitFileAtIndex) return fail('staging is unavailable');
      const idx = await window.autobot.ideGitFileAtIndex({ cwd, path: activeTab.path }).catch(() => null);
      if (!idx || !idx.ok || idx.existsInIndex === false) return fail('file is not tracked in the index; stage the file first');
      // The patch must be relative to the INDEX (the apply target), not HEAD.
      const idxLines = splitLines(idx.content).map((l) => l.replace(/\r$/, ''));
      const oS = h2.originalStartLineNumber || 0;
      const oC = h2.originalEndLineNumber >= oS && h2.originalEndLineNumber > 0 && oS > 0 ? (h2.originalEndLineNumber - oS + 1) : 0;
      const mS = h2.modifiedStartLineNumber || 0;
      const mC = h2.modifiedEndLineNumber >= mS && h2.modifiedEndLineNumber > 0 && mS > 0 ? (h2.modifiedEndLineNumber - mS + 1) : 0;
      const origLines = oC ? Array.from({ length: oC }, (_, i) => orig.getLineContent(oS + i)) : [];
      let oldStart; // first removed line, or the line an insertion follows (index coordinates)
      if (idx.content === orig.getValue()) oldStart = oS;
      else if (oC) { oldStart = locateBlock(idxLines, origLines, oS); }
      else if (oS > 0) { const at = locateBlock(idxLines, [orig.getLineContent(oS)], oS); oldStart = at < 0 ? -1 : at; }
      else oldStart = 0;
      if (oldStart < 0) return fail('the staged version differs from this diff; refresh and try again');
      const modLines = mC ? Array.from({ length: mC }, (_, i) => mod.getLineContent(mS + i)) : [];
      const patch = buildHunkPatch({
        rel, indexText: idx.content, oldStart, origLines, newStart: Math.max(0, mS), modLines,
        atEnd: mC > 0 && mS + mC - 1 === mod.getLineCount(), modOpenEnd: mod.getLineContent(mod.getLineCount()) !== '',
      });
      const r = await window.autobot.ideGitStagePatch({ cwd, patch }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      if (!r || !r.ok) return fail((r && r.error) || 'git apply failed');
      // Re-base the diff on the new index so the next hunk's patch applies cleanly.
      const after = await window.autobot.ideGitFileAtIndex({ cwd, path: activeTab.path }).catch(() => null);
      if (after && after.ok && onDiffOriginalChange) onDiffOriginalChange(activeTab.path, after.content || '', `Index \u2194 ${rel}`);
    }
  };

  const acceptInlineEdit = (newText, range) => {
    const ed = editorRef.current;
    const startedOn = inlineEdit && inlineEdit.filePath;
    // Apply to the file Cmd+K was started on, even if the user switched tabs meanwhile.
    const model = startedOn ? monaco.editor.getModel(monaco.Uri.file(startedOn)) : (ed && ed.getModel());
    if (model && !model.isDisposed() && range) {
      const attached = Boolean(ed && ed.getModel() === model);
      if (attached) ed.pushUndoStop();
      model.pushEditOperations([], [{ range, text: newText }], () => null);
      if (attached) ed.pushUndoStop();
      else if (startedOn && onChangeTabContent) onChangeTabContent(startedOn, modelText(model));
    }
    setInlineEdit(null);
    if (ed) ed.focus();
  };

  const breadcrumbs = activeTab
    ? (activeTab.relPath || activeTab.name || '').replace(/\\/g, '/').split('/').filter(Boolean)
    : [];

  return (
    <div className="ide-editor-root">
      <div className="ide-tabs-bar">
        <div className="ide-tabs-scroll" role="tablist" aria-label="Open editors" onWheel={(e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY; }}>
          {tabs.map((t) => (
            <div
              key={t.path}
              className={'ide-tab' + (t.path === activeTabPath ? ' on' : '') + (t.pinned ? ' pinned' : '')}
              role="tab"
              aria-selected={t.path === activeTabPath}
              tabIndex={t.path === activeTabPath ? 0 : -1}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (isActivationKey(e)) { e.preventDefault(); if (onSelectTab) onSelectTab(t.path); } else if (e.key === 'Delete') { e.preventDefault(); if (onCloseTab) onCloseTab(t.path); }
              }}
              onClick={() => onSelectTab && onSelectTab(t.path)}
              onDoubleClick={() => onPinTab && onPinTab(t.path)}
              title={t.path}
            >
              {t.pinned && <span className="ide-tab-pin">📌</span>}
              <AkronFileIcon name={t.name} size={14} />
              <span className="ide-tab-name">{t.name}</span>
              {t.conflict && <span className="ide-tab-conflict" title="Changed on disk since you started editing">changed on disk</span>}
              <button type="button" className={'ide-tab-x' + (t.dirty ? ' dirty' : '')} title={t.dirty ? 'Unsaved changes — close' : 'Close'} aria-label={'Close ' + t.name} onClick={(e) => { e.stopPropagation(); onCloseTab && onCloseTab(t.path); }}>
                <span className="ide-tab-x-dot" aria-hidden="true">●</span><span className="ide-tab-x-cross" aria-hidden="true">×</span>
              </button>
            </div>
          ))}
        </div>
        <div className="ide-editor-tools">
          <button
            type="button"
            className="ide-command-center"
            title={`Command Center (${sc.quickOpen} files, > commands, @ symbols)`}
            onClick={() => (onOpenCommandCenter ? onOpenCommandCenter() : (onOpenQuickOpen && onOpenQuickOpen()))}
          >
            <Icon name="Search" size={11} />
            <span className="ide-cc-label">Search</span>
            <kbd className="ide-cc-kbd">{sc.quickOpen}</kbd>
          </button>
          <button
            type="button"
            className={'ide-mini-action ide-ghost' + (ghostEnabled ? ' accent' : '')}
            title="Toggle AI Tab Ghost Text Autocomplete"
            onClick={onToggleGhost}
          >
            Ghost {ghostEnabled ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            className={'ide-icon-btn' + (minimap ? ' active' : '')}
            title="Toggle Minimap"
            onClick={() => setMinimap((v) => !v)}
          >
            <Icon name="ListBullet" size={13} />
          </button>
          <button
            type="button"
            className={'ide-icon-btn' + (splitTabPath ? ' active' : '')}
            title="Split Editor Right"
            onClick={() => onSetSplitTab && onSetSplitTab(splitTabPath ? null : activeTabPath)}
            disabled={!activeTab}
          >
            <Icon name="ArrowSplitRight" size={13} />
          </button>
          {activeTab && isMarkdownPath(activeTab.path) && !diffMode && (
            <button
              type="button"
              className={'ide-mini-action ide-md-toggle' + (mdPreviewOn ? ' accent' : '')}
              title="Toggle Rendered Markdown Preview"
              onClick={() => setMdPreviewOn((v) => !v)}
            >
              {mdPreviewOn ? 'Editor' : 'Preview'}
            </button>
          )}
          {activeTab && !diffMode && (
            <button
              type="button"
              className="ide-mini-action"
              title={`Open Inline Edit (${sc.inlineEdit})`}
              onClick={() => openCmdK(editorRef.current)}
            >
              {sc.inlineEdit}
            </button>
          )}
          {activeTab && activeTab.dirty && (
            <button type="button" className="ide-primary-btn" title={sc.save} onClick={() => onSaveTab && onSaveTab(activeTab.path)}>
              Save <kbd className="ide-save-key">{sc.save}</kbd>
            </button>
          )}
        </div>
      </div>

      {activeTab && (
        <div className="ide-breadcrumbs">
          {breadcrumbs.map((seg, i) => (
            <span key={i} className="ide-crumb">
              {i > 0 && <span className="ide-crumb-sep">›</span>}
              <span>{seg}</span>
            </span>
          ))}
          {activeSymbol && (
            <button
              type="button"
              className="ide-crumb-sym"
              onClick={() => onOpenSymbols && onOpenSymbols(extractSymbolsFromModel(editorRef.current?.getModel()))}
            >
              › {activeSymbol}
            </button>
          )}
          {diffMode && (
            <div className="ide-diff-controls">
              <span className="ide-diff-label">
                {diffTitle || 'Diff'} ({lineChanges.length ? `${Math.min(activeHunkIdx + 1, lineChanges.length)}/${lineChanges.length}` : '0 hunks'})
              </span>
              {lineChanges.length > 0 && (
                <>
                  <button type="button" className="ide-mini-action" onClick={() => navigateHunk(-1)} title="Previous Hunk">↑</button>
                  <button type="button" className="ide-mini-action" onClick={() => navigateHunk(1)} title="Next Hunk">↓</button>
                  <button type="button" className="ide-mini-action" onClick={() => applyHunk(activeHunkIdx, 'accept')} title="Accept & save active hunk">Accept Hunk</button>
                  <button type="button" className="ide-mini-action" onClick={() => applyHunk(activeHunkIdx, 'reject')} title="Reject active hunk">Reject Hunk</button>
                </>
              )}
              {onRejectAllDiff && (
                <button type="button" className="ide-mini-action" onClick={onRejectAllDiff}>Reject File</button>
              )}
              {onAcceptAllDiff && (
                <button type="button" className="ide-primary-btn" onClick={onAcceptAllDiff}>Accept &amp; Save</button>
              )}
              <button type="button" className="ide-mini-action" onClick={onCloseDiff}>Exit Diff</button>
            </div>
          )}
        </div>
      )}

      <div className="ide-monaco-stage">
        {inlineEdit && (
          <InlineEditWidget
            state={inlineEdit}
            provider={provider}
            orchestrator={orchestrator}
            onAccept={acceptInlineEdit}
            onCancel={() => setInlineEdit(null)}
            Icon={Icon}
          />
        )}
        {!activeTab ? (
          <div className="ide-editor-welcome">
            <div className="ide-welcome-card">
              <div className="ide-welcome-logo" aria-hidden="true"><Logo size={44} /></div>
              <h3>Akron Code IDE</h3>
              <p>Select a file from the Explorer or press <kbd>{sc.quickOpen}</kbd> to Quick Open.</p>
              <div className="ide-welcome-shortcuts">
                <span><kbd>{sc.inlineEdit}</kbd> Inline AI Edit</span>
                <span><kbd>{sc.globalSearch}</kbd> Project Search</span>
                <span><kbd>{sc.goToSymbol}</kbd> Go to Symbol</span>
                <span><kbd>{sc.toggleTerminal}</kbd> Toggle Terminal</span>
              </div>
            </div>
          </div>
        ) : diffMode ? (
          <div ref={diffContainerRef} className="ide-monaco-host" />
        ) : customBody ? (
          customBody
        ) : showMdPreview ? (
          <div className="md doc-preview-md" style={{ padding: '18px 24px', overflow: 'auto', flex: 1, height: '100%' }} dangerouslySetInnerHTML={{ __html: mdPreviewHtml }} />
        ) : (
          <div className={'ide-monaco-split' + (splitTab ? ' dual' : '')}>
            <div ref={editorContainerRef} className="ide-monaco-host" />
            {splitTab && <div ref={splitContainerRef} className="ide-monaco-host ide-split-second" />}
          </div>
        )}
        {hasMonacoHost && !diffMode && <TestGutterBar gutter={testGutter} Icon={Icon} />}
        {ghostEnabled && nextEdit && !diffMode && !customBody && nextEdit.path === activeTabPath && (
          <div className="ide-next-edit-pill" data-testid="ide-next-edit-pill">
            <span>Next Edit @ L{nextEdit.line}: <code>{nextEdit.reason || 'Update reference'}</code></span>
            <span className="ide-next-edit-hint">Tab to jump</span>
            <button type="button" className="ide-primary-btn" onClick={applyNextEdit}>Apply (Alt+])</button>
            <button type="button" className="ide-mini-action" aria-label="Dismiss" title="Dismiss" onClick={() => setNextEdit(null)}>×</button>
          </div>
        )}
      </div>
    </div>
  );
}
