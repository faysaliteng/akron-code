'use strict';
/**
 * The quick way a chat's model drives SwoopDive: the package's own drivers. The model reads the screen as a text that
 * goes on and writes one action per line; a line is carried out while the next one is still being written, and there is
 * one process (Claude Code, Codex, Grok and the others) or one steady line (a service) for the whole job. Akron's own agent loop, with a function
 * call and a picture for every look (swoopdive-tool.js STEP_DEFS), stays for what this way cannot do: a model that is
 * only reached through an adapter, a picture in the message, a lesson, and the user's own hooks or rules on the steps.
 */
const path = require('path');
const crypto = require('crypto');
const { TEACH } = require('../swoopdive/src/line-driver');

// Where a company's own key works, and in which format. The address is the company's own, so its key goes nowhere else.
const OWN = {
  anthropic: ['https://api.anthropic.com/v1', 'anthropic'],
  google: ['https://generativelanguage.googleapis.com/v1beta/openai', 'openai'],
  grok: ['https://api.x.ai/v1', 'openai'],
  codex: ['https://api.openai.com/v1', 'openai'],
};

/**
 * The command-line agents SwoopDive works with besides Claude Code, by Akron's name for them. Each is driven through the
 * interface its maker has for other programs, with the user's own sign-in and with its own tools off (swoopdive/src/cli-lines.js).
 * Antigravity and the Gemini CLI are not among them: Google forbids that use of its plan (swoopdive-host.js NO_GOOGLE_PLAN).
 */
const AGENTS = { chatgpt: 'codex', codex: 'codex', grok: 'grok', copilot: 'copilot', 'github-copilot': 'copilot', cursor: 'cursor', 'cursor-agent': 'cursor', kimi: 'kimi', moonshot: 'kimi', 'kimi-code': 'kimi', opencode: 'opencode' };
/** The model's name as that agent takes it; null: not through this agent. */
function agentModel(agent, model) {
  const cli = require('./cli-runner'); const auto = (m) => (/^auto$/i.test(m) ? '' : m);
  if (agent === 'copilot') return auto(cli.normalizeCopilotModelSlug(model));
  if (agent === 'kimi') return cli.normalizeKimiModelSlug(model);
  if (agent === 'cursor') return auto(require('./cursor-cli').wireModel(model));
  if (agent !== 'opencode') return auto(model);
  const m = require('./opencode-cli').wireModel(model);
  return require('../swoopdive/src/cli-lines').through(agent, m) ? m : null; // no Claude and no Antigravity plan
}

/** How the model of this row is reached the quick way: `{ kind: 'claude' | 'cli' | 'service', … }`, or null. */
function wayFor(row) { return refused(row) ? null : wayOf(row); } // where the policy refuses, the agent loop says so in its words
/** Why the organisation's policy or Local-only mode does not let this model be asked; '' where it does. */
const refused = (row) => { if (!row) return ''; const a = require('./org-policy').rowAllowed(row); return a.ok ? '' : String(a.message || 'Your organization does not allow this model.'); };
/** The same without the policy: could it, if it may? */
function wayOf(row) {
  if (!row || !String(row.model || '').trim()) return null;
  const cli = require('./cli-runner');
  const model = String(row.model).trim();
  if (cli.isCliProvider(row)) {
    const kind = cli.providerKind(row); if (kind === 'claude') return { kind: 'claude', model, row };
    const agent = AGENTS[kind]; const wired = agent ? agentModel(agent, model) : null;
    return wired == null ? null : { kind: 'cli', cli: agent, model: wired, row };
  }
  if (row.oauthProvider || row.oauth || row.accessToken) return null; // a signed-in account speaks through its adapter
  let key = String(row.apiKey || '').trim();
  if (key.startsWith('••••')) { try { key = String(require('./key-boundary').realKeyFor(row.baseURL, row.apiKey) || ''); } catch (_) { key = ''; } if (!key) return null; }
  const base = String(row.baseURL || '').trim();
  if (row.transport) return OWN[row.transport] && key && !base ? { kind: 'service', model, key, base: OWN[row.transport][0], format: OWN[row.transport][1] } : null;
  if (!base) return null;
  const at = require('./local-router-url').routeLocal(base);
  try { require('../swoopdive/src/services').baseOf(at); } catch (_) { return null; } // not encrypted, or no address
  return { kind: 'service', model, key, base: at, format: /(?:^|\.)anthropic\.com$/i.test(new URL(at).hostname) ? 'anthropic' : 'openai' };
}

