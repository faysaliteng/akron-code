'use strict';
/**
 * Deepdive's agent loop: see → plan → act → settle → check, until the planner says done,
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
 * (the helper's `activity` tells our posts from theirs); background mode resumes by itself
 * once they have been idle for `resumeAfterMs`, drive mode waits for an explicit resume.
 */
const { parseLine, createLineReader, buildMessages, MAX_COMMANDS_PER_TURN } = require('./planner');
const { rematch } = require('./ax-snapshot');

const ID_CMDS = new Set(['press', 'click', 'double', 'right', 'type', 'scroll']);
const INPUT_CMDS = new Set(['press', 'click', 'double', 'right', 'type', 'key', 'scroll']);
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
function describe(c) {
  if (!c) return '';
  switch (c.cmd) {
    case 'type': return `type ${c.id ? c.id + ' ' : ''}${JSON.stringify(c.text.length > 40 ? c.text.slice(0, 40) + '…' : c.text)}`;
    case 'click': return c.id ? `click ${c.id}` : `click ${c.x} ${c.y}`;
    case 'key': return `key ${c.combo}`;
    case 'scroll': return `scroll ${c.id ? c.id + ' ' : ''}${c.direction} ${c.amount}`;
    case 'open': return `open ${JSON.stringify(c.app)}`;
    case 'wait': return `wait ${c.ms}`;
    case 'say': case 'ask': case 'done': return `${c.cmd} ${JSON.stringify(String(c.text || '').slice(0, 80))}`;
    default: return `${c.cmd}${c.id ? ' ' + c.id : ''}`;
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
  } = deps;
  for (const k of ['engine', 'perceiver', 'native', 'plan', 'gate', 'grants', 'confirm']) if (!deps[k]) throw new Error(`createLoop needs ${k}`);
  const label = (t) => { try { hud.label && hud.label(t); } catch (_) {} };
  const marks = (m, hit) => { try { hud.marks && hud.marks(m, hit); } catch (_) {} };
  const log = (e) => { try { journal && journal.append({ at: now(), ...e }); } catch (_) {} };
  // The ledger: `auditSoft` for records of things that did not happen (a refusal, a pause), `audit` itself
  // (throws) before anything runs, so an action is never taken without its ledger entry (fail closed).
  const auditSoft = (e) => { try { audit(e); } catch (_) {} };

  let current = null; // { runId, status, stopReason, paused, resumeRequested, abort }

  function status() {
    // A run that is stopping is still busy: it may be unwinding from an approval card or a helper call,
    // and a second run started then would share the helper and the engine's view with it.
    return current ? { running: current.status === 'running' || current.status === 'stopping', stopping: current.status === 'stopping', runId: current.runId, status: current.status, paused: current.paused, turns: current.turns, actions: current.actions, mode: current.mode, app: current.app } : { running: false };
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
    let a = null;
    try { a = await probeActivity(run); } catch (_) { return !stopping(run); }
    if (!a || !a.userInput) return !stopping(run);
    const why = a.pointerMoved || (a.mouseIdleMs != null && a.mouseIdleMs < a.keyIdleMs) ? 'you moved the mouse' : 'you typed';
    return pauseFor(run, why);
  }

  /** Pause until the user resumes (Drive) or is idle again (Background). Returns false when the run must end. */
  async function pauseFor(run, why) {
    run.paused = true;
    run.interrupts++;
    label(`Paused: ${why}`);
    emit({ type: 'deepdive', kind: 'paused', runId: run.runId, reason: why });
    auditSoft({ actor: 'deepdive', runId: run.runId, action: 'pause', decision: 'paused', detail: { reason: why, mode: run.mode } });
    log({ kind: 'pause', reason: why });
    const t0 = now();
    while (!stopping(run)) {
      await sleep(Math.max(pollMs, 100));
      if (run.resumeRequested) break;
      if (run.mode === 'background') {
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
    run.resumeRequested = false;
    label('Deepdive');
    emit({ type: 'deepdive', kind: 'resumed', runId: run.runId, afterMs: now() - t0 });
    log({ kind: 'resume', afterMs: now() - t0 });
    return true;
  }

  async function ensureGrant(run, app) {
    if (!app || grants.allows(app, 'full')) return true;
    if (!requestGrant) return false;
    label(`May Deepdive work in ${app.name || 'this app'}?`);
    const ok = !!(await requestGrant({ app, tier: 'full', runId: run.runId, signal: run.abort.signal }));
    run.lastCheckAt = now(); // the click on the card is not the user taking over
    if (stopping(run)) return false;
    if (!ok) { auditSoft({ actor: 'deepdive', runId: run.runId, action: 'grant', decision: 'denied', detail: { app: app.name || '', bundleId: app.bundleId || '' } }); return false; }
    // A grant is recorded before it takes effect; no ledger, no grant.
    try { audit({ actor: 'deepdive', runId: run.runId, action: 'grant', decision: 'granted', detail: { app: app.name || '', bundleId: app.bundleId || '' } }); } catch (_) { return false; }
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

  /** Run one parsed command. Returns a feedback line for the planner. */
  async function execute(run, c, view) {
    const snapshot = view.snapshot;
    const app = snapshot && snapshot.app;
    const pid = run.mode === 'background' && app && app.pid > 0 ? app.pid : undefined;
    const el = c.id ? snapshot.resolve(c.id) : null;
    if (c.id && !el) return `${describe(c)}: unknown id ${c.id} in the current view`;
    // The focused control even when it is past the element cap (the helper reports it on its own).
    const focused = snapshot ? (snapshot.elements.find((e) => e.focused) || (snapshot.focus ? { ...snapshot.focus } : null)) : null;
    const safe = describeSafe(c);

    // The gate rules first. Nothing below runs without its verdict.
    const verdict = gate.decide({ command: c, element: el, app, focused, request: run.task, screenText: view.text, elements: snapshot ? snapshot.elements : [], focusKnown: snapshot ? snapshot.focusKnown : null });
    if (verdict.verdict === 'deny') {
      auditSoft({ actor: 'deepdive', runId: run.runId, action: safe, decision: 'denied', detail: { rule: verdict.rule, category: verdict.category } });
      log({ kind: 'deny', cmd: safe, rule: verdict.rule });
      return `${describe(c)}: refused (${verdict.reason})`;
    }
    if (verdict.verdict === 'handover') {
      auditSoft({ actor: 'deepdive', runId: run.runId, action: safe, decision: 'handover', detail: { rule: verdict.rule } });
      log({ kind: 'handover', cmd: safe, rule: verdict.rule });
      run.endWith = { status: 'handover', message: verdict.reason };
      return `${describe(c)}: handed over to the user (${verdict.rule})`;
    }
    // Background mode posts to the app's process; without a pid it would silently fall back to the HID tap
    // (whatever is in front). Say so instead.
    if (INPUT_CMDS.has(c.cmd) && run.mode === 'background' && !pid) return `${describe(c)}: not run: the app's process is unknown, so background mode cannot post to it (use Drive mode)`;
    // Per-app grant for anything that touches the app; `open` needs the grant of the app it opens.
    const grantApp = c.cmd === 'open' ? { name: c.app, bundleId: /^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(String(c.app || '')) ? String(c.app) : '' } : app;
    if (INPUT_CMDS.has(c.cmd) || c.cmd === 'open') {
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
      emit({ type: 'deepdive', kind: 'confirm', runId: run.runId, command: safe, reason: verdict.reason, category: verdict.category });
      const lines = [`Deepdive wants to: ${describeCard(c)}`, verdict.reason, app && app.name ? `App: ${app.name}` : '', `Task: ${String(run.task).slice(0, 120)}`].filter(Boolean);
      // Stop closes the card (the signal) and a late answer from a stopped run is ignored.
      const ok = !!(await confirm({ title: 'Deepdive asks', lines, category: verdict.category, runId: run.runId, signal: run.abort.signal }));
      run.lastCheckAt = now();
      log({ kind: 'confirm', cmd: safe, rule: verdict.rule, ok });
      if (stopping(run)) return `${describe(c)}: stopped`;
      if (!ok) { auditSoft({ actor: 'deepdive', runId: run.runId, action: safe, decision: 'declined', detail: { rule: verdict.rule, category: verdict.category, app: app && app.name } }); return `${describe(c)}: the user declined`; }
      label('Deepdive');
    }

    if (!(await checkUser(run))) return `${describe(c)}: stopped`;

    // Drive mode: the HID tap types into whatever is in front. Only into the app that was judged and granted.
    if (INPUT_CMDS.has(c.cmd) && !pid) {
      if (!(await frontIsTarget(run, app))) {
        if (!(await pauseFor(run, `${(app && app.name) || 'the app'} is not in front`))) return `${describe(c)}: stopped`;
        if (typeof native.activate === 'function') { try { await native.activate((app && (app.bundleId || app.name)) || ''); } catch (_) {} }
        if (!(await frontIsTarget(run, app))) return `${describe(c)}: not run: ${(app && app.name) || 'the app'} is not the frontmost app`;
      }
    }

    // Every action is in the ledger before it runs, with the verdict that let it through.
    try {
      audit({ actor: 'deepdive', runId: run.runId, action: safe, decision: 'allowed', detail: { rule: verdict.rule, category: verdict.category, app: app && app.name, mode: run.mode, approved: verdict.verdict === 'confirm' } });
    } catch (e) {
      log({ kind: 'audit_failed', cmd: safe });
      run.endWith = { status: 'failed', message: 'The audit ledger could not be written, so Deepdive stopped before acting.' };
      return `${describe(c)}: not run (the audit ledger could not be written)`;
    }

    marks(view.marks, c.id || null);
    label(safe.slice(0, 48));
    const t0 = now();
    try {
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
          if (text.length > MAX_TYPE_CHARS) return `${describe(c)}: refused: longer than ${MAX_TYPE_CHARS} characters; type it in parts`;
          if (el) { try { await engine.act(c.id, { action: 'focus', allowPixel: true, pid }); } catch (_) { await engine.act(c.id, { action: 'press', allowPixel: true, pid }); } await sleep(60); }
          let typed = 0;
          for (const part of chunksOf(text)) {
            if (stopping(run)) return `${describe(c)}: stopped after ${typed} of ${text.length} chars`;
            await native.type({ text: part, pid });
            typed += part.length;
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
          run.pin = { name: grantApp.bundleId ? '' : c.app, bundleId: grantApp.bundleId }; // the planner chose a new target: look there from now on
          await sleep(400);
          return `${describe(c)}: ok`;
        }
        case 'wait': await sleep(c.ms); return `${describe(c)}: ok`;
        default: return `${describe(c)}: ignored`;
      }
    } catch (e) {
      const code = (e && e.code) || 'error';
      log({ kind: 'action_error', cmd: safe, code, error: String(e && e.message || e).slice(0, 200) });
      return `${describe(c)}: failed (${code}: ${String(e && e.message || e).slice(0, 160)})`;
    } finally {
      run.actions++;
      log({ kind: 'action', cmd: safe, ms: now() - t0 });
      emit({ type: 'deepdive', kind: 'action', runId: run.runId, command: safe, ms: now() - t0 });
    }
  }

  /**
   * @param {object} o `{ task, app='', mode='background', maxTurns=20, withImage=false, seeOpts={} }`
   */
  async function run({ task, app = '', mode = 'background', maxTurns = 20, withImage = false, seeOpts = {} } = {}) {
    if (!task || !String(task).trim()) throw Object.assign(new Error('Deepdive needs a task'), { code: 'no_task' });
    if (current && (current.status === 'running' || current.status === 'stopping')) throw Object.assign(new Error('Deepdive is already running'), { code: 'busy' });
    const r = { runId: makeRunId(now), task: String(task).trim(), app, pin: null, mode: mode === 'drive' ? 'drive' : 'background', status: 'running', stopReason: '', paused: false, resumeRequested: false, abort: new AbortController(), turns: 0, actions: 0, interrupts: 0, endWith: null, startedAt: now(), lastCheckAt: now() };
    current = r;
    // No ledger, no run.
    try { audit({ actor: 'deepdive', runId: r.runId, action: 'run', decision: 'started', detail: { task: r.task.slice(0, 200), app, mode: r.mode } }); } catch (e) {
      r.status = 'failed';
      const summary = { status: 'failed', message: 'The audit ledger could not be written, so Deepdive did not start.', runId: r.runId, turns: 0, actions: 0, interrupts: 0, ms: 0 };
      emit({ type: 'deepdive', kind: 'ended', ...summary });
      return summary;
    }
    log({ kind: 'run_start', runId: r.runId, task: r.task.slice(0, 200), app, mode: r.mode });
    emit({ type: 'deepdive', kind: 'started', runId: r.runId, task: r.task, app, mode: r.mode });
    perceiver.reset && perceiver.reset();
    // The pointer baseline starts now: where an earlier run or Computer Use left it is not the user moving it.
    try { await native.activity({ windowMs: 1200, rebaseline: true }); } catch (_) {}
    r.lastCheckAt = now();
    const history = [];
    let feedback = [];
    let result = null;
    try {
      if (app && openApp) {
        label(`Opening ${app}`);
        if (gate.isSafeAppTarget && !gate.isSafeAppTarget(app)) feedback.push(`open ${JSON.stringify(app)}: refused (apps are opened by name only)`);
        else { try { await openApp(app); await sleep(500); } catch (e) { feedback.push(`open ${JSON.stringify(app)}: failed (${String(e && e.message || e).slice(0, 120)})`); } }
      }
      while (r.status === 'running') {
        // Deepdive switched off in Settings while running: stop here.
        if (typeof enabled === 'function' && !enabled()) { r.stopReason = r.stopReason || 'switched off'; r.status = 'stopping'; break; }
        if (r.turns >= maxTurns) { result = { status: 'max_turns', message: `Stopped after ${maxTurns} turns without finishing.` }; break; }
        r.turns++;
        label('Looking');
        const view = await perceiver.look({ withImage, see: { ...seeOpts, app: seeOpts.app || pinnedApp(r) } });
        pinApp(r, view.snapshot);
        marks(view.marks, null);
        emit({ type: 'deepdive', kind: 'turn', runId: r.runId, turn: r.turns, app: view.snapshot.app, elements: view.snapshot.elements.length, imageHeld: view.imageHeld });
        if (!(await checkUser(r))) break;
        label('Thinking');
        const messages = buildMessages({ task: r.task, view: view.text, feedback, history, image: view.image ? view.image.dataUrl : null, app: view.snapshot.app && view.snapshot.app.name, mode: r.mode });
        feedback = [];
        const reader = createLineReader();
        const queue = [];
        let lineCount = 0;
        let full = '';
        const turnAbort = new AbortController();
        const onStop = () => turnAbort.abort();
        r.abort.signal.addEventListener('abort', onStop, { once: true });
        let planText = '';
        try {
          const take = (l) => { if (lineCount >= MAX_COMMANDS_PER_TURN) return; const c = parseLine(l); if (c) { lineCount++; queue.push(c); if (lineCount >= MAX_COMMANDS_PER_TURN) turnAbort.abort(); } };
          planText = await plan({ messages, signal: turnAbort.signal, onDelta: (d) => { full += String(d || ''); for (const l of reader.push(d)) take(l); } });
        } catch (e) {
          if (r.status !== 'running') break;
          if (!turnAbort.signal.aborted) { result = { status: 'failed', message: `The model call failed: ${String(e && e.message || e).slice(0, 200)}` }; break; }
        } finally { r.abort.signal.removeEventListener('abort', onStop); }
        for (const l of reader.flush()) { const c = parseLine(l); if (c && lineCount < MAX_COMMANDS_PER_TURN) { lineCount++; queue.push(c); } }
        // A provider that returns the whole answer at once (no deltas) still gets parsed.
        if (!queue.length && !full && planText) for (const l of String(planText).split('\n')) { const c = parseLine(l); if (c && lineCount < MAX_COMMANDS_PER_TURN) { lineCount++; queue.push(c); } }
        history.push({ role: 'user', content: `View ${r.turns} (${view.snapshot.elements.length} elements${view.snapshot.app && view.snapshot.app.name ? ' in ' + view.snapshot.app.name : ''})` });
        history.push({ role: 'assistant', content: queue.map(describe).join('\n') || (planText || full).slice(0, 400) || '(no commands)' });
        while (history.length > 12) history.splice(0, 2);
        log({ kind: 'plan', turn: r.turns, commands: queue.map(describeSafe) });
        // Ids are per view: remember which control each one named, so a later settle can tell whether the
        // id still means that control (ids are renumbered in reading order on every look).
        for (const q of queue) if (q.id) q.planEl = view.snapshot.resolve(q.id) || null;
        if (!queue.length) { feedback.push('Your reply had no valid command. Use one command per line from the list.'); r.emptyTurns = (r.emptyTurns || 0) + 1; if (r.emptyTurns >= 3) { result = { status: 'failed', message: 'The model produced no commands three turns in a row.' }; break; } continue; }
        r.emptyTurns = 0;
        let curView = view;
        for (let i = 0; i < queue.length && r.status === 'running'; i++) {
          const c = queue[i];
          if (c.cmd === 'done') { result = { status: 'done', message: c.text || 'Done.' }; break; }
          if (c.cmd === 'ask') { result = { status: 'asked', message: c.text || 'Deepdive has a question.' }; break; }
          if (c.cmd === 'say') { emit({ type: 'deepdive', kind: 'say', runId: r.runId, text: c.text }); label(String(c.text || '').slice(0, 48)); feedback.push(`say: shown`); continue; }
          if (c.cmd === 'see') { feedback.push('see: here is a fresh view'); break; }
          const fb = await execute(r, c, curView);
          feedback.push(fb);
          if (r.endWith) { result = r.endWith; break; }
          if (r.status !== 'running') break;
          if (['press', 'click', 'double', 'right', 'type', 'key', 'scroll', 'open'].includes(c.cmd)) {
            label('Settling');
            const settled = await perceiver.settle({ see: { app: pinnedApp(r) } });
            pinApp(r, settled.snapshot);
            curView = settled;
            // Every queued id is re-resolved by the control it named (fingerprint), not by its number: after a
            // sheet opened above, `e7` is another control. Matched again → renumbered; gone → not run.
            const rest = queue.slice(i + 1).filter((q) => ID_CMDS.has(q.cmd) && q.id);
            const stale = [];
            for (const q of rest) {
              const now2 = settled.snapshot.resolve(q.id);
              if (q.planEl && now2 && now2.fp === q.planEl.fp) continue;
              const m = q.planEl ? rematch(q.planEl, settled.snapshot) : null;
              if (m) { q.id = m.id; q.planEl = m; } else stale.push(q);
            }
            if (stale.length) { feedback.push(`the view changed after ${describe(c)}; ${stale.map(describe).join(', ')} not run — re-plan from the fresh view`); break; }
          }
        }
        if (result) break;
      }
    } catch (e) {
      result = { status: 'failed', message: String(e && e.message || e).slice(0, 300) };
    }
    if (!result) result = r.status === 'stopping' || r.stopReason ? { status: 'stopped', message: `Stopped (${r.stopReason || 'user'}).` } : { status: 'stopped', message: 'Stopped.' };
    r.status = result.status;
    const summary = { ...result, runId: r.runId, turns: r.turns, actions: r.actions, interrupts: r.interrupts, ms: now() - r.startedAt };
    auditSoft({ actor: 'deepdive', runId: r.runId, action: 'run', decision: result.status, detail: { message: String(result.message || '').slice(0, 200), turns: r.turns, actions: r.actions, interrupts: r.interrupts } });
    log({ kind: 'run_end', ...summary });
    emit({ type: 'deepdive', kind: 'ended', ...summary });
    try { hud.clear && hud.clear(); } catch (_) {}
    return summary;
  }

  return { run, stop, resume, status, _describe: describe };
}

module.exports = { createLoop, describe, describeSafe, describeCard, chunksOf, MAX_TYPE_CHARS };
