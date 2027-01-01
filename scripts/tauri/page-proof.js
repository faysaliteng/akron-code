#!/usr/bin/env node
'use strict';
// The area "page" on a running test build, unseen: right-click menu, dialogs, pictures, PDF, foreign pages
// (docs/RUST-PORT.md, 2c). Every check compares with what Electron gives.
//   node scripts/tauri/page-proof.js <program> [--only menu,capture] [--keep <folder>] [--show]
// --show (GitHub's machines only): the window stands on the screen, with real sheets, file windows and menus.
const fs = require('fs');
const http = require('http');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
const { launch, screen, shown, sleep } = require('./drive');

const PNG = require('pngjs').PNG;
const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1].split(',') : null; })();
const keep = (() => { const i = process.argv.indexOf('--keep'); return i > 0 ? process.argv[i + 1] : ''; })();

/** In the app's back end: shorthands for the checks. */
const show = shown(); const win32 = process.platform === 'win32'; const mac = process.platform === 'darwin';
const NODE = `const channel = require('./channel'); const area = channel.area('page'); const win = electron.BrowserWindow.getAllWindows()[0]; const wait = (ms) => new Promise((r) => setTimeout(r, ms));`;

async function main(bin) {
  let bad = 0; const results = []; if (keep) fs.mkdirSync(keep, { recursive: true });
  const app = await launch({ bin, unseen: !show && process.platform !== 'linux', env: { ...(show || process.platform === 'linux' ? { AKRON_DRIVE_HOLD: '1' } : {}), AKRON_MOCK_MIC: '1' }, onLog: process.env.AKRON_LOG ? (t) => process.stderr.write(t) : null });
  const node = (js, o) => app.node(`${NODE}\n${js}`, o);
  const check = async (group, name, fn) => {
    if (only && !only.includes(group)) return;
    const t = Date.now();
    try { const note = await fn(); results.push({ group, name, ok: true }); console.log(`ok   ${group}: ${name} (${Date.now() - t} ms)${note ? ` ${note}` : ''}`); } catch (e) {
      bad += 1; results.push({ group, name, ok: false }); console.log(`FAIL ${group}: ${name} (${Date.now() - t} ms) ${String(e.message || e).split('\n').slice(0, 12).join('\n     ')}`);
    }
  };
  // A site of our own: a page of known colours, one that fails, an answer of 404.
  const colours = '<!doctype html><title>Colours</title><style>html,body{margin:0;background:#fff}i{position:absolute;width:100px;height:50px}</style><i style="left:0;top:0;background:#ff0000"></i><i style="left:100px;top:0;background:#00ff00"></i><i style="left:0;top:50px;background:#0000ff"></i><i style="left:100px;top:50px;background:#336699"></i>';
  // The sign-in page of test/helpers/verify-ui-electron.cjs: the same flow, now in the Rust app.
  const shop = (apiOk) => `<!doctype html><html><head><title>Shop login</title><link rel="stylesheet" href="/missing.css">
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
  const server = http.createServer((q, r) => {
    if (q.url === '/shop' || q.url === '/shop-ok') { r.setHeader('content-type', 'text/html'); r.end(shop(q.url === '/shop-ok')); return; }
    if (q.url === '/api/login') { r.statusCode = 500; r.end('{"error":"db down"}'); return; }
    if (q.url === '/api/login-ok') { let t = ''; q.on('data', (c) => { t += c; }); q.on('end', () => { r.setHeader('content-type', 'application/json'); r.end(t); }); return; }
    if (q.url === '/colours') { r.setHeader('content-type', 'text/html'); r.end(colours); return; }
    if (q.url === '/broken') { r.setHeader('content-type', 'text/html'); r.end(`${colours}<img src="/not-there.png"><script>console.error('alice was here', 42); fetch('/also-missing').catch(() => {}); setTimeout(() => { nobody(); }, 50)</script><p>text for the facts</p><a id="on" href="/next">on</a>`); return; }
    if (q.url === '/next') { r.setHeader('content-type', 'text/html'); r.end('<title>Next</title><p>next page</p>'); return; }
    if (q.url === '/moves') { r.statusCode = 302; r.setHeader('location', '/next'); r.end(); return; }
    r.statusCode = 404; r.end('no');
  });
  const base = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));
  try {
    await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 40000 }); // the back end answers before the window is there
    const place = await node("return area.call('test', { label: win._label, do: 'where' })"); // the program itself ends as soon as anything can be seen
    console.log(`the app's window: ${JSON.stringify(place)}`);
    if (process.platform === 'darwin' && !show && (place.x > -10000 || place.seen)) throw new Error('the window is not outside the screens');
    await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 40000 });

    // ---- the right-click menu, in the app's own window
    await app.page(`{ const d = document.createElement('div'); d.id = 'proof'; d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#fff;color:#000;font:16px/20px sans-serif'; d.innerHTML = '<a id=pa href="https://example.com/x" style="position:absolute;left:10px;top:10px">a link</a><p id=pp style="position:absolute;left:10px;top:40px;margin:0">some plain words</p><textarea id=pt style="position:absolute;left:10px;top:80px;width:300px;height:40px">alice recieve bob</textarea><div id=own style="position:absolute;left:10px;top:200px">own menu</div><div id=stop style="position:absolute;left:210px;top:200px">stops it</div><input id=pw type=password value=secret style="position:absolute;left:10px;top:230px">'; document.body.append(d); const c = document.createElement('canvas'); c.width = 60; c.height = 40; const x = c.getContext('2d'); x.fillStyle = '#336699'; x.fillRect(0, 0, 60, 40); const i = new Image(); i.id = 'pi'; i.alt = 'a picture'; i.src = c.toDataURL(); i.style.cssText = 'position:absolute;left:10px;top:140px'; d.append(i); document.getElementById('own').addEventListener('contextmenu', (e) => e.preventDefault()); document.getElementById('stop').addEventListener('contextmenu', (e) => e.stopImmediatePropagation()); } true`);
    const menuAt = async (id, prepare = '', dx = 20, ms = 10000) => {
      await app.held();
      const at = await app.page(`${prepare}; (() => { const r = document.getElementById('${id}').getBoundingClientRect(); return { x: r.x + Math.min(${dx}, r.width / 2), y: r.y + Math.min(10, r.height / 2) }; })()`);
      await node(`win.webContents.once('context-menu', (_e, p) => { globalThis.__params = { ...p, frame: undefined }; }); globalThis.__params = null; await area.call('test', { label: win._label, do: 'rightClick', x: ${at.x}, y: ${at.y} }); return true;`);
      let held = [];
      for (const end = Date.now() + ms; !held.length && Date.now() < end;) { await sleep(50); held = (await app.held()).filter((h) => h.op === 'menu.popup'); }
      return { items: held.length ? held[0].a.template.map((t) => (t.type === 'separator' ? '-' : `${t.label}${t.enabled === false ? ' (off)' : ''}`)) : null, template: held.length ? held[0].a.template : [], params: await node('return globalThis.__params') };
    };
    const press = (m, label) => node(`require('./electron-shim/menu').onMenuClick({ id: ${JSON.stringify(m.template.find((t) => t.label === label).id)} }); await wait(300); return true;`);
    await check('menu', 'a link', async () => { const m = await menuAt('pa'); assert.deepStrictEqual(m.items, [mac ? 'Copy' : 'Copy (off)', 'Copy Link Address', 'Select All'], JSON.stringify(m)); /* a right click on a Mac selects what it hits */ assert.strictEqual(m.params.linkURL, 'https://example.com/x'); assert.strictEqual(m.params.linkText, 'a link'); return JSON.stringify(m.items); });
    // WebKitGTK takes a selection away when the right button comes down on it before it was ever drawn, 2 ms after it was made: no hand is that quick.
    await check('menu', 'a selection', async () => { let m; for (let n = 0; n < 4; n += 1) { await app.page("getSelection().selectAllChildren(document.getElementById('pp')); true"); await sleep(250 * 2 ** n); m = await menuAt('pp'); if (m.params.selectionText) break; } assert.strictEqual(m.params.selectionText, 'some plain words'); assert.ok(m.items.includes('Copy'), JSON.stringify(m.items)); return JSON.stringify(m.items); });
    await check('menu', 'an image, and "Copy Image" puts it on the clipboard', async () => {
      const m = await menuAt('pi', 'getSelection().removeAllRanges()');
      assert.strictEqual(m.params.mediaType, 'image'); assert.strictEqual(m.params.hasImageContents, true);
      assert.deepStrictEqual(m.items, ['Copy Image', 'Save Image As…', '-', 'Copy', 'Select All'], JSON.stringify(m));
      await node("globalThis.__was = electron.clipboard.writeImage; globalThis.__img = null; electron.clipboard.writeImage = (i) => { globalThis.__img = i.toPNG().toString('base64'); }; return true;");
      await press(m, m.items.find((x) => /^Copy Image$/.test(x)));
      const got = await node('for (let i = 0; i < 40 && !globalThis.__img; i += 1) await wait(50); electron.clipboard.writeImage = globalThis.__was; return globalThis.__img;');
      const p = PNG.sync.read(Buffer.from(got, 'base64'));
      assert.deepStrictEqual([p.width, p.height, ...p.data.subarray(0, 4)], [60, 40, 0x33, 0x66, 0x99, 255]);
      return JSON.stringify(m.items);
    });
    await check('menu', '"Save Image As" asks where and writes the file', async () => {
      const m = await menuAt('pi'); const to = path.join(app.home, 'saved.png');
      await app.answer('dialog.save', { canceled: false, filePath: to });
      await press(m, m.items.find((x) => /^Save Image/.test(x)));
      for (let i = 0; i < 40 && !fs.existsSync(to); i += 1) await sleep(50);
      const asked = (await app.held()).find((h) => h.op === 'dialog.save');
      await app.answer('dialog.save', { canceled: true });
      assert.strictEqual(PNG.sync.read(fs.readFileSync(to)).width, 60);
      return `asked for ${path.basename(asked.a.defaultPath)}`;
    });
    // Windows loads its dictionaries for the first word, which can take seconds; on the main thread the whole app would stand still meanwhile.
    // Before the checks of the word itself: what replaces a word wants it to be the last thing that was clicked.
    if (win32) await check('menu', 'while a word is looked up the app works on, and a click elsewhere is the one that counts', async () => {
      const spelling = (more = '') => node(`return await area.call('test', { label: win._label, do: 'spelling'${more} });`); await spelling(', hold: 6000');
      try {
        await menuAt('pt', "document.getElementById('pt').focus()", 65, 0); const m = await menuAt('pa'); const { open } = await spelling();
        assert.ok(m.items && m.items.includes('Copy Link Address'), JSON.stringify(m.items)); assert.strictEqual(open, 1, 'the word was answered before the other menu came');
        for (const end = Date.now() + 30000; (await spelling()).open && Date.now() < end;) await sleep(100);
        await sleep(500); assert.strictEqual((await spelling()).open, 0); assert.deepStrictEqual((await app.held()).filter((h) => h.op === 'menu.popup'), [], 'the menu of the word came over the other one');
      } finally { await spelling(', hold: 0'); }
    });
    await check('menu', 'a misspelt word in a text field', async () => { const m = await menuAt('pt', "document.getElementById('pt').focus()", 65); assert.strictEqual(m.params.selectionText, mac ? 'recieve' : '', 'on a Mac alone the click selects the word'); assert.strictEqual(m.params.isEditable, true); assert.strictEqual(m.params.misspelledWord, 'recieve', JSON.stringify(m.params)); assert.ok(m.params.dictionarySuggestions.includes('receive'), JSON.stringify(m.params.dictionarySuggestions)); return `${JSON.stringify(m.items)} ${JSON.stringify(m.params.dictionarySuggestions)}`; });
    const value = () => app.page("document.getElementById('pt').value");
    await check('menu', 'the word is replaced; undo and redo', async () => {
      await node("win.webContents.replaceMisspelling('receive'); await wait(400); return true;"); assert.strictEqual(await value(), 'alice receive bob');
      await node('win.webContents.undo(); await wait(400); return true;'); assert.strictEqual(await value(), 'alice recieve bob');
      await node('win.webContents.redo(); await wait(400); return true;'); assert.strictEqual(await value(), 'alice receive bob');
    });
    await check('menu', 'Select All, Cut and Paste of the menu do it', async () => {
      const at = "(() => { const t = document.getElementById('pt'); t.focus(); })()";
      let m = await menuAt('pt', at); await press(m, 'Select All');
      assert.deepStrictEqual(await app.page("(() => { const t = document.getElementById('pt'); return [t.selectionStart, t.selectionEnd]; })()"), [0, 17]);
      await node('win.webContents.cut(); await wait(400); return true;'); assert.strictEqual(await value(), '');
      assert.strictEqual(await node(win32 ? 'return electron.clipboard.readText();' : "return area.call('test', { label: win._label, do: 'clipboard' })"), 'alice receive bob');
      await node('win.webContents.paste(); await wait(200); win.webContents.pasteAndMatchStyle(); await wait(400); return true;'); assert.strictEqual(await value(), 'alice receive bobalice receive bob');
      m = await menuAt('pt', at); return JSON.stringify(m.items);
    });
    await check('menu', 'a password is not told', async () => { const m = await menuAt('pw', "document.getElementById('pw').select()"); assert.strictEqual(m.params.selectionText, ''); assert.ok(!JSON.stringify(m.params).includes('secret')); });
    if (process.platform === 'linux') await check('menu', 'an open menu holds up nothing; a chosen line does its work, and who opened it hears that it is closed', async () => {
      // Past the drive's hold (sidecar/drive.js): `area` calls are not held, `host` calls are, so this one goes out as it is.
      const r = await node(`const seen = (more) => area.call('test', { label: win._label, do: 'menu', ...more }); const got = { chosen: 0 }; const menu = electron.Menu.buildFromTemplate([{ label: 'First && last', click: () => { got.chosen += 1; } }, { type: 'separator' }, { label: 'Off', enabled: false }, { label: 'More', submenu: [{ label: 'Below' }] }]);
        const hold = channel.setFilter(null); let shut = false; const end = channel.host('menu.popup', { label: win._label, template: menu._wire() }).then(() => { shut = true; }, (e) => { got.error = String(e.message || e); });
        try { for (let i = 0; i < 60 && !(got.open = await seen()) && !got.error; i += 1) await wait(50); await wait(300); const t = Date.now(); got.page = await win.webContents.executeJavaScript('6 * 7'); got.took = Date.now() - t; got.early = shut; await seen({ choose: 'First & last' }); await Promise.race([end, wait(5000)]); got.shut = shut; await wait(300); got.after = await seen(); } finally { channel.setFilter(hold); } return got;`, { ms: 30000 });
      assert.deepStrictEqual(r.open && r.open.names, ['First & last', '', 'Off', 'More'], JSON.stringify(r)); assert.strictEqual(r.page, 42); assert.strictEqual(r.early, false); assert.strictEqual(r.shut, true, JSON.stringify(r)); assert.strictEqual(r.chosen, 1, JSON.stringify(r)); assert.strictEqual(r.after, null); return JSON.stringify(r);
    });
    await check('menu', 'a page that keeps the click for itself gets no second menu', async () => { const m = await menuAt('own', '', 20, 2000); assert.strictEqual(m.items, null); assert.strictEqual(m.params, null); });
    await check('menu', 'a page that stops the event on its way still gets the menu, twice', async () => { const took = []; for (let i = 0; i < 2; i += 1) { const t = Date.now(); const m = await menuAt('stop'); took.push(Date.now() - t); assert.ok(m.items && m.items.includes('Select All'), `${i}: ${JSON.stringify(m)}`); } return `${took.join(' and ')} ms`; });
    await check('menu', 'a key is told to the back end', async () => { const k = await node("return await new Promise((r) => { win.webContents.once('before-input-event', (_e, i) => r(i)); area.call('test', { label: win._label, do: 'key', key: 'j', code: 38 }); setTimeout(() => r(null), 3000); })"); assert.strictEqual(k && k.type, 'keyDown'); assert.strictEqual(k.key, 'j'); });
    await app.page("document.getElementById('proof').remove(); true").catch(() => {});

    // window.confirm and window.alert of the app's own pages. The page stands still meanwhile, so the answer is set before it asks.
    const asked = async (js, answer) => { await app.held(); await app.answer('dialog.message', { response: answer, checkboxChecked: false }); return { said: await app.page(js), box: (await app.held()).filter((h) => h.op === 'dialog.message').map((h) => JSON.stringify(h.a)) }; };
    await check('question', 'yes is yes and no is no, with the whole text in the box', async () => {
      const text = 'Delete the notebook "a & b"?\n\nIt moves to the Trash. \u09b9\u09cd\u09af\u09be\u0981'; const js = `window.confirm(${JSON.stringify(text)})`;
      const yes = await asked(js, 1); const no = await asked(js, 0); assert.strictEqual(yes.said, true); assert.strictEqual(no.said, false); assert.equal(yes.box.length, 1);
      for (const part of ['a & b', 'It moves to the Trash. \u09b9\u09cd\u09af\u09be\u0981']) assert.ok(yes.box[0].includes(part), yes.box[0].slice(0, 300));
    });
    await check('question', 'a message is shown, and what follows waits for it', async () => { const r = await asked("(() => { const t = Date.now(); window.alert('six'); return typeof t; })()", 0); assert.equal(r.said, 'number'); assert.equal(r.box.length, 1); assert.match(r.box[0], /six/); });
    const slow = async (ms, js) => { // a person who takes that long
      await node(`const d = electron.dialog; const was = d.showMessageBox; d.showMessageBox = () => { d.showMessageBox = was; return new Promise((r) => setTimeout(() => r({ response: 1, checkboxChecked: false }), ${ms})); }; return true;`);
      const t = Date.now(); return [await app.page(js, { ms: ms + 20000 }), Date.now() - t];
    };
    await check('question', 'the page waits as long as the person takes', async () => { const [said, ms] = await slow(75000, "window.confirm('six?')"); assert.strictEqual(said, true); assert.ok(ms >= 74000, `${ms} ms`); return `${ms} ms`; });
    await check('question', 'meanwhile the back end works on, and the window tells of it afterwards', async () => {
      await app.page("window.__later = 0; window.addEventListener('message', (e) => { if (e.data === 'later') window.__later += 1; }); true");
      const waits = slow(3000, "window.confirm('six?')"); await sleep(1000); const n = await node('win.webContents.executeJavaScript("window.postMessage(\'later\', \'*\')").catch(() => {}); return 7;', { ms: 1500 }); assert.equal(n, 7);
      assert.strictEqual((await waits)[0], true); await app.until('window.__later === 1');
    });
    // ---- dialogs: real ones, on the app's own unseen window
    const dialog = async (call, look) => {
      await node(`channel.setFilter(null); globalThis.__answer = undefined; (${call})().then((r) => { globalThis.__answer = r; }, (e) => { globalThis.__answer = String(e); }); return true;`);
      let seen = null;
      for (let i = 0; i < 60 && !seen; i += 1) { await sleep(100); seen = await node("return area.call('test', { label: win._label, do: 'sheet' })"); }
      const note = await look(seen);
      const got = await node('for (let i = 0; i < 60 && globalThis.__answer === undefined; i += 1) await wait(100); return globalThis.__answer === undefined ? "no answer" : globalThis.__answer;');
      return { seen, got, note };
    };
    const pictures = {}; const picture = async (name) => { if (!show || !keep) return; await sleep(700); pictures[name] = path.join(keep, `${process.platform}-${name}.png`); screen(pictures[name]); };
    const pressed = (b) => node(`return area.call('test', { label: win._label, do: 'sheet', press: ${JSON.stringify(b)} })`);
    const take = () => (win32 ? pressed('ok') : (require('./hands').key(36), true)); // the button that Return would press
    await check('dialogs', 'a question: text, buttons, which has Return and which Esc', async () => {
      const { seen, got } = await dialog("() => electron.dialog.showMessageBox(win, { type: 'question', buttons: ['Open', 'Later', 'Never', 'Cancel'], defaultId: 3, cancelId: 1, message: 'Open this link?', detail: 'https://example.com' })", async () => { await picture('question'); return pressed('Never'); });
      assert.deepStrictEqual(got, { response: 2, checkboxChecked: false }, JSON.stringify([seen, got]));
      const key = Object.fromEntries(seen.buttons.filter((b) => b.title).map((b) => [b.title, b.key]));
      assert.deepStrictEqual([key.Open, key.Later, key.Never, seen.default], ['', win32 ? '' : '\u001b', '', 'Cancel'], JSON.stringify(seen)); // Windows does not say which one Esc takes
      if (!win32) assert.ok(seen.said.includes('Open this link?') && seen.said.includes('https://example.com'), JSON.stringify(seen.said));
      if (show && keep) return `picture: ${path.basename(pictures.question)}`;
      return '';
    });
    await check('question', 'the real box of a question that the page asks: OK is yes, Cancel is no', async () => {
      await node('channel.setFilter(null); return true;');
      for (const [press, want] of [['OK', true], ['Cancel', false]]) {
        const said = app.page("window.confirm('six?\\n\\nmore about it')", { ms: 20000 }); let seen = null; for (let i = 0; i < 60 && !seen; i += 1) { await sleep(100); seen = await node("return area.call('test', { label: win._label, do: 'sheet' })"); }
        if (press === 'OK') await picture('asks'); assert.ok(seen, 'no box came'); if (!win32) assert.ok(seen.said.includes('six?') && seen.said.includes('more about it'), JSON.stringify(seen)); await pressed(win32 ? press.toLowerCase() : press);
        assert.strictEqual(await said, want, press);
      }
    });
    await check('dialogs', 'one that is given up is closed with its cancel button', async () => {
      const { got } = await dialog("() => { const c = new AbortController(); globalThis.__abort = () => c.abort(); return electron.dialog.showMessageBox(win, { buttons: ['Yes', 'No'], defaultId: 0, message: 'Still there?', signal: c.signal }); }", () => node('globalThis.__abort(); return true;'));
      assert.deepStrictEqual(got, { response: 1, checkboxChecked: false });
      assert.strictEqual(await node("await wait(500); return area.call('test', { label: win._label, do: 'sheet' })"), null);
    });
    await check('dialogs', 'one without a window holds up nothing and is closed the same way', async () => {
      const got = await node("channel.setFilter(null); const c = new AbortController(); const open = electron.dialog.showMessageBox({ buttons: ['Go', 'Stay'], defaultId: 0, message: 'Alone?', checkboxLabel: 'Again', checkboxChecked: true, signal: c.signal }); await wait(500); const alive = await win.webContents.executeJavaScript('1 + 1'); c.abort(); return [alive, await open];");
      assert.deepStrictEqual(got, [2, { response: 1, checkboxChecked: true }]);
    });
    // macOS draws these two in a program of its own, which no unseen run can make transparent: only where nobody sits.
    if (process.platform === 'linux') await check('dialogs', 'open and save windows open and are cancelled', async () => {
      const a = await dialog("() => { const c = new AbortController(); globalThis.__abort = () => c.abort(); return electron.dialog.showOpenDialog(win, { title: 'Choose', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Pictures', extensions: ['png', 'jpg'] }, { name: 'All Files', extensions: ['*'] }], signal: c.signal }); }", (s) => { assert.ok(s, 'no window'); return pressed('cancel'); });
      assert.deepStrictEqual(a.got, { canceled: true, filePaths: [] });
      const b = await dialog("() => { const c = new AbortController(); globalThis.__abort = () => c.abort(); return electron.dialog.showSaveDialog(win, { title: 'Export', defaultPath: 'export.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }], signal: c.signal }); }", (s) => { assert.ok(s, 'no window'); assert.strictEqual(s.name, 'export.pdf'); return pressed('cancel'); });
      assert.deepStrictEqual(b.got, { canceled: true, filePath: '' });
      return `${a.seen.class}, ${b.seen.class}`;
    });
    else if (show) {
      const files = (kind, o) => `() => electron.dialog.${kind}(win, ${JSON.stringify(o)})`;
      await check('dialogs', 'a window for a file is cancelled', async () => {
        const v = await dialog(files('showOpenDialog', { title: 'Choose', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Pictures', extensions: ['png', 'jpg'] }, { name: 'All Files', extensions: ['*'] }] }), async (s) => { assert.ok(s, 'no window'); await picture('open'); return pressed('cancel'); });
        assert.deepStrictEqual(v.got, { canceled: true, filePaths: [] }, JSON.stringify(v)); return v.seen.class;
      });
      await check('dialogs', 'a window for a folder gives the folder it stands in', async () => {
        const dir = path.join(app.home, 'a project'); fs.mkdirSync(dir, { recursive: true });
        const v = await dialog(files('showOpenDialog', { title: 'Open project', defaultPath: dir, properties: ['openDirectory', 'createDirectory'] }), async (s) => { assert.ok(s, 'no window'); await picture('folder'); return take(); });
        assert.deepStrictEqual([v.got.canceled, (v.got.filePaths || []).map((f) => fs.realpathSync(f))], [false, [fs.realpathSync(dir)]], JSON.stringify(v));
      });
      await check('dialogs', 'a window for saving gives the name it proposes', async () => {
        const to = path.join(app.home, 'export.pdf');
        const v = await dialog(files('showSaveDialog', { title: 'Export', defaultPath: to, filters: [{ name: 'PDF', extensions: ['pdf'] }] }), async (s) => { assert.ok(s, 'no window'); await picture('save'); return take(); });
        assert.deepStrictEqual([v.got.canceled, path.basename(v.got.filePath || ''), fs.realpathSync(path.dirname(v.got.filePath || app.root))], [false, 'export.pdf', fs.realpathSync(app.home)], JSON.stringify(v));
      });
      await check('dialogs', 'a right-click menu is drawn, and its line does what it says', async () => {
        await app.page("{ const d = document.createElement('textarea'); d.id = 'drawn'; d.value = 'three small words'; d.style.cssText = 'position:fixed;left:40px;top:120px;width:300px;height:80px;z-index:2147483647'; document.body.append(d); d.focus(); d.setSelectionRange(0, 0); true }");
        await node("await area.call('test', { label: win._label, do: 'rightClick', x: 200, y: 180 }); return true;"); const look = (press) => node(`return area.call('test', { label: win._label, do: 'menu', press: ${JSON.stringify(press)} })`);
        let lines = null; for (let i = 0; i < 50 && !lines; i += 1) { await sleep(100); lines = await look(''); } assert.ok(lines, 'no menu came');
        await picture('menu'); await look('Select All'); await sleep(600);
        const left = await look(''); const on = await app.page("(() => { const d = document.getElementById('drawn'); const v = [d.selectionStart, d.selectionEnd]; d.remove(); return v; })()");
        assert.ok(lines.includes('Paste') && lines.includes('Select All'), JSON.stringify(lines)); assert.strictEqual(left, null, 'it is closed'); assert.deepStrictEqual(on, [0, 17], JSON.stringify(lines)); return JSON.stringify(lines);
      });
    }
    if (only && !only.includes('dialogs')) { /* the filter was never lifted */ } else await node("const held = globalThis.__held = []; channel.setFilter((op, a) => (/^(dialog\\.|notification\\.|shell\\.|menu\\.popup)/.test(op) ? (held.push({ op, a }), Promise.resolve(op === 'dialog.save' ? { canceled: true } : { response: 0 })) : null)); return true;");

    // ---- pictures, foreign pages
    const colour = (p, x, y) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)].map((v) => v.toString(16).padStart(2, '0')).join('');
    await check('capture', 'a page of known colours comes back pixel for pixel', async () => {
      const got = await node(`const w = new electron.BrowserWindow({ show: false, width: 300, height: 200, webPreferences: { javascript: false, partition: 'proof' } }); try { await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(${JSON.stringify(colours)})); const i = await w.webContents.capturePage(); const c = await w.webContents.capturePage({ x: 100, y: 50, width: 100, height: 50 }); return { size: i.getSize(), png: i.toPNG().toString('base64'), part: c.toPNG().toString('base64'), title: w.getTitle(), url: w.webContents.getURL().slice(0, 15) }; } finally { w.destroy(); }`);
      const p = PNG.sync.read(Buffer.from(got.png, 'base64')); const f = p.width / 300;
      if (keep) fs.writeFileSync(path.join(keep, 'colours.png'), Buffer.from(got.png, 'base64'));
      assert.ok(f === 1 || f === 2, JSON.stringify(got.size)); assert.strictEqual(p.height, 200 * f);
      let wrong = 0; const want = (x, y) => (x < 200 * f && y < 100 * f ? (y < 50 * f ? (x < 100 * f ? 'ff0000ff' : '00ff00ff') : (x < 100 * f ? '0000ffff' : '336699ff')) : 'ffffffff');
      const seen = new Map();
      for (let y = 0; y < p.height; y += 1) for (let x = 0; x < p.width; x += 1) { const c = colour(p, x, y); if (c !== want(x, y)) { wrong += 1; seen.set(`${want(x, y)}>${c}`, (seen.get(`${want(x, y)}>${c}`) || 0) + 1); } }
      assert.strictEqual(wrong, 0, `${wrong} of ${p.width * p.height} pixels: ${JSON.stringify([...seen].slice(0, 6))}`);
      const c = PNG.sync.read(Buffer.from(got.part, 'base64')); assert.deepStrictEqual([c.width, c.height, colour(c, 0, 0), colour(c, c.width - 1, c.height - 1)], [100 * f, 50 * f, '336699ff', '336699ff']);
      return `${p.width}x${p.height}, scale ${f}`;
    });
    await check('capture', 'the app\'s own window', async () => {
      const got = await node("const i = await win.webContents.capturePage(); return { size: i.getSize(), css: await win.webContents.executeJavaScript('[innerWidth, innerHeight]'), png: i.toPNG().toString('base64') };");
      if (keep) fs.writeFileSync(path.join(keep, 'app.png'), Buffer.from(got.png, 'base64'));
      const p = PNG.sync.read(Buffer.from(got.png, 'base64')); assert.strictEqual(p.width % got.css[0], 0); const all = new Set(); for (let i = 0; i < p.data.length; i += 4 * 97) all.add(p.data.readUInt32BE(i)); assert.ok(all.size > 20, `${all.size} colours`); return `${p.width}x${p.height}, ${all.size} colours`;
    });
    // WebKit lets the microphone of a page that nobody sees wait until it is seen; Chromium (Windows) has no such rule. The microphone is one that the web view makes up.
    await check('voice', 'the microphone opens while the window is hidden, a second and a third time after it was closed, and while it is minimised', async () => {
      const r = await node(`const out = {}; const was = { seen: win.isVisible(), small: win.isMinimized() };
        const ask = () => win.webContents.executeJavaScript("Promise.race([navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => { const t = s.getAudioTracks()[0]; const l = t.label; t.stop(); return { opened: true, label: l, page: document.visibilityState }; }, (e) => ({ error: e.name + ': ' + e.message, page: document.visibilityState })), new Promise((r) => setTimeout(() => r({ waits: true, page: document.visibilityState }), 9000))])");
        win.hide(); await wait(1500); out.hidden = await ask(); await wait(700); out.again = await ask(); await wait(700); out.third = await ask(); await wait(700); out.after = await win.webContents.executeJavaScript('document.visibilityState'); if (was.seen) { win.show(); await wait(800); win.minimize(); await wait(1500); out.small = await ask(); await wait(700); out.smallAgain = await ask(); win.restore(); await wait(500); } return out;`, { ms: 80000 });
      for (const k of ['hidden', 'again', 'third']) assert.ok(r[k].opened, `${k}: ${JSON.stringify(r)}`); assert.strictEqual(r.after, 'hidden', `the page must know again that nobody sees it: ${JSON.stringify(r)}`); if (r.small) assert.ok(r.small.opened && r.smallAgain.opened, JSON.stringify(r)); return JSON.stringify(r);
    });
    await check('verify', 'the check of a made page: pictures, errors, requests, facts, a step', async () => {
      const got = await node(`const v = require('app/electron/verify-ui.js'); const r = await v.capture({ url: ${JSON.stringify(`${base}/broken`)}, sizes: ['phone'], waitMs: 700, steps: [{ action: 'click', selector: '#on' }, { action: 'wait', ms: 400 }], outDir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-verify-ui-')) }); return { ...r, shots: r.shots.map((s) => ({ ...s, dataUrl: s.dataUrl.length })) };`, { ms: 40000 });
      if (keep && got.shots[0]) fs.copyFileSync(got.shots[0].file, path.join(keep, 'phone.jpg'));
      assert.strictEqual(got.loadError, ''); assert.strictEqual(got.shots.length, 1, JSON.stringify(got)); assert.strictEqual(got.facts.title, 'Next', JSON.stringify(got));
      assert.ok(got.steps.every((s) => s.ok), JSON.stringify(got.steps));
      assert.ok(got.consoleErrors.some((t) => /alice was here 42/.test(t)) && got.consoleErrors.some((t) => /nobody/.test(t)), JSON.stringify(got.consoleErrors));
      assert.ok(got.failedRequests.some((t) => /not-there\.png/.test(t.url) && /404/.test(t.what)) && got.failedRequests.some((t) => /also-missing/.test(t.url) && /404/.test(t.what)), JSON.stringify(got.failedRequests));
      return JSON.stringify({ console: got.consoleErrors, requests: got.failedRequests.map((x) => x.what) });
    });
    await check('verify', 'a sign-in flow passes, a broken API is caught, the close-up is cropped', async () => {
      const out = await node(`const vu = require('app/electron/verify-ui.js'); const { nativeImage } = electron; const path = require('path'); const base = ${JSON.stringify(base)};
        const flow = [{ action: 'type', selector: '#email', text: 'alice@example.test' }, { action: 'type', selector: '#pw', text: 'pw-not-real' }, { action: 'check', selector: '#terms' }, { action: 'select', selector: '#plan', text: 'pro' }, { action: 'press', selector: '#pw', key: 'Enter' }, { action: 'wait', selector: '.dashboard', ms: 2500 }];
        const good = await vu.capture({ url: base + '/shop-ok', sizes: ['desktop'], waitMs: 200, steps: flow });
        const bad = await vu.capture({ url: base + '/shop', sizes: ['desktop', 'phone'], waitMs: 200, steps: [{ action: 'type', selector: '#email', text: 'alice@example.test' }, { action: 'click', selector: 'button[type=submit]' }, { action: 'wait', selector: '.dashboard', ms: 1500 }] });
        const missing = await vu.capture({ url: base + '/shop', sizes: ['phone'], waitMs: 200, steps: [{ action: 'click', selector: '#nope' }, { action: 'type', selector: '#email', text: 'never' }] });
        const crop = vu.cropFailure(bad, { size: 'desktop', x: 0, y: 0.05, w: 0.5, h: 0.3 }, { nativeImage });
        return { good: { steps: good.steps, failed: good.failedRequests }, bad: { steps: bad.steps, failed: bad.failedRequests, shots: bad.shots.map((s) => s.size) }, missing: missing.steps, shot: bad.shots[0].file, crop: { name: crop ? path.basename(crop) : '', size: crop ? nativeImage.createFromPath(crop).getSize() : null, full: nativeImage.createFromPath(bad.shots[0].file).getSize() } };`, { ms: 90000 });
      if (keep) fs.copyFileSync(out.shot, path.join(keep, 'shop.jpg'));
      assert.deepStrictEqual(out.good.steps.map((s) => [s.action, s.ok]), [['type', true], ['type', true], ['check', true], ['select', true], ['press', true], ['wait', true]], JSON.stringify(out.good.steps));
      assert.deepStrictEqual(out.good.failed.map((f) => `${f.url.replace(base, '')} ${f.what}`), ['/missing.css 404 (stylesheet)']);
      const waited = out.bad.steps.find((s) => s.action === 'wait'); assert.strictEqual(waited.ok, false); assert.match(waited.error, /nothing matched \.dashboard within 1500 ms/);
      assert.ok(out.bad.failed.some((f) => f.method === 'POST' && /\/api\/login$/.test(f.url) && /^500/.test(f.what)), JSON.stringify(out.bad.failed));
      assert.deepStrictEqual(out.bad.shots, ['desktop', 'phone']); assert.strictEqual(out.bad.failed.length, 2, JSON.stringify(out.bad.failed));
      assert.deepStrictEqual(out.missing.map((s) => [s.n, s.ok]), [[1, false]]); assert.match(out.missing[0].error, /no element matches #nope/);
      assert.strictEqual(out.crop.name, 'failure.jpg'); assert.ok(out.crop.size.width < out.crop.full.width && out.crop.size.height < out.crop.full.height, JSON.stringify(out.crop));
      return JSON.stringify(out.crop);
    });
    await check('verify', 'a page that is not there is an error with Electron\'s number', async () => {
      const closed = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
      const got = await node(`const v = require('app/electron/verify-ui.js'); return (await v.capture({ url: 'http://127.0.0.1:${closed}/', sizes: ['phone'] })).loadError;`, { ms: 40000 });
      assert.strictEqual(got, `ERR_CONNECTION_REFUSED (-102) at http://127.0.0.1:${closed}/`); return got;
    });
    await check('foreign', 'a page drawn unseen stands outside every screen and is drawn', async () => {
      const got = await node(`const w = new electron.BrowserWindow({ show: false, width: 300, height: 200, webPreferences: { offscreen: true, partition: 'proof' } }); try { await w.loadURL('${base}/colours'); const frames = await w.webContents.executeJavaScript('new Promise((r) => { let n = 0; const t = performance.now(); const f = () => { n += 1; if (performance.now() - t > 500) r(n); else requestAnimationFrame(f); }; f(); setTimeout(() => r(n), 5000); })'); return { frames, where: await area.call('test', { label: w._label, do: 'where' }), visible: await w.webContents.executeJavaScript('document.visibilityState') }; } finally { w.destroy(); }`);
      assert.ok(got.where.x <= -10000 && (show || (got.where.alpha === 1 && !got.where.seen)), JSON.stringify(got)); // `seen` is any window of the app: in a visible run its own one assert.ok(got.frames >= 3, JSON.stringify(got)); return JSON.stringify(got);
    });
    await check('foreign', 'going elsewhere: asked for, refused, redirected; a promise is waited for', async () => {
      const got = await node(`const w = new electron.BrowserWindow({ show: false, webPreferences: { partition: 'proof' } }); const log = []; let allow = false; w.webContents.on('will-navigate', (e, u) => { log.push('will ' + new URL(u).pathname); if (!allow) e.preventDefault(); }); w.webContents.on('will-redirect', (_e, u) => log.push('redirect ' + new URL(u).pathname)); const go = (p) => w.webContents.executeJavaScript('location.href = ' + JSON.stringify(p) + '; 1'); try { await w.loadURL('${base}/moves'); log.push(await w.webContents.executeJavaScript('document.title')); await go('/colours'); await wait(500); log.push(await w.webContents.executeJavaScript('new Promise((r) => setTimeout(() => r(document.title), 50))')); allow = true; await go('/colours'); await wait(700); log.push(await w.webContents.executeJavaScript('var t = document.title; t')); log.push(await w.webContents.executeJavaScript('nobody()').catch((e) => e.message)); return log; } finally { w.destroy(); }`);
      assert.deepStrictEqual(got.slice(0, 6), ['redirect /next', 'Next', 'will /colours', 'Next', 'will /colours', 'Colours'], JSON.stringify(got)); assert.match(got[6], /nobody/); return JSON.stringify(got);
    });
    await check('foreign', 'a foreign page cannot call the app and cannot go to its addresses', async () => {
      const got = await node(`const w = new electron.BrowserWindow({ show: false, webPreferences: { partition: 'proof' } }); try { await w.loadURL('${base}/colours'); const call = await w.webContents.executeJavaScript("(async () => { try { return 'came through: ' + JSON.stringify(await window.__TAURI_INTERNALS__.invoke('ipc_invoke', { channel: 'autobot:getVersion', args: '[]' })); } catch (e) { return 'refused: ' + e; } })()"); await w.webContents.executeJavaScript("location.href = 'tauri://localhost/index.html'; 1"); await wait(500); return [call, await w.webContents.executeJavaScript('location.href'), await w.webContents.executeJavaScript('typeof window.autobot')]; } finally { w.destroy(); }`);
      assert.match(got[0], /^refused/); assert.strictEqual(got[1], `${base}/colours`); assert.strictEqual(got[2], 'undefined'); return got[0].slice(0, 120);
    });

    // ---- PDF
    const pdfOf = (file) => require('./pdf-read').read(fs.readFileSync(file));
    await check('pdf', 'known text on two sheets, size and margins as Electron\'s', async () => {
      const html = '<!doctype html><style>body{margin:0;font:16px/20px Helvetica}#b{break-before:page;background:#336699;color:#fff}#r{width:96px;height:96px;background:#f00}</style><p style="margin:0">alice writes to bob</p><div id=r></div><p id=b>the second sheet</p>';
      const got = await node(`const w = new electron.BrowserWindow({ show: false, webPreferences: { javascript: false } }); try { await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(${JSON.stringify(html)})); return { a4: (await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } })).toString('base64'), letter: (await w.webContents.printToPDF({ pageSize: 'Letter', landscape: true, margins: { top: 0.75, bottom: 0.75, left: 0.75, right: 0.75 } })).toString('base64') }; } finally { w.destroy(); }`, { ms: 60000 });
      const dir = keep || app.home; for (const k of ['a4', 'letter']) fs.writeFileSync(path.join(dir, `${k}.pdf`), Buffer.from(got[k], 'base64'));
      const a = await pdfOf(path.join(dir, 'a4.pdf')); assert.strictEqual(a.length, 2, JSON.stringify(a)); assert.match(a[0].text, /alice writes to bob/); assert.match(a[1].text, /the second sheet/);
      assert.ok(Math.abs(a[0].w - 595) <= 1 && Math.abs(a[0].h - 842) <= 1, JSON.stringify(a));
      assert.ok(Math.abs(a[0].red - 72) < 1.5 && Math.abs(a[0].first - 28.8) < 1.5, `96 pixels are ${a[0].red} points, from ${a[0].first}`);
      const l = await pdfOf(path.join(dir, 'letter.pdf')); assert.deepStrictEqual([Math.round(l[0].w), Math.round(l[0].h)], [792, 612], JSON.stringify(l)); return `${a.length} sheets of ${a[0].w} x ${a[0].h}, 96 pixels are ${a[0].red} points`;
    });
    await check('answers', 'an answer that comes when the page does not wait for it any more harms nobody', async () => {
      // The page's own way to the back end, copied from one real question and then given up at every moment of its way.
      const n = await app.page(`(async () => {
        const real = window.fetch; let one = null; window.fetch = function (u, o) { if (!one && /ipc:|ipc\\.localhost/.test(String(u))) one = [u, o]; return real.apply(this, arguments); };
        try { await window.autobot.getVersion(); } finally { window.fetch = real; } if (!one) return 'the page asks in another way';
        let gone = 0, came = 0; const end = Date.now() + 12000;
        while (Date.now() < end) await Promise.all(Array.from({ length: 24 }, async (_, i) => { const c = new AbortController(); setTimeout(() => c.abort(), (i % 12) / 2); try { await (await real(one[0], { ...one[1], signal: c.signal })).text(); came += 1; } catch (e) { gone += 1; } }));
        return [gone, came]; })()`, { ms: 60000 });
      assert.match(String((await app.page('window.autobot.getVersion()')).app), /^\d/); return Array.isArray(n) ? `${n[0]} given up, ${n[1]} came` : n;
    });
    if (win32 && results.some((r) => !r.ok && /known (?:colours|text)/.test(r.name))) {
      // Which kind of page it is that gives no picture or no PDF: one line for each, no check of its own.
      const file = path.join(app.home, 'kind.html'); fs.writeFileSync(file, '<!doctype html><title>kind</title><p>kind');
      for (const js of [true, false]) for (const url of [`${base}/colours`, 'data:text/html,<p>kind', require('url').pathToFileURL(file).href]) {
        const said = await node(`const t = Date.now(); let step = 'load'; const w = new electron.BrowserWindow({ show: false, width: 300, height: 200, webPreferences: { javascript: ${js}, partition: 'proof' } }); const all = (async () => { await w.loadURL(${JSON.stringify(url)}); step = 'picture after ' + (Date.now() - t); await w.webContents.capturePage(); step = 'PDF after ' + (Date.now() - t); await w.webContents.printToPDF({}); return 'all well after ' + (Date.now() - t); })().catch((e) => step + ': ' + e.message); try { return await Promise.race([all, wait(22000).then(() => 'stuck at ' + step)]); } finally { w.destroy(); }`, { ms: 40000 }).catch((e) => String(e.message).slice(0, 200));
        console.log(`     scripts ${js ? 'on ' : 'off'} ${url.slice(0, 5)}: ${said}`);
        if (/stuck/.test(said)) console.log(app.log().split('\n').filter((l) => /^\[trace\] \d+ page/.test(l)).slice(-8).map((l) => `       ${l.slice(0, 240)}`).join('\n'));
      }
    }
  } finally {
    await node('for (const w of electron.BrowserWindow.getAllWindows().slice(1)) w.destroy(); return true;').catch(() => {});
    if (bad || process.env.AKRON_TAIL) console.log(app.log().split('\n').filter((l) => /page|panic|bridge/i.test(l)).slice(-25).join('\n'));
    const clean = await app.quit(); server.close();
    console.log(`${results.filter((r) => r.ok).length} of ${results.length} good; the app ${clean ? 'ended by itself' : 'had to be stopped'}`);
  }
  return bad ? 1 : 0;
}

if (require.main === module) main(path.resolve(process.argv[2])).then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });
module.exports = { main };
