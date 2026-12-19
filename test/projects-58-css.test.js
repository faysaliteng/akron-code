'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 58, hand test 5 Dec: in the installed 1.7.47 the New workspace panel's "Branch name" box was ~200 px tall.
// `.nws .prj-fields input { flex: 1 1 200px }` also hit the column layout (.prj-fields.col), where a flex basis is a height.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('58: the branch-name field in a column layout is not given a 200px flex basis', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'projects-58.css'), 'utf8');
  assert.doesNotMatch(css, /^\.nws \.prj-fields input \{ flex: 1 1 200px; \}/m, 'the basis must not reach .prj-fields.col');
  assert.match(css, /\.nws \.prj-fields\.col input \{ flex: none; \}/);
});

test('57k: the worktree list does not clip the open safety-check panel', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'agent-hub.css'), 'utf8');
  assert.match(css, /\.oc-group:has\(\.wt-check\) \{ overflow: visible; \}/);
});

test('57a: Mission Control keeps all five lanes in one row, so Idle is never pushed under Done', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'workspace-panels.css'), 'utf8');
  const { LANES_COUNT } = { LANES_COUNT: 5 };
  assert.match(css, new RegExp(`\\.sb-lanes \\{[^}]*grid-template-columns: repeat\\(${LANES_COUNT}, minmax\\(180px, 1fr\\)\\)[^}]*overflow-x: auto`));
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'sessionBoard.js'), 'utf8');
  assert.equal((src.match(/\{ id: '(blocked|working|review|done|idle)', label:/g) || []).length, LANES_COUNT, 'the CSS column count follows LANES');
});
