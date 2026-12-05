'use strict';
// Every test file loads this first. It gives the test process a sealed temp home: HOME, USERPROFILE,
// the XDG folders, CLAUDE_CONFIG_DIR, CODEX_HOME, APPDATA and Akron's data folder (AUTOBOT_HOME) all
// point inside one fresh temp folder, so no test can read or write the owner's real files
// (~/.autobot, ~/.claude, ~/.codex, ~/.gitconfig, git accounts).
//
// Through `npm test` (scripts/run-tests.js) the runner has already sealed the home for the whole run
// (AKRON_TEST=1) and this does nothing. Run directly (`node --test test/x.test.js`) it seals the home
// itself. Why: 5 Dec 13:22, two plan-usage tests run directly overwrote the owner's real
// ~/.autobot/plan-usage.json and read the real ~/.codex, because only the runner sealed the home.
// test/seal-home.test.js fails if a test file does not load this first.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sealedEnv } = require('./sealed-env');

/** Seal this process's home unless the runner already did. Returns the temp root, or '' when already sealed. */
function sealThisProcess() {
  if (process.env.AKRON_TEST) return '';
  const realHome = os.homedir();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-test-direct-')));
  const env = sealedEnv(process.env, { root, realHome });
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
  process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} });
  return root;
}

const sealedRoot = sealThisProcess();

module.exports = { sealThisProcess, sealedRoot };
