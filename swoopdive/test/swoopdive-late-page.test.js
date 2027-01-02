'use strict';
require('./helpers/seal');
/** A click opens another page of a window, and the next steps are already on their way: they wait for it, and what went nowhere is never told as done. */
const test = require('node:test'); const assert = require('node:assert'); const { computer, button } = require('./helpers/computer');

const PAGE = { x: 0, y: 0, w: 800, h: 500 }; const field = { kind: 'text field', role: 'AXTextField', id: 'e2', label: 'The job', value: 'tidy my desktop', x: 400, y: 200, w: 300, h: 60 };
const box = { x: field.x - 150, y: field.y - 30, w: 300, h: 60 }; const onButton = (c) => ({ inView: true, id: 'e1', role: 'AXButton', kind: 'button', label: c.label, frame: { x: c.x - 10, y: c.y - 10, w: 20, h: 20 }, secure: false });
const inField = { inView: true, id: 'e2', role: 'AXTextField', kind: 'text field', label: 'The job', frame: box, secure: false, page: true }; const onPage = { inView: true, id: 'e0', role: 'AXTextArea', kind: 'text area', label: 'SwoopDive', frame: PAGE, secure: false };
const STEPS = [{ action: 'click', name: 'Job' }, { action: 'click', name: 'The job' }, { action: 'key', combo: 'cmd+a' }, { action: 'type', text: 'open Calculator' }];
/** The window: `late` ms after the click on "Job" its page is there; the field takes the keyboard after `takes` ms, or never. */
const run = async ({ late = 0, takes = 0, first, steps = STEPS, told = true, hook }) => {
  const nav = button('Job', 50, 100, { id: 'e1' }); let opens = 0; let gets = 0; let pc = null; const look = (t) => { if (opens && t >= opens && !pc.controls.includes(field)) pc.controls = [nav, field]; if (gets && t >= gets) { pc.focus = inField; gets = 0; } };
  pc = computer({ controls: [nav], focus: told ? onButton(button('History', 50, 150)) : first, onSleep: (_, t) => look(t) });
  pc.after = (name, o) => { if (name !== 'click') return; if (o.x === 50) { if (told) pc.focus = onButton(nav); opens = opens || pc.now() + late; } else if (pc.controls.includes(field)) { pc.focus = takes === 0 ? inField : onPage; gets = takes > 0 ? pc.now() + takes : 0; } look(pc.now()); }; if (hook) hook(pc);
  await pc.begin('give SwoopDive a job'); const r = await pc.do('do', { steps }); await pc.end(); return { r, at: pc.calls.filter((c) => c[0] === 'click').map((c) => c[1].x), typed: pc.calls.filter((c) => c[0] === 'type').length, keys: pc.calls.filter((c) => c[0] === 'key').length };
};

test('live: "The job" is not the button "Job" that was just pressed: its page is waited for, and the text goes into the field', async () => {
  for (const late of [0, 300, 900]) { const { r, at, typed } = await run({ late }); assert.ok(r.ok, `${late} ms: ${r.reason}`); assert.deepStrictEqual([at, typed > 0], [[50, 400], true], `${late} ms`); }
  const never = await run({ late: 1e9 }); assert.strictEqual(never.r.ok, false); assert.match(never.r.reason, /step 2 of 4 was not done.*"The job" has not come: there is only "Job", which was just clicked/); assert.deepStrictEqual([never.at, never.typed, never.keys], [[50], 0, 0]);
});

test('live: a button may still be called by a longer name, twice in a row too, and later in the job', async () => {
  let x = await run({ late: 1e9, steps: [{ action: 'click', name: 'the Job button' }, { action: 'click', name: 'the Job button' }] }); assert.ok(x.r.ok, x.r.reason); assert.deepStrictEqual(x.at, [50, 50]);
  x = await run({ late: 1e9, steps: [{ action: 'click', name: 'Job' }, { action: 'wait', ms: 1600 }, { action: 'click', name: 'the Job button' }] }); assert.ok(x.r.ok, x.r.reason); assert.deepStrictEqual(x.at, [50, 50]);
});

test('live: "Post text" asks for a place to write in: never the button "Post" beside it, also while the field is still on its way', async () => {
  for (const [late, kind] of [[0, 'text area'], [300, 'text area'], [900, 'text area'], [300, 'text field']]) {
    const post = button('Post', 50, 200, { id: 'e9' }); const link = { kind: 'link', role: 'AXLink', label: '14 hours ago', x: 50, y: 100 }; const area = { kind, role: kind === 'text area' ? 'AXTextArea' : 'AXTextField', id: 'e2', label: 'Post text', value: '', x: 400, y: 200, w: 300, h: 60 }; let opens = 0; let pc = null;
    const look = (t) => { if (opens && t >= opens && !pc.controls.includes(area)) pc.controls = [post, area]; }; pc = computer({ controls: [post, link], focus: onButton(post), onSleep: (_, t) => look(t) });
    pc.after = (name, o) => { if (name !== 'click') return; if (o.y === 100) opens = opens || pc.now() + late; else if (o.x === 400) pc.focus = { ...inField, role: area.role, kind, label: 'Post text' }; look(pc.now()); };
    await pc.begin('write a reply and do not post it'); const r = await pc.do('do', { steps: [{ action: 'click', name: '14 hours ago' }, { action: 'click', name: 'Post text' }] }); await pc.end();
    assert.ok(r.ok, `${kind}, ${late} ms: ${r.reason}`); assert.deepStrictEqual(pc.calls.filter((c) => c[0] === 'click').map((c) => c[1].x), [50, 400], `${kind}, ${late} ms`); assert.strictEqual(pc.events.filter((e) => e.kind === 'confirm_pill').length, 0, `${kind}, ${late} ms: a field is no send button`);
  }
});

