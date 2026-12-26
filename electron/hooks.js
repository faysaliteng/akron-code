'use strict';
// Akron Bot — lifecycle hooks (Claude Code parity).
//
// Claude Code lets a user attach shell commands, prompts, or agents to ten
// lifecycle events. Akron Bot implements the same ten events and the same
// on-disk contract, so a `.claude/settings.json` hooks block works unchanged.
//
// EVENTS
//   PermissionRequest  PreToolUse  PostToolUse  PostToolUseFailure
//   Notification       Stop        PreCompact   PostCompact
//   UserPromptSubmit   SessionStart
//
// CONFIG  (settings.json)
//   { "hooks": { "PreToolUse": [ { "matcher": "Write|Edit",
//                                  "hooks": [ { "type": "command",
//                                               "command": "node fmt.js",
//                                               "timeout": 30,
//                                               "statusMessage": "formatting" } ] } ] } }
//
// A `matcher` is a regex over the tool name ("" or "*" matches everything).
// Types: `command` works on every event; `prompt` and `agent` are only
// meaningful for tool events (they get the tool call as context).
//
// STDIN (command hooks) — a single JSON object:
//   { session_id, tool_name, tool_input, tool_response, hook_event_name, cwd }
//
// STDOUT — optional JSON:
//   { systemMessage, continue, stopReason, suppressOutput, decision, reason,
//     hookSpecificOutput: { hookEventName, additionalContext,
//                           permissionDecision: "allow"|"deny"|"ask",
//                           permissionDecisionReason, updatedInput } }
//
// Exit code 2 blocks the action; any other non-zero exit is a non-fatal error.
// A `permissionDecision` of "deny" in hookSpecificOutput blocks the tool call.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const EVENTS = [
  'PermissionRequest', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'Notification', 'Stop', 'PreCompact', 'PostCompact',
  'UserPromptSubmit', 'SessionStart', 'SubagentStop',
];

const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest']);
const MAX_HOOK_OUTPUT_BYTES = 50 * 1024;
const MAX_STREAM = MAX_HOOK_OUTPUT_BYTES;

function capHookText(s, limit = MAX_HOOK_OUTPUT_BYTES) {
  const str = String(s == null ? '' : s);
  const bytes = Buffer.byteLength(str, 'utf8');
  if (bytes <= limit) return str;
  const note = `\n...[hook output truncated to ${Math.round(limit / 1024)} KB (was ${bytes} bytes)]`;
  return Buffer.from(str, 'utf8').subarray(0, Math.max(0, limit - Buffer.byteLength(note, 'utf8'))).toString('utf8') + note;
}

function expand(p) { return String(p || '').replace(/^~(?=$|\/)/, os.homedir()); }

function readJSON(file, fb) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  return fb;
}

