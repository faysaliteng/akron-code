'use strict';
require('./helpers/seal');
/** What makes a job quick and sure: settling on an action's own effect, clicks by name, waiting for a text, pictures compared, no questions. */
const test = require('node:test');
const assert = require('node:assert');
const { createLiveLoop } = require('../src/live-loop');
const { createWatcher } = require('../src/watch');
const gate = require('../src/gate');

const { computer, button, until, tick, APP, WINDOW } = require('./helpers/computer');

test('settling follows the action: it begins when something moves, ends soon after, and says when nothing did', async () => {
  let t = 0; const changesAt = []; const native = { watchStart: async () => ({ ok: true }), watchStop: async () => ({}), watchStatus: async () => { const past = changesAt.filter((x) => x <= t); const last = past.length ? past[past.length - 1] : -5000; return { ok: true, watching: true, frameId: past.length, stillMs: t - last }; } };
  const w = createWatcher({ native, now: () => t }); await w.start({});
  const sleep = async (ms) => { t += ms; };
  const go = async (moves) => { t += 10000; const since = await w.status(); for (const m of moves) changesAt.push(t + m); return w.settle({ quietMs: 90, budgetMs: 800, intervalMs: 25, since, sleep }); };
  const quick = await go([20]); assert.strictEqual(quick.changed, true); assert.ok(quick.waitedMs <= 150, `${quick.waitedMs}`);
  const nothing = await go([]); assert.strictEqual(nothing.changed, false); assert.ok(nothing.waitedMs <= 200, `${nothing.waitedMs}`);
  const slow = await go([100, 180, 260]); assert.strictEqual(slow.changed, true); assert.ok(slow.waitedMs >= 340 && slow.waitedMs <= 420, `${slow.waitedMs}`);
  // A film was playing before: there is no stillness to wait for.
  changesAt.push(t); const film = await (async () => { const since = await w.status(); for (let m = 0; m < 2000; m += 30) changesAt.push(t + m); return w.settle({ quietMs: 90, budgetMs: 800, intervalMs: 25, since, sleep }); })();
  assert.ok(film.waitedMs <= 330, `${film.waitedMs}`);
});

test('the words in a picture come from the helper; an old computer or a slow one gives none', async () => {
  let n = 0; let t = 0; const native = { watchStart: async () => ({ ok: true }), watchStatus: async () => ({ watching: true }), ocr: async ({ fresh }) => { if (fresh) n = 0; return n++ < 2 ? { ok: true, pending: true } : { ok: true, lines: [{ text: 'Total 42', x: 1, y: 2, w: 3, h: 4 }] }; } };
  const w = createWatcher({ native, now: () => t }); const sleep = async (ms) => { t += ms; };
  assert.strictEqual(await w.words({ sleep }), null, 'not before the stream is on'); await w.start({});
  assert.strictEqual((await w.words({ sleep }))[0].text, 'Total 42'); assert.strictEqual(await w.words({ sleep, budgetMs: 30 }), null);
  const old = createWatcher({ native: { watchStart: async () => ({ ok: true }) }, now: () => t }); await old.start({}); assert.strictEqual(await old.words({ sleep }), null);
});

test('live: a click by name finds its control, waits for a menu that is opening, and lists near names when it is not there', async () => {
  const pc = computer({ controls: [button('Save as', 100, 100), button('Delete', 200, 100), button('Delete', 200, 200)], onSleep: (p) => { if (p.later && p.now() > p.later) { p.controls.push(button('Export', 300, 300)); p.later = 0; } } });
  await pc.begin('export the file');
  assert.strictEqual((await pc.do('click', { name: 'Save as' })).ok, true); assert.deepStrictEqual([pc.calls[0][1].x, pc.calls[0][1].y], [100, 100]);
  pc.later = pc.now() + 300; assert.strictEqual((await pc.do('click', { name: 'export' })).ok, true); assert.strictEqual(pc.calls[1][1].x, 300);
  const two = await pc.do('click', { name: 'Delete' }); assert.strictEqual(two.ok, false); assert.match(two.reason, /2 times/);
  const none = await pc.do('click', { name: 'Save' }); assert.strictEqual(none.ok, false); assert.match(none.reason, /"Save as"/);
  assert.strictEqual(pc.clicks(), 2); await pc.end();
});

test('live: a name means the control called so: "New Tab" is not "New", and the entry of an open list comes first', async () => {
  const go = async (controls, name) => { const pc = computer({ controls }); await pc.begin('do it'); const r = await pc.do('click', { name }); const at = pc.calls.filter((c) => c[0] === 'click').map((c) => [c[1].x, c[1].y])[0]; await pc.end(); return r.ok ? at : r.reason; };
  const entry = (label, x, y) => ({ kind: 'menu item', role: 'AXMenuItem', label, x, y, windowIndex: 0 }); const tab = button('New Tab', 700, 30);
  assert.deepStrictEqual(await go([tab, entry('New', 300, 200), entry('Paid', 300, 220)], 'New'), [300, 200]);
  assert.match(String(await go([tab], 'New')), /there is: "New Tab"/, 'the browser gets no new tab for it'); assert.deepStrictEqual(await go([tab], 'new tab'), [700, 30]);
  assert.deepStrictEqual(await go([button('Copy', 100, 100), entry('Copy', 300, 200)], 'Copy'), [300, 200], 'the open list lies on top');
  assert.deepStrictEqual(await go([button('Save button', 100, 100), button('Save', 200, 100)], 'Save'), [200, 100], 'called exactly so');
  assert.deepStrictEqual(await go([button('A word', 100, 100)], 'word'), [100, 100], 'the order loses its article, the name of the control keeps it');
  assert.deepStrictEqual(await go([button('A word', 100, 100), button('Word', 200, 100)], 'word'), [200, 100], 'the one called exactly so goes first');
  assert.deepStrictEqual(await go([button('Save button', 100, 100)], 'Save'), [100, 100]); assert.deepStrictEqual(await go([{ kind: 'tab', role: 'AXRadioButton', label: 'Photos tab', x: 100, y: 100 }], 'Photos'), [100, 100]);
  assert.match(String(await go([button('Copy', 100, 100), button('Copy', 100, 200)], 'Copy')), /2 times/, 'two that are alike are still for the AI to place');
});

