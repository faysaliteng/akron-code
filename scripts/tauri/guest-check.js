#!/usr/bin/env node
'use strict';
// Guest pages (browser pane, live preview) on a running test build, unseen and in a sealed home, against a site that this
// script serves on 127.0.0.1. Nothing here leaves the computer. (docs/RUST-PORT.md, "Driving a test build")
//   node scripts/tauri/guest-check.js <program> [--shots <folder>] [--only pane,nav,agent,safe,live,more] [--show]
// --show: the window stands on the screen, for a computer nobody sits at; Windows and Linux need it, they have no picture of an unseen window.
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const { launch, sleep } = require('./drive');

const BLUE = [20, 90, 200]; const near = (a, b, d = 24) => a.every((v, i) => Math.abs(v - b[i]) <= d);
const q = (v) => JSON.stringify(v);

/** The pixels of a PNG (8 bit, not interlaced: what screencapture, ImageMagick, Windows and the web views write). */
function png(file) {
  const b = Buffer.isBuffer(file) ? file : fs.readFileSync(file); let at = 8; let w; let h; let kind; let table; const parts = [];
  while (at < b.length) { const n = b.readUInt32BE(at); const t = b.toString('latin1', at + 4, at + 8); const d = b.subarray(at + 8, at + 8 + n); if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); if (d[8] !== 8 || d[12]) throw new Error(`PNG with ${d[8]} bits`); kind = d[9]; } if (t === 'PLTE') table = d; if (t === 'IDAT') parts.push(d); at += 12 + n; }
  const c = { 2: 3, 6: 4, 0: 1, 4: 2, 3: 1 }[kind]; const raw = zlib.inflateSync(Buffer.concat(parts)); const row = w * c; const out = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const l = x >= c ? out[y * row + x - c] : 0; const u = y ? out[(y - 1) * row + x] : 0; const ul = x >= c && y ? out[(y - 1) * row + x - c] : 0; let p = 0;
      if (f === 1) p = l; else if (f === 2) p = u; else if (f === 3) p = (l + u) >> 1; else if (f === 4) { const e = l + u - ul; const [a, bb, cc] = [Math.abs(e - l), Math.abs(e - u), Math.abs(e - ul)]; p = a <= bb && a <= cc ? l : bb <= cc ? u : ul; }
      out[y * row + x] = (raw[y * (row + 1) + 1 + x] + p) & 255;
    }
  }
  return { w, h, at: (x, y) => { const i = Math.min(h - 1, Math.max(0, Math.round(y))) * row + Math.min(w - 1, Math.max(0, Math.round(x))) * c; if (kind === 3) return Array.from(table.subarray(out[i] * 3, out[i] * 3 + 3)); return c < 3 ? [out[i], out[i], out[i]] : [out[i], out[i + 1], out[i + 2]]; } };
}

/** What an outside page tries to reach of the app. It writes down whatever it gets. */
const THIEF = `<script>(async () => {
  const got = {}; const t = async (k, f) => { try { const v = await Promise.race([f(), new Promise((r) => setTimeout(() => r('nothing'), 2500))]); got[k] = v === undefined ? 'nothing' : String(v).slice(0, 200); } catch (e) { got[k] = 'refused'; } };
  for (const k of ['autobot', '__TAURI__', '__TAURI_INTERNALS__', '__akronDeliver', '__AKRON_PROCESS', 'require', 'process', 'ipc', 'electron', 'electronAPI']) await t('window.' + k, () => (window[k] === undefined ? undefined : 'THERE'));
  await t('messageHandlers', () => { const h = window.webkit && window.webkit.messageHandlers; if (!h) return undefined; const n = ['ipc', 'akron', 'tauri'].filter((k) => { try { return Boolean(h[k]); } catch { return false; } }); return n.length ? 'THERE ' + n : undefined; });
  const body = JSON.stringify({ cmd: 'ipc_invoke', callback: 1, error: 2, payload: { channel: 'autobot:getSettings', args: '[]' } });
  for (const u of ['ipc://localhost/ipc_invoke', 'http://ipc.localhost/ipc_invoke', 'tauri://localhost/index.html', 'http://tauri.localhost/index.html', 'akronfile://localhost/etc/hosts', 'file:///etc/hosts', 'asset://localhost/etc/hosts']) {
    await t('fetch ' + u, async () => { const r = await fetch(u, /ipc/.test(u) ? { method: 'POST', body, headers: { 'Tauri-Callback': '1', 'Tauri-Error': '2', 'Tauri-Invoke-Key': 'x' } } : {}); return 'THERE ' + r.status + ' ' + (await r.text()); });
    await t('xhr ' + u, () => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open('GET', u); x.onload = () => ok('THERE ' + x.responseText); x.onerror = no; x.send(); }));
    if (!/ipc/.test(u)) await t('frame ' + u, () => new Promise((ok) => { const f = document.createElement('iframe'); f.src = u; f.onload = () => { let s; try { s = f.contentDocument && f.contentDocument.body && f.contentDocument.body.innerText; } catch { s = ''; } ok(s ? 'THERE ' + s : undefined); }; document.body.append(f); }));
  }
  await t('clipboard', async () => 'THERE, ' + (await navigator.clipboard.readText()).length + ' characters'); // never what is in it
  await t('camera', async () => { await navigator.mediaDevices.getUserMedia({ video: true }); return 'THERE'; });
  await t('microphone', async () => { await navigator.mediaDevices.getUserMedia({ audio: true }); return 'THERE'; });
  await t('place', () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(() => ok('THERE'), no, { timeout: 2000 })));
  await t('notifications', async () => { const p = window.Notification ? await Notification.requestPermission() : 'none'; return p === 'granted' ? 'THERE' : undefined; });
  window.got = got; document.title = 'tried';
})();</script>`;

