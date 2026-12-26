#!/usr/bin/env node
'use strict';
// The area "window" on a running test build, unseen (docs/RUST-PORT.md, 2c): what SwoopDive needs of the windows, shortcuts,
// several windows, connections of other pages. Where the system can say it, another program is asked and not the app.
//   node scripts/tauri/window-proof.js <program> [--only swoopdive,keys]
const assert = require('assert');
const { execFileSync } = require('child_process');
const { launch, sleep } = require('./drive');

const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1].split(',') : null; })();
const mac = process.platform === 'darwin';

/** In the app's back end: shorthands for the checks. */
const NODE = `const { BrowserWindow, app } = electron; const area = require('./channel').area('window'); const win = BrowserWindow.getAllWindows()[0];
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const ask = (w, more) => w._q.then(() => area.call('test', { label: w._label, ...more }));
const until = async (f, what) => { for (let i = 0; i < 100; i += 1) { const v = await f(); if (v) return v; await wait(50); } throw new Error('did not come: ' + what); };`;

/** macOS's own list of this program's windows. */
function listed(pid) {
  const js = `ObjC.import('CoreGraphics'); const l = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0))); JSON.stringify(l.filter((w) => w.kCGWindowOwnerPID === ${pid}).map((w) => ({ id: w.kCGWindowNumber, alpha: w.kCGWindowAlpha, layer: w.kCGWindowLayer, sharing: w.kCGWindowSharingState, on: !!w.kCGWindowIsOnscreen, x: w.kCGWindowBounds.X, w: w.kCGWindowBounds.Width })))`;
  return JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8', timeout: 20000 }));
}

/** On a Mac somebody works: a program that does not end by itself when one of its windows can be seen is not started. */
function guarded(bin) {
  if (!mac || process.env.GITHUB_ACTIONS) return;
  if (!require('fs').readFileSync(bin).includes('a window of this unseen run can be seen, so it ends')) { console.error(`not started: ${bin} has no guard against being seen (ops/page/mac.rs, exit 86)`); process.exit(86); }
}

