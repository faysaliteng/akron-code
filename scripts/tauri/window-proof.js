#!/usr/bin/env node
'use strict';
// The area "window" on a running test build, unseen (docs/RUST-PORT.md, 2c): what SwoopDive needs of the windows, shortcuts,
// several windows, connections of other pages. Where the system can say it, another program is asked and not the app.
//   node scripts/tauri/window-proof.js <program> [--only swoopdive,keys] [--show]
// --show (GitHub's machines only): the windows stand on the screen; Windows needs it, there the mouse is a real one.
const assert = require('assert');
const { execFileSync } = require('child_process');
const { launch, shown, sleep } = require('./drive');

const program = process.argv[2] && require('path').resolve(process.argv[2]);
const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1].split(',') : null; })();
const mac = process.platform === 'darwin'; const show = shown();

/** In the app's back end: shorthands for the checks. */
const NODE = `const { BrowserWindow, app } = electron; const area = require('./channel').area('window'); const win = BrowserWindow.getAllWindows()[0];
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const ask = (w, more) => w._q.then(() => area.call('test', { label: w._label, ...more }));
const until = async (f, what) => { for (let i = 0; i < 100; i += 1) { const v = await f(); if (v) return v; await wait(50); } throw new Error('did not come: ' + what); };`;

/** macOS's own list of this program's windows. Unseen they have a hundredth of the solidity they ask for (src/unseen.rs). */
function listed(pid) {
  const js = `ObjC.import('CoreGraphics'); const l = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0))); JSON.stringify(l.filter((w) => w.kCGWindowOwnerPID === ${pid}).map((w) => ({ id: w.kCGWindowNumber, alpha: w.kCGWindowAlpha${process.argv.includes('--show') ? '' : ' * 100'}, layer: w.kCGWindowLayer, sharing: w.kCGWindowSharingState, on: !!w.kCGWindowIsOnscreen, x: w.kCGWindowBounds.X, w: w.kCGWindowBounds.Width })))`;
  return JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8', timeout: 20000 }));
}

/** What the X server knows of the windows that a program can bring to the front, from the lowest to the highest. */
function known() {
  const x = (...a) => { try { return execFileSync('xprop', a, { encoding: 'utf8', timeout: 5000 }); } catch (_) { return ''; } };
  const front = (/0x[0-9a-f]+/.exec(x('-root', '_NET_ACTIVE_WINDOW')) || [''])[0];
  return (x('-root', '_NET_CLIENT_LIST_STACKING').match(/0x[0-9a-f]+/g) || []).map((id) => {
    const t = x('-id', id, 'WM_NAME', '_NET_WM_STATE', '_NET_WM_WINDOW_OPACITY', 'WM_TRANSIENT_FOR'); const o = /OPACITY\(CARDINAL\) = (\d+)/.exec(t);
    return { id, name: (/WM_NAME\([A-Z0-9_]+\) = "(.*)"/.exec(t) || ['', ''])[1], above: /_STATE_ABOVE/.test(t), alpha: o ? Number(o[1]) / 0xffffffff : 1, over: (/TRANSIENT_FOR.*(0x[0-9a-f]+)/.exec(t) || ['', ''])[1], front: id === front };
  });
}

/** On a Mac somebody works: a program that does not end by itself when one of its windows can be seen is not started. */
function guarded(bin) {
  if (!mac || process.env.GITHUB_ACTIONS) return;
  if (!require('fs').readFileSync(bin).includes('this test run can be seen, so it ends')) { console.error(`not started: ${bin} has no guard against being seen (src-tauri/src/unseen.rs, exit 86)`); process.exit(86); }
}

