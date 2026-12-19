'use strict';
/**
 * IPC for the Security & Audit drawer (electron/audit-stream.js) and the Swarm
 * Team & Routing board (electron/swarm-routing.js). Registered from
 * ipc-features.js so main.js stays under its line cap.
 *
 * Live updates are pushed in small batches (every PUSH_MS at most) on their own
 * channels, so they never crowd the run-event channel.
 */
const PUSH_MS = 200;

function batcher(send) {
  let queue = [];
  let timer = null;
  const flush = () => {
    timer = null;
    const batch = queue;
    queue = [];
    if (batch.length) send(batch);
  };
  return (item) => {
    queue.push(item);
    if (queue.length > 400) queue = queue.slice(-400);
    if (!timer) {
      timer = setTimeout(flush, PUSH_MS);
      if (timer.unref) timer.unref();
    }
  };
}

module.exports = function registerSecurityRoutingIpc(ctx) {
  const { ipcMain, BrowserWindow, mcp, oneLine } = ctx;
  const auditStream = require('../audit-stream');
  const swarmRouting = require('../swarm-routing');
  const err = (e) => (typeof oneLine === 'function' ? oneLine(e) : String((e && e.message) || e));

  const toAll = (channel, payload) => {
    let wins = [];
    try { wins = BrowserWindow.getAllWindows(); } catch (_) {}
    for (const w of wins) {
      try { if (w && !w.isDestroyed()) w.webContents.send(channel, payload); } catch (_) {}
    }
  };

  // MCP over HTTP: the audit stream reports the server's host, never its full
  // URL (a query string can carry a token).
  auditStream.setMcpUrlResolver((sid) => {
    const e = mcp && mcp.servers && typeof mcp.servers.get === 'function' ? mcp.servers.get(sid) : null;
    return e && e.type === 'http' ? e.url : null;
  });

  auditStream.subscribe(batcher((batch) => toAll('autobot:auditStream', batch)));
  swarmRouting.subscribe(batcher((batch) => toAll('autobot:swarmRouting', batch)));

  ipcMain.handle('autobot:auditStreamList', (_e, opts = {}) => {
    try { return { ok: true, events: auditStream.list(opts || {}), stats: auditStream.stats() }; } catch (e) { return { ok: false, error: err(e), events: [] }; }
  });
  ipcMain.handle('autobot:auditStreamExport', (_e, opts = {}) => {
    try { return { ok: true, json: auditStream.exportJson(opts || {}) }; } catch (e) { return { ok: false, error: err(e) }; }
  });
  ipcMain.handle('autobot:auditStreamClear', () => {
    try { return auditStream.clear(); } catch (e) { return { ok: false, error: err(e) }; }
  });

  ipcMain.handle('autobot:swarmRoutingState', () => {
    try { return { ok: true, ...swarmRouting.state() }; } catch (e) { return { ok: false, error: err(e), runs: [], overrides: [] }; }
  });
  ipcMain.handle('autobot:swarmRoutingSetOverride', (_e, payload = {}) => {
    try {
      const key = String((payload && payload.key) || '').slice(0, 120);
      const model = String((payload && payload.model) || '').slice(0, 200);
      if (!key) return { ok: false, error: 'key required' };
      return model ? swarmRouting.setOverride(key, model) : swarmRouting.clearOverride(key);
    } catch (e) { return { ok: false, error: err(e) }; }
  });
};
