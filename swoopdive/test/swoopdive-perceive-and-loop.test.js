'use strict';
require('./helpers/seal');
// SwoopDive perception (change gating, password masking and frame hold) and the agent loop
// (see → plan → act → settle, the approval card, per-app grants, the user-priority interrupt,
// Background mode's per-process posting and the audit trail). Everything native is a fake.
const test = require('node:test');
const assert = require('node:assert');
const { PNG } = require('pngjs');
const { createPerceiver, lumaGrid, gridDelta, maskPng } = require('../src/perceive');
const { createSwoopDive } = require('../src/grounding');
const { createLoop } = require('../src/loop');
const gate = require('../src/gate');
const { createGrants } = require('../src/grants');
const { createModel } = require('../src/model');
const { createVoice } = require('../src/voice');

function png(w, h, fill, patch = null) {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) { p.data[i * 4] = fill; p.data[i * 4 + 1] = fill; p.data[i * 4 + 2] = fill; p.data[i * 4 + 3] = 255; }
  if (patch) for (let y = patch.y; y < patch.y + patch.h; y++) for (let x = patch.x; x < patch.x + patch.w; x++) { const i = (y * w + x) * 4; p.data[i] = p.data[i + 1] = p.data[i + 2] = patch.v; }
  return PNG.sync.write(p);
}

test('perceive: the luma grid sees a real change and ignores noise; masking blacks out a frame', () => {
  const a = lumaGrid(png(320, 180, 200));
  const b = lumaGrid(png(320, 180, 200, { x: 0, y: 0, w: 160, h: 90, v: 20 }));
  const c = lumaGrid(png(320, 180, 205));
  assert.strictEqual(a.length, 32 * 18);
  assert.ok(gridDelta(a, b) >= 100, 'a quarter of the screen changed');
  assert.strictEqual(gridDelta(a, c), 0, 'a 5-step brightness shift is noise');
  const masked = PNG.sync.read(maskPng(png(100, 50, 200), [{ x: 10, y: 10, w: 20, h: 10 }]));
  const at = (x, y) => masked.data[(y * 100 + x) * 4];
  assert.strictEqual(at(15, 15), 0);
  assert.strictEqual(at(50, 40), 200);
});

