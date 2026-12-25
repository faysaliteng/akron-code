import * as monaco from 'monaco-editor';
import { monacoThemeName } from './extensions/themeConvert.js';
import * as monacoTs from 'monaco-editor/languages/features/typescript/register.js';
// "&url": the worker's own file in dist/assets, not its code as text in this chunk (see workerStart.js).
import editorWorkerUrl from 'monaco-editor/editor/editor.worker.js?worker&url';
import jsonWorkerUrl from 'monaco-editor/language/json/json.worker.js?worker&url';
import cssWorkerUrl from 'monaco-editor/language/css/css.worker.js?worker&url';
import htmlWorkerUrl from 'monaco-editor/language/html/html.worker.js?worker&url';
import tsWorkerUrl from 'monaco-editor/language/typescript/ts.worker.js?worker&url';
import { startWorker } from './workerStart.js';
import { registerLspFeatureProviders } from './lspClient.js';

let initialized = false;
let ghostDisposable = null;
let codeActionDisposable = null;
let fixCommandDisposable = null;
let fixCallbackRef = null;
let lspFeaturesDispose = null;
let lspOpenerDisposable = null;

export function registerFixCommand() {
  if (fixCommandDisposable) return fixCommandDisposable;
  try {
    if (monaco.editor && typeof monaco.editor.registerCommand === 'function') {
      fixCommandDisposable = monaco.editor.registerCommand('akron.fixDiagnostic', (_accessor, arg) => {
        if (typeof fixCallbackRef === 'function') {
          fixCallbackRef(arg || {});
        }
      });
    }
  } catch (_) {}
  return fixCommandDisposable;
}

export function ensureMonaco() {
  if (initialized) return monaco;
  initialized = true;

  self.MonacoEnvironment = {
    getWorker(_moduleId, label) {
      const url = label === 'json' ? jsonWorkerUrl
        : label === 'css' || label === 'scss' || label === 'less' ? cssWorkerUrl
          : label === 'html' || label === 'handlebars' || label === 'razor' ? htmlWorkerUrl
            : label === 'typescript' || label === 'javascript' ? tsWorkerUrl
              : editorWorkerUrl;
      // The build writes classic scripts; the dev server serves modules.
      return startWorker(url, import.meta.env && import.meta.env.DEV ? { name: label, type: 'module' } : { name: label });
    },
  };

  monaco.editor.defineTheme('akron-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6b7280', fontStyle: 'italic' },
      { token: 'keyword', foreground: '34d399' },
      { token: 'string', foreground: 'a7f3d0' },
      { token: 'number', foreground: 'fbbf24' },
      { token: 'type', foreground: '60a5fa' },
    ],
    colors: {
      'editor.background': '#131316',
      'editor.foreground': '#e4e4ea',
      'editor.lineHighlightBackground': '#1c1c22',
      'editorLineNumber.foreground': '#52525b',
      'editorLineNumber.activeForeground': '#a7f3d0',
      'editorCursor.foreground': '#10b981',
      'editor.selectionBackground': '#10b98133',
      'editor.inactiveSelectionBackground': '#10b9811a',
      'editorGutter.background': '#131316',
      'editorWidget.background': '#18181c',
      'editorWidget.border': '#2e2e36',
      'diffEditor.insertedTextBackground': '#10b98122',
      'diffEditor.removedTextBackground': '#ef444424',
    },
  });

  monaco.editor.defineTheme('akron-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6b7280', fontStyle: 'italic' },
      { token: 'keyword', foreground: '047857' },
      { token: 'string', foreground: '065f46' },
      { token: 'number', foreground: 'b45309' },
      { token: 'type', foreground: '1d4ed8' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#18181b',
      'editor.lineHighlightBackground': '#f4f4f6',
      'editorLineNumber.foreground': '#a1a1aa',
      'editorLineNumber.activeForeground': '#047857',
      'editorCursor.foreground': '#059669',
      'editor.selectionBackground': '#05966926',
      'editorGutter.background': '#fafafa',
      'editorWidget.background': '#f8f8fa',
      'editorWidget.border': '#e4e4e7',
      'diffEditor.insertedTextBackground': '#16a34a1f',
      'diffEditor.removedTextBackground': '#dc26261f',
    },
  });

  const tsNs = monacoTs || (monaco.languages && monaco.languages.typescript);
  if (tsNs && tsNs.ScriptTarget && tsNs.typescriptDefaults) {
    const tsOpts = {
      target: tsNs.ScriptTarget.ESNext,
      module: tsNs.ModuleKind.ESNext,
      moduleResolution: tsNs.ModuleResolutionKind.NodeJs,
      jsx: tsNs.JsxEmit.ReactJSX,
      allowNonTsExtensions: true,
      allowJs: true,
      checkJs: false,
      esModuleInterop: true,
    };
    tsNs.typescriptDefaults.setCompilerOptions(tsOpts);
    tsNs.javascriptDefaults.setCompilerOptions(tsOpts);
    // The in-browser TS worker only sees open files (no node_modules / tsconfig), so
    // "cannot find module", missing-declaration and JSX-runtime errors are noise.
    const diagnosticCodesToIgnore = [2307, 2792, 2875, 7016];
    tsNs.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false, diagnosticCodesToIgnore });
    tsNs.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false, diagnosticCodesToIgnore });
  }

  registerFixCommand();

  return monaco;
}

