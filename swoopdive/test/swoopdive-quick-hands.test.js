'use strict';
require('./helpers/seal');
/** Hands without a stop: the pointer is on its way while the place is being looked for, and nothing is asked twice. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const { computer, button } = require('./helpers/computer');
const { INTERACTIVE_ROLES } = require('../src/ax-snapshot');

const TITLE = ['AXCloseButton', 'AXMinimizeButton'].map((subrole, i) => ({ ...button('', 20 + 20 * i, 10), subrole })); // all that a program which draws itself tells
const word = (text, x, y, find) => ({ text, x, y, w: 40, h: 12, ...(find === text ? { mx: x, my: y, mw: 40, mh: 12, whole: true } : { mx: 0, my: 0, mw: 0, mh: 0, whole: false }) });
const clicks = (pc) => pc.calls.filter((c) => c[0] === 'click').map((c) => [c[1].x, c[1].y]);

/** The helper's source: here, or where a program that carries SwoopDive keeps it. */
const helperSource = () => fs.readFileSync(['../native/computer-helper-mac', '../../native/computer-helper'].map((d) => path.join(__dirname, d, 'AkronComputerHelper.swift')).find((f) => fs.existsSync(f)), 'utf8');
test('quick hands: the pointer sets out for the place of the last look while the thing is being looked for; the click goes where it stands now', async () => {
  const row = []; const at = { x: 500, y: 300 }; const pc = computer({ controls: [button('Save', 100, 100), button('Next', at.x, at.y)], deps: { hud: { cursor: (c) => row.push(['pointer', c.x, c.y]) } }, native: { menus: async () => { row.push(['look']); return { items: [] }; } } });
  await pc.begin('go on'); await pc.do('click', { name: 'Save' }); row.length = 0; await pc.do('click', { name: 'Next' }); assert.deepStrictEqual(row.slice(0, 2), [['pointer', 500, 300], ['look']]);
  row.length = 0; pc.controls[1] = button('Next', 500, 360); await pc.do('click', { name: 'Next' }); assert.deepStrictEqual(clicks(pc).pop(), [500, 360]); await pc.end();
});

test('quick hands: the menu bar is asked for once in a look, and a program without fields is not asked for its caret', async () => {
  let menus = 0; let carets = 0; const native = { menus: async () => { menus++; return { items: [{ title: 'File', x: 10, y: 0, w: 40, h: 20, enabled: true, bar: true }] }; }, caret: async () => { carets++; return { ok: true }; } };
  const pc = computer({ controls: TITLE, words: async ({ find }) => [word('Add', 100, 60, find)], native }); await pc.begin('add'); await pc.do('click', { name: 'Add' }); assert.strictEqual(menus, 1);
  await pc.do('key', { combo: 'x' }); await pc.do('type', { text: '1.5' }); assert.strictEqual(carets, 0); await pc.end();
  const app = computer({ controls: [button('Save', 100, 100)], native }); await app.begin('write'); await app.do('key', { combo: 'x' }); assert.ok(carets > 0, 'everywhere else the pointer is seen where the keys go'); await app.end();
});

test('quick hands: the helper leaves out only questions whose answer changes nothing', () => {
  const swift = helperSource(); const list = /let CONTROL_ROLES: Set<String> = \[([^\]]+)\]/.exec(swift)[1].match(/AX\w+/g);
  assert.deepStrictEqual([...list].sort(), [...INTERACTIVE_ROLES].sort(), 'the same kinds that are controls by themselves here');
  assert.ok(!/CopyMultipleAttributeValues\(app\b/.test(swift), 'Safari does not say what has the keyboard when it is asked together with other things: a password field would not be known');
});

test('quick hands: only a menu is waited for after a choice, never SwoopDive\'s own box above everything or a bar of somebody else', () => {
  const swift = helperSource(); const open = /func openMenuWindows\(\)[^\n]*/.exec(swift)[0];
  assert.match(swift, /let mother = getppid\(\)/); assert.match(open, /\$0\.pid != mother/); assert.match(open, /!floats\.contains\(\$0\.id\)/); assert.match(swift, /if !over \{[^\n]*floats\.insert\(w\.id\)/);
});
