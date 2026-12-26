require('./helpers/seal-home');
// Owner, 12 Dec 2026: "claude like or codex like clear output, not like fancy boxes" + "keep the theme and background".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'plain-output.css'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');

test('plain output removes the boxes around tool steps, progress, summary and suggestions', () => {
  for (const c of ['.toolgroup', '.toolcard', '.live-tool-card', '.prompt-summary', '.prompt-suggestion']) assert.ok(css.includes(c), c);
  assert.match(css, /\.toolgroup-count \{ display: none; \}/);
  assert.ok(!/\.live-tool-preview \{[^}]*display: none/.test(css), 'what a running command prints can be opened');
});

test('it keeps the theme and background: no colour variables, backgrounds of the app or patterns are changed', () => {
  assert.ok(!/--bg-\d+\s*:/.test(css), 'no colour tokens redefined');
  assert.ok(!/\.app[^{]*\{[^}]*background(-image)?\s*:\s*(?!none)/.test(css.replace(/\.app:not\(\[data-output="boxed"\]\) \.(msg|prompt)[^{]*\{[^}]*\}/g, '')), 'app background untouched');
  assert.ok(!css.includes('data-surface') && !css.includes('data-bg-pattern'));
});

test('"Boxed Tool Cards" brings the old look back', () => {
  assert.match(app, /data-output=\{settings\.boxedOutput \? 'boxed' : 'plain'\}/);
  assert.ok(css.split('{').filter((s) => s.includes('.app')).every((s) => s.includes(':not([data-output="boxed"])')));
});

// Owner, 13 Dec 2026: "this is not freaking clean answer like opencode" (a qwen turn read as pills).
test('clean answers: thinking is a muted line with no pill or preview, failures and file names are quiet text', () => {
  assert.match(css, /\.msg \.think-head \{[^}]*background: none !important;[^}]*border: 0 !important;/);
  assert.match(css, /\.msg \.think-preview \{ display: none; \}/);
  assert.match(css, /\.msg \.toolgroup-blocked \{[^}]*background: none !important;/);
  assert.match(css, /\.msg \.md \.md-file-chip \{[^}]*border: 0;/);
  assert.match(css, /\.msg \.md code,[\s\S]*?font-variant-ligatures: none;/);
});

test('clean answers: "+5 −0" shows only the changed side, and a plain text block has no "text" label', () => {
  const views = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.match(views, /\{added \? <span className="delta-add">\+\{added\}<\/span> : null\}/);
  assert.match(views, /\{removed \? <span className="delta-del">−\{removed\}<\/span> : null\}/);
  const helpers = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.match(helpers, /const langLabel = \/\^\(\|text\|plain\|plaintext\|txt\|output\|console\)\$\/i/);
  assert.match(helpers, /<span class="codeblock-lang">\$\{langLabel\}<\/span>/);
});

test('clean answers: the files-changed bar drops a zero side too', () => {
  const lp = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'LiveProgress.jsx'), 'utf8');
  assert.match(lp, /\{summary\.totalRemoved > 0 \? <span className="delta-del">−\{summary\.totalRemoved\}<\/span> : null\}/);
});

// Owner, 13 Dec 2026: the stacked Thought and tool lines had too little, uneven gap. The Thought
// head and the tool-group head share the same roomier row padding, and their blocks share one margin.
test('clean answers: Thought and tool rows keep an even, unhurried vertical rhythm', () => {
  assert.match(css, /\.msg \.think-head \{[^}]*padding: 5px 0 !important;/);
  assert.match(css, /\.msg \.toolgroup-head,\s*\.app:not\(\[data-output="boxed"\]\) \.msg \.toolcard-head \{[^}]*padding: 5px 0 !important;/);
  assert.match(css, /\.msg \.thinkblock \{ margin: 5px 0 !important; \}/);
  assert.match(css, /\.msg \.tools \{ margin: 5px 0; gap: 2px; \}/);
});
