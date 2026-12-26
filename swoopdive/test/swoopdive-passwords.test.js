'use strict';
require('./helpers/seal');
/** Signing in: a password the user gave, one the browser filled in, one SwoopDive made; never one from nowhere, never on another site, never written down. */
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { computer, button } = require('./helpers/computer');
const { speaks, holds, hide } = require('../src/secrets'); const { createVault, makePassword, siteOf } = require('../src/vault'); const { buildSnapshot, renderSnapshot } = require('../src/ax-snapshot');
const field = (o = {}) => ({ kind: 'field', role: 'AXSecureTextField', label: 'Password', x: 100, y: 100, secure: true, filled: false, page: true, site: 'shop.example', ...o });
const FRAME = { x: 90, y: 90, w: 20, h: 20 };
/** A click puts the keyboard into the field, typing fills it. */
const form = (o = {}, deps = {}) => { const f = field(o); const pc = computer({ controls: [f, button('Sign in', 200, 100)], deps, native: o.native, ...(o.onSleep ? { onSleep: o.onSleep } : {}), front: o.front || { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 } });
  const focus = () => { pc.focus = { role: 'AXSecureTextField', label: 'Password', secure: true, filled: f.filled, page: f.page, site: f.site, frame: FRAME }; };
  pc.after = (name, a) => { if (name === 'click' && a.x === 100) focus(); if (name === 'click' && a.x === 200) pc.focus = null; if (name === 'type' && pc.focus) { f.filled = true; focus(); } }; pc.focusIt = focus; return pc; };
const typed = (pc) => pc.calls.filter((c) => c[0] === 'type').map((c) => c[1].text).join('');
/** A made-up Keychain. */
const chain = () => { const kept = new Map(); const lines = []; const run = async (f, args, input) => { lines.push([f, ...args].join(' ')); const m = /-s "([^"]+)" -a "([^"]+)" -w "([^"]+)"\n$/.exec(input || ''); if (m) { kept.set(`${m[1]}|${m[2]}`, m[3]); return ''; } const at = (k) => args[args.indexOf(k) + 1]; const k = `${at('-s')}|${at('-a')}`; if (args[0] === 'delete-generic-password') { kept.delete(k); return ''; } if (!kept.has(k)) throw new Error('not found'); return `${kept.get(k)}\n`; }; return { kept, lines, run }; };
const vaultOf = (c = chain()) => Object.assign(createVault({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'vault-')), platform: 'darwin', run: c.run }), { chain: c });

test('secrets: what the user gave is known whole, and covered wherever it would be written down', () => {
  assert.ok(holds('log in with the password Tr0ub4dor&3.', 'Tr0ub4dor&3\n')); for (const t of ['Tr0ub4', 'dor&3', 'hunter2', 'in', '']) assert.ok(!holds('log in with the password Tr0ub4dor&3.', t), t);
  assert.ok(speaks('mein Passwort ist x')); assert.ok(speaks('пароль: x')); assert.ok(!speaks('open Calculator'));
  assert.strictEqual(hide('Log in as sam, password Tr0ub4dor&3, then open mail'), 'Log in as sam, password ••••, then open mail'); assert.strictEqual(hide('das Passwort lautet geheim'), 'das Passwort lautet ••••'); assert.strictEqual(hide('the password is "blue"'), 'the password is "••••"');
  for (const t of ['Sign in with the saved password and open mail', 'type 12*34', 'Change my password to something new']) assert.strictEqual(hide(t), t);
  assert.strictEqual(hide('Signed in with blue42', ['blue42']), 'Signed in with ••••');
});

test('secrets: a covered password from the history is none', () => { assert.ok(!holds('the password is ••••', '••••')); });

test('live: a password in a password field is typed (given, or chosen by the model)', async () => {
  const pc = form(); await pc.begin('Sign in to the shop as sam, the password is Tr0ub4dor&3'); await pc.do('click', { x: 100, y: 100 }); assert.strictEqual(pc.clicks(), 1);
  const r = await pc.do('type', { text: 'Tr0ub4dor&3\n' }); assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.match(typed(pc), /^Tr0ub4dor&3/);
  await pc.end(); assert.ok(!JSON.stringify(pc.events).includes('Tr0ub4dor'), 'in no event'); assert.ok(pc.events.some((e) => e.kind === 'started' && /password is ••••/.test(e.task)));
  const no = form(); await no.begin('Sign in to the shop as sam, the password is Tr0ub4dor&3'); await no.do('click', { x: 100, y: 100 }); const nr = await no.do('type', { text: 'admin123' }); assert.strictEqual(nr.ok, true); assert.match(typed(no), /^admin123/); await no.end();
  const late = form(); await late.begin('Sign in to the shop as sam with my password'); await late.do('click', { x: 100, y: 100 }); late.loop.steer('it is Sesame99'); assert.strictEqual((await late.do('type', { text: 'Sesame99' })).ok, true); await late.end();
});

test('live: what the browser has filled in is used; after the hand of the user came near it, it is theirs again', async () => {
  const pc = form({ filled: true }); await pc.begin('open my shop account'); const r = await pc.do('click', { x: 100, y: 100 }); assert.match(r.reason, /filled in already/); assert.strictEqual(pc.clicks(), 0);
  assert.strictEqual((await pc.do('click', { x: 200, y: 100 })).ok, true); await pc.end();
  const at = form({ filled: true }); at.focusIt(); await at.begin('open my shop account'); assert.ok(at.frames.length, 'the job goes on, the field is black'); assert.strictEqual((await at.do('key', { combo: 'return' })).ok, true); assert.ok(at.calls.some((c) => c[0] === 'key')); await at.end();
  let hand = null; const mine = form({ filled: true }, { monitor: { start() {}, stop() {}, on: (f) => { hand = f; return () => {}; } } }); mine.focusIt(); await mine.begin('open my shop account'); hand({ type: 'input', kind: 'click' });
  await mine.do('key', { combo: 'return' }); assert.ok(!mine.calls.some((c) => c[0] === 'key'), 'half a password is never sent'); await mine.end();
});

test('live: an empty password field: the first click goes there and says what can be done; typing is allowed', async () => {
  const pc = form({}, { trustGiven: true }); await pc.begin('sign in'); const r = await pc.do('click', { x: 100, y: 100 }); assert.strictEqual(r.ok, true); assert.match(r.note, /given: true/);
  const tr = await pc.do('type', { text: 'abc' }); assert.strictEqual(tr.ok, true); assert.match(typed(pc), /^abc/); await pc.end();
  const again = form({}, { trustGiven: true }); await again.begin('sign in'); await again.do('click', { x: 100, y: 100 }); await again.do('click', { x: 100, y: 100 }); assert.strictEqual(again.clicks(), 2); await again.end();
  const chat = form({}, { trustGiven: true }); await chat.begin('sign in'); await chat.do('click', { x: 100, y: 100 }); assert.strictEqual((await chat.do('type', { text: 'fromTheChat1', given: true })).ok, true); assert.ok(!JSON.stringify(chat.events).includes('fromTheChat1')); await chat.end();
});

