'use strict';
// Runs a test build of the Rust version by script, unseen, in a sealed home of its own (docs/RUST-PORT.md, "Driving a
// test build"). Needs a program built with the cargo feature "drive".
//   const app = await require('./drive').launch({ bin });
//   await app.page('document.title'); await app.until("document.querySelector('.composer')"); await app.quit();
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { sealedEnv, standIns } = require('../../test/helpers/sealed-env');

const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const SLOW = Math.max(1, Number(process.env.AKRON_SLOW) || 1); // longer limits on a busy computer
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Helpers in the page: what a person sees and does. */
const IN_PAGE = `(() => { const T = window.__t = window.__t || {};
T.seen = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
T.all = (q) => [...document.querySelectorAll(q)].filter(T.seen);
T.byText = (t, q = 'button,a,[role=button],[role=tab],[role=menuitem],[role=option],label,summary,li') => { const n = (s) => (s || '').replace(/\\s+/g, ' ').trim(); const want = n(t); const c = T.all(q); return c.find((e) => n(e.innerText) === want || n(e.getAttribute('aria-label')) === want || n(e.title) === want) || c.find((e) => n(e.innerText).startsWith(want) || n(e.getAttribute('aria-label')).startsWith(want) || n(e.title).startsWith(want)); };
T.click = (e) => { if (!e) throw new Error('nothing to click'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }; const top = document.elementFromPoint(o.clientX, o.clientY); const covered = top && top !== e && !e.contains(top) && !top.contains(e); for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) e.dispatchEvent(new (t.startsWith('p') ? PointerEvent : MouseEvent)(t, { ...o, buttons: /down/.test(t) ? 1 : 0, detail: 1 })); return covered ? 'covered by ' + top.tagName + '.' + top.className : true; };
// Chromium's new way to type into an editor (Monaco uses it in WebView2): the text goes to an EditContext, which tells the editor.
T.intoContext = (e, text) => { const c = e.editContext; if (!c || typeof TextUpdateEvent !== 'function') return false; const a = Math.min(c.selectionStart, c.selectionEnd); const b = Math.max(c.selectionStart, c.selectionEnd); const at = a + text.length; c.updateText(a, b, text); c.updateSelection(at, at); c.dispatchEvent(new TextUpdateEvent('textupdate', { updateRangeStart: a, updateRangeEnd: b, text, selectionStart: at, selectionEnd: at })); return true; };
T.type = (e, text) => { if (!e) throw new Error('nothing to type into'); e.focus(); if (T.intoContext(e, text)) return 1; if (!document.execCommand('insertText', false, text)) throw new Error('typing refused: ' + T.why(e)); return true; };
// What keeps a box from being typed into: another view in front of it, a dialog that holds the keyboard, or the box itself.
T.why = (e) => { const n = (o) => (o ? o.tagName + '.' + String(o.className || '').slice(0, 60) + (o.getAttribute('aria-label') ? '[' + o.getAttribute('aria-label') + ']' : '') : 'nothing'); const r = e.getBoundingClientRect(); return JSON.stringify({ keyboard: n(document.activeElement), connected: e.isConnected, seen: T.seen(e), locked: Boolean(e.disabled || e.readOnly), behind: n(e.closest('[inert],[aria-hidden=true]')), onTop: n(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)), dialogs: T.all('[role=dialog],[role=alertdialog],dialog').map((d) => n(d) + ' ' + d.innerText.replace(/\\s+/g, ' ').slice(0, 120)), front: document.hasFocus(), page: document.visibilityState }); };
T.key = (e, key, more = {}) => { const o = { key, code: more.code || (key.length === 1 ? 'Key' + key.toUpperCase() : key), keyCode: { Enter: 13, Escape: 27, Tab: 9 }[key] || key.toUpperCase().charCodeAt(0), bubbles: true, cancelable: true, composed: true, ...more }; e = e || document.activeElement || document.body; const go = e.dispatchEvent(new KeyboardEvent('keydown', o)); e.dispatchEvent(new KeyboardEvent('keyup', o)); return go; };
})()`;

