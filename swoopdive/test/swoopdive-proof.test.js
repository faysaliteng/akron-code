'use strict';
require('./helpers/seal');
/** What counts as being on the screen: a proof at the end of a long field, one quoted as a listing cuts it off, and the going of the very thing that was clicked. Each of them cost one more answer of the AI, or three seconds of waiting. */
const test = require('node:test'); const assert = require('node:assert');
const { computer, button } = require('./helpers/computer');
const LONG = 'We met at the station at nine and walked along the river until the rain came down on us.'; const END = 'Ben brings the keys on Friday.';
/** A field as the listing tells it: its value cut off after 80 letters, and what the view knows of it to its end. */
const box = (kind, text, o = {}) => ({ kind, label: 'Notes', value: text.length > 80 ? `${text.slice(0, 79)}…` : text, ...(text.length > 80 && kind !== 'combo box' ? { written: text } : {}), x: 300, y: 200, w: 400, h: 60, ...o });
const text = (label, x, y, o = {}) => ({ kind: 'text', label, x, y, ...o });
/** Writes `END` behind what stands in the field, with `want` as the proof. */
async function adds(kind, { want = END, had = LONG, whole = true } = {}) {
  let now = had; const reads = []; const pc = computer({ controls: [box(kind, had), button('Close', 700, 40)], native: whole ? { node: async (o) => { reads.push(o.index); return { ok: true, text: o.index === 0 ? now : '' }; } } : {} });
  pc.after = (name) => { if (name === 'type') { now = `${had} ${END}`; pc.controls = [box(kind, now), button('Close', 700, 40)]; } };
  await pc.begin('Add a sentence to the notes'); reads.length = 0; const r = await pc.do('do', { steps: [{ action: 'type', text: ` ${END}` }], expect: want }); const open = pc.loop.status().running; const out = open ? null : await pc.run; const n = reads.length; if (open) await pc.end(); return { r, out, reads: n };
}

test('proof: what was written at the end of a long field stands on the screen, whatever kind of field it is', async () => {
  for (const kind of ['field', 'search field', 'combo box', 'text area']) { const x = await adds(kind); assert.ok(x.out, `${kind}: ${x.r && x.r.reason}`); assert.deepStrictEqual([x.out.status, x.out.message], ['done', `"${END}" is on the screen.`], kind); }
});

test('proof: what the view knows of a field already is not read once more, and is enough where nothing else can be read', async () => {
  for (const kind of ['field', 'text area']) { const x = await adds(kind, { whole: false }); assert.ok(x.out, `${kind}: ${x.r && x.r.reason}`); assert.strictEqual(x.out.status, 'done'); }
});

test('proof: words that stood at the end of a long field before the job prove nothing', async () => {
  for (const kind of ['field', 'combo box', 'text area']) { const x = await adds(kind, { want: 'until the rain came down on us.' }); assert.strictEqual(x.out, null, kind); assert.match(x.r.reason, /was on the screen before these steps already/, kind); }
});

test('proof: a field in a window behind, and one for a password or a card, say nothing', async () => {
  for (const o of [{ windowIndex: 2 }, { secure: true }, { card: true }]) { const pc = computer({ front: { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }, controls: [button('Close', 700, 40), text('Notes of today', 300, 100)] }); pc.listed = true; pc.popups = [{ n: 2, frame: { x: 200, y: 200, w: 300, h: 200 } }];
    pc.after = (name) => { if (name === 'type') pc.controls = [...pc.controls, box('field', `${LONG} ${END}`, { value: '', ...o })]; }; await pc.begin('Add it'); const r = await pc.do('do', { steps: [{ action: 'type', text: 'x' }], expect: END }); assert.ok(pc.loop.status().running, JSON.stringify(o)); assert.match(r.reason, /is not on the screen/); await pc.end(); }
});

test('proof: words quoted with the dots of a shortened text stand for its beginning', async () => {
  const say = async (want, shown) => { const pc = computer({ controls: [button('Send', 100, 100), text('Nothing new', 300, 100)] }); pc.after = (name) => { if (name === 'type') pc.controls = [button('Send', 100, 100), text(shown, 300, 160)]; }; await pc.begin('Send it'); const r = await pc.do('do', { steps: [{ action: 'type', text: 'x' }], expect: want }); const open = pc.loop.status().running; if (open) { await pc.end(); return r.reason; } return (await pc.run).status; };
  assert.strictEqual(await say('You: We met at the station at nine and walked along the riv…', `You: ${LONG}`), 'done'); assert.strictEqual(await say('We met at the station at nine …', `You: ${LONG}`), 'done');
  assert.match(await say('You: We met at the station at ten and walked along the riv…', `You: ${LONG}`), /is not on the screen/, 'other words'); assert.match(await say('Sending…', 'Sending is free from 20 euros'), /is not on the screen/, 'a short word with dots is meant with them');
});

/** Clicks "Post", waits for it to go; `then(t)`: what the page shows t ms after the click. */
async function goes(then, { before = [button('Post', 700, 300)], between, more = {}, name = { name: 'Post' }, want = 'Post' } = {}) {
  let at = null; const pc = computer({ controls: before, onSleep: (c, t) => { if (at != null) { c.controls = then(t - at); c.still = Math.min(c.still, 100 + t - at); } }, ...more }); pc.after = (n) => { if (n === 'click' && at == null) { at = pc.now(); pc.controls = then(0); } };
  await pc.begin('Publish it'); const c = await pc.do('click', name); assert.ok(c.ok, c.reason); if (between) await pc.do(...between); const t = pc.now(); const r = await pc.do('wait', { text: want, gone: true, ms: 6000 }); const ms = pc.now() - t; await pc.end(); return { ok: r.ok, reason: r.reason || '', ms, all: pc.now() - at };
}
const FEED = [button('New post', 100, 60), text('You: Hello from the post office', 400, 240)];

