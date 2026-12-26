'use strict';
require('./helpers/seal');
/** Faults that a fresh pair of eyes found in the repairs of 0.9.1, each kept here as the case that showed it. */
const test = require('node:test'); const assert = require('node:assert'); const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W(); const { ui, B: Bx } = require('./helpers/screen');
const { computer } = require('./helpers/computer'); const { screenWords, meanwhile } = require('../src/screen-words');

test('found: "remove Anna and Bob" in a list whose names are buttons as big as Remove never takes Carl', async () => {
  for (const inWords of [false, true]) {
    let l = ['Anna', 'Bob', 'Carl', 'Dora']; const s = ui({ patch: async () => ({ ok: true, known: true, diff: 0 }), controls: () => l.flatMap((n, i) => [Bx(n, 100, 98 + i * 40, 80, 24), Bx('Remove', 400, 98 + i * 40, 80, 24)]), onClick: (c) => { if (c && c.title === 'Remove') { l = l.filter((_, i) => 98 + i * 40 !== c.y); s.changed(); } }, ...(inWords ? { inWords } : {}) });
    await s.tools.call('swoopdive_start', { task: 'remove Anna and Bob' }); let r; const st = [{ action: 'click', x: 440, y: 110 }, { action: 'click', x: 440, y: 150 }]; if (inWords) { const b = s.tools.begin('swoopdive_steps', {}); for (const x of st) b.push(x); r = await b.end({}); } else r = await s.tools.call('swoopdive_steps', { steps: st });
    assert.deepStrictEqual(l, ['Bob', 'Carl', 'Dora']); assert.ok(r.isError); await s.tools.close();
  }
  // Also where the button has a name that says nothing of taking away: Bob stands higher up now, so the list has moved.
  const rows = require('../src/rows'); const card = (label, x, y) => ({ kind: 'button', label, center: { x, y }, frame: { x: x - 40, y: y - 12, w: 80, h: 24 } }); const el = card('Next', 400, 150); const was = { words: ['bob'], tol: 12 }; const me = { name: 'button next', y: 150 };
  assert.equal(rows.movedRow(was, rows.ofSnapshot({ elements: [card('Bob', 100, 110), card('Next', 400, 110), card('Carl', 100, 150), el] }), el, me), 'carl');
  assert.equal(rows.movedRow(was, rows.ofSnapshot({ elements: [card('Carl', 100, 150), el] }), el, me), '', 'a card beside it that only shows another word');
});

/** A reflex that clicks at these times (ms), on a screen that `change` paints. */
async function reflex(clicks, change, { page = false, times = 30, ms = 20000, controls = [{ kind: 'heading', label: 'Get ready', x: 300, y: 60 }] } = {}) {
  let t1 = 0; const done = () => clicks.filter((c) => c <= t1).length; const react = { start: async () => ({ ok: true }), status: async () => ({ ok: true, on: done() < times, done: done(), page, spots: done() ? [[100, 100]] : [] }), stop: async () => ({ ok: true, on: false, done: done() }) };
  const pc = computer({ controls, native: { react }, onSleep: (c, t) => { t1 = t; c.still = 0; change(c, t); } });
  await pc.begin('Click the circles'); const t = pc.now(); const r = await pc.do('react', { color: 'blue', times, ms }); const took = pc.now() - t; await pc.end(); return { r, took, done: done(), said: r.note || r.reason };
}
test('found: "Get ready" that gives way to a score is the same page, and the reflex waits for what comes', async () => {
  const head = (label) => [{ kind: 'heading', label, x: 300, y: 60 }]; const every = (from, n, step = 500) => Array.from({ length: n }, (_, i) => from + i * step);
  const say = (...l) => l.map((label, i) => ({ kind: i ? 'text' : 'heading', label, x: 300, y: 200 + i * 40 })); const web = (at, ...l) => [{ kind: 'text field', label: 'smart search field', value: at, x: 400, y: 20 }, { kind: 'web area', label: 'Test', x: 400, y: 300, big: true }, ...say(...l)];
  // Another view of the same page, in place: it stops there soon, whoever watches the page.
  for (const page of [true, false]) for (const at of [['shop/game', 'shop/order'], ['shop', 'shop'], ['', '']]) {
    const v = (a, ...l) => (a ? web(a, ...l) : say(...l)); const r = await reflex(every(400, 40, 400), (c, t) => { c.controls = t < 4000 ? v(at[0], 'Click every blue circle', 'Level one') : v(at[1], 'Your order', 'Pay now', 'Two pieces', 'Delivery'); }, { page, controls: v(at[0], 'Click every blue circle', 'Level one') }); assert.match(r.said, /another page came up/, `${page} ${at}`); assert.ok(r.done <= 18, `${r.done} clicks, ${page} ${at}`);
  }
  // Whoever waits for the first light of a reaction test is not sent away because the words changed at its beginning, or, where the page is known to be there still, later.
  for (const [page, when] of [[true, 300], [false, 300], [true, 2000]]) { const r = await reflex([6500], (c, t) => { c.controls = head(t < when ? 'Click to start' : 'Wait for green'); }, { page, times: 1, ms: 30000, controls: head('Click to start') }); assert.equal(r.done, 1, `${page} ${when}: ${r.said}`); }
  let x = await reflex(every(4500, 12), (c, t) => { c.controls = head(t < 2000 ? 'Get ready' : `Score ${Math.floor(t / 500)}`); }, { times: 12 }); assert.equal(x.done, 12, x.said);
  x = await reflex(every(4200, 12), (c, t) => { c.controls = head(t < 3200 ? `${3 - Math.floor(t / 1000)}` : 'Score'); }, { times: 12 }); assert.equal(x.done, 12, x.said);
  x = await reflex(every(1000, 30), (c, t) => { c.controls = head(t < 3500 ? 'Go!' : t < 9000 ? 'Good!' : 'Very good!'); }); assert.equal(x.done, 30, x.said);
  x = await reflex(every(1000, 5), (c, t) => { c.controls = head(t < 4000 ? 'Go!' : 'Fill in the form'); }); assert.equal(x.done, 5); assert.match(x.said, /another page came up/); assert.ok(x.took < 9500, `${x.took}`);
});