/** The whole screen as a picture. Only for a computer that nobody sits at (GitHub's machines): it shows everything. */
function screen(file) {
  const { execFileSync } = require('child_process');
  if (process.platform === 'win32') execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $p=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($p).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $p.Save('${file.replace(/'/g, "''")}')`], { timeout: 30000, stdio: 'ignore' });
  else if (process.platform === 'darwin') execFileSync('/usr/sbin/screencapture', ['-x', file], { timeout: 10000 });
  else execFileSync('import', ['-window', 'root', file], { timeout: 20000, stdio: 'ignore' }); // ImageMagick
  return { bytes: fs.statSync(file).size };
}

/** Kept terminals outlive the app (electron/ide/pty-host.js). At the end of a test their host goes too: the one of this very home. */
function endHosts(root) {
  if (process.platform === 'win32') {
    // Every program of this test that still runs: a terminal's host is akron-node.exe itself, and as long as it lives neither
    // its folder can be removed nor the program be built or packed anew.
    const at = root.replace(/'/g, "''");
    const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${at}') -and $_.Name -match '^(akron|powershell|pwsh|cmd|conhost)' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`;
    try { require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore', timeout: 30000, windowsHide: true }); } catch (_) { /* none left */ }
    return;
  }
  let list = ''; try { list = require('child_process').execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1 << 24 }); } catch (_) { return; }
  for (const l of list.split('\n')) if (l.includes('pty-host.js') && l.includes(`--dir ${root}${path.sep}`)) { try { process.kill(Number(l.trim().split(' ')[0]), 'SIGTERM'); } catch (_) { /* gone */ } }
}

// A crash is never "the window has closed": whatever the steps say, a run in which the app crashed has failed.
let crashes = 0;
process.on('exit', () => { if (crashes) { console.log(`FAILED: the app crashed ${crashes === 1 ? 'once' : `${crashes} times`}`); process.exitCode = 1; } });

