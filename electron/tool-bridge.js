'use strict';
/**
 * Akron tool bridge: Akron's own tools, served to the subscription CLIs
 * (Claude Code, Antigravity, Codex, OpenCode) as an MCP server over streamable HTTP.
 * Cursor's CLI cannot take a per-run MCP server (see cursorBridge).
 *
 * A CLI only has its own built-in tools, so without this a Claude / Gemini /
 * Codex turn could not use the Akron Browser Bot (`ext_browser`), Computer
 * Use (`mcp__computer__*`) or the in-app browser pane (`browser_*`) — it fell
 * back to curl. The bridge:
 *   - listens on 127.0.0.1 only, on a stable port (so CLIs registered once
 *     keep working), with a persistent random bearer token;
 *   - rejects requests whose Host is not localhost (DNS rebinding) or that
 *     carry a browser Origin;
 *   - offers every Akron tool except an explicit deny list (DENY below: the
 *     shell / file / network tools the CLIs have of their own, Akron's own
 *     sub-agents and turn control); test/tool-bridge-coverage.test.js fails
 *     when a new tool is in neither the deny list nor a bridge group;
 *   - tells the chat when a tool is driving the user's browser or computer.
 *
 * State lives in ~/.autobot/tool-bridge.json (0600): { port, token }.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PORTS = [8767, 8768, 8769, 8770, 8771];
// Akron-specific capabilities a CLI subscription model does NOT already have of
// its own: the Browser Bot, the in-app browser, Computer Use, and the "creator"
// tools that let the agent extend itself. The CLI keeps its own shell and file
// tools, so those are never bridged; the creator tools only register a reusable
// tool/skill (no more reach than the CLI's own Bash). A custom tool the agent
// registered is allowed too, so it can be called once the CLI re-reads the list.
const CREATOR_TOOLS = new Set(['CreateCustomTool', 'ListCustomTools', 'DeleteCustomTool', 'RunCustomTool', 'create_skill', 'ExtractSkill']);
function isRegisteredCustomTool(name) {
  try { return require('./customtools').listTools().some((t) => t && t.name === name); } catch (_) { return false; }
}
// Akron's long-term memory (shown in Settings › Memory & Notebooks). A CLI model
// otherwise "remembered" into its own CLI memory folder, which Akron never reads.
const MEMORY_TOOLS = new Set(['memory_add', 'memory_list', 'memory_delete']);
// Akron Media Studio: the user's configured image/video providers. Without these a
// CLI model "made a video" by rendering a placeholder clip with ffmpeg.
const MEDIA_TOOLS = new Set(['GenerateImage', 'EditImage', 'GenerateVideo', 'EditVideo']);
// Akron Automations (the scheduler behind the Automations page). Hand test 3 Dec 00:01: asked to
// "set up an automation", Claude Code used its own session cron, which dies with the process and
// never shows on the Automations page.
// Teammates (item 66): a teammate's items, questions and memory (electron/teammate-tools.js).
const TEAMMATE_TOOLS = new Set(['teammate_item', 'teammate_ask', 'teammate_remember', 'teammate_worker']);
const SCHEDULE_TOOLS = new Set(['scheduled-tasks__create_scheduled_task', 'scheduled-tasks__list_scheduled_tasks', 'scheduled-tasks__update_scheduled_task', 'scheduled-tasks__delete_scheduled_task', 'scheduled-tasks__run_scheduled_task', 'scheduled-tasks__list_task_runs']);

// ---------------------------------------------------------------- what is bridged
// The bridged set is GENERATED: every Akron tool definition (tools.js toolDefinitions, plus a custom
// tool the agent registered) except the ones denied below. Each denied tool carries the reason, and
// test/tool-bridge-coverage.test.js fails when a tool is neither denied nor given a bridge group, so a
// new tool can never be silently missing from (or silently added to) what the CLIs see.
const DENY = {
  // The CLI's own shell, file, web and notebook tools: bridging them would duplicate its tools and
  // step around its own permission mode.
  cliOwn: ['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'ApplyPatch', 'NotebookEdit', 'RunToolScript', 'Glob', 'Grep', 'LS', 'Search', 'WebFetch', 'WebSearch',
    'TodoWrite', 'KillShell', 'Cd', 'REPL', 'JavaScript', 'PowerShell', 'Monitor', 'ConnectGitHub', 'RemoteTrigger'],
  // Akron's sub-agents, team boards and workflow runner belong to Akron's own loop; a CLI has its own
  // sub-agents (Swarm, the frontier team, is bridged when the turn opted in).
  cliAgents: ['Task', 'Agent', 'TaskStop', 'TaskOutput', 'ListAgents', 'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskList', 'TeamCreate', 'TeamDelete', 'SendMessage', 'Workflow', 'StructuredOutput'],
  // Control of Akron's own turn (questions, plan mode, worktrees, deferred tools, mid-turn messages):
  // a CLI has these itself, or asks through approve_tool_use.
  turnControl: ['AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode', 'EnterWorktree', 'ExitWorktree', 'SlashCommand', 'list_slash_commands', 'ToolSearch', 'SendUserMessage', 'Brief', 'SendUserFile'],
  // In-process timers that die with the run: Akron Automations (scheduled-tasks__*) are bridged instead.
  timers: ['CronCreate', 'CronList', 'CronDelete', 'ScheduleWakeup'],
  // Akron's connected MCP servers already go into the CLI's own MCP config (cli-runner writeIsolatedMcpConfigFile).
  mcpPassthrough: ['Mcp', 'ListMcpResources', 'ReadMcpResource'],
  // Aliases of bridged tools (one name each is enough).
  aliases: ['create_image', 'edit_image', 'generate_video', 'edit_video', 'read_document', 'generate_document'],
};
// Whole namespaces denied for the same reasons: workspace shell/files (cliOwn), memory/skills aliases,
// the CDP Chrome tools (ext_browser and browser_* replace them), cowork / cloud-daemon sub-agents
// (cliAgents), and the bot bridge that starts local webhook servers.
const DENY_PATTERNS = [/^mcp__workspace__/, /^mcp__memory__/, /^mcp__skills__/, /^mcp__chrome__/, /^mcp__cowork__/, /^mcp__ccd_/, /^mcp__botbridge__/, /^mcp__bots__/];
const DENY_SET = new Set(Object.values(DENY).flat());
function isDenied(name) {
  const n = String(name || '');
  return DENY_SET.has(n) || DENY_PATTERNS.some((re) => re.test(n));
}

// Bridge groups. A CLI asks only for the groups its request needs (bridgeGroupsFor): the whole list
// was 66 tools, about 5,400 tokens of definitions on every step of a website build that used two.
// CORE_GROUPS are what a CLI that names no groups sees (Codex's and Antigravity's standing entry);
// the rest are opt-in, listed only when a request names them (or with `all`).
const CORE_GROUPS = new Set(['ui', 'browser', 'deploy', 'code', 'computer', 'media', 'memory', 'schedule', 'teammate', 'skills', 'ide', 'creator', 'remote']);
const GROUP_OF = {
  verify_ui: ['ui'], preview_deploy: ['deploy'], ext_browser: ['browser'], IdeState: ['ide'], IdeDebug: ['ide'], IdeProcesses: ['ide'], NotepadRead: ['memory'],
  CodebaseSearch: ['code'], codebase_search: ['code'], ShadowCheck: ['code'],
  Skill: ['skills'], list_skills: ['skills'], delete_skill: ['creator'],
  Swarm: ['swarm'], Artifact: ['artifact'], mcp__visualize__visualize: ['artifact'],
  Jira: ['tracker'], Linear: ['tracker'], ParadevWorkspaces: ['paradev'], ParadevTasks: ['paradev'],
  rea: ['rea'], mcp__secrets__request_secret: ['secrets'], SetGoal: ['goal'],
  NotebookRead: ['notebooks'], list_notebooks: ['notebooks'], ReadDocument: ['docs'], GenerateDocument: ['docs'], PushNotification: ['notify'],
};
const GROUP_PATTERNS = [
  [/^mcp__computer__swoopdive_[a-z]+$/, ['swoopdive']], // the single steps: only for a chat with the SwoopDive button on
  [/^browser_[a-z_]+$/, ['ui', 'browser']],
  [/^mcp__computer__[a-z_]+$/, ['computer']],
  [/^mcp__terminal__[a-z_]+$/, ['ide']], // the user's Akron IDE terminal tabs
  [/^(plugins|mcp-registry)__[a-z_]+$/, ['plugins']],
];
/** The group(s) a tool was explicitly given, or null (the coverage test requires one for every bridged tool). */
function explicitGroupsOf(name) {
  const n = String(name || '');
  if (Object.prototype.hasOwnProperty.call(GROUP_OF, n)) return GROUP_OF[n];
  for (const [re, g] of GROUP_PATTERNS) if (re.test(n)) return g;
  if (MEDIA_TOOLS.has(n)) return ['media'];
  if (MEMORY_TOOLS.has(n)) return ['memory'];
  if (SCHEDULE_TOOLS.has(n)) return ['schedule'];
  if (TEAMMATE_TOOLS.has(n)) return ['teammate'];
  if (CREATOR_TOOLS.has(n)) return ['creator'];
  if (remoteTurn().isRemoteTool(n)) return ['remote'];
  return null;
}