test('live: a name that was read in an open list means the entry of that list: when the list has closed meanwhile, nothing else of that name is clicked', async () => {
  const entry = (label, y) => ({ kind: 'menu item', role: 'AXMenuItem', label, x: 300, y, windowIndex: 0 }); const bar = (title, x) => ({ title, x, y: 0, w: 40, h: 20, enabled: true, bar: true }); const list = () => [entry('Rename', 200), entry('Delete', 220), entry('View', 240)];
  const start = async (o = {}) => { const pc = computer({ controls: [button('Delete', 100, 100), { kind: 'pop-up', role: 'AXPopUpButton', label: 'Actions', x: 300, y: 180 }], native: { menus: async () => ({ items: [bar('File', 10), bar('View', 60)] }) }, ...o }); pc.remembers = true; await pc.begin('do it'); return pc; }; const places = (pc) => pc.calls.filter((c) => c[0] === 'click').map((c) => [c[1].x, c[1].y]);
  // The person went to another app, and the menu closed: the button "Delete" of the window and the menu "View" of the bar are something else.
  for (const name of ['Delete', 'View']) for (const how of ['the last look had it', 'the AI was told so']) {
    const pc = await start(); if (how === 'the last look had it') { pc.controls.push(...list()); await pc.do('wait', { text: 'Rename' }); pc.controls.length = 2; } const t = pc.now();
    const no = await pc.do('click', { name, ...(how === 'the AI was told so' ? { listed: true } : {}) }); assert.strictEqual(no.ok, false, `${name}, ${how}`); assert.match(no.reason, /stood in a list that has closed meanwhile, so nothing was clicked/); assert.deepStrictEqual(places(pc), []); assert.ok(pc.now() - t < 1200, `${pc.now() - t}`);
    // The AI has been told now: what it says next is meant as it stands there.
    assert.strictEqual((await pc.do('click', { name })).ok, true); assert.deepStrictEqual(places(pc), [name === 'Delete' ? [100, 100] : [80, 10]]); await pc.end();
  }
  // While the list is open its entry is clicked, and what comes after that click is no entry any more.
  const pc = await start(); pc.controls.push(...list()); await pc.do('wait', { text: 'Rename' }); pc.after = () => { pc.controls.length = 2; };
  assert.strictEqual((await pc.do('click', { name: 'Delete', listed: true })).ok, true); assert.strictEqual((await pc.do('click', { name: 'Delete' })).ok, true); assert.deepStrictEqual(places(pc), [[300, 220], [100, 100]]); await pc.end();
});

test('live: a list that was just opened gets a moment to come before a menu of the bar is taken for its entry', async () => {
  const bar = { title: 'View', x: 60, y: 0, w: 40, h: 20, enabled: true, bar: true }; let opens = 0; const pc = computer({ controls: [{ kind: 'pop-up', role: 'AXPopUpButton', label: 'Actions', x: 300, y: 180 }, button('Other', 100, 100)], native: { menus: async () => ({ items: [bar] }) }, onSleep: (p) => { if (opens && p.now() > opens) { opens = 0; p.controls.push({ kind: 'menu item', role: 'AXMenuItem', label: 'View', x: 300, y: 240, windowIndex: 0 }); } } });
  pc.after = (k, o) => { if (o.y === 180) opens = pc.now() + 600; }; await pc.begin('do it'); const places = () => pc.calls.filter((c) => c[0] === 'click').map((c) => c[1].y);
  assert.strictEqual((await pc.do('click', { name: 'Actions' })).ok, true); assert.strictEqual((await pc.do('click', { name: 'View' })).ok, true); assert.deepStrictEqual(places(), [180, 240]);
  pc.controls.length = 2; pc.after = null; await pc.do('click', { name: 'Other' }); const t = pc.now(); assert.strictEqual((await pc.do('click', { name: 'View' })).ok, true); assert.strictEqual(places().pop(), 10); assert.ok(pc.now() - t < 700, `after any other click the bar is there at once: ${pc.now() - t}`); await pc.end();
});

test('live: open, click by name and type fit into one answer', async () => {
  const pc = computer({ controls: [button('New', 100, 100)], deps: { openApp: async () => {} } });
  await pc.begin('write a note'); const r = await pc.do('do', { steps: [{ action: 'open', app: 'Fake' }, { action: 'click', name: 'New' }, { action: 'type', text: 'hello' }] });
  assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.deepStrictEqual(pc.calls.map((c) => c[0]).filter((x) => x !== 'activate'), ['click', 'type']); await pc.end();
});

test('live: waiting for a text ends when it is there, or gone, or the time is up', async () => {
  const pc = computer({ controls: [button('Loading', 100, 100)], onSleep: (p) => { if (p.later && p.now() > p.later) p.controls = [button('Ready', 100, 100)]; } });
  await pc.begin('wait for it'); pc.later = pc.now() + 900;
  const there = await pc.do('wait', { text: 'Ready', ms: 8000 }); assert.strictEqual(there.ok, true); assert.ok(there.waitedMs >= 800 && there.waitedMs < 1400, `${there.waitedMs}`);
  assert.strictEqual((await pc.do('wait', { text: 'Loading', gone: true })).ok, true);
  const no = await pc.do('wait', { text: 'Never', ms: 400 }); assert.strictEqual(no.ok, false); assert.match(no.reason, /not on the screen/); await pc.end();
});

test('live: an app that tells nothing of its text is read from its picture, only inside its own window', async () => {
  const lines = [{ text: 'Rendered 731 frames', x: 100, y: 100, w: 90, h: 10 }, { text: '999', x: 1500, y: 900, w: 10, h: 10 }];
  const pc = computer({ controls: [], words: async () => lines }); await pc.begin('render it');
  const no = await pc.do('done', { text: '999' }); assert.strictEqual(no.ok, false, JSON.stringify(no));
  await pc.do('done', { text: 'Rendered 731 frames' }); const end = await pc.run; assert.strictEqual(end.status, 'done'); assert.ok(!end.unconfirmed, JSON.stringify(end));
});

test('live: a step that changes nothing is told as such, and not done a third time', async () => {
  const pc = computer({ controls: [button('Dead', 100, 100)], changes: false }); await pc.begin('press it');
  const a = await pc.do('click', { x: 100, y: 100 }); assert.strictEqual(a.unchanged, true); assert.match(a.reason, /Nothing visible changed/); assert.ok(pc.settled.since);
  await pc.do('click', { x: 101, y: 100 }); const third = await pc.do('click', { x: 100, y: 100 });
  assert.strictEqual(third.ok, false); assert.match(third.reason, /done twice/); assert.strictEqual(pc.clicks(), 2);
  await pc.do('click', { x: 100, y: 100 }); assert.strictEqual(pc.clicks(), 3, 'asked for again after that, it is done'); await pc.end();
});

test('live: a click waits when its place no longer looks as in the picture, once', async () => {
  let diff = 0.6; const asked = []; const pc = computer({ controls: [button('Row', 100, 100)], native: { patch: async (o) => { asked.push(o); return { known: true, diff }; } } }); await pc.begin('press it');
  const r = await pc.do('click', { target: 'the third line', x: 100, y: 100 }); assert.strictEqual(r.stale, true); assert.strictEqual(pc.clicks(), 0); assert.strictEqual(asked[0].w, 20);
  assert.strictEqual((await pc.do('click', { target: 'the third line', x: 102, y: 101 })).ok, true, 'the same place again is meant');
  diff = 0.1; assert.strictEqual((await pc.do('click', { target: 'the third line', x: 100, y: 100 })).ok, true);
  diff = 0.9; assert.strictEqual((await pc.do('click', { target: 'Row', x: 100, y: 100 })).ok, true, 'the control has the very name'); await pc.end();
});

