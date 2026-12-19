// Applies enabled IDE extensions (electron/ide-extensions.js) to Monaco:
//  - VS Code color themes  -> monaco.editor.defineTheme (colors + token rules)
//  - VS Code snippets      -> completion items (snippet syntax is the same)
//  - language definitions  -> monaco.languages.register + language configuration
//                             (language-configuration.json, see languageConfig.js)
//  - TextMate grammars     -> tokens providers (textmate.js), incl. injections
//  - file icon themes      -> icons in the Explorer (iconTheme.js; images via IPC)
//  - commands              -> Command Palette entries marked "needs extension host"
//  - settings              -> values via akron.getConfiguration()
//  - Akron extension code  -> ES module with activate(akron), when allowed
// Reload re-applies everything and disposes what the previous load registered.

import { monaco, ensureMonaco } from '../monacoSetup.js';
import { vscodeThemeToMonaco, monacoThemeName } from './themeConvert.js';
import { markExtThemeDefined } from '../monacoSetup.js';
import { toLanguageConfiguration } from './languageConfig.js';
import { resolveIconId, languageIdFor } from './iconTheme.js';

export { vscodeThemeToMonaco };

const THEME_KEY = 'autobot:ideColorTheme';
let disposables = [];
let cleanups = [];
let state = { themes: [], iconThemes: [], errors: [], commands: [] };
let extSettings = {};
const listeners = new Set();

export function getIdeExtensionState() { return state; }
/** Keep akron.getConfiguration() current after the Extensions view changes a setting. */
export function setExtensionSettingLocal(key, value) { extSettings = { ...extSettings, [key]: value }; }
export function onIdeExtensionsChanged(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of listeners) { try { fn(state); } catch (_) {} } }

export function getPreferredIdeTheme() {
  try { return localStorage.getItem(THEME_KEY) || ''; } catch (_) { return ''; }
}

/** Pick a color theme ('' = Akron's own, following the app's light/dark). */
export function setPreferredIdeTheme(id, appTheme = 'dark') {
  try { if (id) localStorage.setItem(THEME_KEY, id); else localStorage.removeItem(THEME_KEY); } catch (_) {}
  applyPreferredTheme(appTheme);
  emit();
}

/**
 * Show a color theme in the editor without choosing it (hovering the Color Theme list): nothing is
 * saved and no listener runs, so leaving the list restores the chosen one with applyPreferredTheme.
 */
export function previewIdeTheme(id, appTheme = 'dark') {
  return applyIdeTheme(id, appTheme);
}

export function applyPreferredTheme(appTheme = 'dark') {
  return applyIdeTheme(getPreferredIdeTheme(), appTheme);
}

function applyIdeTheme(id, appTheme) {
  ensureMonaco();
  const known = state.themes.some((t) => monacoThemeName(t.id) === monacoThemeName(id));
  if (id && known) { monaco.editor.setTheme(monacoThemeName(id)); return true; }
  monaco.editor.setTheme(appTheme === 'light' ? 'akron-light' : 'akron-dark');
  return false;
}

export { monacoThemeName };

// ---- snippets ---------------------------------------------------------------------

const LANG_ALIASES = { javascriptreact: 'javascript', typescriptreact: 'typescript', shellscript: 'shell', jsonc: 'json', 'objective-c': 'objective-c', csharp: 'csharp', 'vue-html': 'html', plaintext: 'plaintext' };
const monacoLang = (id) => LANG_ALIASES[id] || id;

function snippetItems(data, range) {
  const out = [];
  for (const [name, s] of Object.entries(data || {})) {
    if (!s || !s.prefix || s.body == null) continue;
    const body = Array.isArray(s.body) ? s.body.join('\n') : String(s.body);
    for (const prefix of Array.isArray(s.prefix) ? s.prefix : [s.prefix]) {
      out.push({
        label: { label: String(prefix), description: name },
        kind: monaco.languages.CompletionItemKind.Snippet,
        insertText: body,
        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        documentation: { value: (s.description ? s.description + '\n\n' : '') + '```\n' + body + '\n```' },
        detail: name,
        range,
        sortText: '0' + prefix,
      });
    }
  }
  return out;
}

