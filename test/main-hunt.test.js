'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: every page in the default session got every permission (an agent-made
// artifact could read the clipboard); an akron:// link with no window open did nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');

test('only the app pages get permissions; other pages get the harmless ones', () => {
  const m = src.match(/const isAppUrl = (\(url\) => .*);\n/);
  assert.ok(m, 'isAppUrl present');
  const devOrigin = 'http://localhost:5173'; // eslint-disable-line no-unused-vars -- read by the eval below
  const isAppUrl = eval(m[1]); // eslint-disable-line no-eval
  assert.equal(isAppUrl('file:///Applications/Akron%20Code.app/index.html'), true);
  assert.equal(isAppUrl('http://localhost:5173/'), true, 'the dev server');
  assert.equal(isAppUrl('http://localhost:3000/'), false, 'a project dev server shown in a preview is a web page (hunt 45)');
  assert.equal(isAppUrl('data:text/html,<script>navigator.clipboard.readText()</script>'), false);
  assert.equal(isAppUrl('https://evil.example/'), false);
  assert.equal(isAppUrl('http://localhost.evil.example/'), false);
  assert.doesNotMatch(src, /\n\s+cb\(true\);\n\s+\}\);/);
  assert.match(src, /ANY_PAGE = new Set\(\['clipboard-sanitized-write', 'fullscreen', 'pointerLock'\]\)/);
});

test('a deep link with no window opens one', () => {
  assert.match(src, /pendingDeepLink = url; if \(!win && app\.isReady\(\)\) focusMainWindow\(\); return;/);
});