let builtinDefs = null;
function knownTool(name, defs) {
  const list = Array.isArray(defs) && defs.length ? defs : (builtinDefs || (() => { try { builtinDefs = require('./tools').toolDefinitions; } catch (_) { builtinDefs = []; } return builtinDefs; })());
  return list.some((d) => d && d.name === name);
}
/** Swarm runs paid frontier models: bridged only for a turn where the user switched Swarm on. */
function swarmAllowed(sel) { const t = activeTurn(sel); return Boolean(t && t.swarm === true); }

const ALLOW = (name, defs = null) => {
  const n = String(name || '');
  if (!n || isDenied(n)) return false;
  if (remoteTurn().isRemoteTool(n)) return Boolean(remoteTurn().active());
  if (n === 'Swarm' && !swarmAllowed()) return false;
  if (n === 'mcp__computer__swoopdive' && !require('./swoopdive-tool').offered()) return false; // only where SwoopDive can run
  if (require('./swoopdive-tool').isStep(n) && require('./swoopdive-tool').stepsUnavailable({ quiet: true })) return false; // only a question: no card, no question of macOS
  // An explicitly grouped name (incl. aliases such as codebase_search), or any other defined tool.
  return Boolean(explicitGroupsOf(n)) || knownTool(n, defs) || isRegisteredCustomTool(n);
};

// The remote_* tools (remote-turn.js): a CLI's shell and file tools on the SSH host
// or remote server picked in the environment menu, only while one is selected.
function remoteTurn() { return require('./remote-turn'); }

// Bridge tools that change what Akron can do (register / delete a tool or skill)
// or run agent-written code (a registered custom tool). These go through the
// user's approval in Akron — Allow once, Allow for this session, or Always allow
// on this PC — exactly like the same tools on Akron's own model path.
const APPROVAL_TOOLS = new Set(['teammate_worker', 'CreateCustomTool', 'DeleteCustomTool', 'RunCustomTool', 'create_skill', 'ExtractSkill', 'memory_delete', 'delete_skill',
  // An automation runs prompts later on its own: you see and allow it first.
  'scheduled-tasks__create_scheduled_task', 'scheduled-tasks__update_scheduled_task', 'scheduled-tasks__delete_scheduled_task', 'scheduled-tasks__run_scheduled_task',
  // A frontier team (paid models), a command in the user's IDE terminal, a plugin installed, a secret read.
  'Swarm', 'mcp__terminal__run_in_terminal', 'mcp__terminal__open_terminal_tab', 'mcp__terminal__stop_terminal_tab',
  'plugins__install', 'plugins__uninstall', 'mcp__secrets__request_secret',
  'PowerShell', 'Monitor', 'CronCreate', 'CronDelete', 'RemoteTrigger']); // shell commands / scheduled work (re-hunt 41)
// Tools whose reads are free but whose writes act on an outside service (or run a tool): asked per call.
function writesOutside(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  const action = String(a.action || '').toLowerCase();
  if (name === 'Jira') return action === 'create';
  if (name === 'ParadevWorkspaces' || name === 'ParadevTasks') return /^(create|delete|update)$/.test(action);
  if (name === 'rea') return (action || (a.tool ? 'call' : (a.command ? 'cli' : ''))) === 'call' || action === 'cli';
  return false;
}
// A call the bridge gate already approved: tools.gateToolCall must not show Akron's card a second time.
function markApproved(args) { try { require('./tools').markPreApproved(args); } catch (_) {} }
function needsApproval(name, args = null) {
  if (remoteTurn().isRemoteTool(name)) return !remoteTurn().isReadOnly(name); // a command or an edit on the remote host
  if (name === 'IdeDebug') { try { return !require('./permissions').isReadOnlyCall(name, args); } catch (_) { return true; } } // stepping, evaluate and breakpoints change the debugged program
  return APPROVAL_TOOLS.has(name) || writesOutside(name, args) || (!CREATOR_TOOLS.has(name) && isRegisteredCustomTool(name));
}

// The Akron chat turns currently driving a CLI, newest last. A CLI calls the
// bridge while its Akron turn is running, so the newest bound turn owns the
// approval card. With no Akron turn (a CLI used on its own) a gated tool is refused.
// `turn` (optional) is what tools that need the chat get from it: { shell, emit, signal, swarm,
// runAgent, provider, permissionMode } (bridge-turn.js builds the tool context from it).
const approvers = [];
function bindApprover(key, approve, cwd, turn = null) {
  unbindApprover(key);
  if (typeof approve === 'function') approvers.push({ key, approve, cwd: cwd || '', turn: turn && typeof turn === 'object' ? turn : null, convId: turn && turn.convId ? String(turn.convId) : '' });
  return () => unbindApprover(key);
}
function unbindApprover(key) {
  for (let i = approvers.length - 1; i >= 0; i -= 1) if (approvers[i].key === key) approvers.splice(i, 1);
}
// Re-hunt 42: the bridge used to hand every CLI call to the NEWEST bound turn, so chat A's CLI in
// Ask first was approved by chat B's Bypass (and ran in B's folder). A CLI started by an Akron chat now
// names it (`?conv=` in its bridge address). Without that, one bound turn is unambiguous; with several,
// the strictest permission mode decides, so an unknown caller never gets a looser mode than any chat.
const MODE_RANK = { plan: 0, default: 1, manual: 1, ask: 1, acceptEdits: 2, auto: 3, bypass: 4, bypassPermissions: 4 };
function bindingFor(sel) {
  if (!approvers.length) return null;
  const conv = sel && sel.conv ? String(sel.conv) : '';
  if (conv) {
    for (let i = approvers.length - 1; i >= 0; i -= 1) if (approvers[i].convId === conv) return approvers[i];
    // The chat that started this CLI has ended: never hand its late call to another chat (re-hunt 43).
    return null;
  }
  if (approvers.length === 1) return approvers[0];
  let best = null;
  for (let i = approvers.length - 1; i >= 0; i -= 1) {
    const b = approvers[i];
    const r = MODE_RANK[(b.turn && b.turn.permissionMode) || 'default'];
    const rank = r === undefined ? 1 : r;
    if (!best || rank < best.rank) best = { b, rank };
  }
  return best ? best.b : null;
}
/** Two or more chats are running and the CLI did not say which one it belongs to (Antigravity's one global entry). */
function ambiguousCaller(sel) {
  if (sel && sel.conv) return false;
  return new Set(approvers.map((b) => b.convId || b.key)).size > 1;
}
const AMBIGUOUS_NOTE = (name) => `${name} needs the user's approval, and more than one Akron chat is running a CLI right now, so Akron cannot tell which chat to ask. Ask the user to run this when only one chat is busy.`;
function activeTurn(sel) { const b = bindingFor(sel); return b ? b.turn : null; }
function activeApprover(sel) { const b = bindingFor(sel); return b ? b.approve : null; }

