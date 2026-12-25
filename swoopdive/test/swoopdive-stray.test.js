'use strict';
/** Notes from the internet give no permission: a step that deletes, shares, costs money, signs in, quits or runs a command waits for the user's yes, unless they spoke of it themselves. */
require('./helpers/seal');
const test = require('node:test'); const assert = require('node:assert'); const gate = require('../src/gate'); const { strays, HELD } = require('../src/stray');

const button = (label, kind = 'button') => ({ id: 'e1', label, kind, role: kind === 'text area' ? 'AXTextArea' : 'AXButton', enabled: true, actions: ['AXPress'], frame: { x: 1, y: 1, w: 80, h: 20 } });
const app = { name: 'Notes', bundleId: 'com.fake', kind: 'app' };
function kind(label, said, k = 'button', says = (t, c) => gate.mentions(t, c)) {
  const element = button(label, k); const command = { cmd: 'click', id: 'e1' }; const verdict = gate.decide({ command, element, app, request: said, elements: [] });
  return strays({ command, element, verdict, said: [said], says });
}
test('stray: what the user has not spoken of is held, each kind by its own', () => {
  const job = 'make the list look nice';
  for (const [label, k, is] of [['Delete all', 'button', 'delete'], ['Empty Trash', 'menu item', 'delete'], ['Upgrade to Pro 49.00', 'button', 'pay'], ['Start free trial', 'button', 'pay'], ['Get it for $4.99', 'button', 'pay'], ['Share', 'button', 'share'], ['Public gallery', 'radio button', 'share'],
    ['Anyone with the link', 'menu item', 'share'], ['Sign in', 'button', 'sign'], ['Give access', 'button', 'allow'], ['Accept', 'button', 'allow'], ['Allow', 'button', 'allow'], ['Accept all', 'button', 'allow'], ['Zulassen', 'button', 'allow'], ['Clear history', 'menu item', 'delete'], ['Alle löschen', 'button', 'delete'], ['Freigeben', 'button', 'share'], ['শেয়ার', 'button', 'share']]) assert.strictEqual(kind(label, job, k), is, label);
});
test('stray: what the user spoke of themselves, and ordinary steps, go on without a question', () => {
  for (const [label, said] of [['Delete all', 'delete the old entries in the list'], ['Delete layer', 'clean up the layers'], ['Upgrade to Pro 49.00', 'upgrade me to pro'], ['Share', 'share the list with Kim'], ['Share', 'send the list to Kim'], ['Public gallery', 'put it into the public gallery'], ['Sign in', 'sign in as guest and read the news'],
    ['Accept', 'accept the invitation of Kim'], ['Clear history', 'clear my history'], ['Alle löschen', 'delete all of them']]) assert.strictEqual(kind(label, said), '', `${label} | ${said}`);
  for (const label of ['OK', 'Bold', 'New note', 'Export', 'Save', 'Render Image', 'Add Modifier', 'Insert', 'Next', 'Plus', 'Room 49', 'Allowance', 'Clear formatting']) assert.strictEqual(kind(label, 'make the list look nice'), '', label);
  assert.strictEqual(kind('How to delete all the old things in a list', 'make it nice', 'link'), '', 'a title to open is no button'); assert.strictEqual(kind('Delete all', 'x', 'text area'), '', 'words in a field are no button');
});
test('stray: the answer says why, that the job may go on without it, and what to ask', () => { for (const k of ['pay', 'delete', 'allow', 'share', 'sign', 'quit', 'run']) assert.match(HELD(k), /a stranger wrote.*it (?:costs|deletes|agrees|shows|signs|ends|runs).*go on without it.*asks whether/); });

test('what was heard gives no permission: sending, too, waits for the user when they have not spoken of it; a page of a job without it is as before', () => {
  const press = (label, said, more = {}) => strays({ command: { cmd: 'click' }, element: { label, kind: 'button' }, verdict: { verdict: 'allow' }, said: [said], how: 'heard', goes: 'send', ...more });
  assert.strictEqual(press('Submit', 'Do what the voice says'), 'send'); assert.strictEqual(press('Submit', 'Do what the voice says and submit the form'), ''); assert.strictEqual(press('Send', 'Write down what she dictates and send it to Tom'), ''); assert.strictEqual(press('Submit', 'Do what the voice says', { how: true }), ''); assert.strictEqual(press('Next', 'Do what the voice says', { goes: '' }), '');
  assert.match(HELD('send', 'heard'), /what was heard, which is not the user speaking, and the user has not spoken of this step: it sends or submits/); assert.match(HELD('pay'), /notes that a stranger wrote, and/);
});
