'use strict';
/**
 * Declarative VS Code contribution points, read from an installed extension
 * folder (used by electron/ide-extensions.js). Nothing here runs extension
 * code: package.json and the JSON files it points at are parsed as data.
 *
 *   package.nls.json       %placeholders% in package.json -> English strings
 *   iconThemes             file icon themes (Material Icon Theme, vscode-icons…):
 *                          the theme's associations plus icon files sent to the
 *                          renderer as data: URLs on demand
 *   grammars               injectTo / embeddedLanguages / tokenTypes / bracket scopes
 *   configuration          settings with defaults; values the user sets live in
 *                          ~/.autobot/ide-extensions/settings.json
 *   commands               listed for the Command Palette, marked as needing an
 *                          extension host (Akron does not run VS Code extension code)
 */
const fs = require('fs');
const path = require('path');

let parseJsonc = null;
function jsonc(text) {
  if (!parseJsonc) parseJsonc = require('./ide-extensions').parseJsonc;
  return parseJsonc(text);
}
function readJsonc(file) { return jsonc(fs.readFileSync(file, 'utf8')); }

/** A path inside `root` for `rel` (relative to `from`), or '' when it escapes. */
// Hunt 58: the check was a case-sensitive prefix test with no realpath, so a symlink inside the extension
// folder led out of it, and on Windows a case difference rejected a file that was inside. Both the path and
// the folder are now compared by real location, and case-folded on Windows.
function under(p, r) {
  const fold = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  const a = fold(p);
  const b = fold(r);
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
}
function inside(root, from, rel) {
  if (typeof rel !== 'string' || !rel) return '';
  const p = path.resolve(from, rel);
  const r = path.resolve(root);
  if (!under(p, r)) return '';
  let realRoot = r;
  try { realRoot = fs.realpathSync.native(r); } catch (_) {}
  let real;
  try { real = fs.realpathSync.native(p); } catch (_) { return p; } // not there: reading it fails anyway
  return under(real, realRoot) ? p : '';
}

// ---- package.nls.json ------------------------------------------------------------

function readNls(dir) {
  try { return readJsonc(path.join(dir, 'package.nls.json')); } catch (_) { return null; }
}

/** Replace "%key%" strings with their package.nls.json text (VS Code's manifest localization). */
function localize(value, nls) {
  if (!nls) return value;
  if (typeof value === 'string') {
    const m = /^%([^%\s]+)%$/.exec(value);
    if (!m || !(m[1] in nls)) return value;
    const v = nls[m[1]];
    return typeof v === 'string' ? v : (v && typeof v.message === 'string' ? v.message : value);
  }
  if (Array.isArray(value)) return value.map((x) => localize(x, nls));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = localize(v, nls);
    return out;
  }
  return value;
}

/** package.json with its %placeholders% filled in. */
function readPackage(dir) {
  const pkg = readJsonc(path.join(dir, 'package.json'));
  return localize(pkg, readNls(dir));
}

// ---- icon themes -------------------------------------------------------------------

const ICON_KEYS = ['file', 'folder', 'folderExpanded', 'rootFolder', 'rootFolderExpanded', 'fileExtensions', 'fileNames', 'folderNames', 'folderNamesExpanded', 'rootFolderNames', 'rootFolderNamesExpanded', 'languageIds'];
const ICON_MAX = 256 * 1024;
const FONT_MAX = 2 * 1024 * 1024;
const MIME = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf' };

/** Files an icon theme needs, relative to the extension root (theme JSON + icons + fonts). */
function iconThemeFiles(root, themeRel) {
  const out = [];
  const file = inside(root, root, themeRel);
  if (!file) return out;
  let j;
  try { j = readJsonc(file); } catch (_) { return out; }
  const base = path.dirname(file);
  const add = (rel) => { const p = inside(root, base, rel); if (p) out.push(path.relative(root, p)); };
  for (const d of Object.values(j.iconDefinitions || {})) if (d && d.iconPath) add(d.iconPath);
  for (const f of j.fonts || []) for (const s of (f && f.src) || []) if (s && s.path) add(s.path);
  return out;
}

/** "\\E001" (as written in theme JSON) -> the character. */
function fontChar(s) {
  const m = /^\\([0-9a-f]{1,6})$/i.exec(String(s || ''));
  return m ? String.fromCodePoint(parseInt(m[1], 16)) : String(s || '');
}

