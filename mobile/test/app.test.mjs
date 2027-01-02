// The app as a whole, run in Node (helpers/phone-rig.mjs): the one page that asks for everything at the first start, a no to
// each, speaking a message, Android's Back and code reader, the privacy entry, the app lock's switch and the demo.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { closePage, until, wait } from './helpers/page-rig.mjs';
import { makePhone, openApp } from './helpers/phone-rig.mjs';

after(closePage);
const connected = (p) => until(() => p.$('dot').classList.contains('on'), 'connected');
const button = (p, text, at = p.doc) => until(() => at.querySelectorAll('button').find((b) => b.textContent.trim() === text), `the button "${text}"`);
const ENTRY = process.env.AKRON_NATIVE ? { entry: process.env.AKRON_NATIVE } : {}; // another native.js, to see these tests fail on it

// ---------- the notice ----------
for (const platform of ['android', 'ios']) test(`${platform}: the app is away, and the notice comes at once: an answer is ready, one failed, a question, a command`, async () => {
  const phone = makePhone({ platform }); const p = await openApp(phone, { ...ENTRY }); phone.has.notifications = 'granted'; await connected(p); await wait(50); phone.did.length = 0;
  p.away(); const notes = () => phone.did.filter((d) => /^(note|open)/.test(d));
  await p.say({ ev: 'done', convId: 'c1' }); await wait(50); assert.deepEqual(notes(), ['note Akron finished']);
  await p.say({ ev: 'done', convId: 'c1', failed: true }); await p.say({ ev: 'question', convId: 'c1', qId: 'q', questions: [] }); await p.say({ ev: 'permission', convId: 'c1', permId: 'p', tool: 'Bash', summary: 'ls' }); await wait(50);
  assert.deepEqual(notes(), ['note Akron finished', 'note Akron stopped', 'note Akron needs your answer', 'note Akron needs your answer']);
  p.back(); await wait(20); phone.did.length = 0; await p.say({ ev: 'done', convId: 'c1' }); await wait(50); assert.deepEqual(notes(), [], 'in front of the person no notice');
});

// ---------- the first start ----------
test('first start, iPhone: one page, one button, then camera, microphone, notifications and the lock in one go; the app opens by itself', async () => {
  const phone = makePhone({ platform: 'ios' }); const p = await openApp(phone, { asked: false, paired: false, ...ENTRY });
  const page = await until(() => p.$('firstStart'), 'the page'); await wait(50);
  assert.deepEqual(phone.did, [], 'nothing is asked before the page was read');
  assert.deepEqual(page.querySelectorAll('li').map((l) => l.dataset.id), ['camera', 'microphone', 'notifications', 'lock']);
  const buttons = page.querySelectorAll('button').map((b) => b.textContent); assert.deepEqual(buttons, ['Continue'], 'no "Allow", and no way around it (App Review 5.1.1(iv))');
  (await button(p, 'Continue')).click(); await until(() => !p.$('firstStart'), 'the app opens');
  assert.deepEqual(phone.did, ['ask camera', 'ask microphone', 'ask notifications', 'unlock'], 'each once, in this order; the lock is not asked a second time behind the page');
  await until(() => !p.$('unpaired').hidden, 'the first screen'); assert.ok(!p.doc.body.classList.contains('locked'));
});

test('first start, Android: no camera (Google’s code reader needs none); what was asked is not asked again on pairing', async () => {
  const phone = makePhone({ says: { notifications: 'denied' } }); const p = await openApp(phone, { asked: false, ...ENTRY });
  (await button(p, 'Continue')).click(); (await button(p, 'Open the app')).click(); await connected(p); await wait(50);
  assert.deepEqual(phone.did, ['ask microphone', 'ask notifications', 'unlock']);
});

test('a no to everything: the page says what to use instead, and the app opens without a lock', async () => {
  const phone = makePhone({ platform: 'ios', says: { camera: 'denied', microphone: 'denied', notifications: 'denied', lock: 'denied' } });
  const p = await openApp(phone, { asked: false, paired: false, ...ENTRY }); (await button(p, 'Continue')).click(); const open = await button(p, 'Open the app'); const t = p.$('firstStart').textContent;
  for (const w of ['Paste the one-time link', 'Type your messages', 'Open the app to see', 'opens without asking']) assert.ok(t.includes(w), w);
  open.click(); await until(() => !p.$('unpaired').hidden, 'the first screen'); assert.equal(phone.kept.get('akron-remote-lock'), '0'); assert.equal(phone.did.filter((d) => d === 'unlock').length, 1);
  assert.ok(p.$('pasteForm') && !p.$('pasteForm').hidden);
});

