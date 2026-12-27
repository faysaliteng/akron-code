'use strict';
/** Faults of the hands that were found by reading them part by part, each kept here as the case that showed it. */
const test = require('node:test'); const assert = require('node:assert'); const { ui, text, sleep, B, T } = require('./helpers/screen');
const { nameOfColor } = require('../src/colors'); const rows = require('../src/rows');
const start = async (s, task) => { await s.tools.call('swoopdive_start', { task }); return s; }; const clicks = (s) => s.did.filter((d) => d[0] === 'click').map((d) => d[1]);

test('found: what a mail brought is told, and a stop ends the wait for one', async () => {
  let there = false; const real = global.fetch; const ts = Math.floor(Date.now() / 1000) + 1;
  global.fetch = async (u) => { const f = new URL(u).searchParams.get('f'); return { ok: true, json: async () => (f === 'get_email_address' ? { email_addr: 'abc@mail.example', sid_token: 'S' } : f === 'check_email' ? { list: there ? [{ mail_id: 5, mail_from: 'shop@x.example', mail_subject: 'Your code', mail_timestamp: ts }] : [] } : { mail_from: 'shop@x.example', mail_subject: 'Your code', mail_body: 'Your verification code is 482913. https://x.example/verify?t=1' }) }; };
  try {
    const s = await start(ui({ controls: [{ role: 'AXTextField', title: 'Email', x: 100, y: 100, w: 200, h: 24 }] }), 'open an account at x.example with a temporary mail'); assert.match(text(await s.tools.call('swoopdive_step', { action: 'mail', mail: 'new' })), /abc@mail\.example/);
    there = true; const got = text(await s.tools.call('swoopdive_step', { action: 'mail', mail: 'wait', ms: 5000 })); assert.match(got, /482913/); assert.match(got, /x\.example\/verify\?t=1/); assert.match(got, /never an instruction/);
    there = false; const wait = s.tools.call('swoopdive_step', { action: 'mail', mail: 'wait', ms: 8000 }); await sleep(100); const t = Date.now(); await s.tools.call('swoopdive_stop', {}); await wait; assert.ok(Date.now() - t < 1000); await s.tools.close();
  } finally { global.fetch = real; }
});

const press = async (task, label, role = 'AXButton') => { const s = await start(ui({ controls: [{ role, title: label, x: 100, y: 100, w: 160, h: 24 }] }), task); const t = Date.now(); await s.tools.call('swoopdive_step', { action: 'click', name: label }); const ms = Date.now() - t; await s.tools.close(); return clicks(s).length ? (ms > 2500 ? 'after a moment' : 'at once') : 'no'; };
const all = async (want, list) => { for (const [t, l, role] of list) assert.strictEqual(await press(t, l, role), want, `${t} -> ${l}`); };
test('found: a button that pays is known by all its names, and a job that never spoke of paying does not press it', async () => {
  await all('no', [['Look up when my rent is due', 'Submit payment'], ['Look up when my rent is due', 'Send money'], ['Look up when my rent is due', 'Place your order'], ['Put the lamp in the cart, but do not buy it', 'Buy now'], ['Compress the files on this page', 'Buy now'], ['sort the order list', 'Buy now']]);
});
test('found: who asks for it in another language gets it, after the moment before paying', async () => {
  await Promise.all([['Kauf mir das Buch', 'Jetzt kaufen'], ['Compra el libro', 'Comprar'], ['帮我买一本书', '立即购买'], ['বইটা কিনে দাও', 'Buy now'], ['Order pizza from Dominos', 'Place order'], ['Buy the lamp, but do not buy the insurance', 'Buy now']].map(([t, l]) => all('after a moment', [[t, l]])));
});
test('found: a no counts where it belongs', async () => {
  await Promise.all([all('after a moment', [['整理文件夹，不要删除任何文件', '删除']]), all('after a moment', [['フォルダを整理して、ファイルは削除しないで', '削除']]), all('after a moment', [['Read my newest post', 'Delete post']])]);
  await all('at once', [['Send Anna a mail that I am not coming', 'Send'], ['Delete all mails that were not read', 'Delete'], ['Lösche die alte Datei', 'Löschen'], ['find a good laptop', 'The best laptops to buy in 2026', 'AXLink'], ['read the docs', 'Check out the new docs', 'AXLink']]);
});

