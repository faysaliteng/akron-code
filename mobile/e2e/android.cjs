'use strict';
// The real Android app in an emulator: started, tapped and looked at through adb; its page over the web view's own debugger
// (debug builds only). What the system draws (permission questions, the screen lock) is found with uiautomator.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
const { connect, until, sleep, J } = require('./screen.cjs');

const APP = 'dev.akroncode.remote'; const PIN = '1111';
const ADB = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb') : 'adb';
const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 60000 });
const sh = (...a) => adb('shell', ...a);
/** What stands on the screen, the system's own windows too: [{ text, id, pack, x, y }]. */
function seen() {
  let x = ''; try { sh('uiautomator', 'dump', '/sdcard/w.xml'); x = sh('cat', '/sdcard/w.xml'); } catch (_) { return []; }
  return [...x.matchAll(/<node [^>]*>/g)].map(([n]) => { const at = (k) => (new RegExp(` ${k}="([^"]*)"`).exec(n) || [])[1] || ''; const b = at('bounds').match(/\d+/g).map(Number); return { text: at('text') || at('content-desc'), id: at('resource-id'), pack: at('package'), x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 }; });
}
/** What the page hears and says, kept so that a red step can tell why: touches that became a click, the short messages, the size. */
const LISTEN = `(() => { if (window.__heard) return; const h = window.__heard = []; const add = (w) => { h.push(Math.round(performance.now()) + ' ' + w); if (h.length > 60) h.shift(); };
  const name = (e) => e && e.tagName ? e.tagName + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : '') : '?';
  for (const k of ['touchstart', 'touchcancel', 'click']) document.addEventListener(k, (e) => add(k + ' ' + name(e.target)), true);
  window.addEventListener('resize', () => add('size ' + innerWidth + 'x' + innerHeight)); for (const k of ['online', 'offline']) window.addEventListener(k, () => add(k));
  const t = document.getElementById('toast'); if (t) new MutationObserver(() => { if (!t.hidden) add('says: ' + t.textContent.slice(0, 120)); }).observe(t, { childList: true, attributes: true, characterData: true, subtree: true }); })()`;
const press = (n) => sh('input', 'tap', String(Math.round(n.x)), String(Math.round(n.y)));
const front = () => (/mCurrentFocus=.*?\{[^ ]+ [^ ]+ ([^}\s]+)/.exec(sh('dumpsys', 'window')) || [])[1] || '';