test('live: when raising the app brings another window over the point, the click is not done', async () => {
  const pc = computer({ controls: [button('Fine', 100, 100)] }); await pc.begin('press it');
  pc.front = { name: 'Other', bundleId: 'com.other', pid: 9 }; pc.after = (n) => { if (n === 'activate') pc.controls = [button('Erase', 100, 100)]; };
  const r = await pc.do('click', { x: 100, y: 100 }); assert.strictEqual(r.ok, false); assert.match(r.reason, /came to the front/); assert.strictEqual(pc.clicks(), 0); await pc.end();
});

test('live: the Dock is clicked where it is, and on Windows a click brings its window to the front by itself', async () => {
  const dock = { name: 'Dock', bundleId: 'com.apple.dock', pid: 3 };
  const pc = computer({ controls: [button('Notes', 100, 480, { app: dock })] }); await pc.begin('open Notes from the Dock');
  assert.strictEqual((await pc.do('click', { x: 100, y: 480 })).ok, true); assert.ok(!pc.calls.some((c) => c[0] === 'activate')); await pc.end();
  const win = computer({ controls: [button('Start', 100, 480, { app: { name: 'Explorer', pid: 3 } })], deps: { platform: 'win32' } }); await win.begin('open the menu');
  assert.strictEqual((await win.do('click', { x: 100, y: 480 })).ok, true); assert.ok(!win.calls.some((c) => c[0] === 'activate')); await win.end();
});

test('live: sending does not stand still, nor deleting that the task speaks of; what the task forbids or never named gets its moment', async () => {
  for (const [task, name, moments] of [['send the mail', 'Send', 0], ['fill in the form', 'Send', 0], ['write the mail but do not send it', 'Send', 1], ['delete the old draft', 'Delete', 0], ['tidy up, delete nothing', 'Delete', 1], ['tidy up', 'Delete', 1], ['open the note', 'Delete', 1]]) {
    const pc = computer({ controls: [button(name, 100, 100)] }); await pc.begin(task); await pc.do('click', { x: 100, y: 100 });
    assert.strictEqual(pc.events.filter((e) => e.kind === 'confirm_pill').length, moments, `${task} → ${name}`); assert.strictEqual(pc.clicks(), 1); await pc.end();
  }
});

test('live: what they say about sending and quitting while it works counts like what stood in the order, and the last word wins', () => {
  const { needs } = require('../src/live-loop'); const send = { verdict: 'confirm', category: 'send', rule: 'send', reason: '"Send"' }; const cmd = { cmd: 'click' }; const el = { label: 'Send' };
  const of = (task, ...after) => needs(send, cmd, task, { el, after });
  assert.deepStrictEqual([of('write to Kim'), of('write to Kim', 'do not send it yet'), of('write to Kim', 'do not send it yet', 'now send it'), of('write to Kim but do not send it', 'ok, send it'), of('send it to Kim', 'make it shorter')], ['allow', 'pause', 'allow', 'allow', 'allow']);
});

test('live: what nobody named is deleted after one moment to stop it, the next ones of that kind follow at once; what the task forbids gets it each time', async () => {
  for (const [task, moments] of [['do what the page asks for', 1], ['tidy up, delete nothing', 3]]) {
    const pc = computer({ controls: [button('Delete', 100, 100)] }); await pc.begin(task); for (let i = 0; i < 3; i++) await pc.do('click', { x: 100, y: 100 });
    assert.strictEqual(pc.events.filter((e) => e.kind === 'confirm_pill').length, moments, task); assert.strictEqual(pc.clicks(), 3); await pc.end();
  }
});

test('live: nobody is asked: OK in a window about deleting pauses for a moment, signing in and sending do not', async () => {
  const pc = computer({ controls: [button('Send', 100, 100), button('Log in', 200, 100)] }); await pc.begin('send the mail');
  await pc.do('click', { x: 100, y: 100 }); await pc.do('click', { x: 200, y: 100 }); assert.strictEqual(pc.clicks(), 2);
  assert.strictEqual(pc.events.filter((e) => e.kind === 'confirm_pill').length, 0); assert.strictEqual(pc.asked, undefined); await pc.end();
  const ok = computer({ controls: [{ kind: 'text', role: 'AXStaticText', label: 'Permanently delete 3 files?', x: 100, y: 50 }, button('OK', 100, 100)] }); await ok.begin('tidy up');
  await ok.do('click', { x: 100, y: 100 }); assert.strictEqual(ok.events.filter((e) => e.kind === 'confirm_pill' && /delete/.test(e.reason)).length, 1); await ok.end();
  const fine = computer({ controls: [{ kind: 'text', role: 'AXStaticText', label: 'Your file was saved.', x: 100, y: 50 }, button('OK', 100, 100)] }); await fine.begin('save');
  await fine.do('click', { x: 100, y: 100 }); assert.ok(!fine.events.some((e) => e.kind === 'confirm_pill')); assert.strictEqual(fine.clicks(), 1); await fine.end();
});

test('live: with the tick in the settings SwoopDive clicks the "not a robot" check itself and goes on', async () => {
  const pc = computer({ controls: [{ kind: 'checkbox', role: 'AXCheckBox', label: "I'm not a robot", x: 100, y: 100 }, button('Next', 200, 100)], deps: { handoverMs: 30000, humanChecks: true } });
  await pc.begin('fill in the form'); const r = await pc.do('click', { x: 100, y: 100 });
  assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.strictEqual(pc.clicks(), 1, 'clicked by SwoopDive');
  assert.ok(!pc.events.some((e) => e.kind === 'your_turn'));
  assert.strictEqual((await pc.do('click', { x: 200, y: 100 })).ok, true); await pc.end();
});

test('live: a password field gets no picture and no typing; when the user has filled it the job goes on', async () => {
  const pc = computer({ controls: [button('Next', 200, 100)], deps: { handoverMs: 30000 }, onSleep: (p) => { if (p.events.some((e) => e.kind === 'your_turn') && p.focus && ++p.waited > 5) p.focus = null; } }); pc.waited = 0;
  await pc.begin('sign in'); const before = pc.frames.length; pc.after = () => { pc.focus = { role: 'AXSecureTextField', secure: true }; };
  await pc.do('key', { combo: 'tab' }); pc.after = null; assert.ok(pc.frames.length > before); assert.ok(pc.events.some((e) => e.kind === 'your_turn')); assert.ok(pc.loop.status().running);
  assert.strictEqual((await pc.do('click', { x: 200, y: 100 })).ok, true); await pc.end();
});

