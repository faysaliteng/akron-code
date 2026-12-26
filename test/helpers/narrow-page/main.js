'use strict';
// Opens the built page in a window nobody sees, at every width it is asked for, and writes down what measure.js finds.
//   electron test/helpers/narrow-page/main.js <what.json> <out.json> [folder for pictures]
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const [what, out, pics] = process.argv.slice(-3).filter((a) => !a.endsWith('main.js')); const root = path.join(__dirname, '..', '..', '..');
const { variants, css, dist = path.join(root, 'dist') } = JSON.parse(fs.readFileSync(what, 'utf8'));
const measure = fs.readFileSync(path.join(__dirname, 'measure.js'), 'utf8');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'akron-narrow-'))); if (app.dock) app.dock.hide();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const seeds = new Map(); // window → what it shows
const talk = (now) => [
  { id: 'm1', role: 'user', content: 'Open the mail page and answer Omar that 80 euros is fine and that he can pick up the desk on Friday after five.', at: 1798160000000 },
  { id: 'm2', role: 'assistant', content: 'The reply to Omar is written: 80 euros is fine, and he can pick up the desk on Friday after five.\n\nShould I send this reply to Omar Haddad as it stands?', at: 1798160038000, elapsedMs: 38000, model: now.model || 'claude-sonnet-5-6' },
];
ipcMain.on('seed', (e) => {
  const now = seeds.get(e.sender.id);
  const settings = { theme: now.theme || 'dark', locale: now.locale || 'en', firstRunDone: true, surfaceFinish: 'emerald-carbon' };
  const conv = { id: 'c1', title: 'Answer Omar about the desk he wants to pick up', cwd: '/work/desk', createdAt: 1798160000000, updatedAt: 1798160038000, messages: talk(now) };
  const provider = { baseURL: '', model: now.model || 'claude-sonnet-5-6', oauthProvider: 'claude:made-up', routingMode: 'direct' };
  e.returnValue = { settings, wide: now.width || 1240, answers: now.answers || {}, storage: { 'autobot:settings': settings, 'autobot:convs': [conv], 'autobot:activeId': '"c1"', 'autobot:openTabs': ['c1'], 'autobot:workbenchMode': JSON.stringify(now.view || 'agent'), 'autobot:workspace:c1': '"/work/desk"',
    'autobot:provider': provider, 'autobot:sessionConfigs': { c1: { provider } }, 'akron:deepdive-chats': now.swoopdive ? ['c1'] : [], 'autobot:envPaneClosed': now.pane ? '0' : '1' } };
});
const report = []; const errors = []; const left = variants.map((v, i) => ({ ...v, i }));
async function lane(_x, nr) {
  const w = new BrowserWindow({ show: false, width: 1240, height: 860, webPreferences: { partition: `narrow-${nr}`, preload: path.join(__dirname, 'preload.js'), contextIsolation: false, sandbox: false, backgroundThrottling: false } });
  w.setMinimumSize(300, 300); const js = (c) => w.webContents.executeJavaScript(c, true);
  w.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(String(e.message).slice(0, 300)); });
  const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(c)) return true; await wait(80); } return false; };
  /** The window has this width and shape, and nothing in the page has moved for a while. */
  const stands = async (width, compact) => { await until(`innerWidth === ${width} && document.documentElement.classList.contains('akron-compact') === ${compact}`); const at = () => js("[...document.querySelectorAll('.app :is(div, aside, main, textarea, button)')].slice(0, 900).reduce((n, e) => { const r = e.getBoundingClientRect(); return (n * 31 + Math.round(r.x + r.y * 3 + r.width * 7 + r.height * 11)) | 0; }, 7)"); let was = await at(); for (let i = 0, same = 0; i < 14 && same < 3; i++) { await wait(80); const is = await at(); same = is === was ? same + 1 : 0; was = is; } };
  try {
    for (let now = left.shift(); now; now = left.shift()) {
      seeds.set(w.webContents.id, now); const add = (x) => report.push({ i: now.i, ...x });
      w.setContentSize(1240, 830); await w.loadFile(path.join(dist, 'index.html'));
      if (!await until("!!document.querySelector('.composer textarea')")) { add({ label: [now.view, now.locale].join('-'), faults: ['the page did not open: ' + (errors.pop() || '')] }); continue; }
      await wait(now.view === 'ide' ? 1800 : 700); if (css) await w.webContents.insertCSS(fs.readFileSync(path.join(root, css), 'utf8'));
      if (now.job) { await js('window.__page.start(' + JSON.stringify(now.job) + ')'); await until("!!document.querySelector('button.send.stop')"); await wait(400); }
      const at = () => js(`(() => { const q = (s) => document.querySelector(s); const col = q('.ide-center-col'); const row = q('.xterm-rows'); return { editor: col ? [col.offsetWidth, col.offsetHeight] : null, tabs: [...document.querySelectorAll('.ide-tab')].map((t) => t.innerText.trim()).join('|'), top: Math.min(...[...document.querySelectorAll('.monaco-editor .margin .line-numbers')].map((e) => Number(e.innerText)).filter(Boolean)), lines: (q('.monaco-editor .view-lines') || {}).innerText || '', term: row ? row.innerText : '', tree: (q('.ide-left-sidebar') || {}).innerText || '' }; })()`);
      if (now.view === 'ide') { // the editor is scrolled as a person does it: a click into the text, then Page Down
        const p = await js("(() => { const e = document.querySelector('.monaco-editor .view-lines'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x + 60), y: Math.round(r.y + 30) }; })()");
        if (p) { w.webContents.focus(); for (const type of ['mouseDown', 'mouseUp']) w.webContents.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 }); await wait(150);
          for (let k = 0; k < 2; k++) { w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'PageDown' }); w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'PageDown' }); await wait(150); } }
        await wait(400); }
      const before = now.view === 'ide' ? await at() : null;
      for (const width of now.widths) {
        const compact = !!now.compact; w.setContentSize(width, 830); w.webContents.send('autobot:windowMode', { compact }); await stands(width, compact);
        const faults = await js(measure); const label = [now.view, compact ? 'compact' : now.job ? 'job' : now.swoopdive ? 'on' : 'rest', now.theme || 'dark', now.locale || 'en', width].join('-');
        const sees = await js("Object.fromEntries(Object.entries({ editor: '.ide-center-col', files: '.ide-left-sidebar', bar: '.ide-activity-bar', status: '.statusbar', ideStatus: '.ide-status-bar', list: '.sidebar', talk: '.chat', box: '.composer textarea', stop: '[data-testid=computer-bar-stop]', now: '[data-testid=computer-now]', choice: '[data-testid=swoopdive-switch]', model: '.model-pill', mic: '.mic-btn', send: 'button.send', pane: '.session-pane' }).map(([k, s]) => [k, [...document.querySelectorAll(s)].some((e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0)]))");
        if (pics) fs.writeFileSync(path.join(pics, label + '.png'), (await w.webContents.capturePage()).toPNG());
        const asks = {}; for (const [name, steps] of Object.entries(now.asks || {})) { for (const s of steps) { asks[name] = await js(s); await wait(500); } }
        add({ asks, view: now.view, theme: now.theme || 'dark', locale: now.locale || 'en', job: !!now.job, compact, width, label, faults, sees });
      }
      w.webContents.send('autobot:windowMode', { compact: false }); w.setContentSize(1240, 830); await stands(1240, false);
      if (before) add({ view: now.view, back: true, label: [now.view, now.compact ? 'compact' : 'narrow', 'back'].join('-'), before, after: await at() });
    }
  } catch (e) { report.push({ label: 'the test page', faults: [String((e && e.stack) || e)] }); }
}
app.whenReady().then(async () => {
  await Promise.all(Array.from({ length: Math.min(4, variants.length) }, lane)); report.sort((a, b) => a.i - b.i);
  fs.writeFileSync(out, JSON.stringify({ report, errors: [...new Set(errors)].slice(0, 8) })); app.exit(0);
});
