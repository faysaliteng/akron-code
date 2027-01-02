#!/usr/bin/env node
'use strict';
// The self-test of a finished build, in a sealed home: the app starts, checks its files, its page and the way to its back
// end, and ends with 0 (AKRON_COLD_BOOT_CHECK, electron/main.js). With --one-byte also the other half: after one changed
// byte in the licence gate the same app must refuse to start. The file is put back afterwards.
//   node scripts/tauri/self-check.js <program> [--one-byte] [--shot <picture of the screen when it hangs>]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { sealedForApp } = require('../../test/helpers/sealed-env');

// The pages of tools that a test build need not have (scripts/licenses.js); release.js asks for all of them.
const LOCAL = /^(?:python-packages|language-servers)\.txt$/;
const LIMIT = 90000 * Math.max(1, Number(process.env.AKRON_SLOW) || 1);

/** Where a program has its app part and app.seal: Resources on a Mac, beside it on Windows, ../lib/<name> on Linux. */
function resourcesOf(bin) {
  const dir = path.dirname(bin);
  const lib = path.join(dir, '..', 'lib');
  const places = [path.join(dir, '..', 'Resources'), dir, ...(fs.existsSync(lib) ? fs.readdirSync(lib).map((d) => path.join(lib, d)) : [])];
  const found = places.find((d) => fs.existsSync(path.join(d, 'app.seal')));
  if (!found) throw new Error(`no app.seal belongs to ${bin}; looked in ${places.join(', ')}`);
  return found;
}

function start(bin, { shot = '' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-check-')));
  const env = sealedForApp(process.env, { root, realHome: os.homedir() });
  Object.assign(env, { AKRON_COLD_BOOT_CHECK: '1', AKRON_NO_DIALOG: '1', AKRON_DISABLE_DOCTOR: '1', AKRON_TAURI_TRACE: '1', CFFIXED_USER_HOME: env.HOME });
  return new Promise((resolve) => {
    const t0 = Date.now(); let out = ''; let hung = false;
    const child = spawn(bin, [], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
    const limit = setTimeout(() => {
      hung = true;
      if (shot) { try { require('./drive').screen(shot); } catch (e) { out += `\nno picture: ${e.message.split('\n')[0]}`; } }
      child.kill('SIGKILL');
    }, LIMIT);
    const end = (code, signal) => {
      clearTimeout(limit);
      child.stdout.destroy(); child.stderr.destroy(); // a back end that outlives the shell must not hold this open
      setTimeout(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) { /* the system clears its temp folder */ } resolve({ code, signal, hung, out, ms: Date.now() - t0 }); }, 300);
    };
    child.once('error', (e) => { out += e.message; end(null, 'not started'); });
    child.once('exit', (code, signal) => setTimeout(() => end(code, signal), 300)); // the last lines may still be on their way
  });
}

const how = (r) => (r.hung ? `did not end in ${LIMIT / 1000} s` : `ended with ${r.code === null ? r.signal : r.code}`) + ` after ${r.ms} ms`;

async function check(bin, { oneByte = false, shot = '' } = {}) {
  let good = true;
  const say = (ok, text, out) => { good = good && ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); if (!ok || process.env.CI) console.log(out.trim().split('\n').slice(-60).map((l) => `     | ${l.slice(0, 600)}`).join('\n')); };
  const first = await start(bin, { shot });
  const line = /COLD_BOOT_OK (\{.*\})/.exec(first.out);
  say(first.code === 0 && Boolean(line) && JSON.parse(line[1]).ok === true, `the self-test ${how(first)}`, first.out);
  if (oneByte) {
    const file = path.join(resourcesOf(bin), 'app', 'electron', 'license.js');
    const whole = fs.readFileSync(file);
    const other = Buffer.from(whole); other[other.length >> 1] ^= 1;
    fs.writeFileSync(file, other);
    try {
      const r = await start(bin);
      say(!r.hung && r.code !== 0 && /not started: electron\/license\.js was changed/.test(r.out), `with one byte changed in the licence gate it ${how(r)}`, r.out);
    } finally { fs.writeFileSync(file, whole); }
  }
  return good;
}

/** The licence pages that are not beside the app. An AppImage and the portable version hold their files inside: null. */
function licences(bin, platform = process.platform) {
  let dir; try { dir = resourcesOf(bin); } catch (_) { return null; }
  return require('../licenses').faults(path.join(dir, 'licenses'), platform).filter((f) => !LOCAL.test(f));
}

module.exports = { check, resourcesOf, licences };
if (require.main === module) {
  const a = process.argv.slice(2); const i = a.indexOf('--shot');
  if (!a[0] || !fs.existsSync(a[0])) { console.error(`no program ${a[0] || ''}`); process.exit(1); }
  const away = licences(path.resolve(a[0]));
  if (away && away.length) { console.error(`FAIL licence pages are missing beside the app: ${away.join(', ')}`); process.exit(1); }
  if (away) console.log('ok   the licences of all parts are beside the app');
  check(path.resolve(a[0]), { oneByte: a.includes('--one-byte'), shot: i >= 0 ? path.resolve(a[i + 1]) : '' }).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e.stack); process.exit(1); });
}