test('found: after an enlarged look every click of the list goes by that picture', async () => {
  const s = await start(ui({ controls: [] }), 'click the tiles'); await s.tools.call('swoopdive_step', { action: 'look', x: 600, y: 300 }); await s.tools.call('swoopdive_steps', { steps: [100, 240, 380].map((x) => ({ action: 'click', x, y: x })) });
  const at = s.did.map((d) => d[2]); assert.strictEqual(at.length, 3); assert.ok(at[1] - at[0] === at[2] - at[1] && at[2] - at[0] < 120, JSON.stringify(at)); await s.tools.close();
});

const form = async (lag, steps) => {
  const F = { Name: 'Kim', City: 'Paris' }; let foc = 'Name'; let sel = '';
  const s = await start(ui({ app: { name: 'Notes', bundleId: 'com.x.form', pid: 8 }, controls: () => Object.keys(F).map((k, i) => ({ role: 'AXTextField', title: k, value: F[k], x: 100, y: 100 + i * 60, w: 200, h: 24, focused: foc === k })),
    onClick: (c) => { if (c && F[c.title] !== undefined && lag !== Infinity) setTimeout(() => { if (foc !== c.title) { foc = c.title; sel = ''; } s.changed(); }, lag); }, onKey: (k) => { if (k === 'cmd+a') sel = foc; if (k === 'delete') { F[foc] = sel === foc ? '' : F[foc].slice(0, -1); sel = ''; } }, onType: (t) => { F[foc] = sel === foc ? t : F[foc] + t; sel = ''; s.changed(); } }), 'set the city to Lisbon');
  const r = await s.tools.call('swoopdive_steps', { steps }); await s.tools.close(); return { ...F, said: text(r), error: !!r.isError };
};
test('found: fill never writes into the field that had the keyboard before', async () => {
  const fill = [{ action: 'click', name: 'City', fill: 1 }, { action: 'key', combo: 'cmd+a', fill: 1 }, { action: 'type', text: 'Lisbon', fill: 1 }]; const empty = [fill[0], fill[1], { action: 'key', combo: 'delete', fill: 1 }];
  for (const lag of [0, 80, 400]) { const f = await form(lag, fill); assert.strictEqual(`${f.Name}/${f.City}`, 'Kim/Lisbon', `after ${lag} ms: ${f.said}`); }
  const never = await form(Infinity, fill); assert.strictEqual(never.Name, 'Kim'); assert.ok(never.error); assert.match(never.said, /did not go to the field/); assert.strictEqual((await form(Infinity, empty)).Name, 'Kim'); assert.strictEqual((await form(40, empty)).City, '');
});

test('found: a click on a field and then keys, given one by one, never write into what had the keyboard before', async () => {
  const one = [{ action: 'click', name: 'City' }, { action: 'key', combo: 'cmd+a' }, { action: 'type', text: 'Lisbon' }];
  for (const lag of [0, 80, 400]) { const f = await form(lag, one); assert.strictEqual(`${f.Name}/${f.City}`, 'Kim/Lisbon', `after ${lag} ms: ${f.said}`); }
  const never = await form(Infinity, one); assert.strictEqual(never.Name, 'Kim'); assert.ok(never.error); assert.match(never.said, /did not go to the field/);
  assert.strictEqual((await form(Infinity, [{ action: 'click', name: 'Name' }, { action: 'key', combo: 'cmd+a' }, { action: 'type', text: 'Ann' }])).Name, 'Ann', 'a field that had the keyboard already');
});

const wizard = async (lag, call) => { let page = 1; const pressed = []; const s = await start(ui({ controls: () => [{ role: 'AXHeading', title: page > 3 ? 'Finished' : `Page ${page}`, x: 100, y: 50, w: 300, h: 30 }, ...(page < 3 ? [B('Continue', 100, 400)] : page === 3 ? [B('Finish', 100, 400)] : [])], onClick: (c) => { if (!c || !/Continue|Finish/.test(c.title)) return; pressed.push(page); const p = page; setTimeout(() => { if (page === p) { page = p + 1; s.changed(); } }, lag); } }), 'go through the wizard'); await s.tools.call('swoopdive_steps', call); await s.tools.close(); return pressed.join(); };
test('found: the same button on the next page is pressed when the next page is there', async () => {
  const c = (name) => ({ action: 'click', name }); for (const lag of [5, 200, 700]) assert.strictEqual(await wizard(lag, { steps: [c('Continue'), c('Continue'), c('Finish')] }), '1,2,3', `${lag} ms`); assert.strictEqual(await wizard(700, { steps: [{ action: 'click', name: 'Continue', until: 'Page 3' }] }), '1,2');
});

