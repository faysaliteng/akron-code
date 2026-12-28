'use strict';
/**
 * SwoopDive's agent loop: see → plan → act → settle → check, until the planner says done,
 * asks the user, hits the turn budget, or the user takes over.
 *
 * Everything with a side effect is injected, so the loop is unit-tested with a fake model, a
 * fake native layer and a fake approval card:
 *   engine     grounding (see / act / last)                 perceiver  perceive (look / settle)
 *   native     type / key / scroll / clickAt / move / activity
 *   plan       async ({ messages, signal, onLine }) → text  (streams one command per line)
 *   gate       decide(...)                                   grants     allows / grant
 *   confirm    async ({ title, lines }) → bool               requestGrant async ({ app, tier }) → bool
 *   hud        { label(text), marks(marks, hitId), clear() } audit      (event) → void
 *   openApp    async (name)                                  emit       (event) → void
 *
 * Modes. `background` (default): input events are posted to the target app's process, the
 * pointer stays the user's. `drive`: events go to the HID tap like the rest of Computer Use.
 * In both, the user has priority: their own mouse or key activity pauses the run at once
 * (the input monitor pushes it; the helper's `activity` probe is the fallback); background mode
 * resumes by itself once they have been idle for `resumeAfterMs`, drive mode waits for an explicit resume.
 *
 * Phase 4 (docs/SWOOPDIVE.md §12): one run can act on native apps (AX) and on web pages in Akron's
 * Browser pane (DOM) in the same plan; speed profiles decide the batch size, the settle budget and
 * the model tier; a settled view is reused as the next turn's view and an unchanged view is not
 * resent; the two-tier judge sits behind the gate; the user can talk to the run (`steer`) and barge
 * in (`interrupt`); Escape twice stops it; every turn's look / plan / action / settle times are kept.
 */
const { parseLine, createLineReader, buildMessages, MAX_COMMANDS_PER_TURN } = require('./planner');
const { rematch } = require('./ax-snapshot');
const { profile: speedProfile, isRoutineTurn } = require('./speed');
const { createTempMail } = require('./tempmail');
const { createTyping } = require('./typing');

const ID_CMDS = new Set(['press', 'click', 'double', 'right', 'type', 'scroll']);
const INPUT_CMDS = new Set(['press', 'click', 'double', 'right', 'type', 'key', 'scroll']);
const WEB_CMDS = new Set(['press', 'click', 'double', 'type', 'key', 'scroll', 'goto']);
// What the user may say while the agent works (voice or the steer box): a stop word ends the run, a
// hold word pauses it (barge-in), anything else goes to the planner as "The user says".
const STOP_WORDS = /^\s*(stop|cancel|abort|halt|quit|enough|that's enough|stop it)\b/i;
const HOLD_WORDS = /^\s*(wait|pause|hold on|hang on|one moment|not yet|no\b|don't)/i;
// A `type` line is typed in small pieces with a stop check between them (Esc / Stop work mid-text), and a
// line longer than this is refused: at the helper's pace 5,000 characters took minutes nobody could stop.
const MAX_TYPE_CHARS = 2000;
const TYPE_CHUNK = 24;

function makeRunId(now) { return 'dd-' + new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6); }
/**
 * What a command is, for the record: the ledger, the journal, the panel's events. Typed text never goes
 * there, only its length (a CVV or a token typed into a plain field would otherwise sit in the hash-chained
 * ledger for good). `describe` (with a short preview) is only for the planner's own history and feedback.
 */
function describeSafe(c) {
  if (!c) return '';
  if (c.cmd === 'type') return `type ${c.id ? c.id + ' ' : ''}(${Array.from(String(c.text || '')).length} chars)`;
  return describe(c);
}
/** The approval card shows what would be typed, so the owner approves the real text (not stored anywhere). */
function describeCard(c) {
  if (c && c.cmd === 'type') { const t = String(c.text || ''); return `type ${c.id ? c.id + ' ' : ''}${JSON.stringify(t.length > 300 ? t.slice(0, 300) + '…' : t)}`; }
  return describe(c);
}
function sameApp(a, b) {
  if (!a || !b) return false;
  const ab = String(a.bundleId || '').toLowerCase(), bb = String(b.bundleId || '').toLowerCase();
  if (ab && bb) return ab === bb;
  const an = String(a.name || '').toLowerCase(), bn = String(b.name || '').toLowerCase();
  return !!an && an === bn;
}
/** Split typed text into chunks on grapheme boundaries (an emoji or an accent never splits). */
function chunksOf(text, n = TYPE_CHUNK) {
  let parts;
  try { parts = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(String(text)), (x) => x.segment); } catch (_) { parts = Array.from(String(text)); }
  const out = [];
  for (let i = 0; i < parts.length; i += n) out.push(parts.slice(i, i + n).join(''));
  return out;
}
/** The element with exactly this label (the snapshot's own resolver when it has one, else a generic match). */
function resolveLabel(snapshot, label, cmd) {
  if (!snapshot) return null;
  const kind = cmd === 'press' || cmd === 'click' ? '' : '';
  if (typeof snapshot.resolveLabel === 'function') return snapshot.resolveLabel(label, { kind });
  const want = String(label).trim().toLowerCase();
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const els = Array.isArray(snapshot.elements) ? snapshot.elements : [];
  let hits = els.filter((e) => e.enabled !== false && (norm(e.label) === want || (!e.label && norm(e.value) === want)));
  if (hits.length > 1) { const b = hits.filter((e) => /button|link/.test(String(e.kind || ''))); if (b.length === 1) hits = b; }
  return hits.length === 1 ? hits[0] : hits.length ? { ambiguous: hits } : null;
}
function target(c) { return c.id ? c.id : (c.label != null ? JSON.stringify(String(c.label).slice(0, 60)) : ''); }
function describe(c) {
  if (!c) return '';
  switch (c.cmd) {
    case 'type': return `type ${c.id ? c.id + ' ' : ''}${c.secret ? '(a password or code)' : JSON.stringify(c.text.length > 40 ? c.text.slice(0, 40) + '…' : c.text)}`;
    case 'click': return c.id || c.label != null ? `click ${target(c)}` : `click ${c.x} ${c.y}`;
    case 'key': return `key ${c.combo}`;
    case 'scroll': return `scroll ${c.id ? c.id + ' ' : ''}${c.direction} ${c.amount}`;
    case 'open': return `open ${JSON.stringify(c.app)}`;
    case 'goto': return `goto ${JSON.stringify(String(c.url || '').slice(0, 120))}`;
    case 'wait': return `wait ${c.ms}`;
    case 'mail': return `mail ${c.action || 'new'}${c.id ? ' ' + c.id : ''}${c.ms ? ' ' + c.ms : ''}`;
    case 'say': case 'ask': case 'done': return `${c.cmd} ${JSON.stringify(String(c.text || '').slice(0, 80))}`;
    default: return `${c.cmd}${target(c) ? ' ' + target(c) : ''}`;
  }
}

