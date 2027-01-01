'use strict';
/**
 * swoopdive — a computer-use agent that works the way a person at the screen does: it watches the
 * screen as a stream of pictures and acts on what it sees, with real clicks and keystrokes, as the model's
 * commands arrive. It needs a model with a realtime (live video) session; there is no text-planner mode.
 *
 *   const { createAgent, createRealtime } = require('swoopdive');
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
const { createSwoopDive } = require('./src/grounding');
const { takeTurn } = require('./src/one-at-a-time');
const { createJournal } = require('./src/journal');
const { createGrants } = require('./src/grants');
const gate = require('./src/gate');
const { createLoop } = require('./src/loop');
const { createVault } = require('./src/vault');
const { createLiveLoop, TOOLS: LIVE_TOOLS, instructions: liveInstructions } = require('./src/live-loop');
const { createModel } = require('./src/model');
const { createMonitor } = require('./src/monitor');
const { createWatcher } = require('./src/watch');
const { createBadge, createSign, withPointer } = require('./src/badge');
const { createWebSurface } = require('./src/web');
const { createJudge } = require('./src/judge'); const { createOpenFile, usualApp } = require('./src/open-file');
const { createNativeFor, SUPPORTED } = require('./src/native');
const { createPerceiver } = require('./src/perceive');
const { createManagers } = require('./src/managers');
const { createChoice } = require('./src/choice'); const { createOneWindow } = require('./src/one-window'); const { createWhichScreen } = require('./src/which-screen');
const speed = require('./src/speed');
const planner = require('./src/planner');
const helperClient = require('./src/helper-client');

const NO_LIVE = 'SwoopDive needs a live-video model: give it an OpenAI Realtime or Gemini Live key (a provider with a realtime session).';

/** The default app opener: by name or bundle id only (the gate checks the name), through the OS (Windows and Linux: the helper looks the name up in the Start menu or among the .desktop files). */
function defaultOpenApp(platform, native) {
  return async (name) => {
    const n = String(name || '').trim();
    if (!gate.isSafeAppTarget(n)) throw Object.assign(new Error('apps are opened by name only'), { code: 'bad_target' });
    if (platform !== 'darwin' && native && native.open) return native.open(n); // { front, was, app }
    const { execFile } = require('child_process');
    // Beside the person: a window that is there already is worked in where it lies; what has to start does so behind theirs.
    const beside = !!(native && native.isBeside && native.isBeside()); let there = null;
    if (beside) { try { there = await native.activate(n, { waitMs: 60 }); } catch (_) {} if (there && there.ok !== false) return { front: true, was: true }; }
    const args = platform === 'darwin' ? ['/usr/bin/open', [...(beside ? ['-g'] : []), ...(/^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(n) ? ['-b', n] : ['-a', n])]] : ['xdg-open', [n]];
    await new Promise((res, rej) => execFile(args[0], args[1], { timeout: 8000 }, (e) => (e ? rej(e) : res())));
    if (beside) for (let t0 = Date.now(), plain = false; Date.now() - t0 < 9000;) {
      try { await native.activate(n, { waitMs: 1000 }); return { front: true, was: false }; } catch (_) { await new Promise((r) => setTimeout(r, 60)); }
      // Its only window may be on another desktop or fill a screen of its own: then there is no way but going there.
      if (!plain && Date.now() - t0 > 4000) { plain = true; await new Promise((res) => execFile(args[0], args[1].slice(1), { timeout: 8000 }, () => res())); }
    }
    return null;
  };
}
/** Terminal work happens in a window of SwoopDive's own, never in the user's tabs (macOS: opening a folder with Terminal makes a new window in front, with no Automation permission; Windows and Linux: a new window beside the user's own). */
function defaultOpenTerminal(platform, native) {
  if (platform !== 'darwin' && native && native.open) return async (name) => { await native.open(name || 'Terminal', { fresh: true }); };
  if (platform !== 'darwin') return null;
  return async () => {
    const { execFile } = require('child_process');
    const beside = !!(native && native.isBeside && native.isBeside());
    await new Promise((res, rej) => execFile('/usr/bin/open', [...(beside ? ['-g'] : []), '-a', 'Terminal', require('os').homedir()], { timeout: 8000 }, (e) => (e ? rej(e) : res())));
    if (beside) { try { await native.activate('Terminal', { waitMs: 5000 }); } catch (_) {} }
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
 * @param {boolean|function} [o.humanChecks] true: the user allows SwoopDive to answer "I am not a robot" itself; without it that step is theirs. A function is asked before every step
 * @param {boolean|function} [o.hideManagers] false: password managers' windows are shown to the AI like all others (default: they are black in every picture, and their words are left out); a function is asked each time
 * @param {boolean|function} [o.systemQuestions] false: the user answers what the computer itself asks (permissions, its password window), and nothing is pressed there; default: SwoopDive answers there like anywhere else. A function is asked each time
 * @param {string|function} [o.approvals] (or a function that says which, asked before every step) 'task' (default): the prompt is the permission, a 3 s pause before sending or deleting; 'ask': a card per app and per risky step
 * @param {function} [o.confirm]       async ({ title, lines, category, runId, signal }) → bool (the approval card). Default: refuse.
 * @param {function} [o.requestGrant]  async ({ app, tier, runId, signal }) → bool (the per-app grant card). Default: confirm.
 * @param {function} [o.audit]         (event) → void; throws to refuse (fail closed). Default: the journal.
 * @param {object}   [o.hud]           { label, marks, cursor, guide, clear, ready }; left out: SwoopDive's own sign and pointer
 * @param {function} [o.emit]          (event) → void: every run event ({ type: 'swoopdive', kind, … })
 * @param {function} [o.openApp] [o.openTerminal] [o.speak] [o.enabled]
 * @param {function} [o.files]         () → the paths of the files the user gave to this job: `open` may open these, and no others
 * @param {string}   [o.excludeBundle] the host's own bundle id, kept out of the capture
 * @param {number}   [o.ownPid]        the host app's process id: its windows are never clicked or typed into
 * @param {object}   [o.vault]         where passwords are kept that SwoopDive makes (default: the Keychain, on Windows sealed for the user); null: none
 * @param {object}   [o.wallet]        the user's cards and addresses (createWallet), for a purchase they ask for; left out: none, and nothing of it is ever typed
 * @param {function} [o.walletShut]    () → why nothing of the wallet may be used in this job, or '' (while the user is away, in a planned job)
 * @param {object} [o.unsent]         createUnsent(): what was written and has not gone out, kept by the host from one job to the next
 * @param {function} [o.saidNow]       () → what the user has said to the running job, in their own words
 * @param {number}   [o.keyDelayMs]    pause between typed characters (default 60 ms)
 * @param {number}   [o.warmTtlMs]     how long a pre-opened live session is kept for the next run (default 5 min)
 */
function createAgent(o = {}) {
  const platform = o.platform || process.platform;
  if (!SUPPORTED.includes(platform)) throw Object.assign(new Error(`SwoopDive has no native layer for ${platform}`), { code: 'platform' });
  const model = o.model || (o.provider ? createModel({ provider: o.provider, fastProvider: o.fastProvider || null }) : null);
  const journal = o.journal || createJournal({ dir: o.journalDir, cipher: o.cipher || null, ttlDays: o.journalTtlDays == null ? 7 : o.journalTtlDays });
  const grants = o.grants || createGrants(o.grantsFile ? { file: o.grantsFile } : {});
  const audit = o.audit || ((event) => journal.append({ at: Date.now(), kind: 'audit', ...event }));
  const confirm = o.confirm || (async () => false);
  const requestGrant = o.requestGrant || (async ({ app, tier }) => confirm({ title: 'SwoopDive', lines: [`Let SwoopDive work in ${(app && app.name) || 'this app'}?`, `Tier: ${tier}`] }));
  const managers = createManagers({ platform, ...(o.hideManagers === undefined ? {} : { on: o.hideManagers }) });
  const leaveAsks = () => (typeof o.systemQuestions === 'function' ? o.systemQuestions() : o.systemQuestions) === false;
  // One window only, which screen: what the person has chosen holds for every job, whoever starts it. A made-up computer has neither.
  const choice = o.native ? null : createChoice();
  const one = o.oneWindow !== undefined ? o.oneWindow : choice && createOneWindow({ platform, choice }); const which = o.whichScreen !== undefined ? o.whichScreen : choice && createWhichScreen({ choice, off: () => !!(one && one.on()) });
  const always = one || which ? () => (one && one.extra()) || (which && which.extra()) : null;
  const plain = o.native || createNativeFor({ platform, helperDir: o.helperDir, leaveAsks, always }); if (o.readPart && plain && typeof plain.ocr !== 'function') plain.readPart = o.readPart; const kept = which ? which.wrap(plain) : plain;
  const bare = managers.wrap(one ? one.wrap(kept) : kept);
  if (!bare) throw Object.assign(new Error('no native layer'), { code: 'platform' });
  // Whoever starts an agent without a sign of their own gets SwoopDive's: no click without its pointer.
  const badge = o.hud === undefined ? createBadge({ platform }) : null; const sign = badge && createSign(badge, o.emit);
  const emit = (sign && sign.emit) || o.emit || (() => {});
  const { native, hud } = withPointer(bare, (sign && sign.hud) || o.hud || {});
  const shut = one ? one.shut : (f) => f;
  const openApp = o.openApp === null ? null : shut(o.openApp || defaultOpenApp(platform, native));
  const openTerminal = o.openTerminal === null ? null : shut(o.openTerminal || defaultOpenTerminal(platform, native));
  const engine = o.engine || createSwoopDive({ native, journal });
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
  const common = { engine, native, gate, grants, leaveAsks, confirm, requestGrant, hud, audit, journal, openApp, openTerminal, ...(o.files ? { files: o.files, openFile: shut(o.openFile || createOpenFile(platform, native)), usualApp: o.usualApp || ((file, on) => usualApp(file, on, native)) } : {}), emit, speak: o.speak || null, enabled: o.enabled || null, judge, monitor, watcher, humanChecks: typeof o.humanChecks === 'function' ? o.humanChecks : o.humanChecks === true, managers };
  // The live loop is SwoopDive. Without the screen stream (no helper, another platform) a run fails with a clear reason.
  const live = o.live !== undefined ? o.live : watcher ? createLiveLoop({ ...common, platform, ...(one ? { oneWindow: one } : {}), excludeBundle: o.excludeBundle || '', ownPid: o.ownPid || 0, ...(o.shots ? { shotsTo: o.shots } : {}), ...(o.mail ? { mail: o.mail } : {}), ...(o.ownName ? { ownName: o.ownName } : {}), ...(o.ownPointer === false ? { ownPointer: false } : {}), ...(o.keyDelayMs > 0 ? { keyDelayMs: o.keyDelayMs } : {}), ...(o.approvals ? { approvals: o.approvals } : {}), ...(o.asksFirst ? { asksFirst: o.asksFirst } : {}), ...(o.stopFor != null ? { stopFor: o.stopFor } : {}), ...(o.pointerPace ? { pointerPace: o.pointerPace } : {}), ...(o.cards ? { cards: o.cards } : {}), ...(o.saidBefore ? { saidBefore: o.saidBefore } : {}), ...(o.strange ? { strange: o.strange } : {}), ...(o.fence ? { fence: o.fence } : {}), ...(o.handoverMs > 0 ? { handoverMs: o.handoverMs } : {}), ...(o.resumeAfterMs > 0 ? { resumeAfterMs: o.resumeAfterMs } : {}), ...(o.givesWay ? { givesWay: o.givesWay } : {}), ...(o.handBackMs > 0 ? { handBackMs: o.handBackMs } : {}), ...(o.trustGiven ? { trustGiven: true } : {}), vault: o.vault === undefined ? createVault({ platform }) : o.vault, ...(o.wallet ? { wallet: o.wallet, walletShut: o.walletShut || null } : {}), ...(o.saidNow ? { saidNow: o.saidNow } : {}), ...(o.unsent ? { unsent: o.unsent } : {}), ...(o.onDid ? { onDid: o.onDid } : {}) }) : null;

  let warmed = null;      // { at, view, ms }
  let liveSession = null; // a pre-opened realtime session, kept warm for the next run (no picture goes through it until a run starts)
  let liveTimer = null;
  let active = false; let halted = ''; let halt = () => {}; // a stop that comes while a job is still starting
  const turn = o.turn !== undefined ? o.turn : (o.native ? null : takeTurn); // a made-up computer has no other user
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
    if (s) { try { s.close(); } catch (_) {} emit({ type: 'swoopdive', kind: 'warm_closed', why }); }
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
    if (native && typeof native.loadReader === 'function') Promise.resolve(native.loadReader()).catch(() => {});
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
    emit({ type: 'swoopdive', kind: 'warm', ...out });
    return out;
  }

  /** Run a task on the live screen. Options: task, app, mode ('drive' | 'background'), speed, maxMs. */
  async function run(opts = {}) {
    const { live: _ignored, surface: _s, maxTurns, withImage: _w, ...rest } = opts;
    if (!live) { const out = { status: 'failed', code: 'no_stream', message: 'SwoopDive needs its macOS or Windows helper for the screen stream.', live: true }; emit({ type: 'swoopdive', kind: 'ended', ...out }); return out; }
    const rt = realtime();
    if (!rt) { const out = { status: 'failed', code: 'no_live', message: NO_LIVE, live: true }; emit({ type: 'swoopdive', kind: 'live', ok: false, error: NO_LIVE }); emit({ type: 'swoopdive', kind: 'ended', ...out }); return out; }
    if (live.status().running) throw Object.assign(new Error('SwoopDive is already running'), { code: 'busy' });
    active = true; halted = ''; const off = new Promise((res) => { halt = res; });
    const over = () => { active = false; const out = { status: 'stopped', message: `Stopped (${halted}).`, actions: 0, ms: 0, live: true }; emit({ type: 'swoopdive', kind: 'ended', ...out }); return out; };
    // One mouse, one job: also when the other SwoopDive is another program.
    const words = !!(o.fence && o.fence.quiet && o.fence.quiet()); // only words are wanted, for a call: no hand is moved, so it waits for nobody's
    const giveBack = turn && !words ? await turn({ holdMs: (Number(rest.maxMs) || 900000) + 60000, stop: () => !!halted }) : () => {};
    if (halted) { if (giveBack) giveBack(); return over(); }
    if (!giveBack) { active = false; const out = { status: 'failed', code: 'taken', message: 'Another SwoopDive is working on this computer right now. Wait until it is done, or press Esc twice to stop it.', actions: 0, ms: 0, live: true }; emit({ type: 'swoopdive', kind: 'ended', ...out }); return out; }
    if (opening) { await Promise.race([opening.catch(() => {}), off]); if (halted) { giveBack(); return over(); } }
    const pre = waiting(rt);
    if (!pre) dropSession('switched');
    if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
    try {
      const only = one ? await one.begin(native) : null; if (halted) return over();
      if (only && !only.ok) { const out = { status: 'failed', code: 'one_window', message: only.message, actions: 0, ms: 0, live: true }; emit({ type: 'swoopdive', kind: 'ended', ...out }); return out; }
      let sess1 = null; const early = only ? [one.told()] : []; const say = (t) => { if (!sess1) { early.push(t); return; } try { sess1.sendText(t, { respond: false }); } catch (_) {} };
      const first = (s) => { sess1 = s; if (s) for (const t of early.splice(0)) say(t); return s; };
      if (which) await which.begin(native, { say, tell: (text) => emit({ type: 'swoopdive', kind: 'say', text }) });
      if (only) one.watch(native, (result) => { if (typeof live.end === 'function') live.end(result); else live.stop(result.message); });
      // The one window is in front already; whatever program the job names is not opened, and nothing presses into whatever lies in front.
      const job = only ? { ...rest, app: '', mode: rest.mode === 'show' ? 'show' : 'drive' } : rest;
      return await live.run({ ...job, maxMs: rest.maxMs || (maxTurns ? Math.min(600000, maxTurns * 30000) : undefined), session: first(pre), openSession: async (sess) => first(await rt.open({ ...sess, instructions: liveInstructions({ coords: rt.coords || 'px' }), openTimeoutMs: 10000 })) });
    } finally {
      if (one) one.end(); if (which) which.end();
      active = false; warmed = null; giveBack();
      // The pre-opened session served this run; the next run opens its own (a session that carried pictures is not kept).
      if (pre) dropSession('used');
    }
  }
  function stop(why) { if (L().stop(why)) return true; if (!active) return false; halted = why || 'user'; halt(); return true; }
  async function close() {
    try { stop('close'); } catch (_) {}
    if (badge) badge.hide();
    dropSession('close');
    try { if (monitor) monitor.stop(); } catch (_) {}
    try { if (watcher) await watcher.stop(); } catch (_) {}
    try { if (native && typeof native.stop === 'function') native.stop(); } catch (_) {}
  }
  const L = () => live || { stop: () => false, resume: () => false, steer: () => ({ ok: false, reason: 'no live loop' }), interrupt: () => false, hold: async () => false, status: () => ({ running: false, live: true }), sendAudio: () => false };

  return {
    run, warm, close,
    stop, resume: () => L().resume(), steer: (t, o) => L().steer(t, o), interrupt: (w) => L().interrupt(w), spoke: () => { if (typeof L().spoke === 'function') L().spoke(); }, fire: (id) => (typeof L().fire === 'function' ? L().fire(id) : Promise.resolve(null)), byHand: () => (typeof L().byHand === 'function' ? L().byHand() : Promise.resolve(false)), cut: () => { if (typeof L().cut === 'function') L().cut(); }, halt: () => { if (typeof L().halt === 'function') L().halt(); },
    /** For a job that listens along: what went off by itself, the end of everything that was made ready, what stood on the screen a moment ago, and whether that is kept at all. */
    overheard: (x) => { if (typeof L().overheard === 'function') L().overheard(x); }, looksAlong: (f) => { if (typeof L().looksAlong === 'function') L().looksAlong(f); }, playing: () => (typeof L().playing === 'function' ? !!L().playing() : false), shots: async () => (typeof L().shots === 'function' ? L().shots() : null), film: () => (typeof L().film === 'function' ? L().film() || '' : ''), playNews: (all) => (typeof L().playNews === 'function' ? L().playNews(all) || '' : ''), wentOff: () => (typeof L().wentOff === 'function' ? L().wentOff() : []), following: () => (typeof L().following === 'function' ? L().following() : null), rest: (o) => (typeof L().rest === 'function' ? L().rest(o) : null), presses: () => (typeof L().presses === 'function' ? L().presses() || [] : []), unready: () => (typeof L().unready === 'function' ? L().unready() : null), moment: (o1) => (typeof L().moment === 'function' ? L().moment(o1) : Promise.resolve(null)), keepPast: (on) => (typeof L().keepPast === 'function' ? L().keepPast(on) : Promise.resolve(null)), areaOf: (b) => (typeof L().areaOf === 'function' ? L().areaOf(b) : null), glimpse: (o1) => (typeof L().glimpse === 'function' ? L().glimpse(o1) : Promise.resolve(null)), standing: (o1) => (typeof L().standing === 'function' ? L().standing(o1) : Promise.resolve([])), moving: () => (typeof L().moving === 'function' ? L().moving() : Promise.resolve([])),
    hold: (on, why) => (typeof L().hold === 'function' ? L().hold(on, why) : Promise.resolve(false)), answer: (yes) => (typeof L().answer === 'function' ? L().answer(yes) : false), speaks: (on) => (typeof L().speaks === 'function' ? L().speaks(on) : false),
    status: () => ({ ...L().status(), live: active, liveAvailable: liveAvailable(), warmed: !!warmed, warmSession: !!(liveSession && liveSession.isOpen && liveSession.isOpen()), platform }),
    liveInfo, liveAvailable,
    /** Is one window only open to the AI? What it is told besides (earlier jobs, notes about the person) has to know. */
    oneWindow: () => !!(one && one.on()),
    /** Microphone audio for the live session (PCM16 base64) — forwarded while a run is on. */
    audio: (pcm16) => (active ? L().sendAudio(pcm16) : false),
    see: (opts = {}) => (opts.surface === 'web' && web ? web.see(opts) : engine.see(opts)),
    act: (id, opts) => engine.act(id, opts),
    /** Text without the number of a card that was typed out of the wallet, wherever a page may show it once more. */
    veil: (t) => (typeof L().veil === 'function' ? L().veil(t) : t),
    /** Does this line of the screen show the name, the date or the code of that card? */
    bares: (t) => (typeof L().bares === 'function' ? L().bares(t) : false),
    engine, native, journal, grants, model, judge, watcher, monitor, web, live, gate, speeds: speed.NAMES,
  };
}

module.exports = {
  ...require('./src/chat-driver'), // createChatDriver, findDoor, listModels, baseOf: jobs by any AI service, in the OpenAI or the Anthropic format
  services: require('./src/services'), // the services known by name, whose key it is, AI servers on this computer
  freshPath: require('./src/user-path').freshPath, // an app that was not started from a terminal gets the folders where one finds programs
  ...(({ createCliLines, createCliAsker, askAgent, findAgent, versionSoon, versionsKnown, agentModels, NAMES }) => ({ createCliLines, createCliAsker, askAgent, findAgent, versionSoon, versionsKnown, agentModels, AGENTS: NAMES }))(require('./src/cli-lines')), // jobs through Codex, Grok, Copilot, Cursor, Kimi or OpenCode, with the plan the user has there
  createAsker: require('./src/ask').createAsker, // short questions beside the jobs, with Claude Code's own search in the web where it is asked for
  createClaudeDriver: require('./src/claude-driver').createClaudeDriver, claudeInApp: require('./src/claude-driver').claudeInApp, // createClaudeDriver, findClaude: jobs without a key, through the Claude Code of this computer
  appsHere: require('./src/simple').installed, // the programs of this computer by their names, read from its folders
  desktopFiles: require('./src/simple').desktopFiles, // the programs in the menu of a Linux desktop
  createAgent, files: require('./src/files'), defaultOpenApp, takeTurn: require('./src/one-at-a-time').takeTurn, createRealtime: providers.createRealtime, createProvider: providers.createProvider, providerFromEnv: providers.providerFromEnv, providers,
  createManagers, createChoice, oneWindow: require('./src/one-window'), whichScreen: require('./src/which-screen'), // the one window, or the one screen, that the person has given to the AI
  gate, planner, speed, LIVE_TOOLS, SUPPORTED_PLATFORMS: SUPPORTED, helperClient, NO_LIVE,
  createWallet: require('./src/wallet').createWallet, // cards and addresses in the secret store of this computer: typed by the hands, seen by no AI
  walletRules: require('./src/wallet-rules'), // when something of it may be typed, what is asked before paying, and what an AI is told of it
  pays: require('./src/live-loop').pays, // do these words of the user want something bought or paid for?
  createUnsent: require('./src/unsent').createUnsent, // what was written and has not gone out, from one job to the next
  sending: require('./src/sending'), // "ask before sending" or "auto"
  wipes: require('./src/wipes'), // what is taken away, for "Ask me before you delete"
  alike: require('./src/alike'), // a name that was spoken and heard almost right
  outgoing: require('./src/outgoing'), // to whom, with which subject, how it begins: what a yes is held to
  fence: require('./src/fence'), // what may be done while the user is away
  schedule: require('./src/schedule'), // when something is due: from the words of the user to a rule, and the next time of it
  plans: require('./src/plans'), // what is planned: the lines of the AI and what is looked at before it is kept
  planned: require('./src/planned'), // what a planned job may do when its time has come
  people: require('./src/people'), // who a chat, a mail or a call is with
  corrections: require('./src/corrections'), // what a correction of the user says for later jobs too: judged by a short question about their own words, looked at in code before it is kept
  drawing: require('./src/drawing'), // drawing on top of the screen: its lines, its strokes, and the words that take it away
  callWords: require('./src/call-words'), // calls in which SwoopDive speaks: what the AI of the job is told, and what the one that talks is told
  camera: require('./src/camera-words'), // looking through the camera of the computer: what the AI is told, and the words of an order that mean it
  guides: require('./src/guides'), // how one program is used quickly and by hand: told only when a job needs that program
  createFinder: require('./src/skill-finder').createFinder, // looks for a missing skill in the public directory skills.sh; only on `findskill`, only words
  skills: require('./src/skills'), // how the user wants a kind of job done, in their own words: a wish, never a permission
  ...(({ createRecorder, ear, asLines, recordHelper }) => ({ createRecorder, recordEar: ear, recordedLines: asLines, recordHelper }))(require('./src/own/record')), // "Show me once": what the user does by hand, as steps
  ownHelp: require('./src/own/help'), // an AI proposes other steps, when the user asks one
  keptWay: require('./src/own/keep'), // "Keep it, without an AI": what an AI did becomes steps
  akronFile: require('./src/akron-file'), ...require('./src/akron-lock'), ownInside: require('./src/own/inside'), createShare: require('./src/own/share').createShare, // jobs without an AI as files (.akron), and the saved password for them
  ...(({ createOwnJobs, plain }) => ({ createOwnJobs, ownPlain: plain }))(require('./src/own/jobs')), // the jobs a user makes themselves and that run without an AI
  memory: require('./src/memory'), // what stays for later jobs: facts, tricks, ways that worked
  secrets: require('./src/secrets'), createVault, createSwoopDive, createJournal, createPerceiver, createGrants, createLoop, createLiveLoop, createModel, createMonitor, createWatcher, createWebSurface, createJudge, createNativeFor,
};
