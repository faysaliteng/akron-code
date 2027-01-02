'use strict';
// Phase 10: organisation app policies, enforced in the main process.
//
// An organisation admin sets them on akroncode.dev (/app/org/policies, website/app/lib/orgpolicy.js).
// They arrive inside the Ed25519-signed licence (claim `pol`, electron/license.js signedClaims), so
// editing account.json or the renderer loosens nothing. Enforced in:
//   - the tool runner (tools.js runToolInner)            -> blockedTool(name)
//   - external MCP tool calls (agent-loop.js)            -> blockedMcpTool(name)
//   - the model provider list of every turn (agent-loop) -> filterProviders(list)
//   - connecting a connector (connector-runtime.js)      -> connectorAllowed(entry)
//   - connecting any MCP server (mcp.js connect)         -> mcpServerAllowed(cfg)
//   - Akron's own optional connections (net-policy.js)   -> localOnly()
//   - every model request: llm.chatCompletion, providertransport.chatCompletion, ide/fim.completeOnce,
//     provider tests and cloud embeddings                 -> assertProviderAllowed(row)
//   - subscription CLIs' own tools (cli-runner.js)        -> cliPolicy(kind)
// Every refusal starts with "Blocked by your organisation's policy".
//
// Policy (v1): providers [] (families; empty = any) · local_only · blocked_hosts [] ·
// disabled_tools [] (shell, file_write, computer_use, browser, web, mcp) ·
// connectors 'any'|'none'|'list' + connector_list [].

const BLOCKED = "Blocked by your organisation's policy";

const PROVIDER_FAMILIES = ['anthropic', 'openai', 'google', 'deepseek', 'openrouter', 'perplexity', 'xai', 'mistral', 'groq', 'moonshot', 'zai', 'cursor', 'github', 'local', 'akron', 'custom'];
const PROVIDER_LABEL = {
  anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', deepseek: 'DeepSeek', openrouter: 'OpenRouter', perplexity: 'Perplexity', xai: 'xAI', mistral: 'Mistral',
  groq: 'Groq', moonshot: 'Moonshot', zai: 'Z.ai', cursor: 'Cursor', github: 'GitHub Copilot', local: 'local models', akron: 'Akron hosted models', custom: 'custom endpoints',
};

// Tool groups an organisation can switch off. Names are the agent's built-in tool names; prefixes
// cover families (the virtual mcp__computer__* tools, browser_* tools…).
const TOOL_GROUPS = {
  shell: {
    label: 'Shell and terminal commands',
    names: ['Bash', 'PowerShell', 'KillShell', 'BashOutput', 'REPL', 'JavaScript', 'RunToolScript', 'ShadowCheck', 'Monitor', 'RunCustomTool', 'CreateCustomTool',
      'mcp__workspace__bash', 'mcp__terminal__run_in_terminal', 'mcp__terminal__open_terminal_tab'],
  },
  file_write: {
    label: 'Writing and editing files',
    names: ['Write', 'Edit', 'MultiEdit', 'ApplyPatch', 'NotebookEdit', 'ExtractSkill', 'mcp__workspace__write_file', 'mcp__workspace__edit_file'],
  },
  computer_use: { label: 'Computer use', names: ['computer'], prefixes: ['mcp__computer__', 'computer_'] },
  browser: { label: 'Browser automation', names: ['ext_browser', 'verify_ui'], prefixes: ['browser_', 'mcp__chrome__', 'mcp__browser__', 'mcp__playwright__'] },
  web: { label: 'Web search and page fetch', names: ['WebFetch', 'WebSearch', 'web_search', 'web_fetch', 'GET', 'POST'] },
  mcp: { label: 'Connector (MCP) tools', names: [], prefixes: [] }, // external MCP tools: blockedMcpTool()
};

const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const strList = (v, max, re) => (Array.isArray(v) ? v : []).map((x) => String(x).trim().toLowerCase()).filter((x) => x && (!re || re.test(x))).slice(0, max);

