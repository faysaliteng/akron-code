// Monaco <-> language-server bridge for every language in electron/ide/lsp-registry.js.
// Providers are registered for '*'; the main process picks the server from the file
// (extension / name) and the Monaco language id, and answers { available: false } fast
// when none is installed. Features: completion (+ completionItem/resolve), hover,
// signature help, definition, references, document symbols, formatting, rename and
// diagnostics squiggles. Installing a server is only ever a user action (palette command
// "Language Server: Install for Current File", or Settings → Runtimes).
import * as monaco from 'monaco-editor';
import { tf } from '../i18n-dom.js';

// Files Monaco's own workers already cover: LSP completion / outline / formatting would
// duplicate them, so those three defer to the built-ins there (hover, definition,
// references and diagnostics still come from the server when one runs).
const BUILTIN_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc', '.css', '.scss', '.less', '.html', '.htm']);
const MISS_TTL_MS = 20000;
const MARKER_OWNER = 'lsp';

const COMPLETION_KIND_NAMES = [null, 'Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter'];
const MONACO_COMMANDS = new Set(['editor.action.triggerSuggest', 'editor.action.triggerParameterHints']);

const api = () => (typeof window !== 'undefined' ? window.autobot : null) || {};

function extOf(p) {
  const m = /(\.[^./\\]+)$/.exec(String(p || '').toLowerCase());
  return m ? m[1] : '';
}

export function toLspPos(pos) {
  return { line: Math.max(0, pos.lineNumber - 1), character: Math.max(0, pos.column - 1) };
}

export function toMonacoRange(r) {
  if (!r || !r.start || !r.end) return null;
  return new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
}

function toTextEdit(e) {
  return { range: toMonacoRange(e.range), text: String(e.newText || '') };
}

function markdown(doc) {
  if (!doc) return undefined;
  if (typeof doc === 'string') return doc;
  if (doc.kind === 'markdown') return { value: String(doc.value || '') };
  return String(doc.value || '');
}

export function mapCompletionKind(kind) {
  const K = monaco.languages.CompletionItemKind;
  const name = COMPLETION_KIND_NAMES[kind] || 'Text';
  return K[name] !== undefined ? K[name] : K.Text;
}

export function mapSeverity(sev) {
  const S = monaco.MarkerSeverity;
  if (sev === 1) return S.Error;
  if (sev === 2) return S.Warning;
  if (sev === 3) return S.Info;
  if (sev === 4) return S.Hint;
  return S.Error;
}

export function toMarker(d) {
  const r = d.range || {};
  const s = r.start || { line: 0, character: 0 };
  const e = r.end || s;
  const code = d.code === undefined || d.code === null ? undefined
    : (d.codeDescription && d.codeDescription.href ? { value: String(d.code), target: monaco.Uri.parse(d.codeDescription.href) } : String(d.code));
  return {
    severity: mapSeverity(d.severity),
    message: String(d.message || 'LSP diagnostic'),
    source: d.source || undefined,
    code,
    startLineNumber: s.line + 1,
    startColumn: s.character + 1,
    endLineNumber: e.line + 1,
    endColumn: Math.max(e.character + 1, e.line === s.line ? s.character + 2 : 1),
    tags: Array.isArray(d.tags) ? d.tags.filter((t) => t === 1 || t === 2) : undefined,
  };
}

function toCompletionItem(item, model, position, ctxInfo) {
  const word = model.getWordUntilPosition(position);
  let range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
  let insertText = item.insertText || item.label;
  const te = item.textEdit;
  if (te) {
    insertText = te.newText;
    if (te.range) range = toMonacoRange(te.range);
    else if (te.insert && te.replace) range = { insert: toMonacoRange(te.insert), replace: toMonacoRange(te.replace) };
  }
  const label = item.labelDetails ? { label: item.label, detail: item.labelDetails.detail, description: item.labelDetails.description } : item.label;
  const out = {
    label,
    kind: mapCompletionKind(item.kind),
    detail: item.detail || undefined,
    documentation: markdown(item.documentation),
    insertText: String(insertText == null ? '' : insertText),
    range,
    sortText: item.sortText,
    filterText: item.filterText,
    preselect: !!item.preselect,
    commitCharacters: item.commitCharacters,
    tags: (item.deprecated || (Array.isArray(item.tags) && item.tags.includes(1))) ? [monaco.languages.CompletionItemTag.Deprecated] : undefined,
    additionalTextEdits: Array.isArray(item.additionalTextEdits) ? item.additionalTextEdits.map(toTextEdit) : undefined,
    __akronLsp: { raw: item, ...ctxInfo },
  };
  if (item.insertTextFormat === 2) out.insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
  if (item.command && MONACO_COMMANDS.has(item.command.command)) out.command = { id: item.command.command, title: item.command.title || '' };
  return out;
}

