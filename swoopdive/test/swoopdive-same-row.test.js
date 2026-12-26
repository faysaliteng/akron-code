'use strict';
require('./helpers/seal');
/** A list with the same button in every row, and the list moves while SwoopDive waits (the three seconds, or a card): what is pressed belongs to the row that was meant, or nothing is pressed. */
const test = require('node:test'); const assert = require('node:assert'); const { shop, press, words } = require('./helpers/shop'); const rows = require('../src/rows');
const NAMES = ['Anna', 'Bob', 'Carl'];
/** `l`: the rows, each a name or [name, more words]; `label`: the button in every row. The page is made again when the list changes. */
const lay = (l, { label = 'Delete', extra = [], grid = false } = {}) => [...l.flatMap((n, i) => { const [name, ...more] = [].concat(n); return grid ? [words(name, 100, { x: 100 + i * 200, w: 150 }), press(label, 200, { x: 100 + i * 200, w: 120, of: name })]
  : [words(name, 100 + i * 40, { x: 100, w: 150 }), ...more.map((t, k) => words(t, 100 + i * 40, { x: 260 + k * 120, w: 110 })), press(label, 98 + i * 40, { x: 700, w: 80, h: 24, of: name })]; }), ...extra];
/** One step on such a list. `then` changes the list (or does something else) while the loop waits for its three seconds, 1.5 s after they began. What was pressed is told by its row. */
async function step({ list = NAMES, then = null, task = 'tidy up this page', act, more = {}, deps = {}, before = null, also = {} }) {
  const did = []; let since = 0; let over = false; const own = (l) => lay(l, more).map((t) => (t.of ? { ...t, after: () => did.push(t.of) } : t)); const put = (l) => { pc.shop.things.splice(0, pc.shop.things.length, ...own(l)); pc.frame++; };
  const onSleep = (_, t) => { const waits = pc.events.some((e) => e.kind === 'confirm_pill'); if (!then || over || !waits) return; since = since || t; if (t - since < 1500) return; over = true; if (typeof then === 'function') then(pc); else put(then); };
  const pc = shop({ frame: '', form: [], page: lay(list, more), deps, onSleep, also }); pc.put = put; pc.did = did; pc.shop.things.forEach((t) => { if (t.of) t.after = () => did.push(t.of); });
  await pc.begin(task); if (before) await before(pc); const r = await act(pc); await pc.end(); return { r, did, pc, pills: pc.events.filter((e) => e.kind === 'confirm_pill').length };
}
const click = (i, o = {}) => (pc) => pc.do('click', { x: 740, y: 110 + i * 40, target: 'Delete', ...o });

test('rows: what was meant is found again: at its place, at a new one, or not at all; numbers that count on and a like row on top do not mislead', () => {
  const items = (l, o = {}) => l.flatMap((n, i) => { const [a, ...m] = [].concat(n); return [{ name: `text ${rows.plain(a)}`, words: a, x: 100, y: 100 + i * 40, kind: 'text', w: 100, h: 20 }, ...m.map((t, k) => ({ name: `text ${rows.plain(t)}`, words: t, x: 260 + k * 120, y: 100 + i * 40, kind: 'text', w: 100, h: 20 })), { name: `button ${o.b || 'delete'}`, words: o.b || 'Delete', x: 700, y: 100 + i * 40, kind: 'button', w: 80, h: 24 }]; });
  const me = (i, o = {}) => ({ name: `button ${o.b || 'delete'}`, x: 700, y: 100 + i * 40, h: 24 }); const after = (a, i, b, o = {}) => rows.again(rows.mark(items(a, o), me(i, o)), items(b, o), me(i, o)); const place = (x) => (x.at ? x.at.y : x.same ? 'same' : 'lost');
  assert.strictEqual(place(after(NAMES, 1, NAMES)), 'same'); assert.strictEqual(place(after(NAMES, 1, ['New', ...NAMES])), 180); assert.strictEqual(place(after(NAMES, 1, ['Bob', 'Carl'])), 100); assert.strictEqual(place(after(NAMES, 1, ['Anna', 'Carl'])), 'lost');
  assert.strictEqual(place(after(['Anna'], 0, ['New', 'Anna'])), 140, 'it was the only row'); assert.strictEqual(place(after(['Anna'], 0, ['New'])), 'lost'); assert.strictEqual(place(after([['Film', '45 %'], ['Song', '3 %']], 0, [['Film', '46 %'], ['Song', '4 %']])), 'same');
  const mails = [['Lena', 'Tulips on Tuesday', '2 min ago'], ['Omar', 'The invoice', '8 min ago']]; assert.strictEqual(place(after(mails, 0, [['Lena', 'One more thing', '1 min ago'], ['Lena', 'Tulips on Tuesday', '3 min ago'], ['Omar', 'The invoice', '9 min ago']])), 140, 'another mail of the same person');
  assert.strictEqual(place(after(mails, 0, [['Lena', 'Garden chairs', '30 min ago'], ['Omar', 'The invoice', '9 min ago']])), 'lost'); assert.strictEqual(place(after([['Draft'], ['Draft']], 0, [['Draft'], ['Draft'], ['Draft']])), 'lost', 'nothing tells them apart'); assert.strictEqual(place(after([['Draft'], ['Draft']], 0, [['Draft'], ['Draft']])), 'same');
  const bills = [['Invoice 1042', 'Paid'], ['Invoice 1043', 'Paid'], ['Invoice 1044', 'Paid']]; assert.strictEqual(place(after(bills, 0, bills.slice(1))), 'lost', 'only the number tells them apart'); assert.strictEqual(place(after(bills, 0, [...bills.slice(1), ['Invoice 1045', 'Paid']])), 'lost', 'a long list that shows three rows at a time'); assert.strictEqual(place(after(bills, 1, [['Invoice 1041', 'Paid'], ...bills])), 180);
  assert.strictEqual(place(after([['Offer ends in 04:59', 'Free delivery']], 0, [['Offer ends in 04:56', 'New today']], { b: 'pay now' })), 'same', 'one button that pays is that button, whatever stands beside it');
});

