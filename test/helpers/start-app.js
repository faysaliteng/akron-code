'use strict';
// Runs electron/main.js the way a start of the app does, in plain Node: no Electron, no window, no internet. Every Electron
// object is an empty stand-in. test/start-fetches-nothing.test.js starts it as a process of its own:
//   node start-app.js <seconds> <address of the parts server>
// With AKRON_START_TAURI=1 it is the back end of the Rust version instead: its own entry (src-tauri/sidecar/boot.js), its own
// `electron` and the real bridge, with a fake shell at the other end.
// The computer it plays has no Git, no Python and no Node, but every agent CLI as npm installs it: a script for Node.
// Waits above 5 s are 40 times shorter, so what the app does in its first minutes happens within the time given.
const cp = require('child_process');
const fs = require('fs');
const Module = require('module');
const net = require('net');
const path = require('path');
const { EventEmitter } = require('events');

const REPO = path.join(__dirname, '..', '..');
const [seconds, server] = [Number(process.argv[2]), process.argv[3]];
const root = process.env.AKRON_START_ROOT;
let asksNow = false; let lookedUp = false; // `codex login status` was started after something needed Node
const said = (what, ...more) => fs.writeSync(1, `${JSON.stringify({ what, more })}\n`);

for (const k of ['NODE_TEST_CONTEXT', 'NODE_ENV', 'AKRON_TEST']) delete process.env[k];
Object.assign(process.env, { PATH: [path.join(root, 'clis'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter), AKRON_PARTS_BARE: '1', AKRON_PARTS_URL: server });
const TAURI = process.env.AKRON_START_TAURI === '1'; delete process.env.AKRON_START_TAURI;
if (!TAURI) Object.defineProperty(process, 'versions', { value: { ...process.versions, electron: '43.0.0' } });

const later = setTimeout;
for (const name of ['setTimeout', 'setInterval']) {
  const real = globalThis[name];
  globalThis[name] = Object.assign((f, ms, ...a) => real(f, ms > 5000 ? 5000 + (ms - 5000) / 40 : ms, ...a), real);
}

const HIDDEN = /^\/(opt\/homebrew|usr\/local|opt\/local|home\/linuxbrew)(\/|$)/;
const gone = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT', errno: -2, path: p });
for (const name of ['statSync', 'lstatSync', 'accessSync', 'readdirSync', 'realpathSync', 'existsSync']) {
  const real = fs[name];
  fs[name] = Object.assign((p, ...a) => { if (!HIDDEN.test(String(p))) return real(p, ...a); if (name === 'existsSync') return false; throw gone(p); }, real);
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0];
  const host = o && typeof o === 'object' ? (o.path ? '' : o.host || 'localhost') : (typeof a[1] === 'string' ? a[1] : '');
  if (!host || /^(localhost$|127\.|::1$)/.test(host)) return connect.apply(this, a);
  process.nextTick(() => this.destroy(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo' })));
  return this;
};

// Programs that would touch the computer the test runs on: the keychain, settings, other apps.
const NEVER = /^(security|osascript|open|xdg-open|launchctl|codesign|defaults|pmset|caffeinate|screencapture|tccutil|secret-tool|systemd-run|systemctl|loginctl)$/;
for (const name of ['spawn', 'execFile', 'spawnSync', 'execFileSync']) {
  const real = cp[name];
  cp[name] = function (file, ...a) {
    const base = path.basename(String(file));
    let at = ''; try { at = path.dirname(fs.realpathSync(String(file))); } catch (_) {}
    if (at === path.join(root, 'clis')) { said('cli', base, Array.isArray(a[0]) ? a[0] : []); if (asksNow && base === 'codex' && Array.isArray(a[0]) && a[0].join(' ') === 'login status') lookedUp = true; }
    return real.call(this, NEVER.test(base) ? path.join(root, 'none', base) : file, ...a);
  };
  const promised = real[require('util').promisify.custom];
  if (promised) Object.defineProperty(cp[name], require('util').promisify.custom, { value: promised });
}

const blank = (own = {}) => {
  const kids = new Map();
  return new Proxy(function () {}, {
    get: (f, k) => { if (k in own) return own[k]; if (k === 'then' || k === 'toJSON' || k === Symbol.iterator) return undefined; if (k === Symbol.toPrimitive) return () => ''; if (k === 'prototype') return f.prototype; if (!kids.has(k)) kids.set(k, blank()); return kids.get(k); },
    set: (f, k, v) => { own[k] = v; return true; },
    has: () => true,
    apply: () => blank(),
    construct: () => blank({ id: 1, isDestroyed: () => false }),
  });
};
const folder = (n) => { const d = path.join(root, 'app', n); fs.mkdirSync(d, { recursive: true }); return d; };
const over = (code) => { said('exit', code); process.exit(code || 0); };
const app = Object.assign(new EventEmitter(), {
  isPackaged: false, whenReady: () => Promise.resolve(), isReady: () => true, getPath: folder, setPath() {}, getAppPath: () => REPO, getName: () => 'Akron Code',
  getVersion: () => require('../../package.json').version, getLocale: () => 'en-US', requestSingleInstanceLock: () => true, getAppMetrics: () => [], getLoginItemSettings: () => ({}), exit: over, quit: over,
});
const handlers = new Map();
const electron = { app: new Proxy(app, { get: (t, k) => (k in t ? t[k] : blank()) }), ipcMain: Object.assign(new EventEmitter(), { handle: (c, f) => handlers.set(c, f), removeHandler() {}, handleOnce() {} }), BrowserWindow: blank({ getAllWindows: () => [], fromWebContents: () => null, getFocusedWindow: () => null }) };
const load = Module._load;
if (!TAURI) Module._load = function (request, ...a) { return request === 'electron' ? new Proxy(electron, { get: (t, k) => { if (!(k in t)) t[k] = blank(); return t[k]; } }) : load.call(this, request, ...a); };

process.on('unhandledRejection', () => {});
async function boot() {
  if (!TAURI) { require(path.join(REPO, 'electron', 'main.js')); return handlers; }
  const shell = await require('./fake-shell').fakeShell();
  Object.assign(process.env, { AKRON_BRIDGE: `${shell.port}:${shell.token}`, AKRON_TAURI: '1', AKRON_APP_ROOT: REPO, AKRON_IS_PACKAGED: '0', AKRON_APP_VERSION: require('../../package.json').version });
  const { app: theApp, ipcMain } = require(path.join(REPO, 'src-tauri', 'sidecar', 'electron-shim', 'index.js'));
  for (const n of ['home', 'appData', 'userData']) if (!theApp.getPath(n).startsWith(root)) throw new Error(`${n} is outside of the test: ${theApp.getPath(n)}`);
  require(path.join(REPO, 'src-tauri', 'sidecar', 'boot.js'));
  await theApp.whenReady();
  return ipcMain._handlers;
}

boot().then((all) => {
  said('started', all.size, ['git', 'python', 'node'].filter((id) => require(path.join(REPO, 'electron', 'parts.js')).missing(id)));
  later(async () => {
    said('start over');
    await new Promise((r) => { later(r, 1000); }); // so that what was asked for until now can be told from what is asked for next
    // The other half of the test: the same process, and now something does need a part.
    asksNow = true; said('asks'); // before the call: the look-up begins the moment Node is there, which may be before the call has come back
    const r = await require(path.join(REPO, 'electron', 'parts.js')).need('node').catch((e) => ({ ok: false, error: String(e) }));
    said('needed', Boolean(r.ok), r.error || '');
    // Over as soon as it has looked up who is signed in, or after a time that is long also for a small computer.
    const since = Date.now(); const look = () => { if (lookedUp || Date.now() - since > 45000) later(() => process.exit(0), 500); else later(look, 250); }; look();
  }, seconds * 1000);
}).catch((e) => { console.error(e.stack); process.exit(1); });
