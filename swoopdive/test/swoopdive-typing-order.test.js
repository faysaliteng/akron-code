'use strict'; require('./helpers/seal');
// "I have a bad shoulder" arrived as "I have aad sho bulder": of two keystrokes in a row that no key has (they carry their text), the letters behind overtook the second. Never two of them in a row.
const test = require('node:test'); const assert = require('node:assert'); const path = require('path'); const fs = require('fs'); const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..', '..'); const HELPER = path.join(root, 'build', 'computer-helper', 'akron-computer-helper'); const built = process.platform === 'darwin' && fs.existsSync(HELPER) && spawnSync(HELPER, ['--version'], { encoding: 'utf8' }).stdout.trim() >= '1.22.0';
const play = (list) => spawnSync(HELPER, ['--play'], { input: list.map((x) => JSON.stringify(x)).join('\n') + '\n', encoding: 'utf8', timeout: 60000 }).stdout.trim().split('\n').map((l) => JSON.parse(l));
const TEXTS = ['I have a bad shoulder.', 'a big bag and a box', 'x y z', 'I go to a zoo', 'a b c d e f. I a m, a b!', 'x (a) b, c - d', 'Aç bir kaplan, ğüzel', 'São João está aí', 'कल 10 बजे मिलते हैं, 2 लोग', 'আমি কাল ৪টায় আসব, 25 টাকা', '明天10点见，2 个人', 'Привет, Анна! В 5 часов', 'one\ntwo a b\tthree'];
test('typing: no two keystrokes that carry a text follow each other, and the text is whole', { skip: !built }, () => {
  play(TEXTS.map((text) => ({ play: 'strokes', text }))).forEach((r, i) => { assert.strictEqual(r.strokes.join(''), TEXTS[i]); r.bare.forEach((b, k) => assert.ok(!(b && r.bare[k + 1]) || (r.strokes[k] + r.strokes[k + 1]).length > 16, `${JSON.stringify(TEXTS[i])}: ${JSON.stringify(r.strokes.slice(k, k + 2))}`)); assert.ok(r.strokes.every((s) => s.length <= 16)); });
});
test('typing: a key, a shortcut or a click behind such keystrokes waits for them', () => {
  const s = fs.readFileSync(path.join(root, 'native', 'computer-helper', 'AkronComputerHelper.swift'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(s, /if HANDS\.contains\(cmd\), cmd != "type" \{ letThemArrive\(\) \}/); assert.match(s, /flush\(\); letThemArrive\(\); sleepMs\(8\)/);
});
