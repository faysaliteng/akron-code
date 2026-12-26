'use strict';
require('./helpers/seal');
/** Every kind of step, with a place and without one, on pages that tell all, little or nothing of themselves: none may end in a fault of the program, and the job goes on after it. */
const test = require('node:test'); const assert = require('node:assert'); const { shop, field, press, words } = require('./helpers/shop');
const P = { x: 160, y: 430 }; const AWAY = { x: 900, y: 700 };
const STEPS = [
  ['click', P], ['click', AWAY], ['click', { name: 'Open' }], ['click', { name: 'Not there' }], ['click', { ...P, button: 'right' }], ['click', { ...P, clicks: 2 }], ['click', { ...P, hover: true }], ['click', { ...P, press: 300 }], ['click', { name: 'Open', dx: 40, dy: 0 }], ['click', { ...AWAY, target: 'the Delete button' }], ['click', { x: 160, y: 510, target: 'Delete' }], ['click', {}],
  ['drag', { ...P, x2: 300, y2: 500 }], ['drag', { name: 'Open', onto: 'Delete' }], ['drag', { name: 'Open' }], ['drag', { ...AWAY, path: [[700, 600], [720, 640]], x2: 730, y2: 650 }], ['drag', { ...P, value: 5 }], ['drag', {}],
  ['type', { text: 'Mia' }], ['type', { text: 'Mia\n' }], ['type', { text: '' }], ['key', { combo: 'return' }], ['key', { combo: 'space' }], ['key', { combo: 'tab' }], ['key', { combo: 'cmd+delete' }], ['key', { combo: 'escape' }], ['key', { combo: 'a', ms: 200 }], ['key', {}],
  ['scroll', { ...P, dy: 3 }], ['scroll', { ...AWAY, dy: -3 }], ['scroll', { dy: 3 }], ['scroll', { mid: true, dy: 3 }], ['move', P], ['move', {}], ['turn', { dx: 20, dy: 5 }],
  ['react', { ...P }], ['react', { ...P, when: 'change' }], ['react', { ...P, when: 'change', x2: 300, y2: 500 }], ['react', { ...P, when: 'change', combo: 'space' }], ['react', { color: 'red' }], ['react', { color: 'red', when: 'change' }], ['react', { combo: 'space', color: 'blue' }], ['react', { combo: 'space' }], ['react', {}], ['react', { arm: 'a', combo: 'space', when: 'armed' }], ['react', { arm: 'b', ...P, when: 'armed' }], ['react', { color: 'red', does: 'follow' }], ['react', { ...P, does: 'follow', arm: 'c' }],
  ['open', { app: 'Safari' }], ['wait', { ms: 50 }], ['look', {}], ['look', P], ['do', { steps: [{ action: 'key', combo: 'tab' }, { action: 'react', color: 'red' }, { action: 'click', name: 'Open' }] }], ['do', { steps: [{ action: 'click', ...P, target: 'Open' }, { action: 'scroll', dy: 3 }, { action: 'type', text: 'Mia' }] }], ['do', {}],
];
const page = [words('Garden list', 100), press('Open', 420), press('Delete', 500), field('Your name', 300)]; const none = async () => null; const hands = () => ({ start: async () => ({ ok: true }), status: async () => ({ ok: true, on: false, done: 1, spots: [[100, 100]] }), stop: async () => ({ ok: true, on: false, done: 1 }) });
const WORLDS = { 'a page that tells all': { page }, 'a page that draws itself, with words in its picture': { page: [], read: async () => [{ text: 'Tulips', x: 100, y: 420, w: 80, h: 20, l: { whole: true } }] }, 'a page of which nothing can be read': { page: [], also: { hit: none } }, 'a window whose list does not come': { page, also: { tree: none, menus: none } }, 'every control in question': { page: [press('I am not a robot', 420), press('Pay $20', 500), field('Search', 300)] }, 'asks before every risky step': { page, deps: { approvals: 'ask', confirm: async () => true, grants: { allows: () => false, grant() {} }, requestGrant: async () => true } }, 'solves the checks itself': { page, deps: { humanChecks: true } } };

for (const [world, o] of Object.entries(WORLDS)) test(`every kind of step on ${world}: no fault of the program, and the job goes on`, async () => {
  const bad = []; for (const [name, args] of STEPS) for (const first of [false, true]) {
    const pc = shop({ frame: '', form: [], page: o.page, read: o.read || (async () => []), deps: { asksFirst: () => false, ...(o.deps || {}) }, also: { react: hands(), patch: async () => ({ ok: true, known: true, diff: 0 }), turn: async () => ({ ok: true }), ...(o.also || {}) } });
    const what = `${name} ${JSON.stringify(args)}${first ? ' after a click' : ''}`; await pc.begin('Tidy up the garden list, delete what is old'); if (first) await pc.do('click', { x: 160, y: 310, target: 'Your name' });
    let r = null; try { r = await pc.do(name, args); } catch (e) { bad.push(`${what}: ${e.message}`); } const t = JSON.stringify(r || {}); if (/Cannot read|is not a function|is not iterable|is not defined|reading '/.test(t)) bad.push(`${what}: ${t.slice(0, 200)}`);
    const run = await pc.end(); if (run && run.status === 'failed') bad.push(`${what}: the job failed: ${run.message}`);
  }
  assert.deepStrictEqual(bad, []);
});
