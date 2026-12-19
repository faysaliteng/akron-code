#!/usr/bin/env node
'use strict';
/**
 * Duplication audit for Akron Code. Node only, no dependencies.
 *
 *   node scripts/dup-audit.js            human report
 *   node scripts/dup-audit.js --json     machine-readable report
 *   node scripts/dup-audit.js --strict   exit 1 when a hard finding exists
 *
 * Categories
 *   a  ipcChannels        ipcMain.handle/on channel registered more than once
 *   b  preloadKeys        window.autobot key defined twice in preload.js
 *   c  modelIds           duplicate model id inside one platform of one registry
 *      contextWindows     same model id, different explicit window across registries (info)
 *   d  connectorIds       duplicate connector/plugin id or display name; duplicate skill name
 *   e  repeatedWords      "CLI CLI", "the the" in UI strings under src/
 *   f  dupFunctions       identical function bodies (>= 8 lines) across electron/ and src/ (info)
 *   g  deadFiles          electron/ and src/ files nothing references (info)
 *
 * Hard findings (the ones test/dup-audit.test.js fails on): a, b, c.modelIds,
 * d.connectorIds, e. The rest is advisory: identical helpers and unreferenced
 * files need a human to decide whether they are worth merging or deleting.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'release', 'vendor', 'fixtures', 'coverage']);
const CODE_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs']);

function rel(fp) { return path.relative(ROOT, fp).split(path.sep).join('/'); }

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
    const fp = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(fp, exts, out);
    else if (!exts || exts.has(path.extname(ent.name).toLowerCase())) out.push(fp);
  }
  return out;
}

const cache = new Map();
function read(fp) {
  if (!cache.has(fp)) cache.set(fp, fs.readFileSync(fp, 'utf8'));
  return cache.get(fp);
}

function lineOf(src, idx) {
  let n = 1;
  for (let i = 0; i < idx && i < src.length; i++) if (src.charCodeAt(i) === 10) n++;
  return n;
}

function groupDupes(items, keyFn) {
  const m = new Map();
  for (const it of items) {
    const k = keyFn(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(it);
  }
  return [...m.entries()].filter(([, v]) => v.length > 1).map(([key, where]) => ({ key, where }));
}

// ---------------------------------------------------------------------------
// (a) IPC channels registered twice
// ---------------------------------------------------------------------------
function auditIpc() {
  const regs = [];
  // Direct registrations plus the local `h('chan', fn)` wrappers some modules use.
  const direct = /ipcMain\.(handle|handleOnce|on|once)\(\s*(['"`])([^'"`]+)\2/g;
  const wrapper = /^\s*h\(\s*(['"])([a-zA-Z0-9_.:-]+)\1\s*,/gm;
  for (const fp of walk(path.join(ROOT, 'electron'), CODE_EXTS)) {
    const src = read(fp);
    let m;
    while ((m = direct.exec(src))) {
      if (m[2] === '`' && m[3].includes('${')) continue;
      regs.push({ channel: m[3], kind: m[1] === 'handle' || m[1] === 'handleOnce' ? 'handle' : 'on', file: rel(fp), line: lineOf(src, m.index) });
    }
    if (/const h = \(name, fn\) => ipcMain\.handle\(name/.test(src)) {
      while ((m = wrapper.exec(src))) regs.push({ channel: m[2], kind: 'handle', file: rel(fp), line: lineOf(src, m.index) });
    }
  }
  // A handle and an on for the same channel are different mechanisms (invoke vs send), so key by kind.
  const dupes = groupDupes(regs, (r) => r.kind + ' ' + r.channel).map((d) => ({
    channel: d.key, where: d.where.map((w) => `${w.file}:${w.line}`),
  }));
  return { total: regs.length, dupes };
}

// ---------------------------------------------------------------------------
// (b) preload API keys defined twice
// ---------------------------------------------------------------------------
function auditPreload() {
  const files = ['electron/preload.js', 'electron/artifact-preload.js', 'electron/extension-preload.js']
    .map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f));
  const dupes = [];
  let total = 0;
  for (const fp of files) {
    const src = read(fp);
    // Every exposeInMainWorld(name, { ... }) object; keys at the first nesting level.
    const re = /exposeInMainWorld\(\s*['"]([\w$]+)['"]\s*,\s*\{/g;
    let m;
    while ((m = re.exec(src))) {
      const start = m.index + m[0].length;
      const keys = [];
      let depth = 1;
      let i = start;
      let lineStart = true;
      let quote = null;
      while (i < src.length && depth > 0) {
        const c = src[i];
        if (quote) {
          if (c === '\\') { i += 2; continue; }
          if (c === quote) quote = null;
          i++; continue;
        }
        if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
        if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue; }
        if (c === '\'' || c === '"' || c === '`') { quote = c; i++; continue; }
        if (c === '{' || c === '(' || c === '[') depth++;
        else if (c === '}' || c === ')' || c === ']') depth--;
        if (depth === 1 && lineStart && /[A-Za-z_$]/.test(c)) {
          const km = /^([A-Za-z_$][\w$]*)\s*(?::|\()/.exec(src.slice(i, i + 200));
          if (km && !/^(?:if|for|while|switch|return)\b/.test(km[0])) keys.push({ key: km[1], line: lineOf(src, i) });
        }
        lineStart = c === '\n' || (lineStart && (c === ' ' || c === '\t' || c === ','));
        i++;
      }
      total += keys.length;
      for (const d of groupDupes(keys, (k) => k.key)) {
        dupes.push({ key: `${m[1]}.${d.key}`, where: d.where.map((w) => `${rel(fp)}:${w.line}`) });
      }
    }
  }
  return { total, dupes };
}

// ---------------------------------------------------------------------------
// (c) model catalogs
// ---------------------------------------------------------------------------
function quietRequire(id) {
  try { return require(path.join(ROOT, id)); } catch (e) { return { __error: String(e && e.message || e) }; }
}

function modelRegistries() {
  const regs = [];
  const po = quietRequire('electron/provider-oauth.js');
  if (po.PROVIDERS) {
    for (const [pid, p] of Object.entries(po.PROVIDERS)) {
      regs.push({ registry: 'provider-oauth', platform: pid, explicit: true, models: (p.models || []).map((m) => ({ id: m.id, window: m.contextWindow })) });
    }
  }
  const orch = quietRequire('electron/orch-router.js');
  if (Array.isArray(orch.ORCH_PAID_API_PRESETS)) {
    for (const p of orch.ORCH_PAID_API_PRESETS) {
      regs.push({ registry: 'orch-router', platform: p.id, explicit: true, models: (p.models || []).map((m) => ({ id: m.id, window: m.contextWindow })) });
    }
  }
  const pt = quietRequire('electron/providertransport.js');
  if (Array.isArray(pt.ZAI_DEFAULT_MODELS)) {
    regs.push({ registry: 'providertransport', platform: 'zai', explicit: true, models: pt.ZAI_DEFAULT_MODELS.map((m) => ({ id: m.id, window: m.contextWindow })) });
  }
  const catPath = path.join(ROOT, 'electron/freellmapi-catalog.json');
  if (fs.existsSync(catPath)) {
    const cat = JSON.parse(read(catPath));
    for (const list of ['chatModels', 'mediaModels', 'embeddingModels']) {
      const byPlat = new Map();
      for (const r of cat[list] || []) {
        if (!byPlat.has(r.platform)) byPlat.set(r.platform, []);
        byPlat.get(r.platform).push({ id: r.modelId || r.id, window: r.contextWindow || r.maxTokens, rowId: r.id });
      }
      for (const [plat, models] of byPlat) {
        // Free-tier platforms cap the same open model differently, so these
        // windows are per-platform facts and are not compared across registries.
        regs.push({ registry: 'freellmapi-catalog:' + list, platform: plat, explicit: false, models });
      }
      // Row ids are global keys in this catalog.
      const rowDupes = groupDupes(cat[list] || [], (r) => r.id);
      if (rowDupes.length) regs.push({ registry: 'freellmapi-catalog:' + list, platform: '(row ids)', explicit: false, models: rowDupes.flatMap((d) => d.where.map((w) => ({ id: w.id }))) });
    }
  }
  return regs;
}

function auditModels() {
  const regs = modelRegistries();
  const dupes = [];
  let total = 0;
  for (const r of regs) {
    total += r.models.length;
    for (const d of groupDupes(r.models, (m) => String(m.id))) {
      dupes.push({ registry: r.registry, platform: r.platform, id: d.key, count: d.where.length });
    }
  }
  const byId = new Map();
  for (const r of regs) {
    if (!r.explicit) continue;
    for (const m of r.models) {
      if (!(Number(m.window) > 0)) continue;
      if (!byId.has(m.id)) byId.set(m.id, []);
      byId.get(m.id).push({ at: `${r.registry}:${r.platform}`, window: Number(m.window) });
    }
  }
  const windowConflicts = [];
  for (const [id, list] of byId) {
    if (new Set(list.map((x) => x.window)).size > 1) windowConflicts.push({ id, values: list });
  }
  return { total, registries: regs.length, dupes, windowConflicts };
}

// ---------------------------------------------------------------------------
// (d) connectors, plugins, skills
// ---------------------------------------------------------------------------
function auditConnectors() {
  const cat = quietRequire('electron/connector-catalog.js');
  const out = { connectors: 0, plugins: 0, skills: 0, idDupes: [], nameDupes: [], skillDupes: [] };
  if (Array.isArray(cat.CONNECTOR_ROWS)) {
    const rows = cat.CONNECTOR_ROWS.map((r) => ({ id: r[0], name: r[1], kind: 'connector' }))
      .concat((cat.PLUGIN_ROWS || []).map((r) => ({ id: r[0], name: r[1], kind: 'plugin' })));
    out.connectors = cat.CONNECTOR_ROWS.length;
    out.plugins = (cat.PLUGIN_ROWS || []).length;
    out.idDupes = groupDupes(rows, (r) => r.id).map((d) => ({ id: d.key, kinds: d.where.map((w) => w.kind) }));
    out.nameDupes = groupDupes(rows, (r) => r.kind + ':' + String(r.name).trim().toLowerCase())
      .map((d) => ({ name: d.where[0].name, ids: d.where.map((w) => w.id) }));
  }
  const skillsDir = path.join(ROOT, 'resources/skills');
  if (fs.existsSync(skillsDir)) {
    const skills = [];
    for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      const md = path.join(skillsDir, ent.name, 'SKILL.md');
      if (!ent.isDirectory() || !fs.existsSync(md)) continue;
      const nm = /^name:\s*(.+)$/m.exec(read(md));
      skills.push({ dir: ent.name, name: (nm ? nm[1] : ent.name).trim().replace(/^['"]|['"]$/g, '') });
    }
    out.skills = skills.length;
    out.skillDupes = groupDupes(skills, (s) => s.name.toLowerCase()).map((d) => ({ name: d.key, dirs: d.where.map((w) => w.dir) }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// (e) repeated adjacent words in UI strings
// ---------------------------------------------------------------------------
// Doubled words that are correct English or intentional.
const REPEAT_ALLOW = new Set(['that', 'had', 'is', 'very', 'bye', 'ha', 'no', 'yes', 'ok', 'go', 'tsk', 'knock', 'na', 'la', 'so', 'mm', 'hmm', 'blah', 'dot', 'pa', 'ma', 'xx', 'aa', 'ff', 'vs',
  // Reflexive pronouns: "si vous vous demandez" is correct French.
  'vous', 'nous']);
const REPEAT_RE = /(?<![\w$.\-/#])([A-Za-z][A-Za-z']{1,})[ \t]+\1(?![\w$\-/(])/gi;

function uiStringSpans(src, ext) {
  // String literals (single / double / template text) and, for JSX, text between tags.
  const spans = [];
  const strRe = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\$]|\\.|\$(?!\{))*)`/g;
  let m;
  while ((m = strRe.exec(src))) spans.push({ text: m[1] ?? m[2] ?? m[3] ?? '', index: m.index });
  if (ext === '.jsx') {
    const jsxRe = />([^<>{}\n]*[A-Za-z][^<>{}\n]*)</g;
    while ((m = jsxRe.exec(src))) spans.push({ text: m[1], index: m.index });
  }
  return spans;
}

function looksLikeUiText(text, src, index) {
  if (!/[a-z]{2,}\s+[a-z]/i.test(text)) return false;
  // className/style token lists, CSS values, selectors, regex sources and SQL are not prose.
  const before = src.slice(Math.max(0, index - 40), index);
  if (/(className|class|style|css|selector|querySelector\w*|cx|clsx|classList\.\w+|RegExp|font|fontFamily|grid\w*|transition|animation)\s*[=:(]\s*\{?\s*$/i.test(before)) return false;
  return true;
}

function auditRepeatedWords() {
  const hits = [];
  const files = walk(path.join(ROOT, 'src'), new Set(['.js', '.jsx', '.mjs', '.json']));
  for (const fp of files) {
    const ext = path.extname(fp).toLowerCase();
    const src = read(fp);
    const spans = ext === '.json' ? [{ text: src, index: 0 }] : uiStringSpans(src, ext);
    for (const s of spans) {
      if (ext !== '.json' && !looksLikeUiText(s.text, src, s.index)) continue;
      let m;
      REPEAT_RE.lastIndex = 0;
      while ((m = REPEAT_RE.exec(s.text))) {
        const w = m[1].toLowerCase();
        if (REPEAT_ALLOW.has(w)) continue;
        const ctx = s.text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).replace(/\s+/g, ' ').trim();
        hits.push({ file: rel(fp), line: lineOf(src, s.index + (ext === '.json' ? 0 : 1) + m.index), text: m[0], context: ctx });
      }
    }
  }
  return { files: files.length, hits };
}

// ---------------------------------------------------------------------------
// (f) identical function bodies >= 8 lines
// ---------------------------------------------------------------------------
// The repo is consistently formatted (2-space indent, closing brace on its own
// line at the opener's indent), so a function's extent is found by indentation
// rather than by tokenising JSX/regex/template literals.
const FN_START = [
  /^(\s*)(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([\w$]*)\s*\(.*\)\s*\{\s*$/,
  /^(\s*)(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\s*\*?\s*[\w$]*\s*\(.*\)|\(.*\)|[\w$]+)\s*=>?\s*\{\s*$/,
  /^(\s*)(?:static\s+)?(?:async\s+)?(?!if\b|for\b|while\b|switch\b|catch\b|with\b|function\b|return\b)([\w$]+)\s*\(.*\)\s*\{\s*$/,
  /^(\s*)([\w$]+)\s*:\s*(?:async\s*)?(?:function\s*[\w$]*\s*\(.*\)|\(.*\)\s*=>|[\w$]+\s*=>)\s*\{\s*$/,
];
const MIN_FN_LINES = 8;

function extractFunctions(fp) {
  const lines = read(fp).split('\n');
  const fns = [];
  for (let i = 0; i < lines.length; i++) {
    let m = null;
    for (const re of FN_START) { m = re.exec(lines[i]); if (m) break; }
    if (!m) continue;
    const indent = m[1];
    const close = new RegExp('^' + indent.replace(/\t/g, '\\t') + '\\}[\\s;,)]*$');
    let j = i + 1;
    for (; j < lines.length && j - i < 600; j++) {
      if (close.test(lines[j])) break;
      // A line indented less than the opener means the heuristic lost track.
      if (lines[j].trim() && !lines[j].startsWith(indent)) { j = -1; break; }
    }
    if (j < 0 || j >= lines.length || j - i >= 600) continue;
    const body = lines.slice(i + 1, j);
    const code = body.filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l));
    if (code.length < MIN_FN_LINES) continue;
    const norm = code.map((l) => l.replace(/\s+/g, ' ').trim()).join('\n');
    fns.push({ name: m[2] || '(anonymous)', file: rel(fp), line: i + 1, lines: code.length, hash: crypto.createHash('sha256').update(norm).digest('hex') });
  }
  return fns;
}

function auditDupFunctions() {
  const files = walk(path.join(ROOT, 'electron'), CODE_EXTS).concat(walk(path.join(ROOT, 'src'), CODE_EXTS));
  const all = files.flatMap(extractFunctions);
  const groups = groupDupes(all, (f) => f.hash)
    .map((g) => ({ lines: g.where[0].lines, where: g.where.map((w) => `${w.file}:${w.line} ${w.name}`) }))
    .sort((a, b) => b.lines * b.where.length - a.lines * a.where.length);
  return { functions: all.length, groups };
}

// ---------------------------------------------------------------------------
// (g) dead files
// ---------------------------------------------------------------------------
// A file is reported only when BOTH hold:
//   1. it is unreachable from every entry point through static require/import,
//      dynamic import(), require.resolve, Worker/fork paths and HTML <script>s;
//   2. its basename never appears in any other source, test, script, HTML,
//      package.json or vite config (catches path.join(__dirname, 'x.js') and
//      string-built module names).
function auditDeadFiles() {
  const scanRoots = ['electron', 'src', 'scripts', 'test', 'bin', 'evals', 'build'];
  const allCode = scanRoots.flatMap((d) => walk(path.join(ROOT, d), CODE_EXTS));
  const htmlFiles = walk(ROOT, new Set(['.html'])).filter((f) => !rel(f).startsWith('docs/') && !rel(f).startsWith('public/'));
  const extraText = ['package.json', 'vite.config.mjs'].map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f));
  const candidates = walk(path.join(ROOT, 'electron'), CODE_EXTS).concat(walk(path.join(ROOT, 'src'), CODE_EXTS));

  const pkg = JSON.parse(read(path.join(ROOT, 'package.json')));
  const entries = new Set();
  const addEntry = (p) => { const fp = path.resolve(ROOT, p); if (fs.existsSync(fp)) entries.add(fp); };
  addEntry(pkg.main || 'electron/main.js');
  for (const b of Object.values(pkg.bin || {})) addEntry(b);
  for (const f of walk(path.join(ROOT, 'test'), CODE_EXTS)) entries.add(f);
  for (const f of walk(path.join(ROOT, 'scripts'), CODE_EXTS)) entries.add(f);
  for (const f of walk(path.join(ROOT, 'evals'), CODE_EXTS)) entries.add(f);
  for (const f of walk(path.join(ROOT, 'bin'), CODE_EXTS)) entries.add(f);

  const specRe = /(?:require(?:\.resolve)?\(\s*|import\(\s*|from\s+|import\s+)(['"`])([^'"`]+)\1/g;
  const resolveSpec = (fromFile, spec) => {
    if (!spec.startsWith('.') && !spec.startsWith('/')) return null;
    const base = path.resolve(path.dirname(fromFile), spec);
    for (const cand of [base, ...['.js', '.jsx', '.mjs', '.cjs', '.json'].map((e) => base + e), ...['index.js', 'index.jsx', 'index.mjs'].map((e) => path.join(base, e))]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
    return null;
  };
  for (const h of htmlFiles) {
    const src = read(h);
    let m;
    const sre = /<script[^>]*\bsrc=["']([^"']+)["']/g;
    while ((m = sre.exec(src))) { const r = resolveSpec(h, m[1].startsWith('/') ? '.' + m[1] : m[1]); if (r) entries.add(r); }
  }
  // Every preload / worker / helper referenced by path.join(__dirname, '<file>').
  const pathRe = /path\.(?:join|resolve)\(\s*__dirname\s*,\s*((?:['"][^'"]+['"]\s*,?\s*)+)\)/g;
  const reach = new Set();
  const stack = [...entries];
  while (stack.length) {
    const fp = stack.pop();
    if (reach.has(fp)) continue;
    reach.add(fp);
    if (!CODE_EXTS.has(path.extname(fp))) continue;
    const src = read(fp);
    let m;
    specRe.lastIndex = 0;
    while ((m = specRe.exec(src))) {
      const r = resolveSpec(fp, m[2]);
      if (r && !reach.has(r)) stack.push(r);
    }
    pathRe.lastIndex = 0;
    while ((m = pathRe.exec(src))) {
      const parts = [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
      const r = resolveSpec(fp, './' + parts.join('/'));
      if (r && !reach.has(r)) stack.push(r);
    }
  }

  const corpus = allCode.concat(htmlFiles, extraText);
  const dead = [];
  for (const fp of candidates) {
    if (reach.has(fp)) continue;
    const base = path.basename(fp);
    const stem = base.replace(/\.(js|jsx|mjs|cjs)$/, '');
    const stemRe = new RegExp(`['"\`/]${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.(?:js|jsx|mjs|cjs))?['"\`]`);
    const mentioned = corpus.some((o) => o !== fp && stemRe.test(read(o)));
    dead.push({ file: rel(fp), mentionedByName: mentioned });
  }
  return { scanned: candidates.length, reachable: candidates.filter((c) => reach.has(c)).length, unreachable: dead.filter((d) => d.mentionedByName).map((d) => d.file), dead: dead.filter((d) => !d.mentionedByName).map((d) => d.file) };
}

// ---------------------------------------------------------------------------

function runAudit() {
  const report = {
    ipcChannels: auditIpc(),
    preloadKeys: auditPreload(),
    models: auditModels(),
    connectors: auditConnectors(),
    repeatedWords: auditRepeatedWords(),
    dupFunctions: auditDupFunctions(),
    deadFiles: auditDeadFiles(),
  };
  report.hard = {
    ipcChannels: report.ipcChannels.dupes.length,
    preloadKeys: report.preloadKeys.dupes.length,
    modelIds: report.models.dupes.length,
    connectorIds: report.connectors.idDupes.length + report.connectors.nameDupes.length + report.connectors.skillDupes.length,
    repeatedWords: report.repeatedWords.hits.length,
  };
  report.advisory = {
    contextWindowConflicts: report.models.windowConflicts.length,
    dupFunctionGroups: report.dupFunctions.groups.length,
    deadFiles: report.deadFiles.dead.length,
  };
  return report;
}

function printReport(r) {
  const out = [];
  const sec = (t) => out.push('', '== ' + t);
  sec(`(a) IPC channels: ${r.ipcChannels.total} registrations, ${r.ipcChannels.dupes.length} duplicated`);
  for (const d of r.ipcChannels.dupes) out.push(`  ${d.channel}  ${d.where.join(', ')}`);
  sec(`(b) preload keys: ${r.preloadKeys.total} keys, ${r.preloadKeys.dupes.length} duplicated`);
  for (const d of r.preloadKeys.dupes) out.push(`  ${d.key}  ${d.where.join(', ')}`);
  sec(`(c) models: ${r.models.total} rows in ${r.models.registries} platform lists, ${r.models.dupes.length} duplicate ids within a platform, ${r.models.windowConflicts.length} cross-registry window conflicts`);
  for (const d of r.models.dupes) out.push(`  dup ${d.registry}/${d.platform}: ${d.id} x${d.count}`);
  for (const c of r.models.windowConflicts) out.push(`  window ${c.id}: ${c.values.map((v) => `${v.at}=${v.window}`).join(' vs ')}`);
  const c = r.connectors;
  sec(`(d) connectors ${c.connectors}, plugins ${c.plugins}, skills ${c.skills}: ${c.idDupes.length} dup ids, ${c.nameDupes.length} dup names, ${c.skillDupes.length} dup skills`);
  for (const d of c.idDupes) out.push(`  id ${d.id} (${d.kinds.join(', ')})`);
  for (const d of c.nameDupes) out.push(`  name "${d.name}" -> ${d.ids.join(', ')}`);
  for (const d of c.skillDupes) out.push(`  skill ${d.name} -> ${d.dirs.join(', ')}`);
  sec(`(e) repeated words: ${r.repeatedWords.hits.length} in ${r.repeatedWords.files} src files`);
  for (const h of r.repeatedWords.hits) out.push(`  ${h.file}:${h.line} "${h.text}"  …${h.context}…`);
  sec(`(f) identical function bodies (>= ${MIN_FN_LINES} lines): ${r.dupFunctions.groups.length} groups over ${r.dupFunctions.functions} functions`);
  for (const g of r.dupFunctions.groups) out.push(`  ${g.lines} lines x${g.where.length}: ${g.where.join(' | ')}`);
  sec(`(g) dead files: ${r.deadFiles.dead.length} unreferenced, ${r.deadFiles.unreachable.length} unreachable-but-named (of ${r.deadFiles.scanned})`);
  for (const f of r.deadFiles.dead) out.push(`  dead ${f}`);
  for (const f of r.deadFiles.unreachable) out.push(`  named-only ${f}`);
  sec('summary');
  out.push('  hard: ' + JSON.stringify(r.hard));
  out.push('  advisory: ' + JSON.stringify(r.advisory));
  return out.join('\n');
}

if (require.main === module) {
  const r = runAudit();
  if (process.argv.includes('--json')) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
  else process.stdout.write(printReport(r).trimStart() + '\n');
  const hard = Object.values(r.hard).reduce((a, b) => a + b, 0);
  if (process.argv.includes('--strict') && hard > 0) process.exit(1);
  // provider-oauth and friends may hold timers; the audit is done.
  process.exit(process.exitCode || 0);
}

module.exports = { runAudit, printReport, extractFunctions, auditIpc, auditPreload, auditModels, auditConnectors, auditRepeatedWords, auditDupFunctions, auditDeadFiles };
