'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Hunt 43 item 2: the agent loop's checkpoint resolves a tool's file the way the executors do: `path` before
// `file_path`, the call's own `cwd`, and `$VAR` expansion. Before, Write/Edit snapshotted `file_path` and resolved
// against the chat folder only, so rewind restored the wrong file (or none) while the edited one stayed changed.
// Item 4 through the real loop: a file edited after the agent's write is left alone by rewind.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const made = [];
function tmp(tag) { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `akron-h43a-${tag}-`))); made.push(d); return d; }
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });

function mockModel(calls) {
  let step = 0;
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        const call = calls[step++];
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (call) {
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c' + step, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'done' }, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    s.listen(0, '127.0.0.1', () => resolve({ s, baseURL: `http://127.0.0.1:${s.address().port}/v1` }));
  });
}

test('checkpoints follow path-before-file_path, the call\'s cwd and $VAR; rewind restores the files the tools changed', async () => {
  const llm = require('../electron/llm');
  const ck = require('../electron/checkpoints');
  const chatDir = tmp('chat');   // the chat's folder
  const work = tmp('work');      // where the tools really write
  const real = path.join(work, 'real.txt');
  const decoy = path.join(work, 'decoy.txt');
  const sub = path.join(work, 'sub.txt');
  const viaVar = path.join(work, 'var.txt');
  fs.writeFileSync(real, 'real old\n');
  fs.writeFileSync(decoy, 'decoy\n');
  fs.writeFileSync(sub, 'sub old\n');
  fs.writeFileSync(viaVar, 'var old\n');
  fs.writeFileSync(path.join(chatDir, 'sub.txt'), 'chat-folder copy\n'); // same name in the chat folder: must not be the one snapshotted
  process.env.H43_WORK_DIR = work;
  const convId = `h43a-${process.pid}`;
  const calls = [
    { name: 'Edit', args: { path: real, file_path: decoy, old_string: 'real old', new_string: 'real NEW' } },
    { name: 'Edit', args: { path: 'sub.txt', cwd: work, old_string: 'sub old', new_string: 'sub NEW' } },
    { name: 'Edit', args: { path: '$H43_WORK_DIR/var.txt', old_string: 'var old', new_string: 'var NEW' } },
  ];
  const m = await mockModel(calls);
  const events = [];
  try {
    await llm.runAgent({
      provider: { baseURL: m.baseURL, model: 'mock-h43', apiKey: 'x', transport: 'openai' },
      messages: [{ role: 'user', content: 'edit the files' }],
      cwd: chatDir,
      convId,
      turnId: 'turn-h43',
      emit: (e) => events.push(e),
      approveTool: async () => true,
    });
  } finally { await new Promise((r) => m.s.close(r)); delete process.env.H43_WORK_DIR; }
  assert.equal(fs.readFileSync(real, 'utf8'), 'real NEW\n', 'the Edit ran on `path`');
  assert.equal(fs.readFileSync(sub, 'utf8'), 'sub NEW\n', 'the Edit ran in its own cwd');
  assert.equal(fs.readFileSync(viaVar, 'utf8'), 'var NEW\n', 'the Edit expanded $VAR');
  const cps = events.filter((e) => e.type === 'checkpoint').map((e) => e.path);
  assert.ok(cps.includes(real), 'snapshot of path, not file_path: ' + JSON.stringify(cps));
  assert.ok(!cps.includes(decoy));
  assert.ok(cps.includes(sub), 'snapshot in the call\'s cwd: ' + JSON.stringify(cps));
  assert.ok(!cps.includes(path.join(chatDir, 'sub.txt')));
  assert.ok(cps.includes(viaVar), '$VAR expanded: ' + JSON.stringify(cps));

  fs.writeFileSync(viaVar, 'user edit after the agent\n'); // item 4: someone edits it after the agent
  const r = ck.restore(convId, 'turn-h43');
  assert.equal(fs.readFileSync(real, 'utf8'), 'real old\n');
  assert.equal(fs.readFileSync(sub, 'utf8'), 'sub old\n');
  assert.equal(fs.readFileSync(decoy, 'utf8'), 'decoy\n');
  assert.equal(fs.readFileSync(path.join(chatDir, 'sub.txt'), 'utf8'), 'chat-folder copy\n');
  assert.equal(fs.readFileSync(viaVar, 'utf8'), 'user edit after the agent\n', 'a later edit is not overwritten');
  assert.equal(r.skippedReasons[viaVar], 'changed since');
});
