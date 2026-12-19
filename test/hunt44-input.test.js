require('./helpers/seal-home');
'use strict';
// Hunt 44: composer / event-stream fixes (pasted paths, permission picker, pending text, thinking cap, image paste).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = path.join(__dirname, '..');
const src = (...p) => fs.readFileSync(path.join(R, ...p), 'utf8');
const load = () => import('../src/utils/imageAttach.js');

test('a pasted path is a message, a real command is a command', async () => {
  const { isSlashCommandText: s } = await load();
  assert.equal(s('/Users/me/app/foo.js has a bug, fix it'), false);
  assert.equal(s('/etc/hosts'), false);
  assert.equal(s('hello'), false);
  for (const t of ['/goal fix it', '/help', '/mcp:srv:prompt a b', '/best-of-n 3 do /x/y', '/']) assert.equal(s(t), true, t);
});

test('Enter and the Send button use the command check; the unknown branch restores the text', () => {
  const ib = src('src', 'components', 'chat', 'InputBarView.jsx');
  assert.equal((ib.match(/isSlashCommandText\(text[,)]/g) || []).length, 2); // hunt 46: with the known command names
  assert.ok(!/if \(text\.startsWith\('\/'\)\)/.test(ib));
  const sc = src('src', 'hooks', 'slashCommands.jsx');
  const i = sc.indexOf('Unknown slash command');
  assert.match(sc.slice(i - 700, i), /inputRef\.current\.value = '\/' \+ body\.trim\(\)/);
});

test('permissionMode only moves the picker for the active chat and never for a sub-agent', () => {
  const s = src('src', 'hooks', 'useAutobotEventStream.js');
  const i = s.indexOf("case 'permissionMode':");
  const blk = s.slice(i, s.indexOf("case 'planMode'", i));
  assert.match(blk, /Number\(evt\.depth\) > 0/);
  assert.match(blk, /targetConv === activeIdRef\.current/);
});

test('pending text is per run and chat; a dead run is dropped', async () => {
  const { pendingTextAdd, pendingTextDrain } = await load();
  const m = new Map();
  pendingTextAdd(m, 'c1', 'r1', 'a'); pendingTextAdd(m, 'c1', 'r1', 'b'); pendingTextAdd(m, 'c1', 'r2', 'X');
  assert.equal(m.size, 2);
  const out = pendingTextDrain(m, (r) => r === 'r2');
  assert.deepEqual(out.map((e) => e.text), ['X']);
  assert.equal(m.size, 0);
  pendingTextAdd(m, 'c1', 'r1', 'ok');
  assert.equal(pendingTextDrain(m, () => true)[0].text, 'ok');
  const s = src('src', 'hooks', 'useAutobotEventStream.js');
  assert.match(s, /queueText\(runRefKey, String\(evt\.text \|\| ''\), evt\.runId\)/);
});

test('live thinking text is capped to its newest 12000 characters', async () => {
  const { appendThinking } = await load();
  let t = '';
  for (let i = 0; i < 30; i++) t = appendThinking(t, 'x'.repeat(1000));
  assert.equal(t.length, 12000);
  assert.equal(appendThinking('a'.repeat(11999), 'bc').slice(-2), 'bc');
  assert.match(src('src', 'hooks', 'useAutobotEventStream.js'), /thinking: appendThinking\(r\.thinking, t\)/);
});

test('clipboard image paste binds the chat before the await', () => {
  const ib = src('src', 'components', 'chat', 'InputBarView.jsx');
  const i = ib.indexOf('await window.autobot.clipboardReadImage()');
  assert.ok(ib.lastIndexOf('bindAttachments ? bindAttachments()', i) > i - 250);
  assert.ok(!/setAttachments\(\(a\) => \[\.\.\.a, \{\s*id: uid\(\),\s*name: `clipboard-image/.test(ib));
});
