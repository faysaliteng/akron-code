'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Team subtasks all start at once; the Supervisor merges afterwards. On 2 Dec
// 2026 a planned "Final write-up assembly" subtask finished in 84 s while the
// proof attempts it should summarise ran for 25 minutes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sw = require('../electron/swarm');

test('a write-up / merge subtask is folded into the Supervisor\'s synthesis', () => {
  const p = sw.normalizePlan({
    subtasks: [
      { title: 'Literature check: is result B known', prompt: 'a' },
      { title: 'Proof attempt: no divergent trajectories', prompt: 'b' },
      { title: 'Final write-up assembly', prompt: 'Assemble the final write-up from all results' },
      { title: 'Merge the findings into one report', prompt: 'merge them' },
    ],
    synthesis: 'Combine A and B.',
  });
  assert.deepEqual(p.subtasks.map((t) => t.title), ['Literature check: is result B known', 'Proof attempt: no divergent trajectories']);
  assert.match(p.synthesis, /^Combine A and B\.\nAssemble the final write-up from all results\nmerge them$/);
});

test('real work keeps its subtasks, and a plan of only synthesis tasks is left alone', () => {
  const keep = sw.normalizePlan({ subtasks: [{ title: 'Write the report generator module', prompt: 'x' }, { title: 'Final exam timetable page', prompt: 'y' }] });
  assert.equal(keep.subtasks.length, 2, 'a "report" feature or a "Final exam" page is real work');
  const only = sw.normalizePlan({ subtasks: [{ title: 'Final summary', prompt: 'z' }] });
  assert.equal(only.subtasks.length, 1);
});

test('the planning prompt says subtasks cannot wait for each other', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(src, /All subtasks start at the same moment and cannot wait for each other/);
});