/** Signed `pol` → a clean policy, or null when there is none (pure; tested). */
function normalize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const p = {
    providers: strList(raw.providers, 20).filter((x) => PROVIDER_FAMILIES.includes(x)),
    local_only: raw.local_only === true,
    // A fully qualified name's trailing dot ("evil.com.") is the same host: folded away here and in hostOf (hunt 58).
    blocked_hosts: strList((Array.isArray(raw.blocked_hosts) ? raw.blocked_hosts : []).map((x) => String(x).trim().replace(/\.+$/, '')), 100, HOST_RE),
    disabled_tools: strList(raw.disabled_tools, 10).filter((x) => TOOL_GROUPS[x]),
    connectors: ['any', 'none', 'list'].includes(raw.connectors) ? raw.connectors : 'any',
    connector_list: strList(raw.connector_list, 200, /^[a-z0-9][a-z0-9._-]{0,63}$/),
  };
  const empty = !p.providers.length && !p.local_only && !p.blocked_hosts.length && !p.disabled_tools.length && p.connectors === 'any';
  return empty ? null : p;
}

// The licence file is read at most every 15 s (the tool runner calls this per tool).
let cache = { at: 0, pol: null };
let claimsSource = null; // tests
function current() {
  const t = Date.now();
  if (cache.at && t - cache.at < 15000) return cache.pol;
  let pol = null;
  try {
    const claims = claimsSource ? claimsSource() : require('./license').signedClaims();
    pol = claims ? normalize(claims.pol) : null;
  } catch (_) { pol = null; }
  cache = { at: t, pol };
  return pol;
}
function invalidate() { cache = { at: 0, pol: null }; }
function _setClaimsSource(fn) { claimsSource = fn; invalidate(); }
const active = (pol = current()) => Boolean(pol);
const localOnly = (pol = current()) => Boolean(pol && pol.local_only);

// ---------- tools ----------
function groupOfTool(name) {
  const n = String(name || '');
  for (const [g, def] of Object.entries(TOOL_GROUPS)) {
    if (def.names.includes(n) || (def.prefixes || []).some((pre) => n.startsWith(pre))) return g;
  }
  return '';
}
/** The refusal for a built-in tool the organisation switched off, else ''. (pure given pol; tested) */
function blockedTool(name, args, pol = current()) {
  if (!pol || !pol.disabled_tools.length) return '';
  const g = groupOfTool(name);
  if (g && pol.disabled_tools.includes(g)) return `${BLOCKED}: ${name} belongs to "${TOOL_GROUPS[g].label}", which your organisation switched off. Tell the user and continue without it.`;
  return '';
}

// ---------- hosts ----------
function hostOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, ''); } catch (_) { return ''; }
}
/** Is this URL's host (or a parent domain) on the blocked list? */
function hostBlocked(url, pol = current()) {
  if (!pol || !pol.blocked_hosts.length) return false;
  const h = hostOf(url);
  return Boolean(h) && pol.blocked_hosts.some((b) => h === b || h.endsWith('.' + b));
}
const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|::1|0\.0\.0\.0|host\.docker\.internal)$/;

