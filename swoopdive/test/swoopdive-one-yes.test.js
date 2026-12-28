'use strict';
require('./helpers/seal');
/** "Ask first": the engine reads itself what goes out, so that a yes to one message lets this one go and no other. */
const test = require('node:test'); const assert = require('node:assert'); const { shop, field, press, words } = require('./helpers/shop'); const { read, same, another } = require('../src/outgoing');
const MAIL = (to, y) => [field('To', y, { value: to }), field('Subject', y + 40, { value: 'Friday' }), { role: 'AXTextArea', title: 'Message', x: 120, y: y + 80, w: 300, h: 60, value: `Dear ${to}, we come on Friday.` }, press('Send', y + 150)];
/** The yes of the service, in short: for one thing, or for all of them. */
const yes = (how) => { const s = { went: null, held: [], reads: 0 }; const f = (what, bill, thing) => { if (how() === true) return false; if (how() && (!s.went || same(s.went, thing))) return false; s.held.push(thing); return true; }; f.reads = () => how() !== true; return { f, s, on: (e) => { if (e.kind === 'went') s.went = e.thing; } }; };

test('two mails in one window, one yes: the one that was asked about goes, the other waits, and the program knows for whom it is', async () => {
  let how = false; const y = yes(() => how); const events = []; const pc = shop({ frame: '', form: [], url: 'https://mail.example/box', page: [words('Inbox', 100), ...MAIL('Lena Brandt', 140), ...MAIL('Omar Aziz', 330)], deps: { asksFirst: y.f, emit: (e) => { events.push(e); y.on(e); } } }); await pc.begin('answer Lena and Omar');
  const a = await pc.do('click', { x: 160, y: 300, target: 'Send' }); assert.match(a.reason, /so this was not pressed/); assert.strictEqual(y.s.held[0].to, 'Lena Brandt'); assert.strictEqual(y.s.held[0].subject, 'Friday'); assert.match(y.s.held[0].text, /^Dear Lena Brandt, we come/); assert.strictEqual(events.find((e) => e.kind === 'asks_first').thing.to, 'Lena Brandt');
  how = 'one'; const b = await pc.do('click', { x: 160, y: 300, target: 'Send' }); assert.ok(b.ok, b.reason); const again = await pc.do('click', { x: 160, y: 300, target: 'Send' }); assert.ok(again.ok, 'the same one once more, when it did not go through');
  const c = await pc.do('click', { x: 160, y: 490, target: 'Send' }); assert.strictEqual(c.ok, false); assert.match(c.reason, /yes to the one before/); assert.strictEqual(y.s.held[1].to, 'Omar Aziz'); assert.strictEqual(pc.pressed.filter((t) => t === 'Send').length, 2);
  how = true; assert.ok((await pc.do('click', { x: 160, y: 490, target: 'Send' })).ok); await pc.end();
});
test('"Auto": nothing is read before the press and nothing is told of it', async () => {
  const y = yes(() => true); const events = []; const pc = shop({ frame: '', form: [], url: 'https://mail.example/box', page: MAIL('Lena Brandt', 140), deps: { asksFirst: y.f, emit: (e) => events.push(e) } }); await pc.begin('answer Lena'); assert.ok((await pc.do('click', { x: 160, y: 300, target: 'Send' })).ok); assert.ok(!events.some((e) => ['went', 'asks_first'].includes(e.kind))); await pc.end();
});
test('what goes out is read from the window: names on plates, a chat, a form; and what counts as the same thing', () => {
  const f = (kind, label, value, x, y, w = 200, h = 20) => ({ kind, label, value, frame: { x, y, w, h } }); const send = f('button', 'Send', '', 500, 600, 60, 30); const view = (...e) => ({ elements: [...e, send] });
  assert.strictEqual(read({ view: view(f('combo box', 'To recipients', '', 500, 100, 40), f('button', 'Lena Brandt', '', 560, 100, 80), f('button', 'Omar Aziz', '', 650, 100, 80), f('button', 'Cc', '', 760, 100, 20)), element: send }).to, 'Lena Brandt, Omar Aziz');
  assert.strictEqual(read({ view: view(f('text field', 'To do', 'milk', 500, 100)), element: send }).to, ''); const chat = read({ view: view(f('text area', 'Message', 'See you at six', 100, 560, 380)), element: send, chat: true, title: 'Lena', app: { name: 'Messages' } }); assert.deepStrictEqual([chat.to, chat.text], ['Lena', 'See you at six']);
  assert.deepStrictEqual(read({}), { to: '', subject: '', text: '', fields: {}, label: '' }); assert.strictEqual(read({ view: { elements: [{ ...f('text field', 'Password', 'x', 0, 0), secure: true }] } }).text, '', 'nothing that is secret');
  const form = (a, b, c) => read({ view: view(f('text field', 'Name', a, 100, 100), f('text field', 'City', b, 100, 140), f('text field', 'Phone', c, 100, 180)), element: send }); assert.ok(same(form('Lena', 'Graz', '12'), form('Lena', 'Graz', '+43 12')), 'the form was refused and put right'); assert.ok(!same(form('Lena', 'Graz', '12'), form('Omar', 'Linz', '13')), 'the next one in the same form');
  assert.ok(!same(chat, { ...chat, text: 'And bring the keys' })); assert.ok(!same({ to: '', fields: {} }, { to: '', fields: {} }), 'nothing is known of it: asked once more'); assert.ok(another({ to: 'Lena' }, { to: 'Omar' })); assert.ok(!another({ to: 'Lena' }, { to: 'Lena Brandt <lena@x.example>' })); assert.ok(!another({ to: '' }, { to: 'Omar' }));
});