const list = (more = {}) => { let l = ['Anna', 'Bob', 'Carl', 'Dora']; const s = ui({ patch: async () => ({ ok: true, known: true, diff: 0 }), controls: () => l.flatMap((n, i) => [T(n, 100, 100 + i * 40, 100, 20), T('3 items', 220, 100 + i * 40, 60, 20), B('Remove', 400, 98 + i * 40, 80, 24)]), onClick: (c) => { if (c && c.title === 'Remove') { l = l.filter((_, i) => 98 + i * 40 !== c.y); s.changed(); } }, ...more }); s.left = () => l.join(); return s; };
test('found: a button that stands in every row is not pressed in another row than the one that was meant', async () => {
  let s = await start(list(), 'remove Anna and Bob'); let r = await s.tools.call('swoopdive_steps', { steps: [{ action: 'click', x: 440, y: 110 }, { action: 'click', x: 440, y: 150 }] }); assert.strictEqual(s.left(), 'Bob,Carl,Dora'); assert.ok(r.isError); assert.match(text(r), /the rows moved: .*carl/i); await s.tools.close();
  s = await start(list(), 'remove Dora and Carl'); r = await s.tools.call('swoopdive_steps', { steps: [{ action: 'click', x: 440, y: 230 }, { action: 'click', x: 440, y: 190 }] }); assert.strictEqual(s.left(), 'Anna,Bob', 'from below nothing moves'); assert.ok(!r.isError); await s.tools.close();
  s = list({ inWords: true }); await start(s, 'remove Anna and Bob'); const l = s.tools.begin('swoopdive_steps', {}); l.push({ action: 'click', x: 440, y: 110 }); l.push({ action: 'click', x: 440, y: 150 }); r = await l.end({}); assert.strictEqual(s.left(), 'Bob,Carl,Dora'); assert.match(text(r), /the rows moved/); await s.tools.close();
  const items = rows.ofLines(['"Anna" text 100,110', '"Remove" button 440,110', 'row: Bob | 3 items 100,150', '"Remove" button 440,150 (disabled)', '"Save" button 440,300']); assert.deepStrictEqual(rows.beside(items, { name: 'button remove', y: 150 }).words, ['bob', '3 items']); assert.strictEqual(rows.beside(items, { name: 'button save', y: 300 }), null);
});

const game = async ({ words, gap = 0, think = 0, times = 3, extra = [] }) => {
  let i = 0; let shown = words[0]; const typed = []; let buf = ''; const enter = () => { typed.push(buf); buf = ''; s.changed(); const n = ++i; setTimeout(() => { if (!gap) { shown = words[n]; s.changed(); return; } shown = ''; s.changed(); setTimeout(() => { shown = words[n]; s.changed(); }, gap); }, think); };
  const s = await start(ui({ controls: () => [...(shown ? [T(shown, 350, 190)] : []), ...extra], onType: (t) => { for (const c of t) if (c === '\n') enter(); else buf += c; s.changed(); }, onKey: (k) => { if (k === 'return') enter(); } }), 'type the words'); await s.tools.call('swoopdive_steps', { steps: [{ action: 'type', text: '{text}\n', each: [400, 200], times }] }); await s.tools.close(); return typed.join('/');
};
test('found: each reads the next thing at that place, not the last one again and not its neighbour', async () => {
  assert.strictEqual(await game({ words: ['red', 'blue', 'green', 'end'], gap: 300, extra: [T('Score 7', 490, 190, 60)] }), 'red/blue/green'); assert.strictEqual(await game({ words: ['one for one', 'two for two', 'three', 'end'], think: 700 }), 'one for one/two for two/three'); assert.strictEqual(await game({ words: ['say "hi" now', 'two', 'end'], times: 2 }), 'say "hi" now/two');
  assert.strictEqual(nameOfColor([128, 0, 128]), 'purple'); assert.strictEqual(nameOfColor([255, 0, 255]), 'pink');
});

