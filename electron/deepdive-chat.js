'use strict';
/**
 * A chat with the Deepdive button on: every turn works through Deepdive and through nothing else. The chat's own model
 * looks at the screen and gives the steps (deepdive-tool.js STEP_DEFS), so no key for a live model is needed. It gets no
 * file, shell, web or team tools, and Claude Code's own tools are off for the turn.
 *
 * Turning the button on is the user's permission for this chat (their words are the job): the steps do not ask again.
 * Which chats are on is kept in memory only. The window tells it again when a chat is opened, so no file on the disk can
 * switch it on.
 */
const steps = require('./deepdive-tool');

const MAX_CHATS = 500;
const on = new Set();
const jobs = new Set(); // jobs a chat's agent started by itself (runJob): their steps are allowed while they run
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

// Models that take no pictures. Anything else is tried: a model that cannot see says so itself.
const BLIND_RE = /deepseek(?!.*vl)|gpt-oss|codestral|(?:^|[-/])coder|-coder|nemotron|o3-mini|minimax-m[12]|(?:^|\/)glm-[\d.]+(?!.*v)|kimi-k2(?![.\d])|devstral/i;
/** A row that can drive Deepdive: it sees pictures, and nothing else than Deepdive is in its hands (of the command-line agents only Claude Code can be held to that). */
function canDrive(row) {
  if (!row || !String(row.model || '').trim() || BLIND_RE.test(row.model)) return false;
  const cli = require('./cli-runner');
  return !cli.isCliProvider(row) || cli.providerKind(row) === 'claude';
}
/** Auto: the newest Sonnet (quick and sure), then Opus, then the other large models, small ones last. */
function rank(model) {
  const m = String(model || '').toLowerCase();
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

const NO_MODEL = (name) => `Deepdive is on for this chat, and ${name ? `**${name}** cannot drive it` : 'none of your models can drive it'}. It needs a model that sees pictures and works with nothing but Deepdive: Claude (your subscription or a key), or a GPT, Gemini or Grok model with an API key. Pick one in the model menu, or turn Deepdive off at the message box.`;
const PLAN_ON = 'Deepdive is on for this chat, but so is **Plan**, where nothing may be changed. Switch to **Build** or **Auto** and send it again.';

/** The options a Deepdive turn runs with, or `{ say }`: what to answer instead, without asking a model. */
function turn(opts) {
  if (String(opts.permissionMode || opts.permissions || 'auto') === 'plan') return { say: PLAN_ON };
  const why = steps.stepsUnavailable();
  if (why) return { say: why };
  const rows = pickRows(opts);
  if (!rows.length) return { say: NO_MODEL(String((opts.provider || {}).routingMode || '') === 'auto' ? '' : String((opts.provider || {}).model || '')) };
  const pool = (o) => (o && Array.isArray(o.providers) ? { ...o, pools: undefined, providers: o.providers.filter(canDrive) } : o);
  const { approveTool } = opts;
  return { opts: {
    ...opts,
    provider: { ...rows[0], routingMode: rows.length > 1 ? '' : 'direct' },
    orchestrator: rows.length > 1 ? { enabled: true, activeIndex: 0, providers: rows } : null,
    delegationOrchestrator: pool(opts.delegationOrchestrator || opts.orchestrator),
    workerTurn: 'deepdive', swarm: false, bestOfN: null, _disableHostSwarm: true, nativeReplies: false,
    toolAllow: new Set(steps.STEP_NAMES), extraTools: [],
    ...(typeof approveTool === 'function' ? { approveTool: async (name, ...rest) => (steps.STEP_NAMES.includes(name) ? true : approveTool(name, ...rest)) } : {}),
  } };
}

/** Wraps a chat's turn (llm.js runAgentInner). `run` is the ordinary loop. */
async function runTurn(opts, run) {
  const t = turn(opts);
  if (t.say) {
    const emit = opts.emit || (() => {});
    const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, calls: 0, model: 'Deepdive' };
    const messages = [...(opts.messages || []), { role: 'assistant', content: t.say }];
    emit({ type: 'model', model: 'Deepdive' }); emit({ type: 'delta', text: t.say }); emit({ type: 'usage', usage, model: 'Deepdive' }); emit({ type: 'done', messages, usage });
    return messages;
  }
  const me = String(opts.convId || '');
  words.set(me, lastUser(opts.messages));
  try { return await run(t.opts); } finally { words.delete(me); await steps.endSteps(me); }
}
const applies = (opts) => !!opts && !(Number(opts.depth) > 0) && !opts._chunked && !opts.workerTurn && isOn(opts.convId);

/**
 * A job the chat's agent starts by itself (`mcp__computer__deepdive`), the button being off: a turn of its own with
 * Deepdive's steps and nothing else, on the chat's model or, where that one cannot drive (Codex, a text-only model),
 * the best signed-in one that can. The button shows it while it runs. `{ ok, text }`, or `{ noModel }`.
 */