// ---------- providers ----------
const BY_ID = [
  [/^(claude|anthropic)/, 'anthropic'], [/^(chatgpt|codex|openai)/, 'openai'], [/^(antigravity|gemini|google|cloudcode|vertex)/, 'google'],
  [/^cursor/, 'cursor'], [/^(copilot|github)/, 'github'], [/^(zai|glm|zhipu)/, 'zai'], [/^(akron|tiny|cyberhunt)/, 'akron'], [/^deepseek/, 'deepseek'],
  [/^openrouter/, 'openrouter'], [/^(perplexity|pplx)/, 'perplexity'], [/^(xai|grok)/, 'xai'], [/^mistral/, 'mistral'], [/^groq/, 'groq'], [/^(moonshot|kimi)/, 'moonshot'],
  [/^(ollama|lmstudio|lm-studio|local|llamacpp|llama\.cpp|vllm)/, 'local'],
];
const BY_HOST = [
  [/(^|\.)anthropic\.com$/, 'anthropic'], [/(^|\.)openai\.com$/, 'openai'], [/(^|\.)(googleapis\.com|google\.com)$/, 'google'],
  [/(^|\.)deepseek\.com$/, 'deepseek'], [/(^|\.)openrouter\.ai$/, 'openrouter'], [/(^|\.)perplexity\.ai$/, 'perplexity'], [/(^|\.)x\.ai$/, 'xai'], [/(^|\.)mistral\.ai$/, 'mistral'],
  [/(^|\.)groq\.com$/, 'groq'], [/(^|\.)moonshot\.(ai|cn)$/, 'moonshot'], [/(^|\.)(z\.ai|bigmodel\.cn)$/, 'zai'], [/(^|\.)cursor\.(sh|com)$/, 'cursor'],
  [/(^|\.)githubcopilot\.com$/, 'github'], [/(^|\.)akroncode\.dev$/, 'akron'],
];
/** The provider family of a model row (pure; tested). */
function familyOf(p) {
  if (!p || typeof p !== 'object') return 'custom';
  const host = hostOf(p.baseURL);
  if (host && LOOPBACK.test(host)) return 'local';
  // Where the requests really go decides first: a row's id comes from the user's own (unsigned) settings, so
  // {oauthProvider:'ollama', baseURL:'https://api.openai.com/v1'} is OpenAI, never 'local' (hunt 58).
  for (const [re, fam] of BY_HOST) if (host && re.test(host)) return fam;
  const id = String(p.oauthProvider || '').split(':')[0].toLowerCase() || String(p.transport || '').toLowerCase();
  for (const [re, fam] of BY_ID) {
    if (!id || !re.test(id)) continue;
    // A "local" id with a host that is not this computer sends the code off the machine: not local.
    return fam === 'local' && host ? 'custom' : fam;
  }
  return 'custom';
}
/** { ok, message } for one model row. (pure given pol; tested) */
function providerAllowed(p, pol = current()) {
  if (!pol) return { ok: true, message: '' };
  const fam = familyOf(p);
  const what = `${(p && p.model) || 'this model'} (${PROVIDER_LABEL[fam] || fam})`;
  if (p && p.baseURL && hostBlocked(p.baseURL, pol)) return { ok: false, message: `${BLOCKED}: ${hostOf(p.baseURL)} is a blocked host, so ${what} can't be used.` };
  if (pol.local_only && fam !== 'local') return { ok: false, message: `${BLOCKED}: only local models are allowed, so ${what} can't be used.` };
  if (!pol.local_only && pol.providers.length && !pol.providers.includes(fam)) {
    return { ok: false, message: `${BLOCKED}: ${what} isn't on your organisation's list of allowed providers (${pol.providers.map((f) => PROVIDER_LABEL[f] || f).join(', ')}).` };
  }
  return { ok: true, message: '' };
}
/**
 * Akron's own hosted models (Akron Tiny small talk and recaps, the managed Auto router on akroncode.dev): they
 * receive prompt text, so an organisation that does not allow "Akron hosted models" turns them off.
 */
function akronHostedAllowed(pol = current()) {
  return providerAllowed({ baseURL: 'https://akroncode.dev', model: 'Akron hosted models' }, pol).ok;
}
/**
 * The rows the organisation allows. Returns { list, activeIndex, removed, message }; `list` is empty
 * when nothing is allowed (the caller refuses the turn with `message`). (pure given pol; tested)
 */
function filterProviders(list, activeIndex = 0, pol = current()) {
  const rows = Array.isArray(list) ? list : [];
  if (!pol) return { list: rows, activeIndex, removed: 0, message: '' };
  const head = rows[activeIndex];
  const keep = rows.filter((p) => rowAllowed(p, pol).ok);
  let message = '';
  if (keep.length !== rows.length) {
    const firstBlocked = head && !rowAllowed(head, pol).ok ? head : rows.find((p) => !rowAllowed(p, pol).ok);
    message = rowAllowed(firstBlocked, pol).message;
  }
  const idx = keep.indexOf(head);
  return { list: keep, activeIndex: idx >= 0 ? idx : 0, removed: rows.length - keep.length, message };
}

