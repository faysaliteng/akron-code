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
function verifyClosed(app, argv, opts) {
  const o = opts || {};
  const packaged = o.isPackaged != null ? Boolean(o.isPackaged) : Boolean(app && app.isPackaged);
  if (!packaged) return Promise.resolve(true);
  const arg = (Array.isArray(argv) ? argv : []).map(String).find((a) => /^--remote-debugging-port=\d+/.test(a));
  const port = arg ? Number(arg.split('=')[1]) : 0;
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

module.exports = { BLOCKED, requested, apply, verifyClosed };
