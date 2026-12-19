'use strict';
/**
 * Plan item 46h: more tools for Settings › Import & Migrate (importer.js calls these).
 *   - Codex:    MCP servers from ~/.codex/config.toml ([mcp_servers.<name>]) and ~/.codex/AGENTS.md
 *   - Windsurf: global rules, project rules (.windsurfrules, .windsurf/rules/*.md) and mcp_config.json,
 *               in each known Windsurf / Devin Desktop folder; missing ones are skipped quietly
 *   - Skills:   skill folders (with SKILL.md) from ~/.claude/skills, ~/.codex/skills and the project's
 *               .claude/skills, copied into Akron's own skills folder; names already there are skipped
 *
 * READ ONLY: nothing here writes to another tool's files. Scan items keep server env in `payload`,
 * which stays in the main process (importer.publicScan drops it before the renderer sees a scan).
 */
const fs = require('fs');
const path = require('path');

// The entry every agent CLI gets that points back at Akron itself; importing it would loop.
const SELF_MCP_NAMES = new Set(['akron']);
// Codex's own built-in skills (same list skill-folders.js leaves out).
const CODEX_BUILTIN_SKILLS = new Set(['imagegen', 'openai-docs', 'plugin-creator', 'skill-creator', 'skill-installer']);
const SKILL_COPY_MAX_FILES = 2000;
const SKILL_COPY_MAX_BYTES = 50 * 1024 * 1024;
const SKILL_SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv']);

const MAX_IMPORT_TEXT_BYTES = 1024 * 1024;

