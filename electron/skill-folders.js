'use strict';
// Plan item 29 (study 04 §9): skills from the other agents' folders and from installed Claude plugins.
//   project: .agents/skills, .codex/skills, .grok/skills, .cursor/skills
//   user:    ~/.agents/skills, ~/.codex/skills, ~/.grok/skills
//   Claude plugins: ~/.claude/plugins/installed_plugins.json (v2) + `enabledPlugins` in the user's and
//   the project's .claude/settings(.local).json; a plugin installed for a project (scope project/local)
//   counts only in that project; its <installPath>/skills/*/SKILL.md are loaded.
// A vendor's own built-in skills are left out so they are not imported twice (Cursor's rule).

const fs = require('fs');
const os = require('os');
const path = require('path');

const VENDOR_BUILTINS = new Set(['imagegen', 'openai-docs', 'plugin-creator', 'skill-creator', 'skill-installer']);

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

/** [{ dir, source }] in the order they should be read (the first of a name wins). */
function extraSkillDirs(projRoot, { home = os.homedir() } = {}) {
  const out = [];
  if (projRoot) {
    for (const d of ['.agents', '.codex', '.grok', '.cursor']) out.push({ dir: path.join(projRoot, d, 'skills'), source: 'project' });
  }
  for (const d of ['.agents', '.codex', '.grok']) out.push({ dir: path.join(home, d, 'skills'), source: d.slice(1) });
  // The global folders the open skills CLI (`npx skills add … -g`, vercel-labs/skills) installs into
  // for the agents Akron runs, so a skill added for any one of them is an Akron skill too (owner, 5 Dec).
  for (const [rel, source] of [
    [['.config', 'agents', 'skills'], 'agents'],
    [['.config', 'opencode', 'skills'], 'opencode'],
    [['.cursor', 'skills'], 'cursor'],
    [['.gemini', 'skills'], 'gemini'],
    [['.gemini', 'config', 'skills'], 'antigravity'],
    [['.copilot', 'skills'], 'copilot'],
  ]) out.push({ dir: path.join(home, ...rel), source });
  return out;
}

function enabledPluginSet(claudeDir, projRoot) {
  const on = new Map();
  const files = [path.join(claudeDir, 'settings.json')];
  if (projRoot) files.push(path.join(projRoot, '.claude', 'settings.json'), path.join(projRoot, '.claude', 'settings.local.json'));
  for (const f of files) {
    const s = readJSON(f);
    const ep = s && s.enabledPlugins && typeof s.enabledPlugins === 'object' ? s.enabledPlugins : null;
    if (!ep) continue;
    for (const [k, v] of Object.entries(ep)) on.set(k, Boolean(v)); // a later (project) file wins
  }
  return on;
}

/** [{ dir, source: 'claude-plugin', plugin }] for enabled, installed Claude plugins that ship skills. */
function claudePluginSkillDirs({ claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), projRoot = '' } = {}) {
  const reg = readJSON(path.join(claudeDir, 'plugins', 'installed_plugins.json'));
  const plugins = reg && reg.plugins && typeof reg.plugins === 'object' ? reg.plugins : {};
  const enabled = enabledPluginSet(claudeDir, projRoot);
  const root = projRoot ? path.resolve(projRoot) : '';
  const out = [];
  for (const [id, installs] of Object.entries(plugins)) {
    if (enabled.get(id) !== true) continue;
    const list = Array.isArray(installs) ? installs : [installs];
    // A project install for this folder first, then the user install.
    const pick = list.find((e) => e && (e.scope === 'project' || e.scope === 'local') && root && e.projectPath && path.resolve(e.projectPath) === root)
      || list.find((e) => e && (!e.scope || e.scope === 'user'));
    if (!pick || !pick.installPath) continue;
    out.push({ dir: path.join(pick.installPath, 'skills'), source: 'claude-plugin', plugin: id });
  }
  return out;
}

module.exports = { extraSkillDirs, claudePluginSkillDirs, VENDOR_BUILTINS };