function toDocumentSymbol(s) {
  const kind = Math.max(0, (s.kind || 13) - 1); // LSP SymbolKind is 1-based, Monaco's 0-based
  if (s.location) {
    const range = toMonacoRange(s.location.range);
    return { name: s.name, detail: s.containerName || '', kind, tags: [], range, selectionRange: range, containerName: s.containerName };
  }
  return {
    name: s.name,
    detail: s.detail || '',
    kind,
    tags: [],
    range: toMonacoRange(s.range),
    selectionRange: toMonacoRange(s.selectionRange || s.range),
    children: Array.isArray(s.children) ? s.children.map(toDocumentSymbol) : undefined,
  };
}

function toLocations(raw) {
  const locs = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  return locs
    .filter((l) => l && (l.uri || l.targetUri) && (l.range || l.targetSelectionRange))
    .map((l) => ({ uri: monaco.Uri.parse(l.targetUri || l.uri), range: toMonacoRange(l.targetSelectionRange || l.range) }));
}

/** Apply LSP TextEdits to a string (for files that are not open in Monaco). */
// Decide whether a closed file read by ideReadFile can be safely rewritten after an LSP rename.
// Skips binary / too-large (content is '') / read-only / failed reads; otherwise returns the
// encoding + expected hash/mtime/size to pass back so the write keeps the encoding and refuses
// to clobber a concurrent change.
export function planDiskRenameWrite(rf) {
  if (!rf || !rf.ok) return { skip: 'unreadable' };
  if (rf.binary) return { skip: 'binary file' };
  if (rf.tooLarge) return { skip: 'file too large' };
  if (rf.readOnly || rf.readOnlyFile) return { skip: 'read-only file' };
  if (typeof rf.content !== 'string') return { skip: 'unreadable' };
  const guard = {};
  if (rf.encoding) guard.encoding = rf.encoding;
  if (rf.hash) guard.expectedHash = rf.hash;
  if (Number.isFinite(rf.mtimeMs)) guard.expectedMtimeMs = rf.mtimeMs;
  if (Number.isFinite(rf.size)) guard.expectedSize = rf.size;
  return { skip: null, guard };
}

export function applyTextEdits(text, edits) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const offset = (p) => Math.min(text.length, (lineStarts[p.line] ?? text.length) + p.character);
  const sorted = [...edits].sort((a, b) => offset(b.range.start) - offset(a.range.start));
  let out = text;
  for (const e of sorted) out = out.slice(0, offset(e.range.start)) + String(e.newText || '') + out.slice(offset(e.range.end));
  return out;
}

function workspaceEditGroups(we) {
  const groups = new Map(); // uri -> TextEdit[]
  const add = (uri, edits) => { if (uri && Array.isArray(edits)) groups.set(uri, [...(groups.get(uri) || []), ...edits]); };
  if (we && we.changes) for (const [uri, edits] of Object.entries(we.changes)) add(uri, edits);
  if (we && Array.isArray(we.documentChanges)) {
    for (const dc of we.documentChanges) if (dc && dc.textDocument && dc.edits) add(dc.textDocument.uri, dc.edits);
  }
  return groups;
}

let disposables = [];
let diagUnsub = null;
let modelCreateSub = null;
const latestDiags = new Map(); // uri string -> markers
const missMap = new Map(); // `${cwd}|${lang}|${ext}` -> { until, info }
const syncedVersion = new Map(); // uri string -> model version id the server has
const notifiedMissing = new Set();
let commandsOwned = [];

