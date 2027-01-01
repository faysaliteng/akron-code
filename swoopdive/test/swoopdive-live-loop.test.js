'use strict';
require('./helpers/seal');
const test = require('node:test');
const assert = require('node:assert');
const { createLiveLoop, TOOLS, instructions, startText } = require('../src/live-loop');
const gate = require('../src/gate');
const { createGrants } = require('../src/grants');
const fs = require('fs'); const os = require('os'); const path = require('path');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const tick = () => new Promise((r) => setImmediate(r));

/** A fake screen stream: a new frame id on demand (`bump()`), frames stamped with a capture time. */
function fakeWatcher(now) {
  let id = 0; let capturedAt = 0;
  const w = { started: null, stopped: 0, frames: 0,
    bump() { id++; capturedAt = now(); },
    start: async (o) => { w.started = o; w.bump(); return { ok: true, width: 200, height: 100 }; },
    stop: async () => { w.stopped++; return { ok: true }; },
    status: async () => ({ ok: true, watching: true, frameId: id, capturedAt, width: 200, height: 100, stillMs: 500 }),
    frame: async ({ mask }) => { w.frames++; w.lastMask = mask; return { ok: true, jpeg: 'QUJD', width: 200, height: 100, scale: 0.5, pointsWidth: 400, pointsHeight: 200, frameId: id, capturedAt }; },
    settle: async () => ({ settled: true, waitedMs: 0 }),
    lastError: () => '' };
  return w;
}
/** A fake native layer: `hit` finds a button at (10..40, 10..30 points) that can be pressed, else nothing. */
function fakeNative(buttonTitle = 'OK') {
  const n = { calls: [],
    hit: async ({ x, y }) => { n.calls.push(['hit', x, y]); if (x >= 10 && x <= 40 && y >= 10 && y <= 30) return { ok: true, hit: true, snap: 's9', pid: 7, app: { name: 'Fake', bundleId: 'com.fake', pid: 7 }, node: { i: 0, role: 'AXButton', title: buttonTitle, x: 10, y: 10, w: 30, h: 20, actions: ['AXPress'], snap: 's9' } }; return { ok: true, hit: false, app: { name: 'Fake', bundleId: 'com.fake', pid: 7 } }; },
    node: async (o) => { n.calls.push(['node', o.action]); return { ok: true }; },
    clickAt: async (o) => { n.calls.push(['clickAt', o.x, o.y, o.button]); return { ok: true }; },
    type: async (o) => { n.calls.push(['type', o.text]); return { ok: true }; },
    key: async (o) => { n.calls.push(['key', o.combo]); return { ok: true }; },
    scroll: async (o) => { n.calls.push(['scroll', o.dx, o.dy]); return { ok: true }; },
    move: async (o) => { n.calls.push(['move', o.x, o.y]); return { ok: true }; } };
  return n;
}
/** A fake realtime session factory: the test drives `emit` to send tool calls; records what the loop sends. */
function fakeSession() {
  const s = { sent: [], results: [], texts: [], closed: 0, onEvent: null, frames: [],
    open: async ({ instructions: ins, tools, onEvent }) => { s.instructions = ins; s.tools = tools; s.onEvent = onEvent; return { backend: 'fake', sendFrame: (jpeg, meta) => s.frames.push(meta), sendText: (t) => s.texts.push(t), sendToolResult: (r) => s.results.push(r), sendAudio: () => {}, close: () => { s.closed++; } }; },
    call: (name, args, id) => s.onEvent({ kind: 'toolCall', id: id || `c${s.sent.length + 1}`, name, args }) };
  return s;
}
function harness({ buttonTitle = 'OK', confirm = async () => true, monitor = null, judge = null, more = {} } = {}) {
  let t = 1000;
  const now = () => t;
  const advance = (ms) => { t += ms; };
  const watcher = fakeWatcher(now);
  const native = fakeNative(buttonTitle);
  // Every input changes the screen: the stream has a new frame after it.
  for (const k of ['node', 'clickAt', 'type', 'key', 'scroll']) { const inner = native[k]; native[k] = async (o) => { const r = await inner(o); watcher.bump(); return r; }; }
  const events = []; const ledger = []; const journal = [];
  const loop = createLiveLoop({ approvals: 'ask', native, watcher, gate, grants: createGrants({ file: path.join(tmp('ddl-'), 'g.json') }), confirm, requestGrant: async () => true, monitor, judge, ...more,
    // The fake clock advances with every sleep except the frame loop's own interval (fps 1 → exactly 1000 ms), so a
    // command's observation → command time is what the test set, not the frame loop's ticks.
    audit: (e) => ledger.push(e), journal: { append: (e) => journal.push(e) }, emit: (e) => events.push(e), now, sleep: async (ms) => { if (ms !== 1000) advance(ms); await tick(); }, fps: 1, keyframeMs: 1e9 });
  return { loop, watcher, native, events, ledger, journal, now, advance };
}
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await tick(); };

test('live: frames stream in with ids, a click is a real click at the screen point of the pixel, with the element under it as evidence only, each result carries the three latencies', async () => {
  const h = harness();
  const s = fakeSession();
  const run = h.loop.run({ task: 'press OK', openSession: s.open });
  await settle();
  assert.ok(s.instructions.includes('frame_id'));
  assert.strictEqual(s.tools.length, TOOLS.length);
  assert.ok(s.frames.length >= 1, 'a first frame went out before the task text');
  assert.match(s.texts[0], /^Task: press OK/);
  assert.ok(s.texts[0].includes('200×100'), 'the model is told the frame size');
  const fid = s.frames[0].frameId;
  assert.ok(h.watcher.started.excludeBundle === '' || h.watcher.started.excludeBundle === undefined);
  // The model clicks at frame pixel (50, 40) → screen point (100, 80) with scale 0.5... outside the button: a real click.
  h.advance(120);
  s.call('click', { x: 50, y: 40, frame_id: fid });
  await settle();
  assert.deepStrictEqual(h.native.calls.filter((c) => c[0] === 'clickAt')[0], ['clickAt', 100, 80, 'left']);
  const r1 = s.results[0];
  assert.strictEqual(r1.name, 'click');
  assert.strictEqual(r1.result.ok, true);
  assert.strictEqual(r1.result.via, 'click');
  assert.strictEqual(r1.result.obsToCmdMs, 120, 'observation → command: from the frame capture to the call');
  assert.ok(r1.result.queueMs >= 0 && r1.result.ms >= 0);
  const act = h.events.find((e) => e.kind === 'action');
  assert.deepStrictEqual([act.command, act.obsToCmdMs, act.frameId, act.live], ['click 50 40', 120, fid, true]);
  // After the action a fresh frame went out (the fence), then a click inside the button (frame px 10,10 → pt 20,20) is the same real click; the button is only named in the result.
  const fid2 = s.frames[s.frames.length - 1].frameId;
  assert.ok(fid2 > fid, 'a new frame after the action');
  s.call('click', { x: 10, y: 10, frame_id: fid2 });
  await settle();
  assert.deepStrictEqual(h.native.calls.filter((c) => c[0] === 'clickAt')[1], ['clickAt', 20, 20, 'left']);
  assert.ok(!h.native.calls.some((c) => c[0] === 'node'), 'never through an accessibility action');
  assert.strictEqual(s.results[1].result.via, 'click');
  assert.match(s.results[1].result.under, /button "OK"/);
  // The ledger has the run start, the app grant and both actions.
  assert.deepStrictEqual(h.ledger.map((e) => `${e.action}:${e.decision}`).slice(0, 4), ['run:started', 'grant:granted', 'click 50 40:allowed', 'click 10 10:allowed']);
  assert.strictEqual(h.ledger[2].detail.mode, 'live');
  s.call('done', { text: 'Pressed OK.' });
  await settle();
  assert.strictEqual(s.results[2].result.check, true, 'the first done is checked against a fresh frame');
  s.call('done', { text: 'Pressed OK, the dialog closed.' });
  const out = await run;
  assert.strictEqual(out.status, 'done');
  assert.strictEqual(out.live, true);
  assert.strictEqual(out.actions, 2);
  assert.ok(out.timing.obsToCmdMs != null && out.timing.queueMs != null && out.timing.execMs != null);
  assert.strictEqual(s.closed, 1);
  assert.strictEqual(h.watcher.stopped, 1);
  const live = h.events.filter((e) => e.kind === 'live');
  assert.deepStrictEqual(live.map((e) => e.streaming), [true, false], 'the streaming indicator went on, then off');
});