// Extension color themes (src/ide/extensions): the one picked in Extensions → Color Theme wins over Akron's light/dark.
const extThemes = new Set();
export function markExtThemeDefined(name) { extThemes.add(name); }

/** The Monaco theme to use: the extension theme picked in Extensions, else Akron's light/dark. */
export function resolveMonacoTheme(theme) {
  let pref = '';
  try { pref = localStorage.getItem('autobot:ideColorTheme') || ''; } catch (_) {}
  const extName = pref ? monacoThemeName(pref) : '';
  return extName && extThemes.has(extName) ? extName : (theme === 'light' ? 'akron-light' : 'akron-dark');
}

export function setMonacoTheme(theme) {
  ensureMonaco();
  monaco.editor.setTheme(resolveMonacoTheme(theme));
}

let ghostAcceptRef = null;
let ghostAcceptCmd = null;
/**
 * Inline ghost-text provider. `fetchCompletionFn(model, position, token)` returns the
 * text to insert at the cursor. opts.debounceMs (default 420) coalesces keystrokes;
 * opts.onAccept({ model, position, insertText }) runs when the user accepts with Tab.
 */
export function registerGhostTextProvider(fetchCompletionFn, opts = {}) {
  ensureMonaco();
  if (ghostDisposable) { try { ghostDisposable.dispose(); } catch (_) {} ghostDisposable = null; }
  if (typeof fetchCompletionFn !== 'function') return () => {};
  const debounceMs = opts && opts.debounceMs != null ? Math.max(0, Number(opts.debounceMs) || 0) : 420;
  ghostAcceptRef = opts && typeof opts.onAccept === 'function' ? opts.onAccept : null;
  if (!ghostAcceptCmd) {
    try {
      if (monaco.editor && typeof monaco.editor.registerCommand === 'function') {
        ghostAcceptCmd = monaco.editor.registerCommand('akron.ghostAccepted', (_accessor, arg) => {
          if (typeof ghostAcceptRef === 'function') { try { ghostAcceptRef(arg || {}); } catch (_) {} }
        });
      }
    } catch (_) {}
  }
  let timer = null;
  ghostDisposable = monaco.languages.registerInlineCompletionsProvider('*', {
    provideInlineCompletions(model, position, _context, token) {
      return new Promise((resolve) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(async () => {
          if (token.isCancellationRequested) return resolve({ items: [] });
          try {
            const insertText = await fetchCompletionFn(model, position, token);
            if (!insertText || token.isCancellationRequested) return resolve({ items: [] });
            const item = {
              insertText,
              range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column),
            };
            if (ghostAcceptCmd) {
              item.command = {
                id: 'akron.ghostAccepted',
                title: 'Accepted',
                arguments: [{ uri: model.uri.toString(), lineNumber: position.lineNumber, column: position.column, insertText }],
              };
            }
            resolve({ items: [item] });
          } catch (_) {
            resolve({ items: [] });
          }
        }, debounceMs);
      });
    },
    freeInlineCompletions() {},
    disposeInlineCompletions() {},
  });
  return () => {
    if (ghostDisposable) { try { ghostDisposable.dispose(); } catch (_) {} ghostDisposable = null; }
    ghostAcceptRef = null;
  };
}

