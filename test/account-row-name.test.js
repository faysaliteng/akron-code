'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 103 (found 5 Dec 01:40 while preparing item 92's recordings): the sidebar's account row read
// "Jdoe · Akron 1.7.46" (the Mac's login name), although the app was signed in as "Test User". A shared
// screenshot or screen recording showed the computer's user name. The row now names the signed-in account.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const out = esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src/components/sidebar/AccountMenu.jsx')],
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', logLevel: 'silent',
  external: ['react', 'react/jsx-runtime', 'react-dom'],
});
const mod = { exports: {} };
// eslint-disable-next-line no-new-func
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { accountNameFor } = mod.exports;

test('item 103: signed in, the row shows the account name, not the login name', () => {
  assert.strictEqual(accountNameFor({ email: 'test@example.com', name: 'Test User' }, 'jdoe'), 'Test User');
  assert.strictEqual(accountNameFor({ email: 'maya.k@example.com', name: '  ' }, 'jdoe'), 'Maya.k');
  assert.strictEqual(accountNameFor({ email: 'x@example.com', name: '' }, ''), 'X');
});

test('item 103: signed out (no sign-in in this build), the login name or "Akron Code"', () => {
  assert.strictEqual(accountNameFor(null, 'jdoe'), 'Jdoe');
  assert.strictEqual(accountNameFor(null, ''), 'Akron Code');
  assert.strictEqual(accountNameFor({ email: '' }, ''), 'Akron Code');
});

test('item 103: the row waits for the account check before it falls back to the login name', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/sidebar/AccountMenu.jsx'), 'utf8');
  assert.match(src, /const name = accountNameFor\(acct, acctChecked \? who\.name : ''\);/);
  assert.doesNotMatch(src, /const name = who\.name \?/);
});

// F1 (hand test 5 Dec 01:50): with the row fixed, the open menu's head still read the login name.
test('item 103 F1: the menu head shows the same name as the row, never the login name itself', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/sidebar/AccountMenu.jsx'), 'utf8');
  assert.match(src, /<div className="account-menu-head">\{name\}<\/div>/);
  assert.doesNotMatch(src, /\{who\.name \|\| 'Akron Code'\}/);
  // The login name reaches the page only through accountNameFor.
  assert.strictEqual((src.match(/who\.name/g) || []).length, 1);
});