// root: the project folder a project-scope file must stay inside (a link out of it, or to a credential, is refused).
function readTextSafe(p, root) {
  try {
    if (!p || !fs.statSync(p).isFile()) return null;
    if (root && !require('./claudeconfig').projectFileAllowed(p, root)) return null;
    const r = require('./claudeconfig').readBytesCapped(p, MAX_IMPORT_TEXT_BYTES);
    return r ? r.data.toString('utf8') : null;
  } catch (_) {}
  return null;
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

// ---------------------------------------------------------------------------------------------
// A small TOML reader: enough for Codex's config.toml (tables, dotted and quoted keys, strings,
// numbers, booleans, arrays, inline tables). Array-of-tables ([[x]]) sections are read but ignored.
// ---------------------------------------------------------------------------------------------
function parseToml(text) {
  const src = String(text || '');
  const root = {};
  let i = 0;
  let current = root;

  const err = (msg) => { throw new Error(`TOML: ${msg} near position ${i}`); };
  const skipWs = () => { while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++; };
  const skipComment = () => { if (src[i] === '#') { while (i < src.length && src[i] !== '\n') i++; } };
  const skipWsNl = () => {
    for (;;) {
      skipWs();
      if (src[i] === '#') { skipComment(); continue; }
      if (src[i] === '\n' || src[i] === '\r') { i++; continue; }
      break;
    }
  };

  const ESC = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
  function basicString(multi) {
    let out = '';
    if (multi && src[i] === '\n') i++; else if (multi && src.startsWith('\r\n', i)) i += 2;
    for (;;) {
      if (i >= src.length) err('unterminated string');
      if (multi ? src.startsWith('"""', i) : src[i] === '"') {
        i += multi ? 3 : 1;
        // A multi-line string may end with up to two extra quotes inside it.
        while (multi && src[i] === '"') { out += '"'; i++; }
        return out;
      }
      const c = src[i];
      if (!multi && c === '\n') err('newline in string');
      if (c === '\\') {
        const n = src[i + 1];
        if (multi && (n === '\n' || n === '\r' || n === ' ' || n === '\t')) {
          // Line-ending backslash: trim the newline and following whitespace.
          i++;
          while (i < src.length && /[\s]/.test(src[i])) i++;
          continue;
        }
        if (ESC[n] !== undefined) { out += ESC[n]; i += 2; continue; }
        if (n === 'u' || n === 'U') {
          const len = n === 'u' ? 4 : 8;
          const hex = src.slice(i + 2, i + 2 + len);
          if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) err('bad unicode escape');
          out += String.fromCodePoint(parseInt(hex, 16));
          i += 2 + len;
          continue;
        }
        err('bad escape');
      }
      out += c;
      i++;
    }
  }
  function literalString(multi) {
    if (multi && src[i] === '\n') i++; else if (multi && src.startsWith('\r\n', i)) i += 2;
    const end = multi ? src.indexOf("'''", i) : src.indexOf("'", i);
    if (end < 0) err('unterminated string');
    let out = src.slice(i, end);
    if (!multi && out.includes('\n')) err('newline in string');
    i = end + (multi ? 3 : 1);
    while (multi && src[i] === "'") { out += "'"; i++; }
    return out;
  }
  function stringValue() {
    if (src.startsWith('"""', i)) { i += 3; return basicString(true); }
    if (src.startsWith("'''", i)) { i += 3; return literalString(true); }
    if (src[i] === '"') { i++; return basicString(false); }
    if (src[i] === "'") { i++; return literalString(false); }
    return null;
  }
  function key() {
    skipWs();
    const parts = [];
    for (;;) {
      skipWs();
      let k;
      if (src[i] === '"' || src[i] === "'") {
        k = src[i] === '"' ? (i++, basicString(false)) : (i++, literalString(false));
      } else {
        const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i, i + 256));
        if (!m) err('bad key');
        k = m[0];
        i += k.length;
      }
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') err('forbidden key ' + k);
      parts.push(k);
      skipWs();
      if (src[i] === '.') { i++; continue; }
      return parts;
    }
  }
  function value() {
    skipWs();
    const s = stringValue();
    if (s !== null) return s;
    const c = src[i];
    if (c === '[') {
      i++;
      const arr = [];
      for (;;) {
        skipWsNl();
        if (src[i] === ']') { i++; return arr; }
        arr.push(value());
        skipWsNl();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === ']') { i++; return arr; }
        err('bad array');
      }
    }
    if (c === '{') {
      i++;
      const obj = {};
      skipWs();
      if (src[i] === '}') { i++; return obj; }
      for (;;) {
        const k = key();
        skipWs();
        if (src[i] !== '=') err('expected =');
        i++;
        setPath(obj, k, value());
        skipWs();
        if (src[i] === ',') { i++; skipWs(); continue; }
        if (src[i] === '}') { i++; return obj; }
        err('bad inline table');
      }
    }
    const m = /^[^\s,\]}#]+/.exec(src.slice(i, i + 256));
    if (!m) err('bad value');
    i += m[0].length;
    const raw = m[0];
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (/^[+-]?(\d[\d_]*)(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(raw)) return Number(raw.replace(/_/g, ''));
    if (/^(0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+)$/.test(raw)) return Number(raw.replace(/_/g, ''));
    return raw; // dates, inf, nan: kept as text
  }
  function setPath(obj, parts, v) {
    let o = obj;
    for (let p = 0; p < parts.length - 1; p++) {
      if (!Object.hasOwn(o, parts[p]) || !o[parts[p]] || typeof o[parts[p]] !== 'object' || Array.isArray(o[parts[p]])) o[parts[p]] = {};
      o = o[parts[p]];
    }
    o[parts[parts.length - 1]] = v;
  }
  function tableAt(parts) {
    let o = root;
    for (const p of parts) {
      if (!Object.hasOwn(o, p) || !o[p] || typeof o[p] !== 'object' || Array.isArray(o[p])) o[p] = {};
      o = o[p];
    }
    return o;
  }

  for (;;) {
    skipWsNl();
    if (i >= src.length) break;
    if (src[i] === '[') {
      const arrayTable = src[i + 1] === '[';
      i += arrayTable ? 2 : 1;
      const parts = key();
      skipWs();
      if (arrayTable) { if (!src.startsWith(']]', i)) err('expected ]]'); i += 2; current = {}; }
      else { if (src[i] !== ']') err('expected ]'); i++; current = tableAt(parts); }
    } else {
      const k = key();
      skipWs();
      if (src[i] !== '=') err('expected =');
      i++;
      setPath(current, k, value());
    }
    skipWs();
    skipComment();
    if (i < src.length && src[i] !== '\n' && src[i] !== '\r') err('expected end of line');
  }
  return root;
}

/**
 * JSON with line and block comments and trailing commas, as VS Code, Cursor and Windsurf accept it.
 * Comments and commas inside strings ("postgres://…", "a,}") are left alone.
 */
function parseJsonc(text) {
  const src = String(text || '');
  let out = '';
  let inStr = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      out += c;
      if (c === '\\') { out += src[i + 1] || ''; i++; } else if (c === '"') inStr = false;
    } else if (c === '"') { inStr = true; out += c; }
    else if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; out += '\n'; }
    else if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 1; }
    else if (c === ',') {
      // A trailing comma: the next thing that is not white space or a comment closes the object or array.
      let j = i + 1;
      for (;;) {
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === '/' && src[j + 1] === '/') { while (j < src.length && src[j] !== '\n') j++; continue; }
        if (src[j] === '/' && src[j + 1] === '*') { const end = src.indexOf('*/', j + 2); j = end < 0 ? src.length : end + 2; continue; }
        break;
      }
      if (src[j] !== '}' && src[j] !== ']') out += c;
    } else out += c;
  }
  return JSON.parse(out);
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const strMap = (v) => (isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)])) : null);

