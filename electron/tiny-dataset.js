'use strict';
// Training data for Akron Tiny, collected on this computer only.
//
// Akron Tiny ships untuned: on Akron's own jobs it routed 7 of 10 requests
// correctly and picked the right tools 1 time in 3. To teach it, we need real
// examples of what a request needed. Every turn already produces that answer —
// which model ran, which tools it called, whether a team was used, how it ended
// — so this module writes it down, one short line per turn.
//
// Rules:
//   - Off unless the user turns it on (Settings → Akron Tiny), or
//     AKRON_TINY_DATA=on. AKRON_TINY_DATA=off always wins.
//   - Stays in ~/.autobot/tiny-dataset. Nothing leaves this computer unless the
//     user also turns on "Share my examples" (tiny-share.js, a second switch).
//   - Text is cut to 2,000 characters and passed through the secret and
//     personal-data scrubbers before it is written.
//   - Capped at 50 MB; at the cap, recording stops rather than deleting.

const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_TEXT = 2000;
const MAX_BYTES = 50 * 1024 * 1024;
const KINDS = ['turn', 'triage', 'recap'];

function dir() {
  const home = process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
  return path.join(home, 'tiny-dataset');
}
const stateFile = () => path.join(dir(), 'state.json');

function collecting(env = process.env) {
  if (env.AKRON_TINY_DATA === 'off') return false;
  if (env.AKRON_TINY_DATA === 'on') return true;
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')).collect === true; } catch (_) { return false; }
}
function setCollecting(on) {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(stateFile(), JSON.stringify({ collect: Boolean(on) }), { mode: 0o600 });
  return stats();
}

// Keys, tokens, emails, home paths, ids and phone numbers out; whitespace
// collapsed; cut to `max`. Never throws: a scrubber that fails drops the text.
function clean(text, max = MAX_TEXT) {
  let out = typeof text === 'string' ? text : (text == null ? '' : String(text));
  if (!out) return '';
  out = out.slice(0, max * 4); // bound the work before the regexes run
  try { out = require('./audit-stream').redactSecrets(out).text; } catch (_) { return ''; }
  try { out = require('./skill-extractor').scrubPii(out); } catch (_) { return ''; }
  out = out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return out.length > max ? out.slice(0, max) : out;
}

function files() {
  try { return fs.readdirSync(dir()).filter((f) => /^samples-\d{4}-\d{2}\.jsonl$/.test(f)).sort().map((f) => path.join(dir(), f)); } catch (_) { return []; }
}
function totalBytes() {
  let n = 0;
  for (const f of files()) { try { n += fs.statSync(f).size; } catch (_) {} }
  return n;
}

function readAll({ limit = 0, filter = null } = {}) {
  const keep = typeof filter === 'function' ? filter : null;
  if (limit > 0) return readTail(limit, keep);
  const out = [];
  for (const f of files()) {
    let raw = '';
    try { raw = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    for (const line of raw.split('\n')) {
      if (!line) continue;
      let s = null;
      try { s = JSON.parse(line); } catch (_) { continue; }
      if (!keep || keep(s)) out.push(s);
    }
  }
  return out;
}
// Hunt 53: the newest `limit` samples (those `keep` accepts), oldest first. Files are read from the
// newest and lines parsed from the end, and reading stops as soon as the tail is full: the router's
// 400-turn tail (tiny-router.js examplesNow) no longer parses every sample file after every turn.
function readTail(limit, keep) {
  const out = [];
  const list = files();
  for (let fi = list.length - 1; fi >= 0 && out.length < limit; fi--) {
    let raw = '';
    try { raw = fs.readFileSync(list[fi], 'utf8'); } catch (_) { continue; }
    const lines = raw.split('\n');
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      if (!lines[i]) continue;
      let s = null;
      try { s = JSON.parse(lines[i]); } catch (_) { continue; }
      if (!keep || keep(s)) out.push(s);
    }
  }
  return out.reverse();
}

function stats() {
  const byKind = { turn: 0, triage: 0, recap: 0 };
  for (const s of readAll()) if (s && byKind[s.kind] != null) byKind[s.kind] += 1;
  const bytes = totalBytes();
  return {
    collecting: collecting(), count: byKind.turn + byKind.triage + byKind.recap, byKind, bytes,
    capBytes: MAX_BYTES, full: bytes >= MAX_BYTES, dir: dir(),
  };
}

