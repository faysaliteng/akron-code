'use strict';
// Item 72: one lane for every model call Akron makes besides the user's own turn
// (commit and PR text, reply summaries and suggestions, memory notes, reviews,
// classifiers...). Every such call goes through run() here, which
//   - picks the model: the "cheap" lane uses the account's small fast model
//     (Haiku, Flash, mini...) with the chat's own model as the failover; the
//     "chat" lane keeps the user's model for answers the user reads as replies;
//   - enforces a hard input cap per feature, shared fairly between the messages
//     (and, for diffs, between the files: see fairShare / fitDiff);
//   - caps the output tokens per feature;
//   - records what it cost in the side-call ledger (numbers only), and hands the
//     usage to the running turn when the call happens inside one, so the token
//     chip and the cost line include it.
// docs/SIDE-CALLS.md lists every feature below: where it runs, when, which lane.

const fs = require('fs');
const os = require('os');
const path = require('path');

// lane: 'cheap' = small fast model first; 'chat' = the user's model; 'rows' = the
// caller picks the rows (a reviewer that must differ from the chat model, a vision
// model, the router's own model). inputChars: hard cap on what is sent. local: the
// call may be answered by Akron Tiny on this computer when it is installed (zero
// tokens), as every chatOnce call could before; the others always reach a model.
const FEATURES = {
  'commit-message': { lane: 'cheap', inputChars: 24000, outputTokens: 300, where: 'Source Control > Generate', when: 'user presses Generate' },
  'pr-summary': { lane: 'cheap', inputChars: 32000, outputTokens: 900, where: 'Source Control > PR summary', when: 'user presses Generate' },
  'reply-summary': { local: true, lane: 'cheap', inputChars: 8000, outputTokens: 360, where: 'chat, under a reply', when: 'after a reply, only with "Summary and next steps" on (off by default)' },
  'reply-suggestions': { local: true, lane: 'cheap', inputChars: 8000, outputTokens: 200, where: 'chat, under a reply', when: 'after a reply, only with "Prompt suggestions" on (off by default)' },
  'memory-curate': { local: true, lane: 'cheap', inputChars: 24000, outputTokens: 1600, where: 'Memory > Curate', when: 'user presses Curate' },
  'attention-gate': { local: true, lane: 'cheap', inputChars: 6000, outputTokens: 180, where: 'scheduler', when: 'before a scheduled task that has the attention gate on' },
  'next-edit': { lane: 'cheap', inputChars: 8000, outputTokens: 160, where: 'IDE editor', when: 'after an edit, only when a key or local model is set' },
  'inline-complete': { lane: 'cheap', inputChars: 3000, outputTokens: 96, where: 'IDE ghost text', when: 'while typing in the IDE (cached, debounced)' },
  'terminal-command': { lane: 'cheap', inputChars: 8000, outputTokens: 300, where: 'IDE terminal, Cmd-K', when: 'user asks for a command in plain English' },
  'inline-edit': { lane: 'chat', inputChars: 12000, outputTokens: 4096, where: 'IDE inline edit', when: 'user asks for an inline edit' },
  'background-summary': { lane: 'rows', inputChars: 160000, outputTokens: 900, where: 'agent loop', when: 'once the context passes the background-summary mark, ahead of compaction' },
  'change-review': { lane: 'rows', inputChars: 60000, outputTokens: 1500, where: 'agent loop, end of a turn that edited code', when: 'once per edited turn ("Review changes" on)' },
  'auto-review': { lane: 'rows', inputChars: 16000, outputTokens: 300, where: 'Auto permission mode', when: 'a risky tool call the rules cannot decide' },
  'route-classifier': { local: true, lane: 'rows', inputChars: 8000, outputTokens: 60, where: 'Smart Auto routing', when: 'a turn in Auto routing that the local rules cannot place' },
  'prompt-enhance': { lane: 'rows', inputChars: 14000, outputTokens: 900, where: 'composer wand', when: 'user presses the wand' },
  'compact': { local: true, lane: 'chat', inputChars: 130000, outputTokens: 4000, where: '/compact', when: 'user runs /compact (automatic compaction stays local)' },
  'side-question': { local: true, lane: 'chat', inputChars: 60000, outputTokens: 1200, where: 'side chat pane', when: 'user asks a side question' },
  'slash-command': { local: true, lane: 'chat', inputChars: 60000, outputTokens: 1200, where: '/btw /advisor /recap /brief', when: 'user runs the command' },
  'history-answer': { local: true, lane: 'chat', inputChars: 40000, outputTokens: 1600, where: 'History > Ask', when: 'user asks across past chats' },
  'skill-extract': { local: true, lane: 'chat', inputChars: 40000, outputTokens: 1200, where: 'Learn skill', when: 'user saves a chat as a skill' },
  'verify-ui': { lane: 'rows', inputChars: 20000, outputTokens: 700, where: 'verify_ui tool', when: 'the agent calls verify_ui' },
  'duet-review': { local: true, lane: 'chat', inputChars: 60000, outputTokens: 2000, where: 'Duet review, PR webhook', when: 'user starts a review or a webhook fires' },
  'provider-test': { lane: 'rows', inputChars: 200, outputTokens: 16, where: 'Settings > Providers > Test, Auto-pick ping', when: 'user presses Test or Auto-pick' },
  'model-autopick': { lane: 'rows', inputChars: 20000, outputTokens: 1500, where: 'Settings > Orchestrator > Auto-pick', when: 'user presses Auto-pick (DeepSeek key only)' },
  'fim-complete': { lane: 'rows', inputChars: 8000, outputTokens: 128, where: 'IDE ghost text (FIM endpoint)', when: 'while typing, when a FIM model is configured' },
  'swoopdive-note': { lane: 'cheap', inputChars: 24000, outputTokens: 200, where: 'a chat that works with SwoopDive', when: 'after a job on the screen that you corrected, or that followed another one within 15 minutes; not with Memory off' },
  'chat-once': { local: true, lane: 'chat', inputChars: 120000, outputTokens: 4000, where: 'any other one-shot call', when: 'on request' },
};

