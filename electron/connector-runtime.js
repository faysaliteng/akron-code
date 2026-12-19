'use strict';
// Akron — turn an installed connector into a live MCP server.
//
// One place builds the `mcp.connect()` config for a catalog entry (hosted
// endpoint or stdio command), so install, configure, test and the
// reconnect-after-restart path all launch the server the same way:
//   - `{{secret}}` / `{{home}}` placeholders in stdio args are filled in;
//   - the pasted key goes to the env var the server reads (`keyEnv`) or the
//     header it expects (`header`);
//   - stdio servers get a long first-start timeout (npx / uvx download the
//     package on first use).
// A connector's server id is its catalog id (`docker-mcp-toolkit` ->
// `docker_mcp_toolkit`), so agents see stable tool names such as
// `mcp__docker__list_containers`.

const os = require('os');

const STDIO_INIT_TIMEOUT_MS = 120000;
const HTTP_INIT_TIMEOUT_MS = 12000;

function serverIdFor(id) {
  const raw = String(id || '').replace(/^mcp:/, 'reg_').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'connector';
  // the FINAL id (a built-in name like memory becomes memory_mcp), so connect and every lookup agree
  return require('./mcp').finalServerId(raw);
}

function needsSecret(entry) {
  const args = (entry && entry.command && entry.command.args) || [];
  return args.some((a) => String(a).includes('{{secret}}'));
}

/**
 * @returns {{ ok: true, cfg: object, kind: 'http'|'stdio' } | { ok: false, reason: string, needsValue?: string }}
 */
function buildConnectConfig(entry, opts = {}) {
  if (!entry) return { ok: false, reason: 'unknown connector' };
  if (entry.available === false) return { ok: false, reason: entry.unavailableReason || 'not available' };
  // Phase 10: connectors the organisation's policy does not allow never start.
  try {
    const pol = require('./org-policy').connectorAllowed(entry);
    if (!pol.ok) return { ok: false, reason: pol.message, policy: true };
  } catch (_) { /* no policy module: nothing to enforce */ }
  const secret = opts.secret ? String(opts.secret) : '';
  const serverId = opts.serverId || serverIdFor(entry.id);
  const endpoint = entry.endpoint;
  if (endpoint && endpoint.url) {
    const cfg = {
      serverId,
      url: endpoint.url,
      transport: endpoint.type === 'sse' ? 'sse' : 'http',
      name: entry.name,
      initTimeoutMs: opts.initTimeoutMs || HTTP_INIT_TIMEOUT_MS,
    };
    if (secret) {
      if (entry.header) cfg.headers = { [String(entry.header).toLowerCase()]: secret };
      else cfg.apiKey = secret;
    }
    return { ok: true, cfg, kind: 'http' };
  }
  const command = entry.command;
  if (command && command.command) {
    if (needsSecret(entry) && !secret) {
      return { ok: false, reason: `needs ${entry.secretLabel || 'a value'} before it can start`, needsValue: entry.secretLabel || 'value' };
    }
    const home = opts.home || os.homedir();
    const args = (command.args || []).map((a) => String(a).split('{{secret}}').join(secret).split('{{home}}').join(home));
    const env = { ...(command.env || {}) };
    if (secret) {
      const slug = String(entry.id).toUpperCase().replace(/[^A-Z0-9]+/g, '_');
      if (entry.keyEnv) env[entry.keyEnv] = secret;
      else if (!needsSecret(entry)) Object.assign(env, { API_KEY: secret, [`${slug}_API_KEY`]: secret, BEARER_TOKEN: secret });
    }
    return {
      ok: true,
      kind: 'stdio',
      cfg: { serverId, command: command.command, args, env, name: entry.name, initTimeoutMs: opts.initTimeoutMs || STDIO_INIT_TIMEOUT_MS },
    };
  }
  return { ok: false, reason: 'no MCP endpoint or command' };
}

/** Connect one entry; resolves to the `mcp.connect()` info. */
async function connectEntry(mcp, entry, opts = {}) {
  const built = buildConnectConfig(entry, opts);
  if (!built.ok) {
    const err = new Error(built.reason);
    if (built.needsValue) err.needsValue = built.needsValue;
    throw err;
  }
  const info = await mcp.connect(built.cfg);
  const srv = mcp.servers.get(info.serverId);
  if (srv) srv.fullTools = info.tools || [];
  return { ...info, kind: built.kind };
}

/**
 * Bring installed connectors back after an app restart. Only entries that were
 * connected before (or need no sign-in) are started; a broken server is tried
 * once per process. Returns without waiting longer than `waitMs` so a first
 * `npx`/`uvx` download never stalls a turn — the tools land on the next one.
 */
const _tried = new Set();
let _inflight = null;
function reconnectInstalled(mcp, pluginsDir, secretstore, { waitMs = 2500 } = {}) {
  if (!mcp || !pluginsDir) return Promise.resolve([]);
  if (!_inflight) {
    _inflight = (async () => {
      const state = pluginsDir.getState();
      const out = [];
      for (const id of Object.keys(state.installed || {})) {
        if (_tried.has(id) || BUILT_INS.has(id)) continue;
        const entry = typeof pluginsDir.getEntry === 'function' ? pluginsDir.getEntry(id) : pluginsDir.get(id);
        if (!entry || entry.type !== 'connector') continue;
        const cfg = (state.config && state.config[id]) || {};
        if (cfg.disabled) continue; // switched off in the composer's Plugins menu
        if (!cfg.connected && entry.auth !== 'none') continue;
        const sid = serverIdFor(id);
        const live = mcp.servers.get(sid);
        if (live && !live.exited) continue;
        let secret = null;
        try { secret = secretstore ? secretstore.get(`plugin:apikey:${id}`) : null; } catch (_) {}
        try {
          const info = await connectEntry(mcp, entry, { secret });
          pluginsDir.setConfig(id, { connected: true, toolCount: (info.tools || []).length });
          out.push({ id, ok: true, tools: (info.tools || []).length });
        } catch (err) {
          _tried.add(id);
          out.push({ id, ok: false, error: String((err && err.message) || err) });
        }
      }
      return out;
    })().finally(() => { _inflight = null; });
  }
  const p = _inflight;
  return Promise.race([p, new Promise((r) => { const t = setTimeout(() => r([]), waitMs); if (t.unref) t.unref(); })]);
}
const BUILT_INS = new Set(['rea', 'gdrive', 'gdocs', 'gsheets', 'gslides']);

module.exports = { buildConnectConfig, connectEntry, reconnectInstalled, serverIdFor, needsSecret, STDIO_INIT_TIMEOUT_MS };
