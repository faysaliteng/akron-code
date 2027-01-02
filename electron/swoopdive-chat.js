'use strict';
/**
 * A chat with the SwoopDive button on: every turn works through SwoopDive and through nothing else. The chat's own model
 * reads the screen and writes what the hands do (swoopdive-drive.js), so no key for a live model is needed; where that way
 * is not open it gives the steps one call at a time (swoopdive-tool.js STEP_DEFS) in the ordinary loop. It gets no file,
 * shell, web or team tools, and Claude Code's own tools are off for the turn.
 *
 * Turning the button on is the user's permission for this chat (their words are the job): the steps do not ask again.
 * Which chats are on is kept in memory only. The window tells it again when a chat is opened, so no file on the disk can
 * switch it on.
 */
const steps = require('./swoopdive-tool');
const quick = require('./swoopdive-drive');
const abilities = require('./swoopdive-abilities'); // memory, Ask first or Auto, quiet during a call
const given = require('./swoopdive-given');

const MAX_CHATS = 500;
const on = new Set();
const jobs = new Set(); // jobs a chat's agent started by itself (runJob): their steps are allowed while they run
const pauses = new Map(); // chat -> its turn's pause and steering (llm-helpers.js), for a job the agent starts in it
const words = new Map(); // chat or job -> what the user said themselves in the turn that is running: only that allows a payment

function set(convId, yes) {
  const id = String(convId || '').trim();
  if (!id || id.length > 200) return false;
  on.delete(id);
  if (yes) { on.add(id); if (on.size > MAX_CHATS) on.delete(on.values().next().value); }
  return !!yes;
}
const isOn = (convId) => !!convId && on.has(String(convId));
/** May this chat (or job) use the steps? */
const allows = (id) => isOn(id) || jobs.has(String(id || ''));

// Models that take no pictures: they work from the screen in words, which only the quick way gives them. Anything else is
// tried with pictures too: a model that cannot see says so itself.
const BLIND_RE = /deepseek(?!.*vl)|gpt-oss|codestral|(?:^|[-/])coder|-coder|nemotron|o3-mini|minimax-m[12]|(?:^|\/)glm-[\d.]+(?!.*v)|kimi-k2(?![.\d])|devstral/i;
const blind = (row) => BLIND_RE.test(String((row && row.model) || ''));
/** A command-line agent other than Claude Code (Codex, Grok, …): in the ordinary loop it would have its own shell and files in its hands, so it only drives the quick way. */
const agent = (row) => { const way = quick.wayOf(row); return way && way.kind === 'cli' ? way : null; };
const quickOnly = (row) => blind(row) || !!agent(row);
/** A row that can drive SwoopDive: nothing else than SwoopDive is in its hands, and it sees pictures or gets the screen in words. */
function canDrive(row) {
  if (!row || !String(row.model || '').trim()) return false;
  return blind(row) || require('./cli-runner').isCliProvider(row) ? !!quick.wayOf(row) : true;
}
/** Auto: the newest Sonnet (quick and sure), then Opus, then the other large models, small ones last. */
function rank(model) {
  const m = String(model || '').toLowerCase();
  if (BLIND_RE.test(m)) return 600;
  const v = /claude-(sonnet|opus|haiku|fable)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(m);
  if (v) return ({ sonnet: 0, opus: 100, fable: 200, haiku: 400 })[v[1]] + 50 - Math.min(49, Number(v[2]) * 5 + Number(v[3] || 0) / 2);
  if (/mini|nano|lite|flash|fast|small|gemma/.test(m)) return 500;
  return /^(?:.*\/)?(?:gpt-[5-9]|gemini-[3-9]|grok-[4-9])/.test(m) ? 300 : 450;
}

const textOf = (c) => (typeof c === 'string' ? c : (Array.isArray(c) ? c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join(' ') : ''));
const lastUser = (messages) => {
  const m = [...(messages || [])].reverse().find((x) => x && x.role === 'user');
  const c = m && m.content;
  return require('./user-words').userWordsOnly(textOf(c));
};
const lastText = (m) => textOf(m.content).trim();
/** One message of the user, told from the next one. */
const keyOf = (messages) => `${(messages || []).filter((m) => m && m.role === 'user').length} ${lastUser(messages).slice(0, 200)}`;
/** What this chat was told last, before the user's newest message. */
const answerBefore = (messages) => { const l = messages || []; let at = l.length - 1; while (at >= 0 && !(l[at] && l[at].role === 'user')) at--; const m = l.slice(0, Math.max(0, at)).reverse().find((x) => x && (x.role === 'user' || (x.role === 'assistant' && lastText(x)))); return m && m.role === 'assistant' ? lastText(m) : ''; };