function clear() {
  for (const f of files()) { try { fs.rmSync(f, { force: true }); } catch (_) {} }
  changes += 1;
  // Hunt 47: the share cursor (tiny-share.js, share.json) counts lines per month file. After a clear
  // the same month file starts again at line 0, so an old cursor would hold back every new example.
  // Only the cursor is reset (merged into what is there, written atomically); the switch and totals stay.
  try {
    const sf = path.join(dir(), 'share.json');
    let s = null;
    try { s = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch (_) { s = null; }
    if (s && typeof s === 'object' && s.cursor && Object.keys(s.cursor).length) {
      const tmp = sf + '.' + process.pid + '.clear.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ ...s, cursor: {} }, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, sf);
    }
  } catch (_) {}
  return stats();
}

// Hunt 47: a cheap stamp of the sample files for caches (tiny-router.js). It changes whenever this
// process adds or clears (the counter) and whenever another process does (the total size): no parsing.
let changes = 0;
function changeStamp() {
  return `${changes}:${files().length}:${totalBytes()}`;
}

// Write one sample. Returns true when it was written.
function add(sample, { now = Date.now() } = {}) {
  try {
    if (!collecting() || !sample || !KINDS.includes(sample.kind)) return false;
    if (totalBytes() >= MAX_BYTES) return false;
    const line = JSON.stringify({ v: 1, at: now, ...sample });
    if (line.length > 64 * 1024) return false;
    fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
    const d = new Date(now);
    const file = path.join(dir(), `samples-${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}.jsonl`);
    fs.appendFileSync(file, line + '\n', { mode: 0o600 });
    changes += 1;
    return true;
  } catch (_) {
    return false; // recording must never break a turn
  }
}

// ---------------------------------------------------------------- one turn

// What Akron puts around an automation's own instructions: its standing note, where it runs, and the event that started it.
const AUTOMATION_RE = /^\s*(?:\[Automation run — unattended[^\]]*\]|\[Execution Environment:[^\]\n]*\]|\[Triggered by file\/git change:[^\]\n]*\]|\[Triggered by [\s\S]*?\n\[End of (?:event|request)\])\s*/;
function ownInstructions(text) {
  let s = String(text || '');
  while (AUTOMATION_RE.test(s)) s = s.replace(AUTOMATION_RE, '');
  return s;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
  return '';
}
function hasImage(content) {
  return Array.isArray(content) && content.some((p) => p && /image/i.test(String(p.type || '')));
}

/**
 * Watches one top-level turn through its events and writes one `turn` sample
 * when it ends. `see(evt)` takes every event the agent loop emits;
 * `finish({ error })` is for a turn that threw before it said `done`.
 */