/**
 * The target app is pinned: once a view came from the app the run is about (the `app` the user
 * named, else the first view's app), every later look and settle names it. Without the pin the
 * approval card or a notification in front turned the next view into Akron's own window (hand
 * test, 19 Dec 09:35: "turn 2: 3 elements in Electron").
 */
function pinnedApp(run) { return run.pin ? (run.pin.bundleId || run.pin.name || undefined) : (run.app || undefined); }
function pinApp(run, snapshot) {
  const a = snapshot && snapshot.app;
  if (!a || !(a.name || a.bundleId)) return;
  if (!run.pin) {
    // First view: pin it only if it is the app the run named (or no app was named).
    if (run.app && a.name && a.name.toLowerCase() !== String(run.app).toLowerCase() && (a.bundleId || '').toLowerCase() !== String(run.app).toLowerCase()) return;
    run.pin = { name: a.name || '', bundleId: a.bundleId || '' };
  } else if (!run.pin.bundleId && a.name && a.name.toLowerCase() === String(run.pin.name).toLowerCase()) {
    run.pin.bundleId = a.bundleId || '';
  }
}

function createLoop(deps = {}) {
  const {
    engine, perceiver, native, plan, gate, grants, confirm, requestGrant, hud = {}, audit = () => {}, journal = null,
    openApp = null, emit = () => {}, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    pollMs = 60, resumeAfterMs = 2000, pauseGraceMs = 250, enabled = null,
    // Phase 4: the two-tier judge (wraps the gate), the input monitor (push takeover), the web surface
    // (the Browser pane), the frame watcher (started per run), the default speed profile and the spoken reply.
    judge = null, monitor = null, web = null, watcher = null, speed: defaultSpeed = 'balanced', speak = null, mail = null, humanChecks = false,
  } = deps;
  for (const k of ['engine', 'perceiver', 'native', 'plan', 'gate', 'grants', 'confirm']) if (!deps[k]) throw new Error(`createLoop needs ${k}`);
  const label = (t) => { try { hud.label && hud.label(t); } catch (_) {} };
  const marks = (m, hit) => { try { hud.marks && hud.marks(m, hit); } catch (_) {} };
  // The drawn cursor: in Background mode the real pointer never moves, so the overlay's own cursor shows where
  // the agent is acting (and a ripple on a click), as a step card would in a guided walkthrough.
  const cursor = (x, y, text, ripple) => { try { hud.cursor && hud.cursor({ x, y, label: text, ripple }); } catch (_) {} };
  const guide = (g) => { try { hud.guide && hud.guide(g); } catch (_) {} };
  const monitorReady = () => !!(monitor && monitor.status && monitor.status().ready);
  const log = (e) => { try { journal && journal.append({ at: now(), ...e }); } catch (_) {} };
  // The ledger: `auditSoft` for records of things that did not happen (a refusal, a pause), `audit` itself
  // (throws) before anything runs, so an action is never taken without its ledger entry (fail closed).
  const auditSoft = (e) => { try { audit(e); } catch (_) {} };

  let current = null; // { runId, status, stopReason, paused, resumeRequested, abort }
  const mailSvc = mail || createTempMail();

  function status() {
    // A run that is stopping is still busy: it may be unwinding from an approval card or a helper call,
    // and a second run started then would share the helper and the engine's view with it.
    return current ? { running: current.status === 'running' || current.status === 'stopping', stopping: current.status === 'stopping', runId: current.runId, status: current.status, paused: current.paused, turns: current.turns, actions: current.actions, mode: current.mode, app: current.app, speed: current.speed, surface: current.surface, steered: current.steerCount || 0, timing: current.timing ? summarizeTiming(current.timing) : null } : { running: false };
  }
  /**
   * What the user says while the run is live (voice, or the panel's steer box). A stop word ends the run, a
   * hold word pauses it at once (barge-in: the next action waits), anything else is handed to the planner on
   * its next turn as "The user says". Returns what was done.
   */
  function steer(text) {
    const t = String(text || '').trim();
    if (!current || current.status !== 'running' || !t) return { ok: false, reason: 'no run' };
    current.steerCount = (current.steerCount || 0) + 1;
    log({ kind: 'steer', chars: t.length });
    if (STOP_WORDS.test(t)) { stop('voice'); emit({ type: 'swoopdive', kind: 'steer', runId: current.runId, action: 'stop' }); return { ok: true, action: 'stop' }; }
    current.steer.push(t);
    if (HOLD_WORDS.test(t)) { current.holdRequested = 'you asked me to wait'; emit({ type: 'swoopdive', kind: 'steer', runId: current.runId, action: 'hold' }); return { ok: true, action: 'hold' }; }
    // Anything else said during a hold ("go on", or the next instruction) lets the run continue with it.
    if (current.paused && current.holdSticky) { current.resumeRequested = true; emit({ type: 'swoopdive', kind: 'steer', runId: current.runId, action: 'resume' }); return { ok: true, action: 'resume' }; }
    emit({ type: 'swoopdive', kind: 'steer', runId: current.runId, action: 'note' });
    return { ok: true, action: 'note' };
  }
  /** Barge-in from the renderer (the user started speaking) or any caller: pause before the next action. */
  function interrupt(why = 'you spoke') {
    if (!current || current.status !== 'running' || current.paused) return false;
    current.holdRequested = String(why || 'you spoke');
    return true;
  }
  function summarizeTiming(t) {
    const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
    return { looks: t.look.length, lookMs: avg(t.look), planMs: avg(t.plan), firstLineMs: avg(t.firstLine), actionMs: avg(t.action), settleMs: avg(t.settle), judgeMs: avg(t.judge), obsToCmdMs: avg(t.obsToCmd || []), queueMs: avg(t.queue || []), execMs: avg(t.action), actions: t.action.length, fastTurns: t.fastTurns, escalations: t.escalations, unchangedViews: t.unchanged, reusedViews: t.reused, warmed: !!t.warmed };
  }
  function stop(reason = 'user') {
    if (!current || current.status !== 'running') return false;
    current.stopReason = reason;
    current.status = 'stopping';
    try { current.abort.abort(); } catch (_) {}
    return true;
  }
  function resume() { if (current && current.paused) { current.resumeRequested = true; return true; } return false; }

  // Each run judges its own state: a stopped run that is still unwinding must never read a newer run's
  // `running` and carry on (round 21: its approved action ran after the user pressed Stop).
  const stopping = (run) => !run || run.status !== 'running';

  /** Ask the helper about user input since the last check (not only the last 1.2 s: a model call takes longer). */
  async function probeActivity(run, extra = {}) {
    const windowMs = Math.max(1200, Math.min(120000, now() - (run.lastCheckAt || now()) + 500));
    const a = await native.activity({ windowMs, ...extra });
    run.lastCheckAt = now();
    return a;
  }

  /** The user-priority interrupt: pause while the user is active. Returns false when the run must end. */
  async function checkUser(run) {
    if (stopping(run)) return false;
    // A hold asked for by the user's voice or the steer box: pause now, before the next action.
    if (run.holdRequested) { const why = run.holdRequested; run.holdRequested = ''; return pauseFor(run, why, /asked|spoke|said/.test(why)); }
    // The input monitor is push: anything it reported since the last check is the user's hand on the input.
    if (monitorReady()) {
      if (monitor.inputSince(run.lastCheckAt - 1)) {
        const k = monitor.status().lastKind;
        run.lastCheckAt = now();
        return pauseFor(run, k === 'key' ? 'you typed' : k === 'scroll' ? 'you scrolled' : 'you moved the mouse');
      }
      run.lastCheckAt = now();
      return !stopping(run);
    }
    let a = null;
    try { a = await probeActivity(run); } catch (_) { return !stopping(run); }
    if (!a || !a.userInput) return !stopping(run);
    const why = a.pointerMoved || (a.mouseIdleMs != null && a.mouseIdleMs < a.keyIdleMs) ? 'you moved the mouse' : 'you typed';
    return pauseFor(run, why);
  }

  /** Pause until the user resumes (Drive) or is idle again (Background). Returns false when the run must end. */
  /** `sticky`: a hold the user asked for in words waits for their word (or Resume), never for idle time. */
  async function pauseFor(run, why, sticky = false) {
    run.paused = true;
    run.holdSticky = !!sticky;
    run.interrupts++;
    label(`Paused: ${why}`);
    emit({ type: 'swoopdive', kind: 'paused', runId: run.runId, reason: why });
    auditSoft({ actor: 'swoopdive', runId: run.runId, action: 'pause', decision: 'paused', detail: { reason: why, mode: run.mode } });
    log({ kind: 'pause', reason: why });
    const t0 = now();
    while (!stopping(run)) {
      await sleep(Math.max(pollMs, 100));
      if (run.resumeRequested) break;
      if (run.mode === 'background' && !sticky) {
        if (monitorReady()) {
          const idle = now() - (monitor.lastInputAt() || 0);
          if (idle >= resumeAfterMs && now() - t0 >= pauseGraceMs) break;
          continue;
        }
        let b = null;
        try { b = await native.activity({ windowMs: 1200 }); } catch (_) { break; }
        const idle = Math.min(b && b.mouseIdleMs != null ? b.mouseIdleMs : Infinity, b && b.keyIdleMs != null ? b.keyIdleMs : Infinity, b && b.clickIdleMs != null ? b.clickIdleMs : Infinity);
        if (idle >= resumeAfterMs && now() - t0 >= pauseGraceMs) break;
      }
    }
    if (stopping(run)) return false;
    // Resume from where the pointer is now; input before this moment is history.
    try { await native.activity({ windowMs: 1200, rebaseline: true }); } catch (_) {}
    run.lastCheckAt = now();
    run.paused = false;
    run.holdSticky = false;
    run.resumeRequested = false;
    label('SwoopDive');
    emit({ type: 'swoopdive', kind: 'resumed', runId: run.runId, afterMs: now() - t0 });
    log({ kind: 'resume', afterMs: now() - t0 });
    return true;
  }

  async function ensureGrant(run, app) {
    if (!app || grants.allows(app, 'full')) return true;
    if (!requestGrant) return false;
    label(`May SwoopDive work in ${app.name || 'this app'}?`);
    const ok = !!(await requestGrant({ app, tier: 'full', runId: run.runId, signal: run.abort.signal }));
    run.lastCheckAt = now(); // the click on the card is not the user taking over
    if (stopping(run)) return false;
    if (!ok) { auditSoft({ actor: 'swoopdive', runId: run.runId, action: 'grant', decision: 'denied', detail: { app: app.name || '', bundleId: app.bundleId || '' } }); return false; }
    // A grant is recorded before it takes effect; no ledger, no grant.
    try { audit({ actor: 'swoopdive', runId: run.runId, action: 'grant', decision: 'granted', detail: { app: app.name || '', bundleId: app.bundleId || '' } }); } catch (_) { return false; }
    grants.grant(app, 'full', { remember: false });
    return true;
  }

  /** Drive mode posts to the HID tap, i.e. into the frontmost app: it must be the app that was judged and granted. */
  async function frontIsTarget(run, app) {
    if (typeof native.front !== 'function') return true;
    let f = null;
    try { f = await native.front(); } catch (_) { return false; }
    const fa = f && (f.front || f);
    return sameApp(fa, app) || (run.pin && sameApp(fa, run.pin));
  }

  const solves = () => (typeof humanChecks === 'function' ? humanChecks() : humanChecks) === true;
  /** Does it press a check that a person is there ("I am not a robot"), by its id, its place, its words or the keyboard? That is the user's part (human-check.js). */
  function pressesCheck(c, el, focused, snapshot) {
    const at = (e) => (e && e.frame && e.frame.w > 0 ? { x: e.frame.x + e.frame.w / 2, y: e.frame.y + e.frame.h / 2 } : null); const pixel = !el && Number.isFinite(c.x) && Number.isFinite(c.y);
    if (['press', 'click', 'double', 'right'].includes(c.cmd)) return gate.onCheck({ element: el || (pixel ? gate.elementAt(snapshot ? snapshot.elements : [], c.x, c.y) : null), meant: el, said: [c.label, c.target].filter((t) => typeof t === 'string'), points: [pixel ? { x: c.x, y: c.y } : at(el)], view: snapshot });
    if (c.cmd === 'type' || (c.cmd === 'key' && /^(?:shift\+)?(?:return|enter|space)$/i.test(String(c.combo || '').replace(/\s+/g, '')))) { const f = el || focused; return f ? gate.onCheck({ element: f, points: [at(f)], view: snapshot }) : c.cmd === 'key' && !!snapshot && snapshot.focusKnown === false && gate.anyCheck(snapshot); }
    return false;
  }

  /** Run one parsed command. Returns a feedback line for the planner. */
  async function execute(run, c, view) {
    const snapshot = view.snapshot;
    run.lastRan = false; // true once the action itself was attempted and did not throw
    const app = snapshot && snapshot.app;
    const onWeb = view.surface === 'web' || (app && app.kind === 'web');
    const pid = !onWeb && run.mode === 'background' && app && app.pid > 0 ? app.pid : undefined;
    // A command by label (`press "9"`, `click "Save"`): the element with exactly that label in the current view;
    // twins are reported back so the model falls back to ids. The resolved id then goes through the gate as usual.
    if (c.label != null && !c.id) {
      const found = resolveLabel(snapshot, c.label, c.cmd);
      if (!found) return `${describe(c)}: no control called ${JSON.stringify(c.label)} in the current view; use an id from the view`;
      if (found.ambiguous) return `${describe(c)}: ${found.ambiguous.length} controls are called ${JSON.stringify(c.label)} (${found.ambiguous.map((e) => e.id).join(', ')}); use the id`;
      c.id = found.id;
    }
    const el = c.id ? snapshot.resolve(c.id) : null;
    if (c.id && !el) return `${describe(c)}: unknown id ${c.id} in the current view`;
    if (onWeb && INPUT_CMDS.has(c.cmd) && !WEB_CMDS.has(c.cmd)) return `${describe(c)}: not available on a web page`;
    if (c.cmd === 'goto' && !(web && web.available())) return `${describe(c)}: the Browser pane is not available`;
    // The focused control even when it is past the element cap (the helper reports it on its own).
    const focused = snapshot ? (snapshot.elements.find((e) => e.focused) || (snapshot.focus ? { ...snapshot.focus } : null)) : null;
    const safe = describeSafe(c);

    // The three latencies: observation → command (the view's capture to the line's completion), queue wait (line
    // completion to this point), execution (below). They go on the action event and into the run summary.
    const tj = now();
    const obsToCmdMs = view && view.at && c.at ? Math.max(0, c.at - view.at) : null;
    const queueMs = c.at ? Math.max(0, tj - c.at) : null;
    if (obsToCmdMs != null) run.timing.obsToCmd.push(obsToCmdMs);
    if (queueMs != null) run.timing.queue.push(queueMs);
    // The gate rules first (and, behind them, the two-tier judge). Nothing below runs without its verdict.
    const input = { command: c, element: el, app, focused, request: run.task, screenText: view.text, elements: snapshot ? snapshot.elements : [], focusKnown: snapshot ? snapshot.focusKnown : null, humanChecks: solves(), inCheck: !solves() && pressesCheck(c, el, focused, snapshot) };
    const verdict = judge ? await judge.judge(input) : { ...gate.decide(input), tier: 'rules' };
    if (c.cmd === 'type' && !verdict.page && /^(secure-field|captcha-or-code)$/.test(verdict.rule)) c.secret = true; // typed, and written down nowhere
    run.timing.judge.push(now() - tj);
    if (verdict.tier && verdict.tier !== 'rules') { log({ kind: 'judged', cmd: safe, tier: verdict.tier, verdict: verdict.verdict, ms: verdict.ms }); emit({ type: 'swoopdive', kind: 'judged', runId: run.runId, command: safe, tier: verdict.tier, verdict: verdict.verdict, reason: verdict.reason }); }
    if (verdict.verdict === 'deny') {
      auditSoft({ actor: 'swoopdive', runId: run.runId, action: safe, decision: 'denied', detail: { rule: verdict.rule, category: verdict.category } });
      log({ kind: 'deny', cmd: safe, rule: verdict.rule });
      return `${describe(c)}: refused (${verdict.reason})`;
    }
    if (verdict.verdict === 'handover') {
      auditSoft({ actor: 'swoopdive', runId: run.runId, action: safe, decision: 'handover', detail: { rule: verdict.rule } });
      log({ kind: 'handover', cmd: safe, rule: verdict.rule });
      run.endWith = { status: 'handover', message: verdict.reason };
      return `${describe(c)}: handed over to the user (${verdict.rule})`;
    }
    // Background mode posts to the app's process; without a pid it would silently fall back to the HID tap
    // (whatever is in front). Say so instead. (A web page is driven through the DOM: no pid needed.)
    if (!onWeb && INPUT_CMDS.has(c.cmd) && run.mode === 'background' && !pid) return `${describe(c)}: not run: the app's process is unknown, so background mode cannot post to it (use Drive mode)`;
    // Per-app grant for anything that touches the app; `open` needs the grant of the app it opens, `goto` the browser's.
    const grantApp = c.cmd === 'open' ? { name: c.app, bundleId: /^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(String(c.app || '')) ? String(c.app) : '' } : c.cmd === 'goto' ? (web ? web.APP : { name: 'Akron Browser', bundleId: 'akron.browser' }) : app;
    if (INPUT_CMDS.has(c.cmd) || c.cmd === 'open' || c.cmd === 'goto') {
      if (!(await ensureGrant(run, grantApp))) {
        if (stopping(run)) return `${describe(c)}: stopped`;
        run.endWith = { status: 'denied', message: `No grant for ${grantApp && grantApp.name ? grantApp.name : 'this app'}.` };
        return `${describe(c)}: no grant for this app`;
      }
    }
    // Then the approval card, if the gate asks for one.
    if (verdict.verdict === 'confirm') {
      label('Waiting for your approval');
      marks(view.marks, c.id || null);
      emit({ type: 'swoopdive', kind: 'confirm', runId: run.runId, command: safe, reason: verdict.reason, category: verdict.category });
      const lines = [`SwoopDive wants to: ${describeCard(c)}`, verdict.reason, app && app.name ? `App: ${app.name}` : '', `Task: ${String(run.task).slice(0, 120)}`].filter(Boolean);
      // Stop closes the card (the signal) and a late answer from a stopped run is ignored.
      const ok = !!(await confirm({ title: 'SwoopDive asks', lines, category: verdict.category, runId: run.runId, signal: run.abort.signal }));
      run.lastCheckAt = now();
      log({ kind: 'confirm', cmd: safe, rule: verdict.rule, ok });
      if (stopping(run)) return `${describe(c)}: stopped`;
      if (!ok) { auditSoft({ actor: 'swoopdive', runId: run.runId, action: safe, decision: 'declined', detail: { rule: verdict.rule, category: verdict.category, app: app && app.name } }); return `${describe(c)}: the user declined`; }
      label('SwoopDive');
    }

    if (!(await checkUser(run))) return `${describe(c)}: stopped`;

    // Drive mode: the HID tap types into whatever is in front. Only into the app that was judged and granted.
    if (!onWeb && INPUT_CMDS.has(c.cmd) && !pid) {
      if (!(await frontIsTarget(run, app))) {
        if (!(await pauseFor(run, `${(app && app.name) || 'the app'} is not in front`))) return `${describe(c)}: stopped`;
        if (typeof native.activate === 'function') { try { await native.activate((app && (app.bundleId || app.name)) || ''); } catch (_) {} }
        if (!(await frontIsTarget(run, app))) return `${describe(c)}: not run: ${(app && app.name) || 'the app'} is not the frontmost app`;
      }
    }

    // Every action is in the ledger before it runs, with the verdict that let it through.
    try {
      audit({ actor: 'swoopdive', runId: run.runId, action: safe, decision: 'allowed', detail: { rule: verdict.rule, category: verdict.category, app: app && app.name, mode: run.mode, approved: verdict.verdict === 'confirm' } });
    } catch (e) {
      log({ kind: 'audit_failed', cmd: safe });
      run.endWith = { status: 'failed', message: 'The audit ledger could not be written, so SwoopDive stopped before acting.' };
      return `${describe(c)}: not run (the audit ledger could not be written)`;
    }

    marks(view.marks, c.id || null);
    label(safe.slice(0, 48));
    if (el && el.center && !onWeb) {
      cursor(el.center.x, el.center.y, safe.slice(0, 40), c.cmd !== 'type' && c.cmd !== 'scroll');
      // The guide: a circle round the target, an arrow from the last target, and the step card.
      const fr = el.frame || el.rect || el;
      const half = Math.max(Number(fr && fr.w) || 0, Number(fr && fr.h) || 0) / 2;
      const from = run.lastPoint;
      guide({
        circles: [{ x: el.center.x, y: el.center.y, r: Math.max(14, Math.min(60, half + 6)), label: c.id || '' }],
        arrows: from && (Math.abs(from.x - el.center.x) > 8 || Math.abs(from.y - el.center.y) > 8) ? [{ x1: from.x, y1: from.y, x2: el.center.x, y2: el.center.y }] : [],
        card: { step: run.guideStep ? run.guideStep.step : 0, of: run.guideStep ? run.guideStep.of : 0, title: safe.slice(0, 80), text: `${el.kind || 'element'} "${String(el.label || '').slice(0, 60)}"` },
      });
      run.lastPoint = { x: el.center.x, y: el.center.y };
    }
    const t0 = now();
    run.lastRan = true;
    try {
      // The web surface: the page's DOM does the work (click / type / press / scroll / goto), never the mouse.
      if (onWeb || c.cmd === 'goto') {
        if (!web || !web.available()) { run.lastRan = false; return `${describe(c)}: the Browser pane is not available`; }
        if (c.cmd === 'type' && String(c.text || '').length > MAX_TYPE_CHARS) { run.lastRan = false; return `${describe(c)}: refused: longer than ${MAX_TYPE_CHARS} characters; type it in parts`; }
        const r = await web.act(c, el);
        if (c.cmd === 'goto') { run.surface = 'web'; run.app = 'Akron Browser'; run.pin = { name: 'Akron Browser', bundleId: 'akron.browser' }; await sleep(300); }
        return `${describe(c)}: ok via ${r.via || 'dom'}${el ? ` on ${el.kind} "${el.label}"` : ''}`;
      }
      switch (c.cmd) {
        case 'press': case 'double': case 'right': case 'click': {
          if (c.id) {
            // `right` opens the element's context menu (AXShowMenu, else a right-click), never a left press.
            const r = await engine.act(c.id, { action: c.cmd === 'right' ? 'showMenu' : 'press', double: c.cmd === 'double', button: c.cmd === 'right' ? 'right' : 'left', allowPixel: true, pid });
            return `${describe(c)}: ok via ${r.via || 'ax'} on ${el.kind} "${el.label}"`;
          }
          await native.clickAt({ x: c.x, y: c.y, button: c.cmd === 'right' ? 'right' : 'left', clicks: c.cmd === 'double' ? 2 : 1, pid });
          return `${describe(c)}: ok`;
        }
        case 'type': {
          const text = String(c.text || '');
          if (text.length > MAX_TYPE_CHARS) { run.lastRan = false; return `${describe(c)}: refused: longer than ${MAX_TYPE_CHARS} characters; type it in parts`; }
          if (el) { try { await engine.act(c.id, { action: 'focus', allowPixel: true, pid }); } catch (_) { await engine.act(c.id, { action: 'press', allowPixel: true, pid }); } await sleep(60); }
          let typed = 0; const put = createTyping({ native, sleep, halt: () => (stopping(run) ? 'stopped' : '') });
          for (const part of [...chunksOf(text), '']) {
            if (part && stopping(run)) return `${describe(c)}: stopped after ${typed} of ${text.length} chars`;
            const sent = await put({ text: part, pid }); typed += sent.typed;
            if (sent.why) return `${describe(c)}: ${sent.why} after ${typed} of ${text.length} chars`;
          }
          return `${describe(c)}: typed ${text.length} chars${el ? ` into ${el.kind} "${el.label}"` : ''}`;
        }
        case 'key': await native.key({ combo: c.combo, pid }); return `${describe(c)}: ok`;
        case 'scroll': {
          if (el && native.move && run.mode !== 'background') await native.move({ x: el.center.x, y: el.center.y });
          const n = c.amount;
          const dy = c.direction === 'up' ? n : c.direction === 'down' ? -n : 0;
          const dx = c.direction === 'left' ? -n : c.direction === 'right' ? n : 0;
          await native.scroll({ dx, dy, pid });
          return `${describe(c)}: ok`;
        }
        case 'open': {
          if (!openApp) return `${describe(c)}: opening apps is not available`;
          await openApp(c.app);
          run.app = c.app;
          run.surface = 'native';
          run.pin = { name: grantApp.bundleId ? '' : c.app, bundleId: grantApp.bundleId }; // the planner chose a new target: look there from now on
          await sleep(400);
          return `${describe(c)}: ok`;
        }
        case 'wait': await sleep(c.ms); return `${describe(c)}: ok`;
        case 'mail': {
          const m = c.action || 'new';
          try {
            let res;
            if (m === 'new') res = await mailSvc.create();
            else if (m === 'inbox') res = { address: mailSvc.address(), messages: await mailSvc.inbox() };
            else if (m === 'read') res = await mailSvc.read(c.id || '');
            else if (m === 'wait') res = await mailSvc.wait({ timeoutMs: c.ms || 30000 });
            else return `${describe(c)}: unknown mail action`;
            return `${describe(c)}: ${JSON.stringify(res)}`;
          } catch (e) { return `${describe(c)}: failed (${String((e && e.message) || e).slice(0, 160)})`; }
        }
        default: return `${describe(c)}: ignored`;
      }
    } catch (e) {
      run.lastRan = false;
      const code = (e && e.code) || 'error';
      log({ kind: 'action_error', cmd: safe, code, error: String(e && e.message || e).slice(0, 200) });
      return `${describe(c)}: failed (${code}: ${String(e && e.message || e).slice(0, 160)})`;
    } finally {
      run.actions++;
      run.timing.action.push(now() - t0);
      log({ kind: 'action', cmd: safe, ms: now() - t0, obsToCmdMs, queueMs, surface: onWeb ? 'web' : 'native' });
      emit({ type: 'swoopdive', kind: 'action', runId: run.runId, command: safe, ms: now() - t0, obsToCmdMs, queueMs, surface: onWeb ? 'web' : 'native' });
    }
  }

  /**
   * @param {object} o `{ task, app='', mode='background', maxTurns=20, withImage=false, seeOpts={}, speed='balanced', surface='native' }`
   *   `speed`: deliberate | balanced | fast (swoopdive/src/speed.js); `surface: 'web'` starts on the Browser pane;
   *   `warmView`: a view taken while the user was still typing (pre-warm), used for the first turn when fresh.
   */
  async function run({ task, app = '', mode = 'background', maxTurns = 20, withImage = null, seeOpts = {}, speed = defaultSpeed, surface = 'native', plan: planOverride = null, warmView = null } = {}) {
    const planFn = typeof planOverride === 'function' ? planOverride : plan;
    if (!task || !String(task).trim()) throw Object.assign(new Error('SwoopDive needs a task'), { code: 'no_task' });
    if (current && (current.status === 'running' || current.status === 'stopping')) throw Object.assign(new Error('SwoopDive is already running'), { code: 'busy' });
    const prof = speedProfile(speed);
    // Pixels: the profile decides unless the caller said; "auto" sends them only when the tree is thin.
    const wantImage = withImage === true || withImage === false ? withImage : (prof.withImage === true);
    const autoImage = withImage == null && prof.withImage === 'auto';
    const r = { runId: makeRunId(now), task: String(task).trim(), app, pin: null, mode: mode === 'drive' ? 'drive' : 'background', status: 'running', stopReason: '', paused: false, resumeRequested: false, abort: new AbortController(), turns: 0, actions: 0, interrupts: 0, endWith: null, startedAt: now(), lastCheckAt: now(),
      speed: prof.name, profile: prof, surface: surface === 'web' && web && web.available() ? 'web' : 'native', steer: [], steerCount: 0, holdRequested: '', live: !!planOverride,
      timing: { look: [], plan: [], firstLine: [], action: [], settle: [], judge: [], obsToCmd: [], queue: [], fastTurns: 0, escalations: 0, unchanged: 0, reused: 0 } };
    current = r;
    // No ledger, no run.
    try { audit({ actor: 'swoopdive', runId: r.runId, action: 'run', decision: 'started', detail: { task: r.task.slice(0, 200), app, mode: r.mode } }); } catch (e) {
      r.status = 'failed';
      const summary = { status: 'failed', message: 'The audit ledger could not be written, so SwoopDive did not start.', runId: r.runId, turns: 0, actions: 0, interrupts: 0, ms: 0 };
      emit({ type: 'swoopdive', kind: 'ended', ...summary });
      return summary;
    }
    log({ kind: 'run_start', runId: r.runId, task: r.task.slice(0, 200), app, mode: r.mode, speed: r.speed, surface: r.surface });
    emit({ type: 'swoopdive', kind: 'started', runId: r.runId, task: r.task, app, mode: r.mode, speed: r.speed, surface: r.surface });
    perceiver.reset && perceiver.reset();
    // The pointer baseline starts now: where an earlier run or Computer Use left it is not the user moving it.
    try { await native.activity({ windowMs: 1200, rebaseline: true }); } catch (_) {}
    r.lastCheckAt = now();
    // The input monitor: Escape twice stops the run outright; any other input pauses it at the next check
    // (and a `type` in flight between two chunks, through `stopping`/`holdRequested`).
    let unsub = null;
    if (monitor) {
      try { monitor.start(); } catch (_) {}
      unsub = monitor.on((e) => {
        if (r.status !== 'running') return;
        if (e.type === 'stop') { r.stopReason = 'esc2'; stop('esc2'); return; }
        if (e.type === 'input' && !r.paused && e.at >= r.lastCheckAt) r.holdRequested = e.kind === 'key' ? 'you typed' : e.kind === 'scroll' ? 'you scrolled' : 'you moved the mouse';
      });
    }
    // The frame watcher runs for the whole run (change clock for settle, frames when pixels are wanted).
    if (watcher && (wantImage || autoImage || prof.settleQuietMs)) { try { await watcher.start({ fps: 4, scale: 0.25 }); } catch (_) {} }
    const history = [];
    let feedback = [];
    let result = null;
    let carried = null; // a settled view fresh enough to be the next turn's view (no second tree read)
    let lastViewText = '';
    let fullViewEntry = null; let fullViewSummary = '';
    let lastViewApp = '';
    try {
      if (app && openApp) {
        label(`Opening ${app}`);
        if (gate.isSafeAppTarget && !gate.isSafeAppTarget(app)) feedback.push(`open ${JSON.stringify(app)}: refused (apps are opened by name only)`);
        else { try { await openApp(app); await sleep(500); } catch (e) { feedback.push(`open ${JSON.stringify(app)}: failed (${String(e && e.message || e).slice(0, 120)})`); } }
      }
      const maxCommands = Math.max(1, Math.min(20, Number(prof.maxCommands) || MAX_COMMANDS_PER_TURN));
      while (r.status === 'running') {
        // SwoopDive switched off in Settings while running: stop here.
        if (typeof enabled === 'function' && !enabled()) { r.stopReason = r.stopReason || 'switched off'; r.status = 'stopping'; break; }
        if (r.turns >= maxTurns) { result = { status: 'max_turns', message: `Stopped after ${maxTurns} turns without finishing.` }; break; }
        r.turns++;
        label('Looking');
        const see = { ...seeOpts, app: seeOpts.app || pinnedApp(r) };
        let view;
        // A view taken while the user was still typing (pre-warm) serves the first turn when it is fresh.
        const warmFresh = r.turns === 1 && warmView && warmView.snapshot && now() - (warmView.at || 0) <= Math.max(prof.reuseViewMs || 0, 3000) && !wantImage && (!app || sameApp(warmView.snapshot.app, { name: app, bundleId: app }));
        // A settled view from the last action is fresh enough: no second tree read (Balanced / Fast).
        if (warmFresh) { view = warmView; r.timing.reused++; r.timing.warmed = true; r.timing.look.push(0); }
        else if (carried && prof.reuseViewMs > 0 && now() - carried.at <= prof.reuseViewMs && !carried.image && !(wantImage || (autoImage && carried.snapshot.elements.length < 3))) { view = carried; r.timing.reused++; r.timing.look.push(0); }
        else {
          const tl = now();
          view = await perceiver.look({ withImage: wantImage || (autoImage && !!(carried && carried.snapshot.elements.length < 3)), see, surface: r.surface });
          r.timing.look.push(now() - tl);
        }
        carried = null;
        pinApp(r, view.snapshot);
        marks(view.marks, null);
        emit({ type: 'swoopdive', kind: 'turn', runId: r.runId, turn: r.turns, app: view.snapshot.app, elements: view.snapshot.elements.length, imageHeld: view.imageHeld, surface: view.surface || r.surface });
        if (!(await checkUser(r))) break;
        label('Thinking');
        // The cached view: identical text in the same app means the ids still hold, so the lines are not resent.
        const appKey = String((view.snapshot.app && (view.snapshot.app.bundleId || view.snapshot.app.name)) || '');
        // Only while the last full view is still in the history: the model must be able to look its ids up.
        const unchanged = !!lastViewText && view.text === lastViewText && appKey === lastViewApp && !view.image && !!fullViewEntry && history.includes(fullViewEntry);
        if (unchanged) r.timing.unchanged++;
        lastViewText = view.text; lastViewApp = appKey;
        const steer = r.steer.splice(0);
        const messages = buildMessages({ humanChecks: solves(), task: r.task, view: view.text, feedback, history, image: view.image ? view.image.dataUrl : null, app: view.surface === 'web' ? `${view.snapshot.app.title || ''} ${view.snapshot.app.url || ''}`.trim() : (view.snapshot.app && view.snapshot.app.name) || app, mode: r.mode, maxCommands, chain: !!prof.chain, unchanged, surface: view.surface || r.surface, steer });
        // The model tier: Fast asks the small model first for every step, Balanced for routine continuation
        // steps; a tier that yields nothing usable is escalated to the main model in the same turn.
        const routine = prof.fastTier === 'always' || (prof.fastTier === 'routine' && isRoutineTurn({ turn: r.turns, feedback, sameApp: appKey === (r.lastAppKey || appKey), interrupted: r.interrupts > (r.lastInterrupts || 0) }));
        r.lastAppKey = appKey; r.lastInterrupts = r.interrupts;
        const lastFeedback = feedback;
        feedback = [];

        /**
         * One planning turn, executed as it streams: a command runs the moment its line is complete, while the
         * model is still writing the next (the line reader yields complete lines; the queue hands them to the
         * executor). Returns what ran, what was dropped and why the turn ended.
         */
        const turnWith = async (tier) => {
          const reader = createLineReader();
          const q = [];
          const all = [];           // every parsed command, in order (the history and the journal)
          const dropped = [];       // commands not run because the turn was fenced
          let lineCount = 0;
          let text = '';
          let full = '';
          let fl = null;
          let failed = null;
          let planDone = false;
          let waiter = null;
          const tp = now();
          const turnAbort = new AbortController();
          const onStop = () => turnAbort.abort();
          r.abort.signal.addEventListener('abort', onStop, { once: true });
          const wake = () => { if (waiter) { const w = waiter; waiter = null; w(); } };
          const take = (l) => {
            if (lineCount >= maxCommands) return;
            const c = parseLine(l);
            if (!c) return;
            c.at = now(); // when the command was complete: observation-to-command is measured from the view's capture
            if (fl == null) fl = c.at - tp;
            lineCount++; q.push(c); all.push(c);
            if (lineCount >= maxCommands) turnAbort.abort();
            wake();
          };
          const planP = (async () => {
            try {
              text = await planFn({ messages, signal: turnAbort.signal, tier, maxTokens: prof.maxTokens, onDelta: (d) => { full += String(d || ''); for (const l of reader.push(d)) take(l); } });
              for (const l of reader.flush()) take(l);
              // A provider that returns the whole answer at once (no deltas) still gets parsed.
              if (!all.length && !full && text) for (const l of String(text).split('\n')) take(l);
            } catch (e) {
              if (r.status === 'running' && !turnAbort.signal.aborted) failed = e;
            } finally {
              r.abort.signal.removeEventListener('abort', onStop);
              r.timing.plan.push(now() - tp);
              if (fl != null) r.timing.firstLine.push(fl);
              planDone = true; wake();
            }
          })();
          const next = async () => { while (!q.length && !planDone) await new Promise((res) => { waiter = res; }); return q.shift() || null; };

          let executed = 0;     // commands that reached execute()
          let acted = false;    // an input command ran this turn (a say / ask / done after it would state an unseen result)
          let fence = '';       // once set, the rest of the turn is dropped with this reason
          let curView = view;
          while (r.status === 'running') {
            const c = await next();
            if (!c) break;
            if (!fence && r.steer.length) { fence = 'the user has said something meanwhile, so the rest was not done; their words count now'; turnAbort.abort(); } // planned before their words
            if (fence) { dropped.push(c); continue; }
            if (c.cmd === 'done' || c.cmd === 'ask' || c.cmd === 'say') {
              if (acted) {
                // Rule: the result must come from the next view. A done / ask / say chained behind screen-changing
                // actions is not accepted; the model finishes in a turn of its own once it sees the outcome.
                feedback.push(`${describe(c)}: not accepted in the same turn as actions — look at the fresh view first, then finish or reply`);
                log({ kind: 'deferred', cmd: describeSafe(c) });
                fence = 'result before view'; turnAbort.abort(); continue;
              }
              if (c.cmd === 'done') { result = { status: 'done', message: c.text || 'Done.' }; fence = 'done'; turnAbort.abort(); continue; }
              if (c.cmd === 'ask') { result = { status: 'asked', message: c.text || 'SwoopDive has a question.' }; fence = 'ask'; turnAbort.abort(); continue; }
              emit({ type: 'swoopdive', kind: 'say', runId: r.runId, text: c.text }); label(String(c.text || '').slice(0, 48)); if (speak) { try { speak(String(c.text || '')); } catch (_) {} } feedback.push('say: shown');
              continue;
            }
            if (c.cmd === 'see') { feedback.push('see: here is a fresh view'); carried = null; fence = 'see'; turnAbort.abort(); continue; }
            // Ids are per view: remember which control each one named, so a later settle can tell whether the
            // id still means that control (ids are renumbered in reading order on every look).
            if (c.id) c.planEl = curView.snapshot.resolve(c.id) || null;
            executed++;
            r.guideStep = { step: executed, of: Math.max(executed, lineCount) };
            const fb = await execute(r, c, curView);
            feedback.push(fb);
            if (INPUT_CMDS.has(c.cmd) || c.cmd === 'open' || c.cmd === 'goto') acted = true;
            if (r.endWith) { result = r.endWith; fence = 'ended'; turnAbort.abort(); continue; }
            if (r.status !== 'running') break;
            // A command that did not run (refused, declined, unknown id, not available) ends the chain: the
            // commands behind it — a `done` above all — were planned on the assumption that it had.
            if (!r.lastRan) { fence = 'not run'; turnAbort.abort(); continue; }
            if (['press', 'click', 'double', 'right', 'type', 'key', 'scroll', 'open', 'goto'].includes(c.cmd)) {
              label('Settling');
              const ts = now();
              const settled = await perceiver.settle({ see: { app: pinnedApp(r) }, surface: r.surface, budgetMs: prof.settleBudgetMs, intervalMs: prof.settleIntervalMs, minWaitMs: prof.settleMinWaitMs, quietMs: prof.settleQuietMs });
              r.timing.settle.push(now() - ts);
              pinApp(r, settled.snapshot);
              curView = settled;
              carried = settled;
              // Every queued id is re-resolved by the control it named (fingerprint), not by its number: after a
              // sheet opened above, `e7` is another control. Matched again → renumbered; gone → the turn is fenced.
              const stale = [];
              for (const qc of q) {
                if (!(ID_CMDS.has(qc.cmd) && qc.id)) continue;
                const planEl = view.snapshot.resolve(qc.id);
                const now2 = settled.snapshot.resolve(qc.id);
                if (planEl && now2 && now2.fp === planEl.fp) continue;
                const m = planEl ? rematch(planEl, settled.snapshot) : null;
                if (m) qc.id = m.id; else stale.push(qc);
              }
              if (stale.length) { feedback.push(`the view changed after ${describe(c)}; ${stale.map(describe).join(', ')} not run — re-plan from the fresh view`); fence = 'view changed'; turnAbort.abort(); continue; }
            }
            // A hold from the user's voice between two commands of one turn: pause now, not at the next look.
            if (r.holdRequested && !(await checkUser(r))) break;
          }
          await planP;
          if (fence && dropped.length) feedback.push(`the rest of this turn was not run (${dropped.map(describe).join(', ')}) — re-plan from the result`);
          return { all, executed, dropped, failed, text, full, fence, tier };
        };

        let tr = await turnWith(routine ? 'fast' : 'main');
        // The fast tier is a shortcut, never a point of failure: an empty answer, an error or a timeout from the small
        // model escalates to the main model in the same turn (nothing ran, so the view is still the one it saw).
        if (routine) {
          r.timing.fastTurns++;
          if (r.status === 'running' && !tr.executed && !result && (tr.failed || !tr.all.length)) {
            r.timing.escalations++;
            log({ kind: 'escalate', turn: r.turns, why: tr.failed ? 'fast tier failed' : 'empty' });
            tr = await turnWith('main');
          }
        }
        if (r.status !== 'running' && !result) break;
        if (tr.failed && !tr.executed) { result = { status: 'failed', message: `The model call failed: ${String(tr.failed && tr.failed.message || tr.failed).slice(0, 200)}` }; break; }
        const queue = tr.all;
        // The history keeps the last full view's lines (so an "unchanged" turn can still look ids up) and a
        // one-line summary of every earlier view.
        const viewSummary = `View ${r.turns} (${view.snapshot.elements.length} elements${view.snapshot.app && view.snapshot.app.name ? ' in ' + view.snapshot.app.name : ''})${lastFeedback.length ? ' · results: ' + lastFeedback.map((f) => String(f).slice(0, 80)).join('; ') : ''}`;
        if (!unchanged) {
          if (fullViewEntry) fullViewEntry.content = fullViewSummary;
          fullViewEntry = { role: 'user', content: `${viewSummary}\n<screen untrusted>\n${view.text}\n</screen>` };
          fullViewSummary = viewSummary;
          history.push(fullViewEntry);
        } else history.push({ role: 'user', content: viewSummary });
        history.push({ role: 'assistant', content: queue.map(describe).join('\n') || (tr.text || tr.full).slice(0, 400) || '(no commands)' });
        while (history.length > 12) history.splice(0, 2);
        log({ kind: 'plan', turn: r.turns, commands: queue.map(describeSafe), ran: tr.executed, dropped: tr.dropped.length, fence: tr.fence || '', tier: tr.tier, ms: r.timing.plan[r.timing.plan.length - 1] || 0, escalated: routine && r.timing.escalations > (r.lastEscalations || 0) });
        r.lastEscalations = r.timing.escalations;
        if (!queue.length) { feedback.push('Your reply had no valid command. Use one command per line from the list.'); r.emptyTurns = (r.emptyTurns || 0) + 1; if (r.emptyTurns >= 3) { result = { status: 'failed', message: 'The model produced no usable command in three turns.' }; break; } continue; }
        r.emptyTurns = 0;
        if (result) break;
      }
    } catch (e) {
      result = { status: 'failed', message: String(e && e.message || e).slice(0, 300) };
    }
    if (unsub) { try { unsub(); } catch (_) {} }
    if (watcher) { try { await watcher.stop(); } catch (_) {} }
    if (!result) result = r.status === 'stopping' || r.stopReason ? { status: 'stopped', message: `Stopped (${r.stopReason || 'user'}).` } : { status: 'stopped', message: 'Stopped.' };
    r.status = result.status;
    const summary = { ...result, runId: r.runId, turns: r.turns, actions: r.actions, interrupts: r.interrupts, ms: now() - r.startedAt, speed: r.speed, surface: r.surface, timing: summarizeTiming(r.timing) };
    auditSoft({ actor: 'swoopdive', runId: r.runId, action: 'run', decision: result.status, detail: { message: String(result.message || '').slice(0, 200), turns: r.turns, actions: r.actions, interrupts: r.interrupts } });
    log({ kind: 'run_end', ...summary });
    emit({ type: 'swoopdive', kind: 'ended', ...summary });
    try { hud.clear && hud.clear(); } catch (_) {}
    return summary;
  }

  return { run, stop, resume, steer, interrupt, status, _describe: describe };
}

module.exports = { createLoop, describe, describeSafe, describeCard, chunksOf, MAX_TYPE_CHARS };
