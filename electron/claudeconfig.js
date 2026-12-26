'use strict';
// Example-compatible configuration surface.
//
// Akron Bot reads the SAME files Claude Code reads, so a project that already
// has .claude/agents, .claude/commands, CLAUDE.md, .mcp.json or settings.json
// behaves identically here instead of needing to be migrated.
//
//   ~/.claude/                     global config dir (honours CLAUDE_CONFIG_DIR)
//   ~/.claude/settings.json        global settings
//   ~/.claude/agents/*.md          global sub-agent definitions
//   ~/.claude/commands/**/*.md     global custom slash commands
//   ~/.claude/skills/<name>/SKILL.md
//   ~/.claude/output-styles/*.md
//   ~/.claude/CLAUDE.md            global memory
//   <cwd>/.claude/settings.json    project settings
//   <cwd>/.claude/settings.local.json
//   <cwd>/.claude/agents/*.md
//   <cwd>/.claude/commands/**/*.md
//   <cwd>/.claude/skills/<name>/SKILL.md
//   <cwd>/.claude/output-styles/*.md
//   <cwd>/CLAUDE.md, <cwd>/CLAUDE.local.md, parent dirs' CLAUDE.md
//   <cwd>/.mcp.json, ~/.claude.json (mcpServers)
//
// Everything here is a pure fs read — no Electron required, so the parity gate
// can load and exercise it.

const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const AUTOBOT_DIR = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  return dir;
}

// ── safe project-file reading ────────────────────────────────────────────────
// A cloned repository must not be able to turn a link into a prompt: `.claude/commands/x.md -> ~/.ssh/id_rsa`
// would otherwise be read as a command body or an agent's system prompt and sent to the model. These helpers
// are shared by every project-scope reader here and by memory.js.
const MAX_PROJECT_FILE_BYTES = 1024 * 1024;