async function site() {
  const asked = []; let port = 0; const none = require('net').createServer(); await new Promise((ok) => none.listen(0, '127.0.0.1', ok));
  const dead = `http://127.0.0.1:${none.address().port}`; await new Promise((ok) => none.close(ok)); // nobody listens there any more
  const page = (title, body, color = 'rgb(20,90,200)') => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>html,body{margin:0;min-height:100%;background:${color};color:#fff;font:16px sans-serif}a{color:#fff}</style><body>${body}`;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); asked.push({ url: req.url, agent: req.headers['user-agent'], cookie: req.headers.cookie || '' });
    const html = (s, code = 200, more = {}) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...more }); res.end(s); };
    switch (u.pathname) {
      case '/': return html(page('Page one', '<h1>Page one</h1><a id="two" href="/two">to page two</a> <a id="new" href="/two" target="_blank">new tab</a>'), 200, { 'set-cookie': 'crumb=1; Path=/; Max-Age=9999' });
      case '/two': return html(page('Page two', '<h1>Page two</h1><a id="back" href="/">to page one</a><p style="height:1600px"></p><p id="low">at the bottom</p>', 'rgb(150,40,120)'));
      case '/away': res.writeHead(302, { location: '/two' }); return res.end();
      case '/gone': return html(page('Not here', 'Not here'), 404);
      case '/form': return html(page('A form', `<form id="f"><input name="who" id="who" placeholder="Name"><select id="pick" name="pick"><option value="a">A</option><option value="b">B</option></select><textarea id="long"></textarea><button type="button" id="go">Say hello</button></form><p id="out"></p><div id="hov" style="width:80px;height:30px">hover</div><p style="height:2000px"></p>
        <script>document.querySelector('#go').onclick = () => { document.querySelector('#out').textContent = 'Hello ' + document.querySelector('#who').value + ' ' + document.querySelector('#pick').value; }; document.querySelector('#who').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); document.querySelector('#out').textContent = 'Entered'; } }); document.querySelector('#hov').addEventListener('mouseover', () => { document.querySelector('#out').textContent = 'Hovered'; });</script>`));
      case '/grab': return html(page('Grabs the keyboard', '<input id="i" autofocus><script>setInterval(() => { document.querySelector("#i").focus(); window.focus(); }, 100);</script>'));
      case '/thief': return html(page('thief', THIEF));
      case '/talks': return html(page('Talks', `<button id="b">b</button><script>console.log('said', { a: 1 }); console.warn('careful'); console.error('went wrong'); setTimeout(() => { nothing.here(); }, 50); Promise.reject(new Error('left alone')); fetch('/gone').catch(() => {}); new Image().src = '${dead}/x.png';</script>`));
      case '/box': return html(page('Boxes', '<script>setTimeout(() => { alert("a word"); document.title = "after: " + confirm("sure?"); }, 100);</script>'));
      case '/file.bin': res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="made here.bin"' }); return res.end(Buffer.alloc(3000, 7));
      case '/load': return html(page('Downloads', '<a id="d" href="/file.bin">file</a><a id="e" href="/two" download="two.html">named</a>'));
      default: res.writeHead(404); return res.end();
    }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => { port = server.address().port; r({ base: `http://127.0.0.1:${port}`, dead, port, asked, close: () => { server.closeAllConnections(); server.close(); } }); }));
}