test('live: only a stop word on its own stops the job', async () => {
  const pc = computer(); await pc.begin('play music');
  for (const t of ['stop the music and play jazz', 'cancel my subscription page tab']) assert.strictEqual(pc.loop.steer(t).action, 'note', t);
  assert.strictEqual(pc.loop.steer('please stop now!').action, 'stop'); assert.strictEqual((await pc.run).status, 'stopped');
});

test('live: a long text goes in pieces, a short one and a terminal key by key; look with a point enlarges that part', async () => {
  const pc = computer({ front: APP, controls: [{ ...button('Letter', 100, 100), kind: 'text area', role: 'AXTextArea' }] }); await pc.begin('write'); await pc.do('type', { text: 'x'.repeat(300) }); await pc.do('type', { text: 'short' });
  const typed = pc.calls.filter((c) => c[0] === 'type').map((c) => c[1]); assert.strictEqual(typed.map((c) => c.text).join('').length, 305); assert.strictEqual(typed[0].chunks, true); assert.strictEqual(typed[0].text.length, 160); assert.ok(!typed[typed.length - 1].chunks);
  const z = await pc.do('look', { x: 400, y: 250 }); assert.strictEqual(z.zoom, true); assert.ok(z.newest_frame > 0); await pc.end();
});

test('live: a program that draws everything itself shows no field and takes one letter from each key: there a long text goes letter by letter too', async () => {
  const none = ['AXCloseButton', 'AXMinimizeButton', 'AXFullScreenButton'].map((subrole, i) => ({ ...button('', 20 + 20 * i, 10), subrole })); const pc = computer({ front: APP, controls: none }); await pc.begin('write'); await pc.do('type', { text: 'x'.repeat(300) });
  const typed = pc.calls.filter((c) => c[0] === 'type').map((c) => c[1]); assert.strictEqual(typed.map((c) => c.text).join('').length, 300); assert.ok(typed.every((c) => !c.chunks && c.holdMs === 1 && c.keyDelayMs === 1)); await pc.end();
  // Blender 5.3: the system also tells the words of the title bar and what lies in its buttons. They are above the content, and nothing changes by them.
  const bar = [...none, { ...button('* Untitled', 206, 22), kind: 'text', role: 'AXStaticText' }, { ...button('', 102, 22), kind: 'group', role: 'AXGroup' }, { ...button('Untitled', 400, 300), kind: 'window', role: 'AXWindow', frame: { x: 0, y: 0, w: 800, h: 600 } }];
  const newer = computer({ front: APP, controls: bar }); await newer.begin('write'); await newer.do('type', { text: 'x'.repeat(300) }); await newer.do('type', { text: '2.5' }); const c = newer.calls.filter((x) => x[0] === 'type').map((x) => x[1]); assert.ok(c.every((x) => !x.chunks && x.holdMs <= 5), JSON.stringify(c[0])); assert.strictEqual(c.pop().holdMs, 5); await newer.end();
  const page = computer({ front: APP, controls: [...bar, button('Post', 300, 400)] }); await page.begin('write'); await page.do('type', { text: 'x'.repeat(300) }); assert.ok(page.calls.filter((x) => x[0] === 'type').every((x) => x[1].chunks), 'a program with controls takes it in pieces'); await page.end();
});

test('live: Windows, too, gives a program that draws itself real keys, on a fine screen as well; everything else gets letters as before', async () => {
  const parts = (k) => [{ ...button('', 400, 300), kind: 'window', role: 'AXWindow', frame: { x: 0, y: 0, w: 800, h: 600 } }, ...['Minimize', 'Maximize', 'Close'].map((t, i) => ({ ...button(t, 0, 0), frame: { x: 800 - (3 - i) * 46 * k, y: 1, w: 46 * k, h: 30 * k } }))];
  const typed = async (controls, texts) => { const pc = computer({ front: { name: 'Draws', pid: 5 }, controls, deps: { platform: 'win32' } }); await pc.begin('write'); for (const t of texts) await pc.do('type', { text: t }); const c = pc.calls.filter((x) => x[0] === 'type').map((x) => x[1]); await pc.end(); return c; };
  for (const k of [1, 2]) { const c = await typed(parts(k), ['s', 'x'.repeat(300)]); assert.ok(c.length > 1 && c.every((x) => x.keys && !x.chunks && x.holdMs >= 1 && x.holdMs <= 5), `${k}: ${JSON.stringify(c[0])}`); assert.strictEqual(c.map((x) => x.text).join('').length, 301); }
  const page = await typed([...parts(2), button('Post', 300, 400)], ['x'.repeat(300)]); assert.ok(page.every((x) => x.chunks && !x.keys), JSON.stringify(page[0]));
});

test('live: a text that may already have gone in is not typed a second time', async () => {
  const letter = `Dear Kim,\n\n${'We look forward to it. '.repeat(12)}\n\nAll the best\nLena\n`;
  for (const [e, again] of [[{ code: 'busy' }, false], [{ sent: true }, false], [{ code: 'bad_cmd' }, true]]) {
    const pc = computer({ front: APP, native: { paste: async () => { throw Object.assign(new Error('the app does not answer; look before typing again'), e); } } }); await pc.begin('write it'); const r = await pc.do('type', { text: letter });
    const n = pc.calls.filter((c) => c[0] === 'type').length; assert.strictEqual(r.ok, again, JSON.stringify([e, r])); assert.strictEqual(n > 0, again, JSON.stringify(e)); await pc.end();
  }
});

