'use strict';
// Item 53: Orca plugins in Akron (Orca is MIT: github.com/stablyai/orca; its
// catalogs are stablyai/orca-plugins and stablyai/orca-community-plugins).
// Format read from Orca's public docs (docs/reference/plugin-manifest.md,
// plugin-themes.md, plugin-catalog.md); no Orca code is copied.
//
// An Orca plugin is a folder with orca-plugin.json. Its `execution` profile says
// how much authority it needs, least first: data < declarative < sandboxed-ui <
// trusted-worker. Akron installs only the DATA parts, as data:
//   themes          -> Akron looks (the bg/text/border colour tokens of
//                      src/styles/looks.css plus the accent), and an editor
//                      colour theme (tokens + tokenColors) for the IDE
//   terminalThemes  -> terminal palettes for the IDE terminal
//   fonts           -> @font-face families for the font pickers (WOFF/WOFF2 only)
//   syntaxes        -> TextMate grammars for the IDE editor (it runs vscode-textmate)
//   iconThemes      -> file icon themes for the IDE explorer
//   mcpServers      -> MCP servers listed through repo-packs, off until enabled
// Syntaxes, editor themes and icon themes become a generated VS Code-format
// extension in ~/.autobot/ide-extensions (the IDE's own declarative loader).
// Panels, commands, workers, hooks, events, custom editors, settings, status bar
// items, keybindings, VM recipes and language packs are never run or copied:
// they are listed as "not supported yet" with the reason. A plugin without a
// licence (manifest `license` or a LICENSE file) is refused.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const PROFILES = ['data', 'declarative', 'sandboxed-ui', 'trusted-worker'];
// Least profile Orca allows for each contribution point (Orca's contribution table).
const POINT_PROFILE = {
  themes: 'data', terminalThemes: 'data', iconThemes: 'data', fonts: 'data', syntaxes: 'data', languagePacks: 'data', newFiles: 'data',
  commands: 'declarative', keybindings: 'declarative', vmRecipes: 'declarative', statusBarItems: 'declarative', mcpServers: 'declarative',
  panels: 'sandboxed-ui', customEditors: 'sandboxed-ui', settings: 'sandboxed-ui',
  events: 'trusted-worker', hooks: 'trusted-worker',
};
const SUPPORTED = new Set(['themes', 'terminalThemes', 'iconThemes', 'fonts', 'syntaxes', 'mcpServers']);
const NOT_YET = {
  panels: 'Panels run the plugin\'s own web page code, and Akron does not run plugin code yet.',
  customEditors: 'Custom editors run the plugin\'s own web page code, and Akron does not run plugin code yet.',
  commands: 'Commands belong to Orca\'s command palette or run in the plugin\'s worker; Akron does not run them yet.',
  keybindings: 'Shortcuts only trigger the plugin\'s commands, which Akron does not run yet.',
  statusBarItems: 'Status bar items call the plugin\'s commands, which Akron does not run yet.',
  events: 'Events are delivered to the plugin\'s worker code, which Akron never runs.',
  hooks: 'Hooks run the plugin\'s worker code, which Akron never runs.',
  settings: 'Plugin settings are read by the plugin\'s own code, which Akron does not run.',
  vmRecipes: 'VM recipes run shell steps in Orca\'s workspaces; Akron does not run them yet.',
  newFiles: 'Akron has no "new file" menu for plugins yet.',
  languagePacks: 'Orca\'s interface strings do not map onto Akron\'s, so translations are not supported yet.',
  main: 'The plugin\'s worker (trusted-worker code) is never run by Akron.',
};
const RESERVED_PUBLISHERS = /^(stablyai|official|anthropic|openai|github|orca.*)$/i;
// Anchored (hunt 42): only the real GitHub repository, never a URL that merely ends in this path
// (https://evil.example/github.com/stablyai/orca-plugins).
const OFFICIAL_CATALOG = /^(?:https:\/\/github\.com\/|git@github\.com:)stablyai\/orca-plugins(?:\.git)?\/?$/i;
const KB = 1024;
const LIMIT = { theme: 16 * KB, iconTheme: 64 * KB, icon: 128 * KB, grammar: 3 * 1024 * KB, langConfig: 256 * KB, fontFace: 2 * 1024 * KB, fonts: 8 * 1024 * KB };
const XTERM_KEYS = ['foreground', 'background', 'cursor', 'cursorAccent', 'selectionBackground', 'selectionForeground', 'selectionInactiveBackground',
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
const ANSI = XTERM_KEYS.slice(7);

function home() { return process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot'); }
function root() { return path.join(home(), 'orca-plugins'); }
function stateFile() { return path.join(home(), 'orca-plugins.json'); }
function plugins() { return require('./plugins'); }
function ideExt() { return require('./ide-extensions'); }

function readState() {
  try { const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); return s && s.plugins && typeof s.plugins === 'object' ? s : { plugins: {} }; } catch (_) { return { plugins: {} }; }
}
// True when the state file exists but cannot be parsed: writing over it would forget every installed plugin.
function stateFileCorrupt() {
  try {
    if (!fs.existsSync(stateFile())) return false;
    const raw = fs.readFileSync(stateFile(), 'utf8');
    if (!raw.trim()) return false;
    const s = JSON.parse(raw);
    return !(s && typeof s === 'object' && !Array.isArray(s));
  } catch (_) { return true; }
}
// Atomic (temp file + rename), and never over an unreadable file: that one is kept as .bak and the write refused.
function writeState(s) {
  const f = stateFile();
  if (stateFileCorrupt()) {
    try { fs.copyFileSync(f, f + '.bak'); } catch (_) {}
    throw new Error('orca-plugins.json is unreadable; it was kept as orca-plugins.json.bak and not overwritten. Fix or remove it, then retry.');
  }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(s, null, 2)); fs.renameSync(tmp, f); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} throw e; }
}
function readJSONFile(file, max) {
  const st = fs.lstatSync(file);
  if (!st.isFile()) throw new Error('not a regular file');
  if (max && st.size > max) throw new Error(`larger than ${Math.round(max / KB)} KB`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// ── paths ──────────────────────────────────────────────────────────────────
const WIN_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
/** A plugin-relative path that stays inside the plugin, or null. */
function safeRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 512 || rel.includes('\0') || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return null;
  const parts = rel.replace(/\\/g, '/').replace(/^\.\//, '').split('/');
  if (parts.some((p) => !p || p === '..' || p === '.' || WIN_DEVICE.test(p))) return null;
  return parts.join('/');
}
/** Absolute path of a regular file (no symlink) inside `dir`, or null. */
function fileIn(dir, rel) {
  const r = safeRel(rel);
  if (!r) return null;
  const p = path.join(dir, r);
  try {
    // No component may be a symlink (a linked directory would reach outside the repo).
    let cur = path.resolve(dir);
    const parts = r.split('/');
    for (let i = 0; i < parts.length; i++) {
      cur = path.join(cur, parts[i]);
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return null;
      if (i === parts.length - 1 ? !st.isFile() : !st.isDirectory()) return null;
    }
    const real = fs.realpathSync(p), base = fs.realpathSync(dir);
    if (real !== base && !real.startsWith(base + path.sep)) return null;
    return p;
  } catch (_) { return null; }
}
// Longer than 64 characters: 55 kept plus a short hash, never a silent cut that two names could share (hunt 42).
const slug = (s) => {
  const t = String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (t.length <= 64) return t;
  return `${t.slice(0, 55).replace(/-+$/, '')}-${require('crypto').createHash('sha256').update(t).digest('hex').slice(0, 8)}`;
};

// ── colours ────────────────────────────────────────────────────────────────
// Values are parsed and written back as #rrggbb / rgba(): nothing from a theme
// file reaches the generated CSS as text.
function clamp255(n) { return Math.max(0, Math.min(255, Math.round(n))); }
function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}
function parseColor(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = h.split('').map((c) => c + c).join('');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
  }
  m = /^(rgba?|hsla?)\(\s*([^()]*)\)$/.exec(s);
  if (!m) return null;
  const parts = m[2].split(/\s*[,/]\s*|\s+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4 || !parts.every((p) => /^-?\d*\.?\d+(%|deg)?$/.test(p))) return null;
  const num = (p, scale) => (p.endsWith('%') ? (parseFloat(p) / 100) * scale : parseFloat(p));
  const a = parts[3] != null ? Math.max(0, Math.min(1, num(parts[3], 1))) : 1;
  if (m[1].startsWith('rgb')) return { r: clamp255(num(parts[0], 255)), g: clamp255(num(parts[1], 255)), b: clamp255(num(parts[2], 255)), a };
  const [r, g, b] = hslToRgb(parseFloat(parts[0]), parseFloat(parts[1]), parseFloat(parts[2]));
  return { r: clamp255(r), g: clamp255(g), b: clamp255(b), a };
}
const hex = (c) => '#' + [c.r, c.g, c.b].map((n) => clamp255(n).toString(16).padStart(2, '0')).join('');
const css = (c) => (c.a >= 1 ? hex(c) : `rgba(${c.r}, ${c.g}, ${c.b}, ${Math.round(c.a * 1000) / 1000})`);
const mix = (a, b, t) => ({ r: clamp255(a.r + (b.r - a.r) * t), g: clamp255(a.g + (b.g - a.g) * t), b: clamp255(a.b + (b.b - a.b) * t), a: 1 });
const over = (c, bg) => (c.a >= 1 ? c : mix(bg, { ...c, a: 1 }, c.a));
function luminance(c) {
  const ch = (n) => { const x = n / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
}
function contrast(a, b) { const l1 = luminance(a); const l2 = luminance(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }

/**
 * An Orca app theme ({ base, tokens }) -> Akron's look tokens. Throws with a
 * plain reason when the theme cannot make a readable look.
 */
function themeToLook(json) {
  if (!json || typeof json !== 'object') throw new Error('not a JSON object');
  const base = json.base === 'light' ? 'light' : json.base === 'dark' ? 'dark' : null;
  if (!base) throw new Error('"base" must be "light" or "dark"');
  const t = json.tokens && typeof json.tokens === 'object' ? json.tokens : {};
  const get = (k) => { const c = parseColor(t[k]); return c && c.a > 0 ? c : null; };
  const bgRaw = get('--background');
  const fgRaw = get('--foreground');
  if (!bgRaw || !fgRaw) throw new Error('--background and --foreground must be colours');
  const bg = { ...bgRaw, a: 1 };
  const fg = over(fgRaw, bg);
  if (contrast(bg, fg) < 4.5) throw new Error(`--foreground on --background is ${contrast(bg, fg).toFixed(2)}:1, below 4.5:1`);
  const dark = base === 'dark';
  const deep = dark ? { r: 0, g: 0, b: 0, a: 1 } : fg;
  const solid = (k, fallback) => { const c = get(k); return c ? over(c, bg) : fallback; };
  const readable = (k, fallback, min) => { const c = solid(k, null); return c && contrast(bg, c) >= min ? c : fallback; };
  const fgA = (a) => ({ ...fg, a });
  const accent = solid('--primary', null) || solid('--text-link', null) || solid('--ring', null);
  const tokens = {
    '--bg-000': hex(bg),
    '--bg-100': hex(solid('--card', solid('--sidebar', mix(bg, fg, 0.04)))),
    '--bg-200': hex(solid('--muted', solid('--accent', mix(bg, fg, 0.09)))),
    '--bg-300': hex(solid('--worktree-sidebar', mix(bg, deep, dark ? 0.22 : 0.1))),
    '--bg-400': hex(mix(bg, deep, dark ? 0.38 : 0.16)),
    '--text-000': hex(fg),
    '--text-100': hex(readable('--card-foreground', mix(fg, bg, 0.06), 4.5)),
    '--text-200': hex(mix(fg, bg, 0.18)),
    '--text-300': hex(readable('--muted-foreground', mix(fg, bg, 0.35), 3)),
    '--text-400': hex(mix(fg, bg, 0.45)),
    '--border': get('--border') ? css(get('--border')) : css(fgA(0.1)),
    '--border-strong': get('--input') ? css(get('--input')) : css(fgA(0.18)),
  };
  return { base, tokens, accent: accent ? hex(accent) : '' };
}

/** An Orca app theme -> a VS Code colour theme for the IDE editor (Orca's "code colors"). */
function themeToEditorTheme(json, label) {
  const t = (json && json.tokens) || {};
  const get = (k) => { const c = parseColor(t[k]); return c ? css(c) : ''; };
  const colors = {};
  const set = (key, ...tokens) => { for (const tk of tokens) { const v = get(tk); if (v) { colors[key] = v; return; } } };
  set('editor.background', '--editor-surface', '--background');
  set('editor.foreground', '--foreground');
  set('editorLineNumber.foreground', '--muted-foreground');
  set('editorCursor.foreground', '--ring', '--primary');
  set('editor.selectionBackground', '--editor-selection');
  set('editorWidget.background', '--popover');
  set('editorWidget.border', '--border');
  set('editor.lineHighlightBackground', '--accent');
  const tokenColors = [];
  for (const r of Array.isArray(json.tokenColors) ? json.tokenColors.slice(0, 512) : []) {
    if (!r || !r.scope || !r.settings) continue;
    const scope = Array.isArray(r.scope) ? r.scope.filter((x) => typeof x === 'string') : typeof r.scope === 'string' ? r.scope : null;
    if (!scope || (Array.isArray(scope) && !scope.length)) continue;
    const settings = {};
    const fgc = parseColor(r.settings.foreground);
    if (fgc) settings.foreground = hex(fgc);
    if (typeof r.settings.fontStyle === 'string' && /^((italic|bold|underline|strikethrough)( |$))*$/.test(r.settings.fontStyle)) settings.fontStyle = r.settings.fontStyle;
    if (Object.keys(settings).length) tokenColors.push({ scope, settings });
  }
  return { name: label, type: json.base === 'light' ? 'light' : 'dark', colors, tokenColors };
}

/** An Orca terminal theme -> an xterm palette. */
function terminalPalette(json) {
  if (!json || typeof json !== 'object' || !json.terminal || typeof json.terminal !== 'object') throw new Error('no "terminal" colours');
  const colors = {};
  for (const k of XTERM_KEYS) {
    const v = json.terminal[k];
    if (typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v.trim())) colors[k] = v.trim().toLowerCase();
  }
  if (!colors.background || !colors.foreground || !ANSI.some((k) => colors[k])) throw new Error('needs background, foreground and at least one ANSI colour (hex)');
  const mode = json.mode === 'light' || json.mode === 'dark' ? json.mode : (luminance(parseColor(colors.background)) > 0.5 ? 'light' : 'dark');
  return { mode, colors };
}

// ── manifest ───────────────────────────────────────────────────────────────
function readManifest(dir) {
  const p = path.join(dir, 'orca-plugin.json');
  let j;
  try { j = readJSONFile(p, 256 * KB); } catch (e) {
    return { ok: false, error: fs.existsSync(p) ? `orca-plugin.json: ${e.message}` : 'This folder has no orca-plugin.json, so it is not an Orca plugin.' };
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, error: 'orca-plugin.json is not an object.' };
  if (j.manifestVersion !== 1 && j.manifestVersion !== 2) return { ok: false, error: 'orca-plugin.json: manifestVersion must be 1 or 2.' };
  if (typeof j.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(j.id) || ['constructor', 'prototype'].includes(j.id)) return { ok: false, error: 'orca-plugin.json: id must be kebab-case.' };
  if (typeof j.name !== 'string' || !j.name.trim()) return { ok: false, error: 'orca-plugin.json: name is missing.' };
  if (typeof j.version !== 'string' || !j.version.trim()) return { ok: false, error: 'orca-plugin.json: version is missing.' };
  if (j.manifestVersion === 2 && !PROFILES.includes(j.execution)) return { ok: false, error: `orca-plugin.json: execution must be one of ${PROFILES.join(', ')}.` };
  return { ok: true, manifest: j };
}

/** Format 1 has no `execution`: the least profile that can run what it declares. */
function effectiveProfile(m) {
  if (PROFILES.includes(m.execution)) return m.execution;
  let level = 0;
  for (const [k, v] of Object.entries(m.contributes || {})) if (Array.isArray(v) && v.length && POINT_PROFILE[k]) level = Math.max(level, PROFILES.indexOf(POINT_PROFILE[k]));
  if (m.main) level = 3;
  return PROFILES[level];
}

function licenseOf(dir, m) {
  const file = (() => { try { return fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f) && fileIn(dir, f)) || ''; } catch (_) { return ''; } })();
  const spdx = typeof m.license === 'string' && m.license.trim() ? m.license.trim().slice(0, 120) : '';
  return { license: spdx || (file ? `See ${file}` : ''), licenseFile: file };
}