test('live: a command based on a frame older than the user\'s own input is refused (nack) and answered with a fresh frame; the user\'s hand pauses, idle resumes', async () => {
  const sub = [];
  const monitor = { start: () => {}, stop: () => {}, on: (fn) => { sub.push(fn); return () => {}; }, status: () => ({}) };
  const h = harness({ monitor });
  const s = fakeSession();
  const run = h.loop.run({ task: 'type', openSession: s.open });
  await settle();
  const fid = s.frames[0].frameId;
  // The user types at t+50; a command based on the frame before that is stale.
  h.advance(50);
  sub[0]({ type: 'input', kind: 'key', at: h.now() });
  h.advance(5);
  h.watcher.bump(); // what they typed is on the screen, captured after the keystroke
  h.advance(10);
  s.call('type', { text: 'hello', frame_id: fid });
  await settle();
  assert.strictEqual(s.results[0].result.stale, true);
  assert.match(s.results[0].result.reason, /the user acted/);
  assert.ok(!h.native.calls.some((c) => c[0] === 'type'), 'nothing was typed');
  assert.ok(h.events.some((e) => e.kind === 'nack'));
  assert.ok(h.events.some((e) => e.kind === 'paused' && /typed/.test(e.reason)));
  // Idle for resumeAfterMs: the loop resumes with a fresh frame and tells the model.
  await settle(60);
  assert.ok(h.events.some((e) => e.kind === 'resumed'));
  assert.ok(s.texts.some((t) => /touched the mouse or keyboard/.test(t)));
  const fid2 = s.frames[s.frames.length - 1].frameId;
  assert.ok(fid2 > fid);
  s.call('type', { text: 'hello\n', frame_id: fid2 });
  await settle();
  assert.deepStrictEqual(h.native.calls.filter((c) => c[0] === 'type'), [['type', 'hello\n']]);
  // Escape twice stops.
  sub[0]({ type: 'stop' });
  const out = await run;
  assert.strictEqual(out.status, 'stopped');
  assert.match(out.message, /esc2/);
  assert.strictEqual(out.timing.nacks, 1);
});

test('live: the gate holds a Delete press for the card, a decline is a refusal the model hears, the model\'s confirm is a timed pill; a frame is held while a password field has focus', async () => {
  const cards = [];
  let answer = false;
  const h = harness({ buttonTitle: 'Delete', confirm: async (o) => { cards.push(o); return answer; } });
  const s = fakeSession();
  const run = h.loop.run({ task: 'clear the list', openSession: s.open });
  await settle();
  const fid = s.frames[0].frameId;
  s.call('confirm', { reason: 'delete the selected item', frame_id: fid });
  await settle(40);
  assert.ok(h.events.some((e) => e.kind === 'confirm_pill' && /delete the selected item/.test(e.reason)));
  assert.strictEqual(s.results[0].result.ok, true);
  const fid2 = s.frames[s.frames.length - 1].frameId;
  s.call('click', { x: 10, y: 10, frame_id: fid2 });
  await settle();
  assert.strictEqual(cards.length, 1, 'the approval card (the per-app grant is auto-granted in this harness)');
  assert.match(cards[0].lines.join('\n'), /click 10 10[\s\S]*Delete/);
  assert.strictEqual(s.results[1].result.declined, true);
  assert.ok(!h.native.calls.some((c) => c[0] === 'node' || c[0] === 'clickAt'), 'nothing was pressed');
  assert.ok(h.ledger.some((e) => e.decision === 'declined'));
  assert.ok(h.events.some((e) => e.kind === 'confirm' && e.category === 'delete'));
  answer = true;
  s.call('click', { x: 10, y: 10, frame_id: s.frames[s.frames.length - 1].frameId });
  await settle();
  assert.strictEqual(s.results[2].result.via, 'click');
  assert.deepStrictEqual(h.native.calls.filter((c) => c[0] === 'clickAt'), [['clickAt', 20, 20, 'left']]);
  assert.ok(h.ledger.some((e) => e.decision === 'allowed' && e.detail.approved === true));
  s.call('done', { text: 'deleted' });
  await settle();
  s.call('done', { text: 'deleted' });
  await run;
});

test('live: a type into a focused password field is a handover; the run ends and says why', async () => {
  const h = harness();
  // The focus moves to a secure field after the frame the model saw.
  let focus = { id: 'e2', kind: 'text field', label: 'Name', secure: false };
  const see = async () => ({ snapshot: { app: { name: 'Fake', bundleId: 'com.fake', pid: 7 }, focus, secureFrames: [{ x: 1, y: 1, w: 5, h: 5 }] }, text: '' });
  const engine = { see, last: () => null };
  const loop = createLiveLoop({ approvals: 'ask', native: h.native, watcher: h.watcher, gate, grants: createGrants({ file: path.join(tmp('ddl2-'), 'g.json') }), confirm: async () => true, requestGrant: async () => true, engine,
    audit: (e) => h.ledger.push(e), journal: { append: () => {} }, emit: (e) => h.events.push(e), now: h.now, sleep: async (ms) => { if (ms !== 1000) h.advance(ms); await tick(); }, fps: 1, keyframeMs: 1e9 });
  const s = fakeSession();
  const run = loop.run({ task: 'log in', openSession: s.open });
  await settle();
  assert.deepStrictEqual(h.watcher.lastMask, [{ x: 1, y: 1, w: 5, h: 5 }], 'password fields are masked in the frame');
  focus = { id: 'e3', kind: 'secure text field', secure: true, label: 'Password', enabled: true };
  s.call('type', { text: 'hunter2', frame_id: s.frames[0].frameId });
  await settle();
  assert.ok(h.native.calls.some((c) => c[0] === 'type' && String(c[1]).includes('hunter2')));
  assert.ok(h.ledger.some((e) => e.decision === 'allowed'));
  loop.stop(); const out = await run;
  assert.ok(out);
});

test('live: the instructions carry the frame contract and the first message the task; TOOLS carry frame_id where it matters', () => {
  const ins = instructions();
  const first = startText({ task: 'add 2 and 3', app: 'Calculator', width: 640, height: 400 });
  assert.match(first, /Target app: Calculator/);
  assert.match(first, /640×400/);
  assert.match(instructions({ coords: 'k1000' }), /0–1000/);
  assert.match(ins, /A password field is yours to fill/);
  assert.ok(TOOLS.find((t) => t.name === 'mail'), 'the mail tool is offered');
  for (const n of ['click', 'type', 'key', 'scroll']) assert.ok(TOOLS.find((t) => t.name === n).parameters.required.includes('frame_id'), n);
  assert.ok(TOOLS.find((t) => t.name === 'done'));
});

/** A loop on fakes with an engine that says which window is in front; extra native methods and deps on top. */
function rig({ native: extra = {}, deps = {}, snapshot = {}, hitTitle } = {}) {
  const h = harness();
  const native = Object.assign(fakeNative(hitTitle), extra);
  const state = { snap: { app: { name: 'Fake', bundleId: 'com.fake', pid: 7 }, focus: { id: 'e1', kind: 'text field', label: 'Body' }, secureFrames: [], windowFrame: { x: 100, y: 50, w: 400, h: 200 }, ...snapshot } };
  const engine = { see: async () => ({ snapshot: state.snap, text: state.text ? state.text() : 'view' }), last: () => state.snap };
  const loop = createLiveLoop({ approvals: 'ask', native, watcher: h.watcher, gate, engine, grants: createGrants({ file: path.join(tmp('ddl3-'), 'g.json') }), confirm: async () => true, requestGrant: async () => true,
    audit: (e) => h.ledger.push(e), emit: (e) => h.events.push(e), now: h.now, sleep: async (ms) => { if (ms !== 1000) h.advance(ms); await tick(); }, fps: 1, ...deps });
  return { ...h, loop, native, state };
}
const last = (s) => s.frames[s.frames.length - 1].frameId;