async function phone({ shots, port }) {
  let page = null;
  sh('svc', 'power', 'stayon', 'true'); sh('settings', 'put', 'system', 'screen_off_timeout', '1800000'); sh('settings', 'put', 'global', 'window_animation_scale', '0'); sh('settings', 'put', 'global', 'transition_animation_scale', '0');
  sh('locksettings', 'set-pin', PIN); adb('reverse', `tcp:${port}`, `tcp:${port}`);
  const p = {
    errors: [], adb, sh, seen, press, front,
    async attach() {
      if (page) page.close();
      page = await until(async () => {
        const pid = sh('pidof', APP).trim().split(' ')[0]; const at = adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`).trim();
        const t = (await (await fetch(`http://127.0.0.1:${at}/json`)).json()).find((x) => x.type === 'page' && /localhost/.test(x.url)); return t && connect(t.webSocketDebuggerUrl);
      }, 'the app\'s page', 60000);
      page.errors = p.errors; await page.until("document.readyState === 'complete'", 'the page'); await page.js(LISTEN);
    },
    async start({ fresh = false, stop = true, unlock = true } = {}) { if (stop) sh('am', 'force-stop', APP); if (fresh) sh('pm', 'clear', APP); sh('am', 'start', '-W', '-n', `${APP}/.MainActivity`); await p.attach(); if (unlock) await p.unlock(); },
    /** The phone asks for its own code: it is typed. */
    async unlock() {
      await until(async () => {
        if (await p.js("!document.body.classList.contains('locked') && !document.getElementById('firstStart') && Boolean(document.getElementById('unpaired')) && (!document.getElementById('unpaired').hidden || !document.getElementById('chats').hidden || !document.getElementById('chat').hidden)").catch(() => false)) return true;
        await p.pin(); return false;
      }, 'the app to open', 60000);
    },
    async pin() { if (!seen().some((n) => n.pack !== APP && /password|lockPassword|pin_?entry/i.test(n.id))) return false; sh('input', 'text', PIN); sh('input', 'keyevent', '66'); await sleep(1500); return true; },
    async reload() { await p.ask('Page.reload'); await sleep(1500); await p.unlock(); },
    /** Answers the system's questions one after the other, until none is left. */
    async answer(yes, ms = 60000) {
      const got = []; const want = yes ? /permission_allow(_foreground_only)?_button$/ : /permission_deny_button$/;
      await until(async () => {
        const now = seen(); const b = now.find((n) => want.test(n.id)); const q = now.find((n) => /permission_message$/.test(n.id));
        if (b) { got.push(q ? q.text : '?'); await p.shot(`question-${got.length}-${yes ? 'yes' : 'no'}`); press(b); await sleep(800); return false; }
        if (now.some((n) => n.pack !== APP && /password|lockPassword/i.test(n.id))) { got.push('lock'); await p.shot(`question-lock-${yes ? 'yes' : 'no'}`); if (yes) await p.pin(); else for (let i = 0; i < 3 && seen().some((n) => n.pack !== APP && /password|lockPassword/i.test(n.id)); i += 1) { sh('input', 'keyevent', '4'); await sleep(900); } /* one Back more would leave the app itself */ await sleep(1200); return false; }
        return p.js("!document.getElementById('firstStart') || [...document.querySelectorAll('#firstStart button')].some((b) => b.textContent === 'Open the app')");
      }, 'the questions to end', ms); return got;
    },
    async offline(on) { sh('cmd', 'connectivity', 'airplane-mode', on ? 'enable' : 'disable'); p.relay.noPhones(on); if (!on) { await sleep(1500); adb('reverse', `tcp:${port}`, `tcp:${port}`); } }, // the way to this machine's relay may have gone with the network
    home: () => sh('input', 'keyevent', '3'), back: () => sh('input', 'keyevent', '4'),
    async shot(name) { fs.writeFileSync(path.join(shots, `${name}.png`), execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26, timeout: 30000 })); },
    notes: () => sh('dumpsys', 'notification', '--noredact').split('NotificationRecord(').filter((x) => x.includes(`pkg=${APP}`)).map((x) => (/android\.title=\S+ \(([^)]*)\)/.exec(x) || [])[1] || ''),
    end() { if (page) page.close(); },
  };
  for (const k of ['ask', 'js', 'until', 'text', 'sees', 'tap', 'type']) p[k] = (...a) => page[k](...a);
  /** As a person does: the next touch comes when the keyboard is up and has come to rest. It starts to move up to a second after
   *  the touch into the box; a finger that lies on the page while it moves makes no click, in this app as in every other. */
  p.type = async (...a) => {
    const size = () => page.js('innerHeight'); const full = await page.js('Math.max(window.__full || 0, innerHeight)'); await page.js(`window.__full = ${full}`);
    await page.type(...a); await until(async () => (await size()) < full - 80, 'the keyboard', 5000).catch(() => {});
    await p.rest(400);
  };
  p.rest = async (ms = 150) => { let was = 0; await until(async () => { const now = await page.js('innerHeight'); const same = now === was; was = now; if (!same) await sleep(ms); return same; }, 'the keyboard to rest', 8000); };
  p.tap = async (...a) => { await p.rest(); return page.tap(...a); };
  p.heard = async () => { try { return [await page.js("(window.__heard || []).slice(-14).join(' | ')"), `reverse: ${adb('reverse', '--list').trim().replace(/\s+/g, ' ')}`].join('\n     '); } catch (e) { return e.message; } };
  return p;
}

