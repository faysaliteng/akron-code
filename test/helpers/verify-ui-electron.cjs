'use strict';
// Runs inside Electron (spawned by test/verify-ui-flows.test.js): a real hidden
// window does a login flow on a local test server, and the result is printed as JSON.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, nativeImage } = require('electron');
const vu = require('../../electron/verify-ui');

// Hunt 57 (22): Electron takes userData from the OS's application-support folder of the REAL account, not from the
// sealed $HOME, so without this a test run writes caches and session data into ~/Library (or AppData). Set before
// ready, once, into a temp folder that goes when the process ends.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-verify-ui-'));
app.setPath('userData', DATA_DIR);
app.setPath('sessionData', path.join(DATA_DIR, 'session'));
app.on('will-quit', () => { try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (_) {} });

const PAGE = (apiOk) => `<!doctype html><html><head><title>Shop login</title><link rel="stylesheet" href="/missing.css">
<style>body{font:16px system-ui;margin:40px}#error{color:#b00;font-weight:600}.dashboard{padding:20px;background:#eef}</style></head>
<body><h1>Sign in</h1>
<form id="login"><input id="email" type="email" placeholder="Email"><input id="pw" type="password" placeholder="Password">
<label><input id="terms" type="checkbox"> I agree</label><select id="plan"><option value="free">Free</option><option value="pro">Pro</option></select>
<button type="submit">Sign in</button></form><div id="out"></div>
<script>
document.getElementById('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = JSON.stringify({ email: document.getElementById('email').value, plan: document.getElementById('plan').value, terms: document.getElementById('terms').checked });
  const r = await fetch('${apiOk ? '/api/login-ok' : '/api/login'}', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const out = document.getElementById('out');
  if (!r.ok) { out.innerHTML = '<p id="error">Something went wrong (' + r.status + ')</p>'; return; }
  const j = await r.json();
  out.innerHTML = '<div class="dashboard">Welcome ' + j.email + ' on ' + j.plan + (j.terms ? ' (terms ok)' : '') + '</div>';
});
</script></body></html>`;

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/ok') { res.setHeader('content-type', 'text/html'); return res.end(PAGE(req.url === '/ok')); }
  if (req.url === '/api/login') { res.statusCode = 500; return res.end('{"error":"db down"}'); }
  if (req.url === '/api/login-ok') { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(b); }); return undefined; }
  res.statusCode = 404; return res.end('not found');
});

if (app.dock) app.dock.hide();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const out = {};
  try {
    const flow = (email) => [
      { action: 'type', selector: '#email', text: email },
      { action: 'type', selector: '#pw', text: 'pw-not-real' },
      { action: 'check', selector: '#terms' },
      { action: 'select', selector: '#plan', text: 'pro' },
      { action: 'press', selector: '#pw', key: 'Enter' },
      { action: 'wait', selector: '.dashboard', ms: 2500 },
    ];
    const good = await vu.capture({ url: `${base}/ok`, sizes: ['desktop'], waitMs: 200, BrowserWindow, steps: flow('ana@example.test') });
    out.good = { steps: good.steps, failedRequests: good.failedRequests, text: good.facts.textChars, shots: good.shots.map((s) => s.size) };
    const bad = await vu.capture({ url: `${base}/`, sizes: ['desktop', 'phone'], waitMs: 200, BrowserWindow, steps: [{ action: 'type', selector: '#email', text: 'ana@example.test' }, { action: 'click', selector: 'button[type=submit]' }, { action: 'wait', selector: '.dashboard', ms: 1500 }] });
    out.bad = { steps: bad.steps, failedRequests: bad.failedRequests, shots: bad.shots.map((s) => s.size) };
    const missing = await vu.capture({ url: `${base}/`, sizes: ['phone'], waitMs: 200, BrowserWindow, steps: [{ action: 'click', selector: '#nope' }, { action: 'type', selector: '#email', text: 'never' }] });
    out.missing = { steps: missing.steps };
    const crop = vu.cropFailure(bad, { size: 'desktop', x: 0, y: 0.05, w: 0.5, h: 0.3 }, { nativeImage });
    const full = nativeImage.createFromPath(bad.shots[0].file).getSize();
    out.crop = { file: crop, exists: !!crop && fs.existsSync(crop), size: crop ? nativeImage.createFromPath(crop).getSize() : null, full, name: crop ? path.basename(crop) : '' };
  } catch (e) {
    out.error = String((e && e.stack) || e);
  }
  process.stdout.write('RESULT ' + JSON.stringify(out) + '\n');
  server.close();
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  app.exit(0);
});