// Claude Code asks through this tool (`--permission-prompt-tool mcp__akron__approve_tool_use`) before
// one of its own tools runs in Ask first / Edits only: Akron decides with its permission rules and,
// when it must ask, its own Allow card (bridge-approval.js, names prefixed `cli:`). Listed only for
// the `approve` group, so no other CLI sees it.
const APPROVE_TOOL = 'approve_tool_use';
const CLI_TOOL_PREFIX = 'cli:';
const APPROVE_DEF = {
  name: APPROVE_TOOL,
  description: 'Akron asks the user whether Claude Code may use one of its tools. Called by Claude Code itself, not by the model.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
};
// Claude Code's newer versions bring no task list of their own (2.1.358 has none for any model), so the plan the chat shows
// under a reply had no source there. This is that list and nothing else: the call itself carries it to the chat
// (src/utils/planSteps.js), nothing runs and nothing is stored. Attached with the group `plan`, to a person's own turns.
const PLAN_TOOL = 'TodoWrite';
const PLAN_DEF = {
  name: PLAN_TOOL,
  description: 'The plan the user sees under your message. Use it for every job that changes files or takes three or more steps: send all steps together with your very first tool call, even if that one only reads, with the step you begin in_progress and the rest pending. When a step is done, send the whole list again in the same message as the next real tool call, never alone, so that it costs no extra step. One exception: when the work is finished and checked, send it a last time before your closing message, with every step that is done as completed; a list left with open steps tells the user that the job is not finished. Not for a question or a job of one or two steps.',
  inputSchema: { type: 'object', properties: { todos: { type: 'array', description: 'All steps, in order', items: { type: 'object', properties: { content: { type: 'string', description: 'The step in a few words, imperative ("Run the tests"), no number in front' }, activeForm: { type: 'string', description: 'The same while it runs ("Running the tests")' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, required: ['content', 'status'] } } }, required: ['todos'] },
  annotations: { readOnlyHint: true },
  _meta: { 'anthropic/alwaysLoad': true },
};
async function approveToolUse(args, deps) {
  const tool = String((args && args.tool_name) || '').slice(0, 200);
  const input = args && args.input && typeof args.input === 'object' ? args.input : {};
  const unsure = !deps.approve && ambiguousCaller(deps);
  const approve = deps.approve || (unsure ? null : activeApprover(deps));
  let verdict = false;
  // The call's id lets the Agents tab mark the card whose command waits for the person (item 81 F29).
  const toolUseId = typeof (args && args.tool_use_id) === 'string' ? args.tool_use_id.slice(0, 200) : '';
  if (approve && tool) { try { verdict = await approve(CLI_TOOL_PREFIX + tool, input, { toolUseId }); } catch (_) { verdict = false; } }
  const ok = typeof verdict === 'boolean' ? verdict : Boolean(verdict && (verdict.allow ?? verdict.approved));
  const fb = verdict && typeof verdict === 'object' && verdict.feedback ? String(verdict.feedback).trim() : '';
  // Item 95: an approver may change the input (AskUserQuestion's answers) or say why it refused.
  const updated = verdict && typeof verdict === 'object' && verdict.updatedInput && typeof verdict.updatedInput === 'object' ? verdict.updatedInput : null;
  const said = verdict && typeof verdict === 'object' && verdict.message ? String(verdict.message) : '';
  const body = ok ? { behavior: 'allow', updatedInput: updated || input } : {
    behavior: 'deny',
    message: unsure ? AMBIGUOUS_NOTE(tool) : !approve ? `${tool} needs the user's approval in Akron, and no Akron chat is running this CLI. Ask the user to run this from an Akron chat.`
      : said || (fb ? `The user declined ${tool} with guidance: ${fb}` : `The user declined ${tool} in Akron. Do not retry it unless they ask.`),
  };
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

let state = null; // { port, token, url, server }
// The bridge comes up some seconds after the window. A message sent before that ran without Akron's tools: no plan under the
// reply, no SwoopDive, and Claude Code could ask nobody for a yes (seen on 25 Dec 2026). So a turn waits for it, as long as
// it is on its way: `expect()` when the app starts it, `settled()` when it is up or cannot come, `whenUp()` in the turn.
let coming = null; // { promise, done }
function expect() { if (state || coming) return; let done; const promise = new Promise((r) => { done = r; }); coming = { promise, done }; }
function settled() { const c = coming; coming = null; if (c) c.done(); }
async function whenUp(ms = 10000, signal = null) {
  if (state || !coming) return Boolean(state);
  let t; let off = () => {};
  await Promise.race([coming.promise, new Promise((r) => { t = setTimeout(r, ms); if (signal) { if (signal.aborted) r(); else { signal.addEventListener('abort', r, { once: true }); off = () => signal.removeEventListener('abort', r); } } })]);
  clearTimeout(t); off();
  return Boolean(state);
}

function stateFile(home) { return path.join(home || process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'tool-bridge.json'); }

function loadSaved(home) {
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(home), 'utf8'));
    if (j && typeof j.token === 'string' && j.token.length >= 32) return j;
  } catch (_) {}
  return null;
}

function save(home, s) {
  const f = stateFile(home);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ port: s.port, token: s.token }), { mode: 0o600 });
}

// Which group(s) a bridge tool belongs to (see GROUP_OF above). A registered custom tool is a creator tool.
function groupsOf(name) {
  return explicitGroupsOf(name) || (isRegisteredCustomTool(name) ? ['creator'] : ['other']);
}

// Tools that work only inside the Akron app: verify_ui loads the page in a hidden Electron window,
// browser_* drive the in-app browser pane. A definition can also say so itself (`needsAppWindow`).
// The headless `akron` CLI runs the bridge with no window, where these only ever failed (5 Dec 2026).
function needsAppWindow(name, def = null) {
  if (def && def.needsAppWindow === true) return true;
  return name === 'verify_ui' || /^browser_[a-z_]+$/.test(String(name || ''));
}
function appWindowRefusal(name) {
  return `${name} needs the Akron app window (it loads pages in an Electron window), and this is the headless akron CLI. Check the page another way (a test, curl, or the CLI's own tools), or run this from the Akron app.`;
}

/** The tool list a CLI sees: bridged definitions in MCP shape (only `groups` when given, else the core groups; none that need the app window when `headless`). */
function bridgeTools(defs, groups = null, { headless = false } = {}) {
  const want = Array.isArray(groups) && groups.length ? new Set(groups) : null;
  const all = remoteTurn().active() ? [...(defs || []).filter((d) => !(d && remoteTurn().isRemoteTool(d.name))), ...remoteTurn().TOOL_DEFS] : (defs || []);
  const every = Boolean(want && want.has('all'));
  // No groups (or the `core` pseudo-group): the core set; opt-in groups only when named.
  const inScope = (g) => (want ? want.has(g) || (want.has('core') && CORE_GROUPS.has(g)) : CORE_GROUPS.has(g));
  const tools = all.filter((d) => d && d.name && ALLOW(d.name, all) && !(headless && needsAppWindow(d.name, d)) && ((every && groupsOf(d.name)[0] !== 'swoopdive') || groupsOf(d.name).some(inScope) || (d.name === 'mcp__computer__swoopdive' && [...want].some((g) => g !== 'approve' && g !== 'swoopdive')))).map((d) => ({
    name: d.name,
    description: d.description || d.name,
    inputSchema: d.parameters && typeof d.parameters === 'object' ? d.parameters : { type: 'object', properties: {} },
  }));
  if (want && want.has('approve')) tools.push(APPROVE_DEF);
  if (want && want.has('plan')) tools.push(PLAN_DEF);
  return tools;
}

function indicatorFor(name) {
  if (name === 'ext_browser') return 'Using your browser (Akron Browser Bot)';
  if (name === 'mcp__computer__swoopdive') return 'SwoopDive is using your computer';
  if (require('./swoopdive-tool').isStep(name)) return ''; // its own sign is on the screen, and there are many of them
  if (name.startsWith('mcp__computer__')) return 'Using your computer';
  if (name.startsWith('browser_')) return 'Using the in-app browser';
  if (name === 'CreateCustomTool' || name === 'create_skill' || name === 'ExtractSkill') return 'Creating a reusable tool/skill';
  if (name === 'RunCustomTool') return 'Running a custom tool';
  return '';
}

