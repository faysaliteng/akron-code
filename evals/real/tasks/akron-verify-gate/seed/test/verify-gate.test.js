const test = require('node:test');
const assert = require('node:assert/strict');
const { problemsInChangedFiles } = require('../lib/verify-gate.js');

test('an absolute path in a failed check is reported', () => {
  const res = { ok: false, checks: [{ name: 'tsc', ok: false, output: '/p/src/a.ts(1,1): error TS1: x' }] };
  assert.match(problemsInChangedFiles(res, ['/p/src/a.ts'], '/p'), /error TS1/);
});