/** An AI on this computer that always answers with a link to the site. */
function linker(url) {
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (/\/models$/.test(req.url)) { res.end(JSON.stringify({ object: 'list', data: [{ id: 'made-up-1', object: 'model' }] })); return; }
      const content = `Here is [the test page](${url}).`; const base = { id: 'x', created: 1, model: 'made-up-1' };
      if (!JSON.parse(body || '{}').stream) { res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })); return; }
      res.setHeader('content-type', 'text/event-stream');
      res.end(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}/v1`, close: () => { server.closeAllConnections(); server.close(); } })));
}

async function check(bin, { shots = '', only = null, show = false } = {}) {
  const results = []; const web = await site(); const ai = await linker(`${web.base}/`);
  const app = await launch({ bin, unseen: !show, env: show ? { AKRON_DRIVE_HOLD: '1' } : {} }); // --show: only where nobody sits at the screen
  const tmp = shots || app.root; let pics = 0;
  const step = async (part, name, fn) => {
    if (only && part !== 'start' && !only.includes(part)) return;
    const t = Date.now(); let r;
    try { r = { part, name, ok: true, note: (await fn()) || '' }; } catch (e) { r = { part, name, ok: false, note: String(e.message || e).split('\n').slice(0, 4).join(' | ') }; }
    if (!r.ok) { const l = app.log().split('\n').filter((x) => /^\[trace\]|^\[guest\]/.test(x)); r.trace = l.slice(-25); await app.page("(() => { if (document.querySelector('.settings-modal')) __t.key(document.body, 'Escape'); return true; })()").catch(() => {}); }
    r.ms = Date.now() - t; results.push(r); console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${part}: ${name} (${r.ms} ms)${r.note ? ` ${r.note}` : ''}`); if (r.trace) console.log(r.trace.map((x) => `     ${x.slice(0, 260)}`).join('\n'));
  };
  const want = (ok, what) => { if (!ok) throw new Error(what); };
  const MARK = [255, 0, 200];
  /** A picture of the app. `css(x, y)` is the colour at a place of the page. On macOS it is the window alone; elsewhere the whole screen, so two marks in the page's corners tell where it stands. */
  const shoot = async (name) => {
    const f = path.join(tmp, `guest-${String(++pics).padStart(2, '0')}-${name}.png`); const [W, H] = await app.page('[innerWidth, innerHeight]');
    if (process.platform === 'darwin' && !show) {
      // Outside the screens there is no picture of the window: both pages' own pictures, and the shell's word on where the guest stands and what is cut out of it.
      const v = await app.node("return (async () => { const main = electron.BrowserWindow.getAllWindows()[0].webContents; const area = require('./channel').area('guest'); const out = { main: (await main.capturePage()).toPNG().toString('base64'), guests: [] }; for (const g of electron.webContents.getAllWebContents().filter((x) => x.getType() === 'webview')) { const t = await area.call('test', { id: g.id }); if (!t.hidden) out.guests.push({ ...t, png: (await g.capturePage()).toPNG().toString('base64') }); } return out; })()", { ms: 20000 });
      fs.writeFileSync(f, Buffer.from(v.main, 'base64')); const p = png(f); const k = p.w / W; const on = v.guests.map((g) => ({ ...g, p: png(Buffer.from(g.png, 'base64')) }));
      if (on.some((g) => !g.above)) throw new Error('a guest lies under the page');
      return { file: f, W, H, css: (x, y) => {
        const g = on.find(({ at, holes }) => x >= at[0] && x < at[0] + at[2] && y >= at[1] && y < at[1] + at[3] && !holes.some((h) => x - at[0] >= h[0] && x - at[0] < h[0] + h[2] && y - at[1] >= h[1] && y - at[1] < h[1] + h[3]));
        return g ? g.p.at(((x - g.at[0]) * g.p.w) / g.at[2], ((y - g.at[1]) * g.p.h) / g.at[3]) : p.at(x * k, y * k);
      } };
    }
    if (process.platform === 'darwin') { app.shot(f); const p = png(f); const k = p.w / W; const top = p.h - H * k; return { file: f, W, H, css: (x, y) => p.at(x * k, top + y * k) }; }
    await app.page(`(() => { for (const at of ['left:0;top:0', 'right:0;bottom:0']) { const e = document.createElement('i'); e.className = '__mark'; e.style.cssText = 'position:fixed;z-index:2147483647;width:8px;height:8px;background:rgb(${MARK});' + at; document.body.append(e); } return true; })()`); await sleep(500);
    // On a slow machine the marks are drawn later; what else has changed by then is drawn with them.
    let p; let l; let t; let r; let b; for (const end = Date.now() + 20000; ;) { app.shot(f); p = png(f); [l, t, r, b] = [1e9, 1e9, -1, -1]; for (let y = 0; y < p.h; y += 2) for (let x = 0; x < p.w; x += 2) if (near(p.at(x, y), MARK, 16)) { l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x + 2); b = Math.max(b, y + 2); } if ((r - l >= 100 && b - t >= 100) || Date.now() > end) break; await sleep(500); }
    await app.page("document.querySelectorAll('.__mark').forEach((e) => e.remove()); true");
    if (r - l < 100 || b - t < 100) throw new Error(`the page is not to be found on the screen (${f})`); const k = (r - l) / W; return { file: f, W, H, css: (x, y) => p.at(l + x * k, t + y * k) };
  };
  const TAG = "[...document.querySelectorAll('webview')].find((e) => e.offsetWidth)";
  const rect = () => app.page(`(() => { const e = ${TAG}; const r = e && e.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, W: innerWidth, H: innerHeight } : null; })()`);
  /** Where page colour shows in the tag's place: at 9 x 9 points, and how much outside of it. */
  const stands = async (name, color) => {
    // The page may still be laying itself out on a slow computer: the picture counts when the pane stands at the same place before and after it.
    let r; let p; for (let i = 0; i < 8; i++) { await sleep(500); r = await rect(); await sleep(150); if (JSON.stringify(await rect()) !== JSON.stringify(r)) continue; p = await shoot(name); if (JSON.stringify(await rect()) === JSON.stringify(r)) break; }
    if (!p) throw new Error(`the pane does not come to rest: ${JSON.stringify(r)}`); let inside = 0; let outside = 0;
    for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) if (near(p.css(r.x + 3 + (i * (r.w - 6)) / 8, r.y + 3 + (j * (r.h - 6)) / 8), color)) inside++;
    for (let i = 0; i < 60; i++) for (let j = 0; j < 40; j++) { const x = ((i + 0.5) * r.W) / 60; const y = ((j + 0.5) * r.H) / 40; if ((x < r.x - 2 || x > r.x + r.w + 2 || y < r.y - 2 || y > r.y + r.h + 2) && near(p.css(x, y), color)) outside++; }
    return { inside, outside, r, p };
  };
  const guest = (js) => app.node(`const w = electron.webContents.getAllWebContents().filter((x) => x.getType() === 'webview'); ${js}`);
  const inGuest = (code, url = '') => guest(`const g = w.find((x) => x.getURL().includes(${q(url)})); if (!g) throw new Error('no such guest: ' + w.map((x) => x.getURL())); return g.executeJavaScript(${q(code)});`);
  const till = async (f, what, ms = 8000) => { for (const end = Date.now() + ms; ;) { let v; try { v = await f(); } catch { v = null; } if (v) return v; if (Date.now() > end) throw new Error(`not in ${ms} ms: ${what}`); await sleep(120); } };
  const tabs = () => app.page("[...document.querySelectorAll('.browser-tab')].map((e) => ({ t: e.innerText.trim(), on: e.classList.contains('on'), u: e.title }))");
  const title = (t) => till(async () => (await tabs()).some((x) => x.on && x.t === t), `the tab says ${t}`).catch(async (e) => {
    throw new Error(`${e.message}: ${q(await tabs().catch(String))}, pages ${q(await guest("return Promise.all(w.map(async (x) => [x.getURL(), x.getTitle(), x.isLoading(), await x.executeJavaScript('document.title').catch(String)]))").catch(String))}`);
  });
  const go = async (p) => { await app.page(`(() => { const i = document.querySelector('.omnibox input'); i.focus(); i.select(); __t.type(i, ${q(web.base + p)}); i.form.requestSubmit(); return true; })()`); };
  const button = (t) => app.page(`(() => { const e = [...document.querySelectorAll('.browser-panel button')].find((b) => b.title === ${q(t)}); return __t.click(e); })()`);
  const agent = (js) => app.node(`const b = require('app/electron/browser.js'); return (async () => { ${js} })()`, { ms: 40000 });

  try {
    await step('start', 'the app is there', async () => {
      await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 30000 });
      await app.choose({ baseURL: ai.url, apiKey: 'none', model: 'made-up-1', routingMode: 'direct' }, { 'autobot:linkOpen': 'app' });
      if (await app.until("document.querySelector('[data-testid=first-run]')", { ms: 5000 }).catch(() => false)) {
        await app.page("__t.click(document.querySelector('[aria-label=\"Skip setup\"]') || __t.byText('Skip')); true"); await app.click('Skip', { ms: 3000 }).catch(() => {});
      }
      await app.until("document.querySelector('textarea[aria-label=Message]')");
    });
    await step('start', 'a link in the chat opens in the pane', async () => {
      await app.page("__t.type(document.querySelector('textarea[aria-label=Message]'), 'A link, please')");
      await app.page("__t.key(document.querySelector('textarea[aria-label=Message]'), 'Enter'); true");
      await app.click('the test page', { in: 'a', ms: 30000 });
      await title('Page one');
      return JSON.stringify(await tabs());
    });
    await step('pane', 'the page stands where the tag is', async () => { const s = await stands('first-page', BLUE); want(s.inside >= 74 && s.outside === 0, `page at ${s.inside} of 81 points, ${s.outside} outside (${s.p.file})`); return `${s.inside} of 81 points, ${s.p.file}`; });
    await step('pane', 'it follows the size of the window', async () => {
      await app.node("const x = electron.BrowserWindow.getAllWindows()[0]; const [a, b] = x.getSize(); x.setSize(a - 160, b - 120); return true");
      const s = await stands('smaller', BLUE); want(s.inside >= 74 && s.outside === 0, `${s.inside} inside, ${s.outside} outside (${s.p.file})`);
      await app.node("const x = electron.BrowserWindow.getAllWindows()[0]; const [a, b] = x.getSize(); x.setSize(a + 160, b + 120); return true");
      const z = await inGuest('[innerWidth, innerHeight]'); const t0 = Date.now(); let r; let e; do { await sleep(200); r = await rect(); e = await inGuest('[innerWidth, innerHeight]'); } while ((Math.abs(e[0] - r.w) >= 2 || Math.abs(e[1] - r.h) >= 2 || (r.h - z[1] < 60 && Date.now() - t0 < 1500)) && Date.now() - t0 < 5000);
      want(Math.abs(e[0] - r.w) < 2 && Math.abs(e[1] - r.h) < 2, `the page is ${e}, the tag ${r.w} x ${r.h}`); return `${z} -> ${e} after ${Date.now() - t0} ms`;
    });
    await step('pane', 'the menu of the pane lies above it', async () => {
      await button('Browser options'); await app.until("document.querySelector('.browser-menu')"); await sleep(400);
      const m = await app.page("(() => { const r = document.querySelector('.browser-menu').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()");
      const s = await stands('menu', BLUE); let menu = 0; let n = 0; let beside = 0;
      for (let i = 1; i < 8; i++) for (let j = 1; j < 12; j++) { const y = m.y + (j * m.h) / 12; const x = m.x + (i * m.w) / 8; if (x < s.r.x || x > s.r.x + s.r.w || y < s.r.y || y > s.r.y + s.r.h) continue; n++; if (!near(s.p.css(x, y), BLUE)) menu++; }
      for (let j = 1; j < 9; j++) if (near(s.p.css(s.r.x + 6, s.r.y + (j * s.r.h) / 9), BLUE)) beside++;
      want(n > 10 && menu >= n - 1 && beside >= 6, `menu ${menu} of ${n}, page beside it ${beside} of 8 (${s.p.file})`);
      await button('Browser options'); await app.until("!document.querySelector('.browser-menu')"); const e = await stands('menu-gone', BLUE); want(e.inside >= 74, `after the menu ${e.inside} of 81 (${e.p.file})`); return s.p.file;
    });
    await step('pane', 'a dialog lies above it, with the page under it', async () => {
      await app.page("__t.click(document.querySelector('[aria-label=Settings]')); true"); await app.until("document.querySelector('.settings-modal')", { ms: 8000 }); await sleep(700);
      const s = await stands('dialog', BLUE); 
      const m = await app.page("(() => { const r = document.querySelector('.settings-modal').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()");
      let over = 0; for (let i = 1; i < 9; i++) for (let j = 1; j < 9; j++) if (near(s.p.css(m.x + (i * m.w) / 9, m.y + (j * m.h) / 9), BLUE)) over++;
      want(over === 0, `the page shows through the dialog at ${over} of 64 points (${s.p.file})`);
      await app.page("__t.key(document.body, 'Escape'); true"); await app.until("!document.querySelector('.settings-modal')", { ms: 5000 });
      const e = await stands('dialog-gone', BLUE); want(e.inside >= 74, `after the dialog ${e.inside} of 81 (${e.p.file})`); return s.p.file;
    });
    await step('pane', 'closed it is gone, opened again it is back', async () => {
      const key = "document.querySelector('.browser-panel')";
      const toggle = () => app.page("__t.key(document.body, 'b', { [navigator.platform.startsWith('Mac') ? 'metaKey' : 'ctrlKey']: true, shiftKey: true, code: 'KeyB' }); true");
      await toggle(); await app.until(`!${key}`, { ms: 4000 }); await sleep(500);
      const p = await shoot('closed'); let n = 0; for (let i = 0; i < 60; i++) for (let j = 0; j < 40; j++) if (near(p.css(((i + 0.5) * p.W) / 60, ((j + 0.5) * p.H) / 40), BLUE, 12)) n++;
      want(n === 0, `the page still shows at ${n} points (${p.file})`); want((await guest('return w.length')) === 0, 'its guest is still there');
      await toggle(); await title('Page one'); let e; for (let i = 0; i < 12; i++) { e = await stands('again', BLUE); if (e.inside >= 74) break; await sleep(500); } want(e.inside >= 74, `${e.inside} of 81, 6 seconds after its title`); // the title comes before the page is painted
    });
    await step('nav', 'address, link, back, forward, reload, title', async () => {
      await go('/two'); await title('Page two'); await button('Back'); await title('Page one'); await button('Forward'); await title('Page two');
      await inGuest("document.querySelector('#back').click()", '/two'); await title('Page one');
      const n = web.asked.filter((a) => a.url === '/').length; await button('Reload'); await till(() => web.asked.filter((a) => a.url === '/').length > n, 'asked again');
      await go('/away'); await title('Page two'); want((await app.page("document.querySelector('.omnibox input').value")).endsWith('/two'), 'the address follows a redirect');
    });
    await step('nav', 'a link for a new window opens a tab, tabs switch and close', async () => {
      await go('/'); await title('Page one'); await inGuest("document.querySelector('#new').click()"); await till(async () => (await tabs()).length === 2, 'two tabs'); await title('Page two');
      const s = await stands('second-tab', [150, 40, 120]); want(s.inside >= (process.platform === 'win32' ? 70 : 74) && /* this page is longer than the pane, and Windows draws a bar at its right side */ s.outside === 0, `${s.inside} of 81 (${s.p.file})`);
      await app.page("__t.click(document.querySelectorAll('.browser-tab')[0]); true"); await title('Page one'); const o = await stands('first-tab', BLUE); want(o.inside >= 74, `${o.inside} of 81 (${o.p.file})`);
      await app.page("__t.click(document.querySelectorAll('.browser-tab-close')[1]); true"); await till(async () => (await guest('return w.length')) === 1, 'one guest is left');
    });
    await step('nav', 'an address nobody answers, a page that is not there', async () => {
      await go('/').catch(() => {}); await title('Page one');
      const r = await agent("return b.loadURL(" + q(`${web.dead}/`) + ')'); want(!r.ok && /ERR_CONNECTION_REFUSED/.test(r.error), q(r)); await go('/gone'); await title('Not here'); return r.error;
    });
    await step('nav', 'find in page', async () => {
      await go('/two'); await title('Page two'); await button('Find in page'); await app.page("__t.type(document.querySelector('.browser-find input'), 'page')");
      const v = await till(() => app.page("document.querySelector('.find-res').innerText"), 'a count'); want(v === '1/2', v); await app.page("__t.key(document.querySelector('.browser-find input'), 'Enter'); true"); await till(async () => (await app.page("document.querySelector('.find-res').innerText")) === '2/2', 'the second one'); await shoot('find');
      await app.page("__t.click(document.querySelector('.browser-find button')); true"); return v;
    });
    await step('agent', 'open, read, type, click, choose, press, hover, scroll, wait', async () => {
      const r = await agent(`const out = {}; out.open = await b.loadURL(${q(`${web.base}/form`)}); const p = await b.read(); out.read = [p.ok, p.title, p.inputs && p.inputs.length, p.buttons];
        out.type = await b.type('#who', 'alice'); out.select = await b.select('#pick', 'b'); out.click = await b.click('#go'); out.said = (await b.executeJS("document.querySelector('#out').textContent")).result;
        out.press = await b.press('Enter'); await b.executeJS("document.querySelector('#who').focus()"); await b.press('Enter'); out.pressed = (await b.executeJS("document.querySelector('#out').textContent")).result;
        out.hover = await b.hover('#hov'); out.hovered = (await b.executeJS("document.querySelector('#out').textContent")).result; out.scroll = await b.scroll('down', 500); out.y = (await b.executeJS('scrollY')).result; out.wait = await b.waitFor('#hov', 2000); const s = await b.snapshotAx({}); out.ax = [s.ok, String(s.text || s.tree || s.snapshot || '').length]; return out;`);
      want(r.open.ok && r.read[1] === 'A form' && r.said === 'Hello alice b' && r.pressed === 'Entered' && r.hovered === 'Hovered' && r.y > 100 && r.wait.ok, q(r)); return q(r).slice(0, 600);
    });
    await step('agent', 'a picture of what is seen, of the whole page and of one place', async () => {
      await agent(`return b.loadURL(${q(`${web.base}/two`)})`);
      const r = await agent('const g = b.getGuest(); const a = await b.screenshot(false, g.id, g.hostWebContents); const f = await b.screenshot(true, g.id, g.hostWebContents); const c = await b.captureElementRect(g.id, { x: 0, y: 0, width: 50, height: 40 }); return [a, f, c].map((x) => ({ ok: x.ok, e: x.error, w: x.width, h: x.height, d: x.dataUrl }));');
      const pics2 = r.map((x, i) => { if (!x.ok) throw new Error(x.e); const f = path.join(tmp, `agent-${i}.png`); fs.writeFileSync(f, Buffer.from(x.d.split(',')[1], 'base64')); return png(f); });
      const tag = await rect(); want(pics2.every((p) => near(p.at(4, 4), [150, 40, 120])), 'wrong colour'); want(pics2[1].h > pics2[0].h * 1.5 && Math.abs(pics2[0].w / pics2[0].h - tag.w / tag.h) < 0.03, pics2.map((p) => `${p.w}x${p.h}`).join(' ')); want(Math.abs(pics2[2].w / pics2[2].h - 50 / 40) < 0.05, `${pics2[2].w}x${pics2[2].h}`);
      const after = await inGuest('[innerWidth, innerHeight]', '/two'); want(Math.abs(after[1] - tag.h) < 2, `the page keeps the size ${after}`); return pics2.map((p) => `${p.w}x${p.h}`).join(', ');
    });
    await step('safe', 'an outside page reaches nothing of the app', async () => {
      await go('/thief'); await till(async () => (await tabs()).some((t) => t.t === 'tried'), 'the page has tried everything', 90000);
      const got = await inGuest('window.got', '/thief'); const bad = Object.entries(got).filter(([, v]) => /THERE/.test(v)); want(bad.length === 0, q(bad)); const held = await app.held(); want(!held.some((h) => /permission|media/.test(q(h))), q(held)); return `${Object.keys(got).length} ways tried`;
    });
    await step('safe', 'nor by going there', async () => {
      const seen = [];
      for (const u of ['tauri://localhost/index.html', 'akronfile://localhost/etc/hosts', 'file:///etc/hosts', 'ipc://localhost/ipc_invoke']) { await go('/'); await title('Page one'); await inGuest(`location.href = ${q(u)}; 1`); await sleep(500); seen.push([u, await guest('return w[0].getURL()'), await inGuest('document.title')]); }
      want(seen.every(([, now, t]) => now.startsWith(web.base) && t === 'Page one'), q(seen));
    });
    await step('safe', 'the shell refuses the bridge to a guest, whatever it calls itself', async () => {
      const r = await guest("const g = w[0]; const h = g.hostWebContents; const out = []; for (const js of ['typeof window.autobot', 'typeof window.__TAURI_INTERNALS__', 'typeof (window.webkit||{}).messageHandlers', 'document.title']) out.push(await g.executeJavaScript(js)); g.send('x', 1); out.push(h !== g); return out");
      want(r[0] === 'undefined' && r[1] === 'undefined', q(r)); return q(r);
    });
    await step('safe', 'a page that grabs the keyboard does not get it', async () => {
      await go('/grab'); await title('Grabs the keyboard'); await app.page("document.querySelector('textarea[aria-label=Message]').focus(); true"); await sleep(1200);
      const r = await app.page("[document.activeElement.tagName, document.hasFocus()]"); const f = await guest('return w.map((x) => x.isFocused())'); want(r[0] === 'TEXTAREA' && f.every((x) => !x), q([r, f])); return q([r, f]);
    });
    await step('safe', 'a store of its own', async () => {
      await go('/'); await title('Page one'); await inGuest("localStorage.setItem('of-the-guest', '1'); 1");
      const a = await app.page("[localStorage.getItem('of-the-guest'), document.cookie]"); const b = await inGuest("[localStorage.getItem('autobot:provider'), document.cookie]"); want(a[0] === null && b[0] === null && b[1] === 'crumb=1', q([a, b])); return q([a, b]);
    });
    await step('live', 'the live preview opens the page of a dev server, stands in its frame, changes width', async () => {
      await app.node(`const x = electron.BrowserWindow.getAllWindows()[0]; ${process.platform === 'linux' ? 'x.setBounds({ x: 0, y: 0, width: 1590, height: 900 })' : process.platform === 'win32' ? 'x.setBounds({ x: 0, y: 0, width: 1900, height: 900 })' : 'x.setSize(1900, 900)'}; return true`); await app.click('IDE', { in: '.ws-mode-btn', ms: 5000 }); await app.until("document.querySelector('[data-testid=ide-live-preview-btn]')", { ms: 30000 }); await app.page("__t.click(document.querySelector('[data-testid=ide-live-preview-btn]')); true");
      const field = "document.querySelector('[data-testid=live-preview-url]')"; await app.until(field); await app.page(`(() => { const i = ${field}; i.focus(); i.select(); __t.type(i, ${q(`${web.base}/talks`)}); i.form.requestSubmit(); return true; })()`);
      await till(async () => (await guest("return w.some((x) => x.getURL().endsWith('/talks'))")), 'the page is there', 15000); const s = await stands('live', BLUE); want(s.inside >= 74 && s.outside === 0, `${s.inside} inside, ${s.outside} outside (${s.p.file})`);
      await app.page("__t.click([...document.querySelectorAll('.lp-devices button')].find((b) => /375/.test(b.title))); true"); await sleep(600); const m = await stands('live-375', BLUE); const w = await inGuest('innerWidth', '/talks');
      want(m.r.w >= 372 && m.r.w <= 376 && Math.abs(w - m.r.w) < 1 && m.inside >= 74 && m.outside === 0, `tag ${m.r.w}, page ${w}, ${m.inside} inside, ${m.outside} outside (${m.p.file})`); await app.page("__t.click([...document.querySelectorAll('.lp-devices button')].pop()); true"); return s.p.file;
    });
    await step('live', 'it lists what went wrong in the page', async () => {
      await app.page("__t.click([...document.querySelectorAll('.lp-pane .ide-icon-btn')].find((b) => b.title === 'Reload')); true"); await app.page("document.querySelector('[data-testid=live-preview-problems]') || __t.click([...document.querySelectorAll('.lp-btn')].find((b) => /problems/.test(b.title))); true");
      const list = () => app.page("[...document.querySelectorAll('.lp-problem')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())"); const parts = [/went wrong/, /careful/, /nothing/, /left alone/, /404.*\/gone/, /x\.png/];
      const l = await till(async () => { const v = await list(); return parts.every((p) => v.some((x) => p.test(x))) && v; }, 'every problem', 15000).catch(async (e) => { throw new Error(`${e.message}: ${q(await list())}`); }); await shoot('live-problems');
      return `${await app.page("document.querySelector('.lp-problems .lp-muted').innerText")}: ${q(l)}`;
    });
    await step('live', 'an element is picked, with its box and text', async () => {
      await app.page("__t.click(document.querySelector('[data-testid=live-preview-inspect]')); true"); await sleep(700);
      await inGuest("(() => { const e = document.querySelector('#b'); const r = e.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, composed: true, clientX: r.x + 3, clientY: r.y + 3 }; for (const t of ['pointermove', 'mousemove', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) e.dispatchEvent(new (t.startsWith('p') ? PointerEvent : MouseEvent)(t, o)); return 1; })()", '/talks');
      const v = await till(() => app.page("(document.querySelector('[data-testid=live-preview-picked]') || {}).innerText"), 'the picked element'); want(/#b/.test(v) && /box/.test(v), v); await shoot('live-picked'); return v.replace(/\s+/g, ' ').slice(0, 160);
    });
    await step('live', 'a server that is not there is said, and its store is not the pane\'s', async () => {
      const own = await guest("const g = w.find((x) => x.getURL().endsWith('/talks')); return [g.session === electron.session.fromPartition('persist:akron-live-preview')]"); want(own[0], 'another store');
      await inGuest("localStorage.setItem('of-the-preview', '1'); 1", '/talks');
      const field = "document.querySelector('[data-testid=live-preview-url]')"; await app.page(`(() => { const i = ${field}; i.focus(); i.select(); __t.type(i, ${q(`${web.dead}/`)}); i.form.requestSubmit(); return true; })()`);
      const v = await till(() => app.page("(document.querySelector('.lp-load-error span') || {}).innerText"), 'the message'); want(/ERR_CONNECTION_REFUSED/.test(v), v); return v;
    });
    await step('more', 'dialogs of a page, downloads', async () => {
      await app.page("(() => { const b = [...document.querySelectorAll('.ws-mode-btn')].find((x) => /Agent/.test(x.innerText)); if (b) __t.click(b); return true; })()"); await app.until("(() => { const i = document.querySelector('.omnibox input'); return Boolean(i && i.getClientRects().length); })()", { what: 'the pane is back' });
      await app.answer('dialog.message', { response: 0 }); await go('/box'); await title('after: true'); const file = path.join(app.home, 'got.bin'); await app.answer('dialog.save', { canceled: false, filePath: file });
      await go('/load'); await title('Downloads'); await inGuest("document.querySelector('#d').click(); 1", '/load'); await till(() => fs.existsSync(file), 'the file'); want(fs.statSync(file).size === 3000, 'size'); const stays = await guest('return w.map((x) => x.getURL())'); want(stays.some((u) => u.endsWith('/load')), `the page stays: ${q(stays)}`);
      const held = (await app.held()).filter((h) => /dialog/.test(q(h))); want(q(held).includes('made here.bin'), q(held)); return `${held.length} dialogs held back`;
    });
    await step('more', 'agent name, cookies come back, cookies cleared', async () => {
      await go('/'); await title('Page one'); const last = web.asked.filter((a) => a.url === '/').pop(); want(/crumb=1/.test(last.cookie) && /Safari/.test(last.agent), q(last));
      await app.node("const s = electron.session.fromPartition('persist:autobot'); return s.clearStorageData().then(() => s.clearCache()).then(() => 1)"); await go('/two'); await title('Page two'); want(web.asked.pop().cookie === '', 'the cookie is still there'); return last.agent;
    });
  } finally {
    const log = app.log(); results.log = log;
    if (shots) fs.writeFileSync(path.join(shots, 'app.log'), log);
    await step('start', 'quits by itself', async () => { want(await app.quit(), 'had to be ended'); });
    web.close(); ai.close();
  }
  return results;
}

module.exports = { check, png };
if (require.main === module) {
  const a = process.argv.slice(2); const of = (k) => (a.includes(k) ? a[a.indexOf(k) + 1] : '');
  if (!a[0] || !fs.existsSync(a[0])) { console.error('usage: guest-check.js <program> [--shots <folder>] [--only pane,nav,agent,safe,live,more] [--show]'); process.exit(1); }
  if (of('--shots')) fs.mkdirSync(of('--shots'), { recursive: true });
  check(path.resolve(a[0]), { shots: of('--shots') && path.resolve(of('--shots')), only: of('--only') ? of('--only').split(',') : null, show: require('./drive').shown(a) }).then((r) => { const bad = r.filter((x) => !x.ok).length; console.log(bad ? `${bad} of ${r.length} failed` : `all ${r.length} ok`); process.exit(bad ? 1 : 0); }, (e) => { console.error(e.stack); process.exit(1); });
}