function fakeTree(nodes, app = { name: 'Fake', bundleId: 'com.fake', pid: 42 }) {
  return { ok: true, snap: 's' + Math.random().toString(36).slice(2, 6), app, focusedWindow: 'Main', inspected: nodes.length, elapsedMs: 1,
    nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Main', x: 0, y: 0, w: 800, h: 600 }, ...nodes.map((n, k) => ({ i: k + 1, p: 0, d: 1, actions: ['Press'], enabled: true, ...n }))] };
}

function fakeNative(state) {
  const calls = [];
  const native = {
    calls,
    tree: async () => fakeTree(state.nodes(), state.app),
    node: async (a) => { calls.push(['node', a]); return { ok: true, via: 'ax-action', action: 'AXPress', item: {} }; },
    clickAt: async (a) => { calls.push(['click', a]); return { ok: true }; },
    type: async (a) => { calls.push(['type', a]); return { ok: true }; },
    key: async (a) => { calls.push(['key', a]); return { ok: true }; },
    scroll: async (a) => { calls.push(['scroll', a]); return { ok: true }; },
    move: async (a) => { calls.push(['move', a]); return { ok: true }; },
    activity: async () => state.activity(),
  };
  return native;
}

function harness({ nodes, app, replies, activity = () => ({ userInput: false, mouseIdleMs: 9999, keyIdleMs: 9999, clickIdleMs: 9999 }), confirm = async () => true, requestGrant = async () => true, capture = null }) {
  const state = { nodes: typeof nodes === 'function' ? nodes : () => nodes, app, activity };
  const native = fakeNative(state);
  const engine = createSwoopDive({ native, staleMs: 0 });
  const perceiver = createPerceiver({ engine, capture, sleep: async () => {} });
  const audit = [];
  const events = [];
  const hudLabels = [];
  let turn = 0;
  const plan = async ({ onDelta }) => { const r = replies[Math.min(turn, replies.length - 1)]; turn++; for (const chunk of r.match(/[^]{1,7}/g) || []) onDelta(chunk); return r; };
  const loop = createLoop({ engine, perceiver, native, plan, gate, grants: createGrants({ file: require('path').join(require('os').tmpdir(), 'dd-loop-' + process.pid + Math.random() + '.json') }), confirm, requestGrant,
    hud: { label: (t) => hudLabels.push(t), marks: () => {}, clear: () => {} }, audit: (e) => audit.push(e), emit: (e) => events.push(e), sleep: async () => {}, pollMs: 1, resumeAfterMs: 50, pauseGraceMs: 0 });
  return { loop, native, audit, events, hudLabels, state };
}

test('loop: see → plan → press by id in Background mode posts to the app\'s pid; done ends with an audit trail', async () => {
  const h = harness({ nodes: [{ role: 'AXButton', title: 'Save', x: 10, y: 10, w: 60, h: 24 }], replies: ['press e1\n', 'done "saved"\n'] });
  const r = await h.loop.run({ task: 'save the document', mode: 'background', maxTurns: 5 });
  assert.strictEqual(r.status, 'done');
  assert.strictEqual(r.message, 'saved');
  assert.strictEqual(r.turns, 2);
  assert.strictEqual(r.actions, 1);
  const node = h.native.calls.find((c) => c[0] === 'node');
  assert.ok(node, 'the press went through the AX action');
  // Round 21 (hunt 59): every executed action is in the ledger before it runs (allowed actions left none).
  assert.deepStrictEqual(h.audit.map((a) => a.action + ':' + a.decision), ['run:started', 'grant:granted', 'press e1:allowed', 'run:done']);
  assert.ok(h.events.some((e) => e.kind === 'turn'));
  assert.ok(h.events.some((e) => e.kind === 'action' && /press e1/.test(e.command)));
});

test('loop: a bare-coordinate click and typed text carry the pid in Background mode and not in Drive mode', async () => {
  for (const mode of ['background', 'drive']) {
    const h = harness({ nodes: [{ role: 'AXTextField', title: 'Name', x: 10, y: 10, w: 160, h: 24, actions: [] }], replies: ['click 300 300\ntype "hello"\n', 'done "x"\n'] });
    const r = await h.loop.run({ task: 't', mode });
    assert.strictEqual(r.status, 'done', mode);
    const click = h.native.calls.find((c) => c[0] === 'click')[1];
    const type = h.native.calls.find((c) => c[0] === 'type')[1];
    if (mode === 'background') { assert.strictEqual(click.pid, 42); assert.strictEqual(type.pid, 42); } else { assert.strictEqual(click.pid, undefined); assert.strictEqual(type.pid, undefined); }
  }
});

test('loop: a destructive control asks through the approval card; a decline is fed back and audited', async () => {
  const asked = [];
  const h = harness({ nodes: [{ role: 'AXButton', title: 'Empty Trash', x: 10, y: 10, w: 90, h: 24 }], replies: ['press e1\n', 'done "gave up"\n'], confirm: async (o) => { asked.push(o); return false; } });
  const r = await h.loop.run({ task: 'empty the trash' });
  assert.strictEqual(r.status, 'done');
  assert.strictEqual(asked.length, 1);
  assert.match(asked[0].lines.join('\n'), /Empty Trash/);
  assert.strictEqual(asked[0].category, 'delete');
  assert.ok(!h.native.calls.some((c) => c[0] === 'node'), 'nothing was pressed');
  assert.ok(h.audit.some((a) => a.decision === 'declined' && a.detail.rule === 'floor-delete'));
  assert.ok(h.hudLabels.includes('Waiting for your approval'));
});

test('loop: a password field is typed into; the image is held while it has focus', async () => {
  let shots = 0;
  const h = harness({ nodes: [{ role: 'AXSecureTextField', title: 'Password', x: 10, y: 10, w: 160, h: 24, focused: true, actions: [] }], replies: ['type e1 "secret"\n', 'done "signed in"\n'], capture: async () => { shots++; return { png: png(64, 64, 100), width: 64, height: 64 }; } });
  const r = await h.loop.run({ task: 'log in', withImage: true });
  assert.strictEqual(r.status, 'done');
  assert.strictEqual(shots, 0, 'no screenshot while a password field has focus');
  assert.ok(h.native.calls.some((c) => c[0] === 'type' && String(c[1].text || '').includes('secret')));
  assert.ok(!h.audit.some((a) => a.decision === 'handover'));
});

test('loop: without a per-app grant nothing runs; the run ends as denied', async () => {
  const h = harness({ nodes: [{ role: 'AXButton', title: 'OK', x: 10, y: 10, w: 60, h: 24 }], replies: ['press e1\n'], requestGrant: async () => false });
  const r = await h.loop.run({ task: 't' });
  assert.strictEqual(r.status, 'denied');
  assert.ok(!h.native.calls.some((c) => c[0] === 'node'));
  assert.ok(h.audit.some((a) => a.action === 'grant' && a.decision === 'denied'));
});

test('loop: the user moving the mouse pauses the run at once; it resumes once they are idle (Background mode)', async () => {
  let probes = 0;
  const h = harness({ nodes: [{ role: 'AXButton', title: 'OK', x: 10, y: 10, w: 60, h: 24 }], replies: ['press e1\n', 'done "ok"\n'],
    activity: () => { probes++; return probes === 2 ? { userInput: true, pointerMoved: true, mouseIdleMs: 5, keyIdleMs: 9999 } : { userInput: false, mouseIdleMs: 9999, keyIdleMs: 9999, clickIdleMs: 9999 }; } });
  const r = await h.loop.run({ task: 't', mode: 'background' });
  assert.strictEqual(r.status, 'done');
  assert.strictEqual(r.interrupts, 1);
  assert.ok(h.events.some((e) => e.kind === 'paused' && /mouse/.test(e.reason)));
  assert.ok(h.events.some((e) => e.kind === 'resumed'));
  assert.ok(h.hudLabels.some((l) => /^Paused: you moved/.test(l)));
  assert.ok(h.audit.some((a) => a.action === 'pause'));
});

test('loop: stop() ends a run that is waiting on the model; ids from a stale view are not run', async () => {
  const h = harness({ nodes: [{ role: 'AXButton', title: 'A', x: 10, y: 10, w: 60, h: 24 }, { role: 'AXButton', title: 'B', x: 10, y: 50, w: 60, h: 24 }], replies: ['press e1\npress e2\n'] });
  // After the first press the view changes completely: e2 no longer resolves.
  const origNode = h.native.node;
  h.native.node = async (a) => { h.state.nodes = () => [{ role: 'AXButton', title: 'Zed', x: 300, y: 300, w: 60, h: 24 }]; return origNode(a); };
  const r = await h.loop.run({ task: 't', maxTurns: 1 });
  assert.strictEqual(r.status, 'max_turns');
  assert.strictEqual(h.native.calls.filter((c) => c[0] === 'node').length, 1, 'e2 was not pressed after the view changed');
  // And a plain stop.
  let release;
  const h2 = harness({ nodes: [{ role: 'AXButton', title: 'A', x: 10, y: 10, w: 60, h: 24 }], replies: ['press e1\n'] });
  const slow = createLoop({ engine: createSwoopDive({ native: h2.native, staleMs: 0 }), perceiver: createPerceiver({ engine: createSwoopDive({ native: h2.native, staleMs: 0 }), sleep: async () => {} }), native: h2.native,
    plan: ({ signal }) => new Promise((res, rej) => { release = () => res(''); signal.addEventListener('abort', () => rej(new Error('aborted'))); }), gate, grants: createGrants({ file: require('path').join(require('os').tmpdir(), 'dd-x' + Math.random() + '.json') }), confirm: async () => true, requestGrant: async () => true, sleep: async () => {}, pollMs: 1 });
  const run = slow.run({ task: 't' });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(slow.status().running, true);
  assert.strictEqual(slow.stop('test'), true);
  const out = await run;
  assert.strictEqual(out.status, 'stopped');
  assert.match(out.message, /test/);
  if (release) release();
});

test('model: the planner streams through the provider interface; no provider is a clear error; decide asks the fast provider first', async () => {
  const seen = [];
  const provider = { id: 'p1', complete: async ({ messages, onDelta }) => { seen.push({ n: messages.length }); onDelta('press '); onDelta('e1\n'); return { text: 'press e1\n', toolCalls: [] }; } };
  const m = createModel({ provider });
  let got = '';
  const full = await m.plan({ messages: [{ role: 'user', content: 'x' }], onDelta: (d) => { got += d; } });
  assert.strictEqual(got, 'press e1\n');
  assert.strictEqual(full, 'press e1\n');
  assert.strictEqual(seen[0].n, 1);
  assert.throws(() => createModel({ provider: null }), /No model is configured/);
  const fast = { id: 'tiny', complete: async () => ({ text: '{"risk":"low"}', toolCalls: [] }), decide: async ({ user }) => ({ ok: true, user }) };
  const t = createModel({ provider, fastProvider: fast });
  assert.deepStrictEqual(await t.decide({ system: 's', user: 'u' }), { ok: true, user: 'u' }, 'the fast provider\'s own decide answers');
  const t2 = createModel({ provider: { id: 'p', complete: async () => ({ text: '```json\n{"verdict":"allow"}\n```', toolCalls: [] }) } });
  assert.deepStrictEqual(await t2.decide({ system: 's', user: 'u' }), { verdict: 'allow' }, 'fenced JSON from the main model is parsed');
});

test('voice: the push-to-talk hotkey toggles listening and broadcasts; a taken key is reported', () => {
  const reg = new Map();
  const sent = [];
  const gs = { register: (acc, cb) => { if (acc === 'Taken') return false; reg.set(acc, cb); return true; }, unregister: (acc) => reg.delete(acc) };
  const v = createVoice({ globalShortcut: gs, broadcast: (e) => sent.push(e) });
  // Round 21 (hunt 59): only a modifier chord can be the global key (a bare key was swallowed system-wide).
  assert.deepStrictEqual(v.enablePtt('Control+Alt+K'), { ok: true, accelerator: 'Control+Alt+K' });
  gs.register = ((orig) => (acc, cb) => (acc === 'Control+Shift+K' ? false : orig(acc, cb)))(gs.register);
  assert.deepStrictEqual(v.enablePtt('Control+Shift+K'), { ok: false, error: 'Control+Shift+K is taken by another app' });
  assert.strictEqual(v.enablePtt('Escape').ok, false);
  assert.deepStrictEqual(v.enablePtt(), { ok: true, accelerator: 'Control+Space' });
  reg.get('Control+Space')();
  assert.deepStrictEqual(sent[0], { type: 'swoopdive-ptt', listening: true, accelerator: 'Control+Space' });
  reg.get('Control+Space')();
  assert.strictEqual(sent[1].listening, false);
  assert.strictEqual(v.status().ptt, true);
  v.disablePtt();
  assert.strictEqual(reg.size, 0);
  assert.strictEqual(v.status().ptt, false);
});

test('loop: the target app is pinned, so a card or another window in front never swaps the view', async () => {
  const seen = [];
  const nodes = [{ role: 'AXButton', title: 'OK', x: 10, y: 10, w: 60, h: 24 }];
  const h = harness({ nodes, replies: ['press e1\n', 'done "ok"\n'] });
  const origTree = h.native.tree;
  // Without an `app`, the helper answers with whatever is in front: here Akron's own window.
  h.native.tree = async (a) => { seen.push(a && a.app); if (!a || !a.app) return fakeTree([{ role: 'AXButton', title: 'Akron thing', x: 1, y: 1, w: 9, h: 9 }], { name: 'Electron', bundleId: 'com.github.Electron', pid: 1 }); return origTree(a); };
  const r = await h.loop.run({ task: 't', app: 'Fake' });
  assert.strictEqual(r.status, 'done');
  assert.ok(seen.length >= 3);
  assert.ok(seen.every((a) => a === 'Fake' || a === 'com.fake'), `every look named the target: ${JSON.stringify(seen)}`);
  // The first view may look more than once before it settles (how many depends on what earlier views left cached),
  // all by the named app; from the first look by bundle id on, every look stays pinned to it.
  const firstPinned = seen.indexOf('com.fake');
  assert.ok(firstPinned >= 1, `the run pinned the bundle id after its first view: ${JSON.stringify(seen)}`);
  assert.ok(seen.slice(0, firstPinned).every((a) => a === 'Fake'), 'before the pin, looks name the app the run asked for');
  assert.ok(seen.slice(firstPinned).every((a) => a === 'com.fake'), 'after the first view the pin is the bundle id');
});

test('labels: press "Label" resolves to the element and goes through the gate; twins are reported back; an unknown label is feedback', async () => {
  const { createLoop } = require('../src/loop');
  const { createSwoopDive } = require('../src/grounding');
  const { createPerceiver } = require('../src/perceive');
  const gate = require('../src/gate');
  const { createGrants } = require('../src/grants');
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const nodes = [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'W', x: 0, y: 0, w: 300, h: 300 },
    { i: 1, p: 0, d: 1, role: 'AXButton', title: '9', x: 10, y: 10, w: 20, h: 20, actions: ['AXPress'] },
    { i: 2, p: 0, d: 1, role: 'AXButton', title: 'Delete', x: 40, y: 10, w: 20, h: 20, actions: ['AXPress'] },
    { i: 3, p: 0, d: 1, role: 'AXButton', title: 'Twin', x: 70, y: 10, w: 20, h: 20, actions: ['AXPress'] },
    { i: 4, p: 0, d: 1, role: 'AXButton', title: 'Twin', x: 100, y: 10, w: 20, h: 20, actions: ['AXPress'] }];
  const pressed = [];
  const native = { tree: async () => ({ ok: true, snap: 's1', app: { name: 'Calc', bundleId: 'com.calc', pid: 5 }, focusedWindow: 'W', nodes }), node: async (o) => { if (o.action === 'press') pressed.push(o.index); return { ok: true, via: 'ax-action' }; }, clickAt: async () => ({ ok: true }), activity: async () => ({ userInput: false, mouseIdleMs: 9999, keyIdleMs: 9999, clickIdleMs: 9999 }) };
  const engine = createSwoopDive({ native, staleMs: 0 });
  // Turn 1: the digit by label, then twins (feedback ends the chain, so "Nope" waits for turn 2's feedback test below).
  const replies = ['press "9"\npress "Twin"\npress "Nope"\n', 'press "Nope"\npress "Delete"\n', 'done "x"\n'];
  let t = 0; const cards = []; const feedback = [];
  const loop = createLoop({ engine, perceiver: createPerceiver({ engine, sleep: async () => {} }), native, plan: async ({ messages, onDelta }) => { const u = messages[messages.length - 1]; if (t > 0) feedback.push(String(u.content)); const r = replies[Math.min(t++, 2)]; onDelta(r); return r; },
    gate, grants: createGrants({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dd-lbl-')), 'g.json') }), confirm: async (o) => { cards.push(o); return false; }, requestGrant: async () => true,
    audit: () => {}, journal: { append: () => {} }, emit: () => {}, sleep: async () => {}, pollMs: 1 });
  const out = await loop.run({ task: 'press nine', speed: 'deliberate' });
  assert.strictEqual(out.status, 'done');
  assert.deepStrictEqual(pressed, [1], 'only "9" was pressed; the Delete press waited for the card and was declined');
  const fb = feedback.join('\n');
  assert.match(fb, /2 controls are called "Twin" \(e3, e4\)/);
  assert.match(fb, /no control called "Nope"/);
  assert.strictEqual(cards.length, 0, 'the unknown label ended turn 2\'s chain before the Delete press');
});
