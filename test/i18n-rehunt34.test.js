'use strict';
require('./helpers/seal-home');
// Re-hunt 34: switching between two non-English languages (fr -> ar) left the UI in the old language, because the old
// dictionary stayed active while the new one loaded and the DOM observer re-translated the restored English text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('setUiLocale drops the old dictionary before loading the next one', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n-dom.js'), 'utf8');
  const body = src.slice(src.indexOf('export async function setUiLocale'));
  const restore = body.indexOf('restoreAll();');
  const clear = body.indexOf('dict = null;', restore);
  const load = body.indexOf('await load()');
  assert.ok(restore > 0 && clear > restore && clear < load, 'dict is cleared after restoreAll and before the next language loads');
});