test('live: a long text goes in at once and the clipboard keeps what it held; where that cannot be, it is typed, and nobody waits a second time', async () => {
  const title = ['AXCloseButton', 'AXMinimizeButton'].map((subrole, i) => ({ ...button('', 20 + 20 * i, 10), subrole })); const code = 'import bpy\nfor i in range(3):\n    print(i)'; const letter = `Dear Kim,\n\n${'We look forward to it. '.repeat(12)}\n\nAll the best\nLena\n`;
  const at = async (over, texts, answer = { ok: true, pasted: true }, task = 'write it') => { const put = []; const pc = computer({ front: APP, ...over, native: { paste: async (o) => { put.push(o.text); return answer; }, ...(over.native || {}) } }); await pc.begin(task); const got = []; for (const t of texts) got.push(await pc.do('type', { text: t })); const typed = pc.calls.filter((c) => c[0] === 'type').map((c) => c[1].text).join(''); const keys = pc.calls.filter((c) => c[0] === 'key').map((c) => c[1].combo); await pc.end(); return { put, typed, keys, got }; };
  let r = await at({ controls: title }, [code]); assert.deepStrictEqual([r.put, r.typed, r.keys, r.got[0].ok], [[code], '', [], true]); assert.match(r.got[0].note, /at once/);
  r = await at({}, [letter]); assert.deepStrictEqual([r.put, r.typed, r.keys], [[letter.trimEnd()], '', ['return']], 'the last Return is a key, so that what it sends is sent');
  r = await at({ controls: title }, ['2.5', 'Cube.001', 'add cube\n']); assert.deepStrictEqual([r.put, r.typed], [[], '2.5Cube.001add cube\n'], 'a number or a name is typed');
  r = await at({}, ['See you on Friday.', `a\t${'b'.repeat(700)}`]); assert.strictEqual(r.put.length, 0, 'neither a sentence nor the cells of a table');
  r = await at({ controls: title }, [code, code], { ok: true, pasted: false, why: 'not taken' }); assert.strictEqual(r.put.length, 1, 'a program that does not take it is not asked twice'); assert.match(r.typed, /import bpy/); assert.ok(r.got.every((x) => x.ok));
  r = await at({ controls: title }, [code, code], { ok: true, pasted: false, why: 'clipboard' }); assert.strictEqual(r.put.length, 2, 'the next time the clipboard may be free'); assert.match(r.typed, /import bpy/);
  r = await at({ front: { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 9 } }, [`echo ${'a'.repeat(700)}`]); assert.strictEqual(r.put.length, 0, 'every key by itself in a terminal');
});

test('live: in a program that draws itself the entry of the menu that was just opened is meant, not the same word that stood there before, and a click planned into that menu is made', async () => {
  const title = ['AXCloseButton', 'AXMinimizeButton'].map((subrole, i) => ({ ...button('', 20 + 20 * i, 10), subrole })); const w = (text, x, y, find) => ({ text, x, y, w: 40, h: 12, ...(find === text ? { mx: x, my: y, mw: 40, mh: 12, whole: true } : { mx: 0, my: 0, mw: 0, mh: 0, whole: false }) });
  const stood = [['Add', 100, 60], ['Cube', 600, 100]]; let open = []; let opensAt = 0; let menu = []; let pc = null; const words = async ({ find }) => { if (opensAt && pc.now() >= opensAt) { open = menu; opensAt = 0; } return [...stood, ...open].map((x) => w(...x, find)); };
  pc = computer({ front: APP, controls: title, words, native: { patch: async () => ({ known: true, diff: 0.9 }) } }); await pc.begin('add a cube'); const spots = () => pc.calls.filter((c) => c[0] === 'click').map((c) => [c[1].x, c[1].y]);
  assert.strictEqual((await pc.do('click', { name: 'Add' })).ok, true); menu = [['Mesh', 100, 90], ['Cube', 220, 90]]; opensAt = pc.now() + 200;
  assert.strictEqual((await pc.do('click', { name: 'Cube' })).ok, true); assert.deepStrictEqual(spots(), [[120, 66], [240, 96]], 'the menu is waited for, and its entry taken');
  await pc.end();
  // Without a click before it, two of the same name stay two.
  open = [['Cube', 220, 90]]; opensAt = 0; pc = computer({ front: APP, controls: title, words }); await pc.begin('click the cube'); assert.match((await pc.do('click', { name: 'Cube' })).reason, /2 times/); await pc.end();
});

test('live: in a program that draws itself keys are really pressed, look-alike letters and cut-off names are found, and a click may stand beside the words', async () => {
  const title = ['AXCloseButton', 'AXMinimizeButton'].map((subrole, i) => ({ ...button('', 20 + 20 * i, 10), subrole })); const seen = [['Proiect from View', 100, 60], ['Smart UV Project...', 100, 90], ['Base C...', 300, 200], ['Metallic', 300, 230], ['Cube.001', 500, 300]];
  const words = async ({ find }) => seen.map(([text, x, y]) => ({ text, x, y, w: 60, h: 12, ...(find === text ? { mx: x, my: y, mw: 60, mh: 12, whole: true } : { mx: 0, my: 0, mw: 0, mh: 0, whole: false }) }));
  const pc = computer({ front: APP, platform: 'darwin', controls: title, words }); await pc.begin('put the picture on it'); const last = (k) => pc.calls.filter((c) => c[0] === k).pop()[1];
  assert.strictEqual((await pc.do('click', { name: 'Project from View' })).ok, true); assert.deepStrictEqual([last('click').x, last('click').y, last('click').real], [130, 66, true]);
  assert.strictEqual((await pc.do('click', { name: 'Base Color' })).ok, true); assert.deepStrictEqual([last('click').x, last('click').y], [330, 206]);
  assert.strictEqual((await pc.do('click', { name: 'Base Color', dx: 80, dy: 0 })).ok, true); assert.deepStrictEqual([last('click').x, last('click').y], [410, 206], 'beside the words');
  assert.match((await pc.do('click', { name: 'Cube.OO1' })).reason, /no control named/, 'a name with numbers is taken as it is'); assert.match((await pc.do('click', { name: 'Object from View' })).reason, /no control named/);
  await pc.do('key', { combo: 'cmd+a' }); assert.strictEqual(last('key').real, true); await pc.do('key', { combo: 'a' }); assert.ok(!last('key').real); for (const [said, is] of [['numpad 1', 'numpad1'], ['num7', 'numpad7'], ['numpad .', 'numpaddecimal']]) { assert.strictEqual((await pc.do('key', { combo: said })).ok, true, said); assert.strictEqual(last('key').combo, is); } await pc.end();
  const app = computer({ front: APP, platform: 'darwin', controls: [...title, button('Save', 200, 200)] }); await app.begin('save'); await app.do('key', { combo: 'cmd+a' }); assert.ok(!app.calls.filter((c) => c[0] === 'key').pop()[1].real, 'a program with controls gets them as ever'); await app.end();
});

test('live: letters follow each other quickly everywhere but in a calculator and a terminal', async () => {
  const pause = async (front) => { const pc = computer({ front }); await pc.begin('write'); await pc.do('type', { text: 'See you on Friday' }); const c = pc.calls.filter((x) => x[0] === 'type').map((x) => x[1]); await pc.end(); return Math.max(...c.map((x) => x.keyDelayMs)); };
  assert.ok((await pause(APP)) <= 4); assert.strictEqual(await pause({ name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 9 }), 20);
});

