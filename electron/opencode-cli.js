'use strict';
/**
 * OpenCode in Akron's chat (plan item 64), through OpenCode's own CLI.
 *
 * Transport: one `opencode run --format json --standalone` process per turn.
 *   - `--format json` prints one JSON event per line (step_start, text, reasoning,
 *     tool_use, step_finish, error), each with the session id, so a turn streams
 *     into Akron's chat like the other CLIs.
 *   - `--standalone` gives the run its own private server that exits with it:
 *     Stop kills the whole tree and nothing is left running in the background
 *     (the default would start OpenCode's long-lived background service).
 *   - `--session <id>` continues the chat's OpenCode session on the next turn, so
 *     OpenCode keeps its own history (tool calls included) and Akron sends only
 *     the new message.
 * `opencode acp` (Agent Client Protocol) was the other choice. It needs a
 * long-lived process per chat, an initialize/session handshake and Akron
 * answering OpenCode's permission requests, and Akron's only ACP path is the
 * Copilot warm worker. The per-turn JSON run carries the same events with none
 * of that state, which is the robust choice for now.
 *
 * Event shapes are those of OpenCode 2.4.x (`opencode run --format json`):
 *   {type:'step_start', sessionID, part:{messageID, type:'step-start'}}
 *   {type:'text'|'reasoning', sessionID, part:{id, messageID, text}}        (a whole segment, or the new tail of it)
 *   {type:'tool_use', sessionID, part:{id, tool, state:{status:'completed'|'error', input, output|error, title}}}
 *   {type:'step_finish', sessionID, part:{reason, cost, tokens:{input, output, reasoning, cache:{read, write}}}}
 *   {type:'error', sessionID, error:{type, message, status?}}
 *   {type:'retry', sessionID, attempt, error}  ·  {type:'background_wait', jobs}
 * A run that ends badly exits with code 1 after its `error` line.
 *
 * Permissions: a non-interactive run cannot ask, so OpenCode rejects whatever its
 * own rules would ask about. Akron's Plan mode runs OpenCode's read-only `plan`
 * agent; Ask keeps OpenCode's own rules (asks become refusals); every other mode
 * adds `--auto` (approve what is not explicitly denied).
 *
 * Models: `opencode models` prints `provider/model` per line for the providers
 * the user connected in OpenCode. Akron ids carry an `opencode/` prefix so they
 * never collide with Claude / Codex rows (`opencode/anthropic/claude-x`).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planSessionTurn } = require('./cli-session-history');

const MODEL_PREFIX = 'opencode/';
/** Runs OpenCode's own default model (no `--model`): whatever the user set in OpenCode. */
const DEFAULT_MODEL_ID = 'opencode/default';
const DEFAULT_MODEL = { id: DEFAULT_MODEL_ID, label: 'OpenCode default model', group: 'opencode' };

// ---------------------------------------------------------------- models

/** Akron model id → the `provider/model[#variant]` that `opencode run -m` takes. */
function wireModel(model) {
  const m = String(model || '').trim();
  if (!m || m.toLowerCase() === DEFAULT_MODEL_ID) return '';
  if (m.toLowerCase().startsWith(MODEL_PREFIX)) {
    const rest = m.slice(MODEL_PREFIX.length);
    // `opencode/tinsel-free` is OpenCode's own provider ("opencode") with one
    // slash; only an id that still names provider/model after the cut is ours.
    if (rest.includes('/')) return rest;
  }
  return m.includes('/') ? m : '';
}

/** `provider/model` → Akron model id. */
function akronModelId(id) {
  const m = String(id || '').trim();
  if (!m || !m.includes('/')) return '';
  return MODEL_PREFIX + m;
}

/** Does this Akron model id belong to OpenCode? */
function isOpencodeModel(model) {
  const m = String(model || '').trim().toLowerCase();
  return m === DEFAULT_MODEL_ID || (m.startsWith(MODEL_PREFIX) && m.slice(MODEL_PREFIX.length).includes('/'));
}