function turnRecorder({ messages = [], routingMode = '', swarm = false, trivial = false, source = 'chat', words = '', predicted = null, local = false, now = Date.now } = {}) {
  const users = (messages || []).filter((m) => m && m.role === 'user');
  const last = users[users.length - 1];
  // The person's own words, where the window says so (user-words.js): only such a record may be shared (tiny-share.js). Of any
  // other message (a command's text, an automation) the example stays on this computer, without what Akron put around it.
  const { plainWords } = require('./user-words');
  const own = source === 'chat' ? plainWords(words) : '';
  const prompt = clean(own || plainWords(ownInstructions(textOf(last && last.content))));
  const startedAt = now();
  const st = { model: '', route: null, dispatch: null, tools: [], toolIds: new Set(), toolCalls: 0, team: false, failovers: [], usage: null, written: false };

  const write = (outcome) => {
    if (st.written || !prompt) return false;
    st.written = true;
    return add({
      kind: 'turn',
      source,
      prompt,
      ...(own ? { own: true } : {}),
      // Hunt 53: a turn on a model served on this computer is marked, and tiny-share never uploads it.
      ...(local ? { local: true } : {}),
      context: { turns: users.length, hasImages: Boolean(last && hasImage(last.content)), mode: routingMode || 'default', swarmOn: Boolean(swarm) },
      route: st.route,
      model: st.model,
      // What the example memory guessed before the turn ran (see tiny-memory.js).
      ...(predicted ? { predicted } : {}),
      // The dispatcher's plan and Akron Tiny's router guess (tiny-advice.js), so its live accuracy can be scored.
      ...(st.dispatch ? { dispatch: st.dispatch } : {}),
      labels: { trivial: Boolean(trivial), needs_tools: st.toolCalls > 0, team: st.team, tools: st.tools.slice(0, 24), toolCalls: st.toolCalls },
      outcome: { ...outcome, failovers: st.failovers.length, failoverWhy: st.failovers.slice(0, 4), ms: now() - startedAt, tokens: st.usage },
    }, { now: now() });
  };

  return {
    see(evt) {
      if (!evt || st.written) return;
      if (evt.ownComputer === true) local = true; // Auto or the Orchestrator picked a model on this computer
      if (evt.type === 'model' && evt.model) {
        st.model = String(evt.model).split('::').pop().slice(0, 80);
        const a = evt.autoRouted;
        if (a && typeof a === 'object') {
          st.route = {
            tier: Number(a.tier || a.complexity) || null, role: String(a.role || '').slice(0, 24),
            reason: clean(a.reason || '', 160), via: String(a.via || a.source || '').slice(0, 40),
          };
        }
      } else if (evt.type === 'dispatch' && evt.plan) {
        const t = evt.tiny && typeof evt.tiny === 'object' ? evt.tiny : null;
        st.dispatch = { plan: String(evt.plan).slice(0, 20), ...(t ? { tiny: { plan: String(t.plan || '').slice(0, 20), p: Number(t.p) || 0, acted: Boolean(t.acted), ...(t.rulesPlan ? { rulesPlan: String(t.rulesPlan).slice(0, 20) } : {}) } } : {}) };
      } else if (evt.type === 'tool' && evt.name) {
        if (evt.id && st.toolIds.has(evt.id)) return; // a CLI announces a call twice
        if (evt.id) st.toolIds.add(evt.id);
        st.toolCalls += 1;
        const name = String(evt.name).slice(0, 80);
        if (!st.tools.includes(name)) st.tools.push(name);
      } else if (evt.type === 'swarm' || evt.type === 'subagent') {
        st.team = true;
      } else if (evt.type === 'orchestrator' && evt.to) {
        st.failovers.push(clean(evt.reason || 'switch', 80));
      } else if (evt.type === 'usage' && evt.usage && !evt.subrun) {
        // The loop's running total for this turn (API rows and CLI rows alike).
        const u = evt.usage;
        const p = Number(u.prompt_tokens || u.input_tokens) || 0;
        const c = Number(u.completion_tokens || u.output_tokens) || 0;
        const t = Number(u.total_tokens) || (p + c);
        if (t) st.lastUsage = { prompt: p, completion: c, total: t };
      } else if (evt.type === 'done') {
        const u = evt.usage || {};
        st.usage = (u.total_tokens || u.prompt_tokens || u.completion_tokens)
          ? { prompt: Number(u.prompt_tokens) || 0, completion: Number(u.completion_tokens) || 0, total: Number(u.total_tokens) || 0 } : (st.lastUsage || null);
        write({ ok: !evt.blocked, stopped: Boolean(evt.stopped), blocked: Boolean(evt.blocked) });
      }
    },
    finish({ error = null } = {}) {
      return write({ ok: false, stopped: false, blocked: false, error: clean((error && error.message) || String(error || 'failed'), 200) });
    },
  };
}

// ---------------------------------------------------------------- training set

const ROUTE_SYS = 'You route requests for a coding agent. tier: trivial = greeting or small talk; small = a quick question or one-file edit; heavy = a multi-file feature or debugging; critical = architecture, security, data loss, or a large build. needs_tools: true when files must be read, edited or commands run. team: true only when the work splits into several independent parts. Answer with JSON only.';
const TOOLS_SYS = 'Pick only the tools needed for the request, at most 8. Answer with JSON only: {"tools": [...]}.';
const TRIAGE_SYS = 'A coding agent is in the middle of a task. The user just sent a new message. Decide: steer_agent = an addition or correction to the running task; queue = a separate task to do afterwards. JSON only.';
const RECAP_SYS = 'Summarise in one or two plain sentences what the assistant just did and where things stand, then give exactly three short next prompts as the user would type them. JSON only: {"summary": "...", "prompts": ["...", "...", "..."]}.';

// What the turn turned out to need, in the four words the router uses.
function tierOf(s) {
  const l = s.labels || {};
  if (l.trivial && !l.needs_tools) return 'trivial';
  const t = s.route && s.route.tier;
  if (t) return t <= 2 ? 'small' : (t === 3 ? 'heavy' : 'critical');
  if (l.team) return 'critical';
  return l.toolCalls > 25 ? 'critical' : (l.toolCalls > 3 ? 'heavy' : 'small');
}

