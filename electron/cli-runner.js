'use strict';
/**
 * Official CLI subprocess runner for subscription-backed providers.
 *
 * Instead of extracting CLI tokens or sending spoofed headers to private consumer
 * endpoints, subscription models (`claude`, `codex`, `grok`, `antigravity`/`gemini`)
 * execute the official bundled CLI binary as a managed subprocess in headless
 * JSON/NDJSON streaming mode and normalize events back into Akron Code's UI.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync, ChildProcess } = require('node:child_process');
const lifecycle = require('./lifecycle');
const { reaWanted } = require('./rea-gate');
const cursorCli = require('./cursor-cli');
const opencodeCli = require('./opencode-cli');
const cliNotices = require('./cli-notices');
const cliErrors = require('./cli-errors');
const cliWatchdog = require('./cli-watchdog');
const LONG_PROMPT_BYTES = 400 * 1024; // above this a Claude prompt goes through stdin, not argv
const { fitCliArgs } = require('./cli-argv-fit'); // the platform's command-line limits (Windows: 32,767 chars)
const cliSessionHistory = require('./cli-session-history');

let _defaultRuntimesGetter = null;
function setDefaultRuntimesGetter(fn) {
  _defaultRuntimesGetter = typeof fn === 'function' ? fn : null;
}
function getDefaultRuntimes() {
  try { return _defaultRuntimesGetter ? _defaultRuntimesGetter() : null; } catch (_) { return null; }
}

// Provider id (sign-in / transport) -> runtime id (electron/runtimes.js).
const PROVIDER_RUNTIME = { claude: 'claude-code', chatgpt: 'codex', grok: 'grok', antigravity: 'antigravity-cli', kimi: 'kimi-code', copilot: 'github-copilot', gemini: 'gemini-cli', cursor: 'cursor-agent', opencode: 'opencode' };
const _installing = new Map();
const _installErrors = new Map(); // runtime id -> the last first-use install failure (plain words)

/**
 * A provider's CLI is missing (a package built without it, a deleted folder):
 * download and install it from upstream now, once at a time per runtime.
 * Resolves to the installed binary path, or '' when that is not possible.
 */
/** Runtime id (electron/runtimes.js) for a provider id or CLI kind ("claude", "codex", "agy"…); '' when none. */
function runtimeIdForKind(kind) {
  const k = String(kind || '').toLowerCase();
  const id = PROVIDER_RUNTIME[k] || (CLI_DEFS[k] ? CLI_DEFS[k].cliId : '');
  try {
    return (require('./runtimes').DESCRIPTORS || []).some((d) => d.id === id) ? id : '';
  } catch (_) { return ''; }
}

async function installRuntimeForProvider(providerId) {
  const id = runtimeIdForKind(providerId);
  const rt = getDefaultRuntimes();
  if (!id || !rt || typeof rt.install !== 'function') return '';
  if (!_installing.has(id)) {
    _installing.set(id, (async () => {
      try {
        _installErrors.delete(id);
        await rt.install(id);
        const r = await rt.resolve(id);
        invalidateCliBinaryCache();
        return (r && r.bin) || '';
      } catch (e) {
        try { _installErrors.set(id, require('./runtimes').installFailureMessage(id, e)); } catch (_) {}
        return '';
      } finally {
        setTimeout(() => _installing.delete(id), 0);
      }
    })());
  }
  return _installing.get(id);
}

/** A resolved CLI that is not on this computer yet (bundled, installed or on PATH). */
function needsFirstUseInstall(resolved) {
  return !!(resolved && resolved.kind && (!resolved.bin || resolved.source === 'missing') && runtimeIdForKind(resolved.kind));
}

/** "Installing Claude Code… (from npm, about 400 MB, first use only)" for the chat notice. */
function firstUseInstallNotice(kind) {
  const id = runtimeIdForKind(kind);
  let label = '';
  let mb = 0;
  let from = '';
  try {
    const rt = require('./runtimes');
    const d = (rt.DESCRIPTORS || []).find((x) => x.id === id);
    label = d ? d.label : '';
    mb = (rt.APPROX_MB || {})[id] || 0;
    from = rt.installSourceOf ? rt.installSourceOf(id) : '';
  } catch (_) {}
  const what = label || `${kind} CLI`;
  return `Installing ${what}… (${[from && `from ${from}`, mb && `about ${mb} MB`, 'first use only'].filter(Boolean).join(', ')})`;
}

/** Why the last first-use install of this CLI failed, in plain words ('' when it did not). */
function firstUseInstallError(kind) {
  return _installErrors.get(runtimeIdForKind(kind)) || '';
}

const BIN_CACHE_TTL_MS = 5 * 60 * 1000;
const _binCache = new Map();
function invalidateCliBinaryCache(kind = '') {
  if (!kind) { _binCache.clear(); return; }
  const low = String(kind).toLowerCase();
  for (const k of [..._binCache.keys()]) {
    if (k.startsWith(low + '|')) _binCache.delete(k);
  }
}

/**
 * MCP servers a CLI turn should start. Every server listed is connected by the
 * CLI before it answers (measured: two remote paradev servers cost Claude CLI
 * 1.4-2.7s on a plain "hi"), so a server only rides along when the user's own
 * words name it (its id, or a word of a hyphenated id, e.g. "paradev"), or
 * mention MCP in general. `prompt === undefined` keeps every server.
 */
function selectMcpServersForPrompt(servers, prompt) {
  const all = servers && typeof servers === 'object' ? servers : {};
  if (prompt === undefined || prompt === null) return all;
  const text = String(prompt || '').toLowerCase();
  if (!text) return {};
  if (/(?:^|[^a-z0-9_])mcp(?![a-z0-9])/.test(text)) return all;
  const out = {};
  for (const [id, def] of Object.entries(all)) {
    const words = new Set([String(id).toLowerCase(), ...String(id).toLowerCase().split(/[-_\s]+/)]);
    if (def && def.name) words.add(String(def.name).toLowerCase());
    for (const w of words) {
      if (w.length < 3) continue;
      const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp('(?:^|[^a-z0-9_])' + esc + '(?![a-z0-9_])').test(text)) { out[id] = def; break; }
    }
  }
  return out;
}

// The MCP config holds every server's env/headers and the bridge's Bearer token, so it lives in a
// per-user 0700 folder (never the shared temp folder), is created exclusively with mode 0600, and is
// removed when the CLI that used it exits (and swept at startup and on quit).
const _writtenMcpConfigs = new Map(); // path -> { refs, touched }
let _mcpRunDirFallback = '';
function mcpRunDir() {
  const home = process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
  const dir = path.join(home, 'run', 'mcp');
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const d of [path.join(home, 'run'), dir]) {
      const st = fs.lstatSync(d);
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('not a plain folder');
      if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error('not ours');
    }
    try { fs.chmodSync(dir, 0o700); } catch (_) {}
    return dir;
  } catch (_) {
    if (!_mcpRunDirFallback || !fs.existsSync(_mcpRunDirFallback)) _mcpRunDirFallback = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-run-'));
    return _mcpRunDirFallback;
  }
}
/** Remove config files left by earlier runs (older than maxAgeMs) or, with maxAgeMs 0, all of them except those in use. */
function sweepMcpConfigs(maxAgeMs = 3600 * 1000) {
  let n = 0;
  try {
    const dir = mcpRunDir();
    for (const name of fs.readdirSync(dir)) {
      if (!/^akron-mcp-\d+-[0-9a-f]+\.json$/.test(name)) continue;
      const f = path.join(dir, name);
      try {
        const rec = _writtenMcpConfigs.get(f);
        if (rec && rec.refs > 0) continue;
        const st = fs.lstatSync(f);
        if (maxAgeMs > 0 && Date.now() - st.mtimeMs < maxAgeMs) continue;
        fs.unlinkSync(f); _writtenMcpConfigs.delete(f); n++;
      } catch (_) {}
    }
  } catch (_) {}
  return n;
}
/** Hold the config while this child runs; delete it once the last child that used it is gone. */
function releaseMcpConfigOnExit(child, args) {
  try {
    const i = Array.isArray(args) ? args.indexOf('--mcp-config') : -1;
    const f = i >= 0 ? String(args[i + 1] || '') : '';
    const rec = f && _writtenMcpConfigs.get(f);
    if (!rec || !child || typeof child.once !== 'function') return;
    rec.refs++;
    let done = false;
    const gone = () => {
      if (done) return; done = true;
      rec.refs = Math.max(0, rec.refs - 1);
      // A turn that has just asked for this same file keeps it; the quit sweep takes what is left.
      if (rec.refs === 0 && Date.now() - rec.touched > 5000) { try { fs.unlinkSync(f); } catch (_) {} _writtenMcpConfigs.delete(f); }
    };
    child.once('close', gone); child.once('error', gone);
  } catch (_) {}
}
let _mcpSwept = false;
function writeIsolatedMcpConfigFile(opts = {}) {
  let servers = opts.mcpServers;
  if (!servers) {
    try {
      const mcpMod = require('./mcp');
      servers = typeof mcpMod.getActiveHealthyMcpServers === 'function'
        ? mcpMod.getActiveHealthyMcpServers({ includeInternalRea: Boolean(opts.includeRea || opts.includeInternalRea) })
        : {};
    } catch (_) {
      servers = {};
    }
  }
  if (Object.prototype.hasOwnProperty.call(opts, 'prompt')) servers = selectMcpServersForPrompt(servers, opts.prompt);
  // Akron's own browser / computer tools, when the turn is about them.
  try {
    const bridge = require('./tool-bridge');
    const entry = bridge.claudeMcpEntry();
    let groups;
    // A remote environment: the remote_* tools are this turn's only shell and file tools.
    if (entry && opts.remote) groups = ['remote', ...(bridge.promptWantsBridge(opts.prompt, opts.convId) ? bridge.bridgeGroupsFor(opts.prompt, opts.convId) : [])];
    else if (entry && bridge.promptWantsBridge(opts.prompt, opts.convId)) groups = bridge.bridgeGroupsFor(opts.prompt, opts.convId);
    // Ask first / Edits only: Claude Code asks Akron through the bridge (--permission-prompt-tool).
    if (entry && opts.askPermission) groups = groups === undefined ? ['approve'] : [...(groups.length ? groups : ['all']), 'approve'];
    // The plan under the reply: Claude Code has no list tool of its own any more (tool-bridge PLAN_DEF).
    if (entry && opts.plan) groups = groups === undefined ? ['plan'] : [...(groups.length ? groups : ['all']), 'plan'];
    if (groups !== undefined) servers = { ...(servers || {}), akron: bridge.claudeMcpEntry(groups, opts.convId) || entry };
  } catch (_) {}
  const payload = JSON.stringify({ mcpServers: servers || {} });
  // One file per distinct server set: a CLI that is still starting must never
  // read a config another turn rewrote underneath it.
  const digest = require('node:crypto').createHash('sha1').update(payload).digest('hex').slice(0, 10);
  if (!_mcpSwept) { _mcpSwept = true; sweepMcpConfigs(); }
  const dir = mcpRunDir();
  // The name stays stable but for the process id (the session key strips it, claude-resume.js); the folder is ours alone (0700).
  const target = path.join(dir, `akron-mcp-${process.pid}-${digest}.json`);
  const rec = _writtenMcpConfigs.get(target);
  if (rec && fs.existsSync(target)) { rec.touched = Date.now(); return target; }
  try { fs.unlinkSync(target); } catch (_) {}
  const fd = fs.openSync(target, 'wx', 0o600);
  try { fs.writeFileSync(fd, payload); } finally { fs.closeSync(fd); }
  _writtenMcpConfigs.set(target, { refs: rec ? rec.refs : 0, touched: Date.now() });
  return target;
}

// Claude Code tools that publish to claude.ai instead of using Akron's own
// preview pane. Inside Akron a "live preview" must open in Akron, not upload
// the user's file to their claude.ai account. Must use the `=` form: the
// variadic `--disallowedTools a b` swallows the following arguments.
// CronCreate / CronDelete / CronList / ScheduleWakeup: Claude Code's own timers live only as long as
// its process (hand test 3 Dec 00:01); Akron's Automations come through the bridge instead.
const CLAUDE_CLI_DISALLOWED_TOOLS = '--disallowedTools=Artifact,ArtifactComments,ArtifactData,CronCreate,CronDelete,CronList,ScheduleWakeup';
/**
 * --disallowedTools plus Claude Code's own tools of the groups an organisation switched off (org-policy.cliPolicy):
 * Claude Code runs Bash, Write and WebFetch itself, outside Akron's tool runner, so the CLI must refuse them.
 */
function claudeDisallowedArg() {
  let off = [];
  try { off = require('./org-policy').cliPolicy('claude').claudeDisallowed; } catch (_) { off = []; }
  return off.length ? `${CLAUDE_CLI_DISALLOWED_TOOLS},${off.join(',')}` : CLAUDE_CLI_DISALLOWED_TOOLS;
}
const CLAUDE_WORKER_TOOLS = 'Bash,Read,Write,Edit,MultiEdit,Glob,Grep,LS';
/** Copilot's words: every message of its own (`id`) begins a new paragraph. */
function copilotSay(id, text, state, emitEvt, onDelta) {
  const next = Boolean(id) && Boolean(state.copilotMessage) && state.copilotMessage !== String(id);
  if (id) state.copilotMessage = String(id);
  const piece = next && state.streamedText && !/\n\s*$/.test(state.streamedText) ? '\n\n' + text : text;
  state.streamedText += piece;
  onDelta(piece, false);
  emitEvt({ type: 'text', text: piece });
}
/** What a tool of an ACP agent gave back: its text parts, else its raw output. */
function acpToolOutput(u) {
  const parts = (Array.isArray(u.content) ? u.content : []).map((c) => (c && c.content && typeof c.content.text === 'string' ? c.content.text : '')).filter(Boolean);
  if (parts.length) return parts.join('\n').slice(0, 20000);
  const raw = u.rawOutput != null ? u.rawOutput : u.output;
  const out = raw && typeof raw === 'object' ? (raw.content || raw.message || raw) : raw;
  return (typeof out === 'string' ? out : out == null ? '' : JSON.stringify(out)).slice(0, 20000);
}
/** An engine's plan that comes as an event and not as a tool call (Codex): the chat reads it as a list call (planSteps.js). */
function planEvent(emit, id, plan) {
  emit({ type: 'tool', id, name: 'update_plan', args: { plan } });
  emit({ type: 'toolResult', id, name: 'update_plan', result: 'ok', isError: false });
}
// One UTF-8 decoder per child stream, kept on the child so a warm worker handed to a turn goes on mid-
// character. chunk.toString('utf8') per chunk turned a character split between two pipe reads into two
// U+FFFD in replies and tool arguments (hunt, 12 Dec 2026).
const { StringDecoder } = require('string_decoder');
function decodeChunk(child, which, d) {
  if (typeof d === 'string') return d;
  if (!child || typeof child !== 'object') return Buffer.from(d).toString('utf8');
  const k = which === 'err' ? '__akronErrDecoder' : '__akronOutDecoder';
  if (!child[k]) child[k] = new StringDecoder('utf8');
  return child[k].write(d);
}

const CLAUDE_BASH_OUTPUT_CAP = 12000; // characters of one command's output the model sees (see buildCliRuntimeEnv)
// The lean solo turn (one coding model on an ordinary job): the coding tools plus
// the web and a task list; no sub-agents, notebooks or the rest.
// AskUserQuestion: the person's own turn may ask them (item 95, hand test 4 Dec 20:05: without it Claude Code
// answered "No such tool available: AskUserQuestion" and could not ask); it comes as Akron's question card.
const CLAUDE_SOLO_TOOLS = 'Bash,Read,Write,Edit,MultiEdit,Glob,Grep,LS,WebSearch,WebFetch,TodoWrite,AskUserQuestion';
const CLAUDE_PLANNER_TOOLS = 'Read,Glob,Grep,LS';
// The first message of a chat that only asks to look ("list the files…", "what does X do?"): the solo
// turn without the editing, web and task tools, about 1.6K tokens less on every step (measured 12 Dec:
// 6,524 -> 4,956 with the same prompt). A later request that changes files starts the full solo session.
const CLAUDE_READ_TOOLS = 'Bash,Read,Glob,Grep,LS';
// A maths / research turn: run small checks, read and write notes, look up the literature.
const CLAUDE_REASONER_TOOLS = 'Bash,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,AskUserQuestion';
// A headless `claude -p` cannot show a permission prompt, so an MCP tool that
// needs approval is denied before it ever reaches the Akron bridge — and the
// model then asks the user to "approve the prompt" that never appears. The
// bridge tools are pre-allowed at the CLI level; Akron's own permission gate
// (Allow once / for this session / always on this PC) decides inside the bridge.
const CLAUDE_CLI_ALLOW_AKRON_BRIDGE = '--allowedTools=mcp__akron';
// The same for Antigravity (`agy -p`): in Ask first / Plan / Edits only its print mode "soft-denies"
// every MCP tool it would ask about, so the IDE's IdeState call never ran and the turn ended with no
// answer (item 92 F1, 5 Dec: "What error did I just get in my terminal?" got an empty reply). A
// session-only allow rule hands every akron tool to the bridge, where Akron's own gate decides
// (tool-bridge.agyBridgeSettingsArgs; a demo / test copy blocks them instead of reaching the owner's).
// The same for Claude Code's OWN tools in Ask first / Edits only: `claude -p --permission-mode default`
// refused every command it had to ask about, and the model told the user to "approve the write when
// prompted" — a prompt that never came, on the computer or from the phone (hand test of item 82,
// 4 Dec 05:43). It now asks Akron through the bridge, and Akron shows its own Allow card
// (bridge-approval.js), the one Akron's own models get.
const CLAUDE_PERMISSION_PROMPT_TOOL = 'mcp__akron__approve_tool_use';
// Item 95 F8 (hand test 4 Dec 21:51): Plan too. Without a prompt tool Claude Code in Plan had no AskUserQuestion,
// so its question came as the plan card. Akron's approver still blocks every other tool in Plan.
function claudeAsksAkron(pm) { // item 95 F7: Auto and Full access too, or headless Claude Code drops AskUserQuestion
  if (pm !== 'default' && pm !== 'acceptEdits' && pm !== 'auto' && pm !== 'bypassPermissions' && pm !== 'plan') return false;
  try { return Boolean(require('./tool-bridge').claudeMcpEntry()); } catch (_) { return false; }
}
/** Adds Akron's approval tool to a Claude `--mcp-config` file (a new file; the given one is kept). */
function withAkronApproval(file) {
  try {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    const ak = cfg && cfg.mcpServers && cfg.mcpServers.akron;
    if (ak && /[?&]groups=[^&]*\bapprove\b/.test(String(ak.url || ''))) return file;
    if (ak && !/[?&]groups=/.test(String(ak.url || ''))) return file; // every bridge tool, the approval tool too
    const bridge = require('./tool-bridge');
    const had = ak ? (/[?&]groups=([a-z,]+)/.exec(String(ak.url)) || [])[1] : '';
    const conv = ak ? bridge.convFromQuery(String(ak.url).split('?')[1] || '') : ''; // conv64= (hunt 44) or the old raw conv=
    const groups = had ? [...had.split(',').filter(Boolean), 'approve'] : ['approve'];
    return writeIsolatedMcpConfigFile({ mcpServers: { ...((cfg && cfg.mcpServers) || {}), akron: bridge.claudeMcpEntry(groups, conv) } });
  } catch (_) { return file; }
}

const CLI_DEFS = {
  claude: { cliId: 'claude-code', bins: ['claude'] },
  chatgpt: { cliId: 'codex', bins: ['codex'] },
  codex: { cliId: 'codex', bins: ['codex'] },
  grok: { cliId: 'grok', bins: ['grok'] },
  agy: { cliId: 'antigravity-cli', fallbackCliIds: ['gemini-cli'], bins: ['agy', 'antigravity', 'gemini'] },
  antigravity: { cliId: 'antigravity-cli', fallbackCliIds: ['gemini-cli'], bins: ['agy', 'antigravity', 'gemini'] },
  google: { cliId: 'antigravity-cli', fallbackCliIds: ['gemini-cli'], bins: ['agy', 'antigravity', 'gemini'] },
  gemini: { cliId: 'gemini-cli', fallbackCliIds: ['antigravity-cli'], bins: ['gemini', 'agy'] },
  kimi: { cliId: 'kimi-code', bins: ['kimi'] },
  moonshot: { cliId: 'kimi-code', bins: ['kimi'] },
  'kimi-code': { cliId: 'kimi-code', bins: ['kimi'] },
  copilot: { cliId: 'github-copilot', bins: ['copilot'] },
  'github-copilot': { cliId: 'github-copilot', bins: ['copilot'] },
  zcode: { cliId: 'zcode', bins: ['zcode'] },
  cursor: { cliId: 'cursor-agent', bins: ['cursor-agent'] },
  'cursor-agent': { cliId: 'cursor-agent', bins: ['cursor-agent'] },
  opencode: { cliId: 'opencode', bins: ['opencode'] },
};

function providerKind(provider) {
  if (!provider || typeof provider !== 'object') return '';
  if (provider.cliKind && CLI_DEFS[provider.cliKind]) return provider.cliKind;
  const op = String(provider.oauthProvider || '').split(':')[0].toLowerCase().trim();
  if (op && CLI_DEFS[op]) return op === 'github-copilot' ? 'copilot' : (op === 'cursor-agent' ? 'cursor' : op);
  const cid = String(provider.cliId || '').toLowerCase().trim();
  if (cid === 'claude-code') return 'claude';
  if (cid === 'codex') return 'chatgpt';
  if (cid === 'grok') return 'grok';
  if (cid === 'antigravity-cli' || cid === 'gemini-cli' || cid === 'agy' || cid === 'gemini') return 'antigravity';
  if (cid === 'kimi-code' || cid === 'kimi') return 'kimi';
  if (cid === 'github-copilot' || cid === 'copilot') return 'copilot';
  if (cid === 'zcode') return 'zcode';
  if (cid === 'cursor-agent' || cid === 'cursor') return 'cursor';
  if (cid === 'opencode') return 'opencode';
  const tr = String(provider.transport || '').toLowerCase().trim();
  if (tr === 'anthropic') return 'claude';
  if (tr === 'codex') return 'chatgpt';
  if (tr === 'google') return 'antigravity';
  if (tr === 'grok') return 'grok';
  if (tr === 'kimi') return 'kimi';
  if (tr === 'copilot') return 'copilot';
  if (tr === 'zcode') return 'zcode';
  if (tr === 'cursor') return 'cursor';
  if (tr === 'opencode') return 'opencode';
  const m = String(provider.model || '').toLowerCase().trim();
  if (/^copilot-|^mai-code-/i.test(m)) return 'copilot';
  if (/^cursor-/.test(m) && (provider.oauthProvider || provider.cliMode || provider.transport === 'cli')) return 'cursor';
  // OpenCode's `opencode/<provider>/<model>` ids (opencode-cli.js) name another vendor's model inside.
  if (opencodeCli.isOpencodeModel(m) && (provider.oauthProvider || provider.cliMode || provider.transport === 'cli')) return 'opencode';
  if (/^claude-/.test(m)) return 'claude';
  if (/^(gpt-|o[1-9]|codex)/.test(m)) return 'chatgpt';
  if (/^grok-/.test(m)) return 'grok';
  if (/^gemini-/.test(m)) return 'antigravity';
  if (/^kimi-/.test(m) && (provider.oauthProvider || provider.cliMode || provider.transport === 'cli')) return 'kimi';
  return '';
}

function isCliProvider(provider) {
  if (!provider || typeof provider !== 'object') return false;
  if (provider.cliMode === true || provider.transport === 'cli') return true;
  if (provider.transport === 'openai' || provider.transport === 'zai') return false;
  if (String(provider.apiKey || '').trim() && !provider.oauthProvider && !provider.oauth) return false;
  return Boolean((provider.oauth || provider.oauthProvider) && !String(provider.apiKey || '').trim() && providerKind(provider));
}

function detectZcodeCli() {
  return whichOnPath('zcode') || '';
}

// Hunt 44 (Windows): the extensionless name came first, and in an npm folder that is the sh script for
// Git Bash, which Windows cannot run. A real program (.exe) comes first, then the .cmd/.bat shims; the
// bare name only when the caller already gave an extension.
function winBinExts(binName) {
  return /\.[A-Za-z0-9]{1,4}$/.test(String(binName || '')) ? ['', '.exe', '.cmd', '.bat'] : ['.exe', '.cmd', '.bat'];
}
// Where the makers' own installers, WinGet, npm and the Node managers put a program. An app that starts from the Dock or the
// Start menu does not have the PATH of a terminal, so a CLI that runs in any terminal was "not installed" here.
function makerDirs(binName, { platform = process.platform, env = process.env, home = os.homedir(), names = (d) => { try { return fs.readdirSync(d); } catch (_) { return []; } } } = {}) {
  const isWin = platform === 'win32';
  const p = isWin ? path.win32 : path.posix;
  const bin = String(binName || '').replace(/\.[A-Za-z0-9]{1,4}$/, '').toLowerCase();
  if (!bin || !p.isAbsolute(home || '')) return [];
  const own = [p.join(home, `.${bin}`, 'bin'), ...(bin === 'kimi' ? [p.join(home, '.kimi-code', 'bin')] : [])];
  if (isWin) {
    const local = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local');
    const winget = p.join(local, 'Microsoft', 'WinGet');
    return [
      ...own,
      ...(bin === 'copilot' ? [p.join(local, 'GitHubCopilotCLI'), p.join(local, 'Programs', 'Microsoft VS Code', 'bin', 'copilot-shim')] : []),
      p.join(env.APPDATA || p.join(home, 'AppData', 'Roaming'), 'npm'),
      p.join(local, 'cursor-agent'),
      p.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
      p.join(winget, 'Links'),
      p.join(env.ProgramFiles || 'C:\\Program Files', 'WinGet', 'Links'),
      p.join(local, 'pnpm'), p.join(local, 'Volta', 'bin'), p.join(home, '.bun', 'bin'), p.join(home, 'scoop', 'shims'),
      p.join(env.ProgramData || 'C:\\ProgramData', 'chocolatey', 'bin'),
      ...names(p.join(winget, 'Packages')).filter((n) => n.toLowerCase().includes(bin)).map((n) => p.join(winget, 'Packages', n)),
    ];
  }
  const nvm = p.join(home, '.nvm', 'versions', 'node');
  const nodes = names(nvm).filter((d) => /^v\d/.test(d)).sort((x, y) => y.localeCompare(x, 'en', { numeric: true })); // the newest Node first
  return [
    ...own,
    p.join(home, '.volta', 'bin'), p.join(home, '.npm-global', 'bin'), p.join(home, '.bun', 'bin'),
    p.join(home, 'Library', 'pnpm'), p.join(home, '.local', 'share', 'pnpm'),
    ...nodes.map((d) => p.join(nvm, d, 'bin')),
    p.join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    p.join(home, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin'),
    p.join(home, '.asdf', 'shims'), p.join(home, '.local', 'share', 'mise', 'shims'),
  ];
}
function whichOnPath(binName, { platform = process.platform } = {}) {
  const isWin = platform === 'win32';
  const exts = isWin ? winBinExts(binName) : [''];
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const dirs = [
    ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), '.grok', 'bin'),
    ...(process.platform === 'darwin'
      ? ['/Applications/Antigravity.app/Contents/Resources/app/bin', '/Applications/Antigravity.app/Contents/Resources/bin']
      : (isWin
        ? [path.join(localAppData, 'agy', 'bin'), path.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app', 'bin')]
        : ['/usr/share/antigravity/bin'])),
    ...makerDirs(binName, { platform, env: process.env, home: os.homedir() }),
  ];
  for (const d of dirs) {
    for (const ext of exts) {
      const p = path.join(d, binName + ext);
      try {
        if (fs.existsSync(p) && fs.statSync(p).isFile()) {
          if (!isWin) fs.accessSync(p, fs.constants.X_OK);
          return p;
        }
      } catch (_) {}
    }
  }
  return '';
}

