'use strict';
require('./helpers/seal-home');
// Owner, 7 Dec 2026 ("why mac storage is low?"): 32 GB of Chrome code_sign_clone copies and an
// orphan Chrome were left by the showcase capture scripts, which killed Chrome and exited at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'scripts', 'showcase');

test('every showcase script that starts Chrome guards it and closes it cleanly', () => {
  const users = fs.readdirSync(DIR).filter((f) => f.endsWith('.mjs') && /Google Chrome\.app/.test(fs.readFileSync(path.join(DIR, f), 'utf8')));
  assert.ok(users.length >= 3, users.join(','));
  for (const f of users) {
    const src = fs.readFileSync(path.join(DIR, f), 'utf8');
    assert.match(src, /const chrome = guardChrome\(spawn\(/, f);
    assert.match(src, /await closeChrome\(\{ call, ws, chrome, dir/, f);
    assert.ok(!/chrome\.kill\(/.test(src), `${f}: no bare chrome.kill()`);
  }
});

test('closeChrome asks Chrome to quit, waits for it, and only then removes the profile', () => {
  const all = fs.readFileSync(path.join(DIR, 'chrome-close.mjs'), 'utf8');
  const src = all.slice(all.indexOf('export async function closeChrome'));
  const order = ["call('Browser.close')", 'await waitExit(8000)', "chrome.kill('SIGTERM')", "chrome.kill('SIGKILL')", 'fs.rmSync(dir'];
  let at = -1;
  for (const s of order) { const i = src.indexOf(s); assert.ok(i > at, s); at = i; }
});
