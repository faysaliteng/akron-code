'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 round 9 (5 Dec 2026): after a restart the Agent view's side panel brought back a Document
// preview tab without its file and drew a red "Could not preview Document · No file selected." card.
// A preview with no file is an empty pane: it says "No file selected." plainly, with no error card.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'DocPreviewPane.jsx'), 'utf8');

test('with no file the preview clears its error instead of setting one', () => {
  assert.match(src, /if \(!resolvedPath\) \{\s*setError\(''\);\s*setContent\(''\);\s*return;\s*\}/);
});

test('with no file the pane shows a plain empty state, and the error card only ever shows for a real file', () => {
  assert.match(src, /\{!loading && !resolvedPath && \(\s*<div className="env-empty" data-testid="doc-preview-empty">No file selected\.<\/div>/);
  assert.match(src, /\{!loading && resolvedPath && error && \(/);
  assert.match(src, /\{!loading && resolvedPath && !error && \(mode === 'rendered'/);
});
