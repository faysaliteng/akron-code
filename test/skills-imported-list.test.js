'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Settings › Skills & Plugins › Import from GitHub: the imported repositories are listed
// with Remove (there was no way to take one out again, 3 Dec). Remove asks once in the page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the import box lists imported repositories with an in-page Remove', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'LibraryViews.jsx'), 'utf8');
  assert.match(src, /window\.autobot\.listGitPlugins\(\)/);
  assert.match(src, /window\.autobot\.uninstallGitPlugin\(p\.id\)/);
  assert.match(src, /if \(confirmRemove !== p\.id\) \{ setConfirmRemove\(p\.id\); return; \}/, 'the first press only asks');
  assert.match(src, /'Remove: sure\?'/);
  assert.doesNotMatch(src.slice(src.indexOf('const removeImported'), src.indexOf('const removeImported') + 800), /window\.confirm/);
  const preload = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(preload, /listGitPlugins: \(\) => ipcRenderer\.invoke\('autobot:listGitPlugins'\)/);
  assert.match(preload, /uninstallGitPlugin: \(id\) => ipcRenderer\.invoke\('autobot:uninstallGitPlugin', id\)/);
});