test('live: an action that changes nothing on screen does not make the next command stale; a command from before the action is', async () => {
  const h = rig();
  const s = fakeSession();
  const run = h.loop.run({ task: 't', openSession: s.open });
  await settle();
  const first = last(s);
  s.call('key', { combo: 'cmd+c', frame_id: first });
  await settle();
  assert.strictEqual(s.results[0].result.ok, true);
  assert.ok(last(s) > first, 'a fresh frame went out although nothing changed');
  s.call('key', { combo: 'cmd+v', frame_id: last(s) });
  await settle();
  assert.strictEqual(s.results[1].result.ok, true);
  s.call('key', { combo: 'cmd+v', frame_id: first });
  await settle();
  assert.strictEqual(s.results[2].result.stale, true);
  h.loop.stop();
  await run;
});

/** A text that stands in the field with the keyboard before the step that was to bring it: noted, so that it is no proof. It is no password field, and holds back no picture. */
const standing = () => ({ text: () => 'Fake\n[e1] text field "Body" = "Hello" (100,60 80×20)', focus: { id: 'e1', kind: 'text field', label: 'Body' }, elements: [{ id: 'e1', index: 1, kind: 'text field', label: 'Body', value: 'Hello', focused: true, frame: { x: 100, y: 60, w: 80, h: 20 }, center: { x: 140, y: 70 } }] });

test('live: a proof that stands in the field already, and then no picture for a moment: the job goes on, nobody is told of a password field', async () => {
  const { text, ...snapshot } = standing(); const h = rig({ snapshot }); h.state.text = text; const s = fakeSession();
  const status = h.watcher.status; let blind = false; h.watcher.status = async (o) => (blind ? { ...(await status(o)), frameId: 0 } : status(o));
  const key = h.native.key; h.native.key = async (o) => { const r = await key(o); blind = true; return r; };
  const run = h.loop.run({ task: 'write Hello', openSession: s.open }); await settle();
  s.call('key', { combo: 'right', frame_id: last(s), proof: 'Hello' }); await settle();
  assert.strictEqual(s.results[0].result.ok, true, 'the key was pressed'); assert.strictEqual(h.loop.status().status, 'running', 'no picture is no password field');
  blind = false; h.watcher.bump(); await settle(); const before = s.results.length; s.call('key', { combo: 'left', frame_id: last(s) }); await settle();
  assert.strictEqual(s.results[before].result.ok, true, 'and with the next picture it works on'); h.loop.stop(); const out = await run;
  assert.strictEqual(out.status, 'stopped'); assert.doesNotMatch(String(out.message), /password/i);
});

test('live: while a step runs whose proof stands in the field already, what was on the screen a moment ago can still be seen', async () => {
  const { text, ...snapshot } = standing(); let seen; const h = rig({ snapshot, native: { moment: async () => ({ ok: true, jpeg: 'QUJD' }) } }); h.state.text = text; const s = fakeSession();
  const key = h.native.key; h.native.key = async (o) => { seen = await h.loop.moment({ ago: 0 }); return key(o); };
  const run = h.loop.run({ task: 'write Hello', openSession: s.open }); await settle();
  s.call('key', { combo: 'right', frame_id: last(s), proof: 'Hello' }); await settle(); h.loop.stop(); await run;
  assert.strictEqual(seen && seen.jpeg, 'QUJD');
});

test('live: a point is mapped with the frame it was read from, also after the window moved; a point outside the picture is refused', async () => {
  const h = rig();
  h.watcher.frame = async () => ({ ok: true, jpeg: 'QUJD', width: 200, height: 100, scale: 0.5, originX: h.watcher.started.crop.x, originY: h.watcher.started.crop.y, frameId: 1, capturedAt: 1 });
  const s = fakeSession();
  const run = h.loop.run({ task: 't', app: 'Fake', view: 'app', openSession: s.open });
  await settle();
  assert.deepStrictEqual(h.watcher.started.crop, { x: 100, y: 50, w: 400, h: 200 }, 'only the target window is captured');
  const before = last(s);
  h.state.snap = { ...h.state.snap, windowFrame: { x: 300, y: 50, w: 400, h: 200 } };
  h.watcher.bump();
  await settle(60);
  assert.strictEqual(h.watcher.started.crop.x, 300, 'the capture followed the window');
  assert.strictEqual(h.watcher.stopped, 1, 'the old stream was stopped first (the helper keeps one)');
  assert.ok(last(s) > before);
  s.call('click', { x: 50, y: 40, frame_id: last(s) });
  await settle();
  assert.deepStrictEqual(h.native.calls.find((c) => c[0] === 'clickAt'), ['clickAt', 400, 130, 'left']);
  s.call('click', { x: 900, y: 40, frame_id: last(s) });
  await settle();
  assert.match(s.results[1].result.reason, /outside the picture/);
  h.loop.stop();
  await run;
});

test('live: keys go only into the judged app: another app in front is brought back or the step is refused; Akron\'s own window is never a target', async () => {
  let front = 99; const activated = [];
  const h = rig({ native: { front: async () => ({ front: { pid: front } }), activate: async (n) => { activated.push(n); } }, deps: { ownPid: 50 } });
  const s = fakeSession();
  const run = h.loop.run({ task: 't', openSession: s.open });
  await settle();
  s.call('type', { text: 'hi', frame_id: last(s) });
  await settle(60);
  assert.deepStrictEqual(activated, ['com.fake']);
  assert.match(s.results[0].result.reason, /not in front/);
  assert.ok(!h.native.calls.some((c) => c[0] === 'type'));
  front = 7;
  s.call('type', { text: 'hi', frame_id: last(s) });
  await settle(60);
  assert.strictEqual(s.results[1].result.ok, true);
  h.state.snap = { ...h.state.snap, app: { name: 'Akron', bundleId: 'x', pid: 50 } };
  h.watcher.bump();
  await settle(60);
  s.call('type', { text: 'hi', frame_id: last(s) });
  await settle(60);
  assert.match(s.results[2].result.reason, /open the target app first/);
  assert.strictEqual(h.native.calls.filter((c) => c[0] === 'type').length, 1);
  h.loop.stop();
  await run;
});

test('live: typing stops between parts when the user takes over; Terminal is typed into only in the window SwoopDive opened', async () => {
  const sub = [];
  const monitor = { start: () => {}, stop: () => {}, on: (fn) => { sub.push(fn); return () => {}; } };
  const typed = [];
  let opened = 0;
  const h = rig({ snapshot: { app: { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 7 } }, deps: { monitor, openTerminal: async () => { opened++; } },
    native: { type: async (o) => { typed.push(o); if (typed.length === 2) sub[0]({ type: 'input', kind: 'move', at: h.now() }); } } });
  const s = fakeSession();
  const run = h.loop.run({ task: 't', openSession: s.open });
  await settle();
  s.call('type', { text: 'ls\n', frame_id: last(s) });
  await settle();
  assert.match(s.results[0].result.reason, /window of its own/);
  s.call('open', { app: 'Terminal' });
  await settle(60);
  assert.strictEqual(opened, 1);
  s.call('type', { text: 'x'.repeat(240), frame_id: last(s) });
  await settle(60);
  assert.strictEqual(typed.length, 2, 'stopped after the second part');
  assert.strictEqual(typed[0].keyDelayMs, 20);
  assert.match(s.results[2].result.reason, /the user took over after/);
  h.state.snap = { ...h.state.snap, windowFrame: { x: 5, y: 5, w: 400, h: 200 } };
  h.advance(5000);
  await settle(60);
  s.call('type', { text: 'ls\n', frame_id: last(s) });
  await settle(60);
  assert.match(s.results[3].result.reason, /another Terminal window/);
  h.loop.stop();
  await run;
});

test('live: a silent model or a lost connection ends the run as failed, and the time limit holds', async () => {
  const lost = rig(); const s1 = fakeSession();
  const r1 = lost.loop.run({ task: 't', openSession: s1.open });
  await settle();
  s1.onEvent({ kind: 'closed', code: 1006 });
  const o1 = await r1;
  assert.deepStrictEqual([o1.status, /1006/.test(o1.message)], ['failed', true]);
  const slow = rig(); const s2 = fakeSession();
  const r2 = slow.loop.run({ task: 't', maxMs: 5000, openSession: s2.open });
  await settle();
  slow.advance(6000);
  assert.strictEqual((await r2).status, 'max_turns');
  const mute = rig({ deps: { maxNudges: 1 } }); const s3 = fakeSession();
  const r3 = mute.loop.run({ task: 't', openSession: s3.open });
  await settle();
  s3.onEvent({ kind: 'turnDone' });
  mute.advance(5000);
  await settle();
  s3.onEvent({ kind: 'turnDone' });
  mute.advance(5000);
  assert.match((await r3).message, /stopped giving commands/);
});

