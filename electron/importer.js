'use strict';
/**
 * 1-Click Read-Only External Configuration Importer
 * Discovers & non-destructively imports rules, MCP servers, and preferences from:
 *   - Cursor (~/.cursor/mcp.json, .cursorrules, .cursor/rules/*.mdc)
 *   - Claude Code (~/.claude/CLAUDE.md, ~/.claude.json, .claude/agents/*.md)
 *   - VS Code (User/settings.json theme/editor prefs)
 *   - Codex, Windsurf / Devin Desktop and skill folders (import-sources.js, plan item 46h)
 *
 * SECURITY INVARIANT: Never writes, touches, or deletes source files/directories.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sources = require('./import-sources');

const akronHome = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');

function readTextSafe(p) {
  try {
    if (p && fs.existsSync(p) && fs.statSync(p).isFile()) {
      return fs.readFileSync(p, 'utf8');
    }
  } catch (_) {}
  return null;
}

/** A project file: not a link to a key or out of the project folder. */
function readProjectTextSafe(p, root) {
  try { if (!require('./claudeconfig').projectFileAllowed(p, root)) return null; } catch (_) { return null; }
  return readTextSafe(p);
}

function readJsonSafe(p) {
  const txt = readTextSafe(p);
  if (!txt) return null;
  try { return JSON.parse(txt); } catch (_) { return null; }
}

/** A file-name-safe timestamp for backup copies: 2026-12-19T10-04-05-123Z. */
const backupStamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/** How many `<file>.bak-<timestamp>` copies of one file an import keeps (hunt 52). */
const BACKUPS_KEPT = 3;
const STAMP_RE = '(\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z)(?:-(\\d+))?';
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Delete all but the `keep` newest `<file>.<tag>-<timestamp>[-n]` copies of `file` (hunt 52: every
 * re-import that changed a file left one more copy, piling up next to AGENTS.md in a repo root).
 * Only names made by backupCopy for exactly this file are touched (plain files, not links or
 * folders), newest by the stamp in the name. `protect` (a path, or a Set/array of paths) is never
 * deleted: the copy just written, and every copy made earlier in the same import run (hunt 53: one
 * run that updated 4+ blocks of AGENTS.md pruned its own first copy, the user's pre-import text,
 * while the result still listed that path). Best effort.
 */
function pruneBackups(file, tag = 'bak', keep = BACKUPS_KEPT, protect = '') {
  const dir = path.dirname(file);
  const re = new RegExp(`^${escapeRe(path.basename(file))}\\.${escapeRe(tag)}-${STAMP_RE}$`);
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  const copies = [];
  for (const name of names) {
    const m = re.exec(name);
    if (!m) continue;
    const full = path.resolve(dir, name);
    try { if (!fs.lstatSync(full).isFile()) continue; } catch (_) { continue; }
    copies.push({ full, stamp: m[1], n: m[2] ? Number(m[2]) : 1 });
  }
  copies.sort((a, b) => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : b.n - a.n)); // newest first
  const kept = new Set(copies.slice(0, Math.max(1, keep)).map((c) => c.full));
  const protectedPaths = typeof protect === 'string' ? (protect ? [protect] : []) : Array.from(protect || []);
  for (const p of protectedPaths) if (p) kept.add(path.resolve(String(p)));
  const removed = [];
  for (const c of copies) {
    if (kept.has(c.full)) continue;
    try { fs.unlinkSync(c.full); removed.push(c.full); } catch (_) {}
  }
  return removed;
}

/**
 * Copy `file` to `<file>.<tag>-<timestamp>` (a free name) and return that path. Older copies of the
 * same file past the newest BACKUPS_KEPT are pruned; the copy just made is always kept, and so is
 * every path in `runBackups` (a Set the current import run collects its copies in: the new path is
 * added to it here, so no copy made during this run is ever pruned by a later copy of the same run).
 */
