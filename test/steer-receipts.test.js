'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 27, part 1: a note sent while a team works reaches every running worker at its next step,
// with receipts (queued → reached @worker at step N → or taken in by the Supervisor's answer).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSteerHub } = require('../electron/steer-receipts');

test('queued, then delivered to each worker once, at its own step', () => {
  const ev = [];
  const hub = createSteerHub({ emit: (e) => ev.push(e) });
  hub.add('use port 4100');
  assert.match(ev.find((e) => e.type === 'notice').text, /queued: it reaches each worker as it starts/);
  const a = hub.controllerFor('api');
  assert.deepEqual(a.drainSteering(), ['use port 4100'], 'a worker that starts later still gets the note');
  assert.deepEqual(a.drainSteering(), [], 'only once');
  ev.length = 0;
  hub.add('no new dependencies');
  assert.equal(ev.find((e) => e.type === 'notice').text, 'Your note is queued for the team: it reaches @api at the next step.');
  const b = hub.controllerFor('web');
  assert.deepEqual(b.drainSteering(), ['use port 4100', 'no new dependencies']);
  assert.deepEqual(a.drainSteering(), ['no new dependencies']);
  const delivered = ev.filter((e) => e.type === 'steer_receipt' && e.state === 'delivered').map((e) => [e.id, e.worker, e.step]);
  assert.deepEqual(delivered, [[1, 'web', 1], [2, 'web', 1], [2, 'api', 3]]);
  assert.ok(ev.some((e) => e.type === 'notice' && e.text === 'Your note reached @api at step 3.'));
  assert.deepEqual(hub.receipts().map((r) => r.reached), [{ api: 1, web: 1 }, { web: 1, api: 3 }]);
  assert.deepEqual(hub.finish(), { notes: 2, missed: 0 });
});

test('a note no worker took is said to be in the Supervisor\'s answer', () => {
  const ev = [];
  const hub = createSteerHub({ emit: (e) => ev.push(e) });
  const w = hub.controllerFor('db');
  hub.leave('db');
  hub.add('also add an index');
  assert.deepEqual(hub.finish(), { notes: 1, missed: 1 });
  assert.ok(ev.some((e) => e.type === 'steer_receipt' && e.state === 'final' && e.id === 1));
  assert.ok(ev.some((e) => e.text === 'Your note had not reached a worker before they finished; the Supervisor\'s answer takes it in.'));
  assert.equal(typeof w.waitIfPaused, 'function', 'the shape runAgent expects');
});

test('wired: every note goes to the hub; each worker drains it; the Supervisor\'s answer runs after finish()', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(src, /const steerHub = require\('\.\/steer-receipts'\)\.createSteerHub\(\{ emit \}\);/);
  assert.match(src, /\} else \{\n\s+steerHub\.add\(text\);\n\s+if \(boardRef\.board\)/, 'a non-stop note reaches the workers and the board');
  assert.match(src, /pauseController: steerHub\.controllerFor\(workerName, agentId\),/);
  assert.match(src, /clearWorkerTimer\(\);\n\s+steerHub\.leave\(workerName\);/);
  const fin = src.indexOf('steerHub.finish();');
  assert.ok(fin > 0 && src.indexOf('THE USER SAID WHILE THE TEAM WORKED', fin) > fin, 'finish() just before the Supervisor answers with every note');
  const loop = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(loop, /const notes = pauseCtrl\.drainSteering\(\);/, 'drained once per step');
  assert.match(loop, /const late = pauseCtrl\.drainSteering\(\);/, 'and once more before a worker finishes (a CLI does a job in one step)');
});

test('item 81: a note typed into one worker\'s terminal reaches that worker only', () => {
  const ev = [];
  const hub = createSteerHub({ emit: (e) => ev.push(e) });
  const api = hub.controllerFor('api', 'task-1');
  const web = hub.controllerFor('web', 'task-2');
  hub.add('use port 8080', { to: 'api' });
  assert.equal(ev.find((e) => e.type === 'notice').text, 'Your note for @api is queued: it reaches @api at its next step.');
  assert.deepEqual(ev.find((e) => e.type === 'steer_receipt').workers, ['api']);
  assert.deepEqual(web.drainSteering(), [], 'another worker does not get it');
  assert.deepEqual(api.drainSteering(), ['use port 8080']);
  const got = ev.find((e) => e.type === 'steer_receipt' && e.state === 'delivered');
  assert.deepEqual([got.worker, got.key, got.step, got.text], ['api', 'task-1', 1, 'use port 8080'], 'the receipt names the terminal it belongs in');
  hub.add('everyone: no new files');
  assert.deepEqual(web.drainSteering(), ['everyone: no new files'], 'a note for all still reaches all');
  assert.deepEqual(api.drainSteering(), ['everyone: no new files']);
  // A note for a worker that has not started waits for it; one never taken goes to the Supervisor.
  ev.length = 0;
  hub.add('check the docs', { to: 'docs' });
  assert.match(ev.find((e) => e.type === 'notice').text, /for @docs is queued: it reaches @docs when it starts/);
  assert.deepEqual(hub.finish(), { notes: 3, missed: 1 });
  assert.deepEqual(hub.receipts()[0], { id: 1, text: 'use port 8080', to: 'api', reached: { api: 1 } });
});

test('item 81: the swarm takes a note for one agent from the window, by the worker\'s id', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(src, /opts\.steer\.onSteer\(\(note, meta\) => \{/);
  assert.match(src, /const worker = steerNames\.get\(to\) \|\| to;\n\s+userNotes\.push\(`\(to @\$\{worker\}\) \$\{text\}`\);\n\s+steerHub\.add\(text, \{ to: worker, key: to \}\);/);
  assert.match(src, /steerNames\.set\(agentId, workerName\);/);
  assert.match(src, /if \(to === 'supervisor'\) \{\n\s+userNotes\.push\(`\(to the Supervisor\) \$\{text\}`\);/);
});