test('found: what was done before the job was stopped, or before the line to the AI broke, is told', async () => {
  const w = k.screen([B('Next', 100, 100), B('Save', 220, 100), T('Welcome', 300, 50)]); w.onDid = () => w.set([B('Next', 100, 100), B('Save', 220, 100), T(`Step ${w.did.length} of 2`, 300, 50)]); let d = null; const seen = [];
  const f = k.claude([async (q, c, say) => { const part = (text) => say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }); part('click Next\nclick Save\nwait 3000\nclick Next\n'); for (let i = 0; i < 100 && w.did.length < 2; i++) await sleep(20); await sleep(60); d.stop(); return null; }]);
  d = k.claudeDriver(f, w.tools); const r = await d.run({ task: 'press Next, then Save', onEvent: (e) => seen.push(e) }); assert.equal(r.status, 'stopped'); assert.equal(w.did.length, 2); const told = seen.filter((e) => e.kind === 'action').map((e) => e.command); assert.ok(told.some((x) => /Next/.test(x)) && told.some((x) => /Save/.test(x)), JSON.stringify(seen).slice(0, 400)); await w.tools.close();
  // A line that could not be done is told as that.
  const w2 = k.screen([B('Next', 100, 100), B('Save', 220, 100), T('Welcome', 300, 50)]); w2.onDid = () => w2.set([B('Next', 100, 100), B('Save', 220, 100), T(`Step ${w2.did.length} of 2`, 300, 50)]); const seen2 = []; let d2 = null;
  const f2 = k.claude([async (q, c, say) => { say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'click Next\nclick Nowhere\nclick Save\n' } } }); await sleep(5000); d2.stop(); return null; }]); d2 = k.claudeDriver(f2, w2.tools);
  await d2.run({ task: 'press Next', onEvent: (e) => seen2.push(e) }); assert.deepStrictEqual(seen2.filter((e) => e.kind === 'action').map((e) => [/Next|Nowhere/.exec(e.command)[0], e.ok]), [['Next', true], ['Nowhere', false]], JSON.stringify(seen2).slice(0, 500)); assert.equal(w2.did.length, 1); await w2.tools.close();
});

