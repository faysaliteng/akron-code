'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 9 Dec 2026: a provider added while Akron is open (FableAI) did not appear in the chat
// model picker until a restart: the picker loaded custom providers only once, on mount.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const bar = fs.readFileSync(path.join(__dirname, '../src/components/chat/InputBarView.jsx'), 'utf8');
const pop = fs.readFileSync(path.join(__dirname, '../src/components/chat/ModelPickerPopover.jsx'), 'utf8');
test('custom providers reload each time the picker opens', () => {
  assert.match(bar, /loadPaidProviders\(\);\s*\}, \[loadPaidProviders, modelMenuOpen\]\)/);
});
test('the picker Refresh button reloads custom providers too', () => {
  assert.match(bar, /loadPaidProviders=\{loadPaidProviders\}/);
  assert.match(pop, /^\s+loadPaidProviders,$/m);
  assert.match(pop, /if \(loadPaidProviders\) await loadPaidProviders\(\);/);
});