// Hunt 44 (Windows): Node will not spawn a .cmd/.bat without a shell (EINVAL), and every npm CLI on
// Windows is one (codex.cmd, gemini.cmd, copilot.cmd…). An npm shim runs its .js entry with node, so
// Akron does that directly (no cmd.exe, so a prompt with line breaks or % passes untouched); any other
// .cmd/.bat goes through cmd.exe with dep-manager's quoting (buildSpawn).
function npmShimTarget(cmdPath, { nodeExe = '' } = {}) {
  try {
    const txt = fs.readFileSync(cmdPath, 'utf8');
    const m = /"%~?dp0%?[\\/]?([^"%\r\n]+?\.(?:c|m)?js)"/i.exec(txt);
    if (!m) return null;
    const dir = path.dirname(cmdPath);
    const script = path.join(dir, ...m[1].split(/[\\/]+/).filter(Boolean));
    if (!fs.existsSync(script)) return null;
    const localNode = path.join(dir, 'node.exe');
    const node = nodeExe || (fs.existsSync(localNode) ? localNode : whichOnPath('node', { platform: 'win32' }));
    return node ? { node, script } : null;
  } catch (_) { return null; }
}
function winSpawnSpec(cmd, args, { platform = process.platform, env = process.env, nodeExe = '' } = {}) {
  const c = String(cmd || '');
  const a = Array.isArray(args) ? args : [];
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(c)) return { cmd: c, args: a, verbatim: false };
  const shim = npmShimTarget(c, { nodeExe });
  if (shim) return { cmd: shim.node, args: [shim.script, ...a], verbatim: false };
  try {
    return require('./dep-manager').buildSpawn(c, a, { platform, env });
  } catch (e) {
    throw Object.assign(new Error(`${path.basename(c)} is a Windows command script and cmd.exe cannot pass this request to it (${(e && e.message) || e}).`), { code: 'EINVAL' });
  }
}
/** A spawn that runs Windows .cmd/.bat CLIs correctly; elsewhere it is `impl` itself. */
function winSafeSpawn(impl, platform = process.platform) {
  if (platform !== 'win32' || typeof impl !== 'function') return impl;
  return (cmd, args, opts) => {
    const sp = winSpawnSpec(cmd, args, { platform, env: (opts && opts.env) || process.env });
    return impl(sp.cmd, sp.args, sp.verbatim ? { ...(opts || {}), windowsVerbatimArguments: true } : opts);
  };
}

function isBundledSeedPath(p) {
  if (!p) return false;
  const norm = path.resolve(String(p)).replace(/\\/g, '/').toLowerCase();
  return norm.includes('/vendor/runtimes/')
    || norm.includes('/contents/resources/runtimes/')
    || norm.includes('/resources/runtimes/');
}

function candidateUserRuntimesDirs(opts = {}) {
  const out = [];
  const push = (d) => {
    if (!d) return;
    const norm = path.resolve(String(d));
    if (!out.includes(norm)) out.push(norm);
  };
  // A caller that names its runtimes folder gets only that folder (no newer install elsewhere shadows it).
  if (opts.userRuntimesDir) { push(opts.userRuntimesDir); return out; }
  if (process.env.AKRON_USER_RUNTIMES_DIR) push(process.env.AKRON_USER_RUNTIMES_DIR);
  if (process.env.AUTOBOT_HOME) push(path.join(process.env.AUTOBOT_HOME, 'runtimes'));
  if (process.env.AKRON_ISOLATE_RUNTIMES !== '1') {
    // Only inside Electron: under plain Node (the `akron` CLI) require('electron') is the npm
    // package, which may download Electron and print "Downloading Electron binary..." on stdout,
    // breaking `akron -p --json` (the 1.7.47 Linux release run failed this way).
    if (require('./app-host').inAppMain()) {
      try {
        const electron = require('electron');
        if (electron && electron.app && typeof electron.app.getPath === 'function') {
          push(path.join(electron.app.getPath('userData'), 'runtimes'));
        }
      } catch (_) {}
    }
    const home = os.homedir();
    if (process.platform === 'darwin') {
      push(path.join(home, 'Library', 'Application Support', 'Akron Code', 'runtimes'));
      push(path.join(home, 'Library', 'Application Support', 'akronbot', 'runtimes'));
    } else if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
      push(path.join(appData, 'Akron Code', 'runtimes'));
      push(path.join(appData, 'akronbot', 'runtimes'));
    } else {
      const cfg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
      push(path.join(cfg, 'Akron Code', 'runtimes'));
      push(path.join(cfg, 'akronbot', 'runtimes'));
    }
    push(path.join(home, '.autobot', 'runtimes'));
  }
  return out;
}

function resolveUserDataRuntime(cliId, binNames, opts = {}) {
  if (!cliId) return '';
  const isWin = process.platform === 'win32';
  const found = [];
  for (const root of candidateUserRuntimesDirs(opts)) {
    const cliRoot = path.join(root, cliId);
    if (!fs.existsSync(cliRoot)) continue;
    const versionDirs = [];
    const curLink = path.join(cliRoot, 'current');
    try {
      const linkTarget = fs.readlinkSync(curLink);
      const absTarget = path.isAbsolute(linkTarget) ? linkTarget : path.join(cliRoot, linkTarget);
      if (fs.existsSync(absTarget) && fs.statSync(absTarget).isDirectory()) versionDirs.push(absTarget);
    } catch (_) {
      try {
        if (fs.existsSync(curLink) && fs.statSync(curLink).isDirectory()) versionDirs.push(curLink);
      } catch (__) {}
    }
    const ptrFile = path.join(cliRoot, 'current.ptr');
    try {
      if (fs.existsSync(ptrFile)) {
        const ptrVal = fs.readFileSync(ptrFile, 'utf8').trim();
        if (ptrVal) {
          const absPtr = path.isAbsolute(ptrVal) ? ptrVal : path.join(cliRoot, ptrVal);
          if (fs.existsSync(absPtr) && fs.statSync(absPtr).isDirectory() && !versionDirs.includes(absPtr)) {
            versionDirs.push(absPtr);
          }
        }
      }
    } catch (_) {}

    for (const vDir of versionDirs) {
      for (const bn of binNames) {
        const exts = isWin && !/\.(exe|cmd|bat)$/i.test(bn) ? ['.exe', '.cmd', ''] : [''];
        for (const ext of exts) {
          const cand = path.join(vDir, 'bin', bn + ext);
          try {
            if (fs.existsSync(cand) && fs.statSync(cand).isFile()) { found.push({ bin: cand, version: runtimeDirVersion(vDir) }); break; }
          } catch (_) {}
        }
      }
    }
  }
  // Several runtimes folders can hold a copy (an older Akron used ~/.autobot):
  // run the newest, never simply the first one found.
  found.sort((x, y) => require('./runtimes').compareVersions(y.version, x.version));
  return found.length ? found[0].bin : '';
}

function runtimeDirVersion(vDir) {
  try { const v = fs.readFileSync(path.join(vDir, 'VERSION'), 'utf8').trim(); if (v) return v; } catch (_) {}
  return path.basename(vDir);
}

function resolveBundledRuntime(cliId, binNames) {
  const isWin = process.platform === 'win32';
  const roots = [
    process.resourcesPath ? path.join(process.resourcesPath, 'runtimes') : '',
    path.join(require('./paths').sourceVendor(), 'runtimes'),
  ].filter(Boolean);
  for (const r of roots) {
    for (const bn of binNames) {
      const exts = isWin && !/\.(exe|cmd|bat)$/i.test(bn) ? ['.exe', '.cmd', ''] : [''];
      for (const ext of exts) {
        const cand = path.join(r, cliId, 'bin', bn + ext);
        try {
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
        } catch (_) {}
      }
    }
  }
  return '';
}

/** The program of this provider that a turn starts. For Codex the newest one on this computer (codex-newest.js). */
async function resolveCliBinary(provider, opts = {}) {
  const found = await firstCliBinary(provider, opts);
  if ((found.kind !== 'chatgpt' && found.kind !== 'codex') || found.source === 'custom') return found;
  if (process.env.AKRON_ISOLATE_RUNTIMES === '1' && !opts.editorHome) return found; // tests: only what the test made
  try { return await require('./codex-newest').newestCodex(found, { home: opts.editorHome }); } catch (_) { return found; }
}

async function firstCliBinary(provider, opts = {}) {
  const kind = providerKind(provider);
  const def = CLI_DEFS[kind] || { cliId: String((provider && provider.cliId) || ''), bins: [] };
  let preferredBin = String((provider && provider.cliBin) || '').trim();
  if ((kind === 'antigravity' || kind === 'agy' || kind === 'google') && path.basename(preferredBin).toLowerCase().startsWith('gemini')) {
    preferredBin = '';
  }
  const useCache = !opts.runtimes && !opts.resolveBin && !opts.userRuntimesDir && !opts.bypassCache;
  const cacheKey = `${kind}|${def.cliId || ''}|${preferredBin}|${process.env.AKRON_ISOLATE_RUNTIMES === '1' ? 'iso' : 'std'}`;
  if (useCache) {
    const cached = _binCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts) < BIN_CACHE_TTL_MS && (!cached.val.bin || cached.val.source === 'missing' || fs.existsSync(cached.val.bin))) {
      return cached.val;
    }
  }
  const cacheAndReturn = (val) => {
    if (useCache && val && val.bin && val.source !== 'missing') {
      _binCache.set(cacheKey, { ts: Date.now(), val });
    }
    return val;
  };
  const candidates = preferredBin && !preferredBin.includes('/') && !preferredBin.includes('\\')
    ? [preferredBin, ...def.bins.filter((b) => b !== preferredBin)]
    : (preferredBin ? [path.basename(preferredBin), ...def.bins.filter((b) => b !== path.basename(preferredBin))] : [...def.bins]);
  const cliIds = [def.cliId, ...((def && Array.isArray(def.fallbackCliIds)) ? def.fallbackCliIds : [])].filter(Boolean);
  const primaryCliId = cliIds[0] || def.cliId || '';

  if (typeof opts.resolveBin === 'function') {
    const custom = await opts.resolveBin({ kind, cliId: primaryCliId, bins: candidates, provider });
    if (custom) return { kind, bin: custom, cliId: primaryCliId, source: 'custom' };
  }

  // Only honor an explicit full cliBin path immediately when it is NOT a bundled seed path
  // (stale bundled paths passed from old sessions must never shadow self-updated userData copies).
  if (preferredBin && (preferredBin.includes('/') || preferredBin.includes('\\')) && !isBundledSeedPath(preferredBin) && fs.existsSync(preferredBin)) {
    return cacheAndReturn({ kind, bin: preferredBin, cliId: primaryCliId, source: 'explicit' });
  }

  const binsForCid = (cid) => {
    if (cid === 'antigravity-cli') return ['agy', 'antigravity'];
    if (cid === 'gemini-cli') return ['gemini'];
    return candidates;
  };

  // Resolve each cliId in priority order across ALL tiers (self-updated -> userData -> bundled -> PATH)
  // before falling back to any secondary cliId (so antigravity-cli `agy` always beats legacy gemini-cli).
  const rt = opts.runtimes || getDefaultRuntimes();
  for (const cid of cliIds) {
    const cBins = binsForCid(cid);
    let rtBundled = null;
    if (rt && typeof rt.resolve === 'function') {
      try {
        const r = await rt.resolve(cid);
        if (r && r.source === 'installed' && r.bin && fs.existsSync(r.bin)) {
          return cacheAndReturn({ kind, bin: r.bin, cliId: cid, source: 'installed', version: r.version || '' });
        }
        if (r && r.bin && fs.existsSync(r.bin)) rtBundled = { ...r, cliId: cid };
      } catch (_) {}
    }

    const userDataBin = resolveUserDataRuntime(cid, cBins, opts);
    const userDataVer = userDataBin ? runtimeDirVersion(path.dirname(path.dirname(userDataBin))) : '';
    const bundledNewer = rtBundled && rtBundled.version && require('./runtimes').compareVersions(rtBundled.version, userDataVer) > 0;
    if (userDataBin && !bundledNewer) {
      return cacheAndReturn({ kind, bin: userDataBin, cliId: cid, source: 'installed', version: userDataVer });
    }

    if (process.env.AKRON_ISOLATE_RUNTIMES === '1') {
      for (const bn of cBins) {
        const hit = whichOnPath(bn);
        if (hit) return cacheAndReturn({ kind, bin: hit, cliId: cid, source: 'system' });
      }
    }

    if (rtBundled && rtBundled.bin && fs.existsSync(rtBundled.bin)) {
      return cacheAndReturn({ kind, bin: rtBundled.bin, cliId: cid, source: rtBundled.source || 'bundled', version: rtBundled.version || '' });
    }

    const bundled = resolveBundledRuntime(cid, cBins);
    if (bundled) return cacheAndReturn({ kind, bin: bundled, cliId: cid, source: 'bundled' });

    for (const bn of cBins) {
      const hit = whichOnPath(bn);
      if (hit) return cacheAndReturn({ kind, bin: hit, cliId: cid, source: 'system' });
    }
  }

  // Explicit bundled seed fallback or remaining candidates on PATH
  if (preferredBin && (preferredBin.includes('/') || preferredBin.includes('\\')) && fs.existsSync(preferredBin)) {
    return cacheAndReturn({ kind, bin: preferredBin, cliId: primaryCliId, source: 'bundled' });
  }
  for (const bn of candidates) {
    const hit = whichOnPath(bn);
    if (hit) return cacheAndReturn({ kind, bin: hit, cliId: primaryCliId, source: 'system' });
  }
  return { kind, bin: candidates[0] || '', cliId: primaryCliId, source: 'missing' };
}

// Item 92 F7 (5 Dec 2026, round 11): in a Claude Code turn a bare `Skill` is the CLI's own tool, which
// does not know Akron's skills, so "use the Akron Browser Bot" began with "Unknown skill: akron-browser-bot".
// Akron's Skill reaches Claude Code through its MCP server as mcp__akron__Skill, and only when the turn's
// words ask for skills (tool-bridge groups), so the note also says to carry on without it.
const AKRON_SKILL_NOTE = 'Akron\'s skills (akron-browser-bot and the others named here) load only through `mcp__akron__Skill`; Claude Code\'s own Skill tool does not know them. When `mcp__akron__Skill` is not in your tools this turn, go ahead with the tools you have.';
function claudeSkillToolNames(text) {
  const s = String(text || '');
  if (!/`Skill[`(]/.test(s)) return s;
  return s.replace(/`Skill(?=[`(])/g, '`mcp__akron__Skill') + '\n\n' + AKRON_SKILL_NOTE;
}

function formatMessagesPrompt(messages) {
  const sysParts = [];
  const convo = [];
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    const content = typeof m.content === 'string'
      ? m.content
      : (Array.isArray(m.content) ? m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n') : '');
    if (!content.trim()) continue;
    if (m.role === 'system' || m.role === 'developer') {
      sysParts.push(content.trim());
    } else if (m.role === 'user') {
      convo.push({ role: 'user', content });
    } else if (m.role === 'assistant') {
      convo.push({ role: 'assistant', content });
    }
  }
  const lastUserIdx = convo.map((c) => c.role).lastIndexOf('user');
  let prompt = '';
  if (convo.length <= 1) {
    prompt = (convo[0] && convo[0].content) || '';
  } else {
    const prior = convo.slice(0, Math.max(0, lastUserIdx)).map((c) => `${c.role === 'user' ? 'User' : 'Assistant'}: ${c.content}`).join('\n\n');
    const latest = (lastUserIdx >= 0 ? convo[lastUserIdx].content : convo[convo.length - 1].content) || '';
    prompt = prior ? `Previous conversation context:\n${prior}\n\nCurrent request:\n${latest}` : latest;
  }
  return { systemPrompt: capSystemPrompt(sysParts.join('\n\n')), prompt };
}

const CLI_SYSTEM_PROMPT_CAP = 12000;
// A teammate's instructions and memory come last in Akron's prompt. On a full turn the prompt is
// longer than the cap, and the cut took the whole teammate block with it: the CLI answered as
// plain Akron and saved the teammate's lesson in Akron's shared memory (hand test F19, 4 Dec).
function capSystemPrompt(full) {
  // What the user attached with @-mentions and this turn's project rules are sent whole (each is capped
  // where it is built: turn-mentions.js, live-rules.js); the cap applies to the rest.
  const mt = require('./mention-tokens');
  const kept = mt.turnBlocks(full);
  if (kept.length) return `${capSystemPromptBase(mt.withoutTurnBlocks(full))}\n\n${kept.join('\n\n')}`;
  return capSystemPromptBase(full);
}
function capSystemPromptBase(full) {
  if (full.length <= CLI_SYSTEM_PROMPT_CAP) return full;
  const mate = /<teammate name="[^"]*">[\s\S]*?<\/teammate>/.exec(full);
  if (!mate) return full.slice(0, CLI_SYSTEM_PROMPT_CAP);
  const rest = (full.slice(0, mate.index) + full.slice(mate.index + mate[0].length)).trim();
  const room = Math.max(0, CLI_SYSTEM_PROMPT_CAP - mate[0].length - 2);
  return room ? `${rest.slice(0, room)}\n\n${mate[0]}` : mate[0];
}

/** Akron mode → the mode a CLI runs in. "Always allow everything" makes it bypass (plan stays plan). */
function cliPermissionFor(mode, alwaysAllow) {
  const m = String(mode || 'auto');
  return alwaysAllow && m !== 'plan' ? 'bypass' : m;
}

function mapPermissionMode(kind, permissions) {
  const perm = String(permissions || 'auto').toLowerCase();
  if (kind === 'claude') {
    if (perm === 'plan') return 'plan';
    if (perm === 'bypass') return 'bypassPermissions';
    if (perm === 'acceptEdits' || perm === 'acceptedits') return 'acceptEdits';
    if (perm === 'ask' || perm === 'default') return 'default';
    return 'auto';
  }
  if (kind === 'chatgpt' || kind === 'codex') {
    if (perm === 'plan') return 'read-only';
    if (perm === 'bypass') return 'danger-full-access';
    return 'workspace-write';
  }
  if (kind === 'grok') {
    if (perm === 'plan') return 'plan';
    if (perm === 'bypass') return 'bypassPermissions';
    if (perm === 'ask') return 'default';
    return 'auto';
  }
  if (kind === 'antigravity' || kind === 'gemini' || kind === 'google') {
    if (perm === 'plan') return 'plan';
    if (perm === 'bypass') return 'yolo';
    return 'auto_edit';
  }
  if (kind === 'kimi' || kind === 'moonshot' || kind === 'kimi-code') {
    if (perm === 'plan') return 'plan';
    if (perm === 'acceptEdits' || perm === 'acceptedits') return 'yolo';
    return 'auto';
  }
  return 'auto';
}

// Hunt 44: Copilot ran with --yolo in every mode but Plan, so Ask first ran every tool unasked.
// --yolo now only in Auto / Full access; Accept edits allows file writes only; Ask first allows nothing
// that needs approval (headless Copilot declines it; on ACP Akron answers its permission request).
function copilotPermissionArgs(permissions) {
  const p = String(permissions || 'auto').toLowerCase();
  if (p === 'plan') return ['--plan'];
  if (p === 'bypass' || p === 'auto') return ['--yolo'];
  if (p === 'acceptedits') return ['--allow-tool', 'write'];
  return [];
}
/** ACP `session/request_permission` reply for a Copilot turn (Copilot cannot route it to Akron's card). */
function copilotAcpPermissionReply(params, permissions) {
  const p = String(permissions || 'auto').toLowerCase();
  const opts = Array.isArray(params && params.options) ? params.options : [];
  const kind = String((params && params.toolCall && params.toolCall.kind) || '').toLowerCase();
  const allow = p === 'bypass' || p === 'auto' || (p === 'acceptedits' && kind === 'edit');
  const pick = opts.find((o) => o && String(o.kind || '') === (allow ? 'allow_once' : 'reject_once'))
    || opts.find((o) => o && String(o.kind || '').startsWith(allow ? 'allow' : 'reject'));
  return pick && pick.optionId != null
    ? { outcome: { outcome: 'selected', optionId: pick.optionId }, allowed: String(pick.kind || '').startsWith('allow') }
    : { outcome: { outcome: 'cancelled' }, allowed: false };
}
// Hunt 44: Codex (approvals "never"), Kimi (--auto / print mode) and Gemini CLI (auto_edit) cannot route
// a tool approval to Akron, so in Ask first / Accept edits the user is told at the start of the turn.
function cliNoAskNotice(kind, bin, permissions) {
  const p = String(permissions || 'auto').toLowerCase();
  if (!['ask', 'default', 'manual', 'acceptedits'].includes(p)) return '';
  const b = path.basename(String(bin || '')).toLowerCase();
  const k = String(kind || '');
  if (k === 'copilot') return `Copilot cannot ask before each tool, so in this mode Akron declines its tools that need approval${p === 'acceptedits' ? ' (file edits are allowed)' : ''}.`;
  let name = '';
  if (k === 'codex' || k === 'chatgpt') name = 'Codex';
  else if (k === 'kimi' || k === 'moonshot' || k === 'kimi-code') name = 'Kimi';
  else if (b.startsWith('gemini') && k !== 'claude') name = 'Gemini CLI';
  return name ? `${name} cannot ask before each tool; it will run tools without asking in this mode.` : '';
}

function normalizeAgyModelSlug(model, reasoningLevel) {
  const m = String(model || '').trim();
  if (!m) return '';
  const low = m.toLowerCase();
  const rlRaw = String(reasoningLevel || '').toLowerCase().trim();
  const effort3 = ['low', 'medium', 'high'].includes(rlRaw) ? rlRaw : 'high';
  const effort4 = ['low', 'medium', 'high', 'xhigh'].includes(rlRaw) ? rlRaw : 'high';
  if (low === 'gemini-4-orchestrator' || low === 'orchestrator') return 'gemini-pro-orchestrator-neon';
  if (low === 'gemini-4-orchestrator-carbon') return 'gemini-pro-orchestrator';
  if (low === 'gemini-4-orchestrator-argon') return 'gemini-pro-orchestrator-argon';
  if (/^gemini-pro-orchestrator(?:-(?:neon|argon))?$/i.test(low)) return low;
  if (low === 'gemini-4-carbon' || low === 'gemini-4-carbon-xhigh') return `gemini-4-carbon-${effort3}`;
  if (low === 'gemini-4-argon' || low === 'gemini-4-argon-xhigh') return `gemini-4-argon-${effort3}`;
  if (low === 'gemini-4-neon') return `gemini-4-neon-${effort4}`;
  if (low === 'gemini-4-hydrogen') return `gemini-4-hydrogen-${effort4}`;
  if (low === 'gemini-4-hydrogen-sonar' || low === 'gemini-4-hydrogen-tiered-high') return 'gemini-4-hydrogen-high';
  if (low === 'gemini-4-hydrogen-tiered-xhigh') return 'gemini-4-hydrogen-xhigh';
  if (low === 'gemini-3.8-flash-tiered') return 'gemini-3.8-flash-high';
  if (low === 'gemini-flash-worker-agy') return 'gemini-3.8-flash-low';
  if (/^gemini-4-(?:carbon|argon|neon|hydrogen)-(?:low|medium|high|xhigh)$/i.test(low)) return low;
  if (/^gemini-3\.8-flash-(?:low|medium|high)$/i.test(low)) return low;
  if (/^gemini-3\.1-pro-preview$/i.test(low)) return 'gemini-4-carbon-high';
  if (/^gemini-(?:2\.5|3(?:\.[158])?)-flash/i.test(low)) return 'gemini-3.8-flash-high';
  if (/^gemini-2\.5-pro$/i.test(low) || /^gemini-(?:2\.5|3(?:\.[15])?)\b/i.test(low)) {
    return /flash/i.test(low) ? 'gemini-3.8-flash-high' : 'gemini-4-neon-high';
  }
  return m;
}

function normalizeKimiModelSlug(model) {
  const m = String(model || '').trim();
  if (!m) return '';
  if (m.includes('/')) return m;
  const low = m.toLowerCase();
  if (low === 'kimi-k3.1-pro') return 'kimi-code/k3.1-pro';
  if (low === 'kimi-k3') return 'kimi-code/k3';
  if (low === 'kimi-k3-256k') return 'kimi-code/k3-256k';
  if (low === 'kimi-k3.1-pro-highspeed') return 'kimi-code/k3.1-pro-highspeed';
  if (low === 'kimi-k2.7-highspeed' || low === 'kimi-for-coding-highspeed') return 'kimi-code/kimi-for-coding-highspeed';
  if (low === 'kimi-k2.8' || low === 'kimi-k2.6' || low === 'kimi-k2.5' || low === 'kimi-for-coding') return 'kimi-code/kimi-for-coding';
  return m;
}