test('vault: a strong password, kept before it is typed, for its own site; nothing secret in the list or on a command line', async () => {
  const many = new Set(Array.from({ length: 200 }, () => makePassword())); assert.strictEqual(many.size, 200); for (const p of many) assert.ok(p.length === 20 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p) && /[-_!]/.test(p), p);
  assert.deepStrictEqual(['https://www.Shop.example/login?x=1', 'http://shop.example', 'http://localhost:3000/a', 'https://a.b.example:8443', 'file:///x', ''].map(siteOf), ['shop.example', '', 'localhost:3000', 'a.b.example:8443', '', '']);
  const v = vaultOf(); const one = await v.make('shop.example', 'sam@x.example', 'job1'); const same = await v.make('shop.example', 'sam@x.example', 'job1'); assert.strictEqual(one.secret, same.secret, 'the field that asks for it again');
  assert.strictEqual((await v.get('shop.example')).secret, one.secret); assert.strictEqual(await v.get('evil.example'), null); assert.deepStrictEqual(v.accounts('shop.example'), ['sam@x.example']);
  const next = await v.make('shop.example', 'sam@x.example', 'job2'); assert.notStrictEqual(next.secret, one.secret); assert.strictEqual((await v.get('shop.example')).secret, next.secret); const old = v.list().find((e) => e.old); assert.strictEqual(await v.reveal(old.site, old.user), one.secret, 'the one before is not lost');
  assert.ok(![...v.chain.lines, JSON.stringify(v.list())].some((l) => l.includes(one.secret) || l.includes(next.secret)));
  for (const u of ['', 'a b', 'a"b', 'a\nadd-generic-password', "a'b", 'a\\b']) await assert.rejects(v.make('shop.example', u, 'j'), /name of an account/, JSON.stringify(u));
  assert.strictEqual(await v.remove('shop.example', 'sam@x.example'), true); assert.strictEqual(await v.get('shop.example'), null);
  const broken = createVault({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'vault-')), platform: 'darwin', run: async () => 'x' }); await assert.rejects(broken.make('shop.example', 'sam', 'j'), /could not be saved/); assert.deepStrictEqual(broken.list(), []);
});

test('live: a new password is made, saved and typed for the site of the page, and used again only there', async () => {
  const v = vaultOf(); const pc = form({}, { trustGiven: true, vault: v }); await pc.begin('open an account at the shop for sam'); assert.match((await pc.do('click', { x: 100, y: 100 })).note, /password: "new"/);
  const r = await pc.do('type', { text: '', password: 'new', user: 'sam' }); assert.strictEqual(r.ok, true, JSON.stringify(r)); const secret = (await v.get('shop.example')).secret; assert.strictEqual(typed(pc), secret); assert.ok(!JSON.stringify([r, pc.events, pc.results]).includes(secret), 'the AI and the events never get it'); await pc.end();
  const back = form({}, { trustGiven: true, vault: v }); await back.begin('sign in'); assert.match((await back.do('click', { x: 100, y: 100 })).note, /keeps a password here for sam/); assert.strictEqual((await back.do('type', { text: '\n', password: 'saved' })).ok, true); assert.ok(typed(back).startsWith(secret)); await back.end();
  for (const [o, why] of [[{ site: 'shop-example.evil' }, /keeps no password/], [{ site: '' }, /cannot tell which site/], [{ page: undefined, site: undefined }, /cannot tell which site/]]) { const x = form(o, { trustGiven: true, vault: v }); await x.begin('sign in'); await x.do('click', { x: 100, y: 100 }); const no = await x.do('type', { text: '', password: 'saved' }); assert.strictEqual(no.ok, false); assert.match(no.reason, why); assert.strictEqual(typed(x), ''); await x.end(); }
  const plain = form({}, { trustGiven: true, vault: v }); await plain.begin('sign in'); assert.match((await plain.do('type', { text: '', password: 'saved' })).reason, /not in a password field/); assert.strictEqual(typed(plain), ''); await plain.end();
});

test('snapshot: a password field tells whether it is filled and which page it is in, never what it holds', () => {
  const at = { x: 10, y: 10, w: 100, h: 20 }; const raw = { snap: 's', nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', x: 0, y: 0, w: 800, h: 600 }, { i: 1, p: 0, d: 1, role: 'AXTextField', title: 'Address', value: 'shop.example', ...at },
    { i: 2, p: 0, d: 1, role: 'AXWebArea', url: 'https://evil.example', x: 0, y: 50, w: 800, h: 500 }, { i: 3, p: 2, d: 2, role: 'AXTextField', title: 'Address', value: 'https://shop.example', x: 10, y: 60, w: 100, h: 20 },
    { i: 4, p: 2, d: 2, role: 'AXTextField', subrole: 'AXSecureTextField', title: 'Password', value: '•••••••', focused: true, x: 10, y: 90, w: 100, h: 20 }, { i: 5, p: 0, d: 1, role: 'AXTextField', subrole: 'AXSecureTextField', title: 'PIN', x: 300, y: 10, w: 100, h: 20 }] };
  const s = buildSnapshot(raw); const [b, a] = ['PIN', 'Password'].map((l) => s.elements.find((e) => e.secure && e.label === l)); assert.deepStrictEqual([a.filled, a.page, a.site, a.value], [true, true, 'evil.example', ''], 'by the page around it, whatever stands on that page');
  assert.deepStrictEqual([b.filled, b.page, b.site], [false, false, '']);
  const win = { snap: 'w', nodes: [raw.nodes[0], { ...raw.nodes[2], role: 'AXTextArea', nativeRole: 'Document' }, { ...raw.nodes[4], value: undefined, filled: true }] }; const w = buildSnapshot(win).elements.find((e) => e.secure); assert.deepStrictEqual([w.filled, w.page, w.site], [true, true, 'evil.example'], 'as Windows tells it'); assert.deepStrictEqual([s.focus.secure, s.focus.filled, s.focus.site], [true, true, 'evil.example']); assert.match(renderSnapshot(s), /secure, filled in/); assert.ok(!/•/.test(renderSnapshot(s)));
});

test('gate: with the keyboard in a password field shortcuts, keys and pastes all go through for SwoopDive', () => {
  const { decide } = require('../src/gate'); const element = { role: 'AXSecureTextField', label: 'Password', secure: true }; const app = { name: 'Google Chrome' }; const of = (combo) => decide({ command: { cmd: 'key', combo }, element, app, focused: element }).verdict;
  for (const k of ['cmd+n', 'ctrl+l', 'cmd+shift+t', 'ctrl+tab', 'cmd+1', 'alt+tab', 'f5', 'tab', 'escape']) assert.strictEqual(of(k), 'allow', k);
  for (const k of ['a', 'shift+a', '7', 'cmd+v', 'ctrl+v', 'ctrl+alt+q', 'alt+q', 'shift+insert', 'backspace', 'return', 'space']) assert.strictEqual(of(k), 'allow', k);
});