test('live: a clicked field that did not take the keyboard: nothing is typed when the page itself has it; one that takes it late is waited for', async () => {
  const lost = await run({ takes: -1 }); assert.strictEqual(lost.r.ok, false); assert.match(lost.r.reason, /step 3 of 4 was not done.*the page itself has the keyboard, not the field that was clicked; nothing was typed/); assert.deepStrictEqual([lost.typed, lost.keys], [0, 0]);
  const late = await run({ takes: 500 }); assert.ok(late.r.ok, late.r.reason); assert.ok(late.typed > 0);
});

test('live: an app that never tells more than its page is believed, and typed into', async () => {
  for (const first of [onPage, null]) { const x = await run({ takes: -1, told: false, first }); assert.ok(x.r.ok, x.r.reason); assert.ok(x.typed > 0); }
});

test('live: a box of several lines answers to its name as a field of one line does, and gives way to a control with that very name', async () => {
  const at = async (name, controls) => { const pc = computer({ controls }); await pc.begin('write a message'); const r = await pc.do('do', { steps: [{ action: 'click', name }] }); await pc.end(); return r.ok ? pc.calls.filter((c) => c[0] === 'click').map((c) => c[1].x)[0] : String(r.reason); };
  const area = (label, x) => ({ kind: 'text area', role: 'AXTextArea', id: 'a' + x, label, value: '', x, y: 200, w: 300, h: 80 });
  for (const name of ['Message', 'the message field', 'Message box', 'Message text area']) assert.strictEqual(await at(name, [button('Send', 50, 100), area('Message', 400)]), 400, name);
  assert.strictEqual(await at('The job', [button('Job', 50, 100), area('The job', 400)]), 400, 'its very name, not the loose one');
  assert.strictEqual(await at('Job', [button('Job', 50, 100), area('The job', 400)]), 50);
  assert.strictEqual(await at('Inbox', [button('Inbox', 50, 100), area('Inbox', 400)]), 50, 'a document called like a button: the button');
  assert.strictEqual(await at('Job field', [button('Job', 50, 100), area('The job', 400)]), 400, 'a field was asked for');
  assert.match(await at('Message', [area('Message', 400), area('Message', 720)]), /2|two|several|more than one/i);
});

test('live: a page that draws itself anew when a field is left takes the keyboard from the next one: it is clicked once more, and the text goes in', async () => {
  let n = 0; let pc = null; const x = await run({ takes: -1, steps: STEPS, hook: (p) => { pc = p; const was = pc.after; pc.after = (name, o) => { was(name, o); if (name === 'click' && o.x !== 50 && ++n === 2) pc.focus = inField; }; } });
  assert.ok(x.r.ok, x.r.reason); assert.deepStrictEqual([x.at, x.typed > 0], [[50, 400, 400], true]);
  const never = await run({ takes: -1 }); assert.strictEqual(never.r.ok, false); assert.deepStrictEqual([never.at.length, never.typed], [3, 0], 'once more, and not again and again');
});

test('live: a list that has only just opened does not take a click yet: the hand waits that moment, also when the entry lies right under it', async () => {
  const pop = button('Background', 100, 100, { id: 'p1', kind: 'pop up button', role: 'AXPopUpButton', value: 'White' }); const entry = { ...button('Dark blue', 100, 122, { id: 'p2' }), kind: 'menu item', role: 'AXMenuItem' };
  let opened = 0; let took = null; const pc = computer({ controls: [pop], deps: { listReadyMs: 900 }, native: { menus: async () => ({ items: opened && took === null ? [{ title: 'Dark blue', x: 60, y: 112, w: 80, h: 20 }] : [] }) } }); /* the Mac tells the entries of an open list at once */ await pc.begin('make the background dark blue');
  pc.after = (name, o) => { if (name !== 'click') return; pc.still = 5000; if (!opened) { opened = pc.now(); pc.controls = [pop, entry]; } else { took = pc.now() - opened; pc.controls = [pop]; } };
  const r = await pc.do('do', { steps: [{ action: 'click', name: 'Background' }, { action: 'click', name: 'Dark blue' }] }); await pc.end(); assert.ok(r.ok, r.reason); assert.ok(took >= 890 && took < 1500, `after ${took} ms`);
});
