#!/usr/bin/env node
// Runs the unit tests in a sealed home: a fresh temp folder stands in for the user's home
// (HOME, USERPROFILE, the XDG folders, CLAUDE_CONFIG_DIR, CODEX_HOME, APPDATA...) and Akron's data
// folder (AUTOBOT_HOME) lives inside it. So no test can read or write the owner's real files
// (~/.autobot secrets, logs and settings, ~/.claude, ~/.codex, ~/.gitconfig, git accounts), and the
// suite behaves the same on this Mac as on a clean CI machine with an empty HOME (item 46t).
// Tests that need their own folder still set AUTOBOT_HOME or HOME themselves.
//
// AKRON_TEST_KEEP_HOME=1 keeps the real HOME (only AUTOBOT_HOME is moved), for debugging.
// The real home is passed on as AKRON_REAL_HOME so test/test-home-isolation.test.js can check
// that no test process sees it as its home.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const realHome = os.homedir();
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-test-')));
const keepHome = process.env.AKRON_TEST_KEEP_HOME === '1';

// The environment itself is built in test/helpers/sealed-env.js, which test/helpers/seal-home.js also
// uses when a single test file is run directly (node --test test/x.test.js).
const { sealedEnv } = require('../test/helpers/sealed-env');
// Hunt 53: the marker file proves to test/helpers/seal-home.js that this runner sealed the home; AKRON_TEST=1 alone
// (which a shell can export by accident) no longer makes a directly run test trust the real ~/.autobot.
const MARKER = 'akron-test-sealed.json';
const testEnv = () => {
  const env = sealedEnv(process.env, { root, realHome, keepHome });
  const marker = path.join(root, MARKER);
  fs.writeFileSync(marker, JSON.stringify({ sealedAt: new Date().toISOString(), pid: process.pid, root, keepHome, by: 'run-tests' }), { mode: 0o600 });
  env.AKRON_TEST_SEAL = marker;
  return env;
};

const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : fs.readdirSync(path.join(__dirname, '..', 'test')).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join('test', f))
    // The phone app's own tests (4 Dec: one had failed unseen since its page changed).
    .concat(fs.readdirSync(path.join(__dirname, '..', 'mobile', 'test')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => path.join('mobile', 'test', f)));

const r = spawnSync(process.execPath, ['--test', '--test-concurrency=4', ...files], {
  cwd: path.join(__dirname, '..'),
  stdio: 'inherit',
  env: testEnv(),
});
try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
process.exit(r.status == null ? 1 : r.status);