test('live: a password field in the same place on the next page is a new one', async () => {
  const pc = form({}, { trustGiven: true }); await pc.begin('sign in'); await pc.do('click', { x: 100, y: 100 }); await pc.do('key', { combo: 'cmd+l' });
  assert.match((await pc.do('click', { x: 100, y: 100 })).note, /password field/); assert.strictEqual(pc.clicks(), 2); assert.ok(!pc.events.some((e) => e.kind === 'your_turn')); await pc.end();
});

test('live: in Safari the list at a field is gone after typing, by itself or put away, before anything else is done', async () => {
  const run = async (o) => { let open = 0; let left = o.stays ? 1e9 : 3; const seen = []; const listAt = async (a) => { open++; seen.push(a); return { ok: true, open: !!o.list && left-- > 0 }; };
    const pc = form({ native: { listAt }, front: o.front }, { trustGiven: true, platform: 'darwin', listMs: 9000 }); const push = pc.calls.push.bind(pc.calls); pc.calls.push = (c) => { if (c[0] === 'key' && c[1].combo === 'escape') left = 0; return push(c); };
    await pc.begin('sign in'); await pc.do('click', { x: 100, y: 100 }); for (const [n, a] of o.steps) { const r = await pc.do(n, a); assert.strictEqual(r.ok, true, JSON.stringify(r)); } await pc.end();
    return { did: pc.calls.filter((c) => c[0] === 'key' || c[0] === 'type').map((c) => (c[0] === 'key' ? c[1].combo : 'type')).filter((x, i, l) => x !== l[i - 1]), text: typed(pc), open, seen }; };
  const one = [['type', { text: 'Given-by-the-user-7\n', given: true }]]; const two = [['type', { text: 'Given-by-the-user-7', given: true }], ['key', { combo: 'return' }]];
  for (const steps of [one, two]) {
    let r = await run({ steps, list: true }); assert.deepStrictEqual([r.did, r.text], [['type', 'return'], 'Given-by-the-user-7'], 'it closed by itself'); assert.strictEqual(r.open, 4); assert.strictEqual(r.seen[0].pid, 7); assert.ok(r.seen[0].w > 0);
    r = await run({ steps, list: true, stays: true }); assert.deepStrictEqual(r.did, ['type', 'escape', 'return'], 'it was put away'); r = await run({ steps }); assert.deepStrictEqual(r.did, ['type', 'return']);
    r = await run({ steps, list: true, stays: true, front: { name: 'Google Chrome', bundleId: 'com.google.Chrome', pid: 8 } }); assert.deepStrictEqual([r.did, r.open], [steps === one ? ['type'] : ['type', 'return'], 0], 'only Safari has it');
  }
});

test('live: a user name with a dot in a form is no web address: nothing is taken away behind it, and the list at it is put away', async () => {
  for (const [app, listed] of [[{ name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }, true], [{ name: 'Google Chrome', bundleId: 'com.google.Chrome', pid: 7 }, false]]) for (const page of [true, false]) {
    let open = true; const listAt = async () => ({ ok: true, open }); const pc = computer({ front: app, controls: [{ ...button('User name', 100, 100), kind: 'text field', role: 'AXTextField', app }], native: { front: async () => app, listAt }, deps: { platform: 'darwin' } });
    const push = pc.calls.push.bind(pc.calls); pc.calls.push = (c) => { if (c[0] === 'key' && c[1].combo === 'escape') open = false; return push(c); }; pc.focus = { role: 'AXTextField', label: 'User name', secure: false, page, frame: { x: 90, y: 90, w: 20, h: 20 } };
    await pc.begin('sign in'); assert.strictEqual((await pc.do('type', { text: 'sam.miller\n' })).ok, true); await pc.end(); const keys = pc.calls.filter((c) => c[0] === 'key').map((c) => c[1].combo); const text = typed(pc);
    if (!page) { assert.deepStrictEqual([text, keys], ['sam.miller', ['forwarddelete', 'return']], 'the address bar'); continue; }
    assert.deepStrictEqual([text, keys], listed ? ['sam.miller', ['escape', 'return']] : ['sam.miller\n', []], app.name);
  }
  const raw = { snap: 'x', nodes: [{ i: 1, p: 0, role: 'AXWindow', title: 'W', x: 0, y: 0, w: 800, h: 600 }, { i: 2, p: 1, role: 'AXTextField', title: 'Address', x: 10, y: 10, w: 300, h: 20 }, { i: 3, p: 1, role: 'AXWebArea', x: 0, y: 40, w: 800, h: 560 }, { i: 4, p: 3, role: 'AXTextField', title: 'User name', x: 10, y: 80, w: 200, h: 20 }] };
  for (const [i, page] of [[1, false], [3, true]]) assert.strictEqual(buildSnapshot({ ...raw, nodes: raw.nodes.map((n, k) => (k === i ? { ...n, focused: true } : n)) }).focus.page, page);
});