/** Rules and hooks of the user that name the computer's steps are kept by the agent loop, call by call: then the quick way is not taken. */
function guarded(cwd) {
  const steps = require('./swoopdive-tool').STEP_NAMES;
  try {
    const perms = require('./permissions'); const P = perms.loadPermissions(cwd) || {};
    const own = (P.customRules || []).filter((r) => r && r.enabled !== false && r.pattern && r.mode !== 'auto').map((r) => r.pattern);
    const covers = (r) => { const t = String((r && r.rule) || r || ''); return /computer|swoopdive|deepdive/i.test(t.split('(')[0]) || steps.some((n) => perms.ruleMatches(t, n, {}, cwd, { any: true })); };
    if ([...(P.deny || []), ...(P.ask || []), ...own].some(covers)) return true;
    const hooks = require('./hooks'); const cfg = hooks.loadHookConfig(cwd) || {};
    const on = (ev, which = () => true) => (cfg[ev] || []).some((h) => steps.some((n) => hooks.matches(h && h.matcher, n)) && which(h && h.matcher));
    // Before a step a hook can refuse it: every call is checked. The others count here when they name the computer's steps; one for every tool there is (a notifier, a log) is served by hooksFor.
    return on('PreToolUse') || ['PostToolUse', 'PostToolUseFailure', 'PermissionRequest'].some((ev) => on(ev, (m) => !everyTool(hooks, m)));
  } catch (_) { return true; } // cannot be read: the way that checks every call
}
/** A matcher for every tool there is, not for the computer's steps in particular. */
const everyTool = (hooks, matcher) => ['Bash', 'Read', 'mcp__any__tool'].every((n) => hooks.matches(matcher, n));

/**
 * The user's hooks for every tool, on the quick way. `ask`: PermissionRequest is run once for the job, since no single
 * step asks for permission → '' or why the job may not begin. `tell`: PostToolUse and PostToolUseFailure hear of what was
 * done, beside the job, which does not wait for them; what is done while a hook runs is told in one go. A hook that says
 * "stop" ends the job. `over`: the job has ended, a late "stop" is not for the next one.
 */
function hooksFor({ cwd = '', sessionId = '', emit = () => {}, runPrompt, halt = stop } = {}) {
  const hooks = require('./hooks'); let config = {}; try { config = hooks.loadHookConfig(cwd) || {}; } catch (_) {}
  const run = (ev, input) => hooks.runEvent(ev, input, { cwd, config, sessionId, emit, runPrompt }); const has = (ev) => (config[ev] || []).length > 0;
  let waiting = []; let running = null; let ended = false;
  const pump = async () => {
    await null; // `running` is set before anything is over
    while (waiting.length) {
      const now = waiting; waiting = [];
      for (const failed of [false, true]) {
        const rows = now.filter((r) => !!r.failed === failed); const ev = failed ? 'PostToolUseFailure' : 'PostToolUse'; if (!rows.length || !has(ev)) continue;
        const said = rows.map((r) => r.result).join('\n').slice(0, 20000);
        const v = await run(ev, { tool_name: STEPS, tool_input: { did: rows.map((r) => r.did).join(' · ').slice(0, 4000) }, tool_response: said, ...(failed ? { error: said.slice(0, 2000) } : {}) }).catch(() => null);
        for (const text of (v && v.systemMessages) || []) emit({ type: 'notice', text });
        if (v && v.stop && !ended) halt();
      }
    }
    running = null;
  };
  return {
    ask: async (task, signal = null) => {
      if (!has('PermissionRequest')) return '';
      const v = await orStopped(run('PermissionRequest', { tool_name: 'mcp__computer__swoopdive_start', tool_input: { task: String(task || '') } }).catch(() => ({ blocked: true, reason: 'your PermissionRequest hook could not run' })), signal);
      if (v === STOPPED) return STOPPED;
      for (const text of (v && v.systemMessages) || []) emit({ type: 'notice', text });
      return v && (v.blocked || v.stop) ? `not allowed: ${v.reason || 'your PermissionRequest hook said no'}` : '';
    },
    tell: (row) => { waiting.push(row); if (!running) running = pump(); },
    over: () => { ended = true; },
    told: async () => { while (running) await running; },
  };
}
const STEPS = 'mcp__computer__swoopdive_steps';
const STOPPED = Symbol('stopped');
/** A hook may take a minute: somebody who presses Stop does not wait for it. → what `work` gave, or STOPPED. */
function orStopped(work, signal) {
  if (!signal) return work; if (signal.aborted) return Promise.resolve(STOPPED);
  return new Promise((done, fail) => { const off = () => done(STOPPED); signal.addEventListener('abort', off, { once: true }); work.then(done, fail).finally(() => signal.removeEventListener('abort', off)); });
}

