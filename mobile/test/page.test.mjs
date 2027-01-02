// The phone page as a whole, run in Node (helpers/page-rig.mjs): coming back to the app, a lost connection, a turn that
// fails, reading while an answer grows, long chats and pictures.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { closePage, openPage, until, wait } from './helpers/page-rig.mjs';

after(closePage);
const connected = (p) => until(() => p.$('dot').classList.contains('on'), 'connected');

test('the page starts, connects, lists the chats and opens one', async () => {
  const p = await openPage(); await connected(p); await p.openChat();
  assert.match(p.$('msgs').textContent, /Hello.*Hi\./s);
  assert.equal(p.$('title').textContent, 'First');
});

// A phone that changes its network, or wakes, can begin a connection that nobody ever answers: no "open", no "close". Seen in
// the iPhone walk of 2 Jan: back in the app, "Connecting…" for more than 25 s.
test('a connection that is begun and never answered is given up, and the next one connects', async () => {
  const p = await openPage(); await connected(p); const n = p.sockets.length;
  p.net.hang = true; p.sockets.at(-1).end(1006); await until(() => p.sockets.length === n + 1, 'the next try', 4000); await wait(300); p.net.hang = false;
  assert.equal(p.sockets.at(-1).readyState, 0, 'it hangs'); assert.match(p.$('sub').textContent, /Connecting/);
  await until(() => p.$('dot').classList.contains('on'), 'connected again without anybody doing anything', 14000); assert.equal(p.sockets.length, n + 2, 'one try at a time');
});

test('a slow answer is waited for: nine seconds are not given up', async () => {
  const p = await openPage(); await connected(p); const n = p.sockets.length;
  p.net.hang = true; p.sockets.at(-1).end(1006); await until(() => p.sockets.length === n + 1, 'the next try', 4000); await wait(300); p.net.hang = false; await wait(8700);
  const ws = p.sockets.at(-1); ws.readyState = 1; ws.onopen(); ws.hear(JSON.stringify({ t: 'peer', host: true, phones: 1 })); await connected(p); await wait(2000); assert.equal(p.sockets.length, n + 1); assert.equal(ws.readyState, 1, 'and it stays');
});

// ---------- the keyboard ----------
// An iPhone (and a phone's browser) lays its keyboard over the page and pushes the page up so that the box is seen: seen in
// the walk of 2 Jan, the chat's name, the connection and the menu were gone while typing, and the chat ran under the clock.
const withKeyboard = (full) => { const seen = { scrolled: 0 }; const v = Object.assign(new EventTarget(), { height: full, scale: 1, offsetTop: 0 });
  return { seen, v, before: (p) => { p.win.visualViewport = v; p.doc.documentElement.clientHeight = full; p.win.scrollTo = () => { seen.scrolled += 1; if (!seen.stuck) v.offsetTop = 0; }; } }; };
const room = (p) => { const s = p.doc.documentElement.style; return { above: s['--above'], below: s['--below'], open: p.doc.body.classList.contains('keyboard') }; };

test('the keyboard over the page: the page ends where the keyboard starts, and is whole again afterwards', async () => {
  const k = withKeyboard(874); const p = await openPage({ before: k.before }); await connected(p); await p.openChat();
  const main = p.$('main'); main.scrollHeight = 2000; main.scrollTop = 1500; p.fire(main, 'scroll');
  k.v.height = 538; k.v.offsetTop = 336; p.fire(k.v, 'resize');
  assert.deepEqual(room(p), { above: '0px', below: '336px', open: true }); assert.equal(k.seen.scrolled, 1, 'the push is taken back');
  k.v.offsetTop = 200; p.fire(k.v, 'scroll'); assert.equal(room(p).above, '0px'); assert.equal(k.seen.scrolled, 2);
  k.v.height = 874; p.fire(k.v, 'resize'); assert.deepEqual(room(p), { above: '0px', below: '0px', open: false });
});

test('a push that cannot be taken back: the page follows what is seen', async () => {
  const k = withKeyboard(874); k.seen.stuck = true; const p = await openPage({ before: k.before }); await connected(p);
  k.v.height = 538; k.v.offsetTop = 300; p.fire(k.v, 'resize');
  assert.deepEqual(room(p), { above: '300px', below: '36px', open: true });
});

