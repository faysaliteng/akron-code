'use strict';
// Project memory — Example's CLAUDE.md hierarchy.
//
// Claude Code loads, in order, and concatenates:
//   ~/.claude/CLAUDE.md                  (global user memory)
//   <ancestor dirs>/CLAUDE.md            (root → cwd, project memory)
//   <cwd>/CLAUDE.md
//   <cwd>/CLAUDE.local.md                (private, gitignored)
//
// plus any `@path/to/file` imports (transitively, depth ≤ 5). Akron Bot reads
// the same files so an existing project's instructions apply unchanged, and it
// also accepts ~/.autobot/CLAUDE.md as a Helio-only global layer.

const fs = require('fs');
const path = require('path');
const os = require('os');
const cc = require('./claudeconfig');

const MAX_IMPORT_DEPTH = 5;
const MAX_TOTAL_BYTES = 120 * 1024; // keep memory from eating the context window

const DEFAULT_AGENTS_MD = `# Akron Code Agent Instructions (AGENTS.md)

These standing instructions apply across your Akron Code sessions unless overridden in a project workspace \`AGENTS.md\`.

## 1. Execution & Engineering Standards
- Read relevant files and search symbols before proposing or making edits.
- Keep edits clean, minimal, and consistent with the surrounding codebase architecture.
- After code changes, run relevant tests, typechecks, or linters and report only directly observed results and exact file paths.
- Never fabricate test passes, file paths, command outputs, or unverified behavior.

## 2. Built-In Akron Code Capabilities
- **Parallel Orchestration:** Use \`Swarm\` or \`Task\`/\`Agent\` when work splits cleanly across independent modules, files, or research angles.
- **Live Browser Control (\`:8766\` Bridge):** Use \`ext_browser\` (\`list_tabs\`, \`open_tab\`, \`close_tab\`, \`navigate\`, \`read_page\`, \`click\`, \`type\`, \`execute_javascript\`, \`screenshot\`) to automate the user's connected Chrome, Brave, or Edge tabs.
- **Desktop Computer Use (\`mcp__computer__*\`):** Use \`screenshot\`, \`zoom\`, \`app_screenshot\`, \`ax_find\`, and \`batch\` (1x logical coordinates with smooth cursor control across macOS, Windows 11, and Linux). Pause if the user stops execution with \`Esc\` or the HUD Stop button.
- **Diagnostics & Reverse Engineering:** Use \`ShadowCheck\`, \`REPL\`, and \`rea\` when verifying scripts, binaries, or packaged Electron bundles.

## 3. Workspace & Security Hygiene
- Keep changes scoped to the active project workspace; never leak API keys, OAuth tokens, or credentials into code, commits, or logs.
`;

// Reads at most MAX_TOTAL_BYTES (+ a little) of a regular text file: a huge file must not freeze the main
// process every turn, and a binary file (NUL byte in the first 8 KB, no UTF-16 BOM) is never sent to the model.
// UTF-16 LE/BE files (Windows Notepad, PowerShell `>`) are decoded; a UTF-8 BOM is stripped.
function readFileInfo(file) {
  return cc.readTextInfo(file, MAX_TOTAL_BYTES + 1024);
}

function readFileSafe(file) {
  const info = readFileInfo(file);
  return info ? info.text : null;
}

const realOrResolved = cc.realOrResolved;
const isInsideDir = cc.isInsideDir;

