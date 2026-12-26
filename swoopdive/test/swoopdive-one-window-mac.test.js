'use strict';
/**
 * "One window only" in the Mac helper, on windows that are made up (`--play`): what belongs to the window the person has chosen, and
 * that everything the helper asks about windows (what lies at a point, what a click is aimed at, which menus are open) knows no others.
 * No screen is looked at and nothing is pressed.
 */
require('./helpers/seal');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const { spawnSync } = require('child_process');

const HELPER = path.join(__dirname, '..', '..', 'build', 'computer-helper', 'akron-computer-helper');
const built = process.platform === 'darwin' && fs.existsSync(HELPER);
const play = (...lines) => { const r = spawnSync(HELPER, ['--play'], { input: `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, encoding: 'utf8', timeout: 60000 }); return r.stdout.trim().split('\n').map((l) => JSON.parse(l)); };
const APP = 100, OTHER = 200, SERVICE = 300;
const box = (x, y, w, h) => ({ x, y, w, h });
const win = (id, more = {}) => ({ id, pid: APP, layer: 0, kind: 'standard', ...box(100, 100, 600, 400), ...more });
/** Which of these windows belong to window 1 of program APP. */
const belong = (...list) => play({ play: 'kept', chosen: [1], pid: APP, list })[0].is;

test('only the chosen window belongs, not another ordinary one of the same program, nor any of another program', { skip: !built }, () => {
  assert.deepStrictEqual(belong(win(2, { main: true }), win(1), win(3, { pid: OTHER })), [1]);
});
test('what hangs on the window belongs: a sheet, a popover, what hangs on those in turn', { skip: !built }, () => {
  assert.deepStrictEqual(belong(win(1), win(5, { kind: '', parent: 1 }), win(6, { kind: 'other', parent: 5 }), win(7, { kind: '', parent: 2 }), win(2)), [1, 5, 6]);
});
test('a menu or a list that pops up belongs while the window has the keyboard, and not when it hangs on another one', { skip: !built }, () => {
  assert.deepStrictEqual(belong(win(8, { layer: 101, kind: '', main: true }), win(9, { layer: 101, kind: '', main: false }), win(10, { layer: 101, kind: '', main: true, parent: 2 }), win(1), win(2)), [1, 8]);
  assert.deepStrictEqual(belong(win(8, { layer: 101, kind: '', main: true, pid: OTHER }), win(1)), [1], 'never one of another program');
});
test('a dialog or a panel belongs when it came up out of this window; one that was there before only when the window waits for its answer', { skip: !built }, () => {
  assert.deepStrictEqual(belong(win(11, { kind: 'dialog', main: true }), win(12, { kind: 'dialog', main: false }), win(1)), [1, 11]);
  assert.deepStrictEqual(belong(win(13, { kind: 'panel', main: true, first: true }), win(14, { kind: 'dialog', main: true, first: true, modal: true }), win(1)), [1, 14]);
  assert.deepStrictEqual(belong(win(15, { kind: '', main: true }), win(1)), [1], 'the program does not say what it is: it does not belong');
});
test('the window for opening and saving belongs, also when it stands by itself like an ordinary one', { skip: !built }, () => {
  assert.deepStrictEqual(belong(win(16, { main: true, service: true }), win(17, { main: false, service: true }), win(18, { main: true }), win(1)), [1, 16]);
});
test('a window that a service of macOS draws for this program belongs only over the window', { skip: !built }, () => {
  assert.deepStrictEqual(belong(win(20, { pid: SERVICE, helper: true, main: true, kind: '', ...box(200, 200, 200, 100) }), win(21, { pid: SERVICE, helper: true, main: true, kind: '', ...box(2000, 200, 200, 100) }), win(22, { pid: SERVICE, main: true, kind: 'dialog', ...box(200, 200, 200, 100) }), win(1)), [1, 20]);
});

// The way of the clicks. Window 1 belongs to the chosen one; 2 is another window of the same program, 3 one of another program; both lie over it.
const DESK = { play: 'beside', app: APP, list: [{ pid: OTHER, ...box(100, 100, 300, 300) }, { pid: APP, ...box(150, 150, 300, 300) }, { pid: APP, ...box(120, 120, 600, 400) }] };
const only = (...ids) => ({ play: 'keep', id: 9, chosen: ids[0], pid: APP, ids });
test('a click where others lie over the window goes to the window, and never to them', { skip: !built }, () => {
  const [, free] = play(DESK, { play: 'at', x: 200, y: 200 });
  assert.strictEqual(free.win, 2, 'without the setting it is the front window of the program');
  const [, , kept, beyond] = play(DESK, only(3), { play: 'at', x: 200, y: 200 }, { play: 'at', x: 110, y: 110 });
  assert.strictEqual(kept.win, 3); assert.strictEqual(beyond.win, 0, 'there is only the other one: nothing');
});
test('a key goes out only to the program of the window, and only while a window that belongs has the keyboard', { skip: !built }, () => {
  const key = (focus, to = APP) => play(DESK, only(3), { play: 'keyto', to, focus }, { play: 'sent' })[3].sent.length;
  assert.strictEqual(key(3), 1); assert.strictEqual(key(2), 0, 'another window of the same program has it'); assert.strictEqual(key(3, OTHER), 0); assert.strictEqual(key(3, 0), 0, 'to nobody in particular: that would be whoever is in front');
});
test('without the setting nothing is held back', { skip: !built }, () => {
  assert.strictEqual(play(DESK, { play: 'keyto', to: OTHER, focus: 0 }, { play: 'sent' })[2].sent.length, 1);
});
test('the real arrow, which macOS wants for a file that is carried, is never led over another window', { skip: !built }, () => {
  const [, , open, covered] = play(DESK, only(3), { play: 'safe', x: 600, y: 400 }, { play: 'safe', x: 200, y: 200 });
  assert.deepStrictEqual([open.x, open.y], [600, 400]);
  assert.ok(covered.x > 450 || covered.y > 450, `a place of the window that is seen: ${JSON.stringify(covered)}`);
});
test('entries of the menu bar that lead out of the window are not in the menu', { skip: !built }, () => {
  const may = (title, ident = '', more = {}) => play({ play: 'entry', title, ident, others: ['Secret papers'], ...more })[0].may;
  assert.strictEqual(may('Save…', 'saveDocument:'), true);
  for (const id of ['makeKeyAndOrderFront:', 'hide:', 'hideOtherApplications:', 'terminate:', 'performMiniaturize:', 'miniaturizeAll:', 'arrangeInFront:', 'mergeAllWindows:']) assert.strictEqual(may('x', id), false, id);
  assert.strictEqual(may('Secret papers'), false, 'the name of another window'); assert.strictEqual(may('1  Secret papers — Edited'), false);
  assert.strictEqual(may('Services', '', { ownMenu: true, more: true }), false, 'other programs lie behind it'); assert.strictEqual(may('Settings…', '', { ownMenu: true }), true);
  assert.strictEqual(may('Apple', '', { bar: 0 }), false); assert.strictEqual(may('File', '', { bar: 2 }), true);
});
test('a chosen display is found by its key, also left of and above the main one; an unknown one is none', { skip: !built }, () => {
  const all = [{ key: 'A', main: true, ...box(0, 0, 1440, 900) }, { key: 'B', ...box(-1920, -180, 1920, 1080) }, { key: 'C', ...box(200, -1200, 1600, 1200) }];
  const [b, c, gone, none] = play({ play: 'display', all, key: 'B' }, { play: 'display', all, key: 'C' }, { play: 'display', all, key: 'Z' }, { play: 'display', all, key: '' });
  assert.strictEqual(b.is, 'B'); assert.strictEqual(c.is, 'C'); assert.strictEqual(gone.is, ''); assert.strictEqual(none.is, '');
  // A piece of a window on that display, as the stream wants it: counted from the display's own corner.
  const [cut] = play({ play: 'crop', display: box(-1920, -180, 1920, 1080), crop: box(-1800, -100, 800, 600) });
  assert.deepStrictEqual([cut.x, cut.y, cut.w, cut.h, cut.ox, cut.oy], [120, 80, 800, 600, -1800, -100]);
});
test('closed is not the same as put away, and only what stays closed for a moment ends a job', { skip: !built }, () => {
  const is = (o) => play({ play: 'there', looks: [].concat(o) })[0]; const known = { known: true, answers: true };
  assert.strictEqual(is({ ...known, seen: true }).is, 'there');
  assert.strictEqual(is({ ...known, listed: true }).is, 'hidden', 'put away in the Dock'); assert.strictEqual(is({ ...known, away: true }).is, 'hidden', 'the program is hidden'); assert.strictEqual(is({ ...known, elsewhere: true }).is, 'hidden', 'on another desktop');
  assert.strictEqual(is(known).is, 'gone', 'the program closed it and keeps it for later: macOS still knows its number');
  assert.strictEqual(is({ known: true }).is, 'hidden', 'a program that does not answer has not closed anything');
  assert.strictEqual(is({ ended: true }).is, 'gone'); assert.strictEqual(is({ ended: true }).looks, 1, 'a program that has ended is not asked again');
  const once = is([{}, { ...known, seen: true }]); assert.deepStrictEqual([once.is, once.looks], ['there', 2], 'missed for one look');
  assert.ok(is({}).looks > 2);
});
test('a question of macOS is still noticed while one window is chosen, and it never belongs to that window', { skip: !built }, () => {
  const desk = { play: 'beside', pid: APP, front: 700, list: [{ pid: 700, asks: true, ...box(200, 150, 300, 150) }, { pid: APP, ...box(100, 100, 600, 400) }] };
  const [, , open, there] = play(desk, only(2), { play: 'question' }, { play: 'at', x: 300, y: 200 });
  assert.deepStrictEqual(open.question, { id: 1, keys: true }, 'the person is told of it'); assert.notStrictEqual(there.win, 1);
});