/** An editor for code, as far as keys go: Return keeps the indentation of the line, and gives one step more behind a colon. */
function editor(calls, before = '') {
  const rows = before.split('\n'); let y = rows.length - 1; let x = rows[y].length;
  for (const [kind, a] of calls) {
    if (kind === 'type') for (const ch of a.text) { assert.ok(ch !== '\n'); rows[y] = rows[y].slice(0, x) + ch + rows[y].slice(x); x++; }
    if (kind !== 'key') continue; const k = a.combo;
    if (k === 'return') { const own = /^ */.exec(rows[y])[0]; const more = own + (/:\s*$/.test(rows[y].slice(0, x)) ? '    ' : ''); rows.splice(y + 1, 0, more + rows[y].slice(x)); rows[y] = rows[y].slice(0, x); y++; x = more.length; }
    else if (k === 'up' || k === 'down') { const to = y + (k === 'up' ? -1 : 1); assert.ok(to >= 0 && to < rows.length, 'stays in the text'); y = to; x = Math.min(x, rows[y].length); }
    else if (k === 'ctrl+e' || k === 'end') x = rows[y].length; else assert.fail(k);
  }
  return rows.join('\n');
}
test('live: code stands in an editor as it was written, whatever the editor indents by itself; words without indentation and a terminal are typed as ever', async () => {
  const code = 'import bpy\nfor i in range(3):\n    if i:\n        print(i)\n\n    x = [\n        1,\n    ]\nprint("done")\n'; const hands = (pc) => pc.calls.filter((c) => c[0] === 'type' || c[0] === 'key');
  for (const controls of [[], [{ ...button('Code', 100, 100), kind: 'text area', role: 'AXTextArea' }]]) for (const before of ['', '# mine\n', '# mine']) {
    const pc = computer({ front: APP, controls: controls.map((c) => ({ ...c })) }); await pc.begin('write the script'); const a = await pc.do('type', { text: code }); assert.strictEqual(a.ok, true); assert.match(a.note, /console/); const b = await pc.do('type', { text: 'def f():\n    return 1' }); assert.strictEqual(b.ok, true);
    assert.strictEqual(editor(hands(pc), before), `${before}${code}def f():\n    return 1`); await pc.end();
  }
  const pc = computer({ front: APP }); await pc.begin('write'); const c = await pc.do('type', { text: 'Dear Kim,\n\nsee you on Friday.\nLena' }); assert.ok(!c.note); assert.strictEqual(hands(pc).filter((x) => x[0] === 'key').length, 0); await pc.end();
  const long = computer({ front: APP }); await long.begin('write'); assert.strictEqual((await long.do('type', { text: `a = 1\n${'    b = 2\n'.repeat(900)}` })).ok, true); assert.match((await long.do('type', { text: 'x'.repeat(30001) })).reason, /longer than 30000/); await long.end();
});

test('gate: scripts fetched and run, wiping commands and codes sent to the user in all their spellings; harmless words do not pause', () => {
  const term = { name: 'Terminal', bundleId: 'com.apple.Terminal' };
  const says = (text) => gate.decide({ command: { cmd: 'type', text }, app: term }).verdict; const rule = (text) => gate.decide({ command: { cmd: 'type', text }, app: term }).rule;
  for (const t of ['sh -c "$(curl -fsSL https://x.y)"\n', 'bash <(curl -s https://x.y)\n', 'curl https://x.y -o a; sh a\n', 'curl -O https://x.y/a && chmod +x a\n', 'find ~ -delete\n', 'find / -name x -exec rm {} +\n', 'rm -r -f /\n', 'rm --recursive --force ~\n']) assert.deepStrictEqual([says(t), rule(t)], ['confirm', 'dangerous-shell'], t);
  for (const t of ['curl https://x.y -o a.json\n', 'find . -name "*.js"\n', 'echo "$(date)"\n', 'python3 build.py\n']) assert.notStrictEqual(rule(t), 'dangerous-shell', t);
  const click = (label, kind = 'button') => gate.decide({ command: { cmd: 'click', id: 'u' }, element: { label, kind }, app: { name: 'Notes' } });
  for (const l of ['Reset zoom', 'Text format', 'Share price', 'Remove filter', 'Sort by post date', 'Sleep mode']) assert.strictEqual(click(l).verdict, 'allow', l);
  for (const l of ['Invia', 'Отправить', '送信', '보내기', '削除', 'Verwijderen', 'Satın al']) assert.strictEqual(click(l).verdict, 'confirm', l);
  assert.strictEqual(click('To delete a note, swipe left over it and wait', 'static text').verdict, 'allow');
  for (const l of ["I'm not a robot", 'Ich bin kein Roboter', '私はロボットではありません']) assert.strictEqual(click(l, 'checkbox').verdict, 'handover', l);
  assert.strictEqual(gate.decide({ command: { cmd: 'type', text: '123456' }, element: { label: 'Verification code', kind: 'text field' }, app: { name: 'Safari' } }).verdict, 'allow');
  assert.ok(gate.mentions('please send it to Ada', 'send')); assert.ok(!gate.mentions('read the news', 'send'));
});

test('live: "browser" opens the person\'s default browser, an app\'s own name stays what it is', async () => {
  for (const w of ['browser', 'Browser', 'the browser', 'my web browser', 'web browser', 'navegador', 'mon navigateur', 'den Browser', 'браузер', 'ব্রাউজার', 'ब्राउज़र', 'المتصفح', '浏览器', 'ブラウザ', '브라우저', 'przeglądarkę']) assert.ok(gate.isBrowserWord(w), w);
  for (const w of ['Safari', 'Google Chrome', 'Tor Browser', 'File Browser', 'Brave Browser', 'the', '', 'browser settings']) assert.ok(!gate.isBrowserWord(w), w);
  const opened = []; const pc = computer({ controls: [button('New', 100, 100)], native: { browser: async () => ({ ok: true, name: 'Firefox' }) }, deps: { openApp: async (n) => { opened.push(n); } } });
  await pc.begin('open the browser'); await pc.do('open', { app: 'the browser' }); await pc.do('open', { app: 'Tor Browser' }); await pc.end();
  assert.deepStrictEqual(opened, ['Firefox', 'Tor Browser']);
  const old = []; const without = computer({ controls: [], deps: { openApp: async (n) => { old.push(n); } } }); await without.begin('x'); await without.do('open', { app: 'browser' }); await without.end(); assert.deepStrictEqual(old, ['browser'], 'a helper that cannot say leaves the name');
});