/** One Codex [mcp_servers.<name>] table -> the mcpServers entry shape Akron keeps (as Claude/Cursor). */
function codexServerEntry(t) {
  if (!isObj(t)) return null;
  const out = {};
  if (typeof t.command === 'string' && t.command.trim()) {
    out.command = t.command;
    if (Array.isArray(t.args)) out.args = t.args.map(String);
    const env = strMap(t.env);
    if (env && Object.keys(env).length) out.env = env;
    if (typeof t.cwd === 'string' && t.cwd) out.cwd = t.cwd;
  } else if (typeof t.url === 'string' && t.url.trim()) {
    out.type = 'http';
    out.url = t.url;
    const headers = strMap(t.http_headers);
    if (headers && Object.keys(headers).length) out.headers = headers;
    // Codex reads the token from an environment variable; keep the name only, never a value.
    if (typeof t.bearer_token_env_var === 'string' && t.bearer_token_env_var) out.bearerTokenEnvVar = t.bearer_token_env_var;
  } else {
    return null;
  }
  if (t.enabled === false) out.disabled = true;
  return out;
}

/** Split an mcpServers map into kept entries and skipped names (Akron's own entry). */
function splitServers(servers, normalize) {
  const keep = {};
  const skipped = [];
  for (const [name, entry] of Object.entries(isObj(servers) ? servers : {})) {
    if (SELF_MCP_NAMES.has(String(name).toLowerCase())) { skipped.push({ name, reason: 'points at Akron itself' }); continue; }
    const e = normalize ? normalize(entry) : entry;
    if (!e) { skipped.push({ name, reason: 'no command or address' }); continue; }
    keep[name] = e;
  }
  return { keep, skipped };
}

/**
 * Cursor's ~/.cursor/mcp.json and Claude Code's ~/.claude.json use one shape: a local `command`, or a
 * `url`. The entry is kept as written (type, cwd, env, headers…); one with neither could never connect,
 * so it is left out with a reason instead of joining Akron's list (item 46h window round 14, 5 Dec).
 */
function jsonServerEntry(e) {
  if (!isObj(e)) return null;
  if (typeof e.command === 'string' && e.command.trim()) return { ...e };
  if (typeof e.url === 'string' && e.url.trim()) return { ...e };
  return null;
}

/** scope: 'global' -> Akron's global AGENTS.md, 'project' -> the project's AGENTS.md (importer.js). */
function rulesItem({ id, source, label, filePath, filename, name, scope = 'global' }) {
  const content = readTextSafe(filePath);
  if (!content || !content.trim()) return null;
  return {
    id,
    source,
    kind: 'rules',
    scope,
    label,
    path: filePath,
    bytes: Buffer.byteLength(content, 'utf8'),
    preview: content.trim().slice(0, 120),
    payload: { filename, name: name || filename, content },
  };
}

function mcpItem({ id, source, label, filePath, keep, skipped }) {
  const names = Object.keys(keep);
  if (!names.length) return null;
  return {
    id,
    source,
    kind: 'mcp',
    label: `${label} (${names.length})`,
    path: filePath,
    count: names.length,
    names,
    preview: names.join(', '),
    ...(skipped.length ? { notes: skipped.map((s) => `${s.name}: ${s.reason}`) } : {}),
    payload: keep,
  };
}

// ---------------------------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------------------------
function scanCodex({ homeDir }) {
  const items = [];
  const dir = path.join(homeDir, '.codex');
  const cfgPath = path.join(dir, 'config.toml');
  const text = readTextSafe(cfgPath);
  if (text) {
    let cfg = null;
    try { cfg = parseToml(text); } catch (_) { cfg = null; }
    if (cfg && isObj(cfg.mcp_servers)) {
      const { keep, skipped } = splitServers(cfg.mcp_servers, codexServerEntry);
      const it = mcpItem({ id: 'codex:mcp', source: 'codex', label: 'Codex MCP Servers', filePath: cfgPath, keep, skipped });
      if (it) items.push(it);
    }
  }
  const agents = rulesItem({ id: 'codex:agents-md', source: 'codex', label: 'Codex global instructions (~/.codex/AGENTS.md)', filePath: path.join(dir, 'AGENTS.md'), filename: 'AGENTS.codex.md', name: '~/.codex/AGENTS.md' });
  if (agents) items.push(agents);
  return items;
}