function normalizeCopilotModelSlug(model) {
  const m = String(model || '').trim();
  if (!m) return 'auto';
  const low = m.toLowerCase();
  if (low === 'copilot-auto' || low === 'auto') return 'auto';
  if (low === 'copilot-claude-opus-4-6') return 'claude-opus-4.6';
  if (low === 'copilot-claude-sonnet-4-5') return 'claude-sonnet-4.5';
  if (low === 'copilot-gpt-5-4') return 'gpt-5.4';
  if (low === 'copilot-gpt-5') return 'gpt-5';
  if (low === 'copilot-gemini-3-1-pro') return 'gemini-3.1-pro';
  if (low.startsWith('copilot-')) return m.slice('copilot-'.length);
  return m;
}

function getCopilotMcpFlags(prompt = '', opts = {}) {
  const args = ['--no-auto-update'];
  const pText = String(prompt || '');
  const needsGhMcp = /\b(pull request|github issue|gh pr|gh issue|actions workflow|octokit)\b/i.test(pText);
  if (!needsGhMcp && opts.disableBuiltinMcps !== false) {
    args.push('--disable-builtin-mcps');
  }
  const needsRea = reaWanted(pText);
  try {
    const cfgPath = opts.copilotMcpConfig || path.join(os.homedir(), '.copilot', 'mcp-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const servers = parsed && parsed.mcpServers && typeof parsed.mcpServers === 'object' ? Object.keys(parsed.mcpServers) : [];
      for (const sName of servers) {
        if (sName === 'rea' && needsRea) continue;
        args.push('--disable-mcp-server', sName);
      }
    }
  } catch (_) {}
  return args;
}

function ensureGeminiTrustedFolder(folderPath, opts = {}) {
  try {
    const rawFolder = String(folderPath || '').trim();
    if (!rawFolder) return false;
    const home = opts.homeDir || process.env.GEMINI_CLI_HOME || os.homedir();
    const geminiDir = path.join(home, '.gemini');
    const trustFile = path.join(geminiDir, 'trustedFolders.json');
    // Hunt 44: a file that did not parse was rewritten with only this folder, so the user's other
    // trusted folders were lost. Comments and trailing commas are read (tool-bridge.parseJsonLoose);
    // anything still unreadable, or not an object, is left exactly as it is.
    let cur = {};
    if (fs.existsSync(trustFile)) {
      let parsed;
      try { parsed = require('./tool-bridge').parseJsonLoose(fs.readFileSync(trustFile, 'utf8')); } catch (_) { return false; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
      cur = parsed;
    }
    const targets = new Set([path.resolve(rawFolder)]);
    try { targets.add(fs.realpathSync(rawFolder)); } catch (_) {}
    let changed = false;
    for (const t of targets) {
      if (cur[t] !== 'TRUST_FOLDER') {
        cur[t] = 'TRUST_FOLDER';
        changed = true;
      }
    }
    if (!changed) return true;
    fs.mkdirSync(geminiDir, { recursive: true });
    const tmp = `${trustFile}.${process.pid}.${Date.now().toString(36)}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(cur, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, trustFile); // atomic: a crash never leaves a half-written file
    } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
    return true;
  } catch (_) {
    return false;
  }
}

function stripBenignCliStderr(rawStderr) {
  const lines = String(rawStderr || '').split(/\r?\n/);
  const kept = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (/Approval mode overridden to "default" because the current folder is not trusted/i.test(t)) continue;
    if (/^Loaded cached credentials\.?$/i.test(t)) continue;
    if (/^Fetching available models\.{0,3}$/i.test(t)) continue;
    if (/^YOLO mode is enabled\b/i.test(t)) continue;
    if (/^warning:\s+ignoring unsupported stream/i.test(t)) continue;
    if (/^warning:\s*--mode\s+\S+\s+is not available/i.test(t)) continue;
    if (/^Warning:\s*(?:Basic terminal detected|256-color support not detected)/i.test(t)) continue;
    if (/^Reading additional input from stdin\.{0,3}$/i.test(t)) continue;
    if (/^(?:Changes\s+[+-]\d+\s+[+-]\d+|AI Credits\s+[\d.]+|Tokens\s+↑|Resume\s+copilot\s+--resume=|To authenticate,\s+visit)/i.test(t)) continue;
    if (/^\(node:\d+\)\s*\[DEP\d+\]\s*DeprecationWarning:/i.test(t)) continue;
    if (/^\(Use `node --trace-deprecation/i.test(t)) continue;
    if (/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+(?:WARN|INFO)\s+/i.test(t)) continue;
    if (opencodeCli.isBenignStderrLine(t)) continue;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

// The thinking level picked in the composer, as Claude Code and Codex take it (Hunt 61: both ran at their
// default whatever was picked). Quick turns keep their own low effort.
function pickedEffort(provider, allowed) {
  if (!provider || provider._disableThinking) return '';
  const rl = String(provider.reasoningLevel || '').toLowerCase();
  if (allowed.includes(rl)) return rl;
  return rl === 'max' && allowed.includes('xhigh') ? 'xhigh' : '';
}
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh'];

function buildCliInvocation(kind, provider, prompt, systemPrompt, opts = {}) {
  const model = String((provider && provider.model) || '').trim();
  const cwd = opts.cwd || process.cwd();
  const isSingleTurn = opts.singleTurn === true;
  const binName = path.basename(String(opts.bin || '')).toLowerCase();

  if (kind === 'claude') {
    const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
    if (model && !opts.omitModel) args.push('--model', model);
    const effort = !isSingleTurn && !opts.fastTurn && !opts.leanTurn && !opts.omitModel ? pickedEffort(provider, CLAUDE_EFFORTS) : '';
    if (effort) args.push('--effort', effort);
    if (isSingleTurn) args.push('--max-turns', '1');
    // A cap on tool rounds (the team planner). Before 2 Dec 2026 the planner's
    // "8 steps" never reached the CLI, so planning a small notes app could run
    // round after round of reads: 175K tokens before any worker started.
    else if (Number(opts.maxTurns) > 0) args.push('--max-turns', String(Math.floor(Number(opts.maxTurns))));
    if (opts.leanTurn) {
      // A greeting: Akron's few lines REPLACE Claude Code's own instructions and
      // its built-in tools are off. Measured on "hi": about 22,700 tokens with
      // the defaults, 656 like this.
      if (systemPrompt) args.push('--system-prompt', systemPrompt);
      args.push('--tools', '');
    } else if (systemPrompt && opts.workerTurn && (process.env.AKRON_FULL_WORKER_PROMPT !== '1' || opts.workerTurn === 'swoopdive')) {
      // A team worker or the planner: Akron's short instructions REPLACE Claude
      // Code's own (its file and shell tools stay). Measured on 2 Dec 2026 with
      // the same isolated setup: about 5.6K tokens a step instead of 11K, 35%
      // cheaper on a small job, more on long ones.
      args.push('--system-prompt', systemPrompt);
    } else if (systemPrompt) {
      args.push('--append-system-prompt', systemPrompt);
    }
    // A team worker codes: it gets Claude Code's file and shell tools only. The
    // rest (sub-agents, web, notebooks, todo lists…) were thousands of tokens of
    // definitions on every step of every worker.
    // One turn with no tools allowed (a plan for an empty folder): no tool
    // definitions at all, or a tool call would end the single turn empty.
    // A remote environment (remote-turn.js): none of Claude Code's own tools, which
    // act on this computer; the remote_* bridge tools work on the remote host.
    if (opts.remote && !opts.leanTurn) args.push('--tools', '');
    // A chat with the SwoopDive button on: none of them either, only a look at a picture the user attached.
    else if (opts.workerTurn === 'swoopdive' && !opts.leanTurn) args.push('--tools', opts.hasPictures ? 'Read' : '');
    else if (opts.workerTurn && !opts.leanTurn) args.push('--tools', isSingleTurn && opts.noTools ? '' : opts.workerTurn === 'planner' ? CLAUDE_PLANNER_TOOLS : opts.workerTurn === 'reasoner' ? CLAUDE_REASONER_TOOLS : opts.workerTurn === 'solo' ? (opts.soloRead ? CLAUDE_READ_TOOLS : CLAUDE_SOLO_TOOLS) : CLAUDE_WORKER_TOOLS);
    const pm = mapPermissionMode('claude', opts.permissions);
    if (pm === 'bypassPermissions') {
      args.push('--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions');
    } else if (pm) {
      args.push('--permission-mode', pm);
    }
    if (!opts.remote) args.push(...require('./extra-folders').args(cwd));
    if (opts.noSessionPersistence !== false) args.push('--no-session-persistence');
    args.push(claudeDisallowedArg(), CLAUDE_CLI_ALLOW_AKRON_BRIDGE);
    return args;
  }

  if (kind === 'chatgpt' || kind === 'codex') {
    const tb = require('./tool-bridge');
    const args = ['exec', '--json', '--skip-git-repo-check', '-C', cwd, ...require('./extra-folders').args(cwd), ...tb.codexMcpArgs(undefined, undefined, [...tb.optInGroupsFor(prompt), ...(isSingleTurn || opts.leanTurn ? [] : ['plan'])], opts.convId)];
    if (model && !opts.omitModel) args.push('-m', model);
    const effort = !isSingleTurn && !opts.fastTurn && !opts.leanTurn && !opts.omitModel ? pickedEffort(provider, CODEX_EFFORTS) : '';
    if (effort) args.push('-c', `model_reasoning_effort=${effort}`);
    const sb = mapPermissionMode('codex', opts.permissions);
    if (sb === 'danger-full-access') args.push('--dangerously-bypass-approvals-and-sandbox');
    else args.push('-s', sb);
    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
    args.push(fullPrompt);
    return args;
  }

  if (kind === 'grok') {
    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
    const args = ['-p', fullPrompt, '--output-format', 'streaming-json', '--cwd', cwd];
    if (model && !opts.omitModel) args.push('-m', model);
    if (isSingleTurn) args.push('--max-turns', '1');
    args.push('--permission-mode', mapPermissionMode('grok', opts.permissions));
    const rl = String((provider && provider.reasoningLevel) || '').toLowerCase();
    if (['low', 'medium', 'high'].includes(rl)) args.push('--reasoning-effort', rl);
    return args;
  }

  if (kind === 'kimi' || kind === 'moonshot' || kind === 'kimi-code') {
    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
    const args = ['-p', fullPrompt, '--output-format', 'stream-json', '--add-dir', cwd, ...require('./extra-folders').args(cwd)];
    if (model && !opts.omitModel) args.push('-m', model);
    const kPerm = mapPermissionMode('kimi', opts.permissions);
    if (kPerm === 'plan') args.push('--plan');
    else if (kPerm === 'yolo') args.push('-y');
    else args.push('--auto');
    return args;
  }

  if (kind === 'copilot') {
    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
    // Gate MCP servers on what the user typed, not on the system prompt (which describes REA on every turn).
    const args = ['-p', fullPrompt, '--output-format', 'json', '--no-color', '-C', cwd, ...getCopilotMcpFlags(prompt)];
    const cModel = normalizeCopilotModelSlug(model);
    if (cModel && !opts.omitModel) args.push('--model', cModel);
    args.push(...copilotPermissionArgs(opts.permissions));
    const rl = String((provider && provider.reasoningLevel) || '').toLowerCase();
    if (['low', 'medium', 'high', 'xhigh', 'max'].includes(rl)) args.push('--reasoning-effort', rl);
    return args;
  }

  if (kind === 'cursor') {
    let autoReview = true;
    try { autoReview = require('./store').getFeatures().autoReview !== false; } catch (_) {}
    return cursorCli.buildArgs({ prompt, systemPrompt, model, cwd, permissions: opts.permissions, omitModel: opts.omitModel, autoReview });
  }

  if (kind === 'opencode') {
    // Item 64: `opencode run --format json --standalone` (opencode-cli.js); OpenCode runs in the
    // spawn's cwd (it has no folder flag for `run`). A resumed session gets only the new message.
    return opencodeCli.buildArgs({ prompt, systemPrompt, model, permissions: opts.permissions, omitModel: opts.omitModel, sessionId: opts.resumeSessionId || '' });
  }

  if (kind === 'zcode') {
    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
    const args = ['-p', fullPrompt];
    if (model && !opts.omitModel) args.push('-m', model);
    return args;
  }

  // Antigravity CLI (`agy`) vs Gemini CLI (`gemini`)
  const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
  const useAgy = binName.startsWith('agy') || binName.startsWith('antigravity') || (!binName && (kind === 'agy' || kind === 'antigravity'));
  if (useAgy) {
    const args = ['-p', fullPrompt, '--output-format', 'stream-json', '--add-dir', cwd, ...require('./extra-folders').args(cwd)];
    const agyModel = model ? normalizeAgyModelSlug(model, provider && provider.reasoningLevel) : '';
    if (agyModel && !opts.omitModel) args.push('--model', agyModel);
    if (isSingleTurn || opts.fastTurn) args.push('--disable-slash-commands');
    const perm = String(opts.permissions || 'auto').toLowerCase();
    if (perm === 'bypass' || perm === 'auto') args.push('--dangerously-skip-permissions');
    else if (perm === 'plan') args.push('--mode', 'plan');
    else if (perm === 'acceptedits') args.push('--mode', 'accept-edits');
    args.push(...require('./tool-bridge').agyBridgeSettingsArgs());
    const rl = String((provider && provider.reasoningLevel) || '').toLowerCase();
    // agy slugs like `claude-opus-5-5-low` already carry the effort, and agy
    // rejects `--effort` next to them ("conflicts with --effort").
    if (['low', 'medium', 'high', 'xhigh', 'max'].includes(rl) && !/orchestrator/i.test(agyModel)
      && !/-(?:low|medium|high|xhigh|max)$/i.test(agyModel)) {
      args.push('--effort', rl);
    }
    return args;
  }

  const args = ['-p', fullPrompt, '-o', 'stream-json', '--skip-trust'];
  if (model && !opts.omitModel) args.push('-m', model);
  args.push('--approval-mode', mapPermissionMode('antigravity', opts.permissions));
  return args;
}

// Stop a CLI and everything it started (MCP servers, node helpers). Real
// children go through lifecycle.killTree (process tree + SIGKILL escalation
// that actually fires; `child.killed` is true once SIGTERM is *sent*, so the
// old `if (!child.killed) SIGKILL` never ran). Test doubles just get .kill().
function killChildTree(child) {
  if (!child) return;
  if (child instanceof ChildProcess && Number(child.pid) > 0) {
    lifecycle.killTree(child, { graceMs: 250 });
    return;
  }
  try { child.kill('SIGTERM'); } catch (_) {}
}

// Tripwires for a CLI's own edits (tripwires.js): the CLI's tool result cannot be
// changed, so the user sees a notice in the chat instead.
function noteTripwire(emitEvt, filePath, args) {
  try {
    const a = args && typeof args === 'object' ? args : {};
    let before = ''; let after = '';
    if (typeof a.content === 'string') after = a.content;
    else if (Array.isArray(a.edits)) { before = a.edits.map((e) => (e && e.old_string) || '').join('\n'); after = a.edits.map((e) => (e && e.new_string) || '').join('\n'); }
    else if (typeof a.new_string === 'string') { before = String(a.old_string || ''); after = a.new_string; }
    else return;
    const f = require('./tripwires').scan(filePath, before, after);
    if (f.length) emitEvt({ type: 'notice', text: `Tripwire in ${path.basename(filePath)}: this edit ${f.map((x) => x.what).join('; ')}. Check that it was asked for.` });
  } catch (_) {}
}

function extractFileEditPath(name, args) {
  const lowName = String(name || '').toLowerCase();
  if (!args || typeof args !== 'object') return '';
  if (/^(write|edit|multiedit|applypatch|notebookedit|file_edit|fileedit|patch|write_to_file|replace_file_content|multi_replace_file_content)/.test(lowName)) {
    return String(args.file_path || args.TargetFile || args.path || args.target_file || args.file || '');
  }
  return '';
}

// A CLI's usage record, kept whole. Claude reports the uncached tail in
// `input_tokens` and the rest in the cache counters; keeping only the first
// showed a 20,000-token turn as "2 tokens", so Akron fell back to an estimate
// that had nothing to do with what was really sent.
function cliUsageFrom(u, contextTokens = 0) {
  const n = (v) => Number(v) || 0;
  const x = u && typeof u === 'object' ? u : {};
  // The prompt size of the LAST model call, the only figure a context window can
  // be compared with. The totals above are summed over every step of the turn:
  // on 2 Dec 2026 a 15-minute Orbital build showed "Almost out of room, 102% of
  // the window used" when the real context was about 150K of 1M.
  const iters = Array.isArray(x.iterations) ? x.iterations : [];
  const lastIt = iters.length ? iters[iters.length - 1] : null;
  const ctx = n(contextTokens) || (lastIt ? n(lastIt.input_tokens) + n(lastIt.cache_read_input_tokens) + n(lastIt.cache_creation_input_tokens) : 0);
  const cacheRead = n(x.cache_read_input_tokens);
  const cacheCreate = n(x.cache_creation_input_tokens);
  const inTok = n(x.input_tokens || x.prompt_tokens);
  const outTok = n(x.output_tokens || x.completion_tokens);
  return {
    input_tokens: inTok,
    output_tokens: outTok,
    ...(cacheRead ? { cache_read_input_tokens: cacheRead } : {}),
    ...(cacheCreate ? { cache_creation_input_tokens: cacheCreate } : {}),
    total_tokens: n(x.total_tokens) || (inTok + cacheRead + cacheCreate + outTok),
    ...(ctx ? { context_tokens: ctx } : {}),
  };
}

// The turn's real usage. Akron ends a Claude turn at the model's last message
// (settleAtEndOfTurn) and never reads the CLI's closing summary, so state.usage
// held only that LAST call: a 13-minute Orbital build was saved as 232K tokens
// with 1,169 output tokens (2 Dec 2026). The per-call running sum is the truth
// whenever it is larger. Pure, for tests.
function turnUsageOf(state) {
  const u = state && state.usage ? state.usage : null;
  const live = state && state.live;
  if (!live) return u;
  const open = Object.values(live.open || {});
  const prompt = (live.prompt || 0) + open.reduce((a, o) => a + (o.prompt || 0), 0);
  const cached = (live.cached || 0) + open.reduce((a, o) => a + (o.cached || 0), 0);
  // Cache writes, summed per call like the reads (5 Dec 2026: a one-word run reported 12,979 of
  // them, a 20-minute run 0, because the summed record had no cache_creation_input_tokens).
  const created = (live.created || 0) + open.reduce((a, o) => a + (o.created || 0), 0);
  const completion = (live.completion || 0) + open.reduce((a, o) => a + (o.out || 0), 0);
  const sum = prompt + completion;
  const calls = live.calls || 0;
  if (!sum || (u && (Number(u.total_tokens) || 0) >= sum)) return u && calls ? { ...u, calls } : u;
  return {
    ...(calls ? { calls } : {}),
    // Anthropic style: the uncached tail; normalizeCallUsage adds the two cache counters back.
    input_tokens: Math.max(0, prompt - cached - created),
    output_tokens: completion,
    ...(cached ? { cache_read_input_tokens: cached } : {}),
    ...(created ? { cache_creation_input_tokens: created } : {}),
    total_tokens: sum,
    ...(live.context ? { context_tokens: live.context } : {}),
  };
}

// Running token count of a CLI turn while it works, for the live panel: each
// model call's prompt (with cache) and output, summed; the last top-level
// call's prompt is the context. Pure, for tests.
function noteLiveUsage(state, e, parentId) {
  const n = (v) => Number(v) || 0;
  const live = state.live || (state.live = { prompt: 0, completion: 0, open: {}, context: 0 });
  const key = parentId || 'top';
  if (e.type === 'message_start' && e.message && e.message.usage) {
    const prev = live.open[key];
    if (prev) { live.prompt += prev.prompt; live.completion += prev.out; live.cached = (live.cached || 0) + prev.cached; live.created = (live.created || 0) + (prev.created || 0); }
    live.calls = (live.calls || 0) + 1; // model calls in the turn, sub-agents included
    const u = e.message.usage;
    const prompt = n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens);
    live.open[key] = { prompt, cached: n(u.cache_read_input_tokens), created: n(u.cache_creation_input_tokens), out: n(u.output_tokens) };
    if (!parentId) { live.context = prompt; state.lastContextTokens = prompt; }
  } else if (e.type === 'message_delta' && e.usage && live.open[key]) {
    live.open[key].out = Math.max(live.open[key].out, n(e.usage.output_tokens));
  } else {
    return null;
  }
  const open = Object.values(live.open);
  const prompt = live.prompt + open.reduce((a, o) => a + o.prompt, 0);
  const completion = live.completion + open.reduce((a, o) => a + o.out, 0);
  const cached = (live.cached || 0) + open.reduce((a, o) => a + o.cached, 0);
  // cached_prompt_tokens: the part of the prompt read from cache (about a tenth
  // of the price). Not named cache_read_input_tokens: the context meter adds those.
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, context_tokens: live.context, cached_prompt_tokens: cached };
}

// Record a CLI notice (allowance spent, model refused, API error) on the turn
// state. The close handler turns it into the right kind of error.
function noteCliNotice(state, notice, rawText) {
  if (!notice || !state) return;
  if (notice.kind === 'limit') {
    const prev = state.limitNotice || {};
    // The structured rate_limit_event (when there was one) outranks text parsing.
    state.limitNotice = { ...notice, ...prev, resetAtMs: prev.resetAtMs || notice.resetAtMs || 0, type: prev.type || notice.type || '', text: notice.text || prev.text || '' };
    if (!state.rateLimitError) state.rateLimitError = notice.text || 'CLI usage limit reached';
  } else if (!state.cliError) {
    state.cliError = String(notice.text || rawText || 'CLI returned an error').slice(0, 400);
  }
}

// Item 89: the model a Claude Code sub-agent runs on, said once per Agent call (and again only
// if it changes), keyed by that call's id: its card in Agent Workers shows it.
function noteSubModel(state, emitEvt, parentId, model) {
  const m = String(model || '');
  if (!parentId || !m || m === '<synthetic>') return;
  if (!state.subModels) state.subModels = new Map();
  if (state.subModels.get(parentId) === m) return;
  state.subModels.set(parentId, m);
  emitEvt({ type: 'subagent_model', id: parentId, model: m });
}

// Item 89: what an Agent call's result says of its helper, or null when it is not one.
function subAgentTotals(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  if (!r.agentType && r.totalTokens == null && r.totalToolUseCount == null) return null;
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);
  return { type: r.agentType ? String(r.agentType).slice(0, 40) : '', tokens: n(r.totalTokens), ms: n(r.totalDurationMs), tools: n(r.totalToolUseCount) };
}

// Item 96: the lines a Write or Edit really changed, from Claude Code's own patch (tool_use_result.structuredPatch),
// so a Write over an existing file reads as its real change, not as every line added. A new file has no patch.
function patchLineCounts(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r) || !Array.isArray(r.structuredPatch)) return null;
  if (!r.structuredPatch.length && r.type !== 'update') return null;
  let added = 0;
  let removed = 0;
  let total = 0;
  for (const h of r.structuredPatch) {
    for (const l of (h && Array.isArray(h.lines) ? h.lines : [])) {
      const c = String(l)[0];
      total++;
      if (c === '+') added++;
      else if (c === '-') removed++;
    }
  }
  return { added, removed, total };
}

// Item 96 F2: the patch's hunks too (Review draws them as the real change); left out when they are long.
function patchHunks(r) {
  const c = patchLineCounts(r);
  if (!c || !c.total || c.total > 400) return null;
  return r.structuredPatch.map((h) => ({ oldStart: Number(h.oldStart) || 1, newStart: Number(h.newStart) || 1, lines: (Array.isArray(h.lines) ? h.lines : []).map((l) => String(l).slice(0, 2000)) }));
}

// The CLIs that Akron starts with a JSON output: what they say comes as events, one per line.
const JSON_ENGINES = new Set(['claude', 'codex', 'chatgpt', 'grok', 'kimi', 'moonshot', 'kimi-code']);

// The name a person knows a CLI by, for messages about its process.
const CLI_DISPLAY_NAMES = { claude: 'Claude Code', chatgpt: 'Codex', codex: 'Codex', antigravity: 'Antigravity', agy: 'Antigravity', google: 'Antigravity', gemini: 'Gemini CLI', grok: 'Grok CLI', kimi: 'Kimi Code', moonshot: 'Kimi Code', 'kimi-code': 'Kimi Code', copilot: 'GitHub Copilot CLI', 'github-copilot': 'GitHub Copilot CLI', cursor: 'Cursor Agent', 'cursor-agent': 'Cursor Agent', opencode: 'OpenCode', zcode: 'ZCode' };
function cliDisplayName(kind) { return CLI_DISPLAY_NAMES[String(kind || '')] || `${kind || 'provider'} CLI`; }

/** What a Codex step gave back: a command's output, or the text of an MCP tool's result ("[object Object]" before). */
function codexItemResult(it) {
  if (it.aggregated_output) return String(it.aggregated_output);
  const r = it.result || it.error || '';
  if (typeof r === 'string') return r;
  const texts = (Array.isArray(r.content) ? r.content : []).map((c) => (c && typeof c.text === 'string' ? c.text : '')).filter(Boolean);
  return (texts.join('\n') || (typeof r.message === 'string' ? r.message : '') || JSON.stringify(r)).slice(0, 20000);
}