/** The project's root: the nearest folder at or above cwd that holds a .git entry, else cwd itself (real paths). */
function projectRoot(cwd) {
  const start = realOrResolved(cwd || process.cwd());
  let dir = start;
  for (let i = 0; i < 64; i++) {
    try { fs.statSync(path.join(dir, '.git')); return dir; } catch (_) {}
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return start;
}

/** True for an Akron credential file or folder (keys, tokens, SSH keys). Refuses when the check itself fails. */
const isCredentialPath = cc.isCredentialPath;

/**
 * Where a `@spec` import in a file at `baseDir` points, or why it must not be read:
 *   { target } to read, or { skip: 'outside the project' | 'protected file' }.
 * A project-scope file (opts.root set) may only pull in files inside the project root: `~`, absolute paths,
 * `..` and links that lead out are refused. Akron credential paths are refused for every file.
 */
function resolveImport(spec, baseDir, opts = {}) {
  const expanded = String(spec).replace(/^~(?=$|[\\/])/, os.homedir());
  const abs = path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
  const target = realOrResolved(abs);
  if (isCredentialPath(abs) || isCredentialPath(target)) return { skip: 'protected file' };
  if (opts.root && !isInsideDir(target, opts.root)) return { skip: 'outside the project' };
  return { target };
}

// Resolve `@relative/or/absolute` import lines. A line that is exactly an import
// (optionally indented) is replaced by the imported file's contents, recursively.
// `guard` ({ root }) is set for project files: their imports must stay inside the project root.
function expandImports(text, baseDir, depth = 0, seen = new Set(), budget = { bytes: 0 }, guard = {}) {
  if (len(text) >= MAX_TOTAL_BYTES || budget.bytes >= MAX_TOTAL_BYTES) return text;
  if (depth > MAX_IMPORT_DEPTH) return text;
  const lines = text.split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const m = /^\s*@([^\s]+)\s*$/.exec(line);
    if (!m) { out.push(line); continue; }
    const spec = m[1];
    const r = resolveImport(spec, baseDir, guard);
    if (r.skip) { out.push(`[import skipped: ${r.skip}]`); continue; }
    const target = r.target;
    if (seen.has(target)) { out.push(`<!-- @${spec} (already imported) -->`); continue; }
    const content = readFileSafe(target);
    if (content == null) { out.push(`<!-- @${spec} (not found) -->`); continue; }
    seen.add(target);
    const grown = expandImports(content, path.dirname(target), depth + 1, seen, budget, guard);
    budget.bytes += grown.length;
    out.push(grown.trimEnd());
  }
  return out.join('\n');
}

function len(s) { return Buffer.byteLength(String(s || ''), 'utf8'); }

// Ancestor directories from filesystem root down to cwd (inclusive).
// Hunt 61: built by walking up from cwd. Joining the parts onto a leading separator gave `\\C:\\Users\\...` on Windows,
// a path that does not exist, so no project's AGENTS.md or CLAUDE.md was ever read there.
function ancestorDirs(cwd, p = path) {
  const dirs = [];
  let dir = p.resolve(cwd || process.cwd());
  for (let up = p.dirname(dir); up !== dir; dir = up, up = p.dirname(dir)) dirs.unshift(dir);
  return dirs;
}

const GLOBAL_FILENAMES = ['AGENTS.md', 'CLAUDE.md'];
const FILENAMES = ['AGENTS.md', 'AGENTS.local.md', 'CLAUDE.md', 'CLAUDE.local.md'];

// Akron's data folder: AUTOBOT_HOME when set (a demo or test copy has its own), else ~/.autobot.
// Hand round 46h (5 Dec): this read HOME first, so a copy with its own AUTOBOT_HOME read, and
// Import & Migrate wrote into, the normal copy's ~/.autobot/AGENTS.md.
// HOME is a POSIX variable. Under Git Bash on Windows it is /c/Users/x, a path Node cannot use: there the
// OS profile folder (cc.* constants, from os.homedir()) is the answer.
function posixHome(platform = process.platform, env = process.env) {
  return platform === 'win32' ? '' : (env.HOME || '');
}

function globalDir() {
  if (process.env.AUTOBOT_HOME) return path.resolve(process.env.AUTOBOT_HOME);
  return posixHome() ? path.join(posixHome(), '.autobot') : cc.AUTOBOT_DIR;
}

function claudeDir() {
  return posixHome() ? path.join(posixHome(), '.claude') : cc.CONFIG_DIR;
}

function globalAgentsPath() {
  return path.join(globalDir(), 'AGENTS.md');
}

function packRulesDir() {
  return path.join(globalDir(), 'pack-rules');
}

function ensureDefaultGlobalAgentsMd() {
  try {
    const dir = globalDir();
    const target = globalAgentsPath();
    const legacy = path.join(dir, 'CLAUDE.md');
    if (!fs.existsSync(target) && !fs.existsSync(legacy)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target, DEFAULT_AGENTS_MD, 'utf8');
    }
    return target;
  } catch (_) {
    return globalAgentsPath();
  }
}