/** Auto and the team modes: the rows that can drive, best first. A model picked by hand stays, if it can. */
function pickRows(opts) {
  const raw = opts.provider || {};
  const mode = String(raw.routingMode || '') || (!raw.baseURL && !raw.oauthProvider && String(raw.model || '').toLowerCase() === 'auto' ? 'auto' : '');
  const ready = !!(raw.transport || raw.oauthProvider || raw.cliMode || String(raw.baseURL || '').trim()); // the Supervisor may be a bare model name
  if (mode !== 'auto' && ready && canDrive(raw)) return [raw];
  if (mode !== 'auto' && mode !== 'orchestrator' && String(raw.model || '').trim()) return [];
  let rows = [];
  try { const r = require('./task-router').buildAvailableRoster({ orchestrator: opts.orchestrator, provider: mode === 'auto' ? null : raw, oauthAccounts: opts.oauthAccounts, ollamaModels: opts.ollamaModels, store: opts.store }); rows = r.all || []; } catch (_) { rows = ((opts.orchestrator || {}).providers || []).filter((p) => p && p.enabled !== false); }
  // Claude Code signed in on its own has no account in Akron, so the roster leaves its row out.
  for (const p of ((opts.orchestrator || {}).providers || [])) {
    if (p && p.enabled !== false && p.cliMode === true && String(p.model || '').trim() && !rows.some((r) => r.cliMode === true && r.cliId === p.cliId && String(r.model) === String(p.model))) rows = [...rows, p];
  }
  const chosen = mode === 'orchestrator' ? String(raw.model || '').toLowerCase() : '';
  const place = (r) => (chosen && String(r.model).toLowerCase() === chosen ? -1 : rank(r.model));
  return rows.filter(canDrive).map((r, i) => ({ r, i })).sort((a, b) => place(a.r) - place(b.r) || a.i - b.i).map((x) => x.r).slice(0, 6);
}

const NO_MODEL = (name) => `SwoopDive is on for this chat, and ${name ? `**${name}** cannot drive it` : 'none of your models can drive it'}. Use Claude, GPT, Grok, GitHub Copilot, Cursor, Kimi or OpenCode with your own plan, or any model with an API key (Gemini, DeepSeek and so on). Pick one in the model menu, or turn SwoopDive off at the message box.`;
const PLAN_ON = 'SwoopDive is on for this chat, but so is **Plan**, where nothing may be changed. Switch to **Build** or **Auto** and send it again.';

/** The options a SwoopDive turn runs with, or `{ say }`: what to answer instead, without asking a model. */
function turn(opts) {
  if (String(opts.permissionMode || opts.permissions || 'auto') === 'plan') return { say: PLAN_ON };
  const why = steps.stepsUnavailable();
  if (why) return { say: why };
  const rows = pickRows(opts);
  const { onGooglePlan, NO_GOOGLE_PLAN } = require('./swoopdive-host');
  if (!rows.length && onGooglePlan(opts.provider)) return { say: NO_GOOGLE_PLAN };
  if (!rows.length) return { say: NO_MODEL(String((opts.provider || {}).routingMode || '') === 'auto' ? '' : String((opts.provider || {}).model || '')) };
  const pool = (o) => (o && Array.isArray(o.providers) ? { ...o, pools: undefined, providers: o.providers.filter((r) => canDrive(r) && !agent(r)) } : o); // a rescue works in the ordinary loop
  if (rows.every(quickOnly) && rows.every(quick.refused)) return { say: quick.refused(rows[0]) }; // there is no ordinary loop for these that could say it
  const { approveTool } = opts;
  return { opts: {
    ...opts,
    provider: { ...rows[0], routingMode: rows.length > 1 ? '' : 'direct' },
    orchestrator: rows.length > 1 ? { enabled: true, activeIndex: 0, providers: rows } : null,
    delegationOrchestrator: pool(opts.delegationOrchestrator || opts.orchestrator),
    workerTurn: 'swoopdive', swarm: false, bestOfN: null, _disableHostSwarm: true, nativeReplies: false,
    toolAllow: new Set(steps.STEP_NAMES), extraTools: [],
    ...(typeof approveTool === 'function' ? { approveTool: async (name, ...rest) => (steps.STEP_NAMES.includes(name) ? true : approveTool(name, ...rest)) } : {}),
  } };
}