/** One stored sample -> zero or more {task, system, user, assistant} pairs. */
function toTrainingPairs(s) {
  if (!s || !KINDS.includes(s.kind)) return [];
  const pairs = [];
  if (s.kind === 'turn') {
    // A turn that failed, was blocked or was stopped does not show what the
    // request needed, so it teaches nothing about routing.
    if (!s.prompt || !s.outcome || !s.outcome.ok || s.outcome.stopped) return [];
    const l = s.labels || {};
    pairs.push({ task: 'route', system: ROUTE_SYS, user: s.prompt, assistant: JSON.stringify({ tier: tierOf(s), needs_tools: Boolean(l.needs_tools), team: Boolean(l.team) }) });
    if (Array.isArray(l.tools) && l.tools.length) {
      pairs.push({ task: 'tools', system: TOOLS_SYS, user: s.prompt, assistant: JSON.stringify({ tools: l.tools.slice(0, 8) }) });
    }
  } else if (s.kind === 'triage') {
    if (!s.message || !['steer_agent', 'queue'].includes(s.action)) return [];
    pairs.push({ task: 'triage', system: TRIAGE_SYS, user: `Running task: ${s.task || '(unknown)'}\nNew message: ${s.message}`, assistant: JSON.stringify({ action: s.action }) });
  } else if (s.kind === 'recap') {
    if (!s.recent || !Array.isArray(s.prompts) || s.prompts.length < 2) return [];
    pairs.push({ task: 'recap', system: RECAP_SYS, user: s.recent, assistant: JSON.stringify({ summary: s.summary || '', prompts: s.prompts.slice(0, 3) }) });
  }
  return pairs;
}

/** Write every sample as chat-format training lines. Returns counts per task. */
function exportTrainset(outFile) {
  const counts = { route: 0, tools: 0, triage: 0, recap: 0 };
  const lines = [];
  for (const s of readAll()) {
    for (const p of toTrainingPairs(s)) {
      counts[p.task] += 1;
      lines.push(JSON.stringify({ task: p.task, messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.user }, { role: 'assistant', content: p.assistant }] }));
    }
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, lines.join('\n') + (lines.length ? '\n' : ''), { mode: 0o600 });
  return { file: outFile, total: lines.length, counts };
}

// ---------------------------------------------------------------- history

/**
 * Past conversations already hold the same answer a live turn gives: what was
 * asked, which tools ran, whether a team was used. Turn them into samples.
 * `isTrivial(text)` is the app's small-talk test. Returns how many were added;
 * a turn imported before (same `ref`) is skipped.
 */
function importHistory(conversations, { isTrivial = () => false, isLocal = isLocalChat } = {}) {
  if (!collecting()) return { added: 0, skipped: 0 };
  const have = new Set(readAll().map((s) => s && s.ref).filter(Boolean));
  let added = 0; let skipped = 0;
  for (const c of conversations || []) {
    const ms = (c && Array.isArray(c.messages)) ? c.messages : [];
    // Hunt 53: a chat on a model served on this computer (Ollama, LM Studio, localhost) stays here:
    // its lines are not training data, so they can never be shared either.
    const convLocal = Boolean(c && isLocal(c.provider));
    let userTurns = 0;
    for (let i = 0; i < ms.length; i++) {
      const u = ms[i];
      if (!u || u.role !== 'user') continue;
      userTurns += 1;
      const a = ms.slice(i + 1).find((m) => m && m.role !== 'user');
      if (!a || a.role !== 'assistant') continue;
      if (convLocal || a.localModel === true || isLocal(a.provider) || isLocal(a.providerId) || isLocal(a.baseURL)) { skipped += 1; continue; }
      const ref = `h:${c.id}:${a.id || i}`;
      const raw = require('./user-words').plainWords(ownInstructions(textOf(u.content)));
      if (/^<teammate /.test(raw)) { skipped += 1; continue; } // a check-in: a teammate's instructions and memory
      const prompt = clean(raw);
      if (!prompt || have.has(ref)) { skipped += 1; continue; }
      const calls = Array.isArray(a.tools) ? a.tools.filter((t) => t && t.name) : [];
      const tools = [];
      for (const t of calls) { const n = String(t.name).slice(0, 80); if (!tools.includes(n)) tools.push(n); }
      const team = (Array.isArray(a.subAgents) && a.subAgents.length > 0) || Boolean(a.swarm) || tools.some((n) => /^(swarm|task|agent)$/i.test(n));
      const okTurn = !a.error && Boolean(String(a.content || '').trim() || calls.length);
      const wrote = add({
        kind: 'turn', source: String(c.id || '').startsWith('sched_') ? 'automation' : 'history', ref, prompt, ...(u.own === true ? { own: true } : {}),
        context: { turns: userTurns, hasImages: hasImage(u.content), mode: 'history', swarmOn: team },
        route: null, model: String(a.model || '').split('::').pop().slice(0, 80),
        labels: { trivial: Boolean(isTrivial(raw)), needs_tools: calls.length > 0, team, tools: tools.slice(0, 24), toolCalls: calls.length },
        outcome: { ok: okTurn, stopped: false, blocked: false, failovers: 0, failoverWhy: [], ms: Number(a.durationMs) || 0, tokens: null },
      }, { now: Number(a.ts || a.completedAt || u.ts) || Date.now() });
      if (wrote) { added += 1; have.add(ref); } else skipped += 1;
    }
  }
  return { added, skipped };
}

