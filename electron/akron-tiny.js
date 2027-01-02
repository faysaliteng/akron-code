'use strict';
// ---- Akron Tiny: the small model that answers for free, on Akron's server ------
//
// Every greeting, reply summary and list of suggested prompts used to be a paid
// model call. Akron Tiny answers those at zero token cost.
//
// Owner, 9 Dec 2026: "akron tiny will be always on server and the local app will be
// lighter". It used to run on each computer (a 1.56 GB MiniCPM5-2B download, a
// node-llama-cpp runtime from npm and about 2 GB of memory while running). Now it
// runs once, on its own machine (tiny-server/), and the app asks akroncode.dev:
//
//   POST /api/app/tiny/complete   { system, user, schema?, maxTokens? } -> { ok, text | json, ms }
//
// under the signed-in device's token. One model serves every user and its router is
// trained centrally from the examples users chose to share (tiny-router.js syncs it).
// Nothing is downloaded or started here; the old local files are removed once
// (cleanupLocalModel). Signed out, offline, switched off in Network & Privacy or with
// the server unreachable, callers fall back exactly as before (built-in small-talk
// reply, the selected model writes the recap). Pure module: no Electron imports.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MODEL = Object.freeze({
  id: 'akron-tiny-1',
  label: 'Akron Tiny',
  base: 'MiniCPM5-2B (OpenBMB) — Apache-2.0',
  where: "Akron's server",
});
const PATH = '/api/app/tiny/complete';

function baseDir() {
  const home = process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
  return path.join(home, 'akron-tiny');
}

// ---------------------------------------------------------------- the switch

function readState() {
  try { const j = JSON.parse(fs.readFileSync(path.join(baseDir(), 'state.json'), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; }
}
function writeState(patch) {
  fs.mkdirSync(baseDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(baseDir(), 'state.json'), JSON.stringify({ ...readState(), ...patch }));
}
function enabled() {
  if (process.env.AKRON_TINY === 'off') return false;
  return readState().enabled !== false;
}
function setEnabled(on) {
  writeState({ enabled: Boolean(on) });
  return status();
}

// ---------------------------------------------------------------- reachability

// After the server says it cannot help (not set up, signed out, unreachable), Tiny steps aside for a
// while so a turn never waits on a call that is known to fail. A model error (502) does not count.
let downUntil = 0;
let lastError = '';
let lastUsedAt = 0;
let lastMs = 0;
const BACKOFF_MS = 10 * 60 * 1000;
const TIMEOUT_BACKOFF_MS = 60 * 1000;
let timeouts = 0; // consecutive timeouts

function signedIn() {
  try { return require('./license').signedIn(); } catch (_) { return false; }
}
function networkAllowed() {
  let ok = true;
  try { ok = require('./net-policy').allowed('tinyServer'); } catch (_) { ok = true; }
  // An organisation whose policy does not allow "Akron hosted models" gets no Tiny: it receives chat text.
  try { if (ok && !require('./org-policy').akronHostedAllowed()) ok = false; } catch (_) {}
  return ok;
}
function isReady() {
  return enabled() && Date.now() >= downUntil && networkAllowed() && signedIn();
}

function status() {
  const on = enabled();
  const signed = signedIn();
  const net = networkAllowed();
  return {
    id: MODEL.id, label: MODEL.label, base: MODEL.base, where: MODEL.where, server: true,
    enabled: on, signedIn: signed, networkAllowed: net, ready: on && signed && net && Date.now() >= downUntil,
    pausedUntil: downUntil > Date.now() ? downUntil : 0, lastError, lastUsedAt, lastMs,
  };
}

// No helper process any more; kept so older callers (app quit) need no change.
function stop() {}

/** Remove what the local Akron Tiny downloaded (model, runtime, helper). Settings and router stay. */
async function cleanupLocalModel() {
  const dir = baseDir();
  let freed = 0;
  for (const name of ['models', 'runtime', 'server.mjs']) {
    const p = path.join(dir, name);
    try {
      const st = await fs.promises.stat(p);
      if (st.isDirectory()) { try { const f = path.join(p, 'MiniCPM5-2B-Q4_K_M.gguf'); freed += (await fs.promises.stat(f)).size; } catch (_) {} } else freed += st.size;
      await fs.promises.rm(p, { recursive: true, force: true });
    } catch (_) {}
  }
  return { freed };
}

// Keys, tokens, emails, home folders and phone numbers out (tiny-dataset clean()), cut to 8,000
// characters. Throws when a non-empty text comes back empty (a scrubber failed): nothing is sent.
function scrub(text) {
  const raw = String(text || '');
  if (!raw.trim()) return '';
  let out = '';
  try { out = require('./tiny-dataset').clean(raw, 8000); } catch (_) { out = ''; }
  if (!out) throw Object.assign(new Error('Akron Tiny: the text could not be cleaned, so nothing was sent'), { scrubFailed: true });
  return out;
}

// Hunt 47: a chat on a model served on this computer (Ollama, LM Studio, any localhost or 127.0.0.1
// endpoint) keeps its text on this computer: Tiny's server is not asked for its small talk or recap.
const LOCAL_IDS = /^(ollama|lmstudio|lm-studio|lm_studio|llamacpp|llama\.cpp|llama-cpp|local)$/i;
function isLocalChat(p) {
  if (!p) return false;
  if (typeof p === 'string') { try { return require('./usage-estimator').isLocalProvider(p); } catch (_) { return false; } }
  if (typeof p !== 'object') return false;
  if ([p.providerId, p.provider, p.transport, p.kind, p.id].some((v) => typeof v === 'string' && LOCAL_IDS.test(v.trim()))) return true;
  const base = String(p.baseURL || p.baseUrl || '').trim();
  // A saved row with a model and no endpoint of any kind runs on Ollama's default (llm.normalizeProvider).
  if (!base) return Boolean(String(p.model || '').trim() && String(p.model).trim().toLowerCase() !== 'auto' && !p.transport && !p.cliMode && !p.oauthProvider && !p.routingMode);
  if (isCloudProxyOnThisComputer(base)) return false;
  try { return require('./usage-estimator').isLocalProvider(base); } catch (_) { return false; }
}
// Hunt 48: Akron's own loopback proxies forward to cloud models (the free-model router on :3001 and its external
// :31415 front, the browser-bot bridge on :8766): their chats are not local, so Tiny stays on for them.
function isCloudProxyOnThisComputer(base) {
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(base) ? base : 'http://' + base); } catch (_) { return false; } // `localhost:3001` has no scheme
  if (!/^(127\.0\.0\.1|localhost|\[::1\])$/i.test(u.hostname)) return false;
  const ports = new Set(['3001', '31415', '8766']);
  try { const p = Number(process.env.FREELM_PORT); if (p) ports.add(String(p)); } catch (_) {}
  return ports.has(String(u.port));
}