function spec(feature) { return FEATURES[feature] || FEATURES['chat-once']; }

// ── fair share ──────────────────────────────────────────────────────────────
/** Split `budget` between items of the given sizes: small items keep all of
 *  theirs, the rest share what is left equally (water-filling). */
function fairShare(sizes, budget) {
  const n = sizes.length;
  const out = new Array(n).fill(0);
  let left = Math.max(0, Math.floor(budget));
  const order = sizes.map((s, i) => [Math.max(0, s | 0), i]).sort((a, b) => a[0] - b[0]);
  for (let k = 0; k < n; k++) {
    const [size, i] = order[k];
    const share = Math.floor(left / (n - k));
    out[i] = Math.min(size, share);
    left -= out[i];
  }
  return out;
}

/** Cut text to `max` characters, keeping the head and a short tail on line boundaries. */
function cutMiddle(text, max, what = 'chars') {
  const s = String(text || '');
  if (s.length <= max) return s;
  if (max < 80) return s.slice(0, Math.max(0, max));
  const note = `\n[… ${s.length - max} ${what} cut by Akron's helper cap]\n`;
  const room = Math.max(0, max - note.length);
  const headLen = Math.floor(room * 0.75);
  let head = s.slice(0, headLen);
  const nl = head.lastIndexOf('\n');
  if (nl > headLen * 0.5) head = head.slice(0, nl);
  let tail = s.slice(s.length - (room - head.length));
  const tnl = tail.indexOf('\n');
  if (tnl >= 0 && tnl < tail.length * 0.5) tail = tail.slice(tnl + 1);
  return head + note + tail;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : ''))).join('');
  return '';
}

/** Hard cap on what a helper sends. System text keeps up to a quarter of the
 *  cap; the other messages share the rest fairly. Images are left alone. */
function capMessages(messages, maxChars) {
  const list = Array.isArray(messages) ? messages : [];
  const total = list.reduce((a, m) => a + textOf(m && m.content).length, 0);
  if (!(maxChars > 0) || total <= maxChars) return { messages: list, capped: false, chars: total };
  const sys = list.map((m, i) => (m && m.role === 'system' ? i : -1)).filter((i) => i >= 0);
  const rest = list.map((m, i) => (m && m.role !== 'system' ? i : -1)).filter((i) => i >= 0);
  const sysSizes = sys.map((i) => textOf(list[i].content).length);
  const sysBudget = Math.min(sysSizes.reduce((a, b) => a + b, 0), Math.floor(maxChars / 4));
  const sysAlloc = fairShare(sysSizes, sysBudget);
  const restAlloc = fairShare(rest.map((i) => textOf(list[i].content).length), maxChars - sysAlloc.reduce((a, b) => a + b, 0));
  const alloc = new Map();
  sys.forEach((i, k) => alloc.set(i, sysAlloc[k]));
  rest.forEach((i, k) => alloc.set(i, restAlloc[k]));
  const out = list.map((m, i) => {
    if (!m) return m;
    const max = alloc.get(i);
    if (typeof m.content === 'string') return m.content.length > max ? { ...m, content: cutMiddle(m.content, max) } : m;
    if (Array.isArray(m.content)) {
      const parts = m.content;
      const texts = parts.map((p) => (p && typeof p.text === 'string' ? p.text.length : 0));
      const pa = fairShare(texts, max);
      return { ...m, content: parts.map((p, k) => (p && typeof p.text === 'string' && p.text.length > pa[k] ? { ...p, text: cutMiddle(p.text, pa[k]) } : p)) };
    }
    return m;
  });
  return { messages: out, capped: true, chars: out.reduce((a, m) => a + textOf(m && m.content).length, 0) };
}