/**
 * `opencode models` prints one `provider/model` per line, e.g.
 *   anthropic/claude-sonnet-5-5
 *   opencode/tinsel-alpha-free
 *   nvidia/moonshotai/kimi-k3.1-pro
 * Anything that is not such an id (log lines, errors) is skipped. A non-empty
 * list starts with "OpenCode default model" (no `--model`).
 */
function parseModels(text) {
  const raw = String(text || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
  const out = [];
  const seen = new Set();
  for (const line0 of raw.split(/\r\n|\r|\n/)) {
    const line = line0.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._@:-]*\/[A-Za-z0-9._@:/+-]{1,200}(?:#[A-Za-z0-9._-]+)?$/.test(line)) continue;
    const id = akronModelId(line);
    const key = id.toLowerCase();
    if (!id || seen.has(key)) continue;
    seen.add(key);
    const cut = line.indexOf('/');
    const prov = line.slice(0, cut);
    const name = line.slice(cut + 1);
    out.push({
      id,
      label: `${name} (${prov})`,
      cliModel: line,
      group: prov,
      ...(/-free\b|:free\b/i.test(name) ? { free: true } : {}),
    });
  }
  return out.length ? [{ ...DEFAULT_MODEL }, ...out] : out;
}

// `opencode models` starts OpenCode (about 5 s on an M-series Mac), so the list is
// cached in memory and in AUTOBOT_HOME/opencode-models.json: a fresh copy (10 min)
// answers at once, a stale one answers at once and refreshes in the background,
// and only the very first call waits for the CLI. `--standalone` keeps the probe
// from starting OpenCode's background service.
const MODELS_TTL_MS = 10 * 60 * 1000;
const MODELS_ARGS = ['models', '--standalone'];
const _modelsMem = new Map(); // bin -> { at, models }
const _modelsFlights = new Map();

function modelsCacheFile() {
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'opencode-models.json');
}

function readModelsCache(bin) {
  const mem = _modelsMem.get(bin);
  if (mem) return mem;
  try {
    const j = JSON.parse(fs.readFileSync(modelsCacheFile(), 'utf8'));
    if (j && j.bin === bin && Array.isArray(j.models)) {
      const hit = { at: Number(j.at) || 0, models: j.models };
      _modelsMem.set(bin, hit);
      return hit;
    }
  } catch (_) {}
  return null;
}

function writeModelsCache(bin, models, now) {
  _modelsMem.set(bin, { at: now, models });
  try {
    fs.mkdirSync(path.dirname(modelsCacheFile()), { recursive: true });
    fs.writeFileSync(modelsCacheFile(), JSON.stringify({ bin, at: now, models }), { mode: 0o600 });
  } catch (_) {}
}

function clearModelsCache() {
  _modelsMem.clear();
  _modelsFlights.clear();
  try { fs.unlinkSync(modelsCacheFile()); } catch (_) {}
}

function runModelsProbe(bin, { env, timeoutMs = 20000, execFileImpl } = {}) {
  const key = String(bin);
  if (_modelsFlights.has(key)) return _modelsFlights.get(key);
  const flight = new Promise((resolve) => {
    try {
      const ex = execFileImpl || require('node:child_process').execFile;
      ex(bin, MODELS_ARGS, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: require('./parts').quiet(env) }, (err, stdout) => {
        resolve(err && !stdout ? null : parseModels(stdout));
      });
    } catch (_) { resolve(null); }
  }).then((models) => {
    // An empty answer (signed out, no providers) is not cached as the truth for 10 minutes.
    if (models && models.length) writeModelsCache(key, models, Date.now());
    return models || [];
  }).finally(() => { if (_modelsFlights.get(key) === flight) _modelsFlights.delete(key); });
  _modelsFlights.set(key, flight);
  return flight;
}

