#!/usr/bin/env node
'use strict';
// Makes <app>/code.cache (src-tauri/sidecar/code-cache.js) for a packed back end: starts it once in a home of its own that is
// thrown away, without the shell and without a window, until it has asked for its window, and keeps what V8 compiled.
//   node scripts/tauri/code-cache.js <folder of the app> <Node that ships with it>
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

async function make(app, node, { ms = 60000 } = {}) {
  const { fakeShell } = require('../../test/helpers/fake-shell'); const { sealedForApp } = require('../../test/helpers/sealed-env');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-code-cache-'))); const shell = await fakeShell(); let child = null; let said = '';
  try {
    const env = sealedForApp(process.env, { root, realHome: os.homedir() });
    for (const k of ['NODE_OPTIONS', 'NODE_COMPILE_CACHE', 'ELECTRON_RUN_AS_NODE']) delete env[k];
    Object.assign(env, { AKRON_BRIDGE: `${shell.port}:${shell.token}`, AKRON_TAURI: '1', AKRON_APP_ROOT: app, AKRON_IS_PACKAGED: '0', AKRON_APP_VERSION: JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')).version, AKRON_NO_DIALOG: '1', AKRON_USER_DATA_DIR: path.join(root, 'userdata'), AKRON_CODE_CACHE: 'make' });
    child = spawn(node, [path.join(app, 'src-tauri', 'sidecar', 'boot.js')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { said += d; }); child.stderr.on('data', (d) => { said += d; });
    const over = new Promise((r) => { child.once('exit', (c, s) => r(`it ended (${s || c})`)); child.once('error', (e) => r(e.message)); setTimeout(() => r('it took too long'), ms).unref(); });
    const done = (async () => { for (;;) { const m = /^AKRON_CODE_CACHE (\{.*\})$/m.exec(said); if (m) return JSON.parse(m[1]); await new Promise((r) => setTimeout(r, 50)); } })();
    const r = await Promise.race([done, over]);
    if (typeof r === 'string') throw new Error(`the code cache was not made: ${r}\n${said.slice(-2000)}`);
    return r;
  } finally {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise((r) => { child.once('exit', r); setTimeout(() => { child.kill('SIGKILL'); r(); }, 5000).unref(); }); }
    shell.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

module.exports = { make };
if (require.main === module) make(path.resolve(process.argv[2]), path.resolve(process.argv[3])).then((r) => { console.log(`code cache: ${r.files} files, ${(r.bytes / 1048576).toFixed(1)} MB`); process.exit(0); }, (e) => { console.error(e.message); process.exit(1); });