test('a row comes on top during the three seconds: the button of the row that was meant is pressed at its new place, and never the neighbour', async () => {
  const a = await step({ then: ['New', ...NAMES], act: click(1) }); assert.strictEqual(a.pills, 1); assert.deepStrictEqual(a.did, ['Bob']); assert.strictEqual(a.r.ok, true);
  const b = await step({ then: ['Bob', 'Carl'], act: click(1) }); assert.deepStrictEqual(b.did, ['Bob'], 'a row above it went');
  const c = await step({ act: click(1) }); assert.deepStrictEqual(c.did, ['Bob'], 'nothing moved');
});

test('the row that was meant is gone, or cannot be told from another: nothing is pressed and the AI hears why', async () => {
  const a = await step({ then: ['Anna', 'Carl'], act: click(1) }); assert.deepStrictEqual(a.did, []); assert.ok(!a.r.ok && a.r.stale); assert.match(a.r.reason, /row/);
  const b = await step({ list: ['Draft', 'Draft'], then: ['Draft', 'Draft', 'Draft'], act: click(0) }); assert.deepStrictEqual(b.did, []); assert.ok(b.r.stale);
  const c = await step({ list: ['Anna'], then: ['New', 'Anna'], act: click(0) }); assert.deepStrictEqual(c.did, ['Anna'], 'there was only one row before');
});

test('cards side by side, and a card that asks instead of the three seconds', async () => {
  const g = await step({ more: { grid: true }, then: ['New', ...NAMES], act: (pc) => pc.do('click', { x: 360, y: 215, target: 'Delete' }) }); assert.ok(g.did.length ? g.did.join() === 'Bob' : g.r.stale, JSON.stringify(g.did));
  let pc1 = null; const d = await step({ act: (pc) => { pc1 = pc; return click(1)(pc); }, deps: { approvals: 'ask', confirm: async () => { pc1.put(['New', ...NAMES]); return true; } } }); assert.deepStrictEqual(d.did, ['Bob']);
});

test('by the keyboard: the key goes only to the row that was chosen; when the list moved meanwhile the AI looks first', async () => {
  const choose = (pc) => pc.do('click', { x: 150, y: 150, target: 'Bob' }); const del = (pc) => pc.do('key', { combo: 'cmd+delete' }); const keys = (x) => x.pc.calls.filter((c) => c[0] === 'key' && /delete/.test(c[1].combo)).length;
  const a = await step({ before: choose, act: del, then: ['New', ...NAMES] }); assert.strictEqual(a.pills, 1); assert.strictEqual(keys(a), 0); assert.ok(a.r.stale); assert.match(a.r.reason, /row/);
  const b = await step({ before: choose, act: del }); assert.strictEqual(keys(b), 1);
  const c = await step({ before: choose, act: del, then: (pc) => { pc.shop.things.push(words('Saved', 700)); } }); assert.strictEqual(keys(c), 1, 'something else on the page changed');
});

test('in a menu that belongs to a row: the entry is chosen only while that row is still where the menu was opened', async () => {
  const entry = (pc) => ({ role: 'AXMenuItem', title: 'Delete', x: 300, y: 300, w: 120, h: 20, after: () => pc.did.push('menu') }); const o = { more: { label: 'Open' }, before: async (pc) => { await pc.do('click', { x: 150, y: 110 + 40, button: 'right', target: 'Bob' }); pc.did.length = 0; pc.shop.things.push(entry(pc)); }, act: (pc) => pc.do('click', { x: 360, y: 310, target: 'Delete' }) };
  const a = await step({ ...o, then: (pc) => { const m = pc.shop.things.pop(); pc.put(['New', ...NAMES]); pc.shop.things.push(m); } }); assert.strictEqual(a.pills, 1); assert.deepStrictEqual(a.did, []); assert.ok(a.r.stale); assert.match(a.r.reason, /row/);
  const b = await step(o); assert.deepStrictEqual(b.did, ['menu']);
});

test('an entry of a menu that is chosen by its name has no place of its own on the screen: its row counts all the same', async () => {
  let lies = false; const also = { menus: async () => ({ items: lies ? [{ title: 'Delete', x: 0, y: 0, w: 0, h: 0, enabled: true, bar: false, beside: true }] : [] }) }; const o = { also, more: { label: 'Open' }, before: async (pc) => { await pc.do('click', { x: 150, y: 150, button: 'right', target: 'Bob' }); pc.did.length = 0; lies = true; }, act: (pc) => pc.do('click', { name: 'Delete' }) };
  const n = (x) => x.pc.calls.filter((c) => c[0] === 'click' && c[1].menu).length; const a = await step({ ...o, then: ['New', ...NAMES] }); assert.strictEqual(a.pills, 1); assert.strictEqual(n(a), 0); assert.match(a.r.reason, /row/); lies = false; const b = await step(o); assert.strictEqual(n(b), 1);
});