/** The models OpenCode offers, from the cache when it can (see above). Never throws. */
async function listModels(bin, { env, timeoutMs, execFileImpl, ttlMs = MODELS_TTL_MS, now = Date.now(), force = false } = {}) {
  if (!bin) return [];
  const key = String(bin);
  const cached = force ? null : readModelsCache(key);
  if (cached && cached.models.length) {
    if (now - cached.at >= ttlMs) runModelsProbe(key, { env, timeoutMs, execFileImpl }).catch(() => {});
    return cached.models;
  }
  return runModelsProbe(key, { env, timeoutMs, execFileImpl });
}

// ---------------------------------------------------------------- auth

/**
 * `opencode auth list --format json` → { loggedIn, providers }. Signed in means
 * OpenCode has at least one connected provider (a stored credential or an
 * environment key). The list never carries the secrets themselves.
 */
function parseAuthList(text) {
  const raw = String(text || '').trim();
  let arr = null;
  try {
    const j = JSON.parse(raw.slice(raw.indexOf('[')));
    arr = Array.isArray(j) ? j : null;
  } catch (_) { arr = null; }
  if (!arr) {
    // The table form: "Name  Source  stored|environment" rows, or "No authenticated integrations".
    if (!raw || /no authenticated integrations/i.test(raw)) return { loggedIn: false, providers: [] };
    const rows = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => /\b(stored|environment)\s*$/i.test(l));
    return { loggedIn: rows.length > 0, providers: rows.map((l) => l.split(/\s{2,}/)[0]).filter(Boolean) };
  }
  const providers = arr
    .filter((p) => p && Array.isArray(p.connections) && p.connections.length > 0)
    .map((p) => String(p.id || p.name || '').trim())
    .filter(Boolean);
  return { loggedIn: providers.length > 0, providers };
}

