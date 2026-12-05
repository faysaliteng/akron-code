'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 29 (study 02 §9.5): a team worker's final message is its report, with a footer the
// supervisor can read; the board is for real questions; no stall wave re-runs a quiet worker.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const swarm = require('../electron/swarm');

test('the report footer is read back: files, checks, blockers', () => {
  const r = swarm.parseWorkerReport('Built the API.\n\nREPORT\nFiles: src/api.js, src/routes/users.js\nChecks: npm test (12 passed)\nBlockers: none');
  assert.deepEqual(r, { files: ['src/api.js', 'src/routes/users.js'], checks: 'npm test (12 passed)', blockers: '' });
  const b = swarm.parseWorkerReport('Done mostly.\n**REPORT**\n- **Files:** `web/index.html`\n- **Checks:** none\n- **Blockers:** needs the /api/users shape from @api');
  assert.deepEqual(b, { files: ['web/index.html'], checks: '', blockers: 'needs the /api/users shape from @api' });
  assert.equal(swarm.parseWorkerReport('Just text, no footer.'), null);
});

test('the worker prompt: final message is the report; the board only for real questions', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(src, /Your final message is your report to the supervisor \(it is\nall the supervisor reads from you\)/);
  assert.match(src, /REPORT\nFiles: <files you created or changed, or none>\nChecks: <commands or tests you ran and what they showed, or none>\nBlockers: <what is missing or needs another worker, or none>/);
  assert.match(src, /Use it only for a\n  question or decision another worker needs/);
  assert.ok(!/Post ONE short\n  message when you start/.test(src), 'no start/finish posts asked any more');
  assert.ok(!/redo\.set\(r\.name, \{ reason: 'stall' \}\)/.test(src), 'no stall wave');
  assert.match(src, /\.\.\.\(parseWorkerReport\(result\) \? \{ report: parseWorkerReport\(result\) \} : \{\}\)/);
});
