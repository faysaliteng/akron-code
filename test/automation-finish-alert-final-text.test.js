'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand round 46f (5 Dec): an automation that ran `sleep 32` sent the phone
// "Automation “R5 long run” finished in 53s. / Waiting for sleep 32 to finish." — the alert's line
// was the narration written before the command, not the answer (LONG-OK) written after it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { recordScheduledEvent } = require('../electron/scheduled-run-trace');
const { buildFinishAlert } = require('../electron/run-finish-alert');

const fresh = () => ({ out: '', finalOut: '', toolTraces: [], usedModel: '', autoRouted: null });

test('the trace keeps the text written after the last tool call', () => {
  const s = fresh();
  recordScheduledEvent({ type: 'delta', text: 'Waiting for `sleep 32` to finish.\n' }, s);
  recordScheduledEvent({ type: 'tool', id: 'agy:1', name: 'run_command', args: {} }, s);
  recordScheduledEvent({ type: 'tool', id: 'agy:1', name: 'run_command', args: { CommandLine: 'sleep 32' } }, s); // announced twice
  recordScheduledEvent({ type: 'toolResult', id: 'agy:1', result: '' }, s);
  recordScheduledEvent({ type: 'delta', text: 'LONG-OK\n' }, s);
  assert.strictEqual(s.out, 'Waiting for `sleep 32` to finish.\nLONG-OK\n', 'the saved output is unchanged');
  assert.strictEqual(s.finalOut, 'LONG-OK\n');
  const alert = buildFinishAlert({ title: 'R5 long run', ok: true, elapsedMs: 53000, summary: s.finalOut, source: 'automation' });
  assert.strictEqual(alert.body, 'Automation “R5 long run” finished in 53s.\nLONG-OK');
});

test('a run with no tool call keeps its whole reply as the final text', () => {
  const s = fresh();
  recordScheduledEvent({ type: 'delta', text: 'PUSH-OK n1\n' }, s);
  assert.strictEqual(s.finalOut, 'PUSH-OK n1\n');
});

test('the automation runner sends the final text, falling back to the whole output', () => {
  const rt = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8');
  assert.match(rt, /const trace = \{ out: '', finalOut: '', toolTraces: \[\]/);
  assert.match(rt, /afterAutomationRun\(\{ task, ok, elapsedMs: completedAt - startedAt, output: \(trace\.finalOut && trace\.finalOut\.trim\(\)\) \? trace\.finalOut : out,/);
});
