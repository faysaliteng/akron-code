'use strict';
require('./helpers/seal');
const test = require('node:test');
const assert = require('node:assert');
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');
const fs = require('fs'); const path = require('path');
const dd = require('..');
const { createDeepdiveTools, serve, strictGate, TOOLS } = require('../src/mcp');
const { askWithDialog } = require('../src/dialog');

const APPS = { Calculator: { name: 'Calculator', bundleId: 'com.apple.calculator', pid: 5 }, Terminal: { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 9 }, Safari: { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 } };
/** The real agent and live loop on a fake screen; `confirm` is the person at the dialog. */
function setup({ approvals = 'ask', confirm = async () => true, stepMs = 3000, idleMs, focus = null } = {}) {
  let id = 0; let front = APPS.Calculator; const did = []; const cards = []; const started = []; let userInput = null;
  let originX = 0; const s = { label: () => '7', shown: 'display 408' };
  const act = (k) => async (o) => { did.push([k, o]); id++; if (s.onDid) s.onDid(did.length); return { ok: true }; };
  const native = { hit: async (p) => ({ ok: true, hit: true, app: front, node: { role: 'AXButton', title: s.label(p), x: 0, y: 0, w: 50, h: 50 } }), clickAt: act('click'), type: act('type'), key: act('key'), scroll: act('scroll'), drag: act('drag'), move: async () => ({ ok: true }), front: async () => ({ front }), activate: async () => ({ ok: true }), stop() {} };
  const watcher = { start: async (o) => { started.push(o); id++; return { ok: true, scope: o.crop ? 'window' : 'display' }; }, stop: async () => ({ ok: true }), status: async () => ({ ok: true, frameId: id, stillMs: 500 }), settle: async () => { s.settles = (s.settles || 0) + 1; return {}; }, lastError: () => '',
    frame: async (o) => { s.frames = (s.frames || 0) + 1; watcher.last = o; return { ok: true, jpeg: 'QUJD', width: 200, height: 100, scale: 0.5, pointsWidth: 400, pointsHeight: 200, originX, frameId: id }; } };
  const engine = { see: async ({ app } = {}) => { const a = app ? APPS[app] : front; if (!a) throw new Error('not running'); return { text: s.shown, snapshot: { snap: 's', app: a, windowFrame: { x: 100, y: 50, w: 400, h: 200 }, focus, elements: [] } }; }, last: () => null };
  const monitor = { start() {}, stop() {}, on: (f) => { userInput = f; return () => {}; } };
  const signs = []; const badge = { pointer: () => { s.rested = (s.rested || 0) + 1; }, move: (x, y) => { s.moved = [x, y]; if (s.seen) s.seen.push(['move', x, y]); }, pulse: () => { if (s.seen) s.seen.push(['pulse']); }, show: (t) => { if (signs[signs.length - 1] !== t) signs.push(t); }, hide: () => { if (signs[signs.length - 1] !== 'off') signs.push('off'); }, dim: () => { s.dimmed = true; }, click: (x, y) => { if (s.seen) s.seen.push(['click', x, y]); if (x !== undefined) s.halo = [x, y]; else s.halo = null; }, pid: async () => 777 };
  const tools = createDeepdiveTools({ createAgent: dd.createAgent, badge, stepMs, idleMs, hostBundle: 'com.example.host', approvals, confirm: async (c) => { cards.push(c.lines.join(' | ')); return confirm(c); },
    agentOptions: { platform: 'darwin', native, watcher, engine, monitor, openApp: async (n) => { front = APPS[n] || front; }, openTerminal: async () => { front = APPS.Terminal; } } });
  return Object.assign(s, { tools, did, cards, started, watcher, signs, input: (e) => userInput(e), move: () => { originX += 50; } });
}
const text = (r) => r.content[0].text; const picture = (r) => r.content.find((c) => c.type === 'image');

