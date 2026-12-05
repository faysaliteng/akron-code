'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Scripted rounds 46f on the installed 1.7.52 code (5 Dec):
// - round 10: an automation that started a sub-agent sent the phone
//   "Sub-agent (mock) here: I looked at the task and it is done. Nothing else to report.Done (mock model)…",
//   because the sub-agent's own words (deltas tagged `subagent`) were added to the run's answer;
// - round 27: a reply that named "/Users/someone/secret-project/src/app.js" sent that full path to the
//   push service, though the alert promises no paths.
const test = require('node:test');
const assert = require('node:assert');
const { recordScheduledEvent } = require('../electron/scheduled-run-trace');
const { firstLine, buildFinishAlert } = require('../electron/run-finish-alert');

const fresh = () => ({ out: '', finalOut: '', toolTraces: [], usedModel: '', autoRouted: null });

test('a sub-agent\'s words are not part of the automation\'s answer or its finished line', () => {
  const s = fresh();
  recordScheduledEvent({ type: 'tool', id: 'c1', name: 'Task', args: { description: 'Review' } }, s);
  recordScheduledEvent({ type: 'delta', text: 'Sub-agent (mock) here: I looked at the task', subagent: 'Mock sub-agent' }, s);
  recordScheduledEvent({ type: 'delta', text: ' and it is done.', subagent: 'Mock sub-agent' }, s);
  recordScheduledEvent({ type: 'toolResult', id: 'c1', name: 'Task', result: 'Sub-agent (mock) here: …' }, s);
  recordScheduledEvent({ type: 'delta', text: 'Done. The Task step finished.' }, s);
  assert.strictEqual(s.out, 'Done. The Task step finished.');
  assert.strictEqual(s.finalOut, 'Done. The Task step finished.');
  const a = buildFinishAlert({ title: 'Nightly', ok: true, elapsedMs: 9000, summary: s.finalOut, source: 'automation' });
  assert.strictEqual(a.body, 'Automation “Nightly” finished in 9s.\nDone. The Task step finished.');
});

test('a sub-agent\'s tool call (Swarm worker, background agent) does not wipe the run\'s own answer', () => {
  const s = fresh();
  recordScheduledEvent({ type: 'delta', text: 'All 3 parts are merged.' }, s);
  recordScheduledEvent({ type: 'tool', id: 'w9', name: 'Bash', args: { command: 'npm test' }, subagent: 'worker-2' }, s);
  assert.strictEqual(s.finalOut, 'All 3 parts are merged.');
  assert.strictEqual(s.toolTraces.length, 1, 'the call is still listed among the run\'s tools');
  recordScheduledEvent({ type: 'tool', id: 'm1', name: 'Read', args: { file_path: 'a.txt' } }, s);
  assert.strictEqual(s.finalOut, '', 'the run\'s own tool call still starts a new final text');
});

test('the finished line keeps only the file name of a full path', () => {
  assert.strictEqual(
    firstLine('## **Done**: I fixed [the bug](https://example.com/x) in /Users/someone/secret-project/src/app.js and ran `npm test`.'),
    'Done: I fixed the bug in app.js and ran npm test.',
  );
  assert.strictEqual(firstLine('Saved to ~/projects/acme/report.pdf'), 'Saved to report.pdf');
  assert.strictEqual(firstLine('Wrote C:\\Users\\Ann\\work\\notes.md (2 KB)'), 'Wrote notes.md (2 KB)');
  assert.strictEqual(firstLine('Built "/home/ann/app/dist/" ok'), 'Built "dist/" ok');
  assert.strictEqual(firstLine('Edited `/srv/site/index.html`'), 'Edited index.html');
});

test('ordinary words with slashes and relative paths are left alone', () => {
  assert.strictEqual(firstLine('Tests pass and/or skip: 12/12 in src/app.test.js'), 'Tests pass and/or skip: 12/12 in src/app.test.js');
  assert.strictEqual(firstLine('Root folder / is fine'), 'Root folder / is fine');
});