function pickAssoc(src) {
  const out = {};
  for (const k of ICON_KEYS) {
    const v = src && src[k];
    if (typeof v === 'string') out[k] = v;
    else if (v && typeof v === 'object') {
      const m = {};
      for (const [name, id] of Object.entries(v)) if (typeof id === 'string') m[String(name).toLowerCase()] = id;
      out[k] = m;
    }
  }
  return out;
}

function dataUrl(file, max) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > max) return '';
    const mime = MIME[path.extname(file).toLowerCase()];
    if (!mime) return '';
    return `data:${mime};base64,` + fs.readFileSync(file).toString('base64');
  } catch (_) { return ''; }
}

const themeCache = new Map(); // file -> { mtime, json }
function themeJson(file) {
  const st = fs.statSync(file);
  const hit = themeCache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.json;
  const json = readJsonc(file);
  themeCache.set(file, { mtime: st.mtimeMs, json });
  if (themeCache.size > 8) themeCache.delete(themeCache.keys().next().value);
  return json;
}

/**
 * An icon theme ready for the renderer: associations (lower-cased names),
 * definitions (image icons are fetched later with iconDataUrls; font glyphs
 * are inline) and fonts as data: URLs.
 */
function readIconTheme(root, themeRel) {
  const file = inside(root, root, themeRel);
  if (!file) throw new Error('Icon theme path is outside the extension.');
  const j = themeJson(file);
  const base = path.dirname(file);
  const definitions = {};
  for (const [k, d] of Object.entries(j.iconDefinitions || {})) {
    if (!d || typeof d !== 'object') continue;
    if (d.iconPath) definitions[k] = { image: true };
    else if (d.fontCharacter) definitions[k] = { fontCharacter: fontChar(d.fontCharacter), fontColor: d.fontColor || '', fontId: d.fontId || '', fontSize: d.fontSize || '' };
  }
  const fonts = [];
  for (const f of j.fonts || []) {
    if (!f || !f.id) continue;
    const src = ((f.src || []).find((s) => s && s.path) || {}).path;
    const p = src ? inside(root, base, src) : '';
    const url = p ? dataUrl(p, FONT_MAX) : '';
    if (url) fonts.push({ id: f.id, src: url, weight: f.weight || 'normal', style: f.style || 'normal', size: f.size || '' });
  }
  return {
    ...pickAssoc(j),
    light: j.light ? pickAssoc(j.light) : null,
    highContrast: j.highContrast ? pickAssoc(j.highContrast) : null,
    hidesExplorerArrows: Boolean(j.hidesExplorerArrows),
    definitions,
    fonts,
  };
}

/** data: URLs for some of an icon theme's image icons. */
function iconDataUrls(root, themeRel, ids) {
  const file = inside(root, root, themeRel);
  if (!file) return {};
  const j = themeJson(file);
  const base = path.dirname(file);
  const out = {};
  for (const id of (Array.isArray(ids) ? ids : []).slice(0, 500)) {
    const d = j.iconDefinitions && j.iconDefinitions[id];
    const p = d && d.iconPath ? inside(root, base, d.iconPath) : '';
    out[id] = p ? dataUrl(p, ICON_MAX) : '';
  }
  return out;
}

// ---- grammars ------------------------------------------------------------------------

/** Grammar fields the TextMate registry needs (beyond the file itself). */
function grammarMeta(g) {
  const strMap = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? Object.fromEntries(Object.entries(m).filter(([, v]) => typeof v === 'string')) : {});
  const strList = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []);
  return {
    injectTo: strList(g.injectTo),
    embeddedLanguages: strMap(g.embeddedLanguages),
    tokenTypes: strMap(g.tokenTypes),
    balancedBracketScopes: strList(g.balancedBracketScopes),
    unbalancedBracketScopes: strList(g.unbalancedBracketScopes),
  };
}

/** { targetScope: [injectorScope, …] } from every grammar's injectTo. */
function grammarInjections(grammars) {
  const out = {};
  for (const g of grammars || []) {
    for (const target of (g && g.injectTo) || []) {
      if (!out[target]) out[target] = [];
      if (!out[target].includes(g.scopeName)) out[target].push(g.scopeName);
    }
  }
  return out;
}

// ---- configuration --------------------------------------------------------------------

function typeDefault(type) {
  const t = Array.isArray(type) ? type[0] : type;
  if (t === 'boolean') return false;
  if (t === 'number' || t === 'integer') return 0;
  if (t === 'array') return [];
  if (t === 'object') return {};
  if (t === 'string') return '';
  return null;
}

