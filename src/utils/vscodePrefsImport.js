// Item 46h + Cursor parity (11 Dec 2026): VS Code settings -> Akron's settings, the same ones the
// Settings page writes: fonts and editor layout into `settings.typography`, cursor, whitespace,
// rulers, format on save, auto save and the file / search excludes into `settings.editorPrefs`,
// the terminal's font, cursor and default profile into `settings.terminalPrefs`, and the color
// theme into the closest Akron theme (`settings.theme`, `settings.codeTheme`). A value the user
// already changed in Akron is never overwritten; keys Akron has no place for are reported.
import { DEFAULT_TYPOGRAPHY, normalizeTypography, EDITOR_WORD_WRAP, EDITOR_LINE_NUMBERS } from '../typography.js';
import {
  DEFAULT_EDITOR_PREFS, DEFAULT_TERMINAL_PREFS, normalizeEditorPrefs, normalizeTerminalPrefs,
  EDITOR_CURSOR_STYLES, EDITOR_CURSOR_BLINKING, EDITOR_RENDER_WHITESPACE, EDITOR_AUTO_SAVE,
} from '../editorPrefs.js';

const bool = (v) => (typeof v === 'boolean' ? v : null);
const oneOf = (list) => (v) => (list.includes(v) ? v : null);
// files.exclude / search.exclude: { "glob": true | false | { when } } → the globs set to true.
const globsOn = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const list = Object.entries(v).filter(([g, on]) => on === true && typeof g === 'string' && g.trim()).map(([g]) => g.trim());
  return list.length ? list : null;
};

/** The Akron theme closest to a VS Code color theme name: { theme, codeTheme, label }. */
export function closestAkronTheme(name) {
  const n = String(name || '').trim();
  if (!n) return null;
  if (/light/i.test(n) && !/dark/i.test(n)) return { theme: 'light', codeTheme: 'light', label: 'Light' };
  if (/one ?dark|atom one/i.test(n)) return { theme: 'dark', codeTheme: 'one-dark', label: 'One Dark' };
  if (/github/i.test(n)) return { theme: 'dark', codeTheme: 'github-dark', label: 'GitHub Dark' };
  return { theme: 'dark', codeTheme: 'akron', label: 'Akron dark' };
}