test('mcp: a whole job: picture, a click at the picture\'s own pixels, a result that is not on the screen refused, end', async () => {
  const s = setup();
  const a = await s.tools.call('deepdive_start', { task: 'press 7', app: 'Calculator' });
  assert.match(text(a), /Picture 1, 200×100/); assert.strictEqual(picture(a).mimeType, 'image/jpeg');
  assert.strictEqual(s.watcher.last.grid, undefined, 'no grid is drawn for this model');
  assert.strictEqual(s.started[0].excludeBundle, 'com.example.host'); assert.ok(!s.started[0].crop && !s.started[0].pid, 'the whole screen, also with a named app');
  const b = await s.tools.call('deepdive_step', { action: 'click', x: 50, y: 40, target: '7' });
  assert.match(text(b), /^Done\. Under the point: button "7"/); assert.ok(picture(b));
  assert.deepStrictEqual([s.did[0][0], s.did[0][1].x, s.did[0][1].y], ['click', 100, 80]);
  assert.deepStrictEqual(s.halo, [100, 80], 'the user sees where it clicks');
  assert.strictEqual(s.cards.length, 1); assert.match(s.cards[0], /Calculator/);
  const no = await s.tools.call('deepdive_finish', { result: 'it says 512' });
  assert.strictEqual(no.isError, true); assert.match(text(no), /"512" is nowhere/); assert.ok(picture(no));
  assert.match(text(await s.tools.call('deepdive_finish', { result: '408' })), /^Job ended \(done\): 408/);
  assert.match(text(await s.tools.call('deepdive_step', { action: 'look' })), /No job is running/);
  await s.tools.close();
});

test('mcp: without an app the whole screen is captured; "open" goes on in another app with its own approval', async () => {
  const s = setup();
  await s.tools.call('deepdive_start', { task: 'x' });
  assert.strictEqual(s.started[0].crop, undefined);
  await s.tools.call('deepdive_step', { action: 'type', text: '1' });
  await s.tools.call('deepdive_step', { action: 'open', app: 'Safari' });
  await s.tools.call('deepdive_step', { action: 'key', combo: 'cmd+l' });
  assert.deepStrictEqual(s.did.map((d) => d[0]), ['type', 'key']);
  assert.match(s.cards[0], /Calculator/); assert.match(s.cards[1], /Safari/);
  await s.tools.close();
});

test('mcp: a No runs nothing; Terminal typing asks with the whole text', async () => {
  const s = setup({ confirm: async (c) => !/Text:/.test(c.lines.join(' ')) });
  await s.tools.call('deepdive_start', { task: 'x', app: 'Terminal' });
  const r = await s.tools.call('deepdive_step', { action: 'type', text: 'ls\n' });
  assert.strictEqual(r.isError, true); assert.match(text(r), /declined/); assert.match(s.cards[1], /Text: ls/);
  assert.strictEqual(s.did.length, 0);
  await s.tools.close();
  const n = setup({ confirm: async () => false });
  await n.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
  const e = await n.tools.call('deepdive_step', { action: 'type', text: '1' });
  assert.strictEqual(e.isError, true); assert.match(text(e), /ended \(denied\)/); assert.strictEqual(n.did.length, 0);
  await n.tools.close();
});

test('mcp: while a dialog waits the client is told so, cannot slip in another step, and gets the result with "look"', async () => {
  let allow; const s = setup({ stepMs: 900, confirm: () => new Promise((r) => { allow = r; }) });
  await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
  assert.match(text(await s.tools.call('deepdive_step', { action: 'type', text: '1' })), /Still going/);
  assert.match(text(await s.tools.call('deepdive_step', { action: 'type', text: '2' })), /was not done/);
  allow(true);
  let r; for (let i = 0; i < 10; i++) { r = await s.tools.call('deepdive_step', { action: 'look' }); if (!/Still going/.test(text(r))) break; }
  assert.match(text(r), /^Done\./);
  assert.deepStrictEqual(s.did.map((d) => d[1].text), ['1']);
  await s.tools.close();
});

test('mcp: a step based on a picture from before the user\'s own input is not done', async () => {
  const s = setup();
  await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
  s.input({ type: 'input', kind: 'key', at: Date.now() });
  const r = await s.tools.call('deepdive_step', { action: 'type', text: '1' });
  assert.match(text(r), /Not done: the user acted/); assert.ok(picture(r)); assert.strictEqual(s.did.length, 0);
  assert.match(text(await s.tools.call('deepdive_step', { action: 'type', text: '1' })), /^Done/);
  await s.tools.close();
});