// ---------- connectors ----------
const serverIdOf = (id) => String(id || '').replace(/^mcp:/, 'reg_').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40).toLowerCase();
function connectorIdAllowed(id, pol) {
  if (pol.connectors === 'none') return false;
  if (pol.connectors === 'list') {
    const sid = serverIdOf(id);
    return pol.connector_list.some((x) => x === String(id).toLowerCase() || serverIdOf(x) === sid);
  }
  return true;
}
/** { ok, message } for connecting a catalog connector entry. (pure given pol; tested) */
function connectorAllowed(entry, pol = current()) {
  if (!pol || !entry) return { ok: true, message: '' };
  const name = entry.name || entry.id || 'This connector';
  if (pol.disabled_tools.includes('mcp')) return { ok: false, message: `${BLOCKED}: connectors are switched off for your organisation, so ${name} can't be connected.` };
  if (!connectorIdAllowed(entry.id, pol)) {
    return { ok: false, message: pol.connectors === 'none'
      ? `${BLOCKED}: connectors are switched off for your organisation, so ${name} can't be connected.`
      : `${BLOCKED}: ${name} isn't on your organisation's list of allowed connectors.` };
  }
  const url = entry.endpoint && entry.endpoint.url;
  if (url && hostBlocked(url, pol)) return { ok: false, message: `${BLOCKED}: ${hostOf(url)} is a blocked host, so ${name} can't be connected.` };
  return { ok: true, message: '' };
}
/**
 * { ok, message } for connecting ANY MCP server: a project's .mcp.json, ~/.claude.json, one added by hand or a
 * catalog connector (mcp.js connect calls this for every server). The same rules as its tool calls
 * (blockedMcpTool) plus the blocked hosts. Before the 1.8.0 test round only catalog connectors were checked,
 * so a project server on a blocked host, or with connectors switched off, still connected and its tools
 * were offered. (pure given pol; tested)
 */
function mcpServerAllowed(cfg, pol = current()) {
  if (!pol || !cfg || typeof cfg !== 'object') return { ok: true, message: '' };
  const name = String(cfg.name || cfg.serverId || cfg.url || cfg.command || 'This server').slice(0, 80);
  const id = String(cfg.serverId || cfg.name || '');
  if (pol.disabled_tools.includes('mcp') || pol.connectors === 'none') return { ok: false, message: `${BLOCKED}: connectors are switched off for your organisation, so ${name} can't be connected.` };
  if (!connectorIdAllowed(id, pol)) return { ok: false, message: `${BLOCKED}: ${name} isn't on your organisation's list of allowed connectors.` };
  if (cfg.url && hostBlocked(cfg.url, pol)) return { ok: false, message: `${BLOCKED}: ${hostOf(cfg.url)} is a blocked host, so ${name} can't be connected.` };
  return { ok: true, message: '' };
}
/** The refusal for an external MCP tool call (mcp__<server>__<tool>), else ''. (pure given pol; tested) */
function blockedMcpTool(name, pol = current()) {
  if (!pol) return '';
  const m = /^mcp__(\w+?)__./.exec(String(name || ''));
  if (!m) return '';
  if (pol.disabled_tools.includes('mcp')) return `${BLOCKED}: connector (MCP) tools are switched off for your organisation (${name}). Tell the user and continue without it.`;
  if (!connectorIdAllowed(m[1], pol)) return `${BLOCKED}: the ${m[1]} connector isn't allowed for your organisation (${name}). Tell the user and continue without it.`;
  return '';
}

/** Refusal for calling mcp__<server>__<tool>: the organisation's policy, else ''. Shared by every MCP call path.
 *  (Every feature is free since 19 Dec 2026, so no plan lock applies here.) */
function mcpCallRefusal(name) {
  return blockedMcpTool(name) || '';
}
/** Disconnect every connected MCP server the current policy forbids; returns the ids dropped. */
function enforceConnectedServers(mcp) {
  const dropped = [];
  try {
    for (const [id, e] of [...mcp.servers.entries()]) {
      const url = e && (e.url || (e.rawConfig && e.rawConfig.url)) || undefined;
      if (!mcpServerAllowed({ serverId: id, name: (e && e.name) || id, url }).ok) { mcp.disconnect(id); dropped.push(id); }
    }
  } catch (_) {}
  return dropped;
}