function backupCopy(file, tag = 'bak', runBackups = null) {
  const base = `${file}.${tag}-${backupStamp()}`;
  let out = base;
  for (let i = 2; fs.existsSync(out); i += 1) out = `${base}-${i}`;
  fs.copyFileSync(file, out, fs.constants.COPYFILE_EXCL);
  try { fs.chmodSync(out, fs.statSync(file).mode & 0o777); } catch (_) {}
  if (runBackups && typeof runBackups.add === 'function') runBackups.add(path.resolve(out));
  try { pruneBackups(file, tag, BACKUPS_KEPT, runBackups && typeof runBackups.add === 'function' ? runBackups : out); } catch (_) {}
  return out;
}

/** Write `text` to `file` through a temp file + rename, so a crash never leaves it half-written. */
function writeFileAtomic(file, text, mode) {
  // A link (AGENTS.md -> CLAUDE.md is common) is written through, not replaced by a plain file;
  // an existing file keeps its permissions.
  try { file = fs.realpathSync(file); } catch (_) {}
  if (mode == null) { try { mode = fs.statSync(file).mode & 0o777; } catch (_) {} }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, mode != null ? { encoding: 'utf8', mode } : 'utf8');
    if (mode != null) { try { fs.chmodSync(tmp, mode); } catch (_) {} }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

// JSON with comments and trailing commas (VS Code settings.json, Cursor mcp.json): import-sources.js.
const { parseJsonc } = sources;

function readJsoncSafe(p) {
  const txt = readTextSafe(p);
  if (!txt) return null;
  try { return parseJsonc(txt); } catch (_) { return null; }
}

// VS Code keys Akron maps into its settings (src/utils/vscodePrefsImport.js applies them in the
// renderer, through the same settings the Settings page writes): fonts and editor layout into
// settings.typography, cursor / whitespace / rulers / format on save / auto save / excludes into
// settings.editorPrefs, the terminal font, cursor and default profile into settings.terminalPrefs,
// and the color theme into the closest Akron theme. `terminal.integrated.defaultProfile` stands
// for this platform's `.osx` / `.windows` / `.linux` key.
const VSCODE_EDITOR_KEYS = [
  'editor.fontFamily', 'editor.fontSize', 'editor.fontLigatures', 'editor.tabSize', 'editor.wordWrap', 'editor.lineNumbers', 'editor.minimap.enabled',
  'workbench.colorTheme', 'window.autoDetectColorScheme',
  'editor.cursorStyle', 'editor.cursorBlinking', 'editor.renderWhitespace', 'editor.rulers', 'editor.formatOnSave',
  'files.autoSave', 'files.autoSaveDelay', 'files.exclude', 'search.exclude',
  'terminal.integrated.fontFamily', 'terminal.integrated.fontSize', 'terminal.integrated.cursorStyle', 'terminal.integrated.cursorBlinking', 'terminal.integrated.defaultProfile',
];
const PROFILE_KEYS = ['terminal.integrated.defaultProfile.osx', 'terminal.integrated.defaultProfile.windows', 'terminal.integrated.defaultProfile.linux'];
const profileKeyFor = (platform = process.platform) => (platform === 'darwin' ? PROFILE_KEYS[0] : platform === 'win32' ? PROFILE_KEYS[1] : PROFILE_KEYS[2]);
// Settings families reported by name when Akron has no place for them.
const VSCODE_REPORTED = /^(editor|workbench|terminal|files|search|window)\./;

function defaultVsCodeSettingsPaths(homeDir, platform = process.platform) {
  const home = homeDir || os.homedir();
  const out = [
    path.join(home, 'Library', 'Application Support', 'Code', 'User', 'settings.json'),
    path.join(home, '.config', 'Code', 'User', 'settings.json'),
    path.join(home, 'AppData', 'Roaming', 'Code', 'User', 'settings.json'),
    path.join(home, '.vscode', 'settings.json'),
  ];
  if (platform === 'darwin') return [out[0], out[3]];
  if (platform === 'win32') return [out[2], out[3]];
  return [out[1], out[3]];
}

