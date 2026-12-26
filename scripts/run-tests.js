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
const keepHome = process.env.AKRON_TEST_KEEP_HOME === '1';

// The environment itself is built in test/helpers/sealed-env.js, which test/helpers/seal-home.js also
// uses when a single test file is run directly (node --test test/x.test.js).
const { sealedEnv } = require('../test/helpers/sealed-env');
// Hunt 53: the marker file proves to test/helpers/seal-home.js that this runner sealed the home; AKRON_TEST=1 alone
// (which a shell can export by accident) no longer makes a directly run test trust the real ~/.autobot.
const MARKER = 'akron-test-sealed.json';
const testEnv = (root) => {
  const env = sealedEnv(process.env, { root, realHome, keepHome });
  const marker = path.join(root, MARKER);
  fs.writeFileSync(marker, JSON.stringify({ sealedAt: new Date().toISOString(), pid: process.pid, root, keepHome, by: 'run-tests' }), { mode: 0o600 });
  env.AKRON_TEST_SEAL = marker;
  return env;
};

// Hunt 57 (24): every test/*.test.{js,cjs,mjs} runs; a *.test.<anything else> file (a .ts, a typo) is a loud failure,
// never a test that silently never ran. The phone app's tests (mobile/test, 4 Dec: one had failed unseen since its
// page changed) run too when that folder is here; a checkout without it is fine.
const TEST_EXTS = ['.js', '.cjs', '.mjs'];
function collectTests(dir, rel) {
  if (!fs.existsSync(dir)) return [];
  const all = fs.readdirSync(dir).filter((f) => /\.test\.[^.]+$/.test(f)).sort();
  const stray = all.filter((f) => !TEST_EXTS.includes(path.extname(f)));
  if (stray.length) {
    console.error(`These test files would never run (only ${TEST_EXTS.join(', ')} are collected): ${stray.map((f) => path.join(rel, f)).join(', ')}`);
    process.exit(2);
  }
  return all.map((f) => path.join(rel, f));
}
module.exports = { collectTests, TEST_EXTS };

if (require.main === module) {
  const files = process.argv.slice(2).length
    ? process.argv.slice(2)
    : collectTests(path.join(__dirname, '..', 'test'), 'test').concat(collectTests(path.join(__dirname, '..', 'swoopdive', 'test'), path.join('swoopdive', 'test'))).concat(collectTests(path.join(__dirname, '..', 'mobile', 'test'), path.join('mobile', 'test')));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-test-')));
  // The tests make thousands of temp folders, and what a test leaves behind stayed on the disk for good (26 Dec 2026: 123,000
  // entries, 9.6 GB). So the run has a temp folder of its own, with a short name because of the length limit of sockets.
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akt-')));
  const r = spawnSync(process.execPath, ['--test', '--test-concurrency=4', ...files], {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit',
    env: { ...testEnv(root), TMPDIR: tmp, TMP: tmp, TEMP: tmp },
  });
  for (const d of [root, tmp]) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch (_) {} }
  process.exit(r.status == null ? 1 : r.status);
}
