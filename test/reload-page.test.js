'use strict';
// A button that reloads the page (sign out, "Reload" after a fault) while the editor holds unsaved text: the editor asked,
// then closed the window instead of reloading it, because only Cmd/Ctrl+R counted as a reload.
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');

test('a reload by a button is told from a closed window', async () => {
  const { reloadPage, isReload } = await import('../src/utils/reloadPage.js');
  let n = 0; const w = { location: { reload: () => { n += 1; } } };
  assert.equal(isReload(0, w), false, 'nobody asked for a reload: the window closes');
  reloadPage(w);
  assert.equal(n, 1);
  assert.equal(isReload(0, w), true);
  assert.equal(isReload(0, w, Date.now() + 5000), false, 'an old mark does not count');
  assert.equal(isReload(Date.now(), { location: {} }), true, 'the key still does');
});

test('every reload button of the page goes that way', () => {
  for (const f of [['components', 'sidebar', 'AccountMenu.jsx'], ['components', 'statusbar', 'SidebarFoot.jsx'], ['components', 'common', 'ErrorBoundary.jsx']]) {
    assert.match(read(...f), /reloadPage\(\)/, f.join('/')); assert.doesNotMatch(read(...f), /location\.reload\(/, f.join('/'));
  }
  assert.match(read('ide', 'IdeWorkbench.jsx'), /const reloading = isReload\(reloadKeyAtRef\.current\);[^]*if \(reloading\) window\.location\.reload\(\);/);
});