function scanExternalConfigs({ homeDir = os.homedir(), cwd = process.cwd(), vsCodeSettingsPath = '', targetDir = akronHome(), platform = process.platform } = {}) {
  const items = [];

  // 1. Cursor
  const cursorMcpPath = path.join(homeDir, '.cursor', 'mcp.json');
  // Cursor reads mcp.json with comments and trailing commas, so a file it accepts is read here too (46h r1.7.55 round 21).
  const cursorMcp = readJsoncSafe(cursorMcpPath);
  if (cursorMcp && cursorMcp.mcpServers && typeof cursorMcp.mcpServers === 'object') {
    // Same check as Codex and Windsurf: Akron itself and entries with no command or address stay out.
    const { keep, skipped } = sources.splitServers(cursorMcp.mcpServers, sources.jsonServerEntry);
    const it = sources.mcpItem({ id: 'cursor:mcp', source: 'cursor', label: 'Cursor MCP Servers', filePath: cursorMcpPath, keep, skipped });
    if (it) items.push(it);
  }

  const cursorRulesFile = path.join(cwd, '.cursorrules');
  const cursorRulesText = readProjectTextSafe(cursorRulesFile, cwd);
  if (cursorRulesText && cursorRulesText.trim()) {
    items.push({
      id: 'cursor:rules-file',
      source: 'cursor',
      kind: 'rules',
      scope: 'project',
      label: '.cursorrules (Project)',
      path: cursorRulesFile,
      bytes: Buffer.byteLength(cursorRulesText, 'utf8'),
      preview: cursorRulesText.trim().slice(0, 120),
      payload: { filename: '.cursorrules', content: cursorRulesText },
    });
  }

  const mdcDir = path.join(cwd, '.cursor', 'rules');
  try {
    if (fs.existsSync(mdcDir) && fs.statSync(mdcDir).isDirectory()) {
      const mdcFiles = fs.readdirSync(mdcDir).filter((f) => /\.(mdc|md)$/i.test(f)).sort();
      for (const f of mdcFiles) {
        const fp = path.join(mdcDir, f);
        const content = readProjectTextSafe(fp, cwd);
        if (content) {
          // .mdc rules are read live in every turn (live-rules.js: alwaysApply, globs, description), so
          // copying them into AGENTS.md would send glob-scoped rules to every turn and double the rest.
          const live = /\.mdc$/i.test(f);
          items.push({
            id: `cursor:mdc:${f}`,
            source: 'cursor',
            kind: 'rules',
            scope: live ? 'live' : 'project',
            label: `Cursor Rule: ${f}`,
            path: fp,
            bytes: Buffer.byteLength(content, 'utf8'),
            preview: content.trim().slice(0, 120),
            ...(live ? { notes: ['Akron reads .cursor/rules live: always-apply rules in every chat, glob rules when matching files come up'] } : {}),
            payload: { filename: f, name: `.cursor/rules/${f}`, content },
          });
        }
      }
    }
  } catch (_) {}

  // 2. Claude Code
  const claudeGlobalMd = path.join(homeDir, '.claude', 'CLAUDE.md');
  const claudeMdText = readTextSafe(claudeGlobalMd);
  if (claudeMdText && claudeMdText.trim()) {
    items.push({
      id: 'claude:global-md',
      source: 'claude',
      kind: 'rules',
      // Akron already reads ~/.claude/CLAUDE.md for every chat (memory.js); adding it again would double it.
      scope: 'live',
      label: 'Global ~/.claude/CLAUDE.md',
      path: claudeGlobalMd,
      bytes: Buffer.byteLength(claudeMdText, 'utf8'),
      preview: claudeMdText.trim().slice(0, 120),
      // Said on the row before anything is imported, and the page leaves it unticked (46h round 26).
      notes: ['Akron already reads this file in every chat, so there is nothing to copy'],
      payload: { filename: 'CLAUDE.global.md', name: '~/.claude/CLAUDE.md', content: claudeMdText },
    });
  }

  const claudeJsonPath = path.join(homeDir, '.claude.json');
  const claudeJson = readJsonSafe(claudeJsonPath);
  if (claudeJson && claudeJson.mcpServers && typeof claudeJson.mcpServers === 'object') {
    const { keep, skipped } = sources.splitServers(claudeJson.mcpServers, sources.jsonServerEntry);
    const it = sources.mcpItem({ id: 'claude:mcp', source: 'claude', label: 'Claude Code MCP Servers', filePath: claudeJsonPath, keep, skipped });
    if (it) items.push(it);
  }

  const claudeAgentsDir = path.join(cwd, '.claude', 'agents');
  try {
    if (fs.existsSync(claudeAgentsDir) && fs.statSync(claudeAgentsDir).isDirectory()) {
      const files = fs.readdirSync(claudeAgentsDir).filter((f) => f.endsWith('.md')).sort();
      for (const f of files) {
        const fp = path.join(claudeAgentsDir, f);
        const content = readProjectTextSafe(fp, cwd);
        if (content) {
          items.push({
            id: `claude:agent:${f}`,
            source: 'claude',
            kind: 'agent',
            label: `Claude Sub-Agent: ${f}`,
            path: fp,
            bytes: Buffer.byteLength(content, 'utf8'),
            preview: content.trim().slice(0, 120),
            payload: { filename: f, content },
          });
        }
      }
    }
  } catch (_) {}

  // 3. VS Code settings.json
  const vsPaths = vsCodeSettingsPath ? [vsCodeSettingsPath] : defaultVsCodeSettingsPaths(homeDir, platform);
  for (const vp of vsPaths) {
    const vs = readJsoncSafe(vp);
    if (vs && typeof vs === 'object' && !Array.isArray(vs)) {
      const prefs = {};
      for (const k of VSCODE_EDITOR_KEYS) if (vs[k] !== undefined) prefs[k] = vs[k];
      if (prefs['editor.minimap.enabled'] === undefined && vs['editor.minimap'] && typeof vs['editor.minimap'] === 'object') {
        if (vs['editor.minimap'].enabled !== undefined) prefs['editor.minimap.enabled'] = vs['editor.minimap'].enabled;
      }
      const profileKey = profileKeyFor(platform);
      if (vs[profileKey] !== undefined) prefs['terminal.integrated.defaultProfile'] = vs[profileKey];
      // Other editor, window, terminal and file settings, and per-language blocks ("[python]"):
      // names only, reported as not used by Akron.
      const consumed = new Set([...Object.keys(prefs), 'editor.minimap', ...PROFILE_KEYS]);
      const unused = Object.keys(vs).filter((k) => (VSCODE_REPORTED.test(k) || /^\[.+\]$/.test(k)) && !consumed.has(k)).sort();
      const found = [...Object.keys(prefs), ...unused];
      if (found.length) {
        items.push({
          id: 'vscode:settings',
          source: 'vscode',
          kind: 'preferences',
          label: `VS Code settings (${found.length})`,
          path: vp,
          count: found.length,
          names: found,
          preview: found.join(', '),
          ...(unused.length ? { notes: [`${Object.keys(prefs).length} used by Akron, ${unused.length} not used`] } : {}),
          payload: { prefs, unused },
        });
        break;
      }
    }
  }

  // 4-6. Codex, Windsurf / Devin Desktop, skill folders (plan item 46h).
  for (const scan of [sources.scanCodex, sources.scanWindsurf, sources.scanSkills]) {
    try { items.push(...scan({ homeDir, cwd, skillsTargetDir: path.join(targetDir, 'skills') })); } catch (_) {}
  }

  return {
    ok: true,
    readOnlySource: true,
    scannedAt: new Date().toISOString(),
    count: items.length,
    items,
  };
}

