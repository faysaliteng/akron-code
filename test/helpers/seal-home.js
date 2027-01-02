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
//
// Hunt 53: AKRON_TEST=1 alone is no proof of a sealed home. `export AKRON_TEST=1` in a shell made a directly run
// test skip the seal and use the real ~/.autobot (the 5 Dec data-loss scenario again). The home counts as sealed
// only when the runner's marker file (AKRON_TEST_SEAL, written by scripts/run-tests.js next to the temp home) exists,
// Akron's data folder is set and is not the real ~/.autobot, and (unless AKRON_TEST_KEEP_HOME=1 kept the real HOME
// on purpose) HOME is not the real home. Otherwise this seals the process anyway.
require('./no-ai'); // and none finds or starts an AI program of the person who runs it
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sealedEnv } = require('./sealed-env');

const MARKER = 'akron-test-sealed.json';

/** The account's real home from the OS (not from $HOME, which a sealed process has changed). */
function realHomeDir() {
  try { const h = os.userInfo().homedir; if (h) return h; } catch (_) {}
  return process.env.AKRON_REAL_HOME || os.homedir();
}

// Hunt 57 (23): paths are compared as the file system sees them: through symlinks (/var → /private/var on a Mac, a
// linked home) and without case on the case-insensitive file systems of macOS and Windows. Otherwise the real
// ~/.autobot written as ~/.AUTOBOT or through a link counted as "not the real folder".
const FOLD = process.platform === 'darwin' || process.platform === 'win32';
function canonical(p) {
  let r;
  try { r = fs.realpathSync(p); } catch (_) { r = path.resolve(p); }
  return FOLD ? r.toLowerCase() : r;
}
const same = (a, b) => canonical(a) === canonical(b);
/** True when `child` is `parent` or inside it (canonical paths). */
function within(child, parent) {
  const c = canonical(child); const p = canonical(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

/** True only when the environment proves that a runner sealed this process's home. */
function isSealed(env = process.env, realHome = realHomeDir()) {
  if (env.AKRON_TEST !== '1') return false;
  const marker = env.AKRON_TEST_SEAL;
  if (!marker || !path.isAbsolute(marker) || path.basename(marker) !== MARKER) return false;
  try { if (!fs.statSync(marker).isFile()) return false; } catch (_) { return false; }
  const data = env.AUTOBOT_HOME;
  if (!data || same(data, path.join(realHome, '.autobot')) || same(data, realHome)) return false;
  // Hunt 57 (23): the marker proves a seal only for the data folder it was written for. The runner writes it next to
  // the temp home (its JSON names that root); AUTOBOT_HOME must be inside that root, or the marker is someone else's.
  let root = path.dirname(marker);
  try { const m = JSON.parse(fs.readFileSync(marker, 'utf8')); if (m && typeof m.root === 'string' && m.root) root = m.root; } catch (_) { /* an unreadable marker: its folder stands for the root */ }
  if (!within(data, root)) return false;
  if (env.AKRON_TEST_KEEP_HOME !== '1') {
    const home = process.platform === 'win32' ? (env.USERPROFILE || env.HOME) : (env.HOME || env.USERPROFILE);
    if (!home || same(home, realHome)) return false;
  }
  return true;
}

/** Writes the marker that tells child test processes the home under `root` is sealed; returns its path. */
function writeMarker(root, extra = {}) {
  const marker = path.join(root, MARKER);
  fs.writeFileSync(marker, JSON.stringify({ sealedAt: new Date().toISOString(), pid: process.pid, root, ...extra }), { mode: 0o600 });
  return marker;
}

/** Seal this process's home unless a runner provably did. Returns the temp root, or '' when already sealed. */
function sealThisProcess() {
  if (isSealed()) return '';
  const realHome = os.homedir();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-test-direct-')));
  const env = sealedEnv(process.env, { root, realHome });
  env.AKRON_TEST_SEAL = writeMarker(root, { by: 'seal-home' });
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
  // A temp folder of its own as well, with a short name (the length limit of sockets): what a test leaves in it goes away with it.
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akt-')));
  Object.assign(process.env, { TMPDIR: tmp, TMP: tmp, TEMP: tmp });
  process.on('exit', () => { for (const d of [root, tmp]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });
  return root;
}

const sealedRoot = sealThisProcess();

module.exports = { MARKER, isSealed, realHomeDir, writeMarker, sealThisProcess, sealedRoot, canonical, within };
