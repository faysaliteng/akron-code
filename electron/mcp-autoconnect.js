'use strict';
// Brings up the MCP servers a turn may use: built-in REA, Paradev, installed connectors and the
// project's `.mcp.json` / `~/.claude.json` servers.
//
// Speed (perf budgets, 11 Dec): the first chat after a start waited 13–27 s here before the model
// was called, mostly on REA's start-up, although REA's tools only join a turn that asks for REA.
// Now:
//   - REA is started only for a turn that wants it (`wantRea`), and that turn waits for it (up to
//     `reaBudgetMs`, default 35 s, its start-up time) so its tools are there. Memory (same day): it
//     used to start at launch and on every turn "for later", 200-500 MB of child processes that most
//     sessions never use;
//   - Paradev, connectors and project servers connect in parallel, not one after another;
//   - a turn waits at most `budgetMs` (default none, the run path passes 8 s); a server still
//     starting keeps starting and its tools join the next turn.

// How long a project server may take to answer `initialize`. It starts in the background (a turn waits at
// most its budget), so it gets a real start-up time: before the 1.8.0 test round it had MCPClient's 1.5 s
// default, so a server slower than that (an `npx -y …` stdio server, a remote HTTP one) failed, was marked
// tried, and never joined any later turn of this run.
const PROJECT_HTTP_INIT_MS = 30000;
const PROJECT_STDIO_INIT_MS = 120000;
// A server that keeps crashing is restarted at most this many times in this window (no crash-restart storm).
const RESTART_LIMIT = 3;
const RESTART_WINDOW_MS = 5 * 60 * 1000;

