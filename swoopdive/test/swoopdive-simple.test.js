'use strict';
require('./helpers/seal');
/** What a person says in two or three words is done at once, without a question to the AI; everything else stays the AI's. */
const test = require('node:test'); const assert = require('node:assert');
const { meant, stepsFor, installed } = require('../src/simple'); const { createChatDriver } = require('../src/chat-driver');
const APPS = new Map([['safari', 'Safari'], ['notes', 'Notes'], ['text edit', 'TextEdit'], ['textedit', 'TextEdit'], ['calculator', 'Calculator']]);
const go = (task, at = {}, platform = 'darwin') => stepsFor(meant(task), { browser: true, typing: false, names: [], ...at }, { platform, apps: APPS });

test('simple requests: what is said in a few words and what the hands do then', () => {
  for (const [said, want] of [
    ['Scroll down.', [{ action: 'scroll', dy: 20 }]], ['please scroll up a bit', [{ action: 'scroll', dy: -8 }]], ['Hey, can you scroll down one page, please?', [{ action: 'scroll', dy: 25 }]], ['Bitte nach unten scrollen', [{ action: 'scroll', dy: 20 }]],
    ['next tab', [{ action: 'key', combo: 'ctrl+tab' }]], ['reload the page', [{ action: 'key', combo: 'cmd+r' }]], ['zoom in', [{ action: 'key', combo: 'cmd+=' }]], ['go back', [{ action: 'key', combo: 'cmd+[' }]], ['Nouvel onglet', [{ action: 'key', combo: 'cmd+t' }]],
    ['open Notes', [{ action: 'open', app: 'Notes' }]], ['open safari and notes', [{ action: 'open', app: 'Safari' }, { action: 'open', app: 'Notes' }]], ['switch to the calculator app', [{ action: 'open', app: 'Calculator' }]], ['Öffne Notes', [{ action: 'open', app: 'Notes' }]], ['open the browser', [{ action: 'open', app: 'browser' }]],
    ['press escape', [{ action: 'key', combo: 'escape' }]], ['press cmd+s', [{ action: 'key', combo: 'cmd+s' }]], ['undo that', [{ action: 'key', combo: 'cmd+z' }]],
  ]) assert.deepStrictEqual(go(said), want, said);
  assert.deepStrictEqual(go('press 7', { names: ['6', '7'] }), [{ action: 'click', name: '7' }], 'a key that stands on the screen is pressed there'); assert.deepStrictEqual(go('press 7'), [{ action: 'type', text: '7' }]);
  assert.deepStrictEqual(go('type hello world', { typing: true }), [{ action: 'type', text: 'hello world' }]); assert.deepStrictEqual(go('Type "to be, or not to be."', { typing: true }), [{ action: 'type', text: 'to be, or not to be.' }]);
  assert.deepStrictEqual(go('reload', {}, 'win32'), [{ action: 'key', combo: 'ctrl+r' }]); assert.deepStrictEqual(go('go back', {}, 'win32'), [{ action: 'key', combo: 'alt+left' }]);
});

test('simple requests: whatever needs a thought is left to the AI', () => {
  for (const said of ['open the settings and turn on dark mode', 'open the second mail', 'open Notes and write a list', 'type a reply to Anna', 'type my name into the form', 'scroll down until you see the price', 'press Send', 'press Buy now', 'press the blue button', 'delete the report', 'next', 'copy the table into Numbers', 'close the window', 'send it', 'what is on the next tab?', '', 'open Unknown Thing',
    'type "yes" and click "OK"', 'type hello world, press enter', "type today's date", 'type it again', 'type hello world please', 'press the X', 'Öffne die Mail', 'open the preview', 'annuler'])
    assert.strictEqual(go(said, { typing: true }), null, said);
  assert.strictEqual(go('reload', { browser: false }), null, 'only a browser is reloaded'); assert.strictEqual(go('type hello world'), null, 'no field has the keyboard'); assert.strictEqual(stepsFor(meant('next tab'), null), null, 'nobody knows where the user is');
  assert.deepStrictEqual(go('type Password1!', { typing: true }), [{ action: 'type', text: 'Password1!' }]); assert.deepStrictEqual(go('Press A.'), [{ action: 'type', text: 'a' }]); assert.deepStrictEqual(go('open the notes app'), [{ action: 'open', app: 'Notes' }]);
  assert.deepStrictEqual(go('undo', { names: ['Undo'] }), [{ action: 'click', name: 'Undo' }], 'a button with just these words is meant'); assert.deepStrictEqual(go('zurück', { names: ['Zurück', 'Weiter'] }), [{ action: 'click', name: 'Zurück' }]); assert.strictEqual(go('open notes', { names: ['Notes'] }), null, 'the app or the button on the page: the AI looks');
});