/** The user's own rules for a message, before the computer is touched: an ask rule on the steps is asked once for the message, and a UserPromptSubmit hook runs as for any other. → `{ no }` why the turn does not begin, or `{ context }`, what the hook adds. */
async function gate(opts) {
  try {
    const perms = require('./permissions'); const rules = perms.loadPermissions(opts.cwd);
    const asks = steps.STEP_NAMES.find((n) => { const d = perms.decide(rules, n, {}, { cwd: opts.cwd, mode: 'bypass' }); return d && d.rule && d.decision !== 'allow' && d.decision !== 'deny'; });
    if (asks && typeof opts.approveTool === 'function') {
      const v = await opts.approveTool(asks, { task: lastUser(opts.messages) });
      if (!(typeof v === 'boolean' ? v : v && (v.allow ?? v.approved))) return { no: 'You did not allow SwoopDive for this message.' };
    }
  } catch (_) {}
  const hooks = require('./hooks'); let config = {}; try { config = hooks.loadHookConfig(opts.cwd) || {}; } catch (_) {}
  const prompt = lastUser(opts.messages); const added = [];
  for (const [ev, input] of [['SessionStart', { source: opts.continuation ? 'resume' : 'startup' }], ['UserPromptSubmit', { prompt, user_prompt: prompt }]]) {
    if (!(config[ev] || []).length) continue;
    const v = await quick.orStopped(hooks.runEvent(ev, input, { cwd: opts.cwd, config, sessionId: opts.sessionId, emit: opts.emit, runPrompt: opts.hookPrompt }).catch(() => null), opts.signal);
    if (v === quick.STOPPED) return { no: 'Stopped.' };
    if (!v) continue;
    if (ev === 'UserPromptSubmit' && (v.blocked || v.stop)) return { no: `Prompt blocked: ${v.reason || 'Blocked by UserPromptSubmit hook'}` };
    for (const text of v.systemMessages || []) if (opts.emit) opts.emit({ type: 'notice', text });
    if (v.additionalContext) added.push(String(v.additionalContext));
  }
  return { context: added.join('\n\n') };
}
/** The turn is over: the user's Stop hook hears it, as after any other message (a sound, a notice). It cannot send SwoopDive back to work. */
async function over(opts, { model = '', usage = {} } = {}) {
  const hooks = require('./hooks'); let config = {}; try { config = hooks.loadHookConfig(opts.cwd) || {}; } catch (_) {}
  if (!(config.Stop || []).length || (opts.signal && opts.signal.aborted)) return;
  const v = await quick.orStopped(hooks.runEvent('Stop', { stop_hook_active: false, transcript_length: (opts.messages || []).length + 1, model, usage: { input_tokens: usage.prompt_tokens || 0, output_tokens: usage.completion_tokens || 0, total_tokens: usage.total_tokens || 0 } }, { cwd: opts.cwd, config, sessionId: opts.sessionId, emit: opts.emit, runPrompt: opts.hookPrompt }).catch(() => null), opts.signal);
  for (const text of (v && v.systemMessages) || []) if (opts.emit) opts.emit({ type: 'notice', text });
}
/** Why a model without eyes did not do it, in words for the person. */
function noEyes(opts) {
  const name = `**${(opts.provider || {}).model || 'This model'}**`; const own = agent(opts.provider);
  const needs = !quick.jobOf(opts.messages, { lesson: true }) ? 'this message needs one that does (a picture in it, or a long chat before it)' : quick.guarded(opts.cwd) ? 'your own rule or hook on the computer\'s steps needs one that does' : '';
  if (needs && own) return `${name} drives SwoopDive through ${quick.agentName(own)}, and ${needs.replace('needs one that does', 'needs Claude or a model with an API key')}. Pick one in the model menu.`;
  return needs ? `${name} takes no pictures, and ${needs}. Pick another model in the model menu.` : `${name} gave no answer to SwoopDive. Try again, or pick another model.`;
}