/**
 * Handle one JSON-RPC message. Pure apart from `deps.runTool` / `deps.notify`,
 * so it is testable without a socket. Returns undefined for notifications.
 */
async function handleRpc(msg, deps) {
  const { method, id, params } = msg || {};
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (typeof method !== 'string') return fail(-32600, 'invalid request');
  if (method.startsWith('notifications/')) return undefined;
  if (method === 'initialize') {
    return reply({
      protocolVersion: (params && params.protocolVersion) || '2025-03-26',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'akron', version: deps.version || '1.7.0' },
      instructions: 'Akron Code tools: GenerateImage / EditImage / GenerateVideo / EditVideo use the user\'s Akron Media Studio providers (use them, never fake media with ffmpeg or a script); memory_add / memory_list / memory_delete are the user\'s Akron long-term memory (use these, not a CLI memory file, when asked to remember or forget; in a teammate\'s own chat use teammate_remember instead); teammate_item / teammate_ask / teammate_remember / teammate_worker are for a teammate\'s own chat only (its numbered work items, questions to the user with answer buttons, its MEMORY.md, and workers in their own worktrees); scheduled-tasks__create_scheduled_task / list / update / delete / run / list_task_runs are the user\'s Akron Automations (they survive restarts and show on the Automations page): use them for anything scheduled, recurring or "in N minutes", never a CLI\'s own cron, loop or wake-up timer, which dies with the process; list_skills / Skill (this server\'s tools, not a CLI\'s own Skill tool, which does not know Akron\'s skills) load the user\'s Akron skills (including skills from Git repos they imported as plugins, e.g. Skill { name: "social-agents:schedule-posts" }; they are not files to read from ~/.agents or ~/.codex, so call Skill first); IdeState shows the user\'s Akron IDE terminal (tabs, output, commands with exit codes) and debugger (paused location, stack, variables, breakpoints); ext_browser drives the user\'s real Chrome/Brave/Edge through the Akron Browser Bot extension (use it, not a separate akron-web-bot plugin or server, which may be wired to another Akron); mcp__computer__* controls the desktop (Computer Use); browser_* controls Akron\'s in-app browser pane; verify_ui { url, expect } checks that a page looks right at desktop and phone sizes on a cheap vision model and returns a short verdict, so use it instead of a screenshot loop. preview_deploy { provider?, dir?, build? } publishes the web project to a preview URL with the user\'s own Netlify (default) or Vercel CLI and returns the link; never ask for a token. CodebaseSearch { query } ranks the project\'s code by meaning, symbols and imports from the Akron code index. remote_bash / remote_read_file / remote_write_file / remote_edit_file / remote_glob / remote_grep work on the remote host (SSH or remote server) the user picked for this conversation: when you have them, do all shell and file work with them. Computer Use is a see → act → check loop: take a screenshot (or app_screenshot) before acting, do one step, then take another screenshot and read it to confirm the step worked before deciding the next one. If the screen does not show the expected change, retry another way (click the on-screen control, clear and retype) instead of moving on. Report only what you actually saw on screen, never the result you expected. Every click, type, key, ax_click and drag result ends with a runtime "Check:" line; when it says NO visible change, look at the screen before the next step.'
        + (deps.headless ? ' This is the headless akron CLI: there is no app window, so verify_ui and browser_* are not available here.' : ''),
    });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: bridgeTools(deps.toolDefinitions, deps.groups, { headless: Boolean(deps.headless) }) });
  if (method === 'tools/call') {
    const name = String((params && params.name) || '');
    const args = (params && params.arguments && typeof params.arguments === 'object') ? params.arguments : {};
    if (name === APPROVE_TOOL) return reply(await approveToolUse(args, deps));
    if (name === PLAN_TOOL && (deps.groups || []).includes('plan')) return reply({ content: [{ type: 'text', text: Array.isArray(args.todos) ? 'The user sees the plan.' : 'todos must be the list of all steps.' }], ...(Array.isArray(args.todos) ? {} : { isError: true }) });
    if (require('./swoopdive-tool').isRetired(name)) return reply({ content: [{ type: 'text', text: require('./swoopdive-tool').RETIRED_NOTE }], isError: true });
    if (!ALLOW(name, deps.toolDefinitions)) return fail(-32602, `tool not available through the Akron bridge: ${name}`);
    if (deps.headless && needsAppWindow(name, (deps.toolDefinitions || []).find((d) => d && d.name === name))) {
      return reply({ content: [{ type: 'text', text: appWindowRefusal(name) }], isError: true });
    }
    // Computer Use needs the user's grant, which only Akron's own chat can ask
    // for. Without an existing grant the bridge refuses instead of acting.
    // Without a grant yet, the running Akron chat shows its "Allow Computer Use?"
    // card (Allow for this session, or Remember on this PC) instead of refusing.
    // SwoopDive's single steps belong to a chat with its button on, and need no card there: that button is the permission.
    const stepOf = require('./swoopdive-tool').isStep(name) ? (bindingFor(deps) || {}).convId : null;
    if (stepOf !== null && !require('./swoopdive-chat').allows(stepOf)) return reply({ content: [{ type: 'text', text: 'SwoopDive is not switched on for this chat (the button at the message box in Akron).' }], isError: true });
    if (stepOf) markApproved(args);
    if (!deps.approve && ambiguousCaller(deps) && (name.startsWith('mcp__computer__') || needsApproval(name, args))) {
      return reply({ content: [{ type: 'text', text: AMBIGUOUS_NOTE(name) }], isError: true });
    }
    if (!stepOf && name.startsWith('mcp__computer__') && !(deps.allowComputer && deps.allowComputer(name, args))) {
      const approve = deps.approve || activeApprover(deps);
      let ok = false;
      if (approve) { try { const v = await approve(name, args); ok = typeof v === 'boolean' ? v : Boolean(v && (v.allow ?? v.approved)); } catch (_) { ok = false; } }
      if (ok) markApproved(args); // the tool context's approveTool must not ask a second time
      if (!ok) {
        return reply({ content: [{ type: 'text', text: approve
          ? 'The user did not allow Computer Use for this step in Akron. Do not retry unless they ask.'
          : 'Computer Use needs the user\'s permission in Akron, and no Akron chat is running this CLI. Ask the user to run this from an Akron chat.' }], isError: true });
      }
    }
    if (needsApproval(name, args)) {
      const approve = deps.approve || activeApprover(deps);
      if (!approve) {
        return reply({ content: [{ type: 'text', text: `${name} needs the user's approval in Akron, and no Akron chat is running this CLI. Ask the user to run this from an Akron chat.` }], isError: true });
      }
      let verdict = false;
      try { verdict = await approve(name, args); } catch (_) { verdict = false; }
      const ok = typeof verdict === 'boolean' ? verdict : Boolean(verdict && (verdict.allow ?? verdict.approved));
      if (!ok) {
        const fb = verdict && typeof verdict === 'object' && verdict.feedback ? String(verdict.feedback).trim() : '';
        return reply({ content: [{ type: 'text', text: fb ? `The user declined ${name} with guidance: ${fb}` : `The user declined ${name} in Akron. Do not retry it unless they ask.` }], isError: true });
      }
      markApproved(args);
    }
    const note = indicatorFor(name);
    if (note && deps.notify) { try { deps.notify(note, name); } catch (_) {} }
    // The user's own hooks on the computer's steps count for a command-line model as they do in Akron's own loop.
    if (stepOf) {
      const v = await stepHook('PreToolUse', { tool_name: name, tool_input: args }, deps);
      if (v && (v.blocked || v.needsAsk)) return reply({ content: [{ type: 'text', text: v.reason || 'Blocked by a PreToolUse hook.' }], isError: true });
      if (v && v.updatedInput && typeof v.updatedInput === 'object') Object.assign(args, v.updatedInput);
    }
    try {
      const out = remoteTurn().isRemoteTool(name)
        ? await (deps.runRemote || remoteTurn().run)(name, args)
        // The folder of the Akron turn driving this CLI (newest bound), so a search or a
        // relative path means that chat's project, not the app's start folder.
        : await (() => {
          const bound = bindingFor(deps);
          const cwd = args.cwd || (bound && bound.cwd) || deps.cwd || os.homedir();
          // Tools that need the chat (an artifact, the IDE terminal, Swarm, a goal) get it from the bound turn,
          // and every call gets the main loop's deny / Plan-mode gate and, in the asking modes, its approver (hunt 53).
          const approve = deps.approve || (bound ? bound.approve : null) || null;
          return deps.runTool(name, args, { ...require('./bridge-turn').toolContext(bound ? bound.turn : null, cwd, { approve }), cwd, forceLocal: true, viaBridge: true });
        })();
      const text = out && typeof out === 'object' && 'content' in out ? String(out.content) : String(out == null ? '' : out);
      const content = [{ type: 'text', text: text.slice(0, 200000) }];
      // Screenshots / zooms come back as the image itself, so the CLI model sees
      // the screen without needing a second permission to read the saved file.
      const m = out && typeof out === 'object' && /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(String(out.imageDataUrl || ''));
      if (m) content.push({ type: 'image', mimeType: m[1], data: m[2] });
      if (stepOf) {
        const failed = Boolean(out && out.isError);
        const v = await stepHook(failed ? 'PostToolUseFailure' : 'PostToolUse', { tool_name: name, tool_input: args, tool_response: text.slice(0, 20000), ...(failed ? { error: text.slice(0, 2000) } : {}) }, deps);
        if (v && v.additionalContext) content.push({ type: 'text', text: `<hook_context>\n${String(v.additionalContext).slice(0, 10000)}\n</hook_context>` });
      }
      return reply({ content, isError: Boolean(out && out.isError) });
    } catch (e) {
      return reply({ content: [{ type: 'text', text: 'Error: ' + String(e && e.message || e) }], isError: true });
    }
  }
  return fail(-32601, 'method not found: ' + method);
}

