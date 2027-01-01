'use strict';
// The computer: the real Rust version of Akron Code (a test build with the cargo feature "drive"), in a sealed home, with a
// made-up AI on 127.0.0.1. Nothing here starts a real AI program.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch } = require('../../scripts/tauri/drive');
const { madeUpAi } = require('../../scripts/tauri/tour');
const { until, sleep, J } = require('./screen.cjs');

const BOX = "document.querySelector('textarea[aria-label=Message]')";

async function startComputer({ bin, relay }) {
  const ai = await madeUpAi(); const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-drive-')));
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', AKRON_SITE_URL: relay.site, AKRON_ACCOUNT_API: relay.site, AKRON_CRASH_URL: `${relay.site}/api/crash`, AKRON_DRIVE_SINGLE: '1' };
  const pc = {
    ai, home, app: null,
    async start() {
      pc.app = await launch({ bin, home, unseen: false, env, onLog: process.env.AKRON_LOG ? (t) => process.stderr.write(t) : null });
      await pc.app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 60000 }); return pc.app;
    },
    project: () => path.join(pc.app.home, 'my-project'),
    ready: () => pc.app.until(BOX, { ms: 60000 }),
    async call(js) { return pc.app.page(`(async () => { const A = window.autobot; const v = await (${js}); return v === undefined ? null : v; })()`, { ms: 30000 }); },
    reads: (text, ms = 40000) => pc.app.until(`document.body.innerText.includes(${J(text)})`, { ms, what: `"${text}" on the computer` }),
    async asks(mode) { await pc.call(`A.setSettings({ permissionMode: ${J(mode)}, uiState: { permissions: ${J(mode)} } })`); await pc.app.page(`localStorage.setItem('autobot:permissions', ${J(mode)}); setTimeout(() => location.reload(), 50); true`); await sleep(1500); await pc.ready(); },
    window: (js) => pc.app.node(`const w = electron.BrowserWindow.getAllWindows()[0]; ${js}; await new Promise((r) => setTimeout(r, 800)); return { minimized: w.isMinimized(), visible: w.isVisible() };`),
    linked: (n, ms = 20000) => until(async () => { const s = await pc.call('A.phoneStatus()'); return s.connected && (n === undefined || s.phones === n) && s; }, `the computer on the link${n === undefined ? '' : ` with ${n} phones`}`, ms),
    shot: (file) => pc.app.shot(file),
    async quit(keep = false) { if (pc.app) await pc.app.quit({ keep: true }); pc.app = null; if (!keep) { ai.close(); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } },
  };
  await pc.start(); fs.mkdirSync(pc.project(), { recursive: true });
  await pc.app.choose({ baseURL: ai.url, apiKey: 'none', model: 'made-up-1', routingMode: 'direct' }); await pc.ready();
  return pc;
}
module.exports = { startComputer };