function disposeAll() {
  for (const d of disposables) { try { d.dispose(); } catch (_) {} }
  disposables = [];
  if (diagUnsub) { try { diagUnsub(); } catch (_) {} diagUnsub = null; }
  if (modelCreateSub) { try { modelCreateSub.dispose(); } catch (_) {} modelCreateSub = null; }
  for (const m of monaco.editor.getModels()) { try { monaco.editor.setModelMarkers(m, MARKER_OWNER, []); } catch (_) {} }
  latestDiags.clear();
  syncedVersion.clear();
  if (typeof window !== 'undefined' && Array.isArray(window.__akronIdeCommands) && commandsOwned.length) {
    window.__akronIdeCommands = window.__akronIdeCommands.filter((c) => !commandsOwned.includes(c));
    try { window.dispatchEvent(new Event('akron:ide-commands-changed')); } catch (_) {}
  }
  commandsOwned = [];
}

/**
 * Register every LSP-backed Monaco provider. getCtx(model|null) -> { cwd, pathForUri, onOpenLocation, notify }.
 * Returns a dispose function.
 */
export function registerLspFeatureProviders(getCtx) {
  disposeAll();
  if (typeof getCtx !== 'function') return () => {};

  const filePathOf = (ctx, uri) => (ctx && typeof ctx.pathForUri === 'function' && ctx.pathForUri(uri)) || uri.fsPath || uri.path || '';
  const notify = (ctx, msg) => {
    if (ctx && typeof ctx.notify === 'function') ctx.notify(msg);
    else console.info('[lsp]', msg);
  };

  async function call(model, method, extra = {}, { builtinSkip = false } = {}) {
    const a = api();
    if (!a.ideLspRequest || !model || model.isDisposed?.() || model.uri.scheme !== 'file') return null;
    const ctx = getCtx(model) || {};
    if (!ctx.cwd) return null;
    const file = filePathOf(ctx, model.uri);
    if (builtinSkip && BUILTIN_EXTS.has(extOf(file))) return null;
    const language = model.getLanguageId();
    const mk = `${ctx.cwd}|${language}|${extOf(file)}`;
    const miss = missMap.get(mk);
    if (miss && miss.until > Date.now()) return null;
    const uriKey = model.uri.toString();
    const send = async (withText) => {
      const params = { file, textDocument: { uri: uriKey }, ...extra };
      const ver = model.getVersionId();
      if (withText || syncedVersion.get(uriKey) !== ver) params.syncText = model.getValue();
      const res = await a.ideLspRequest({ cwd: ctx.cwd, language, method, params });
      if (res && res.ok && params.syncText !== undefined) syncedVersion.set(uriKey, ver);
      return res;
    };
    try {
      let res = await send(false);
      if (res && res.needsSync) res = await send(true);
      if (!res) return null;
      if (res.available === false) {
        // Its server is being fetched (the status bar shows it): asked again shortly.
        if (res.fetching) { missMap.set(mk, { until: Date.now() + 2000, info: res }); return null; }
        missMap.set(mk, { until: Date.now() + MISS_TTL_MS, info: res });
        if (res.missing && res.langId && !notifiedMissing.has(res.langId)) {
          notifiedMissing.add(res.langId);
          // A server Akron can install itself (from npm, into ~/.autobot/lsp-servers)
          // is installed the first time a file needs it: the user opened a Python file
          // to work on it, not to read instructions. Others still get the hint.
          if (res.missing.installable && res.missing.serverId && a.ideLspInstall) {
            notify(ctx, tf('Setting up {name} for {lang} files…', { name: res.missing.name, lang: res.langId }));
            a.ideLspInstall({ serverId: res.missing.serverId }).then((r) => {
              missMap.clear();
              if (r && r.ok) notify(ctx, tf('{name} is ready for {lang} files.', { name: res.missing.name, lang: res.langId }));
              else { notifiedMissing.delete(res.langId); notify(ctx, tf('Could not set up {name}: {error}. Try "Language Server: Install for Current File".', { name: res.missing.name, error: (r && r.error) || tf('unknown error') })); }
            }).catch(() => { notifiedMissing.delete(res.langId); });
          } else {
            notify(ctx, tf('No {name} found for {lang} files.', { name: res.missing.name, lang: res.langId }) + ' ' + (res.missing.install ? tf('Install it with: {command}', { command: res.missing.install }) : tf('Run "Language Server: Install for Current File" from the command palette.')));
          }
        }
        return null;
      }
      return res.ok ? res.result : null;
    } catch (_) {
      return null;
    }
  }

  const reg = (d) => { if (d) disposables.push(d); };

  reg(monaco.languages.registerCompletionItemProvider('*', {
    triggerCharacters: ['.', ':', '<', '"', "'", '/', '@', '$', '>', '#'],
    async provideCompletionItems(model, position, context) {
      const lspContext = context && context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter && context.triggerCharacter
        ? { triggerKind: 2, triggerCharacter: context.triggerCharacter }
        : { triggerKind: context && context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerForIncompleteCompletions ? 3 : 1 };
      const r = await call(model, 'textDocument/completion', { position: toLspPos(position), context: lspContext }, { builtinSkip: true });
      if (!r) return { suggestions: [] };
      const items = Array.isArray(r) ? r : (r.items || []);
      const ctx = getCtx(model) || {};
      const info = { cwd: ctx.cwd, language: model.getLanguageId(), file: filePathOf(ctx, model.uri) };
      return { suggestions: items.slice(0, 2000).map((it) => toCompletionItem(it, model, position, info)), incomplete: !Array.isArray(r) && !!r.isIncomplete };
    },
    async resolveCompletionItem(item) {
      const meta = item && item.__akronLsp;
      const a = api();
      if (!meta || !a.ideLspRequest) return item;
      try {
        const res = await a.ideLspRequest({ cwd: meta.cwd, language: meta.language, method: 'completionItem/resolve', params: { ...meta.raw, file: meta.file } });
        const r = res && res.ok && res.result;
        if (!r || res.unsupported) return item;
        if (r.detail) item.detail = r.detail;
        if (r.documentation) item.documentation = markdown(r.documentation);
        if (Array.isArray(r.additionalTextEdits) && r.additionalTextEdits.length) item.additionalTextEdits = r.additionalTextEdits.map(toTextEdit);
      } catch (_) {}
      return item;
    },
  }));

  reg(monaco.languages.registerHoverProvider('*', {
    async provideHover(model, position) {
      const r = await call(model, 'textDocument/hover', { position: toLspPos(position) });
      if (!r || !r.contents) return null;
      const contents = Array.isArray(r.contents) ? r.contents : [r.contents];
      const md = contents
        .map((c) => {
          if (typeof c === 'string') return { value: c };
          if (c && c.language) return { value: '```' + c.language + '\n' + String(c.value || '') + '\n```' };
          return { value: String((c && c.value) || '') };
        })
        .filter((c) => c.value);
      if (!md.length) return null;
      const range = r.range ? toMonacoRange(r.range) : undefined;
      return range ? { contents: md, range } : { contents: md };
    },
  }));

  reg(monaco.languages.registerSignatureHelpProvider('*', {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [')'],
    async provideSignatureHelp(model, position) {
      const r = await call(model, 'textDocument/signatureHelp', { position: toLspPos(position) }, { builtinSkip: true });
      if (!r || !Array.isArray(r.signatures) || !r.signatures.length) return null;
      return {
        value: {
          signatures: r.signatures.map((s) => ({
            label: s.label,
            documentation: markdown(s.documentation),
            parameters: (s.parameters || []).map((p) => ({ label: p.label, documentation: markdown(p.documentation) })),
            activeParameter: s.activeParameter,
          })),
          activeSignature: r.activeSignature || 0,
          activeParameter: r.activeParameter || 0,
        },
        dispose() {},
      };
    },
  }));

  reg(monaco.languages.registerDefinitionProvider('*', {
    async provideDefinition(model, position) {
      const mapped = toLocations(await call(model, 'textDocument/definition', { position: toLspPos(position) }));
      return mapped.length ? mapped : null;
    },
  }));

  reg(monaco.languages.registerReferenceProvider('*', {
    async provideReferences(model, position, context) {
      const mapped = toLocations(await call(model, 'textDocument/references', {
        position: toLspPos(position),
        context: { includeDeclaration: !context || context.includeDeclaration !== false },
      }));
      return mapped.length ? mapped : null;
    },
  }));

  reg(monaco.languages.registerDocumentSymbolProvider('*', {
    displayName: 'Language Server',
    async provideDocumentSymbols(model) {
      const r = await call(model, 'textDocument/documentSymbol', {}, { builtinSkip: true });
      return Array.isArray(r) ? r.map(toDocumentSymbol).filter((s) => s.range) : null;
    },
  }));

  reg(monaco.languages.registerDocumentFormattingEditProvider('*', {
    displayName: 'Language Server',
    async provideDocumentFormattingEdits(model, options) {
      const r = await call(model, 'textDocument/formatting', { options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } }, { builtinSkip: true });
      return Array.isArray(r) ? r.map(toTextEdit) : null;
    },
  }));

  reg(monaco.languages.registerDocumentRangeFormattingEditProvider('*', {
    displayName: 'Language Server',
    async provideDocumentRangeFormattingEdits(model, range, options) {
      const r = await call(model, 'textDocument/rangeFormatting', {
        range: { start: toLspPos({ lineNumber: range.startLineNumber, column: range.startColumn }), end: toLspPos({ lineNumber: range.endLineNumber, column: range.endColumn }) },
        options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
      }, { builtinSkip: true });
      return Array.isArray(r) ? r.map(toTextEdit) : null;
    },
  }));

  reg(monaco.languages.registerRenameProvider('*', {
    async resolveRenameLocation(model, position) {
      const r = await call(model, 'textDocument/prepareRename', { position: toLspPos(position) });
      const word = model.getWordAtPosition(position);
      if (r && r.range) return { range: toMonacoRange(r.range), text: r.placeholder || model.getValueInRange(toMonacoRange(r.range)) };
      if (r && r.start) { const rg = toMonacoRange(r); return { range: rg, text: model.getValueInRange(rg) }; }
      if (!word) return { range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column), text: '', rejectReason: 'Nothing to rename here' };
      return { range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn), text: word.word };
    },
    async provideRenameEdits(model, position, newName) {
      const we = await call(model, 'textDocument/rename', { position: toLspPos(position), newName });
      if (!we) return { edits: [], rejectReason: 'No language server rename result for this symbol' };
      const edits = [];
      const a = api();
      const diskWrites = [];
      const skippedFiles = [];
      for (const [uriStr, list] of workspaceEditGroups(we)) {
        const uri = monaco.Uri.parse(uriStr);
        const m = monaco.editor.getModel(uri);
        if (m) {
          for (const e of list) edits.push({ resource: m.uri, textEdit: toTextEdit(e), versionId: undefined });
        } else if (uri.scheme === 'file' && a.ideReadFile && a.ideWriteFile) {
          // Not open in an editor: edit the file on disk (the watcher refreshes the tree / tabs).
          diskWrites.push((async () => {
            const rf = await a.ideReadFile({ path: uri.fsPath });
            const plan = planDiskRenameWrite(rf);
            if (plan.skip) { skippedFiles.push({ path: uri.fsPath, reason: plan.skip }); return; }
            const wr = await a.ideWriteFile({ path: rf.path || uri.fsPath, content: applyTextEdits(rf.content, list), ...plan.guard });
            if (!wr || wr.ok === false) skippedFiles.push({ path: uri.fsPath, reason: (wr && (wr.conflict ? 'changed on disk' : wr.error)) || 'write failed' });
          })());
        }
      }
      await Promise.all(diskWrites.map((p) => p.catch((e) => { skippedFiles.push({ path: '?', reason: (e && e.message) || 'error' }); })));
      if (skippedFiles.length) {
        try { console.warn('[lsp] rename skipped files:', skippedFiles.map((s) => `${s.path} (${s.reason})`).join(', ')); } catch (_) {}
        try { if (typeof window !== 'undefined' && window.dispatchEvent) window.dispatchEvent(new CustomEvent('akron:lsp-rename-skipped', { detail: { files: skippedFiles } })); } catch (_) {}
      }
      return { edits };
    },
  }));

  // Diagnostics squiggles for open models (the Problems panel gets the same events from IdeWorkbench).
  const applyMarkers = (model) => {
    if (!model || model.uri.scheme !== 'file') return;
    const markers = latestDiags.get(model.uri.toString());
    if (markers) monaco.editor.setModelMarkers(model, MARKER_OWNER, markers);
  };
  if (api().onIdeLspDiagnostics) {
    diagUnsub = api().onIdeLspDiagnostics((evt) => {
      if (!evt || (!evt.uri && !evt.file)) return;
      let uri;
      try { uri = evt.file ? monaco.Uri.file(evt.file) : monaco.Uri.parse(evt.uri); } catch (_) { return; }
      const markers = (evt.diagnostics || []).slice(0, 500).map(toMarker);
      latestDiags.set(uri.toString(), markers);
      applyMarkers(monaco.editor.getModel(uri));
    });
  }
  modelCreateSub = monaco.editor.onDidCreateModel(applyMarkers);

  // Command palette entries (explicit user actions only).
  const activeModel = () => {
    const eds = monaco.editor.getEditors ? monaco.editor.getEditors() : [];
    const ed = eds.find((e) => e.hasTextFocus && e.hasTextFocus()) || eds.find((e) => e.getModel && e.getModel()) || null;
    return ed ? ed.getModel() : null;
  };
  const commands = [
    {
      id: 'akron.lsp.installForFile',
      title: 'Language Server: Install for Current File',
      run: async () => {
        const a = api();
        const model = activeModel();
        const ctx = getCtx(model) || {};
        if (!model || !ctx.cwd || !a.ideLspEnsure) return notify(ctx, tf('Open a file first.'));
        const file = filePathOf(ctx, model.uri);
        const st = await a.ideLspEnsure({ cwd: ctx.cwd, language: model.getLanguageId(), file });
        if (st && st.available) return notify(ctx, tf('Language server already running for {lang} ({server}).', { lang: st.langId || model.getLanguageId(), server: st.serverId || st.binary || 'ready' }));
        const miss = st && st.missing;
        if (!miss) return notify(ctx, tf('No language server is registered for {lang} files.', { lang: model.getLanguageId() }));
        if (!miss.installable) return notify(ctx, `${miss.name}: ${miss.install}${miss.url ? ' — ' + miss.url : ''}`);
        if (!window.confirm(tf('Install {name}?', { name: miss.name }) + '\n\n' + tf('Akron will run:') + '\n' + miss.install)) return undefined;
        notify(ctx, tf('Installing {name}…', { name: miss.name }));
        const res = await a.ideLspInstall({ serverId: miss.serverId });
        missMap.clear();
        notifiedMissing.delete(st.langId);
        return notify(ctx, res && res.ok ? tf('Installed {name} ({path}). It starts with the next request.', { name: miss.name, path: res.path || 'ready' }) : tf('Install failed: {error}', { error: (res && res.error) || tf('unknown error') }));
      },
    },
    {
      id: 'akron.lsp.restart',
      title: 'Language Server: Restart All',
      run: async () => {
        const ctx = getCtx(null) || {};
        await api().ideLspRestart?.({});
        missMap.clear();
        syncedVersion.clear();
        notify(ctx, tf('Language servers restarted; they start again on the next request.'));
      },
    },
    {
      id: 'akron.lsp.status',
      title: 'Language Server: Show Status',
      run: async () => {
        const ctx = getCtx(null) || {};
        const r = await api().ideLspServers?.({ cwd: ctx.cwd });
        const list = (r && r.servers) || [];
        const installed = list.filter((s) => s.installed);
        notify(ctx, installed.length
          ? tf('Language servers: {list}. {n} more available to install.', { list: installed.map((s) => `${s.name}${s.running ? ' ' + tf('(running)') : ''}`).join(', '), n: list.length - installed.length })
          : tf('No language servers installed yet ({n} available). Use "Language Server: Install for Current File".', { n: list.length }));
      },
    },
  ];
  if (typeof window !== 'undefined') {
    if (!Array.isArray(window.__akronIdeCommands)) window.__akronIdeCommands = [];
    window.__akronIdeCommands.push(...commands);
    commandsOwned = commands;
    try { window.dispatchEvent(new Event('akron:ide-commands-changed')); } catch (_) {}
  }

  return disposeAll;
}