test('two fingers that make the page larger are no keyboard, and a page that the phone makes smaller itself is left alone', async () => {
  const k = withKeyboard(874); const p = await openPage({ before: k.before }); await connected(p);
  k.v.height = 437; k.v.scale = 2; k.v.offsetTop = 100; p.fire(k.v, 'resize'); assert.deepEqual(room(p), { above: '0px', below: '0px', open: false }); assert.equal(k.seen.scrolled, 0);
  k.v.scale = 1; k.v.offsetTop = 0; k.v.height = 578; p.doc.documentElement.clientHeight = 578; p.fire(k.v, 'resize'); assert.deepEqual(room(p), { above: '0px', below: '0px', open: false });
});

test('the keyboard opens at the end of a chat: its last words stay in sight; who reads further up stays there', async () => {
  const k = withKeyboard(874); const p = await openPage({ before: k.before }); await connected(p); await p.openChat(); const main = p.$('main');
  main.scrollHeight = 2000; main.clientHeight = 700; main.scrollTop = 1300; p.fire(main, 'scroll');
  main.clientHeight = 364; k.v.height = 538; p.fire(k.v, 'resize'); assert.equal(main.scrollTop, 2000, 'an iPhone');
  main.scrollTop = 1636; p.fire(main, 'scroll'); main.clientHeight = 300; p.fire(p.win, 'resize'); assert.equal(main.scrollTop, 2000, 'an Android phone');
  main.scrollTop = 200; p.fire(main, 'scroll'); main.clientHeight = 364; p.fire(k.v, 'resize'); p.fire(p.win, 'resize'); assert.equal(main.scrollTop, 200);
});

