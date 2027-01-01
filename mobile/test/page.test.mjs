// The phone page as a whole, run in Node (helpers/page-rig.mjs): coming back to the app, a lost connection, a turn that
// fails, reading while an answer grows, long chats and pictures.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { closePage, openPage, until, wait } from './helpers/page-rig.mjs';

after(closePage);
const connected = (p) => until(() => p.$('dot').classList.contains('on'), 'connected');

test('the page starts, connects, lists the chats and opens one', async () => {
  const p = await openPage(); await connected(p); await p.openChat();
  assert.match(p.$('msgs').textContent, /Hello.*Hi\./s);
  assert.equal(p.$('title').textContent, 'First');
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