function isLocalHost(h) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(h || ''));
}

/** A hook of the user's on one of the computer's steps. One that cannot be run blocks the step, as in Akron's own loop. */
async function stepHook(event, input, deps) {
  try {
    const hooks = require('./hooks'); const cwd = (bindingFor(deps) || {}).cwd || deps.cwd || os.homedir();
    const config = hooks.loadHookConfig(cwd) || {}; if (!(config[event] || []).length) return null;
    return await hooks.runEvent(event, input, { cwd, config });
  } catch (_) { return event === 'PreToolUse' ? { blocked: true, reason: 'A PreToolUse hook could not be checked, so the step was not done.' } : null; }
}

async function start({ home, runTool, toolDefinitions, notify, version, cwd, allowComputer, headless = false } = {}) {
  if (state) return state;
  const saved = loadSaved(home);
  const token = (saved && saved.token) || crypto.randomBytes(32).toString('hex');
  const ports = saved && saved.port ? [saved.port, ...PORTS.filter((p) => p !== saved.port)] : PORTS;
  const deps = { runTool, toolDefinitions, notify, version, cwd, allowComputer, headless: Boolean(headless) };

  const server = http.createServer((req, res) => {
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (!isLocalHost(req.headers.host) || req.headers.origin) return send(403, { error: 'forbidden' });
    const auth = String(req.headers.authorization || '');
    if (auth !== 'Bearer ' + token) return send(401, { error: 'unauthorized' });
    if (req.method !== 'POST' || !/^\/mcp\/?$/.test(req.url.split('?')[0])) return send(405, { error: 'POST /mcp only' });
    let raw = '';
    req.setEncoding('utf8'); // decode across chunks: a character split between two chunks became U+FFFD in written files (hunt, 12 Dec)
    req.on('data', (c) => { raw += c; if (raw.length > 4 * 1024 * 1024) req.destroy(); });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(raw); } catch (_) { return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
      // ?groups=ui,browser — the tool groups this CLI turn asked for.
      const q = String(req.url.split('?')[1] || '');
      const gm = /(?:^|&)groups=([a-z,]+)/.exec(q);
      const cm = convFromQuery(q); // the Akron chat that started this CLI (conv64=, or the old raw conv=)
      let reqDeps = gm ? { ...deps, groups: gm[1].split(',').filter(Boolean) } : deps;
      if (cm) reqDeps = { ...reqDeps, conv: cm };
      if (Array.isArray(msg)) {
        const out = (await Promise.all(msg.map((m) => handleRpc(m, reqDeps)))).filter(Boolean);
        return out.length ? send(200, out) : send(202);
      }
      // A SwoopDive job may take minutes, and a client gives up on an answer that has not begun: begin it, then keep the line warm.
      if (msg && msg.method === 'tools/call' && msg.params && msg.params.name === 'mcp__computer__swoopdive' && /text\/event-stream/.test(String(req.headers.accept || ''))) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write(': working\n\n');
        const beat = setInterval(() => { try { res.write(': working\n\n'); } catch (_) {} }, 15000);
        try { res.end(`event: message\ndata: ${JSON.stringify(await handleRpc(msg, reqDeps))}\n\n`); } finally { clearInterval(beat); }
        return undefined;
      }
      const out = await handleRpc(msg, reqDeps);
      return out ? send(200, out) : send(202);
    });
  });

  for (const port of ports) {
    // eslint-disable-next-line no-await-in-loop
    const ok = await new Promise((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (ok) {
      state = { port, token, url: `http://127.0.0.1:${port}/mcp`, server };
      try { save(home, state); } catch (_) {}
      settled();
      return state;
    }
  }
  return null;
}

/** MCP server entry for a Claude `--mcp-config` file, or null when not running. */
// Hunt 44: real chat ids hold ':' and '.' and run to 200 chars (session-db validConvId, e.g. "cli:abc"),
// and the old [A-Za-z0-9_-]{1,80} check left those chats' CLIs unnamed, so two busy chats mixed approvals.
// The id now travels base64url-encoded as `conv64=`; the bridge still reads the old raw `conv=` form.
function validBridgeConvId(id) {
  if (id == null) return false;
  const s = String(id);
  return s.length > 0 && s.length <= 200 && !s.startsWith('.') && !/[/\\\0]/.test(s) && !/[\x00-\x1f\x7f]/.test(s);
}
function encodeConv(convId) { return Buffer.from(String(convId), 'utf8').toString('base64url'); }
/** The chat a bridge request names in its query string, or ''. */
function convFromQuery(q) {
  const s = String(q || '');
  const m64 = /(?:^|&)conv64=([A-Za-z0-9_-]{1,300})(?:&|$)/.exec(s);
  if (m64) {
    let id = '';
    try { id = Buffer.from(m64[1], 'base64url').toString('utf8'); } catch (_) { id = ''; }
    if (validBridgeConvId(id) && encodeConv(id) === m64[1]) return id;
    return '';
  }
  const raw = /(?:^|&)conv=([A-Za-z0-9_-]{1,80})(?:&|$)/.exec(s); // already-registered entries (before hunt 44)
  return raw ? raw[1] : '';
}
function withConv(url, convId) {
  if (convId == null || convId === '' || !validBridgeConvId(convId)) return url;
  return url + (url.includes('?') ? '&' : '?') + 'conv64=' + encodeConv(convId);
}
function claudeMcpEntry(groups = null, convId = '') {
  if (!state) return null;
  const g = Array.isArray(groups) && groups.length ? '?groups=' + [...new Set(groups)].join(',') : '';
  return { type: 'http', url: withConv(state.url + g, convId), headers: { Authorization: 'Bearer ' + state.token } };
}

/** Env a CLI needs to authenticate (Codex reads the token from an env var). */
function bridgeEnv() {
  return state ? { AKRON_BRIDGE_TOKEN: state.token } : {};
}

/** Does this prompt need Akron's browser / computer tools? */
const SCHEDULE_RE = /\b(automations?|schedul(e|ed|ing)|scheduled-tasks|cron|recurring|remind(er)? me|reminders?|daily|weekly|hourly|weekdays?|every (day|morning|evening|night|hour|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d+\s*(min|mins|minutes|hours?|days?))|each (day|morning|week)|in \d+\s*(min|mins|minutes|hours?)|at \d{1,2}(:\d{2})?\s*(am|pm))\b/i;
function promptWantsBridge(text, convId = '') {
  // File paths are not requests: "~/akron-showcase/panel-test" matched \bakron\b
  // and attached all of Akron's tools (about 16K tokens a step) to a two-line job.
  const s = String(text || '').replace(/(?<![\w:/~.])(?:~|\.{1,2})?\/[^\s'"`)]+/g, ' ');
  // Browser / computer / in-app-browser work.
  if (/\b(browser|brave|chrome|edge|tab|tabs|web ?page|website|site|url|https?:\/\/|click|screenshot|screen|desktop|computer|ext_browser|browser ?bot|akron)\b/i.test(s)) return true;
  if (require('./swoopdive-tool').wantsComputer(s, convId)) return true;
  // Akron's code index (codebase_search), when the request asks for it.
  if (/\b(codebase_?search|semantic (code )?search|search the (code ?base|code|project|repo)|code index|ranked by relevance)\b/i.test(s)) return true;
  // UI work: verify_ui (a cheap vision check) is reached through the bridge.
  if (/\b(ui|layout|frontend|front-end|landing page|html|css|responsive|verify_ui)\b/i.test(s)) return true;
  // A preview deploy (plan item 42) is reached through the bridge.
  if (/\b(deploy|deployment|preview (?:url|link)|netlify|vercel|preview_deploy)\b/i.test(s)) return true;
  // Self-extension: the creator tools (CreateCustomTool / create_skill / ExtractSkill)
  // are only reachable through the bridge, so attach it when the agent is asked to
  // build a tool or skill for itself, or to run one it already registered.
  if (/\b(createcustomtool|deletecustomtool|listcustomtools|runcustomtool|extractskill|create_skill)\b/i.test(s)) return true;
  if (/\b(custom|reusable|runtime)\s+tool\b/i.test(s)) return true;
  // Akron Media Studio (image / video generation and editing).
  if (/\b(video|videos|image|images|picture|photo|illustration|clip|animation|generateimage|generatevideo)\b/i.test(s) && /\b(generate|create|make|render|draw|edit|animate|produce)\b/i.test(s)) return true;
  // Akron Automations: anything scheduled, recurring or later.
  if (SCHEDULE_RE.test(s)) return true;
  // A teammate's chat: its items, questions and memory tools.
  if (/<teammate name="|\[Teammate: /.test(String(text || ''))) return true;
  // Akron's long-term memory.
  if (/\b(memory|memories|remember|forget|memory_add|memory_list|memory_delete)\b/i.test(s)) return true;
  // Akron's skills / imported plugins.
  if (/\b(skill|skills|plugin|plugins|list_skills)\b/i.test(s)) return true;
  // Akron's IDE terminal and debugger (IdeState), and the per-turn IDE context.
  if (/<editor_context|\b(terminal|debugger|debug|breakpoint|stack ?trace|exit code|failed command|idestate)\b/i.test(s)) return true;
  if (/\b(create|make|build|register|author|add|write)\b[^.?!]*\b(tool|skill)\b/i.test(s)) return true;
  // The opt-in groups (artifacts, trackers, documents, REA, Swarm…).
  return OPT_IN_GROUP_RES.some(([, re]) => re.test(s));
}

// The Antigravity and Codex CLIs keep ONE "akron" entry in their global settings, but each running
// Akron copy has its own bridge (port and token). Re-pointing that shared entry before each turn made
// two copies on one Mac (the owner's app and a demo / test copy) take it from each other, so a turn
// reached the other copy's bridge: wrong tools, wrong token (hand tests 4-5 Dec). The root fix:
//   - Codex gets this copy's bridge per turn with `-c mcp_servers.akron.*` overrides (codexMcpArgs);
//     the global entry is not needed for an Akron turn at all.
//   - Antigravity (agy) has no per-run MCP server option (its `--settings` takes settings.json keys,
//     MCP servers live in ~/.gemini/config/mcp_config.json, and GEMINI_HOME would also move its
//     sign-in), so its global entry stays, but only the PRIMARY copy (default data folders) ever writes
//     it. A non-primary copy never touches either global file, and its agy turns block the akron tools
//     unless the entry already names its own bridge (agyBridgeSettingsArgs), so they never act in
//     another copy.
// The primary copy still writes the Antigravity entry at start; the Codex entry is removed (unregisterCodex).

/**
 * Is this Akron the owner's normal copy? Not when it runs with its own data folder (AUTOBOT_HOME or
 * --user-data-dir other than the default) or with AKRON_BRIDGE_PORT set (a demo / test copy).
 */
function isPrimaryCopy({ env = process.env, userData = '', defaultUserData = '', homeDir = '' } = {}) {
  if (String(env.AKRON_BRIDGE_PORT || '').trim()) return false;
  const home = homeDir || env.HOME || env.USERPROFILE || os.homedir();
  if (env.AUTOBOT_HOME && path.resolve(env.AUTOBOT_HOME) !== path.resolve(home, '.autobot')) return false;
  if (userData && defaultUserData && path.resolve(userData) !== path.resolve(defaultUserData)) return false;
  return true;
}
let primaryCopy = null; // null: decided from the environment on first use
function setPrimaryCopy(v) { primaryCopy = v == null ? null : Boolean(v); return primaryCopy; }
function primary() { return primaryCopy == null ? isPrimaryCopy() : primaryCopy; }

function cliConfigFiles(env = process.env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  return {
    agy: path.join(home, '.gemini', 'config', 'mcp_config.json'),
    codex: path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'),
  };
}

/**
 * JSON.parse that also accepts // and /* *\/ comments and trailing commas (a hand-edited config), leaving
 * anything inside a string untouched. Throws like JSON.parse when the text still is not JSON.
 */
function parseJsonLoose(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  try { return JSON.parse(src); } catch (_) { /* fall through to the tolerant pass */ }
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new SyntaxError('Unterminated comment');
      i = end + 2;
    } else { out += c; i++; }
  }
  // Trailing commas: a "," followed only by whitespace and a closing bracket (outside strings).
  let res = '';
  for (let k = 0; k < out.length; k++) {
    const ch = out[k];
    if (ch === '"') {
      let j = k + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1;
      res += out.slice(k, j + 1);
      k = j;
    } else if (ch === ',') {
      let j = k + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === '}' || out[j] === ']') continue;
      res += ch;
    } else res += ch;
  }
  return JSON.parse(res);
}

function entryPointsHere(kind, file, s = state) {
  if (!s) return false;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return false; }
  if (kind === 'agy') {
    try {
      const e = (parseJsonLoose(text).mcpServers || {}).akron;
      return Boolean(e && e.disabled !== true && e.serverUrl === s.url && e.headers && e.headers.Authorization === 'Bearer ' + s.token);
    } catch (_) { return false; }
  }
  const m = /^\[mcp_servers\.akron\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text);
  return Boolean(m && new RegExp(`^url\\s*=\\s*"${s.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*$`, 'm').test(m[1]) && /^bearer_token_env_var\s*=\s*"AKRON_BRIDGE_TOKEN"\s*$/m.test(m[1]));
}