/** Wraps a chat's turn (llm.js runAgentInner). `run` is the ordinary loop. */
async function runTurn(opts, run) {
  const me = String(opts.convId || ''); const own = lastUser(opts.messages); const mind = abilities.now(); mind.turn(me, keyOf(opts.messages), opts.typed); given.note(me, opts.messages);
  const kept = mind.about(own); if (kept) return say(opts, kept); // "remember that …": no model and no screen for that
  const t = turn(opts);
  if (t.say) {
    return say(opts, t.say);
  }
  const { no, context } = await gate(opts); if (no) return say(opts, no);
  const rows = t.opts.orchestrator ? t.opts.orchestrator.providers : [t.opts.provider]; words.set(me, own); const mine = mind.begin({ id: me, task: own, words: own, before: answerBefore(opts.messages), off: opts.useMemory === false, rows });
  try {
    const q = await quickly(me, rows, { ...opts, emit: opts.emit || (() => {}), added: context, mine });
    if (!q) {
      const seeing = { ...t.opts, ...(t.opts.orchestrator ? { orchestrator: { ...t.opts.orchestrator, providers: t.opts.orchestrator.providers.filter((r) => !quickOnly(r)) } } : {}) };
      if (seeing.orchestrator ? !seeing.orchestrator.providers.length : quickOnly(seeing.provider)) return say(opts, noEyes(opts));
      if (seeing.orchestrator) seeing.provider = { ...seeing.orchestrator.providers[0], routingMode: '' };
      const messages = await run({ ...seeing, hookContext: [context, mind.context(mine, { lines: false })].filter(Boolean).join('\n\n') });
      const last = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m && m.role === 'assistant' && lastText(m)); mind.finish(mine, { status: opts.signal && opts.signal.aborted ? 'stopped' : 'done', message: last ? lastText(last) : '' });
      over(opts, { model: (seeing.provider || {}).model }).catch(() => {}); return messages;
    }
    const { out, row } = q; const usage = quick.usageOf(out.used, row.model, q.from); mind.finish(mine, out);
    if (out.status !== 'stopped') setImmediate(() => { over(opts, { model: row.model, usage }).catch(() => {}); }); // after the answer, which does not wait for it
    return say(opts, out.status === 'done' ? out.message : out.status === 'stopped' ? 'Stopped.' : `SwoopDive could not finish: ${out.message}`, { model: row.model, row, usage, told: out.told });
  } finally { mind.finish(mine, { status: 'stopped' }); words.delete(me); await steps.endSteps(me); if (isOn(me)) quick.warm(); }
}
/** The event that names the model: one on this computer is marked, for nothing of such a reply goes to Akron's server. */
const named = (row, model = row && row.model) => ({ type: 'model', model, ...(row && require('./akron-tiny').isLocalChat(row) ? { ownComputer: true } : {}) });
/** An answer that no agent loop has written, with the events the chat expects. Without `row` no model wrote it. */
function say(opts, text, { told = [], model = 'SwoopDive', row = null, usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, calls: 0, model: 'SwoopDive' } } = {}) {
  const emit = opts.emit || (() => {}); const messages = [...(opts.messages || []), { role: 'assistant', content: [...(told || []), text].join('\n\n') }];
  emit(named(row, model)); emit({ type: 'delta', text }); emit({ type: 'usage', usage, model }); emit({ type: 'done', messages, usage }); return messages;
}
/** What is wrong with the program itself, and so with each of its models: the others are not asked. */
const GONE = /did not answer|could not be started|is not (?:signed in|installed)/;
/** The quick way, with the first of the rows that is open to it: `{ out, row, from }`, or null when the ordinary loop has to do it (nothing was done then). */
async function quickly(id, rows, { messages, cwd, emit = () => {}, signal = null, pauseController = null, sessionId = '', hookPrompt, added = '', mine = null }) {
  if (process.env.AKRON_SWOOPDIVE_STEPS === '1') return null;
  const job = quick.jobOf(messages, { lesson: rows.every(quickOnly) }); if (!job || quick.guarded(cwd)) return null;
  const mind = abilities.now(); const more = given.lines(mine ? mine.conv : id, `${job.task}\n${job.context}`); if (more) job.context = [job.context, more].filter(Boolean).join('\n\n');
  if (mine) job.context = [mind.context(mine), job.context].filter(Boolean).join('\n\n');
  if (added) job.context = [job.context, `Added by the user's own hook:\n${added.slice(0, 10000)}`].filter(Boolean).join('\n\n');
  const own = quick.hooksFor({ cwd, sessionId, emit, runPrompt: hookPrompt }); let asked = false; let last = null; const dead = new Set();
  try { for (const row of rows) {
    const way = quick.wayFor(row); if ((!way && quickOnly(row)) || (way && dead.has(way.cli))) continue; if (!way) return null; // the order of the rows counts: this one is asked in the ordinary loop
    if (!asked) { asked = true; const no = await own.ask(job.task, signal); if (no === quick.STOPPED) return { out: { status: 'stopped', message: 'Stopped.' }, row, from: '' }; if (no) return { out: { status: 'failed', message: no }, row, from: '' }; }
    if (blind(row)) way.sees = false;
    emit(named(row));
    const out = await steps.withHands(id, { signal, pause: pauseController }, (tools) => quick.drive({ way, tools, ...job, emit, tell: own.tell, signal, pauseController, mind: mind.mind(mine) }));
    if (out && out.busy) return { out: { status: 'failed', message: out.busy }, row, from: '' };
    if (out && out.unasked && !(signal && signal.aborted)) { last = last || { out, row, from: way.cli }; if (GONE.test(out.message)) dead.add(way.cli); continue; } // the next model takes it, if there is one
    if (out) return { out, row, from: way.kind === 'claude' ? 'claude' : way.cli || new URL(way.base).hostname };
    if (signal && signal.aborted) return { out: { status: 'stopped', message: 'Stopped.' }, row, from: '' };
  } } finally { own.over(); }
  return last && rows.every(quickOnly) ? last : null;
}
const ownTurn = (opts) => !!opts && !(Number(opts.depth) > 0) && !opts._chunked && !opts.workerTurn && !!opts.convId;
const applies = (opts) => ownTurn(opts) && isOn(opts.convId);
/** A turn of a chat without the button: its agent may start a job in it, and the user's message may be the answer to what the last one asked. */
function follow(opts) {
  if (!ownTurn(opts)) return; const id = String(opts.convId); abilities.now().turn(id, keyOf(opts.messages), opts.typed); given.note(id, opts.messages);
  if (typeof opts.emit === 'function' && !opts.emit.hears) { const emit = opts.emit; opts.emit = (e) => { if (e && e.type === 'toolResult') given.saw(id, e.result); return emit(e); }; opts.emit.hears = true; } // an address its agent has read somewhere may go into a job
  pauses.delete(id); if (opts.pauseController) { pauses.set(id, opts.pauseController); if (pauses.size > MAX_CHATS) pauses.delete(pauses.keys().next().value); }
}