const textOf = (c) => (typeof c === 'string' ? c : (Array.isArray(c) ? c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n') : ''));
const pictured = (c) => Array.isArray(c) && c.some((p) => p && (/image/.test(String(p.type || '')) || p.image_url));
const oneLine = (t, n) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

const MOST_BEFORE = 12000; // what was said before, in characters: with more of it the agent loop has the whole chat
/** The job (what the user wrote) and what was said in the chat before it: `{ task, context }`, or null when it is nothing for this way. `lesson`: no model here sees, so a lesson is taken as well. */
function jobOf(messages, { lesson = false } = {}) {
  const list = (messages || []).filter((m) => m && (m.role === 'user' || m.role === 'assistant'));
  let at = list.length - 1; while (at >= 0 && list[at].role !== 'user') at--;
  if (at < 0 || pictured(list[at].content)) return null;
  const own = (m) => require('./user-words').userWordsOnly(textOf(m.content)).trim();
  const task = own(list[at]); if (!task || (!lesson && TEACH.test(task))) return null;
  // The last two are kept whole: "type that letter" means every line of it.
  const before = list.slice(0, at).filter((m) => own(m)).slice(-6).map((m, i, all) => `${m.role === 'user' ? 'The user' : 'You'}: ${i >= all.length - 2 ? own(m) : oneLine(own(m), 300)}`);
  const context = before.length ? `Said in this chat before:\n${before.join('\n')}` : '';
  return context.length > MOST_BEFORE ? null : { task, context };
}

let kept = null; // { id, driver }: the last model's driver; its process is started ahead of the next job
let handsNow = null; // → the tools of the job that runs: a kept driver works for the next chat with that chat's own
let make = {
  claude: (o) => require('../swoopdive/src/claude-lines').createClaudeLines(o),
  cli: (o) => require('../swoopdive/src/cli-lines').createCliLines(o),
  service: (o) => require('../swoopdive/src/chat-driver').createChatDriver(o),
};
async function driverFor(way) {
  let more = {}; const tools = () => handsNow();
  if (way.kind !== 'service') {
    const cli = require('./cli-runner'); const found = await cli.resolveCliBinary(way.row);
    if (!found || !found.bin || found.source === 'missing') return null; // the agent loop installs it on first use
    more = { command: found.bin, env: cli.buildCliRuntimeEnv(way.kind === 'claude' ? 'claude' : cli.providerKind(way.row), path.basename(found.bin).toLowerCase(), way.row) };
    if (way.kind === 'cli') { delete more.env.AKRON_BRIDGE_TOKEN; more.spawnFn = cli.winSafeSpawn(require('child_process').spawn); }
  }
  const id = crypto.createHash('sha256').update(JSON.stringify([way.kind, way.model, way.base || '', way.format || '', way.key || '', way.sees !== false, way.cli || '', more.command || '', (way.row && way.row.oauthProvider) || '', (way.row && way.row.id) || ''])).digest('hex');
  if (kept && kept.id === id) return kept.driver;
  if (kept) { try { kept.driver.close(); } catch (_) {} kept = null; }
  // The least thinking: a step on a screen is seen, not thought out.
  const driver = way.kind === 'claude' ? make.claude({ ...more, tools, model: way.model, effort: 'low' })
    : way.kind === 'cli' ? make.cli({ ...more, kind: way.cli, tools, model: way.model, effort: 'low', sees: way.sees !== false })
    : make.service({ baseUrl: way.base, apiKey: way.key, model: way.model, format: way.format, sees: way.sees !== false, hands: 'lines', tools });
  kept = { id, driver }; return driver;
}

const agentName = (way) => require('../swoopdive/src/cli-lines').NAMES[way.cli] || 'This command-line agent';

/** What the job used, in the words of Akron's meter. */
function usageOf(used, model, provider) {
  const u = used || {}; const prompt = Number(u.in) || 0; const completion = Number(u.out) || 0; const calls = Number(u.asks) || 0; const total = prompt + completion;
  const row = { model, provider, prompt, completion, total, calls, cacheRead: Number(u.cached) || 0, cacheWrite: Number(u.written) || 0 };
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total, calls, model, provider, cache_read_tokens: row.cacheRead, cache_write_tokens: row.cacheWrite, byModel: { [`${model}|${provider}`]: row } };
}

/** Where to sign in: the engine names the page of SwoopDive's own app, which Akron Code does not have. */
const inAkron = (text) => String(text).replace(/Press “Sign in” on the page AI\b[^\n]*$/, 'Sign in to it in Settings → Models & Accounts, or in a terminal, then try again.');
/** Why a press was held back, for the row in the chat: what the hands say of it is meant for the AI (swoopdive/src/sending.js, HELD…). Every other reason stays as it is. */
function forPeople(why) {
  const t = String(why).replace(/\s+/g, ' ').replace(/^Step \d+ of \d+[^:]*: /, '').replace(/^Not done(?: yet)?: /, '').trim();
  if (/^The user (?:wants to be asked before anything is|has said yes to)/.test(t)) return 'it waits for your yes.';
  if (/^The (?:user\u2019s own words call this a draft|text was to stay open)/.test(t)) return 'it is left open and not sent.';
  if (/^The user\u2019s own words may mean/.test(t)) return 'it looks once more whether the text is to go out now.';
  if (/^The user\u2019s words ask for a change in the text/.test(t)) return 'the change you asked for comes first.';
  return String(why);
}

/**
 * One job the quick way. → `{ status, message, actions, ms, used }`, or null: this way cannot take it, and nothing was done.
 * @param {object} o.way       from wayFor
 * @param {Function} o.tools   → SwoopDive's tools with Akron's guards around them (ipc-swoopdive.js)
 * @param {Function} [o.emit]  the chat's events: each answer's steps are one row
 * @param {Function} [o.tell]  hears each row as well: `{ did, result, failed }` (hooksFor)
 * @param {object} [o.mind]    what goes with the job (swoopdive-abilities.js): `{ memory, before, known(), understood(e), heard(text, typed), hide(text) }`
 */
async function drive({ way, tools, task, context = '', emit = () => {}, tell = null, signal = null, pauseController: pause = null, mind = {} }) {
  if (kept && kept.driver.busy()) return null; // its hands belong to that job
  // A known job begins before the AI has answered (mind.known). When the AI then cannot be asked at all, those steps are no reason to give up: they only led to the page, and whoever does the job goes on from there.
  let ahead = false; let begun = false;
  handsNow = () => { const t = tools(); return { ...t, call: (name, a) => { if (/_steps?$/.test(name)) begun = true; return t.call(name, a); }, begin: (name, a) => { if (a && a.known) ahead = true; else begun = true; return t.begin(name, a); } }; };
  let driver = null; try { driver = await driverFor(way); } catch (_) { return null; }
  if (!driver) return way.kind === 'cli' ? { status: 'failed', message: `${agentName(way)} is not installed yet. Write to it once with SwoopDive off, then Akron Code installs it.`, actions: 0, ms: 0, unasked: true } : null;
  let steps = []; let n = 0; let failed = ''; const told = []; const hide = mind.hide || ((t) => t);
  const row = () => {
    if (!steps.length) return; const id = `swoopdive-${Date.now().toString(36)}-${++n}`; const name = STEPS; const did = hide(steps.join(' · ')).slice(0, 600); const result = failed ? `Not done: ${hide(failed)}` : 'Done.';
    emit({ type: 'tool', id, name, args: { did } }); emit({ type: 'toolResult', id, name, result, isError: !!failed }); if (tell) tell({ did, result, failed: !!failed });
    steps = []; failed = '';
  };
  const stop = () => { try { driver.stop(); } catch (_) {} };
  if (signal && signal.aborted) return { status: 'stopped', message: 'Stopped.', actions: 0, ms: 0 };
  if (signal) signal.addEventListener('abort', stop, { once: true });
  // What the user writes while it works goes into the job.
  const listen = pause && typeof pause.drainSteering === 'function' ? setInterval(() => {
    if (!driver.busy()) return; const notes = pause.drainSteering(); if (!notes.length) return; const said = notes.join('\n\n');
    if (mind.heard) mind.heard(said, (pause.drainTyped ? pause.drainTyped() : []).filter((x) => notes.includes(x)));
    if (driver.steer(said).ok) emit({ type: 'notice', text: `Your new instruction was taken in: ${hide(said).slice(0, 120)}` });
  }, 250) : null;
  const heardNow = () => driver.busy(); if (listen) pause.heardNow = heardNow; // the chat may say that the note is taken in now (busy-reply.js)
  let spent = null;
  try {
    const out = await driver.run({ task, context, ...(mind.memory ? { memory: mind.memory } : {}), ...(mind.before ? { before: mind.before } : {}), ...(mind.known ? { known: mind.known } : {}), onEvent: (e) => {
      if (e.kind === 'usage') spent = e.used;
      if (mind.understood && mind.understood(e)) return;
      // A word to the user while it goes on: a sentence of the answer, between what was done before it and after it.
      if (e.kind === 'say' && String(e.text || '').trim()) { row(); const text = hide(String(e.text).trim()); told.push(text); emit({ type: 'delta', text: `${text}\n\n`, said: true }); return; }
      if (e.kind !== 'action') return; steps.push(e.command); if (e.ok === false) failed = forPeople(e.why || 'it did not work').slice(0, 300);
      if (e.ms != null || e.ok === false) row();
    } });
    row(); out.message = hide(inAkron(out.message || '')); if (told.length) out.told = told;
    if (['failed', 'asked'].includes(out.status) && !out.code && /[?？؟]["”’»)\s]*$/.test(out.message)) out.status = 'done'; // it needs something only the user knows, and asks for it: that is no job that went wrong
    if (pause && typeof pause.resume === 'function' && (out.unheard || []).length) pause.resume(out.unheard.join('\n\n')); // written too late for this job: the next one has it
    // It could not even be asked (no such way at this service, an old Claude Code): the agent loop tries it, and says what is wrong in Akron's words.
    const unasked = out.status === 'failed' && out.code === 'live_error' && (ahead ? !begun : !out.actions && !out.touched);
    // Another agent has shell and files of its own in the ordinary loop, so there it says itself what is wrong (not signed in, the plan's limit).
    return !unasked ? out : way.kind === 'cli' ? { ...out, unasked } : null;
  } catch (e) { // the driver itself broke: it is not used again
    close(); if (steps.length || n) { row(); return { status: 'failed', message: hide(String((e && e.message) || e)).slice(0, 300), actions: n, ms: 0, used: spent }; }
    return null;
  } finally { if (listen) { clearInterval(listen); if (pause.heardNow === heardNow) delete pause.heardNow; } if (signal) signal.removeEventListener('abort', stop); }
}
/** Stopped on the sign or with Esc: the AI is not waited for. */
function stop() { try { if (kept && kept.driver.busy()) kept.driver.stop(); } catch (_) {} }
/** A word from the settings to the job that runs, or false. */
function steer(text) { try { return !!(kept && kept.driver.busy() && kept.driver.steer(text).ok); } catch (_) { return false; } }
/** The next job begins sooner: the process is there already. Nothing is asked and no picture is taken. */
function warm() { try { if (kept && typeof kept.driver.warm === 'function') kept.driver.warm(); } catch (_) {} }
function close() { const k = kept; kept = null; if (k) { try { k.driver.close(); } catch (_) {} } }

module.exports = { forPeople, inAkron, wayFor, wayOf, refused, agentName, guarded, hooksFor, orStopped, STOPPED, jobOf, drive, stop, steer, warm, close, usageOf, _with: (x) => { const was = make; make = { ...make, ...x }; close(); return () => { close(); make = was; }; } };
