'use strict';
/**
 * akron-deepdive — a computer-use agent that works the way a person at the screen does: it watches the
 * screen as a stream of pictures and acts on what it sees, with real clicks and keystrokes, as the model's
 * commands arrive. It needs a model with a realtime (live video) session; there is no text-planner mode.
 *
 *   const { createAgent, createRealtime } = require('akron-deepdive');
 *   const realtime = createRealtime({ backend: 'openai', apiKey, model: 'gpt-realtime-2.1' });
 *   const agent = createAgent({ realtime, confirm: async ({ lines }) => askTheUser(lines) });
 *   await agent.warm({ app: 'Calculator' });               // helper up, first look, live session open: no picture sent yet
 *   const out = await agent.run({ task: 'compute 12*34 and tell me the result', app: 'Calculator' });
 *
 * Backends: OpenAI Realtime (default) and Gemini Live, both behind one session interface (providers/realtime.js).
 * The `provider` (a chat model) is optional and only feeds the judge's reasoning tier for grey-zone actions.
 *
 * Everything that touches the host is injected and optional: `confirm` / `requestGrant` (the approval cards),
 * `audit` (a ledger; fail-closed when it throws), `hud` (an overlay), `openApp`, `speak`. Nothing is stored
 * except the journal (expiring, optionally encrypted by the host); no listening socket is ever opened.
 */
const providers = require('./providers');
const { createDeepdive } = require('./src/grounding');
const { createJournal } = require('./src/journal');
const { createGrants } = require('./src/grants');
const gate = require('./src/gate');
const { createLoop } = require('./src/loop');
const { createLiveLoop, TOOLS: LIVE_TOOLS, instructions: liveInstructions } = require('./src/live-loop');
const { createModel } = require('./src/model');
const { createMonitor } = require('./src/monitor');
const { createWatcher } = require('./src/watch');
const { createWebSurface } = require('./src/web');
const { createJudge } = require('./src/judge');
const { createNativeFor, SUPPORTED } = require('./src/native');
const { createPerceiver } = require('./src/perceive');
const speed = require('./src/speed');
const planner = require('./src/planner');
const helperClient = require('./src/helper-client');

const NO_LIVE = 'Deepdive needs a live-video model: give it an OpenAI Realtime or Gemini Live key (a provider with a realtime session).';

/** The default app opener: by name or bundle id only (the gate checks the name), through the OS (Windows: the helper looks the name up in the Start menu). */
function defaultOpenApp(platform, native) {
  return async (name) => {
    const n = String(name || '').trim();
    if (!gate.isSafeAppTarget(n)) throw Object.assign(new Error('apps are opened by name only'), { code: 'bad_target' });
    if (platform === 'win32' && native && native.open) { await native.open(n); return; }
    const { execFile } = require('child_process');
    const args = platform === 'darwin' ? ['/usr/bin/open', /^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(n) ? ['-b', n] : ['-a', n]] : ['xdg-open', [n]];
    await new Promise((res, rej) => execFile(args[0], args[1], { timeout: 8000 }, (e) => (e ? rej(e) : res())));
  };
}
/** Terminal work happens in a window of Deepdive's own, never in the user's tabs (macOS: opening a folder with Terminal makes a new window in front, with no Automation permission; Windows: a console window beside the user's own). */
function defaultOpenTerminal(platform, native) {
  if (platform === 'win32' && native && native.open) return async (name) => { await native.open(name || 'Terminal', { fresh: true }); };
  if (platform !== 'darwin') return null;
  return async () => {
    const { execFile } = require('child_process');
    await new Promise((res, rej) => execFile('/usr/bin/open', ['-a', 'Terminal', require('os').homedir()], { timeout: 8000 }, (e) => (e ? rej(e) : res())));
  };
}