// Hooks come from the project's .claude/settings.json plus the user-level one.
// Project hooks win on identical matcher+command (last one registered wins).
// The user's own hook files (user-level settings, Akron's hooks.json).
function userHookFiles() {
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return [path.join(claudeDir, 'settings.json'), path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'hooks.json')];
}
function loadHookConfig(cwd) {
  const includeUser = process.env.AUTOBOT_DISABLE_USER_HOOKS !== '1';
  const [userSettings, userHooks] = userHookFiles();
  const projectFile = cwd ? path.join(String(cwd), '.claude', 'settings.json') : null;
  // Hunt 47: each entry is labelled with the list it came from, so a project opened at ~ (whose
  // .claude/settings.json IS the user file) cannot turn the user's own hooks into scrubbed project hooks.
  const sources = [
    includeUser ? { file: userSettings, scope: 'user' } : null,
    projectFile && !(includeUser && path.resolve(projectFile) === path.resolve(userSettings)) ? { file: projectFile, scope: 'project' } : null,
    includeUser ? { file: userHooks, scope: 'user' } : null,
  ].filter(Boolean);
  const merged = {};
  for (const ev of EVENTS) merged[ev] = [];
  for (const { file, scope } of sources) {
    if (scope === 'project') {
      let linkOk = false;
      try { linkOk = require('./claudeconfig').projectFileAllowed(file, cwd); } catch (_) {}
      if (!linkOk) continue;
    }
    const cfg = readJSON(file, null);
    if (!cfg || !cfg.hooks || typeof cfg.hooks !== 'object') continue;
    // The project's own hooks run commands: they count only once the user approved them for this folder.
    if (scope === 'project') {
      let ok = false;
      try { ok = require('./project-trust').areHooksApproved(cwd, cfg.hooks); } catch (_) {}
      if (!ok) continue;
    }
    for (const ev of EVENTS) {
      const list = cfg.hooks[ev];
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (!entry || !Array.isArray(entry.hooks)) continue;
        merged[ev].push({
          matcher: entry.matcher == null ? '' : String(entry.matcher),
          hooks: entry.hooks.filter((h) => h && h.type).map((h) => ({
            type: String(h.type),
            command: h.command ? String(h.command) : null,
            prompt: h.prompt ? String(h.prompt) : null,
            timeout: h.timeout != null && Number.isFinite(Number(h.timeout)) ? Math.min(MAX_HOOK_TIMEOUT_S, Number(h.timeout)) : 60,
            statusMessage: h.statusMessage || h.status_message || null,
            // Plan item 29 (Cursor parity): a hook that fails (crash, timeout, bad exit) blocks the
            // action when failClosed; loop_limit caps how often a Stop hook may send the agent back.
            failClosed: h.failClosed === true || h.fail_closed === true,
            loopLimit: Number.isFinite(Number(h.loop_limit != null ? h.loop_limit : h.loopLimit)) && (h.loop_limit != null || h.loopLimit != null) ? Math.max(0, Math.floor(Number(h.loop_limit != null ? h.loop_limit : h.loopLimit))) : null,
          })),
          source: file,
          scope,
        });
      }
    }
  }
  return merged;
}

function matches(matcher, toolName) {
  const m = String(matcher || '').trim();
  if (!m || m === '*' || m === '.*') return true;
  if (!toolName) return true;
  // SwoopDive's tools were called deepdive before 1.8.62: a hook on the old name goes on running.
  if (/^mcp__computer__swoopdive/.test(toolName) && /deepdive/.test(m)) return matches(m.replace(/deepdive/g, 'swoopdive'), toolName);
  // The bare name stands for all of SwoopDive: with the button on there are only its steps (…swoopdive_steps and so on).
  if (/^mcp__computer__swoopdive_/.test(toolName) && matches(m, 'mcp__computer__swoopdive')) return true;
  try { return new RegExp('^(?:' + m + ')$').test(toolName); } catch (_) {
    return m === toolName;
  }
}

// setTimeout overflows past 2^31-1 ms and then fires after 1 ms; cap a hook at one hour.
const MAX_HOOK_TIMEOUT_S = 3600;
// After the hook's shell exits, how long to keep reading output that is still in the pipes.
const HOOK_EXIT_GRACE_MS = 500;

