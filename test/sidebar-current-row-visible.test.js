'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 5 Dec (1.7.50, round 140): "Show current chat" revealed the ws-test-58 card, but inside the
// open card the current chat had the card's own background, and both chat titles were cut to "In on…".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'workspace-tree.css'), 'utf8');
const jsx = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'sidebar', 'ProjectsSidebar.jsx'), 'utf8');

test('the current chat stands out inside its open branch card', () => {
  const card = css.match(/\.wt-card\.on \{ background: var\(([^)]+)\)/);
  const row = css.match(/\.wt-card\.on \.proj-conv-row\.on \{ background: var\(([^)]+)\)/);
  assert.ok(card && row, 'both rules exist');
  assert.notStrictEqual(row[1], card[1]);
});

test('the title keeps its width and the short model name gives way first; "default" is not shown', () => {
  assert.match(css, /\.proj-conv-row \.conv-title \{ flex: 1 1 auto; min-width: 44px; \}/);
  assert.match(css, /\.proj-conv-row \.conv-model \{\s*flex: 0 1000 auto;/);
  assert.match(jsx, /convModel\(c\) && convModel\(c\) !== 'default' && <span className="conv-model"/);
});
