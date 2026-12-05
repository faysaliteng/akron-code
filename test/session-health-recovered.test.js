'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 4 Dec 13:05: a chat whose recent turns all went well showed "Looks stuck" in Mission
// Control and "Unstick" in Recents, for two permission prompts denied hours earlier. Trouble before
// the chat's last clean turn is history; trouble in or after it still counts.
const test = require('node:test');
const assert = require('node:assert');
const health = require('../electron/session-health');

const denied = (turnId) => [
  { turnId, type: 'turn' },
  { turnId, type: 'tool', id: turnId + 'b', name: 'Bash', args: { command: 'rm -rf build' } },
  { turnId, type: 'permissionCleared', id: 'p1', reason: 'denied' },
  { turnId, type: 'toolResult', id: turnId + 'b', isError: true, result: 'The user declined this call' },
  { turnId, type: 'complete' },
  { turnId, type: 'turn-end' },
];
const clean = (turnId) => [
  { turnId, type: 'turn' },
  { turnId, type: 'tool', id: turnId + 'r', name: 'Read', args: { file_path: 'tip.js' } },
  { turnId, type: 'toolResult', id: turnId + 'r', isError: false, result: '8 lines' },
  { turnId, type: 'complete' },
  { turnId, type: 'turn-end' },
];

test('two denials followed by a clean turn: the chat is no longer stuck', () => {
  const r = health.scoreEventsHealth([...denied('t1'), ...denied('t2'), ...clean('t3')], 'c');
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.denials, 0);
});

test('two denials as the latest turns still warn', () => {
  const r = health.scoreEventsHealth([...clean('t1'), ...denied('t2'), ...denied('t3')], 'c');
  assert.strictEqual(r.status, 'warn');
  assert.ok(r.flags.some((f) => f.kind === 'permission_denial_warn'));
});

test('a turn that ended in an error or is still running does not clear earlier trouble', () => {
  const failed = [{ turnId: 't3', type: 'turn' }, { turnId: 't3', type: 'error', message: 'rate limited' }, { turnId: 't3', type: 'turn-end' }];
  const running = [{ turnId: 't4', type: 'turn' }, { turnId: 't4', type: 'tool', id: 'x', name: 'Read', args: {} }];
  const r = health.scoreEventsHealth([...denied('t1'), ...denied('t2'), ...failed, ...running], 'c');
  assert.strictEqual(r.status, 'warn');
});

test('a retry loop in the running turn after a clean one is still caught', () => {
  const loop = [{ turnId: 't2', type: 'turn' }];
  for (let i = 0; i < 3; i++) {
    loop.push({ turnId: 't2', type: 'tool', id: 'e' + i, name: 'Edit', args: { file_path: 'app.js', old_string: 'foo' } });
    loop.push({ turnId: 't2', type: 'toolResult', id: 'e' + i, isError: true, result: 'old_string not found' });
  }
  const r = health.scoreEventsHealth([...clean('t1'), ...loop], 'c');
  assert.strictEqual(r.status, 'bad');
  assert.ok(r.flags.some((f) => f.kind === 'retry_loop'));
});

test('events without turn ids are all counted, as before', () => {
  const r = health.scoreEventsHealth([
    { type: 'notice', text: 'Blocked: Bash — Denied by rule' },
    { type: 'permissionCleared', reason: 'denied' },
    { type: 'toolResult', id: 'd3', isError: true, result: 'permission denied for billing' },
  ], 'c');
  assert.strictEqual(r.status, 'bad');
});
