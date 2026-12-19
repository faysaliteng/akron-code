'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 50 (c): the corner cards for chats you are not looking at. A card under the
// pointer stays while you read it, and a finished agent's card shows the first line
// of its reply.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const esm = () => import(path.join(__dirname, '..', 'src', 'utils', 'agentCards.js'));
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('a finished card shows the first line of the reply, as plain text', async () => {
  const ac = await esm();
  assert.strictEqual(ac.replyPreview({ role: 'assistant', content: '## Done\n\nThe **checkout** page now works.' }), 'Done');
  assert.strictEqual(ac.replyPreview({ role: 'assistant', content: '```js\nconst a = 1;\n```\n- Added [the tests](test/a.test.js) for `cart`' }), 'Added the tests for cart');
  assert.strictEqual(ac.replyPreview({ role: 'assistant', content: 'x'.repeat(300) }).length, 120);
  assert.strictEqual(ac.replyPreview({ role: 'user', content: 'hi' }), '');
  assert.strictEqual(ac.replyPreview(null), '');
  const convs = [{ id: 'a', title: 'Fix checkout', messages: [{ role: 'assistant', content: 'Fixed the total.\nMore text' }] }];
  const [card] = ac.newCards({ running: new Set(['a']) }, { running: new Set() }, convs, null, 10);
  assert.strictEqual(card.kind, 'done');
  assert.strictEqual(card.detail, 'Fixed the total.');
});

test('a card under the pointer does not expire; it gets its full time back when the pointer leaves', async () => {
  const ac = await esm();
  const cards = [
    { id: 'k1', convId: 'a', kind: 'done', at: 0 },
    { id: 'k2', convId: 'b', kind: 'failed', at: 0 },
  ];
  let list = ac.holdCard(cards, 'k1', 100);
  assert.strictEqual(list[0].held, true);
  assert.strictEqual(ac.holdCard(list, 'k1', 200), list, 'holding again changes nothing');
  list = ac.mergeCards(list, [], ac.CARD_TTL_MS + 50);
  assert.deepStrictEqual(list.map((k) => k.id), ['k1'], 'the held card stays; the other expired');
  const left = ac.holdCard(list, '', 50000);
  assert.strictEqual(left[0].held, false);
  assert.strictEqual(left[0].at, 50000, 'a fresh 12 seconds from when the pointer left');
  assert.strictEqual(ac.mergeCards(left, [], 50000 + ac.CARD_TTL_MS - 1).length, 1);
  assert.strictEqual(ac.mergeCards(left, [], 50000 + ac.CARD_TTL_MS + 1).length, 0);
  assert.strictEqual(ac.holdCard(cards, '', 5), cards, 'nothing held: the same list');
});

test('wired: the stack reports the pointer and App holds the card', () => {
  const stack = read('src', 'components', 'AgentCardStack.jsx');
  assert.match(stack, /onMouseEnter=\{\(\) => onHold && onHold\(k\.id\)\} onMouseLeave=\{\(\) => onHold && onHold\(''\)\}/);
  const app = read('src', 'App.jsx');
  assert.match(app, /onHold=\{\(id\) => setAgentCards\(\(cs\) => holdAgentCard\(cs, id\)\)\}/);
  assert.match(app, /holdCard as holdAgentCard \} from '\.\/utils\/agentCards\.js';/);
});