/** What comes before pairing: the first start with a no and with a yes to everything, the scanner, the demo. */
async function before({ phone: p, steps, relay }) {
  const { step } = steps; p.relay = relay;
  await step('first start: one page says what the app may use, before the phone asks anything', async () => {
    await p.start({ fresh: true, unlock: false }); const t = await p.until("(document.getElementById('firstStart') || { innerText: '' }).innerText", 'the page'); for (const w of ['Microphone', 'Notifications', 'App lock', 'Continue']) assert.ok(t.includes(w), `${w} is missing: ${t}`); assert.ok(!/Camera/.test(t)); await sleep(500); return t.replace(/\s+/g, ' ');
  });
  await step('a no to everything: the app says what to use instead, and opens', async () => {
    await p.tap('#firstStart button', 'Continue'); const q = await p.answer(false); const t = await p.text('#firstStart'); assert.match(t, /Type your messages/); assert.match(t, /Open the app to see/); await p.shot('after-a-no'); await p.tap('#firstStart button', 'Open the app'); await p.until("!document.getElementById('unpaired').hidden && !document.body.classList.contains('locked')", 'the first screen'); return q.join(' | ');
  });
  await step('a yes to everything, in one go', async () => {
    await p.start({ fresh: true, unlock: false }); await p.tap('#firstStart button', 'Continue', 30000); const q = await p.answer(true); await p.unlock(); const have = p.sh('dumpsys', 'package', APP); for (const k of ['RECORD_AUDIO', 'POST_NOTIFICATIONS']) assert.match(have, new RegExp(`android\\.permission\\.${k}: granted=true`), k);
    for (const k of ['CAMERA', 'SCHEDULE_EXACT_ALARM', 'RECEIVE_BOOT_COMPLETED']) assert.ok(!have.includes(`android.permission.${k}`), k); return q.join(' | ');
  });
  await step('"Scan the code" opens a scanner or says what to do instead, without asking for the camera', async () => {
    await p.tap('#scanBtn'); const said = await until(async () => { const f = p.front(); if (!f.startsWith(APP)) return `in front: ${f}`; const t = await p.js("document.getElementById('toast').hidden ? '' : document.getElementById('toast').innerText"); return t || false; }, 'the scanner or a word', 40000); await sleep(2500); await p.shot('scanner');
    for (let i = 0; i < 4 && !p.front().startsWith(APP); i += 1) { p.back(); await sleep(1500); } return said;
  });
  await step('the demo: it says that it is one, an answer grows, a question is answered, Stop works', async () => {
    await p.tap('#demoBtn', '', 30000); await p.until("/the demo/.test(document.getElementById('sub').innerText)", 'the demo'); await sleep(800); await p.shot('demo-chats'); await p.tap('#chatList button', 'garden'); await sleep(800); await p.shot('demo-chat'); await p.type('#input', 'Count the pots'); await p.tap('#sendBtn');
    await p.until("document.querySelector('#msgs .perm .allow')", 'the question', 40000); await sleep(500); await p.shot('demo-question'); await p.tap('#msgs .perm .allow'); await p.until("/You allowed it/.test(document.getElementById('msgs').innerText)", 'it goes on'); await p.tap('#stopBtn'); await p.until("document.getElementById('stopBtn').hidden", 'the stop'); assert.match(await p.text('#demoBar'), /Demo: no computer is connected/);
    assert.equal(relay.phones(), 0, 'no connection'); await p.tap('#demoBar button'); await sleep(1500); await p.unlock(); await p.until("!document.getElementById('unpaired').hidden && !document.getElementById('demoBar')", 'the first screen');
  });
  // A step above went wrong and left the app in the demo or at its first page: everything from the start, so that the rest can be seen.
  if (await p.js("Boolean(document.getElementById('demoBar') || document.getElementById('firstStart')) || document.getElementById('unpaired').hidden").catch(() => true)) { await p.start({ fresh: true, unlock: false }); await allowAll(p); }
}
async function allowAll(p) { await p.tap('#firstStart button', 'Continue', 30000); await p.answer(true); await p.unlock(); }