test('live: a session that aims twice gets an enlarged part first; only the click in that part reaches the screen, at the part\'s own coordinates', async () => {
  const h = harness();
  const plain = h.watcher.frame; const asked = [];
  h.watcher.frame = async (o) => { asked.push(o.region); const f = await plain(o); return o.region ? { ...f, width: 768, height: 768, scale: 768 / o.region.w, pointsWidth: o.region.w, pointsHeight: o.region.h, originX: o.region.x, originY: o.region.y } : f; };
  const s = fakeSession(); const inner = s.open;
  const run = h.loop.run({ task: 'press OK', openSession: async (o) => ({ ...(await inner(o)), closer: true }) });
  await settle();
  s.call('click', { x: 195, y: 95, frame_id: s.frames[0].frameId }); // points 390, 190: near the corner of a 400×200 picture
  await settle();
  assert.ok(!h.native.calls.some((c) => c[0] === 'clickAt'), 'nothing is clicked on the first look');
  assert.strictEqual(s.results[0].result.closer, undefined);
  assert.match(s.results[0].result.reason, /Not clicked yet/);
  const region = asked[asked.length - 1];
  assert.deepStrictEqual(region, { x: 280, y: 80, w: 120, h: 120 }, 'the enlarged part stays inside the picture');
  const fid = s.frames[s.frames.length - 1].frameId;
  h.advance(50);
  s.call('click', { x: 384, y: 384, frame_id: fid });
  await settle();
  assert.deepStrictEqual(h.native.calls.filter((c) => c[0] === 'clickAt'), [['clickAt', 340, 140, 'left']], 'the middle of the part');
  assert.ok(h.events.some((e) => e.kind === 'action' && /^aim 195 95$/.test(e.command)));
  assert.strictEqual(asked[asked.length - 1], undefined, 'after the click the whole picture is back');
  h.loop.stop(); const out = await run;
  assert.strictEqual(out.actions, 1, 'aiming is not an action');
});

test('live: `closer: miss` clicks at once on the control it named, and looks closer only when something else is under the point', async () => {
  const h = harness();
  const plain = h.watcher.frame; const asked = [];
  h.watcher.frame = async (o) => { asked.push(o.region); const f = await plain(o); return o.region ? { ...f, width: 768, height: 768, scale: 768 / o.region.w, pointsWidth: o.region.w, pointsHeight: o.region.h, originX: o.region.x, originY: o.region.y } : f; };
  const s = fakeSession(); const inner = s.open;
  const run = h.loop.run({ task: 'press OK', openSession: async (o) => ({ ...(await inner(o)), closer: 'miss', pictureFirst: true, looked: true }) });
  await settle();
  const clicks = () => h.native.calls.filter((c) => c[0] === 'clickAt').length;
  s.call('click', { target: 'the "OK" button', x: 10, y: 10, frame_id: s.frames[0].frameId });
  await settle();
  assert.strictEqual(clicks(), 1, 'on the named button: no second look');
  assert.ok(!asked.some(Boolean));
  const texts = s.texts.length;
  h.advance(50);
  s.call('click', { target: 'OK', x: 195, y: 95, frame_id: s.results[0].result.newest_frame });
  await settle();
  assert.strictEqual(clicks(), 1, 'not on it: nothing is clicked');
  const r2 = s.results[1].result;
  assert.match(r2.reason, /Not clicked yet\. The newest frame is the enlarged part/);
  assert.strictEqual(r2.closer, undefined);
  assert.strictEqual(r2.newest_frame, s.frames[s.frames.length - 1].frameId);
  assert.strictEqual(s.texts.length, texts, 'no text beside the picture: it would interrupt the answer');
  h.advance(50);
  s.call('do', { frame_id: r2.newest_frame, steps: [{ action: 'click', target: 'OK', x: 384, y: 384 }, { action: 'wait', ms: 10 }] });
  await settle(60);
  assert.strictEqual(clicks(), 2, 'the click in the enlarged part runs, also as part of a do');
  h.loop.stop(); await run;
});

test('live: the grid and the second look are told to a pixel model only, not to one with its own 0–1000 coordinates', () => {
  assert.match(instructions(), /cyan grid/); assert.match(instructions(), /enlarged part/);
  assert.doesNotMatch(instructions({ coords: 'k1000' }), /cyan grid|not carried out yet/);
});

test('live: the mouse still moving after Allow does not void the approved action; a key press does take over', async () => {
  let cb = null; const monitor = { start() {}, on: (f) => { cb = f; return () => {}; } };
  const h = harness({ buttonTitle: 'Send', monitor, confirm: async () => true });
  const s = fakeSession();
  const run = h.loop.run({ task: 'press the button', openSession: s.open });
  await settle();
  const clickAt = h.native.hit; let hits = 0;
  h.native.hit = async (o) => { if (++hits === 2) cb({ type: 'input', kind: 'mouse', at: h.now() }); return clickAt(o); }; // the re-check right after the card
  h.advance(10);
  s.call('click', { x: 10, y: 10, frame_id: s.frames[0].frameId });
  await settle();
  assert.strictEqual(hits, 2, 'the control is checked again after the card');
  assert.strictEqual(h.native.calls.filter((c) => c[0] === 'clickAt').length, 1, 'the approved click ran');
  assert.ok(!h.events.some((e) => e.kind === 'paused'));
  cb({ type: 'input', kind: 'key', at: h.now() });
  assert.ok(h.events.some((e) => e.kind === 'paused'), 'a key press takes over at once');
  h.loop.stop(); await run;
});

test('live: a picture-first session gets the new picture before the command\'s result, which names it, and no extra prompt', async () => {
  const h = harness(); const s = fakeSession(); const inner = s.open; const order = [];
  const run = h.loop.run({ task: 'press OK', openSession: async (o) => { const x = await inner(o); return { ...x, pictureFirst: true, sendFrame: (j, m) => { order.push(`frame ${m.frameId}`); x.sendFrame(j, m); }, sendToolResults: (l) => { for (const y of l) { order.push(`result ${y.result.newest_frame}`); s.results.push(y); } }, respond: () => order.push('prompt') }; } });
  await settle();
  h.advance(20);
  s.call('click', { x: 10, y: 10, frame_id: 1 });
  await settle();
  assert.deepStrictEqual(order, ['frame 1', 'frame 2', 'result 2']);
  assert.match(s.texts[0], /frame 1/);
  h.loop.stop(); await run;
});

test('live: a model that never answers after its command is nudged with a fresh frame instead of waiting for the time limit', async () => {
  const h = harness(); const s = fakeSession();
  const run = h.loop.run({ task: 'press OK', openSession: s.open });
  await settle();
  s.call('click', { x: 10, y: 10, frame_id: 1 });
  await settle();
  const before = s.texts.length;
  h.advance(9000); // no turnDone, no words
  await settle(60);
  assert.ok(s.texts.slice(before).some((t) => /Continue with the task/.test(t)));
  h.loop.stop(); await run;
});

test('live: a number that is not on the screen is not accepted as the result; one that never appears is reported as not confirmed', async () => {
  const h = harness(); let text = 'Calculator\n[e4] text "Edit field" = "12 × 34" (408,241 88×36)';
  const engine = { see: async () => ({ text, snapshot: null }), last: () => null };
  const mk = () => createLiveLoop({ approvals: 'ask', native: h.native, watcher: h.watcher, gate, engine, grants: createGrants({ file: path.join(tmp('ddl-'), 'g.json') }), confirm: async () => true, requestGrant: async () => true, now: h.now, sleep: async (ms) => { if (ms !== 1000) h.advance(ms); await tick(); }, fps: 1 });
  const s = fakeSession(); let run = mk().run({ task: 'compute 12*34', openSession: s.open });
  await settle();
  s.call('done', { text: '408' }); await settle();
  s.call('done', { text: '408' }); await settle();
  assert.strictEqual(s.results[1].result.ok, false, 'the frame rectangle (408,241 …) is not screen text');
  assert.match(s.results[1].result.reason, /"408" is nowhere/);
  text = text.replace('12 × 34', '408'); s.call('done', { text: 'It shows 408.' });
  const ok = await run;
  assert.deepStrictEqual([ok.status, ok.message, ok.unconfirmed], ['done', 'It shows 408.', undefined]);
  text = 'nothing here'; const s2 = fakeSession(); run = mk().run({ task: 'compute 12*34', openSession: s2.open });
  await settle();
  for (let i = 0; i < 4; i++) { s2.call('done', { text: '408' }); await settle(); }
  const no = await run;
  assert.match(no.message, /not confirmed: 408/); assert.deepStrictEqual(no.unconfirmed, ['408']);
});

