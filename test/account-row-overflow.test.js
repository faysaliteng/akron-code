'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner's screenshot, Windows 11, 1.7.49 (5 Dec 13:43): with a long account name the sidebar's account row ran
// past the sidebar, and "· Akron 1.7.49" with its caret sat over the chat. The row and its button now shrink
// (min-width: 0) and only the name is cut with an ellipsis.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('the account row shrinks with the sidebar and cuts only the name', () => {
  const css = read('src', 'styles', 'app-4-team-ide.css');
  assert.match(css, /\.account-menu \{ position: relative; display: flex; align-items: center; gap: 4px; min-width: 0; \}/);
  assert.match(css, /\.account-menu \.sidebar-settings-btn \{ flex: 1; min-width: 0; \}/);
  assert.match(css, /\.account-name \{ flex: 1; min-width: 0; display: flex; overflow: hidden; white-space: nowrap;/);
  assert.match(css, /\.account-who \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; \}/);
  assert.match(css, /\.account-plan \{ flex: 0 0 auto;/);
  assert.match(css, /\.account-caret \{ flex: 0 0 auto;/);
  const jsx = read('src', 'components', 'sidebar', 'AccountMenu.jsx');
  assert.match(jsx, /<span className="account-who">\{name\}<\/span><span className="account-plan"> · Akron/);
  // The collapsed sidebar still hides the label.
  assert.match(read('src', 'styles', 'app-1-base.css'), /\.sidebar\.collapsed \.account-name,/);
});