/** Fit a list of per-file diff chunks into `maxBytes`, every file getting a
 *  fair share. Each chunk is { header, body }; headers are always kept. */
function fitDiff(chunks, maxBytes) {
  const sizes = chunks.map((c) => c.body.length);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total <= maxBytes) return { parts: chunks.map((c) => c.body), truncated: false };
  const alloc = fairShare(sizes, maxBytes);
  const parts = chunks.map((c, i) => {
    if (c.body.length <= alloc[i]) return c.body;
    const head = c.header ? c.header + '\n' : '';
    const room = Math.max(0, alloc[i] - head.length - 60);
    let cut = c.body.slice(head.length, head.length + room);
    const nl = cut.lastIndexOf('\n');
    cut = nl > 0 ? cut.slice(0, nl + 1) : '';
    return `${head}${cut}[… ${c.body.length - head.length - cut.length} more bytes of this file's diff not shown]\n`;
  });
  return { parts, truncated: true };
}

// ── model rows ──────────────────────────────────────────────────────────────
const rowKey = (r) => [r && r.baseURL, r && r.model, r && r.oauthProvider, r && r.transport].join('|');
function dedupRows(rows) {
  const seen = new Set();
  return rows.filter((r) => { if (!r || !r.model && !r.baseURL && !r.transport) return false; const k = rowKey(r); if (seen.has(k)) return false; seen.add(k); return true; });
}

const SMALL_RE = /haiku|flash|-mini\b|mini$|nano|lite|small|instant|-fast\b|neon-low|deepseek-chat/i;

/** The rows a helper call runs on, best first. The user's own model is always
 *  the last resort, so a missing small model never fails a helper. */
function rowsFor({ feature, provider, orchestrator, rows } = {}) {
  const llm = require('./llm');
  const norm = (p) => { try { return llm.normalizeProvider(p || {}); } catch (_) { return p; } };
  if (Array.isArray(rows) && rows.length) return dedupRows(rows); // the caller's rows, as given
  const base = norm(provider || {});
  // 'chat' (and 'rows' with no rows given): exactly the model the user picked.
  if (spec(feature).lane !== 'cheap') return dedupRows([base]);
  let chain = [base];
  try { chain = require('./ide/ai-inline').buildProviderChain({ provider, orchestrator, role: 'fast' }) || chain; } catch (_) {}
  const small = chain.filter((r) => r && SMALL_RE.test(String(r.model || '')));
  let fast = null;
  // the raw provider: normalising adds a local baseURL that blocks the first-party swap
  try { fast = norm(require('./orch-router').selectFastConversationalModel(provider || base)); } catch (_) {}
  return dedupRows([...small, fast, base, ...chain]);
}

// ── ledger ──────────────────────────────────────────────────────────────────
// Numbers only (feature, model, tokens, estimated dollars), never text.
function ledgerFile() {
  if (!process.env.AUTOBOT_HOME && (process.env.NODE_TEST_CONTEXT || process.env.AKRON_TEST)) return '';
  const home = process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
  return path.join(home, 'side-calls.json');
}

function emptyLedger() { return { since: new Date().toISOString(), byFeature: {} }; }

// Hunt 58: the ledger was rewritten in place, so a crash mid-write left a truncated file, load() fell back to
// an empty ledger and the next record wiped the cost history. Write a temp file and rename it over.
function writeLedger(f, st) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
    fs.renameSync(tmp, f);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