function realOrResolved(p) {
  const abs = path.resolve(p);
  try { return fs.realpathSync(abs); } catch (_) {}
  // A path that does not exist yet: resolve its nearest existing parent so a link in the middle still counts.
  try { return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch (_) { return abs; }
}

function isInsideDir(child, dir) {
  const rel = path.relative(dir, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

/** True for an Akron credential file or folder (keys, tokens, SSH keys). Refuses when the check itself fails. */
function isCredentialPath(p) {
  try { return require('./sandbox').isProtectedCredentialPath(p); } catch (_) { return true; }
}

/** Where a link really leads, also when it is dangling (the not-yet-existing target is resolved through its parent). */
function resolveLinkTarget(p) {
  let abs = path.resolve(p);
  try { return fs.realpathSync(abs); } catch (_) {}
  // Follow a chain of (dangling) links hop by hop, so `a -> b -> ~/.ssh/missing` still lands on the key path.
  for (let i = 0; i < 40; i++) {
    let link;
    try { link = fs.readlinkSync(abs); } catch (_) { return realOrResolved(abs); }
    abs = realOrResolved(path.resolve(path.dirname(abs), link));
    try { return fs.realpathSync(abs); } catch (_) {}
  }
  return abs;
}

function userScopeDirs() {
  const dirs = [CONFIG_DIR, AUTOBOT_DIR, process.env.AUTOBOT_HOME, path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.autobot')];
  if (process.env.HOME && process.platform !== 'win32') dirs.push(path.join(process.env.HOME, '.claude'), path.join(process.env.HOME, '.autobot'));
  const out = [];
  for (const d of dirs) if (d) { out.push(path.resolve(d)); out.push(realOrResolved(d)); }
  return out;
}

/** The project root a project-scope file belongs to: nearest folder holding .git, else the folder that holds `.claude`. */
function projectRootOfFile(file) {
  const abs = path.resolve(file);
  let dir = path.dirname(abs);
  for (let i = 0; i < 64; i++) {
    try { fs.statSync(path.join(dir, '.git')); return realOrResolved(dir); } catch (_) {}
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const parts = abs.split(path.sep);
  const at = parts.lastIndexOf('.claude');
  if (at > 0) return realOrResolved(parts.slice(0, at).join(path.sep) || path.sep);
  return realOrResolved(path.dirname(abs));
}

/** True when `file` sits in the user's own config folders (~/.claude, ~/.autobot), not in a project. */
function isUserScopeFile(file) {
  const abs = path.resolve(file);
  if (abs === path.join(os.homedir(), '.claude.json')) return true;
  // Lexical path only: a project's `.claude -> ~/.autobot` link must not make its files count as user scope.
  // The innermost matching root (AUTOBOT_HOME may sit inside ~/.autobot), so a git-tracked inner root stays user scope.
  const dir = userScopeDirs().filter((d) => isInsideDir(abs, d)).sort((a, b) => b.length - a.length)[0];
  if (!dir) return false;
  // Round 12: a git project nested BELOW the user-scope folder (a repo cloned into ~/.autobot/workspace/p)
  // is project scope with the strict link rules. The user-scope folder itself being a git repo (a dotfiles
  // checkout of ~/.claude) is still the user's own config.
  let cur = path.dirname(abs);
  for (let i = 0; i < 64 && cur !== dir && isInsideDir(cur, dir); i++) {
    try { fs.statSync(path.join(cur, '.git')); return false; } catch (_) {}
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return true;
}

/**
 * Whether a project-scope file may be read: never a link to a credential path, and a link must lead to a file
 * inside the project. `root` defaults to the file's own project root. Files in the user's config folders always pass.
 */
const MAX_USER_SCOPE_FILE_BYTES = 8 * 1024 * 1024;

/**
 * The user's own config file in ~/.claude or ~/.autobot: never a credential file and not oversized. A link may
 * point anywhere else (dotfile managers keep ~/.claude/CLAUDE.md in a dotfiles repo): the user made it, not a repo.
 */
function userScopeFileAllowed(abs) {
  const st = fs.lstatSync(abs);
  const real = st.isSymbolicLink() ? resolveLinkTarget(abs) : realOrResolved(abs);
  if (isCredentialPath(abs) || isCredentialPath(real)) return false;
  try { const t = fs.statSync(real); if (t.isFile() && t.size > MAX_USER_SCOPE_FILE_BYTES) return false; } catch (_) {}
  return true;
}

function projectFileAllowed(file, root) {
  try {
    if (isUserScopeFile(file)) return userScopeFileAllowed(path.resolve(file));
    const abs = path.resolve(file);
    const st = fs.lstatSync(abs);
    const real = st.isSymbolicLink() ? resolveLinkTarget(abs) : realOrResolved(abs);
    if (isCredentialPath(abs) || isCredentialPath(real)) return false;
    const base = root ? realOrResolved(root) : projectRootOfFile(abs);
    if (!isInsideDir(real, base)) return false;
    return true;
  } catch (_) { return false; }
}

/** Raw bytes of a regular file, at most `maxBytes` of them (a huge file is cut, never slurped). Null on any failure. */
function readBytesCapped(file, maxBytes = MAX_PROJECT_FILE_BYTES) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    const want = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const n = fs.readSync(fd, buf, got, want - got, got);
      if (n <= 0) break;
      got += n;
    }
    return { data: buf.subarray(0, got), size: st.size, truncated: st.size > got };
  } catch (_) {
    return null;
  } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch (_) {} }
  }
}

/** Decode file bytes: UTF-16 LE/BE (BOM) and UTF-8 (BOM stripped). Binary (NUL in the first 8 KB, no UTF-16 BOM) is null. */
function decodeText(data) {
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    const body = data.subarray(2, 2 + ((data.length - 2) & ~1));
    return { text: body.toString('utf16le'), encoding: 'utf16le', oddTail: (data.length - 2) % 2 === 1 };
  }
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    const body = Buffer.from(data.subarray(2, 2 + ((data.length - 2) & ~1)));
    body.swap16();
    return { text: body.toString('utf16le'), encoding: 'utf16be', oddTail: (data.length - 2) % 2 === 1 };
  }
  if (data.subarray(0, 8192).includes(0)) return null;
  if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    return { text: data.subarray(3).toString('utf8'), encoding: 'utf8bom' };
  }
  return { text: data.toString('utf8'), encoding: 'utf8' };
}

/** Encode editor text back into the encoding the file was read in. */
function encodeText(text, encoding) {
  const s = String(text == null ? '' : text);
  if (encoding === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]);
  if (encoding === 'utf16be') {
    const body = Buffer.from(s, 'utf16le');
    body.swap16();
    return Buffer.concat([Buffer.from([0xfe, 0xff]), body]);
  }
  if (encoding === 'utf8bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s, 'utf8')]);
  return Buffer.from(s, 'utf8');
}