test('found: the first light of a row is not lost when the screen is told just then', () => {
  const rest = [238, 238, 238]; const C = { green: [40, 160, 70], black: [34, 34, 34], pink: [238, 106, 167] }; const ev = (ms, ago, color, now = rest) => ({ x: 100, y: 100, w: 130, h: 130, ms, ago, color, now }); const f = { scale: 1 }; const on = { page: 'a', list: [] };
  assert.equal(meanwhile([{ ...ev(900, 1300, C.pink), told: true }], f, on, 'a', 10000), '', 'nothing has followed yet: the screen itself has told it');
  assert.match(meanwhile([ev(900, 100, C.black)], f, on, 'a', 11000), /Meanwhile at 165,165, oldest first: pink 0\.9 s, black 0\.9 s; now light gray/); assert.match(meanwhile([ev(900, 100, C.green)], f, on, 'a', 12400), /pink 0\.9 s, black 0\.9 s, green 0\.9 s/);
  const long = { page: 'a', list: [] }; meanwhile([{ ...ev(20000, 1300, C.pink), told: true }], f, long, 'a', 10000); assert.doesNotMatch(meanwhile([ev(900, 100, C.black)], f, long, 'a', 11000), /pink/, 'what stood there for long is no light');
  // It changed a moment ago and was told at rest: the color at rest is no light.
  const calm = { page: 'a', list: [] }; assert.equal(meanwhile([{ ...ev(3000, 900, rest, C.pink), told: true }], f, calm, 'a', 10000), ''); assert.match(meanwhile([ev(900, 100, C.pink), ev(900, 50, C.black)], f, calm, 'a', 10200), /oldest first: pink 0\.9 s, black 0\.9 s; now/);
  // Twenty places that change twice are still no message.
  const many = { page: 'a', list: [] }; const spot = (i, o) => ({ ...ev(900, 100, C.pink), x: (i % 5) * 200, y: Math.floor(i / 5) * 180, ...o }); meanwhile(Array.from({ length: 20 }, (_, i) => spot(i, { told: true })), f, many, 'a', 10000); assert.equal(meanwhile(Array.from({ length: 20 }, (_, i) => spot(i, { color: C.black })), f, many, 'a', 11000), '');
  // The light of one's own click is told, and it is not the first of the row that comes after it.
  const mine = { page: 'a', list: [], after: 9500 }; assert.match(meanwhile([ev(400, 200, C.green)], f, mine, 'a', 10000), /green 0\.4 s/); assert.equal(meanwhile([ev(900, 100, C.pink)], f, mine, 'a', 12000), 'Meanwhile at 165,165: pink 0.9 s; now light gray');
});

test('found: a pad that lights up in its own color, only brighter, is told', () => {
  const dark = [40, 160, 70]; const lit = [120, 230, 140]; const f = { scale: 1 }; const kept = { page: 'a', list: [] }; const ev = (color, now, ms, ago) => ({ x: 100, y: 100, w: 130, h: 130, ms, ago, color, now });
  assert.equal(meanwhile([ev(lit, dark, 500, 100)], f, kept, 'a', 10000), 'Meanwhile at 165,165: lighter green 0.5 s; now green'); assert.equal(meanwhile([ev(dark, lit, 400, 700), ev(lit, dark, 500, 200)], f, kept, 'a', 11000), 'Meanwhile at 165,165, from its beginning, oldest first: lighter green 0.5 s, green 0.4 s, lighter green 0.5 s; now green');
  assert.equal(meanwhile([ev([44, 166, 74], dark, 500, 100)], f), '', 'a tremble is nothing'); const on = { page: 'a', list: [] }; meanwhile([{ ...ev(lit, dark, 500, 100), told: true }], f, on, 'a', 10000); assert.match(meanwhile([ev(dark, lit, 400, 700), ev(lit, dark, 500, 200)], f, on, 'a', 11000), /oldest first: lighter green 0\.5 s, green 0\.4 s, lighter green/);
});

