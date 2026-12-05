'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// "In ~/shop, fix …" makes ~/shop the run's folder (electron/workspace.js folderNamedIn).
// Before 2 Dec 2026 only "work in …" counted, so such runs stayed in the chat's previous
// folder: a team's worktrees and lanes never started and the IDE showed the wrong project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { folderNamedIn } = require('../electron/workspace');

test('the everyday "in <folder>" form names the workspace; mentions and shelves do not', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'named-in-'));
  const mk = (rel, file) => { fs.mkdirSync(path.join(home, rel), { recursive: true }); if (file) fs.writeFileSync(path.join(home, rel, file), '{}'); return path.join(home, rel); };
  const proj = mk('shop', 'package.json');
  const deep = mk('evals/lane-demo');
  mk('Downloads'); mk('Desktop'); mk('notes');
  const at = (t) => folderNamedIn(t.replace(/~/g, home), { home });
  assert.equal(at('In ~/shop, fix the failing test.'), proj);
  assert.equal(at('In the folder ~/evals/lane-demo the tests fail: a booking …'), deep);
  assert.equal(at('Use a team for three parts in ~/evals/lane-demo (a Node project with Postgres): 1) …'), deep);
  assert.equal(at('Work in the folder ~/shop and add a page'), proj, 'the old form still works');
  assert.equal(at('put the file in ~/Downloads please'), '');
  assert.equal(at('in ~/Desktop, make a note'), '');
  assert.equal(at('in ~/notes, write a poem'), '', 'a plain folder right under home is not a project');
  assert.equal(at('read the logs in /var/log'), '', 'outside the home folder');
  assert.equal(at('save it in ~/shop/report.txt'), '', 'a file, not a folder');
  fs.rmSync(home, { recursive: true, force: true });
});