test('wait gone: the button that was just clicked is meant, not every text with its word in it', async () => {
  for (const name of [{ name: 'Post' }, { x: 700, y: 300 }]) { const x = await goes(() => FEED, { name }); assert.ok(x.ok, x.reason); assert.ok(x.ms < 800, `${x.ms}`); }
  const twin = button('Post', 100, 60); const x = await goes(() => [twin, FEED[1]], { before: [twin, button('Post', 700, 300)], name: { x: 700, y: 300 } }); assert.ok(x.ok, `the other one of that name was there before: ${x.reason}`); assert.ok(x.ms < 800, `${x.ms}`);
});

test('wait gone: while its place says that it is at work it is still there; so it is where the page only moved it, and where nothing happens', async () => {
  for (const busy of [button('Posting…', 700, 300), button('Posting', 700, 300, { enabled: false }), button('Post', 700, 300, { enabled: false }), button('Post', 700, 380)]) { const x = await goes((t) => (t < 1800 ? [...FEED, busy] : FEED)); assert.ok(x.ok, `${busy.label}: ${x.reason}`); assert.ok(x.all >= 1800 && x.all < 3000, `${busy.label} ${busy.y}: ${x.all}`); }
  const x = await goes(() => [button('Post', 700, 300)]); assert.strictEqual(x.ok, false); assert.match(x.reason, /still on the screen/);
});

test('wait gone: other words, a step in between and a view that was cut short are judged by the words on the screen, as before', async () => {
  let x = await goes(() => [...FEED, text('Uploading', 300, 400)], { want: 'Uploading' }); assert.strictEqual(x.ok, false); x = await goes(() => FEED, { between: ['key', { combo: 'tab' }] }); assert.strictEqual(x.ok, false, 'the words may mean something else by now');
  const cut = { deps: {} }; let n = 0; const pc = computer({ controls: [button('Post', 700, 300)], ...cut }); pc.after = (k) => { if (k === 'click') { n++; pc.controls = FEED; pc.slow = ['Post']; } }; await pc.begin('Publish it'); await pc.do('click', { name: 'Post' }); const r = await pc.do('wait', { text: 'Post', gone: true, ms: 1500 }); await pc.end(); assert.strictEqual(n, 1); assert.strictEqual(r.ok, false, 'what was not read to its end does not say that it has gone');
});

test('wait gone: the title of the dialog whose button was clicked has gone, also where a button somewhere else is called the same', async () => {
  const post = button('Post', 700, 300); for (const kind of ['text', 'heading 2', 'dialog']) for (const before of [[text('New post', 400, 20, { kind }), post], [text('New post', 400, 20, { kind }), post, FEED[0]]]) { const x = await goes(() => FEED, { before, want: 'New post' }); assert.ok(x.ok, `${kind}: ${x.reason}`); assert.ok(x.ms < 800, `${kind}: ${x.ms}`); }
  for (const there of [text('New post', 400, 20), text('New post', 400, 320), text('New post: sending…', 400, 20), button('New post', 400, 20), text('New post is on its way', 300, 420)]) { const x = await goes((t) => (t < 1800 ? [...FEED, there] : FEED), { before: [text('New post', 400, 20), post], want: 'New post' }); assert.ok(x.ok, `${there.kind} ${there.label}: ${x.reason}`); assert.ok(x.all >= 1800 && x.all < 3000, `${there.kind} ${there.label} ${there.y}: ${x.all}`); }
  const x = await goes(() => [FEED[0], text('New post', 400, 20), post], { before: [text('New post', 400, 20), post], want: 'New post' }); assert.strictEqual(x.ok, false); assert.match(x.reason, /still on the screen/);
});

test('click: a long text that is shown whole is found by all of its words, and by its beginning with the dots; other words and a second one like it are not it', async () => {
  const SAID = `You: ${LONG}`; const long = (kind, y = 200, o = {}) => text(`${SAID.slice(0, 59)}…`, 300, y, { kind, role: kind === 'text' ? 'AXStaticText' : 'AXHeading', whole: SAID, w: 400, h: 30, ...o }); const go = async (controls, name) => { const pc = computer({ controls: [button('Home', 60, 40), ...controls] }); await pc.begin('open it'); const r = await pc.do('click', { name }); await pc.end(); return { ok: r.ok, n: pc.clicks(), reason: r.reason || '' }; };
  for (const kind of ['text', 'heading 2']) for (const name of [SAID, SAID.toUpperCase(), `${SAID.slice(0, 45)}…`]) { const x = await go([long(kind)], name); assert.ok(x.ok && x.n === 1, `${kind} ${name}: ${x.reason}`); }
  for (const [controls, name] of [[[long('text')], `${SAID} And then?`], [[long('text')], 'You: We met at the station at ten and walked along the…'], [[long('text')], 'You: We…'], [[long('text'), long('text', 300)], SAID]]) { const x = await go(controls, name); assert.ok(!x.ok && x.n === 0, name); }
});