/** What only an app on a phone has: in the background, closed, Back, a link, the microphone. */
async function after({ phone: p, pc, relay, steps }) {
  const { step } = steps; const sub = () => p.text('#sub'); const online = (ms = 40000) => until(async () => /^Connected to /.test(await sub()), 'the phone to be connected', ms);
  await step('a link opens the app and asks before it pairs', async () => {
    await pc.call('A.phoneStart()'); await pc.linked(); const inv = await pc.call('A.phoneInvite()'); await sleep(400); p.sh('am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'akronremote://pair${inv.url.slice(inv.url.indexOf('#'))}'`, APP);
    await p.until("document.querySelector('body > .sheet-back .primary') || /^Connected/.test(document.getElementById('sub').innerText)", 'the question'); await p.shot('pair-question'); await p.tap('body > .sheet-back .primary'); await online(); await pc.linked(1);
  });
  await step('the app in the background: a finished answer gives a notice, and coming back shows it all', async () => {
    await p.until("document.querySelectorAll('#chatList button').length > 0", 'the chats'); await p.tap('#chatList button'); await sleep(800); pc.ai.slow = 900; await p.type('#input', 'In the background: tomatoes'); await p.tap('#sendBtn'); await sleep(1500); await p.tap('#back'); p.home(); await sleep(1000); assert.ok(!p.front().startsWith(APP));
    const note = await until(() => p.notes().find((t) => /Akron/.test(t)), 'the notice', 30000).catch((e) => e.message); pc.ai.slow = 0; p.sh('cmd', 'statusbar', 'expand-notifications');
    const row = await until(() => p.seen().find((n) => n.text === 'Akron finished'), 'the notice in sight', 20000); await p.shot('notice'); press(row); await until(() => p.front().startsWith(APP), 'the app after a tap on the notice', 10000); await p.until("!document.getElementById('chat').hidden", 'the chat of the notice');
    await p.start({ stop: false }); await until(async () => /In the background: tomatoes[\s\S]*Tomatoes need six hours of sun\./.test(await p.text('#msgs')), 'the answer'); assert.match(note, /Akron/); return note;
  });
  await step('ten seconds without a line while the app is away: back in front it is connected again at once', async () => {
    p.home(); await sleep(800); relay.shut(true); await sleep(10000); relay.shut(false); await sleep(200); const t = Date.now(); await p.start({ stop: false }); await online(); await pc.linked(1, 60000); return `${Date.now() - t} ms`;
  });
  await step('Back goes from the chat to the chats, then out of the app; the app stays connected', async () => {
    await p.until("!document.getElementById('chat').hidden", 'a chat'); p.back(); await p.until("!document.getElementById('chats').hidden", 'the chats'); p.back(); await until(() => !p.front().startsWith(APP), 'the home screen', 10000); await p.start({ stop: false }); await online();
  });
  await step('closed and opened again: the phone\'s lock asks, then the app is connected without pairing', async () => {
    await p.start({ unlock: false }); await until(() => p.seen().some((n) => n.pack !== APP && /password|lockPassword/i.test(n.id)), 'the phone\'s own lock', 40000); await p.shot('lock'); await p.unlock(); await online(); await pc.linked(1);
  });
  await step('the menu: permissions and app lock, privacy and support', async () => {
    await p.tap('#menuBtn'); await sleep(400); await p.shot('menu'); await p.tap('#permMenu'); await p.until("document.getElementById('lockSwitch')", 'the switch'); await sleep(400); await p.shot('permissions'); const t = await p.text('#permSheet'); assert.equal((t.match(/Allowed/g) || []).length, 2, t); await p.tap('#permSheet .sheet-close'); await p.tap('#menuBtn'); await p.tap('#privacyMenu'); await sleep(500); await p.shot('privacy'); await p.tap('body > .sheet-back button.new-chat'); await p.until("document.querySelector('body > .sheet-back textarea')", 'the report form (nothing is sent from here)'); await sleep(400); await p.shot('report'); await p.tap('body > .sheet-back .sheet-close'); return t.replace(/\s+/g, ' ');
  });
  await step('the microphone: it listens or says why not, and the box can be typed in either way', async () => {
    if (!(await p.js("document.getElementById('chat').hidden === false"))) await p.tap('#chatList button'); const mic = await p.js("(() => { const m = document.querySelector('#composer .mic'); return m ? { hidden: m.hidden } : null; })()"); assert.ok(mic); if (mic.hidden) { assert.ok(await p.sees('#sendBtn')); return 'this emulator has no speech recognition; Send is there instead'; }
    await p.tap('#composer .mic'); const first = await p.until("(() => { const m = document.querySelector('#composer .mic'); const t = document.getElementById('toast'); return m.classList.contains('on') ? 'it listens' : !t.hidden && t.innerText; })()", 'it listens or says why not', 15000); await p.shot('listening');
    const end = await p.until("(() => { const m = document.querySelector('#composer .mic'); const t = document.getElementById('toast'); return !m.classList.contains('on') && !t.hidden && t.innerText; })()", 'the end of listening', 40000); await p.type('#input', 'typed'); assert.equal(await p.js("document.getElementById('input').value"), 'typed'); return `${first}; ${end}`;
  });
  await step('among the other apps: its name and its icon', async () => {
    p.home(); await sleep(1000); sh('input', 'swipe', '540', '1900', '540', '300', '250'); await until(() => p.seen().some((n) => n.text === 'Akron Remote'), 'the name among the apps', 20000); await p.shot('apps');
  });
}
module.exports = { phone, before, after };