let jobNo = 0;
async function runJob({ task, app = '', words: said = '', convId = '', cwd, signal = null, runAgent, provider = null, orchestrator = null, maxMinutes = 0 }) {
  const no = (text, more) => ({ ok: false, text, ...more });
  const why = steps.stepsUnavailable();
  if (why) return no(why);
  if (steps.busy() || jobs.size) return no('Deepdive is already working on another job, and there is only one mouse. Ask the user to wait for it or stop it.');
  let rows = provider ? pickRows({ provider, orchestrator }) : [];
  if (!rows.length) {
    let pool = orchestrator;
    try { const all = require('./store').getOrchestrator(); pool = { ...all, providers: [...((orchestrator && orchestrator.providers) || []), ...((all && all.providers) || [])] }; } catch (_) {}
    rows = pickRows({ provider: { model: 'auto', routingMode: 'auto' }, orchestrator: pool });
  }
  if (!rows.length) return no('Deepdive needs a model that sees pictures and works with nothing but Deepdive, and none is signed in: Claude (a subscription or a key), or a GPT, Gemini or Grok model with an API key. Tell the user to add one in Settings → Models.', { noModel: true });
  const id = `${String(convId || 'job').slice(0, 150)}~deepdive-${++jobNo}`;
  const ac = new AbortController();
  const stop = () => ac.abort();
  if (signal) { if (signal.aborted) return no('Stopped.'); signal.addEventListener('abort', stop, { once: true }); }
  const minutes = Number(maxMinutes); // 9 at most: a command-line agent waits 10 for one tool
  let late = false;
  const timer = setTimeout(() => { late = true; stop(); }, (Number.isFinite(minutes) && minutes > 0 ? Math.min(9, Math.max(1, minutes)) : 9) * 60000);
  if (timer.unref) timer.unref();
  jobs.add(id); words.set(id, String(said || ''));
  let failure = '';
  const emit = (e) => { if (e && e.type === 'error') failure = String(e.message || e.error || e.text || '').slice(0, 400); };
  const unbind = require('./tool-bridge').bindApprover(id, async () => false, cwd || '', { convId: id, emit, signal: ac.signal, permissionMode: 'auto' });
  steps.announce({ kind: 'agent', convId: String(convId || ''), on: true });
  const started = Date.now();
  try {
    const out = await runAgent({
      convId: id, cwd, signal: ac.signal, emit, depth: 1, permissionMode: 'auto', permissions: 'auto',
      messages: [{ role: 'user', content: app ? `${task}\n\nStart in ${app}.` : task }],
      provider: { ...rows[0], routingMode: rows.length > 1 ? '' : 'direct' },
      orchestrator: rows.length > 1 ? { enabled: true, activeIndex: 0, providers: rows } : null, delegationOrchestrator: null,
      workerTurn: 'deepdive', swarm: false, bestOfN: null, _disableHostSwarm: true, nativeReplies: false, useMemory: false,
      toolAllow: new Set(steps.STEP_NAMES), extraTools: [], approveTool: async (name) => steps.STEP_NAMES.includes(name),
    });
    if (signal && signal.aborted) return no('The user stopped Deepdive: do not start it again unless they ask.');
    if (late) return no('Deepdive was stopped: the job took longer than its time.');
    const last = [...(Array.isArray(out) ? out : [])].reverse().find((m) => m && m.role === 'assistant' && lastText(m));
    const text = last ? lastText(last) : '';
    if (!text) return no(`Deepdive did not finish the job${failure ? `: ${failure}` : '.'}`);
    return { ok: true, text: `Deepdive's own report after ${Math.round((Date.now() - started) / 1000)} s (${rows[0].model}): ${text}` };
  } catch (e) {
    if (signal && signal.aborted) return no('The user stopped Deepdive: do not start it again unless they ask.');
    return no(late ? 'Deepdive was stopped: the job took longer than its time.' : `Deepdive could not finish: ${String((e && e.message) || e).slice(0, 400)}`);
  } finally {
    clearTimeout(timer);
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
    `You are Akron Code with Deepdive switched on: in this chat you work only by using the person's computer (${os}), like a very fast, careful human, with the deepdive tools. The user's message is the job; do it now, do not ask whether you may.`,
    require('../deepdive/src/mcp').INSTRUCTIONS,
    'The tools\' names may carry a prefix (…deepdive_start). One job runs at a time; when a request has several parts, do them in one job if they belong together, and look at the last picture before you say that a part is done.',
    'There are no file, shell, web or code tools in this chat. If something cannot be done on the screen, say so, and that turning Deepdive off at the message box gives the normal tools back. A greeting or a question that needs no screen is simply answered.',
    'When the job has ended, answer in the user\'s language with one or two sentences: what is done and what the screen shows. If it stopped or failed, say that plainly and why. If the user stopped it, do not start again.',
    `Today is ${now.toDateString()}.`,
  ].join('\n\n');
}

module.exports = { set, isOn, allows, applies, runTurn, runJob, lastUser, turn, canDrive, rank, pickRows, systemPrompt, userWords: (id = '') => words.get(String(id)) || '' };