// A hook from the project folder (a cloned repo's .claude/settings.json) is not the user's own: it runs with the
// MCP minimal allowlist (no API keys or tokens). The user's own hooks (user-level settings) keep the full
// environment they were written against.
// Hunt 47: judged by the entry's scope label from loadHookConfig ('user' | 'project'); without one, only the
// user's own hook files count as user (a path under the folder no longer decides: with the folder at ~, the
// user files sit inside it). Unknown counts as project.
function isProjectHookSource(source, cwd, scope) {
  if (scope === 'user') return false;
  if (scope === 'project') return true;
  if (!source) return true; // unknown: treat as untrusted
  const abs = path.resolve(String(source));
  return !userHookFiles().some((f) => path.resolve(f) === abs);
}
// The environment a command hook runs with, plus the hook vars.
function hookEnv(cwd, src = process.env, { project = true } = {}) {
  const env = project ? require('./mcp-env').minimalEnv(src) : { ...src };
  // git over ssh in a project hook needs the agent socket (a path, not a secret); kept out of the MCP allowlist
  if (project && src && src.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = src.SSH_AUTH_SOCK;
  const projectDir = cwd ? String(cwd) : process.cwd();
  env.CLAUDE_PROJECT_DIR = projectDir;
  env.AKRON_PROJECT_DIR = projectDir;
  for (const k of ['CLAUDE_CONFIG_DIR', 'AUTOBOT_HOME']) if (src && src[k]) env[k] = src[k];
  return env;
}

// `powershell -Command "node guard.js"` ends with 1 whenever the program failed, whatever its own exit code was, so
// a hook that blocks with exit code 2 only counted as a harmless error on Windows (hunt 61). Pass the code on.
function windowsHookScript(command) {
  return `${command}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }`;
}

function runCommandHook(hook, payload, cwd, source, scope) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    const shFile = process.platform === 'win32' ? 'powershell.exe' : require('./paths').defaultPosixShell();
    const shArgs = process.platform === 'win32'
      ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', require('./win-sandbox').psUtf8(windowsHookScript(hook.command))]
      : ['-l', '-c', hook.command];
    // Hunt 46: project hooks get a scrubbed env (the MCP allowlist: PATH, HOME, USER, SHELL, LANG, TMPDIR, locale,
    // proxy, Windows system vars) plus the hook vars, never the app's API keys and tokens; the user's own hooks keep theirs.
    const child = spawn(shFile, shArgs, { cwd: cwd || process.cwd(), windowsHide: true, env: hookEnv(cwd, process.env, { project: isProjectHookSource(source, cwd, scope) }) });
    let out = '';
    let err = '';
    let truncated = false; // stdout went over MAX_STREAM: only its tail is kept
    let graceTimer = null;
    const finish = (r) => {
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      done(truncated ? { ...r, truncated: true } : r);
    };
    // Timeout kills the hook's whole tree: `sh -c` forks the command, so killing the shell alone orphans it.
    const timer = setTimeout(() => { require('./lifecycle').killTree(child, { signal: 'SIGKILL' }); finish({ exitCode: 124, stdout: out, stderr: 'timeout', timedOut: true }); }, Math.min(MAX_HOOK_TIMEOUT_S, Math.max(1, Number(hook.timeout) || 60)) * 1000);
    // Hunt 53: keep the LAST MAX_STREAM characters, not the first. A hook prints prose then its JSON verdict last;
    // keeping the head cut the verdict off, so a permissionDecision "deny" was read as plain prose and ignored.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; if (out.length > MAX_STREAM) { out = out.slice(-MAX_STREAM); truncated = true; } });
    child.stderr.on('data', (d) => { err += d; if (err.length > MAX_STREAM) err = err.slice(-MAX_STREAM); });
    child.on('error', (e) => { finish({ exitCode: 1, stdout: out, stderr: e.message }); });
    // Hunt 46: the hook is finished when its shell EXITS. 'close' waits for every holder of the pipes, so a hook
    // that backgrounds a process (`server &`) stalled until the timeout. After exit we wait a short grace for
    // the remaining output, then stop reading (the background process keeps running).
    child.on('exit', (code) => {
      const exitCode = code == null ? 1 : code;
      if (graceTimer || settled) return;
      graceTimer = setTimeout(() => {
        try { child.stdout.destroy(); } catch (_) {}
        try { child.stderr.destroy(); } catch (_) {}
        finish({ exitCode, stdout: out, stderr: err });
      }, HOOK_EXIT_GRACE_MS);
    });
    child.on('close', (code) => { finish({ exitCode: code == null ? 1 : code, stdout: out, stderr: err }); });
    if (child.stdin) child.stdin.on('error', () => {});
    try {
      child.stdin.write(JSON.stringify(payload || {}));
      child.stdin.end();
    } catch (_) { try { child.stdin.end(); } catch (_) {} }
  });
}

// The result carries a non-enumerable `parsedJson` flag (true when a JSON object was read, false when the text
// was taken as a plain systemMessage) so runEvent can tell a cut-off verdict from prose.
function flagged(obj, parsedJson) {
  Object.defineProperty(obj, 'parsedJson', { value: parsedJson, enumerable: false, configurable: true });
  return obj;
}
function parseHookOutput(stdout) {
  const s = String(stdout || '').trim();
  if (!s) return flagged({}, false);
  // Allow a hook to print prose plus a trailing JSON object.
  const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  // A valid JSON value that is not an object (null from jq, a number, an array) carries no verdict.
  try { return flagged(plain(JSON.parse(s)) ? JSON.parse(s) : {}, true); } catch (_) {}
  const i = s.indexOf('{');
  if (i >= 0) {
    try { const v = JSON.parse(s.slice(i)); if (plain(v)) return flagged(v, true); } catch (_) {}
    // Hunt 53: the first `{` may sit in prose (or in output cut off at the front); the verdict is the LAST
    // object, so walk the `{` positions backwards from the end (bounded).
    let j = s.lastIndexOf('{');
    for (let tries = 0; j > i && tries < 64; tries++, j = s.lastIndexOf('{', j - 1)) {
      try { const v = JSON.parse(s.slice(j)); if (plain(v)) return flagged(v, true); } catch (_) {}
    }
  }
  return flagged({ systemMessage: s }, false);
}