async function main(bin) {
  guarded(bin);
  let bad = 0;
  const app = await launch({ bin, unseen: !show && process.platform !== 'linux', env: show || process.platform === 'linux' ? { AKRON_DRIVE_HOLD: '1' } : {}, onLog: process.env.AKRON_LOG ? (t) => process.stderr.write(t) : null });
  const node = (js, o) => app.node(`${NODE}\n${js}`, o);
  const front = () => { try { return Number(/\bpid"?\s*=\s*(\d+)/.exec(execFileSync('/bin/sh', ['-c', 'lsappinfo info -only pid "$(lsappinfo front)"'], { encoding: 'utf8' }))[1]); } catch (_) { return 0; } };
  let looks = 0; let took = 0;
  const watch = mac && !show ? setInterval(() => { const p = front(); if (p) looks += 1; if (p && p === app.pid) took += 1; }, 400) : null;
  const check = async (group, name, fn) => {
    if (only && !only.includes(group)) return;
    const t = Date.now();
    try { const note = await fn(); console.log(`ok   ${group}: ${name} (${Date.now() - t} ms)${note ? ` ${note}` : ''}`); } catch (e) { bad += 1; console.log(`FAIL ${group}: ${name} (${Date.now() - t} ms) ${String(e.message || e).split('\n').slice(0, 14).join('\n     ')}`); }
  };
  const of = (id) => { const w = listed(app.pid).find((x) => x.id === id); assert.ok(w, `macOS knows no window ${id}`); return w; };
  try {
    await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 40000 });
    const MADE = ['a window that is made while others are closing stays', async () => {
        const v = await node(`const channel = require('./channel'); const bad = []; const end = Date.now() + 60000; let made = 0; // GitHub's Mac needs a second and more for each window
          const soon = (p, what) => Promise.race([p, new Promise((_r, no) => setTimeout(() => no(new Error('no answer in 30 s: ' + what)), 30000))]); const state = (w) => channel.host('window.call', { label: w._label, m: 'state' });
          for (let i = 0; i < 40 && Date.now() < end; i += 1) {
            const make = () => { const w = new BrowserWindow({ width: 400, height: 300, show: false, transparent: i % 2 === 0, frame: i % 2 === 1 }); w.loadURL('about:blank').catch(() => {}); return w; };
            const old = [make(), make(), make()]; try { await soon(Promise.all(old.map((w) => w._q)), 'three new windows'); } catch (e) { bad.push(e.message); } for (const w of old) w.destroy(); const next = [make(), make()];
            for (const w of next) try { await soon(w._q, 'the window made while others closed'); await soon(state(w), 'its state'); await wait(15); await soon(state(w), 'its state, later'); made += 1; } catch (e) { bad.push(e.message); }
            for (const w of next) w.destroy();
          } return { bad, made };`, { ms: 120000 });
        assert.deepStrictEqual(v.bad, []); assert.ok(v.made >= 16, `only ${v.made} windows`); return `${v.made} windows`;
    }];
    if (mac) {
      await check('swoopdive', 'the window fades and is solid again', async () => {
        const { id, alpha } = await node('win.setOpacity(0.3); return ask(win);'); assert.ok(Math.abs(alpha - 0.3) < 0.01, String(alpha)); const seen = of(id).alpha;
        await node('win.setOpacity(1); return ask(win);'); assert.ok(Math.abs(seen - 0.3) < 0.01, String(seen)); assert.ok(Math.abs(of(id).alpha - 1) < 0.01); return `macOS says ${seen.toFixed(2)}, then 1`;
      });
      await check('swoopdive', 'the mouse goes through the window for a pull, and not after it', async () => {
        assert.deepStrictEqual(await node('win.setIgnoreMouseEvents(true); const a = (await ask(win)).passes; win.setIgnoreMouseEvents(false); return [a, (await ask(win)).passes];'), [true, false]);
      });
      await check('swoopdive', 'the program that has the windows is known by its number', async () => {
        const v = await node("return until(() => app.shellProcess.pid && { ...app.shellProcess, own: process.pid }, 'the number');"); assert.strictEqual(v.pid, app.pid); assert.notStrictEqual(v.own, app.pid); return JSON.stringify(v);
      });
      await check('swoopdive', 'the app hides as a whole; its window is shown again, the app stays behind', async () => {
        const v = await node("const id = (await ask(win)).id; const before = [app.isHidden(), app.isActive()]; app.hide(); await until(() => app.isHidden(), 'hidden'); const hidden = await ask(win); win.showInactive(); const t = await ask(win); return { id, before, hidden: hidden.shown, shown: t.shown, isKey: t.isKey, active: app.isActive(), says: t.app };");
        if (!show) assert.deepStrictEqual(v.before, [false, false]);
        assert.strictEqual(v.shown, true, JSON.stringify(v)); assert.strictEqual(v.isKey, false); assert.strictEqual(v.active, false);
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
        const v = await node(`let pill = null; for (const w of BrowserWindow.getAllWindows()) if (w !== win && await w.webContents.executeJavaScript("Boolean(document.getElementById('stop'))")) pill = w;
          const at = await pill.webContents.executeJavaScript("(() => { const r = document.getElementById('stop').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
          await ask(pill, at); try { await until(() => globalThis.__stops.length, 'the stop'); } catch (e) { for (const w of BrowserWindow.getAllWindows()) if (w !== win) w.destroy(); throw e; } await wait(200); const all = BrowserWindow.getAllWindows().filter((w) => w !== win); const shown = all.map((w) => w.isVisible()); const active = app.isActive(); for (const w of all) w.destroy(); return { why: globalThis.__stops, shown, active };`);
        assert.deepStrictEqual(v, { why: ['HUD Stop button'], shown: [false, false], active: show ? v.active : false }); return JSON.stringify(v.why);
      });
      await check('swoopdive', ...MADE);
      await check('swoopdive', 'a window with a parent stands over it and goes with it', async () => {
        const v = await node(`const p = new BrowserWindow({ width: 500, height: 400, show: false }); p.loadURL('about:blank'); p.showInactive(); const c = new BrowserWindow({ width: 300, height: 200, show: false, parent: p }); c.loadURL('about:blank');
          const a = await ask(p); const hidden = await ask(c); c.showInactive(); const shown = await ask(c); const level = shown.level; c.setAlwaysOnTop(true, 'floating'); const top = await ask(c); c.setAlwaysOnTop(false); const back = await ask(c); p.destroy(); await wait(300); return { a: a.id, hidden, shown, level, top: top.level, back: back.level, gone: c.isDestroyed(), left: BrowserWindow.getAllWindows().length };`);
        assert.deepStrictEqual([v.hidden.shown, v.hidden.parent, v.shown.shown, v.shown.parent === v.a, v.shown.isKey], [false, null, true, true, false], JSON.stringify(v));
        assert.deepStrictEqual([v.level, v.top, v.back, v.gone, v.left], [0, 3, 0, true, 1], JSON.stringify(v));
      });
    }
    if (process.platform === 'win32') {
      // Where the middle of Stop is, in the pixels of the screen.
      const STOP = `for (const w of BrowserWindow.getAllWindows()) if (w !== win && await w.webContents.executeJavaScript("Boolean(document.getElementById('stop'))")) {
          const r = await w.webContents.executeJavaScript("(() => { const r = document.getElementById('stop').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"); const b = w.getBounds(); const k = electron.screen.getDisplayMatching(b).scaleFactor; return { x: (b.x + r.x) * k, y: (b.y + r.y) * k }; } return null;`;
      await node("electron.app.focus?.(); win.show(); await wait(800); return true;");
      await check('swoopdive', 'the window fades and is solid again', async () => {
        const v = await node('win.setOpacity(0.3); await wait(200); const a = (await ask(win)).alpha; win.setOpacity(1); await wait(200); return [a, (await ask(win)).alpha];');
        assert.ok(Math.abs(v[0] - 0.3) < 0.01 && v[1] === 1, `Windows says ${v}`);
      });
      await check('swoopdive', 'the mouse goes through the window for a pull, and not after it', async () => {
        assert.deepStrictEqual(await node('win.setIgnoreMouseEvents(true); const a = (await ask(win)).passes; win.setIgnoreMouseEvents(false); return [a, (await ask(win)).passes];'), [true, false]);
      });
      await check('swoopdive', 'the program that has the windows is known by its number', async () => {
        const v = await node("return until(() => app.shellProcess.pid && { ...app.shellProcess, own: process.pid }, 'the number');"); assert.strictEqual(v.pid, app.pid); assert.notStrictEqual(v.own, app.pid);
      });
      await check('swoopdive', 'the sign (computer-hud.js): over everything, not in pictures, never the keyboard', async () => {
        const v = await node(`const was = process.env.AKRON_NO_DIALOG; delete process.env.AKRON_NO_DIALOG; const hud = require('app/electron/computer-hud'); globalThis.__stops = []; hud.onStop((why) => globalThis.__stops.push(why));
          try { await hud.showAction({ x: 200, y: 200, label: 'Proof' }); } finally { process.env.AKRON_NO_DIALOG = was; } hud.setSession({ active: true }); /* as while a run is going on: otherwise the sign goes by itself after 4.5 s, and PowerShell can take longer to click */ await wait(800);
          const all = BrowserWindow.getAllWindows().filter((w) => w !== win); return Promise.all(all.map(async (w) => ({ ...(await ask(w)), url: w.webContents.getURL() })));`);
        assert.strictEqual(v.length, 2, JSON.stringify(v)); for (const w of v) assert.deepStrictEqual([w.shown, w.top, w.quiet, w.front, w.guard], [true, true, true, false, 0x11], JSON.stringify(w));
        assert.deepStrictEqual(v.map((w) => w.passes).sort(), [false, true], 'the mouse goes through the big one only');
      });
      await check('swoopdive', 'the first click on Stop counts, with the real mouse', async () => {
        const at = await node(STOP); const hands = require('./hands'); const lies = hands.under(at.x, at.y);
        if (process.env.GITHUB_WORKSPACE) { const { screen } = require('./drive'); try { screen(require('path').join(process.env.GITHUB_WORKSPACE, 'test-output', 'stop.png')); } catch (_) { /* a picture is only for us */ } }
        console.log(`     Stop at ${JSON.stringify(at)}; there lies ${lies}`);
        hands.click(at.x, at.y);
        const v = await node("try { await until(() => globalThis.__stops.length, 'the stop'); } finally { await wait(200); require('app/electron/computer-hud').setSession({ active: false }); globalThis.__shown = BrowserWindow.getAllWindows().filter((w) => w !== win).map((w) => w.isVisible()); for (const w of BrowserWindow.getAllWindows()) if (w !== win) w.destroy(); } return { why: globalThis.__stops, shown: globalThis.__shown };");
        assert.deepStrictEqual(v, { why: ['HUD Stop button'], shown: [false, false] });
      });
      // Once, on 1 January, a click on Stop did not count in a run, and nobody could say whether the sign or the click was at fault. So it is pressed ten times, on a sign that has just been made and on one that comes again, and a click that does not count says what lay there.
      await check('swoopdive', 'a click on Stop counts ten times out of ten, with the real mouse', async () => {
        const hands = require('./hands'); const missed = []; const took = [];
        for (let i = 1; i <= 10; i += 1) {
          await node(`const hud = require('app/electron/computer-hud'); if (${i === 1 || i === 6}) for (const w of BrowserWindow.getAllWindows()) if (w !== win) w.destroy(); globalThis.__stops = []; hud.clearStop(); const was = process.env.AKRON_NO_DIALOG; delete process.env.AKRON_NO_DIALOG;
            hud.setSession({ active: true }); try { await hud.showAction({ x: 200, y: 200, label: 'Round ${i}' }); } finally { process.env.AKRON_NO_DIALOG = was; } await wait(${i % 2 ? 900 : 100}); return true;`);
          const at = await node(STOP); assert.ok(at, `round ${i}: there is no Stop`); hands.click(at.x, at.y); const t = Date.now();
          const seen = () => node("const t = Date.now(); while (!globalThis.__stops.length && Date.now() - t < 5000) await wait(25); return { stops: globalThis.__stops, sign: BrowserWindow.getAllWindows().filter((w) => w !== win).map((w) => ({ shown: w.isVisible(), at: w.getBounds() })) };");
          let v = await seen(); took.push(Date.now() - t);
          if (v.stops.length !== 1) { const lay = hands.under(at.x, at.y); const first = v; hands.click(at.x, at.y); v = await seen(); missed.push(`round ${i}: ${first.stops.length} stops at ${JSON.stringify(at)}; there lies ${lay}; the sign ${JSON.stringify(first.sign)}; after a second click ${v.stops.length}`); }
        }
        await node("require('app/electron/computer-hud').setSession({ active: false }); for (const w of BrowserWindow.getAllWindows()) if (w !== win) w.destroy(); return true;");
        assert.deepStrictEqual(missed, []); return `10 of 10, each known within ${Math.max(...took)} ms`;
      });
      await check('swoopdive', ...MADE);
      await check('swoopdive', 'a window with a parent stands over it and goes with it', async () => {
        const v = await node(`const p = new BrowserWindow({ width: 500, height: 400, show: false }); p.loadURL('about:blank'); p.showInactive(); const c = new BrowserWindow({ width: 300, height: 200, show: false, parent: p }); c.loadURL('about:blank'); c.showInactive(); await wait(500);
          const a = await ask(p); const shown = await ask(c); p.destroy(); await wait(600); const left = c.isDestroyed(); if (!left) c.destroy(); return { a: a.id, shown, left };`);
        assert.deepStrictEqual([v.shown.shown, v.shown.parent, v.shown.front, v.left], [true, v.a, false, true], JSON.stringify(v));
      });
    }
    if (process.platform === 'linux') {
      await node('win.show(); await wait(1500); return true;');
      await check('swoopdive', 'the window fades and is solid again', async () => {
        const own = (await node('win.setTitle("The proof"); win.setOpacity(0.3); await wait(400); return (await ask(win)).alpha;')); const seen = known().find((w) => w.name === 'The proof');
        await node('win.setOpacity(1); await wait(400); return true;'); const after = known().find((w) => w.name === 'The proof');
        assert.ok(Math.abs(own - 0.3) < 0.01, `GTK says ${own}`); assert.ok(seen && Math.abs(seen.alpha - 0.3) < 0.01, `the X server says ${JSON.stringify(seen)}`); assert.strictEqual(after.alpha, 1);
      });
      await check('swoopdive', 'the sign (computer-hud.js) stands over everything and leaves the keyboard where it is', async () => {
        const v = await node(`const was = process.env.AKRON_NO_DIALOG; delete process.env.AKRON_NO_DIALOG; const hud = require('app/electron/computer-hud'); try { await hud.showAction({ x: 200, y: 200, label: 'Proof' }); } finally { process.env.AKRON_NO_DIALOG = was; }
          await wait(1200); const all = BrowserWindow.getAllWindows().filter((w) => w !== win); return Promise.all(all.map(async (w) => ({ ...(await ask(w)), url: w.webContents.getURL() })));`);
        const x = known(); assert.strictEqual(v.length, 2, JSON.stringify(v)); assert.ok(v.every((w) => w.shown && !w.front && !w.takesFocus), JSON.stringify(v));
        const own = x.findIndex((w) => w.name === 'The proof'); assert.ok(own >= 0 && x[own].front, `the app's window keeps the keyboard: ${JSON.stringify(x)}`);
        const lie = x.filter((w, i) => i !== own && i > own && w.above); assert.ok(lie.length >= 1 || x.length === 1, `it lies over the window: ${JSON.stringify(x)}`); return JSON.stringify(x.map((w) => [w.name, w.above]));
      });
      await check('swoopdive', 'a window with a parent stands over it and goes with it', async () => {
        const v = await node(`const p = new BrowserWindow({ width: 500, height: 400, show: false, title: 'Parent' }); p.loadURL('about:blank'); p.showInactive(); const c = new BrowserWindow({ width: 300, height: 200, show: false, parent: p, title: 'Child' }); c.loadURL('about:blank');
          c.showInactive(); await wait(1000); globalThis.__two = [p, c]; return { p: await ask(p), c: await ask(c), of: c.getParentWindow() === p };`);
        const x = known(); await node('globalThis.__two[0].destroy(); await wait(600); return true;'); const gone = await node('return globalThis.__two[1].isDestroyed();');
        assert.ok(v.p.shown && v.c.shown && v.c.parent && v.of, JSON.stringify(v)); assert.ok(!v.p.front && !v.c.front, `neither takes the keyboard: ${JSON.stringify(v)}`); assert.strictEqual(gone, true, 'the child goes with it');
        const [a, c] = ['Parent', 'Child'].map((n) => x.findIndex((w) => w.name === n)); assert.ok(a >= 0 && c > a && x[c].over === x[a].id, JSON.stringify(x));
      });
    }
  } finally {
    if (watch) clearInterval(watch);
    const clean = await app.quit();
    if (process.env.AKRON_KEEP_LOG) require('fs').writeFileSync(process.env.AKRON_KEEP_LOG, app.log());
    const lines = app.log().split('\n').filter((l) => /\[tauri-bridge\]|panicked/.test(l)); if (lines.length) console.log(`the app said:\n     ${[...new Set(lines)].slice(0, 20).join('\n     ')}`);
    if (watch && (took || !looks)) { bad += 1; console.log(`FAIL the app was in front ${took} times of ${looks}`); } else if (watch) console.log(`ok   never in front (${looks} looks)`);
    if (!clean) { bad += 1; console.log('FAIL it did not quit by itself'); }
  }
  console.log(bad ? `${bad} failed` : 'all well');
  return bad;
}

main(program).then((n) => process.exit(n ? 1 : 0), async (e) => { console.error(e); await sleep(10); process.exit(1); });