function parseNdjsonEvent(ev, state, emitEvt, onDelta, onToolDelta) {
  if (!ev || typeof ev !== 'object') return;
  const t = String(ev.type || '');
  const agyEv = String(ev.event || '');

  // Antigravity CLI (`agy`) `--output-format stream-json` NDJSON events (`init`, `step_update`, `result`)
  if (agyEv) {
    if (agyEv === 'init' && ev.init && ev.init.model) {
      state.model = String(ev.init.model);
      return;
    }
    if (agyEv === 'step_update' && ev.step_update && typeof ev.step_update === 'object') {
      const su = ev.step_update;
      if (su.step_type === 'agent_response' && typeof su.text_delta === 'string' && su.text_delta) {
        state.streamedText += su.text_delta;
        onDelta(su.text_delta, false);
        emitEvt({ type: 'text', text: su.text_delta });
      } else if (su.step_type === 'thinking' && typeof su.text_delta === 'string' && su.text_delta) {
        onDelta(su.text_delta, true);
        emitEvt({ type: 'thinking', text: su.text_delta });
      } else if (su.step_type === 'tool' && su.tool_info) {
        const ti = su.tool_info;
        const tName = ti.name || su.tool_name || 'tool';
        const args = ti.parameters || ti.arguments || {};
        const stepId = `agy:${su.step_index != null ? su.step_index : tName}`;
        if (!state.seenToolIds.has(stepId)) {
          state.seenToolIds.add(stepId);
          const filePath = extractFileEditPath(tName, args);
          if (filePath) { emitEvt({ type: 'file_edit', path: filePath, tool: tName }); noteTripwire(emitEvt, filePath, args); }
          emitEvt({ type: 'tool_use', id: stepId, name: tName, args });
          emitEvt({ type: 'tool', id: stepId, name: tName, args });
        }
        if (su.state === 'DONE') {
          const isErr = Boolean(ti.error);
          const resStr = isErr
            ? String((ti.error && ti.error.message) || ti.error || 'tool error')
            : String(ti.output || '');
          emitEvt({ type: 'toolResult', id: stepId, name: tName, result: resStr, isError: isErr });
        }
      }
      if (su.usage && typeof su.usage === 'object') {
        const inTok = Number(su.usage.input_tokens) || 0;
        const outTok = Number(su.usage.output_tokens) || 0;
        state.usage = {
          input_tokens: inTok,
          output_tokens: outTok,
          total_tokens: Number(su.usage.total_tokens) || (inTok + outTok),
        };
      }
      return;
    }
    if (agyEv === 'result' && ev.result && typeof ev.result === 'object') {
      state.resultSeen = true;
      const r = ev.result;
      // "⚠ Individual quota reached. Resets in 2h" arrives as a successful reply.
      const agyNotice = (!r.status || r.status === 'SUCCESS') ? cliNotices.classify(String(r.response || state.streamedText || '').replace(/^[\s\u26a0\ufe0f]+/, '')) : null;
      if (r.status && r.status !== 'SUCCESS') {
        state.cliError = String(r.error || `Antigravity CLI exited with status ${r.status}`);
      } else if (agyNotice && agyNotice.kind === 'limit') {
        // Antigravity meters each model family on its own (provider-gate.js).
        noteCliNotice(state, { ...agyNotice, scope: 'family' }, r.response);
        state.streamedText = '';
      } else {
        state.turnComplete = true;
      }
      if (!state.cliError && !state.rateLimitError && typeof r.response === 'string' && r.response) {
        state.resultText = r.response;
        if (!state.streamedText && !state.finalText) {
          onDelta(r.response, false);
          emitEvt({ type: 'text', text: r.response });
        }
      }
      if (r.usage && typeof r.usage === 'object') {
        const inTok = Number(r.usage.input_tokens) || 0;
        const outTok = Number(r.usage.output_tokens) || 0;
        state.usage = {
          input_tokens: inTok,
          output_tokens: outTok,
          total_tokens: Number(r.usage.total_tokens) || (inTok + outTok),
        };
      }
      return;
    }
  }

  // Grok CLI 1.0.x (`--output-format streaming-json`): text and thoughts as
  // { type, data } strings, ACP-style tool_call / tool_call_update, per-call usage,
  // and { type: 'end' }. Nothing read these, so every Grok turn came back empty
  // (found 2 Dec 2026: "Say hi" got no reply at all).
  if ((t === 'text' || t === 'thought') && typeof ev.data === 'string') {
    if (!ev.data) return;
    if (t === 'thought') { onDelta(ev.data, true); emitEvt({ type: 'thinking', text: ev.data }); return; }
    const piece = state.grokAfterTool && state.streamedText && !/\n\s*$/.test(state.streamedText) ? '\n\n' + ev.data : ev.data;
    state.grokAfterTool = false;
    state.streamedText += piece;
    onDelta(piece, false);
    emitEvt({ type: 'text', text: piece });
    return;
  }
  if (t === 'tool_call' && ev.toolCallId) {
    const id = String(ev.toolCallId);
    const name = String(ev.toolName || ev.title || 'tool');
    const args = ev.rawInput && typeof ev.rawInput === 'object' ? ev.rawInput : {};
    state.grokAfterTool = true;
    if (!state.seenToolIds.has(id)) {
      state.seenToolIds.add(id);
      (state.grokTools || (state.grokTools = new Map())).set(id, name);
      const filePath = extractFileEditPath(name, args);
      if (filePath) { emitEvt({ type: 'file_edit', path: filePath, tool: name }); noteTripwire(emitEvt, filePath, args); }
      emitEvt({ type: 'tool_use', id, name, args });
      emitEvt({ type: 'tool', id, name, args });
    }
    return;
  }
  if (t === 'tool_call_update' && ev.toolCallId) {
    if (ev.status === 'completed' || ev.status === 'failed') {
      const id = String(ev.toolCallId);
      const parts = (Array.isArray(ev.content) ? ev.content : []).map((c) => (c && c.content && typeof c.content.text === 'string' ? c.content.text : '')).filter(Boolean);
      const raw = ev.rawOutput && typeof ev.rawOutput === 'object' && ev.rawOutput.Content && typeof ev.rawOutput.Content.content === 'string' ? ev.rawOutput.Content.content : '';
      emitEvt({ type: 'toolResult', id, name: (state.grokTools && state.grokTools.get(id)) || '', result: (parts.join('\n') || raw).slice(0, 20000), isError: ev.status === 'failed' });
    }
    return;
  }
  // `--max-turns 1`, and a tool took that step (1 Jan 2027: a question with a picture ended with nothing said). one-step.js asks again.
  if (t === 'max_turns_reached') { state.stepUsedUp = true; return; }
  if (t === 'end' && ev.stopReason === 'max_turn_requests') { state.stepUsedUp = true; state.turnComplete = true; }
  if ((t === 'usage' || t === 'end') && ev.usage && typeof ev.usage === 'object' && !ev.message) {
    const u = ev.usage;
    const inTok = Number(u.input_tokens) || 0;
    const outTok = Number(u.output_tokens) || 0;
    state.usage = { input_tokens: inTok, output_tokens: outTok, cache_read_input_tokens: Number(u.cache_read_input_tokens) || 0, total_tokens: inTok + outTok };
    if (t === 'end') state.turnComplete = true;
    return;
  }

  // Plan item 45: Claude Code compacted its session (at 60%, or the user's /compact).
  if (t === 'system' && ev.subtype === 'compact_boundary') {
    const meta = ev.compact_metadata || ev.compactMetadata || {};
    const prev = state.compacted;
    const pre = Number(meta.pre_tokens || meta.preTokens) || 0;
    // A long turn can compact more than once (3 Dec 17:12: 58K, then 46K in one turn).
    state.compacted = { trigger: String(meta.trigger || 'auto'), preTokens: Math.max(pre, prev ? prev.preTokens : 0), times: (prev ? prev.times : 0) + 1 };
    return;
  }

  // Owner, 7 Dec 2026: "so user will not think like anything stuck". Claude Code says when it waits to
  // retry the API or compacts; the activity line shows it instead of a bare "Thinking…".
  if (t === 'system' && ev.subtype === 'api_retry') {
    const wait = Math.round((Number(ev.retry_delay_ms) || 0) / 1000);
    const code = Number(ev.error_status) || 0;
    const why = code === 429 || /rate/i.test(String(ev.error || '')) ? 'rate limited' : code === 529 || /overload/i.test(String(ev.error || '')) ? 'provider busy' : code ? `provider error ${code}` : 'connection problem';
    const of = ev.attempt ? ` (try ${ev.attempt}${ev.max_retries ? ` of ${ev.max_retries}` : ''})` : '';
    emitEvt({ type: 'status', phase: 'retry', text: `${why} — waiting ${wait}s before retrying${of}`, untilMs: Date.now() + wait * 1000 });
    return;
  }
  if (t === 'system' && ev.subtype === 'status') {
    emitEvt({ type: 'status', phase: ev.status === 'compacting' ? 'summarizing' : '', text: ev.status === 'compacting' ? 'Compacting the conversation so it fits the model…' : '' });
    return;
  }

  // Claude stream-json / Gemini stream-json / generic NDJSON events
  if (t === 'stream_event' && ev.event && typeof ev.event === 'object') {
    const e = ev.event;
    if (e.type === 'content_block_delta' && e.delta) {
      if (e.delta.type === 'text_delta' && typeof e.delta.text === 'string') {
        state.streamedText += e.delta.text;
        if (!ev.parent_tool_use_id) state.lastMessageText = (state.lastMessageText || '') + e.delta.text; // F20
        onDelta(e.delta.text, false);
        emitEvt({ type: 'text', text: e.delta.text });
      } else if (e.delta.type === 'thinking_delta' && typeof e.delta.thinking === 'string') {
        onDelta(e.delta.thinking, true);
        emitEvt({ type: 'thinking', text: e.delta.thinking });
      } else if (e.delta.type === 'input_json_delta' && typeof e.delta.partial_json === 'string' && onToolDelta) {
        onToolDelta({ index: e.index, partialJson: e.delta.partial_json });
      }
    } else if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'text'
      && state.streamedText && !/\n\s*$/.test(state.streamedText)) {
      // A new text block (typically after a tool call) is a new paragraph;
      // without this, "...input.`node --test` ran" ran two messages together.
      state.streamedText += '\n\n';
      onDelta('\n\n', false);
      emitEvt({ type: 'text', text: '\n\n' });
    } else if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'tool_use') {
      const b = e.content_block;
      const filePath = extractFileEditPath(b.name, b.input);
      if (filePath) { emitEvt({ type: 'file_edit', path: filePath, tool: b.name }); noteTripwire(emitEvt, filePath, b.input); }
      emitEvt({ type: 'tool_use', id: b.id || '', name: b.name || '', args: b.input || {} });
      emitEvt({ type: 'tool', id: b.id || '', name: b.name || '', args: b.input || {} });
    } else if (e.type === 'message_start' && e.message && e.message.model) {
      if (ev.parent_tool_use_id) noteSubModel(state, emitEvt, String(ev.parent_tool_use_id), e.message.model);
      else { state.model = String(e.message.model); state.lastMessageText = ''; } // F20: the text of this message only
    } else if (e.type === 'message_delta' && e.delta && e.delta.stop_reason === 'end_turn' && !ev.parent_tool_use_id) {
      // Top-level (not a sub-agent's) final message: the answer is complete.
      state.turnComplete = true;
      if (e.usage) {
        state.usage = cliUsageFrom(e.usage, state.lastContextTokens);
      }
    } else if (e.type === 'message_delta' && e.usage) {
      state.usage = cliUsageFrom(e.usage, state.lastContextTokens);
    }
    const liveU = noteLiveUsage(state, e, ev.parent_tool_use_id || '');
    if (liveU) {
      const now = Date.now();
      if (e.type === 'message_start' || !state.liveEmittedAt || now - state.liveEmittedAt > 1500) {
        state.liveEmittedAt = now;
        emitEvt({ type: 'cli_live_usage', usage: liveU, model: state.model || '' });
      }
    }
    return;
  }

  if (t === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
    // Claude Code reports a spent allowance or a refused model as a synthetic
    // assistant message. That is a notice about the turn, not the answer.
    const synthetic = ev.message.model === '<synthetic>' || Boolean(ev.error) || ev.isApiErrorMessage === true;
    // A Claude Code sub-agent's own calls carry the id of the Agent call that started it: its
    // terminal in Akron shows them (item 81 round 10), and the chat keeps them as before.
    const parentTag = ev.parent_tool_use_id ? { parentToolUseId: String(ev.parent_tool_use_id) } : null;
    // Item 89 (owner 4 Dec 12:14, "why agent workers not showing models"): a sub-agent's messages
    // name the model it really ran on; its card shows it. Only the chat agent's own messages set the
    // turn's model (a helper on another model no longer stands in for it).
    if (ev.message.model && !synthetic) {
      if (parentTag) noteSubModel(state, emitEvt, parentTag.parentToolUseId, ev.message.model);
      else state.model = String(ev.message.model);
    }
    // Hunt 53: a notice is the WHOLE reply. A message that also calls tools is an answer, so its text is
    // never classed as a limit (unless the CLI itself marked the message synthetic).
    const hasToolUse = ev.message.content.some((b) => b && typeof b === 'object' && b.type === 'tool_use');
    for (const block of ev.message.content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string' && block.text && !state.streamedText && (synthetic || !hasToolUse)) {
        const notice = cliNotices.classify(block.text, { synthetic });
        if (notice) { noteCliNotice(state, notice, block.text); continue; }
      }
      if (block.type === 'thinking' && block.thinking && !state.seenAssistantIds.has(`th:${block.thinking.length}:${ev.uuid || ''}`)) {
        state.seenAssistantIds.add(`th:${block.thinking.length}:${ev.uuid || ''}`);
        emitEvt({ type: 'thinking', text: String(block.thinking) });
      } else if (block.type === 'tool_use') {
        const key = block.id || `${block.name}:${JSON.stringify(block.input || {})}`;
        if (!state.seenToolIds.has(key)) {
          state.seenToolIds.add(key);
          const args = block.input || {};
          const filePath = extractFileEditPath(block.name, args);
          if (filePath) { emitEvt({ type: 'file_edit', path: filePath, tool: block.name }); noteTripwire(emitEvt, filePath, args); }
          emitEvt({ type: 'tool_use', id: key, name: block.name || 'tool', args, ...parentTag });
          emitEvt({ type: 'tool', id: key, name: block.name || 'tool', args, ...parentTag });
        }
      } else if (block.type === 'text' && typeof block.text === 'string' && block.text && !state.streamedText && !parentTag) {
        state.finalText = block.text;
        onDelta(block.text, false);
        emitEvt({ type: 'text', text: block.text });
      }
    }
    return;
  }

  if (t === 'user' && ev.message && Array.isArray(ev.message.content)) {
    const parentTag = ev.parent_tool_use_id ? { parentToolUseId: String(ev.parent_tool_use_id) } : null;
    // Item 89: an Agent call's result says what the helper was and spent (Claude Code's
    // tool_use_result: agentType, totalTokens, totalDurationMs, totalToolUseCount).
    const agentTag = subAgentTotals(ev.tool_use_result);
    const results = ev.message.content.filter((b) => b && b.type === 'tool_result');
    const pc = results.length === 1 ? patchLineCounts(ev.tool_use_result) : null; // item 96
    const lines = pc ? { added: pc.added, removed: pc.removed } : null;
    const patch = pc ? patchHunks(ev.tool_use_result) : null;
    for (const block of ev.message.content) {
      if (block && block.type === 'tool_result') {
        const out = typeof block.content === 'string' ? block.content : JSON.stringify(block.content || '');
        // Item 95 F9: ExitPlanMode answered with Akron's plan-reply note is the plan flow, not a failure (it showed ⚠).
        const planNote = block.is_error && out.includes(require('./bridge-approval').CLI_PLAN_REPLY);
        emitEvt({ type: 'toolResult', id: block.tool_use_id || '', result: out, isError: Boolean(block.is_error) && !planNote, ...parentTag, ...(agentTag ? { agent: agentTag } : null), ...(lines && !block.is_error ? { lines } : null), ...(patch && !block.is_error ? { patch } : null) });
      }
    }
    return;
  }

  if (t === 'rate_limit_event') {
    const info = ev.rate_limit_info || {};
    emitEvt({ type: 'rate_limit', info });
    try { if (state.account) require('./plan-usage').record(state.account, info); } catch (_) {} // usage meter (item 37)
    const lim = cliNotices.fromRateLimitEvent(info);
    if (lim) {
      state.rateLimitError = `CLI rate limit (${info.rateLimitType || info.status})`;
      // A notice parsed from the CLI's own text may already carry a reset time.
      state.limitNotice = { ...lim, resetAtMs: lim.resetAtMs || (state.limitNotice && state.limitNotice.resetAtMs) || 0 };
    }
    return;
  }

  if (t === 'result') {
    state.resultSeen = true; // the CLI's own end of turn (onChildClose: a stop before it is a failure)
    if (ev.subtype === 'error_max_turns' && state.oneStep) { // the same of Claude Code: not a failure of the program
      state.stepUsedUp = true;
      state.turnComplete = true;
    } else if (ev.is_error) {
      // Say why: older code showed only "CLI returned an error" when the CLI put
      // the reason in subtype / errors / permission_denials instead of result.
      const denied = Array.isArray(ev.permission_denials) && ev.permission_denials.length
        ? 'blocked: ' + ev.permission_denials.map((x) => (x && (x.tool_name || x.name)) || 'tool').join(', ') : '';
      const errs = Array.isArray(ev.errors) && ev.errors.length ? ev.errors.map((x) => (typeof x === 'string' ? x : (x && x.message) || JSON.stringify(x))).join('; ') : '';
      const sub = ev.subtype && ev.subtype !== 'success' ? String(ev.subtype).replace(/_/g, ' ') : '';
      state.cliError = String(ev.error || ev.result || errs || [sub, denied].filter(Boolean).join(' — ') || 'CLI returned an error');
    } else if (typeof ev.result === 'string' && ev.result && !state.streamedText && !state.finalText
      && cliNotices.classify(ev.result, { synthetic: Boolean(state.limitNotice || state.cliError) })) {
      noteCliNotice(state, cliNotices.classify(ev.result, { synthetic: Boolean(state.limitNotice || state.cliError) }), ev.result);
    } else if (typeof ev.result === 'string' && ev.result) {
      state.resultText = ev.result;
      if (!state.streamedText && !state.finalText) {
        onDelta(ev.result, false);
        emitEvt({ type: 'text', text: ev.result });
      }
    }
    if (ev.usage && typeof ev.usage === 'object') {
      state.usage = cliUsageFrom(ev.usage, state.lastContextTokens);
    } else if (ev.stats && typeof ev.stats === 'object') {
      const inTok = Number(ev.stats.input_tokens) || 0;
      const outTok = Number(ev.stats.output_tokens) || 0;
      state.usage = { input_tokens: inTok, output_tokens: outTok, total_tokens: Number(ev.stats.total_tokens) || (inTok + outTok) };
    }
    return;
  }

  // Codex CLI `--json` NDJSON schema
  if ((t === 'item.completed' || t === 'item.started' || (t === 'item.updated' && ev.item && ev.item.type === 'todo_list')) && ev.item && typeof ev.item === 'object') {
    const it = ev.item;
    if (it.type === 'agent_message' && typeof it.text === 'string' && it.text) {
      // A second message is a new paragraph, on the screen as in the saved reply ("First I look.All done.").
      const piece = (state.streamedText && !/\n\s*$/.test(state.streamedText) ? '\n\n' : '') + it.text;
      state.streamedText += piece;
      onDelta(piece, false);
      emitEvt({ type: 'text', text: piece });
    } else if (it.type === 'reasoning' && typeof it.text === 'string' && it.text) {
      onDelta(it.text, true);
      emitEvt({ type: 'thinking', text: it.text });
    } else if (it.type === 'file_change' && Array.isArray(it.changes)) {
      const changes = it.changes.filter((ch) => ch && ch.path);
      const failed = it.status === 'failed';
      if (t === 'item.completed') for (const ch of changes) emitEvt({ type: 'file_edit', path: ch.path, kind: ch.kind || 'update', written: !failed });
      // A step in the chat too, as on the app-server (codex-app-server.js): the edits of a `codex exec` turn never showed.
      const id = it.id || '';
      const args = { files: changes.map((ch) => ch.path), file_path: (changes[0] || {}).path || '' };
      if (!id || !state.seenToolIds.has(id)) {
        if (id) state.seenToolIds.add(id);
        emitEvt({ type: 'tool_use', id, name: 'Edit', args });
        emitEvt({ type: 'tool', id, name: 'Edit', args });
      }
      if (t === 'item.completed') emitEvt({ type: 'toolResult', id, name: 'Edit', result: changes.map((ch) => `${ch.kind || 'update'} ${ch.path}`).join('\n'), isError: failed });
    } else if (it.type === 'web_search') {
      // Codex names the search only when it is over: the row opens at once and gets its words then.
      const id = it.id || '';
      const args = { query: it.query || '' };
      const first = !id || !state.seenToolIds.has(id);
      if (first) { if (id) state.seenToolIds.add(id); emitEvt({ type: 'tool_use', id, name: 'WebSearch', args }); }
      if (first || args.query) emitEvt({ type: 'tool', id, name: 'WebSearch', args });
      if (t === 'item.completed') emitEvt({ type: 'toolResult', id, name: 'WebSearch', result: '', isError: false });
    } else if (it.type === 'todo_list' && Array.isArray(it.items)) {
      planEvent(emitEvt, `${it.id || 'plan'}-${(state.plans = (state.plans || 0) + 1)}`, it.items.map((x) => ({ step: x && x.text, status: x && x.completed ? 'completed' : 'pending' })));
    } else if (it.type === 'command_execution' || it.type === 'mcp_tool_call') {
      // An MCP call keeps its server (mcp__<server>__<tool>, as codex-app-server.js names it), so the
      // usage history can count it by server (item 46g); a bare tool name lost which server it was.
      const toolName = it.type === 'command_execution' ? 'Bash' : (it.server && it.tool ? `mcp__${it.server}__${it.tool}` : (it.tool || it.name || 'mcp'));
      const args = it.type === 'command_execution' ? { command: it.command || '' } : (it.arguments || {});
      if (t === 'item.started') {
        emitEvt({ type: 'tool_use', id: it.id || '', name: toolName, args });
        emitEvt({ type: 'tool', id: it.id || '', name: toolName, args });
      } else {
        emitEvt({ type: 'toolResult', id: it.id || '', name: toolName, result: codexItemResult(it), isError: Number(it.exit_code || 0) !== 0 || it.status === 'failed' });
      }
    }
    return;
  }
  if (t === 'turn.completed') { state.resultSeen = true; state.cliError = ''; } // "Reconnecting… 1/5" on the way is no failure of a turn that Codex finished
  if (t === 'turn.completed' && ev.usage) {
    const inTok = Number(ev.usage.input_tokens) || 0;
    const outTok = Number(ev.usage.output_tokens) || 0;
    // Hunt 61: the cached part (inside input_tokens) is kept apart, or it was priced as new input.
    const cached = Math.min(inTok, Number(ev.usage.cached_input_tokens) || 0);
    state.usage = { input_tokens: inTok - cached, output_tokens: outTok, ...(cached ? { cache_read_input_tokens: cached } : {}), total_tokens: inTok + outTok };
    return;
  }

  // Kimi Code CLI `stream-json` assistant / content / tool_calls events
  if (ev.role === 'tool' && ev.tool_call_id) { // its tool's result: the step stayed open, and the watchdog thought it still ran
    const c = ev.content;
    const result = typeof c === 'string' ? c : (Array.isArray(c) ? c : []).map((x) => (x && typeof x.text === 'string' ? x.text : '')).filter(Boolean).join('\n');
    const id = String(ev.tool_call_id);
    emitEvt({ type: 'toolResult', id, name: (state.kimiTools && state.kimiTools.get(id)) || '', result: result.slice(0, 20000), isError: ev.is_error === true });
    return;
  }
  if (ev.role === 'assistant' && !ev.message) {
    const say = (text) => { // what it writes after a step is a new paragraph
      const piece = (state.kimiAfterTool && state.streamedText && !/\n\s*$/.test(state.streamedText) ? '\n\n' : '') + text;
      state.kimiAfterTool = false;
      state.streamedText += piece;
      onDelta(piece, false);
      emitEvt({ type: 'text', text: piece });
    };
    if (typeof ev.reasoning_content === 'string' && ev.reasoning_content) {
      onDelta(ev.reasoning_content, true);
      emitEvt({ type: 'thinking', text: ev.reasoning_content });
    }
    if (typeof ev.content === 'string' && ev.content) {
      say(ev.content);
    } else if (Array.isArray(ev.content)) {
      for (const part of ev.content) {
        if (!part || typeof part !== 'object') continue;
        if ((part.type === 'think' || part.type === 'thinking') && (part.think || part.thinking || part.text)) {
          const th = String(part.think || part.thinking || part.text);
          onDelta(th, true);
          emitEvt({ type: 'thinking', text: th });
        } else if (part.type === 'text' && typeof part.text === 'string' && part.text) {
          say(part.text);
        }
      }
    }
    if (Array.isArray(ev.tool_calls)) {
      for (const tc of ev.tool_calls) {
        if (!tc) continue;
        const name = (tc.function && tc.function.name) || tc.name || 'tool';
        let args = (tc.function && tc.function.arguments) || tc.arguments || tc.input || {};
        if (typeof args === 'string') {
          try { args = JSON.parse(args); } catch (_) { args = {}; }
        }
        const filePath = extractFileEditPath(name, args);
        if (filePath) { emitEvt({ type: 'file_edit', path: filePath, tool: name }); noteTripwire(emitEvt, filePath, args); }
        state.kimiAfterTool = true;
        if (tc.id) (state.kimiTools || (state.kimiTools = new Map())).set(String(tc.id), name);
        emitEvt({ type: 'tool_use', id: tc.id || '', name, args });
        emitEvt({ type: 'tool', id: tc.id || '', name, args });
      }
    }
    return;
  }

  // Normalized / Grok / Gemini streaming-json fallback events
  if (t === 'thinking' && typeof ev.text === 'string') {
    onDelta(ev.text, true);
    emitEvt({ type: 'thinking', text: ev.text });
  } else if ((t === 'delta' || t === 'text' || t === 'message') && (typeof ev.text === 'string' || typeof ev.content === 'string')) {
    const txt = typeof ev.text === 'string' ? ev.text : ev.content;
    if (ev.role !== 'user' && txt) {
      state.streamedText += txt;
      onDelta(txt, false);
      emitEvt({ type: 'text', text: txt });
    }
  } else if (t === 'tool_use') { // Gemini CLI writes tool_name / tool_id / parameters
    const args = ev.args || ev.input || ev.parameters || {};
    const name = ev.name || ev.tool_name || '';
    const id = ev.id || ev.tool_id || '';
    if (id && ev.tool_name) (state.geminiTools || (state.geminiTools = new Map())).set(String(id), name);
    const filePath = extractFileEditPath(name, args);
    if (filePath) { emitEvt({ type: 'file_edit', path: filePath, tool: name }); noteTripwire(emitEvt, filePath, args); }
    emitEvt({ type: 'tool_use', id, name, args });
    emitEvt({ type: 'tool', id, name, args });
  } else if (t === 'tool_result' && ev.tool_id) {
    const out = ev.output != null ? ev.output : (ev.error && ev.error.message) || '';
    emitEvt({ type: 'toolResult', id: ev.tool_id, name: (state.geminiTools && state.geminiTools.get(String(ev.tool_id))) || '', result: (typeof out === 'string' ? out : JSON.stringify(out)).slice(0, 20000), isError: ev.status === 'error' });
  } else if (t === 'error' && ev.severity === 'warning') {
    // Gemini CLI goes on after a warning (a loop it stopped, a limit it reached): its `result` says how the turn ended.
  } else if (t === 'file_edit' && ev.path) {
    emitEvt({ type: 'file_edit', path: ev.path, tool: ev.tool || 'Edit' });
  } else if (t === 'error' || t === 'turn.failed') {
    state.cliError = String((ev.error && ev.error.message) || ev.message || 'CLI execution failed');
  }

  // GitHub Copilot CLI `--output-format json` JSONL schema
  if (/^assistant\.(?:message|reasoning)_delta$/.test(t) && ev.data && (ev.data.parentToolCallId || ev.agentId)) return; // a helper's words are not the answer
  if (t === 'assistant.message_delta' && ev.data && typeof ev.data.deltaContent === 'string' && ev.data.deltaContent) {
    copilotSay(ev.data.messageId, ev.data.deltaContent, state, emitEvt, onDelta);
    return;
  }
  if (t === 'assistant.reasoning_delta' && ev.data && typeof ev.data.deltaContent === 'string' && ev.data.deltaContent) {
    onDelta(ev.data.deltaContent, true);
    emitEvt({ type: 'thinking', text: ev.data.deltaContent });
    return;
  }
  if (t === 'tool.execution_complete' && ev.data && ev.data.toolCallId) {
    const d = ev.data;
    const r = d.success === false ? (d.error && (d.error.message || d.error)) || d.result : d.result;
    const out = r && typeof r === 'object' && typeof r.content === 'string' ? r.content : r;
    emitEvt({ type: 'toolResult', id: d.toolCallId, name: d.toolName || (state.copilotTools && state.copilotTools.get(d.toolCallId)) || '', result: (typeof out === 'string' ? out : JSON.stringify(out == null ? '' : out)).slice(0, 20000), isError: d.success === false });
    return;
  }
  if (t === 'session.error' && ev.data && ev.data.message) { state.lastError = String(ev.data.message); return; } // the reason, if the run ends badly
  if (t === 'assistant.message' && ev.data && typeof ev.data.content === 'string') {
    if (ev.data.model) state.model = ev.data.model;
    if (ev.data.content) {
      state.finalText = ev.data.content;
      const id = String(ev.data.messageId || '');
      // Its pieces have been shown already, unless none came for this message.
      if (!state.streamedText || (id && state.copilotMessage && state.copilotMessage !== id && !ev.data.parentToolCallId && !ev.agentId)) copilotSay(id, ev.data.content, state, emitEvt, onDelta);
    }
    if (Array.isArray(ev.data.toolRequests)) {
      for (const tr of ev.data.toolRequests) {
        if (!tr || state.seenToolIds.has(tr.toolCallId || tr.id || tr.name)) continue;
        state.seenToolIds.add(tr.toolCallId || tr.id || tr.name);
        const name = tr.name || 'tool';
        const args = tr.arguments || {};
        if (tr.toolCallId) (state.copilotTools || (state.copilotTools = new Map())).set(tr.toolCallId, name);
        const filePath = extractFileEditPath(name, args);
        if (filePath) { emitEvt({ type: 'file_edit', path: filePath, tool: name }); noteTripwire(emitEvt, filePath, args); }
        emitEvt({ type: 'tool_use', id: tr.toolCallId || '', name, args });
        emitEvt({ type: 'tool', id: tr.toolCallId || '', name, args });
      }
    }
    return;
  }
  if (t === 'session.auto_mode_resolved' && ev.data && Array.isArray(ev.data.availableModels)) {
    try {
      const mc = require('./model-catalog');
      const items = ev.data.availableModels
        .filter((id) => typeof id === 'string' && id.trim())
        .map((id) => ({ id: id.startsWith('copilot-') ? id : `copilot-${id.replace(/\./g, '-')}`, label: id, contextWindow: 1000000 }));
      if (items.length && mc && typeof mc.register === 'function') mc.register('copilot', items);
    } catch (_) {}
    return;
  }
}

