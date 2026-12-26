'use strict';
// `akron mcp install <tool...>`: register Akron's MCP server with other coding tools,
// in each tool's own config file. Only the "akron" entry is added or replaced; everything
// else in those files is kept. A file is backed up once (<file>.akron-backup) before
// Akron first changes it. `--dry-run` shows the change; `akron mcp uninstall` removes it.
const fs = require('fs');
const os = require('os');
const path = require('path');

const NAME = 'akron';

function serverSpec({ npx = false } = {}) {
  if (npx) return { command: 'npx', args: ['-y', '@akronlogic/akron', 'mcp', 'serve'] };
  return { command: process.execPath, args: [path.resolve(__dirname, '..', 'bin', 'akron.js'), 'mcp', 'serve'] };
}

const TARGETS = {
  'claude-code': { label: 'Claude Code', file: (h) => path.join(h, '.claude.json'), kind: 'json', entry: (s) => ({ type: 'stdio', command: s.command, args: s.args, env: {} }) },
  codex: { label: 'Codex', file: (h) => path.join(h, '.codex', 'config.toml'), kind: 'toml' },
  antigravity: { label: 'Antigravity', file: (h) => path.join(h, '.gemini', 'antigravity', 'mcp_config.json'), kind: 'json', entry: (s) => ({ command: s.command, args: s.args }) },
  cursor: { label: 'Cursor', file: (h) => path.join(h, '.cursor', 'mcp.json'), kind: 'json', entry: (s) => ({ command: s.command, args: s.args }) },
  windsurf: { label: 'Windsurf', file: (h) => path.join(h, '.codeium', 'windsurf', 'mcp_config.json'), kind: 'json', entry: (s) => ({ command: s.command, args: s.args }) },
};

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.trim()) return {};
  const j = JSON.parse(raw); // a broken file is reported, never overwritten
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error(`${file} is not a JSON object`);
  return j;
}

const tomlStr = (v) => JSON.stringify(String(v)); // TOML basic strings use the same escapes
function tomlBlock(s) {
  return `[mcp_servers.${NAME}]\ncommand = ${tomlStr(s.command)}\nargs = [${s.args.map(tomlStr).join(', ')}]\n`;
}
/** Remove [mcp_servers.akron] (and its sub-tables) from TOML text. */
function tomlWithout(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  let skipping = false;
  for (const line of lines) {
    const head = /^\s*\[\[?([^\[\]]+|.*["'].*)\]\]?\s*(?:#.*)?$/.exec(line); // also [[tables]] and a header with a comment
    if (head) skipping = head[1].trim() === `mcp_servers.${NAME}` || head[1].trim().startsWith(`mcp_servers.${NAME}.`);
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && !fs.existsSync(file + '.akron-backup')) fs.copyFileSync(file, file + '.akron-backup');
  let target = file;
  let mode;
  // These files hold keys: keep their access rights, and write through a link (dotfiles kept elsewhere).
  try { target = fs.realpathSync(file); mode = fs.statSync(target).mode & 0o777; } catch (_) { /* a new file */ }
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, mode === undefined ? {} : { mode });
  if (mode !== undefined) { try { fs.chmodSync(tmp, mode); } catch (_) {} }
  fs.renameSync(tmp, target);
}

/** Plan (and unless dryRun, apply) install or uninstall for the given targets. */
function run(names, { home = os.homedir(), dryRun = false, uninstall = false, npx = false } = {}) {
  const list = !names.length || names.includes('all') ? Object.keys(TARGETS) : names;
  const spec = serverSpec({ npx });
  const results = [];
  for (const n of list) {
    const t = TARGETS[n];
    if (!t) { results.push({ target: n, ok: false, error: `unknown tool (one of: ${Object.keys(TARGETS).join(', ')}, all)` }); continue; }
    const file = t.file(home);
    try {
      let before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      let after;
      if (t.kind === 'json') {
        const j = readJson(file);
        const servers = j.mcpServers && typeof j.mcpServers === 'object' ? { ...j.mcpServers } : {};
        if (uninstall) delete servers[NAME]; else servers[NAME] = t.entry(spec);
        after = JSON.stringify({ ...j, mcpServers: servers }, null, 2) + '\n';
      } else {
        const rest = tomlWithout(before).replace(/\s*$/, '');
        after = uninstall ? (rest ? rest + '\n' : '') : `${rest ? rest + '\n\n' : ''}${tomlBlock(spec)}`;
      }
      const changed = after !== before;
      if (!before && uninstall) { results.push({ target: n, label: t.label, file, ok: true, changed: false, note: 'not installed' }); continue; }
      if (changed && !dryRun) writeAtomic(file, after);
      results.push({ target: n, label: t.label, file, ok: true, changed, dryRun, ...(dryRun ? { preview: after } : {}) });
    } catch (e) {
      results.push({ target: n, label: t.label, file, ok: false, error: e.message });
    }
  }
  return { spec, results };
}

module.exports = { TARGETS, NAME, serverSpec, run, tomlWithout, tomlBlock };
