'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert');
const { issueUrl } = require('../electron/report-problem');

test('Report a Problem opens akroncode.dev/contact pre-filled with version, OS and recent errors', () => {
  const u = new URL(issueUrl({ version: '1.7.4', platform: 'darwin', arch: 'arm64', osRelease: '27.2.0', errors: ['llm/rate-limit: model-a -> model-b'] }));
  assert.strictEqual(u.origin + u.pathname, 'https://akroncode.dev/contact');
  assert.strictEqual(u.searchParams.get('title'), '[1.7.4] ');
  const body = u.searchParams.get('body');
  assert.match(body, /Akron Code 1\.7\.4/);
  assert.match(body, /darwin arm64 \(27\.2\.0\)/);
  assert.match(body, /llm\/rate-limit: model-a -> model-b/);
  assert.match(body, /no prompts, code or keys/);
});

test('error lines are scrubbed of keys, home paths and emails before they reach the issue', () => {
  const { scrub } = require('../electron/report-problem');
  const out = scrub('failed at /Users/alice/proj/a.js with sk-abcdefghijklmnop for bob@example.com (C:\\Users\\bob\\x)');
  assert.doesNotMatch(out, /alice|abcdefghijklmnop|bob@example\.com|\\Users\\bob/);
  assert.match(out, /~\/proj\/a\.js/);
  assert.match(out, /\[key\]/);
  assert.match(out, /\[email\]/);
});