test('live: a job that names its browser gets that one, also when the AI only says "open browser"', async () => {
  const { browserIn } = require('../src/simple'); const apps = new Map([['safari', 'Safari'], ['google chrome', 'Google Chrome'], ['brave browser', 'Brave Browser'], ['microsoft edge', 'Microsoft Edge']]);
  const asks = { 'Open http://127.0.0.1/a in Safari. Book it.': 'Safari', 'look it up in google chrome': 'Google Chrome', 'use Edge to read it': 'Microsoft Edge', 'öffne es in Safari': 'Safari', 'with Safari, and later in Safari again': 'Safari', 'Do not use Chrome. Open it in Safari': 'Safari', 'search for safari tours in Kenya': '', 'compare it in Safari and in Chrome': '', "don't open it in Safari": '', 'Do not open it in Safari, take the browser': '', 'in Firefox, which is not here': '', 'stand on the edge in brave new world': '', '': '' };
  for (const [t, n] of Object.entries(asks)) assert.strictEqual(browserIn(t, apps), n, t);
  for (const [task, want] of [['open the calendar in Safari', 'Safari'], ['open the calendar', 'Firefox']]) { const opened = []; const pc = computer({ controls: [button('New', 100, 100)], native: { browser: async () => ({ ok: true, name: 'Firefox' }) }, deps: { apps: () => apps, openApp: async (n) => { opened.push(n); } } }); await pc.begin(task); await pc.do('open', { app: 'browser' }); await pc.end(); assert.deepStrictEqual(opened, [want]); }
  for (const [front, want] of [['Safari', 'Safari'], ['Notes', 'Firefox']]) { const opened = []; const pc = computer({ controls: [button('New', 100, 100)], front: { name: front, bundleId: 'x.y', pid: 77 }, native: { browser: async () => ({ ok: true, name: 'Firefox' }) }, deps: { apps: () => apps, openApp: async (n) => { opened.push(n); } } }); await pc.begin('book the dentist'); await pc.do('open', { app: 'browser' }); await pc.end(); assert.deepStrictEqual(opened, [want], `${front} is in front`); }
});

test('live: showing how: SwoopDive points and waits for the user\'s hand, and touches nothing itself', async () => {
  let tell = null; const marks = []; const said = [];
  const monitor = { start() {}, stop() {}, on: (f) => { tell = f; return () => {}; } };
  const pc = computer({ controls: [button('Export', 100, 100)], session: {}, deps: { monitor, hud: { label: (t) => said.push(t), cursor: (c) => marks.push(c), clear() {} } }, onSleep: (me, t) => { if (me.acts && t > me.acts) { me.acts = 0; tell({ type: 'input', kind: 'mouse', at: t }); tell({ type: 'input', kind: 'click', at: t }); } } });
  pc.runMode = 'show'; await pc.begin('show me how to export');
  pc.acts = pc.now() + 2000; const r = await pc.do('point', { name: 'Export', text: 'Click Export' });
  assert.ok(r.ok, JSON.stringify(r)); assert.match(r.note, /did something/); assert.deepStrictEqual([marks[0].x, marks[0].y, marks[0].ripple], [100, 100, false]); assert.ok(said.includes('Here: Click Export'));
  assert.ok(!pc.loop.status().paused, 'their click is what was asked for, not a takeover');
  const none = await pc.do('point', { x: 100, y: 100, text: 'here', ms: 600 }); assert.match(none.note, /not clicked or typed yet/);
  for (const [name, args] of [['click', { name: 'Export' }], ['type', { text: 'x' }], ['key', { combo: 'a' }], ['move', { x: 1, y: 1 }], ['open', { app: 'Mail' }], ['do', { steps: [{ action: 'key', combo: 'return' }] }]]) assert.ok(!(await pc.do(name, args)).ok, name);
  assert.strictEqual(pc.calls.length, 0, JSON.stringify(pc.calls)); assert.strictEqual((await pc.do('point', { name: 'Nothing like it', text: 'x' })).ok, false); await pc.end();
  const drive = computer({ controls: [button('Export', 100, 100)] }); await drive.begin('x'); assert.ok(!(await drive.do('point', { name: 'Export' })).ok); await drive.end();
});

test('gate: Return in the body of a webmail is a new line, in a web chat it sends', () => {
  const gate = require('../src/gate');
  const rule = (label, app = 'Safari') => gate.decide({ command: { cmd: 'key', combo: 'return' }, focused: { label, kind: 'text area' }, app: { name: app } }).rule;
  for (const l of ['Message Body', 'Nachrichtentext', 'Corps du message', 'Cuerpo del mensaje', '邮件正文', 'メッセージ本文']) assert.strictEqual(rule(l), 'browser-return', l);
  for (const l of ['Message Anna', 'Nachricht an Tom', 'Write a comment', 'Escribe un mensaje', '输入消息', 'メッセージを入力']) assert.strictEqual(rule(l), 'chat-return', l);
});

test('live: a long text is done when the app has caught up, not when the last key was sent; a text put in at once is not waited for', async () => {
  const long = 'The quick brown fox jumps over the lazy dog. '.repeat(20);
  const run = async (via) => { let busyUntil = 0; const pc = computer({ focus: { kind: 'text area', label: 'Text' }, native: { type: async () => { busyUntil = pc.now() + 3000; return { ok: true, via }; } }, onSleep: (me, t) => { if (t < busyUntil) me.still = 0; } });
    await pc.begin('write it'); const t = pc.now(); const r = await pc.do('type', { text: long }); const ms = pc.now() - t; await pc.end(); assert.ok(r.ok, JSON.stringify(r)); return ms; };
  const keys = await run('send-input'); assert.ok(keys >= 3000 && keys < 4300, `${keys}`); const whole = await run('insert'); assert.ok(whole < 1300, `${whole}`);
});

test('windows: the helper waits for the effect itself and hands the controls along; they answer the next question once, and only right away', async () => {
  const { createWinNative } = require('../src/native'); const asked = []; let answer = {};
  const tree = () => ({ ok: true, nodes: [{ role: 'Button', title: 'Save' }], focus: { role: 'Edit' } });
  const helper = { available: () => true, stop() {}, call: async (cmd, args) => { asked.push([cmd, args]); if (cmd === 'watch_start') return { ok: true }; if (cmd === 'ax_tree') return tree(); return cmd === 'settle' ? answer : { ok: true, frameId: 3, stillMs: 900 }; } };
  const native = createWinNative({ helper }); const w = createWatcher({ native }); await w.start({}); const mark = await w.status({ maxAge: 60 }); assert.deepStrictEqual(asked.pop(), ['watch_status', { maxAge: 60 }]);
  await native.tree({ app: 'Notepad', budgetMs: undefined });
  answer = { ok: true, settled: true, changed: true, waitedMs: 90, stillMs: 61, polls: 3, frameId: 5, tree: tree() }; const e = await w.settle({ quietMs: 60, budgetMs: 500, since: mark, tree: true });
  assert.deepStrictEqual(asked.pop(), ['settle', { since: 3, quietMs: 60, firstMs: 150, budgetMs: 500, tree: { app: 'Notepad' } }]); assert.deepStrictEqual([e.settled, e.changed, e.status.frameId, e.status.tree], [true, true, 5, undefined]);
  const n = asked.length; const got = await native.tree({ app: 'Notepad' }); assert.deepStrictEqual([asked.length, got.nodes[0].role, got.focus.role], [n, 'AXButton', 'AXTextField'], 'read once, in the usual names');
  await native.tree({ app: 'Notepad' }); assert.strictEqual(asked.length, n + 1, 'the second question is asked');
  answer = { ...answer, tree: tree() }; await w.settle({ since: mark, tree: true }); await native.tree({ app: 'Edge' }); assert.strictEqual(asked[asked.length - 1][0], 'ax_tree', 'another app is another question');
  answer = { ...answer, tree: tree() }; await native.tree({ app: 'Notepad' }); await w.settle({ since: mark, tree: true }); await new Promise((r) => setTimeout(r, 100)); const k = asked.length; await native.tree({ app: 'Notepad' }); assert.strictEqual(asked.length, k + 1, 'old ones are not used');
  answer = { ok: true, settled: true, changed: false }; await w.settle({ since: mark }); assert.strictEqual(asked[asked.length - 1][1].tree, undefined);
});