test('simple requests: the apps of this computer are found by their names', () => {
  const dir = (l) => l.map((n) => ({ name: n, isDirectory: () => !/\.(app|lnk)$/.test(n) })); const mac = installed({ platform: 'darwin', list: (d) => dir(d === '/Applications' ? ['Text Edit.app', 'Tools', 'readme.txt'] : d === '/Applications/Tools' ? ['Meter.app'] : []) });
  assert.strictEqual(mac.get('textedit'), 'Text Edit'); assert.strictEqual(mac.get('meter'), 'Meter'); assert.ok(mac.get('finder')); assert.strictEqual(mac.get('readme.txt'), undefined);
  const win = installed({ platform: 'win32', env: { ProgramData: 'C:\\P' }, list: (d) => dir(/Programs$/.test(d) ? ['Excel.lnk'] : []) }); assert.strictEqual(win.get('excel'), 'Excel'); assert.strictEqual(win.get('notepad'), 'Notepad');
});

const run = async (task, { screen, isError = false, waiting = false, slow = 0, stop = 0, at = { browser: true, typing: false, names: [] }, context = '', message = '' } = {}) => {
  const did = []; const asked = []; const calls = []; const first = { content: [{ type: 'text', text: 'Started.' }], screen: 'Screen 1, all of it:\n"A" button 5,5', whole: true, rich: true };
  const tools = { call: async (n) => { calls.push(n); return n === 'swoopdive_start' ? first : { content: [{ type: 'text', text: 'Job ended (done): B [1 action, 1.0 s]' }] }; }, where: () => new Promise((r) => setTimeout(r, slow, at)), begin: () => ({ push: (s) => did.push(s), end: async () => ({ content: [{ type: 'text', text: message || '1 step done. Done.' }], screen, rich: true, isError, waiting }), drop: async () => ({ content: [{ type: 'text', text: 'Stopped.' }] }) }) };
  const fetchFn = async (u, q) => { asked.push(JSON.stringify(JSON.parse(q.body).messages.filter((m) => m.role === 'user').slice(-1))); return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'done B | It is there.\n' } }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }); };
  const events = []; const d = createChatDriver({ baseUrl: 'https://ai.example.org/v1', apiKey: 'svc_0123456789', model: 'm', tools: () => tools, hands: 'lines', retryMs: 1, fetchFn }); const t0 = Date.now(); if (stop) setTimeout(() => d.stop(), stop); const r = await d.run({ task, context, onEvent: (e) => events.push(e) }); r.took = Date.now() - t0; return { r, did, asked, calls, events };
};
test('simple requests: no AI is asked, unless nothing came of it or it did not work', async () => {
  const a = await run('scroll down', { screen: 'Screen 2:\n+ "B" 5,50' }); assert.deepStrictEqual([a.r.status, a.r.message, a.r.actions, a.asked.length, a.did], ['done', 'Done.', 1, 0, [{ action: 'scroll', dy: 20 }]]); assert.ok(a.calls.includes('swoopdive_finish'), 'the job is closed as done, not as stopped'); assert.ok(a.events.some((e) => e.kind === 'action' && e.ok));
  const b = await run('scroll down', { screen: 'Screen 2: nothing is different from screen 1.' }); assert.ok(b.asked.length >= 1); assert.match(b.asked[0], /Done already, without you: scroll.*Nothing on the screen is different/s);
  const c = await run('open browser', { screen: 'Screen 2:\n+ "B" 5,50', isError: true, message: 'Step 1 of 1: Not done: no app named browser.' }); assert.ok(c.asked.length >= 1); assert.match(c.asked[0], /no app named browser/);
  const d = await run('undo that', { screen: 'x', context: 'We talked about the list.' }); assert.ok(d.asked.length >= 1 && !d.did.length, 'with a talk before it, "that" may be something else'); assert.strictEqual((await run('next tab', { screen: 'x', context: 'We talked about the list.' })).asked.length, 0);
  const e = await run('reload', { screen: 'x', at: { browser: false, names: [] } }); assert.ok(e.asked.length >= 1 && !e.did.length);
});
test('simple requests: "done" is said only when it was, and what is said in the room is left alone', async () => {
  const held = await run('scroll down', { screen: 'x', waiting: true, message: 'You are using the mouse; waiting.' }); assert.ok(held.asked.length >= 1, 'the hands did nothing yet'); assert.ok(!held.events.some((e) => e.kind === 'action' && e.ok));
  const copy = await run('copy that', { screen: 'Screen 2: nothing is different from screen 1.' }); assert.deepStrictEqual([copy.r.status, copy.asked.length], ['done', 0], 'a copy shows nothing on the screen');
  const room = await run('scroll', { screen: 'Screen 2:\n+ "B" 5,50', context: 'It listens on. If this was not meant for you, answer NOTFORME.' }); assert.ok(room.asked.length >= 1 && !room.did.length);
  const late = await run('next tab', { screen: 'x', slow: 3000 }); assert.ok(late.asked.length >= 1 && !late.did.length && late.r.took < 2500, 'a slow app does not hold the job up');
  const stopped = await run('next tab', { screen: 'x', slow: 3000, stop: 200 }); assert.deepStrictEqual([stopped.r.status, stopped.asked.length, stopped.did.length], ['stopped', 0, 0]); assert.ok(stopped.r.took < 800);
});