/** What Akron would install from a plugin folder and what it would not, and why. Writes nothing. */
function inspect(dir, { publisher = 'local', official = false } = {}) {
  const r = readManifest(dir);
  if (!r.ok) return { ok: false, error: r.error };
  const m = r.manifest;
  const pub = slug(publisher) || 'local';
  const key = `${pub}.${m.id}`;
  const execution = effectiveProfile(m);
  const { license, licenseFile } = licenseOf(dir, m);
  const c = m.contributes && typeof m.contributes === 'object' ? m.contributes : {};
  const supported = [];
  const unsupported = [];
  const problems = [];
  for (const [point, list] of Object.entries(c)) {
    if (!Array.isArray(list) || !list.length) continue;
    const need = POINT_PROFILE[point];
    if (need && PROFILES.indexOf(need) > PROFILES.indexOf(execution)) problems.push(`"${point}" needs the ${need} profile, but the plugin declares ${execution}`);
    const names = list.slice(0, 64).map((x) => String((x && (x.title || x.name || x.family || x.label || x.id || x.locale || x.event || x.on)) || point));
    if (SUPPORTED.has(point)) supported.push({ kind: point, names });
    else unsupported.push({ kind: point, names, reason: NOT_YET[point] || 'Akron does not know this contribution point yet.' });
  }
  if (m.main) unsupported.push({ kind: 'main', names: [String(m.main)], reason: NOT_YET.main });
  let refusal = '';
  if (RESERVED_PUBLISHERS.test(pub) && !official) refusal = `The publisher "${pub}" is reserved for Orca's official catalog.`;
  else if (/^orca-/.test(m.id) && !official) refusal = `Plugin ids starting "orca-" install only from Orca's official catalog.`;
  else if (problems.length) refusal = `orca-plugin.json is not valid: ${problems.join('; ')}.`;
  else if (!license) refusal = 'No licence: Akron installs only plugins that state one (a "license" field or a LICENSE file).';
  else if (!supported.length) {
    refusal = unsupported.length
      ? `Nothing Akron can install: ${execution === 'data' ? 'this plugin\'s parts are' : `this is a ${execution} plugin and its parts are`} not supported yet (${unsupported.map((u) => u.kind).join(', ')}).`
      : 'This plugin contributes nothing.';
  }
  return {
    ok: true, key, id: m.id, publisher: pub, name: m.name.trim().slice(0, 120), version: String(m.version).slice(0, 40),
    description: typeof m.description === 'string' ? m.description.slice(0, 400) : '', execution, license, licenseFile,
    repository: typeof m.repository === 'string' ? m.repository.slice(0, 300) : '', supported, unsupported, installable: !refusal, refusal, manifest: m,
  };
}