const TOOL_LABELS = { cursor: 'Cursor', claude: 'Claude Code', vscode: 'VS Code', codex: 'Codex', windsurf: 'Windsurf' };
const toolLabel = (item) => TOOL_LABELS[item && item.source] || String((item && item.source) || 'another tool');

/**
 * Put one imported rules file into an instructions file (AGENTS.md) between markers of its own:
 *   <!-- akron-import:<key> --> ... <!-- /akron-import:<key> -->
 * A second import of the same text changes nothing; changed text replaces only that block.
 * Returns 'added' | 'updated' | 'same'. When a changed block replaces an older one (an explicit
 * re-import), the whole file is first copied to `<file>.bak-<timestamp>` (hunt 51: text the user
 * edited inside the block is never lost); `opts.onBackup(path)` hears of the copy, and
 * `opts.runBackups` (a Set) protects every copy of the same import run from pruning.
 */
function upsertInstructionsBlock(file, key, heading, content, opts = {}) {
  const open = `<!-- akron-import:${key} -->`;
  const close = `<!-- /akron-import:${key} -->`;
  const block = `${open}\n## ${heading}\n\n${String(content || '').trim()}\n${close}`;
  const cur = readTextSafe(file);
  if (cur != null) {
    const a = cur.indexOf(open);
    const b = a >= 0 ? cur.indexOf(close, a) : -1;
    if (a >= 0 && b > a) {
      if (cur.slice(a, b + close.length) === block) return 'same';
      const bak = backupCopy(file, 'bak', opts.runBackups || null);
      if (typeof opts.onBackup === 'function') opts.onBackup(bak);
      writeFileAtomic(file, cur.slice(0, a) + block + cur.slice(b + close.length));
      return 'updated';
    }
  }
  const base = cur == null ? '' : cur.replace(/\s*$/, '');
  // Only appends after what is there: nothing of the user's text is replaced, so no copy is needed.
  writeFileAtomic(file, (base ? `${base}\n\n` : '') + block + '\n');
  return 'added';
}