/** contributes.configuration (object or array of sections) -> flat setting list. */
function configurationOf(pkg) {
  const c = (pkg && pkg.contributes && pkg.contributes.configuration) || null;
  const sections = Array.isArray(c) ? c : c ? [c] : [];
  const out = [];
  const seen = new Set();
  for (const s of sections) {
    for (const [key, p] of Object.entries((s && s.properties) || {})) {
      if (!p || typeof p !== 'object' || seen.has(key)) continue;
      if (p.deprecationMessage || p.markdownDeprecationMessage) continue;
      seen.add(key);
      out.push({
        key,
        section: (s && s.title) || '',
        type: p.type || (Array.isArray(p.enum) ? 'string' : 'object'),
        default: p.default !== undefined ? p.default : typeDefault(p.type),
        description: p.markdownDescription || p.description || '',
        enum: Array.isArray(p.enum) ? p.enum : null,
        enumDescriptions: Array.isArray(p.enumDescriptions) ? p.enumDescriptions : (Array.isArray(p.markdownEnumDescriptions) ? p.markdownEnumDescriptions : null),
        minimum: typeof p.minimum === 'number' ? p.minimum : null,
        maximum: typeof p.maximum === 'number' ? p.maximum : null,
        order: typeof p.order === 'number' ? p.order : null,
        scope: p.scope || '',
      });
    }
  }
  return out;
}

function settingsFile(dir) { return path.join(dir, 'settings.json'); }
function readSettings(dir) {
  try { const j = readJsonc(settingsFile(dir)); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch (_) { return {}; }
}
/** Set (or with value === undefined, reset) one setting. */
function writeSetting(dir, key, value) {
  if (typeof key !== 'string' || !key || key.startsWith('__')) return { ok: false, error: 'Bad setting key.' };
  // Hunt 58: a settings file that exists but cannot be read is never overwritten with {} plus one key
  // (that wiped every other setting); and the write is a temp file renamed over, so a crash cannot truncate it.
  let s = {};
  const file = settingsFile(dir);
  if (fs.existsSync(file)) {
    let j;
    try {
      const text = fs.readFileSync(file, 'utf8');
      j = text.trim() ? jsonc(text) : {};
    } catch (_) { return { ok: false, error: 'The settings file cannot be read; fix or remove it first.' }; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, error: 'The settings file is not a JSON object; fix or remove it first.' };
    s = j;
  }
  if (value === undefined) delete s[key]; else s[key] = value;
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    return { ok: false, error: String((e && e.message) || e) };
  }
  return { ok: true };
}

/** Settings with defaults and the user's value (if set). */
function settingsWithValues(pkg, stored) {
  return configurationOf(pkg).map((s) => ({ ...s, value: Object.prototype.hasOwnProperty.call(stored, s.key) ? stored[s.key] : s.default, modified: Object.prototype.hasOwnProperty.call(stored, s.key) }));
}

// ---- commands --------------------------------------------------------------------------

/** contributes.commands for the Command Palette (hidden ones — commandPalette when:false — left out). */
function commandsOf(pkg) {
  const c = (pkg && pkg.contributes) || {};
  const hidden = new Set(((c.menus && c.menus.commandPalette) || []).filter((m) => m && String(m.when).trim() === 'false').map((m) => m.command));
  const out = [];
  for (const cmd of Array.isArray(c.commands) ? c.commands : []) {
    if (!cmd || typeof cmd.command !== 'string' || hidden.has(cmd.command)) continue;
    const title = typeof cmd.title === 'string' ? cmd.title : (cmd.title && cmd.title.value) || cmd.command;
    const category = typeof cmd.category === 'string' ? cmd.category : (cmd.category && cmd.category.value) || '';
    out.push({ command: cmd.command, title, category });
  }
  return out;
}

/** What Akron can and cannot use from an extension, for the Extensions view. */
function codeStatus(pkg) {
  const runsCode = Boolean(pkg && (pkg.main || pkg.browser));
  const akron = Boolean(pkg && pkg.akron && pkg.akron.main);
  if (!runsCode || akron) return { runsCode, supported: true, label: '' };
  return { runsCode, supported: false, label: 'Declarative parts installed; code features not supported' };
}

module.exports = {
  readNls, localize, readPackage,
  iconThemeFiles, readIconTheme, iconDataUrls, fontChar,
  grammarMeta, grammarInjections,
  configurationOf, readSettings, writeSetting, settingsWithValues,
  commandsOf, codeStatus,
};
