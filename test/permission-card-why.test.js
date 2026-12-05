'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 26, found in the 3 Dec hand test: Auto-Review's reason reached the Allow card only for the
// generic kind; a command, a read, an edit or an MCP tool showed no reason. Now every kind shows it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('every card kind shows the Auto-Review reason, and the preview stays clean', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'PermissionDock.jsx'), 'utf8');
  assert.match(src, /const m = \/\\s·\\sAuto-Review:\\s\(\[\\s\\S\]\+\)\$\/\.exec/);
  assert.match(src, /why: m\[1\]\.trim\(\), preview: String\(info\.preview\)\.replace/);
  assert.match(src, /data-testid="perm-dock-why"/);
  // The same parsing on sample summaries:
  const re = /\s·\sAuto-Review:\s([\s\S]+)$/;
  assert.equal(re.exec('Read .ssh · Auto-Review: The step reads a key store.')[1], 'The step reads a key store.');
  assert.equal(re.exec('Read src/app.js'), null);
  assert.equal('git push origin main · Auto-Review: not asked'.replace(/\s·\sAuto-Review:\s[\s\S]+$/, ''), 'git push origin main');
});

test('Settings search finds Auto-Review and Always allow everything (found 3 Dec: "Auto-Review" gave no result)', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /id: 'security'[^\n]*keys: '[^']*auto-review auto review always allow everything/);
});
