'use strict';
// Every package test loads this first. It gives the test process a fresh temporary home (HOME, USERPROFILE,
// the XDG folders) and a data folder (AUTOBOT_HOME) inside it, so no test can read or write the real
// ~/.autobot, ~/.config or anything else of the person running it. Inside Akron's repo the suite runner has
// already sealed the process (AKRON_TEST_SEAL points at its marker inside the sealed root); then this is a no-op.
const fs = require('fs');
const os = require('os');
const path = require('path');

function alreadySealed(env = process.env) {
  const marker = env.AKRON_TEST_SEAL;
  if (env.AKRON_TEST !== '1' || !marker || !path.isAbsolute(marker)) return false;
  try { if (!fs.statSync(marker).isFile()) return false; } catch (_) { return false; }
  const data = env.AUTOBOT_HOME;
  if (!data) return false;
  const real = path.join(os.userInfo().homedir, '.autobot');
  try { return fs.realpathSync(data).toLowerCase() !== fs.realpathSync(real).toLowerCase(); } catch (_) { return path.resolve(data) !== path.resolve(real); }
}

function seal() {
  if (alreadySealed()) return '';
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swoopdive-test-')));
  const home = path.join(root, 'home');
  const sub = (...p) => { const d = path.join(home, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, AUTOBOT_HOME: sub('.autobot'), XDG_CONFIG_HOME: sub('.config'), XDG_DATA_HOME: sub('.local', 'share'),
    XDG_STATE_HOME: sub('.local', 'state'), XDG_CACHE_HOME: sub('.cache'), SWOOPDIVE_TEST: '1',
  });
  for (const k of Object.keys(process.env)) if (/(_API_KEY|_TOKEN|_SECRET|_PASSWORD)$/i.test(k)) delete process.env[k];
  process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} });
  return root;
}

const sealedRoot = seal();
require('./no-ai'); // and no AI program of that person is found or started, wherever it lies
module.exports = { sealedRoot, alreadySealed };