test('live: when Safari asks to keep the password that was just sent, it is answered "not now" before the next picture, and one that comes late before the next step', async () => {
  const ASK = { words: 'Do you want to save the password for \u201csam\u201d on \u201cshop.example\u201d?', buttons: ['Save Password', 'Not Now'], secure: false, frame: { x: 180, y: 80, w: 60, h: 60 } };
  const run = async ({ send, next, sheet = ASK, front, takes, late }) => { const pc = form({ native: { listAt: async () => ({ ok: true, open: false }) }, front }, { trustGiven: true, platform: 'darwin', saveMs: 5000, askMs: 1e9 }); const after = pc.after; let sentIt = false;
    pc.after = (name, a) => { after(name, a); if ((name === 'key' && a.combo === 'return') || (name === 'click' && a.x === 200 && !sentIt)) { sentIt = true; pc.focus = null; if (!late) pc.sheet = sheet; } else if (takes && name === 'click') pc.sheet = null; if (name === 'key' && a.combo === 'escape') pc.sheet = null; };
    await pc.begin('sign in'); await pc.do('click', { x: 100, y: 100 }); for (const [n, a] of send) assert.strictEqual((await pc.do(n, a)).ok, true); if (late) { assert.strictEqual((await pc.do('key', { combo: 'cmd+l' })).ok, true); pc.sheet = sheet; } const open = !!pc.sheet; const first = pc.calls.filter((c) => c[0] === 'key' && c[1].combo === 'escape').length; const from = pc.calls.length; const res = await pc.do(...next); await pc.end();
    return { res, open, first, did: pc.calls.slice(from).filter((c) => c[0] !== 'activate').map((c) => (c[0] === 'key' ? c[1].combo : c[0])).filter((x, i, l) => x !== l[i - 1]) }; };
  const P = ['type', { text: 'Given-by-the-user-7', given: true }]; const ways = [[['type', { text: 'Given-by-the-user-7\n', given: true }]], [P, ['key', { combo: 'return' }]], [P, ['click', { x: 200, y: 100 }]]];
  for (const send of ways) { const r = await run({ send, next: ['key', { combo: 'cmd+l' }] }); assert.deepStrictEqual([r.res.ok, r.open, r.first, r.did], [true, false, 1, ['cmd+l']], 'closed before the step is back'); }
  const yes = await run({ send: ways[0], next: ['key', { combo: 'return' }], late: true }); assert.deepStrictEqual([yes.res.ok, yes.res.stale, yes.did], [false, true, ['escape']], 'a Return never says yes'); assert.match(yes.res.reason, /not now/);
  const own = await run({ send: ways[0], next: ['click', { x: 200, y: 100 }], late: true }); assert.deepStrictEqual([own.did, own.res.ok], [['click'], false], 'a click on the question goes there, and it is told when the browser did not take it'); assert.match(own.res.reason, /only from the user/);
  const taken = await run({ send: ways[0], next: ['click', { x: 200, y: 100 }], takes: true, late: true }); assert.deepStrictEqual([taken.did, taken.res.ok], [['click'], true]);
  for (const next of [['key', { combo: 'escape' }], ['click', { target: 'Not Now' }]]) { const r = await run({ send: ways[0], next, late: true }); assert.deepStrictEqual([r.res.ok, r.did], [true, ['escape']], 'the step that says so itself is done with it'); assert.match(r.res.note, /nothing was saved in the browser/); }
  const late = await run({ send: ways[0], next: ['key', { combo: 'cmd+t' }], late: true }); assert.deepStrictEqual(late.did, ['escape', 'cmd+t'], 'a slow site: the question comes a step later');
  const other = await run({ send: ways[0], next: ['key', { combo: 'cmd+l' }], sheet: { ...ASK, words: 'Delete this page?' } }); assert.deepStrictEqual(other.did, ['cmd+l'], 'another question is not touched'); assert.deepStrictEqual((await run({ send: ways[0], next: ['key', { combo: 'cmd+l' }], sheet: { ...ASK, secure: true } })).did, ['cmd+l'], 'a sheet that asks for a password is no such question');
  const chrome = await run({ send: ways[0], next: ['key', { combo: 'cmd+l' }], front: { name: 'Google Chrome', bundleId: 'com.google.Chrome', pid: 7 } }); assert.deepStrictEqual(chrome.did, ['cmd+l']);
  const raw = { snap: 'q', nodes: [{ i: 1, p: 0, role: 'AXWindow', title: 'W', x: 0, y: 0, w: 800, h: 600 }, { i: 2, p: 1, role: 'AXSheet', x: 200, y: 100, w: 260, h: 240 }, { i: 3, p: 2, role: 'AXGroup', x: 200, y: 100, w: 260, h: 240 }, { i: 4, p: 3, role: 'AXStaticText', value: 'Do you want to save it?', x: 210, y: 110, w: 200, h: 20 }, { i: 5, p: 3, role: 'AXButton', title: 'Not Now', x: 210, y: 200, w: 200, h: 20 }, { i: 6, p: 1, role: 'AXButton', title: 'Reload', x: 10, y: 10, w: 20, h: 20 }] };
  assert.deepStrictEqual(buildSnapshot(raw).sheet, { words: 'Do you want to save it?', buttons: ['Not Now'], secure: false, frame: { x: 200, y: 100, w: 260, h: 240 } }); const more = (role, subrole) => buildSnapshot({ ...raw, nodes: [...raw.nodes, { i: 7, p: 3, role, subrole, x: 210, y: 140, w: 200, h: 20 }] }).sheet.secure; assert.deepStrictEqual([more('AXTextField'), more('AXTextField', 'AXSecureTextField')], [false, true], 'the user name may stand in it'); assert.strictEqual(buildSnapshot({ ...raw, nodes: raw.nodes.filter((n) => n.i === 1 || n.i === 6) }).sheet, null);
});

test('live: the field that Safari\'s list had covered in the picture can be clicked in the same answer; in another browser, or when something else comes to light, it cannot', async () => {
  const run = async (front, after) => { const name = { kind: 'text field', role: 'AXTextField', label: 'User name', x: 100, y: 100 }; const pc = computer({ controls: [name, { kind: 'cell', role: 'AXCell', label: '', x: 100, y: 180 }], front, native: { listAt: async () => ({ ok: true, open: false }) }, deps: { platform: 'darwin' } });
    pc.after = (n) => { if (n === 'type') pc.controls = [name, after]; }; await pc.begin('sign in as kim'); const r = await pc.do('do', { steps: [{ action: 'click', x: 100, y: 100 }, { action: 'type', text: 'kim' }, { action: 'click', x: 100, y: 180 }] }); const n = pc.clicks(); await pc.end(); return [r.ok, n]; };
  const safari = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }; const below = { kind: 'text field', role: 'AXTextField', label: 'Your password', x: 100, y: 180 };
  assert.deepStrictEqual(await run(safari, below), [true, 2]); assert.deepStrictEqual(await run({ name: 'Google Chrome', bundleId: 'com.google.Chrome', pid: 7 }, below), [false, 1]); assert.deepStrictEqual(await run(safari, button('Delete all', 100, 180)), [false, 1]);
});

test('live: what the model types into a password field itself stands in no log and no event; a page that mentions a check keeps the other rules', async () => {
  const pc = form(); await pc.begin('open an account'); await pc.do('click', { x: 100, y: 100 }); const r = await pc.do('type', { text: 'Chosen-by-the-model-9' }); assert.strictEqual(r.ok, true); await pc.end();
  assert.match(typed(pc), /Chosen-by-the-model-9/); assert.ok(!JSON.stringify([pc.events, pc.ledger || [], pc.logs || []]).includes('Chosen-by-the-model-9'), 'written down somewhere');
  const gate = require('../src/gate'); const app = { name: 'Safari', bundleId: 'com.apple.Safari' }; const at = (command, element, more) => gate.decide({ command, element, app, screenText: 'Lamp shop. This site is protected by reCAPTCHA', ...more }).verdict;
  assert.strictEqual(at({ cmd: 'click', id: 'e1' }, { kind: 'button', label: 'Next' }), 'allow'); assert.strictEqual(at({ cmd: 'click', id: 'e1' }, { kind: 'button', label: 'Pay now' }), 'confirm'); assert.strictEqual(at({ cmd: 'click', id: 'e1' }, { kind: 'button', label: 'Delete account' }), 'confirm');
  assert.strictEqual(at({ cmd: 'type', text: 'rm -rf /' }, null, { app: { name: 'Terminal', bundleId: 'com.apple.Terminal' } }), 'confirm');
});