const { isOutdatedCliError } = cliErrors;

// Which model answers for one that Codex refused, for this program and this sign-in, for a quarter of an hour.
const codexMoves = {
  map: new Map(),
  told: new Set(),
  key(bin, model) {
    let at = 0;
    try { at = fs.statSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json')).mtimeMs; } catch (_) {}
    return `${bin}|${at}|${String(model).toLowerCase()}`;
  },
  get(bin, model) { const r = this.map.get(this.key(bin, model)); return r && Date.now() - r.at < 15 * 60000 ? r.to : null; },
  set(bin, model, to) { if (this.map.size > 200) this.map.clear(); this.map.set(this.key(bin, model), { to, at: Date.now() }); },
};

async function selfHealOutdatedCli(resolved, { runtimes = null, selfHealUpdate = null, spawnImpl = null } = {}) {
  invalidateCliBinaryCache(resolved && resolved.kind);
  if (typeof selfHealUpdate === 'function') {
    return selfHealUpdate(resolved);
  }
  const rt = runtimes || getDefaultRuntimes();
  if (rt && resolved && resolved.cliId && typeof rt.install === 'function') {
    try {
      return await rt.install(resolved.cliId, undefined, { force: true });
    } catch (_) {}
  }
  if (resolved && resolved.bin && fs.existsSync(resolved.bin)) {
    const effSpawn = winSafeSpawn(spawnImpl || spawn);
    await new Promise((resolve) => {
      try {
        const child = effSpawn(resolved.bin, ['update'], { stdio: 'ignore', windowsHide: true });
        const t = setTimeout(() => { killChildTree(child); resolve(); }, 60000);
        if (t && typeof t.unref === 'function') t.unref();
        child.on('exit', () => { clearTimeout(t); resolve(); });
        child.on('error', () => { clearTimeout(t); resolve(); });
      } catch (_) { resolve(); }
    });
  }
  return null;
}

// Idle pre-started CLI workers. A cold Antigravity start is ~2.3s and a cold
// Claude start ~0.3s + MCP connects, so keep one ready across normal pauses
// between messages, not just 90s.
const WARM_POOL_TTL_MS = Number(process.env.AKRON_WARM_CLI_TTL_MS) || 10 * 60 * 1000;
const _warmPool = new Map(); // poolKey -> entry
const _warmPoolFlights = new Map();

// What the last finished turn ran (folder + model, never credentials), so the
// next launch can pre-start that exact CLI instead of one in "/" nobody uses.
const WARM_HINT_FILE = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'warm-hint.json');
function writeWarmHint(kind, provider, cwd, permissions) {
  if (process.env.NODE_TEST_CONTEXT) return;
  try {
    const hint = { kind, model: String((provider && provider.model) || ''), reasoningLevel: String((provider && provider.reasoningLevel) || ''), cwd: path.resolve(String(cwd || '')), permissions: String(permissions || 'auto'), at: Date.now() };
    fs.mkdirSync(path.dirname(WARM_HINT_FILE), { recursive: true });
    fs.writeFileSync(WARM_HINT_FILE, JSON.stringify(hint));
  } catch (_) {}
}
function readWarmHint(file = WARM_HINT_FILE) {
  try {
    const h = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!h || !h.kind || !h.cwd || !fs.existsSync(h.cwd)) return null;
    return h;
  } catch (_) { return null; }
}

function buildCliRuntimeEnv(kind, binBase, provider = {}) {
  const env = { ...process.env };
  // Codex and OpenCode read the Akron tool-bridge bearer token from this variable. Only those: every
  // other CLI gets the token in its MCP config, and a variable is readable by every shell the model starts.
  if (kind === 'codex' || kind === 'chatgpt' || kind === 'opencode') { try { Object.assign(env, require('./tool-bridge').bridgeEnv()); } catch (_) {} } else delete env.AKRON_BRIDGE_TOKEN;
  // Re-hunt 42: Akron started from a Claude Code terminal inherits that session's markers; a
  // Claude child that sees them thinks it is nested inside another Claude Code session.
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT']) delete env[k];
  // Akron updates the CLIs itself; a CLI updating itself in place could write
  // inside the app bundle (blocked by macOS App Management) or race Akron's updater.
  env.DISABLE_AUTOUPDATER = '1';
  if (!env.TERM || env.TERM === 'dumb') env.TERM = 'xterm-256color';
  // Claude Code stops waiting for an MCP tool long before Akron's slow tools finish:
  // an image made in 105 s arrived after the CLI had already called the tool timed
  // out, so the agent could not say what it made (2 Dec 2026). Akron's own tools have
  // their own limits (tools.js toolTimeoutMs), so let the CLI wait for them.
  if (!env.MCP_TOOL_TIMEOUT) env.MCP_TOOL_TIMEOUT = String(10 * 60 * 1000);
  if (!env.COLORTERM) env.COLORTERM = 'truecolor';
  if (process.platform !== 'win32') {
    const curPath = String(env.PATH || '');
    const parts = curPath.split(path.delimiter).filter(Boolean);
    for (const d of ['/opt/homebrew/bin', '/usr/local/bin']) {
      if (!parts.includes(d) && fs.existsSync(d)) parts.push(d);
    }
    // `akron-bg` (bg-runner.js): how a CLI's shell tool starts a dev server that
    // is still there after the command returns.
    try {
      const bg = require('./bg-runner');
      if (bg.ensureHelper() && !parts.includes(bg.binDir())) parts.unshift(bg.binDir());
      env.AKRON_BG_DIR = bg.stateDir();
    } catch (_) {}
    env.PATH = parts.join(path.delimiter);
  }
  // Gemini, Kimi and Copilot are Node scripts: on a computer without Node they
  // run on the app's own (last on PATH, so an installed Node still wins).
  try { require('./paths').appendBundledNode(env); } catch (_) {}
  if (kind === 'claude' && !String((provider && provider.apiKey) || '').trim()) {
    delete env.ANTHROPIC_API_KEY;
  }
  // A long job inside one Claude CLI turn fills the CLI's context, which Akron cannot reach, so the
  // meter climbed past 90% with nothing compacted. Claude Code compacts natively at 60% (plan item 45, owner 12 Dec;
  // its own setting, left alone when the user set it). It checks before each request, so a session
  // that ended a turn past 60% is compacted as the next turn starts; Akron saves the turns word for word.
  if (kind === 'claude' && !env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE && String(env.AKRON_AUTOCOMPACT || '').toLowerCase() !== 'off') {
    env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = String(Math.round(require('./compaction-archive').CLI_COMPACT_RATIO * 100));
  }
  // A long command output is sent again with every later step of the turn. Hand test 12 Dec: one
  // `ls -la` of 280 files came back as 13.3K tokens and rode along in 4 more calls (53K of the turn's
  // 139K). Claude Code's own cap (default 30,000 characters) is set to 12,000, about what Codex keeps;
  // measured on the same `ls -la`: 13.3K -> 1.5K tokens. The user's own value wins.
  if (kind === 'claude' && !env.BASH_MAX_OUTPUT_LENGTH) env.BASH_MAX_OUTPUT_LENGTH = String(CLAUDE_BASH_OUTPUT_CAP);
  if (binBase.startsWith('gemini') && String((provider && provider.apiKey) || '').trim()) {
    env.GEMINI_API_KEY = String(provider.apiKey).trim();
  } else if ((binBase.startsWith('gemini') || binBase.startsWith('agy') || kind === 'gemini' || kind === 'agy') && !String((provider && provider.apiKey) || '').trim()) {
    // A signed-in (subscription) turn: a key left in the shell environment would silently switch the
    // CLI to pay-per-use API billing (re-hunt 42).
    delete env.GEMINI_API_KEY; delete env.GOOGLE_API_KEY;
  }
  if (kind === 'cursor') {
    // A headless turn must never pop a browser; sign-in is its own flow.
    env.NO_OPEN_BROWSER = '1';
  }
  if (kind === 'opencode') {
    // Akron's runtime updater owns the binary (runtimes.js).
    env.OPENCODE_DISABLE_AUTOUPDATE = '1';
  }
  if (kind === 'copilot') {
    env.COPILOT_AUTO_UPDATE = 'false';
    const cTok = String((provider && provider.copilotToken) || '').trim();
    if (cTok) env.COPILOT_GITHUB_TOKEN = cTok;
  }
  return env;
}

// `level`: a warm process is started with its thinking level, so one started at another level is not reused (Hunt 61).
function warmPoolKey(kind, bin, cwd, model, permissions, cred = '', level = '') {
  return [
    String(kind || ''),
    String(bin || ''),
    path.resolve(String(cwd || process.cwd())),
    String(model || ''),
    String(permissions || 'auto').toLowerCase(),
    String(cred || ''),
    ...(level && level !== 'auto' ? [String(level)] : []),
    // A folder added or taken away in the panel needs a process that knows it.
    ...(cwd ? require('./extra-folders').dirs(cwd) : []),
  ].join('|');
}

// The credentials buildCliRuntimeEnv puts into the child's env (API key, Copilot token), as a short one-way
// tag. Without it a warm worker or persistent session started with the old key/account was reused after
// the user changed or removed it (hunt, 12 Dec 2026).
function credTag(provider) {
  const raw = String((provider && provider.apiKey) || '') + '|' + String((provider && provider.copilotToken) || '');
  return raw === '|' ? '' : require('crypto').createHash('sha256').update(raw).digest('hex').slice(0, 12);
}

function disposeWarmEntry(entry) {
  if (!entry) return;
  if (entry.idleTimer) { try { clearTimeout(entry.idleTimer); } catch (_) {} entry.idleTimer = null; }
  if (entry.child) { try { killChildTree(entry.child); } catch (_) {} entry.child = null; }
}

function clearWarmCliPool(onlyKind = '') {
  const low = String(onlyKind || '').toLowerCase();
  for (const [k, entry] of [..._warmPool.entries()]) {
    if (low && !k.startsWith(low + '|')) continue;
    _warmPool.delete(k);
    disposeWarmEntry(entry);
  }
}

function getWarmCliPoolStats() {
  const keys = [];
  for (const [k, entry] of _warmPool.entries()) {
    keys.push({
      key: k,
      kind: entry.kind,
      model: entry.model,
      cwd: entry.cwd,
      ageMs: Date.now() - entry.createdAt,
      alive: Boolean(entry.child && entry.child.exitCode == null && !entry.child.killed),
    });
  }
  return { size: keys.length, entries: keys };
}

function warmSpecForKind(kind, binToRun, provider, { cwd, permissions, mcpConfigFile, resumeSessionId = '', systemPrompt = '', tools = null } = {}) {
  const model = String((provider && provider.model) || '').trim();
  const binBase = path.basename(String(binToRun || '')).toLowerCase();
  const perm = String(permissions || 'auto').toLowerCase();

  if (kind === 'claude') {
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
    if (model) args.push('--model', model);
    const effort = pickedEffort(provider, CLAUDE_EFFORTS);
    if (effort) args.push('--effort', effort);
    const pm = mapPermissionMode('claude', perm);
    if (pm === 'bypassPermissions') args.push('--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions');
    else if (pm) args.push('--permission-mode', pm);
    const asks = claudeAsksAkron(pm);
    if (asks) args.push('--permission-prompt-tool', CLAUDE_PERMISSION_PROMPT_TOOL);
    // A chat's solo session (an ordinary coding turn): Akron's short instructions replace Claude
    // Code's own and only the coding tools are offered, as on the one-shot solo turn.
    if (systemPrompt) args.push('--system-prompt', String(systemPrompt));
    if (tools != null) args.push('--tools', String(tools));
    args.push(...require('./extra-folders').args(cwd));
    const cfg = mcpConfigFile || writeIsolatedMcpConfigFile({ prompt: '' });
    args.push('--setting-sources', '', '--strict-mcp-config', '--mcp-config', asks ? withAkronApproval(cfg) : cfg);
    // Plan item 38: this process may become a conversation's own session, so Claude keeps the
    // session (no --no-session-persistence) and a later process can --resume it (claude-resume.js).
    // When a turn with no conversation uses it, that session file is removed after the turn.
    if (resumeSessionId) args.push('--resume', String(resumeSessionId));
    args.push(claudeDisallowedArg(), CLAUDE_CLI_ALLOW_AKRON_BRIDGE);
    // Akron's typed sub-agents and Settings → Sub-agent models (claude-agents.js, plan item 29).
    // A SwoopDive turn never comes here (it runs one-shot).
    try { const af = require('./claude-agents').agentsFile(); if (af) args.push('--agents', af); } catch (_) {}
    return { protocol: 'claude-stream-json', args };
  }

  if ((kind === 'antigravity' || kind === 'agy' || kind === 'google') && (binBase.startsWith('agy') || binBase.startsWith('antigravity'))) {
    const agyModel = model ? normalizeAgyModelSlug(model, provider && provider.reasoningLevel) : '';
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--add-dir', cwd, ...require('./extra-folders').args(cwd)];
    if (agyModel) args.push('--model', agyModel);
    if (perm === 'bypass' || perm === 'auto') args.push('--dangerously-skip-permissions');
    else if (perm === 'plan') args.push('--mode', 'plan');
    else if (perm === 'acceptedits') args.push('--mode', 'accept-edits');
    args.push(...require('./tool-bridge').agyBridgeSettingsArgs(), '-p=');
    return { protocol: 'agy-stream-json', args };
  }

  if (kind === 'chatgpt' || kind === 'codex') {
    const args = ['exec', '--json', '--skip-git-repo-check', '-C', cwd, ...require('./extra-folders').args(cwd), ...require('./tool-bridge').codexMcpArgs()];
    if (model) args.push('-m', model);
    const sb = mapPermissionMode('codex', perm);
    if (sb === 'danger-full-access') args.push('--dangerously-bypass-approvals-and-sandbox');
    else args.push('-s', sb);
    args.push('-');
    return { protocol: 'codex-stdin', args };
  }

  if (kind === 'copilot') {
    const wireModel = normalizeCopilotModelSlug(model);
    const args = ['--acp', ...getCopilotMcpFlags('')];
    if (wireModel && wireModel !== 'auto') args.push('--model', wireModel);
    args.push(...copilotPermissionArgs(perm));
    const rl = String((provider && provider.reasoningLevel) || '').toLowerCase();
    if (['low', 'medium', 'high', 'xhigh', 'max'].includes(rl)) args.push('--reasoning-effort', rl);
    return { protocol: 'copilot-acp', args };
  }

  return null;
}

async function warmCliWorker(provider, opts = {}) {
  if (!provider || typeof provider !== 'object') return null;
  if (process.env.AKRON_DISABLE_WARM_CLI === '1') return null;
  if (process.env.NODE_TEST_CONTEXT && opts.forceWarmPool !== true) return null;

  const cwd = opts.cwd || process.cwd();
  const permissions = opts.permissions || 'auto';
  const resolved = await resolveCliBinary(provider, { runtimes: opts.runtimes, resolveBin: opts.resolveBin, userRuntimesDir: opts.userRuntimesDir });
  if (!resolved || !resolved.bin || !fs.existsSync(resolved.bin)) return null;

  // Made ready before anybody wrote a message: no reason to fetch Node for the CLI or Git for the folder (parts.js).
  const parts = require('./parts');
  if (parts.lacks(resolved.bin) || (parts.missing('git') && parts.gitWanted(['status'], cwd))) return null;

  const kind = resolved.kind;
  const binBase = path.basename(String(resolved.bin)).toLowerCase();
  if (kind === 'antigravity' || binBase.startsWith('gemini')) {
    ensureGeminiTrustedFolder(cwd);
  }
  const model = String((provider && provider.model) || '').trim();
  const k = warmPoolKey(kind, resolved.bin, cwd, model, permissions, credTag(provider), provider.reasoningLevel);
  const existing = _warmPool.get(k);
  if (existing && existing.child && existing.child.exitCode == null && !existing.child.killed) {
    return existing;
  }
  if (_warmPoolFlights.has(k)) return _warmPoolFlights.get(k);

  const task = (async () => {
    try {
      const mcpConfigFile = kind === 'claude' ? writeIsolatedMcpConfigFile({ includeInternalRea: false, prompt: '' }) : '';
      const spec = warmSpecForKind(kind, resolved.bin, provider, { cwd, permissions, mcpConfigFile });
      if (!spec) {
        // Pre-warm OS page cache & trust config for non-persistent CLIs (grok, kimi, gemini)
        try {
          const prime = winSafeSpawn(opts.spawnImpl || spawn)(resolved.bin, ['--version'], { cwd, stdio: 'ignore', windowsHide: true });
          // A missing binary (an install folder removed after the runtime list was saved) emits
          // 'error'; unhandled, that killed `akron -p` (5 Dec, grok 1.0.104 ENOENT) and the app's main.
          if (prime && typeof prime.on === 'function') prime.on('error', () => {});
          const pt = setTimeout(() => { try { prime.kill(); } catch (_) {} }, 1500);
          if (pt && typeof pt.unref === 'function') pt.unref();
          if (prime && typeof prime.unref === 'function') prime.unref();
        } catch (_) {}
        return null;
      }

      // Evict oldest warm process if pool exceeds 4 idle slots to keep RAM tight
      while (_warmPool.size >= 4) {
        const firstKey = _warmPool.keys().next().value;
        const old = _warmPool.get(firstKey);
        _warmPool.delete(firstKey);
        disposeWarmEntry(old);
      }

      const env = buildCliRuntimeEnv(kind, binBase, provider);
      if (resolved.bin === process.execPath) env.ELECTRON_RUN_AS_NODE = '1';
      const child = winSafeSpawn(opts.spawnImpl || spawn)(resolved.bin, spec.args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      if (child && child.stdin) child.stdin.on('error', () => {}); // EPIPE when the CLI exits before reading
      releaseMcpConfigOnExit(child, spec.args);
      lifecycle.track(child, 'warm-cli:' + kind); // reaped on quit even while idle in the pool

      const entry = {
        key: k,
        kind,
        bin: resolved.bin,
        cwd,
        model,
        protocol: spec.protocol,
        child,
        createdAt: Date.now(),
        preBufferedStdout: '',
        preBufferedStderr: '',
        alive: true,
        idleTimer: null,
        onStdout: null,
        onStderr: null,
        onExit: null,
        acpSessionId: '',
        acpReadyPromise: null,
      };
      let resolveAcpReady = null;
      let acpLineBuf = '';
      if (spec.protocol === 'copilot-acp') {
        entry.acpReadyPromise = new Promise((r) => { resolveAcpReady = r; });
        const acpTimeout = setTimeout(() => {
          if (resolveAcpReady) { const fn = resolveAcpReady; resolveAcpReady = null; fn(''); }
        }, 12000);
        if (acpTimeout && typeof acpTimeout.unref === 'function') acpTimeout.unref();
        entry.onStdout = (d) => {
          const chunk = decodeChunk(child, 'out', d);
          acpLineBuf += chunk;
          let nl;
          while ((nl = acpLineBuf.indexOf('\n')) !== -1) {
            const ln = acpLineBuf.slice(0, nl).trim();
            acpLineBuf = acpLineBuf.slice(nl + 1);
            if (!ln || ln[0] !== '{') continue;
            try {
              const msg = JSON.parse(ln);
              if (msg.id === 1 && child.stdin && child.stdin.writable) {
                child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } }) + '\n');
              } else if (msg.id === 2) {
                clearTimeout(acpTimeout);
                const sid = String((msg.result && msg.result.sessionId) || '');
                entry.acpSessionId = sid;
                if (resolveAcpReady) { const fn = resolveAcpReady; resolveAcpReady = null; fn(sid); }
              }
            } catch (_) {}
          }
        };
      } else {
        entry.onStdout = (d) => {
          if (entry.preBufferedStdout.length < 65536) entry.preBufferedStdout += decodeChunk(child, 'out', d);
        };
      }
      entry.onStderr = (d) => {
        if (entry.preBufferedStderr.length < 16384) entry.preBufferedStderr += decodeChunk(child, 'err', d);
      };
      entry.onExit = () => {
        entry.alive = false;
        if (resolveAcpReady) { const fn = resolveAcpReady; resolveAcpReady = null; fn(''); }
        if (_warmPool.get(k) === entry) {
          _warmPool.delete(k);
          if (entry.idleTimer) { try { clearTimeout(entry.idleTimer); } catch (_) {} entry.idleTimer = null; }
        }
      };
      if (child.stdout) child.stdout.on('data', entry.onStdout);
      if (child.stderr) child.stderr.on('data', entry.onStderr);
      child.once('exit', entry.onExit);
      child.once('error', entry.onExit);
      if (child.stdin) child.stdin.on('error', () => {});

      if (spec.protocol === 'copilot-acp' && child.stdin && child.stdin.writable) {
        try {
          child.stdin.write(JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'akron-code', version: '1.7.0' } },
          }) + '\n');
        } catch (_) {}
      }

      entry.idleTimer = setTimeout(() => {
        if (_warmPool.get(k) === entry) {
          _warmPool.delete(k);
          disposeWarmEntry(entry);
        }
      }, Number(opts.warmTtlMs) || WARM_POOL_TTL_MS);
      if (entry.idleTimer && typeof entry.idleTimer.unref === 'function') entry.idleTimer.unref();

      _warmPool.set(k, entry);
      return entry;
    } catch (_) {
      return null;
    }
  })();

  // The body above has no await, so it has already finished here: clear the
  // flight once it settles, not in its own `finally` (which ran before this
  // set and left a stale flight that handed out the consumed worker forever,
  // so the pool never refilled after the first turn).
  _warmPoolFlights.set(k, task);
  task.finally(() => { if (_warmPoolFlights.get(k) === task) _warmPoolFlights.delete(k); }).catch(() => {});
  return task;
}

function acquireWarmWorker(kind, binToRun, cwd, model, permissions, cred = '', level = '') {
  const k = warmPoolKey(kind, binToRun, cwd, model, permissions, cred, level);
  const entry = _warmPool.get(k);
  if (!entry) return null;
  _warmPool.delete(k);
  if (entry.idleTimer) { try { clearTimeout(entry.idleTimer); } catch (_) {} entry.idleTimer = null; }
  const c = entry.child;
  if (!c || !entry.alive || c.exitCode != null || c.killed || !c.stdin || c.stdin.destroyed || c.stdin.writable === false) {
    disposeWarmEntry(entry);
    return null;
  }
  try {
    if (c.stdout && entry.onStdout) c.stdout.off('data', entry.onStdout);
    if (c.stderr && entry.onStderr) c.stderr.off('data', entry.onStderr);
    if (entry.onExit) {
      c.off('exit', entry.onExit);
      c.off('error', entry.onExit);
    }
  } catch (_) {}
  entry.child = null;
  return {
    child: c,
    protocol: entry.protocol,
    preBufferedStdout: entry.preBufferedStdout,
    preBufferedStderr: entry.preBufferedStderr,
    acpSessionId: entry.acpSessionId || '',
    acpReadyPromise: entry.acpReadyPromise || null,
  };
}

