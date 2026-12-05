'use strict';
/**
 * IDE extensions: VS Code-format extensions in Akron's IDE.
 *
 * What runs: the declarative parts — color themes, file icon themes,
 * snippets, language definitions + language-configuration.json, TextMate
 * grammars (incl. injections and embedded languages), settings
 * (contributes.configuration) and the command list. Parsing of those lives in
 * ide-contributions.js. Code that needs VS Code's extension host (language
 * servers, commands written against the `vscode` API) is never run: the
 * Extensions view labels such extensions "declarative parts installed; code
 * features not supported" and their commands show as unavailable.
 *
 * Akron extensions (made in Akron, "akron": { "main": "extension.js" } in
 * package.json) may also run JavaScript with Akron's IDE API, once the user
 * enables "Allow code" for that extension.
 *
 * Sources: built-ins shipped with Akron (copied to the user folder on first
 * run so they can be edited), VS Code / Cursor / Windsurf / VSCodium /
 * Antigravity installs on this computer, .vsix files, and the Open VSX
 * marketplace. Everything lives in ~/.autobot/ide-extensions/<id>/ and every
 * file can be edited; changes apply on Reload.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('./ide-contributions');

const OPEN_VSX = 'https://open-vsx.org/api';

function home() { return process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'); }
function extDir() { return path.join(home(), 'ide-extensions'); }
function regFile() { return path.join(extDir(), 'registry.json'); }

function readReg() {
  try { const j = JSON.parse(fs.readFileSync(regFile(), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; }
}
function writeReg(r) {
  fs.mkdirSync(extDir(), { recursive: true });
  fs.writeFileSync(regFile(), JSON.stringify(r, null, 2));
}

/** JSON with comments and trailing commas (VS Code theme / snippet files). */
function parseJsonc(text) {
  let out = '';
  let i = 0;
  const s = String(text || '').replace(/^﻿/, '');
  while (i < s.length) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') { if (s[j] === '\\') j++; j++; }
      out += s.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') { i = s.indexOf('*/', i + 2); i = i < 0 ? s.length : i + 2; continue; }
    out += c; i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function readJsonc(file) { return parseJsonc(fs.readFileSync(file, 'utf8')); }
/** package.json with package.nls.json %placeholders% resolved. */
function readPkg(dir) { return C.readPackage(dir); }

function safeId(pkg) {
  return `${pkg.publisher || 'local'}.${pkg.name || 'extension'}`.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}

/** Files an extension's contributions point at (plus metadata). */
function contributedFiles(root, pkg) {
  const c = pkg.contributes || {};
  const rel = new Set(['package.json']);
  for (const t of c.themes || []) if (t && t.path) rel.add(t.path);
  for (const s of c.snippets || []) if (s && s.path) rel.add(s.path);
  for (const l of c.languages || []) if (l && l.configuration) rel.add(l.configuration);
  for (const g of c.grammars || []) if (g && g.path) rel.add(g.path);
  for (const t of c.iconThemes || []) {
    if (!t || !t.path) continue;
    rel.add(t.path);
    for (const f of C.iconThemeFiles(root, t.path)) rel.add(f);
  }
  rel.add('package.nls.json');
  if (pkg.icon) rel.add(pkg.icon);
  if (pkg.akron && pkg.akron.main) rel.add(pkg.akron.main);
  for (const f of fs.readdirSync(root)) if (/^(license|licence|readme|changelog|notice)/i.test(f)) rel.add(f);
  // Theme files can include other theme files.
  for (const t of c.themes || []) {
    let p = t && t.path ? path.join(root, t.path) : '';
    for (let n = 0; p && n < 5; n++) {
      try { const j = readJsonc(p); if (!j.include) break; const inc = path.join(path.dirname(p), j.include); rel.add(path.relative(root, inc)); p = inc; } catch (_) { break; }
    }
  }
  return [...rel].map((r) => r.replace(/^\.\//, '')).filter((r) => !r.startsWith('..') && !path.isAbsolute(r));
}

/** Small data: URL for an extension's own icon (shown in the Extensions view). */
function iconData(dir, pkg) {
  try {
    if (!pkg || !pkg.icon) return '';
    const f = path.join(dir, pkg.icon);
    if (!f.startsWith(dir) || fs.statSync(f).size > 300 * 1024) return '';
    const ext = path.extname(f).toLowerCase();
    const mime = ext === '.svg' ? 'image/svg+xml' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
    return `data:${mime};base64,` + fs.readFileSync(f).toString('base64');
  } catch (_) { return ''; }
}

function summary(pkg) {
  const c = pkg.contributes || {};
  return {
    themes: (c.themes || []).length,
    snippets: (c.snippets || []).length,
    languages: (c.languages || []).length,
    grammars: (c.grammars || []).length,
    iconThemes: (c.iconThemes || []).length,
    settings: C.configurationOf(pkg).length,
    commands: C.commandsOf(pkg).length,
    hasCode: Boolean(pkg.main || pkg.browser),
    akronCode: Boolean(pkg.akron && pkg.akron.main),
  };
}

function importFromFolder(srcRoot, source, { targetDir = extDir(), builtin = false } = {}) {
  const pkgFile = path.join(srcRoot, 'package.json');
  if (!fs.existsSync(pkgFile)) return { ok: false, error: 'No package.json in ' + srcRoot };
  const pkg = readPkg(srcRoot);
  const id = safeId(pkg);
  const dest = path.join(targetDir, id);
  fs.rmSync(dest, { recursive: true, force: true });
  for (const r of contributedFiles(srcRoot, pkg)) {
    const from = path.join(srcRoot, r);
    if (!fs.existsSync(from) || !fs.statSync(from).isFile()) continue;
    const to = path.join(dest, r);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  if (targetDir === extDir()) {
    const reg = readReg();
    const prev = reg[id] || {};
    reg[id] = { enabled: prev.enabled !== false, allowCode: Boolean(prev.allowCode), source, builtin: builtin || Boolean(prev.builtin), installedAt: Date.now() };
    writeReg(reg);
  }
  return { ok: true, id, path: dest, name: pkg.displayName || pkg.name, summary: summary(pkg) };
}

/** Remove an installed extension (its folder and registry entry). Item 53: Orca plugins remove their generated one. */
function remove(id) {
  const reg = readReg();
  if (!id || String(id).startsWith('__') || !reg[id]) return { ok: false, error: 'Unknown extension' };
  const dir = path.resolve(extDir(), id);
  if (dir.startsWith(path.resolve(extDir()) + path.sep)) fs.rmSync(dir, { recursive: true, force: true });
  delete reg[id];
  writeReg(reg);
  return { ok: true, id };
}

function list() {
  const reg = readReg();
  const out = [];
  for (const id of Object.keys(reg)) {
    const dir = path.join(extDir(), id);
    let pkg;
    try { pkg = readPkg(dir); } catch (_) { continue; }
    out.push({ id, path: dir, name: pkg.displayName || pkg.name, version: pkg.version || '', description: pkg.description || '', publisher: pkg.publisher || '', icon: iconData(dir, pkg), ...reg[id], summary: summary(pkg), code: C.codeStatus(pkg) });
  }
  return { ok: true, dir: extDir(), extensions: out.sort((a, b) => a.name.localeCompare(b.name)) };
}

function seedBuiltins(resourcesDir) {
  const src = resourcesDir && fs.existsSync(resourcesDir) ? resourcesDir : '';
  if (!src) return;
  const reg = readReg();
  const seeded = new Set(reg.__seeded || []);
  for (const d of fs.readdirSync(src, { withFileTypes: true })) {
    if (!d.isDirectory() || seeded.has(d.name)) continue;
    try { importFromFolder(path.join(src, d.name), 'builtin', { builtin: true }); seeded.add(d.name); } catch (_) {}
  }
  const r2 = readReg();
  r2.__seeded = [...seeded];
  writeReg(r2);
}

/** Everything the renderer needs to apply enabled extensions. */
function load() {
  const reg = readReg();
  const themes = [];
  const snippets = [];
  const languages = [];
  const grammars = [];
  const iconThemes = [];
  const commands = [];
  const settings = {};
  const stored = C.readSettings(extDir());
  const code = [];
  const errors = [];
  for (const id of Object.keys(reg)) {
    if (id.startsWith('__') || !reg[id] || reg[id].enabled === false) continue;
    const dir = path.join(extDir(), id);
    let pkg;
    try { pkg = readPkg(dir); } catch (e) { errors.push(`${id}: package.json — ${e.message}`); continue; }
    const c = pkg.contributes || {};
    for (const t of c.themes || []) {
      try {
        let file = path.join(dir, t.path);
        const chain = [];
        for (let n = 0; n < 5 && file; n++) {
          const j = readJsonc(file);
          chain.unshift(j);
          file = j.include ? path.join(path.dirname(file), j.include) : '';
        }
        const merged = { colors: {}, tokenColors: [] };
        for (const j of chain) {
          Object.assign(merged.colors, j.colors || {});
          if (Array.isArray(j.tokenColors)) merged.tokenColors.push(...j.tokenColors);
          if (j.type) merged.type = j.type;
        }
        themes.push({ id: `${id}::${t.label || t.id || path.basename(t.path)}`, label: t.label || t.id || path.basename(t.path, '.json'), uiTheme: t.uiTheme || (merged.type === 'light' ? 'vs' : 'vs-dark'), extension: pkg.displayName || pkg.name, data: merged });
      } catch (e) { errors.push(`${id}: theme ${t.path} — ${e.message}`); }
    }
    for (const s of c.snippets || []) {
      try { snippets.push({ language: s.language, extension: id, data: readJsonc(path.join(dir, s.path)) }); } catch (e) { errors.push(`${id}: snippets ${s.path} — ${e.message}`); }
    }
    for (const l of c.languages || []) {
      let configuration = null;
      if (l.configuration) { try { configuration = readJsonc(path.join(dir, l.configuration)); } catch (_) {} }
      if (!l || typeof l.id !== 'string') continue;
      languages.push({ id: l.id, extensions: l.extensions || [], aliases: l.aliases || [], filenames: l.filenames || [], filenamePatterns: l.filenamePatterns || [], firstLine: l.firstLine || '', mimetypes: l.mimetypes || [], configuration, extension: id });
    }
    for (const g of c.grammars || []) {
      if (!g || !g.path || !g.scopeName) continue;
      try {
        const file = path.join(dir, g.path);
        if (fs.statSync(file).size > 3 * 1024 * 1024) continue;
        grammars.push({ language: g.language || '', scopeName: g.scopeName, path: path.basename(g.path), extension: id, ...C.grammarMeta(g), content: fs.readFileSync(file, 'utf8') });
      } catch (e) { errors.push(`${id}: grammar ${g.path} — ${e.message}`); }
    }
    for (const t of c.iconThemes || []) {
      if (t && t.id && t.path) iconThemes.push({ id: `${id}::${t.id}`, label: t.label || t.id, extension: pkg.displayName || pkg.name });
    }
    const status = C.codeStatus(pkg);
    // Allowed to run: the extension host registers its commands (real ones); no placeholders.
    for (const cmd of C.commandsOf(pkg)) {
      commands.push({ ...cmd, extension: id, extensionName: pkg.displayName || pkg.name, supported: false, reason: status.runsCode ? 'needs extension host' : 'no command handler (declarative extension)' });
    }
    for (const st of C.settingsWithValues(pkg, stored)) settings[st.key] = st.value;
    if (pkg.akron && pkg.akron.main && reg[id].allowCode) {
      try { code.push({ id, name: pkg.displayName || pkg.name, source: fs.readFileSync(path.join(dir, pkg.akron.main), 'utf8') }); } catch (e) { errors.push(`${id}: ${pkg.akron.main} — ${e.message}`); }
    }
  }
  return { ok: true, themes, snippets, languages, grammars, injections: C.grammarInjections(grammars), iconThemes, commands, settings, code, errors };
}

/** Contribution details for one installed extension (Extensions view: settings, commands, what runs). */
function details(id) {
  const reg = readReg();
  if (!reg[id] || id.startsWith('__')) return { ok: false, error: 'Unknown extension' };
  const dir = path.join(extDir(), id);
  const pkg = readPkg(dir);
  const c = pkg.contributes || {};
  return {
    ok: true,
    id,
    settings: C.settingsWithValues(pkg, C.readSettings(extDir())),
    commands: C.commandsOf(pkg).map((x) => ({ ...x, supported: false })),
    languages: (c.languages || []).filter((l) => l && l.id).map((l) => ({ id: l.id, aliases: l.aliases || [], extensions: l.extensions || [], filenames: l.filenames || [], configuration: Boolean(l.configuration) })),
    grammars: (c.grammars || []).filter((g) => g && g.scopeName).map((g) => ({ scopeName: g.scopeName, language: g.language || '', injectTo: g.injectTo || [], embedded: Object.keys(g.embeddedLanguages || {}).length })),
    iconThemes: (c.iconThemes || []).filter((t) => t && t.id).map((t) => ({ id: `${id}::${t.id}`, label: t.label || t.id })),
    themes: (c.themes || []).map((t) => t && (t.label || t.id)).filter(Boolean),
    code: C.codeStatus(pkg),
  };
}

function setSetting(key, value) { return C.writeSetting(extDir(), key, value); }

/** "<extension id>::<icon theme id>" -> { dir, rel } of an enabled extension. */
function iconThemeRef(key) {
  const [id, themeId] = String(key || '').split('::');
  const reg = readReg();
  if (!id || !themeId || !reg[id] || reg[id].enabled === false || !/^[a-z0-9._-]+$/.test(id)) return null;
  const dir = path.join(extDir(), id);
  const t = ((readPkg(dir).contributes || {}).iconThemes || []).find((x) => x && x.id === themeId);
  return t && t.path ? { dir, rel: t.path, label: t.label || t.id } : null;
}

function iconTheme(key) {
  const ref = iconThemeRef(key);
  if (!ref) return { ok: false, error: 'Unknown icon theme' };
  return { ok: true, id: key, label: ref.label, theme: C.readIconTheme(ref.dir, ref.rel) };
}

function iconImages(key, ids) {
  const ref = iconThemeRef(key);
  if (!ref) return { ok: false, error: 'Unknown icon theme' };
  return { ok: true, icons: C.iconDataUrls(ref.dir, ref.rel, ids) };
}

function register(ipcMain, { resourcesDir } = {}) {
  try { seedBuiltins(resourcesDir); } catch (_) {}
  const h = (name, fn) => ipcMain.handle(name, async (_e, p = {}) => { try { return await fn(p || {}); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } });
  ipcMain.handle('ideext:onigWasm', () => { const b = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); });
  h('ideext:load', () => load());
  h('ideext:details', (p) => details(p.id));
  h('ideext:setSetting', (p) => setSetting(p.key, p.reset ? undefined : p.value));
  h('ideext:iconTheme', (p) => iconTheme(p.id));
  h('ideext:icons', (p) => iconImages(p.id, p.ids));
}

module.exports = { register, parseJsonc, importFromFolder, remove, list, load, details, setSetting, iconTheme, iconImages, seedBuiltins, contributedFiles, extDir };