/**
 * Fire an event. Returns an aggregate verdict:
 *   { blocked, reason, additionalContext, systemMessages[], updatedInput, suppressOutput, stop, results[] }
 */
async function runEvent(event, payload = {}, opts = {}) {
  const name = String(event);
  if (!EVENTS.includes(name)) {
    return { blocked: false, reason: '', additionalContext: '', systemMessages: [], results: [], error: `Unknown hook event "${name}".` };
  }
  const config = opts.config || loadHookConfig(opts.cwd);
  const entries = config[name] || [];
  const toolName = payload.tool_name || payload.toolName || '';
  const verdict = {
    blocked: false, reason: '', additionalContext: '', systemMessages: [],
    updatedInput: null, suppressOutput: false, stop: false, results: [],
  };
  if (!entries.length) return verdict;

  const fullPayload = {
    session_id: opts.sessionId || payload.session_id || '',
    hook_event_name: name,
    cwd: opts.cwd || process.cwd(),
    tool_name: toolName,
    tool_input: payload.tool_input || payload.args || {},
    tool_response: payload.tool_response || payload.result || null,
    ...payload,
    hook_event_name: name,
  };

  for (const entry of entries) {
    if (!matches(entry.matcher, toolName)) continue;
    for (const hook of entry.hooks) {
      const ctxNotes = [];
      let res;
      if (hook.type === 'command' && hook.command) {
        if (opts.emit && hook.statusMessage) opts.emit({ type: 'hook', event: name, status: hook.statusMessage });
        try { res = await runCommandHook(hook, fullPayload, opts.cwd, entry.source, entry.scope); } catch (e) {
          // spawn can throw synchronously (bad cwd type): treat it as this hook failing, not the whole event.
          res = { exitCode: 1, stdout: '', stderr: e && e.message ? e.message : String(e) };
        }
      } else if (hook.type === 'prompt' || hook.type === 'agent') {
        // prompt/agent hooks ask a model whether to allow, deny, or ask.
        if (typeof opts.runPrompt !== 'function' || !TOOL_EVENTS.has(name)) {
          // Nothing answers prompt/agent hooks yet: say so instead of skipping silently, and let a
          // PreToolUse hook marked failClosed block the call (it could not give an answer).
          const notice = `${hook.type} hooks are not supported yet; this hook did not run: ${String(hook.prompt || hook.type).slice(0, 80)}`;
          verdict.systemMessages.push(notice);
          verdict.results.push({ event: name, hook: hook.prompt || hook.type, exitCode: null, skipped: true, output: { systemMessage: notice }, stderr: '' });
          if (hook.failClosed && name === 'PreToolUse') {
            verdict.blocked = true;
            verdict.reason = `A hook set to fail closed could not run: ${notice}`;
          }
          continue;
        }
        try {
          const answer = await opts.runPrompt({
            prompt: String(hook.prompt || '') + '\n\n<tool_call>' + JSON.stringify({ tool_name: toolName, tool_input: fullPayload.tool_input }) + '</tool_call>',
            agent: hook.type === 'agent',
          });
          res = { exitCode: 0, stdout: answer || '', stderr: '' };
        } catch (e) {
          res = { exitCode: 1, stdout: '', stderr: e.message };
        }
      } else {
        continue;
      }

      try {
        const parsed = parseHookOutput(res.stdout);
        const record = { event: name, hook: hook.command || hook.prompt || hook.type, exitCode: res.exitCode, output: parsed, stderr: res.stderr };
        verdict.results.push(record);

        if (hook.loopLimit != null) verdict.loopLimit = verdict.loopLimit == null ? hook.loopLimit : Math.min(verdict.loopLimit, hook.loopLimit);
        // Hunt 53: the output went over the cap and no JSON verdict could be read from what is left: the
        // decision is unknown, so a tool-gating hook fails closed instead of letting the call through.
        if (res.truncated && !parsed.parsedJson && (name === 'PreToolUse' || name === 'PermissionRequest')) {
          verdict.blocked = true;
          verdict.reason = `hook output too large to read a decision (over ${Math.round(MAX_HOOK_OUTPUT_BYTES / 1024)} KB, no JSON verdict found): ${String(hook.command || hook.prompt || hook.type).slice(0, 120)}`;
          record.outputTruncated = true;
        }
        // failClosed: a hook that could not give an answer blocks instead of being ignored.
        if (hook.failClosed && (res.timedOut || (res.exitCode !== 0 && res.exitCode !== 2))) {
          verdict.blocked = true;
          verdict.reason = `A hook set to fail closed did not answer (${res.timedOut ? 'timed out' : 'exit ' + res.exitCode}): ${String(hook.command || hook.prompt || hook.type).slice(0, 120)}`;
        }
        // Exit code 2 = block (Example's documented convention).
        if (res.exitCode === 2) {
          verdict.blocked = true;
          verdict.reason = parsed.reason || res.stderr || String(parsed.systemMessage || 'Blocked by PreToolUse hook');
        }
        if (parsed.systemMessage) verdict.systemMessages.push(capHookText(parsed.systemMessage));
        if (parsed.continue === false) { verdict.stop = true; verdict.reason = parsed.stopReason || verdict.reason; }
        if (parsed.suppressOutput) verdict.suppressOutput = true;

        const hs = parsed.hookSpecificOutput;
        if (hs && typeof hs === 'object') {
          if (hs.additionalContext) ctxNotes.push(capHookText(hs.additionalContext));
          if (hs.permissionDecision === 'deny') {
            verdict.blocked = true;
            verdict.reason = hs.permissionDecisionReason || verdict.reason || 'Denied by hook';
          }
          if (hs.permissionDecision === 'ask') verdict.needsAsk = true;
          if (hs.updatedInput && typeof hs.updatedInput === 'object') verdict.updatedInput = hs.updatedInput;
        }
        if (parsed.decision === 'block' || parsed.decision === 'deny') {
          verdict.blocked = true;
          verdict.reason = parsed.reason || verdict.reason;
        }
      } catch (e) {
        // One malformed hook must not discard the verdicts of the others.
        verdict.results.push({ event: name, hook: hook.command || hook.prompt || hook.type, exitCode: res.exitCode, output: {}, stderr: String(e && e.message || e) });
        if (hook.failClosed || res.exitCode === 2) { verdict.blocked = true; verdict.reason = verdict.reason || `A hook could not be processed (${String(e && e.message || e).slice(0, 80)}): ${String(hook.command || hook.prompt || hook.type).slice(0, 120)}`; }
      }
      if (ctxNotes.length) {
        verdict.additionalContext = capHookText(
          verdict.additionalContext ? `${verdict.additionalContext}\n${ctxNotes.join('\n')}` : ctxNotes.join('\n')
        );
      }
    }
  }
  return verdict;
}

