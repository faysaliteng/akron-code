'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 9 Dec 2026: "why the hell i see 2 claude". One CLI is signed in as one account; a probe that
// could not read the name added a generic "Claude CLI" row beside "Claude · max (email)".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'autobot-onecli-'));
const po = require('../electron/provider-oauth');

function fakeBin(out) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autobot-cli-bin-'));
  const f = path.join(dir, 'claude');
  fs.writeFileSync(f, `#!/bin/sh\necho '${out}'\n`, { mode: 0o755 });
  return f;
}
const claudeRows = () => po.listAccounts().filter((a) => a.provider === 'claude').map((a) => a.account).sort();

test('a named CLI probe removes the stale generic row', async () => {
  const generic = fakeBin('Logged in');
  await po.syncCliAccounts('claude', { resolveBin: async () => generic, force: true });
  assert.deepEqual(claudeRows(), ['claude-cli']);
  const named = fakeBin('{"loggedIn":true,"email":"max@example.com","subscriptionType":"max"}');
  await po.syncCliAccounts('claude', { resolveBin: async () => named, force: true });
  assert.deepEqual(claudeRows(), ['max_example.com']);
});

test('a generic probe refreshes the named row instead of adding a second one', async () => {
  const generic = fakeBin('Logged in');
  await po.syncCliAccounts('claude', { resolveBin: async () => generic, force: true });
  assert.deepEqual(claudeRows(), ['max_example.com']);
});
