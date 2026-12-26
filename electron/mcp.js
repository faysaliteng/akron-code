'use strict';
const { spawn, ChildProcess } = require('child_process');
const lifecycle = require('./lifecycle');
const { StringDecoder } = require('string_decoder');
const { minimalEnv } = require('./mcp-env');
const fs = require('fs');
const path = require('path');

// MCP spec shutdown for stdio: close stdin, then SIGTERM, then SIGKILL — and
// for the whole tree, since `npx`/`uvx` launchers start the real server as a
// grandchild that a plain proc.kill() leaves running.
function stopStdioProc(proc, graceMs = 1500, signal = 'SIGTERM') {
  if (!proc) return;
  try { if (proc.stdin && !proc.stdin.destroyed) proc.stdin.end(); } catch (_) {}
  if (proc instanceof ChildProcess && Number(proc.pid) > 0) lifecycle.killTree(proc, { graceMs, signal });
  else { try { proc.kill(signal); } catch (_) {} }
}

// Minimal Model Context Protocol client.
// Transports: stdio (spawn), SSE, and streamable-HTTP.
// JSON-RPC 2.0; tool/resource calls mapped back to the agent.

const MCP_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

const hasRpcResult = (f) => !!f && typeof f === 'object' && (Object.prototype.hasOwnProperty.call(f, 'result') || Object.prototype.hasOwnProperty.call(f, 'error'));

// Reads an SSE response until the frame answering `targetId` arrives, then cancels the reader so a server
// that keeps the stream open does not hang the call. Frames for other ids are never accepted; with
// targetId == null the first result/error frame (or, failing that, the last frame at close) is used.
async function parseSSE(res, targetId = null, maxBytes = MCP_MAX_RESPONSE_BYTES, onFrame = null) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let total = 0;
  let last = null;
  let found;
  const cancel = () => { try { const p = reader.cancel(); if (p && p.catch) p.catch(() => {}); } catch (_) {} };
  const flushFrame = (block) => {
    const data = [];
    for (const ln of block.split(/\r?\n/)) {
      const t = ln.trim();
      if (t.startsWith('data:')) data.push(t.slice(5).trim());
    }
    const payload = data.filter(Boolean).join('\n');
    if (!payload || payload === '[DONE]') return;
    let f;
    try { f = JSON.parse(payload); } catch (_) { f = { _raw: payload }; }
    last = f;
    if (onFrame) { try { onFrame(f); } catch (_) {} }
    if (found !== undefined) return;
    if (targetId != null) { if (hasRpcResult(f) && f.id === targetId) found = f; }
    else if (hasRpcResult(f)) found = f;
  };
  while (found === undefined) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { cancel(); throw new Error(`MCP response too large (over ${maxBytes} bytes)`); }
    buf += decoder.decode(value, { stream: true });
    let sep;
    while (found === undefined && (sep = buf.search(/\r?\n\r?\n/)) !== -1) {
      const block = buf.slice(0, sep);
      const nlMatch = buf.slice(sep).match(/^\r?\n\r?\n/);
      buf = buf.slice(sep + (nlMatch ? nlMatch[0].length : 2));
      flushFrame(block);
    }
  }
  if (found !== undefined) { cancel(); return found; }
  buf += decoder.decode();
  if (buf.trim()) flushFrame(buf);
  if (found !== undefined) return found;
  // Stream closed without the awaited frame: only an unaddressed read may fall back to what it saw.
  if (targetId == null) return last;
  throw new Error('MCP stream ended without a response for request ' + targetId);
}