const registering = new Map(); // kind -> Promise (one `mcp add` at a time per CLI)

/**
 * Hunt 42 fix: write the Antigravity "akron" entry into ~/.gemini/config/mcp_config.json ourselves. `agy mcp add
 * --header 'Authorization: Bearer <token>'` put the bridge token on a command line any local user could read with
 * `ps` while the CLI ran, and agy has no other channel for it: no stdin, and no env-var reference in an HTTP
 * server's headers (only stdio servers take `env`). The file is written owner-only (0600, dir 0700) through a
 * temp file and a rename, keeping every other server. A file that does not parse is left alone (false).
 */
function writeAgyEntry(file, s = state) {
  if (!s || !s.url || !s.token || !file) return false;
  let cfg = {};
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (text.trim()) cfg = parseJsonLoose(text);
  } catch (e) { if (!e || e.code !== 'ENOENT') return false; }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return false;
  const servers = cfg.mcpServers && typeof cfg.mcpServers === 'object' && !Array.isArray(cfg.mcpServers) ? cfg.mcpServers : {};
  const next = { ...cfg, mcpServers: { ...servers, akron: { serverUrl: s.url, headers: { Authorization: 'Bearer ' + s.token } } } };
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (_) { /* Windows: modes are not POSIX; the user profile is private */ }
    return true;
  } catch (_) {
    try { fs.unlinkSync(tmp); } catch (__) { /* never written */ }
    return false;
  }
}

