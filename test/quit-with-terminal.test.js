'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Found 3 Dec 2026 while hand-testing item 46u: Quit with an IDE terminal open closed the window
// but left Akron running. The terminal drain in before-quit called app.quit() again from a
// microtask, which Electron runs before the first quit() returns; the first then marked the quit
// cancelled. The second quit must wait for a later turn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
test('Quit with a terminal open really quits: the second quit waits for the first to return', () => {
  const main = read('electron/main.js');
  const body = main.slice(main.indexOf("app.on('before-quit'"), main.indexOf("app.on('will-quit'"));
  assert.match(body, /\.finally\(\(\) => \{ setTimeout\(\(\) => app\.quit\(\), 0\); \}\)/);
  assert.doesNotMatch(body, /\.finally\(\(\) => \{ app\.quit\(\); \}\)/, 'a quit() from a microtask is cancelled by the first quit() and leaves Akron running with no window');
});