/** Catalog release -> the same supported/unsupported summary (before anything is downloaded). */
function classifyRelease(rel) {
  const r = rel && typeof rel === 'object' ? rel : {};
  const kinds = {};
  for (const c of Array.isArray(r.contributes) ? r.contributes : []) if (c && c.kind) (kinds[c.kind] = kinds[c.kind] || []).push(String(c.name || c.kind));
  if (!Object.keys(kinds).length && Array.isArray(r.types)) {
    const T = { 'app-theme': 'themes', 'terminal-theme': 'terminalThemes', 'icon-theme': 'iconThemes', syntax: 'syntaxes', 'interface-language': 'languagePacks', instructions: 'commands', panel: 'panels', editor: 'customEditors', worker: 'main' };
    for (const t of r.types) if (T[t]) kinds[T[t]] = [String(r.name || t)];
  }
  const supported = Object.keys(kinds).filter((k) => SUPPORTED.has(k)).map((k) => ({ kind: k, names: kinds[k] }));
  const unsupported = Object.keys(kinds).filter((k) => !SUPPORTED.has(k)).map((k) => ({ kind: k, names: kinds[k], reason: NOT_YET[k] || 'Akron does not know this contribution point yet.' }));
  const license = typeof r.license === 'string' ? r.license : '';
  let refusal = '';
  if (Object.keys(kinds).length && !supported.length) refusal = `Not supported yet: ${r.execution && r.execution !== 'data' ? `a ${r.execution} plugin` : 'its parts'} (${Object.keys(kinds).join(', ')}).`;
  return { execution: String(r.execution || ''), license, supported, unsupported, installable: !refusal, refusal };
}