/** Akron's global AGENTS.md (memory.js), with Akron's default text first when it does not exist yet. */
function defaultGlobalAgentsFile() {
  const memory = require('./memory');
  return memory.ensureDefaultGlobalAgentsMd() || memory.globalAgentsPath();
}

/**
 * Akron's copy of an imported rules file in imported-rules/. A re-import replaces an older copy
 * (that is what re-importing changed rules means), but a copy that differs is first saved as
 * `<name>.bak-<timestamp>` (hunt 51), so an edit made there is never lost. Same text: no write.
 */
function writeRuleFile(rulesDir, filename, content, fallback, runBackups = null) {
  fs.mkdirSync(rulesDir, { recursive: true });
  const safeName = path.basename(String(filename || fallback).replace(/[^a-zA-Z0-9._-]+/g, '_'));
  const outPath = path.join(rulesDir, safeName.endsWith('.md') || safeName.endsWith('.mdc') || safeName === '.cursorrules' ? safeName : `${safeName}.md`);
  const text = String(content || '');
  const cur = readTextSafe(outPath);
  if (cur === text) return { outPath, written: false };
  const backup = cur != null ? backupCopy(outPath, 'bak', runBackups) : '';
  writeFileAtomic(outPath, text);
  return { outPath, written: true, backup };
}