/**
 * @param {object} o
 * @param {object} [o.realtime]        the live session factory `{ available(), open({ instructions, tools, onEvent }) }` (providers.createRealtime),
 *                                     or a function returning one (read per run, so a key added later counts)
 * @param {object} [o.provider]        a chat model for the judge's reasoning tier (optional)
 * @param {object} [o.fastProvider]    a small fast model for the judge's fast tier (optional)
 * @param {string} [o.platform]        darwin | win32 | linux (default: this one)
 * @param {object} [o.native]          a native layer (default: the platform's helper)
 * @param {string} [o.helperDir]       folder of the macOS helper binary (default: env AKRON_COMPUTER_HELPER, the app's resources, the repo build)
 * @param {string} [o.journalDir] [o.grantsFile] [o.cipher]   storage (the host's data folder; optional line cipher)
 * @param {string}   [o.approvals]     'task' (default): the prompt is the permission, a 3 s pause before sending or deleting; 'ask': a card per app and per risky step
 * @param {function} [o.confirm]       async ({ title, lines, category, runId, signal }) → bool (the approval card). Default: refuse.
 * @param {function} [o.requestGrant]  async ({ app, tier, runId, signal }) → bool (the per-app grant card). Default: confirm.
 * @param {function} [o.audit]         (event) → void; throws to refuse (fail closed). Default: the journal.
 * @param {object}   [o.hud]           { label, marks, cursor, guide, clear }
 * @param {function} [o.emit]          (event) → void: every run event ({ type: 'deepdive', kind, … })
 * @param {function} [o.openApp] [o.openTerminal] [o.speak] [o.enabled]
 * @param {string}   [o.excludeBundle] the host's own bundle id, kept out of the capture
 * @param {number}   [o.ownPid]        the host app's process id: its windows are never clicked or typed into
 * @param {number}   [o.keyDelayMs]    pause between typed characters (default 60 ms)
 * @param {number}   [o.warmTtlMs]     how long a pre-opened live session is kept for the next run (default 5 min)
 */
