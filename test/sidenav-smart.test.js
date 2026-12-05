'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 85: the Workspace menu shows two entries (most used lately, or pinned), the open
// one while it is open, and the rest behind More.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const esm = () => import(path.join(__dirname, '..', 'src', 'utils', 'sidenavSmart.js'));
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const NOW = Date.parse('2026-12-04T10:00:00Z');
const DAY = 86400000;

test('a new person sees Projects and Customizations; the other seven wait behind More', async () => {
  const m = await esm();
  const p = m.pickShort({ now: NOW });
  assert.deepStrictEqual(p.shown, ['customizations', 'projects']);
  assert.strictEqual(p.hidden.length, 7);
  assert.strictEqual(p.here, '');
});

test('one opening does not push a default out; a second does', async () => {
  const m = await esm();
  let use = m.bumpUse({}, 'teammates', NOW);
  assert.deepStrictEqual(m.pickShort({ use, now: NOW }).shown, ['customizations', 'projects']);
  use = m.bumpUse(use, 'teammates', NOW + 1000);
  const p = m.pickShort({ use, now: NOW + 1000 });
  assert.ok(p.shown.includes('teammates'), p.shown.join());
  assert.strictEqual(p.shown.length, 2);
  assert.ok(p.shown.includes('projects') || p.shown.includes('customizations'));
});

test('recent use counts more: last month\'s favourite gives way to this week\'s', async () => {
  const m = await esm();
  let use = {};
  for (let i = 0; i < 6; i++) use = m.bumpUse(use, 'media', NOW - 40 * DAY + i);
  for (let i = 0; i < 4; i++) use = m.bumpUse(use, 'scheduled', NOW - DAY + i);
  for (let i = 0; i < 4; i++) use = m.bumpUse(use, 'artifacts', NOW - DAY + 10 + i);
  const p = m.pickShort({ use, now: NOW });
  assert.deepStrictEqual(p.shown, ['scheduled', 'artifacts']);
  assert.ok(m.scoreOf(use, 'media', NOW) < 0.5, 'six uses 40 days ago count for little');
  assert.ok(Math.abs(m.scoreOf({ x: 0 }, 'x', NOW)) < 1e-9);
});

test('pinned entries always show (more than two if pinned so); unpinning gives the place back', async () => {
  const m = await esm();
  let pinned = m.togglePin([], 'mission');
  assert.deepStrictEqual(pinned, ['mission']);
  let p = m.pickShort({ pinned, now: NOW });
  assert.deepStrictEqual(p.shown, ['customizations', 'mission'], 'the pin and the strongest default');
  pinned = m.togglePin(pinned, 'tutorial');
  pinned = m.togglePin(pinned, 'media');
  p = m.pickShort({ pinned, now: NOW });
  assert.deepStrictEqual(p.shown, ['mission', 'media', 'tutorial']);
  pinned = m.togglePin(pinned, 'media');
  assert.deepStrictEqual(pinned, ['mission', 'tutorial']);
  assert.deepStrictEqual(m.togglePin(['bogus', 'mission'], 'mission'), [], 'unknown ids dropped');
});

test('the open entry shows while it is open, in the menu\'s own order; entries never swap places', async () => {
  const m = await esm();
  const p = m.pickShort({ active: 'mission', now: NOW });
  assert.deepStrictEqual(p.shown, ['customizations', 'mission', 'projects']);
  assert.strictEqual(p.here, 'mission');
  assert.ok(!p.hidden.includes('mission'));
  assert.strictEqual(m.pickShort({ active: 'chats', now: NOW }).here, '', 'the chat list is not a menu entry');
  assert.strictEqual(m.pickShort({ active: 'projects', now: NOW }).here, '', 'already shown');
});

test('bumpUse keeps only known entries and fades the rest', async () => {
  const m = await esm();
  const use = m.bumpUse({ gone: { s: 5, t: NOW }, media: { s: 0.01, t: NOW - 60 * DAY } }, 'projects', NOW);
  assert.deepStrictEqual(Object.keys(use), ['projects']);
  assert.strictEqual(use.projects.s, 1);
});

test('wired: App renders the short menu with More and pins; both choices are saved', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /pickShort\(\{ use: settings\.sidenavUse, pinned: settings\.sidenavPinned, active \}\)/);
  assert.match(app, /data-testid="sidenav-more"/);
  assert.match(app, /sidenavUse: bumpUse\(st\.sidenavUse, id\)/);
  assert.match(app, /sidenavPinned: togglePin\(st\.sidenavPinned, id\)/);
  assert.match(app, /setNavMore\(false\);/, 'More closes after a choice');
  for (const id of ['scheduled', 'customizations', 'search', 'mission', 'projects', 'teammates', 'artifacts', 'media', 'tutorial']) {
    assert.match(app, new RegExp(`\\b${id}: \\{ icon: `), `${id} is still in the menu`);
  }
  const keys = read('src', 'utils', 'settingsPersistence.js');
  assert.match(keys, /'sidenavUse'/);
  assert.match(keys, /'sidenavPinned'/);
  const css = read('src', 'styles', 'app-1-base.css');
  assert.match(css, /\.sidebar\.collapsed \.sidenav \.sidenav-pin \{ display: none; \}/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.sidenav-more-list/);
});