function defaultCall(method, pathname, body, opts) {
  return require('./license').authedCall(method, pathname, body, opts);
}

// One request. Rejects on any problem; callers fall back to a normal model.
// `call(method, path, body)` is injectable for tests (default: license.authedCall).
async function complete({ system = '', user = '', schema = null, maxTokens = 200, timeoutMs = 12000, call } = {}) {
  if (!call && !isReady()) throw new Error('Akron Tiny is not available');
  // Hunt 47: everything sent to the Tiny server goes through the same secret and personal-data scrub
  // as the training examples. Fails closed: text that cannot be cleaned is not sent at all.
  const safeSystem = scrub(system);
  const safeUser = scrub(user);
  const doCall = call || defaultCall;
  const t0 = Date.now();
  let timer = null;
  const ac = new AbortController();
  try {
    const r = await Promise.race([
      doCall('POST', PATH, { system: safeSystem, user: safeUser, schema, maxTokens }, { signal: ac.signal, timeoutMs }),
      new Promise((_, reject) => { timer = setTimeout(() => { try { ac.abort(); } catch (_) {} reject(Object.assign(new Error('Akron Tiny took too long'), { timeout: true })); }, timeoutMs); if (timer.unref) timer.unref(); }),
    ]);
    if (!r || r.ok !== true) throw Object.assign(new Error((r && r.error) || 'Akron Tiny failed'), { status: 502 }); // the model's own failure
    timeouts = 0; lastUsedAt = Date.now(); lastMs = Date.now() - t0; lastError = '';
    return { ...r, ms: r.ms || lastMs };
  } catch (e) {
    lastError = String((e && e.message) || e).slice(0, 300);
    const st = e && e.status;
    if (e && e.timeout) { if (++timeouts >= 2) { downUntil = Date.now() + TIMEOUT_BACKOFF_MS; timeouts = 0; } }
    else timeouts = 0;
    if (st === 429) downUntil = Date.now() + 60 * 1000;
    else if (!e.timeout && st !== 502 && st !== 400) downUntil = Date.now() + BACKOFF_MS; // 503 not set up, 401, 404, network
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function _resetBackoff() { downUntil = 0; timeouts = 0; lastError = ''; }

// ---- What goes to the server with small talk ----------------------------------
// The words of the chat and nothing else, made here in one place: an own fixed system text (the caller's holds a
// teammate's instructions, project rules, mentioned files), the new message, and up to EARLIER messages before it,
// each without the note of the last steps, attached files, code and tagged blocks, cut to EARLIER_MAX characters.
// Summaries of a compacted chat and tool results are left out. When the message is more than small talk, Tiny is
// not asked: chat() throws and the caller uses the person's own model or the built-in reply.
const SMALL_TALK_SYSTEM = `You are Akron Code by AkronLogic. Reply to this short message in one or two friendly sentences, in the user's language. No tools.\nActive model on this turn: ${MODEL.label} (on Akron's server)`;
const EARLIER = 4;
const EARLIER_MAX = 600;
const NEW_MAX = 600;
const NOT_SAID_RE = /^\s*(?:TOOL RESULT|\[Context\]|\[auto-continue\]|\[Compacted|<conversation_summary>)|Compacted \d+ earlier messages|Auto-compacted \d+ earlier message|Compacted conversation/;
const TAGGED_RE = /<([a-z][\w-]{2,40})(?:\s[^<>]*)?>[\s\S]*?<\/\1>/gi;
function textOf(c) {
  return typeof c === 'string' ? c : (Array.isArray(c) ? c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n') : '');
}
function said(content) {
  const text = textOf(content);
  if (NOT_SAID_RE.test(text)) return '';
  return require('./user-words').plainWords(text).replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '[code]').replace(TAGGED_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}
function smallTalkOnly(messages) {
  const list = (Array.isArray(messages) ? messages : []).filter(Boolean);
  const system = list.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n');
  if (/<teammate /.test(system)) throw new Error('a teammate answers as itself, not through Akron Tiny');
  if (/<mentioned_context>/.test(system)) throw new Error('a message with something attached is not small talk');
  const last = list[list.length - 1];
  if (!last || last.role !== 'user') throw new Error('nothing to answer');
  const now = said(last.content);
  if (!now) throw new Error('nothing to answer');
  if (require('./user-words').carriesFiles(textOf(last.content)) || (Array.isArray(last.content) && last.content.some((p) => p && p.type !== 'text'))) throw new Error('a message with something attached is not small talk');
  if (now.length > NEW_MAX) throw new Error('too long for small talk');
  const earlier = list.slice(0, -1).filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: said(m.content) })).filter((m) => m.content).slice(-EARLIER)
    .map((m) => ({ role: m.role, content: m.content.length > EARLIER_MAX ? `${m.content.slice(0, EARLIER_MAX)}…` : m.content }));
  return [...earlier, { role: 'user', content: now }];
}

const IDENTITY_Q = /\b(who\s+(are|r)\s+(you|u)|what\s+are\s+you|(which|what)\s+(ai\s+)?model|your\s+name|who\s+(made|built|created)\s+you)\b/i;
function asksIdentity(list) {
  const last = [...(list || [])].reverse().find((m) => m && m.role === 'user' && typeof m.content === 'string');
  return Boolean(last && IDENTITY_Q.test(last.content));
}
// A chat-shaped call: [system?, user] in, an assistant message out, zero tokens.
async function chat(messages, opts = {}) {
  if (opts.provider && isLocalChat(opts.provider)) throw new Error('a local-model chat stays on this computer');
  const turns = smallTalkOnly(messages);
  const system = SMALL_TALK_SYSTEM
    // Item 115 rounds (6 Dec): with the identity sentence always present, the small model answered
    // "how are you?" with it. It is given only when the message asks who or which model this is.
    + (asksIdentity(turns) ? '\nSay exactly: "I\'m Akron Code. This reply came from Akron Tiny, a small model on Akron\'s server at no token cost; real work goes to the model you selected."'
      : '\nAnswer small talk warmly in one short sentence and offer to help. Do not introduce yourself or name a model.');
  const user = turns.length === 1 ? turns[0].content : turns.map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${m.content}`).join('\n\n');
  const r = await complete({ system, user, maxTokens: opts.maxTokens || 220, timeoutMs: opts.timeoutMs, call: opts.call });
  const text = String(r.text || '').trim();
  if (!text) throw new Error('Akron Tiny gave no answer');
  return { role: 'assistant', content: text, tool_calls: [], finish_reason: 'stop', model: MODEL.label, servedBy: MODEL.label, local: true, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, local: true }, ms: r.ms };
}

// The reply recap shown under an answer: one or two sentences plus three next
// prompts, as structured output so it never needs parsing by guesswork.
// The instructions carry one worked example (a login form). An untuned small
// model sometimes copies it: "Add a password reset link to the login form" under
// a reply about something else. A suggestion that uses the example's own subject
// words when the conversation never mentioned them is dropped; with fewer than
// two left, the caller lets the selected model write the recap instead.
const RECAP_EXAMPLE_WORDS = ['login', 'password', 'phone-sized', 'validation'];
function groundedPrompts(prompts, recentText) {
  const said = String(recentText || '').toLowerCase();
  const foreign = RECAP_EXAMPLE_WORDS.filter((w) => !said.includes(w));
  return (prompts || []).filter((p) => { const low = String(p || '').toLowerCase(); return !foreign.some((w) => low.includes(w)); });
}

// Hand test 3 Dec 00:09 (installed 1.7.40): under an answer about Electron fuses Tiny suggested "Check if
// the user needs help with the Akron Code app" and "Confirm the REA connector is still working", and the
// summary ended "The next step is to verify the user's request was fully addressed." Notes to itself, not
// things the user would type. Those are dropped.
const META_PROMPT = /\b(the user|user'?s|the assistant|fully addressed|still working|(was|were) (read|done|handled) correctly|if (they|you) need help)\b/i;
function userPrompts(prompts) { return (prompts || []).filter((p) => !META_PROMPT.test(String(p || ''))); }
const META_SENTENCE = /\b(the user'?s request|fully addressed|the next step is to (verify|check|confirm))\b/i;
function plainSummary(text) {
  const parts = String(text || '').split(/(?<=[.!?])\s+/).filter((x) => x && !META_SENTENCE.test(x));
  return parts.join(' ').trim();
}

const RECAP_SCHEMA = { type: 'object', properties: { summary: { type: 'string' }, prompts: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 } }, required: ['summary', 'prompts'] };
async function recap(recentText, opts = {}) {
  if (opts.provider && isLocalChat(opts.provider)) throw new Error('a local-model chat stays on this computer');
  const r = await complete({
    system: 'You write the recap under an assistant reply. summary: one or two plain sentences on what the assistant just did and where things stand. prompts: exactly three short instructions the USER might send next, each under 90 characters. Each one must name something concrete from the reply: a file, a feature, or a check that was not done. Write them as commands, not questions, as the user would type them; never about \"the user\" or \"the assistant\", and never \"verify the request was addressed\". Example for a reply that added a login form but did not test mobile: {"summary":"Added the login form with validation; the mobile layout is untested.","prompts":["Test the login form on a phone-sized screen","Add a password reset link to the login form","Write tests for the login validation"]}. JSON only.',
    user: String(recentText || '').slice(-6000), // the newest part: the reply and its ACTIONS line come last
    schema: RECAP_SCHEMA,
    maxTokens: 340,
    timeoutMs: opts.timeoutMs || 9000,
    call: opts.call,
  });
  const j = r.json || {};
  const cleaned = (Array.isArray(j.prompts) ? j.prompts : []).map((x) => String(x || '').replace(/^\s*(?:next step:|\d+[.)])\s*/i, '').trim()).filter((x) => x.length > 3 && x.length < 160).slice(0, 3);
  const prompts = userPrompts(groundedPrompts(cleaned, recentText));
  return { summary: plainSummary(String(j.summary || '').replace(/\s*prompts?_?:?\s*$/i, '').trim()), prompts, ms: r.ms };
}


module.exports = {
  asksIdentity, isLocalChat, smallTalkOnly, scrub, recap, groundedPrompts, userPrompts, plainSummary, RECAP_SCHEMA, MODEL, PATH, status, isReady, enabled, setEnabled, complete, chat, stop, baseDir, cleanupLocalModel, _resetBackoff };