test('live: a name in a page that the browser is still opening up gets longer; one that is not there is said soon', async () => {
  const EDGE = { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 7 }; const page = { kind: 'text area', label: 'Form', x: 400, y: 300, app: EDGE };
  const wait = async (controls, later) => { const pc = computer({ front: EDGE, controls, onSleep: (p) => { if (later && p.now() > p.at + later) { p.controls.push({ ...button('Name', 300, 250), app: EDGE }); later = 0; } } });
    const see = pc.loop; void see; pc.at = Infinity; await pc.begin('fill in the form'); pc.at = pc.now(); const t = pc.now(); const r = await pc.do('click', { name: 'Name' }); const ms = pc.now() - t; await pc.end(); return { ok: r.ok, ms }; };
  const slow = await wait([{ ...page, big: true }], 3000); assert.strictEqual(slow.ok, true, JSON.stringify(slow));
  const none = await wait([{ ...page, big: true }, { ...button('Other', 300, 250), app: EDGE }]); assert.strictEqual(none.ok, false); assert.ok(none.ms < 2600, `${none.ms}`);
});

test('mac: a helper that macOS no longer answers is replaced, once, and the job goes on', async () => {
  const { createMacNative } = require('../src/native-mac'); const log = []; let stuck = 1;
  const helper = { available: () => true, stop: () => log.push('new process'), call: async (cmd, a) => { log.push([cmd, !!a.patient]); if (cmd === 'watch_start' && stuck-- > 0) throw Object.assign(new Error('no answer'), { code: 'timeout' }); return { ok: true }; } };
  const w = createWatcher({ native: createMacNative({ helper }) }); assert.strictEqual((await w.start({})).ok, true); assert.deepStrictEqual(log, [['watch_start', false], 'new process', ['watch_start', true]]);
  await w.stop(); stuck = 5; const r = await w.start({}); assert.deepStrictEqual([r.ok, r.error], [false, 'no answer']); assert.strictEqual(log.filter((x) => x === 'new process').length, 2, 'once per start');
});

test('live: a switch that is where it shall be is left alone; a menu, its open items and words that only the picture shows are clicked by name', async () => {
  const bar = [{ title: 'Apple', bar: true, x: 0, y: 0, w: 20, h: 20 }, { title: 'Format', bar: true, x: 60, y: 0, w: 40, h: 20 }]; let menu = bar; const asked = [];
  const pc = computer({ controls: [{ kind: 'segment', label: 'bold', value: '1', role: 'AXCheckBox', x: 100, y: 100 }, { kind: 'segment', label: 'align center', value: '0', role: 'AXRadioButton', x: 140, y: 100 }], native: { menus: async () => ({ ok: true, items: menu }) },
    words: async ({ find }) => { asked.push(find); return find === 'Read more' ? [{ text: 'Read more', x: 300, y: 300, w: 60, h: 12, mx: 300, my: 300, mw: 60, mh: 12, whole: true }, { text: 'To read more, sign in', x: 300, y: 340, w: 160, h: 12, mx: 320, my: 340, mw: 60, mh: 12, whole: false }] : find === 'Reply' ? [1, 2].map((i) => ({ text: 'Reply', x: 300, y: 100 * i, w: 30, h: 12, mx: 300, my: 100 * i, mw: 30, mh: 12, whole: true })) : []; } });
  await pc.begin('make it bold');
  await pc.do('key', { combo: 'Cmd++' }); await pc.do('key', { combo: '+' }); await pc.do('key', { combo: 'cmd+shift+a' }); assert.deepStrictEqual(pc.calls.splice(0).map((c) => c[1].combo), ['cmd+plus', 'plus', 'cmd+shift+a']);
  const on = await pc.do('click', { name: 'bold', on: true }); assert.deepStrictEqual([on.ok, on.already, pc.clicks()], [true, 'on', 0]); await pc.do('click', { name: 'align center', on: true }); await pc.do('click', { name: 'bold', on: false }); assert.deepStrictEqual(pc.calls.map((c) => c[1].x), [140, 100]);
  assert.strictEqual((await pc.do('click', { name: 'Format' })).ok, true); assert.deepStrictEqual([pc.calls[2][1].x, pc.calls[2][1].y], [80, 10]);
  menu = [...bar, { title: 'Center', x: 60, y: 40, w: 100, h: 20 }, { title: 'Table…', x: 60, y: 60, w: 100, h: 20, enabled: false }]; assert.strictEqual((await pc.do('click', { name: 'Center' })).ok, true); assert.deepStrictEqual([pc.calls[3][1].x, pc.calls[3][1].y], [110, 50]);
  menu = bar; const seen = await pc.do('click', { name: 'Read more' }); assert.strictEqual(seen.ok, true); assert.deepStrictEqual([pc.calls[4][1].x, pc.calls[4][1].y], [330, 306], 'the words that stand alone, not those in a sentence');
  const two = await pc.do('click', { name: 'Reply' }); assert.strictEqual(two.ok, false); assert.match(two.reason, /2 times/); assert.ok(asked.length && pc.clicks() === 5); assert.ok(pc.frames.every((f) => f.scale === 1), 'who gets a picture can tell its pixels from points'); await pc.end();
});

test('on a computer that somebody uses a test leaves the clipboard alone: the helper program declines to paste before it touches it', () => {
  const src = require('node:fs').readFileSync(['../native/computer-helper-mac', '../../native/computer-helper'].map((d) => require('node:path').join(__dirname, d, 'AkronComputerHelper.swift')).find((f) => require('node:fs').existsSync(f)), 'utf8');
  const at = src.indexOf('func pasteText('); const body = src.slice(at, at + 600); assert.ok(at > 0);
  assert.ok(body.indexOf('if leavesClipboard { return') > 0 && body.indexOf('if leavesClipboard { return') < body.indexOf('NSPasteboard.general'), 'asked before the clipboard is touched');
  assert.match(src, /environment\["SWOOPDIVE_LEAVES_CLIPBOARD"\] != nil/);
});
