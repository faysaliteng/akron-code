'use strict';
// What a task handed to the Akron Server may do (roadmap Phase 7, part 2). Chosen in the app when the
// task is submitted; the server never approves everything blindly.
//
//   read     read and search files only
//   edit     read + write and edit files
//   build    edit + shell commands (optionally only commands starting with an allowed prefix)
//   full     build + web fetch/search and sub-agents
//   custom   exactly the tool names the user ticked (+ the optional command prefixes)
//
// Two locks, both from the same allowlist: the agent loop only offers the allowed tools (toolAllow),
// and approveTool refuses anything else that still reaches it (a hook, an alias, a shell command
// outside the prefixes). Screen, browser and secret-store tools are never offered on a server.
const READ = ['Read', 'Glob', 'Grep', 'LS', 'Search', 'CodebaseSearch', 'NotebookRead', 'TodoWrite', 'ToolSearch'];
const EDIT = ['Write', 'Edit', 'MultiEdit', 'ApplyPatch', 'NotebookEdit'];
const SHELL = ['Bash', 'KillShell', 'TaskOutput'];
const NET = ['WebFetch', 'WebSearch'];
const AGENTS = ['Task', 'Agent', 'Skill'];

const PROFILES = {
  read: READ,
  edit: [...READ, ...EDIT],
  build: [...READ, ...EDIT, ...SHELL],
  full: [...READ, ...EDIT, ...SHELL, ...NET, ...AGENTS],
};
const KNOWN = new Set([...READ, ...EDIT, ...SHELL, ...NET, ...AGENTS]);
// Never on a headless server, whatever the list says.
const NEVER = /^(mcp__computer__|mcp__chrome__|browser_|computer_|mcp__secrets__|ext_browser$|PowerShell$|ConnectGitHub$)/;

const DEFAULT_PROFILE = 'edit';

/** A clean permission spec from what the app sent: { profile, tools, commands }. */
function normalize(spec) {
  const s = spec && typeof spec === 'object' ? spec : { profile: spec };
  const profile = ['read', 'edit', 'build', 'full', 'custom'].includes(s.profile) ? s.profile : DEFAULT_PROFILE;
  const base = profile === 'custom' ? [] : PROFILES[profile];
  const extra = Array.isArray(s.tools) ? s.tools.map(String).filter((n) => KNOWN.has(n)) : [];
  const tools = [...new Set(profile === 'custom' ? extra : base)];
  const commands = (Array.isArray(s.commands) ? s.commands : [])
    .map((c) => String(c || '').trim())
    .filter((c) => c && c.length <= 80 && !/[;&|`$<>\n\\]/.test(c))
    .slice(0, 30);
  return { profile, tools, commands };
}

// A shell command passes the prefix list only if it is one plain command: no chaining, pipes,
// substitution or redirection that could smuggle a second command past the prefix.
function commandAllowed(command, prefixes) {
  if (!prefixes || !prefixes.length) return true;
  const c = String(command || '').trim();
  if (!c || /[;&|`$<>\n\r]|\\\n/.test(c)) return false;
  return prefixes.some((p) => c === p || c.startsWith(p + ' '));
}

function describe(spec) {
  const n = normalize(spec);
  const label = { read: 'Read only', edit: 'Read and edit files', build: 'Edit files and run commands', full: 'Everything except screen and browser', custom: 'Custom list' }[n.profile];
  return `${label}${n.commands.length ? ` (commands: ${n.commands.join(', ')})` : ''}`;
}

/**
 * The agent-loop options for a spec: { toolAllow: Set, approveTool(name, args), denied: [] }.
 * `denied` collects every refused call so the task log can show it.
 */
function forRun(spec) {
  const n = normalize(spec);
  const allow = new Set(n.tools);
  const denied = [];
  const approveTool = async (name, args) => {
    const tool = String(name || '');
    if (NEVER.test(tool) || !allow.has(tool)) {
      denied.push({ tool, reason: 'not allowed for this task' });
      return { allow: false, feedback: `${tool} is not allowed for this task (${describe(n)}).` };
    }
    if (tool === 'Bash' && !commandAllowed(args && args.command, n.commands)) {
      denied.push({ tool, reason: 'command not on the list' });
      return { allow: false, feedback: `That command is not on this task's command list (${n.commands.join(', ')}). Use one of those, one command at a time.` };
    }
    return true;
  };
  return { spec: n, toolAllow: allow, approveTool, denied };
}

module.exports = { PROFILES, DEFAULT_PROFILE, normalize, commandAllowed, describe, forRun, KNOWN_TOOLS: [...KNOWN] };