// VS Code key -> { at: where it goes, convert(value) -> patch | null (value not understood) }.
// at: 'typography' | 'editor' | 'terminal' | 'theme'.
export const VSCODE_PREFS_MAP = {
  'editor.fontFamily': { at: 'typography', convert: (v) => (typeof v === 'string' && v.trim() ? { monoPreset: 'custom', monoCustomFont: v.trim() } : null) },
  'editor.fontSize': { at: 'typography', convert: (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? { monoSize: Number(v) } : null) },
  // VS Code also takes a font-feature string here ("'ss01'"), which means ligatures on.
  'editor.fontLigatures': { at: 'typography', convert: (v) => (typeof v === 'string' ? { ligatures: v.trim() !== '' && v.trim() !== 'false' } : (bool(v) === null ? null : { ligatures: v })) },
  'editor.tabSize': { at: 'typography', convert: (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 16 ? { editorTabSize: Number(v) } : null) },
  'editor.wordWrap': { at: 'typography', convert: (v) => (EDITOR_WORD_WRAP.includes(v) ? { editorWordWrap: v } : null) },
  'editor.lineNumbers': { at: 'typography', convert: (v) => (EDITOR_LINE_NUMBERS.includes(v) ? { editorLineNumbers: v } : null) },
  'editor.minimap.enabled': { at: 'typography', convert: (v) => (bool(v) === null ? null : { editorMinimap: v }) },
  'workbench.colorTheme': { at: 'theme', convert: (v) => { const t = closestAkronTheme(v); return t ? { theme: t.theme, codeTheme: t.codeTheme, _label: t.label } : null; } },
  'window.autoDetectColorScheme': { at: 'theme', convert: (v) => (v === true ? { theme: 'auto', _label: 'follow the system' } : (v === false ? {} : null)) },
  'editor.cursorStyle': { at: 'editor', convert: (v) => (oneOf(EDITOR_CURSOR_STYLES)(v) ? { cursorStyle: v } : null) },
  'editor.cursorBlinking': { at: 'editor', convert: (v) => (oneOf(EDITOR_CURSOR_BLINKING)(v) ? { cursorBlinking: v } : null) },
  'editor.renderWhitespace': { at: 'editor', convert: (v) => (oneOf(EDITOR_RENDER_WHITESPACE)(v) ? { renderWhitespace: v } : null) },
  'editor.rulers': { at: 'editor', convert: (v) => { if (!Array.isArray(v)) return null; const r = normalizeEditorPrefs({ rulers: v }).rulers; return r.length || !v.length ? { rulers: r } : null; } },
  'editor.formatOnSave': { at: 'editor', convert: (v) => (bool(v) === null ? null : { formatOnSave: v }) },
  'files.autoSave': { at: 'editor', convert: (v) => (oneOf(EDITOR_AUTO_SAVE)(v) ? { autoSave: v } : null) },
  'files.autoSaveDelay': { at: 'editor', convert: (v) => (Number.isFinite(Number(v)) && Number(v) >= 200 && Number(v) <= 60000 ? { autoSaveDelay: Math.round(Number(v)) } : null) },
  'files.exclude': { at: 'editor', convert: (v) => { const g = globsOn(v); return g ? { filesExclude: g } : null; } },
  'search.exclude': { at: 'editor', convert: (v) => { const g = globsOn(v); return g ? { searchExclude: g } : null; } },
  'terminal.integrated.fontFamily': { at: 'terminal', convert: (v) => (typeof v === 'string' && v.trim() ? { fontFamily: v.trim() } : null) },
  'terminal.integrated.fontSize': { at: 'terminal', convert: (v) => (Number.isFinite(Number(v)) && Number(v) >= 8 && Number(v) <= 32 ? { fontSize: Number(v) } : null) },
  'terminal.integrated.cursorStyle': { at: 'terminal', convert: (v) => ({ block: { cursorStyle: 'block' }, line: { cursorStyle: 'bar' }, underline: { cursorStyle: 'underline' } }[v] || null) },
  'terminal.integrated.cursorBlinking': { at: 'terminal', convert: (v) => (bool(v) === null ? null : { cursorBlink: v }) },
  'terminal.integrated.defaultProfile': { at: 'terminal', convert: (v) => (typeof v === 'string' && v.trim() ? { defaultProfile: v.trim() } : null) },
};
// The keys the typography part understands (kept for callers of applyVsCodeEditorPrefs).
export const VSCODE_EDITOR_MAP = Object.fromEntries(Object.entries(VSCODE_PREFS_MAP).map(([k, m]) => [k, m.convert]));

