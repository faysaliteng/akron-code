'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 3 Dec 00:18 (screenshot): the Mission Control "$1.68 Saved vs. Single-Vendor" badge wrapped into a
// four-line oval; "we have more like this in Settings". Badges, statuses and counts stay on one line.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('the shared rule keeps every badge on one line and is loaded by the app', () => {
  const css = read('src', 'styles', 'one-line-badges.css');
  assert.match(css, /white-space: nowrap;\n\s+flex: none;/);
  for (const c of ['mc-saved-pill', 'mc-health-pill', 'settings-nav-pill', 'deepseek-source-badge', 'deepseek-status-pill', 'orch-paid-badge', 'cust-scope-badge', 'compliance-badge', 'about-badge', 'model-pill', 'prj-badge', 'tm-badge']) {
    assert.ok(css.includes('.' + c + ','), c);
  }
  assert.match(read('src', 'App.jsx'), /import '\.\/styles\/one-line-badges\.css';/);
});

test('Mission Control: the badge itself and its header', () => {
  const css = read('src', 'styles', 'emerald-carbon.css');
  assert.match(css, /\.mc-saved-pill \{[\s\S]*?white-space: nowrap;[\s\S]*?\}/);
  assert.match(css, /\.mc-panel > \.panel-head \{ flex-wrap: wrap;/);
});

test('Project & Budget: the demoted badge is short, with the path in its hover, so names keep their room', () => {
  const src = read('src', 'components', 'settings', 'ProjectSettingsPanel.jsx');
  assert.match(src, /<span className="token-badge-demoted" title=\{`Loaded only when needed, from \$\{it\.mentionRef\}`\}>by path<\/span>/);
  assert.ok(!src.includes('demoted → {it.mentionRef}'), 'no full path inside the badge');
});
