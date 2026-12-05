'use strict';
/**
 * Akron tool bridge: Akron's own tools, served to the subscription CLIs
 * (Claude Code, Antigravity, Codex) as an MCP server over streamable HTTP.
 *
 * A CLI only has its own built-in tools, so without this a Claude / Gemini /
 * Codex turn could not use the Akron Browser Bot (`ext_browser`), Computer
 * Use (`mcp__computer__*`) or the in-app browser pane (`browser_*`) — it fell
 * back to curl. The bridge:
 *   - listens on 127.0.0.1 only, on a stable port (so CLIs registered once
 *     keep working), with a persistent random bearer token;
 *   - rejects requests whose Host is not localhost (DNS rebinding) or that
 *     carry a browser Origin;
 *   - offers an allowlist of tools, never shell / file / network tools
 *     (the CLIs have their own);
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
const ALLOW = (name) => name === 'ext_browser'
  || name === 'IdeState' // read-only view of Akron's IDE terminal and debugger
  || name === 'verify_ui' // UI check on a cheap vision model; returns a verdict, not pictures
  || name === 'preview_deploy' // plan item 42: preview URL through the official Netlify / Vercel CLI
  || name === 'CodebaseSearch' || name === 'codebase_search' // Akron's code index (native SQLite): ranked code by meaning, symbols and imports
  || name === 'Skill' || name === 'list_skills' // Akron's skill library, incl. skills from imported Git plugins
  || MEMORY_TOOLS.has(name)
  || MEDIA_TOOLS.has(name)
  || SCHEDULE_TOOLS.has(name)
  || TEAMMATE_TOOLS.has(name)
  || /^browser_[a-z_]+$/.test(name)
  || /^mcp__computer__[a-z_]+$/.test(name)
  || CREATOR_TOOLS.has(name)
  || isRegisteredCustomTool(name)
  || (remoteTurn().isRemoteTool(name) && Boolean(remoteTurn().active()));

// The remote_* tools (remote-turn.js): a CLI's shell and file tools on the SSH host
// or remote server picked in the environment menu, only while one is selected.
function remoteTurn() { return require('./remote-turn'); }

// Bridge tools that change what Akron can do (register / delete a tool or skill)
// or run agent-written code (a registered custom tool). These go through the
// user's approval in Akron — Allow once, Allow for this session, or Always allow
// on this PC — exactly like the same tools on Akron's own model path.
const APPROVAL_TOOLS = new Set(['teammate_worker', 'CreateCustomTool', 'DeleteCustomTool', 'RunCustomTool', 'create_skill', 'ExtractSkill', 'memory_delete',
  // An automation runs prompts later on its own: you see and allow it first.
  'scheduled-tasks__create_scheduled_task', 'scheduled-tasks__update_scheduled_task', 'scheduled-tasks__delete_scheduled_task', 'scheduled-tasks__run_scheduled_task']);
function needsApproval(name) {
  if (remoteTurn().isRemoteTool(name)) return !remoteTurn().isReadOnly(name); // a command or an edit on the remote host
  return APPROVAL_TOOLS.has(name) || (!CREATOR_TOOLS.has(name) && isRegisteredCustomTool(name));
}

// The Akron chat turns currently driving a CLI, newest last. A CLI calls the
// bridge while its Akron turn is running, so the newest bound turn owns the
// approval card. With no Akron turn (a CLI used on its own) a gated tool is refused.
const approvers = [];
function bindApprover(key, approve, cwd) {
  unbindApprover(key);
  if (typeof approve === 'function') approvers.push({ key, approve, cwd: cwd || '' });
  return () => unbindApprover(key);
}
function unbindApprover(key) {
  for (let i = approvers.length - 1; i >= 0; i -= 1) if (approvers[i].key === key) approvers.splice(i, 1);
}
function activeApprover() { return approvers.length ? approvers[approvers.length - 1].approve : null; }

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
async function approveToolUse(args, deps) {
  const tool = String((args && args.tool_name) || '').slice(0, 200);
  const input = args && args.input && typeof args.input === 'object' ? args.input : {};
  const approve = deps.approve || activeApprover();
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
    message: !approve ? `${tool} needs the user's approval in Akron, and no Akron chat is running this CLI. Ask the user to run this from an Akron chat.`
      : said || (fb ? `The user declined ${tool} with guidance: ${fb}` : `The user declined ${tool} in Akron. Do not retry it unless they ask.`),
  };
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

let state = null; // { port, token, url, server }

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

// Which group a bridge tool belongs to. A CLI asks for only the groups its
// request needs (bridgeGroupsFor): the whole list was 66 tools, about 5,400
// tokens of definitions on every step of a website build that used two of them.
function groupsOf(name) {
  if (name === 'verify_ui') return ['ui'];
  if (name === 'preview_deploy') return ['deploy'];
  if (name === 'CodebaseSearch' || name === 'codebase_search') return ['code'];
  if (/^browser_[a-z_]+$/.test(name)) return ['ui', 'browser'];
  if (name === 'ext_browser') return ['browser'];
  if (/^mcp__computer__[a-z_]+$/.test(name)) return ['computer'];
  if (MEDIA_TOOLS.has(name)) return ['media'];
  if (MEMORY_TOOLS.has(name)) return ['memory'];
  if (SCHEDULE_TOOLS.has(name)) return ['schedule'];
  if (TEAMMATE_TOOLS.has(name)) return ['teammate'];
  if (name === 'Skill' || name === 'list_skills') return ['skills'];
  if (name === 'IdeState') return ['ide'];
  if (remoteTurn().isRemoteTool(name)) return ['remote'];
  return ['creator']; // creator tools and registered custom tools
}

/** The tool list a CLI sees: allowlisted definitions in MCP shape (only `groups` when given). */
function bridgeTools(defs, groups = null) {
  const want = Array.isArray(groups) && groups.length ? new Set(groups) : null;
  const all = remoteTurn().active() ? [...(defs || []).filter((d) => !(d && remoteTurn().isRemoteTool(d.name))), ...remoteTurn().TOOL_DEFS] : (defs || []);
  const every = !want || want.has('all');
  const tools = all.filter((d) => d && d.name && ALLOW(d.name) && (every || groupsOf(d.name).some((g) => want.has(g)))).map((d) => ({
    name: d.name,
    description: d.description || d.name,
    inputSchema: d.parameters && typeof d.parameters === 'object' ? d.parameters : { type: 'object', properties: {} },
  }));
  if (want && want.has('approve')) tools.push(APPROVE_DEF);
  return tools;
}