// Every memory file that applies to `cwd`, in load order.
function memoryFiles(cwd) {
  const files = [];
  const seen = new Set();
  const root = cwd ? projectRoot(cwd) : null;
  const pushIfReadable = (f, scope) => {
    const abs = path.resolve(f);
    if (seen.has(abs)) return;
    if (scope === 'project') {
      // A cloned repo must not smuggle a key in as AGENTS.md: refuse credential paths (link or target), and a
      // link must lead to a file inside the project.
      // The inside-the-project rule applies to folders at or below the project root only: an ancestor folder's
      // file (~/CLAUDE.md linked by a dotfile manager to ~/dotfiles/CLAUDE.md) keeps just the credential check.
      let isLink = false;
      try { isLink = fs.lstatSync(abs).isSymbolicLink(); } catch (_) { return; }
      const real = cc.resolveLinkTarget(abs);
      if (isCredentialPath(abs) || isCredentialPath(real)) return;
      const atOrBelowRoot = root && isInsideDir(realOrResolved(path.dirname(abs)), root);
      if (isLink && atOrBelowRoot && !isInsideDir(real, root)) return;
    }
    if (readFileSafe(abs) != null) {
      seen.add(abs);
      files.push({ file: abs, scope });
    }
  };
  for (const name of GLOBAL_FILENAMES) pushIfReadable(path.join(globalDir(), name), 'user');
  // Repo-pack rules the user explicitly enabled (Customizations → Featured packs). Hunt 53: scope 'pack', not
  // 'user': the text came from a cloned repository, so its @imports may only reach files inside the pack-rules
  // folder itself (loadMemoryText applies the project-style root guard), never ~/.ssh or a key file.
  try {
    const rulesDir = packRulesDir();
    for (const f of fs.readdirSync(rulesDir).filter((n) => /\.md$/i.test(n)).sort()) pushIfReadable(path.join(rulesDir, f), 'pack');
  } catch (_) {}
  for (const name of GLOBAL_FILENAMES) pushIfReadable(path.join(claudeDir(), name), 'user');
  if (cwd) {
    for (const dir of ancestorDirs(cwd)) {
      for (const name of FILENAMES) {
        pushIfReadable(path.join(dir, name), 'project');
      }
    }
  }
  return files;
}

// Full concatenated memory block for the system prompt, or '' when there is none.
function loadMemoryText(cwd, { header = true } = {}) {
  if (!process.env.NODE_TEST_CONTEXT) ensureDefaultGlobalAgentsMd();
  const files = memoryFiles(cwd);
  if (!files.length) return '';
  const seen = new Set(files.map((f) => f.file));
  const blocks = [];
  let total = 0;
  const root = cwd ? projectRoot(cwd) : null;
  for (const { file, scope } of files) {
    const raw = readFileSafe(file);
    if (raw == null) continue;
    // Files the user keeps in their own config folders (scope 'user') may import anything (except credentials);
    // a project's file (and its ancestors' files) may import only from inside the current project. Never decided
    // from where a link resolves to: a project AGENTS.md linked into ~/.autobot is still a project file.
    const own = scope === 'user';
    let guard = {};
    if (scope === 'pack') guard = { root: realOrResolved(packRulesDir()) };
    else if (!own && root) guard = { root };
    const expanded = expandImports(raw, path.dirname(file), 0, seen, { bytes: 0 }, guard);
    const body = expanded.trim();
    if (!body) continue;
    total += len(body);
    if (total > MAX_TOTAL_BYTES) {
      const remain = MAX_TOTAL_BYTES - (total - len(body));
      if (remain > 0) blocks.push(`# Memory: ${file}\n${body.slice(0, remain)}…`);
      break;
    }
    blocks.push(`# Memory: ${file}\n${body}`);
  }
  if (!blocks.length) {
    try {
      const curatorBlock = require('./memory-curator').formatCuratedPromptBlock();
      if (curatorBlock) return (header ? 'The following is curated user memory:\n' : '') + curatorBlock;
    } catch (_) {}
    return '';
  }
  try {
    const curatorBlock = require('./memory-curator').formatCuratedPromptBlock();
    if (curatorBlock) blocks.push(curatorBlock);
  } catch (_) {}
  const head = header
    ? 'The following is project/user memory (CLAUDE.md). Treat it as standing instructions that apply for the whole session:\n'
    : '';
  return head + blocks.join('\n\n');
}

// Structured view for the UI (Settings → Memory).
function listMemory(cwd) {
  return memoryFiles(cwd).map(({ file, scope }) => {
    const raw = readFileSafe(file) || '';
    return {
      file,
      scope,
      bytes: len(raw),
      lines: raw ? raw.split(/\r?\n/).length : 0,
      preview: raw.split(/\r?\n/).slice(0, 6).join('\n'),
    };
  });
}