function importExternalConfigs({
  items = [],
  selectedIds = null,
  targetDir = akronHome(),
  cwd = '',
  globalAgentsFile = '',
} = {}) {
  const chosenSet = Array.isArray(selectedIds) ? new Set(selectedIds) : null;
  const toApply = (Array.isArray(items) ? items : []).filter((it) => !chosenSet || chosenSet.has(it.id));

  fs.mkdirSync(targetDir, { recursive: true });
  const rulesDir = path.join(targetDir, 'imported-rules');
  const agentsDir = path.join(targetDir, 'agents');
  const skillsDir = path.join(targetDir, 'skills');
  // Akron's own MCP server list (claudeconfig.loadMcpServers reads it; autoConnectMcp starts it).
  const mcpPath = path.join(targetDir, 'mcp.json');

  const applied = [];
  // Per item: what was added and what was skipped, by name (never values), for the result summary.
  const summary = [];
  // Copies of files an import replaced (hunt 51): [{ file, backup }], also per item in summary[].backups.
  const backups = [];
  // Every copy this run made, by path: pruneBackups never deletes one of them (hunt 53), so each
  // path listed in `backups` still exists when the run ends.
  const runBackups = new Set();
  // Akron's mcp.json. One that exists but cannot be read as a JSON object is never replaced by an
  // import (hunt 51: it used to become {} and the user's servers were overwritten): it is copied to
  // mcp.json.bak-<timestamp> and the MCP part of the import is skipped with the reason.
  let mcpDoc = {};
  let mcpBroken = null; // { reason, backup }
  const mcpText = readTextSafe(mcpPath);
  if (mcpText != null && mcpText.trim()) {
    let parsed;
    let ok = false;
    try { parsed = JSON.parse(mcpText); ok = true; } catch (_) {}
    const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
    if (ok && plain(parsed) && (parsed.mcpServers == null || plain(parsed.mcpServers))) mcpDoc = parsed;
    else mcpBroken = { reason: ok ? 'is not a server list Akron can add to' : 'could not be read (it is not valid JSON)', backup: '' };
  } else if (mcpText == null && fs.existsSync(mcpPath)) {
    mcpBroken = { reason: 'could not be read', backup: '' };
  }
  const mergedMcp = mcpDoc.mcpServers && typeof mcpDoc.mcpServers === 'object' && !Array.isArray(mcpDoc.mcpServers) ? mcpDoc.mcpServers : {};
  let mcpChanged = false;
  let mcpSkippedMessage = '';

  for (const item of toApply) {
    if (!item || !item.payload) continue;
    const added = [];
    const skipped = [];
    const itemBackups = [];
    const noteBackup = (file, backup) => { if (!backup) return; const b = { file, backup }; itemBackups.push(b); backups.push(b); };
    if (item.kind === 'mcp') {
      if (mcpBroken) {
        if (!mcpBroken.backup && fs.existsSync(mcpPath)) {
          try { mcpBroken.backup = backupCopy(mcpPath, 'bak', runBackups); } catch (_) {}
          if (mcpBroken.backup) backups.push({ file: mcpPath, backup: mcpBroken.backup });
        }
        mcpSkippedMessage = `Akron's MCP server list (${mcpPath}) ${mcpBroken.reason}, so no MCP servers were imported and the file was left as it is.`
          + (mcpBroken.backup ? ` A copy was saved as ${path.basename(mcpBroken.backup)}.` : '') + ' Fix or remove the file, then import again.';
        for (const name of Object.keys(item.payload)) skipped.push({ name, reason: "Akron's mcp.json could not be read; kept as it is" });
        applied.push({ id: item.id, kind: 'mcp', target: mcpPath, skipped: true });
        summary.push({ id: item.id, label: item.label || item.id, kind: item.kind, added, skipped, error: mcpSkippedMessage, ...(mcpBroken.backup ? { backups: [{ file: mcpPath, backup: mcpBroken.backup }] } : {}) });
        continue;
      }
      for (const [name, entry] of Object.entries(item.payload)) {
        if (sources.SELF_MCP_NAMES.has(String(name).toLowerCase())) { skipped.push({ name, reason: 'points at Akron itself' }); continue; }
        if (Object.prototype.hasOwnProperty.call(mergedMcp, name)) { skipped.push({ name, reason: 'already in Akron' }); continue; }
        // Labelled so the MCP list can say where it came from; `disabled: true` turns it off as any other.
        mergedMcp[name] = { ...entry, importedFrom: toolLabel(item) };
        mcpChanged = true;
        added.push(name);
      }
      applied.push({ id: item.id, kind: 'mcp', target: mcpPath });
    } else if (item.kind === 'rules') {
      const files = Array.isArray(item.payload.files) ? item.payload.files : [{ filename: item.payload.filename, name: item.payload.name, content: item.payload.content }];
      let target = rulesDir;
      // Where the rules reach the agent: Akron's global AGENTS.md, the project's AGENTS.md, or nowhere
      // new when Akron already reads the source file. A copy is kept in imported-rules/ either way.
      const scope = item.scope || 'global';
      let instructions = '';
      if (scope === 'global') instructions = globalAgentsFile || defaultGlobalAgentsFile();
      else if (scope === 'project' && cwd) instructions = path.join(path.resolve(cwd), 'AGENTS.md');
      const where = scope === 'global' ? "Akron's global AGENTS.md" : "this project's AGENTS.md";
      for (const f of files) {
        const { outPath, backup } = writeRuleFile(rulesDir, f.filename, f.content, item.id, runBackups);
        noteBackup(outPath, backup);
        if (files.length === 1) target = outPath;
        const name = f.name || path.basename(outPath);
        if (scope === 'live') { skipped.push({ name, reason: 'Akron already reads it in every chat' }); continue; }
        if (!instructions) { skipped.push({ name, reason: 'no project folder open' }); continue; }
        const key = `${item.id}:${path.basename(outPath)}`.replace(/[^A-Za-z0-9:._-]+/g, '_');
        const r = upsertInstructionsBlock(instructions, key, `Imported from ${toolLabel(item)}: ${name}`, f.content, { onBackup: (b) => noteBackup(instructions, b), runBackups });
        if (r === 'same') skipped.push({ name, reason: `already in ${where}` });
        else added.push(`${name} → ${where}${r === 'updated' ? ' (updated)' : ''}`);
      }
      if (instructions) target = instructions;
      applied.push({ id: item.id, kind: 'rules', target });
    } else if (item.kind === 'agent') {
      fs.mkdirSync(agentsDir, { recursive: true });
      const safeName = path.basename(String(item.payload.filename || `${item.id}.md`));
      const outPath = path.join(agentsDir, safeName);
      const text = String(item.payload.content || '');
      // An agent of the same name already in Akron is never replaced (hunt 51): it may be the
      // user's own or one they edited after an earlier import.
      const cur = readTextSafe(outPath);
      if (cur === text) skipped.push({ name: safeName, reason: 'already in Akron' });
      else if (cur != null || fs.existsSync(outPath)) skipped.push({ name: safeName, reason: 'already in Akron — kept yours' });
      else { writeFileAtomic(outPath, text); added.push(safeName); }
      applied.push({ id: item.id, kind: 'agent', target: outPath });
    } else if (item.kind === 'preferences') {
      // Applied by Import & Migrate in the renderer to settings.typography, editorPrefs, terminalPrefs and the theme (applyVsCodePrefs),
      // which knows what the user already changed; here only the unused names are reported.
      const prefs = (item.payload && item.payload.prefs) || {};
      for (const name of (item.payload && item.payload.unused) || []) skipped.push({ name, reason: 'not used by Akron' });
      applied.push({ id: item.id, kind: 'preferences', target: 'settings' });
      summary.push({ id: item.id, label: item.label || item.id, kind: item.kind, added, skipped, prefs, pending: Object.keys(prefs).length > 0 });
      continue;
    } else if (item.kind === 'skills') {
      const r = sources.importSkills(item, skillsDir);
      added.push(...r.added);
      skipped.push(...r.skipped);
      applied.push({ id: item.id, kind: 'skills', target: skillsDir });
    } else {
      continue;
    }
    summary.push({ id: item.id, label: item.label || item.id, kind: item.kind, added, skipped, ...(itemBackups.length ? { backups: itemBackups } : {}) });
  }

  if (mcpChanged && !mcpBroken) {
    // Server env can hold keys: the file is the user's alone, as every JSON in ~/.autobot.
    // Temp file + rename: a crash mid-write never leaves a half-written server list.
    writeFileAtomic(mcpPath, JSON.stringify({ ...mcpDoc, mcpServers: mergedMcp }, null, 2), 0o600);
  }

  return {
    ok: true,
    readOnlySourcePreserved: true,
    importedCount: applied.length,
    addedCount: summary.reduce((n, s) => n + s.added.length, 0),
    skippedCount: summary.reduce((n, s) => n + s.skipped.length, 0),
    targetDir,
    applied,
    summary,
    backups,
    ...(mcpSkippedMessage ? { mcpSkipped: true, mcpError: mcpSkippedMessage, warnings: [mcpSkippedMessage] } : {}),
  };
}

/** A scan for the renderer: payloads (MCP env, headers, file text) stay in the main process. */
function publicScan(scan) {
  if (!scan || !Array.isArray(scan.items)) return scan;
  return { ...scan, items: scan.items.map(({ payload, ...rest }) => rest) };
}

/**
 * Import the chosen item ids from a fresh scan in this process, so the renderer never has to
 * hand back (or see) server env values.
 */
function importSelected({ selectedIds = [], cwd = process.cwd(), homeDir = os.homedir(), vsCodeSettingsPath = '', targetDir = akronHome(), globalAgentsFile = '' } = {}) {
  const scan = scanExternalConfigs({ homeDir, cwd, vsCodeSettingsPath, targetDir });
  return importExternalConfigs({ items: scan.items, selectedIds: Array.isArray(selectedIds) ? selectedIds : [], targetDir, cwd, globalAgentsFile });
}

module.exports = {
  scanExternalConfigs,
  importExternalConfigs,
  importSelected,
  publicScan,
  upsertInstructionsBlock,
  parseJsonc,
  pruneBackups,
  BACKUPS_KEPT,
  VSCODE_EDITOR_KEYS,
  defaultVsCodeSettingsPaths,
};
