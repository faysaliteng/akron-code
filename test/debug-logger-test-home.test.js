'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A test file run straight with `node --test` has no AUTOBOT_HOME. On 2 Dec 2026
// such a run appended "mock-model" lines to the owner's real debug log. Under
// the Node test runner the logger must never pick the real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

test('without AUTOBOT_HOME, a test run logs to a temp folder, never the real ~/.autobot', () => {
  const prev = process.env.AUTOBOT_HOME;
  delete process.env.AUTOBOT_HOME;
  try {
    assert.ok(process.env.NODE_TEST_CONTEXT, 'running under node --test');
    const log = require('../electron/debug-logger');
    const dir = log.getBaseDir();
    assert.notEqual(dir, path.join(os.homedir(), '.autobot'));
    assert.ok(dir.startsWith(os.tmpdir()) || dir.startsWith('/private' + os.tmpdir()) || dir.includes('akron-test-logs-'), dir);
    assert.ok(!log.logFilePath().startsWith(path.join(os.homedir(), '.autobot')));
  } finally {
    if (prev !== undefined) process.env.AUTOBOT_HOME = prev;
  }
});