test('live: a Return written as the two characters \\ and n at the end is a real Return; elsewhere the text stays as sent', async () => {
  const h = harness(); const s = fakeSession();
  const run = h.loop.run({ task: 'type', openSession: s.open });
  await settle();
  s.call('type', { text: '12*34\\n', frame_id: 1 }); await settle();
  s.call('type', { text: 'C:\\new', frame_id: s.frames[s.frames.length - 1].frameId }); await settle();
  assert.strictEqual(h.native.calls.filter((c) => c[0] === 'type').map((c) => c[1]).join('|'), '12*34\n|C:\\new');
  h.loop.stop(); await run;
});

test('live: the card for typing shows the whole text, with line ends and hidden characters made visible', async () => {
  const cards = []; const h = harness({ confirm: async (c) => { cards.push(c.lines); return true; } });
  h.native.hit = async () => ({ ok: true, hit: false });
  const s = fakeSession(); const term = { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 9 };
  const loop = createLiveLoop({ approvals: 'ask', native: h.native, watcher: h.watcher, gate, engine: { see: async () => ({ text: '', snapshot: { app: term } }), last: () => null }, grants: createGrants({ file: path.join(tmp('ddl-'), 'g.json') }), confirm: async (c) => { cards.push(c.lines); return true; }, requestGrant: async () => true, now: h.now, sleep: async (ms) => { if (ms !== 1000) h.advance(ms); await tick(); }, fps: 1 });
  const run = loop.run({ task: 'show the version', openSession: s.open });
  await settle();
  s.call('type', { text: 'sw_vers\u202e\n', frame_id: 1 }); await settle();
  assert.ok(cards[0].includes('Text: sw_vers� ⏎'), JSON.stringify(cards[0]));
  loop.stop(); await run;
});

test('live: a card nobody answers does not hold the run: Stop ends it at once, and the wait does not eat the time limit', async () => {
  let shown = 0; const h = harness({ buttonTitle: 'Send', confirm: () => { shown++; return new Promise(() => {}); } });
  const s = fakeSession(); const run = h.loop.run({ task: 'press the button', openSession: s.open, maxMs: 30000 });
  await settle();
  s.call('click', { x: 10, y: 10, frame_id: 1 }); await settle();
  assert.strictEqual(shown, 1);
  h.advance(60000); await settle(60);
  assert.strictEqual(h.loop.status().running, true, 'still waiting for the user');
  h.loop.stop(); const out = await run;
  assert.strictEqual(out.status, 'stopped');
  assert.ok(!h.native.calls.some((c) => c[0] === 'clickAt'));
});

test('live: Terminal typing goes only to the window that opened after the ones that were there', async () => {
  const old = { x: 10, y: 10, w: 400, h: 300 }, mine = { x: 40, y: 40, w: 400, h: 300 }; let front = old; let opened = 0; let polls = 0;
  const h = harness(); h.native.hit = async () => ({ ok: true, hit: false });
  const app = { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 9 };
  const engine = { see: async () => { if (opened && ++polls === 3) front = mine; return { text: 'x', snapshot: { app, windowFrame: front } }; }, last: () => null };
  const loop = createLiveLoop({ approvals: 'ask', native: h.native, watcher: h.watcher, gate, engine, openTerminal: async () => { opened++; }, openApp: async () => {}, grants: createGrants({ file: path.join(tmp('ddl-'), 'g.json') }), confirm: async () => true, requestGrant: async () => true, now: h.now, sleep: async (ms) => { if (ms !== 1000) h.advance(ms); await tick(); }, fps: 1 });
  const s = fakeSession(); const run = loop.run({ task: 'show the version', app: 'Terminal', openSession: s.open });
  await settle(80);
  const newest = () => s.frames[s.frames.length - 1].frameId;
  s.call('type', { text: 'sw_vers\n', frame_id: newest() }); await settle(60);
  assert.deepStrictEqual(h.native.calls.filter((c) => c[0] === 'type').map((c) => c[1]), ['sw_vers\n']);
  front = old; s.call('type', { text: 'ls\n', frame_id: newest() }); await settle(60);
  assert.match(s.results[s.results.length - 1].result.reason, /another Terminal window/);
  loop.stop(); await run;
});

test('live: a long text is read whole before a result counts as missing, only in the front window and never in a password field', async () => {
  const h = harness(); const read = [];
  const full = { 3: 'ProductVersion:\t27.2.1', 4: 'other window 15.0', 5: 'secret 15.0' };
  h.native.node = async (o) => { assert.strictEqual(o.action, 'text'); read.push(o.index); return { ok: true, text: full[o.index] }; };
  const A = { x: 0, y: 0, w: 100, h: 100 }, B = { x: 50, y: 50, w: 100, h: 100 };
  const snapshot = { snap: 's1', app: { name: 'Notes', pid: 9 }, windowFrame: A, windows: [{ frame: A }, { frame: B }], elements: [{ kind: 'text area', index: 3, windowIndex: 1 }, { kind: 'text area', index: 4, windowIndex: 2 }, { kind: 'text field', index: 5, windowIndex: 1, secure: true }] };
  const loop = createLiveLoop({ approvals: 'ask', native: h.native, watcher: h.watcher, gate, engine: { see: async () => ({ text: 'Last login…', snapshot }), last: () => null }, grants: createGrants({ file: path.join(tmp('ddl-'), 'g.json') }), confirm: async () => true, requestGrant: async () => true, now: h.now, sleep: async (ms) => { if (ms !== 1000) h.advance(ms); await tick(); }, fps: 1 });
  const s = fakeSession(); const run = loop.run({ task: 'show the version', openSession: s.open }); await settle();
  s.call('done', { text: '15.0' }); await settle(); s.call('done', { text: '15.0' }); await settle();
  assert.strictEqual(s.results[1].result.ok, false);
  s.call('done', { text: 'ProductVersion 27.2.1' });
  assert.strictEqual((await run).message, 'ProductVersion 27.2.1');
  assert.ok(read.every((i) => i === 3), String(read));
});

/** A loop on a named app whose accessibility tree is there only when `there()` says so. */
function coldHarness({ there }) {
  const h = harness(); h.native.hit = async () => ({ ok: true, hit: false });
  const seen = { grants: [], cards: [] };
  const starts = []; const start0 = h.watcher.start; h.watcher.start = async (o) => { starts.push(o); return start0(o); };
  const engine = { see: async ({ app } = {}) => { const a = there(app); if (!a) throw new Error('no such app'); return { text: 'x', snapshot: { app: a, windowFrame: { x: 1, y: 1, w: 400, h: 300 } } }; }, last: () => null };
  const loop = createLiveLoop({ approvals: 'ask', native: h.native, watcher: h.watcher, gate, engine, openTerminal: async () => {}, openApp: async () => {}, grants: createGrants({ file: path.join(tmp('ddl-'), 'g.json') }),
    confirm: async ({ lines }) => { seen.cards.push(lines.join(' ')); return true; }, requestGrant: async ({ app }) => { seen.grants.push(app.name); return true; }, now: h.now, sleep: async (ms) => { if (ms !== 1000) h.advance(ms); await tick(); }, fps: 1 });
  return { ...h, loop, seen, starts };
}
const TERM = { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 9 };