const SECTIONS = {
  typography: { key: 'typography', norm: normalizeTypography, def: DEFAULT_TYPOGRAPHY },
  editor: { key: 'editorPrefs', norm: normalizeEditorPrefs, def: DEFAULT_EDITOR_PREFS },
  terminal: { key: 'terminalPrefs', norm: normalizeTerminalPrefs, def: DEFAULT_TERMINAL_PREFS },
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * settings: Akron's settings ({ typography, editorPrefs, terminalPrefs, theme, codeTheme, ... }).
 * prefs: { 'editor.fontSize': 15, ... } as read from VS Code's settings.json.
 * Returns { settings, changed, added: [label], skipped: [{ name, reason }] }.
 */
export function applyVsCodePrefs(currentSettings, prefs) {
  const base = currentSettings && typeof currentSettings === 'object' ? currentSettings : {};
  const cur = {
    typography: normalizeTypography(base.typography),
    editor: normalizeEditorPrefs(base.editorPrefs),
    terminal: normalizeTerminalPrefs(base.terminalPrefs),
  };
  const next = { typography: { ...cur.typography }, editor: { ...cur.editor }, terminal: { ...cur.terminal } };
  const theme = { theme: base.theme || 'dark', codeTheme: base.codeTheme || 'akron' };
  const nextTheme = { ...theme };
  const added = [];
  const skipped = [];
  const entries = Object.entries(prefs && typeof prefs === 'object' ? prefs : {});
  // The color theme first, so "follow the system" (window.autoDetectColorScheme) can win over it.
  entries.sort(([a], [b]) => (a === 'window.autoDetectColorScheme') - (b === 'window.autoDetectColorScheme'));
  for (const [key, value] of entries) {
    const m = VSCODE_PREFS_MAP[key];
    if (!m) { skipped.push({ name: key, reason: 'not used by Akron' }); continue; }
    const raw = m.convert(value);
    if (!raw) { skipped.push({ name: key, reason: 'value not understood' }); continue; }
    const { _label, ...patch } = raw;
    if (m.at === 'theme') {
      const fields = Object.keys(patch);
      if (!fields.length) { skipped.push({ name: key, reason: 'already the same in Akron' }); continue; }
      if (fields.every((f) => nextTheme[f] === patch[f])) { skipped.push({ name: key, reason: 'already the same in Akron' }); continue; }
      if ((fields.includes('theme') && theme.theme !== 'dark') || (fields.includes('codeTheme') && theme.codeTheme !== 'akron')) {
        skipped.push({ name: key, reason: 'you already changed it in Akron' }); continue;
      }
      Object.assign(nextTheme, patch);
      added.push(_label ? `${key} → ${_label}` : key);
      continue;
    }
    const sec = SECTIONS[m.at];
    const want = sec.norm({ ...cur[m.at], ...patch });
    const fields = Object.keys(patch);
    if (fields.every((f) => same(cur[m.at][f], want[f]))) { skipped.push({ name: key, reason: 'already the same in Akron' }); continue; }
    if (fields.some((f) => !same(cur[m.at][f], sec.norm(sec.def)[f]))) { skipped.push({ name: key, reason: 'you already changed it in Akron' }); continue; }
    for (const f of fields) next[m.at][f] = want[f];
    added.push(key);
  }
  const settings = { ...base };
  if (!same(next.typography, cur.typography)) settings.typography = normalizeTypography(next.typography);
  if (!same(next.editor, cur.editor)) settings.editorPrefs = normalizeEditorPrefs(next.editor);
  if (!same(next.terminal, cur.terminal)) settings.terminalPrefs = normalizeTerminalPrefs(next.terminal);
  if (nextTheme.theme !== theme.theme) settings.theme = nextTheme.theme;
  if (nextTheme.codeTheme !== theme.codeTheme) settings.codeTheme = nextTheme.codeTheme;
  return { settings, changed: added.length > 0, added, skipped };
}

/** The typography part only (item 46h's original entry point). */
export function applyVsCodeEditorPrefs(currentTypography, prefs) {
  const only = Object.fromEntries(Object.entries(prefs && typeof prefs === 'object' ? prefs : {}).filter(([k]) => !VSCODE_PREFS_MAP[k] || VSCODE_PREFS_MAP[k].at === 'typography'));
  const r = applyVsCodePrefs({ typography: currentTypography }, only);
  return { typography: normalizeTypography(r.settings.typography || currentTypography), changed: r.changed, added: r.added, skipped: r.skipped };
}

/**
 * Finish an Import & Migrate result: apply each pending VS Code row to the settings and fill in
 * that row's added / skipped. Returns { result, settings, changed }.
 */
export function finishPrefsImport(result, currentSettings) {
  if (!result || !Array.isArray(result.summary)) return { result, settings: currentSettings, changed: false };
  let settings = currentSettings || {};
  let changed = false;
  let addedCount = Number(result.addedCount) || 0;
  let skippedCount = Number(result.skippedCount) || 0;
  const summary = result.summary.map((row) => {
    if (!row || !row.pending) return row;
    const r = applyVsCodePrefs(settings, row.prefs);
    settings = r.settings;
    changed = changed || r.changed;
    addedCount += r.added.length;
    skippedCount += r.skipped.length;
    const { pending, prefs, ...rest } = row;
    return { ...rest, added: [...row.added, ...r.added], skipped: [...r.skipped, ...row.skipped] };
  });
  return { result: { ...result, summary, addedCount, skippedCount }, settings, changed };
}