// ---------------------------------------------------------------------------------------------
// Windsurf / Devin Desktop
// ---------------------------------------------------------------------------------------------
/** Known config folders, first found wins per kind. Missing folders are simply not there. */
function windsurfDirs(homeDir) {
  return [
    path.join(homeDir, '.codeium', 'windsurf'),
    path.join(homeDir, '.codeium', 'windsurf-next'),
    path.join(homeDir, '.codeium', 'devin'),
    path.join(homeDir, '.devin'),
  ];
}

function windsurfServerEntry(e) {
  if (!isObj(e)) return null;
  if (typeof e.command === 'string' && e.command.trim()) {
    const out = { command: e.command };
    if (Array.isArray(e.args)) out.args = e.args.map(String);
    const env = strMap(e.env);
    if (env && Object.keys(env).length) out.env = env;
    if (e.disabled === true) out.disabled = true;
    return out;
  }
  const url = (typeof e.serverUrl === 'string' && e.serverUrl) || (typeof e.url === 'string' && e.url) || '';
  if (!url) return null;
  const out = { type: /\/sse\/?$/i.test(url) ? 'sse' : 'http', url };
  const headers = strMap(e.headers);
  if (headers && Object.keys(headers).length) out.headers = headers;
  if (e.disabled === true) out.disabled = true;
  return out;
}

function scanWindsurf({ homeDir, cwd }) {
  const items = [];
  let rulesDone = false;
  let mcpDone = false;
  for (const dir of windsurfDirs(homeDir)) {
    if (!isDir(dir)) continue;
    const tag = path.basename(dir).replace(/^\./, '');
    if (!rulesDone) {
      const it = rulesItem({ id: 'windsurf:global-rules', source: 'windsurf', label: `Windsurf global rules (${tag})`, filePath: path.join(dir, 'memories', 'global_rules.md'), filename: 'windsurf.global_rules.md', name: 'global_rules.md' });
      if (it) { items.push(it); rulesDone = true; }
    }
    if (!mcpDone) {
      const p = path.join(dir, 'mcp_config.json');
      const txt = readTextSafe(p);
      let json = null;
      try { json = txt ? parseJsonc(txt) : null; } catch (_) { json = null; }
      if (json && isObj(json.mcpServers)) {
        const { keep, skipped } = splitServers(json.mcpServers, windsurfServerEntry);
        const it = mcpItem({ id: 'windsurf:mcp', source: 'windsurf', label: 'Windsurf MCP Servers', filePath: p, keep, skipped });
        if (it) { items.push(it); mcpDone = true; }
      }
    }
  }

  // Project rules: .windsurfrules plus .windsurf/rules/*.md, as one group.
  if (cwd) {
    const files = [];
    const legacy = path.join(cwd, '.windsurfrules');
    const legacyText = readTextSafe(legacy, cwd);
    if (legacyText && legacyText.trim()) files.push({ filename: 'windsurfrules.project.md', name: '.windsurfrules', content: legacyText });
    const rulesDir = path.join(cwd, '.windsurf', 'rules');
    if (isDir(rulesDir)) {
      let names = [];
      try { names = fs.readdirSync(rulesDir).filter((f) => /\.md$/i.test(f)).sort(); } catch (_) {}
      for (const f of names) {
        const content = readTextSafe(path.join(rulesDir, f), cwd);
        if (content && content.trim()) files.push({ filename: `windsurf.${f}`, name: f, content });
      }
    }
    if (files.length) {
      items.push({
        id: 'windsurf:project-rules',
        source: 'windsurf',
        kind: 'rules',
        scope: 'project',
        label: `Windsurf project rules (${files.length})`,
        path: files.length === 1 && legacyText ? legacy : rulesDir,
        count: files.length,
        names: files.map((f) => f.name),
        preview: files.map((f) => f.name).join(', '),
        payload: { files: files.map(({ filename, name, content }) => ({ filename, name, content })) },
      });
    }
  }
  return items;
}

// ---------------------------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------------------------
const SAFE_SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;