export function registerFixWithAkronAction(onFixCallback) {
  ensureMonaco();
  registerFixCommand();
  fixCallbackRef = typeof onFixCallback === 'function' ? onFixCallback : null;
  if (codeActionDisposable) { try { codeActionDisposable.dispose(); } catch (_) {} codeActionDisposable = null; }
  if (typeof onFixCallback !== 'function') return () => {};
  const cmdId = 'akron.fixDiagnostic';
  codeActionDisposable = monaco.languages.registerCodeActionProvider('*', {
    provideCodeActions(model, range, context) {
      const markers = (context && context.markers) || [];
      if (!markers.length) return { actions: [], dispose: () => {} };
      const top = markers[0];
      const payload = { model, range, markers, primary: top, uri: model.uri.toString(), file: model.uri.fsPath || model.uri.path || '' };
      return {
        actions: [{
          title: '✦ Fix with Akron Code',
          kind: 'quickfix',
          isPreferred: true,
          diagnostics: markers,
          run: () => onFixCallback(payload),
          command: { id: cmdId, title: 'Fix with Akron Code', arguments: [payload] },
        }],
        dispose: () => {},
      };
    },
  });
  return () => {
    fixCallbackRef = null;
    if (codeActionDisposable) { try { codeActionDisposable.dispose(); } catch (_) {} codeActionDisposable = null; }
  };
}

export function registerLspBridgeProviders(getCwdAndLang) {
  ensureMonaco();
  if (lspFeaturesDispose) { try { lspFeaturesDispose(); } catch (_) {} lspFeaturesDispose = null; }
  if (lspOpenerDisposable) { try { lspOpenerDisposable.dispose(); } catch (_) {} lspOpenerDisposable = null; }
  if (typeof getCwdAndLang !== 'function') return () => {};

  // lsp.js builds the document URI from `params.file`, so send the tab's own path
  // (uri.fsPath lowercases the Windows drive letter).
  const filePathOf = (ctx, uri) => (ctx && typeof ctx.pathForUri === 'function' && ctx.pathForUri(uri)) || uri.fsPath || uri.path || '';

  // Completion, hover, signature help, definition, references, symbols, formatting,
  // rename and diagnostics for every registry language (src/ide/lspClient.js).
  lspFeaturesDispose = registerLspFeatureProviders(getCwdAndLang);

  // Cross-file go-to-definition (F12 / Cmd-click, not Cmd-hover): open the target as a tab.
  if (typeof monaco.editor.registerEditorOpener === 'function') {
    lspOpenerDisposable = monaco.editor.registerEditorOpener({
      openCodeEditor(source, resource, selectionOrPosition) {
        try {
          if (!resource || resource.scheme !== 'file') return false;
          const cur = source && source.getModel && source.getModel();
          if (cur && cur.uri.toString() === resource.toString()) return false;
          const ctx = getCwdAndLang(null) || {};
          if (typeof ctx.onOpenLocation !== 'function') return false;
          const sp = selectionOrPosition || null;
          const line = sp ? (sp.startLineNumber || sp.lineNumber || null) : null;
          const col = sp ? (sp.startColumn || sp.column || 1) : 1;
          ctx.onOpenLocation(filePathOf(ctx, resource), line, col);
          return true;
        } catch (_) {
          return false;
        }
      },
    });
  }

  return () => {
    if (lspFeaturesDispose) { try { lspFeaturesDispose(); } catch (_) {} lspFeaturesDispose = null; }
    if (lspOpenerDisposable) { try { lspOpenerDisposable.dispose(); } catch (_) {} lspOpenerDisposable = null; }
  };
}

export { monaco };