function registerSnippets(snippets) {
  const byLang = new Map();
  const add = (lang, data) => { const l = monacoLang(lang); if (!byLang.has(l)) byLang.set(l, []); byLang.get(l).push(data); };
  for (const s of snippets) {
    if (s.language) add(s.language, s.data);
    else {
      // .code-snippets files: each snippet names its languages in "scope".
      for (const [name, sn] of Object.entries(s.data || {})) {
        const langs = String((sn && sn.scope) || '').split(',').map((x) => x.trim()).filter(Boolean);
        for (const l of langs.length ? langs : ['*']) add(l, { [name]: sn });
      }
    }
  }
  const all = monaco.languages.getLanguages().map((l) => l.id);
  for (const [lang, list] of byLang) {
    const targets = lang === '*' ? all : [lang];
    for (const t of targets) {
      disposables.push(monaco.languages.registerCompletionItemProvider(t, {
        provideCompletionItems(model, position) {
          const w = model.getWordUntilPosition(position);
          const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: w.startColumn, endColumn: w.endColumn };
          return { suggestions: list.flatMap((d) => snippetItems(d, range)) };
        },
      }));
    }
  }
  return byLang.size;
}

// ---- languages -------------------------------------------------------------------

// Monaco's own rich language support (TS/JSON/CSS/HTML workers, Markdown preview)
// keeps its tokenizer even when an extension brings a grammar for it.
const KEEP_BUILTIN_TOKENIZER = new Set(['javascript', 'typescript', 'json', 'css', 'scss', 'less', 'html', 'markdown']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * An extension's language configuration for a language Monaco already knows.
 * Monaco sets its built-in configuration lazily, when the language is first
 * used; ours is registered after that so it wins (same priority, later wins).
 */
const builtinConfigReady = new Set(); // languages whose built-in configuration has already been set

function configureAfterBuiltin(id, conf) {
  let disposed = false;
  let reg = null;
  let sub = null;
  const apply = async () => {
    if (!builtinConfigReady.has(id)) {
      const def = monaco.languages.getLanguages().find((l) => l.id === id);
      try { if (def && typeof def.loader === 'function') await def.loader(); else await sleep(200); } catch (_) {}
      await sleep(0);
      builtinConfigReady.add(id);
    }
    if (!disposed) reg = monaco.languages.setLanguageConfiguration(id, conf);
  };
  const inUse = builtinConfigReady.has(id) || monaco.editor.getModels().some((m) => m.getLanguageId() === id);
  if (inUse) apply(); else sub = monaco.languages.onLanguageEncountered(id, apply);
  return { dispose() { disposed = true; if (sub) sub.dispose(); if (reg) reg.dispose(); } };
}

const registeredDefs = new Set(); // monaco.languages.register cannot be undone: once per definition
let nativeLanguages = null; // Monaco's own languages, before any extension registered one

function registerLanguages(languages) {
  if (!nativeLanguages) nativeLanguages = new Set(monaco.languages.getLanguages().map((l) => l.id));
  const builtin = nativeLanguages;
  const added = new Set();
  const configured = new Set();
  for (const l of languages) {
    if (!l || !l.id) continue;
    const def = { id: l.id, extensions: l.extensions, aliases: l.aliases, filenames: l.filenames, filenamePatterns: l.filenamePatterns, mimetypes: l.mimetypes };
    if (l.firstLine) def.firstLine = l.firstLine;
    // A known language: register again only to add file extensions / names (Monaco merges them).
    const sig = JSON.stringify(def);
    if (!registeredDefs.has(sig) && (!builtin.has(l.id) || (l.extensions || []).length || (l.filenames || []).length || (l.filenamePatterns || []).length)) {
      registeredDefs.add(sig);
      try { monaco.languages.register(def); } catch (_) {}
    }
    if (!builtin.has(l.id)) added.add(l.id);
    const conf = toLanguageConfiguration(l.configuration);
    if (!conf || !Object.keys(conf).length || configured.has(l.id)) continue;
    configured.add(l.id);
    try {
      disposables.push(builtin.has(l.id) ? configureAfterBuiltin(l.id, conf) : monaco.languages.setLanguageConfiguration(l.id, conf));
    } catch (_) {}
  }
  return { added, configured };
}

/** Languages whose tokens come from an extension's TextMate grammar. */
function grammarLanguages(grammars, added) {
  const out = new Set();
  for (const g of grammars || []) {
    if (!g || !g.language) continue;
    if (added.has(g.language) || !KEEP_BUILTIN_TOKENIZER.has(g.language)) out.add(g.language);
  }
  return out;
}

// ---- file icon themes ---------------------------------------------------------------

const ICON_THEME_KEY = 'autobot:ideIconTheme';
const icons = { id: '', theme: null, images: new Map(), pending: new Set(), version: 0, timer: null, fontFaces: [] };
const iconListeners = new Set();
let languageList = [];

export function getPreferredIconTheme() {
  try { return localStorage.getItem(ICON_THEME_KEY) || ''; } catch (_) { return ''; }
}
export function onIconThemeChanged(fn) { iconListeners.add(fn); return () => iconListeners.delete(fn); }
export function getIconThemeVersion() { return icons.version; }
export function getActiveIconTheme() { return icons.theme ? { id: icons.id, hidesExplorerArrows: icons.theme.hidesExplorerArrows } : null; }
function iconsChanged() { icons.version++; for (const fn of iconListeners) { try { fn(icons.version); } catch (_) {} } }

function clearFonts() {
  for (const f of icons.fontFaces) { try { document.fonts.delete(f); } catch (_) {} }
  icons.fontFaces = [];
}

// Each icon-theme load takes a number; an answer for an older pick is dropped when a newer one is out.
let iconLoadGen = 0;
async function loadIconTheme(id) {
  const a = window.autobot;
  const gen = ++iconLoadGen;
  icons.images = new Map(); icons.pending = new Set(); clearFonts();
  icons.id = ''; icons.theme = null;
  if (id && a && a.ideExtIconTheme && state.iconThemes.some((t) => t.id === id)) {
    const r = await a.ideExtIconTheme(id);
    if (gen !== iconLoadGen) return; // a newer pick (or reload) has taken over: its fonts and icons win
    if (r && r.ok && r.theme) {
      icons.id = id; icons.theme = r.theme;
      for (const f of r.theme.fonts || []) {
        try {
          const face = new FontFace(`akron-icons-${f.id}`, `url(${f.src})`, { weight: String(f.weight || 'normal'), style: f.style || 'normal' });
          document.fonts.add(face); icons.fontFaces.push(face); face.load().then(iconsChanged, () => {});
        } catch (_) {}
      }
    }
  }
  iconsChanged();
}

/** Pick a file icon theme ('' = Akron's own icons). */
export async function setPreferredIconTheme(id) {
  try { if (id) localStorage.setItem(ICON_THEME_KEY, id); else localStorage.removeItem(ICON_THEME_KEY); } catch (_) {}
  await loadIconTheme(id);
  emit();
}

function requestImages() {
  if (icons.timer) return;
  icons.timer = setTimeout(async () => {
    icons.timer = null;
    const id = icons.id;
    const ids = [...icons.pending].slice(0, 400);
    if (!ids.length || !window.autobot || !window.autobot.ideExtIcons) return;
    try {
      const r = await window.autobot.ideExtIcons(id, ids);
      if (id !== icons.id) return;
      for (const k of ids) { icons.pending.delete(k); icons.images.set(k, (r && r.ok && r.icons && r.icons[k]) || ''); }
      iconsChanged();
      if (icons.pending.size) requestImages();
    } catch (_) { for (const k of ids) { icons.pending.delete(k); icons.images.set(k, ''); } }
  }, 16);
}

/** The IDE is showing a light theme (the picked color theme's, else the app's). */
export function isLightUi() {
  const pref = getPreferredIdeTheme();
  const t = pref && state.themes.find((x) => x.id === pref);
  if (t) return t.uiTheme === 'vs' || t.uiTheme === 'hc-light';
  try { return document.documentElement.getAttribute('data-theme') === 'light'; } catch (_) { return false; }
}

/**
 * The icon for an Explorer entry under the active icon theme:
 * { src } (image), { char, color, font, size } (font glyph), or null (use Akron's).
 */
export function getFileIcon({ name, isDir = false, expanded = false, isRoot = false } = {}) {
  const theme = icons.theme;
  if (!theme) return null;
  const light = isLightUi();
  const id = resolveIconId(theme, { name, isDir, expanded, isRoot, light, languageId: isDir ? '' : languageIdFor(name, languageList) });
  const def = id && theme.definitions[id];
  if (!def) return null;
  if (def.fontCharacter) return { char: def.fontCharacter, color: def.fontColor || '', font: def.fontId ? `akron-icons-${def.fontId}` : (theme.fonts[0] ? `akron-icons-${theme.fonts[0].id}` : ''), size: def.fontSize || '' };
  if (icons.images.has(id)) { const src = icons.images.get(id); return src ? { src } : null; }
  icons.pending.add(id); requestImages();
  return { src: '', loading: true };
}

// ---- declarative commands --------------------------------------------------------------

function registerDeclarativeCommands(commands, notify) {
  const reg = commandRegistry();
  const owned = [];
  for (const c of commands || []) {
    const title = (c.category ? c.category + ': ' : '') + c.title;
    const cmd = {
      id: 'vscode:' + c.command,
      title,
      shortcut: c.reason === 'needs extension host' ? 'needs extension host' : 'unavailable',
      disabled: true,
      extension: c.extension,
      run: () => notify(`${title} — ${c.extensionName} is installed for its declarative parts (themes, languages, grammars, snippets, icons, settings). This command is code in VS Code's extension host, which Akron does not run.`),
    };
    reg.push(cmd); owned.push(cmd);
  }
  if (owned.length) commandsChanged();
  cleanups.push(() => { const r = commandRegistry(); for (const c of owned) { const i = r.indexOf(c); if (i >= 0) r.splice(i, 1); } if (owned.length) commandsChanged(); });
  return owned.length;
}

// ---- Akron extension code ------------------------------------------------------------

function commandRegistry() {
  if (!Array.isArray(window.__akronIdeCommands)) window.__akronIdeCommands = [];
  return window.__akronIdeCommands;
}
function commandsChanged() { try { window.dispatchEvent(new Event('akron:ide-commands-changed')); } catch (_) {} }

function makeApi(ext, notify) {
  const owned = [];
  const api = {
    monaco,
    registerCommand(id, title, run) {
      const reg = commandRegistry();
      const cmd = { id: String(id), title: String(title || id), run: () => { try { return run(); } catch (e) { notify(`❌ ${ext.name}: ${e.message || e}`); } }, extension: ext.id };
      reg.push(cmd); owned.push(cmd); commandsChanged();
    },
    activeEditor() {
      const eds = monaco.editor.getEditors ? monaco.editor.getEditors() : [];
      return eds.find((e) => e.hasTextFocus && e.hasTextFocus()) || eds[0] || null;
    },
    insertText(text) {
      const ed = api.activeEditor();
      if (!ed) return false;
      const sel = ed.getSelection();
      ed.executeEdits(ext.id, [{ range: sel, text: String(text), forceMoveMarkers: true }]);
      ed.focus();
      return true;
    },
    showMessage(text) { notify(String(text)); },
    workspace() { return window.__akronIdeCwd || ''; },
    /** Extension settings (contributes.configuration): getConfiguration('section').key or getConfiguration()['section.key']. */
    getConfiguration(section = '') {
      if (!section) return { ...extSettings };
      const pre = section + '.';
      const out = {};
      for (const [k, v] of Object.entries(extSettings)) if (k.startsWith(pre)) out[k.slice(pre.length)] = v;
      return out;
    },
  };
  return { api, dispose: () => { const reg = commandRegistry(); for (const c of owned) { const i = reg.indexOf(c); if (i >= 0) reg.splice(i, 1); } commandsChanged(); } };
}

async function runCode(code, notify, errors) {
  for (const ext of code) {
    const { api, dispose } = makeApi(ext, notify);
    let url = '';
    try {
      url = URL.createObjectURL(new Blob([ext.source], { type: 'text/javascript' }));
      const mod = await import(/* @vite-ignore */ url);
      const fn = mod.activate || (mod.default && mod.default.activate) || mod.default;
      const out = typeof fn === 'function' ? await fn(api) : null;
      cleanups.push(() => { try { if (typeof out === 'function') out(); } catch (_) {} dispose(); });
    } catch (e) {
      dispose();
      errors.push(`${ext.name}: ${e.message || e}`);
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }
}

// Loads run one after another: an overlapping reload would dispose the first one's registrations
// while it is still adding to them, and both would register their providers (double completions).
let extLoadChain = Promise.resolve();

/** Load (or reload) all enabled extensions. Returns a short summary. */
export function loadIdeExtensions(opts) {
  const run = extLoadChain.then(() => loadIdeExtensionsNow(opts));
  extLoadChain = run.catch(() => {});
  return run;
}

async function loadIdeExtensionsNow({ appTheme = 'dark', notify = () => {} } = {}) {
  ensureMonaco();
  for (const c of cleanups) { try { c(); } catch (_) {} }
  for (const d of disposables) { try { d.dispose(); } catch (_) {} }
  cleanups = []; disposables = [];
  const a = window.autobot;
  if (!a || !a.ideExtLoad) return null;
  const data = await a.ideExtLoad();
  if (!data || !data.ok) return null;
  const errors = [...(data.errors || [])];
  for (const t of data.themes || []) {
    try { monaco.editor.defineTheme(monacoThemeName(t.id), vscodeThemeToMonaco(t.data, t.uiTheme)); markExtThemeDefined(monacoThemeName(t.id)); } catch (e) { errors.push(`${t.label}: ${e.message}`); }
  }
  extSettings = data.settings || {};
  const { added, configured } = registerLanguages(data.languages || []);
  languageList = monaco.languages.getLanguages();
  const snippetLangs = registerSnippets(data.snippets || []);
  // Syntax highlighting from TextMate grammars: new languages, and known ones
  // whose built-in tokenizer is not one of Monaco's rich ones.
  let grammarCount = 0;
  const tmLangs = grammarLanguages(data.grammars, added);
  if (tmLangs.size) {
    try {
      const tm = await import('./textmate.js');
      grammarCount = await tm.registerGrammars(monaco, data.grammars, tmLangs, disposables, errors, data.injections || {});
    } catch (e) { errors.push('TextMate grammars: ' + (e.message || e)); }
  }
  const commandCount = registerDeclarativeCommands(data.commands || [], notify);
  await runCode(data.code || [], notify, errors);
  state = {
    themes: (data.themes || []).map(({ id, label, uiTheme, extension }) => ({ id, label, uiTheme, extension })),
    iconThemes: data.iconThemes || [],
    errors, snippetLangs, languages: added.size, configuredLanguages: configured.size, grammars: grammarCount,
    unsupportedCommands: commandCount, codeCount: (data.code || []).length,
  };
  applyPreferredTheme(appTheme);
  await loadIconTheme(getPreferredIconTheme()); // re-read: the theme's files may have been edited
  emit();
  return state;
}
