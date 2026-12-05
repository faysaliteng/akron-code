'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The side browser reloads the page when a file beside it changes (2 Dec 2026:
// it opened when index.html was written and kept showing the page without its
// style.css and main.js until the agent reloaded it itself).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('an edit next to the previewed page sends a debounced reload of the same URL', () => {
  const src = read('electron/cli-runner.js');
  assert.match(src, /if \(!e\.isError && lastPreviewUrl && lastPreview && \/\\\.\(css\|m\?js\|html\?\|svg\|json\)\$\/i\.test\(edited\)\n\s+&& path\.dirname\(edited\)\.startsWith\(path\.dirname\(lastPreview\)\)\)/);
  assert.match(src, /emit\(\{ type: 'preview', url: lastPreviewUrl, reload: true \}\)/);
  assert.match(src, /setTimeout\(\(\) => \{ previewReloadTimer = null;/);
});

test('a reload refreshes the pane without switching panes', () => {
  assert.match(read('src/hooks/useAutobotEventStream.js'), /openPreview\(evt\.url, \{ newTab: !!evt\.newTab, reload: !!evt\.reload \}\)/);
  assert.match(read('src/App.jsx'), /if \(opts && opts\.reload\) return; \/\/ a file beside the page changed/);
});