/**
 * A job the chat's agent starts by itself (`mcp__computer__swoopdive`), the button being off: a turn of its own with
 * SwoopDive's steps and nothing else, on the chat's model or, where that one cannot drive (a Google Antigravity plan),
 * the best signed-in one that can. The button shows it while it runs. `{ ok, text }`, or `{ noModel }`.
 */
let jobNo = 0;
const ASK_THEM = 'The user wants to be asked before anything is sent, posted, ordered or paid for, so it stands ready on the screen and waits. Tell them in your own words what will go out and ask whether to do it, then end your turn. When their next message says yes, call swoopdive again with the task to do exactly that.';
const IN_A_CALL = 'The user is in a call or listens to something now. Answer with a few words at most and do nothing else until they write again.';
let MINUTE = 60000;
const stops = new Set(); // how the running jobs are stopped, also before their first step
/** The button that says Working was pressed. → whether a job was running. */
function stopJobs() { const any = stops.size > 0; for (const s of stops) s(); return any; }
async function runJob({ task, app = '', words: said = '', convId = '', cwd, signal = null, runAgent, provider = null, orchestrator = null, maxMinutes = 0, show = null }) {
  const no = (text, more) => ({ ok: false, text, ...more });
  const why = steps.stepsUnavailable();
  if (why) return no(why);
  if (steps.busy() || jobs.size) return no('SwoopDive is already working on another job, and there is only one mouse. Ask the user to wait for it or stop it.');
  let notes = ''; try { notes = require('./memory').loadMemoryText(cwd) || ''; } catch (_) {}
  const odd = given.check(convId, task, { words: said, known: `${abilities.now().known(task)}\n${notes}` }); if (odd) return no(odd);
  let rows = provider ? pickRows({ provider, orchestrator }) : [];
  if (!rows.length) {
    let pool = orchestrator;
    try { const all = require('./store').getOrchestrator(); pool = { ...all, providers: [...((orchestrator && orchestrator.providers) || []), ...((all && all.providers) || [])] }; } catch (_) {}
    rows = pickRows({ provider: { model: 'auto', routingMode: 'auto' }, orchestrator: pool });
  }
  if (!rows.length) return no('SwoopDive needs a model, and none is signed in that can drive it: Claude, GPT, Grok, GitHub Copilot, Cursor, Kimi or OpenCode with their own plan, or any model with an API key. Tell the user to add one in Settings → Models.', { noModel: true });
  const id = `${String(convId || 'job').slice(0, 150)}~swoopdive-${++jobNo}`;
  const ac = new AbortController();
  const stop = () => ac.abort();
  let byUser = false; const halt = () => { byUser = true; stop(); }; const ended = () => byUser || !!(signal && signal.aborted);
  if (signal) { if (signal.aborted) return no('Stopped.'); signal.addEventListener('abort', stop, { once: true }); }
  const minutes = Number(maxMinutes); // 9 at most: a command-line agent waits 10 for one tool
  let late = false; let timer = null; const started = Date.now(); const handBefore = steps.handTime(); const theirs = () => Math.max(0, steps.handTime() - handBefore);
  // The time the user has the mouse for is not the job's: SwoopDive waits for them. One call never lasts longer than a command-line agent waits for its answer.
  const limit = (Number.isFinite(minutes) && minutes > 0 ? Math.min(9, Math.max(1, minutes)) : 9) * MINUTE;
  const watch = () => { const ms = Math.min(limit + theirs(), 9 * MINUTE) - (Date.now() - started); if (ms > 0) { timer = setTimeout(watch, ms); if (timer.unref) timer.unref(); } else { late = true; stop(); } };
  watch();
  const tooLate = () => (theirs() > 5000 || !(minutes > 0) ? `This call has reached its time, and the job is not finished${theirs() > 5000 ? `; the user had the mouse or keyboard for ${Math.round(theirs() / 1000)} s of it` : ''}. Nobody stopped it and nothing is wrong: call swoopdive again now with what is still left to do.` : 'SwoopDive was stopped: the job took longer than its time.');
  jobs.add(id); words.set(id, String(said || '')); stops.add(halt);
  const mind = abilities.now(); const mine = mind.begin({ id, conv: String(convId || ''), task, words: String(said || ''), agent: true, app, rows }); const pause = pauses.get(String(convId || '')) || null;
  let failure = ''; let spentUsage = null;
  const emit = (e) => { if (e && e.said && show) show({ type: 'delta', text: e.text }); if (e && e.type === 'usage' && e.usage) spentUsage = e.usage; if (e && e.type === 'error') failure = String(e.message || e.error || e.text || '').slice(0, 400); };
  const unbind = require('./tool-bridge').bindApprover(id, async () => false, cwd || '', { convId: id, emit, signal: ac.signal, permissionMode: 'auto' });
  steps.announce({ kind: 'agent', convId: String(convId || ''), on: true });
  const spent = () => Math.round((Date.now() - started) / 1000);
  try {
    const messages = [{ role: 'user', content: app ? `${task}\n\nStart in ${app}.` : task }];
    const q = await quickly(id, rows, { messages, cwd, emit, signal: ac.signal, pauseController: pause, mine });
    if (q) {
      const { waits } = mind.finish(mine, ended() || late ? { ...q.out, status: 'stopped' } : q.out);
      const used = quick.usageOf(q.out.used, q.row.model, q.from);
      if (ended()) return no('The user stopped SwoopDive: do not start it again unless they ask.', { used });
      if (late) return no(tooLate(), { used });
      if (q.out.status === 'done') return { ok: true, text: `SwoopDive's own report after ${spent()} s (${q.row.model}): ${q.out.message}${waits ? `\n\n${ASK_THEM}` : ''}${mine.quiet ? `\n\n${IN_A_CALL}` : ''}`, used };
      return no(q.out.status === 'stopped' ? 'The user stopped SwoopDive: do not start it again unless they ask.' : `SwoopDive did not finish the job: ${q.out.message}`, { used });
    }
    rows = rows.filter((r) => !quickOnly(r)); if (!rows.length) return no('SwoopDive got no answer from the only model that can drive it.', { noModel: true });
    const out = await runAgent({
      convId: id, cwd, signal: ac.signal, emit, depth: 1, permissionMode: 'auto', permissions: 'auto',
      messages, hookContext: mind.context(mine, { lines: false }), pauseController: pause,
      provider: { ...rows[0], routingMode: rows.length > 1 ? '' : 'direct' },
      orchestrator: rows.length > 1 ? { enabled: true, activeIndex: 0, providers: rows } : null, delegationOrchestrator: null,
      workerTurn: 'swoopdive', swarm: false, bestOfN: null, _disableHostSwarm: true, nativeReplies: false, useMemory: false,
      toolAllow: new Set(steps.STEP_NAMES), extraTools: [], approveTool: async (name) => steps.STEP_NAMES.includes(name),
    });
    const more = spentUsage ? { used: { model: rows[0].model, ...spentUsage } } : {};
    if (ended()) return no('The user stopped SwoopDive: do not start it again unless they ask.', more);
    if (late) return no(tooLate(), more);
    const last = [...(Array.isArray(out) ? out : [])].reverse().find((m) => m && m.role === 'assistant' && lastText(m));
    const text = last ? lastText(last) : '';
    if (!text) return no(`SwoopDive did not finish the job${failure ? `: ${failure}` : '.'}`, more);
    const { waits } = mind.finish(mine, { status: 'done', message: text });
    return { ok: true, text: `SwoopDive's own report after ${spent()} s (${rows[0].model}): ${mind.hide(text, mine)}${waits ? `\n\n${ASK_THEM}` : ''}`, ...more };
  } catch (e) {
    if (ended()) return no('The user stopped SwoopDive: do not start it again unless they ask.');
    return no(late ? tooLate() : `SwoopDive could not finish: ${String((e && e.message) || e).slice(0, 400)}`);
  } finally {
    mind.finish(mine, { status: 'stopped' }); clearTimeout(timer); stops.delete(halt);
    if (signal) signal.removeEventListener('abort', stop);
    await steps.endSteps(id);
    jobs.delete(id); words.delete(id); unbind();
    steps.announce({ kind: 'agent', convId: String(convId || ''), on: false });
  }
}

