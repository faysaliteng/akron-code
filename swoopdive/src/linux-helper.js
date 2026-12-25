'use strict';
/**
 * Starts the Linux helper (native/computer-helper-linux/helper, a program in Go): one process answers requests, others show the sign
 * and pointer (`--badge`) or watch for the person's own input (`--monitor`). It comes built, for both processors, in
 * `build/computer-helper-linux/<arch>/`; `scripts/build-helper-linux.sh` builds it. Where it is missing, the small script for AT-SPI
 * (akron_atspi.py) can still read controls and click, without a picture of the screen.
 */
const fs = require('fs'); const path = require('path'); const { spawn, execFile } = require('child_process');

const NAME = 'akron-linux-helper'; const DIR = 'computer-helper-linux';
const SCRIPT = path.join('native', 'computer-helper-linux', 'akron_atspi.py');

/** Where the program lives: named by hand, in the app's resources, or in this package. Null: it is not there. */
function locate({ env = process.env, resourcesPath = process.resourcesPath, arch = process.arch, exists = fs.existsSync, here = path.join(__dirname, '..') } = {}) {
  const own = String(env.AKRON_COMPUTER_HELPER || '').trim(); if (/^(?:0|off|false|none|jxa)$/i.test(own)) return null;
  const cands = [own, resourcesPath && path.join(resourcesPath, DIR, NAME), path.join(here, 'build', DIR, arch, NAME)].filter(Boolean);
  return cands.find((p) => { try { return exists(p); } catch (_) { return false; } }) || null;
}
/** Starts the program, or the script when there is no program. */
function spawnLinux(bin, args = [], opts = {}, run = spawn) { return /\.py$/.test(bin) ? run('python3', ['-I', bin, ...args], opts) : run(bin, args, opts); }
spawnLinux.real = true; // not a stand-in of a test: under tests it reads and touches nothing

/**
 * What this desktop lacks, in words: { session: 'x11' | 'wayland' | 'none', note, works, composited, missing: [{ what, why, fix }] }. A computer without
 * the program itself is told so too.
 */
function check({ bin = locate(), run = execFile } = {}) {
  if (!bin) return Promise.resolve({ session: '', note: `The helper of SwoopDive for this computer (${process.arch}) is missing, so it cannot see the screen.`, missing: [] });
  return new Promise((done) => run(bin, ['--check'], { timeout: 9000 }, (e, out) => { let r = null; try { r = JSON.parse(String(out)); } catch (_) {} done(r && r.ok ? { session: r.session, note: r.note || '', missing: r.missing || [], composited: !!r.composited, works: r.works !== false } : { session: '', note: 'The helper of SwoopDive did not start on this computer.', missing: [] }); }));
}

module.exports = { locate, spawnLinux, check, NAME, DIR, SCRIPT };
