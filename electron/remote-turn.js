'use strict';
/**
 * A turn in a remote environment: an SSH host or an Akron remote server picked
 * in the environment menu (environments.js).
 *
 * Akron's own model path already sends bash / read / write / edit / glob / grep
 * to the active environment (tools.js → environments.runActiveTool). A CLI model
 * is different: Claude Code, Codex, Antigravity and the rest bring their own
 * shell and file tools, and those act on THIS computer. Found on 2 Dec 2026: with
 * an SSH host selected, a Claude Code turn wrote its project on the Mac.
 *
 * So in a remote environment:
 *   - Claude Code runs with none of its built-in tools and gets the remote_*
 *     tools below through Akron's tool bridge, which run on the remote host;
 *   - a CLI that cannot be limited that way is left out of the turn;
 *   - the prompt names the remote host and folder instead of a local one.
 */

const TOOL_MAP = {
  remote_bash: 'bash',
  remote_read_file: 'read_file',
  remote_write_file: 'write_file',
  remote_edit_file: 'edit_file',
  remote_glob: 'glob',
  remote_grep: 'grep',
};
const READ_ONLY = new Set(['remote_read_file', 'remote_glob', 'remote_grep']);
const EDITS = new Set(['remote_write_file', 'remote_edit_file']);

const str = (description) => ({ type: 'string', description });
const TOOL_DEFS = [
  {
    name: 'remote_bash',
    description: 'Run a shell command on the remote host, in the project folder (bash). Returns stdout and stderr, and the exit code when it is not 0. Use it to install, build, run tests and inspect the machine.',
    parameters: { type: 'object', properties: { command: str('The command to run'), timeout: { type: 'number', description: 'Milliseconds before it is stopped (default 120000)' } }, required: ['command'] },
  },
  {
    name: 'remote_read_file',
    description: 'Read a file on the remote host. A relative path is inside the project folder. Returns numbered lines.',
    parameters: { type: 'object', properties: { path: str('File path on the remote host') }, required: ['path'] },
  },
  {
    name: 'remote_write_file',
    description: 'Create or replace a file on the remote host (parent folders are created). A relative path is inside the project folder.',
    parameters: { type: 'object', properties: { path: str('File path on the remote host'), content: str('The whole new file content') }, required: ['path', 'content'] },
  },
  {
    name: 'remote_edit_file',
    description: 'Replace exact text in a file on the remote host. old_string must occur in the file; set replace_all to change every occurrence.',
    parameters: { type: 'object', properties: { path: str('File path on the remote host'), old_string: str('Exact text to find'), new_string: str('Replacement text'), replace_all: { type: 'boolean' } }, required: ['path', 'old_string', 'new_string'] },
  },
  {
    name: 'remote_glob',
    description: 'List files on the remote host matching a pattern such as "**/*.js" (node_modules and .git skipped).',
    parameters: { type: 'object', properties: { pattern: str('Glob pattern'), path: str('Folder to search (default: the project folder)') } },
  },
  {
    name: 'remote_grep',
    description: 'Search file contents on the remote host, in the project folder. Returns path:line:text.',
    parameters: { type: 'object', properties: { pattern: str('Text or regular expression') }, required: ['pattern'] },
  },
];

function envs() { return require('./environments'); }

/** The active remote environment, or null on this computer. */
function active() {
  try {
    const e = envs();
    if (!e.isRemoteActive()) return null;
    const a = e.getActive() || {};
    return { kind: a.kind, id: a.id || null, label: String(a.label || (a.kind === 'ssh' ? 'SSH host' : 'Remote server')), cwd: String(a.cwd || '').trim() || '~' };
  } catch (_) {
    return null;
  }
}

function isRemoteTool(name) { return Object.prototype.hasOwnProperty.call(TOOL_MAP, String(name || '')); }
function isReadOnly(name) { return READ_ONLY.has(String(name || '')); }
function isEdit(name) { return EDITS.has(String(name || '')); }

/** Run one remote_* tool on the active environment. */
async function run(name, args = {}) {
  const exec = TOOL_MAP[String(name || '')];
  if (!exec) throw new Error('not a remote tool: ' + name);
  if (!active()) return 'Error: no remote environment is selected any more (the user switched back to This Computer).';
  const a = { ...(args && typeof args === 'object' ? args : {}) };
  delete a.cwd; // always the environment's own folder
  const out = await envs().runActiveTool(exec, a);
  return String(out == null ? '' : out);
}

// Claude Code is the CLI whose built-in tools can all be switched off (`--tools ""`)
// while MCP tools stay. The others (Codex, Antigravity, Grok, Kimi, Copilot,
// Cursor…) would run their own shell on this computer.
function providerWorksRemote(provider) {
  try {
    const cli = require('./cli-runner');
    if (!cli.isCliProvider(provider)) return true;
    return cli.providerKind(provider) === 'claude';
  } catch (_) {
    return true;
  }
}

/** Replaces the local <project_workspace> block of the system prompt. */
function promptBlock(ctx) {
  if (!ctx) return '';
  const where = ctx.kind === 'ssh' ? `the SSH host ${ctx.label}` : `the remote server ${ctx.label}`;
  return `<project_workspace>\nThis conversation runs on ${where}, not on this computer. The project folder is ${ctx.cwd} on that host. Every file you read or write and every command you run must be on that host, in that folder (relative paths are inside it). If you have remote_bash / remote_read_file / remote_write_file / remote_edit_file / remote_glob / remote_grep, use them for all shell and file work: you have no shell or file tools on this computer. Otherwise your bash, read_file, write_file, edit_file, glob and grep tools already run on that host.\n</project_workspace>`;
}

module.exports = { TOOL_DEFS, TOOL_MAP, active, isRemoteTool, isReadOnly, isEdit, run, providerWorksRemote, promptBlock };