/**
 * A per-run cache of loadHookConfig. reset() drops it (the folder changed); get() also reloads when the trust
 * store file changed on disk (hooks approved or revoked mid-run), found by one stat.
 */
function createHookConfigCache(getCwd, load = loadHookConfig) {
  let cfg = null;
  let stamp = '';
  const stampNow = () => {
    try { const st = fs.statSync(require('./project-trust').storeFile()); return st.mtimeMs + ':' + st.size; } catch (_) { return 'none'; }
  };
  return {
    get() {
      const now = stampNow();
      if (!cfg || now !== stamp) {
        try { cfg = load(getCwd()); } catch (_) { cfg = {}; }
        stamp = now;
      }
      return cfg;
    },
    reset() { cfg = null; },
  };
}

// A cached pre-check so a hot loop does not stat settings.json on every call.
function hasHooks(event, cwd) {
  const cfg = loadHookConfig(cwd);
  return Boolean((cfg[event] || []).length);
}

module.exports = { windowsHookScript, isProjectHookSource, EVENTS, TOOL_EVENTS, MAX_HOOK_OUTPUT_BYTES, HOOK_EXIT_GRACE_MS, hookEnv, capHookText, parseHookOutput, loadHookConfig, createHookConfigCache, runEvent, hasHooks, matches };
