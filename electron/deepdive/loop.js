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

const ID_CMDS = new Set(['press', 'click', 'double', 'right', 'type', 'scroll']);

function makeRunId(now) { return 'dd-' + new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6); }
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
    pollMs = 60, resumeAfterMs = 2000, pauseGraceMs = 250,
  } = deps;
  for (const k of ['engine', 'perceiver', 'native', 'plan', 'gate', 'grants', 'confirm']) if (!deps[k]) throw new Error(`createLoop needs ${k}`);
  const label = (t) => { try { hud.label && hud.label(t); } catch (_) {} };
  const marks = (m, hit) => { try { hud.marks && hud.marks(m, hit); } catch (_) {} };
  const log = (e) => { try { journal && journal.append({ at: now(), ...e }); } catch (_) {} };

  let current = null; // { runId, status, stopReason, paused, resumeRequested, abort }

  function status() {
    return current ? { running: current.status === 'running', runId: current.runId, status: current.status, paused: current.paused, turns: current.turns, actions: current.actions, mode: current.mode, app: current.app } : { running: false };
  }
  function stop(reason = 'user') {
    if (!current || current.status !== 'running') return false;
    current.stopReason = reason;
    current.status = 'stopping';
    try { current.abort.abort(); } catch (_) {}
    return true;
  }
  function resume() { if (current && current.paused) { current.resumeRequested = true; return true; } return false; }

  const stopping = () => !current || current.status !== 'running';

  /** The user-priority interrupt: pause while the user is active. Returns false when the run must end. */
  async function checkUser(run) {
    let a = null;
    try { a = await native.activity(); } catch (_) { return !stopping(); }
    if (!a || !a.userInput) return !stopping();
    run.paused = true;
    run.interrupts++;
    const why = a.pointerMoved || (a.mouseIdleMs != null && a.mouseIdleMs < a.keyIdleMs) ? 'you moved the mouse' : 'you typed';
    label(`Paused: ${why}`);
    emit({ type: 'deepdive', kind: 'paused', runId: run.runId, reason: why });
    audit({ actor: 'deepdive', runId: run.runId, action: 'pause', decision: 'paused', detail: { reason: why, mode: run.mode } });
    log({ kind: 'pause', reason: why });
    const t0 = now();
    while (!stopping()) {
      await sleep(Math.max(pollMs, 100));
      if (run.resumeRequested) break;
      if (run.mode === 'background') {
        let b = null;
        try { b = await native.activity(); } catch (_) { break; }
        const idle = Math.min(b && b.mouseIdleMs != null ? b.mouseIdleMs : Infinity, b && b.keyIdleMs != null ? b.keyIdleMs : Infinity, b && b.clickIdleMs != null ? b.clickIdleMs : Infinity);
        if (idle >= resumeAfterMs && now() - t0 >= pauseGraceMs) break;
      }
    }
    if (stopping()) return false;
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
    const ok = await requestGrant({ app, tier: 'full', runId: run.runId });
    audit({ actor: 'deepdive', runId: run.runId, action: 'grant', decision: ok ? 'granted' : 'denied', detail: { app: app.name || '', bundleId: app.bundleId || '' } });
    if (ok) grants.grant(app, 'full', { remember: false });
    return ok;
  }

  /** Run one parsed command. Returns a feedback line for the planner. */
  async function execute(run, c, view) {
    const snapshot = view.snapshot;
    const app = snapshot && snapshot.app;
    const pid = run.mode === 'background' && app && app.pid > 0 ? app.pid : undefined;
    const el = c.id ? snapshot.resolve(c.id) : null;
    if (c.id && !el) return `${describe(c)}: unknown id ${c.id} in the current view`;
    const focused = snapshot ? snapshot.elements.find((e) => e.focused) || null : null;

    // The gate rules first. Nothing below runs without its verdict.
    const verdict = gate.decide({ command: c, element: el, app, focused, request: run.task, screenText: view.text });
    if (verdict.verdict === 'deny') {
      audit({ actor: 'deepdive', runId: run.runId, action: describe(c), decision: 'denied', detail: { rule: verdict.rule, category: verdict.category } });
      log({ kind: 'deny', cmd: describe(c), rule: verdict.rule });
      return `${describe(c)}: refused (${verdict.reason})`;
    }
    if (verdict.verdict === 'handover') {
      audit({ actor: 'deepdive', runId: run.runId, action: describe(c), decision: 'handover', detail: { rule: verdict.rule } });
      log({ kind: 'handover', cmd: describe(c), rule: verdict.rule });
      run.endWith = { status: 'handover', message: verdict.reason };
      return `${describe(c)}: handed over to the user (${verdict.rule})`;
    }
    // Per-app grant for anything that touches the app.
    if (['press', 'click', 'double', 'right', 'type', 'key', 'scroll'].includes(c.cmd)) {
      if (!(await ensureGrant(run, app))) { run.endWith = { status: 'denied', message: `No grant for ${app && app.name ? app.name : 'this app'}.` }; return `${describe(c)}: no grant for this app`; }
    }
    // Then the approval card, if the gate asks for one.
    if (verdict.verdict === 'confirm') {
      label('Waiting for your approval');
      marks(view.marks, c.id || null);
      emit({ type: 'deepdive', kind: 'confirm', runId: run.runId, command: describe(c), reason: verdict.reason, category: verdict.category });
      const lines = [`Deepdive wants to: ${describe(c)}`, verdict.reason, app && app.name ? `App: ${app.name}` : '', `Task: ${String(run.task).slice(0, 120)}`].filter(Boolean);
      const ok = await confirm({ title: 'Deepdive asks', lines, category: verdict.category, runId: run.runId });
      audit({ actor: 'deepdive', runId: run.runId, action: describe(c), decision: ok ? 'allowed' : 'declined', detail: { rule: verdict.rule, category: verdict.category, app: app && app.name } });
      log({ kind: 'confirm', cmd: describe(c), rule: verdict.rule, ok });
      if (!ok) return `${describe(c)}: the user declined`;
      if (stopping()) return `${describe(c)}: stopped`;
      label('Deepdive');
    }

    if (!(await checkUser(run))) return `${describe(c)}: stopped`;

    marks(view.marks, c.id || null);
    label(describe(c).slice(0, 48));
    const t0 = now();
    try {
      switch (c.cmd) {
        case 'press': case 'double': case 'right': case 'click': {
          if (c.id) {
            const r = await engine.act(c.id, { action: 'press', double: c.cmd === 'double', button: c.cmd === 'right' ? 'right' : 'left', allowPixel: true, pid });
            return `${describe(c)}: ok via ${r.via || 'ax'} on ${el.kind} "${el.label}"`;
          }
          await native.clickAt({ x: c.x, y: c.y, button: 'left', clicks: 1, pid });
          return `${describe(c)}: ok`;
        }
        case 'type': {
          if (el) { try { await engine.act(c.id, { action: 'focus', allowPixel: true, pid }); } catch (_) { await engine.act(c.id, { action: 'press', allowPixel: true, pid }); } await sleep(60); }
          await native.type({ text: c.text, pid });
          return `${describe(c)}: typed ${c.text.length} chars${el ? ` into ${el.kind} "${el.label}"` : ''}`;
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
          run.pin = { name: c.app, bundleId: '' }; // the planner chose a new target: look there from now on
          await sleep(400);
          return `${describe(c)}: ok`;
        }
        case 'wait': await sleep(c.ms); return `${describe(c)}: ok`;
        default: return `${describe(c)}: ignored`;
      }
    } catch (e) {
      const code = (e && e.code) || 'error';
      log({ kind: 'action_error', cmd: describe(c), code, error: String(e && e.message || e).slice(0, 200) });
      return `${describe(c)}: failed (${code}: ${String(e && e.message || e).slice(0, 160)})`;
    } finally {
      run.actions++;
      log({ kind: 'action', cmd: describe(c), ms: now() - t0 });
      emit({ type: 'deepdive', kind: 'action', runId: run.runId, command: describe(c), ms: now() - t0 });
    }
  }

  /**
   * @param {object} o `{ task, app='', mode='background', maxTurns=20, withImage=false, seeOpts={} }`
   */
  async function run({ task, app = '', mode = 'background', maxTurns = 20, withImage = false, seeOpts = {} } = {}) {
    if (!task || !String(task).trim()) throw new Error('Deepdive needs a task');
    if (current && current.status === 'running') throw Object.assign(new Error('Deepdive is already running'), { code: 'busy' });
    const r = { runId: makeRunId(now), task: String(task).trim(), app, pin: null, mode: mode === 'drive' ? 'drive' : 'background', status: 'running', stopReason: '', paused: false, resumeRequested: false, abort: new AbortController(), turns: 0, actions: 0, interrupts: 0, endWith: null, startedAt: now() };
    current = r;
    audit({ actor: 'deepdive', runId: r.runId, action: 'run', decision: 'started', detail: { task: r.task.slice(0, 200), app, mode: r.mode } });
    log({ kind: 'run_start', runId: r.runId, task: r.task.slice(0, 200), app, mode: r.mode });
    emit({ type: 'deepdive', kind: 'started', runId: r.runId, task: r.task, app, mode: r.mode });
    perceiver.reset && perceiver.reset();
    const history = [];
    let feedback = [];
    let result = null;
    try {
      if (app && openApp) { label(`Opening ${app}`); try { await openApp(app); await sleep(500); } catch (e) { feedback.push(`open ${JSON.stringify(app)}: failed (${String(e && e.message || e).slice(0, 120)})`); } }
      while (r.status === 'running') {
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
        log({ kind: 'plan', turn: r.turns, commands: queue.map(describe) });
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
            const rest = queue.slice(i + 1).filter((q) => ID_CMDS.has(q.cmd) && q.id);
            if ((settled.moved || (settled.diff && settled.diff.any)) && rest.length) {
              const stale = rest.filter((q) => !settled.snapshot.resolve(q.id));
              if (stale.length) { feedback.push(`the view changed after ${describe(c)}; ${stale.map(describe).join(', ')} not run — re-plan from the fresh view`); break; }
            }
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
    audit({ actor: 'deepdive', runId: r.runId, action: 'run', decision: result.status, detail: { message: String(result.message || '').slice(0, 200), turns: r.turns, actions: r.actions, interrupts: r.interrupts } });
    log({ kind: 'run_end', ...summary });
    emit({ type: 'deepdive', kind: 'ended', ...summary });
    try { hud.clear && hud.clear(); } catch (_) {}
    return summary;
  }

  return { run, stop, resume, status, _describe: describe };
}

module.exports = { createLoop, describe };
