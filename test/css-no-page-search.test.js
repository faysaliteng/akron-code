'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A rule of the form `.app:has(.x)` makes WebKit go through every element of the page at every letter that is typed, also of a
// long chat beside the editor. With `>` it looks at the children only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const WHOLE = /(?:^|[\s>+~,(])(?::root|html|body|#root|\.app|\.layout|\.main|\.main-split|\.main-content|\.ide-workbench|\.ide-agent-dock|\.ide-dock-body|\.chat)(?![\w-])[^\s>+~,{]*?:has\((?!\s*>)/;
const slow = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '').split(/[{};]/).filter((x) => WHOLE.test(x)).map((x) => x.trim());

test('the check knows a rule that searches the whole page', () => {
  assert.equal(slow('.app:has(.x) .y { top: 0 }').length, 1);
  assert.equal(slow(':root:not(.a) .app:has(.x) .y { top: 0 }').length, 1);
  assert.equal(slow('.main:has(> .main-split > .session-pane) { top: 0 } .composer-foot:has(.x) { top: 0 }').length, 0);
});

test('no rule makes the browser search the whole page at every letter', () => {
  const files = fs.readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith('.css'));
  assert.ok(files.length > 5);
  assert.deepEqual(files.flatMap((f) => slow(fs.readFileSync(path.join(SRC, f), 'utf8')).map((x) => `${f}: ${x}`)), []);
});

test('the settings are a child of .app and the side pane one of .main-split, as those rules need it', () => {
  const app = fs.readFileSync(path.join(SRC, 'App.jsx'), 'utf8');
  const at = (x) => { const line = app.split('\n').find((l) => l.includes(x)); return line.length - line.trimStart().length; };
  assert.equal(at('className="app"') - 2 + 2, at('{showSettings && ('), 'nothing is wrapped around the settings');
  assert.match(fs.readFileSync(path.join(SRC, 'components', 'settings', 'SettingsModalBody.jsx'), 'utf8'), /return \(\s*(?:<>\s*)?<div className="modal-overlay settings-fullscreen"/);
});

test('the messages are a layer group of their own, and what lies over the window is not drawn inside them', () => {
  assert.match(fs.readFileSync(path.join(SRC, 'styles', 'app-1-base.css'), 'utf8'), /\n\.chat \{[^}]*isolation: isolate; \}/);
  assert.match(fs.readFileSync(path.join(SRC, 'components', 'MediaDocCard.jsx'), 'utf8'), /createPortal\(\s*<div className="media-doc-lightbox"/);
});