// ── MCP servers (read by repo-packs.inspectRepo) ───────────────────────────
/** contributes.mcpServers -> Claude Code-style mcpServers definitions. */
function mcpDefinitions(m) {
  const out = {};
  const list = m && m.contributes && Array.isArray(m.contributes.mcpServers) ? m.contributes.mcpServers.slice(0, 16) : [];
  for (const s of list) {
    if (!s || typeof s.name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(s.name)) continue;
    if (typeof s.url === 'string' && /^https:\/\/[^\s]+$/i.test(s.url) && !s.command) { out[s.name] = { type: 'http', url: s.url }; continue; }
    if (typeof s.command !== 'string' || !s.command.trim() || s.url) continue;
    const def = { command: s.command.trim() };
    if (Array.isArray(s.args)) def.args = s.args.filter((a) => typeof a === 'string').slice(0, 64);
    if (s.env && typeof s.env === 'object' && !Array.isArray(s.env)) def.env = Object.fromEntries(Object.entries(s.env).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string'));
    out[s.name] = def;
  }
  return out;
}

// ── install ────────────────────────────────────────────────────────────────
function copyInto(src, destRoot, rel, max) {
  const from = fileIn(src, rel);
  if (!from) throw new Error(`${rel}: missing or outside the plugin`);
  const st = fs.statSync(from);
  if (max && st.size > max) throw new Error(`${rel}: larger than ${Math.round(max / KB)} KB`);
  const to = path.join(destRoot, safeRel(rel));
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  return to;
}

const FONT_MAGIC = { '.woff': 'wOFF', '.woff2': 'wOF2' };
function cleanFamily(s) { return String(s || '').replace(/[\u0000-\u001f"'\\;{}<>()]/g, '').replace(/\s+/g, ' ').trim().slice(0, 64); }

/**
 * Install the data parts of the Orca plugin in `dir`.
 * opts: { publisher, source, catalog, official }
 */
function installFromDir(dir, opts = {}) {
  const src = path.resolve(dir);
  const info = inspect(src, opts);
  if (!info.ok) return info;
  if (!info.installable) return { ok: false, key: info.key, error: info.refusal, info: strip(info) };
  if (stateFileCorrupt()) {
    try { fs.copyFileSync(stateFile(), stateFile() + '.bak'); } catch (_) {}
    return { ok: false, key: info.key, error: 'orca-plugins.json is unreadable; it was kept as orca-plugins.json.bak and not overwritten. Fix or remove it, then retry.' };
  }
  const m = info.manifest;
  const c = m.contributes || {};
  const st = readState();
  const old = st.plugins[info.key] || null;
  // A key (publisher.id) belongs to the source it was first installed from: a catalog entry or
  // repository cannot take over another source's plugin unless the user confirms.
  if (old && !opts.confirmOverwrite && sourceId(old) !== sourceId(opts)) {
    return { ok: false, key: info.key, ownerMismatch: true, needsConfirm: true, error: `${info.key} is already installed from ${sourceLabel(old)}; installing it from ${sourceLabel(opts)} would replace it. Confirm to replace it.`, info: strip(info) };
  }
  const dest = path.join(root(), info.key);
  sweepOrca(dest, info.key);
  // A reinstall that reuses the old IDE extension's id overwrites it: keep a copy to put back on failure. Taken
  // BEFORE anything is moved (round 18): if the copy cannot be made, nothing is touched and the install stops.
  let ideSnap = '';
  if (old && old.ideExtension) {
    try {
      const od = path.join(ideExt().extDir(), old.ideExtension);
      if (fs.existsSync(path.join(od, 'package.json'))) {
        ideSnap = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-orca-idesnap-'));
        fs.cpSync(od, ideSnap, { recursive: true });
      }
    } catch (e) {
      if (ideSnap) { try { fs.rmSync(ideSnap, { recursive: true, force: true }); } catch (_) {} }
      return { ok: false, key: info.key, error: `Could not keep a copy of the installed version's editor parts (${(e && (e.code || e.message)) || e}); nothing was changed.`, info: strip(info) };
    }
  }
  // The old copy and its record stay until the new one is complete: it is moved aside, not deleted.
  let backup = '';
  if (fs.existsSync(dest)) {
    backup = `${dest}.old-${process.pid}-${Date.now().toString(36)}`;
    try { fs.renameSync(dest, backup); } catch (e) {
      // the installed copy is busy (antivirus, an open file on Windows): stop untouched, and drop the snapshot (round 19)
      if (ideSnap) { try { fs.rmSync(ideSnap, { recursive: true, force: true }); } catch (_) {} }
      return { ok: false, key: info.key, error: `The installed copy could not be moved aside (${(e && (e.code || e.message)) || e}); nothing was changed. Close what is using it and try again.`, info: strip(info) };
    }
  }
  try { fs.mkdirSync(dest, { recursive: true }); } catch (e) {
    if (backup) { try { fs.renameSync(backup, dest); } catch (_) {} }
    if (ideSnap) { try { fs.rmSync(ideSnap, { recursive: true, force: true }); } catch (_) {} }
    return { ok: false, key: info.key, error: `Could not create the plugin folder (${(e && (e.code || e.message)) || e}); nothing was changed.`, info: strip(info) };
  }
  const warnings = [];
  const rec = {
    key: info.key, id: info.id, publisher: info.publisher, name: info.name, version: info.version, description: info.description,
    execution: info.execution, license: info.license, repository: info.repository, source: String(opts.source || ''), catalog: opts.catalog || null,
    dir: dest, installedAt: Date.now(), supported: info.supported, unsupported: info.unsupported,
    looks: [], terminalThemes: [], fonts: [], editorThemes: 0, syntaxes: [], iconThemes: [], mcp: [], pack: null, ideExtension: null, warnings,
  };
  try {
    // Only what Akron uses is copied: the manifest, the licence and the data files.
    fs.copyFileSync(path.join(src, 'orca-plugin.json'), path.join(dest, 'orca-plugin.json'));
    if (info.licenseFile) copyInto(src, dest, info.licenseFile, 256 * KB);
    const ide = { languages: [], grammars: [], themes: [], iconThemes: [] };
    const ideFiles = new Map(); // rel in the generated extension -> { text } or { file } (absolute source path)

    // App themes -> looks (+ editor colour themes).
    const parsed = [];
    for (const t of Array.isArray(c.themes) ? c.themes.slice(0, 64) : []) {
      const label = String((t && (t.title || t.label || t.id)) || 'Theme').slice(0, 80);
      try {
        const file = copyInto(src, dest, t && t.path, LIMIT.theme);
        const json = JSON.parse(fs.readFileSync(file, 'utf8'));
        parsed.push({ id: slug(t.id || label) || 'theme', label, look: themeToLook(json) });
        const rel = `themes/${slug(t.id || label) || 'theme'}-${ide.themes.length}.json`;
        ideFiles.set(rel, { text: JSON.stringify(themeToEditorTheme(json, `${label} (Orca)`), null, 2) });
        ide.themes.push({ label: `${label} (Orca)`, uiTheme: json.base === 'light' ? 'vs' : 'vs-dark', path: `./${rel}` });
      } catch (e) { warnings.push(`Theme "${label}" skipped: ${e.message}`); }
    }
    rec.looks = looksFor(info, parsed);
    rec.editorThemes = ide.themes.length;

    for (const t of Array.isArray(c.terminalThemes) ? c.terminalThemes.slice(0, 64) : []) {
      const label = String((t && (t.title || t.label || t.id)) || 'Terminal').slice(0, 80);
      try {
        const file = copyInto(src, dest, t && t.path, LIMIT.theme);
        const p = terminalPalette(JSON.parse(fs.readFileSync(file, 'utf8')));
        rec.terminalThemes.push({ id: `orca-${slug(info.key)}-${slug(t.id || label) || 'terminal'}`, label, ...p });
      } catch (e) { warnings.push(`Terminal theme "${label}" skipped: ${e.message}`); }
    }

    let fontBytes = 0;
    for (const f of Array.isArray(c.fonts) ? c.fonts.slice(0, 8) : []) {
      const family = cleanFamily(f && f.family);
      if (!family) { warnings.push('A font without a family name was skipped.'); continue; }
      const faces = [];
      for (const face of Array.isArray(f.faces) ? f.faces.slice(0, 8) : []) {
        const rel = safeRel(face && face.path);
        const ext = rel ? path.extname(rel).toLowerCase() : '';
        try {
          if (!FONT_MAGIC[ext]) throw new Error('only WOFF and WOFF2 files are used');
          const from = fileIn(src, rel);
          if (!from) throw new Error('missing or outside the plugin');
          const head = Buffer.alloc(4);
          const fd = fs.openSync(from, 'r'); try { fs.readSync(fd, head, 0, 4, 0); } finally { fs.closeSync(fd); }
          if (head.toString('latin1') !== FONT_MAGIC[ext]) throw new Error(`its first bytes are not ${ext.slice(1).toUpperCase()}`);
          const size = fs.statSync(from).size;
          if (fontBytes + size > LIMIT.fonts) throw new Error('the plugin\'s fonts are over 8 MB together');
          copyInto(src, dest, rel, LIMIT.fontFace);
          fontBytes += size;
          const weight = typeof face.weight === 'string' && /^\d{1,3}( \d{1,3})?$/.test(face.weight.trim()) ? face.weight.trim() : '400';
          faces.push({ path: rel, format: ext === '.woff2' ? 'woff2' : 'woff', weight, style: face.style === 'italic' ? 'italic' : 'normal' });
        } catch (e) { warnings.push(`Font "${family}" file ${(face && face.path) || '?'} skipped: ${e.message}`); }
      }
      // Like Orca, the plugin is named in the family so it never replaces an installed font.
      if (faces.length) rec.fonts.push({ family: `${family} (${info.key})`, original: family, faces });
    }

    for (const s of Array.isArray(c.syntaxes) ? c.syntaxes.slice(0, 16) : []) {
      const title = String((s && (s.title || s.id)) || 'Language').slice(0, 80);
      try {
        if (!s || typeof s.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(s.id)) throw new Error('bad language id');
        if (typeof s.scopeName !== 'string' || !/^[\w.-]{1,128}$/.test(s.scopeName)) throw new Error('bad scopeName');
        const g = copyInto(src, dest, s.path, LIMIT.grammar);
        JSON.parse(fs.readFileSync(g, 'utf8'));
        const grel = `syntaxes/${slug(s.id)}.tmLanguage.json`;
        ideFiles.set(grel, { file: g });
        const lang = { id: s.id, aliases: [title], extensions: (Array.isArray(s.extensions) ? s.extensions : []).filter((x) => typeof x === 'string' && /^\.[^\s/\\]{1,40}$/.test(x)).slice(0, 32), filenames: (Array.isArray(s.filenames) ? s.filenames : []).filter((x) => typeof x === 'string' && /^[^\s/\\]{1,80}$/.test(x) && x !== '.' && x !== '..').slice(0, 32) };
        if (s.configuration) {
          try {
            const cf = copyInto(src, dest, s.configuration, LIMIT.langConfig);
            JSON.parse(fs.readFileSync(cf, 'utf8'));
            const crel = `syntaxes/${slug(s.id)}.language-configuration.json`;
            ideFiles.set(crel, { file: cf });
            lang.configuration = `./${crel}`;
          } catch (e) { warnings.push(`Language configuration for "${title}" skipped: ${e.message}`); }
        }
        ide.languages.push(lang);
        ide.grammars.push({ language: s.id, scopeName: s.scopeName, path: `./${grel}` });
        rec.syntaxes.push({ id: s.id, title, scopeName: s.scopeName, extensions: lang.extensions });
      } catch (e) { warnings.push(`Syntax "${title}" skipped: ${e.message}`); }
    }

    for (const t of Array.isArray(c.iconThemes) ? c.iconThemes.slice(0, 32) : []) {
      const label = String((t && (t.title || t.label || t.id)) || 'Icons').slice(0, 80);
      try {
        const file = copyInto(src, dest, t && t.path, LIMIT.iconTheme);
        const j = JSON.parse(fs.readFileSync(file, 'utf8'));
        const tid = slug(t.id || label) || 'icons';
        const defs = {};
        const idFor = new Map();
        let mappings = 0;
        const def = (rel) => {
          const r = safeRel(rel);
          if (!r || !/\.svg$/i.test(r) || mappings >= 512) return null;
          if (idFor.has(r)) return idFor.get(r);
          const from = fileIn(src, r);
          if (!from || fs.statSync(from).size > LIMIT.icon) return null;
          const id = `i${idFor.size}`;
          idFor.set(r, id);
          const irel = `icons/${tid}/${r}`;
          ideFiles.set(irel, { file: from });
          defs[id] = { iconPath: `./${r}` };
          return id;
        };
        const out = { iconDefinitions: defs };
        const icons = j.icons && typeof j.icons === 'object' ? j.icons : {};
        const pick = (k, v) => { const id = def(v); if (id) { out[k] = id; mappings++; } };
        pick('file', icons.file); pick('folder', icons.folder); pick('folderExpanded', icons['folder-open']);
        for (const k of ['fileNames', 'fileExtensions', 'folderNames', 'folderNamesExpanded']) {
          if (!j[k] || typeof j[k] !== 'object') continue;
          out[k] = {};
          for (const [name, v] of Object.entries(j[k])) { const id = def(v); if (id) { out[k][String(name).toLowerCase()] = id; mappings++; } }
        }
        if (!Object.keys(defs).length) throw new Error('no usable SVG icons');
        ideFiles.set(`icons/${tid}/theme.json`, { text: JSON.stringify(out, null, 2) });
        ide.iconThemes.push({ id: tid, label: `${label} (Orca)`, path: `./icons/${tid}/theme.json` });
        rec.iconThemes.push({ id: tid, label });
      } catch (e) { warnings.push(`Icon theme "${label}" skipped: ${e.message}`); }
    }

    // Syntaxes, editor themes and icon themes go through the IDE's own declarative loader.
    if (ide.languages.length || ide.themes.length || ide.iconThemes.length) {
      const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-orca-ide-'));
      try {
        const contributes = {};
        for (const k of ['languages', 'grammars', 'themes', 'iconThemes']) if (ide[k].length) contributes[k] = ide[k];
        fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name: `orca-${info.id}`, publisher: info.publisher, displayName: `${info.name} (Orca plugin)`, version: info.version, description: info.description, license: info.license, contributes }, null, 2));
        for (const [rel, v] of ideFiles) {
          const to = path.join(stage, rel);
          fs.mkdirSync(path.dirname(to), { recursive: true });
          if (v.text != null) fs.writeFileSync(to, v.text); else fs.copyFileSync(v.file, to);
        }
        if (info.licenseFile) fs.copyFileSync(path.join(src, info.licenseFile), path.join(stage, 'LICENSE'));
        const r = ideExt().importFromFolder(stage, `orca:${info.key}`);
        if (r && r.ok) rec.ideExtension = r.id; else warnings.push(`IDE parts not added: ${(r && r.error) || 'unknown error'}`);
      } finally { fs.rmSync(stage, { recursive: true, force: true }); }
    }

    // MCP servers: listed through repo-packs (from the installed copy, which holds no
    // skills or agents), off until the user enables each one.
    const mcp = mcpDefinitions(m);
    if (Object.keys(mcp).length) {
      const packSlug = `orca-${slug(info.key.replace('.', '-'))}`;
      // A pack id another source owns (a git plugin of the same name) is refused, never replaced; this
      // plugin's own earlier pack may move to its new source.
      const packed = plugins().installPack(dest, packSlug, { url: rec.source, takeOver: Boolean(old && old.pack === packSlug) });
      if (packed && packed.ok === false) throw new Error(packed.error || 'its MCP servers could not be listed');
      rec.pack = packSlug;
      rec.mcp = Object.keys(mcp);
    }

    if (!rec.looks.length && !rec.terminalThemes.length && !rec.fonts.length && !rec.ideExtension && !rec.pack) {
      throw new Error(warnings.length ? warnings.join(' ') : 'nothing usable was found');
    }
  } catch (e) {
    // Only parts the old version does not also hold are removed; the old version's IDE extension is re-imported.
    try { if (rec.ideExtension && !(old && old.ideExtension === rec.ideExtension)) ideExt().remove(rec.ideExtension); } catch (_) {}
    try {
      if (ideSnap && (!rec.ideExtension || rec.ideExtension === old.ideExtension)) ideExt().importFromFolder(ideSnap, `orca:${info.key}`);
    } catch (_) {}
    try { if (rec.pack && !(old && old.pack === rec.pack)) plugins().uninstallPack(rec.pack); } catch (_) {}
    if (ideSnap) fs.rmSync(ideSnap, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
    // A failed reinstall puts the old copy back; its record was never touched.
    if (backup) { try { fs.renameSync(backup, dest); } catch (_) {} }
    return { ok: false, key: info.key, error: `${info.name}: ${e.message}` };
  }
  if (ideSnap) fs.rmSync(ideSnap, { recursive: true, force: true });
  const st2 = readState();
  st2.plugins[info.key] = rec;
  writeState(st2);
  if (backup) fs.rmSync(backup, { recursive: true, force: true });
  // Parts the old version had and the new one does not are cleaned up now that the new one is in.
  if (old) {
    if (old.ideExtension && old.ideExtension !== rec.ideExtension) { try { ideExt().remove(old.ideExtension); } catch (_) {} }
    if (old.pack && old.pack !== rec.pack) { try { plugins().uninstallPack(old.pack); } catch (_) {} }
  }
  return { ok: true, key: info.key, plugin: rec };
}

function normSource(u) { return plugins().normGitUrl(String(u || '').split('#')[0]); }
/** Where an install came from: the catalog it was listed in, else its repository. */
function sourceId(x) { return x && x.catalog ? `catalog:${x.catalog}` : `repo:${normSource(x && x.source)}`; }
function sourceLabel(x) { return x && x.catalog ? `catalog ${x.catalog}` : (x && x.source ? String(x.source).split('#')[0] : 'a local folder'); }

function strip(info) { const { manifest, ...rest } = info; return rest; }

/** Themes of one plugin -> looks: one dark + one light theme make one look; otherwise one look per theme. */
function looksFor(info, parsed) {
  const dark = parsed.filter((p) => p.look.base === 'dark');
  const light = parsed.filter((p) => p.look.base === 'light');
  const mk = (id, label, d, l) => {
    const look = { id: `orca-${slug(info.key)}${id ? '-' + id : ''}`, label, plugin: info.key };
    if (d) { look.dark = d.look.tokens; look.accent = d.look.accent; }
    if (l) { look.light = l.look.tokens; look.lightAccent = l.look.accent; if (!look.accent) look.accent = l.look.accent; }
    if (!d || !l) look.only = d ? 'dark' : 'light';
    return look;
  };
  if (dark.length === 1 && light.length === 1) return [mk('', info.name, dark[0], light[0])];
  return parsed.map((p) => mk(p.id, p.label, p.look.base === 'dark' ? p : null, p.look.base === 'light' ? p : null));
}

function lookCss(look) {
  const block = (tokens) => Object.entries(tokens).map(([k, v]) => `${k}: ${v};`).join(' ') + ` background: ${tokens['--bg-000']};`;
  const sel = `.app.app[data-look="${look.id}"]`;
  const out = [];
  if (look.dark) out.push(`${sel}:not([data-theme="light"]) { ${block(look.dark)} }`);
  if (look.light) out.push(`${sel}[data-theme="light"] { ${block(look.light)} }`);
  return out.join('\n');
}

// ── git sources ────────────────────────────────────────────────────────────
function git(args, cwd) {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'protocol.ext.allow=never', ...args], { cwd: cwd || undefined, timeout: 180000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() || (err ? err.message : '') });
    });
  });
}
function ownerOf(url) { const m = /github\.com[/:]([\w.-]+)\/[\w.-]+?(\.git)?$/i.exec(String(url || '')); return m ? m[1].toLowerCase() : ''; }