test('mcp: several steps in one call: each runs in order with its own check; a refusal, the user\'s hand or a moved window stops the rest', async () => {
  const s = setup();
  await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
  const click = (x) => ({ action: 'click', x, y: 40, target: 'key' });
  const a = await s.tools.call('deepdive_steps', { steps: [click(10), click(20), click(30)] });
  assert.match(text(a), /^3 steps done\. Done/); assert.ok(picture(a));
  assert.deepStrictEqual(s.did.map((d) => d[1].x), [20, 40, 60]);
  s.onDid = (n) => { if (n === 5) s.input({ type: 'input', kind: 'key', at: Date.now() }); };
  const b = await s.tools.call('deepdive_steps', { steps: [click(10), click(20), click(30), click(40)] });
  assert.strictEqual(b.isError, true); assert.match(text(b), /later ones were not done/); assert.strictEqual(s.did.length, 5);
  s.onDid = (n) => { if (n === 6) s.move(); };
  await s.tools.call('deepdive_step', { action: 'look' });
  const c = await s.tools.call('deepdive_steps', { steps: [{ action: 'key', combo: 'tab' }, click(20)] });
  assert.match(text(c), /Step 2 of 2 and later were not done: the window moved/); assert.strictEqual(s.did.length, 6);
  await s.tools.close();
  const n = setup({ confirm: async (c2) => !/Text:/.test(c2.lines.join(' ')) });
  await n.tools.call('deepdive_start', { task: 'x', app: 'Terminal' });
  const d = await n.tools.call('deepdive_steps', { steps: [{ action: 'type', text: 'ls\n' }, { action: 'type', text: 'pwd\n' }] });
  assert.match(text(d), /^Step 1 of 2 \(later ones were not done\).*declined/); assert.strictEqual(n.cards.length, 2); assert.strictEqual(n.did.length, 0);
  await n.tools.close();
});

test('mcp: planned clicks do not wait in between, and stop when the control under a point is no longer the one that was there', async () => {
  const s = setup(); s.label = (p) => `at ${p.x}`;
  await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
  const click = (x) => ({ action: 'click', x, y: 40, target: 'key' }); s.settles = 0;
  assert.match(text(await s.tools.call('deepdive_steps', { steps: [click(10), click(20), click(30)] })), /^3 steps done/);
  assert.strictEqual(s.settles, 1, 'only after the last one');
  assert.strictEqual(s.frames, 2, 'one picture at the start, one at the end');
  s.onDid = (n) => { if (n === 4) s.label = () => 'Delete everything'; };
  const r = await s.tools.call('deepdive_steps', { steps: [click(10), click(20), click(30)] });
  assert.strictEqual(r.isError, true); assert.match(text(r), /^Step 2 of 3 \(later ones were not done\).*changed \(button "at 40", now button "Delete everything"\)/);
  assert.strictEqual(s.did.length, 4); assert.ok(picture(r));
  await s.tools.close();
});