// ---------------------------------------------------------------- app wiring

/** What a running turn is about (short, scrubbed); '' when collecting is off. */
function taskOf(messages) {
  try {
    if (!collecting()) return '';
    const lu = [...(messages || [])].reverse().find((m) => m && m.role === 'user');
    return clean(require('./user-words').plainWords(ownInstructions(textOf(lu && lu.content))), 400);
  } catch (_) { return ''; }
}

/** A message sent into a running turn: an example of "steer the agent". */
function noteSteer(entry, note) {
  try {
    if (!note || !collecting()) return false;
    return add({ kind: 'triage', action: 'steer_agent', task: (entry && entry.tinyTask) || '', message: clean(note) });
  } catch (_) { return false; }
}

// Examples only the window knows about: a message queued behind a running turn,
// and the summary a cloud model wrote under a reply. Written only while the user
// has collecting switched on; the text is scrubbed here, not trusted from there.
// Hunt 53: akron-tiny.isLocalChat (a localhost / Ollama / LM Studio row), loaded on use so this module
// stays free of Electron and of anything that could send. Never throws.
function isLocalChat(provider) {
  if (!provider) return false;
  try { return Boolean(require('./akron-tiny').isLocalChat(provider)); } catch (_) { return false; }
}
// The provider the window is chatting with, when it says so, else the selected one.
function windowProvider(payload) {
  if (payload && payload.provider && typeof payload.provider === 'object') return payload.provider;
  try { return require('./store').getSettings().provider || null; } catch (_) { return null; }
}

function sampleFromWindow(payload, runs, { provider = undefined } = {}) {
  try {
    if (!collecting() || !payload) return { ok: false };
    // Hunt 53: a message or recap from a chat on a local model is not recorded.
    if (isLocalChat(provider === undefined ? windowProvider(payload) : provider)) return { ok: false, local: true };
    if (payload.kind === 'triage' && payload.action === 'queue') {
      const entry = [...(runs ? runs.values() : [])].find((e) => e && e.convId && e.convId === payload.convId);
      if (!entry) return { ok: false };
      return { ok: add({ kind: 'triage', action: 'queue', task: entry.tinyTask || '', message: clean(payload.message) }) };
    }
    if (payload.kind === 'recap') {
      const prompts = (Array.isArray(payload.prompts) ? payload.prompts : []).map((x) => clean(x, 160)).filter(Boolean).slice(0, 3);
      if (prompts.length < 2) return { ok: false };
      return { ok: add({ kind: 'recap', recent: clean(payload.recent, 6000), summary: clean(payload.summary, 400), prompts }) };
    }
    return { ok: false };
  } catch (_) {
    return { ok: false };
  }
}

function registerIpc(ipcMain, runs) {
  ipcMain.handle('autobot:tinySample', async (event, payload) => sampleFromWindow(payload, runs));
}

module.exports = {
  MAX_TEXT, MAX_BYTES, dir, collecting, setCollecting, clean, add, stats, clear, changeStamp, readAll,
  turnRecorder, toTrainingPairs, exportTrainset, tierOf, taskOf, noteSteer, sampleFromWindow, registerIpc, importHistory, isLocalChat,
};