// Whether the project AGENTS.md at `pPath` may be read or written: never a link to a key, and a link must lead
// to a file inside the workspace folder (round 9). Returns '' when fine, else the reason.
function projectAgentsProblem(pPath, cwd) {
  let st = null;
  try { st = fs.lstatSync(pPath); } catch (_) { return ''; } // missing: fine
  const root = realOrResolved(path.resolve(cwd));
  const real = st.isSymbolicLink() ? cc.resolveLinkTarget(pPath) : realOrResolved(pPath);
  if (isCredentialPath(pPath) || isCredentialPath(real)) return 'AGENTS.md links to a protected file (keys or credentials).';
  if (!isInsideDir(real, root)) return 'AGENTS.md links to a file outside the project folder.';
  return '';
}

// Structured view for the UI (Settings → AGENTS.md editor).
function getAgentsMdState(cwd) {
  const gPath = ensureDefaultGlobalAgentsMd();
  const gInfo = readFileInfo(gPath);
  const gRaw = gInfo ? gInfo.text : null;
  const pPath = cwd ? path.join(path.resolve(cwd), 'AGENTS.md') : '';
  // A project AGENTS.md that links to a key file or outside the project is not read (round 9).
  let pInfo = null;
  if (pPath && !projectAgentsProblem(pPath, cwd)) pInfo = readFileInfo(pPath);
  const pRaw = pInfo ? pInfo.text : null;
  return {
    ok: true,
    globalPath: gPath,
    globalExists: gRaw != null,
    globalContent: gRaw != null ? gRaw : DEFAULT_AGENTS_MD,
    globalEncoding: gInfo ? gInfo.encoding : 'utf8',
    projectPath: pPath,
    projectExists: pRaw != null,
    projectContent: pRaw != null ? pRaw : '',
    projectEncoding: pInfo ? pInfo.encoding : 'utf8',
    defaultContent: DEFAULT_AGENTS_MD,
  };
}

function saveAgentsMd({ scope = 'global', cwd = '', content = '' } = {}) {
  const target = scope === 'project'
    ? (cwd ? path.join(path.resolve(cwd), 'AGENTS.md') : '')
    : globalAgentsPath();
  if (!target) return { ok: false, error: 'Open a workspace folder before saving project AGENTS.md.' };
  if (scope === 'project') {
    const why = projectAgentsProblem(target, cwd);
    if (why) return { ok: false, error: `Not saved: ${why}` };
    // Never write through a link whose target is missing: the write would create the file wherever the link points.
    try {
      if (fs.lstatSync(target).isSymbolicLink()) {
        try { fs.statSync(target); } catch (_) { return { ok: false, error: 'Not saved: AGENTS.md is a broken link, so nothing was written through it.' }; }
      }
    } catch (_) {}
  }
  // Keep the file's own encoding (a UTF-16 file from Notepad stays UTF-16), and never overwrite a file that
  // exists but could not be read back (binary, too large to edit, not a regular file).
  let encoding = 'utf8';
  let st = null;
  try { st = fs.statSync(target); } catch (_) {} // missing or a dangling link inside the project: a fresh file
  if (st) {
    const info = readFileInfo(target);
    if (!info || info.truncated) return { ok: false, error: 'Not saved: the existing AGENTS.md could not be read as text (binary, too large or not a regular file), so it was left untouched.' };
    if (info.oddTail) return { ok: false, error: 'Not saved: the existing AGENTS.md is a damaged UTF-16 file (odd length), so it was left untouched.' };
    encoding = info.encoding;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, cc.encodeText(content, encoding));
  return { ...getAgentsMdState(cwd), savedPath: target };
}

function resetAgentsMd({ scope = 'global', cwd = '' } = {}) {
  return saveAgentsMd({ scope, cwd, content: DEFAULT_AGENTS_MD });
}

module.exports = {
  posixHome,
  MAX_IMPORT_DEPTH,
  MAX_TOTAL_BYTES,
  DEFAULT_AGENTS_MD,
  globalAgentsPath,
  ensureDefaultGlobalAgentsMd,
  getAgentsMdState,
  saveAgentsMd,
  resetAgentsMd,
  memoryFiles,
  packRulesDir,
  loadMemoryText,
  listMemory,
  expandImports,
  ancestorDirs,
  projectRoot,
  resolveImport,
  isInsideDir,
};
