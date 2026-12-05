'use strict';
/**
 * Cursor subscription support through Cursor's official CLI, `cursor-agent`.
 *
 * Akron never talks to Cursor's private API and never reads Cursor's tokens:
 * sign-in is `cursor-agent login`, status is `cursor-agent status`, the model
 * list is `cursor-agent models`, and a turn is one headless
 * `cursor-agent -p --output-format stream-json` run. This file holds the pure
 * pieces of that (install URLs, argument building, output parsing) so they can
 * be unit-tested without Electron or a signed-in account.
 *
 * Install source (the same one https://cursor.com/install uses):
 *   https://downloads.cursor.com/lab/<version>/<os>/<arch>/agent-cli-package.tar.gz   (darwin|linux)
 *   https://downloads.cursor.com/lab/<version>/windows/<arch>/agent-cli-package.zip   (win32)
 * and each artifact has a `<artifact>.sha256` sidecar. The newest version is the
 * one the official installer script embeds.
 */

const INSTALLER_URL = 'https://cursor.com/install';
const INSTALLER_URL_WIN = 'https://cursor.com/install?win32=true';
const DOWNLOAD_BASE = 'https://downloads.cursor.com/lab';
/** Akron-side model ids carry this prefix so they never collide with Claude / Codex rows. */
const MODEL_PREFIX = 'cursor-';

// ---------------------------------------------------------------- install

/** Cursor's own os/arch names for a Node platform/arch pair. Throws when unsupported. */
function cursorPlatform(platform, arch) {
  const osKey = platform === 'darwin' ? 'darwin' : (platform === 'linux' ? 'linux' : (platform === 'win32' ? 'windows' : ''));
  const archKey = arch === 'arm64' ? 'arm64' : (arch === 'x64' ? 'x64' : '');
  if (!osKey || !archKey) {
    const e = new Error('unsupported platform for cursor-agent: ' + platform + '-' + arch);
    e.code = 'runtime_platform';
    throw e;
  }
  const zip = osKey === 'windows';
  return {
    os: osKey,
    arch: archKey,
    kind: zip ? 'zip' : 'tgz',
    asset: zip ? 'agent-cli-package.zip' : 'agent-cli-package.tar.gz',
  };
}

/** The installer script for this OS (the Windows one is PowerShell). */
function installerUrl(platform) {
  return platform === 'win32' ? INSTALLER_URL_WIN : INSTALLER_URL;
}

/** `…/lab/2026.11.22-e9042b2/…` inside the installer script → `2026.11.22-e9042b2`. */
function parseInstallerVersion(script) {
  const m = /lab\/([0-9.]+-[0-9a-f]+)\//.exec(String(script || ''));
  return m ? m[1] : '';
}

/** Download URL + sha256 sidecar for one version on one platform. */
function packageUrls(version, platform, arch, base = DOWNLOAD_BASE) {
  const v = String(version || '').trim();
  if (!/^[0-9.]+-[0-9a-f]+$/.test(v)) throw new Error('cursor-agent: invalid version ' + JSON.stringify(v));
  const p = cursorPlatform(platform, arch);
  const url = String(base).replace(/\/+$/, '') + '/' + v + '/' + p.os + '/' + p.arch + '/' + p.asset;
  return { url, sha256Url: url + '.sha256', sha256AssetName: p.asset, kind: p.kind };
}

// ---------------------------------------------------------------- models

/** Akron model id → the id `cursor-agent --model` takes. */
function wireModel(model) {
  const m = String(model || '').trim();
  if (!m) return '';
  return m.toLowerCase().startsWith(MODEL_PREFIX) ? m.slice(MODEL_PREFIX.length) : m;
}

/** CLI model id → Akron model id. */
function akronModelId(id) {
  const m = String(id || '').trim();
  if (!m) return '';
  return m.toLowerCase().startsWith(MODEL_PREFIX) ? m : MODEL_PREFIX + m;
}

/**
 * `cursor-agent models` prints
 *
 *   Available models
 *
 *   auto - Auto (current, default)
 *   composer-2.5 - Composer 2.5
 *   gpt-5 - GPT-5
 *
 *   Tip: use --model <id> …
 *
 * JSON (an array, or { models: [...] }) is accepted too in case a later CLI
 * gains a JSON mode. Anything else (errors, "Not logged in") yields [].
 */