test('found: a click that could not be done, or an address that was not read this time, does not cut a row of lights', async () => {
  const rest = [238, 238, 238]; const C = { pink: [238, 106, 167], green: [40, 160, 70] }; const f = { scale: 1 }; const ev = (color, ms, ago) => ({ x: 100, y: 100, w: 130, h: 130, ms, ago, color, now: rest });
  for (const [one, two, whole] of [['5|site.org/a', '5|', true], ['5|', '5|site.org/a', true], ['5|site.org/a', '5|site.org/b', false], ['5|', '6|', false]]) { const kept = { page: '', list: [] }; meanwhile([ev(C.pink, 900, 100)], f, kept, one, 10000); assert.equal(/pink/.test(meanwhile([ev(rest, 400, 900), ev(C.green, 900, 0)], f, kept, two, 11300)), whole, `${one} ${two}`); }
  // The buttons are still off while the lights go on: "click green" is refused, and the row is told from its beginning all the same. After a click that was done it begins anew.
  for (const [name, whole] of [['Nowhere', true], ['Next', false]]) {
    const w = k.screen([B('Next', 100, 100), T('Remember the lights', 300, 50)]); w.onDid = () => w.set([B('Next', 100, 100), T('Remember the lights, go', 300, 50)]); let T0 = 0; let mark = 0; let row = [[300, 'pink'], [700, null], [900, 'green'], [1300, null]];
    w.parts.native.diary = async ({ mark: m }) => { const t = Date.now() - T0; const events = []; for (let i = 0; T0 && i + 1 < row.length; i++) { const [b, c] = row[i]; const e = row[i + 1][0]; if (e > mark && e <= t) events.push({ x: 100, y: 200, w: 130, h: 130, ms: e - b, ago: t - e, color: c ? C[c] : rest, now: rest, told: b < mark }); } if (m) mark = t; return { ok: true, events }; };
    await w.tools.call('swoopdive_start', { task: 'remember the lights' }); T0 = Date.now(); mark = 0; await sleep(750); const r1 = await w.tools.call('swoopdive_step', { action: 'look' }); assert.match(r1.screen, /Meanwhile at \d+,\d+: pink 0\.4 s/); const r2 = await w.tools.call('swoopdive_step', { action: 'click', name }); assert.equal(!!r2.isError, whole);
    const at = Date.now() - T0; if (at < 1500) await sleep(1500 - at); if (!whole) { const g = Date.now() - T0; row = [...row, [g, 'green'], [g + 300, null]]; await sleep(400); } const r3 = await w.tools.call('swoopdive_step', { action: 'look' }); const said = `${r2.screen}\n${r3.screen}`; assert.equal(/from its beginning, oldest first: pink 0\.4 s, light gray 0\.2 s, green 0\.4 s/.test(said), whole, `${name}: ${said}`); await w.tools.close();
  }
});

test('found: the second card of one answer is taken where it stands now, when the column moved up after the first', async () => {
  const cards = (l, x) => l.map((t, i) => T(t, x, 100 + i * 40)); const names = (w) => w.did.map((d) => d[1]);
  // A board: two cards to another column, with the places that were told. Without it the second drag took "Call the printer".
  let left = ['Fix the door', 'Renew the sign', 'Plan the party', 'Call the printer']; let right = ['Paint the wall']; const all = () => [T('Later', 100, 60), T('Today', 400, 60), ...cards(left, 100), ...cards(right, 400)]; let w = k.screen(all());
  w.onDid = (kind, hit) => { if (kind !== 'drag' || !hit) return; left = left.filter((x) => x !== hit.label); right = [hit.label, ...right]; w.set(all()); };
  let f = k.claude(['drag 100 100 > 400 100\ndrag 100 180 > 400 100\n', 'done "Today" | Both are there.']); await k.claudeDriver(f, w.tools).run({ task: 'drag what is urgent into Today', onEvent() {} }); assert.deepStrictEqual(names(w), ['Fix the door', 'Plan the party']); assert.deepStrictEqual(left, ['Renew the sign', 'Call the printer']); await w.tools.close();
  // Two lists where a click moves a name over: the same place twice means whatever comes to it.
  let a = ['Anna', 'Bob', 'Carl']; let b = []; const both = () => [T('Guests', 100, 60), T('Invited', 400, 60), ...cards(a, 100), ...cards(b, 400)]; w = k.screen(both()); w.onDid = (kind, hit) => { if (kind !== 'click' || !hit) return; a = a.filter((x) => x !== hit.label); b = [...b.filter((x) => x !== hit.label), hit.label]; w.set(both()); };
  f = k.claude(['click 100 100\nclick 100 100\n', 'done "Invited" | Two are invited.']); await k.claudeDriver(f, w.tools).run({ task: 'invite the first two', onEvent() {} }); assert.deepStrictEqual(names(w), ['Anna', 'Bob']); await w.tools.close();
  // It went out of the way altogether, and several others of its name stand there: nobody guesses.
  let l = ['Team', 'Bill', 'Team', 'Team']; const list = () => [T('Mail', 300, 60), ...cards(l, 100)]; w = k.screen(list()); w.onDid = () => { l = ['Welcome', 'Offer', 'Team', 'Bill', 'Team', 'Team'].slice(1); w.set(list()); };
  f = k.claude(['click 100 140\nclick 100 180\n', 'stop That is enough.']); await k.claudeDriver(f, w.tools).run({ task: 'open the bill and then the second mail of the team', onEvent() {} }); assert.ok(w.did.length <= 2 && !names(w).slice(1).includes('Bill'), names(w).join()); await w.tools.close();
});

