#!/usr/bin/env node
'use strict';
// The system around the app on a running test build (docs/RUST-PORT.md): a real notification and its click, a link
// akron:// that another program opens, start at login, the sign beside the clock. All of it enters the app in the system, so it runs on GitHub's
// machines alone. Where the system asks a person and nobody can answer, the result says so and counts as failed.
//   node scripts/tauri/system-proof.js <program> --show [--keep <folder>] [--only notification,link,login,tray]
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execFileSync, spawn } = require('child_process');
const { launch, screen, shown, sleep } = require('./drive');
const hands = require('./hands');

const of = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : ''; };
const keep = of('--keep'); const only = of('--only') ? of('--only').split(',') : null;
const mac = process.platform === 'darwin';
const sh = (f, ...a) => { try { return execFileSync(f, a, { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return `${e.stdout || ''}${e.stderr || e.message}`; } };

async function main(bin) {
  let bad = 0; if (keep) fs.mkdirSync(keep, { recursive: true });
  // Windows shows notifications only of a program that it knows: an installed one by its line in the Start menu or its package.
  // This one was never installed, so it is made known here. Without that Windows drops them without a word.
  if (process.platform === 'win32' && process.env.GITHUB_ACTIONS) sh('reg', 'add', 'HKCU\\Software\\Classes\\AppUserModelId\\com.akronbot.app', '/v', 'DisplayName', '/t', 'REG_SZ', '/d', 'Akron Code', '/f');
  // GitHub has switched off the program that draws the banners of macOS, and with it the question whether an app may show any.
  if (mac && process.env.GITHUB_ACTIONS) {
    const gui = `gui/${process.getuid()}`; sh('/bin/launchctl', 'enable', `${gui}/com.apple.notificationcenterui.agent`); sh('/bin/launchctl', 'bootstrap', gui, '/System/Library/LaunchAgents/com.apple.notificationcenterui.plist'); sh('/bin/launchctl', 'kickstart', `${gui}/com.apple.notificationcenterui.agent`); await sleep(4000);
  }
  const app = await launch({ bin, unseen: false, env: { AKRON_DRIVE_SINGLE: '1' }, onLog: process.env.AKRON_LOG ? (t) => process.stderr.write(t) : null });
  const picture = (name) => { if (keep) try { screen(path.join(keep, `${process.platform}-${name}.png`)); } catch (e) { console.log(`     no picture: ${e.message.split('\n')[0]}`); } };
  const check = async (group, name, fn) => {
    if (only && !only.includes(group)) return; const t = Date.now();
    try { const note = await fn(); console.log(`ok   ${group}: ${name} (${Date.now() - t} ms)${note ? ` ${note}` : ''}`); } catch (e) { bad += 1; picture(`${group}-failed`); console.log(`FAIL ${group}: ${name} (${Date.now() - t} ms) ${String(e.stderr || e.message || e).split('\n').slice(0, 8).join('\n     ')}`); }
  };
  const until = async (f, ms, what) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(typeof what === 'function' ? what() : what); await sleep(500); } };
  try {
    await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 40000 });

    await check('notification', 'the system shows it, and its click reaches the app', async () => {
      const title = 'Proof of a notification'; let last = null; let allowed = '';
      await app.node(`const n = globalThis.__n = new electron.Notification({ title: ${JSON.stringify(title)}, body: 'made by a test' }); globalThis.__heard = []; for (const e of ['show', 'click', 'close', 'failed']) n.on(e, (...a) => globalThis.__heard.push([e, e === 'failed' ? String(a[1]) : ''])); n.show(); return true;`);
      const heard = () => app.node('return globalThis.__heard;');
      if (mac) {
        await until(async () => {
          const h = await heard(); if (h.some(([e]) => e === 'show')) return true;
          if (h.length) throw new Error(`the app heard ${JSON.stringify(h)}`);
          last = hands.banner('', ['Allow', 'Erlauben']); if (last.did) allowed = 'permission given in the system\'s banner'; return false;
        }, 40000, () => `macOS asks for permission and nobody can answer here: ${JSON.stringify(last)}`);
        await sleep(1200); picture('notification');
        // A banner goes by itself after a few seconds, and GitHub's Mac shows others at the same time (Tips, a program in the background): those are closed, and ours is shown anew until it is caught.
        for (const other of ['Tips', 'App Background Activity']) hands.banner(other, ['Close', 'Schließen']);
        // A click of the real mouse; a banner that was just fading away takes none, so the next one is tried. Every third time it is pressed as VoiceOver does it.
        let turns = 0; const how = []; await until(async () => {
          const mouse = turns % 3 < 2; turns += 1; last = hands.banner(title, ['AXPress', 'press'], mouse); if (last.did && mouse) hands.click(last.at.x, last.at.y); how.push(last.did ? (mouse ? `mouse ${JSON.stringify(last.at)}` : 'pressed') : 'not there');
          for (let i = 0; last.did && i < 6; i += 1) { if ((await heard()).some(([e]) => e === 'click')) { allowed = `${allowed}${allowed ? ', ' : ''}${how.pop()}`; return true; } await sleep(500); }
          if (turns === 2) picture('notification-again'); await app.node('globalThis.__n.show(); return true;'); await sleep(1100); return false;
        }, 90000, () => `the click did not come (${how.join(', ')}): ${JSON.stringify(last)}`);
      } else {
        await until(async () => { const h = await heard(); if (h.some(([e]) => e === 'failed')) throw new Error(`the app heard ${JSON.stringify(h)}`); return h.length; }, 15000, 'Windows does not say that it was shown');
        const look = () => hands.find(title) || hands.atEdge(title); let at = await until(look, 12000, 'no').catch(() => null);
        // "Do not disturb": it lies in the list. Three ways to open that one: the keys, its address, the bell.
        for (let how = 0; how < 3 && !at; how += 1) { try { hands.notifications(how); allowed = 'it lay in the list of notifications'; } catch (e) { allowed = e.message.slice(0, 200); } await sleep(2500); picture(`notification-list-${how}`); at = await until(look, 6000, 'no').catch(() => null); }
        // An alarm is shown even then.
        if (!at) { allowed = 'as an alarm'; await app.node(`const x = new electron.Notification({ title: ${JSON.stringify(title)}, toastXml: '<toast scenario="alarm" activationType="foreground"><visual><binding template="ToastGeneric"><text>${title}</text><text>made by a test</text></binding></visual><actions><action content="Open" arguments="open" activationType="foreground"/></actions></toast>' }); globalThis.__n2 = x; for (const e of ['click', 'action', 'failed']) x.on(e, (...a) => globalThis.__heard.push([e === 'action' ? 'click' : e, e === 'failed' ? String(a[1]) : ''])); x.show(); return true;`); at = await until(look, 15000, 'no').catch(() => null); }
        // Seen in the pictures of 27 Dec: the list stands open with it, and no program is told so. Its place there is always the same; only a click on it makes the app hear one.
        if (!at && /Proof of a notification/.test(hands.listed('com.akronbot.app'))) { hands.notifications(1); await sleep(3000); allowed = 'at its place in the open list'; at = { x: 1700, y: 165, or: 270 }; } // two of one app lie on each other (165), or below each other (270): seen 31 Dec
        if (!at) { picture('notification'); throw new Error(`it stands neither on the screen nor in the open list of notifications; Windows itself: ${hands.listed('com.akronbot.app')}; the app heard ${JSON.stringify(await heard())}; the screen says ${hands.shownNames()}`); }
        picture('notification'); hands.click(at.x, at.y);
        if (at.or && !(await until(async () => (await heard()).some(([e]) => e === 'click'), 5000, 'no').catch(() => false))) { hands.notifications(1); await sleep(3000); picture('notification-second-place'); hands.click(at.x, at.or); }
      }
      await until(async () => (await heard()).some(([e]) => e === 'click'), 10000, 'the click did not come'); return allowed;
    });

    await check('link', 'akron:// is entered in the system, and one that is opened reaches the app that runs', async () => {
      await app.node("globalThis.__links = []; electron.app.on('open-url', (_e, u) => globalThis.__links.push(u)); electron.app.on('second-instance', (_e, argv) => globalThis.__links.push(...argv.filter((a) => /^akron:/.test(a)))); electron.app.setAsDefaultProtocolClient('akron'); return true;");
      await sleep(3000); let entry = '';
      if (mac) execFileSync('/usr/bin/open', ['akron://proof/one'], { timeout: 20000 });
      else {
        entry = sh('reg', 'query', 'HKCU\\Software\\Classes\\akron\\shell\\open\\command', '/ve'); assert.ok(entry.toLowerCase().includes('akron-code.exe'), `the registry says: ${entry}`);
        const env = { ...app.env }; delete env.AKRON_DRIVE; spawn('cmd', ['/c', 'start', '', 'akron://proof/one'], { env, stdio: 'ignore', windowsHide: true }).unref();
      }
      const got = await until(async () => { const l = await app.node('return globalThis.__links;'); return l.length && l; }, 25000, () => `no link came${mac ? '' : `; the registry says: ${entry}`}`);
      assert.deepStrictEqual(got, ['akron://proof/one']); assert.strictEqual(await app.node('return electron.BrowserWindow.getAllWindows().length;'), 1);
    });

    await check('login', 'start at login is entered in the system and taken out again', async () => {
      const set = (on) => app.node(`electron.app.setLoginItemSettings({ openAtLogin: ${on} }); for (let i = 0; i < 40; i += 1) { await new Promise((r) => setTimeout(r, 200)); if (electron.app.getLoginItemSettings().openAtLogin === ${on}) return true; } return false;`);
      const says = () => (mac ? sh('sudo', '-n', 'sfltool', 'dumpbtm').split(/\n\s*#\d+:/).filter((b) => b.includes('com.akronbot.tauri')).join('\n') : sh('reg', 'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'));
      const on = await set(true); const then = says();
      if (!on) throw new Error(`the app does not see itself entered; the system says: ${then.slice(0, 600)}; the app: ${app.log().split('\n').filter((l) => /start at login/.test(l)).join(' ')}`);
      if (mac) assert.ok(/enabled/.test(then), `macOS says: ${then.slice(0, 600)}`); else assert.ok(/akron-code\.exe/i.test(then), `the registry says: ${then}`);
      assert.strictEqual(await set(false), true, 'it is taken out'); const after = says(); assert.ok(mac ? !/\[enabled/.test(after) : !/akron-code\.exe/i.test(after), `afterwards the system says: ${after.slice(0, 600)}`);
    });

    await check('tray', 'a click on the sign beside the clock brings the hidden window back', async () => {
      const main = 'electron.BrowserWindow.getAllWindows()[0]'; const visible = () => app.node(`return ${main}.isVisible();`); await app.node(`${main}.hide(); return true;`); await until(async () => !(await visible()), 10000, 'the window does not hide'); await sleep(800);
      let at = null; let where = 'in the bar';
      if (mac) at = await until(() => hands.sign(app.pid), 15000, 'the app has no sign in the menu bar');
      else {
        at = hands.find('Akron Code');
        // Windows keeps the signs of new programs in a small window behind an arrow.
        for (const arrow of ['Show Hidden Icons', 'hidden icons', 'Chevron']) { if (at) break; const a = hands.find(arrow); if (!a) continue; hands.click(a.x, a.y); await sleep(1500); picture('tray-arrow'); at = hands.find('Akron Code'); where = 'behind the arrow'; }
        if (!at) { picture('tray'); throw new Error(`its sign is nowhere; the screen says ${hands.shownNames()}`); }
      }
      picture('tray'); assert.strictEqual(await visible(), false, 'it came back before the click'); hands.click(at.x, at.y); await until(visible, 10000, `the window did not come back after a click at ${JSON.stringify(at)}`); return where;
    });
  } finally {
    const clean = await app.quit(); if (!clean) { bad += 1; console.log('FAIL it did not quit by itself'); }
    const lines = app.log().split('\n').filter((l) => /\[tauri-bridge\]|panicked/.test(l)); if (lines.length) console.log(`the app said:\n     ${[...new Set(lines)].slice(0, 20).join('\n     ')}`);
  }
  console.log(bad ? `${bad} failed` : 'all well');
  return bad;
}

if (!shown() || !process.env.GITHUB_ACTIONS) { console.error('system-proof.js enters the app in the system: only on GitHub\'s machines, with --show'); process.exit(86); }
main(path.resolve(process.argv[2])).then((n) => process.exit(n ? 1 : 0), (e) => { console.error(e); process.exit(1); });
