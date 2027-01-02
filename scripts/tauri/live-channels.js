#!/usr/bin/env node
'use strict';
// Which channels the back end really registers in the Rust version: starts it behind a stand-in for the shell, in a
// sealed home and with the start-up check's switch (no services, no ports of a running Akron Code), and prints the list.
//   node scripts/tauri/live-channels.js   -> JSON array on stdout
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { sealedForApp } = require('../../test/helpers/sealed-env');

const ROOT = path.join(__dirname, '..', '..');
function live({ timeout = 40000 } = {}) {
  return new Promise((resolve, reject) => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akt-')));
    const out = path.join(root, 'channels.json');
    const token = crypto.randomBytes(32).toString('hex');
    let child = null; let log = '';
    const server = net.createServer((s) => {
      let buf = ''; let ok = false;
      s.setEncoding('utf8'); s.on('error', () => {});
      const say = (m) => s.write(`${JSON.stringify(m)}\n`);
      s.on('data', (d) => {
        buf += d; let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (!ok) { if (line !== token) return s.destroy(); ok = true; say({ t: 'hello', displays: [], theme: 'dark' }); continue; }
          const m = JSON.parse(line);
          if (m.t !== 'host') continue;
          const v = m.op.startsWith('window.') ? { x: 0, y: 0, width: 900, height: 700, visible: false, focused: false, maximized: false, minimized: false, fullscreen: false } : null;
          say({ t: 'hostResult', id: m.id, ok: true, v });
        }
        return undefined;
      });
    });
    const end = (e, v) => { clearInterval(look); clearTimeout(late); try { child.kill('SIGKILL'); } catch (_) {} server.close(); try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch (_) {} if (e) reject(e); else resolve(v); };
    const look = setInterval(() => { try { const v = JSON.parse(fs.readFileSync(out, 'utf8')); end(null, v); } catch (_) { /* not yet */ } }, 150);
    const late = setTimeout(() => end(new Error(`the back end did not start in ${timeout} ms\n${log.slice(-2000)}`)), timeout);
    server.listen(0, '127.0.0.1', () => {
      const env = { ...sealedForApp(process.env, { root, realHome: os.homedir() }), AKRON_BRIDGE: `${server.address().port}:${token}`, AKRON_APP_ROOT: ROOT, AKRON_IS_PACKAGED: '0', AKRON_NO_DIALOG: '1', AKRON_COLD_BOOT_CHECK: '1', AKRON_TAURI_CHANNELS: out, TMPDIR: root };
      child = spawn(process.execPath, [path.join(ROOT, 'src-tauri', 'sidecar', 'boot.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
      for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log += d; });
      child.on('exit', (c) => { if (!fs.existsSync(out)) end(new Error(`the back end ended (${c})\n${log.slice(-2000)}`)); });
    });
  });
}
module.exports = { live };
if (require.main === module) live().then((v) => { console.log(JSON.stringify(v)); }, (e) => { console.error(e.message); process.exit(1); });