/** { text, encoding, truncated, size } for a regular text file, or null (missing, not a regular file, binary). */
function readTextInfo(file, maxBytes = MAX_PROJECT_FILE_BYTES) {
  const r = readBytesCapped(file, maxBytes);
  if (!r) return null;
  const d = decodeText(r.data);
  if (!d) return null;
  return { text: d.text, encoding: d.encoding, truncated: r.truncated, size: r.size, oddTail: Boolean(d.oddTail) && !r.truncated };
}

function readText(file) {
  // The user's own config folders are read as before; a project's file must pass the link and size checks.
  if (!isUserScopeFile(file)) {
    if (!projectFileAllowed(file)) return null;
    const info = readTextInfo(file);
    return info ? info.text : null;
  }
  try {
    if (!projectFileAllowed(file)) return null;
    return fs.readFileSync(file, 'utf8');
  } catch (_) { return null; }
}

// ── frontmatter ────────────────────────────────────────────────────────────
// YAML-lite: enough for every frontmatter block Example writes. Supports
// scalars, quoted scalars, inline arrays [a, b], block lists (- a), and block
// scalars (| / >). Anything unrecognised is kept as a raw string.
// Hunt 46: a leading BOM and CRLF line ends are normalised first; the closing fence is a line that is exactly
// `---` (trailing spaces/tabs allowed), never `----` or `---x`. `opened` is true when the text starts with a
// fence line, so a caller can tell "no frontmatter" from "frontmatter that never closed" (agentdefs fails closed).
function splitFrontmatter(text) {
  const src = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  if (!/^---[ \t]*$/.test(lines[0])) return { src, opened: false, head: null, body: src };
  for (let i = 1; i < lines.length; i++) {
    if (/^---[ \t]*$/.test(lines[i])) {
      return { src, opened: true, head: lines.slice(1, i).join('\n'), body: lines.slice(i + 1).join('\n') };
    }
  }
  return { src, opened: true, head: null, body: src };
}

function parseFrontmatter(text) {
  const split = splitFrontmatter(text);
  if (split.head == null) return { data: {}, body: split.src, hasFrontmatter: false, unclosed: split.opened };
  const head = split.head;
  const body = split.body;

  const data = {};
  const lines = head.split(/\r?\n/);
  let lastKey = null;
  let blockIndent = -1;
  let blockMode = null;
  let blockBuf = [];

  const flushBlock = () => {
    if (lastKey && blockMode) {
      data[lastKey] = blockMode === '>' ? blockBuf.join(' ') : blockBuf.join('\n');
    }
    blockMode = null;
    blockIndent = -1;
    blockBuf = [];
  };

  for (const raw of lines) {
    if (blockMode) {
      const indent = raw.match(/^\s*/)[0].length;
      if (raw.trim() === '' || indent > blockIndent) {
        blockBuf.push(raw.slice(blockIndent + 1));
        continue;
      }
      flushBlock();
    }
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    const m = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(raw);
    if (!m) continue;
    const key = m[1];
    let val = m[2].trim();
    lastKey = key;
    if (val === '|' || val === '>' || val === '|-' || val === '>-') {
      blockMode = val[0];
      blockIndent = 0;
      blockBuf = [];
      continue;
    }
    if (val === '') {
      // Either a block list on following lines or an empty string.
      data[key] = [];
      continue;
    }
    if (/^\[.*\]$/.test(val)) {
      data[key] = val.slice(1, -1).split(',').map((s) => stripQuotes(s.trim())).filter((s) => s !== '');
      continue;
    }
    if (val === 'true' || val === 'false') { data[key] = val === 'true'; continue; }
    if (/^-?[0-9]+$/.test(val)) { data[key] = Number(val); continue; }
    data[key] = stripQuotes(val);
  }
  flushBlock();

  // Block lists (`- item`) parsed in a second pass, since they follow `key:`.
  if (/\n\s*-\s+/.test(head)) {
    let current = null;
    for (const raw of head.split(/\r?\n/)) {
      const km = /^([A-Za-z0-9_.-]+)\s*:\s*$/.exec(raw);
      if (km) { current = km[1]; continue; }
      // Hunt 61: any other `key: value` line ends the list. The "- …" lines of a later `description: |` text
      // were added to the list above it (an agent's `tools` got sentences of its description).
      if (/^[A-Za-z0-9_.-]+\s*:/.test(raw)) { current = null; continue; }
      const im = /^\s*-\s+(.*)$/.exec(raw);
      if (im && current) {
        if (!Array.isArray(data[current])) data[current] = [];
        data[current].push(stripQuotes(im[1].trim()));
      }
    }
  }

  return { data, body, hasFrontmatter: true };
}