/** Point the CLI's "akron" entry at this copy's bridge if it points elsewhere. kind: 'agy' | 'codex'. */
function ensureRegistered(kind, bin, { execFile = require('./runtimes').execFileOffThread, files = cliConfigFiles() } = {}) {
  if (!state || !bin || !files[kind]) return Promise.resolve(false);
  if (entryPointsHere(kind, files[kind])) return Promise.resolve(true);
  if (!primary()) return Promise.resolve(false); // a demo / test copy never rewrites the global entry
  if (registering.has(kind)) return registering.get(kind);
  const run = (args) => new Promise((resolve) => execFile(bin, args, { timeout: 20000, windowsHide: true }, (err) => resolve(!err)));
  const p = (async () => {
    if (kind === 'agy') writeAgyEntry(files.agy); // never `agy mcp add --header …`: the token would show in `ps`
    else {
      await run(['mcp', 'remove', 'akron']);
      await run(['mcp', 'add', 'akron', '--url', state.url, '--bearer-token-env-var', 'AKRON_BRIDGE_TOKEN']);
    }
    return entryPointsHere(kind, files[kind]);
  })().finally(() => registering.delete(kind));
  registering.set(kind, p);
  return p;
}

/**
 * Codex args that point this turn's "akron" MCP server at THIS copy's bridge without touching
 * ~/.codex/config.toml. The token never goes on the command line: Codex reads it from the
 * AKRON_BRIDGE_TOKEN env var (bridgeEnv), as the global entry does.
 *
 * Item 92 F13 (5 Dec 2026): Codex 0.17x asks before every MCP tool, and Akron runs it with approvals off
 * ("never"), so each Akron tool came back "MCP tool call requires approval, but approval policy is never".
 * Akron's bridge decides itself which of its tools need the user's yes (bridge-approval.js), as on the
 * Claude path (CLAUDE_CLI_ALLOW_AKRON_BRIDGE). Older Codex ignores the key.
 * With no bridge running here, the approval override is added only when config.toml has the entry (an
 * override for a server with no url makes Codex refuse to start), and a non-primary copy switches that
 * entry off for the turn, since it names another copy's bridge.
 */
function codexMcpArgs(file = cliConfigFiles().codex, s = state, groups = null, convId = '') {
  if (s && s.url) {
    // No groups: the core set. A request that names an opt-in group (a PDF, Jira, an artifact…) gets the core set plus it.
    const extra = Array.isArray(groups) ? [...new Set(groups.filter((g) => /^[a-z]+$/.test(g)))] : [];
    const url = withConv(extra.length ? `${s.url}?groups=${['core', ...extra].join(',')}` : s.url, convId);
    return [
      '-c', `mcp_servers.akron.url=${JSON.stringify(url)}`,
      '-c', 'mcp_servers.akron.bearer_token_env_var="AKRON_BRIDGE_TOKEN"',
      '-c', 'mcp_servers.akron.default_tools_approval_mode="approve"',
      '-c', 'mcp_servers.akron.tool_timeout_sec=600', // Codex gives a tool one minute; a SwoopDive job or a video takes longer
    ];
  }
  if (!entryUrl('codex', file)) return [];
  if (!primary()) return ['-c', 'mcp_servers.akron.enabled=false'];
  return ['-c', 'mcp_servers.akron.default_tools_approval_mode="approve"'];
}

/**
 * Antigravity `--settings` for a turn. Item 92 F1 (5 Dec): in Ask first / Plan / Edits only, `agy -p`
 * "soft-denies" every MCP tool it would ask about, so the IDE's IdeState call never ran and the turn
 * ended with no answer. A session-only allow rule hands every akron tool to the bridge, where Akron's
 * own gate decides. A non-primary copy blocks them instead unless the global entry names its own
 * bridge: they would act in the owner's copy (see the note above cliConfigFiles).
 */
function agyBridgeSettingsArgs(file = cliConfigFiles().agy) {
  const ok = primary() || entryPointsHere('agy', file);
  return ['--settings', JSON.stringify({ permissions: ok ? { allow: ['mcp(akron/*)'] } : { deny: ['mcp(akron/*)'] } })];
}

/**
 * OpenCode: a per-run MCP server through OPENCODE_CONFIG_CONTENT, which OpenCode merges over the user's
 * own config (checked on OpenCode 2.5: `opencode debug config` lists it as its own document). The token
 * stays out of the config text: the header reads it from AKRON_BRIDGE_TOKEN ({env:…} substitution), which
 * bridgeEnv already sets. The permission rule hands every akron tool to the bridge, where Akron's own gate
 * decides (a headless `opencode run` cannot ask). A config the user set in the same variable is kept.
 * Returns the env vars to add ({} when the bridge is not running or the request needs none).
 */
function opencodeBridgeEnv(text, env = process.env, s = state, convId = '') {
  if (!s || !s.url || !promptWantsBridge(text, convId)) return {};
  const groups = bridgeGroupsFor(text, convId);
  const url = withConv(groups.length ? `${s.url}?groups=${[...new Set(groups)].join(',')}` : s.url, convId);
  let base = {};
  try { const j = JSON.parse(String((env && env.OPENCODE_CONFIG_CONTENT) || '')); if (j && typeof j === 'object' && !Array.isArray(j)) base = j; } catch (_) {}
  const mcp = base.mcp && typeof base.mcp === 'object' ? base.mcp : {};
  const servers = mcp.servers && typeof mcp.servers === 'object' ? mcp.servers : {};
  const cfg = {
    ...base,
    mcp: { ...mcp, servers: { ...servers, akron: { type: 'remote', url, headers: { Authorization: 'Bearer {env:AKRON_BRIDGE_TOKEN}' }, oauth: false } } },
    permissions: [...(Array.isArray(base.permissions) ? base.permissions : []), { action: 'akron_*', resource: '*', effect: 'allow' }],
  };
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify(cfg), ...bridgeEnv() };
}

/**
 * Cursor (`cursor-agent`) gets NO bridge, on purpose. Its CLI reads MCP servers only from mcp.json files
 * (the project's .cursor/mcp.json and the global ~/.cursor/mcp.json) and has no per-run config flag or
 * variable; `--approve-mcps` only approves the servers those files list. Writing the user's project file
 * would change their repository, and the global file is the shared-entry problem described above for
 * Antigravity (two Akron copies taking it from each other), without even agy's per-run allow/deny. A
 * Cursor turn keeps its own tools; Akron's tools reach it only when the user adds the entry themselves.
 */
const cursorBridge = Object.freeze({ supported: false, reason: 'cursor-agent reads MCP servers only from mcp.json files; it has no per-run MCP config' });

/** The bridge address the CLI's "akron" entry names now ('' when there is none). */
function entryUrl(kind, file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return ''; }
  if (kind === 'agy') { try { const e = (JSON.parse(text).mcpServers || {}).akron; return (e && e.disabled !== true && String(e.serverUrl || '')) || ''; } catch (_) { return ''; } }
  const m = /^\[mcp_servers\.akron\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text);
  const u = m && /^url\s*=\s*"([^"]+)"/m.exec(m[1]);
  return u ? u[1] : '';
}