function indicatorFor(name) {
  if (name === 'ext_browser') return 'Using your browser (Akron Browser Bot)';
  if (name.startsWith('mcp__computer__')) return 'Using your computer (Computer Use)';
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
      instructions: 'Akron Code tools: GenerateImage / EditImage / GenerateVideo / EditVideo use the user\'s Akron Media Studio providers (use them, never fake media with ffmpeg or a script); memory_add / memory_list / memory_delete are the user\'s Akron long-term memory (use these, not a CLI memory file, when asked to remember or forget; in a teammate\'s own chat use teammate_remember instead); teammate_item / teammate_ask / teammate_remember / teammate_worker are for a teammate\'s own chat only (its numbered work items, questions to the user with answer buttons, its MEMORY.md, and workers in their own worktrees); scheduled-tasks__create_scheduled_task / list / update / delete / run / list_task_runs are the user\'s Akron Automations (they survive restarts and show on the Automations page): use them for anything scheduled, recurring or "in N minutes", never a CLI\'s own cron, loop or wake-up timer, which dies with the process; list_skills / Skill (this server\'s tools, not a CLI\'s own Skill tool, which does not know Akron\'s skills) load the user\'s Akron skills (including skills from Git repos they imported as plugins, e.g. Skill { name: "social-agents:schedule-posts" }; they are not files to read from ~/.agents or ~/.codex, so call Skill first); IdeState shows the user\'s Akron IDE terminal (tabs, output, commands with exit codes) and debugger (paused location, stack, variables, breakpoints); ext_browser drives the user\'s real Chrome/Brave/Edge through the Akron Browser Bot extension (use it, not a separate akron-web-bot plugin or server, which may be wired to another Akron); mcp__computer__* controls the desktop (Computer Use); browser_* controls Akron\'s in-app browser pane; verify_ui { url, expect } checks that a page looks right at desktop and phone sizes on a cheap vision model and returns a short verdict, so use it instead of a screenshot loop. preview_deploy { provider?, dir?, build? } publishes the web project to a preview URL with the user\'s own Netlify (default) or Vercel CLI and returns the link; never ask for a token. CodebaseSearch { query } ranks the project\'s code by meaning, symbols and imports from the Akron code index. remote_bash / remote_read_file / remote_write_file / remote_edit_file / remote_glob / remote_grep work on the remote host (SSH or remote server) the user picked for this conversation: when you have them, do all shell and file work with them. Computer Use is a see → act → check loop: take a screenshot (or app_screenshot) before acting, do one step, then take another screenshot and read it to confirm the step worked before deciding the next one. If the screen does not show the expected change, retry another way (click the on-screen control, clear and retype) instead of moving on. Report only what you actually saw on screen, never the result you expected.',
    });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: bridgeTools(deps.toolDefinitions, deps.groups) });
  if (method === 'tools/call') {
    const name = String((params && params.name) || '');
    const args = (params && params.arguments && typeof params.arguments === 'object') ? params.arguments : {};
    if (name === APPROVE_TOOL) return reply(await approveToolUse(args, deps));
    if (!ALLOW(name)) return fail(-32602, `tool not available through the Akron bridge: ${name}`);
    // Computer Use needs the user's grant, which only Akron's own chat can ask
    // for. Without an existing grant the bridge refuses instead of acting.
    // Without a grant yet, the running Akron chat shows its "Allow Computer Use?"
    // card (Allow for this session, or Remember on this PC) instead of refusing.
    if (name.startsWith('mcp__computer__') && !(deps.allowComputer && deps.allowComputer(name, args))) {
      const approve = deps.approve || activeApprover();
      let ok = false;
      if (approve) { try { const v = await approve(name, args); ok = typeof v === 'boolean' ? v : Boolean(v && (v.allow ?? v.approved)); } catch (_) { ok = false; } }
      if (!ok) {
        return reply({ content: [{ type: 'text', text: approve
          ? 'The user did not allow Computer Use for this step in Akron. Do not retry unless they ask.'
          : 'Computer Use needs the user\'s permission in Akron, and no Akron chat is running this CLI. Ask the user to run this from an Akron chat.' }], isError: true });
      }
    }
    if (needsApproval(name)) {
      const approve = deps.approve || activeApprover();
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
    }
    const note = indicatorFor(name);
    if (note && deps.notify) { try { deps.notify(note, name); } catch (_) {} }
    try {
      const out = remoteTurn().isRemoteTool(name)
        ? await (deps.runRemote || remoteTurn().run)(name, args)
        // The folder of the Akron turn driving this CLI (newest bound), so a search or a
        // relative path means that chat's project, not the app's start folder.
        : await deps.runTool(name, args, { cwd: args.cwd || (approvers.length && approvers[approvers.length - 1].cwd) || deps.cwd || os.homedir(), forceLocal: true, viaBridge: true });
      const text = out && typeof out === 'object' && 'content' in out ? String(out.content) : String(out == null ? '' : out);
      const content = [{ type: 'text', text: text.slice(0, 200000) }];
      // Screenshots / zooms come back as the image itself, so the CLI model sees
      // the screen without needing a second permission to read the saved file.
      const m = out && typeof out === 'object' && /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(String(out.imageDataUrl || ''));
      if (m) content.push({ type: 'image', mimeType: m[1], data: m[2] });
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

async function start({ home, runTool, toolDefinitions, notify, version, cwd, allowComputer } = {}) {
  if (state) return state;
  const saved = loadSaved(home);
  const token = (saved && saved.token) || crypto.randomBytes(32).toString('hex');
  const ports = saved && saved.port ? [saved.port, ...PORTS.filter((p) => p !== saved.port)] : PORTS;
  const deps = { runTool, toolDefinitions, notify, version, cwd, allowComputer };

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
    req.on('data', (c) => { raw += c; if (raw.length > 4 * 1024 * 1024) req.destroy(); });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(raw); } catch (_) { return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
      // ?groups=ui,browser — the tool groups this CLI turn asked for.
      const q = String(req.url.split('?')[1] || '');
      const gm = /(?:^|&)groups=([a-z,]+)/.exec(q);
      const reqDeps = gm ? { ...deps, groups: gm[1].split(',').filter(Boolean) } : deps;
      if (Array.isArray(msg)) {
        const out = (await Promise.all(msg.map((m) => handleRpc(m, reqDeps)))).filter(Boolean);
        return out.length ? send(200, out) : send(202);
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
      return state;
    }
  }
  return null;
}

/** MCP server entry for a Claude `--mcp-config` file, or null when not running. */
function claudeMcpEntry(groups = null) {
  if (!state) return null;
  const g = Array.isArray(groups) && groups.length ? '?groups=' + [...new Set(groups)].join(',') : '';
  return { type: 'http', url: state.url + g, headers: { Authorization: 'Bearer ' + state.token } };
}

/** Env a CLI needs to authenticate (Codex reads the token from an env var). */
function bridgeEnv() {
  return state ? { AKRON_BRIDGE_TOKEN: state.token } : {};
}

/** Does this prompt need Akron's browser / computer tools? */
const SCHEDULE_RE = /\b(automations?|schedul(e|ed|ing)|scheduled-tasks|cron|recurring|remind(er)? me|reminders?|daily|weekly|hourly|weekdays?|every (day|morning|evening|night|hour|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d+\s*(min|mins|minutes|hours?|days?))|each (day|morning|week)|in \d+\s*(min|mins|minutes|hours?)|at \d{1,2}(:\d{2})?\s*(am|pm))\b/i;
function promptWantsBridge(text) {
  // File paths are not requests: "~/akron-showcase/panel-test" matched \bakron\b
  // and attached all of Akron's tools (about 16K tokens a step) to a two-line job.
  const s = String(text || '').replace(/(?<![\w:/~.])(?:~|\.{1,2})?\/[^\s'"`)]+/g, ' ');
  // Browser / computer / in-app-browser work.
  if (/\b(browser|brave|chrome|edge|tab|tabs|web ?page|website|site|url|https?:\/\/|click|screenshot|screen|desktop|computer|ext_browser|browser ?bot|akron)\b/i.test(s)) return true;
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
  return false;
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
// The primary copy still writes both entries at start so the CLIs keep Akron's tools outside Akron.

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

function entryPointsHere(kind, file, s = state) {
  if (!s) return false;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return false; }
  if (kind === 'agy') {
    try {
      const e = (JSON.parse(text).mcpServers || {}).akron;
      return Boolean(e && e.disabled !== true && e.serverUrl === s.url && e.headers && e.headers.Authorization === 'Bearer ' + s.token);
    } catch (_) { return false; }
  }
  const m = /^\[mcp_servers\.akron\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text);
  return Boolean(m && new RegExp(`^url\\s*=\\s*"${s.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*$`, 'm').test(m[1]) && /^bearer_token_env_var\s*=\s*"AKRON_BRIDGE_TOKEN"\s*$/m.test(m[1]));
}

const registering = new Map(); // kind -> Promise (one `mcp add` at a time per CLI)

/** Point the CLI's "akron" entry at this copy's bridge if it points elsewhere. kind: 'agy' | 'codex'. */
function ensureRegistered(kind, bin, { execFile = require('child_process').execFile, files = cliConfigFiles() } = {}) {
  if (!state || !bin || !files[kind]) return Promise.resolve(false);
  if (entryPointsHere(kind, files[kind])) return Promise.resolve(true);
  if (!primary()) return Promise.resolve(false); // a demo / test copy never rewrites the global entry
  if (registering.has(kind)) return registering.get(kind);
  const run = (args) => new Promise((resolve) => execFile(bin, args, { timeout: 20000, windowsHide: true }, (err) => resolve(!err)));
  const p = (async () => {
    if (kind === 'agy') await run(['mcp', 'add', '--header', 'Authorization: Bearer ' + state.token, 'akron', state.url]);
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
function codexMcpArgs(file = cliConfigFiles().codex, s = state) {
  if (s && s.url) {
    return [
      '-c', `mcp_servers.akron.url=${JSON.stringify(s.url)}`,
      '-c', 'mcp_servers.akron.bearer_token_env_var="AKRON_BRIDGE_TOKEN"',
      '-c', 'mcp_servers.akron.default_tools_approval_mode="approve"',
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
  for (const [kind, bin, label] of [['agy', agyBin, 'antigravity'], ['codex', codexBin, 'codex']]) {
    if (!bin) continue;
    if (entryPointsHere(kind, files[kind])) { done.push(label); continue; }
    const other = entryUrl(kind, files[kind]);
    if (other && other !== state.url && await alive(other)) continue; // another running copy owns it
    if (await ensureRegistered(kind, bin, { execFile, files })) done.push(label);
  }
  return done;
}

/** The bridge tool groups a request needs (empty: none). Same patterns as promptWantsBridge. */
function bridgeGroupsFor(text) {
  // A teammate's instructions and memory travel in the prompt; the groups follow the user's own words.
  const s = String(text || '').replace(/<teammate name="[^"]*">[\s\S]*?<\/teammate>/g, ' ').replace(/(?<![\w:/~.])(?:~|\.{1,2})?\/[^\s'"`)]+/g, ' ');
  const g = new Set();
  if (/\b(browser|brave|chrome|edge|tab|tabs|web ?page|url|https?:\/\/|click|ext_browser|browser ?bot)\b/i.test(s)) g.add('browser');
  if (/\b(website|site|ui|layout|frontend|front-end|landing page|html|css|responsive|verify_ui|screenshot)\b/i.test(s)) g.add('ui');
  if (/\b(deploy|deployment|preview (?:url|link)|publish (?:it|the site|this)|netlify|vercel|preview_deploy)\b/i.test(s)) g.add('deploy');
  if (/\b(screen|desktop|computer)\b/i.test(s)) g.add('computer');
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
  if (/\bakron\b/i.test(s) && !g.size) { g.add('browser'); g.add('ui'); }
  return [...g];
}

function stop() {
  if (state && state.server) { try { state.server.close(); } catch (_) {} }
  state = null;
}

module.exports = { codexMcpArgs, agyBridgeSettingsArgs, isPrimaryCopy, setPrimaryCopy, isPrimary: primary, APPROVE_TOOL, CLI_TOOL_PREFIX, SCHEDULE_TOOLS, TEAMMATE_TOOLS, start, stop, handleRpc, bridgeTools, bridgeGroupsFor, groupsOf, claudeMcpEntry, bridgeEnv, promptWantsBridge, registerPersistent, ensureRegistered, entryPointsHere, entryUrl, bridgeAlive, cliConfigFiles, ALLOW, needsApproval, bindApprover, unbindApprover, _state: () => state };