test('everything that lies on the screen\'s edge keeps clear of the keyboard', () => {
  const css = fs.readFileSync(new URL('../web/remote.css', import.meta.url), 'utf8'); const sync = fs.readFileSync(new URL('../src/sync-ui.mjs', import.meta.url), 'utf8');
  const rule = (text, name) => { const m = text.split('\n').find((l) => l.trim().startsWith(`${name} {`)); assert.ok(m, name); return m; };
  for (const name of ['.sheet', '.toast', 'body.keyboard']) assert.match(rule(css, name), /var\(--below/, name);
  assert.match(rule(sync, '.sync-view'), /var\(--below/);
});

// ---------- coming back ----------
test('coming back to the app connects at once, not after the rest of a back-off of up to 30 s', async () => {
  const p = await openPage(); await connected(p);
  p.net.up = false; p.sockets[0].end(1006);
  await until(() => p.sockets.length === 2 && p.sockets[1].readyState === 3, 'the second try has failed too');
  p.away(); p.net.up = true; await wait(50); const n = p.sockets.length;
  p.back(); await wait(300);
  assert.equal(p.sockets.length, n + 1, 'a new connection at once');
  await connected(p);
});

test('the phone gets a network again: connects at once', async () => {
  const p = await openPage(); await connected(p);
  p.net.up = false; p.sockets[0].end(1006);
  await until(() => p.sockets.length === 2 && p.sockets[1].readyState === 3, 'the second try has failed too');
  p.net.up = true; const n = p.sockets.length; p.fire(p.win, 'online'); await wait(300);
  assert.equal(p.sockets.length, n + 1);
});

test('a connection that only looks open after a while away is replaced within seconds', async () => {
  const p = await openPage(); await connected(p);
  p.away(); p.net.dead = true; p.back();
  await until(() => p.sockets.length === 2, 'a second connection', 7000);
  p.net.dead = false; await until(() => p.ops().filter((o) => o === 'hello').length >= 1, 'hello');
  await connected(p);
});

test('a living connection is kept on coming back: no new one, and the open chat is not drawn again', async () => {
  const p = await openPage(); await connected(p); await p.openChat(); await wait(50);
  const opens = p.ops().filter((o) => o === 'open').length;
  p.away(); p.back(); await wait(5500);
  assert.equal(p.sockets.length, 1); assert.equal(p.ops().filter((o) => o === 'open').length, opens);
});

test('leaving the app starts nothing', async () => {
  const p = await openPage(); await connected(p);
  p.net.up = false; p.sockets[0].end(1006); await wait(20); const n = p.sockets.length;
  p.away(); await wait(200);
  assert.equal(p.sockets.length, n);
});

test('with the computer away, a message says so at once and stays in the box', async () => {
  const p = await openPage(); await connected(p); await p.openChat();
  p.net.host = false; p.sockets[0].hear('{"t":"peer","host":false,"phones":1}'); p.$('input').value = 'Water the plants';
  await p.$('composer').onsubmit({ preventDefault() {} });
  assert.match(p.$('toast').textContent, /computer is offline/i);
  assert.equal(p.$('input').value, 'Water the plants');
});

// ---------- a turn that fails ----------
test('a turn that fails ends on the phone: no "working", no Stop, and the reason stays in the chat', async () => {
  let failed = false;
  const p = await openPage({ open: () => ({ id: 'c1', title: 'First', running: false, messages: [{ role: 'user', text: 'Go', ts: 1 }, ...(failed ? [{ role: 'assistant', text: '⚠️ **This reply failed:** the key is not right', ts: 2 }] : [{ role: 'assistant', text: 'Hi.', ts: 2 }])] }) });
  await connected(p); await p.openChat();
  await p.say({ ev: 'user', convId: 'c1', text: 'Go' }); await p.say({ ev: 'delta', convId: 'c1', text: 'Let me' });
  assert.equal(p.$('stopBtn').hidden, false);
  failed = true; await p.say({ ev: 'error', convId: 'c1', message: 'the key is not right' });
  await until(() => p.$('stopBtn').hidden, 'Stop is gone');
  assert.equal(p.doc.querySelector('.working'), null);
  await until(() => /This reply failed: the key is not right/.test(p.$('msgs').textContent), 'the reason in the chat');
});

// ---------- reading while an answer grows ----------
test('a reader who scrolled up is not pulled down by a growing answer; one at the end is', async () => {
  const p = await openPage(); await connected(p); await p.openChat();
  const m = p.$('main'); m.clientHeight = 500; m.scrollHeight = 3000;
  const scroll = (to) => { m.scrollTop = to; p.fire(m, 'scroll'); };
  scroll(400); await p.say({ ev: 'delta', convId: 'c1', text: 'One more line. ' });
  assert.equal(m.scrollTop, 400, 'left where the person reads');
  await p.say({ ev: 'done', convId: 'c1' }); await wait(60);
  assert.equal(m.scrollTop, 400, 'also when the turn ends and the chat is drawn again');
  scroll(2500); m.scrollHeight = 3200; await p.say({ ev: 'delta', convId: 'c1', text: 'And another. ' });
  assert.equal(m.scrollTop, 3200, 'follows at the end');
});

// ---------- long chats and pictures ----------
test('a long chat says what is missing, and a picture is named instead of left out', async () => {
  const p = await openPage({ open: () => ({ id: 'c1', title: 'First', running: false, older: 12, messages: [{ role: 'user', text: 'What is this?', ts: 1, files: ['garden.png'] }, { role: 'assistant', text: 'A garden.', ts: 2, cut: true }, { role: 'user', text: '', ts: 3, files: ['a.png', 'b.pdf'] }] }) });
  await connected(p); await p.openChat(); const t = p.$('msgs').textContent;
  assert.match(t, /12 older messages are on your computer/); assert.match(t, /garden\.png/); assert.match(t, /whole message is on your computer/i); assert.match(t, /a\.png.*b\.pdf/s);
});

test('a picture in an answer reads as a picture, not as an exclamation mark and a link', async () => {
  const { page } = await openPage();
  const http = page.md('Here: ![A garden](https://example.com/g.png) done'); assert.doesNotMatch(http, /!</); assert.match(http, /<a href="https:\/\/example\.com\/g\.png"[^>]*>Picture: A garden<\/a>/);
  const file = page.md('![Plan](/home/alice/plan.png)'); assert.doesNotMatch(file, /!\[|\/home\/alice/); assert.match(file, /Picture: Plan/);
  assert.match(page.md('![](https://example.com/g.png)'), />Picture<\/a>/);
  for (const same of ['Wow! [a link](https://example.com/)', '`![x](y)`', 'a ! b', '[a](https://example.com/)', '!\\[not\\](one)', 'Stop![1]']) assert.equal(page.md(same).includes('Picture'), false, same);
});

// ---------- the lock ----------
test('two calls to lock at once ask for Face ID once', async () => {
  let asked = 0; let ok; const p = await openPage({ native: { unlock: async () => { asked += 1; if (asked === 1) return; await new Promise((r) => { ok = r; }); } } });
  await connected(p); p.fire(p.win, 'akron-lock'); p.fire(p.win, 'akron-lock'); await wait(30);
  assert.equal(asked, 2, 'once at the start and once for the lock'); assert.ok(p.doc.body.classList.contains('locked'));
  ok(); await until(() => !p.doc.body.classList.contains('locked'), 'unlocked');
});

test('a message while there is no connection says so in words, and stays in the box', async () => {
  const p = await openPage(); await connected(p); await p.openChat();
  p.net.up = false; p.sockets[0].end(1006); p.$('input').value = 'Water the plants';
  await p.$('composer').onsubmit({ preventDefault() {} });
  assert.match(p.$('toast').textContent, /^You are not connected right now\. Nothing was sent\./);
  assert.equal(p.$('input').value, 'Water the plants');
});

test('no chat yet: the page says that one can be started here, where "New chat" stands', async () => {
  const p = await openPage({ chats: [] }); await connected(p); const said = await until(() => p.$('chatList').textContent.trim(), 'the words');
  assert.match(said, /^No chats yet\. Start one here/);
});

test('the message box is as high as its text and its border, so no scroll bar stands in it', async () => {
  const p = await openPage(); await connected(p); await p.openChat(); const i = p.$('input');
  i.scrollHeight = 45; i.clientHeight = 43; i.offsetHeight = 45; p.fire(i, 'input'); assert.equal(i.style.height, '47px');
  i.scrollHeight = 900; p.fire(i, 'input'); assert.equal(i.style.height, '140px', 'up to its limit');
});

// ---------- a choice, and a message right after it ----------
const MODELS = { models: [{ id: 'old', label: 'old' }, { id: 'new', label: 'new' }], mode: 'single', model: 'old', permissions: 'ask', effort: 'auto' };
async function chosen(answer) {
  const order = []; let free; const held = new Promise((r) => { free = r; });
  const chats = [{ id: 'c1', title: 'First', updatedAt: 2, running: false, messages: 1 }, { id: 'c2', title: 'Second', updatedAt: 1, running: false, messages: 1 }];
  const p = await openPage({ chats, computer: async (m) => {
    if (m.op === 'state') return { ...MODELS, convId: 'c1' };
    if (m.op === 'set') { order.push(`set ${m.value}`); await held; order.push('set done'); return answer; }
    if (m.op === 'send') { order.push(`send ${m.text}`); return { ok: true, convId: 'c1' }; }
    return undefined;
  } });
  await connected(p); await p.openChat(); p.$('setBtn').onclick();
  const b = await until(() => [...p.doc.querySelectorAll('#sheetBody .model-list button')].find((x) => /new/.test(x.textContent)), 'the model'); b.onclick();
  await until(() => order.length, 'the choice on its way');
  p.$('input').value = 'Go'; const sent = p.$('composer').onsubmit({ preventDefault() {} }); await wait(80);
  return { p, order, free, sent };
}
test('a message sent right after a choice waits for it: the model the person chose answers, not the old one', async () => {
  const { p, order, free, sent } = await chosen({ ok: true });
  assert.deepEqual(order, ['set new'], 'not before the computer has taken the choice over');
  free(); await sent; assert.deepEqual(order, ['set new', 'set done', 'send Go']); assert.equal(p.$('input').value, '');
});
test('a choice the computer refuses: it says why, and the message stays in the box instead of going to the old model', async () => {
  const { p, order, free, sent } = await chosen({ fail: 'The computer has no model “new” any more.' });
  free(); await sent; await wait(50); assert.deepEqual(order, ['set new', 'set done']);
  assert.match(p.$('toast').textContent, /has no model/); assert.equal(p.$('input').value, 'Go'); assert.equal(p.$('sendBtn').disabled, false);
  await p.$('composer').onsubmit({ preventDefault() {} }); assert.equal(order.pop(), 'send Go', 'the next press sends it');
});
test('another chat opened while the message waits: it still goes to the chat it was written in', async () => {
  const { p, free, sent } = await chosen({ ok: true }); p.$('back').onclick();
  const second = await until(() => [...p.doc.querySelectorAll('#chatList button')].find((x) => /Second/.test(x.textContent)), 'the second chat'); second.click();
  await until(() => p.heard.some((m) => m.op === 'open' && m.convId === 'c2'), 'the second chat opened'); await wait(50); free(); await sent;
  assert.deepEqual(p.heard.filter((m) => m.op === 'send').map((m) => m.convId), ['c1']); assert.doesNotMatch(p.$('msgs').textContent, /Go/, 'and is not drawn in the other one');
});

// ---------- typing on an iPhone ----------
test('no box a person types in has text under 16 px: an iPhone zooms the page into such a box and leaves it zoomed, with the title under the clock', () => {
  const css = fs.readFileSync(new URL('../web/remote.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const small = []; let boxes = 0;
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) for (const s of selectors.split(',').map((x) => x.trim())) {
    if (!/(?:^|[\s>])(?:(?:input|textarea|select)(?![\w-])[^\s>]*|\.model-search)$/.test(s) || /checkbox|radio/.test(s)) continue;
    boxes += 1; const px = [...body.matchAll(/font(?:-size)?:\s*[^;]*?(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1])).pop();
    if (px !== undefined && px < 16) small.push(`${s}: ${px}px`);
  }
  assert.ok(boxes >= 7, `boxes found: ${boxes}`); assert.deepEqual(small, []);
});

// ---------- forgetting, and a stop before the first word ----------
test('forgetting the computer does not wait for a push address that never comes: the iPhone stood still for 20 s, as if nothing had happened', async () => {
  const p = await openPage({ native: { pushToken: () => new Promise(() => {}) } }); await connected(p);
  p.$('forget').onclick(); p.$('forget').onclick();
  await until(() => p.reloaded === 1, 'the first screen', 3000); assert.equal(p.kept.get('akron-remote-pairing'), undefined, 'the pairing is gone');
});
test('a push address that is there is taken off the list before the computer is forgotten, also when it comes a moment later', async () => {
  for (const ms of [0, 300]) {
    const p = await openPage({ native: { pushToken: () => new Promise((r) => { setTimeout(() => r({ token: 'made-up-token', platform: 'ios' }), ms); }) } }); await connected(p);
    const ws = p.sockets.at(-1); p.$('forget').onclick(); p.$('forget').onclick(); await until(() => p.reloaded === 1, 'the first screen', 3000);
    assert.ok(ws.sent.some((m) => m.startsWith('{"t":"push-unregister"') && m.includes('made-up-token')), `after ${ms} ms`);
  }
});
test('an answer stopped when only a tool had run, so without a word, says that it was stopped', async () => {
  const p = await openPage({ open: () => ({ id: 'c1', title: 'First', running: false, messages: [{ role: 'user', text: 'Go', ts: 1 }, { role: 'assistant', text: '', tools: [{ name: 'Bash', arg: 'ls' }], model: 'made-up-1', stopped: true, ts: 2 }] }) });
  await connected(p); await p.openChat(); assert.match(p.$('msgs').textContent, /Go[\s\S]*stopped by you/);
  const q = await openPage({ open: () => ({ id: 'c1', title: 'First', running: false, messages: [{ role: 'user', text: 'Go', ts: 1 }, { role: 'assistant', text: '', stopped: true, ts: 2 }] }) });
  await connected(q); await q.openChat(); assert.match(q.$('msgs').textContent, /Go[\s\S]*stopped by you/, 'also without the name of a model');
});
