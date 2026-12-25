'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 24 (second half): a background sub-agent reports back as a turn
// (electron/task-notify.js, src/utils/taskNotify.js) instead of a notice the
// model had to poll for.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const notify = require('../electron/task-notify');
const bg = require('../electron/bg');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test('due: only finished agent jobs whose result nobody read yet', () => {
  assert.strictEqual(notify.due({ kind: 'agent', status: 'completed' }), true);
  assert.strictEqual(notify.due({ kind: 'agent', status: 'failed' }), true);
  assert.strictEqual(notify.due({ kind: 'agent', status: 'running' }), false);
  assert.strictEqual(notify.due({ kind: 'agent', status: 'stopped' }), false, 'the user stopped it: no turn');
  assert.strictEqual(notify.due({ kind: 'shell', status: 'completed' }), false);
  assert.strictEqual(notify.due({ kind: 'agent', status: 'completed', resultDelivered: true }), false);
  assert.strictEqual(notify.due({ kind: 'agent', status: 'completed', notified: true }), false);
});

test('message: names the agent, carries the result, cuts very long ones', () => {
  const m = notify.message({ id: 'bg_1', kind: 'agent', status: 'completed', result: 'Found 3 slow queries.' }, 'audit queries');
  assert.match(m, /^\[Background agent "audit queries" \(bg_1\) finished\]/);
  assert.match(m, /Found 3 slow queries\./);
  assert.match(m, /Do not start this agent again\./);
  const long = notify.message({ id: 'bg_2', kind: 'agent', status: 'completed', result: 'x'.repeat(notify.MAX_RESULT_CHARS + 50) }, 'big');
  assert.match(long, /50 more characters; TaskOutput \{"task_id":"bg_2"\} has all of it/);
  const failed = notify.message({ id: 'bg_3', kind: 'agent', status: 'failed', error: 'model refused' }, 'x');
  assert.match(failed, /failed\]\n\nmodel refused/);
});

test('a background Task sends one task-notification to its chat when it ends', async () => {
  const { runTool } = require('../electron/tools');
  const events = [];
  const out = await runTool('Task', { description: 'count files', prompt: 'count them', run_in_background: true }, {
    cwd: process.cwd(),
    emit: (e) => events.push(e),
    runSubagent: async () => 'There are 42 files.',
  });
  assert.match(String(out), /comes back to this chat as a message when it finishes, so do not wait or poll/);
  const id = /\((bg_[^)]+|[a-z]+_[\w]+)\)/.exec(String(out))[1];
  const job = bg.getJob(id);
  await job.done;
  await tick(1700);
  const n = events.filter((e) => e.type === 'task-notification');
  assert.strictEqual(n.length, 1);
  assert.strictEqual(n[0].taskId, id);
  assert.strictEqual(n[0].status, 'completed');
  assert.match(n[0].text, /There are 42 files\./);
  assert.strictEqual(notify.stillDue(id), true);
});

test('TaskOutput that read the final result cancels the turn', async () => {
  const { runTool } = require('../electron/tools');
  const events = [];
  const out = await runTool('Task', { description: 'quick job', prompt: 'p', run_in_background: true }, {
    cwd: process.cwd(),
    emit: (e) => events.push(e),
    runSubagent: async () => { await tick(50); return 'done quickly'; },
  });
  const id = /\((bg_[^)]+|[a-z]+_[\w]+)\)/.exec(String(out))[1];
  const read = await runTool('TaskOutput', { task_id: id, block: true, timeout: 5000 }, { cwd: process.cwd() });
  assert.match(String(read && typeof read === 'object' ? read.content : read), /done quickly/);
  await tick(1700);
  assert.strictEqual(events.filter((e) => e.type === 'task-notification').length, 0, 'no second delivery');
  assert.strictEqual(notify.stillDue(id), false);
});

test('chat side: queued once per job, skipped when already read', async () => {
  const { addTaskNotification, stillWorthSending } = await import(path.join(__dirname, '..', 'src', 'utils', 'taskNotify.js'));
  let n = 0;
  const mk = () => `q${++n}`;
  const evt = { type: 'task-notification', convId: 'c1', taskId: 'bg_9', text: '[Background agent "x" (bg_9) finished]\n\nok' };
  let q = addTaskNotification([], evt, mk);
  q = addTaskNotification(q, evt, mk);
  assert.strictEqual(q.length, 1);
  assert.deepStrictEqual(q[0], { id: 'q1', text: evt.text, atts: [], convId: 'c1', paused: false, taskId: 'bg_9' });
  assert.strictEqual(addTaskNotification(q, { type: 'task-notification', text: 'x' }, mk), q, 'no chat id: ignored');
  assert.strictEqual(await stillWorthSending({ text: 'typed by the user' }, {}), true);
  assert.strictEqual(await stillWorthSending(q[0], { taskNotifyDue: async () => false }), false);
  assert.strictEqual(await stillWorthSending(q[0], { taskNotifyDue: async () => { throw new Error('ipc'); } }), true);
});

test('App.jsx wires the event into the queue and checks before sending', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(src, /evt\.type === 'task-notification'\) setQueued\(\(q\) => addTaskNotification\(q, evt, uid\)\)/);
  assert.match(src, /stillWorthSending\(next, window\.autobot\)\.then\(\(go\) => \(go \? send\(next\.text, next\.atts, next\.convId, \{ typed: next\.typed \}\) : null\)\)/);
  const pre = require('fs').readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(pre, /taskNotifyDue: \(taskId\) => ipcRenderer\.invoke\('autobot:taskNotifyDue', taskId\)/);
});