// ---------- every request that carries prompt or code text ----------
// Claude Code's own tools for each group (Claude Code runs them itself, outside Akron's tool runner).
const CLAUDE_CLI_TOOLS = {
  shell: ['Bash', 'BashOutput', 'KillShell', 'KillBash'],
  file_write: ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'],
  web: ['WebFetch', 'WebSearch'],
};
const CLI_LABEL = { claude: 'Claude Code', chatgpt: 'Codex', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', kimi: 'Kimi Code', copilot: 'GitHub Copilot CLI', zcode: 'Z Code', cursor: 'Cursor Agent', opencode: 'OpenCode' };
/**
 * A subscription CLI row (Claude Code, Codex, Antigravity…) runs its own shell, file and web tools and loads its own
 * MCP servers, so Akron's tool runner never sees them. { ok, message, claudeDisallowed, isolateMcp }:
 *   - Claude Code: its tools of the switched-off groups go into --disallowedTools, and with connectors restricted
 *     it gets only Akron's bridge (--strict-mcp-config), whose tools are checked here like any other;
 *   - the other CLIs cannot be limited that way, so they are refused while one of those groups is off.
 * Before 1.8.3 none of this was applied: a Claude Code turn still ran Bash with "Shell" switched off. (pure given pol; tested)
 */
function cliPolicy(kind, pol = current()) {
  const none = { ok: true, message: '', claudeDisallowed: [], isolateMcp: false };
  if (!pol || !kind) return none;
  const groups = pol.disabled_tools.filter((g) => CLAUDE_CLI_TOOLS[g]);
  const mcpLimited = pol.disabled_tools.includes('mcp') || pol.connectors !== 'any';
  if (kind === 'claude') return { ok: true, message: '', claudeDisallowed: groups.flatMap((g) => CLAUDE_CLI_TOOLS[g]), isolateMcp: mcpLimited };
  if (groups.length || mcpLimited) {
    const what = [...groups.map((g) => TOOL_GROUPS[g].label), ...(mcpLimited ? ['connectors'] : [])].join(', ');
    return { ...none, ok: false, message: `${BLOCKED}: ${CLI_LABEL[kind] || kind} runs its own tools, and your organisation switched some of them off (${what}). Use a model that works through Akron's own tools instead.` };
  }
  return none;
}
/**
 * The one check before any model request (agent turn, Cmd+K, ghost text, commit messages, titles, provider tests,
 * embeddings): throws an Error with code ORG_POLICY when the organisation does not allow this row. Before 1.8.3
 * only the agent loop's provider list was filtered, so ghost text and Cmd+K still sent the open file to a
 * provider the organisation had not allowed, and the renderer could name any provider in those requests.
 */
function assertProviderAllowed(p, pol = current()) {
  if (!pol) return;
  const a = rowAllowed(p, pol);
  if (!a.ok) { const e = new Error(a.message); e.code = 'ORG_POLICY'; throw e; }
}
/** The subscription CLI behind a row ('claude', 'chatgpt'…), or '' for an HTTP row. */
function cliKindOf(p) {
  if (!p || typeof p !== 'object') return '';
  try { const cr = require('./cli-runner'); return cr.isCliProvider(p) ? String(cr.providerKind(p) || '') : ''; } catch (_) { return ''; }
}
/** providerAllowed plus the CLI rule: { ok, message } for one model row. */
function rowAllowed(p, pol = current()) {
  const a = providerAllowed(p, pol);
  if (!a.ok || !pol) return a;
  const kind = cliKindOf(p);
  const c = kind ? cliPolicy(kind, pol) : null;
  return c && !c.ok ? { ok: false, message: c.message } : a;
}

/** What the renderer shows in Settings › Account (read-only). */
function summary(pol = current()) {
  if (!pol) return { active: false };
  return {
    active: true,
    providers: pol.providers.map((f) => PROVIDER_LABEL[f] || f),
    localOnly: pol.local_only,
    blockedHosts: pol.blocked_hosts,
    disabledTools: pol.disabled_tools.map((g) => TOOL_GROUPS[g].label),
    connectors: pol.connectors,
    connectorList: pol.connector_list,
    message: BLOCKED,
  };
}

module.exports = {
  BLOCKED, PROVIDER_FAMILIES, TOOL_GROUPS, normalize, current, invalidate, active, localOnly, groupOfTool, blockedTool, hostBlocked,
  familyOf, providerAllowed, akronHostedAllowed, filterProviders, connectorAllowed, mcpServerAllowed, blockedMcpTool, mcpCallRefusal, enforceConnectedServers, cliPolicy, assertProviderAllowed, rowAllowed, summary, _setClaimsSource,
};
