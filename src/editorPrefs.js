// Editor and terminal behaviour that Settings › Appearance › Code editor sets and the VS Code
// import fills in (settings.editorPrefs, settings.terminalPrefs). Font, size, tab size, wrap, line
// numbers and minimap stay in settings.typography (src/typography.js).

export const EDITOR_CURSOR_STYLES = ['line', 'block', 'underline', 'line-thin', 'block-outline', 'underline-thin'];
export const EDITOR_CURSOR_BLINKING = ['blink', 'smooth', 'phase', 'expand', 'solid'];
export const EDITOR_RENDER_WHITESPACE = ['none', 'boundary', 'selection', 'trailing', 'all'];
export const EDITOR_AUTO_SAVE = ['off', 'afterDelay', 'onFocusChange', 'onWindowChange'];
export const TERMINAL_CURSOR_STYLES = ['block', 'bar', 'underline'];

export const DEFAULT_EDITOR_PREFS = {
  cursorStyle: 'line',
  cursorBlinking: 'blink',
  renderWhitespace: 'selection',
  rulers: [],
  formatOnSave: false,
  autoSave: 'off',
  autoSaveDelay: 1000,
  filesExclude: [], // glob patterns hidden from the file tree, Quick Open and project search
  searchExclude: [], // glob patterns left out of project search
};

export const DEFAULT_TERMINAL_PREFS = {
  fontFamily: '', // '' = the code font (typography)
  fontSize: 0, // 0 = the code font size minus half a point
  cursorStyle: 'block',
  cursorBlink: true,
  defaultProfile: '', // a shell name from the terminal's profile list ('' = the system shell)
};

const pick = (v, list, def) => (list.includes(v) ? v : def);
const cleanGlobs = (v) => (Array.isArray(v) ? v : [])
  .map((g) => String(g == null ? '' : g).trim())
  .filter((g) => g && g.length <= 200 && !/[\r\n]/.test(g))
  .filter((g, i, a) => a.indexOf(g) === i)
  .slice(0, 100);

export function normalizeEditorPrefs(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const rulers = (Array.isArray(s.rulers) ? s.rulers : [])
    .map((r) => Number(r && typeof r === 'object' ? r.column : r))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 400)
    .filter((n, i, a) => a.indexOf(n) === i)
    .sort((a, b) => a - b)
    .slice(0, 8);
  const delay = Number(s.autoSaveDelay);
  return {
    cursorStyle: pick(s.cursorStyle, EDITOR_CURSOR_STYLES, DEFAULT_EDITOR_PREFS.cursorStyle),
    cursorBlinking: pick(s.cursorBlinking, EDITOR_CURSOR_BLINKING, DEFAULT_EDITOR_PREFS.cursorBlinking),
    renderWhitespace: pick(s.renderWhitespace, EDITOR_RENDER_WHITESPACE, DEFAULT_EDITOR_PREFS.renderWhitespace),
    rulers,
    formatOnSave: s.formatOnSave === true,
    autoSave: pick(s.autoSave, EDITOR_AUTO_SAVE, DEFAULT_EDITOR_PREFS.autoSave),
    autoSaveDelay: Number.isFinite(delay) && delay >= 200 && delay <= 60000 ? Math.round(delay) : DEFAULT_EDITOR_PREFS.autoSaveDelay,
    filesExclude: cleanGlobs(s.filesExclude),
    searchExclude: cleanGlobs(s.searchExclude),
  };
}

export function normalizeTerminalPrefs(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const size = Number(s.fontSize);
  return {
    fontFamily: String(s.fontFamily || '').replace(/[\r\n;{}<>]/g, '').trim().slice(0, 160),
    fontSize: Number.isFinite(size) && size >= 8 && size <= 32 ? Math.round(size * 2) / 2 : 0,
    cursorStyle: pick(s.cursorStyle, TERMINAL_CURSOR_STYLES, DEFAULT_TERMINAL_PREFS.cursorStyle),
    cursorBlink: s.cursorBlink !== false,
    defaultProfile: String(s.defaultProfile || '').trim().slice(0, 80),
  };
}

/** Monaco options for the editor prefs. */
export function monacoEditorOptions(raw) {
  const p = normalizeEditorPrefs(raw);
  return { cursorStyle: p.cursorStyle, cursorBlinking: p.cursorBlinking, renderWhitespace: p.renderWhitespace, rulers: p.rulers };
}

/** xterm options (font, size, cursor) from the code font and the terminal prefs. */
export function xtermOptions(monoStack, monoSize, raw) {
  const p = normalizeTerminalPrefs(raw);
  return {
    fontFamily: p.fontFamily ? `${/[,'"]/.test(p.fontFamily) ? p.fontFamily : `'${p.fontFamily}'`}, ${monoStack}` : monoStack,
    fontSize: p.fontSize || Math.max(10.5, (monoSize || 13) - 0.5),
    cursorStyle: p.cursorStyle,
    cursorBlink: p.cursorBlink,
  };
}

/** Glob → RegExp over a "/"-separated relative path (**, *, ?, {a,b}); null when unusable. */
export function globToRegExp(glob) {
  let g = String(glob || '').trim().replace(/\\/g, '/');
  // A trailing "/" marks a folder, as in .gitignore ("dist/", "node_modules/"): drop it so the
  // pattern is tested like "dist" (and its contents), never against "dist//…" (hunt 59).
  g = g.replace(/\/+$/, '');
  if (!g) return null;
  if (!g.includes('/')) g = '**/' + g; // "node_modules" or "*.log" match at any depth, as in VS Code
  g = g.replace(/^\.\//, '').replace(/^\//, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { i++; if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = g.indexOf('}', i);
      if (end < 0) return null;
      re += '(?:' + g.slice(i + 1, end).split(',').map((x) => x.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|') + ')';
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  try { return new RegExp('^' + re + '(?:/.*)?$'); } catch (_) { return null; }
}

/** A matcher for a list of globs: (relPath) => true when the path is excluded. */
export function excludeMatcher(globs) {
  const res = (Array.isArray(globs) ? globs : []).map(globToRegExp).filter(Boolean);
  if (!res.length) return () => false;
  return (rel) => { const p = String(rel || '').replace(/\\/g, '/').replace(/^\.?\//, ''); return res.some((r) => r.test(p)); };
}
