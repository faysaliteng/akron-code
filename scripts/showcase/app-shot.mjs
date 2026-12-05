// Screenshot of a page at a given size, via a headless Chrome started for this
// capture only (phone sizes get real device emulation). Optionally logs in
// first through the app's own API and stores the token where its frontend
// reads it. Usage:
//   node app-shot.mjs <url> <out.png> <width> <height> [mobile 0|1] [login.json]
// login.json: {"api": "/api/auth/login", "body": {...}, "storageKey": "...", "tokenField": "token", "userKey": "(optional)"}
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [url, out, w = '1440', h = '900', mobileArg = '0', loginFile] = process.argv.slice(2);
const mobile = mobileArg === '1';
const login = loginFile ? JSON.parse(fs.readFileSync(loginFile, 'utf8')) : null;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-shot-'));
const port = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let list;
for (let i = 0; i < 50; i++) { try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); break; } catch { await sleep(200); } }
const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
await new Promise((r) => { ws.onopen = r; });
const call = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async (expression) => (await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.result.value;

await call('Emulation.setDeviceMetricsOverride', { width: Number(w), height: Number(h), deviceScaleFactor: mobile ? 3 : 2, mobile });
if (mobile) await call('Emulation.setTouchEmulationEnabled', { enabled: true });
await call('Page.enable');
if (login) {
  await call('Page.navigate', { url: new URL(url).origin + '/' });
  await sleep(1500);
  const ok = await evaluate(`(async () => {
    const r = await fetch(${JSON.stringify(login.api)}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(login.body))} });
    const d = await r.json().catch(() => ({}));
    const t = d[${JSON.stringify(login.tokenField || 'token')}];
    if (t) localStorage.setItem(${JSON.stringify(login.storageKey)}, t);
    if (t && ${JSON.stringify(login.userKey || '')} && d.user) localStorage.setItem(${JSON.stringify(login.userKey || '')}, JSON.stringify(d.user));
    return r.status + (t ? ' token stored' : ' no token');
  })()`);
  console.log('login:', ok);
}
await call('Page.navigate', { url });
// After a login, a URL that differs only by #hash would not reload the page,
// and the app would never read the stored session: reload it.
if (login) { await sleep(500); await call('Page.reload', { ignoreCache: true }); }
await sleep(4000);
const shot = await call('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
console.log(path.basename(out), await evaluate('JSON.stringify({sw: document.documentElement.scrollWidth, iw: innerWidth, title: document.title})'));
ws.close(); chrome.kill(); setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }, 1500);