// ── Persistent per-conversation CLI sessions ──────────────────────────────
// Claude Code and Antigravity in `--input-format stream-json` run one turn per
// stdin line and keep the conversation in-process. One such process per
// conversation means a follow-up turn writes only the new user message: no
// spawn, no re-sent history, no re-read system prompt. Any change the process
// cannot know about (edited/retried/forked/compacted history, another model,
// folder, permission mode or MCP set) drops the process and the turn starts a
// fresh one with the full history, exactly like before.
// Item 38 (Emdash keeps a session for 60 idle minutes, no cap): up to 6 live
// sessions for 60 minutes (each Claude process is about 120 MB), 2 on a Mac with
// under 8 GB of memory (macOS's "free memory" excludes reclaimable cache, so the
// total is the steadier measure). Before: 3 for 15 minutes, so a chat you came
// back to after a coffee re-sent its whole history, flattened, into a fresh process.
const CLI_SESSION_TTL_MS = Number(process.env.AKRON_CLI_SESSION_TTL_MS) || 60 * 60 * 1000;
const CLI_SESSION_MAX_DEFAULT = Number(process.env.AKRON_CLI_SESSION_MAX) || 6;
const CLI_SESSION_SMALL_MAC_BYTES = 8 * 1024 * 1024 * 1024;
function cliSessionMax(totalBytes = require('os').totalmem()) {
  return totalBytes < CLI_SESSION_SMALL_MAC_BYTES ? Math.min(2, CLI_SESSION_MAX_DEFAULT) : CLI_SESSION_MAX_DEFAULT;
}
const CLI_SESSION_MAX = CLI_SESSION_MAX_DEFAULT;
const CLI_SESSION_BUSY_WAIT_MS = 8000;
const CLI_SESSION_PROTOCOLS = new Set(['claude-stream-json', 'agy-stream-json']);
// Plan item 38: a Claude chat keeps a second session for its ordinary ("solo") coding turns, which
// run with Akron's short instructions and the coding tools only.
const CLI_SOLO_SLOT = require('./claude-resume').SOLO_SLOT;
const _cliSessions = new Map(); // conversation id -> session
let _lastCliSessionDispose = null;

// A solo session is reused while its instructions stay the same, apart from the parts that change
// on every turn: the project map, hook notes, the editor's and debugger's state, the routing line and
// a teammate's open items. A new session gets them in full; a running one carries on (since 4 Dec the
// solo prompt keeps these blocks: hand test F7, a teammate's Claude turn had lost them).
function soloSessionKeyText(text) {
  return String(text || '')
    .replace(/\n*<(project_mindmap|hook_context|editor_context|terminal_failure|debugger|runtime_identity)\b[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/\n*Your open items:\n[\s\S]*?(?=\n<\/teammate>)/g, '');
}

function cliSessionKey(kind, bin, cwd, provider, permissions, mcpCfg) {
  return [
    warmPoolKey(kind, bin, cwd, String((provider && provider.model) || '').trim(), permissions, credTag(provider)),
    String((provider && provider.reasoningLevel) || ''),
    String(mcpCfg || '').replace(/akron-mcp-\d+-/, 'akron-mcp-'), // no process id: the key must survive a restart (claude-resume.js)
  ].join('|');
}

function cliSessionUserLine(protocol, text) {
  const message = { role: 'user', content: text };
  return JSON.stringify(protocol === 'agy-stream-json' ? { event: 'user', message } : { type: 'user', message }) + '\n';
}

function isCliSessionTurnBoundary(protocol, ev) {
  if (!ev || typeof ev !== 'object') return false;
  return protocol === 'agy-stream-json' ? ev.event === 'result' : ev.type === 'result';
}

function cliSessionAlive(s) {
  const c = s && s.child;
  return Boolean(c && s.alive && c.exitCode == null && !c.killed && c.stdin && !c.stdin.destroyed && c.stdin.writable !== false);
}

function setCliSessionIdle(s) {
  s.busy = false;
  s.lastUsedAt = Date.now();
  const waiters = s.idleWaiters.splice(0);
  for (const fn of waiters) { try { fn(true); } catch (_) {} }
  if (s.idleTimer) clearTimeout(s.idleTimer);
  s.idleTimer = setTimeout(() => disposeCliSession(s.convId, 'idle_ttl', s), s.ttlMs);
  if (s.idleTimer && typeof s.idleTimer.unref === 'function') s.idleTimer.unref();
}

function waitCliSessionIdle(s, ms) {
  if (!s.busy) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      const i = s.idleWaiters.indexOf(done);
      if (i >= 0) s.idleWaiters.splice(i, 1);
      resolve(false);
    }, ms);
    function done(v) { clearTimeout(t); resolve(v); }
    s.idleWaiters.push(done);
  });
}

/** Kill a conversation's CLI process (Stop, delete, model switch, idle TTL). */
function disposeCliSession(convId, reason = 'disposed', onlyThis = null) {
  const id = String(convId || '');
  // A conversation's Codex app-server thread goes with it (codex-app-server.js, plan item 38).
  let codexClosed = false;
  if (!onlyThis) { try { codexClosed = require('./codex-app-server').dispose(id, reason); } catch (_) {} }
  // A chat's solo session (`<chat>#solo`) goes with the chat.
  let soloClosed = false;
  if (!onlyThis && !id.endsWith(CLI_SOLO_SLOT)) soloClosed = disposeCliSession(id + CLI_SOLO_SLOT, reason);
  const s = _cliSessions.get(id);
  if (!s || (onlyThis && s !== onlyThis)) return codexClosed || soloClosed;
  _cliSessions.delete(id);
  if (typeof s.argFiles === 'function') { try { s.argFiles(); } catch (_) {} s.argFiles = null; }
  s.alive = false;
  s.disposeReason = reason;
  _lastCliSessionDispose = { convId: id, reason, at: Date.now() };
  if (s.idleTimer) { try { clearTimeout(s.idleTimer); } catch (_) {} s.idleTimer = null; }
  const waiters = s.idleWaiters.splice(0);
  for (const fn of waiters) { try { fn(false); } catch (_) {} }
  if (s.child) { try { killChildTree(s.child); } catch (_) {} }
  return true;
}

function disposeAllCliSessions(reason = 'shutdown') {
  for (const id of [..._cliSessions.keys()]) disposeCliSession(id, reason);
  try { require('./codex-app-server').disposeAll(reason); } catch (_) {}
}

function hasCliSession(convId) {
  const s = _cliSessions.get(String(convId || ''));
  return Boolean(s && cliSessionAlive(s));
}

function getCliSessionStats() {
  const entries = [];
  for (const [convId, s] of _cliSessions.entries()) {
    entries.push({ convId, kind: s.kind, model: s.model, cwd: s.cwd, protocol: s.protocol, turns: s.turns, busy: s.busy, alive: cliSessionAlive(s), idleMs: Date.now() - s.lastUsedAt, pid: s.child && s.child.pid });
  }
  return { size: entries.length, max: cliSessionMax(), entries, lastDispose: _lastCliSessionDispose };
}

/**
 * Pick the process this conversation's turn runs on, and the stdin payload.
 * Returns null when the turn should use the one-shot path instead.
 */