const NOT_SIGNED_IN_RE = /no authenticated integrations|no (?:providers?|models?) (?:are )?(?:configured|available|connected)|run ['"`]?opencode auth login|api key (?:is )?(?:missing|required|not set)|missing api key|invalid api key|\b401\b|unauthori[sz]ed/i;

function isNotSignedIn(text) {
  return NOT_SIGNED_IN_RE.test(String(text || ''));
}

// ---------------------------------------------------------------- turns

/** Akron permission mode → `opencode run` flags. */
function permissionArgs(permissions, { resuming = false } = {}) {
  const perm = String(permissions || 'auto').toLowerCase();
  if (perm === 'plan') return ['--agent', 'plan'];
  // A resumed session keeps the agent it last ran: leave Plan explicitly.
  const agent = resuming ? ['--agent', 'build'] : [];
  if (perm === 'ask' || perm === 'default') return agent;
  return [...agent, '--auto'];
}

const SESSION_ID_RE = /^ses_[A-Za-z0-9]{6,64}$/;

/**
 * Headless turn arguments. The prompt goes last after `--` so a prompt that
 * starts with "-" is never read as an option.
 */
function buildArgs({ prompt = '', systemPrompt = '', model = '', permissions = 'auto', omitModel = false, sessionId = '', thinking = false } = {}) {
  const full = systemPrompt ? `<system_instructions>\n${systemPrompt}\n</system_instructions>\n\n${prompt}` : String(prompt || '');
  const args = ['run', '--format', 'json', '--standalone'];
  const sid = SESSION_ID_RE.test(String(sessionId || '')) ? String(sessionId) : '';
  if (sid) args.push('--session', sid);
  const wm = wireModel(model);
  if (wm && !omitModel) args.push('--model', wm);
  args.push(...permissionArgs(permissions, { resuming: Boolean(sid) }));
  if (thinking) args.push('--thinking');
  args.push('--', full);
  return args;
}

const TOOL_NAMES = {
  shell: 'Bash',
  bash: 'Bash',
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  multiedit: 'MultiEdit',
  patch: 'ApplyPatch',
  apply_patch: 'ApplyPatch',
  glob: 'Glob',
  grep: 'Grep',
  list: 'LS',
  ls: 'LS',
  webfetch: 'WebFetch',
  websearch: 'WebSearch',
  codesearch: 'WebSearch',
  todowrite: 'TodoWrite',
  todoread: 'TodoRead',
  subagent: 'Task',
  task: 'Task',
  question: 'AskUserQuestion',
  skill: 'Skill',
  lsp: 'LSP',
  batch: 'Batch',
};

/** OpenCode tool name + input → Akron's tool name and the arg names Akron's UI reads. */
function describeTool(tool, input) {
  const raw = String(tool || 'tool');
  const name = TOOL_NAMES[raw.toLowerCase()] || raw;
  const a = input && typeof input === 'object' && !Array.isArray(input) ? { ...input } : {};
  const fp = a.path || a.filePath || a.file_path;
  if (fp && !a.file_path && /^(Read|Write|Edit|MultiEdit|ApplyPatch)$/.test(name)) a.file_path = String(fp);
  if (name === 'Edit' || name === 'MultiEdit') {
    if (a.oldString != null && a.old_string == null) a.old_string = a.oldString;
    if (a.newString != null && a.new_string == null) a.new_string = a.newString;
  }
  if (name === 'Bash' && a.workdir && !a.cwd) a.cwd = a.workdir;
  return { name, args: a };
}

function toolResultText(state) {
  const s = state && typeof state === 'object' ? state : {};
  if (s.status === 'error') {
    const e = s.error;
    return { text: String((e && typeof e === 'object' ? (e.message || JSON.stringify(e)) : e) || 'tool failed'), isError: true };
  }
  const out = s.output != null ? s.output : (s.content != null ? s.content : '');
  return { text: typeof out === 'string' ? out : JSON.stringify(out), isError: false };
}

/** One step's tokens (`{input, output, reasoning, cache:{read, write}}`) in Akron's usage names. */
function stepUsage(tokens) {
  const t = tokens && typeof tokens === 'object' ? tokens : {};
  const n = (v) => Number(v) || 0;
  const cache = t.cache && typeof t.cache === 'object' ? t.cache : {};
  return {
    input: n(t.input),
    output: n(t.output),
    reasoning: n(t.reasoning),
    cacheRead: n(cache.read),
    cacheWrite: n(cache.write),
  };
}

/** The turn's usage so far (every step added up; the last step's prompt is the context). */
function usageOf(acc) {
  if (!acc) return null;
  const total = acc.input + acc.cacheRead + acc.cacheWrite + acc.output + acc.reasoning;
  return {
    input_tokens: acc.input,
    output_tokens: acc.output,
    ...(acc.cacheRead ? { cache_read_input_tokens: acc.cacheRead } : {}),
    ...(acc.cacheWrite ? { cache_creation_input_tokens: acc.cacheWrite } : {}),
    ...(acc.reasoning ? { reasoning_tokens: acc.reasoning } : {}),
    total_tokens: total,
    ...(acc.context ? { context_tokens: acc.context } : {}),
    ...(acc.steps ? { calls: acc.steps } : {}),
    // OpenCode prices every step itself (0 for a free model or one it has no price for), so its
    // figure is the cost, 0 included (5 Dec: a mock model read "≈ $32.87" at Akron's guessed rate).
    ...(acc.steps ? { cost_usd: Math.round(acc.cost * 1e6) / 1e6 } : {}),
  };
}

function errorText(err) {
  if (!err) return 'OpenCode failed';
  if (typeof err === 'string') return err;
  const msg = String(err.message || err.error || err.type || 'OpenCode failed');
  const status = Number(err.status || err.statusCode) || 0;
  // A 401 reads as a sign-in problem to Akron's error paths; a 403 region or
  // plan refusal must not.
  return status && !new RegExp(`\\b${status}\\b`).test(msg) ? `${msg} (${status})` : msg;
}

/**
 * One parsed `--format json` line → Akron events. Returns true when the line
 * was an OpenCode event (handled or deliberately ignored), false otherwise.
 */
function parseEvent(ev, state, emitEvt, onDelta) {
  if (!ev || typeof ev !== 'object') return false;
  const t = String(ev.type || '');
  const part = ev.part && typeof ev.part === 'object' ? ev.part : {};
  if (!t || !(ev.sessionID != null || ev.part)) return false;
  if (ev.sessionID && !state.sessionId) state.sessionId = String(ev.sessionID);

  if (t === 'step_start') {
    state.opencodeAfterStep = Boolean(state.streamedText);
    return true;
  }

  if (t === 'text') {
    const text = typeof part.text === 'string' ? part.text : '';
    if (!text) return true;
    let piece = text;
    // A new segment after tool calls starts on its own paragraph.
    const segKey = `${part.messageID || ''}:${part.id || ''}`;
    if (state.opencodeLastSeg !== segKey && state.streamedText && !/\n\s*$/.test(state.streamedText) && !/^\s*\n/.test(piece)) piece = '\n\n' + piece;
    state.opencodeLastSeg = segKey;
    state.streamedText += piece;
    onDelta(piece, false);
    emitEvt({ type: 'text', text: piece });
    return true;
  }

  if (t === 'reasoning') {
    const text = typeof part.text === 'string' ? part.text : '';
    if (text) {
      onDelta(text, true);
      emitEvt({ type: 'thinking', text });
    }
    return true;
  }

  if (t === 'tool_use') {
    const st = part.state && typeof part.state === 'object' ? part.state : {};
    const id = String(part.id || part.callID || part.partID || '') || `opencode:${state.seenToolIds.size}`;
    const d = describeTool(part.tool || part.name, st.input);
    if (!state.seenToolIds.has(id)) {
      state.seenToolIds.add(id);
      const fp = /^(Write|Edit|MultiEdit|ApplyPatch)$/.test(d.name) ? String(d.args.file_path || '') : '';
      if (fp) emitEvt({ type: 'file_edit', path: fp, tool: d.name });
      emitEvt({ type: 'tool_use', id, name: d.name, args: d.args });
      emitEvt({ type: 'tool', id, name: d.name, args: d.args });
    }
    if (st.status === 'completed' || st.status === 'error') {
      const r = toolResultText(st);
      emitEvt({ type: 'toolResult', id, name: d.name, result: r.text.slice(0, 200000), isError: r.isError });
    }
    return true;
  }

  if (t === 'step_finish') {
    const s = stepUsage(part.tokens);
    const acc = state.opencodeUsage || (state.opencodeUsage = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, steps: 0 });
    acc.input += s.input;
    acc.output += s.output;
    acc.reasoning += s.reasoning;
    acc.cacheRead += s.cacheRead;
    acc.cacheWrite += s.cacheWrite;
    acc.cost += Number(part.cost) || 0;
    acc.steps += 1;
    const ctx = s.input + s.cacheRead + s.cacheWrite;
    if (ctx) { acc.context = ctx; state.lastContextTokens = ctx; }
    state.usage = usageOf(acc);
    state.opencodeLastReason = String(part.reason || '');
    if (state.opencodeLastReason === 'stop') state.resultSeen = true; // the answer finished (cli-runner onChildClose)
    const u = state.usage;
    emitEvt({
      type: 'cli_live_usage',
      usage: {
        prompt_tokens: acc.input + acc.cacheRead + acc.cacheWrite,
        completion_tokens: acc.output + acc.reasoning,
        total_tokens: u.total_tokens,
        context_tokens: acc.context,
        cached_prompt_tokens: acc.cacheRead,
      },
      model: state.model || '',
    });
    return true;
  }

  if (t === 'error') {
    const msg = errorText(ev.error);
    // OpenCode can retry inside the run and still finish the answer (seen on
    // 5 Dec 2026: four refused attempts, then "ok" and a `stop` step, then the
    // first attempt's error as the run's outcome). An answer that finished
    // stands; the error becomes a notice.
    if (state.streamedText && state.streamedText.trim() && state.opencodeLastReason === 'stop') {
      state.opencodeLateError = msg;
      emitEvt({ type: 'notice', text: `OpenCode reported "${msg.slice(0, 200)}" after the answer finished.` });
    } else {
      state.cliError = msg;
    }
    return true;
  }

  if (t === 'retry') {
    const msg = errorText(ev.error);
    emitEvt({ type: 'notice', text: `OpenCode is retrying${ev.attempt ? ` (attempt ${ev.attempt})` : ''}: ${msg.slice(0, 200)}` });
    return true;
  }

  if (t === 'background_wait') return true;
  return false;
}