test('a phone without a screen lock and without speech recognition is asked for notifications only', async () => {
  const phone = makePhone({ screenLock: false, speech: false }); const p = await openApp(phone, { asked: false, paired: false, ...ENTRY });
  const page = await until(() => p.$('firstStart'), 'the page'); assert.deepEqual(page.querySelectorAll('li').map((l) => l.dataset.id), ['notifications']);
});

test('the second start asks nothing but the lock', async () => {
  const phone = makePhone({ platform: 'ios' }); const p = await openApp(phone, ENTRY); await connected(p); await wait(50);
  assert.equal(p.$('firstStart'), null); assert.deepEqual(phone.did.filter((d) => d !== 'push'), ['unlock']);
});

// ---------- Android ----------
test('Android: scanning the code works without the camera permission', async () => {
  const phone = makePhone({ says: { camera: 'denied' }, code: 'not a pairing code' }); const p = await openApp(phone, { paired: false, ...ENTRY }); await until(() => !p.$('unpaired').hidden, 'the first screen');
  await p.$('scanBtn').onclick(); assert.ok(phone.did.includes('scan')); assert.ok(!phone.did.includes('ask camera'));
  assert.match(p.$('toast').textContent, /not an Akron pairing code/);
});

test('Android without Google’s code reader: the app says to paste the link', async () => {
  for (const [reader, words] of [['none', /Paste the one-time link/], ['later', /ready.*paste the one-time link/i]]) {
    const phone = makePhone({ reader }); const p = await openApp(phone, { paired: false, ...ENTRY }); await until(() => !p.$('unpaired').hidden, 'the first screen');
    await p.$('scanBtn').onclick(); assert.match(p.$('toast').textContent, words); assert.ok(!phone.did.includes('scan'));
  }
});

test('Android: Back closes what is open, then goes to the chats, then leaves the app', async () => {
  const phone = makePhone(); const p = await openApp(phone, ENTRY); await connected(p); await p.openChat(); const back = async () => { phone.tell('app:backButton', {}); await wait(60); };
  p.$('menuBtn').click(); assert.equal(p.$('menu').hidden, false); await back(); assert.equal(p.$('menu').hidden, true, 'the menu');
  p.$('setBtn').click(); await wait(50); assert.equal(p.$('sheet').hidden, false); await back(); assert.equal(p.$('sheet').hidden, true, 'the sheet');
  p.$('privacyMenu').click(); await wait(20); assert.ok(p.doc.querySelector('body > .sheet-back .sheet')); await back(); assert.equal(p.doc.querySelector('body > .sheet-back .sheet'), null, 'a screen of the app');
  assert.equal(p.$('chat').hidden, false); await back(); assert.equal(p.$('chats').hidden, false, 'the chats'); assert.ok(!phone.did.includes('left'));
  await back(); assert.ok(phone.did.includes('left'));
});

test('"Privacy and support" is in the menu on both systems; only the iPhone asks before the first message', async () => {
  for (const platform of ['android', 'ios']) {
    const phone = makePhone({ platform }); const p = await openApp(phone, ENTRY); await connected(p);
    assert.ok(p.$('privacyMenu'), platform); p.$('privacyMenu').click(); await wait(20); const sheet = p.doc.querySelector('body > .sheet-back .sheet');
    assert.deepEqual(sheet.querySelectorAll('a').map((a) => a.href), ['https://akroncode.dev/app-privacy.html', 'https://akroncode.dev/app-contact.html']);
    assert.equal(/asks before your first message/.test(sheet.textContent), platform === 'ios'); assert.match(sheet.textContent, /speech recognition/);
    assert.equal(Boolean(p.native.allowSend), platform === 'ios');
  }
});

// ---------- the lock's switch ----------
test('the app lock can be turned off and on in the menu, each time after proving who you are', async () => {
  const phone = makePhone({ platform: 'ios' }); const p = await openApp(phone, ENTRY); await connected(p); phone.did.length = 0;
  p.$('permMenu').click(); const sw = await until(() => p.$('lockSwitch'), 'the switch'); assert.equal(sw.checked, true);
  phone.says.lock = 'denied'; sw.checked = false; await sw.onchange(); assert.equal(sw.checked, true, 'a stranger cannot take it away'); assert.notEqual(phone.kept.get('akron-remote-lock'), '0');
  phone.says.lock = 'granted'; sw.checked = false; await sw.onchange(); assert.equal(phone.kept.get('akron-remote-lock'), '0');
  sw.checked = true; await sw.onchange(); assert.equal(phone.kept.get('akron-remote-lock'), '1'); assert.equal(phone.did.filter((d) => d === 'unlock').length, 3);
  const bare = makePhone({ screenLock: false }); const q = await openApp(bare, ENTRY); await connected(q); q.$('permMenu').click(); const s2 = await until(() => q.$('lockSwitch'), 'the switch'); s2.checked = true; await s2.onchange();
  assert.match(q.$('permSheet').textContent, /no screen lock/);
});