/** The whole system prompt of such a turn. */
function systemPrompt(now = new Date()) {
  const os = { darwin: 'macOS', win32: 'Windows' }[process.platform] || 'Linux';
  return [
    `You are Akron Code with SwoopDive switched on: in this chat you work only by using the person's computer (${os}), like a very fast, careful human, with the swoopdive tools. The user's message is the job; do it now, do not ask whether you may.`,
    require('../swoopdive/src/mcp').INSTRUCTIONS,
    'The tools\' names may carry a prefix (…swoopdive_start). One job runs at a time; when a request has several parts, do them in one job if they belong together, and look at the last picture before you say that a part is done.',
    'There are no file, shell, web or code tools in this chat. If something cannot be done on the screen, say so, and that turning SwoopDive off at the message box gives the normal tools back. A greeting or a question that needs no screen is simply answered.',
    'When the job has ended, answer in the user\'s language with one or two sentences: what is done and what the screen shows. If it stopped or failed, say that plainly and why. If the user stopped it (Esc twice or the Stop button), do not start again.',
    'The user reaching for the mouse or keyboard is no stop. SwoopDive waits until they let go, however long that takes, and goes on by itself; so do you: never end the job, give up or ask whether to go on because of it. If it takes long, ask them in a few words to let go of the mouse, and wait on with swoopdive_step and "look".',
    'This chat may have done part of the job before. What the messages above, the list from earlier jobs or the screen show as done is done: do not open it again, go on with the first thing that is left, and tell the user at the end what you skipped and why.',
    `Today is ${now.toDateString()}.`,
  ].join('\n\n');
}

module.exports = { set, isOn, allows, applies, follow, runTurn, runJob, stopJobs, lastUser, turn, canDrive, rank, pickRows, systemPrompt, userWords: (id = '') => words.get(String(id)) || '', _minute: (ms) => { MINUTE = ms; } };