/** stderr lines OpenCode prints in a JSON run that are not errors. */
function isBenignStderrLine(line) {
  const t = String(line || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trim();
  return /^(?:permission requested: .*auto-rejecting|waiting for \d+ background jobs?|worktree\s)/i.test(t.replace(/^[!✗>]\s*/, ''));
}

// ---------------------------------------------------------------- sessions

// Per chat: OpenCode's session id, the folder it ran in and a compact copy of the
// history (cli-session-history.sameMessage compares the ends of each message).
// The next turn continues the session only while Akron's history is that history
// plus new user text; an edit, retry or fork starts a new session with the full
// history instead.
const MAX_ENTRIES = 200;

function sessionsFile() {
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'opencode-sessions.json');
}

function loadSessions() {
  try {
    const j = JSON.parse(fs.readFileSync(sessionsFile(), 'utf8'));
    return j && j.entries && typeof j.entries === 'object' ? j.entries : {};
  } catch (_) { return {}; }
}

function saveSessions(entries) {
  try {
    const ids = Object.keys(entries).sort((a, b) => (entries[b].at || 0) - (entries[a].at || 0));
    for (const id of ids.slice(MAX_ENTRIES)) delete entries[id];
    fs.mkdirSync(path.dirname(sessionsFile()), { recursive: true });
    fs.writeFileSync(sessionsFile(), JSON.stringify({ entries }), { mode: 0o600 });
  } catch (_) {}
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
function compact(history) {
  return (Array.isArray(history) ? history : []).map((m) => {
    const t = norm(m && m.content);
    return { role: m && m.role, content: t.length <= 320 ? t : `${t.slice(0, 160)} ${t.slice(-160)}` };
  });
}

/** After a successful turn: remember this chat's OpenCode session. */
function recordSession(convId, { sessionId, cwd = '', history, now = Date.now() } = {}) {
  if (!convId || !SESSION_ID_RE.test(String(sessionId || ''))) return false;
  const entries = loadSessions();
  entries[String(convId)] = { sessionId: String(sessionId), cwd: String(cwd || ''), at: now, history: compact(history) };
  saveSessions(entries);
  return true;
}

/**
 * Can this chat's next turn continue its OpenCode session?
 * → { ok:true, sessionId, text } (text = only what is new) or { ok:false, reason }.
 */
function planResume(convId, { cwd = '', incoming } = {}) {
  const e = loadSessions()[String(convId || '')];
  if (!e || !e.sessionId) return { ok: false, reason: 'no_session' };
  if (path.resolve(String(e.cwd || '')) !== path.resolve(String(cwd || ''))) return { ok: false, reason: 'folder_changed' };
  const plan = planSessionTurn(e.history, incoming);
  if (!plan.ok) return { ok: false, reason: plan.reason };
  return { ok: true, sessionId: e.sessionId, text: plan.text };
}

function forgetSession(convId) {
  const entries = loadSessions();
  if (!entries[String(convId || '')]) return false;
  delete entries[String(convId)];
  saveSessions(entries);
  return true;
}

module.exports = {
  MODEL_PREFIX,
  DEFAULT_MODEL_ID,
  DEFAULT_MODEL,
  NOT_SIGNED_IN_RE,
  SESSION_ID_RE,
  wireModel,
  akronModelId,
  isOpencodeModel,
  parseModels,
  listModels,
  clearModelsCache,
  modelsCacheFile,
  MODELS_ARGS,
  parseAuthList,
  isNotSignedIn,
  permissionArgs,
  buildArgs,
  describeTool,
  parseEvent,
  isBenignStderrLine,
  sessionsFile,
  recordSession,
  planResume,
  forgetSession,
};
