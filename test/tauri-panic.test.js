'use strict';
require('./helpers/seal-home');
// 27 December 2026: a build with panic = "abort" cannot catch an exception of macOS. wry's answer to a page that has just been
// loaded again throws one ("already stopped"), and the whole app ended. page-proof.js "answers" does it for real.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('the released app can catch what the system throws', () => {
  const t = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'Cargo.toml'), 'utf8');
  assert.match(t.slice(t.indexOf('[profile.release]')), /^panic = "unwind"$/m); assert.doesNotMatch(t, /^panic = "abort"/m);
});