/** `sub` inside `root`, judged by real paths: a symlink in the repository cannot lead out of it. */
function folderInside(root, sub) {
  try {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(sub ? path.join(root, sub) : root);
    const rel = path.relative(realRoot, real);
    return rel.startsWith('..') || path.isAbsolute(rel) ? null : real;
  } catch (_) { return null; }
}

async function shallowClone(url, ref) {
  const tmpRoot = path.join(plugins().gitPluginsDir(), '.orca-tmp');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'src-'));
  const branch = String(ref || '').replace(/^refs\/(tags|heads)\//, '');
  if (branch && !plugins().SAFE_REF.test(branch)) { fs.rmSync(dir, { recursive: true, force: true }); return { ok: false, error: 'Invalid branch or tag name' }; }
  const args = ['clone', '--depth', '1', ...(branch ? ['--branch', branch] : []), url, dir];
  const r = await git(args);
  if (!r.ok) { fs.rmSync(dir, { recursive: true, force: true }); return { ok: false, error: r.stderr || 'git clone failed' }; }
  return { ok: true, dir };
}

/** Install from a GitHub repository ("owner/name", a URL) or a local git path; `subdir` for a plugin in a folder. */
async function installFromRepo(spec, { subdir = '', confirmOverwrite = false } = {}) {
  const n = require('./plugin-marketplaces').normalizeSpec(spec);
  if (!n) return { ok: false, error: 'Enter a repository as owner/name or a git URL.' };
  const sub = subdir ? safeRel(String(subdir)) : '';
  if (subdir && !sub) return { ok: false, error: 'The folder must be inside the repository.' };
  const got = await shallowClone(n.url);
  if (!got.ok) return got;
  try {
    const dir = folderInside(got.dir, sub);
    if (!dir) return { ok: false, error: 'The folder must be inside the repository.' };
    if (!fs.existsSync(path.join(dir, 'orca-plugin.json')) && fs.existsSync(path.join(dir, 'orca-catalog.json'))) {
      return { ok: false, error: 'This repository is an Orca catalog: add it under Plugin marketplaces and install plugins from there.' };
    }
    return installFromDir(dir, { publisher: ownerOf(n.url) || 'local', source: n.url + (sub ? `#${sub}` : ''), confirmOverwrite });
  } finally { fs.rmSync(got.dir, { recursive: true, force: true }); }
}

