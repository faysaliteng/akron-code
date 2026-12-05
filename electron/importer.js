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

function readJsonSafe(p) {
  const txt = readTextSafe(p);
  if (!txt) return null;
  try { return JSON.parse(txt); } catch (_) { return null; }
}

/** JSON with comments and trailing commas, as VS Code writes settings.json. */
function parseJsonc(text) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === '\\') { out += text[i + 1] || ''; i++; } else if (c === '"') inStr = false;
    } else if (c === '"') { inStr = true; out += c; }
    else if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; }
    else if (c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 1; }
    else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function readJsoncSafe(p) {
  const txt = readTextSafe(p);
  if (!txt) return null;
  try { return parseJsonc(txt); } catch (_) { return null; }
}

// VS Code keys Akron maps into its typography settings (src/utils/vscodePrefsImport.js applies them
// in the renderer, through the same settings the Settings page writes).
const VSCODE_EDITOR_KEYS = ['editor.fontFamily', 'editor.fontSize', 'editor.fontLigatures', 'editor.tabSize', 'editor.wordWrap', 'editor.lineNumbers', 'editor.minimap.enabled'];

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

function scanExternalConfigs({ homeDir = os.homedir(), cwd = process.cwd(), vsCodeSettingsPath = '', targetDir = akronHome() } = {}) {
  const items = [];

  // 1. Cursor
  const cursorMcpPath = path.join(homeDir, '.cursor', 'mcp.json');
  const cursorMcp = readJsonSafe(cursorMcpPath);
  if (cursorMcp && cursorMcp.mcpServers && typeof cursorMcp.mcpServers === 'object') {
    const names = Object.keys(cursorMcp.mcpServers);
    if (names.length) {
      items.push({
        id: 'cursor:mcp',
        source: 'cursor',
        kind: 'mcp',
        label: `Cursor MCP Servers (${names.length})`,
        path: cursorMcpPath,
        count: names.length,
        names,
        preview: names.join(', '),
        payload: cursorMcp.mcpServers,
      });
    }
  }

  const cursorRulesFile = path.join(cwd, '.cursorrules');
  const cursorRulesText = readTextSafe(cursorRulesFile);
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
        const content = readTextSafe(fp);
        if (content) {
          items.push({
            id: `cursor:mdc:${f}`,
            source: 'cursor',
            kind: 'rules',
            scope: 'project',
            label: `Cursor Rule: ${f}`,
            path: fp,
            bytes: Buffer.byteLength(content, 'utf8'),
            preview: content.trim().slice(0, 120),
            payload: { filename: f, content },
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
      payload: { filename: 'CLAUDE.global.md', content: claudeMdText },
    });
  }

  const claudeJsonPath = path.join(homeDir, '.claude.json');
  const claudeJson = readJsonSafe(claudeJsonPath);
  if (claudeJson && claudeJson.mcpServers && typeof claudeJson.mcpServers === 'object') {
    const names = Object.keys(claudeJson.mcpServers);
    if (names.length) {
      items.push({
        id: 'claude:mcp',
        source: 'claude',
        kind: 'mcp',
        label: `Claude Code MCP Servers (${names.length})`,
        path: claudeJsonPath,
        count: names.length,
        names,
        preview: names.join(', '),
        payload: claudeJson.mcpServers,
      });
    }
  }

  const claudeAgentsDir = path.join(cwd, '.claude', 'agents');
  try {
    if (fs.existsSync(claudeAgentsDir) && fs.statSync(claudeAgentsDir).isDirectory()) {
      const files = fs.readdirSync(claudeAgentsDir).filter((f) => f.endsWith('.md')).sort();
      for (const f of files) {
        const fp = path.join(claudeAgentsDir, f);
        const content = readTextSafe(fp);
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
  const vsPaths = vsCodeSettingsPath ? [vsCodeSettingsPath] : defaultVsCodeSettingsPaths(homeDir);
  for (const vp of vsPaths) {
    const vs = readJsoncSafe(vp);
    if (vs && typeof vs === 'object' && !Array.isArray(vs)) {
      const prefs = {};
      for (const k of VSCODE_EDITOR_KEYS) if (vs[k] !== undefined) prefs[k] = vs[k];
      if (prefs['editor.minimap.enabled'] === undefined && vs['editor.minimap'] && typeof vs['editor.minimap'] === 'object') {
        if (vs['editor.minimap'].enabled !== undefined) prefs['editor.minimap.enabled'] = vs['editor.minimap'].enabled;
      }
      // Other editor and window settings: names only, reported as not used by Akron.
      const unused = Object.keys(vs).filter((k) => /^(editor|workbench)\./.test(k) && !(k in prefs) && k !== 'editor.minimap').sort();
      const found = [...Object.keys(prefs), ...unused];
      if (found.length) {
        items.push({
          id: 'vscode:settings',
          source: 'vscode',
          kind: 'preferences',
          label: `VS Code editor settings (${found.length})`,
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
 * Returns 'added' | 'updated' | 'same'.
 */
function upsertInstructionsBlock(file, key, heading, content) {
  const open = `<!-- akron-import:${key} -->`;
  const close = `<!-- /akron-import:${key} -->`;
  const block = `${open}\n## ${heading}\n\n${String(content || '').trim()}\n${close}`;
  const cur = readTextSafe(file);
  if (cur != null) {
    const a = cur.indexOf(open);
    const b = a >= 0 ? cur.indexOf(close, a) : -1;
    if (a >= 0 && b > a) {
      if (cur.slice(a, b + close.length) === block) return 'same';
      fs.writeFileSync(file, cur.slice(0, a) + block + cur.slice(b + close.length), 'utf8');
      return 'updated';
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const base = cur == null ? '' : cur.replace(/\s*$/, '');
  fs.writeFileSync(file, (base ? `${base}\n\n` : '') + block + '\n', 'utf8');
  return 'added';
}

/** Akron's global AGENTS.md (memory.js), with Akron's default text first when it does not exist yet. */
function defaultGlobalAgentsFile() {
  const memory = require('./memory');
  return memory.ensureDefaultGlobalAgentsMd() || memory.globalAgentsPath();
}

function writeRuleFile(rulesDir, filename, content, fallback) {
  fs.mkdirSync(rulesDir, { recursive: true });
  const safeName = path.basename(String(filename || fallback).replace(/[^a-zA-Z0-9._-]+/g, '_'));
  const outPath = path.join(rulesDir, safeName.endsWith('.md') || safeName.endsWith('.mdc') || safeName === '.cursorrules' ? safeName : `${safeName}.md`);
  const text = String(content || '');
  if (readTextSafe(outPath) === text) return { outPath, written: false };
  fs.writeFileSync(outPath, text, 'utf8');
  return { outPath, written: true };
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
  const mcpDoc = readJsonSafe(mcpPath) || {};
  const mergedMcp = mcpDoc.mcpServers && typeof mcpDoc.mcpServers === 'object' && !Array.isArray(mcpDoc.mcpServers) ? mcpDoc.mcpServers : {};
  let mcpChanged = false;

  for (const item of toApply) {
    if (!item || !item.payload) continue;
    const added = [];
    const skipped = [];
    if (item.kind === 'mcp') {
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
        const { outPath } = writeRuleFile(rulesDir, f.filename, f.content, item.id);
        if (files.length === 1) target = outPath;
        const name = f.name || path.basename(outPath);
        if (scope === 'live') { skipped.push({ name, reason: 'Akron already reads it in every chat' }); continue; }
        if (!instructions) { skipped.push({ name, reason: 'no project folder open' }); continue; }
        const key = `${item.id}:${path.basename(outPath)}`.replace(/[^A-Za-z0-9:._-]+/g, '_');
        const r = upsertInstructionsBlock(instructions, key, `Imported from ${toolLabel(item)}: ${name}`, f.content);
        if (r === 'same') skipped.push({ name, reason: `already in ${where}` });
        else added.push(`${name} → ${where}${r === 'updated' ? ' (updated)' : ''}`);
      }
      if (instructions) target = instructions;
      applied.push({ id: item.id, kind: 'rules', target });
    } else if (item.kind === 'agent') {
      fs.mkdirSync(agentsDir, { recursive: true });
      const safeName = path.basename(String(item.payload.filename || `${item.id}.md`));
      const outPath = path.join(agentsDir, safeName);
      fs.writeFileSync(outPath, String(item.payload.content || ''), 'utf8');
      added.push(safeName);
      applied.push({ id: item.id, kind: 'agent', target: outPath });
    } else if (item.kind === 'preferences') {
      // Applied by Import & Migrate in the renderer to settings.typography (applyVsCodeEditorPrefs),
      // which knows what the user already changed; here only the unused names are reported.
      const prefs = (item.payload && item.payload.prefs) || {};
      for (const name of (item.payload && item.payload.unused) || []) skipped.push({ name, reason: 'not used by Akron' });
      applied.push({ id: item.id, kind: 'preferences', target: 'settings.typography' });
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
    summary.push({ id: item.id, label: item.label || item.id, kind: item.kind, added, skipped });
  }

  if (mcpChanged) {
    // Server env can hold keys: the file is the user's alone, as every JSON in ~/.autobot.
    fs.writeFileSync(mcpPath, JSON.stringify({ ...mcpDoc, mcpServers: mergedMcp }, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(mcpPath, 0o600); } catch (_) {}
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
  VSCODE_EDITOR_KEYS,
  defaultVsCodeSettingsPaths,
};