function listSkillFolders(dir, { skip, root } = {}) {
  if (!isDir(dir)) return [];
  let entries = [];
  try { entries = fs.readdirSync(dir).sort(); } catch (_) { return []; }
  const out = [];
  for (const name of entries) {
    if (name.startsWith('.') || !SAFE_SKILL_NAME.test(name)) continue;
    if (skip && skip.has(name)) continue;
    const folder = path.join(dir, name);
    if (!isDir(folder)) continue;
    try { if (!fs.statSync(path.join(folder, 'SKILL.md')).isFile()) continue; } catch (_) { continue; }
    if (root) { // project scope: a skill folder or SKILL.md that is a link leaving the project is skipped
      try {
        const cc = require('./claudeconfig');
        if (!cc.projectFileAllowed(folder, root) || !cc.projectFileAllowed(path.join(folder, 'SKILL.md'), root)) continue;
      } catch (_) { continue; }
    }
    out.push({ name, folder });
  }
  return out;
}

function skillSources({ homeDir, cwd }) {
  const out = [
    { id: 'skills:claude', source: 'claude', label: 'Claude Code skills', dir: path.join(homeDir, '.claude', 'skills') },
    { id: 'skills:codex', source: 'codex', label: 'Codex skills', dir: path.join(homeDir, '.codex', 'skills'), skip: CODEX_BUILTIN_SKILLS },
  ];
  if (cwd) out.push({ id: 'skills:project-claude', source: 'claude', label: "This project's Claude skills", dir: path.join(cwd, '.claude', 'skills'), root: cwd });
  return out;
}

function scanSkills({ homeDir, cwd, skillsTargetDir }) {
  const items = [];
  for (const src of skillSources({ homeDir, cwd })) {
    const found = listSkillFolders(src.dir, { skip: src.skip, root: src.root });
    if (!found.length) continue;
    const names = found.map((f) => f.name);
    const already = skillsTargetDir ? names.filter((n) => fs.existsSync(path.join(skillsTargetDir, n))) : [];
    const fresh = names.length - already.length;
    items.push({
      id: src.id,
      source: src.source,
      kind: 'skills',
      label: `${src.label} (${names.length})`,
      path: src.dir,
      count: names.length,
      names,
      alreadyPresent: already,
      preview: names.join(', '),
      ...(already.length ? { notes: [`${already.length} already in Akron, ${fresh} new`] } : {}),
      payload: { dir: src.dir, names, ...(src.root ? { root: src.root } : {}) },
    });
  }
  return items;
}

/** Copy one skill folder: regular files and folders only (links are not followed), size-capped. */
function copySkillFolder(from, to) {
  // Walk first so a folder that is too big is skipped whole rather than half-copied.
  const plan = [];
  let bytes = 0;
  const walk = (rel) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(from, rel), { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) {
        if (SKILL_SKIP_DIRS.has(e.name)) continue;
        plan.push({ dir: true, rel: r });
        walk(r);
      } else if (e.isFile()) {
        let size = 0;
        try { size = fs.statSync(path.join(from, r)).size; } catch (_) { continue; }
        bytes += size;
        plan.push({ dir: false, rel: r });
      }
      if (plan.length > SKILL_COPY_MAX_FILES || bytes > SKILL_COPY_MAX_BYTES) throw new Error('too big to copy');
    }
  };
  walk('');
  fs.mkdirSync(to, { recursive: true });
  for (const p of plan) {
    const dest = path.join(to, p.rel);
    if (p.dir) fs.mkdirSync(dest, { recursive: true });
    else fs.copyFileSync(path.join(from, p.rel), dest, fs.constants.COPYFILE_EXCL);
  }
  return plan.filter((p) => !p.dir).length;
}

/** Copy the item's skills into skillsTargetDir; a name already there is skipped, never overwritten. */
function importSkills(item, skillsTargetDir) {
  const added = [];
  const skipped = [];
  const dir = item && item.payload && item.payload.dir;
  const wanted = new Set((item && item.payload && item.payload.names) || []);
  const found = listSkillFolders(dir, { root: item && item.payload && item.payload.root }).filter((f) => wanted.has(f.name));
  fs.mkdirSync(skillsTargetDir, { recursive: true });
  for (const { name, folder } of found) {
    const dest = path.join(skillsTargetDir, name);
    if (fs.existsSync(dest)) { skipped.push({ name, reason: 'already in Akron' }); continue; }
    try {
      copySkillFolder(folder, dest);
      added.push(name);
    } catch (err) {
      try { fs.rmSync(dest, { recursive: true, force: true }); } catch (_) {}
      skipped.push({ name, reason: String((err && err.message) || 'could not copy') });
    }
  }
  return { added, skipped };
}

module.exports = {
  parseToml,
  parseJsonc,
  codexServerEntry,
  jsonServerEntry,
  splitServers,
  mcpItem,
  scanCodex,
  scanWindsurf,
  scanSkills,
  importSkills,
  windsurfDirs,
  SELF_MCP_NAMES,
};