/** Install a catalog entry (an orca-catalog.json marketplace added through plugin-marketplaces.js). */
async function installFromCatalog(marketplace, entry, { confirmOverwrite = false } = {}) {
  if (!entry || typeof entry.id !== 'string') return { ok: false, error: 'Not a catalog entry.' };
  const rel = Array.isArray(entry.releases) && entry.releases[0] ? entry.releases[0] : {};
  const pre = classifyRelease(rel);
  if (!pre.installable) return { ok: false, error: `${rel.name || entry.id}: ${pre.refusal}` };
  const s = entry.source || {};
  if (s.kind !== 'git' || typeof s.url !== 'string') return { ok: false, error: `${entry.id}: only git sources are supported.` };
  const sub = s.path ? safeRel(s.path) : '';
  if (s.path && !sub) return { ok: false, error: `${entry.id}: its folder is outside the repository.` };
  const official = OFFICIAL_CATALOG.test(String(marketplace.url || '').replace(/\/+$/, ''));
  const publisher = entry.id.includes('.') ? entry.id.split('.')[0] : (ownerOf(s.url) || 'local');
  const opts = { publisher, official, source: s.url + (sub ? `#${sub}` : ''), catalog: marketplace.id, confirmOverwrite };
  const same = (a, b) => String(a || '').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase() === String(b || '').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase();
  // A plugin in the catalog's own repository is read from the catalog clone.
  if (same(s.url, marketplace.url) && marketplace.dir) {
    const d = folderInside(marketplace.dir, sub);
    if (!d) return { ok: false, error: `${entry.id}: its folder is outside the repository.` };
    return installFromDir(d, opts);
  }
  // A catalog is remote JSON: its plugin sources are https or ssh, never file:// or a local path.
  if (!plugins().isAllowedRemoteSource(s.url)) return { ok: false, error: `${entry.id}: its source must be an https or ssh git URL.` };
  const got = await shallowClone(s.url, s.ref);
  if (!got.ok) return got;
  try {
    if (rel.commit && /^[0-9a-f]{40}$/i.test(rel.commit)) {
      const head = await git(['rev-parse', 'HEAD'], got.dir);
      if (head.stdout !== rel.commit) {
        const f = await git(['fetch', '--depth', '1', 'origin', rel.commit], got.dir);
        const co = f.ok ? await git(['checkout', '--detach', 'FETCH_HEAD'], got.dir) : f;
        if (!co.ok) return { ok: false, error: `${entry.id}: the catalog pins commit ${rel.commit.slice(0, 12)}, which could not be fetched.` };
      }
    }
    const d = folderInside(got.dir, sub);
    if (!d) return { ok: false, error: `${entry.id}: its folder is outside the repository.` };
    return installFromDir(d, opts);
  } finally { fs.rmSync(got.dir, { recursive: true, force: true }); }
}