test('found: a proof written behind the bar counts when it stands on the screen, and only then', async () => {
  const run = async (...ends) => { const w = k.screen([B('Finish', 100, 100), T('Ready?', 300, 50)]); w.onDid = () => w.set([T('All finished. Thank you.', 300, 50), B('Close', 100, 100)]); const f = k.claude(['click Finish\n', ...ends]); const r = await k.claudeDriver(f, w.tools).run({ task: 'finish it', onEvent() {} }); await w.tools.close(); return { ...r, asked: f.asked }; };
  let r = await run('done | It is over: the page says "All finished. Thank you."'); assert.deepStrictEqual([r.status, r.message, r.asked.length], ['done', 'It is over: the page says "All finished. Thank you."', 2]);
  r = await run('done | All finished. Thank you.'); assert.deepStrictEqual([r.status, r.asked.length], ['done', 2]);
  r = await run('done | All finished. Thank you. | It is over.'); assert.deepStrictEqual([r.status, r.message, r.asked.length], ['done', 'It is over.', 2]);
  // What does not stand there is no proof, and a button's name is none either.
  r = await run('done | The page says "Order 4711 is paid".', 'done All finished | Yes.'); assert.equal(r.asked.length, 3); assert.match(r.asked[2], /Before the \\|/); r = await run('done | I used "Close".', 'done All finished | Yes.'); assert.equal(r.asked.length, 3);
});

test('found: a heavy letter is no disc of its own, and one lit tile does not name the gray ones around it', () => {
  const el = (t, x, y, w = 10, h = 14) => ({ kind: 'text', label: '', value: t, center: { x, y }, frame: { x: x - w / 2, y: y - h / 2, w, h }, enabled: true, windowIndex: 0 }); const S = (x, y, w, h, fill, color) => ({ x, y, w, h, fill, color });
  const view = (shapes, els, lines = null) => screenWords({ lines, snapshot: { app: { name: 'X', pid: 5 }, windows: [{ title: 'X', focused: true, frame: { x: 0, y: 0, w: 1280, h: 800 } }], windowFrame: { x: 0, y: 0, w: 1280, h: 800 }, elements: els, away: [], secureFrames: [], stats: {} }, shapes, frame: { originX: 0, originY: 0, scale: 1, width: 1280, height: 800 } }).text;
  const B1 = S(78, 177, 44, 46, 0.74, [34, 34, 34]); assert.doesNotMatch(view([B1], [el('B', 100, 200, 44, 68)]), /disc/, 'by its control'); assert.doesNotMatch(view([B1], [], [{ text: 'B', x: 78, y: 177, w: 44, h: 46 }]), /disc/, 'by the word reader'); assert.match(view([B1], [el('B', 100, 200, 14, 18)]), /on black disc 44x46/, 'a letter on it');
  const grid = (lit) => view(Array.from({ length: 16 }, (_, i) => S(100 + (i % 4) * 80, 100 + Math.floor(i / 4) * 80, 60, 60, 0.97, i === lit ? [40, 90, 220] : [200, 200, 200])), Array.from({ length: 16 }, (_, i) => el(`K${i}`, 130 + (i % 4) * 80, 130 + Math.floor(i / 4) * 80)));
  assert.match(view([S(78, 178, 44, 44, 0.78, [34, 34, 34])], [], [{ text: '100', x: 81, y: 192, w: 38, h: 15 }]), /"100" on black disc 44x44/, 'a word nearly as wide as its disc');
  const row = view(['g', 'y', 'g', 'v', 'g'].map((c, i) => S(100 + i * 60, 100, 50, 50, 0.97, { g: [120, 124, 126], y: [201, 180, 88], v: [40, 160, 70] }[c])), [...'STONE'].map((c, i) => el(c, 125 + i * 60, 125, 14, 20))); assert.equal((row.match(/on gray box 50x50/g) || []).length, 3, row);
  assert.match(grid(5), /"K5" on blue box 60x60/); assert.doesNotMatch(grid(5), /gray box/);
});
