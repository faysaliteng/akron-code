'use strict';
// The phone's page under a finger: a web page driven over Chromium's own protocol, in a headless Chrome of a phone's size or
// in the Android app's web view (through adb). Taps are real touches at the place where the thing is drawn.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { WebSocket } = require('ws');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const J = JSON.stringify;

async function until(fn, what, ms = 20000) {
  let last; for (const end = Date.now() + ms; ;) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw new Error(`not in ${ms} ms: ${what}${last ? ` (${String(last.message).split('\n')[0]})` : ''}`); await sleep(100); }
}

/** A page behind a debugger's address. */
async function connect(url) {
  const ws = new WebSocket(url, { perMessageDeflate: false }); await new Promise((ok, bad) => { ws.on('open', ok); ws.on('error', bad); });
  let n = 0; const waits = new Map(); const errors = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d); if (m.method === 'Runtime.exceptionThrown') errors.push(String((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text).slice(0, 400));
    const w = waits.get(m.id); if (!w) return; waits.delete(m.id); if (m.error) w.bad(new Error(`${w.method}: ${m.error.message}`)); else w.ok(m.result);
  });
  ws.on('close', () => { for (const w of waits.values()) w.bad(new Error('the page has gone')); waits.clear(); });
  const ask = (method, params = {}) => new Promise((ok, bad) => { if (ws.readyState !== 1) { bad(new Error('the page has gone')); return; } const id = ++n; waits.set(id, { ok, bad, method }); ws.send(J({ id, method, params })); setTimeout(() => { if (waits.delete(id)) bad(new Error(`no answer: ${method}`)); }, 30000).unref(); });
  await ask('Runtime.enable'); await ask('Page.enable');
  const js = async (code) => { const r = await ask('Runtime.evaluate', { expression: `(async () => (${code}))()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(String((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text).slice(0, 400)); return r.result.value; };
  const FIND = '(q, text) => [...document.querySelectorAll(q)].filter((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return b.width > 0 && b.height > 0 && s.visibility !== "hidden"; }).filter((e) => !text || (e.innerText || e.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().includes(text)).pop()';
  const page = {
    ask, js, errors, close: () => ws.close(),
    until: (code, what = code, ms = 20000) => until(() => js(code), what, ms),
    text: (q = 'body') => js(`(document.querySelector(${J(q)}) || { innerText: '' }).innerText`),
    sees: (q, text = '') => js(`Boolean((${FIND})(${J(q)}, ${J(text)}))`),
    /** A finger on it: fails when something else lies on top. */
    async tap(q, text = '', ms = 20000) {
      const at = await until(async () => {
        const r = await js(`(() => { const e = (${FIND})(${J(q)}, ${J(text)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); const x = b.x + b.width / 2; const y = b.y + b.height / 2; const top = document.elementFromPoint(x, y); return { x, y, free: Boolean(top && (top === e || e.contains(top) || top.contains(e))), top: top ? top.tagName + '#' + top.id + '.' + top.className : 'nothing', off: Boolean(e.disabled) }; })()`);
        if (r && (!r.free || r.off)) throw new Error(r.off ? 'it is switched off' : `${r.top} lies on it`); return r;
      }, `a tap on ${q} ${text}`, ms);
      await ask('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] }); await sleep(40); await ask('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(60); return at;
    },
    async type(q, text) { await page.tap(q); await until(() => js(`document.activeElement === (${FIND})(${J(q)}, '')`), `the keyboard in ${q}`, 5000); await js(`(() => { const e = document.activeElement; e.select && e.select(); return 1; })()`); await ask('Input.insertText', { text }); },
  };
  return page;
}

/** A headless Chrome that says it is a phone. Only on GitHub's machines: on a person's computer no browser is started. */
async function chrome({ url, shots }) {
  if (!process.env.GITHUB_ACTIONS) throw new Error('only on GitHub\'s machines');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-phone-')); const bin = process.env.CHROME || 'google-chrome';
  const child = spawn(bin, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--window-size=412,915', 'about:blank'], { stdio: 'ignore' });
  const port = await until(() => { const f = path.join(dir, 'DevToolsActivePort'); return fs.existsSync(f) && fs.readFileSync(f, 'utf8').split('\n')[0]; }, 'Chrome to start', 30000);
  const open = async (to) => {
    const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json(); const page = await connect(t.webSocketDebuggerUrl);
    await page.ask('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2, mobile: true }); await page.ask('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.ask('Page.navigate', { url: to }); await page.until("document.readyState === 'complete'", 'the page'); return page;
  };
  const page = await open(url);
  page.shot = async (name) => { const r = await page.ask('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.data, 'base64')); };
  page.another = open; page.reload = async () => { await page.ask('Page.reload'); await sleep(500); await page.until("document.readyState === 'complete'", 'the page again'); };
  page.end = () => { page.close(); child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
  return page;
}
module.exports = { connect, chrome, until, sleep, J };
