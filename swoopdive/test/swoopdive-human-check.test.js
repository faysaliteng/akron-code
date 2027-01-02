'use strict';
require('./helpers/seal');
const test = require('node:test'); const assert = require('node:assert');
const gate = require('../src/gate'); const { onCheck, framesOf } = require('../src/human-check'); const { buildSnapshot } = require('../src/ax-snapshot');
const { computer, button } = require('./helpers/computer');

// A made-up page as Safari tells it: the box "I am not a robot" is 685 points wide, and what lies in its middle is a group without words.
const SAFARI = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }; const ROBOT = { kind: 'checkbox', role: 'AXCheckBox', label: 'I am not a robot', x: 400, y: 200, w: 685, h: 24, page: true };
const JOIN = button('Join', 100, 300, { role: 'AXButton', page: true, w: 80, h: 40 }); const NEWS = { kind: 'checkbox', role: 'AXCheckBox', label: 'Send me the newsletter', x: 400, y: 240, w: 685, h: 24, page: true }; const NAME = { kind: 'field', role: 'AXTextField', label: 'Your first name', x: 400, y: 100, w: 600, h: 40, page: true };
const group = (x, y) => ({ ok: true, hit: true, pid: 7, app: SAFARI, node: { role: 'AXGroup', title: '', x: x - 300, y: y - 12, w: 600, h: 24 } });
const page = (o = {}) => { const controls = o.controls || [NAME, ROBOT, NEWS, JOIN]; return computer({ front: SAFARI, controls, ...o, native: { hit: async ({ x, y }) => { const c = (o.hits || []).find((q) => Math.abs(q.x - x) <= q.w / 2 && Math.abs(q.y - y) <= q.h / 2); return c ? { ok: true, hit: true, pid: 7, app: SAFARI, node: { role: c.role, title: c.label, x: c.x - c.w / 2, y: c.y - c.h / 2, w: c.w, h: c.h } } : group(x, y); }, ...(o.native || {}) } }); };
const presses = (pc) => pc.calls.filter((c) => ['click', 'key', 'type', 'drag'].includes(c[0])).length;
const stops = async (name, args, o = {}) => { const pc = page(o); if (o.setup) o.setup(pc); await pc.begin('join the garden club'); if (o.before) await o.before(pc); const n = presses(pc); const r = await pc.do(name, args); assert.strictEqual(presses(pc), n, `pressed: ${JSON.stringify(args)}`); assert.strictEqual(r.handover, true, `${JSON.stringify(args)} ${JSON.stringify(r)}`); assert.strictEqual((await pc.run).status, 'handover'); };
const goes = async (name, args, o = {}) => { const pc = page(o); if (o.setup) o.setup(pc); await pc.begin('join the garden club'); const r = await pc.do(name, args); assert.ok(!r.handover && presses(pc) > 0, `${JSON.stringify(args)} ${JSON.stringify(r)}`); await pc.end(); };

test('the check of a page in Safari is handed over by its name, by its place and with every way to click it; the control under the point has no words', async () => {
  await stops('click', { name: 'I am not a robot' }); await stops('click', { x: 400, y: 200 }); await stops('click', { x: 70, y: 200, target: 'the box' }); await stops('click', { x: 400, y: 200, clicks: 2 }); await stops('click', { x: 400, y: 200, button: 'right' }); await stops('drag', { x: 400, y: 300, x2: 400, y2: 200 });
});

test('what stands beside it is pressed as ever: another box, the button, the field; and with the switch on so is the check', async () => {
  await goes('click', { name: 'Send me the newsletter' }); await goes('click', { name: 'Send me the newsletter', whole: async () => true }); await goes('click', { x: 400, y: 240, whole: async () => true }); await goes('click', { x: 400, y: 240 }); await goes('click', { name: 'Join' }, { hits: [JOIN] }); await goes('click', { x: 100, y: 300, target: 'Join button below the CAPTCHA' }, { hits: [JOIN] }); await goes('click', { x: 400, y: 100 }, { hits: [NAME] });
  await goes('click', { name: 'I am not a robot' }, { deps: { humanChecks: true } }); await goes('click', { x: 400, y: 200 }, { deps: { humanChecks: true } }); await goes('key', { combo: 'space' }, { deps: { humanChecks: true }, focus: { ...ROBOT, frame: { x: 58, y: 188, w: 685, h: 24 } } });
});

