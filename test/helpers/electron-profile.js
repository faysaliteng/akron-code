'use strict';
// A made-up data folder written by a real Electron: page storage as an Electron version of the app leaves it. Without a
// visible window, without the person's keychain. Returns null where no Electron is installed.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function electron() { try { const e = require('electron'); return typeof e === 'string' && fs.existsSync(e) ? e : ''; } catch (_) { return ''; } }

/** `steps`: page scripts, run one after another in a file:// page (each start of Electron runs one of them). */
async function profile(root, steps) {
  if (!electron()) return null;
  const dir = path.join(root, 'userdata'); fs.mkdirSync(dir, { recursive: true });
  const page = path.join(root, 'page.html'); fs.writeFileSync(page, '<!doctype html><title>made-up</title>');
  const main = path.join(root, 'electron-main.js');
  fs.writeFileSync(main, `const { app, BrowserWindow, session } = require('electron'); if (app.setActivationPolicy) app.setActivationPolicy('prohibited');
    app.commandLine.appendSwitch('use-mock-keychain'); app.setPath('userData', ${JSON.stringify(dir)});
    app.whenReady().then(async () => { const w = new BrowserWindow({ show: false }); await w.loadFile(${JSON.stringify(page)});
      const n = await w.webContents.executeJavaScript(process.env.MADE_UP_STEP); await session.defaultSession.flushStorageData(); await new Promise((r) => setTimeout(r, 400)); console.log('kept ' + n); w.destroy(); app.quit(); })
      .catch((e) => { console.log('failed ' + e.message); app.exit(1); });`);
  for (const js of steps) {
    const env = { ...process.env, MADE_UP_STEP: `${js}; localStorage.length` }; delete env.ELECTRON_RUN_AS_NODE;
    const p = spawn(electron(), [...(process.platform === 'linux' ? ['--no-sandbox'] : []), main], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', () => {});
    const timer = setTimeout(() => p.kill('SIGKILL'), 40000);
    await new Promise((r) => { p.once('exit', r); p.once('error', r); }); clearTimeout(timer);
    if (!/^kept \d+/m.test(out)) throw new Error(`Electron did not write the made-up profile: ${out}`);
  }
  return dir;
}

module.exports = { profile, electron };
