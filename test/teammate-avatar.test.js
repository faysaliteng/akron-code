'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 83 (owner, 4 Dec 05:00: "all teammates will get different avatar, bot like"): each teammate
// keeps an avatar number; src/utils/botAvatar.js draws a bot from it. Every test uses a throwaway AUTOBOT_HOME.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

function withHome(fn) {
  const saved = process.env.AUTOBOT_HOME;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-avatars-'));
  process.env.AUTOBOT_HOME = dir;
  try { return fn(dir); } finally {
    if (saved === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const ROOT = path.join(__dirname, '..');
const mates = require('../electron/teammates');
const src = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'botAvatar.js'), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', esbuild.transformSync(src, { format: 'cjs', target: 'node20' }).code)(mod, mod.exports);
const bot = mod.exports;
const look = (n) => { const p = bot.botParts(n); return [p.hueIndex, p.head, p.antenna, p.eyes, p.mouth]; };

test('the drawing and the picker agree on the parts', () => {
  assert.deepStrictEqual(bot.AVATAR_PARTS, mates.AVATAR_PARTS);
  assert.strictEqual(bot.AVATAR_COUNT, 2560);
  assert.strictEqual(bot.AVATAR_HUES.length, bot.AVATAR_PARTS[0]);
  assert.strictEqual(bot.HEADS.length, bot.AVATAR_PARTS[1]);
  const seen = new Set();
  for (let n = 0; n < bot.AVATAR_COUNT; n++) seen.add(look(n).join(''));
  assert.strictEqual(seen.size, bot.AVATAR_COUNT, 'every number is a different bot');
  assert.deepStrictEqual(look(bot.AVATAR_COUNT + 7), look(7));
  assert.deepStrictEqual(look('0df624ef-d3fb'), look('0df624ef-d3fb'), 'an id without a number always gives the same bot');
});

test('eight new teammates get eight different colours, and every two differ in most parts', () => withHome(() => {
  const made = ['Ada', 'Bo', 'Cy', 'Di', 'Ed', 'Fay', 'Gus', 'Hal'].map((name) => mates.create({ name }).teammate);
  const looks = made.map((t) => look(t.avatar));
  assert.strictEqual(new Set(looks.map((l) => l[0])).size, 8, 'eight colours');
  for (let i = 0; i < looks.length; i++) {
    for (let j = i + 1; j < looks.length; j++) {
      const diff = looks[i].filter((x, k) => x !== looks[j][k]).length;
      assert.ok(diff >= 3, `${made[i].name} and ${made[j].name} differ in ${diff} parts`);
    }
  }
  assert.deepStrictEqual(mates.list().map((t) => t.avatar), made.map((t) => t.avatar), 'the number is kept');
}));

test('"a new look" gives another bot that still differs from the others; a bad number is refused', () => withHome(() => {
  const a = mates.create({ name: 'Ada' }).teammate;
  const b = mates.create({ name: 'Bo' }).teammate;
  const r = mates.update(b.id, { avatar: 'new' });
  assert.ok(r.ok);
  assert.notStrictEqual(r.teammate.avatar, b.avatar);
  assert.notStrictEqual(look(r.teammate.avatar)[0], look(a.avatar)[0], 'not Ada\'s colour');
  assert.strictEqual(mates.update(b.id, { avatar: 99999 }).ok, false);
  assert.strictEqual(mates.update(b.id, { avatar: 'x' }).ok, false);
  assert.strictEqual(mates.update(b.id, { avatar: 12 }).teammate.avatar, 12);
}));

test('a teammate made before avatars gets one, once, kept on disk', () => withHome(() => {
  const t = mates.create({ name: 'Old' }).teammate;
  const file = path.join(mates.root(), t.id, 'teammate.json');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete meta.avatar;
  fs.writeFileSync(file, JSON.stringify(meta));
  const first = mates.list()[0].avatar;
  assert.ok(Number.isInteger(first));
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).avatar, first);
  assert.strictEqual(mates.list()[0].avatar, first);
}));

test('the bot shows in the list, the page, the sidebar, the questions and the chat header', () => {
  const read = (...p) => fs.readFileSync(path.join(ROOT, 'src', ...p), 'utf8');
  const home = read('components', 'teammates', 'TeammateHome.jsx');
  assert.match(home, /import \{ botParts, HEADS \} from '\.\.\/\.\.\/utils\/botAvatar\.js';/);
  assert.match(home, /export function Avatar\(\{ name, seed, size = 30 \}\)/);
  assert.doesNotMatch(home, /slice\(0, 1\)\.toUpperCase\(\)/, 'no more initial letter');
  for (const f of [['components', 'teammates', 'TeammatesPage.jsx'], ['components', 'teammates', 'TeammatesSidebar.jsx'], ['components', 'teammates', 'TeammateHome.jsx']]) {
    assert.ok(!/<Avatar name=\{[a-z]+\.name\} size/.test(read(...f)), `${f.join('/')} passes the avatar number`);
  }
  assert.match(read('components', 'teammates', 'TeammatesPage.jsx'), /act\('teammatesUpdate', sel, \{ avatar: 'new' \}\)/);
  assert.match(read('components', 'chat', 'WorkspaceViews.jsx'), /teammate && conv && conv\.teammateId === teammate\.id && <Avatar /);
  assert.strictEqual((read('App.jsx').match(/teammate=\{teammateForConv\(activeId\)\}/g) || []).length, 2);
  const css = read('styles', 'workspace-tree.css');
  assert.match(css, /\[data-theme="light"\] \.tm-avatar \{ --tmb-bg:/);
});

test('colours are picked far apart round the wheel, not just different (hand test F21)', () => {
  assert.deepStrictEqual(bot.AVATAR_HUES, mates.AVATAR_HUES, 'the drawing and the picker use the same colours');
  const H = mates.AVATAR_HUES;
  const gap = (a, b) => { const d = Math.abs(H[a] - H[b]) % 360; return Math.min(d, 360 - d); };
  const sorted = [...H].sort((a, b) => a - b);
  const ring = sorted.map((h, i) => ((sorted[(i + 1) % sorted.length] - h) + 360) % 360);
  assert.ok(Math.min(...ring) >= 20 && Math.max(...ring) <= 70, `the colours are spread round the wheel: ${ring.join(', ')}`);
  // The fault: with yellow, blue and magenta taken, "a new look" chose violet, next to magenta.
  const others = [1, 5, 6];
  const pick = mates.pickAvatar(others);
  assert.ok(Math.min(...others.map((o) => gap(pick % 8, o))) >= 55, `picked ${H[pick % 8]}°, too close to another colour`);
  for (const k of [2, 3, 4]) {
    for (let s = 1; s <= 60; s++) {
      let r = s * 7919;
      const rand = () => { r = (r * 1103515245 + 12345) % 2147483648; return r / 2147483648; };
      const t = [];
      for (let i = 0; i < k; i++) t.push(mates.pickAvatar(t, { rand }));
      let least = 360;
      for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++) least = Math.min(least, gap(t[i] % 8, t[j] % 8));
      assert.ok(least >= ({ 2: 150, 3: 80, 4: 55 })[k], `${k} teammates: two colours only ${least}° apart`);
    }
  }
});