test('the menu tells what is allowed; a no leads to the phone’s settings', async () => {
  const phone = makePhone({ says: { microphone: 'denied' } }); const p = await openApp(phone, ENTRY); await connected(p); phone.has.microphone = 'denied'; phone.has.notifications = 'granted';
  p.$('permMenu').click(); await until(() => p.$('lockSwitch'), 'the sheet'); const t = p.$('permSheet').textContent; assert.match(t, /Not allowed\. Type your messages/); assert.match(t, /Notifications.*Allowed/s);
  (await button(p, 'Open the phone’s settings')).click(); await wait(10); assert.ok(phone.did.includes('settings'));
});

// ---------- speaking ----------
test('speaking: the words grow in the box behind what was there, nothing is sent by itself, and Send takes the microphone’s place', async () => {
  const phone = makePhone(); const p = await openApp(phone, ENTRY); await connected(p); await p.openChat(); phone.has.microphone = 'granted';
  const mic = p.$('composer').querySelector('.mic'); await until(() => !mic.hidden, 'the microphone'); assert.ok(p.$('composer').classList.contains('empty'));
  p.$('input').value = 'Please'; p.fire(p.$('input'), 'input'); assert.ok(!p.$('composer').classList.contains('empty'));
  await mic.onclick(); assert.equal(mic.getAttribute('aria-label'), 'Stop listening');
  phone.tell('speech:partial', { turn: 1, text: 'water the', done: false }); assert.equal(p.$('input').value, 'Please water the');
  phone.tell('speech:partial', { turn: 1, text: 'water the tomatoes', done: false }); phone.tell('speech:end', { turn: 1, text: 'water the tomatoes' });
  assert.equal(p.$('input').value, 'Please water the tomatoes'); assert.equal(mic.classList.contains('on'), false);
  assert.ok(!p.ops().includes('send'), 'only the person sends'); await p.$('composer').onsubmit({ preventDefault() {} }); assert.equal(p.heard.find((m) => m.op === 'send').text, 'Please water the tomatoes'); assert.ok(p.$('composer').classList.contains('empty'));
});

test('speaking: typing in between, sending and leaving the app end it, and late words stay out', async () => {
  const phone = makePhone(); const p = await openApp(phone, ENTRY); await connected(p); await p.openChat(); phone.has.microphone = 'granted'; const mic = p.$('composer').querySelector('.mic'); const box = p.$('input');
  await mic.onclick(); phone.tell('speech:partial', { turn: 1, text: 'six plums' }); box.value = 'six plums, no: pears'; p.fire(box, 'input'); await wait(10);
  phone.tell('speech:partial', { turn: 1, text: 'six plums and' }); phone.tell('speech:end', { turn: 1, text: 'six plums and' }); assert.equal(box.value, 'six plums, no: pears');
  await mic.onclick(); phone.tell('speech:partial', { turn: 2, text: 'please' }); p.fire(p.$('composer'), 'submit'); await wait(10); phone.tell('speech:end', { turn: 2, text: 'please now' }); assert.equal(box.value, 'six plums, no: pears please');
  await mic.onclick(); phone.did.length = 0; phone.tell('app:appStateChange', { isActive: false }); await wait(10); assert.ok(phone.did.includes('stop listening'));
});

test('speaking: a no, no recogniser, nothing heard and an error each say what to do', async () => {
  const no = makePhone({ says: { microphone: 'denied' } }); let p = await openApp(no, ENTRY); await connected(p); await p.openChat(); await p.$('composer').querySelector('.mic').onclick(); assert.match(p.$('toast').textContent, /may not use the microphone.*or type/);
  const none = makePhone({ speech: false }); p = await openApp(none, ENTRY); await connected(p); await wait(20); assert.equal(p.$('composer').querySelector('.mic').hidden, true); assert.ok(!p.$('composer').classList.contains('empty'), 'Send stays');
  const yes = makePhone(); p = await openApp(yes, ENTRY); await connected(p); await p.openChat(); const mic = p.$('composer').querySelector('.mic'); await mic.onclick(); assert.ok(yes.did.includes('ask microphone')); yes.tell('speech:end', { turn: 1 }); assert.match(p.$('toast').textContent, /Nothing was heard/);
  await mic.onclick(); yes.tell('speech:end', { turn: 2, error: 'The phone’s speech recognition needs the internet.' }); assert.match(p.$('toast').textContent, /needs the internet/); assert.equal(mic.classList.contains('on'), false);
});