const ledger = {
  _state: null,
  _listeners: new Set(),
  load() {
    if (this._state) return this._state;
    const f = ledgerFile();
    try { if (f && fs.existsSync(f)) this._state = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) {}
    if (!this._state || typeof this._state !== 'object' || !this._state.byFeature) this._state = emptyLedger();
    return this._state;
  },
  record({ feature, model, usage, inTurn = false } = {}) {
    const st = this.load();
    const u = usage || {};
    const prompt = Number(u.prompt_tokens != null ? u.prompt_tokens : u.input_tokens) || 0;
    const completion = Number(u.completion_tokens != null ? u.completion_tokens : u.output_tokens) || 0;
    const cacheRead = Number(u.cache_read_input_tokens || u.cache_read_tokens) || 0;
    const cacheWrite = Number(u.cache_creation_input_tokens || u.cache_write_tokens) || 0;
    let cost = 0;
    try { cost = require('./usage-estimator').estimateCostUsd(model, { prompt_tokens: prompt, completion_tokens: completion, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite }) || 0; } catch (_) {}
    const key = String(feature || 'chat-once');
    const row = st.byFeature[key] || (st.byFeature[key] = { calls: 0, prompt: 0, completion: 0, cacheRead: 0, cacheWrite: 0, usd: 0, inTurn: 0, lastModel: '', lastAt: '' });
    row.calls += 1;
    row.prompt += prompt;
    row.completion += completion;
    row.cacheRead += cacheRead;
    row.cacheWrite += cacheWrite;
    row.usd = Math.round((row.usd + cost) * 1e6) / 1e6;
    if (inTurn) row.inTurn += 1;
    row.lastModel = String(model || '');
    row.lastAt = new Date().toISOString();
    const f = ledgerFile();
    if (f) { try { writeLedger(f, st); } catch (_) {} }
    const entry = { feature: key, model: String(model || ''), prompt, completion, usd: cost, inTurn };
    for (const fn of this._listeners) { try { fn(entry); } catch (_) {} }
    return entry;
  },
  summary() {
    const st = this.load();
    const rows = Object.entries(st.byFeature).map(([feature, r]) => ({ feature, lane: spec(feature).lane, ...r })).sort((a, b) => b.usd - a.usd || b.calls - a.calls);
    const total = rows.reduce((a, r) => ({ calls: a.calls + r.calls, prompt: a.prompt + r.prompt, completion: a.completion + r.completion, usd: Math.round((a.usd + r.usd) * 1e6) / 1e6 }), { calls: 0, prompt: 0, completion: 0, usd: 0 });
    return { since: st.since, rows, total };
  },
  reset() { this._state = emptyLedger(); const f = ledgerFile(); if (f) { try { writeLedger(f, this._state); } catch (_) {} } return this._state; },
  onRecord(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); },
  _forget() { this._state = null; },
};

// ── the one entry point ─────────────────────────────────────────────────────
/**
 * run({ feature, provider, orchestrator, rows, messages, maxTokens, tools, signal,
 *       cwd, onDelta, onUsage, timeoutMs, cliIdleMs, chatWithFailover })
 *   -> { content, usage, model, capped, rows }
 */
async function run(opts = {}) {
  const feature = FEATURES[opts.feature] ? opts.feature : 'chat-once';
  const s = spec(feature);
  const list = rowsFor({ feature, provider: opts.provider, orchestrator: opts.orchestrator, rows: opts.rows });
  if (!list.length) throw new Error('no model for ' + feature);
  const { messages, capped } = capMessages(opts.messages, s.inputChars);
  const wantOut = Number(opts.maxTokens) > 0 ? Number(opts.maxTokens) : s.outputTokens;
  const maxTokens = Math.min(wantOut, s.outputTokens);
  const withTools = Array.isArray(opts.tools) && opts.tools.length > 0;
  const chat = opts.chatWithFailover || require('./llm').chatWithFailover;
  let idx = 0;
  let streamed = '';
  const msg = await chat({
    list,
    getIndex: () => idx,
    setIndex: (i) => { idx = i; },
    messages,
    tools: withTools ? opts.tools : undefined,
    cwd: opts.cwd || process.cwd(),
    cliSingleTurn: true,
    // No tools: the lean path (a subscription CLI otherwise carries its whole
    // instruction and tool set, about 20,000 tokens per call).
    fastTurn: !withTools,
    leanTurn: !withTools && process.env.AKRON_DISABLE_LEAN_TURNS !== '1',
    ...(s.local ? {} : { localModel: false }),
    signal: opts.signal,
    maxTokens,
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.cliIdleMs ? { cliIdleMs: opts.cliIdleMs } : {}),
    onDelta: (t, thinking) => { if (!thinking && t) { streamed += t; if (typeof opts.onDelta === 'function') opts.onDelta(t, streamed); } },
    emit: () => {},
  });
  const content = msg && typeof msg.content === 'string' && msg.content ? msg.content : streamed;
  const model = String((msg && (msg.servedBy || msg.model)) || (list[idx] && list[idx].model) || '');
  const usage = (msg && msg.usage) || null;
  try { ledger.record({ feature, model, usage, inTurn: typeof opts.onUsage === 'function' }); } catch (_) {}
  if (usage && typeof opts.onUsage === 'function') { try { opts.onUsage(usage, model); } catch (_) {} }
  return { content: String(content || ''), usage, model, capped, rows: list.length };
}

/** A chatOnce-shaped function ({ provider, messages, maxTokens, signal }) bound to a feature. */
function chatFnFor(feature, extra = {}) {
  return (o = {}) => run({ ...extra, ...o, feature });
}

module.exports = { FEATURES, spec, fairShare, cutMiddle, capMessages, fitDiff, rowsFor, run, chatFnFor, ledger, SMALL_RE };