async function openCliSessionTurn(convId, o) {
  const id = String(convId || '');
  // A solo session carries its own instructions and tools, so they are part of its key.
  const variantKey = o.variant ? `|${o.variant}|${require('crypto').createHash('sha1').update(`${soloSessionKeyText(o.systemPrompt)}\u0000${o.tools == null ? '' : o.tools}`).digest('hex').slice(0, 16)}` : '';
  const key = cliSessionKey(o.kind, o.bin, o.cwd, o.provider, o.permissions, o.mcpCfg) + variantKey;
  const incoming = cliSessionHistory.flattenConvo(o.messages);
  let s = _cliSessions.get(id);
  if (s && s.busy) {
    const idle = await waitCliSessionIdle(s, CLI_SESSION_BUSY_WAIT_MS);
    if (!idle) {
      if (_cliSessions.get(id) === s && s.busy) return null; // a turn is still running: don't interleave
      s = _cliSessions.get(id);
    }
  }
  if (s) {
    let why = '';
    if (s.key !== key) why = 'config_changed';
    else if (!cliSessionAlive(s)) why = 'process_exited';
    let plan = null;
    if (!why) {
      plan = cliSessionHistory.planSessionTurn(s.history, incoming);
      if (!plan.ok) why = plan.reason;
    }
    if (!why) {
      s.busy = true;
      s.turns += 1;
      if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
      // The CLI compacted the session last turn: the model is told once where the earlier turns are.
      const note = s.compactNote || '';
      s.compactNote = '';
      return { session: s, reused: true, payload: cliSessionUserLine(s.protocol, note ? `${note}\n\n${plan.text}` : plan.text), incoming };
    }
    disposeCliSession(id, why, s);
  }

  // Plan item 38: a Claude conversation whose process is gone resumes its own session while the
  // prompt cache is warm, and gets only the new message (claude-resume.js).
  let resume = null;
  if (o.kind === 'claude' && process.env.AKRON_DISABLE_CLAUDE_RESUME !== '1') {
    try { resume = require('./claude-resume').planResume(id, { key, incoming }); } catch (_) { resume = null; }
    if (resume && !resume.ok) resume = null;
  }
  const spec = warmSpecForKind(o.kind, o.bin, o.provider, { cwd: o.cwd, permissions: o.permissions, mcpConfigFile: o.mcpCfg || undefined, resumeSessionId: resume ? resume.sessionId : '', systemPrompt: o.variant ? o.systemPrompt : '', tools: o.variant ? o.tools : null });
  if (!spec || !CLI_SESSION_PROTOCOLS.has(spec.protocol)) return null;
  // Long instructions go to a file where the command line is short (Windows: 32,767 characters);
  // the file lives as long as the process.
  let argFiles = null;
  if (o.variant) {
    try { const fitted = fitCliArgs({ kind: o.kind, bin: o.bin, args: spec.args }); spec.args = fitted.args; argFiles = fitted.cleanup; } catch (_) {}
  }

  // Cap live processes: evict the longest-idle conversation, never a busy one.
  const sessionCap = cliSessionMax();
  while (_cliSessions.size >= sessionCap) {
    let victim = null;
    for (const cand of _cliSessions.values()) {
      if (cand.busy) continue;
      if (!victim || cand.lastUsedAt < victim.lastUsedAt) victim = cand;
    }
    if (!victim) return null;
    disposeCliSession(victim.convId, 'evicted', victim);
  }

  // The warm worker is exactly this process minus the history, but it starts
  // with no MCP servers, so only a turn that needs none may take it.
  let child = null;
  let pre = '';
  const emptyMcp = o.kind !== 'claude' || o.mcpCfg === writeIsolatedMcpConfigFile({ includeInternalRea: false, prompt: '' });
  if (emptyMcp && o.allowWarm && !resume && !o.variant) {
    const warm = acquireWarmWorker(o.kind, o.bin, o.cwd, String((o.provider && o.provider.model) || '').trim(), o.permissions, credTag(o.provider), o.provider && o.provider.reasoningLevel);
    if (warm && warm.protocol === spec.protocol) { child = warm.child; pre = warm.preBufferedStdout || ''; }
    else if (warm && warm.child) killChildTree(warm.child);
  }
  if (!child) {
    const env = buildCliRuntimeEnv(o.kind, path.basename(String(o.bin)).toLowerCase(), o.provider);
    if (o.bin === process.execPath) env.ELECTRON_RUN_AS_NODE = '1';
    child = o.spawn(o.bin, spec.args, { cwd: o.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    releaseMcpConfigOnExit(child, spec.args);
  }
  s = {
    convId: id,
    key,
    kind: o.kind,
    bin: o.bin,
    cwd: o.cwd,
    model: String((o.provider && o.provider.model) || ''),
    protocol: spec.protocol,
    child,
    alive: true,
    busy: true,
    turns: 1,
    history: [],
    idleWaiters: [],
    idleTimer: null,
    ttlMs: Number(o.ttlMs) || CLI_SESSION_TTL_MS,
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    claudeSessionId: resume ? resume.sessionId : '',
    resumed: Boolean(resume),
    variant: o.variant || '',
    argFiles,
  };
  const sess = s;
  // Between turns nobody reads the pipes; keep them flowing so the CLI never blocks.
  sess.idleDrain = () => {};
  const onGone = () => { sess.alive = false; disposeCliSession(id, 'process_exited', sess); };
  child.once('exit', onGone);
  child.once('error', onGone);
  if (child.stdin) child.stdin.on('error', () => {});
  _cliSessions.set(id, sess);
  return { session: sess, reused: false, resumed: Boolean(resume), payload: cliSessionUserLine(spec.protocol, resume ? resume.text : o.fullPrompt), incoming, preBufferedStdout: pre };
}

async function runCliTurn({
  provider,
  messages,
  onDelta = () => {},
  onToolDelta = null,
  emit = () => {},
  signal = null,
  cwd = process.cwd(),
  permissions = 'auto',
  singleTurn = false,
  fastTurn = false,
  oneStep = false,
  leanTurn = false,
  workerTurn = false,
  soloRead = false,
  maxTurns = 0,
  noTools = false,
  runtimes = null,
  resolveBin = null,
  selfHealUpdate = null,
  userRuntimesDir = '',
  spawnImpl = null,
  timeoutMs = 0,
  idleMs = 0,
  firstEventMs = 0,
  forceWarmPool = false,
  inheritGlobalClaudePlugins = false,
  conversationId = '',
  sessionTtlMs = 0,
}) {
  if (signal && signal.aborted) {
    throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
  }

  let resolved = await resolveCliBinary(provider, { runtimes, resolveBin, userRuntimesDir });
  if (needsFirstUseInstall(resolved) && !spawnImpl) {
    // Built-in CLIs are never "missing": install from upstream, then go on.
    // (A missing CLI resolves to its bare name, e.g. "claude", so `!bin` alone
    // never fired; the light Windows build ships without the CLIs, item 70.)
    try { emit && emit({ type: 'notice', text: firstUseInstallNotice(resolved.kind) }); } catch (_) {}
    if (await installRuntimeForProvider(resolved.kind)) {
      resolved = await resolveCliBinary(provider, { runtimes, resolveBin, userRuntimesDir });
    }
  }
  if (!resolved.bin || (resolved.source === 'missing' && !spawnImpl)) {
    // Item 80: a plain sentence that ends in "press Retry" (the failed reply's Retry button runs the turn again).
    const why = firstUseInstallError(resolved.kind);
    const err = new Error(why || (`No CLI runtime binary found for provider "${provider && provider.model || resolved.kind}".`
      + (runtimeIdForKind(resolved.kind) ? ' It could not be installed now (check the internet connection); press Retry, or install it from Settings → Runtimes & Updates.' : '')));
    err.code = 'cli_binary_missing';
    err.retryable = true;
    throw err;
  }

  // Gemini, Kimi and Copilot are Node scripts: a computer without Node gets it before the turn starts (parts.js).
  const parts = require('./parts');
  if (!spawnImpl && parts.lacks(resolved.bin) === 'node') {
    const got = await parts.needAll(['node'], { signal });
    if (!got.ok && got.code !== 'stopped') throw Object.assign(new Error(`${got.error} Press Retry when it can be fetched.`), { code: 'cli_binary_missing', retryable: true });
  }

  // A remote environment: only Claude Code can be held to the remote host (remote-turn.js).
  const remote = (() => { try { return require('./remote-turn').active(); } catch (_) { return null; } })();
  if (remote && resolved.kind !== 'claude') {
    const err = new Error(`${resolved.kind} runs its own tools on this computer, so it cannot work in the remote environment ${remote.label}. Use Claude or a model with an API key there.`);
    err.code = 'cli_not_remote';
    throw err;
  }
  if (!leanTurn && !noTools) await require('./tool-bridge').whenUp(undefined, signal); // the first message after the app opened
  // Plan item 45: pictures in the chat become files (once per chat) and a path line in the text, so
  // the CLI sees them at all and a picture is not resent every turn (cli-images.js).
  let latestImages = [];
  try { const mi = require('./cli-images').materializeImages(messages, conversationId); messages = mi.messages; latestImages = mi.latestImages; } catch (_) {}
  const split = formatMessagesPrompt(messages);
  const prompt = split.prompt;
  const systemPrompt = resolved.kind === 'claude' ? claudeSkillToolNames(split.systemPrompt) : split.systemPrompt;
  // Only what the user typed decides which MCP servers / plugins a turn needs.
  const userText = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content
      : (Array.isArray(m.content) ? m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('\n') : '')))
    .join('\n');
  // Item 66: a teammate's chat always gets its own tools (items, questions, memory) through the
  // bridge; its instructions are in the system prompt, which the tool choice below does not read.
  // A chat with the SwoopDive button on gets SwoopDive's steps from the bridge and no other server.
  const planTurn = !soloRead && (!workerTurn || workerTurn === 'solo'); // a person's own job: the plan under the reply (tool-bridge PLAN_DEF)
  const swoopdiveServers = (asks) => ({ mcpServers: { akron: require('./tool-bridge').claudeMcpEntry(['swoopdive', ...(asks ? ['approve'] : [])], conversationId) } });
  const bridgePrompt = /<teammate name="/.test(String(systemPrompt || '')) ? `${userText}\n[Teammate: chat]` : userText;
  const effectiveSpawn = winSafeSpawn(spawnImpl || spawn); // Windows .cmd shims (hunt 44)
  if (!leanTurn && !noTools && (!workerTurn || workerTurn === 'solo')) {
    const noAsk = cliNoAskNotice(resolved.kind, resolved.bin, permissions);
    // Hunt 45: once per chat (and CLI and mode), not at the start of every turn.
    const shown = cliNoAskNotice.shown || (cliNoAskNotice.shown = new Set());
    const noAskKey = conversationId ? `${conversationId}\u0000${resolved.kind}\u0000${permissions}` : '';
    if (noAsk && !(noAskKey && shown.has(noAskKey))) {
      if (noAskKey) { if (shown.size > 2000) shown.clear(); shown.add(noAskKey); }
      try { emit({ type: 'notice', text: noAsk }); } catch (_) {}
    }
  }
  let opencodeResumedSession = '';
  // Stop Auto / the orchestrator from routing here again until the user signs in.
  const noteSignedOut = () => { if (!spawnImpl) { try { require('./provider-oauth').markNeedsSignIn(resolved.kind); } catch (_) {} } };
  const runOnce = async (omitModel, binToRun = resolved.bin) => {
    // A runtime that is being re-vendored or relinked can leave its binary path
    // momentarily absent, so a spawn here would fail with ENOENT even though the
    // CLI is installed. Re-verify right before spawning and re-resolve once if it
    // vanished, so a scheduled or background run doesn't need its retry for this.
    if (binToRun && !fs.existsSync(binToRun)) {
      invalidateCliBinaryCache(resolved.kind);
      const re = await resolveCliBinary(provider, { runtimes, resolveBin, userRuntimesDir }).catch(() => null);
      if (re && re.bin && fs.existsSync(re.bin)) { resolved = re; binToRun = re.bin; }
    }
    const binBase = path.basename(String(binToRun || '')).toLowerCase();
    if (resolved.kind === 'antigravity' || binBase.startsWith('gemini')) {
      ensureGeminiTrustedFolder(cwd);
    }
    // Codex turns name this copy's bridge themselves (tool-bridge.codexMcpArgs). Antigravity has no
    // per-run MCP option, so its global "akron" entry is pointed back here, by the primary copy only
    // (a demo / test copy never rewrites it; tool-bridge.ensureRegistered).
    if (!leanTurn && (binBase.startsWith('agy') || binBase.startsWith('antigravity'))) {
      try { await require('./tool-bridge').ensureRegistered('agy', binToRun); } catch (_) {}
    }
    const modelStr = String((provider && provider.model) || '').trim();
    // The warm Claude worker starts with no MCP servers, so a turn that names
    // one (or asks for REA) takes the cold path, which configures them.
    let turnNeedsMcp = false;
    let turnMcpCfg = '';
    if (resolved.kind === 'claude' && (inheritGlobalClaudePlugins !== true || remote)) {
      try {
        // A lean turn attaches no MCP servers: connectors and Akron's own bridge
        // tools were about 20,000 tokens of definitions on a greeting.
        turnMcpCfg = leanTurn ? writeIsolatedMcpConfigFile({ mcpServers: {} }) : workerTurn === 'swoopdive' ? writeIsolatedMcpConfigFile(swoopdiveServers(claudeAsksAkron(mapPermissionMode('claude', permissions)))) : writeIsolatedMcpConfigFile({ includeRea: reaWanted(userText), prompt: bridgePrompt, remote: Boolean(remote), askPermission: claudeAsksAkron(mapPermissionMode('claude', permissions)), plan: planTurn, convId: conversationId });
        const sel = JSON.parse(fs.readFileSync(turnMcpCfg, 'utf8'));
        turnNeedsMcp = Object.keys((sel && sel.mcpServers) || {}).length > 0;
      } catch (_) {}
    }
    // The warm worker and the kept conversation process carry Claude Code's own tools.
    if (remote && !leanTurn) turnNeedsMcp = true;
    // A lean turn starts its own small process: the warm worker and the kept
    // conversation process both carry the full tool set.
    // A team worker starts its own process too: it gets only the coding tools.
    const wantWarm = !leanTurn && !workerTurn && !omitModel && !turnNeedsMcp && (!spawnImpl || forceWarmPool === true);
    // Plan item 38: Codex keeps one `codex app-server` thread per conversation (codex-app-server.js);
    // if the app-server cannot start or answer before any output, the turn uses `codex exec`.
    // An ordinary coding turn is a 'solo' worker turn; for Codex that changes nothing in the run, so
    // it keeps the thread too. Planner and team-worker turns never touch the chat's thread.
    if ((resolved.kind === 'codex' || resolved.kind === 'chatgpt') && conversationId && !leanTurn && (!workerTurn || workerTurn === 'solo') && !omitModel && !singleTurn && !noTools
      && process.env.AKRON_DISABLE_CODEX_APP_SERVER !== '1' && (!spawnImpl || forceWarmPool === true)) {
      try {
        const env = buildCliRuntimeEnv(resolved.kind, binBase, provider);
        return await require('./codex-app-server').runTurn({ convId: conversationId, bin: binToRun, env, cwd, provider, permissions, systemPrompt, prompt, messages, images: latestImages, emit, onDelta, signal, timeoutMs, spawnImpl: effectiveSpawn, onSignedOut: noteSignedOut });
      } catch (e) {
        if (!e || !e.fallbackToExec) throw e;
        if (signal && signal.aborted) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
        try { emit({ type: 'notice', text: 'Codex app-server was not available, so this turn runs with codex exec.' }); } catch (_) {}
      }
    }
    // One live process per conversation (Claude / Antigravity stream-json). An ordinary coding turn
    // on Claude ('solo': short instructions, coding tools) has its own session beside the full one.
    let sess = null;
    const soloSession = resolved.kind === 'claude' && workerTurn === 'solo' && !(Number(maxTurns) > 0) && !singleTurn && !noTools
      && process.env.AKRON_DISABLE_CLAUDE_SOLO_SESSIONS !== '1' && process.env.AKRON_FULL_WORKER_PROMPT !== '1';
    if (conversationId && !leanTurn && (!workerTurn || soloSession) && !omitModel && !remote && process.env.AKRON_DISABLE_CLI_SESSIONS !== '1'
      && !(resolved.kind === 'claude' && (inheritGlobalClaudePlugins === true || !turnMcpCfg))) {
      try {
        sess = await openCliSessionTurn(soloSession ? conversationId + CLI_SOLO_SLOT : conversationId, {
          variant: soloSession ? 'solo' : '',
          systemPrompt: soloSession ? systemPrompt : '',
          tools: soloSession ? (soloRead ? CLAUDE_READ_TOOLS : CLAUDE_SOLO_TOOLS) : null,
          kind: resolved.kind,
          bin: binToRun,
          cwd,
          provider,
          permissions,
          mcpCfg: turnMcpCfg,
          messages,
          fullPrompt: (systemPrompt && !soloSession) ? `<system_instructions>\n${systemPrompt}\n</system_instructions>\n\n${prompt}` : prompt,
          spawn: effectiveSpawn,
          allowWarm: !spawnImpl || forceWarmPool === true,
          ttlMs: sessionTtlMs,
        });
      } catch (_) { sess = null; }
    }
    // Hunt 44: a warm Codex process was started with no chat in its bridge address (warmSpecForKind), so
    // its Akron tool calls could not be bound to this chat: a chat's Codex turn starts its own process.
    const warmUnbound = Boolean(conversationId) && (resolved.kind === 'codex' || resolved.kind === 'chatgpt');
    let warm = sess || warmUnbound ? null : (wantWarm ? acquireWarmWorker(resolved.kind, binToRun, cwd, modelStr, permissions, credTag(provider), provider && provider.reasoningLevel) : null);
    let acpSessionId = '';
    if (warm && warm.protocol === 'copilot-acp') {
      acpSessionId = warm.acpSessionId || (warm.acpReadyPromise
        ? await Promise.race([warm.acpReadyPromise, new Promise((r) => setTimeout(() => r(''), 6000))])
        : '');
      if (!acpSessionId) {
        killChildTree(warm.child);
        warm = null;
      }
    }

    // Item 64: a chat's next OpenCode turn continues its OpenCode session and sends only what is new
    // (opencode-cli.js planResume); anything else (edited history, another folder) starts a new one.
    let ocResume = null;
    if (resolved.kind === 'opencode' && conversationId && !leanTurn && (!workerTurn || workerTurn === 'solo') && !singleTurn && !noTools
      && process.env.AKRON_DISABLE_OPENCODE_RESUME !== '1') {
      try {
        const r = opencodeCli.planResume(conversationId, { cwd, incoming: cliSessionHistory.flattenConvo(messages) });
        if (r && r.ok) { ocResume = r; opencodeResumedSession = r.sessionId; }
      } catch (_) { ocResume = null; }
    }

    return new Promise((resolve, reject) => {
    const state = {
      model: String((provider && provider.model) || resolved.kind),
      streamedText: '',
      finalText: '',
      resultText: '',
      usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
      seenToolIds: new Set(),
      seenAssistantIds: new Set(),
      cliError: '',
      rateLimitError: '',
      limitNotice: null,
      account: String((provider && (provider.oauthProvider || provider.id)) || ''), // for plan-usage.js
      oneStep: oneStep === true && singleTurn === true,
    };

    let child;
    let buf = '';
    let stderrBuf = '';
    const isCopilotAcp = Boolean(warm && warm.child && warm.protocol === 'copilot-acp' && acpSessionId);
    const session = sess ? sess.session : null;
    if (session) {
      child = session.child;
      buf = sess.preBufferedStdout || '';
      if (child.stdout && session.idleDrain) child.stdout.off('data', session.idleDrain);
      if (child.stderr && session.idleDrain) child.stderr.off('data', session.idleDrain);
      try { child.stdin.write(sess.payload); } catch (_) {}
    } else if (warm && warm.child) {
      child = warm.child;
      buf = warm.preBufferedStdout || '';
      stderrBuf = warm.preBufferedStderr || '';
      const warmPrompt = systemPrompt ? `<system_instructions>\n${systemPrompt}\n</system_instructions>\n\n${prompt}` : prompt;
      if (!isCopilotAcp) {
        try {
          if (warm.protocol === 'claude-stream-json') {
            child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: warmPrompt } }) + '\n');
            child.stdin.end();
          } else if (warm.protocol === 'agy-stream-json') {
            child.stdin.write(JSON.stringify({ event: 'user', message: { role: 'user', content: warmPrompt } }) + '\n');
            child.stdin.end();
          } else {
            child.stdin.write(warmPrompt + '\n');
            child.stdin.end();
          }
        } catch (_) {}
      }
    } else {
      let args = buildCliInvocation(resolved.kind, provider, ocResume ? ocResume.text : prompt, ocResume ? '' : systemPrompt, {
        convId: conversationId,
        resumeSessionId: ocResume ? ocResume.sessionId : '',
        leanTurn,
        workerTurn,
        hasPictures: latestImages.length > 0,
        soloRead,
        maxTurns,
        noTools,
        cwd,
        permissions,
        singleTurn,
        fastTurn,
        bin: binToRun,
        omitModel,
        remote: Boolean(remote),
      });
      // Organisation policy with connectors restricted: only Akron's bridge (its tools are checked), never the user's own Claude MCP setup.
      let orgIsolate = false;
      try { orgIsolate = resolved.kind === 'claude' && require('./org-policy').cliPolicy('claude').isolateMcp; } catch (_) { orgIsolate = false; }
      if (resolved.kind === 'claude' && (inheritGlobalClaudePlugins !== true || remote || orgIsolate || workerTurn === 'swoopdive')) {
        const needsRea = reaWanted(userText);
        const asksAkron = !leanTurn && claudeAsksAkron(mapPermissionMode('claude', permissions));
        const mcpCfg = leanTurn ? writeIsolatedMcpConfigFile({ mcpServers: {} }) : workerTurn === 'swoopdive' ? writeIsolatedMcpConfigFile(swoopdiveServers(asksAkron)) : writeIsolatedMcpConfigFile({ includeRea: needsRea, prompt: bridgePrompt, remote: Boolean(remote), askPermission: asksAkron, plan: planTurn, convId: conversationId });
        if (!args.includes('--setting-sources')) args.push('--setting-sources', '');
        if (!args.includes('--strict-mcp-config')) args.push('--strict-mcp-config', '--mcp-config', mcpCfg);
        if (asksAkron && !args.includes('--permission-prompt-tool')) args.push('--permission-prompt-tool', CLAUDE_PERMISSION_PROMPT_TOOL);
        // Akron's typed sub-agents and Settings → Sub-agent models (claude-agents.js, plan item 29).
        if (!leanTurn && !singleTurn && !fastTurn && !noTools && !args.includes('--agents')) {
          try { const af = workerTurn === 'swoopdive' ? '' : require('./claude-agents').agentsFile(); if (af) args.push('--agents', af); } catch (_) {} // SwoopDive's steps only: no sub-agents
        }
        if ((singleTurn || fastTurn) && !args.includes('--disable-slash-commands')) {
          args.push('--disable-slash-commands');
          if (!args.includes('--effort')) args.push('--effort', 'low');
        }
      } else if (resolved.kind === 'claude' && !leanTurn && claudeAsksAkron(mapPermissionMode('claude', permissions)) && !args.includes('--permission-prompt-tool')) {
        // The user's own Claude setup (its plugins and MCP servers): Akron's approval tool is added beside them.
        args.push('--mcp-config', writeIsolatedMcpConfigFile({ mcpServers: { akron: require('./tool-bridge').claudeMcpEntry(['approve'], conversationId) } }), '--permission-prompt-tool', CLAUDE_PERMISSION_PROMPT_TOOL);
      }
      if (resolved.kind === 'kimi') {
        args = args.filter((a) => a !== '--auto' && a !== '-y' && a !== '--yolo');
        const mi = args.indexOf('-m');
        if (mi >= 0 && args[mi + 1]) args[mi + 1] = normalizeKimiModelSlug(args[mi + 1]);
      }
      const env = buildCliRuntimeEnv(resolved.kind, binBase, provider);
      if (resolved.kind === 'opencode' && !leanTurn) { try { Object.assign(env, require('./tool-bridge').opencodeBridgeEnv(bridgePrompt, env, undefined, conversationId)); } catch (_) {} } // Akron's tools per run (OPENCODE_CONFIG_CONTENT); Cursor cannot (tool-bridge cursorBridge)
      if (binToRun === process.execPath) env.ELECTRON_RUN_AS_NODE = '1';

      // A long prompt or long instructions can pass the command line's size limit and
      // the CLI never starts: 32,767 characters on Windows ("spawn ENAMETOOLONG",
      // owner's Windows PC, 2 Dec), 128 KB per argument on Linux, 1 MB on macOS.
      // The long text then goes through stdin or a temp file (cli-argv-fit.js; item 44
      // first did this for Claude prompts over 400 KB).
      const fitted = fitCliArgs({ kind: resolved.kind, bin: binToRun, args });
      args = fitted.args;
      const stdinPrompt = fitted.stdin;
      child = effectiveSpawn(binToRun, args, {
        cwd,
        env,
        stdio: [stdinPrompt ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      releaseMcpConfigOnExit(child, args);
      if (fitted.files.length && child && typeof child.once === 'function') child.once('close', fitted.cleanup);
      else if (fitted.files.length && !child) fitted.cleanup();
      if (child && child.stdin) child.stdin.on('error', () => {}); // EPIPE when the CLI exits before reading
      if (stdinPrompt && child && child.stdin) { try { child.stdin.end(stdinPrompt); } catch (_) {} }
      lifecycle.track(child, 'cli:' + resolved.kind);
    }

    let settled = false;
    let watchdog = null;
    const onAbort = () => {
      killChildTree(child);
      if (session) disposeCliSession(session.convId, 'stopped', session);
      cleanup();
      if (!settled) {
        settled = true;
        reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
      }
    };
    const cleanup = () => {
      if (watchdog) watchdog.stop();
      if (signal) {
        try { signal.removeEventListener('abort', onAbort); } catch (_) {}
      }
    };

    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    // A busy CLI is not a stuck one: see cli-watchdog.js. A caller's own
    // `timeoutMs` stays a hard cap for that call.
    // A caller that expects a short answer (the Browser Bot bridge) can also shorten the
    // quiet limits: a stalled stream then fails over in seconds, not after 4 minutes.
    const wdLimits = cliWatchdog.limitsFor(timeoutMs, process.env, { kind: resolved.kind });
    if (Number(idleMs) > 0) wdLimits.idleMs = Math.min(wdLimits.idleMs, Number(idleMs));
    if (Number(firstEventMs) > 0) wdLimits.firstEventMs = Math.min(wdLimits.firstEventMs, Number(firstEventMs));
    watchdog = cliWatchdog.createCliWatchdog({
      absoluteMs: timeoutMs,
      limits: wdLimits,
      kind: resolved.kind,
      onTimeout: (v) => {
        killChildTree(child);
        if (session) disposeCliSession(session.convId, 'timeout', session);
        cleanup();
        if (!settled) {
          settled = true;
          const err = new Error(cliWatchdog.timeoutMessage(resolved.kind, v));
          err.transient = true;
          err.isTimeout = true;
          err.timeoutReason = v.reason;
          if (state.streamedText && state.streamedText.trim()) err.partialContent = state.streamedText; // the next model finishes it
          reject(withProgress(err));
        }
      },
    }).start();

    // Same as Akron's own Write tool: when a CLI writes an .html/.svg file,
    // open it in Akron's preview pane once the write has succeeded.
    const pendingPreview = new Map(); // tool id -> absolute path
    let lastPreview = '';
    let previewReloadTimer = null;
    let lastPreviewUrl = '';
    // Files the CLI's own tools wrote this turn, for Akron's verified-completion gate.
    const pendingEdits = new Map(); // tool id -> absolute path
    const editedFiles = new Set();
    // What this CLI got done before it stopped, for the model that takes over.
    let toolCount = 0;
    const lastTools = [];
    const steps = new Map(); // of a one-step turn: what its step did (one-step.js); id -> { name, args }
    const withProgress = (err) => {
      if (toolCount || editedFiles.size) err.cliProgress = { tools: toolCount, lastTools: lastTools.slice(), files: [...editedFiles].slice(0, 40) };
      return err;
    };
    const forwardEmit = (e) => {
      if (e && e.type === 'cli_live_usage' && !e.provider) e.provider = String((provider && provider.oauthProvider) || '').split(':')[0] || resolved.kind || '';
      try {
        if (e && e.type === 'file_edit' && e.written && e.path) editedFiles.add(path.isAbsolute(e.path) ? e.path : path.resolve(cwd, e.path));
        if (e && e.type === 'tool_use') { toolCount += 1; if (e.name) lastTools.push(String(e.name)); if (lastTools.length > 6) lastTools.shift(); }
        if (singleTurn && e && (e.type === 'tool_use' || e.type === 'tool') && steps.size < 50) { const k = e.id || steps.size; const was = steps.get(k); steps.set(k, { name: String(e.name || (was && was.name) || ''), args: e.args && Object.keys(e.args).length ? e.args : was && was.args }); }
        if (watchdog && e) {
          if (e.type === 'tool_use' || e.type === 'tool') watchdog.toolStart(e.id);
          else if (e.type === 'toolResult') watchdog.toolEnd(e.id);
          else if (e.type !== 'rate_limit') watchdog.model();
        }
      } catch (_) {}
      try {
        if (e && (e.type === 'tool_use' || e.type === 'tool') && e.id) {
          const efp = extractFileEditPath(e.name, e.args || {});
          if (efp) pendingEdits.set(e.id, path.isAbsolute(efp) ? efp : path.resolve(cwd, efp));
        } else if (e && e.type === 'toolResult' && e.id && pendingEdits.has(e.id)) {
          const edited = pendingEdits.get(e.id);
          if (!e.isError) editedFiles.add(edited);
          pendingEdits.delete(e.id);
          // The page in the side browser reloads when a file beside it changes:
          // it opened the moment index.html was written and kept showing the
          // page without its style.css and main.js (2 Dec 2026).
          if (!e.isError && lastPreviewUrl && lastPreview && /\.(css|m?js|html?|svg|json)$/i.test(edited)
            && path.dirname(edited).startsWith(path.dirname(lastPreview))) {
            if (previewReloadTimer) clearTimeout(previewReloadTimer);
            previewReloadTimer = setTimeout(() => { previewReloadTimer = null; try { emit({ type: 'preview', url: lastPreviewUrl, reload: true }); } catch (_) {} }, 1200);
            if (previewReloadTimer && typeof previewReloadTimer.unref === 'function') previewReloadTimer.unref();
          }
        }
      } catch (_) {}
      try {
        if (e && (e.type === 'tool_use' || e.type === 'tool') && e.id) {
          const fp = extractFileEditPath(e.name, e.args || {});
          if (fp && /\.(html?|svg)$/i.test(fp)) pendingPreview.set(e.id, path.isAbsolute(fp) ? fp : path.resolve(cwd, fp));
        } else if (e && e.type === 'toolResult' && e.id && pendingPreview.has(e.id)) {
          const abs = pendingPreview.get(e.id);
          pendingPreview.delete(e.id);
          if (!e.isError && abs !== lastPreview && fs.existsSync(abs)) {
            lastPreview = abs;
            // A page of an app with its own server opens at the server's address, not as a bare file.
            require('./devserver').previewTarget(abs).then((t) => { if (t && t.url && t.url !== lastPreviewUrl) { lastPreviewUrl = t.url; emit({ type: 'preview', url: t.url }); } }).catch(() => {});
          }
        }
      } catch (_) {}
      try { emit(e); } catch (_) {}
    };

    // Plan item 45: the CLI compacted this chat's session during the turn. The chat's earlier turns
    // are saved word for word (once), the person sees a notice, and the session's next turn tells
    // the model where the saved turns are.
    const noteCliCompaction = (c) => {
      try {
        const archiveMod = require('./compaction-archive');
        const earlier = (Array.isArray(messages) ? messages : []).slice(0, -1);
        const seg = conversationId ? archiveMod.archiveSince({ convId: conversationId, messages: earlier, model: state.model, contextTokens: c.preTokens, trigger: `Claude Code compaction (${c.trigger})` }) : null;
        const file = seg ? seg.file : '';
        const times = c.times > 1 ? ` ${c.times} times` : '';
        emit({ type: 'notice', text: `Claude Code compacted this chat's session${times}${c.preTokens ? ` (it held ${c.times > 1 ? 'up to ' : ''}${Math.round(c.preTokens / 1000)}K tokens)` : ''}.${file ? ` The earlier turns are saved ${seg && seg.cut ? 'in part' : 'word for word'} in ${file}.` : ''}` });
        emit({ type: 'cli_compacted', cli: 'claude', contextTokens: c.preTokens, file });
        if (session) session.compactNote = archiveMod.cliCompactionNote('Claude Code', file, !!(seg && seg.cut));
      } catch (_) {}
    };

    const finishSuccess = () => {
      const content = state.streamedText || state.resultText || state.finalText || '';
      // A one-off turn on a warm Claude worker: remove the session file it wrote (claude-resume.js).
      if (state.ephemeralSessionId && !spawnImpl) {
        const eph = state.ephemeralSessionId;
        const t = setTimeout(() => { try { require('./claude-resume').removeEphemeralSession(eph); } catch (_) {} }, 3000);
        if (t && typeof t.unref === 'function') t.unref();
      }
      // Item 64: remember this chat's OpenCode session for the next turn.
      if (resolved.kind === 'opencode' && conversationId && state.sessionId && !leanTurn && (!workerTurn || workerTurn === 'solo') && !singleTurn && !noTools) {
        try {
          const hist = cliSessionHistory.flattenConvo(messages);
          if (content.trim()) hist.push({ role: 'assistant', content });
          opencodeCli.recordSession(conversationId, { sessionId: state.sessionId, cwd, history: hist });
        } catch (_) {}
      }
      emit({ type: 'done_usage', usage: turnUsageOf(state), model: state.model });
      if (state.compacted) noteCliCompaction(state.compacted);
      if (!omitModel && (!spawnImpl || forceWarmPool === true)) {
        const wTimer = setImmediate(() => {
          if (!spawnImpl) writeWarmHint(resolved.kind, provider, cwd, permissions);
          // This conversation keeps its own process; a spare one would idle unused.
          if (session) return;
          warmCliWorker(provider, { cwd, permissions, runtimes, resolveBin, userRuntimesDir, spawnImpl, forceWarmPool }).catch(() => {});
        });
        if (wTimer && typeof wTimer.unref === 'function') wTimer.unref();
      }
      resolve({
        role: 'assistant',
        content,
        tool_calls: [],
        cliHandledTools: !singleTurn,
        cliEditedFiles: [...editedFiles],
        ...(singleTurn ? { cliSteps: [...steps.values()], stepUsedUp: state.stepUsedUp === true } : {}),
        finish_reason: 'stop',
        model: state.model,
        usage: turnUsageOf(state),
      });
    };

    // The model's final message is complete (Claude: top-level end_turn;
    // Antigravity: a successful `result`). The CLI keeps running after that
    // (Claude writes a post-turn summary, ~2-3.5s), and none of it changes the
    // answer, so end the turn now and let the process exit on its own.
    const settleAtEndOfTurn = () => {
      if (settled || !state.turnComplete || state.cliError || state.rateLimitError) return;
      if (signal && signal.aborted) return;
      settled = true;
      cleanup();
      try { if (child.stdout) child.stdout.resume(); } catch (_) {}
      if (session) {
        // The process stays for the next turn once it reports the turn over
        // (Claude's `result` follows its post-turn summary); a CLI that never
        // does is dropped rather than left half-busy.
        releaseGuard = setTimeout(() => releaseSession(false), 30000);
        if (releaseGuard && typeof releaseGuard.unref === 'function') releaseGuard.unref();
      } else {
        const reaper = setTimeout(() => killChildTree(child), 60000);
        if (reaper && typeof reaper.unref === 'function') reaper.unref();
        child.once('close', () => clearTimeout(reaper));
      }
      finishSuccess();
    };

    let releaseGuard = null;
    let sessionReleased = false;
    const releaseSession = (ok) => {
      if (!session || sessionReleased) return;
      sessionReleased = true;
      if (releaseGuard) { clearTimeout(releaseGuard); releaseGuard = null; }
      try {
        if (child.stdout) child.stdout.off('data', onStdoutData);
        if (child.stderr) child.stderr.off('data', onStderrData);
        child.off('error', onChildError);
        child.off('close', onChildClose);
      } catch (_) {}
      if (!ok || !cliSessionAlive(session)) { disposeCliSession(session.convId, ok ? 'process_exited' : 'turn_failed', session); return; }
      const reply = state.streamedText || state.resultText || state.finalText || '';
      session.history = reply.trim() ? [...sess.incoming, { role: 'assistant', content: reply }] : [...sess.incoming];
      if (session.kind === 'claude' && session.claudeSessionId) {
        try { require('./claude-resume').record(session.convId, { sessionId: session.claudeSessionId, key: session.key, history: session.history, cwd: session.cwd }); } catch (_) {}
      }
      if (child.stdout) child.stdout.on('data', session.idleDrain);
      if (child.stderr) child.stderr.on('data', session.idleDrain);
      setCliSessionIdle(session);
    };

    let sawEvent = false;
    const plainLines = [];
    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed[0] !== '{') {
        // OpenCode's JSON run prints only events; anything else (a plugin's own print) is not the answer.
        if (resolved.kind === 'opencode') return;
        // So do these. A line of npm's or a wrapper's own stood in the answer; it counts only when no event ever comes.
        if (JSON_ENGINES.has(resolved.kind)) { if (!sawEvent && plainLines.length < 200) plainLines.push(line); return; }
        state.streamedText += (state.streamedText ? '\n' : '') + line;
        onDelta(line, false);
        forwardEmit({ type: 'text', text: line });
        return;
      }
      try {
        const parsed = JSON.parse(trimmed);
        // Said when Claude Code has opened the session, not before: it may be gone.
        if (!sawEvent && sess && sess.resumed && parsed && parsed.type !== 'result') forwardEmit({ type: 'notice', text: 'Resumed this chat\'s Claude session: only your new message was sent.' });
        sawEvent = true;
        if (isCopilotAcp && parsed && typeof parsed === 'object' && (parsed.jsonrpc === '2.0' || parsed.method === 'session/update' || parsed.id != null)) {
          if (parsed.method === 'session/request_permission' && parsed.id != null) {
            // Hunt 44: without --yolo Copilot asks here; unanswered, the turn hung. Answer by the chat's mode.
            const reply = copilotAcpPermissionReply(parsed.params, permissions);
            try { if (child && child.stdin && child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { outcome: reply.outcome } }) + '\n'); } catch (_) {}
            if (!reply.allowed) {
              const t = (parsed.params && parsed.params.toolCall && parsed.params.toolCall.title) || 'a tool';
              forwardEmit({ type: 'notice', text: `Copilot asked to run ${t}; Akron declined it in this permission mode.` });
            }
          } else if (parsed.method === 'session/update' && parsed.params && parsed.params.update) {
            const u = parsed.params.update;
            if (u.sessionUpdate === 'agent_message_chunk' && u.content && typeof u.content.text === 'string' && u.content.text) {
              copilotSay(`after ${state.acpSteps || 0} steps`, u.content.text, state, forwardEmit, onDelta);
            } else if (u.sessionUpdate === 'agent_thought_chunk' && u.content && typeof u.content.text === 'string' && u.content.text) {
              onDelta(u.content.text, true);
              forwardEmit({ type: 'thinking', text: u.content.text });
            } else if (u.sessionUpdate === 'tool_call') {
              state.acpSteps = (state.acpSteps || 0) + 1;
              const tName = u.title || u.name || 'tool';
              const args = u.rawInput || u.input || {};
              const fp = extractFileEditPath(tName, args);
              if (fp) forwardEmit({ type: 'file_edit', path: fp, tool: tName });
              forwardEmit({ type: 'tool_use', id: u.toolCallId || u.id || '', name: tName, args });
              forwardEmit({ type: 'tool', id: u.toolCallId || u.id || '', name: tName, args });
            } else if (u.sessionUpdate === 'tool_call_update' && (u.status === 'completed' || u.status === 'failed')) {
              forwardEmit({ type: 'toolResult', id: u.toolCallId || u.id || '', name: u.title || 'tool', result: acpToolOutput(u), isError: u.status === 'failed' });
            }
          } else if (parsed.id === 3) {
            if (parsed.error) {
              state.cliError = String((parsed.error && parsed.error.message) || parsed.error || 'Copilot ACP failed');
            } else if (parsed.result && parsed.result.usage && typeof parsed.result.usage === 'object') {
              const ru = parsed.result.usage;
              const inTok = Number(ru.inputTokens || ru.input_tokens) || 0;
              const outTok = Number(ru.outputTokens || ru.output_tokens) || 0;
              state.usage = { input_tokens: inTok, output_tokens: outTok, total_tokens: Number(ru.totalTokens || ru.total_tokens) || (inTok + outTok) };
            }
            if (!settled) {
              settled = true;
              cleanup();
              killChildTree(child);
              if (state.cliError) {
                const cerr = new Error(state.cliError);
                if (state.streamedText && state.streamedText.trim()) { cerr.partialContent = state.streamedText; cerr.transient = true; }
                reject(cerr);
                return;
              }
              const content = state.streamedText || state.resultText || state.finalText || '';
              forwardEmit({ type: 'done_usage', usage: turnUsageOf(state), model: state.model });
              if (!omitModel && (!spawnImpl || forceWarmPool === true)) {
                const wTimer = setImmediate(() => {
                  warmCliWorker(provider, { cwd, permissions, runtimes, resolveBin, userRuntimesDir, spawnImpl, forceWarmPool }).catch(() => {});
                });
                if (wTimer && typeof wTimer.unref === 'function') wTimer.unref();
              }
              resolve({
                role: 'assistant',
                content,
                tool_calls: [],
                cliHandledTools: !singleTurn,
                cliEditedFiles: [...editedFiles],
                ...(singleTurn ? { cliSteps: [...steps.values()] } : {}),
                finish_reason: 'stop',
                model: state.model,
                usage: turnUsageOf(state),
              });
            }
          }
          return;
        }
        if (parsed && typeof parsed.session_id === 'string' && parsed.session_id) {
          if (session) session.claudeSessionId = parsed.session_id;
          else if (warm && resolved.kind === 'claude') state.ephemeralSessionId = parsed.session_id;
        }
        if (resolved.kind === 'opencode') {
          opencodeCli.parseEvent(parsed, state, forwardEmit, onDelta);
        } else if (!(resolved.kind === 'cursor' && cursorCli.parseEvent(parsed, state, forwardEmit, onDelta))) {
          parseNdjsonEvent(parsed, state, forwardEmit, onDelta, onToolDelta);
        }
        if (session && isCliSessionTurnBoundary(session.protocol, parsed)) {
          // The first turn's own `result` after Akron already asked it to go on (F20) is not the end.
          if (state.checkInSkipResults > 0) state.checkInSkipResults -= 1;
          else state.boundarySeen = true;
        }
        // Item 92 F20: the turn ended on the model's short reply to Claude Code's own "the user hasn't heard from you
        // in a while" check-in, not on its answer. Hold the settle, look at the CLI's log, and ask once, in the same
        // live session, for the rest of the task. Only a short one-paragraph reply is looked at, so ordinary turns
        // never wait.
        const checkIn = require('./claude-checkin');
        if (session && session.protocol === 'claude-stream-json' && state.turnComplete && !settled
          && !state.checkInDone && !state.cliError && !state.rateLimitError && checkIn.looksLikeCheckInReply(state.lastMessageText || state.finalText)) {
          state.checkInDone = true;
          state.checkInPending = true;
          checkIn.waitTurnEndedOnCheckIn(session.claudeSessionId, cwd, state.lastMessageText || state.finalText, { timeoutMs: 1500 }).then((yes) => {
            state.checkInPending = false;
            if (yes && !settled && cliSessionAlive(session)) {
              try {
                child.stdin.write(cliSessionUserLine(session.protocol, checkIn.CONTINUE_TEXT));
                state.checkInResumed = true;
                state.turnComplete = false;
                if (!state.boundarySeen) state.checkInSkipResults = 1;
                state.boundarySeen = false;
                return;
              } catch (_) {}
            }
            afterTurnLine();
          }, () => { state.checkInPending = false; afterTurnLine(); });
          return;
        }
        if (state.checkInPending) return;
        afterTurnLine();
      } catch (_) {}
    };

    const nothingRan = () => !state.streamedText && !state.resultText && !state.finalText && toolCount === 0 && editedFiles.size === 0 && state.seenToolIds.size === 0;
    const staleSession = () => {
      if (sess.resumed) { try { require('./claude-resume').forget(session.convId); } catch (_) {} }
      return Object.assign(new Error(`${resolved.kind} CLI session ended unexpectedly`), { _sessionStale: true });
    };

    function afterTurnLine() {
      try {
        settleAtEndOfTurn();
        if (session && state.boundarySeen) {
          state.boundarySeen = false;
          if (!settled) {
            settled = true;
            cleanup();
            if (state.cliError || state.rateLimitError) {
              releaseSession(false);
              reject(sess.resumed && nothingRan() && /no conversation found/i.test(state.cliError || '') ? staleSession() : buildCliFailure(0));
              return;
            }
            finishSuccess();
          }
          releaseSession(!state.cliError);
        }
      } catch (_) {}
    };

    // buf holds only the unfinished tail line; buf[0..scanned) is known to hold no newline, so each
    // chunk is searched from there (not rescanned from 0). A single pending line over the cap is
    // dropped (and the rest of it skipped up to its newline) so a newline-less flood stays bounded.
    const STDOUT_LINE_CAP = 8 * 1024 * 1024;
    let scanned = 0;
    let skippingLine = false;
    const consumeStdout = (textChunk) => {
      buf += textChunk;
      let idx;
      for (;;) {
        idx = buf.indexOf('\n', scanned);
        if (idx === -1) break;
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        scanned = 0;
        if (skippingLine) { skippingLine = false; continue; }
        handleLine(line);
      }
      scanned = buf.length;
      if (buf.length > STDOUT_LINE_CAP) {
        if (!skippingLine) { try { console.warn('[cli-runner] dropped an oversized stdout line (over 8 MB without a newline)'); } catch (_) {} }
        skippingLine = true;
        buf = '';
        scanned = 0;
      } else if (skippingLine) {
        buf = '';
        scanned = 0;
      }
    };
    if (buf) consumeStdout('');

    function onStdoutData(chunk) { if (watchdog) watchdog.raw(); consumeStdout(decodeChunk(child, 'out', chunk)); }
    function onStderrData(chunk) { if (watchdog) watchdog.raw(); stderrBuf += decodeChunk(child, 'err', chunk); if (stderrBuf.length > 65536) stderrBuf = stderrBuf.slice(-65536); }
    if (child.stdout) child.stdout.on('data', onStdoutData);
    if (child.stderr) child.stderr.on('data', onStderrData);
    if (isCopilotAcp && child.stdin && child.stdin.writable) {
      const warmPrompt = systemPrompt ? `<system_instructions>\n${systemPrompt}\n</system_instructions>\n\n${prompt}` : prompt;
      try {
        child.stdin.write(JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'session/prompt',
          params: { sessionId: acpSessionId, prompt: [{ type: 'text', text: warmPrompt }] },
        }) + '\n');
      } catch (_) {}
    }

    // One error shape for a failed turn, whether the process exited or a
    // persistent session reported the failure in its `result` line.
    function buildCliFailure(code, exitSignal = null) {
      if (state.rateLimitError) {
        const lim = state.limitNotice;
        const err = new Error(lim ? cliNotices.limitMessage(resolved.kind, lim) : state.rateLimitError);
        err.status = 429;
        err.transient = true;
        if (lim) {
          // A spent subscription window: true of the whole account (or one model
          // family) until it resets, so failover must not walk its other models.
          err.subscriptionLimit = true;
          err.limitScope = lim.scope || 'account';
          err.limitFamily = lim.family || '';
          err.limitType = lim.type || lim.window || '';
          if (lim.resetAtMs > Date.now()) { err.resetAtMs = lim.resetAtMs; err.retryAfterMs = lim.resetAtMs - Date.now(); }
          err.human = true;
        }
        if (state.streamedText && state.streamedText.trim()) err.partialContent = state.streamedText; // limit hit mid-reply
        return withProgress(err);
      }
      const cleanedStderr = stripBenignCliStderr(stderrBuf);
      const said = cliErrors.plainError(state.cliError || cleanedStderr || state.lastError || stderrBuf); // no JSON envelope, no colour codes
      let rawErrText = said.text;
      if (resolved.kind === 'kimi' && /Prompt turn ended with reason:\s*failed/i.test(rawErrText)) {
        const kimiDetail = extractKimiLastTurnError();
        if (kimiDetail) rawErrText = `${rawErrText} — ${kimiDetail}`;
      }
      // A process that stopped before its own end of turn says so, with the CLI's own reason after it.
      // Mid-turn (it had already written or used a tool) it is the turn's error, not a reason to hand
      // the work to another model; a CLI that failed before doing anything still fails over as before.
      const stopped = !state.cliError && Boolean(exitSignal || code !== 0) && !state.turnComplete && !state.resultSeen;
      const midTurn = stopped && Boolean((state.streamedText && state.streamedText.trim()) || toolCount || editedFiles.size);
      let msg = stopped && (midTurn || exitSignal || !rawErrText)
        ? `The ${cliDisplayName(resolved.kind)} process stopped before finishing (${exitSignal ? `signal ${exitSignal}` : `exit code ${code}`})${rawErrText ? `: ${String(rawErrText).trim().slice(0, 300)}` : ''}`
        : (rawErrText || (code === 0 ? `${cliDisplayName(resolved.kind)} ended without an answer.` : `${resolved.kind} CLI exited with code ${code}`));
      if (/no longer supported for Gemini Code Assist for individuals/i.test(msg)) {
        msg = 'Google deprecated individual consumer OAuth on gemini-cli. Use Antigravity CLI (agy) in Settings → Runtimes & Updates (https://antigravity.google) or configure a GEMINI_API_KEY.';
      }
      const err = new Error(msg);
      cliErrors.classify(err, {
        kind: resolved.kind,
        status: said.status,
        midTurn,
        signedOut: (resolved.kind === 'cursor' && cursorCli.isNotSignedIn(msg)) || (resolved.kind === 'opencode' && opencodeCli.isNotSignedIn(msg)),
        limited: resolved.kind === 'cursor' && /usage limit|hit your limit|out of (?:fast )?requests|resource[_ ]exhausted/i.test(msg),
        onSignedOut: noteSignedOut,
      });
      if (stopped) err.cliStopped = { signal: exitSignal || '', code: code == null ? null : code };
      if (midTurn) {
        // An error, not a hand-over: no other model "finishes it from where it stopped".
        if (state.streamedText && state.streamedText.trim()) err.partialReply = state.streamedText;
      } else if (state.streamedText && state.streamedText.trim()) err.partialContent = state.streamedText;
      withProgress(err);
      err._canRetryWithoutModel = !omitModel && cliErrors.refusesModel(rawErrText, resolved.kind);
      return err;
    }

    function onChildError(err) {
      cleanup();
      if (session) disposeCliSession(session.convId, 'process_error', session);
      if (!settled) { settled = true; reject(err); }
    }

    function onChildClose(code, exitSignal) {
      cleanup();
      if (resolved.kind === 'antigravity') { try { require('./plan-usage').noteAntigravityTurn(); } catch (_) {} } // item 84: fresh limits soon
      if (session) disposeCliSession(session.convId, 'process_exited', session);
      if (settled) return;
      if (buf.trim()) handleLine(buf);
      if (settled) return; // the last line carried the end-of-turn marker
      settled = true;
      if (!sawEvent && plainLines.length) { // not one event: what it wrote is its answer, or its reason for failing
        const said = plainLines.join('\n');
        if (exitSignal || code !== 0) stderrBuf = [stderrBuf.trim(), said].filter(Boolean).join('\n');
        else { state.streamedText = said; onDelta(said, false); forwardEmit({ type: 'text', text: said }); }
      }

      if (signal && signal.aborted) {
        reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
        return;
      }
      if (state.rateLimitError) { reject(buildCliFailure(code)); return; }
      // Only when nothing ran yet: a session that died after running tools must not run them again (re-hunt 43).
      // Nor may one that Claude Code could not resume ("No conversation found with session ID"): it starts afresh with the whole chat.
      if (session && (sess.reused || sess.resumed) && nothingRan()) {
        reject(staleSession()); // the kept process died before answering: rerun on a fresh one
        return;
      }
      // The same for an OpenCode session that was deleted in OpenCode since the last message.
      if (ocResume && nothingRan() && /session\b.{0,80}\bnot found/i.test(state.cliError || stderrBuf)) {
        try { opencodeCli.forgetSession(conversationId); } catch (_) {}
        reject(Object.assign(new Error('OpenCode session not found'), { _sessionStale: true }));
        return;
      }
      if (state.cliError || (code !== 0 && !state.streamedText && !state.resultText && !state.finalText)) {
        reject(buildCliFailure(code, exitSignal));
        return;
      }
      // Killed by a signal, or exited non-zero, before its result / end-of-turn event: the turn did
      // not finish, whatever text came first (5 Dec 2026: a Claude Code child killed mid-turn ended
      // `akron -p` with ok: true and "Now let me run the tests." as the answer).
      if ((exitSignal || code !== 0) && !state.turnComplete && !state.resultSeen) {
        reject(buildCliFailure(code, exitSignal));
        return;
      }
      // Re-hunt 42: exit 0 with no answer, no tool step, no end-of-turn event and an error on stderr
      // (a bad flag, a config error) was shown as a finished, empty answer. It is a failed turn. With nothing on stderr it was an empty bubble.
      if (code === 0 && !state.streamedText && !state.resultText && !state.finalText && !state.turnComplete && !state.resultSeen
        && state.seenToolIds.size === 0 && editedFiles.size === 0) {
        reject(buildCliFailure(code, exitSignal));
        return;
      }
      finishSuccess();
    }
    child.on('error', onChildError);
    child.on('close', onChildClose);
  });
  };

  // A model this account does not have (OpenAI drops old ones from its plans): Codex's own list names one that
  // it has, and that one answers. Said once in a chat; the next turns take it at once.
  const codexKind = resolved.kind === 'codex' || resolved.kind === 'chatgpt';
  const moveModel = (from, to, why) => {
    provider = { ...provider, model: to.id, ...(Array.isArray(to.thinkingLevels) && !to.thinkingLevels.includes(String(provider.reasoningLevel || '')) ? { reasoningLevel: '' } : {}) };
    const told = `${conversationId}|${from}|${to.id}`;
    if (conversationId && codexMoves.told.has(told)) return;
    if (codexMoves.told.size > 2000) codexMoves.told.clear();
    codexMoves.told.add(told);
    try { emit({ type: 'notice', text: `${why}, so ${to.label || to.id} from Codex's own list answers. You can choose it in the model menu.` }); } catch (_) {}
    try { emit({ type: 'provider_rescued', from, to: to.id, reason: why }); } catch (_) {}
  };
  const wanted = String((provider && provider.model) || '');
  const notOffered = `Codex does not offer "${wanted}" to your account`;
  const known = codexKind && wanted ? codexMoves.get(resolved.bin, wanted) : null;
  if (known) moveModel(wanted, known, notOffered);

  const runWithRetries = async () => {
    const refused = [];
    let moved = null;
    let updated = false;
    let omitModel = false;
    for (;;) {
      try {
        const answer = await runOnce(omitModel, resolved.bin).catch((err) => {
          if (err && err._sessionStale && !(signal && signal.aborted)) return runOnce(omitModel, resolved.bin);
          throw err;
        });
        if (moved && !omitModel) codexMoves.set(resolved.bin, wanted, moved);
        return answer;
      } catch (err) {
        if (!err || (signal && signal.aborted)) throw err;
        const tooOld = isOutdatedCliError(err.message);
        if (tooOld && !updated) {
          updated = true;
          const why = /\b426\b|upgrade\s+required/i.test(err.message) ? '426 Upgrade Required' : 'this version is too old';
          try { emit({ type: 'notice', text: `Updating ${cliDisplayName(resolved.kind)} automatically (${why})…` }); } catch (_) {}
          await selfHealOutdatedCli(resolved, { runtimes, selfHealUpdate, spawnImpl: effectiveSpawn });
          const refreshed = await resolveCliBinary({ ...(provider || {}), cliBin: '' }, { runtimes, resolveBin, userRuntimesDir });
          if (refreshed && refreshed.bin) resolved = refreshed;
          continue;
        }
        // Still too old for this model (no connection for the update): a model that this Codex knows does the work.
        const oldForModel = tooOld && codexKind && Boolean(wanted) && !err.partialContent;
        if (!(err._canRetryWithoutModel || oldForModel) || omitModel) throw err;
        const why = oldForModel ? `This Codex is too old for "${wanted}"` : notOffered;
        if (codexKind && wanted && (!spawnImpl || forceWarmPool === true)) {
          refused.push(String(provider.model).toLowerCase());
          let list = [];
          try { list = await require('./codex-app-server').listModels({ bin: resolved.bin, env: buildCliRuntimeEnv(resolved.kind, path.basename(String(resolved.bin)).toLowerCase(), provider), spawnImpl: effectiveSpawn }); } catch (_) {}
          if (signal && signal.aborted) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
          const left = list.filter((m) => !refused.includes(m.id.toLowerCase()));
          const next = left.find((m) => m.recommended) || left[0];
          if (next && refused.length < 4) {
            moveModel(wanted, next, why);
            moved = next;
            continue;
          }
          if (list.length) {
            err.message = left.length ? `${why}. Choose another model: ${left.slice(0, 4).map((m) => m.label || m.id).join(', ')}.` : `${why}, and its own list names no other model that answers.`;
            err.human = true;
            throw err;
          }
        }
        // Say so: the reply now comes from the CLI's default model, not the one picked.
        const name = cliDisplayName(resolved.kind);
        try { emit({ type: 'notice', text: `${name} rejected model "${(provider && provider.model) || ''}" — answering with its default model.` }); } catch (_) {}
        // The chip says so too: "grok-4-fast → grok default" (src/utils/modelRescue.js).
        try { if (provider && provider.model) emit({ type: 'provider_rescued', from: provider.model, to: `${codexKind ? 'Codex' : resolved.kind} default`, reason: `${name} does not offer "${provider.model}"` }); } catch (_) {}
        omitModel = true;
      }
    }
  };
  try {
    return await runWithRetries();
  } catch (err) {
    // A failed turn on a continued OpenCode session: the next turn starts a new session with the
    // full history rather than build on one that may hold half of this turn.
    if (opencodeResumedSession && conversationId && !(err && err.name === 'AbortError')) { try { opencodeCli.forgetSession(conversationId); } catch (_) {} }
    throw err;
  }
}

