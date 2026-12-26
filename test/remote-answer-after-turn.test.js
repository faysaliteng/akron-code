'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 82 F49 (hand test 4 Dec, 15:46): a turn started on the computer (a helper whose Bash call waited
// on the Allow card, answered Skip) ended at 15:39:52.138; 25 ms later the Remote page asked for the
// chat and drew the copy it got, which did not have the answer yet (the computer adds it a moment after
// its "done"). The answer the page had shown live went away and the chat ended at the question until
// the page was opened again. The page is a browser module, so `answerKept` and `openChat` are run here
// on their own with a stand-in page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');

function part(startMark, endMark) {
  const start = SRC.indexOf(startMark);
  const end = SRC.indexOf(endMark, start);
  assert.ok(start > 0 && end > start, `${startMark} is found`);
  return SRC.slice(start, end).replace(/^export /gm, '');
}

/** openChat with a stand-in page: `copies` are what the computer answers, one per request. */
function loadOpenChat(copies) {
  const body = part('const ANSWER_WAITS', 'function setRunning');
  const page = { drawn: [], requests: 0, waits: [], stopHidden: true, title: '' };
  const el = (id) => {
    if (id === 'stopBtn') return { get hidden() { return page.stopHidden; } };
    if (id === 'title') return { set textContent(v) { page.title = v; } };
    return { set innerHTML(v) { if (v === '') page.box = []; }, appendChild(x) { page.box.push(x); } };
  };
  const state = { view: 'chat', convId: 'c1', live: null, perms: new Map(), asks: new Map() }; // item 95: the page's open questions too
  const stubs = {
    $: el, state,
    request: async () => copies[Math.min(page.requests++, copies.length - 1)],
    show: (v) => { state.view = v; }, showSetting: () => {}, toast: (m) => { throw new Error('toast: ' + m); },
    OWN_LIST: /^todowrite$/i, toolRow: (n) => ({ tool: n }), renderMsg: (m) => ({ role: m.role, text: m.text }),
    setRunning: (on) => { page.running = on; }, refreshSetLabel: () => {}, showPerm: () => {}, showAsk: () => {},
    scrollDown: () => { page.drawn.push(page.box.map((x) => x.text || x.tool)); },
    setTimeout: (fn, ms) => { page.waits.push(ms); page.next = fn; },
  };
  // eslint-disable-next-line no-new-func
  const make = new Function(...Object.keys(stubs), `${body}\nreturn { openChat, answerKept, ANSWER_WAITS };`);
  return { ...make(...Object.values(stubs)), page, state };
}

const asked = { title: 'tip-calc', running: false, messages: [{ role: 'assistant', text: 'Earlier answer' }, { role: 'user', text: 'Slow line count …' }] };
const answered = { ...asked, messages: [...asked.messages, { role: 'assistant', text: 'The sub-agent printed nothing …', tools: [{ name: 'Agent' }] }] };
const tick = () => new Promise((r) => setImmediate(r));

test('F49: answerKept: a copy whose newest message is the question has not kept the answer', () => {
  const { answerKept } = loadOpenChat([]);
  assert.equal(answerKept(asked), false);
  assert.equal(answerKept(answered), true);
  assert.equal(answerKept({ ...asked, running: true }), true, 'a turn running again is drawn as it is');
  assert.equal(answerKept({ messages: [] }), true);
  assert.equal(answerKept(null), true);
});

test('F49: after a turn the page keeps what it showed until the copy has the answer', async () => {
  const { openChat, page } = loadOpenChat([asked, asked, answered]);
  await openChat('c1', { afterTurn: 1 });
  assert.deepEqual(page.drawn, [], 'the copy without the answer is not drawn');
  assert.deepEqual(page.waits, [300]);
  page.next(); await tick();
  assert.deepEqual(page.drawn, []);
  assert.deepEqual(page.waits, [300, 700]);
  page.next(); await tick();
  assert.deepEqual(page.drawn, [['Earlier answer', 'Slow line count …', 'Agent', 'The sub-agent printed nothing …']]);
  assert.equal(page.requests, 3);
  assert.equal(page.running, false);
});

test('F49: it asks at most four more times, then draws what the computer has', async () => {
  const { openChat, page } = loadOpenChat([asked]);
  await openChat('c1', { afterTurn: 1 });
  for (let i = 0; i < 4; i++) { page.next(); await tick(); }
  assert.deepEqual(page.waits, [300, 700, 1500, 3000]);
  assert.equal(page.requests, 5);
  assert.deepEqual(page.drawn, [['Earlier answer', 'Slow line count …']]);
});

test('F49: it stops asking when the person leaves the chat or a new turn starts there', async () => {
  const a = loadOpenChat([asked, answered]);
  await a.openChat('c1', { afterTurn: 1 });
  a.state.view = 'chats';
  a.page.next(); await tick();
  assert.equal(a.page.requests, 1, 'no request once the person went back to the list');
  assert.deepEqual(a.page.drawn, []);

  const b = loadOpenChat([asked, answered]);
  await b.openChat('c1', { afterTurn: 1 });
  b.state.live = { text: 'new words' }; b.page.stopHidden = false; // a new turn is streaming here
  b.page.next(); await tick();
  assert.equal(b.page.requests, 1);
  assert.deepEqual(b.page.drawn, [], 'the new turn\'s live words are not drawn over');
});

test('F49: opening a chat by hand draws the copy at once, as before', async () => {
  const { openChat, page } = loadOpenChat([asked]);
  await openChat('c1');
  assert.deepEqual(page.drawn, [['Earlier answer', 'Slow line count …']]);
  assert.deepEqual(page.waits, []);
});

test('F49: the end of a turn opens the chat in its after-the-turn way', () => {
  assert.match(SRC, /else if \(e\.ev === 'done'\) \{ setRunning\(false\); state\.live = null; openChat\(state\.convId, \{ afterTurn: 1 \}\); \}/);
});