async function launch({ bin, unseen = true, packaged = false, asPerson = false, home = null, env = {}, args = [], timeout = 45000, onLog = null, standalone = false } = {}) {
  const root = home || fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-drive-')));
  const token = crypto.randomBytes(24).toString('hex');
  let sock = null; let got; const connected = new Promise((r) => { got = r; });
  const waiting = new Map(); let next = 1; let log = ''; let turn = 0; let pids = null; const came = [];
  const server = net.createServer((s) => {
    let buf = ''; let ok = false;
    s.setEncoding('utf8'); s.on('error', () => {});
    s.on('data', (d) => {
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!ok) { if (line !== token) { s.destroy(); return; } ok = true; sock = s; turn += 1; if (turn > 1) gone = null; got(); for (const r of came.splice(0)) r(); continue; }
        const m = JSON.parse(line); const w = waiting.get(m.id); if (!w) continue;
        waiting.delete(m.id);
        if (m.e !== undefined) w.reject(new Error(m.e)); else w.resolve(m.v);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = sealedEnv(process.env, { root, realHome: os.homedir() });
  // The windows of files on Windows open at the desktop and say so when there is none.
  for (const d of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos']) fs.mkdirSync(path.join(base.HOME, d), { recursive: true });
  const engine = [path.join(path.dirname(bin), '..', 'Resources'), path.join(path.dirname(bin), 'resources'), path.dirname(bin)].map((d) => path.join(d, 'speech-engine')).find((d) => fs.existsSync(path.join(d, 'sherpa-onnx-node', 'package.json')));
  const e = {
    ...base,
    ...(process.platform === 'win32' ? {} : { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }), // finds no AI tool of the person at this computer; Windows may call it Path
    AKRON_BRIDGE_PORT: String(await freePort()), // 8766 may belong to the copy in use
    AKRON_DISABLE_DOCTOR: '1',
    CFFIXED_USER_HOME: base.HOME, // WebKit's own storage follows this, not HOME
    AKRON_USER_DATA_DIR: path.join(root, 'userdata'),
    AKRON_DRIVE: `${server.address().port}:${token}`,
    AKRON_NO_DIALOG: '1',
    ...(unseen ? { AKRON_UNSEEN: '1' } : { AKRON_SEEN: '1' }), // a test build shows nothing by itself (src-tauri/src/host.rs, unseen)
    ...(packaged ? {} : { AKRON_DRIVE_UNPACKAGED: '1' }),
    ...(packaged || !engine ? {} : { AKRON_SPEECH_ENGINE: engine }), // "not packaged" would look for it in the source folder only (electron/voice/engine.js)
    // As a person starts it, with the first-run setup. The mark for windows is off, AKRON_TEST stays on (it keeps the app away from the person's real accounts); the AI tools it would fetch and
    // update by itself still stay away.
    AKRON_TRACE: '1', // what the pages do, in the log (src-tauri/src/ops/mod.rs)
    ...(process.env.AKRON_RAN ? { AKRON_RAN: process.env.AKRON_RAN, AKRON_RAN_KEYS: ranKeys() } : {}), // sidecar/ran.js
    ...(asPerson ? { AKRON_NO_DIALOG: '', AKRON_ISOLATE_RUNTIMES: '1' } : {}),
    ...env,
  };
  // The app looks into Homebrew's folders by itself, after PATH: stand-ins for the person's AI programs come before those
  // (sealedForApp in sealed-env.js says why). What a walk puts first in PATH still comes first.
  if (process.platform !== 'win32' && !process.env.GITHUB_ACTIONS) e.PATH = `${e.PATH}${path.delimiter}${standIns(root)}`;
  const t0 = Date.now();
  // standalone: macOS holds the app itself responsible for what it does, as if a person had opened it (measure.js needs that)
  const child = spawn(...(standalone ? require('./measure').standalone(bin, args, e) : [bin, args]), { cwd: root, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  let gone = null;
  const exited = new Promise((r) => child.once('exit', (code, sig) => {
    if (turn > 1) { r('ended'); return; } // the copy that came after it answers now
    gone = `ended (${code === null ? sig : code})`;
    if (code === null && !/KILL|TERM/.test(sig)) crashes += 1, console.log(`FAIL the app crashed (${sig}):\n${log.split('\n').filter((l) => /panicked|unwrap|error|exception|fatal/i.test(l)).slice(-6).join('\n').slice(-2000) || log.slice(-1200)}`);
    for (const w of waiting.values()) w.reject(new Error(`the app ${gone}\n${log.slice(-1500)}`)); // nobody answers any more
    waiting.clear(); r(gone);
  }));
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log += d; if (onLog) onLog(String(d)); });
  const ask = (m, ms = 30000) => new Promise((resolve, reject) => {
    if (gone) { reject(new Error(`the app ${gone}\n${log.slice(-1500)}`)); return; }
    const id = next++; const t = setTimeout(() => { waiting.delete(id); reject(new Error(`no answer in ${ms} ms: ${m.op} ${String(m.js || '').slice(0, 200)}`)); }, ms * SLOW);
    waiting.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (x) => { clearTimeout(t); reject(x); } });
    sock.write(`${JSON.stringify({ id, ...m })}\n`);
  });
  const app = {
    pid: child.pid, bin, root, home: base.HOME, env: e, log: () => log,
    page: (js, o = {}) => ask({ op: 'page', js: `${IN_PAGE};${js}`, w: o.w }, o.ms),
    node: (js, o = {}) => ask({ op: 'node', js }, o.ms),
    windows: () => ask({ op: 'windows' }),
    held: () => ask({ op: 'held' }),
    answer: (what, v) => ask({ op: 'answer', for: what, v }),
    async until(js, { ms = 15000, w, what = js } = {}) {
      const end = Date.now() + ms * SLOW; let last;
      for (;;) {
        try { const v = await app.page(`(async () => { const v = ${js}; const r = await v; return r instanceof Node ? true : (r || false); })()`, { w }); if (v) return v; } catch (x) { last = x; }
        if (Date.now() > end || gone) throw new Error(`not in ${ms} ms: ${what}${last ? ` (${last.message.split('\n')[0]})` : ''}${gone ? `; the app ${gone}` : ''}`);
        await sleep(100);
      }
    },
    /** Chooses an AI as the page keeps it. While the page starts it writes its own first choice there, so it is looked at again after the reload. */
    async choose(provider, more = {}) {
      const all = { ...more, 'autobot:provider': JSON.stringify(provider) }; const is = `(JSON.parse(localStorage.getItem('autobot:provider') || '{}').model === ${JSON.stringify(provider.model)})`;
      for (let i = 0; i < 5; i += 1) {
        await app.page(`for (const [k, v] of Object.entries(${JSON.stringify(all)})) localStorage.setItem(k, v); setTimeout(() => location.reload(), 50); true`); await sleep(1500);
        await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 30000 }); await sleep(500 * SLOW);
        if (await app.page(is)) return;
      }
      throw new Error(`the page does not keep the chosen AI: ${await app.page("localStorage.getItem('autobot:provider')")}`);
    },
    click: (text, o = {}) => app.until(`(() => { const e = __t.byText(${JSON.stringify(text)}${o.in ? `, ${JSON.stringify(o.in)}` : ''}); return e ? __t.click(e) : false; })()`, { ...o, what: `click "${text}"` }),
    /** macOS: the app's own largest window, wherever it stands; nothing else on the screen is in it. Elsewhere, when the app is shown, the whole screen. */
    shot(file) {
      if (process.platform !== 'darwin') { if (unseen) throw new Error('an unseen window has no picture on this system'); return screen(file); }
      const { execFileSync } = require('child_process');
      const js = `ObjC.import('CoreGraphics'); ObjC.import('Foundation'); const l = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0))); JSON.stringify(l.filter((w) => w.kCGWindowOwnerPID === ${child.pid}).map((w) => ({ id: w.kCGWindowNumber, w: w.kCGWindowBounds.Width, h: w.kCGWindowBounds.Height, x: w.kCGWindowBounds.X, on: w.kCGWindowIsOnscreen })))`;
      const list = JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8', timeout: 10000 }));
      const top = list.sort((a, b) => b.w * b.h - a.w * a.h)[0];
      if (!top) throw new Error('the app has no window');
      execFileSync('/usr/sbin/screencapture', ['-x', '-o', '-l', String(top.id), file], { timeout: 10000 });
      return { ...top, bytes: fs.statSync(file).size };
    },
    sleep,
    /** The app starts itself anew: resolves when the next copy has connected (it has the first one's environment), with its two processes. Ask for it before. */
    async back(ms = 60000) {
      let t; await Promise.race([new Promise((r) => { came.push(r); }), new Promise((_, no) => { t = setTimeout(() => no(new Error(`no new copy of the app in ${ms} ms\n${log.slice(-3000)}`)), ms * SLOW); })]); clearTimeout(t);
      pids = await ask({ op: 'node', js: 'return [process.pid, process.ppid];' }); return pids;
    },
    async quit({ keep = Boolean(home) } = {}) {
      if (pids && !gone) { // not our child any more
        const there = (p) => { try { process.kill(p, 0); return true; } catch (_) { return false; } };
        ask({ op: 'quit' }).catch(() => {}); for (let i = 0; i < 80 * SLOW && pids.some(there); i += 1) await sleep(100);
        const left = pids.filter(there); for (const p of left) { try { process.kill(p, 'SIGKILL'); } catch (_) {} }
        gone = left.length ? null : 'ended'; server.close(); if (sock) sock.destroy(); if (!keep) { endHosts(root); await sleep(200); try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) {} }
        return !left.length;
      }
      if (!gone) { ask({ op: 'quit' }).catch(() => {}); await Promise.race([exited, sleep(8000 * SLOW)]); }
      const clean = Boolean(gone);
      if (!gone) { child.kill('SIGKILL'); await exited; }
      server.close();
      if (!keep) { endHosts(root); await sleep(200); try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) { /* a child still writes; the system clears its temp folder */ } }
      return clean;
    },
  };
  const early = await Promise.race([connected.then(() => null), exited, sleep(timeout * SLOW).then(() => `did not connect in ${timeout} ms`)]);
  if (early) { child.kill('SIGKILL'); server.close(); throw new Error(`the app ${early}\n${log.slice(-3000)}`); }
  app.connectedMs = Date.now() - t0;
  return app;
}

/** The list for sidecar/ran.js, made from the code once for a run of tests. */
function ranKeys() {
  const f = `${process.env.AKRON_RAN}.keys`;
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(require('./parity').build(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'rust-parity-live.json'), 'utf8'))).api.map((r) => r.key)));
  return f;
}
/** `--show`: the windows stand on the screen. Only where nobody sits (GitHub's machines); on a person's computer it is refused. */
function shown(argv = process.argv) {
  if (!argv.includes('--show')) return false;
  if (!process.env.GITHUB_ACTIONS && process.platform !== 'linux') { console.error('--show opens sheets, menus and windows on the screen: only on GitHub\'s machines'); process.exit(86); }
  return true;
}

module.exports = { launch, screen, shown, sleep, endHosts };
