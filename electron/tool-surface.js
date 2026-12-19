'use strict';
// Which tool definitions go out with every request of Akron's own agent loop.
//
// Before 1.7.38 the main agent on a large-context API-key model got the "full"
// list: 129 definitions, about 62K characters (~15.5K tokens) on EVERY request,
// most of them never used in a coding turn. Claude Code, Orca, Emdash and
// Paradev all keep rarely used abilities out of the prompt until they are
// needed (docs/teardown/*/05-akron-ideas.md). Akron now sends a small core to
// the main agent and names the rest in one short block; ToolSearch loads any
// of them (by keyword or `select:Name`) and the loop activates it for the next
// step, so nothing became unreachable, only cheaper.
//
// AKRON_FULL_TOOLS=1, the `toolSurface: "full"` setting or opts.toolProfile
// brings the old behaviour back.

// The main agent's always-sent tools: the coding core, delegation and discovery.
const CORE_TOOLS = new Set([
  'Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'Bash', 'LS', 'TodoWrite',
  'WebFetch', 'WebSearch', 'CodebaseSearch', 'RunToolScript', 'Task', // item 72: the script tool is the default for multi-file work
  'ToolSearch', 'find_mcp_tools', 'Skill', 'list_skills',
]);

// Profile for one run of the loop. Same order as before 1.7.38; only the last
// fallback changed from 'full' to 'core'.
function pickProfile({ opts = {}, depth = 0, isSmallContext = false, isMediumContext = false, poolMode = false, isLocalOllama = false, env = process.env, settings = null } = {}) {
  if (opts.toolProfile) return opts.toolProfile;
  if (opts.workerTurn === true || opts.workerTurn === 'planner') return 'lean';
  if (isSmallContext) return 'lean';
  if (isMediumContext || poolMode || isLocalOllama) return depth >= 1 ? 'lean' : 'standard';
  if (String(env.AKRON_FULL_TOOLS || '') === '1') return 'full';
  if (settings && String(settings.toolSurface || '').toLowerCase() === 'full') return 'full';
  return 'core';
}

// Keep a definition on a core request: core tools, run-local tools, tools the
// caller allowed by name, and the user's own MCP tools (already compacted or
// deferred by mcp-schema).
// Akron's own computer-use / browser / visualize tools are also named mcp__…;
// only names in `userMcp` (the run's extra tools) count as the user's servers.
// With Swarm switched on, the prompt tells the model to call Swarm: it stays sent.
function keepOnCore(name, { isLocal = () => false, toolAllow = null, userMcp = null, swarmOn = false } = {}) {
  if (!name) return false;
  if (name === 'Swarm') return swarmOn === true;
  return CORE_TOOLS.has(name) || isLocal(name) || !!(userMcp && userMcp.has(name)) || !!(toolAllow && toolAllow.has(name));
}

// One short block in the system prompt so the model knows what it can load.
// Names only (Claude Code does the same for deferred tools): ~1.3K characters
// instead of ~50K of schemas. Stable across the turns of a conversation.
function deferredBlock(allowedNames, advertisedNames, userMcp = null) {
  const sent = new Set(advertisedNames);
  const rest = [...new Set(allowedNames)].filter((n) => n && !sent.has(n) && !(userMcp && userMcp.has(n))).sort();
  if (!rest.length) return '';
  return '<deferred_tools>\nThese tools also exist; their definitions are not loaded yet. Call ToolSearch with a keyword '
    + '(for example "document", "image", "browser", "schedule") or with "select:Name1,Name2" (full names), then call the tool by name.\n'
    + groupNames(rest) + '\n</deferred_tools>';
}

// "mcp__computer__click, mcp__computer__drag" → "mcp__computer__{click, drag}";
// same for browser_*. Saves about a third of the list.
function groupNames(names) {
  const groups = new Map();
  const single = [];
  for (const n of names) {
    const i = n.lastIndexOf('__');
    const prefix = i > 0 ? n.slice(0, i + 2) : (n.startsWith('browser_') ? 'browser_' : '');
    if (!prefix) { single.push(n); continue; }
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(n.slice(prefix.length));
  }
  const out = [...single];
  for (const [prefix, rest] of groups) out.push(rest.length === 1 ? prefix + rest[0] : `${prefix}{${rest.join(', ')}}`);
  return out.sort((a, b) => a.localeCompare(b)).join(', ');
}

// ToolSearch matching: "select:A,B" picks exact names; otherwise every word of
// the query counts (name hits weigh more than description hits) and the whole
// query as one phrase still ranks first. Before 1.7.38 only the whole query
// matched, so "word document" found nothing.
function searchTools(defs, query, limit = 10) {
  const q = String(query || '').trim();
  if (/^select:/i.test(q)) {
    const want = q.slice(7).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    return want.map((w) => defs.find((d) => String(d.name).toLowerCase() === w)).filter(Boolean).slice(0, limit);
  }
  const lower = q.toLowerCase();
  if (!lower) return defs.slice(0, limit);
  const words = lower.split(/[^a-z0-9_]+/).filter((w) => w.length >= 2);
  const scored = [];
  for (const d of defs) {
    const name = String(d.name || '').toLowerCase();
    const desc = String(d.description || '').toLowerCase();
    let score = 0;
    if (name === lower) score += 100;
    if (name.includes(lower)) score += 20;
    if (desc.includes(lower)) score += 10;
    for (const w of words) {
      if (name.includes(w)) score += 3;
      else if (desc.includes(w)) score += 1;
    }
    if (score > 0) scored.push([score, d]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, limit).map((x) => x[1]);
}

module.exports = { CORE_TOOLS, pickProfile, keepOnCore, deferredBlock, groupNames, searchTools };