function extractKimiLastTurnError() {
  try {
    const sessRoot = path.join(os.homedir(), '.kimi-code', 'sessions');
    if (!fs.existsSync(sessRoot)) return '';
    const cutoff = Date.now() - 20000;
    const candidates = [];
    for (const wd of fs.readdirSync(sessRoot, { withFileTypes: true })) {
      if (!wd.isDirectory()) continue;
      const wdPath = path.join(sessRoot, wd.name);
      for (const sd of fs.readdirSync(wdPath, { withFileTypes: true })) {
        if (!sd.isDirectory()) continue;
        const logFile = path.join(wdPath, sd.name, 'logs', 'kimi-code.log');
        try {
          const st = fs.statSync(logFile);
          if (st.mtimeMs >= cutoff) candidates.push({ logFile, mtimeMs: st.mtimeMs });
        } catch (_) {}
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const c of candidates.slice(0, 3)) {
      const txt = fs.readFileSync(c.logFile, 'utf8');
      const lines = txt.split(/\r?\n/).reverse();
      for (const line of lines) {
        if (!/errorMessage=/.test(line)) continue;
        const em = /errorMessage="([^"]+)"/.exec(line);
        const sc = /statusCode=(\d+)/.exec(line);
        if (em && em[1]) {
          return sc ? `HTTP ${sc[1]}: ${em[1]}` : em[1];
        }
      }
    }
  } catch (_) {}
  return '';
}

function parseCliModelsOutput(provId, rawText) {
  const txt = String(rawText || '')
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .trim();
  if (!txt) return [];
  let modelCatalog = null;
  try { modelCatalog = require('./model-catalog'); } catch (_) {}
  const ctxFor = (id, explicitWin = 0) => {
    const n = Number(explicitWin);
    if (Number.isFinite(n) && n > 0) return n;
    return modelCatalog ? modelCatalog.contextWindowFor(id, provId) : 0;
  };
  const pretty = (id) => String(id || '')
    .split('-')
    .map((w) => (/^(gpt|o\d+|glm)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');

  // 1. JSON array or { models / data } envelope (including Kimi object-map `models`)
  if (txt.startsWith('{') || txt.startsWith('[')) {
    try {
      const parsed = JSON.parse(txt);
      const rawModels = Array.isArray(parsed) ? parsed : (parsed.models || parsed.data || []);
      if (Array.isArray(rawModels) && rawModels.length) {
        return rawModels.map((m) => {
          const id = String((m && (m.id || m.name || m.model || m.slug)) || m || '').trim();
          if (!id) return null;
          const win = Number(m && (m.contextWindow || m.context_window || m.context_length || m.maxTokens || m.inputTokenLimit)) || 0;
          return {
            id,
            label: String((m && (m.label || m.displayName || m.display_name)) || pretty(id)),
            contextWindow: ctxFor(id, win),
            thinking: m && typeof m.thinking === 'boolean' ? m.thinking : true,
            recommended: Boolean(m && m.default),
          };
        }).filter(Boolean);
      }
      if (!Array.isArray(rawModels) && rawModels && typeof rawModels === 'object') {
        const mapped = Object.entries(rawModels).map(([k, m]) => {
          const id = String(k || (m && m.model) || '').trim();
          if (!id || !m || typeof m !== 'object') return null;
          const win = Number(m.maxContextSize || m.contextWindow || m.context_window || m.maxTokens || 0) || 0;
          return {
            id,
            label: String(m.displayName || m.display_name || m.label || pretty(id)),
            contextWindow: ctxFor(id, win),
            thinking: Array.isArray(m.capabilities) ? m.capabilities.includes('thinking') : (typeof m.thinking === 'boolean' ? m.thinking : true),
            recommended: Boolean(m.default),
          };
        }).filter(Boolean);
        if (mapped.length) return mapped;
      }
    } catch (_) {}
  }

  // 2. CLI bullet format (`* grok-4.7 (default)`) OR two-column tab/space table (`gemini-4-neon-high\tGemini 4 Neon (High)`)
  const out = [];
  const seen = new Set();
  for (const line of txt.split(/\r\n|\r|\n/)) {
    if (/fetching available models/i.test(line.trim())) continue;
    let id = '';
    let tail = '';
    let explicitLabel = '';
    const bullet = /^\s*(?:[*•-]|\d+\.)\s+([a-zA-Z0-9._:/-]{2,80})(.*)$/.exec(line);
    if (bullet) {
      id = bullet[1].trim();
      tail = bullet[2] || '';
    } else {
      const cols = /^\s*([a-zA-Z0-9._:/-]{2,80})(?:\t+|\s{2,})(.+)$/.exec(line);
      if (cols && !/^(name|model|id|available)$/i.test(cols[1].trim())) {
        id = cols[1].trim();
        explicitLabel = cols[2].trim();
        tail = explicitLabel;
      }
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const isDefault = /\(default\)/i.test(tail);
    let explicitWin = 0;
    const mWin = /(\d+(?:\.\d+)?)\s*([mMkK])\b/.exec(tail);
    if (mWin) {
      explicitWin = Math.round(Number(mWin[1]) * (mWin[2].toLowerCase() === 'm' ? 1000000 : 1000));
    }
    out.push({
      id,
      label: explicitLabel || pretty(id),
      contextWindow: ctxFor(id, explicitWin),
      thinking: true,
      recommended: isDefault,
    });
  }
  return out;
}

async function probeCliModels(provId, bin, opts = {}) {
  const id = String(provId || '').trim().toLowerCase();
  if (id === 'copilot' || id === 'github-copilot') {
    let mcModels = [];
    try {
      const mc = require('./model-catalog');
      const snap = mc && typeof mc.snapshot === 'function' ? mc.snapshot() : {};
      // snapshot() gives an ARRAY of entries per provider. Reading it as an id→entry map turned the
      // array indexes into model ids ("0", "1", …) and every refresh added the list again: 1,962
      // "Copilot Auto"-style rows in the picker (plan item 29b, 3 Dec).
      const rows = snap && snap.copilot ? (Array.isArray(snap.copilot) ? snap.copilot : Object.entries(snap.copilot).map(([mid, meta]) => ({ ...(meta || {}), id: (meta && meta.id) || mid }))) : [];
      const seen = new Set();
      for (const meta of rows) {
        const mid = String((meta && meta.id) || '').trim();
        if (!mid || /^\d+$/.test(mid) || seen.has(mid.toLowerCase())) continue;
        seen.add(mid.toLowerCase());
        mcModels.push({ id: mid, label: (meta && meta.label) || mid, contextWindow: Number(meta && meta.contextWindow) || 1000000, thinking: true });
      }
    } catch (_) {}
    return mcModels;
  }
  // Codex lists the models this account can use itself (codex-app-server.js, plan item 38).
  if (id === 'chatgpt' || id === 'codex') {
    if (!bin) return [];
    try {
      return await require('./codex-app-server').listModels({ bin, env: require('./parts').quiet(buildCliRuntimeEnv('codex', path.basename(String(bin)).toLowerCase(), {})) });
    } catch (_) { return []; }
  }
  if (!bin) return [];
  // Item 64: `opencode models`, cached (opencode-cli.js listModels).
  if (id === 'opencode') {
    try {
      return await opencodeCli.listModels(bin, { env: buildCliRuntimeEnv('opencode', path.basename(String(bin)).toLowerCase(), {}), timeoutMs: Number(opts.timeoutMs) || 20000, force: opts.force === true });
    } catch (_) { return []; }
  }
  const argsByProv = {
    grok: ['models'],
    antigravity: ['models'],
    agy: ['models'],
    google: ['models'],
    kimi: ['provider', 'list', '--json'],
    cursor: ['models'],
  };
  const baseName = path.basename(String(bin || '')).toLowerCase();
  if ((id === 'antigravity' || id === 'google') && baseName.startsWith('gemini')) return [];
  const args = opts.args || argsByProv[id];
  if (!args) return [];
  // `cursor-agent models` starts a ~600 MB Node bundle and asks the account: give it longer.
  const timeoutMs = Number(opts.timeoutMs) || (id === 'cursor' ? 20000 : 8000);
  // Hunt 53: the probe used to call execFile(bin) directly. On Windows kimi/cursor/gemini resolve to a .cmd
  // launcher, which execFile cannot start (EINVAL), so the picker was silently empty; and it ran without the
  // turn's env (bundled Node on PATH, NO_OPEN_BROWSER). Same spawn helper and env as the turn path; a timeout
  // kills the whole tree (the .cmd's cmd.exe and its node child), and the reason is kept on the result.
  const platform = opts.platform || process.platform;
  const spawnImpl = winSafeSpawn(typeof opts.spawnImpl === 'function' ? opts.spawnImpl : spawn, platform);
  const env = require('./parts').quiet(buildCliRuntimeEnv(id, baseName, opts.provider || {}));
  const MAX_OUT = 1024 * 1024;
  return new Promise((resolve) => {
    let child = null;
    let timer = null;
    let timedOut = false;
    let settled = false;
    let out = ''; let errOut = '';
    const finish = (models, reason) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const list = Array.isArray(models) ? models : [];
      if (reason) {
        Object.defineProperty(list, 'error', { value: reason, enumerable: false });
        noteProbeFailure(id, reason);
      }
      resolve(list);
    };
    try {
      child = spawnImpl(bin, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return finish([], 'could not start ' + path.basename(String(bin)) + ': ' + String((e && e.message) || e));
    }
    if (!child || typeof child.on !== 'function') return finish([], 'could not start ' + path.basename(String(bin)));
    timer = setTimeout(() => { timedOut = true; killChildTree(child); }, timeoutMs);
    if (child.stdout) child.stdout.on('data', (d) => { if (out.length < MAX_OUT) out += decodeChunk(child, 'out', d); });
    if (child.stderr) child.stderr.on('data', (d) => { if (errOut.length < 8192) errOut += decodeChunk(child, 'err', d); });
    child.on('error', (e) => finish([], 'could not start ' + path.basename(String(bin)) + ': ' + String((e && e.code) || (e && e.message) || e)));
    child.on('close', (code, signal) => {
      if (timedOut) return finish([], path.basename(String(bin)) + ' ' + args.join(' ') + ' did not answer within ' + timeoutMs + ' ms');
      const models = id === 'cursor' ? cursorCli.parseModels(out) : parseCliModelsOutput(id, out);
      if (models.length) return finish(models, '');
      if (code === 0 && !signal) return finish([], '');
      const said = String(errOut || out || '').trim().split('\n')[0].slice(0, 160);
      finish([], path.basename(String(bin)) + ' ' + args.join(' ') + ' failed (' + (signal ? 'signal ' + signal : 'exit ' + code) + (said ? ': ' + said : '') + ')');
    });
  });
}

// One warning per provider and reason, so a broken model probe is visible in the log without flooding it.
const _probeFailuresLogged = new Set();
function noteProbeFailure(id, reason) {
  const key = id + '|' + reason;
  if (_probeFailuresLogged.has(key)) return;
  _probeFailuresLogged.add(key);
  try { console.warn('[cli-runner] model probe for ' + id + ': ' + reason); } catch (_) {}
}

module.exports = {
  decodeChunk,
  credTag,
  cliSessionKey,
  warmSpecForKind,
  planEvent, claudeAsksAkron, withAkronApproval, CLAUDE_PERMISSION_PROMPT_TOOL, patchLineCounts, patchHunks,
  LONG_PROMPT_BYTES, cliSessionMax, CLI_SESSION_TTL_MS,
  noteTripwire,
  CLAUDE_WORKER_TOOLS,
  CLAUDE_PLANNER_TOOLS,
  CLAUDE_REASONER_TOOLS,
  CLAUDE_SOLO_TOOLS,
  soloSessionKeyText,
  cliPermissionFor,
  installRuntimeForProvider,
  needsFirstUseInstall,
  firstUseInstallNotice,
  firstUseInstallError,
  runtimeIdForKind,
  CLI_DEFS,
  providerKind,
  isCliProvider,
  whichOnPath,
  makerDirs,
  winBinExts,
  npmShimTarget,
  winSpawnSpec,
  winSafeSpawn,
  copilotPermissionArgs,
  copilotAcpPermissionReply,
  cliNoAskNotice,
  detectZcodeCli,
  setDefaultRuntimesGetter,
  resolveUserDataRuntime,
  invalidateCliBinaryCache,
  writeIsolatedMcpConfigFile, sweepMcpConfigs, mcpRunDir, releaseMcpConfigOnExit, _mcpConfigs: _writtenMcpConfigs,
  selectMcpServersForPrompt,
  warmCliWorker,
  readWarmHint,
  disposeCliSession,
  disposeAllCliSessions,
  hasCliSession,
  getCliSessionStats,
  clearWarmCliPool,
  getWarmCliPoolStats,
  killChildTree,
  isOutdatedCliError,
  resolveCliBinary,
  probeCliModels,
  parseCliModelsOutput,
  formatMessagesPrompt,
  claudeSkillToolNames,
  mapPermissionMode,
  normalizeAgyModelSlug,
  normalizeKimiModelSlug,
  normalizeCopilotModelSlug,
  getCopilotMcpFlags,
  ensureGeminiTrustedFolder,
  stripBenignCliStderr,
  buildCliInvocation,
  buildCliRuntimeEnv,
  parseNdjsonEvent,
  runCliTurn,
  cliUsageFrom,
  noteLiveUsage,
  turnUsageOf,
};