test('a page that tells nothing of itself: the words read in the picture count, and those of the AI', async () => {
  const lines = [{ text: 'I am not a robot', x: 90, y: 190, w: 140, h: 20 }]; const o = { controls: [], words: async () => lines };
  await stops('click', { x: 72, y: 200 }, o); await stops('click', { x: 130, y: 200 }, o); await stops('click', { x: 72, y: 200, target: 'checkbox “I’m not a robot”' }, { controls: [], words: async () => [] });
  await goes('click', { x: 500, y: 400 }, o); let n = 0; const pc = page({ controls: [], words: async () => { n++; return [{ text: 'Score 12', x: 10, y: 10, w: 60, h: 20 }]; } }); await pc.begin('play the game'); for (let i = 0; i < 6; i++) await pc.do('click', { x: 300 + i * 20, y: 300 }); assert.strictEqual(pc.clicks(), 6); assert.ok(n < 3, `a game is not read again before every click (${n})`); await pc.end();
});

test('hands that find their places themselves have none beforehand: a game goes on', async () => {
  let started = 0; const react = { start: async () => { started++; return { ok: true }; }, status: async () => ({ ok: true, on: false, done: 1, spots: [[100, 100]] }), stop: async () => ({ ok: true, on: false, done: 1 }) };
  const pc = page({ controls: [JOIN], words: async () => [], native: { react } }); await pc.begin('Click the circles as they come'); for (const color of ['blue', 'red']) { const r = await pc.do('react', { color, times: 1, ms: 200 }); assert.doesNotMatch(String(r.reason || r.note || ''), /Cannot read/); assert.ok(r.ok, JSON.stringify(r)); } assert.strictEqual(started, 2); await pc.end();
});

test('a box without a name is what the words beside it say', async () => {
  const text = (label, x, y, w) => ({ kind: 'text', role: 'AXStaticText', label, value: label, x, y, w, h: 20, page: true }); const box = (x, y) => ({ kind: 'checkbox', role: 'AXCheckBox', label: '', value: '0', x, y, w: 16, h: 16, page: true });
  const controls = [box(60, 200), text('Newsletter', 120, 200, 90), box(260, 200), text('I am not a robot', 350, 200, 140)]; const hits = controls.filter((c) => c.kind === 'checkbox').map((c) => ({ ...c, label: '0' }));
  await stops('click', { x: 260, y: 200 }, { controls, hits }); await stops('click', { x: 350, y: 200 }, { controls, hits: [controls[3]] }); await goes('click', { x: 60, y: 200 }, { controls, hits });
});

test('with the keyboard: the key goes nowhere while the check has the focus, also when Tab has just brought it there and nobody has looked since', async () => {
  const at = { ...ROBOT, frame: { x: 58, y: 188, w: 685, h: 24 } }; const field = { ...NAME, frame: { x: 100, y: 80, w: 600, h: 40 } };
  for (const combo of ['space', 'Return', 'enter', 'shift+space']) await stops('key', { combo }, { focus: at }); await stops('type', { text: ' ' }, { focus: at });
  await stops('key', { combo: 'space' }, { focus: field, setup: (pc) => { pc.remembers = true; pc.after = (n, o) => { if (n === 'key' && o.combo === 'tab') pc.focus = at; }; }, before: (pc) => pc.do('key', { combo: 'tab' }) });
  await goes('key', { combo: 'tab' }, { focus: at }); await goes('type', { text: 'Mia' }, { focus: field }); await goes('key', { combo: 'space' }, { focus: null });
});

test('the switch counts at once, also in a job that is running', async () => {
  let on = true; const pc = page({ deps: { humanChecks: () => on } }); await pc.begin('join the club'); await pc.do('click', { x: 400, y: 200 }); assert.strictEqual(pc.clicks(), 1); on = false; const r = await pc.do('click', { x: 400, y: 200 }); assert.strictEqual(pc.clicks(), 1); assert.strictEqual(r.handover, true); await pc.end();
});