function createAgent(o = {}) {
  const platform = o.platform || process.platform;
  if (!SUPPORTED.includes(platform)) throw Object.assign(new Error(`Deepdive has no native layer for ${platform}`), { code: 'platform' });
  const model = o.model || (o.provider ? createModel({ provider: o.provider, fastProvider: o.fastProvider || null }) : null);
  const journal = o.journal || createJournal({ dir: o.journalDir, cipher: o.cipher || null, ttlDays: o.journalTtlDays == null ? 7 : o.journalTtlDays });
  const grants = o.grants || createGrants(o.grantsFile ? { file: o.grantsFile } : {});
  const audit = o.audit || ((event) => journal.append({ at: Date.now(), kind: 'audit', ...event }));
  const confirm = o.confirm || (async () => false);
  const requestGrant = o.requestGrant || (async ({ app, tier }) => confirm({ title: 'Deepdive', lines: [`Let Deepdive work in ${(app && app.name) || 'this app'}?`, `Tier: ${tier}`] }));
  const emit = o.emit || (() => {});
  const hud = o.hud || {};
  const native = o.native || createNativeFor({ platform, helperDir: o.helperDir });
  if (!native) throw Object.assign(new Error('no native layer'), { code: 'platform' });
  const openApp = o.openApp === null ? null : (o.openApp || defaultOpenApp(platform, native));
  const openTerminal = o.openTerminal === null ? null : (o.openTerminal || defaultOpenTerminal(platform, native));
  const engine = o.engine || createDeepdive({ native, journal });
  const watcher = o.watcher !== undefined ? o.watcher : (typeof native.watchStart === 'function' ? createWatcher({ native }) : null);
  const monitor = o.monitor !== undefined ? o.monitor : (typeof native.monitorBin === 'function' ? createMonitor({ binPath: native.monitorBin(), ...(native.monitorSpawn ? { spawnFn: native.monitorSpawn } : {}) }) : null);
  const web = o.web !== undefined ? o.web : (o.browser ? createWebSurface({ browser: o.browser }) : null);
  const hasFast = () => !!(model && typeof model.hasFast === 'function' && model.hasFast());
  const canDecide = !!(model && typeof model.decide === 'function');
  const useTiers = o.judgeTiers === undefined ? hasFast() : !!o.judgeTiers;
  const judge = o.judge !== undefined ? o.judge : createJudge({
    gate,
    fast: useTiers && canDecide ? (q) => model.decide({ ...q, maxTokens: 80, tier: 'fast', timeoutMs: 1500 }) : null,
    reason: canDecide ? (q) => model.decide({ ...q, maxTokens: 160, tier: 'main' }) : null,
  });
  const common = { engine, native, gate, grants, confirm, requestGrant, hud, audit, journal, openApp, openTerminal, emit, speak: o.speak || null, enabled: o.enabled || null, judge, monitor, watcher };
  // The live loop is Deepdive. Without the screen stream (no helper, another platform) a run fails with a clear reason.
  const live = watcher ? createLiveLoop({ ...common, excludeBundle: o.excludeBundle || '', ownPid: o.ownPid || 0, ...(o.keyDelayMs > 0 ? { keyDelayMs: o.keyDelayMs } : {}), ...(o.approvals ? { approvals: o.approvals } : {}) }) : null;

  let warmed = null;      // { at, view, ms }
  let liveSession = null; // a pre-opened realtime session, kept warm for the next run (no picture goes through it until a run starts)
  let liveTimer = null;
  let active = false;
  const warmTtlMs = o.warmTtlMs == null ? 300000 : o.warmTtlMs;

  // The realtime session factory: given, or a function returning one (read per run, so a key added later counts).
  const realtime = () => {
    const rt = typeof o.realtime === 'function' ? o.realtime() : (o.realtime || (o.provider && o.provider.realtime) || null);
    return rt && typeof rt.available === 'function' && rt.available() ? rt : null;
  };
  function liveAvailable() { return !!(live && realtime()); }
  function liveInfo() { const rt = realtime(); return { any: !!rt, backend: rt ? rt.backend || '' : '', model: rt ? rt.model || '' : '', usable: liveAvailable(), streaming: active, warm: !!(liveSession && liveSession.isOpen && liveSession.isOpen()), reason: live ? (rt ? '' : NO_LIVE) : 'the screen stream needs the macOS or Windows helper' };
  }
  function dropSession(why) {
    if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
    const s = liveSession; liveSession = null;
    if (s) { try { s.close(); } catch (_) {} emit({ type: 'deepdive', kind: 'warm_closed', why }); }
  }
  /** The waiting session, if it is still open and of the model that is chosen now (the user may have switched since). */
  function waiting(rt) {
    const s = liveSession && liveSession.isOpen && liveSession.isOpen() ? liveSession : null;
    return s && (!s.backend || !rt.backend || (s.backend === rt.backend && (s.model || '') === (rt.model || ''))) ? s : null;
  }
  /** Open the realtime session ahead of the task (setup only: no frame, no text), so a run's first command is not a cold start. One at a time. */
  let opening = null;
  function openAhead() { if (!opening) opening = openOne().finally(() => { opening = null; }); return opening; }
  async function openOne() {
    const rt = realtime();
    if (!rt || !live) return null;
    if (waiting(rt)) return { session: liveSession, ms: 0 };
    dropSession('reopen');
    const t0 = Date.now();
    const s = await rt.open({ instructions: liveInstructions({ coords: rt.coords || 'px' }), tools: LIVE_TOOLS, onEvent: (ev) => { if (ev.kind === 'closed' || ev.kind === 'error') { if (liveSession === s) { liveSession = null; if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; } } } }, openTimeoutMs: 10000 });
    liveSession = s;
    if (warmTtlMs > 0) { liveTimer = setTimeout(() => dropSession('idle'), warmTtlMs); if (liveTimer.unref) liveTimer.unref(); }
    return { session: s, ms: Date.now() - t0 };
  }

  /**
   * Pre-warm while the user is still typing or speaking: the helper, the first accessibility look at the target
   * (or frontmost) app and the live session. Idempotent. No picture of the screen leaves the machine here.
   */
  async function warm({ app = '' } = {}) {
    const t0 = Date.now();
    const jobs = [
      typeof native.ping === 'function' ? Promise.resolve().then(() => native.ping()).catch(() => null) : Promise.resolve(null),
      engine.see({ app: app || undefined }).then((v) => ({ at: Date.now(), app: v.snapshot && v.snapshot.app })).catch(() => null),
      openAhead().catch((e) => ({ error: String(e && e.message || e).slice(0, 160) })),
      model && typeof model.warm === 'function' ? model.warm().catch(() => null) : Promise.resolve(null),
    ];
    const [helper, view, session] = await Promise.all(jobs);
    warmed = { at: Date.now(), view, ms: Date.now() - t0 };
    const out = { ms: warmed.ms, helper: !!helper, view: !!view, live: !!(session && session.session), liveMs: session && session.ms != null ? session.ms : null, liveError: session && session.error ? session.error : undefined };
    emit({ type: 'deepdive', kind: 'warm', ...out });
    return out;
  }

  /** Run a task on the live screen. Options: task, app, mode ('drive' | 'background'), speed, maxMs. */
  async function run(opts = {}) {
    const { live: _ignored, surface: _s, maxTurns, withImage: _w, ...rest } = opts;
    if (!live) { const out = { status: 'failed', code: 'no_stream', message: 'Deepdive needs its macOS or Windows helper for the screen stream.', live: true }; emit({ type: 'deepdive', kind: 'ended', ...out }); return out; }
    const rt = realtime();
    if (!rt) { const out = { status: 'failed', code: 'no_live', message: NO_LIVE, live: true }; emit({ type: 'deepdive', kind: 'live', ok: false, error: NO_LIVE }); emit({ type: 'deepdive', kind: 'ended', ...out }); return out; }
    if (live.status().running) throw Object.assign(new Error('Deepdive is already running'), { code: 'busy' });
    active = true;
    if (opening) { try { await opening; } catch (_) {} }
    const pre = waiting(rt);
    if (!pre) dropSession('switched');
    if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
    try {
      return await live.run({ ...rest, maxMs: rest.maxMs || (maxTurns ? Math.min(600000, maxTurns * 30000) : undefined), session: pre, openSession: (sess) => rt.open({ ...sess, instructions: liveInstructions({ coords: rt.coords || 'px' }), openTimeoutMs: 10000 }) });
    } finally {
      active = false; warmed = null;
      // The pre-opened session served this run; the next run opens its own (a session that carried pictures is not kept).
      if (pre) dropSession('used');
    }
  }
  async function close() {
    try { if (live) live.stop('close'); } catch (_) {}
    dropSession('close');
    try { if (monitor) monitor.stop(); } catch (_) {}
    try { if (watcher) await watcher.stop(); } catch (_) {}
    try { if (native && typeof native.stop === 'function') native.stop(); } catch (_) {}
  }
  const L = () => live || { stop: () => false, resume: () => false, steer: () => ({ ok: false, reason: 'no live loop' }), interrupt: () => false, status: () => ({ running: false, live: true }), sendAudio: () => false };

  return {
    run, warm, close,
    stop: (why) => L().stop(why), resume: () => L().resume(), steer: (t) => L().steer(t), interrupt: (w) => L().interrupt(w),
    status: () => ({ ...L().status(), live: active, liveAvailable: liveAvailable(), warmed: !!warmed, warmSession: !!(liveSession && liveSession.isOpen && liveSession.isOpen()), platform }),
    liveInfo, liveAvailable,
    /** Microphone audio for the live session (PCM16 base64) — forwarded while a run is on. */
    audio: (pcm16) => (active ? L().sendAudio(pcm16) : false),
    see: (opts = {}) => (opts.surface === 'web' && web ? web.see(opts) : engine.see(opts)),
    act: (id, opts) => engine.act(id, opts),
    engine, native, journal, grants, model, judge, watcher, monitor, web, live, gate, speeds: speed.NAMES,
  };
}

module.exports = {
  createAgent, createRealtime: providers.createRealtime, createProvider: providers.createProvider, providerFromEnv: providers.providerFromEnv, providers,
  gate, planner, speed, LIVE_TOOLS, SUPPORTED_PLATFORMS: SUPPORTED, helperClient, NO_LIVE,
  createDeepdive, createJournal, createPerceiver, createGrants, createLoop, createLiveLoop, createModel, createMonitor, createWatcher, createWebSurface, createJudge, createNativeFor,
};