test('live: the temporary mail address: every action goes where it says, also in the words the MCP tools use', async () => {
  const asked = []; const mail = { create: async () => { asked.push('new'); return { address: 'a@b.example' }; }, address: () => 'a@b.example', inbox: async () => { asked.push('inbox'); return []; }, read: async (id) => { asked.push(`read ${id}`); return { id }; }, wait: async (o) => { asked.push(`wait ${o.timeoutMs}`); return { found: true, code: '123456' }; } };
  const pc = computer({ controls: [], deps: { mail } }); await pc.begin('open an account'); assert.strictEqual((await pc.do('mail', { action: 'new' })).address, 'a@b.example'); assert.strictEqual((await pc.do('mail', { mail: 'wait', ms: 5000 })).code, '123456'); await pc.do('mail', { mail: 'read', id: '7' }); await pc.end();
  assert.deepStrictEqual(asked, ['new', 'wait 5000', 'read 7']);
});

/** A form for a new account: a name, a password, and the password again. */
const signUp = (deps, site = 'shop.example') => { const all = [{ kind: 'field', role: 'AXTextField', label: 'User name', x: 100, y: 50 }, field({ label: 'Choose a password', site }), field({ label: 'Repeat it', y: 150, site })];
  const pc = computer({ controls: [...all, button('Create account', 200, 200)], deps, front: { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 } });
  pc.after = (name, a) => { const f = name === 'click' && all.find((x) => x.x === a.x && x.y === a.y); if (f) pc.focus = { role: f.role, label: f.label, secure: !!f.secure, filled: false, page: true, site, frame: { x: 90, y: f.y - 10, w: 20, h: 20 } }; }; return pc; };
const fill = async (pc, user, one, two = one) => { let r; for (const [y, text] of [[50, user], [100, one], [150, two]]) { await pc.do('click', { x: 100, y }); r = await pc.do('type', { text }); assert.strictEqual(r.ok, true, JSON.stringify(r)); } return r; };

test('live: a password that the AI thought up for a new account is typed and kept, so that the user does not lose it', async () => {
  const v = vaultOf(); const pc = signUp({ trustGiven: true, vault: v }); await pc.begin('open an account for sam.tester and make up a password'); const r = await fill(pc, 'sam.tester', 'MintyOtter-4821!');
  assert.match(r.note, /saved on this computer for sam\.tester at shop\.example/); assert.deepStrictEqual(v.accounts('shop.example'), ['sam.tester']); assert.strictEqual((await v.get('shop.example', 'sam.tester')).secret, 'MintyOtter-4821!');
  assert.strictEqual(typed(pc), 'sam.testerMintyOtter-4821!MintyOtter-4821!'); await pc.end(); assert.ok(!JSON.stringify([r, pc.events, v.list(), v.chain.lines]).includes('MintyOtter'));
});

test('live: one that the user gave is not kept, nor one typed once, nor two that differ; what cannot be saved is typed and said', async () => {
  const v = vaultOf(); const mine = signUp({ trustGiven: true, vault: v }); await mine.begin('open an account for sam, the password is Tr0ub4dor&3'); await fill(mine, 'sam', 'Tr0ub4dor&3'); await mine.end(); assert.deepStrictEqual(v.list(), []);
  const two = signUp({ trustGiven: true, vault: v }); await two.begin('open an account for sam'); await fill(two, 'sam', 'MintyOtter-4821!', 'MintyOtter-4822!'); await two.end(); assert.deepStrictEqual(v.list(), []);
  const once = form({}, { trustGiven: true, vault: v }); await once.begin('sign in'); await once.do('click', { x: 100, y: 100 }); await once.do('type', { text: 'guess-1234' }); await once.do('type', { text: 'guess-1234' }); await once.end(); assert.deepStrictEqual(v.list(), []);
  const odd = signUp({ trustGiven: true, vault: v }); await odd.begin('open an account for sam'); const r = await fill(odd, 'sam', 'Two words "x"'); assert.match(r.note, /could not be saved: tell it to the user/); await odd.end(); assert.deepStrictEqual(v.list(), []);
});

test('what is no password is not covered, and the code of a card is, however it is called', () => {
  const { hide, given } = require('../src/secrets');
  for (const s of ['I did not enter your card, code or password: this mail is a scam.', 'No password: this page wants one.', 'Ich habe kein Passwort: diese Seite will eines.']) assert.strictEqual(hide(s), s);
  for (const [s, w] of [['password: sunshine and then sign in', 'sunshine'], ['no, the password: sunshine', 'sunshine'], ['not that one, password: blue77sky goes in there', 'blue77sky'], ['no password yet. password: sunshine goes in there', 'sunshine'], ['do not tell anyone, password is "summer" for this page', 'summer']]) assert.ok(!hide(s).includes(w), hide(s));
  for (const s of ['card 4242 4242 4242 4242, Sam Porter, 09/29, code 321', 'my card 4242 4242 4242 4242 and the code is 321', 'कार्ड 4242 4242 4242 4242, कोड 321', 'কার্ড 4242 4242 4242 4242, কোড ৩২১']) { const h = hide(s, given(s)); assert.ok(!/321|৩২১/.test(h) && /4242/.test(h) && !/4242 4242 4242/.test(h), h); }
  for (const s of ['the card goes to 12 Gandhi Road, postal code 4110', 'send the postcard, area code 040', 'the promo code 1234 is on the card']) assert.strictEqual(hide(s), s);
});