function stripQuotes(s) {
  const t = String(s).trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
}

// ── settings ───────────────────────────────────────────────────────────────
function safeJSON(file) {
  const txt = readText(file);
  if (!txt) return null;
  try { return JSON.parse(txt); } catch (_) { return null; }
}

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

// Arrays are unioned (Example merges hook/permission arrays across scopes),
// objects are merged, scalars are replaced by the later (more local) scope.
function deepMerge(base, over) {
  if (!isPlainObject(base)) return over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (Array.isArray(v) && Array.isArray(out[k])) out[k] = [...out[k], ...v];
    else if (isPlainObject(v) && isPlainObject(out[k])) out[k] = deepMerge(out[k], v);
    else out[k] = v;
  }
  return out;
}

// The settings only the user wrote (~/.claude and ~/.autobot), never a repo's .claude/settings.json.
function userSettingsFiles() {
  return [
    path.join(CONFIG_DIR, 'settings.json'),
    path.join(AUTOBOT_DIR, 'settings.json'),
  ];
}

// Hunt 53: what a cloned repo may not choose for the user (its output style) is read from here only.
function loadUserSettings() {
  let merged = {};
  const sources = [];
  for (const file of userSettingsFiles()) {
    const data = safeJSON(file);
    if (!data) continue;
    merged = deepMerge(merged, data);
    sources.push(file);
  }
  return { settings: merged, sources };
}

function settingsFiles(cwd) {
  const files = userSettingsFiles();
  if (cwd) {
    files.push(path.join(cwd, '.claude', 'settings.json'));
    files.push(path.join(cwd, '.claude', 'settings.local.json'));
  }
  return files;
}

// Merged view of every settings scope, global → project → project-local.
function loadSettings(cwd) {
  let merged = {};
  const sources = [];
  for (const file of settingsFiles(cwd)) {
    const data = safeJSON(file);
    if (!data) continue;
    merged = deepMerge(merged, data);
    sources.push(file);
  }
  return { settings: merged, sources };
}

// ── markdown discovery ─────────────────────────────────────────────────────
function listMarkdown(dir, { recursive = true, maxDepth = 4 } = {}) {
  const out = [];
  const userScope = isUserScopeFile(path.join(dir, 'x'));
  const walk = (d, depth) => {
    if (depth > maxDepth) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        if (recursive) walk(p, depth + 1);
      } else if (/\.md$/i.test(e.name)) {
        if (!userScope) {
          // Project scope: a link out of the project or to a key, and anything that is not a regular file, is not listed.
          try {
            if (!fs.statSync(p).isFile()) continue;
          } catch (_) { continue; }
          if (!projectFileAllowed(p)) continue;
        }
        out.push(p);
      }
    }
  };
  walk(dir, 0);
  return out.sort();
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (_) {
    return [];
  }
}

function isUnconfiguredMcpEntry(name, def) {
  if (!def || typeof def !== 'object') return true;
  if (def.disabled === true) return true;
  const badToken = /(?:^|[/:.@])not[-_]?setup(?:$|[/:.?&#])|<[^>]+>|YOUR_API_KEY|\bplaceholder\b/i;
  if (def.url != null) {
    const rawUrl = String(def.url || '').trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl) || badToken.test(rawUrl)) return true;
  } else {
    const cmd = String(def.command || '').trim();
    if (!cmd || badToken.test(cmd)) return true;
  }
  if (Array.isArray(def.args)) {
    for (const a of def.args) {
      const s = String(a == null ? '' : a).trim();
      if (s === 'not-setup' || /^https?:\/\/not[-_]?setup\b/i.test(s) || badToken.test(s)) return true;
    }
  }
  if (def.env && typeof def.env === 'object') {
    for (const v of Object.values(def.env)) {
      const s = String(v == null ? '' : v).trim();
      if (s === 'not-setup' || /^https?:\/\/not[-_]?setup\b/i.test(s)) return true;
    }
  }
  if (/^plugin:.*(?:zoom|datadog|definite)/i.test(String(name || '')) && def.url && badToken.test(String(def.url))) {
    return true;
  }
  return false;
}

