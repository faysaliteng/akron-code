'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Unit tests must never click, type or raise apps on the developer's real
// screen: the e2e wiring test once ran every Computer Use tool for real and
// opened another app's About box mid-session.
const test = require('node:test');
const assert = require('node:assert');

test('under node --test, real mouse/keyboard input is refused before it reaches the OS', async () => {
  assert.ok(process.env.NODE_TEST_CONTEXT, 'node --test sets NODE_TEST_CONTEXT');
  const computer = require('../electron/computer');
  const click = computer.click;
  if (process.platform !== 'darwin' || typeof click !== 'function') return;
  await assert.rejects(() => Promise.resolve().then(() => click(1, 1)), /blocked under tests/);
});

test('activating an app is refused under tests too (it would raise a real window)', async () => {
  if (process.platform !== 'darwin') return;
  const computer = require('../electron/computer');
  computer.setEnabled(true);
  await assert.rejects(() => computer.activateApp('TextEdit'), /blocked under tests/);
});

test('open_app opens an app by name, bundle id, path or URL, never through a shell', () => {
  const { openAppArgs } = require('../electron/computer');
  assert.deepStrictEqual(openAppArgs('Calculator'), ['-a', 'Calculator'], 'a bare name used to be opened as a file');
  assert.deepStrictEqual(openAppArgs('TextEdit.app'), ['-a', 'TextEdit.app']);
  assert.deepStrictEqual(openAppArgs('com.apple.TextEdit'), ['-b', 'com.apple.TextEdit']);
  assert.deepStrictEqual(openAppArgs('/Applications/Calculator.app'), ['/Applications/Calculator.app']);
  assert.deepStrictEqual(openAppArgs('https://example.com'), ['https://example.com']);
  assert.deepStrictEqual(openAppArgs('Calc$(touch /tmp/x)'), ['-a', 'Calc$(touch /tmp/x)'], 'passed as one argv entry, no shell');
});

test('without macOS Accessibility, input tools fail loudly instead of reporting "Typed."', async () => {
  const computer = require('../electron/computer');
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    computer._setAxTrust(false);
    await assert.rejects(() => computer.assertCanPostInput('darwin'), /Accessibility permission/);
    computer._setAxTrust(true);
    await computer.assertCanPostInput('darwin');
  } finally { process.env.NODE_TEST_CONTEXT = saved; }
});

test('macOS typing sends one character per key event (Calculator got "9×" from "9*8")', () => {
  const { macTypeScript } = require('../electron/computer');
  const js = macTypeScript('9*8');
  assert.match(js, /Array\.from\("9\*8"\)/);
  assert.match(js, /for \(const ch of chars\)/);
  assert.doesNotMatch(js, /i \+= 16/);
});

test('typed characters carry their real key code and Shift ("9*8=" showed "98" in Calculator)', () => {
  const { US_KEYS, macTypeScript } = require('../electron/computer');
  assert.deepStrictEqual(US_KEYS['*'], [28, 1]);
  assert.deepStrictEqual(US_KEYS['='], [24, 0]);
  assert.deepStrictEqual(US_KEYS['8'], [28, 0]);
  assert.deepStrictEqual(US_KEYS.A, [0, 1]);
  assert.deepStrictEqual(US_KEYS['\n'], [36, 0]);
  assert.match(macTypeScript('9*8='), /CGEventSetFlags\(down, shift \? 0x020000 : 0\)/);
});

test('a click moves onto the point, settles, and holds the button like a person', () => {
  const ops = require('../electron/computer')._internal.buildMacMouseOps('click', { x: 10, y: 20 });
  const lines = ops.split('\n').map((l) => l.trim());
  const downAt = lines.findIndex((l) => l.includes('kCGEventLeftMouseDown'));
  const upAt = lines.findIndex((l) => l.includes('kCGEventLeftMouseUp'));
  assert.ok(lines.slice(0, downAt).some((l) => l.includes('kCGEventMouseMoved, 10, 20')), 'moves onto the target first');
  assert.ok(lines.slice(downAt, upAt).some((l) => /delay\(0\.0[3-9]\)/.test(l)), 'button is held, not 0 ms');
});
