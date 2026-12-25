'use strict';
/**
 * IDE looks: VS Code-format theme packages in Akron's IDE (declarative only).
 *
 * VS Code extensions were dropped by decision (roadmap Phase 5): there is no
 * extension host, no marketplace (Open VSX) and no .vsix install. What stays is
 * the declarative loader for the parts the IDE renders itself — color themes,
 * file icon themes, snippets, language definitions + language-configuration.json
 * and TextMate grammars (parsing lives in ide-contributions.js). Commands that
 * would need VS Code's extension host are listed as unavailable, never run.
 *
 * Akron extensions (made in Akron, "akron": { "main": "extension.js" } in
 * package.json) may also run JavaScript with Akron's IDE API, once the user
 * enables "Allow code" for that extension.
 *
 * Sources: the built-ins shipped with Akron (copied to the user folder on first
 * run so they can be edited) and Orca plugins (orca-plugins.js). Everything
 * lives in ~/.autobot/ide-extensions/<id>/; changes apply on Reload.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('./ide-contributions');
const { isInside, isDirectChild } = require('./safe-path');

function home() { return process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'); }
function extDir() { return path.join(home(), 'ide-extensions'); }
function regFile() { return path.join(extDir(), 'registry.json'); }

// Hunt 57: the registry is written to a temp file and renamed into place (a crash mid-write used to leave
// half a file), the last good copy is kept as registry.json.bak, and a corrupt registry falls back to that copy
// instead of silently becoming {} (which forgot every extension and re-seeded the built-ins).
function parseJsonObject(file) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
}
function readReg() {
  for (const f of [regFile(), regFile() + '.bak']) {
    try { const j = parseJsonObject(f); if (j) return j; } catch (_) {}
  }
  return {};
}
function writeReg(r) {
  fs.mkdirSync(extDir(), { recursive: true });
  const file = regFile();
  try { if (parseJsonObject(file)) fs.copyFileSync(file, file + '.bak'); } catch (_) {}
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(r, null, 2));
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} throw e; }
}

/**
 * Hunt 57: a path an extension's package.json contributes, resolved inside the extension's own folder, or ''
 * when it points outside (`../../secrets.json`, an absolute path, or a symlink whose target is outside).
 * load() used to join and read any such path and hand the content to the renderer.
 */
function insideExt(dir, rel) {
  try {
    if (typeof rel !== 'string' || !rel || rel.includes('\0') || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return '';
    const file = path.join(dir, rel);
    if (!isInside(dir, file)) return '';
    const real = (p) => { try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); } };
    return isInside(real(dir), real(file)) ? file : '';
  } catch (_) { return ''; }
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
  // A contributed path stays inside the extension: `a/../../x` and `..\\x` are dropped as well as `../x`.
  return [...rel].map((r) => String(r).replace(/^\.\//, '')).filter((r) => {
    if (!r || r.includes('\0') || path.isAbsolute(r) || /^[A-Za-z]:/.test(r)) return false;
    const n = path.normalize(r.replace(/\\/g, '/'));
    return n !== '..' && !n.startsWith('..' + path.sep) && !n.startsWith('../') && n !== '.';
  });
}

/** Small data: URL for an extension's own icon (shown in the Extensions view). */
function iconData(dir, pkg) {
  try {
    if (!pkg || !pkg.icon) return '';
    const f = path.join(dir, pkg.icon);
    if (!isInside(dir, f) || fs.statSync(f).size > 300 * 1024) return '';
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
  // 5 Dec 2026 audit: the folder removed and every copied file stay inside targetDir/<id>, and every
  // source file inside the extension's own folder.
  if (!isDirectChild(targetDir, dest)) return { ok: false, error: 'Extension id is not a plain folder name: ' + id };
  fs.rmSync(dest, { recursive: true, force: true });
  for (const r of contributedFiles(srcRoot, pkg)) {
    const from = path.join(srcRoot, r);
    const to = path.join(dest, r);
    if (!isInside(srcRoot, from) || !isInside(dest, to)) continue;
    if (!fs.existsSync(from) || !fs.statSync(from).isFile()) continue;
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
    const outside = (what, rel) => { errors.push(`${id}: ${what} ${String(rel)} is outside the extension folder and was skipped`); return ''; };
    const inside = (what, rel) => insideExt(dir, rel) || outside(what, rel);
    for (const t of c.themes || []) {
      try {
        let file = inside('theme', t && t.path);
        if (!file) continue;
        const chain = [];
        for (let n = 0; n < 5 && file; n++) {
          const j = readJsonc(file);
          chain.unshift(j);
          file = j.include ? inside('theme include', path.join(path.relative(dir, path.dirname(file)), String(j.include))) : '';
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
      const file = inside('snippets', s && s.path);
      if (!file) continue;
      try { snippets.push({ language: s.language, extension: id, data: readJsonc(file) }); } catch (e) { errors.push(`${id}: snippets ${s.path} — ${e.message}`); }
    }
    for (const l of c.languages || []) {
      let configuration = null;
      if (l && l.configuration) { const file = inside('language configuration', l.configuration); if (file) { try { configuration = readJsonc(file); } catch (_) {} } }
      if (!l || typeof l.id !== 'string') continue;
      languages.push({ id: l.id, extensions: l.extensions || [], aliases: l.aliases || [], filenames: l.filenames || [], filenamePatterns: l.filenamePatterns || [], firstLine: l.firstLine || '', mimetypes: l.mimetypes || [], configuration, extension: id });
    }
    for (const g of c.grammars || []) {
      if (!g || !g.path || !g.scopeName) continue;
      const file = inside('grammar', g.path);
      if (!file) continue;
      try {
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
      const file = inside('akron.main', pkg.akron.main);
      if (file) { try { code.push({ id, name: pkg.displayName || pkg.name, source: fs.readFileSync(file, 'utf8') }); } catch (e) { errors.push(`${id}: ${pkg.akron.main} — ${e.message}`); } }
    }
  }
  return { ok: true, themes, snippets, languages, grammars, injections: C.grammarInjections(grammars), iconThemes, commands, settings, code, errors };
}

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

/** Is there a shipped extension that this user's folder has not had yet? After the first start: no. */
function unseeded(resourcesDir) {
  try { const had = new Set(readReg().__seeded || []); return fs.readdirSync(resourcesDir, { withFileTypes: true }).some((d) => d.isDirectory() && !had.has(d.name)); } catch (_) { return false; }
}

function register(ipcMain, { resourcesDir, worker } = {}) {
  // Hunt 65: copying them held the first start for half a second on Windows; it is done beside the main thread, and who asks for them waits.
  const seeded = unseeded(resourcesDir) ? require('./beside').beside(__filename, 'seedBuiltins', [resourcesDir], worker === undefined ? {} : { worker }).catch(() => {}) : null;
  const h = (name, fn) => ipcMain.handle(name, async (_e, p = {}) => { try { if (seeded) await seeded; return await fn(p || {}); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } });
  ipcMain.handle('ideext:onigWasm', () => { const b = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); });
  h('ideext:load', () => load());
  h('ideext:iconTheme', (p) => iconTheme(p.id));
  h('ideext:icons', (p) => iconImages(p.id, p.ids));
}

module.exports = { register, parseJsonc, importFromFolder, remove, list, load, iconTheme, iconImages, seedBuiltins, contributedFiles, extDir, insideExt, readReg, writeReg };
