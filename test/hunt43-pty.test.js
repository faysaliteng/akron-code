require('./helpers/seal-home');
// Hunt 43: terminal output is coalesced per terminal, a runaway burst is capped with a marker, a gone window
// gets nothing, and the owner-gone path never broadcasts terminal output to other windows.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const pty = require('../electron/ide/pty');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('many small chunks become one send per ~16 ms', async () => {
  const sent = [];
  const b = pty.createOutputBatcher({ send: (id, d) => sent.push([id, d]) });
  for (let i = 0; i < 5000; i++) b.push('t1', 'y\n');
  assert.ok(sent.length <= 1, 'the 10 KB flood is not sent chunk by chunk: ' + sent.length);
  await sleep(60);
  assert.strictEqual(sent.map((s) => s[1]).join('').length, 10000);
  assert.ok(sent.length <= 2);
});

test('64 KB is sent at once, terminals do not mix, order is kept', async () => {
  const sent = [];
  const b = pty.createOutputBatcher({ send: (id, d) => sent.push([id, d]) });
  b.push('a', 'x'.repeat(70000));
  assert.strictEqual(sent.length, 1);
  b.push('a', '1'); b.push('b', '2'); b.push('a', '3');
  b.flushAll();
  assert.deepStrictEqual(sent.slice(1).sort(), [['a', '13'], ['b', '2']]);
});

test('a burst past the cap is cut with an [output truncated] marker', () => {
  const sent = [];
  const b = pty.createOutputBatcher({ send: (id, d) => sent.push(d), maxPending: 1000 });
  b.push('a', 'z'.repeat(5000));
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].length <= 1000 + pty.OUTPUT_TRUNCATED_MARK.length);
  assert.ok(sent[0].endsWith('[output truncated]\r\n'));
});

test('output for a gone window is dropped, nothing is sent later', async () => {
  const sent = []; let gone = false;
  const b = pty.createOutputBatcher({ send: (id, d) => sent.push(d), isGone: () => gone });
  b.push('a', 'hello');
  gone = true;
  b.push('a', 'more');
  await sleep(50);
  assert.deepStrictEqual(sent, []);
});

test('ipc wiring: pty output goes through the batcher and never falls back to broadcast', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ide', 'ipc.js'), 'utf8');
  assert.match(src, /createOutputBatcher/);
  assert.match(src, /'ide:ptyData'[^\n]*dropIfGone: true/);
  assert.match(src, /'ide:ptyExit'[^\n]*dropIfGone: true/);
  assert.match(src, /if \(opts && opts\.dropIfGone\) return;/);
});
