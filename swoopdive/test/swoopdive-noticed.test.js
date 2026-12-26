'use strict'; require('./helpers/seal');
// What a page says about how something is done brings the line of the hands that does it, once for each page that says so.
const test = require('node:test'); const assert = require('node:assert'); const { createNoticed, LEAD } = require('../src/noticed'); const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W();
const page = (words, ...things) => `In front: Edge.\n\nControls:\n${words.map((w) => `"${w}" text 498,117`).join('\n')}${things.length ? `\n\nShapes without a name:\n${things.join('\n')}` : ''}`; const BOX = 'dark green box 48x48 408,257';
test('words about the arrow keys and a thing without a name: the line that leads it is said, and once for each page', () => {
  const n = createNoticed(); assert.strictEqual(n.screen(page(['Use the arrow keys to get out'], BOX), true), LEAD); assert.strictEqual(n.screen(page(['Use the arrow keys to get out'], BOX), true), '', 'the same page told anew');
  assert.strictEqual(n.screen('> dark green box 48x48 443,257, was at 408,257', false), ''); assert.strictEqual(n.screen('- "Use the arrow keys to get out" text at 498,117\n+ "Well done" text 498,117', false), '');
  assert.strictEqual(n.screen('+ "Move with WASD" text 498,117\n+ red round 30x30 40,50', false), LEAD, 'the next one'); assert.strictEqual(n.screen('~ "Move with WASD: 2 left" text 498,117', false), '', 'nothing to say where it is'); assert.strictEqual(n.screen('+ red round 30x30 40,50', false), LEAD, 'the thing comes later than the words');
});
test('it is said in many languages, and not where nothing speaks of these keys, nothing stands there, or only the address does', () => {
  for (const w of ['Steuere mit den Pfeiltasten', 'Utilisez les touches fléchées', 'Usa las teclas de flecha', 'Use as setas do teclado', 'Usa i tasti freccia', 'Gebruik de pijltjestoetsen', 'Управляй стрелками', '矢印キーで動かす', '用方向键移动', '방향키로 움직이세요', 'Move: ← ↑ → ↓']) assert.strictEqual(createNoticed().screen(page([w], BOX), true), LEAD, w);
  for (const [w, ...t] of [['Eat 3 apples', BOX], ['Use the arrow keys'], ['Next →', BOX], ['A narrow key is needed', BOX], ['Home → Shop → Cart', BOX]]) assert.strictEqual(createNoticed().screen(page([w], ...t), true), '', w);
  assert.strictEqual(createNoticed().screen('address field = "example.com/arrow keys" 498,71\ndark green box 48x48 408,257', true), '');
});
test('the AI hears it with the very screen that shows the page', async () => {
  const w = k.screen([T('Task 1', 100, 20), B('Start', 400, 200), T('Ready?', 400, 40)]); const S = (x, y, color, n = 30) => ({ x: x - n / 2, y: y - n / 2, w: n, h: n, fill: 1, color }); let on = false; w.parts.native.shapes = async () => ({ ok: true, shapes: on ? [S(180, 180, [40, 80, 220]), S(340, 180, [217, 32, 32])] : [] });
  w.onDid = (kind, hit) => { if (hit && hit.label === 'Start') { on = true; w.set([T('Task 1', 100, 20), T('Bring the blue one to the red one with the arrow keys', 400, 40), T('Mind the walls', 400, 60)]); } };
  const f = k.claude(['click Start\n', 'stop | that is all\n', 'stop | that is all\n']); const d = k.claudeDriver(f, w.tools); await d.run({ task: 'press Start and do what it says', model: 'opus' }); if (w.tools.stop) await w.tools.stop(); await sleep(20);
  assert.ok(!f.asked[0].includes(LEAD)); assert.ok(f.asked[1].includes(LEAD), f.asked[1]); assert.ok(f.asked[1].indexOf(LEAD) < f.asked[1].indexOf('Screen 2'));
});