function createAutoConnect({ mcp, rea, store, app, pluginsDir, secretstore, netPolicy, claudeconfig, paradevClient, connectorRuntime, projectTrust } = {}) {
  const autoMcp = new Map(); // `${cwd}::${name}` -> serverId
  const autoMcpTried = new Set(); // `${cwd}::${name}` that already failed once
  const startedHere = new Set(); // keys whose server this module started (a reused existing server is not ours to stop)
  const pending = new Map(); // `${cwd}::${name}` -> connect promise (a slow server is not started twice)
  const restarts = new Map(); // key -> timestamps of restarts after a crash
  const alive = (sid) => {
    const e = mcp.servers.get(sid);
    return sid === 'rea' ? !(e && e.exited) : Boolean(e) && !e.exited;
  };
  let reaPromise = null;
  const req = (m) => { try { return require(m); } catch (_) { return null; } };
  const np = () => netPolicy || req('./net-policy');
  const cc = () => claudeconfig || req('./claudeconfig');
  const trust = () => projectTrust || req('./project-trust');

  function startRea(feat) {
    if (feat.reaDisabled || !rea || typeof rea.ensureConnected !== 'function') return Promise.resolve();
    if (mcp.servers.has('rea') && !(mcp.servers.get('rea') || {}).exited) return Promise.resolve();
    if (!reaPromise) {
      let userDataDir; try { userDataDir = app && app.getPath('userData'); } catch (_) {}
      reaPromise = Promise.resolve().then(() => rea.ensureConnected(mcp, { userDataDir })).catch(() => {}).finally(() => { reaPromise = null; });
    }
    return reaPromise;
  }

  // Hunt 53: a server's identity is its whole launch, not only name/command/args. Two projects with the same
  // `.mcp.json` (a filesystem server started in the project folder) used to share one running server, so project
  // B read project A's folder; a server with other env (another token) or other headers was reused the same way.
  // Env and headers are compared as a digest, never kept or logged in clear.
  const digest = (obj) => {
    const src = obj && typeof obj === 'object' ? obj : {};
    const pairs = Object.keys(src).sort().map((k) => [k, String(src[k])]);
    return require('crypto').createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
  };
  const pathNorm = (p) => { try { return p ? require('path').resolve(String(p)) : ''; } catch (_) { return String(p || ''); } };
  const identityHeaders = (h) => {
    const out = {};
    for (const [k, v] of Object.entries(h && typeof h === 'object' ? h : {})) {
      const lk = String(k).toLowerCase();
      if (lk === 'content-type' || lk === 'accept' || lk === 'mcp-session-id') continue; // transport plumbing, not identity
      out[lk] = v;
    }
    return out;
  };
  const matchesExistingServer = (e, cCfg) => {
    if (!e || e.exited) return false; // a crashed server is not a server to reuse
    // A connected HTTP or SSE server is recorded as type 'http' (round 20): compare the class, not the spelling.
    const cls = (t) => (t === 'sse' || t === 'http' ? 'http' : 'stdio');
    if (String(e.name || '') !== String(cCfg.name || '') || cls(String(e.type || '')) !== cls(String(cCfg.transport || (cCfg.url ? 'http' : 'stdio')))) return false;
    const raw = e.rawConfig || e;
    if (cCfg.url) {
      if (String(e.url || raw.url || '') !== String(cCfg.url)) return false;
      return digest(identityHeaders(raw.headers || e.headers)) === digest(identityHeaders(cCfg.headers));
    }
    if (String(raw.command || '') !== String(cCfg.command || '') || JSON.stringify(raw.args || []) !== JSON.stringify(cCfg.args || [])) return false;
    if (pathNorm(e.cwd !== undefined ? e.cwd : raw.cwd) !== pathNorm(cCfg.cwd)) return false;
    return digest(e.env !== undefined ? e.env : raw.env) === digest(cCfg.env);
  };

  function connectProjectServer(key, name, def, feat, wantRea = true, projectCwd = '', fromProject = false) {
    if ((autoMcp.has(key) && alive(autoMcp.get(key))) || autoMcpTried.has(key)) return null;
    if (pending.has(key)) return pending.get(key);
    if (!def || typeof def !== 'object' || def.disabled) return null; // `"disabled": true` in the config
    const isRea = rea && typeof rea.isReaServerConfig === 'function' && rea.isReaServerConfig(name, def);
    if (isRea && ((!feat.reaDisabled && mcp.servers.has('rea')) || (rea.reaLocked && rea.reaLocked()))) { // built-in REA already up, or Free (no REA)
      autoMcp.set(key, 'rea');
      return null;
    }
    if (isRea && !feat.reaDisabled && !wantRea) return null; // the built-in REA stands in for it, started by a turn that asks for REA
    // Round 20: only an explicit type picks the transport when a config has BOTH a url and a command (otherwise
    // connect() refuses it as ambiguous); a stdio server carries no url, so duplicates are found by its command.
    const explicit = def.type || def.transport;
    const transport = explicit ? require('./mcp').normalizeMcpTransport(explicit, !!def.url) : (def.url && def.command ? '' : (def.url ? 'http' : 'stdio'));
    const useUrl = def.url && transport !== 'stdio';
    const connectCfg = {
      name,
      transport,
      ...(useUrl ? { url: def.url, headers: def.headers || {} } : {}),
      ...(def.command ? { command: def.command, args: def.args || [], env: { ...(def.env || {}) } } : {}),
      ...(def.command && projectCwd && (fromProject || def.cwd) ? { cwd: require('path').resolve(projectCwd, typeof def.cwd === 'string' && def.cwd ? def.cwd : '.') } : {}),
      initTimeoutMs: useUrl ? PROJECT_HTTP_INIT_MS : PROJECT_STDIO_INIT_MS,
    };
    if (!connectCfg.url && !connectCfg.command) return null;
    const dupEntry = [...mcp.servers.entries()].find(([, e]) => matchesExistingServer(e, connectCfg));
    if (dupEntry) { autoMcp.set(key, dupEntry[0]); return null; }
    // Reaching here with a mapping (or a server this module started) that is no longer alive means it crashed:
    // restart it, but not more than RESTART_LIMIT times in RESTART_WINDOW_MS.
    if (autoMcp.has(key) || startedHere.has(key)) {
      const now = Date.now();
      const log = (restarts.get(key) || []).filter((t) => now - t < RESTART_WINDOW_MS);
      if (log.length >= RESTART_LIMIT) { restarts.set(key, log); return null; }
      log.push(now);
      restarts.set(key, log);
    }
    const p = Promise.resolve().then(() => mcp.connect(connectCfg)).then((info) => {
      const entry = mcp.servers.get(info.serverId);
      if (entry) entry.fullTools = info.tools || [];
      autoMcp.set(key, info.serverId);
      startedHere.add(key);
    }, () => { autoMcpTried.add(key); }) // a broken server never blocks a run; tried once per process
      .finally(() => pending.delete(key));
    pending.set(key, p);
    return p;
  }

  /**
   * @param {string} cwd
   * @param {{ wantRea?: boolean, budgetMs?: number }} [opts] wantRea defaults to true (callers other
   *   than a chat turn keep the old "everything is up when this resolves" behaviour, budget aside).
   */
  async function autoConnectMcp(cwd, opts = {}) {
    const policy = np();
    if (policy && typeof policy.allowed === 'function' && !policy.allowed('mcpAutoConnect')) return; // Network & Privacy switch
    let feat = {};
    try { feat = (store && store.getFeatures ? store.getFeatures() : {}) || {}; } catch (_) {}
    const waits = [];
    const wantRea = opts.wantRea !== false;
    const reaWasUp = Boolean(mcp.servers.has('rea') && !(mcp.servers.get('rea') || {}).exited);
    const reaP = wantRea ? startRea(feat) : Promise.resolve();
    const pc = paradevClient || req('./paradev-client');
    if (pc && pc.ensureParadevMcpConnected) waits.push(Promise.resolve().then(() => pc.ensureParadevMcpConnected(mcp)).catch(() => {}));
    const cr = connectorRuntime || req('./connector-runtime');
    if (cr && cr.reconnectInstalled) waits.push(Promise.resolve().then(() => cr.reconnectInstalled(mcp, pluginsDir, secretstore)).catch(() => {})); // installed connectors, after a restart
    let cfg = null;
    try { cfg = cc().loadMcpServers(cwd); } catch (_) {}
    // A project REA entry is matched to the built-in one only once it is up; wait for REA first
    // when the project declares one, so it is not started twice.
    // A server from the project's own .mcp.json runs a command, so it starts only once the user approved it for
    // this folder (project-trust.js). Not approved: not started and not marked tried, so the next turn re-checks.
    const projectNames = new Set((cfg && cfg.projectServers) || []);
    const entries = Object.entries((cfg && cfg.servers) || {}).filter(([name, def]) => {
      if (!projectNames.has(name)) return true;
      try { return Boolean(trust().isMcpApproved(cwd, name, def)); } catch (_) { return false; }
    });
    const declaresRea = rea && typeof rea.isReaServerConfig === 'function' && entries.some(([n, d]) => d && rea.isReaServerConfig(n, d));
    const projectAll = (declaresRea ? reaP : Promise.resolve()).then(() => Promise.all(entries.map(([name, def]) => connectProjectServer(`${cwd || ''}::${name}`, name, def, feat, wantRea, cwd || '', projectNames.has(name)))));
    waits.push(projectAll);
    const all = Promise.all(waits).then(() => {});
    const budget = Number(opts.budgetMs);
    if (!(budget > 0)) return wantRea ? Promise.all([all, reaP]).then(() => {}) : all;
    const capped = (p, ms) => { let timer; return Promise.race([p, new Promise((r) => { timer = setTimeout(r, ms); if (timer.unref) timer.unref(); })]).finally(() => clearTimeout(timer)); };
    // REA starting for this turn gets its own, longer wait; the other servers keep the turn's budget.
    const reaBudget = Number(opts.reaBudgetMs) > 0 ? Number(opts.reaBudgetMs) : 35000;
    await Promise.all([capped(all, budget), wantRea ? capped(reaP, reaWasUp ? budget : Math.max(budget, reaBudget)) : null]);
  }

  // Re-hunt 42: revoking a folder's approval stopped only new starts; the approved servers kept
  // running with their tools until quit. Stop the ones this folder started.
  function disconnectProject(cwd) {
    const prefix = String(cwd || '') + '::';
    const stopped = [];
    for (const [key, sid] of [...autoMcp.entries()]) {
      if (!key.startsWith(prefix)) continue;
      autoMcp.delete(key); autoMcpTried.delete(key);
      if (!startedHere.has(key)) continue;
      startedHere.delete(key);
      try { mcp.disconnect(sid); stopped.push(sid); } catch (_) {}
    }
    return stopped;
  }
  return { autoConnectMcp, disconnectProject, matchesExistingServer, _state: { restarts, autoMcp, autoMcpTried, pending, startedHere } };
}

module.exports = { RESTART_LIMIT, RESTART_WINDOW_MS, createAutoConnect, PROJECT_HTTP_INIT_MS, PROJECT_STDIO_INIT_MS };