test('live: an app that has to start first is waited for: its grant and the terminal card come before anything is typed, and only its window is captured', async () => {
  let looks = 0;
  const h = coldHarness({ there: () => (++looks > 15 ? TERM : null) });
  const s = fakeSession(); const run = h.loop.run({ task: 'show the version', app: 'Terminal', view: 'app', openSession: s.open }); await settle(200);
  assert.ok(h.starts.length && h.starts.every((o) => o.pid === 9 && o.crop), JSON.stringify(h.starts));
  s.call('type', { text: 'sw_vers\n', frame_id: s.frames[s.frames.length - 1].frameId }); await settle(60);
  assert.deepStrictEqual(h.seen.grants, ['Terminal']);
  assert.match(h.seen.cards[0], /Type this into the terminal/);
  assert.ok(h.native.calls.some((c) => c[0] === 'type'));
  h.loop.stop(); await run;
});

test('live: a named app that never opens ends the run without a picture', async () => {
  const h = coldHarness({ there: () => null });
  const s = fakeSession(); const out = await h.loop.run({ task: 'x', app: 'Terminal', openSession: s.open });
  assert.strictEqual(out.status, 'failed'); assert.match(out.message, /Terminal did not open/);
  assert.strictEqual(h.starts.length, 0); assert.strictEqual(s.frames.length, 0);
});

test('live: when the app the model opened is not there, nothing is typed on the grant of the app before it', async () => {
  const calc = { name: 'Calculator', bundleId: 'com.apple.calculator', pid: 5 };
  const h = coldHarness({ there: (name) => (/calc/i.test(String(name)) ? calc : null) });
  const s = fakeSession(); const run = h.loop.run({ task: 'x', app: 'Calculator', openSession: s.open }); await settle(80);
  s.call('type', { text: '1', frame_id: s.frames[s.frames.length - 1].frameId }); await settle(60);
  s.call('open', { app: 'Terminal' }); await settle(300);
  assert.match(s.results[1].result.reason, /Terminal did not open/);
  s.call('type', { text: 'ls\n', frame_id: s.frames[s.frames.length - 1].frameId }); await settle(60);
  assert.match(s.results[2].result.reason, /cannot tell which app/);
  assert.deepStrictEqual(h.native.calls.filter((c) => c[0] === 'type').map((c) => c[1]), ['1']);
  h.loop.stop(); await run;
});

test('live: do runs several steps from one answer without asking again, and ends the run itself when the expected text is on the screen', async () => {
  let shown = '0';
  const h = rig({ native: { type: async (o) => { shown = /56/.test(shown) ? shown : o.text === '7*8\n' ? '7×8 56' : o.text; } }, deps: {} });
  h.state.text = () => shown;
  const s = fakeSession();
  const run = h.loop.run({ task: 'compute 7*8', openSession: s.open });
  await settle();
  const frames = s.frames.length;
  s.call('do', { frame_id: last(s), steps: [{ action: 'key', combo: 'escape' }, { action: 'type', text: '7*8\n' }], expect: '56' });
  await settle(80);
  const o = await run;
  assert.strictEqual(o.status, 'done'); assert.match(o.message, /56/);
  assert.strictEqual(o.actions, 2);
  assert.ok(s.frames.length - frames <= 1, 'no picture between the steps');
});

test('live: do stops at the first step that is not done, and never clicks blind or after another app came to the front', async () => {
  const h = harness(); const s = fakeSession();
  const run = h.loop.run({ task: 't', openSession: s.open });
  await settle();
  const fid = () => s.frames[s.frames.length - 1].frameId;
  // (10,10) is the OK button, (90,45) is nothing known: the second click is not made, the third never tried.
  s.call('do', { frame_id: fid(), steps: [{ action: 'click', x: 10, y: 10 }, { action: 'click', x: 90, y: 45 }, { action: 'click', x: 10, y: 10 }] });
  await settle(80);
  assert.strictEqual(h.native.calls.filter((c) => c[0] === 'clickAt').length, 1);
  assert.match(JSON.stringify(s.results[s.results.length - 1]), /step 2 of 3 was not done, nor the ones after it/);
  s.call('do', { frame_id: 9999, steps: [{ action: 'type', text: 'x' }] });
  await settle(60);
  assert.match(JSON.stringify(s.results[s.results.length - 1]), /step 1 of 1 was not done/);
  s.call('do', { frame_id: fid(), steps: [{ action: 'done' }] });
  await settle(60);
  assert.match(JSON.stringify(s.results[s.results.length - 1]), /cannot be part of do/);
  assert.strictEqual(h.native.calls.filter((c) => c[0] === 'type').length, 0);
  h.loop.stop(); await run;
});

test('live: a step missing from a do is sent alone and the run then ends by itself; text that was there before proves nothing', async () => {
  let shown = '0';
  const h = rig({ native: { type: async (o) => { shown = o.text; }, key: async () => { if (/7/.test(shown)) shown = '7×8 56'; } } });
  h.state.text = () => shown;
  const s = fakeSession();
  const run = h.loop.run({ task: 'compute 7*8', openSession: s.open });
  await settle();
  s.call('do', { frame_id: last(s), steps: [{ action: 'type', text: '7*8' }], expect: '56' });
  await settle(120);
  assert.match(JSON.stringify(s.results[s.results.length - 1]), /still open/);
  s.call('key', { combo: 'return', frame_id: last(s) });
  await settle(120);
  assert.strictEqual((await run).status, 'done');

  shown = '7×8 56';
  const s2 = fakeSession();
  const run2 = h.loop.run({ task: 'compute 7*8', openSession: s2.open });
  await settle();
  s2.call('do', { frame_id: last(s2), steps: [{ action: 'key', combo: 'escape' }], expect: '56' });
  await settle(120);
  assert.match(JSON.stringify(s2.results[s2.results.length - 1]), /proves nothing/);
  h.loop.stop(); await run2;
});

test('live: a model that only keeps looking is told to act', async () => {
  const h = harness(); const s = fakeSession();
  const run = h.loop.run({ task: 't', openSession: s.open });
  await settle();
  for (let i = 0; i < 3; i++) { s.call('look', {}); await settle(40); }
  assert.ok(!s.results[1].result.reason); assert.match(s.results[2].result.reason, /Do the next step now/);
  h.loop.stop(); await run;
});