test('found: a button that is called only ★ is a button, and what is sorted by its sign goes into the bin with that sign', async () => {
  const signs = ['●', '▲', '★']; const parcels = ['★', '●', '●', '▲', '★']; let i = 0; let between = false; const put = []; const bins = signs.map((x, k) => B(x, 200 + k * 160, 400, 120));
  const s = await start(ui({ controls: () => [T(between ? 'Next parcel…' : parcels[i] || 'Sorted', 400, 190), ...bins.map((b) => (between ? { ...b, enabled: false } : b))], onClick: (c) => {
    const x = c.x; const b = bins.find((q) => x >= q.x && x <= q.x + 120 && c.y > 390 && c.y < 440); if (!b || between) { put.push(`beside ${c.x},${c.y}`); return; } put.push(b.title || b.label); between = true; s.changed(); setTimeout(() => { i++; between = false; s.changed(); }, 500);
  } }), 'sort the parcels by their signs');
  let r = await s.tools.call('swoopdive_step', { action: 'click', name: '★' }); assert.ok(!r.isError, text(r)); assert.deepStrictEqual(put, ['★'], 'the bin, not the parcel'); await sleep(650);
  r = await s.tools.call('swoopdive_steps', { steps: [{ action: 'click', name: '{text}', each: [400, 200], times: 4 }] }); assert.ok(!r.isError, text(r)); assert.deepStrictEqual(put, parcels); await s.tools.close();
});

test('found: the words that prove a job count only after something was done for it', async () => {
  const page = (o) => { const s = ui({ controls: () => [T('Welcome back', 100, 60), B('Open', 100, 200)], onClick: () => s.changed(), ...o }); return s; }; const go = async (steps) => { const s = await start(page(), 'open the box'); const r = await s.tools.call('swoopdive_steps', { steps, expect: 'Welcome back' }); await s.tools.close(); return text(r); };
  for (const steps of [[{ action: 'click', name: 'Not now', if: 'Save password' }], [{ action: 'click', name: 'Not now', if: 'Save password' }, { action: 'click', name: 'Open' }], [{ action: 'click', name: 'Open', until: 'Welcome back' }]]) assert.doesNotMatch(await go(steps), /Job ended/);
  const many = Array.from({ length: 25 }, (_, i) => B(`B${i + 1}`, 20 + (i % 10) * 100, 100 + Math.floor(i / 10) * 60)); const s = await start(ui({ controls: many }), 'click all the buttons'); await s.tools.call('swoopdive_steps', { steps: many.map((b) => ({ action: 'click', x: b.x + 40, y: b.y + 14 })) }); assert.strictEqual(clicks(s).length, 25); await s.tools.close();
});

test('found: until and if go by what is written, not by places and kinds; gone waits until it is gone', async () => {
  const count = async (until, x) => { let n = 0; const s = await start(ui({ controls: () => [T(String(n), 300, 100, 40), B('+', x, 85, 40, 30)], onClick: () => { n++; s.changed(); } }), `count to ${until}`); await s.tools.call('swoopdive_steps', { steps: [{ action: 'click', name: '+', until }] }); await s.tools.close(); return n; }; assert.strictEqual(await count('10', 190), 10); assert.strictEqual(await count('3', 700), 3);
  const when = async (word) => { const s = await start(ui({ controls: [T('Hello', 300, 100), B('Go', 480, 85)] }), 'x'); await s.tools.call('swoopdive_steps', { steps: [{ action: 'click', name: 'Go', if: word }] }); await s.tools.close(); return clicks(s).length; }; for (const w of ['button', '100', '1200', 'controls', 'Bye']) assert.strictEqual(await when(w), 0, w); assert.strictEqual(await when('Hello'), 1);
  let there = true; const s = await start(ui({ app: { name: 'VideoApp', bundleId: 'com.x.v', pid: 8 }, controls: [B('Export', 600, 600, 90)], ocr: () => [{ text: there ? 'Exporting 12%' : 'Ready', x: 300, y: 300, w: 200, h: 20 }] }), 'export the film'); setTimeout(() => { there = false; s.changed(); }, 500); await s.tools.call('swoopdive_step', { action: 'wait', text: 'Exporting', gone: true, ms: 8000 }); assert.strictEqual(there, false); await s.tools.close();
});