async function readJsonCapped(res, maxBytes = MCP_MAX_RESPONSE_BYTES) {
  const len = Number(res.headers && res.headers.get && res.headers.get('content-length'));
  if (len > maxBytes) { try { res.body && res.body.cancel(); } catch (_) {} throw new Error(`MCP response too large (over ${maxBytes} bytes)`); }
  if (!res.body || typeof res.body.getReader !== 'function') return res.json();
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { try { reader.cancel().catch(() => {}); } catch (_) {} throw new Error(`MCP response too large (over ${maxBytes} bytes)`); }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Error bodies: read at most maxBytes, then cancel the stream (a hostile or broken server must not stream megabytes).
async function readTextCapped(res, maxBytes = 4096) {
  try {
    if (!res.body || typeof res.body.getReader !== 'function') return String(await res.text()).slice(0, maxBytes);
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    try { reader.cancel().catch(() => {}); } catch (_) {}
    return Buffer.concat(chunks).toString('utf8').slice(0, maxBytes);
  } catch (_) { return ''; }
}

let _activeMcpClient = null;

function ownEnv(env) {
  if (!env || typeof env !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(env)) if (process.env[k] !== v) out[k] = v;
  return Object.keys(out).length ? out : null;
}
const DEFAULT_MCP_CONNECT_TIMEOUT_MS = 1500;
// Hunt 53: a tool call gets the same deadline on every transport. HTTP calls used post()'s 60 s default while stdio
// calls had 300 s, so any HTTP tool running over a minute was aborted. A progress notification for the request
// (the server is still working) extends the deadline by the same amount.
const MCP_TOOL_CALL_TIMEOUT_MS = 300000;
const MCP_STDERR_TAIL_BYTES = 32768;

function timeoutError(method, limit) {
  const e = new Error(`MCP ${method} timed out after ${limit}ms`);
  e.name = 'TimeoutError';
  return e;
}

// A deadline that can be pushed back: { signal, bump(), clear() }.
function deadline(limit, method) {
  const ac = new AbortController();
  let timer = null;
  const arm = () => { timer = setTimeout(() => ac.abort(timeoutError(method, limit)), limit); if (timer && timer.unref) timer.unref(); };
  arm();
  return {
    signal: ac.signal,
    bump: () => { if (ac.signal.aborted) return; clearTimeout(timer); arm(); },
    clear: () => clearTimeout(timer),
  };
}

// The progress notification for request `id` (its progressToken is the request id, see _request).
const isProgressFor = (f, id) => !!f && typeof f === 'object' && f.method === 'notifications/progress' && f.params && f.params.progressToken === id;

function isValidMcpConnectorConfig(cfg) {
  if (!cfg || typeof cfg !== 'object' || cfg.disabled === true) return false;
  const badToken = /(?:^|[/:.@])not[-_]?setup(?:$|[/:.?&#])|<[^>]+>|YOUR_API_KEY|\bplaceholder\b/i;
  const transport = String(cfg.transport || cfg.type || '').toLowerCase();
  if (cfg.url != null || transport === 'http' || transport === 'sse') {
    const u = String(cfg.url || '').trim();
    if (!u || !/^https?:\/\//i.test(u) || badToken.test(u)) return false;
    return true;
  }
  const cmd = String(cfg.command || '').trim();
  if (!cmd || badToken.test(cmd)) return false;
  if (Array.isArray(cfg.args)) {
    for (const a of cfg.args) {
      const s = String(a == null ? '' : a).trim();
      if (s === 'not-setup' || /^https?:\/\/not[-_]?setup\b/i.test(s) || badToken.test(s)) return false;
    }
  }
  if (cfg.env && typeof cfg.env === 'object') {
    for (const v of Object.values(cfg.env)) {
      const s = String(v == null ? '' : v).trim();
      if (s === 'not-setup' || /^https?:\/\/not[-_]?setup\b/i.test(s)) return false;
    }
  }
  return true;
}

function abortError() {
  const e = new Error('MCP request aborted');
  e.name = 'AbortError';
  return e;
}

function combineSignals(a, b) {
  if (!b) return a;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([a, b]);
  const c = new AbortController();
  for (const x of [a, b]) {
    if (x.aborted) { c.abort(); break; }
    x.addEventListener('abort', () => c.abort(), { once: true });
  }
  return c.signal;
}

// Every mcp__<x>__ prefix the app itself uses for built-in tools: a connected server must never take one over.
const MAX_IMAGE_B64 = 8 * 1024 * 1024; // base64 characters kept from one MCP image result
const BUILTIN_SERVER_IDS = new Set(['rea', 'akron', 'skills', 'computer', 'workspace', 'terminal', 'chrome', 'cowork',
  'memory', 'visualize', 'botbridge', 'bots', 'secrets', 'gdrive', 'scheduled_tasks', 'scheduled', 'browser',
  'ccd_connectors', 'ccd_directory', 'ccd_host', 'ccd_pr', 'ccd_session', 'ccd_session_mgmt', 'ccd_settings', 'ccd_sidebar', 'ccd_view', 'ccd_window']);
const INTERNAL_CONNECTOR_IDS = new Set(['rea', 'gdrive']); // connected by the app itself under these ids
function isReservedServerId(id, allowInternal) {
  const k = String(id || '').toLowerCase();
  if (allowInternal && INTERNAL_CONNECTOR_IDS.has(k)) return false;
  return BUILTIN_SERVER_IDS.has(k);
}

/**
 * The one mapping from a caller-chosen server id to the id the server really gets: a built-in prefix (memory,
 * browser...) becomes <id>_mcp, always, never a counter, so reconnects replace the old server and every lookup
 * (connector-runtime, plugin switch, liveness) finds it. rea and gdrive keep their ids.
 */
function finalServerId(raw) {
  const r = String(raw || '');
  if (!r) return r;
  return isReservedServerId(r, true) ? `${r}_mcp` : r;
}

// Windows: "npx" / "uvx" in an MCP config is usually a .cmd shim, which Node will not spawn without a shell
// (EINVAL since Node 18.20.2). Find the real file on PATH (PATHEXT order) and run .cmd/.bat through cmd.exe
// with the same quoting as the dependency installer.
function winSpawnTarget(command, args, env, platform = process.platform) {
  if (platform !== 'win32' || !command) return { cmd: command, args, verbatim: false };
  let target = String(command);
  if (!/[\\/]/.test(target) && !path.extname(target)) {
    const exts = String(env.PATHEXT || process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
    const dirs = String(env.PATH || env.Path || process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
    outer: for (const d of dirs) for (const e of exts) {
      const f = path.join(d, target + e.toLowerCase());
      try { if (fs.statSync(f).isFile()) { target = f; break outer; } } catch (_) {}
    }
  }
  try { return require('./dep-manager').buildSpawn(target, args, { platform, env }); } catch (_) { return { cmd: target, args, verbatim: false }; }
}

class MCPClient {
  constructor(opts) {
    this.servers = new Map(); // serverId -> entry
    this.nextServerId = 1;
    // async (url) => bearer token | null — supplied by main.js so OAuth-gated
    // hosted servers authenticate without the caller passing a header.
    this.authProvider = (opts && opts.authProvider) || null;
    if ((opts && opts.authProvider) || !_activeMcpClient) {
      _activeMcpClient = this;
    }
  }

  /**
   * The id of a server connected without one: its name in the id alphabet ("fs-demo" -> "fs_demo"), so its
   * tools read mcp__fs_demo__<tool> and the Usage page, find_mcp_tools and permission rules name the server
   * the user knows. Hand round 46g (5 Dec, 1.7.53): a hyphenated name failed the id check and became "srv3",
   * so find_mcp_tools {server:"fs-demo"} found nothing. Taken or reserved ids get _2, _3…; no name -> srvN.
   */
  _idFromName(name) {
    const base = String(name || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    if (!base) return 'srv' + this.nextServerId++;
    let id = base;
    for (let n = 2; this.servers.has(id) || isReservedServerId(id, false); n++) id = `${base}_${n}`;
    return id;
  }

  /** A caller-chosen serverId: the internal connectors may keep rea/gdrive; any other built-in prefix gets a suffix. */
  _customId(cfg) {
    const raw = cfg && cfg.serverId && /^[A-Za-z0-9_]+$/.test(String(cfg.serverId)) ? String(cfg.serverId) : null;
    if (!raw) return null;
    return finalServerId(raw);
  }

  async connect(cfg) {
    cfg = cfg || {};
    if (!isValidMcpConnectorConfig(cfg)) {
      throw new Error(`Skipping unconfigured MCP server "${(cfg && (cfg.name || cfg.url || cfg.command)) || 'not-setup'}"`);
    }
    // Phase 10: the organisation's policy (signed licence) decides for every server, project ones included.
    let pol = null;
    try { pol = require('./org-policy').mcpServerAllowed(cfg); } catch (_) { pol = null; }
    if (pol && !pol.ok) throw Object.assign(new Error(pol.message), { policy: true });
    // A url with no command is HTTP; a config with BOTH and no transport stays ambiguous and is refused below.
    const tr = cfg.transport ? normalizeMcpTransport(cfg.transport, !!cfg.url) : (cfg.url && cfg.command ? '' : (cfg.url ? 'http' : 'stdio'));
    if (cfg.url != null && cfg.command && tr !== 'stdio' && tr !== 'http' && tr !== 'sse') {
      throw new Error('MCP server config has both a url and a command: say which with transport (stdio, http or sse)');
    }
    if (cfg.url && cfg.command && tr === 'stdio') cfg = { ...cfg, url: undefined };
    if (cfg.url && (tr === 'sse' || tr === 'http' || (!cfg.command && tr !== 'stdio'))) {
      return this._connectHttp(cfg);
    }
    return this._connectStdio(cfg);
  }

  async _connectHttp(cfg) {
    const customId = this._customId(cfg);
    if (customId && this.servers.has(customId)) this.disconnect(customId);
    const serverId = customId || this._idFromName(cfg.name);
    const url = cfg.url;
    // Headers the user configured (cfg.headers, apiKey). These alone may be written to a CLI's MCP config.
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(cfg.headers || {}) };
    // Optional per-connector API key pasted in settings.
    // Header names ignore case: a configured `Authorization` next to a second `authorization` was sent as one header
    // with both values, which every server refuses (hunt 61).
    const hasAuth = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization' && headers[k]);
    if (!hasAuth && cfg.apiKey) headers.authorization = 'Bearer ' + cfg.apiKey;
    const staticHeaders = { ...headers };
    // An OAuth bearer comes from authProvider on every request (it caches and refreshes), and is never kept
    // in rawConfig: that map is written to disk for CLI turns, and a live token must not land there.
    const useProvider = !hasAuth && !headers.authorization && typeof this.authProvider === 'function';
    const provider = this.authProvider;
    const entry = {
      type: 'http', url, headers, nextId: 1, tools: [], fullTools: [], prompts: [], name: cfg.name || url,
      pending: new Map(), stderr: () => '', sessionId: null,
      rawConfig: {
        type: cfg.transport || 'http',
        url,
        ...(Object.keys(staticHeaders).length ? { headers: { ...staticHeaders } } : {}),
      },
    };
    const send = async (body, dl, forceRefresh, userSignal) => {
      const h = { ...headers };
      if (useProvider) {
        try {
          const tok = await (forceRefresh ? provider(url, { forceRefresh: true }) : provider(url));
          if (tok) h.authorization = 'Bearer ' + tok;
        } catch (_) { /* anonymous attempt; a 401 below can still trigger sign-in */ }
      }
      // redirect:'manual': a redirect must never carry the bearer token to another origin; same-origin 307/308
      // (a trailing-slash redirect) are followed here, up to 3, re-sending method, body and headers.
      return require('./mcpoauth').fetchFollow(fetch, url, {
        method: 'POST',
        headers: h,
        body: JSON.stringify(body),
        signal: combineSignals(dl.signal, userSignal),
      }, { maxHops: 3, strict: true });
    };
    const post = async (body, timeoutMs = 60000, userSignal = null, _retried = false) => {
      const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 60000;
      const dl = deadline(limit, (body && body.method) || 'request');
      try {
        return await postOnce(body, limit, dl, userSignal, _retried);
      } finally {
        dl.clear();
      }
    };
    const postOnce = async (body, limit, dl, userSignal, _retried) => {
      const sentSid = entry.sessionId;
      let res = await send(body, dl, false, userSignal);
      if (res.status === 401 && useProvider) {
        // The cached token may have expired or been revoked: refresh once and retry once.
        try { await res.text(); } catch (_) {}
        res = await send(body, dl, true, userSignal);
      }
      if (res.status === 404 && sentSid && !_retried && body && body.method !== 'initialize') {
        // The server restarted and forgot our session: start a new one, and retry this request once. Parallel calls
        // that all got the 404 share ONE re-initialize; a call whose session was already replaced just retries.
        await readTextCapped(res);
        if (entry.sessionId === sentSid || entry.reinit) {
          if (!entry.reinit) {
            entry.reinit = (async () => {
              entry.sessionId = null;
              delete headers['mcp-session-id'];
              await post({ jsonrpc: '2.0', id: entry.nextId++, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'autobot', version: '1.0.0' } } }, limit, null, true);
              try { await post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, 5000, null, true); } catch (_) {}
            })().finally(() => { entry.reinit = null; });
          }
          await entry.reinit;
        }
        return post(body, limit, userSignal, true);
      }
      if (!res.ok) {
        const t = await readTextCapped(res);
        const www = res.headers.get('www-authenticate') || '';
        const locHdr = res.status >= 300 && res.status < 400 ? res.headers.get('location') : '';
        const err = new Error(locHdr ? `MCP HTTP ${res.status}: the server redirected to ${String(locHdr).slice(0, 200)}; set the server URL to that address` : `MCP HTTP ${res.status}: ${t.slice(0, 200)}`);
        err.status = res.status;
        err.wwwAuthenticate = www;
        err.resourceMetadata = (www.match(/resource_metadata\s*=\s*"([^"]+)"/) || [])[1] || null;
        throw err;
      }
      const sid = res.headers.get('mcp-session-id');
      if (sid) { entry.sessionId = sid; headers['mcp-session-id'] = sid; }
      const ct = res.headers.get('content-type') || '';
      const reqId = body && body.id;
      // A progress notification for this request on the response stream pushes the deadline back.
      const msg = ct.includes('text/event-stream') ? await parseSSE(res, reqId, undefined, (f) => { if (reqId != null && isProgressFor(f, reqId)) dl.bump(); }) : await readJsonCapped(res);
      if (msg && typeof msg === 'object' && Object.prototype.hasOwnProperty.call(msg, 'jsonrpc')) {
        if (msg.error) throw new Error(msg.error.message || 'MCP error');
        return msg.result !== undefined ? msg.result : msg;
      }
      return msg;
    };
    entry.post = post;
    this.servers.set(serverId, entry);

    const initTimeout = Number(cfg.initTimeoutMs) || DEFAULT_MCP_CONNECT_TIMEOUT_MS;
    // A server that never answers initialize is not connected: drop its entry, as the stdio path does.
    // Hand round 46g (5 Dec, 1.7.54): unreachable SSE servers stayed listed green with 0 tools, and each
    // retry added another row (ws-demo and ws-sse twice in Settings › MCP Connectors).
    try {
      await this._request(serverId, 'initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'autobot', version: '1.0.0' },
      }, initTimeout);
    } catch (e) {
      this.disconnect(serverId);
      throw e;
    }
    this._notify(serverId, 'notifications/initialized', {});
    let tools = [];
    try {
      tools = await listAllPages(this, serverId, 'tools/list', 'tools', initTimeout);
    } catch (_) {}
    entry.fullTools = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
    entry.tools = entry.fullTools.map((t) => t.name);
    let prompts = [];
    try {
      prompts = await listAllPages(this, serverId, 'prompts/list', 'prompts', Math.min(initTimeout, DEFAULT_MCP_CONNECT_TIMEOUT_MS));
    } catch (_) {}
    entry.prompts = prompts;
    return { serverId, name: entry.name, tools: entry.fullTools, prompts: entry.prompts };
  }

  async _connectStdio(cfg) {
    const { command, args = [], env = {}, cwd } = cfg;
    const customId = this._customId(cfg);
    if (customId && this.servers.has(customId)) this.disconnect(customId);
    const serverId = customId || this._idFromName(cfg.name);
    const parts = require('./parts');
    await parts.needAll(parts.idsIn(require('path').basename(String(command || ''))));
    let proc;
    try {
      const childEnv = { ...minimalEnv(process.env), ...env }; // never the app's whole environment (API keys, tokens)
      const sp = winSpawnTarget(command, args, childEnv);
      proc = spawn(sp.cmd, sp.args, {
        cwd: cwd || undefined,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true, // or every server keeps a console window open on Windows (hunt 61)
        windowsVerbatimArguments: !!sp.verbatim,
      });
      if (proc && proc.stdin) proc.stdin.on('error', () => {}); // EPIPE if the server dies mid-write
      lifecycle.track(proc, 'mcp:' + (cfg.name || command)); // reaped on app quit
    } catch (err) {
      throw new Error(`Failed to spawn MCP server "${command}": ${err.message}`);
    }
    // A rolling tail: the exit error shows the LAST lines, so a chatty server's start-up noise is not what is shown.
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > MCP_STDERR_TAIL_BYTES) stderr = stderr.slice(-MCP_STDERR_TAIL_BYTES);
    });
    const entry = {
      type: 'stdio', proc, nextId: 1, tools: [], fullTools: [], prompts: [], name: cfg.name || command, pending: new Map(), stderr: () => stderr, exited: false,
      // In memory only (never in rawConfig, which is written to disk): auto-connect tells two servers with the same
      // command apart by where and with which variables they run (hunt 53).
      cwd: cwd || '', env: { ...(env || {}) },
      rawConfig: {
        command,
        args: Array.isArray(args) ? [...args] : [],
        // Only the server's own variables: the CLI that re-launches it already
        // inherits the parent environment, and this config is written to disk.
        ...(ownEnv(cfg.env) ? { env: ownEnv(cfg.env) } : {}),
      },
    };
    this.servers.set(serverId, entry);

    proc.on('error', (err) => {
      entry.exited = true;
      for (const [, p] of entry.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP process error (${command}): ${err.message}`));
      }
      entry.pending.clear();
      this.servers.delete(serverId);
    });

    const maxStdoutBufferBytes = Number(cfg.maxStdoutBufferBytes) || 8 * 1024 * 1024;
    let buffer = '';
    const decoder = new StringDecoder('utf8'); // a multibyte character may be split across two chunks
    proc.stdout.on('data', (d) => {
      if (entry.exited) return;
      buffer += typeof d === 'string' ? d : decoder.write(d);
      if (Buffer.byteLength(buffer, 'utf8') > maxStdoutBufferBytes) {
        buffer = '';
        entry.exited = true;
        const err = new Error(`MCP stdout flood exceeded ${maxStdoutBufferBytes} bytes without newline delimiter`);
        for (const [, p] of entry.pending) {
          clearTimeout(p.timer);
          p.reject(err);
        }
        entry.pending.clear();
        stopStdioProc(proc, 0, 'SIGKILL');
        return;
      }
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (!msg || typeof msg !== 'object') continue;
        if (typeof msg.method === 'string') {
          // A request or notification FROM the server: never the reply to one of ours, even if ids collide.
          if (msg.method === 'notifications/progress' && msg.params && entry.pending.has(msg.params.progressToken)) {
            const p = entry.pending.get(msg.params.progressToken);
            if (p && typeof p.bump === 'function') p.bump(); // the server is still working on it: push the deadline back
          }
          if (msg.id != null) {
            const reply = msg.method === 'ping'
              ? { jsonrpc: '2.0', id: msg.id, result: {} }
              : { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } };
            try { proc.stdin.write(JSON.stringify(reply) + '\n'); } catch (_) {}
          }
          continue;
        }
        if (msg.id != null && entry.pending.has(msg.id)) {
          const { resolve, reject, timer } = entry.pending.get(msg.id);
          clearTimeout(timer);
          entry.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || 'MCP error'));
          else resolve(msg.result);
        }
      }
    });

    proc.on('exit', (code) => {
      for (const [, p] of entry.pending) {
        clearTimeout(p.timer);
        p.reject(new Error('MCP server exited (code ' + code + ')' + (stderr ? ': ' + stderr.slice(-240) : '')));
      }
      entry.pending.clear();
      entry.exited = true;
      // A crashed server must not stay listed: auto-connect would match the dead entry and never reconnect, so its
      // tools stayed gone until the app restarted (hunt 43). An intentional disconnect() already removed the entry
      // (or a newer server took the id), so only delete our own.
      if (this.servers.get(serverId) === entry) this.servers.delete(serverId);
    });

    const initTimeout = Number(cfg.initTimeoutMs) || DEFAULT_MCP_CONNECT_TIMEOUT_MS;
    try {
      await this._request(serverId, 'initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'autobot', version: '1.0.0' },
      }, initTimeout);
      this._notify(serverId, 'notifications/initialized', {});
      let tools = [];
      try {
        tools = await listAllPages(this, serverId, 'tools/list', 'tools', initTimeout);
      } catch (_) {}
      entry.fullTools = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
      entry.tools = entry.fullTools.map((t) => t.name);
      let prompts = [];
      try {
        prompts = await listAllPages(this, serverId, 'prompts/list', 'prompts', Math.min(initTimeout, DEFAULT_MCP_CONNECT_TIMEOUT_MS));
      } catch (_) {}
      entry.prompts = prompts;
      return { serverId, name: entry.name, tools: entry.fullTools, prompts: entry.prompts };
    } catch (e) {
      this.disconnect(serverId);
      throw e;
    }
  }

  _request(serverId, method, params, timeoutMs, signal) {
    const entry = this.servers.get(serverId);
    if (!entry) return Promise.reject(new Error('server not found'));
    if (signal && signal.aborted) return Promise.reject(abortError());
    // A tool call asks for progress under its own id, so a notifications/progress for it can extend the deadline.
    const withToken = (id) => (method === 'tools/call' && params && typeof params === 'object' && !(params._meta && params._meta.progressToken != null)
      ? { ...params, _meta: { ...(params._meta || {}), progressToken: id } }
      : params);
    if (entry.type === 'http') {
      const id = entry.nextId++;
      const p = entry.post({ jsonrpc: '2.0', id, method, params: withToken(id) }, timeoutMs, signal || null);
      if (signal) {
        // Stop: the fetch itself is aborted (post), and the server is told to drop the request while it is in flight.
        // The listener lives on the run-wide signal, so it is removed when this call finishes (like the stdio branch).
        let done = false;
        const onAbort = () => {
          if (done) return;
          try { entry.post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'user stopped' } }, 5000).catch(() => {}); } catch (_) {}
        };
        signal.addEventListener('abort', onAbort, { once: true });
        return p.catch((e) => { throw signal.aborted ? abortError() : e; }).finally(() => { done = true; signal.removeEventListener('abort', onAbort); });
      }
      return p;
    }
    if (entry.exited) return Promise.reject(new Error('MCP server already exited'));
    const id = entry.nextId++;
    const limit = Number(timeoutMs) || MCP_TOOL_CALL_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      let onAbort = null;
      const cleanup = () => { if (signal && onAbort) signal.removeEventListener('abort', onAbort); };
      const onTimeout = () => {
        if (entry.pending.has(id)) {
          entry.pending.delete(id);
          cleanup();
          reject(timeoutError(method, limit));
        }
      };
      const arm = () => { const t = setTimeout(onTimeout, limit); if (t && typeof t.unref === 'function') t.unref(); return t; };
      const rec = {
        resolve: (v) => { cleanup(); resolve(v); },
        reject: (e) => { cleanup(); reject(e); },
        timer: arm(),
        bump: () => { if (!entry.pending.has(id)) return; clearTimeout(rec.timer); rec.timer = arm(); },
      };
      entry.pending.set(id, rec);
      if (signal) {
        onAbort = () => {
          if (!entry.pending.has(id)) return;
          clearTimeout(rec.timer);
          entry.pending.delete(id);
          try { this._notify(serverId, 'notifications/cancelled', { requestId: id, reason: 'user stopped' }); } catch (_) {}
          reject(abortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        entry.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: withToken(id) }) + '\n');
      } catch (e) {
        clearTimeout(rec.timer);
        entry.pending.delete(id);
        cleanup();
        reject(e);
      }
    });
  }

  _notify(serverId, method, params) {
    const entry = this.servers.get(serverId);
    if (!entry) return;
    if (entry.type === 'http') {
      entry.post({ jsonrpc: '2.0', method, params }).catch(() => {});
      return;
    }
    entry.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  listTools(serverId) {
    const entry = this.servers.get(serverId);
    return entry ? entry.tools : [];
  }

  async listPrompts(serverId) {
    if (serverId) {
      const entry = this.servers.get(serverId);
      if (!entry) throw new Error('server not found');
      try {
        const prompts = await listAllPages(this, serverId, 'prompts/list', 'prompts', 8000);
        entry.prompts = prompts;
        return prompts.map((p) => ({
          serverId,
          serverName: entry.name || serverId,
          name: p.name,
          title: p.title || '',
          description: p.description || '',
          arguments: Array.isArray(p.arguments) ? p.arguments : [],
        }));
      } catch (_) {
        return (entry.prompts || []).map((p) => ({
          serverId,
          serverName: entry.name || serverId,
          name: p.name,
          title: p.title || '',
          description: p.description || '',
          arguments: Array.isArray(p.arguments) ? p.arguments : [],
        }));
      }
    }
    const all = [];
    for (const sid of [...this.servers.keys()]) {
      try {
        const items = await this.listPrompts(sid);
        all.push(...items);
      } catch (_) {}
    }
    return all;
  }

  async getPrompt(serverId, name, args = {}) {
    const entry = this.servers.get(serverId);
    if (!entry) throw new Error('server not found');
    const r = await this._request(serverId, 'prompts/get', { name, arguments: args || {} }, 15000);
    const msgs = Array.isArray(r && r.messages) ? r.messages : [];
    const parts = [];
    for (const m of msgs) {
      const c = m && m.content;
      if (typeof c === 'string') parts.push(c);
      else if (c && typeof c.text === 'string') parts.push(c.text);
      else if (Array.isArray(c)) {
        for (const item of c) {
          if (item && typeof item.text === 'string') parts.push(item.text);
        }
      } else if (c != null) {
        parts.push(JSON.stringify(c));
      }
    }
    return {
      description: (r && r.description) || '',
      messages: msgs,
      text: parts.filter(Boolean).join('\n\n'),
    };
  }

  async listResources(serverId) {
    const entry = this.servers.get(serverId);
    if (!entry) throw new Error('server not found');
    try {
      return await listAllPages(this, serverId, 'resources/list', 'resources', undefined, 'uri');
    } catch (e) {
      return [];
    }
  }

  async readResource(serverId, uri) {
    const entry = this.servers.get(serverId);
    if (!entry) throw new Error('server not found');
    const r = await this._request(serverId, 'resources/read', { uri });
    const contents = (r && r.contents) || [];
    return contents
      .map((c) => (c.text != null ? c.text : JSON.stringify(c)))
      .join('\n');
  }

  async callTool(serverId, name, args, opts) {
    const entry = this.servers.get(serverId);
    if (!entry) throw new Error('server not found');
    const timeoutMs = Number(opts && opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : MCP_TOOL_CALL_TIMEOUT_MS;
    const result = await this._request(serverId, 'tools/call', { name, arguments: args || {} }, timeoutMs, opts && opts.signal);
    const content = Array.isArray(result && result.content) ? result.content : [];
    let firstImageDataUrl = null;
    // A tool may answer with structuredContent alone; the model got an empty result then (hunt 61).
    if (!content.length && result && result.structuredContent != null) content.push({ type: 'text', text: JSON.stringify(result.structuredContent) });
    const text = content
      .map((c) => {
        if (c == null) return '';
        if (typeof c !== 'object') return String(c);
        if (c.type === 'text') return c.text == null ? '' : String(c.text);
        if (c.type === 'image') {
          const mime = /^image\/[A-Za-z0-9.+-]+$/.test(String(c.mimeType || '')) ? String(c.mimeType) : 'image/png';
          const data = typeof c.data === 'string' ? c.data : '';
          if (!firstImageDataUrl && data && data.length <= MAX_IMAGE_B64 && !/^image\/svg/i.test(mime) && /^[A-Za-z0-9+/=_\s-]+$/.test(data)) {
            // URL-safe base64 (- and _) is normalised to the standard alphabet
            firstImageDataUrl = `data:${mime};base64,${data.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')}`;
          }
          return `[image: ${mime}]`;
        }
        return JSON.stringify(c);
      })
      .join('\n');
    const isError = !!(result && result.isError);
    if (firstImageDataUrl) {
      return {
        content: text || '[MCP image captured]',
        imageDataUrl: firstImageDataUrl,
        isError,
      };
    }
    // A tool that reports isError:true answered with a failure: the agent loop reads { content, isError } (a plain
    // string always counted as a success), so it sees the failure and the hooks run PostToolUseFailure (hunt 43).
    if (isError) return { content: text || 'Error: the MCP tool reported an error without a message', isError: true };
    return text;
  }

  getHealthyMcpServersMap({ includeInternalRea = false } = {}) {
    const out = {};
    for (const [sid, entry] of this.servers.entries()) {
      if (!entry || entry.exited || !entry.rawConfig) continue;
      if (!includeInternalRea && (sid === 'rea' || /\brea\b/i.test(String(entry.name || '')))) continue;
      if (!isValidMcpConnectorConfig(entry.rawConfig)) continue;
      // CLI MCP configs only accept [A-Za-z0-9_-] server names ("Docker MCP Toolkit" -> "Docker-MCP-Toolkit").
      let key = String(entry.name || sid).trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || sid;
      if (out[key]) key = key + '-' + sid;
      out[key] = entry.rawConfig;
    }
    return out;
  }

  disconnect(serverId) {
    const entry = this.servers.get(serverId);
    if (entry) {
      if (entry.proc) stopStdioProc(entry.proc);
      this.servers.delete(serverId);
    }
  }

  disconnectAll() {
    for (const id of [...this.servers.keys()]) this.disconnect(id);
  }
}