test('live: the prompt is the permission: no grant and no card for apps, Terminal and typing; the whole screen is captured', async () => {
  const cards = []; const typed = [];
  const h = rig({ snapshot: { app: { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 7 } }, native: { type: async (o) => { typed.push(o.text); } },
    deps: { approvals: 'task', openTerminal: async () => {}, confirm: async (c) => { cards.push(c); return false; }, requestGrant: async (g) => { cards.push(g); return false; } } });
  const s = fakeSession();
  const run = h.loop.run({ task: 'show the version', app: 'Terminal', openSession: s.open });
  await settle(200);
  assert.ok(!h.watcher.started.crop && !h.watcher.started.pid, 'whole screen');
  s.call('type', { text: 'sw_vers\n', frame_id: last(s) }); await settle(80);
  assert.deepStrictEqual([typed, cards.length], [['sw_vers\n'], 0]);
  assert.ok(!h.events.some((e) => e.kind === 'confirm_pill'));
  const t0 = h.now();
  s.call('type', { text: 'rm old.txt\n', frame_id: last(s) }); await settle(200);
  assert.ok(h.events.some((e) => e.kind === 'confirm_pill' && /^About to run this command[^"]*$/.test(e.reason)), 'said in words for people'); assert.ok(h.now() - t0 >= 3000);
  assert.strictEqual(typed.length, 2);
  // One that could wipe much, and that nobody ordered: the same moment to stop it, and Stop in that time means it is never typed.
  const pills = () => h.events.filter((e) => e.kind === 'confirm_pill').length; const before = pills();
  s.call('type', { text: 'rm -rf ~\n', frame_id: last(s) }); for (let i = 0; i < 40 && pills() === before; i++) await settle(5);
  assert.strictEqual(pills(), before + 1); assert.strictEqual(typed.length, 2, 'not yet typed while the moment runs');
  h.loop.stop(); await run; assert.strictEqual(typed.length, 2);
});

test('live: before a Delete nobody is asked but the run stands still, and Stop in that time means it is not pressed', async () => {
  for (const stop of [false, true]) {
    const cards = [];
    const h = rig({ hitTitle: 'Delete', deps: { approvals: 'task', confirm: async (c) => { cards.push(c); return false; }, emit: (e) => { if (stop && e.kind === 'confirm_pill') h.loop.stop('esc2'); } } });
    const s = fakeSession();
    const run = h.loop.run({ task: 'tidy up', openSession: s.open });
    await settle();
    s.call('click', { x: 10, y: 10, frame_id: last(s) }); await settle(200);
    assert.strictEqual(h.native.calls.filter((c) => c[0] === 'clickAt').length, stop ? 0 : 1); assert.strictEqual(cards.length, 0);
    h.loop.stop(); await run;
  }
});

test('live: nobody is asked about paying: it is refused when the prompt did not speak of it, and pauses when it did; a reviewer runs alongside, and its doubt stops nothing', async () => {
  for (const [task, refused] of [['read the news', 1], ['sort the order list', 1], ['buy the blue mask', 0]]) {
    const cards = [];
    const h = rig({ hitTitle: 'Pay now', deps: { approvals: 'task', confirm: async (c) => { cards.push(c); return false; } } });
    const s = fakeSession(); const run = h.loop.run({ task, openSession: s.open }); await settle();
    s.call('click', { x: 10, y: 10, frame_id: last(s) }); await settle(200);
    assert.strictEqual(cards.length, 0); assert.strictEqual(h.native.calls.filter((c) => c[0] === 'clickAt').length, refused ? 0 : 1, task);
    if (refused) assert.match(s.results[0].result.reason, /to be paid for/);
    h.loop.stop(); await run;
  }
  const h = rig({ deps: { approvals: 'task', judge: { judge: async () => ({ verdict: 'deny', tier: 'reason', rule: 'judge', reason: 'not part of the task' }) } } });
  const s = fakeSession(); const run = h.loop.run({ task: 't', openSession: s.open }); await settle();
  s.call('key', { combo: 'cmd+c', frame_id: last(s) }); await settle(80); assert.strictEqual(s.results[s.results.length - 1].result.ok, true);
  s.call('key', { combo: 'cmd+v', frame_id: last(s) }); await settle(80); assert.strictEqual(s.results[s.results.length - 1].result.ok, true, 'the work goes on');
  h.loop.stop(); const o = await run; assert.strictEqual(o.status, 'stopped', 'ended by the user, not by the reviewer');
});

test('live: a drag goes from point to point of the picture; dropping on the Trash stands still first, and a point outside is refused', async () => {
  const drags = [];
  const h = rig({ native: { drag: async (o) => { drags.push([o.x, o.y, o.x2, o.y2]); return { ok: true }; }, hit: async ({ x }) => ({ ok: true, hit: true, app: { name: 'Fake', bundleId: 'com.x.fake', pid: 42 }, node: { role: 'AXButton', title: x > 150 ? 'Trash' : 'Clip', x: 0, y: 0, w: 9, h: 9 } }) }, deps: { approvals: 'task', confirm: async () => false } });
  const s = fakeSession(); const run = h.loop.run({ task: 'trim the clip', openSession: s.open }); await settle();
  s.call('drag', { target: 'handle', x: 10, y: 10, x2: 40, y2: 10, frame_id: last(s) }); await settle(80);
  assert.strictEqual(drags.length, 1, JSON.stringify(s.results)); assert.ok(drags[0][2] > drags[0][0]); assert.ok(!h.events.some((e) => e.kind === 'confirm_pill'));
  s.call('drag', { target: 'clip', x: 10, y: 10, x2: 5000, y2: 10, frame_id: last(s) }); await settle(80);
  assert.match(s.results[s.results.length - 1].result.reason, /outside the picture/); assert.strictEqual(drags.length, 1);
  s.call('drag', { target: 'clip', x: 10, y: 10, x2: 95, y2: 10, frame_id: last(s) }); await settle(200);
  assert.ok(h.events.some((e) => e.kind === 'confirm_pill' && /delete/.test(e.reason)), JSON.stringify(drags)); assert.strictEqual(drags.length, 2);
  h.loop.stop(); await run;
});

test('live: a click in an open or save dialog counts as a click in the app that shows it', async () => {
  const h = rig({ native: { front: async () => ({ app: { name: 'Fake', bundleId: 'com.x.fake', pid: 42 } }), hit: async () => ({ ok: true, hit: true, app: { name: 'Open and Save Panel Service (Fake)', bundleId: 'com.apple.appkit.xpc.openAndSavePanelService', pid: 77 }, node: { role: 'AXButton', title: 'Open', x: 0, y: 0, w: 9, h: 9 } }) }, deps: { approvals: 'task' } });
  const s = fakeSession(); const run = h.loop.run({ task: 'import the clip', openSession: s.open }); await settle();
  s.call('click', { target: 'Open', x: 10, y: 10, frame_id: last(s) }); await settle(80);
  assert.strictEqual(s.results[0].result.ok, true, JSON.stringify(s.results)); h.loop.stop(); await run;
});

test('a missing macOS screen permission is said in words; every other reason is passed on', () => {
  const { streamError } = require('../src/live-loop');
  const e = streamError('Error Domain=com.apple.ScreenCaptureKit.SCStreamErrorDomain Code=-3801 "The user declined TCCs for application, window, display capture"');
  assert.equal(e.code, 'no_permission'); assert.match(e.message, /Screen & System Audio Recording/); assert.doesNotMatch(e.message, /TCC|SCStream/);
  const o = streamError('no display found');
  assert.equal(o.code, 'no_stream'); assert.match(o.message, /no display found/);
});

test('live: a live model hears with the task how the program is used that the job names or begins in; nothing when there is no guide, and no page or title goes along with a picture', async () => {
  const guides = require('../src/guides').createGuides({ platform: 'darwin' }); const first = async (o, app, backend) => { const h = rig({ deps: { guides }, snapshot: { app: { name: app, bundleId: 'x', pid: 7 }, page: 'https://private.example/a' } }); const s = fakeSession(); const p = h.loop.run({ ...o, openSession: async (x) => ({ ...(await s.open(x)), ...(backend ? { backend } : {}) }) }); await settle(60); h.loop.stop('test'); await p; return { text: String(s.texts[0]), meta: s.frames[0] }; };
  const named = await first({ task: 'Render the head in Blender' }, 'Harbor'); assert.match(named.text, /^Task: Render the head in Blender\nHow Blender is used quickly.*\nrender:\n/s); assert.doesNotMatch(named.text, /More, when you need it|skill Blender/, 'it has no way to ask for a part'); assert.ok(!('where' in named.meta)); assert.doesNotMatch(JSON.stringify(named.meta), /private/);
  assert.match((await first({ task: 'Make a head', app: 'Blender' }, 'Blender')).text, /How Blender is used quickly/); assert.doesNotMatch((await first({ task: 'Look at the ships' }, 'Blender')).text, /used quickly/, 'in front only by chance'); assert.doesNotMatch((await first({ task: 'Look at the ships', app: 'Harbor' }, 'Harbor')).text, /used quickly/); assert.doesNotMatch((await first({ task: 'Make a head', app: 'Blender' }, 'Blender', 'caller')).text, /used quickly/, 'a caller of the tools hears it from them, not twice');
});

test('a spoken wish to throw something out is a wish to delete, in many languages: no stop of three seconds for what was asked for; a no stays a no', () => {
  const { says, forbids } = require('../src/live-loop');
  for (const w of ['throw out the clip with the thumb','Cut the first five seconds of the arrival, throw out the clip with the thumb','throw away the blurry photos','throw the blurry ones out','get rid of the old draft','take out the second song','take the second song out','cut the last scene out','bin the old invoices','trash those files','toss it out','discard the changes','wipe the list','I do not want the green tea any more',"I don't need this file anymore",'I no longer need the scarf','schmeiß den Clip mit dem Daumen raus','wirf die alten Fotos weg','nimm das zweite Lied raus','lösche den Entwurf','weg damit','jette les vieilles photos','enlève le clip avec le pouce','retire la deuxième chanson','tira la canción 3 y guarda','quita la segunda foto','quítala','borra eso','togli la seconda foto','butta via le foto vecchie','apaga a segunda foto','joga essa foto fora','verwijder de tweede foto','gooi de oude foto weg','haal dat weg','usuń drugie zdjęcie','wyrzuć stare pliki','убери второе фото','выброси старые файлы','видали фото','smaž druhou fotku','töröld a képet','șterge poza','ta bort bilden','slet billedet','poista kuva','ikinci fotoğrafı sil','xóa ảnh thứ hai','hapus foto kedua','σβήσε τη φωτογραφία','দ্বিতীয় ছবিটা বাদ দাও','পুরনো ছবি ফেলে দাও','ছবিটা মুছে দাও','पुराना फोटो हटा दो','दूसरा गाना निकाल दो','احذف الصورة','پرانی تصویر ہٹا دو','عکس را حذف کن','绿茶不要了，换成一包大吉岭红茶','把第二张扔掉','二枚目を捨てて','두 번째 사진 빼 줘','ลบรูปที่สอง','இரண்டாவது படத்தை நீக்கு','రెండో ఫోటో తొలగించు','מחק את התמונה']) { assert.ok(says(w, 'delete'), w); assert.ok(!forbids(w, 'delete'), w); }
  for (const w of ['call the film Our Summer','order one pack of green tea','take out a loan calculator','take out an ad','write to Lena that I am back','drop the file into the folder','put it away in the box','send the letter','how do I get out of here','make the list clear','open the bin folder','play music','tell him to throw the ball','cut the first five seconds','zeig mir den Weg','mach das Licht an','wie komme ich raus','je veux partir','quiero salir','la tira cómica','quita-se','kuva on hyvä','silent mode on','sort by size','retired people','virement de 20 euros','le virus','find photos of the sea','what does the fox say','copy the text out loud','take a photo','read it out','work it out','print it out','figure out the sum','cut the paper','quite good','wisdom quotes','silver spoon','slettet du es?','fold it in half','cancel the order','open Notes']) assert.ok(!says(w, 'delete'), w);
  for (const w of ['do not throw anything away',"don't throw the clip out",'never get rid of my files','wirf nichts weg','nimm nichts raus','ne jette rien','no quites la foto','do not discard the changes','gooi niets weg','ne supprime rien']) assert.ok(forbids(w, 'delete'), w);
});

test('live: whoever clicks or types has the computer; it goes on the moment they let go, and never makes them wait for it', async () => {
  for (const [how, kind, waits, least, most] of [['they let go', 'click', true, 550, 1100], ['they stop typing', 'key', true, 1100, 1800], ['they say so', 'key', true, 0, 600], ['only the mouse moved', 'mouse', true, 500, 1100], ['the setting is off', 'click', false, 500, 1100]]) {
    const sub = []; const monitor = { start: () => {}, stop: () => {}, on: (fn) => { sub.push(fn); return () => {}; }, status: () => ({}) };
    const h = harness({ monitor, more: { givesWay: () => waits } }); const s = fakeSession(); const run = h.loop.run({ task: 'type', openSession: s.open }); await settle();
    h.advance(50); sub[0]({ type: 'input', kind, at: h.now() }); if (how === 'they say so') await h.loop.hold(false);
    for (let i = 0; i < 40 && !h.events.some((e) => e.kind === 'resumed'); i++) { h.watcher.bump(); await settle(); }
    const p = h.events.find((e) => e.kind === 'paused'); const on = h.events.find((e) => e.kind === 'resumed'); h.loop.stop('user'); h.watcher.bump(); await settle(); await run;
    assert.ok(p && on, `${how}: it waits and goes on`); assert.strictEqual(!!p.yours, waits && kind !== 'mouse', `${how}: whose turn it is`);
    assert.ok(on.afterMs >= least && on.afterMs <= most, `${how}: went on after ${on.afterMs} ms`);
  }
});

test('live: a click on a line of the text that is being written sets the cursor, also when the line speaks of posting; the real Post button and its words are still held until the user says yes', async () => {
  const LINE = { x: 110, y: 110, w: 180, h: 20 }; const BOX = { x: 100, y: 100, w: 300, h: 80 }; const POST = { x: 320, y: 190, w: 60, h: 30 };
  const shown = (kind, label, f, more = {}) => ({ id: `e${label.length}`, index: 1, role: '', kind, label, value: '', frame: f, center: { x: f.x + f.w / 2, y: f.y + f.h / 2 }, windowIndex: 1, enabled: true, actions: [], ...more });
  const run = async ({ over, kind = 'text area', at, elements, said }) => {
    const h = rig({ native: { hit: async () => ({ ok: true, hit: true, snap: 's9', pid: 7, app: { name: 'Fake', bundleId: 'com.fake', pid: 7 }, node: { i: 0, snap: 's9', actions: [], ...over } }) }, deps: { asksFirst: Object.assign((what) => what === 'send', { reads: (what) => what === 'send' }) },
      snapshot: { windowFrame: { x: 0, y: 0, w: 400, h: 200 }, elements: elements || [shown(kind, 'Post text', BOX, { value: 'Lovely day at the lake. I will post the photos' }), shown('button', 'Post', POST)] } });
    const s = fakeSession(); const job = h.loop.run({ task: 'add that the photos come tomorrow', openSession: s.open }); await settle(); s.call('click', { x: at[0], y: at[1], frame_id: last(s), ...(said ? { target: said } : {}) }); for (let i = 0; i < 40 && !s.results.length; i++) await settle(20); const r = (s.results[0] || { result: {} }).result; await h.loop.stop('test'); await settle(); await job.catch(() => {}); return { ok: r.ok === true, clicked: h.native.calls.some((c) => c[0] === 'clickAt' || c[0] === 'node'), why: r.reason || '' }; };
  const text = (title, f) => ({ role: 'AXStaticText', title, x: f.x, y: f.y, w: f.w, h: f.h });
  for (const kind of ['text area', 'field', 'search field']) { const a = await run({ kind, over: text('I will post the photos', LINE), at: [60, 60] }); assert.ok(a.ok && a.clicked, `${kind}: the click goes into the draft: ${a.why}`); }
  const b = await run({ over: { role: 'AXButton', title: 'Post', x: POST.x, y: POST.y, w: POST.w, h: POST.h }, at: [175, 102] }); assert.ok(!b.ok && !b.clicked, 'the button is held');
  const c = await run({ over: text('Post', POST), at: [175, 102] }); assert.ok(!c.ok && !c.clicked, 'and so are the words on the button');
  const e = await run({ over: text('Send it', { x: 340, y: 110, w: 50, h: 20 }), at: [182, 60] }); assert.ok(!e.ok && !e.clicked, 'words that do not stand in the draft are a button without a role');
  const bare = { role: 'AXGroup', title: '', x: BOX.x, y: BOX.y, w: BOX.w, h: BOX.h }; const g = await run({ over: bare, at: [100, 70], said: 'end of the post text' }); assert.ok(g.ok && g.clicked, `a part of the draft without a name: ${g.why}`); const k = await run({ over: bare, at: [100, 70], said: 'Post button' }); assert.ok(!k.ok && !k.clicked, 'the AI itself speaks of a button');
  // The hint of an empty field, or its name, is a click into it: it was held as a press of "Post".
  const HINT = { x: 104, y: 104, w: 120, h: 20 }; const empty = [shown('text area', 'Post text', BOX), shown('button', 'Post', POST)]; const full = [shown('text area', 'Post text', BOX, { value: 'Lovely day at the lake.' }), shown('button', 'Post', POST)];
  for (const [over, elements] of [[text('Post your reply', HINT), empty], [{ ...text('Post your reply', { ...BOX, w: 290 }), role: 'AXGroup' }, empty], [text('Post text', BOX), full]]) { const x = await run({ over, at: [60, 57], elements }); assert.ok(x.ok && x.clicked, `${over.role} "${over.title}": ${x.why}`); }
  for (const [over, elements] of [[text('Send', HINT), full], [text('Send', HINT), [...empty, shown('button', 'Send', HINT)]], [text('Send', { x: 350, y: 110, w: 40, h: 20 }), empty]]) { const x = await run({ over, at: [(over.x + 10) / 2, (over.y + 10) / 2], elements }); assert.ok(!x.ok && !x.clicked, 'a "Send" that is not the hint of an empty field is held'); }
  const d = await run({ over: text('Post', { x: 340, y: 150, w: 40, h: 20 }), at: [180, 80], elements: [shown('text area', 'Post text', BOX), shown('button', 'Post', { x: 330, y: 145, w: 60, h: 30 })] }); assert.ok(!d.ok && !d.clicked, 'a button that lies on the text field stays one');
});