// ── list / remove / appearance ─────────────────────────────────────────────
// Crash leftovers: `<key>.old-*` (the previous copy moved aside during an install). Restores the newest when the
// plugin folder is missing or incomplete, otherwise deletes stale ones; a folder with no record is removed so the
// state and the disk agree. Once per process and root from list(); under no lock needed (installs are synchronous).
const _orcaSwept = new Set();
function sweepOrca(dest, key) {
  try {
    const hasManifest = (d) => fs.existsSync(path.join(d, 'orca-plugin.json'));
    const r = plugins().sweepLeftovers(dest, { isGood: hasManifest });
    if (r.restored && key && !readState().plugins[key]) fs.rmSync(dest, { recursive: true, force: true });
  } catch (_) {}
}
function sweepOrcaAll() {
  const r = path.resolve(root());
  if (_orcaSwept.has(r)) return;
  _orcaSwept.add(r);
  let names; try { names = fs.readdirSync(r); } catch (_) { return; }
  const keys = new Set();
  for (const n of names) { const m = /^(.+)\.old-\d+-/.exec(n); if (m) keys.add(m[1]); }
  for (const k of keys) sweepOrca(path.join(r, k), k);
}
function list() {
  sweepOrcaAll();
  const st = readState();
  return Object.values(st.plugins).sort((a, b) => a.installedAt - b.installedAt).map((p) => {
    let mcp = [];
    if (p.pack) {
      const man = plugins().repoPackManifest(p.pack);
      const avail = (man && man.mcp && man.mcp.available) || {};
      mcp = Object.keys(avail).map((name) => ({ name, enabled: ((man.mcp && man.mcp.enabled) || []).includes(name), command: avail[name].url || [avail[name].command, ...(avail[name].args || [])].join(' ') }));
    }
    return { ...p, mcp };
  });
}
function isInstalled(key) { return Boolean(readState().plugins[String(key || '').toLowerCase()]); }

