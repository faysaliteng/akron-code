'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46t (5 Dec 2026): the suite failed on a clean machine with an empty HOME, because some tests
// read the owner's real home (signed-in CLIs, ~/.autobot, a home folder outside the temp folders).
// scripts/run-tests.js now gives every test process its own temp home and passes the real one in
// AKRON_REAL_HOME; this guard fails the run if any of that leaks back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const realHome = process.env.AKRON_REAL_HOME || '';
const kept = process.env.AKRON_TEST_KEEP_HOME === '1';
const same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const inside = (p, dir) => {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
function passwdHome() {
  try { return os.userInfo().homedir || ''; } catch (_) { return ''; }
}

test('the runner seals the home folder: no test sees the real home as its own', { skip: !realHome ? 'run through npm test (scripts/run-tests.js)' : kept ? 'AKRON_TEST_KEEP_HOME=1 keeps the real HOME on purpose' : false }, () => {
  const home = os.homedir();
  assert.ok(!same(home, realHome), `os.homedir() is the real home (${home})`);
  const pw = passwdHome();
  if (pw) assert.ok(!same(home, pw), `os.homedir() is the account's home from the user database (${pw})`);
  for (const k of ['HOME', 'USERPROFILE']) {
    if (process.env[k]) assert.ok(same(process.env[k], home), `${k} points at the temp home, not ${process.env[k]}`);
  }
  const temp = path.dirname(os.tmpdir()); // the run has a temp folder of its own (akt-…) beside the sealed home
  assert.ok(inside(home, temp) || inside(fs.realpathSync(home), fs.realpathSync(temp)), `the test home lives in the temp folder (${home})`);
  assert.ok(fs.statSync(home).isDirectory());
});

test('every per-user folder a CLI or Akron reads points into the temp home', { skip: !realHome ? 'run through npm test (scripts/run-tests.js)' : kept ? 'AKRON_TEST_KEEP_HOME=1 keeps the real HOME on purpose' : false }, () => {
  const home = os.homedir();
  const keys = ['AUTOBOT_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME'];
  if (process.platform === 'win32') keys.push('APPDATA', 'LOCALAPPDATA');
  for (const k of keys) {
    const v = process.env[k];
    assert.ok(v, `${k} is set`);
    assert.ok(inside(v, home), `${k}=${v} is inside the temp home`);
    assert.ok(!inside(v, realHome) || inside(realHome, home), `${k}=${v} is not in the real home`);
  }
  assert.ok(!process.env.GIT_CONFIG_GLOBAL, 'git reads no global config from outside');
  assert.ok(process.env.GIT_AUTHOR_NAME && process.env.GIT_COMMITTER_EMAIL, 'git commits work without a ~/.gitconfig');
});

test('the runner keeps node on PATH, so tests that spawn node need no version-manager shim', { skip: !realHome ? 'run through npm test (scripts/run-tests.js)' : false }, () => {
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const first = String(process.env[pathKey] || '').split(path.delimiter)[0];
  assert.ok(same(first, path.dirname(process.execPath)), `PATH starts with ${path.dirname(process.execPath)}, got ${first}`);
});