test('the words of a recogniser that starts anew after a pause are put together', async () => {
  const { joinHeard, putAfter } = await import('../src/speech-ui.mjs');
  let s = { kept: [], now: { text: '', done: false } }; const hear = (t, done = false) => { s = joinHeard(s.kept, s.now, t, done); return s.text; };
  assert.equal(hear('plant'), 'plant'); assert.equal(hear('plant six tomatoes'), 'plant six tomatoes'); assert.equal(hear('Plant six tomatoes.', true), 'Plant six tomatoes.');
  assert.equal(hear('and'), 'Plant six tomatoes. and'); assert.equal(hear('and two plums'), 'Plant six tomatoes. and two plums'); assert.equal(hear(''), 'Plant six tomatoes. and two plums');
  s = { kept: [], now: { text: '', done: false } }; hear('plant six tomatoes', true); assert.equal(hear('plant six tomatoes and two plums'), 'plant six tomatoes and two plums', 'one that goes on with the old text is not doubled');
  s = { kept: [], now: { text: '', done: false } }; hear('plant sick tomato'); assert.equal(hear('plant six'), 'plant six', 'a correction is not a new piece');
  assert.equal(putAfter('', 'a'), 'a'); assert.equal(putAfter('a', ''), 'a'); assert.equal(putAfter('a', 'b'), 'a b'); assert.equal(putAfter('a\n', 'b'), 'a\nb');
});

// ---------- the demo ----------
test('the demo: no connection, a bar that says so, an answer that grows, an approval, Stop, and nothing is kept', async () => {
  const phone = makePhone({ screenLock: false }); const p = await openApp(phone, { paired: false, ...ENTRY }); await until(() => p.$('demoBtn'), 'the button'); await until(() => !p.$('unpaired').hidden, 'the first screen');
  p.$('demoBtn').click(); await connected(p); assert.equal(p.sockets.length, 0, 'no connection is made'); assert.match(p.$('demoBar').textContent, /Demo: no computer is connected, nothing here is real/); await until(() => /the demo/.test(p.$('sub').textContent), 'the name of the computer');
  await until(() => p.$('chatList').querySelectorAll('button').length === 2, 'two chats'); p.$('chatList').querySelector('button').click(); await until(() => p.$('msgs').querySelector('table'), 'a chat with a table');
  p.$('input').value = 'Count the pots'; await p.$('composer').onsubmit({ preventDefault() {} });
  const allow = await until(() => p.$('msgs').querySelector('.perm .allow'), 'the approval', 9000); assert.match(p.$('msgs').textContent, /This is the demo: no computer is connected and no AI answers/); await allow.onclick();
  await until(() => /You allowed it/.test(p.$('msgs').textContent), 'goes on after the yes'); await p.$('stopBtn').onclick(); await until(() => p.$('stopBtn').hidden, 'stopped'); await until(() => /stopped by you/.test(p.$('msgs').textContent), 'it says so');
  assert.equal(phone.kept.get('akron-remote-pairing'), undefined); p.$('demoBar').querySelector('button').click(); assert.equal(p.reloaded, 1);
});

test('the demo on the iPhone: no question about an AI service that is not there, and no yes is kept', async () => {
  const phone = makePhone({ platform: 'ios', screenLock: false }); const p = await openApp(phone, { paired: false, ...ENTRY }); await until(() => !p.$('unpaired').hidden, 'the first screen'); p.$('demoBtn').click(); await connected(p);
  await p.openChat(); p.$('input').value = 'Count the pots'; const sent = p.$('composer').onsubmit({ preventDefault() {} }); await wait(100);
  assert.ok(!p.doc.querySelector('body > .sheet-back .sheet')); await sent; await until(() => /This is the demo/.test(p.$('msgs').textContent), 'the answer'); assert.deepEqual([...phone.kept.keys()], []);
});

test('the demo: a no to the command, its settings, a new chat; the button is not there once a computer is paired', async () => {
  const phone = makePhone({ screenLock: false }); const p = await openApp(phone, { paired: false, ...ENTRY }); await until(() => !p.$('unpaired').hidden, 'the first screen'); p.$('demoBtn').click(); await connected(p);
  p.$('settingsBtn').click(); await until(() => p.$('settingsBody').querySelectorAll('.set-sections button').length === 2, 'two sections');
  p.$('back').click(); p.$('newChatBtn').click(); const ta = await until(() => p.$('sheetBody').querySelector('textarea'), 'the box'); assert.ok(p.$('sheetBody').querySelector('.mic'), 'a microphone there, too'); ta.value = 'Plant plums'; p.$('sheetBody').querySelector('.primary').click();
  const deny = await until(() => p.$('msgs').querySelector('.perm .deny'), 'the approval', 9000); await deny.onclick(); await until(() => /You said no/.test(p.$('msgs').textContent), 'goes on after the no');
  const q = await openApp(makePhone({ screenLock: false }), ENTRY); await connected(q); assert.equal(q.$('unpaired').hidden, true);
});