const node = (i, p, role, title, x, y, w, h, o = {}) => ({ i, p, role, title, x, y, w, h, ...o }); const snap = (nodes) => buildSnapshot({ snap: 's', app: SAFARI, focusedWindow: 'Club', nodes: [node(0, -1, 'AXWindow', 'Club', 0, 0, 1200, 900), node(1, 0, 'AXWebArea', 'Club', 0, 80, 1200, 820, { url: 'http://127.0.0.1/club' }), ...nodes], elapsedMs: 1 });
test('the frames of a check are known by their name and by where they come from, whatever language they speak; the page around them is none', () => {
  const frame = node(2, 1, 'AXWebArea', '', 300, 200, 304, 78, { url: 'https://www.google.com/recaptcha/api2/anchor?k=made-up' }); const named = node(5, 1, 'AXGroup', 'recaptcha challenge expires in two minutes', 300, 300, 400, 560); const s = snap([frame, node(3, 2, 'AXButton', 'Überprüfen', 320, 220, 90, 30), node(4, 1, 'AXButton', 'Join', 40, 220, 90, 30), named, node(6, 5, 'AXImage', '', 310, 400, 90, 90)]);
  assert.strictEqual(s.checks.length, 2); const by = (label) => s.elements.find((e) => e.label === label); assert.strictEqual(by('Überprüfen').check, true); assert.strictEqual(by('Join').check, undefined);
  const lands = (element, p) => onCheck({ element, points: [p], view: s }); assert.strictEqual(lands(by('Überprüfen'), { x: 360, y: 235 }), true); assert.strictEqual(lands(null, { x: 350, y: 440 }), true, 'a tile'); assert.strictEqual(lands(by('Join'), { x: 80, y: 235 }), false); assert.strictEqual(lands({ kind: 'link', label: 'Privacy' }, { x: 350, y: 260 }), false);
  const about = snap([node(2, 1, 'AXHeading', 'What is a CAPTCHA?', 40, 100, 400, 40), node(3, 1, 'AXStaticText', '', 40, 150, 600, 60, { value: 'A CAPTCHA asks you to say “I am not a robot” or to choose pictures, and many people do not like it at all.' }), node(4, 1, 'AXButton', 'Read more', 40, 230, 100, 30), node(5, 1, 'AXLink', 'What is reCAPTCHA?', 40, 280, 160, 20)]);
  assert.strictEqual(about.checks, undefined); for (const e of about.elements) assert.strictEqual(onCheck({ element: e, points: [e.center], view: about, said: [e.label] }), false, `${e.kind} ${e.label || e.value}`); assert.deepStrictEqual(framesOf([node(0, -1, 'AXWebArea', 'reCAPTCHA', 0, 0, 600, 700)], () => false), [], 'a small window with a page about it');
});

test('what only has the word in its name is no check: a tab, a file, an entry of a list, an entry of a menu', () => {
  for (const e of [{ kind: 'tab button', label: 'What is a CAPTCHA?' }, { kind: 'menu item', label: 'captcha test' }, { kind: 'row', label: 'Re: the CAPTCHA on our page' }, { kind: 'image', label: 'captcha.png' }, { kind: 'text area', label: 'captcha notes' }, { kind: 'text', label: 'This site is protected by reCAPTCHA' }]) assert.strictEqual(onCheck({ element: { ...e, frame: { x: 0, y: 0, w: 100, h: 20 } }, points: [{ x: 50, y: 10 }], said: [e.label] }), false, e.label);
  const tab = { kind: 'radio', role: 'AXRadioButton', label: 'What is a CAPTCHA?', frame: { x: 0, y: 0, w: 200, h: 30 } }; assert.strictEqual(onCheck({ element: tab, points: [{ x: 100, y: 15 }], view: { elements: [tab, { kind: 'button', label: 'Join', page: true, frame: { x: 0, y: 100, w: 90, h: 30 } }] } }), false, 'a tab of the browser itself');
  for (const label of ["I'm not a robot", 'I’m not a robot', 'Verify you are human', 'I am human', 'Ich bin kein Roboter', 'Я не робот']) assert.strictEqual(onCheck({ element: { kind: 'check box', label } }), true, label);
});

test('the older loop, that works by ids: the same check by its id, its place and the keyboard', () => {
  const view = { elements: [{ id: 'e1', kind: 'checkbox', label: 'I am not a robot', frame: { x: 58, y: 188, w: 685, h: 24 } }, { id: 'e2', kind: 'group', label: '', frame: { x: 100, y: 190, w: 600, h: 20 } }] }; const d = (command, more = {}) => gate.decide({ command, elements: view.elements, app: SAFARI, ...more });
  assert.strictEqual(d({ cmd: 'click', x: 400, y: 200 }).verdict, 'handover'); assert.strictEqual(d({ cmd: 'press', id: 'e1' }, { element: view.elements[0] }).verdict, 'handover'); assert.strictEqual(d({ cmd: 'key', combo: 'shift+space' }, { focused: view.elements[0] }).verdict, 'handover'); assert.strictEqual(d({ cmd: 'click', x: 400, y: 200 }, { humanChecks: true }).verdict !== 'handover', true);
});
