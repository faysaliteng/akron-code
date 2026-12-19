'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// electron/keychain-home.js: a CLI sign-in stops when HOME has no macOS login keychain
// (owner report 5 Dec 18:35: "Keychain Not Found" boxes in a test copy of Akron).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { keychainProblem } = require('../electron/keychain-home');

test('a home with a login keychain is fine', () => {
  const home = '/Users/someone';
  const want = path.join(home, 'Library', 'Keychains', 'login.keychain-db');
  assert.equal(keychainProblem({ platform: 'darwin', home, existsSync: (p) => p === want }), null);
});

test('a test home without a keychain stops the sign-in with a reason', () => {
  const r = keychainProblem({ platform: 'darwin', home: '/tmp/sealed-home', existsSync: () => false });
  assert.match(r, /no macOS login keychain/);
  assert.match(r, /\/tmp\/sealed-home/);
  assert.match(r, /normal Akron Code/);
});

test('other systems and a missing HOME', () => {
  assert.equal(keychainProblem({ platform: 'linux', home: '/x', existsSync: () => false }), null);
  assert.equal(keychainProblem({ platform: 'win32', home: '', existsSync: () => false }), null);
  assert.match(keychainProblem({ platform: 'darwin', home: '', existsSync: () => false }), /no home folder/);
});