/** Is something listening at that local bridge address? (another running Akron copy) */
function bridgeAlive(url, timeoutMs = 600) {
  const m = /^http:\/\/127\.0\.0\.1:(\d+)\//.exec(String(url || ''));
  if (!m) return Promise.resolve(false);
  return new Promise((resolve) => {
    const sock = require('net').connect({ host: '127.0.0.1', port: Number(m[1]) });
    const done = (v) => { try { sock.destroy(); } catch (_) {} resolve(v); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/**
 * At start, primary copy only: take the entry when it is missing or names a bridge nobody runs (an
 * older build's copy may still hold it). The primary copy's Antigravity turns point it back first
 * (ensureRegistered in cli-runner); Codex turns carry their own address (codexMcpArgs).
 */
async function registerPersistent({ execFile, agyBin, codexBin, files = cliConfigFiles(), alive = bridgeAlive } = {}) {
  if (!state || !primary()) return [];
  const done = [];
  // Codex: every Akron turn names this bridge itself (codexMcpArgs), so the global entry only made
  // Codex outside Akron try a server it has no token for, and fail when Akron is closed (owner's
  // Windows 11 report, 9 Dec 2026). Remove the entry an older Akron wrote; never write it again.
  if (codexBin) await unregisterCodex(codexBin, { execFile, files });
  for (const [kind, bin, label] of [['agy', agyBin, 'antigravity']]) {
    if (!bin) continue;
    if (entryPointsHere(kind, files[kind])) { done.push(label); continue; }
    const other = entryUrl(kind, files[kind]);
    if (other && other !== state.url && await alive(other)) continue; // another running copy owns it
    if (await ensureRegistered(kind, bin, { execFile, files })) done.push(label);
  }
  return done;
}

/** Remove the global Codex "akron" entry when it names a local Akron bridge (never someone else's server). */
async function unregisterCodex(bin, { execFile = require('./runtimes').execFileOffThread, files = cliConfigFiles() } = {}) {
  const url = entryUrl('codex', files.codex);
  if (!url || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url)) return false;
  await new Promise((resolve) => execFile(bin, ['mcp', 'remove', 'akron'], { timeout: 20000, windowsHide: true }, () => resolve()));
  return !entryUrl('codex', files.codex);
}

/** The bridge tool groups a request needs (empty: none). Same patterns as promptWantsBridge. */
function bridgeGroupsFor(text, convId = '') {
  // A teammate's instructions and memory travel in the prompt; the groups follow the user's own words.
  const s = String(text || '').replace(/<teammate name="[^"]*">[\s\S]*?<\/teammate>/g, ' ').replace(/(?<![\w:/~.])(?:~|\.{1,2})?\/[^\s'"`)]+/g, ' ');
  const g = new Set();
  if (/\b(browser|brave|chrome|edge|tab|tabs|web ?page|url|https?:\/\/|click|ext_browser|browser ?bot)\b/i.test(s)) g.add('browser');
  if (/\b(website|site|ui|layout|frontend|front-end|landing page|html|css|responsive|verify_ui|screenshot)\b/i.test(s)) g.add('ui');
  if (/\b(deploy|deployment|preview (?:url|link)|publish (?:it|the site|this)|netlify|vercel|preview_deploy)\b/i.test(s)) g.add('deploy');
  if (/\b(screen|desktop|computer)\b/i.test(s) || require('./swoopdive-tool').wantsComputer(s, convId)) g.add('computer');
  if (/\b(codebase_?search|semantic (code )?search|search the (code ?base|code|project|repo)|code index|ranked by relevance)\b/i.test(s)) g.add('code');
  if (/\b(video|videos|image|images|picture|photo|illustration|clip|animation|generateimage|generatevideo)\b/i.test(s) && /\b(generate|create|make|render|draw|edit|animate|produce)\b/i.test(s)) g.add('media');
  const teammateChat = /<teammate name="|\[Teammate: /.test(String(text || ''));
  // In a teammate's own chat "remember …" belongs in its MEMORY.md (teammate_remember); Akron's shared
  // memory only when asked for by name (hand-test fault F19, 4 Dec: Cass saved a lesson with memory_add).
  if (teammateChat ? /\b(memory_add|memory_list|memory_delete|akron(?:'s)? (?:long-term |shared )?memory|long-term memory)\b/i.test(s)
    : /\b(memory|memories|remember|forget|memory_add|memory_list|memory_delete)\b/i.test(s)) g.add('memory');
  if (SCHEDULE_RE.test(s)) g.add('schedule');
  if (teammateChat) g.add('teammate');
  if (/\b(skill|skills|plugin|plugins|list_skills)\b/i.test(s)) g.add('skills');
  // Item 92 F7b (5 Dec): naming the Browser Bot means its skill (akron-browser-bot) should load, which needs Skill.
  if (/\b(browser ?bot|akron browser)\b/i.test(s)) g.add('skills');
  if (/<editor_context|\b(terminal|debugger|debug|breakpoint|stack ?trace|exit code|failed command|idestate)\b/i.test(s)) g.add('ide');
  if (/\b(createcustomtool|deletecustomtool|listcustomtools|runcustomtool|extractskill|create_skill)\b/i.test(s) || /\b(custom|reusable|runtime)\s+tool\b/i.test(s) || /\b(create|make|build|register|author|add|write)\b[^.?!]*\b(tool|skill)\b/i.test(s)) { g.add('creator'); g.add('skills'); }
  for (const [group, re] of OPT_IN_GROUP_RES) if (re.test(s)) g.add(group);
  if (/\bakron\b/i.test(s) && !g.size) { g.add('browser'); g.add('ui'); }
  return [...g];
}

// The opt-in groups (not in CORE_GROUPS): attached only when the request names what they do.
const OPT_IN_GROUP_RES = [
  ['swarm', /\b(swarm|best[- ]of[- ]n|frontier team|team of agents)\b/i],
  ['artifact', /\b(artifacts?|charts?|visuali[sz](?:e|ation)|mermaid|diagram|slide ?deck|slides)\b/i],
  ['tracker', /\bjira\b|\blinear (?:issues?|tickets?|board|project|team)\b|\b(?:on|in|from) linear\b/i],
  ['paradev', /\b(paradev|superset (?:tasks?|workspaces?|sandbox(?:es)?)|cloud sandbox(?:es)?)\b/i],
  ['plugins', /\b(plugins?|connectors?|mcp registry|mcp servers?)\b/i],
  ['rea', /\b(reverse[- ]engineer\w*|decompil\w*|disassembl\w*|apk|ipa file|firmware|frida|ghidra|rea)\b/i],
  ['secrets', /\b(request_secret|secrets? store|from (?:the |my )?secrets)\b/i],
  ['goal', /\b(setgoal|set (?:the|a|my) goal)\b/i],
  ['notebooks', /\b(notebooks?|jupyter|ipynb|notebookread|list_notebooks)\b/i],
  ['docs', /\b(pdfs?|docx|xlsx|pptx|word document|excel|spreadsheets?|powerpoint|epub|readdocument|generatedocument)\b/i],
  ['notify', /\b(notify me|notification|pushnotification|let me know when)\b/i],
];
/** Only the opt-in groups a request names (for a CLI whose standing entry already has the core set). */
function optInGroupsFor(text) { return bridgeGroupsFor(text).filter((g) => !CORE_GROUPS.has(g)); }

function stop() {
  if (state && state.server) { try { state.server.close(); } catch (_) {} }
  state = null;
}

module.exports = { expect, settled, whenUp, optInGroupsFor, opencodeBridgeEnv, cursorBridge, DENY, DENY_PATTERNS, isDenied, explicitGroupsOf, CORE_GROUPS, activeTurn, codexMcpArgs, agyBridgeSettingsArgs, isPrimaryCopy, setPrimaryCopy, isPrimary: primary, APPROVE_TOOL, CLI_TOOL_PREFIX, SCHEDULE_TOOLS, TEAMMATE_TOOLS, start, stop, handleRpc, bridgeTools, needsAppWindow, bridgeGroupsFor, groupsOf, claudeMcpEntry, bridgeEnv, promptWantsBridge, registerPersistent, unregisterCodex, ensureRegistered, writeAgyEntry, parseJsonLoose, entryPointsHere, entryUrl, bridgeAlive, cliConfigFiles, ALLOW, needsApproval, bindApprover, unbindApprover, bindingFor, withConv, convFromQuery, validBridgeConvId, _state: () => state };