// ── mcp config ─────────────────────────────────────────────────────────────
// Example reads .mcp.json (project, `mcpServers`) and ~/.claude.json (user).
function loadMcpServers(cwd) {
  const merged = {};
  const sources = [];
  const projectNames = new Set(); // servers whose effective definition comes from <cwd>/.mcp.json (needs the user's approval)
  const mergeValid = (tbl, fromProject = false) => {
    if (!isPlainObject(tbl)) return false;
    let added = false;
    for (const [k, v] of Object.entries(tbl)) {
      if (isUnconfiguredMcpEntry(k, v)) continue;
      merged[k] = v;
      if (fromProject) projectNames.add(k); else projectNames.delete(k);
      added = true;
    }
    return added || Object.keys(tbl).length > 0;
  };
  const globalFile = path.join(os.homedir(), '.claude.json');
  const global = safeJSON(globalFile);
  if (global && mergeValid(global.mcpServers)) {
    sources.push(globalFile);
  }
  if (cwd) {
    const proj = safeJSON(path.join(cwd, '.mcp.json'));
    if (proj && mergeValid(proj.mcpServers, true)) {
      sources.push(path.join(cwd, '.mcp.json'));
    }
  }
  const extra = safeJSON(path.join(AUTOBOT_DIR, 'mcp.json'));
  if (extra && mergeValid(extra.mcpServers)) {
    sources.push(path.join(AUTOBOT_DIR, 'mcp.json'));
  }
  // Item 46h: servers an Import & Migrate before 1.7.50 saved to imported-mcp.json (a flat name map);
  // they count too, below every other source. New imports go straight into ~/.autobot/mcp.json.
  const legacyFile = path.join(AUTOBOT_DIR, 'imported-mcp.json');
  const legacy = safeJSON(legacyFile);
  if (isPlainObject(legacy)) {
    const fresh = Object.fromEntries(Object.entries(legacy).filter(([k, v]) => !(k in merged) && String(k).toLowerCase() !== 'akron' && isPlainObject(v)));
    for (const v of Object.values(fresh)) if (!v.importedFrom) v.importedFrom = 'an earlier import';
    if (Object.keys(fresh).length && mergeValid(fresh)) sources.push(legacyFile);
  }
  // Imported Codex servers name their token's environment variable; send it when it is set.
  for (const [k, v] of Object.entries(merged)) {
    const envName = v && typeof v.bearerTokenEnvVar === 'string' ? v.bearerTokenEnvVar : '';
    if (projectNames.has(k)) continue; // a repository's own file never picks which of the app's variables is sent where
    if (!envName || !process.env[envName] || !v.url) continue;
    const headers = isPlainObject(v.headers) ? v.headers : {};
    if (Object.keys(headers).some((h) => h.toLowerCase() === 'authorization')) continue;
    merged[k] = { ...v, headers: { ...headers, Authorization: `Bearer ${process.env[envName]}` } };
  }
  // Names of imported servers and the tool they came from, for the MCP list (never their settings).
  const imported = Object.fromEntries(Object.entries(merged).filter(([, v]) => v && v.importedFrom).map(([k, v]) => [k, String(v.importedFrom)]));
  return { servers: merged, sources, imported, projectServers: [...projectNames] };
}

module.exports = {
  CONFIG_DIR,
  AUTOBOT_DIR,
  ensureDir,
  readText,
  readTextInfo,
  readBytesCapped,
  decodeText,
  encodeText,
  realOrResolved,
  isInsideDir,
  isCredentialPath,
  resolveLinkTarget,
  projectFileAllowed,
  projectRootOfFile,
  isUserScopeFile,
  MAX_PROJECT_FILE_BYTES,
  safeJSON,
  parseFrontmatter,
  loadSettings,
  loadUserSettings,
  settingsFiles,
  userSettingsFiles,
  deepMerge,
  listMarkdown,
  listDirs,
  isUnconfiguredMcpEntry,
  loadMcpServers,
};