function getActiveHealthyMcpServers(opts = {}) {
  if (!_activeMcpClient || typeof _activeMcpClient.getHealthyMcpServersMap !== 'function') {
    return {};
  }
  return _activeMcpClient.getHealthyMcpServersMap(opts);
}

const MCP_LIST_MAX_PAGES = 50;
// Follow nextCursor on a */list method (capped), dedupe by key.
async function listAllPages(client, serverId, method, field, timeout, keyField = 'name') {
  const out = [];
  const seen = new Set();
  let cursor;
  for (let page = 0; page < MCP_LIST_MAX_PAGES; page++) {
    const r = await client._request(serverId, method, cursor ? { cursor } : {}, timeout);
    const items = r && Array.isArray(r[field]) ? r[field] : [];
    for (const it of items) {
      const k = it && it[keyField];
      if (k != null) { if (seen.has(k)) continue; seen.add(k); }
      out.push(it);
    }
    const next = r && typeof r.nextCursor === 'string' && r.nextCursor ? r.nextCursor : '';
    if (!next || next === cursor) break;
    cursor = next;
  }
  return out;
}
function normalizeMcpTransport(t, hasUrl) {
  const v = String(t || '').toLowerCase().replace(/[-_\s]/g, '');
  if (v === 'http' || v === 'streamablehttp' || v === 'url' || v === 'remote') return 'http';
  if (v === 'sse') return 'sse';
  if (v === 'stdio') return 'stdio';
  return v || (hasUrl ? 'http' : 'stdio');
}
// Same untrusted-content wrapping the interactive path applies; REA output is trusted.
function wrapMcpResult(serverId, rawOut) {
  if (serverId === 'rea') return rawOut;
  const wrap = (t) => require('./untrusted').wrapUntrusted(t, { source: `mcp:${serverId}` });
  if (typeof rawOut === 'string' && rawOut.trim()) return wrap(rawOut);
  if (rawOut && typeof rawOut === 'object' && typeof rawOut.content === 'string' && rawOut.content.trim()) return { ...rawOut, content: wrap(rawOut.content) };
  return rawOut;
}

module.exports = {
  winSpawnTarget,
  wrapMcpResult,
  normalizeMcpTransport,
  _parseSSE: parseSSE,
  _readJsonCapped: readJsonCapped,
  MCPClient,
  isReservedServerId,
  finalServerId,
  isValidMcpConnectorConfig,
  DEFAULT_MCP_CONNECT_TIMEOUT_MS,
  MCP_TOOL_CALL_TIMEOUT_MS,
  MCP_STDERR_TAIL_BYTES,
  getActiveMcpClient: () => _activeMcpClient,
  getActiveHealthyMcpServers,
};