test('mcp: a whole job in one call: steps with the start, and it ends by itself only when the expected text is on the screen', async () => {
  const s = setup({ stepMs: 8000 }); s.shown = 'display 0'; s.onDid = () => { setTimeout(() => { s.shown = 'display \u200e12\u00d734 408'; }, 250); };
  const r = await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator', steps: [{ action: 'type', text: '12*34\n' }], expect: '12 \u00d7 34' });
  assert.match(text(r), /^1 step done\. Job ended \(done\)/); assert.ok(picture(r), 'with the last picture'); assert.strictEqual(s.cards.length, 1);
  s.shown = 'display 0'; s.onDid = null;
  const open = await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator', steps: [{ action: 'type', text: '1' }], expect: 'Total' });
  assert.match(text(open), /"Total" is not on the screen, so the job is still open/); assert.ok(picture(open));
  assert.match(text(await s.tools.call('deepdive_stop')), /Stopped/);
  assert.match(text(await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator', steps: [{ action: 'click', x: 1, y: 1 }] })), /a point needs a picture first/);
  assert.strictEqual(s.did.length, 2); await s.tools.close();
  const no = setup({ confirm: async () => false });
  const d = await no.tools.call('deepdive_start', { task: 'x', app: 'Calculator', steps: [{ action: 'type', text: '1' }], expect: '408' });
  assert.match(text(d), /ended \(denied\)/); assert.strictEqual(no.did.length, 0); await no.tools.close();
});

test('mcp: a sign is on the screen for as long as a job runs, says what it waits for, and stays out of the pictures', async () => {
  const s = setup({ confirm: async () => { assert.strictEqual(s.signs[s.signs.length - 1], 'Waiting for your approval'); return true; } });
  await s.tools.call('deepdive_start', { task: 'x', app: 'Terminal' });
  assert.deepStrictEqual(s.signs, ['Press Esc twice to stop']); assert.strictEqual(s.started[0].excludePid, 777, 'the sign is not in the pictures');
  const n = setup(); await n.tools.call('deepdive_start', { task: 'x' });
  assert.strictEqual(n.started[0].excludePid, 777, 'the whole screen without the sign');
  n.input({ type: 'input', kind: 'key', at: Date.now() });
  assert.strictEqual(n.signs[n.signs.length - 1], 'Paused while you use the mouse or keyboard'); assert.ok(n.dimmed, 'the pointer turns pale');
  await n.tools.call('deepdive_stop'); assert.strictEqual(n.signs[n.signs.length - 1], 'off'); await n.tools.close();
  await s.tools.call('deepdive_step', { action: 'type', text: 'ls' });
  await s.tools.call('deepdive_finish', { result: 'typed' }); assert.strictEqual(s.signs[s.signs.length - 1], 'off'); await s.tools.close();
});

test('badge: one process per job, its lines as JSON, gone with hide; none on the real screen in tests', async () => {
  const { createBadge } = require('../src/badge'); const made = [];
  const spawnFn = (bin, args) => { const c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.kill = () => { c.killed = true; c.emit('exit', 0); }; made.push({ bin, args, c }); return c; };
  const sent = () => { let t = ''; for (let x; (x = made[0].c.stdin.read()) !== null;) t += x; return t; }; // newer Node versions hand over one line at a time
  const b = createBadge({ binPath: '/x/helper', spawnFn, platform: 'darwin' });
  b.show('one'); b.show('one'); b.show('two "x"');
  made[0].c.stdout.write('{"evt":"ready","pid":42}\n');
  assert.strictEqual(await b.pid(), 42); assert.strictEqual(made.length, 1); assert.deepStrictEqual(made[0].args, ['--badge']);
  assert.strictEqual(sent(), '{"text":"one"}\n{"text":"two \\"x\\""}\n');
  b.click(5, 6); b.click(); assert.strictEqual(sent(), '{"click":[5,6]}\n{"cursor":false}\n');
  b.hide(); assert.ok(made[0].c.killed); assert.strictEqual(await b.pid(), 0);
  const real = createBadge(); real.show('x'); assert.strictEqual(await real.pid(), 0);
});

test('mcp: keys, text and waits of a group need no picture in between; a click after them gets one', async () => {
  const s = setup(); await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
  let f = s.frames;
  assert.match(text(await s.tools.call('deepdive_steps', { steps: [{ action: 'key', combo: 'cmd+a' }, { action: 'wait', ms: 60 }, { action: 'type', text: 'abc' }, { action: 'key', combo: 'tab' }] })), /^4 steps done/);
  assert.strictEqual(s.frames - f, 1, 'only the last picture');
  f = s.frames;
  assert.match(text(await s.tools.call('deepdive_steps', { steps: [{ action: 'type', text: 'abc' }, { action: 'click', x: 10, y: 40, target: 'key' }] })), /^2 steps done/);
  assert.strictEqual(s.frames - f, 2);
  await s.tools.close();
});

test('mcp: stop ends the job, and one nobody goes on with ends by itself', async () => {
  const s = setup({ idleMs: 120 });
  await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
  assert.match(text(await s.tools.call('deepdive_start', { task: 'y' })), /already running/);
  assert.match(text(await s.tools.call('deepdive_stop')), /Stopped/);
  await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
  await new Promise((r) => setTimeout(r, 400));
  assert.match(text(await s.tools.call('deepdive_step', { action: 'look' })), /Job ended \(stopped\)/);
  await s.tools.close();
});

test('mcp: Return inside typed text in a web page asks like the Return key; in the address field it does not', () => {
  const ask = (label) => strictGate().decide({ command: { cmd: 'type', text: 'hi\n' }, app: APPS.Safari, focused: { kind: 'text field', label } }).verdict;
  assert.strictEqual(ask('Comment'), 'confirm'); assert.strictEqual(ask('smart search field'), 'allow');
  assert.strictEqual(strictGate().decide({ command: { cmd: 'type', text: 'hi' }, app: APPS.Safari, focused: { kind: 'text field', label: 'Comment' } }).verdict, 'allow');
});

test('mcp: the dialog says yes only to Allow, passes its words as arguments, and closes on Stop', async () => {
  const fake = (reply, code = 0) => { const f = (bin, args) => { f.args = args; const p = new EventEmitter(); p.stdout = new PassThrough(); p.kill = () => { f.killed = true; p.emit('close', 1); }; if (reply != null) setImmediate(() => { p.stdout.write(reply); setImmediate(() => p.emit('close', code)); }); return p; }; return f; };
  const yes = fake('Allow\n'); const evil = '" & (do shell script "id") & "';
  assert.strictEqual(await askWithDialog({ title: 'T', lines: [evil] }, { platform: 'darwin', run: yes }), true);
  assert.strictEqual(yes.args[yes.args.length - 1], evil); assert.ok(!yes.args.slice(0, yes.args.indexOf('--')).join().includes(evil));
  assert.strictEqual(await askWithDialog({ lines: ['x'] }, { platform: 'darwin', run: fake('No\n') }), false);
  assert.strictEqual(await askWithDialog({ lines: ['x'] }, { platform: 'darwin', run: fake('', 1) }), false);
  assert.strictEqual(await askWithDialog({ lines: ['x'] }, { platform: 'linux', run: yes }), false);
  const ac = new AbortController(); const open = fake(null); const p = askWithDialog({ lines: ['x'], signal: ac.signal }, { platform: 'darwin', run: open });
  ac.abort(); assert.strictEqual(await p, false); assert.ok(open.killed);
});

test('mcp: the protocol: version, tools, errors, end of input; nothing is written to disk', async () => {
  const input = new PassThrough(); const output = new PassThrough(); let got = ''; output.on('data', (d) => { got += d; });
  const s = setup(); const end = serve({ tools: s.tools, input, output, version: '1' });
  for (const m of [{ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, { method: 'notifications/initialized' }, { id: 2, method: 'tools/list' }, { id: 3, method: 'nope' }, { id: 4, method: 'tools/call', params: { name: 'nope' } }, { id: 5, method: 'tools/call', params: { name: 'deepdive_start', arguments: { task: 'x', app: 'Calculator' } } }]) input.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  input.write('not json\n');
  for (let i = 0; i < 100 && !/"id":5/.test(got); i++) await new Promise((r) => setTimeout(r, 30));
  input.end(); await end;
  const by = Object.fromEntries(got.trim().split('\n').map((l) => JSON.parse(l)).map((m) => [m.id, m]));
  assert.strictEqual(by[1].result.protocolVersion, '2024-11-05'); assert.strictEqual(by[2].result.tools.length, TOOLS.length);
  assert.strictEqual(by[3].error.code, -32601); assert.strictEqual(by[4].error.code, -32602); assert.strictEqual(by.null.error.code, -32700);
  assert.ok(by[5].result.content.some((c) => c.type === 'image'));
  assert.ok(!fs.existsSync(path.join(process.env.AUTOBOT_HOME, 'deepdive')) && !fs.existsSync(path.join(process.env.HOME, '.deepdive')));
});

test('mcp: by default nobody is asked for an app, a click or a Terminal line, also across apps', async () => {
  assert.match(createDeepdiveTools.toString(), /approvals = 'task'/);
  const r = setup({ approvals: 'task', confirm: async () => false });
  await r.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
  await r.tools.call('deepdive_step', { action: 'click', x: 50, y: 40 });
  await r.tools.call('deepdive_step', { action: 'open', app: 'Terminal' });
  await r.tools.call('deepdive_step', { action: 'type', text: 'ls\n' });
  assert.deepStrictEqual([r.did.map((d) => d[0]), r.cards.length], [['click', 'type'], 0]);
  await r.tools.close();
});

test('mcp: drag works alone and in a group, and the pointer is there from the start of a job, before any click', async () => {
  const s = setup({ approvals: 'task' }); 
  await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' }); assert.ok(s.rested > 0, 'the pointer is shown without a click');
  const r = await s.tools.call('deepdive_steps', { steps: [{ action: 'drag', x: 10, y: 10, x2: 60, y2: 10, target: 'handle' }, { action: 'key', combo: 'return' }] });
  assert.ok(!r.isError, text(r)); assert.deepStrictEqual(s.did.map((d) => d[0]), ['drag', 'key']);
  assert.deepStrictEqual([s.did[0][1].x2 - s.did[0][1].x, s.moved], [100, [s.did[0][1].x2, s.did[0][1].y2]]);
  assert.strictEqual((await s.tools.call('deepdive_step', { action: 'drag', x: 1, y: 1 })).isError, true, 'an end point is needed');
  await s.tools.close();
});

test('mcp: the sign stays when a task goes on in a next job, says when it is done, and then goes', async () => {
  const { createBadge } = require('../src/badge'); const made = [];
  const spawnFn = () => { const c = new (require('events'))(); c.stdout = new (require('events'))(); c.said = []; c.stdin = { on() {}, end() {}, write: (l) => c.said.push(JSON.parse(l)) }; c.kill = () => { c.dead = true; }; made.push(c); return c; };
  const b = createBadge({ binPath: '/x/helper', spawnFn, platform: 'darwin' }); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  b.show('one'); b.pointer(); b.done(60); b.show('one'); b.pointer(); await wait(90);
  assert.strictEqual(made.length, 1); assert.ok(!made[0].dead, 'the same sign goes on');
  assert.deepStrictEqual(made[0].said, [{ text: 'one' }, { cursor: true }, { text: '', title: 'Deepdive is done' }, { cursor: false }, { text: 'one' }, { cursor: true }]);
  b.done(30); await wait(80); assert.ok(made[0].dead);
});

test('mcp: a click on something a step before has just opened is done when it carries the very name that was meant', async () => {
  for (const [target, done] of [['Page Number…', true], ['Delete page', false]]) {
    const s = setup({ approvals: 'task' }); await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' });
    s.label = (p) => (p.y > 100 && s.did.length ? 'Page Number' : 'Insert');
    const r = await s.tools.call('deepdive_steps', { steps: [{ action: 'click', x: 10, y: 10, target: 'Insert' }, { action: 'click', x: 10, y: 80, target }] });
    assert.strictEqual(s.did.length, done ? 2 : 1, text(r)); assert.strictEqual(!!r.isError, !done); await s.tools.close();
  }
});

test('mcp: the pointer sets out for the next point of a group before that step, and pulses while typing', async () => {
  const s = setup({ approvals: 'task' }); await s.tools.call('deepdive_start', { task: 'x', app: 'Calculator' }); s.seen = [];
  await s.tools.call('deepdive_steps', { steps: [{ action: 'click', x: 10, y: 10, target: 'a' }, { action: 'click', x: 40, y: 10, target: 'b' }, { action: 'type', text: 'hello' }] });
  assert.deepStrictEqual(s.seen.map((x) => x[0]), ['move', 'click', 'move', 'click', 'pulse']);
  assert.deepStrictEqual(s.seen[2].slice(1), s.seen[3].slice(1), 'to where the click lands'); await s.tools.close();
});