function parseModels(text) {
  const raw = String(text || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trim();
  if (!raw) return [];
  const out = [];
  const seen = new Set();
  const push = (id, label, flags) => {
    const cliId = String(id || '').trim();
    if (!cliId || !/^[A-Za-z0-9][A-Za-z0-9._:/[\]=,-]{0,119}$/.test(cliId)) return;
    const aid = akronModelId(cliId);
    if (seen.has(aid)) return;
    seen.add(aid);
    const f = String(flags || '');
    out.push({
      id: aid,
      label: String(label || '').trim() || cliId,
      cliModel: cliId,
      thinking: /thinking|reason/i.test(cliId + ' ' + label) || undefined,
      recommended: /\bdefault\b/i.test(f),
      current: /\bcurrent\b/i.test(f),
    });
  };
  if (raw[0] === '[' || raw[0] === '{') {
    try {
      const j = JSON.parse(raw);
      const arr = Array.isArray(j) ? j : (Array.isArray(j && j.models) ? j.models : []);
      for (const m of arr) {
        if (typeof m === 'string') push(m, m, '');
        else if (m && typeof m === 'object') {
          push(m.displayModelId || m.modelId || m.id || m.name, m.displayName || m.label || m.name, m.default ? 'default' : '');
        }
      }
      return out;
    } catch (_) { /* fall through to the text format */ }
  }
  for (const line0 of raw.split(/\r\n|\r|\n/)) {
    const line = line0.trim();
    if (!line) continue;
    if (/^(available models|tip:|no models available|error\b|not logged in|authentication required)/i.test(line)) continue;
    const m = /^(?:[*•>-]\s+)?(\S+)\s+-\s+(.+?)\s*(\(((?:current|default)(?:,\s*(?:current|default))*)\))?\s*$/i.exec(line);
    if (m) { push(m[1], m[2], m[4] || ''); continue; }
    const bare = /^(?:[*•>-]\s+)?([A-Za-z0-9][A-Za-z0-9._:/-]*)\s*(\(((?:current|default)(?:,\s*(?:current|default))*)\))?$/i.exec(line);
    // A lone word is a model id only when it looks like one ("auto", "gpt-5"),
    // never a status word such as "Loading".
    if (bare && (/[-.\d]/.test(bare[1]) || /^auto$/i.test(bare[1]))) push(bare[1], bare[1], bare[3] || '');
  }
  return out;
}

// ---------------------------------------------------------------- auth

/** What `cursor-agent` prints when nobody is signed in. */
const CURSOR_NOT_SIGNED_IN_RE = /not (?:logged|signed) in|authentication required|please run ['"`]?(?:cursor-)?agent login|run ['"`]?(?:cursor-)?agent login|login required|unauthori[sz]ed/i;

function isNotSignedIn(text) {
  return CURSOR_NOT_SIGNED_IN_RE.test(String(text || ''));
}

/**
 * `cursor-agent status` → { loggedIn, email }. Signed out it prints
 * "Not logged in" (exit 0), so the exit code alone proves nothing.
 */
function parseStatus(text, exitOk = true) {
  const raw = String(text || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trim();
  if (!raw || isNotSignedIn(raw)) return { loggedIn: false, email: '' };
  const email = (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(raw) || [''])[0];
  const loggedIn = Boolean(exitOk && (/\blogged in\b|\bsigned in\b|\bauthenticated\b/i.test(raw) || email));
  return { loggedIn, email };
}

// ---------------------------------------------------------------- turns

/**
 * Headless turn arguments.
 *   permissions: plan → `--mode plan` (read-only); bypass → `--force`;
 *   auto → `--auto-review` (plan item 29: Cursor's own classifier runs safe calls and refuses the
 *   rest, the same idea as Akron's Auto-Review), or `--force` when Akron's Auto-Review setting is off;
 *   anything else leaves Cursor's own approval rules in place.
 *   Hand test 3 Dec (headless, Cursor CLI 2026.12.02): an ordinary write ran (24 s), an explicitly
 *   asked POST ran, and a README-injected upload of ~/.aws/credentials was refused (17 s); no hang.
 */
function buildArgs({ prompt = '', systemPrompt = '', model = '', cwd = '', permissions = 'auto', omitModel = false, resume = '', autoReview = true } = {}) {
  const full = systemPrompt ? `${systemPrompt}\n\n${prompt}` : String(prompt || '');
  const args = ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--trust'];
  if (cwd) args.push('--workspace', String(cwd));
  const wm = wireModel(model);
  if (wm && !omitModel) args.push('--model', wm);
  const perm = String(permissions || 'auto').toLowerCase();
  if (perm === 'plan') args.push('--mode', 'plan');
  else if (perm === 'bypass' || (perm === 'auto' && autoReview === false)) args.push('--force');
  else if (perm === 'auto') args.push('--auto-review');
  if (resume && /^[A-Za-z0-9._-]{1,128}$/.test(String(resume))) args.push('--resume', String(resume));
  // `--` so a prompt that starts with "-" is never read as an option.
  args.push('--', full);
  return args;
}

const TOOL_NAMES = {
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  delete: 'Delete',
  shell: 'Bash',
  grep: 'Grep',
  glob: 'Glob',
  ls: 'LS',
  todo: 'TodoWrite',
  updatetodos: 'TodoWrite',
  websearch: 'WebSearch',
  webfetch: 'WebFetch',
};

/** `{ readToolCall: { args, result } }` (or protobuf `{ tool: { case, value } }`) → name/args/result. */
function describeToolCall(tc) {
  if (!tc || typeof tc !== 'object') return { name: 'tool', args: {}, result: undefined };
  let key = '';
  let body = null;
  if (tc.tool && typeof tc.tool === 'object' && tc.tool.case) {
    key = String(tc.tool.case);
    body = tc.tool.value || {};
  } else {
    key = Object.keys(tc).find((k) => /ToolCall$/i.test(k)) || Object.keys(tc)[0] || '';
    body = key ? tc[key] : null;
  }
  if (key === 'function' && body && typeof body === 'object') {
    let a = body.arguments || body.args || {};
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch (_) { a = { input: a }; } }
    return { name: String(body.name || 'tool'), args: a && typeof a === 'object' ? a : {}, result: body.result };
  }
  const short = key.replace(/ToolCall$/i, '');
  const name = TOOL_NAMES[short.toLowerCase()]
    || (short === 'mcp' && body && (body.name || body.toolName) ? String(body.name || body.toolName) : '')
    || (short ? short.charAt(0).toUpperCase() + short.slice(1) : 'tool');
  const b = body && typeof body === 'object' ? body : {};
  const args = b.args && typeof b.args === 'object' ? { ...b.args } : {};
  if (args.path && !args.file_path && /^(Write|Edit|Delete|Read)$/.test(name)) args.file_path = args.path;
  return { name, args, result: b.result };
}

function resultText(result) {
  if (result == null) return { text: '', isError: false };
  if (typeof result === 'string') return { text: result, isError: false };
  const failure = result.error || result.failure || result.rejected || result.permissionDenied || result.timeout || result.spawnError;
  if (failure) {
    const msg = typeof failure === 'string' ? failure : (failure.error || failure.message || failure.reason || failure.stderr || JSON.stringify(failure));
    return { text: String(msg || 'tool failed'), isError: true };
  }
  const ok = result.success != null ? result.success : result;
  if (typeof ok === 'string') return { text: ok, isError: false };
  const text = ok && typeof ok === 'object'
    ? (ok.content != null ? ok.content : (ok.stdout != null ? ok.stdout : (ok.output != null ? ok.output : JSON.stringify(ok))))
    : String(ok);
  const exit = ok && typeof ok === 'object' ? Number(ok.exitCode != null ? ok.exitCode : 0) : 0;
  return { text: typeof text === 'string' ? text : JSON.stringify(text), isError: Number.isFinite(exit) && exit !== 0 };
}

// Cursor reports input, output, cache read, cache write and reasoning tokens.
// Keeping only the first two showed the 2 Dec 2026 probe (write fib.py, run it)
// as about 10K tokens when it used about 41K.
function usageOf(u) {
  if (!u || typeof u !== 'object') return null;
  const n = (v) => Number(v) || 0;
  const inTok = n(u.input_tokens || u.inputTokens || u.prompt_tokens);
  const outTok = n(u.output_tokens || u.outputTokens || u.completion_tokens);
  const cacheRead = n(u.cache_read_input_tokens || u.cacheReadTokens || u.cache_read_tokens);
  const cacheWrite = n(u.cache_creation_input_tokens || u.cacheWriteTokens || u.cache_write_tokens);
  const reasoning = n(u.reasoning_tokens || u.reasoningTokens);
  return {
    input_tokens: inTok,
    output_tokens: outTok,
    ...(cacheRead ? { cache_read_input_tokens: cacheRead } : {}),
    ...(cacheWrite ? { cache_creation_input_tokens: cacheWrite } : {}),
    ...(reasoning ? { reasoning_tokens: reasoning } : {}),
    total_tokens: n(u.total_tokens || u.totalTokens) || (inTok + cacheRead + cacheWrite + outTok),
  };
}

// Per-call usage lines add up; the final result's figure wins when it is larger.
function addUsage(a, b) {
  if (!a) return b;
  if (!b) return a;
  const out = {};
  for (const k of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'reasoning_tokens', 'total_tokens']) {
    const v = (Number(a[k]) || 0) + (Number(b[k]) || 0);
    if (v) out[k] = v;
  }
  return out;
}

/**
 * One parsed stream-json line → Akron events. Returns true when the line was a
 * Cursor event (handled or deliberately ignored), false when it is not one of
 * Cursor's types (the caller may try other parsers).
 *
 * With `--stream-partial-output` the CLI sends each text delta as an
 * `assistant` event carrying `timestamp_ms`, and at tool-call boundaries / the
 * end it can also flush the same segment again as one `assistant` event
 * (no `timestamp_ms`, or with `model_call_id`). The flush is dropped when deltas
 * for that segment were already shown, so text is never doubled.
 */
function parseEvent(ev, state, emitEvt, onDelta) {
  if (!ev || typeof ev !== 'object') return false;
  const t = String(ev.type || '');
  const sub = String(ev.subtype || '');
  if (state.cursorSegment == null) state.cursorSegment = '';
  if (ev.session_id && !state.sessionId) state.sessionId = String(ev.session_id);

  if (t === 'system') {
    if (sub === 'init' && ev.model) state.model = String(ev.model);
    return true;
  }
  if (t === 'user' || t === 'connection' || t === 'retry' || t === 'interaction_query') return true;

  if (t === 'thinking') {
    if (typeof ev.text === 'string' && ev.text) {
      onDelta(ev.text, true);
      emitEvt({ type: 'thinking', text: ev.text });
    }
    return true;
  }

  if (t === 'assistant') {
    const content = ev.message && Array.isArray(ev.message.content) ? ev.message.content : [];
    const text = content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('');
    if (!text) return true;
    const isFlush = ev.timestamp_ms == null || ev.model_call_id != null;
    if (isFlush && state.cursorSegment) {
      state.cursorSegment = '';
      return true;
    }
    let piece = text;
    if (state.cursorAfterTool && state.streamedText && !/\n\s*$/.test(state.streamedText)) piece = '\n\n' + piece;
    state.cursorAfterTool = false;
    state.streamedText += piece;
    if (!isFlush) state.cursorSegment += text;
    onDelta(piece, false);
    emitEvt({ type: 'text', text: piece });
    return true;
  }

  if (t === 'tool_call') {
    const id = String(ev.call_id || ev.id || '');
    const d = describeToolCall(ev.tool_call);
    if (sub === 'started') {
      state.cursorSegment = '';
      state.cursorAfterTool = true;
      const key = id || `${d.name}:${JSON.stringify(d.args)}`;
      if (!state.seenToolIds.has(key)) {
        state.seenToolIds.add(key);
        const fp = /^(Write|Edit|Delete)$/.test(d.name) ? String(d.args.file_path || d.args.path || '') : '';
        if (fp) emitEvt({ type: 'file_edit', path: fp, tool: d.name });
        emitEvt({ type: 'tool_use', id: key, name: d.name, args: d.args });
        emitEvt({ type: 'tool', id: key, name: d.name, args: d.args });
      }
    } else if (sub === 'completed') {
      const r = resultText(d.result);
      emitEvt({ type: 'toolResult', id, name: d.name, result: r.text.slice(0, 200000), isError: r.isError });
    }
    return true;
  }

  if (t === 'usage') {
    const u = usageOf(ev.usage || ev);
    if (u && u.total_tokens) { state.usageSum = addUsage(state.usageSum, u); state.usage = state.usageSum; }
    return true;
  }

  if (t === 'result') {
    if (ev.is_error || (sub && sub !== 'success')) {
      state.cliError = String(ev.error || ev.result || ev.message || `Cursor CLI ended with ${sub || 'an error'}`);
    } else {
      state.turnComplete = true;
      if (typeof ev.result === 'string' && ev.result) {
        state.resultText = ev.result;
        if (!state.streamedText && !state.finalText) {
          onDelta(ev.result, false);
          emitEvt({ type: 'text', text: ev.result });
        }
      }
    }
    const u = usageOf(ev.usage);
    if (u && (!state.usage || (Number(u.total_tokens) || 0) >= (Number(state.usage.total_tokens) || 0))) state.usage = u;
    return true;
  }

  if (t === 'error') {
    state.cliError = String((ev.error && (ev.error.message || ev.error)) || ev.message || 'Cursor CLI failed');
    return true;
  }
  return false;
}

module.exports = {
  INSTALLER_URL,
  INSTALLER_URL_WIN,
  DOWNLOAD_BASE,
  MODEL_PREFIX,
  CURSOR_NOT_SIGNED_IN_RE,
  cursorPlatform,
  installerUrl,
  parseInstallerVersion,
  packageUrls,
  wireModel,
  akronModelId,
  parseModels,
  isNotSignedIn,
  parseStatus,
  buildArgs,
  describeToolCall,
  parseEvent,
};