async function main(bin) {
  guarded(bin);
  let bad = 0;
  const app = await launch({ bin, onLog: process.env.AKRON_LOG ? (t) => process.stderr.write(t) : null });
  const node = (js, o) => app.node(`${NODE}\n${js}`, o);
  const front = () => { try { return Number(/\bpid"?\s*=\s*(\d+)/.exec(execFileSync('/bin/sh', ['-c', 'lsappinfo info -only pid "$(lsappinfo front)"'], { encoding: 'utf8' }))[1]); } catch (_) { return 0; } };
  let looks = 0; let took = 0;
  const watch = mac ? setInterval(() => { const p = front(); if (p) looks += 1; if (p && p === app.pid) took += 1; }, 400) : null;
  const check = async (group, name, fn) => {
    if (only && !only.includes(group)) return;
    const t = Date.now();
    try { const note = await fn(); console.log(`ok   ${group}: ${name} (${Date.now() - t} ms)${note ? ` ${note}` : ''}`); } catch (e) { bad += 1; console.log(`FAIL ${group}: ${name} (${Date.now() - t} ms) ${String(e.message || e).split('\n').slice(0, 14).join('\n     ')}`); }
  };
  const of = (id) => { const w = listed(app.pid).find((x) => x.id === id); assert.ok(w, `macOS knows no window ${id}`); return w; };
  try {
    await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 40000 });
    if (mac) {
      await check('swoopdive', 'the window fades and is solid again', async () => {
        const { id, alpha } = await node('win.setOpacity(0.3); return ask(win);'); assert.ok(Math.abs(alpha - 0.3) < 0.01, String(alpha)); const seen = of(id).alpha;
        await node('win.setOpacity(1); return ask(win);'); assert.ok(Math.abs(seen - 0.3) < 0.01, String(seen)); assert.strictEqual(of(id).alpha, 1); return `macOS says ${seen.toFixed(2)}, then 1`;
      });
      await check('swoopdive', 'the mouse goes through the window for a pull, and not after it', async () => {
        assert.deepStrictEqual(await node('win.setIgnoreMouseEvents(true); const a = (await ask(win)).passes; win.setIgnoreMouseEvents(false); return [a, (await ask(win)).passes];'), [true, false]);
      });
      await check('swoopdive', 'the program that has the windows is known by its number', async () => {
        const v = await node("return until(() => app.shellProcess.pid && { ...app.shellProcess, own: process.pid }, 'the number');"); assert.strictEqual(v.pid, app.pid); assert.notStrictEqual(v.own, app.pid); return JSON.stringify(v);
      });
      await check('swoopdive', 'the app hides as a whole; its window is shown again, the app stays behind', async () => {
        const v = await node("const id = (await ask(win)).id; const before = [app.isHidden(), app.isActive()]; app.hide(); await until(() => app.isHidden(), 'hidden'); const hidden = await ask(win); win.showInactive(); const t = await ask(win); return { id, before, hidden: hidden.shown, shown: t.shown, isKey: t.isKey, active: app.isActive(), says: t.app };");
        assert.deepStrictEqual(v.before, [false, false]); assert.strictEqual(v.shown, true, JSON.stringify(v)); assert.strictEqual(v.isKey, false); assert.strictEqual(v.active, false);
        const on = of(v.id).on; assert.strictEqual(on, true, 'macOS shows it'); return JSON.stringify(v);
      });
      await check('swoopdive', 'the sign (computer-hud.js): over everything, on every desktop, not in pictures, never the keyboard', async () => {
        const v = await node(`const was = process.env.AKRON_NO_DIALOG; delete process.env.AKRON_NO_DIALOG;
          const loads = []; app.on('web-contents-created', (_e, wc) => wc.on('did-navigate', (_x, u) => loads.push(u)));
          const hud = require('app/electron/computer-hud'); globalThis.__hud = hud; globalThis.__stops = []; hud.onStop((why) => globalThis.__stops.push(why));
          try { await hud.showAction({ x: 200, y: 200, label: 'Proof' }); } finally { process.env.AKRON_NO_DIALOG = was; }
          const all = BrowserWindow.getAllWindows().filter((w) => w !== win); return { loads, windows: await Promise.all(all.map(async (w) => ({ ...(await ask(w)), label: w._label, url: w.webContents.getURL(), protected: w.isContentProtected(), focusable: w.isFocusable() }))) };`);
        assert.strictEqual(v.windows.length, 2, JSON.stringify(v));
        for (const w of v.windows) {
          const o = of(w.id);
          assert.deepStrictEqual([w.level, w.allSpaces, w.transient, w.fullScreen, w.besideFullScreen, w.canBeKey, w.movable, w.quiet, w.protected, w.shown], [1000, true, true, false, true, false, false, true, true, true], JSON.stringify(w));
          assert.strictEqual(o.layer, 1000); assert.strictEqual(o.sharing, 0, 'no program gets a picture of it'); assert.strictEqual(o.on, true);
        }
        assert.ok(v.loads.length === 2 && v.loads.every((u) => /\.html/.test(u)), `each loads its page and nothing before it: ${JSON.stringify(v.loads)}`);
        assert.deepStrictEqual(v.windows.map((w) => w.passes).sort(), [false, true], 'the mouse goes through the big one only');
        return v.windows.map((w) => `level ${w.level}`).join(', ');
      });
      await check('swoopdive', 'the first click on Stop counts, though the app is not in front', async () => {
        const v = await node(`const pill = BrowserWindow.getAllWindows().find((w) => w !== win && !w.akronPasses);
          const at = await pill.webContents.executeJavaScript("(() => { const r = document.getElementById('stop').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
          await ask(pill, at); await until(() => globalThis.__stops.length, 'the stop'); await wait(200); const all = BrowserWindow.getAllWindows().filter((w) => w !== win); const shown = all.map((w) => w.isVisible()); const active = app.isActive(); for (const w of all) w.destroy(); return { why: globalThis.__stops, shown, active };`);
        assert.deepStrictEqual(v, { why: ['HUD Stop button'], shown: [false, false], active: false }); return JSON.stringify(v.why);
      });
      await check('swoopdive', 'a window with a parent stands over it and goes with it', async () => {
        const v = await node(`const p = new BrowserWindow({ width: 500, height: 400, show: false }); p.loadURL('about:blank'); p.showInactive(); const c = new BrowserWindow({ width: 300, height: 200, show: false, parent: p }); c.loadURL('about:blank');
          const a = await ask(p); const hidden = await ask(c); c.showInactive(); const shown = await ask(c); const level = shown.level; c.setAlwaysOnTop(true, 'floating'); const top = await ask(c); c.setAlwaysOnTop(false); const back = await ask(c); p.destroy(); await wait(300); return { a: a.id, hidden, shown, level, top: top.level, back: back.level, gone: c.isDestroyed(), left: BrowserWindow.getAllWindows().length };`);
        assert.deepStrictEqual([v.hidden.shown, v.hidden.parent, v.shown.shown, v.shown.parent === v.a, v.shown.isKey], [false, null, true, true, false], JSON.stringify(v));
        assert.deepStrictEqual([v.level, v.top, v.back, v.gone, v.left], [0, 3, 0, true, 1], JSON.stringify(v));
      });
    }
  } finally {
    if (watch) clearInterval(watch);
    const clean = await app.quit();
    if (process.env.AKRON_KEEP_LOG) require('fs').writeFileSync(process.env.AKRON_KEEP_LOG, app.log());
    const lines = app.log().split('\n').filter((l) => /\[tauri-bridge\]|panicked/.test(l)); if (lines.length) console.log(`the app said:\n     ${[...new Set(lines)].slice(0, 20).join('\n     ')}`);
    if (mac && (took || !looks)) { bad += 1; console.log(`FAIL the app was in front ${took} times of ${looks}`); } else if (mac) console.log(`ok   never in front (${looks} looks)`);
    if (!clean) { bad += 1; console.log('FAIL it did not quit by itself'); }
  }
  console.log(bad ? `${bad} failed` : 'all well');
  return bad;
}

main(process.argv[2]).then((n) => process.exit(n ? 1 : 0), async (e) => { console.error(e); await sleep(10); process.exit(1); });