function remove(key, { keepState = false } = {}) {
  if (!keepState && stateFileCorrupt()) return { ok: false, error: 'orca-plugins.json is unreadable; fix or remove it, then retry.' };
  const st = readState();
  const k = String(key || '').toLowerCase();
  const p = st.plugins[k];
  if (!p) return { ok: false, error: `No Orca plugin ${key}` };
  if (p.ideExtension) { try { ideExt().remove(p.ideExtension); } catch (_) {} }
  if (p.pack) { try { plugins().uninstallPack(p.pack); } catch (_) {} }
  const dir = path.resolve(p.dir || '');
  if (dir.startsWith(path.resolve(root()) + path.sep)) fs.rmSync(dir, { recursive: true, force: true });
  if (!keepState) { delete st.plugins[k]; writeState(st); }
  return { ok: true, key: k };
}

/** What the renderer applies: look CSS, terminal palettes and @font-face rules (fonts as data: URLs). */
function appearance() {
  const looks = [];
  const terminalThemes = [];
  const fonts = [];
  const cssParts = [];
  for (const p of Object.values(readState().plugins)) {
    for (const l of p.looks || []) {
      const swatch = (t) => (t ? [t['--bg-000'], t['--bg-100'], t['--text-000']] : null);
      looks.push({ id: l.id, label: l.label, plugin: p.name, accent: l.accent || '', lightAccent: l.lightAccent || l.accent || '', only: l.only || '', dark: swatch(l.dark) || swatch(l.light), light: swatch(l.light) || swatch(l.dark) });
      cssParts.push(lookCss(l));
    }
    for (const t of p.terminalThemes || []) terminalThemes.push({ ...t, plugin: p.name });
    for (const f of p.fonts || []) {
      const faces = [];
      for (const face of f.faces || []) {
        const file = fileIn(p.dir, face.path);
        if (!file) continue;
        const data = fs.readFileSync(file).toString('base64');
        faces.push(`@font-face { font-family: "${f.family}"; src: url(data:font/${face.format};base64,${data}) format("${face.format}"); font-weight: ${face.weight}; font-style: ${face.style}; font-display: swap; }`);
      }
      if (faces.length) { fonts.push({ family: f.family, original: f.original, plugin: p.name }); cssParts.push(...faces); }
    }
  }
  return { ok: true, looks, terminalThemes, fonts, css: cssParts.join('\n') };
}

module.exports = {
  PROFILES, SUPPORTED: [...SUPPORTED], NOT_YET,
  readManifest, inspect: (dir, opts) => { const r = inspect(dir, opts); return r.ok ? strip(r) : r; }, classifyRelease, mcpDefinitions,
  parseColor, themeToLook, themeToEditorTheme, terminalPalette, lookCss,
  installFromDir, installFromRepo, installFromCatalog, list, isInstalled, remove, appearance, root, stateFile,
};