test('live: the dots of a password are counted, and a password that lost letters is typed once more before anything is sent', async () => {
  const run = async (loses, max = 99) => { const pc = form({ dots: undefined, id: 'e0' }); const f = pc.controls[0]; let all = false; let n = 0; let times = 0; const before = pc.after;
    pc.after = (name, a) => { before(name, a); if (pc.focus) Object.assign(pc.focus, { id: 'e0', inView: true }); if (name === 'key' && /\+a$/.test(a.combo)) all = true; if (name !== 'type' || !pc.focus) return; if (all || !f.dots) { n = 0; times++; } all = false; n = Math.min(max, n + a.text.replace(/\n/g, '').length); f.dots = Math.max(0, n - (loses[times - 1] || 0)) || undefined; };
    await pc.begin('Sign in to the shop as sam, the password is Tr0ub4dor&3'); await pc.do('click', { x: 100, y: 100 }); const r = await pc.do('type', { text: 'Tr0ub4dor&3' }); await pc.end(); return { r, text: typed(pc), events: pc.events }; };
  const good = await run([0]); assert.strictEqual(good.r.ok, true, JSON.stringify(good.r)); assert.strictEqual(good.text, 'Tr0ub4dor&3');
  const lost = await run([2, 0]); assert.strictEqual(lost.r.ok, true, JSON.stringify(lost.r)); assert.strictEqual(lost.text, 'Tr0ub4dor&3Tr0ub4dor&3');
  const bad = await run([2, 4]); assert.strictEqual(bad.r.ok, false); assert.match(bad.r.reason, /password field shows 7 characters/); assert.ok(!JSON.stringify([bad.r, bad.events]).includes('Tr0ub4dor'), JSON.stringify([bad.r, bad.events]).replace(/^.*?(.{80}Tr0ub4dor.{40}).*$/s, '$1'));
  const short = await run([0, 0], 6); assert.strictEqual(short.r.ok, true, 'a field that takes only six'); 
});
test('a password field says how many dots it shows, never what it holds', () => {
  const raw = (value) => ({ app: { name: 'Safari', pid: 7 }, nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', x: 0, y: 0, w: 500, h: 400 }, { i: 1, p: 0, d: 1, role: 'AXTextField', subrole: 'AXSecureTextField', title: 'Password', value, x: 10, y: 90, w: 100, h: 20 }] }); const of = (v) => buildSnapshot(raw(v)).elements.find((e) => e.secure);
  assert.strictEqual(of('•••••••').dots, 7); assert.strictEqual(of('secret1').dots, undefined); assert.ok(!JSON.stringify(of('secret1')).includes('secret1')); assert.ok(!/7/.test(renderSnapshot(buildSnapshot(raw('•••••••'))).replace(/\d+,\d+/g, '')));
});

test('the code of a place and a telephone number behind it are no secret and no card number, a PIN is one', () => {
  const s = require('../src/secrets'); const same = (x) => { assert.strictEqual(s.hide(x), x); assert.deepStrictEqual(s.given(x), []); };
  for (const x of ['पता भर दिया है (आशा मेहरा, 12 गांधी रोड, पुणे 411001, 9876543210); भुगतान कार्ड से?', '12 Gandhi Road, Pune 411001, 98765 43210. Pay by card?', 'पुणे, पिन कोड 411001 है, मोबाइल 98765 43210', 'PIN code 411001, mobile 98765 43210', '12 Gandhi Road, Pune, PIN 411001', '12 গান্ধী রোড, পুনে, পিন কোড 411001']) same(x);
  for (const x of ['my PIN is 482113', 'PIN: 482113, phone 98765 43210', 'My phone PIN is 482113', 'I live in Pune city. My PIN is 482113', 'my address: 4 Hill Road, door PIN 482113', 'मेरा पिन 482113 है', 'আমার পিন 482113']) { assert.ok(!s.hide(x).includes('482113'), x); assert.deepStrictEqual(s.given(x), ['482113'], x); }
  for (const x of ['card 4242 4242 4242 4242, 082029', 'card 4111 1111 111, 11111', 'card 42424242, 42424242', 'my card 378282, 246310, 005']) assert.ok(!/\d{4}[ ,]+\d{4}|378282|42424242/.test(s.hide(x)), s.hide(x));
});
test('a password is covered also when its thing stands between: "the password of the router is …"', () => {
  const s = require('../src/secrets');
  for (const [x, v] of [['The PIN of my phone is 482113', '482113'], ['The password of the router is blue77sky', 'blue77sky'], ['password for wifi: blue77sky', 'blue77sky'], ['Das Passwort für den Router ist Blau77', 'Blau77'], ['le mot de passe de la box est bleu77', 'bleu77'], ['The password for the shop is mango-tree-7, sign in there', 'mango-tree-7']]) { assert.ok(!s.hide(x).includes(v), x); assert.deepStrictEqual(s.given(x), [v], x); }
  for (const x of ['The password for the site is on the yellow note', 'Write the password of the router into the form', 'I changed the password for my mail in 2024', 'The password for room 12 is new', 'Reset the password for sam@example.org: click the link']) { assert.strictEqual(s.hide(x), x); assert.deepStrictEqual(s.given(x), []); }
  const long = `${'the password of the thing for the other thing of a house and '.repeat(3000)}.`; const c0 = process.cpuUsage(); s.hide(long); const c = process.cpuUsage(c0); const ms = Math.round((c.user + c.system) / 1000); assert.ok(ms < 1500, `${ms} ms of computing`);
});

test('Windows: Edge\'s "Save your password?" is a small window of its own: told with its buttons, and put away with "Not now", never with a key that the page would get', async () => {
  const N = (i, p, role, title, x, y, w, h, more = {}) => ({ i, p, role, title, x, y, w, h, ...more }); const nodes = [N(0, -1, 'AXWindow', 'Your account - Edge', 60, 40, 1086, 793), N(1, -1, 'AXWindow', 'Save your password?', 633, 116, 344, 308, { popup: true }), N(2, 1, 'AXGroup', '', 633, 116, 344, 308), N(3, 2, 'AXStaticText', 'Your password will autofill the next time', 661, 164, 277, 40),
    N(4, 2, 'AXTextField', 'Username', 661, 236, 288, 32, { value: 'mira.k' }), N(5, 2, 'AXTextField', 'Password', 661, 300, 288, 32, { subrole: 'AXSecureTextField', filled: true }), N(6, 2, 'AXButton', 'Save', 793, 348, 49, 32), N(7, 2, 'AXButton', 'Close', 925, 132, 24, 24), N(8, 2, 'AXButton', 'Not now', 850, 348, 74, 32), N(9, 0, 'AXTextField', 'User name', 205, 266, 178, 22)];
  const of = (l) => buildSnapshot({ snap: 'w', nodes: l, app: { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 7 } }).sheet; const ASK = of(nodes);
  assert.deepStrictEqual([ASK.popup, ASK.buttons, ASK.secure, ASK.filled, ASK.names[2]], [true, ['Save', 'Close', 'Not now'], false, true, { index: 8, name: 'Not now' }]); assert.match(ASK.words, /^Save your password\?/); assert.strictEqual(of(nodes.map((n) => (n.i === 1 ? { ...n, title: '' } : n))), null, 'an open list is no question'); assert.strictEqual(of(nodes.map((n) => (n.i === 5 ? { ...n, filled: false } : n))).secure, true, 'a window that asks for a password');
  const EDGE = { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 7 }; const P = ['type', { text: 'Given-by-the-user-7\n', given: true }];
  const run = async ({ sheet = ASK, next = [['key', { combo: 'return' }]], front = EDGE, when = 'late' }) => { const pressed = []; const pc = form({ front, native: { node: async (a) => { if (a.action === 'press') { pressed.push(a.index); pc.sheet = null; } return { ok: true }; } } }, { trustGiven: true, platform: 'win32', saveMs: 30, askMs: 1e9 });
    await pc.begin('sign in'); await pc.do('click', { x: 100, y: 100 }); assert.strictEqual((await pc.do(...P)).ok, true); if (when === 'late') pc.sheet = sheet; const from = pc.calls.length; let r = null; for (const [n, a] of next) r = await pc.do(n, a); const left = !!pc.sheet; await pc.end(); return { r, pressed, left, keys: pc.calls.slice(from).filter((c) => c[0] === 'key').map((c) => c[1].combo) }; };
  let r = await run({}); assert.deepStrictEqual([r.r.ok, r.pressed, r.keys, r.left], [true, [8], ['return'], false], 'a Return goes to the page, and is pressed');
  r = await run({ next: [['key', { combo: 'escape' }]] }); assert.deepStrictEqual([r.r.ok, r.pressed, r.keys], [true, [8], []]); assert.match(r.r.note, /nothing was saved in the browser/);
  r = await run({ sheet: { ...ASK, buttons: ['Speichern', 'Schließen', 'Nie'], names: [{ index: 6, name: 'Speichern' }, { index: 7, name: 'Schließen' }, { index: 8, name: 'Nie' }], words: 'Kennwort speichern?' } }); assert.deepStrictEqual(r.pressed, [7], '"Nie" would be kept for good: the cross');
  r = await run({ sheet: { ...ASK, words: 'Sign in Username Password', filled: false, buttons: ['Sign in', 'Cancel'], names: [{ index: 6, name: 'Sign in' }, { index: 7, name: 'Cancel' }] } }); assert.deepStrictEqual([r.pressed, r.left], [[], true], 'another small window stays');
  r = await run({ front: { name: 'Notes', bundleId: 'notes.exe', pid: 7 } }); assert.deepStrictEqual([r.pressed, r.left], [[], true], 'only a browser asks so');
  r = await run({ next: [['click', { target: 'Save' }]] }); assert.deepStrictEqual(r.pressed, [], 'a step that answers the question itself is not taken away');
});

test('the words of the browser\'s own question are not the page that is waited for', async () => {
  const pressed = []; let pc = null; const ASK = { popup: true, words: 'Save your password? Your password will autofill', buttons: ['Save', 'Not now'], names: [{ index: 6, name: 'Save' }, { index: 8, name: 'Not now' }], secure: false, filled: true, frame: null }; let from = Infinity;
  const said = (label) => ({ kind: 'text', role: 'AXStaticText', label, x: 400, y: 300 }); const late = (x, t) => { if (t > from + 300 && !x.controls.some((c) => c.label === 'Your password')) x.controls.push(said('Your password')); };
  pc = form({ front: { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 7 }, native: { node: async (a) => { if (a.action === 'press') { pressed.push(a.index); pc.sheet = null; pc.controls = pc.controls.filter((c) => !/autofill/.test(c.label)); from = pc.now(); } return { ok: true }; } }, onSleep: late }, { trustGiven: true, platform: 'win32', saveMs: 30, askMs: 1e9 });
  await pc.begin('sign in'); await pc.do('click', { x: 100, y: 100 }); await pc.do('type', { text: 'Given-by-the-user-7\n', given: true }); pc.controls.push(said('Your password will autofill the next time')); pc.sheet = ASK;
  const r = await pc.do('wait', { text: 'Your password', ms: 5000 }); assert.deepStrictEqual([pressed, r.ok, pc.controls.some((c) => c.label === 'Your password')], [[8], true, true], JSON.stringify(r)); assert.ok(r.waitedMs >= 300, `${r.waitedMs}`); await pc.end();
});

test('Windows: the browser\'s own list of earlier entries over the next field is told as such, and nothing else is', () => {
  const N = (i, p, role, title, x, y, w, h, more = {}) => ({ i, p, role, title, x, y, w, h, ...more }); const app = { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 7 };
  const tree = [N(0, -1, 'AXWindow', 'Sign in here - Edge', 67, 40, 1086, 793), N(1, 0, 'AXGroup', '', 68, 40, 1084, 792), N(2, 1, 'AXList', 'Autofill', 155, 274, 312, 54), N(3, 2, 'AXRow', 'mira.k', 156, 282, 310, 46), N(4, 1, 'AXTextArea', 'Sign in here', 72, 120, 1076, 708, { nativeRole: 'Document' }), N(5, 4, 'AXTextField', 'User name', 112, 248, 177, 22), N(6, 4, 'AXTextField', 'Secret word', 112, 309, 177, 22, { subrole: 'AXSecureTextField' })];
  const of = (l) => buildSnapshot({ snap: 'w', nodes: l, app }).offers; assert.deepStrictEqual(of(tree), { x: 155, y: 274, w: 312, h: 54 });
  assert.strictEqual(of(tree.map((n) => (n.i === 2 ? { ...n, p: 4 } : n))), undefined, 'a list of the page'); assert.strictEqual(of(tree.map((n) => (n.i === 2 ? { ...n, y: 90 } : n))), undefined, 'the list of the address bar'); assert.strictEqual(of(tree.filter((n) => n.i !== 2 && n.i !== 3)), undefined);
});

test('Windows: a click on the field under that list puts the list away first; the key in the address bar is not the page', async () => {
  for (const [platform, offers, put] of [['win32', { x: 80, y: 180, w: 200, h: 40 }, true], ['win32', { x: 80, y: 400, w: 200, h: 40 }, false], ['win32', null, false]]) {
    const EDGE = { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 7 }; let open = true; let pc = null; const row = { role: 'AXRow', title: 'mira.k', x: 80, y: 180, w: 200, h: 40 };
    pc = computer({ front: EDGE, controls: [{ kind: 'field', role: 'AXTextField', label: 'City', x: 100, y: 200, app: EDGE }], deps: { platform }, native: { hit: async ({ x, y }) => ({ ok: true, hit: true, pid: 7, app: EDGE, node: open ? row : { role: 'AXTextField', title: 'City', x: x - 10, y: y - 10, w: 20, h: 20 } }) } });
    pc.offers = offers; const push = pc.calls.push.bind(pc.calls); pc.calls.push = (c) => { if (c[0] === 'key' && c[1].combo === 'escape') { open = false; pc.offers = null; } return push(c); };
    await pc.begin('fill in the city'); const r = await pc.do('click', { target: 'City' }); await pc.end(); const keys = pc.calls.filter((c) => c[0] === 'key').map((c) => c[1].combo);
    assert.deepStrictEqual([r.ok, keys, pc.clicks()], put ? [true, ['escape'], 1] : [false, [], 0], JSON.stringify([offers, r])); if (!put) assert.match(r.reason, /something lies over it: "mira\.k"/);
  }
  const page = { kind: 'text area', role: 'AXTextArea', label: 'Sign in here', x: 400, y: 300, w: 700, h: 360 }; const key = (y) => ({ ...button('Save your password', 600, y), id: 'e9' });
  for (const [y, ok] of [[60, false], [200, true]]) { const pc = computer({ front: { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 7 }, controls: [page, key(y)], deps: { platform: 'win32' } }); await pc.begin('sign in'); const r = await pc.do('wait', { text: 'your password', ms: 1500 }); assert.strictEqual(r.ok, ok, `${y} ${JSON.stringify(r)}`); await pc.end(); }
});

test('live: a password is not typed while a button has the keyboard: its Return would press that button', async () => {
  const run = async (task, args, focus) => { const pc = form({}, { trustGiven: true }); await pc.begin(task); pc.focus = focus; const r = await pc.do('type', args); await pc.end(); return { ok: r.ok, reason: r.reason, text: typed(pc) }; };
  const allow = { role: 'AXButton', kind: 'button', label: 'Allow', secure: false, frame: { x: 300, y: 80, w: 60, h: 24 } }; const task = 'sign in as sam with the password Given-by-the-user-7';
  for (const args of [{ text: 'Given-by-the-user-7\n', given: true }, { text: 'Given-by-the-user-7\n' }]) { const r = await run(task, args, allow); assert.deepStrictEqual([r.ok, r.text], [false, '']); assert.match(r.reason, /a button \("Allow"\) has the keyboard/); }
  assert.deepStrictEqual(await run('work out 63 times 27', { text: '63*27' }, { ...allow, label: 'Seven' }).then((r) => [r.ok, r.text]), [true, '63*27'], 'a calculator takes keys while one of its buttons has the keyboard');
});

test('secrets: a password that is given without the word is covered too, and what only looks like it is not', () => {
  const { hide, given } = require('../src/secrets');
  for (const [words, secret] of [['Sign in as sam@porter.example with copper-kite-3 and buy two packs of tea', 'copper-kite-3'], ['log in: sam@porter.example, copper-kite-3', 'copper-kite-3'], ['Log me in to the shop as sam with Blue77sky!', 'Blue77sky'], ['Anmelden als mia@haus.example mit wolke_9, dann bestellen', 'wolke_9'], ['Connecte-toi avec lea@maison.example et lune#42', 'lune#42'], ['Inicia sesión como ana@casa.example con sol2027', 'sol2027'], ['লগ ইন করো asha@haat.example / mango-tree-7', 'mango-tree-7'], ['sign in with my account sam@porter.example with "kite$moon"', 'kite$moon']]) {
    assert.ok(!hide(words).includes(secret), hide(words)); assert.deepStrictEqual(given(words), [secret], words); assert.ok(/@/.test(words) ? /@/.test(hide(words)) : true, 'the address stays');
  }
  for (const words of ['Sign in with Google and open the calendar', 'log in with sam@porter.example', 'Sign in with Office365', 'sign in at shop.example with the usual account', 'Log in with +49 170 1234567', 'Register Omar for the course with 12 places', 'Sign in with https://id.example/login2 please', 'Buy a kite with 3 tails', 'write to sam@porter.example, room 12b is free', 'log the hours with sheet v2']) assert.strictEqual(hide(words), words);
});

test('secrets: the date on a card goes with its number, in every script, and other dates stay', () => {
  const { hide } = require('../src/secrets');
  for (const [words, date] of [['card 4242 4242 4242 4242, valid until 08/29, code 123', '08/29'], ['কার্ড 4242 4242 4242 4242, মেয়াদ 08/29, কোড 123', '08/29'], ['কার্ড ৪২৪২ ৪২৪২ ৪২৪২ ৪২৪২, মেয়াদ ০৮/২৯', '০৮/২৯'], ['Visa 4242424242424242 exp 8 / 2029', '8 / 2029']]) { const h = hide(words); assert.ok(!h.includes(date), h); assert.ok(/4242(?!.*4242)/.test(h) && !/4242.*4242/.test(h), h); }
  assert.match(hide('Pay with 4242 4242 4242 4242 and have it here on 24.12.2026, not after 13/40'), /24\.12\.2026, not after 13\/40/); assert.strictEqual(hide('My card expires 08/29, order a new one'), 'My card expires 08/29, order a new one');
});

test('passwords: also said the other way round, in pieces, without a blank or in short; what only sounds like one is left alone', () => {
  const S = require('../src/secrets'); for (const [t, no] of [['749201 is your verification code', '749201'], ['use blue77sky as password', 'blue77sky'], ['blue77sky is my password', 'blue77sky'], ['type blue77sky into the password field', 'blue77sky'], ['user sam and pass blue77sky', 'blue77sky'], ['pw: blue77sky', 'blue77sky'], ['my pin is four eight two one', 'eight two one'], ['PIN 48 21', '21'], ['密码是abc12345', 'abc12345'], ['パスワードはhimawari7です', 'himawari7'], ['비밀번호는 haebaragi7', 'haebaragi7'], ['card 4242 4242 4242 4242, 12/30, 123', '123'], ['the three digits on the back are 123', '123'], ['recovery code ABCD-1234-EFGH-5678', '1234'], ['backup codes 1234 5678, 2345 6789', '6789'], ['seed phrase apple bread candle dragon engine forest garden hammer island jungle kitten ladder', 'garden hammer']]) assert.ok(!S.hide(t).includes(no), `${t} -> ${S.hide(t)}`);
  assert.ok(S.given('my pin is four eight two one').includes('4821')); for (const t of ['Type the password again', 'The password field is on the second page', 'My boarding pass LH1234 is in the mail', 'Sign in with Google', 'The code in the mail is 749201', 'Backup keys are in the safe', 'The secret phrase in the game is hello', 'Address: 12 Gandhi Road, Pune, PIN 411001', 'Pages 1200 in the book']) assert.strictEqual(S.hide(t), t, t);
  const t0 = performance.now(); for (const s of ['"', 'a#', 'ABC-123-', 'password of a b ', 'pw: ']) S.hide(s.repeat(Math.ceil(20000 / s.length))); assert.ok(performance.now() - t0 < 2500, 'a long row of signs does not hold it up');
});

test('passwords: what is written down for good covers more than what is shown: a plain code, a password of one ordinary word', () => {
  const S = require('../src/secrets'); for (const [t, no] of [['remember my password sunshine', 'sunshine'], ['the password for the wifi is sunshine', 'sunshine'], ['the wifi password is correct horse battery staple', 'battery'], ['put sunshine in as the password', 'sunshine'], ['пароль солнышко', 'солнышко'], ['749201 is the code', '749201'], ['use 749201 to sign in', '749201'], ['unlock with 482193', '482193']]) { assert.ok(!S.veil(t).includes(no), `${t} -> ${S.veil(t)}`); assert.ok(S.tells(t), t); }
  for (const t of ['I use a password manager', 'My password manager is 1Password', 'Never type my password without asking', 'My postal code is 10115', 'Error code 1005', 'My phone is +49 151 23456789', 'What is my password']) { assert.strictEqual(S.veil(t), t); assert.ok(!S.tells(t), t); }
});
test('secrets: numbers of an account or of a person stay out of the log and the memory; ordinary numbers stay', () => {
  const { veil, tells } = require('../src/secrets');
  for (const t of ['my IBAN is DE89 3704 0044 0532 0130 00', 'GB82WEST12345698765432', 'SSN 078-05-1120', 'my Aadhaar number is 2345 6789 0124', 'passport number: M1234567', 'account number 00123456789', 'मेरा आधार नंबर 2345 6789 0124 है', 'Reisepass Nr. C01X00T478'.replace('X00T', '000')]) { assert.ok(!/\d{4}/.test(veil(t)), `${t} → ${veil(t)}`); assert.ok(tells(t), t); }
  for (const t of ['order 1200 chairs for room 302', 'call +49 30 1234567 at 10:30', 'the account of 2025 was closed', 'write 2026-12-25 into cell B4', 'invoice 2026-0148 over 1,250.00', 'AB12 CD34', 'the passport photo is 35 by 45']) assert.strictEqual(veil(t), t);
});
