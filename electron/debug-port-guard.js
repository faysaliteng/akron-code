'use strict';
// ---- No debugging port on a release build -------------------------------------
//
// `--remote-debugging-port` hands the whole app to any local process: it can read
// the page, type, and navigate the window. That happened in testing: Akron Code
// had been started with port 9333 open, a Swarm worker's own test script started
// a headless Chrome on the same number, could not bind it, and drove Akron Code's
// window instead (the app view was replaced by the worker's test page).
//
// A packaged build therefore drops every remote-debugging and inspector switch
// before Chromium reads them. Development builds (not packaged) keep them.

const BLOCKED = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins', 'inspect', 'inspect-brk', 'inspect-port', 'inspect-publish-uid'];

function requested(argv) {
  const out = [];
  for (const a of Array.isArray(argv) ? argv : []) {
    const m = /^--([a-z-]+)(?:=|$)/.exec(String(a));
    if (m && BLOCKED.includes(m[1])) out.push(m[1]);
  }
  return [...new Set(out)];
}

// Returns the switches it removed (empty in development or when none were given).
function apply(app, opts) {
  const o = opts || {};
  const packaged = o.isPackaged != null ? Boolean(o.isPackaged) : Boolean(app && app.isPackaged);
  if (!packaged || !app || !app.commandLine) return [];
  const removed = [];
  for (const name of BLOCKED) {
    try {
      if (app.commandLine.hasSwitch(name)) { app.commandLine.removeSwitch(name); removed.push(name); }
    } catch (_) {}
  }
  return removed;
}

// After start-up: if a debugging port still answers, the switch was read before
// we could drop it. Close the app rather than run exposed.
// Hunt 43: a port of 0 (Chromium picks one), --remote-debugging-pipe and the Node --inspect family used to count as
// "no port", so the check was skipped for exactly the forms a probe on a fixed number cannot see. Now:
// - --inspect*: exposed when the main process inspector is actually listening (inspector.url());
// - --remote-debugging-port=0: Chromium writes the port it chose to <userData>/DevToolsActivePort; a file written
//   in this run means a server is up (and an unreadable or unknown userData folder counts as exposed);
// - --remote-debugging-pipe: cannot be probed from outside, so it counts as exposed.
function inspectorOpen(o) {
  if (typeof o.inspectorUrl === 'function') { try { return Boolean(o.inspectorUrl()); } catch (_) { return true; } }
  try { return Boolean(require('node:inspector').url()); } catch (_) { return false; }
}
function activePortFile(app, o) {
  let dir = o.userDataDir;
  if (!dir) { try { dir = app && typeof app.getPath === 'function' ? app.getPath('userData') : ''; } catch (_) { dir = ''; } }
  if (!dir) return { known: false };
  const fs = require('node:fs');
  const file = require('node:path').join(dir, 'DevToolsActivePort');
  let st = null;
  try { st = fs.statSync(file); } catch (_) { return { known: true, open: false }; }
  const started = o.processStartMs != null ? Number(o.processStartMs) : Date.now() - process.uptime() * 1000;
  if (st.mtimeMs < started - 2000) return { known: true, open: false }; // left by an earlier run
  let port = 0;
  try { port = Number(String(fs.readFileSync(file, 'utf8')).split(/\r?\n/)[0]) || 0; } catch (_) {}
  return { known: true, open: true, port };
}
function exposedBy(app, argv, o) {
  const args = (Array.isArray(argv) ? argv : []).map(String);
  const names = requested(args);
  if (names.includes('remote-debugging-pipe')) return { exposed: true, what: 'pipe' };
  if (names.some((n) => n.startsWith('inspect')) && inspectorOpen(o)) return { exposed: true, what: 'inspect' };
  const arg = args.find((a) => /^--remote-debugging-port(=|$)/.test(a));
  if (!arg) return { exposed: false, port: 0 };
  const port = Number(arg.split('=')[1]);
  if (Number.isInteger(port) && port > 0) return { exposed: false, port };
  const f = activePortFile(app, o);
  if (!f.known) return { exposed: true, what: 'port' };
  return f.open ? { exposed: true, what: 'port', port: f.port } : { exposed: false, port: 0, zeroPort: true };
}

function verifyClosed(app, argv, opts) {
  const o = opts || {};
  const packaged = o.isPackaged != null ? Boolean(o.isPackaged) : Boolean(app && app.isPackaged);
  if (!packaged) return Promise.resolve(true);
  const ex = exposedBy(app, argv, o);
  if (ex.exposed) {
    try { (o.onExposed || (() => app.exit(1)))(ex.port || ex.what); } catch (_) {}
    return Promise.resolve(false);
  }
  const port = ex.port;
  if (!port && ex.zeroPort) {
    // Chromium may write DevToolsActivePort just after 'ready': look once more a moment later.
    const wait = o.recheckMs != null ? Number(o.recheckMs) : 2500;
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        const again = exposedBy(app, argv, o);
        if (again.exposed) { try { (o.onExposed || (() => app.exit(1)))(again.port || again.what); } catch (_) {} }
        resolve(!again.exposed);
      }, wait);
      if (wait > 50 && t && typeof t.unref === 'function') t.unref();
    });
  }
  if (!port) return Promise.resolve(true);
  return new Promise((resolve) => {
    const req = require('node:http').get({ host: '127.0.0.1', port, path: '/json/version', timeout: 1500 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        const ours = /Electron|Akron/i.test(body) && /webSocketDebuggerUrl/.test(body);
        if (ours) { try { (o.onExposed || (() => app.exit(1)))(port); } catch (_) {} }
        resolve(!ours);
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(true); });
    req.on('error', () => resolve(true));
  });
}

module.exports = { BLOCKED, requested, apply, verifyClosed, exposedBy };
