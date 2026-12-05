import './helpers/seal-home.js'; // sealed temp home (never the owner's real files)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainMath, previewText } from '../src/utils/sessionBoard.js';
import { eventsFrom } from '../src/components/inbox/inboxModel.js';

test('inline TeX becomes plain text in previews', () => {
  assert.equal(plainMath('$12 \\times 13 = 156$'), '12 × 13 = 156');
  assert.equal(previewText('$$19 \\times 21 = 399$$'), '19 × 21 = 399');
  assert.equal(plainMath('\\(a \\le b\\)'), 'a ≤ b');
  assert.equal(plainMath('$\\frac{1}{2}$'), '1/2');
});

test('prices and plain dollars stay as written', () => {
  assert.equal(plainMath('It costs $5 and $6 in total'), 'It costs $5 and $6 in total');
  assert.equal(plainMath('$5 + $6 = $11'), '$5 + $6 = $11');
  assert.equal(plainMath('pay $20 now'), 'pay $20 now');
});

test('the activity inbox detail uses the same cleanup', () => {
  const convs = [{ id: 'c1', title: 'T', messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: '$17 \\times 23 = 391$' }] }];
  const ev = eventsFrom({ running: new Set(['c1']) }, { running: new Set() }, convs, 1);
  assert.equal(ev[0].detail, '17 × 23 = 391');
});

test('inbox entries saved before the cleanup read as plain text when loaded', async () => {
  const { loadInbox, INBOX_KEY } = await import('../src/components/inbox/inboxModel.js');
  const store = { v: JSON.stringify([{ id: 'done:c1:1', convId: 'c1', kind: 'done', title: 'T', detail: '$12 \\times 13 = 156$', at: 1 }]), getItem() { return this.v; } };
  assert.equal(loadInbox(store)[0].detail, '12 × 13 = 156');
  assert.equal(typeof INBOX_KEY, 'string');
});