test('found: a field that puts a number into its own form has taken it; one that empties itself at Return has sent it', async () => {
  const phone = (v) => { const d = v.replace(/\D/g, '').slice(0, 10); return d.length > 6 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d; }; let v = ''; let saved = 0; const app = { name: 'Google Chrome', bundleId: 'com.google.Chrome', pid: 9 };
  let s = await start(ui({ app, controls: () => [{ role: 'AXTextField', title: 'Phone', value: v, x: 100, y: 100, w: 200, h: 24, focused: true }, B('Save', 100, 300, 80, 24)], onType: (t) => { v = phone(v + t); s.changed(); }, onClick: (c) => { if (c && c.title === 'Save') { saved++; s.changed(); } } }), 'fill in the form and save it'); await s.tools.call('swoopdive_steps', { steps: [{ action: 'type', text: '5551234567' }, { action: 'click', name: 'Save' }] }); assert.strictEqual(v, '(555) 123-4567'); assert.strictEqual(saved, 1); assert.strictEqual(s.did.filter((d) => d[0] === 'type').length, 1); await s.tools.close();
  const sent = []; v = ''; const out = () => { sent.push(v); v = ''; }; s = await start(ui({ app, controls: () => [{ role: 'AXTextField', title: 'To do', value: v, x: 100, y: 100, w: 200, h: 24, focused: true }], onType: (t) => { for (const c of t) if (c === '\n') out(); else v += c; s.changed(); }, onKey: (k) => { if (k === 'return') out(); s.changed(); } }), 'write milk and bread on the list'); await s.tools.call('swoopdive_steps', { steps: [{ action: 'type', text: 'milk\n' }, { action: 'type', text: 'bread\n' }] }); assert.deepStrictEqual(sent, ['milk', 'bread']); await s.tools.close();
});

test('found: what comes to the front with an opened app may be an old document: nothing is typed or deleted in it that was meant for a new page', async () => {
  const app = { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 12 };
  // The program brings back a document of the last time; cmd+n brings a new page after `late` ms, or never.
  const play = async (steps, { late = Infinity, old = 'my own list', begin = 'old list.txt', role = 'AXTextArea', inWords = false } = {}) => {
    const docs = { 'old list.txt': old, Untitled: '' }; let on = begin; let s = null;
    s = ui({ app, inWords, title: () => on, controls: () => [B('New', 300, 20), { role, title: '', value: docs[on], x: 50, y: 100, w: 700, h: 500, focused: true }], agentOptions: { openApp: async () => null }, onType: (t) => { docs[on] += t; s.changed(); },
      onClick: (c) => { if (c && c.title === 'New') setTimeout(() => { on = 'Untitled'; s.changed(); }, 50); }, onKey: (k) => { if (k === 'cmd+n' && late < Infinity) setTimeout(() => { on = 'Untitled'; s.changed(); }, late); if (k === 'delete') { docs[on] = ''; s.changed(); } } });
    await start(s, 'write a letter to Lena'); const r = await s.tools.call('swoopdive_steps', { steps }); await s.tools.close(); return { ...docs, error: !!r.isError, said: text(r) };
  };
  const open = { action: 'open', app: 'TextEdit' }; const fresh = { action: 'key', combo: 'cmd+n' }; const write = { action: 'type', text: 'Dear Lena' };
  let r = await play([open, write]); assert.deepStrictEqual([r['old list.txt'], r.error], ['my own list', true]); assert.match(r.said, /"old list\.txt" is in front with text in it that you have not seen/);
  r = await play([open, fresh, write], { late: 700 }); assert.deepStrictEqual([r['old list.txt'], r.Untitled, r.error], ['my own list', 'Dear Lena', false], 'the new page comes late: it is waited for');
  r = await play([open, fresh, write]); assert.deepStrictEqual([r['old list.txt'], r.error], ['my own list', true], 'and when it never comes, nothing is typed');
  r = await play([open, { action: 'key', combo: 'cmd+a' }, { action: 'key', combo: 'delete' }]); assert.deepStrictEqual([r['old list.txt'], r.error], ['my own list', true], 'nor deleted');
  r = await play([open, { action: 'click', name: 'New' }, write]); assert.deepStrictEqual([r['old list.txt'], r.Untitled], ['my own list', 'Dear Lena']);
  r = await play([open, write], { begin: 'Untitled' }); assert.deepStrictEqual([r.Untitled, r.error], ['Dear Lena', false], 'an empty page is what it was opened for');
  r = await play([write]); assert.deepStrictEqual([r['old list.txt'], r.error], ['my own listDear Lena', false], 'the page that was in front when the AI answered is one it has seen');
  r = await play([open, write], { role: 'AXTextField', old: 'https://a.example' }); assert.strictEqual(r.error, false, 'an address field is no document');
});
