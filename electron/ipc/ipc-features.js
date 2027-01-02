'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const connectorRuntime = require('../connector-runtime');

module.exports = function registerFeaturesIpc(ctx) {
  const {
    runs,
    app, ipcMain, shell, dialog, BrowserWindow, session,
    store, workspace, mcp, mcpStatus, autoConnectMcp, shells, git, pluginsDir, scheduler, sandbox,
    secretstore, search, sessionDb, environments, depManager, updater, browser,
    gdrive, runAgent, providertransport, providerOauth, permGate, questionGate, pendingQuestions, windows,
    winFor, cwdFor, winTitleBarOverlay, applyFeatures, runtimePathPrefix, getRuntimes,
    hydrateProvider, freellmFallbackApiKey, broadcast, mainWindow, oneLine,
    humanizeLLMError, rea, mcpoauth, freellm, poolNoticeDeduper, sessionlog, paths, describeConnectError,
  } = ctx;
  const authFlights = new Map();

  async function resolveCallableProvider(rawProvider, promptHint = '') {
    let p = (rawProvider && typeof rawProvider === 'object') ? { ...rawProvider } : { ...(store.getSettings().provider || {}) };
    const isAutoMode = p.routingMode === 'auto'
      || String(p.model || '').trim().toLowerCase() === 'auto'
      || (!p.oauthProvider && !String(p.baseURL || '').trim());
    if (isAutoMode) {
      let oauthAccounts = [];
      try {
        if (providerOauth && typeof providerOauth.listAccounts === 'function') {
          oauthAccounts = await providerOauth.listAccounts();
        }
      } catch (_) {}
      const orchestrator = store.getOrchestrator ? store.getOrchestrator() : null;
      const sel = await require('../task-router').classifyAndSelect({
        messages: [{ role: 'user', content: promptHint || 'Summarize conversation context concisely' }],
        provider: p,
        orchestrator,
        oauthAccounts,
        providerOauth,
        store,
        timeoutMs: 1200,
      });
      if (sel && sel.chosen) {
        p = { ...p, ...sel.chosen, routingMode: 'direct' };
      }
    }
    return hydrateProvider(p);
  }

// Runs still going in the main process. A window reload wipes the renderer's
// run state while the run keeps working; the renderer re-attaches to these so
// the reply still lands (and the queue does not start a second run on top).
// Hunt 65: a run's events go to one window, its owner (runEntry.owner in main.js). Every window gets the whole list, so
// it knows which runs are alive, but only the owner's are `mine`: another window that attached to a run never heard its
// end and stayed "working" for good. A run whose window is gone goes to the window that asks (closed and reopened on macOS).
ipcMain.handle('autobot:activeRuns', (event) => {
  const out = [];
  const win = event && event.sender ? BrowserWindow.fromWebContents(event.sender) : null;
  if (runs && typeof runs.entries === 'function') {
    for (const [runId, entry] of runs.entries()) {
      if (!entry || entry.cancelled || !entry.convId) continue;
      if ('owner' in entry && win && (!entry.owner || entry.owner.isDestroyed())) entry.owner = win;
      out.push({ runId, convId: entry.convId, mine: !('owner' in entry) || entry.owner === win });
    }
  }
  return out;
});

ipcMain.handle('autobot:chatOnce', async (event, payload) => {
  try {
    const { chatOnce } = require('../llm');
    let p;
    try {
      const hint = Array.isArray(payload && payload.messages) && payload.messages.length
        ? String((payload.messages[payload.messages.length - 1] || {}).content || '')
        : '';
      p = await resolveCallableProvider(payload && payload.provider, hint);
    } catch (e) {
      return { ok: false, error: e.message, needsSignIn: e.code === 'provider_needs_signin' };
    }
    // Item 72: the renderer names what the call is for, which picks the lane and the caps.
    const RENDERER_FEATURES = ['reply-summary', 'reply-suggestions', 'side-question', 'slash-command'];
    const feature = RENDERER_FEATURES.includes(payload && payload.feature) ? payload.feature : 'chat-once';
    const res = await chatOnce({
      provider: p,
      messages: (payload && payload.messages) || [],
      maxTokens: payload && payload.maxTokens,
      feature,
      orchestrator: payload && payload.orchestrator,
    });
    return { ok: true, content: res.content, usage: res.usage, model: res.model, feature };
  } catch (e) {
    return { ok: false, error: humanizeLLMError(e) };
  }
});

// Item 72: model calls besides the user's turns (docs/SIDE-CALLS.md), metered by
// helper-lane.js. Numbers only: feature, model, tokens, estimated dollars.
ipcMain.handle('autobot:sideCalls', (event, action) => {
  try {
    const lane = require('../helper-lane');
    if (action === 'reset') lane.ledger.reset();
    return { ok: true, ...lane.ledger.summary() };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), rows: [], total: { calls: 0, prompt: 0, completion: 0, usd: 0 } };
  }
});

// ---- Akron Tiny: on Akron's server since 9 Dec 2026 (akron-tiny.js) -------------
const akronTiny = require('../akron-tiny');
ipcMain.handle('autobot:akronTiny', async (event, action) => {
  try {
    if (action === 'enable' || action === 'disable') { akronTiny.setEnabled(action === 'enable'); return { ok: true, ...akronTiny.status() }; }
    if (action === 'router-sync') {
      const lic = require('../license');
      const r = await require('../tiny-router').syncFromServer({ call: lic.authedCall, allowed: () => require('../net-policy').allowed('tinyServer') }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      return { ok: r.ok !== false, router: r, ...akronTiny.status() };
    }
    const m = require('../tiny-router').serverRouter();
    return { ok: true, ...akronTiny.status(), router: m ? { version: m.version, examples: m.examples, trainedAt: m.trainedAt } : null };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});
// The local model is gone (owner, 9 Dec: "the local app will be lighter"): its 1.56 GB download and
// runtime are removed once, a minute after start, off the main thread. The shared router (trained on
// the Tiny server from every user's shared examples) is fetched now and then (tiny-router.js).
if (!process.env.NODE_TEST_CONTEXT) {
  try { const t = setTimeout(() => { akronTiny.cleanupLocalModel().catch(() => {}); }, 60 * 1000); if (t.unref) t.unref(); } catch (_) {}
  try { const lic = require('../license'); require('../tiny-router').startSync({ call: lic.authedCall, allowed: () => require('../net-policy').allowed('tinyServer') }); } catch (_) {}
}
// Training data for Akron Tiny: the switch, the counts, the folder, and the
// export in training format. It never leaves this computer.
ipcMain.handle('autobot:tinyData', async (event, action) => {
  try {
    const td = require('../tiny-dataset');
    const learn = () => { try { return require('../tiny-memory').report(); } catch (_) { return null; } };
    // Sharing with akroncode.dev (item 11): a second switch, see tiny-share.js.
    const share = require('../tiny-share');
    const lic = require('../license');
    const shareDeps = { call: lic.authedCall, signedIn: lic.signedIn, allowed: () => require('../net-policy').allowed('tinyShare') };
    if (action === 'share-on' || action === 'share-off') { share.setSharing(action === 'share-on'); if (action === 'share-on') share.uploadNow(shareDeps).catch(() => {}); return { ok: true, ...td.stats(), share: share.status() }; }
    if (action === 'share-now') { const r = await share.uploadNow(shareDeps); return { ok: r.ok !== false, ...td.stats(), share: share.status(), error: r.error || '' }; }
    if (action === 'share-delete') { try { const r = await share.deleteShared(shareDeps); return { ok: true, ...td.stats(), share: share.status(), deleted: r.deleted }; } catch (e) { return { ok: false, ...td.stats(), share: share.status(), error: String((e && e.message) || e) }; } }
    if (action === 'on' || action === 'off') return { ok: true, ...td.setCollecting(action === 'on'), learn: learn(), share: share.status() };
    if (action === 'import') {
      // Past chats on this computer, read through the app's own database handle.
      const sdb = require('../session-db');
      const rows = await sdb.listConversations({ limit: 1000 });
      const convs = [];
      for (const r of rows) { const c = await sdb.getConversation(r.id); if (c) convs.push(c); }
      let isTrivial = () => false;
      try { const sw = require('../swarm'); if (typeof sw.isTrivialConversationalPrompt === 'function') isTrivial = (t) => sw.isTrivialConversationalPrompt(t); } catch (_) {}
      const imported = td.importHistory(convs, { isTrivial });
      return { ok: true, ...td.stats(), imported, learn: learn() };
    }
    if (action === 'clear') return { ok: true, ...td.clear() };
    if (action === 'open') { fs.mkdirSync(td.dir(), { recursive: true, mode: 0o700 }); shell.openPath(td.dir()); return { ok: true, ...td.stats() }; }
    if (action === 'export') {
      const out = td.exportTrainset(path.join(td.dir(), 'trainset.jsonl'));
      shell.showItemInFolder(out.file);
      return { ok: true, ...td.stats(), exported: out };
    }
    return { ok: true, ...td.stats(), learn: learn(), share: share.status() };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});
// Akron Tiny sharing runs a few minutes after start and every few hours, only
// while the user has "Share my examples" on (never in test runs).
if (!process.env.NODE_TEST_CONTEXT) { try { const lic = require('../license'); require('../tiny-share').startScheduler({ call: lic.authedCall, signedIn: lic.signedIn, allowed: () => require('../net-policy').allowed('tinyShare') }); } catch (_) {} }

// The recap under a reply (summary + three next prompts), from Akron Tiny on the server.
// { ok: false } tells the renderer to use its normal model call.
ipcMain.handle('autobot:replyRecap', async (event, payload) => {
  try {
    if (!akronTiny.isReady()) return { ok: false };
    // Hunt 47: a chat on a model served on this computer keeps its reply text here: the selected
    // (local) model writes the recap. The window says which model the chat has, and whether the one that wrote this
    // reply runs here (Auto and the Orchestrator can pick one). Without that nothing is sent: the default model of
    // the settings can be another one than this chat's.
    const prov = payload && payload.provider;
    if (!prov || typeof prov !== 'object' || payload.ownComputer === true || akronTiny.isLocalChat(prov)) return { ok: false };
    const r = await akronTiny.recap(String((payload && payload.recent) || ''));
    if (r.prompts.length < 2) return { ok: false }; // an incomplete recap: let the selected model write it
    return { ok: true, summary: (payload && payload.withSummary) ? r.summary : '', prompts: r.prompts, local: true };
  } catch (_) {
    return { ok: false };
  }
});

// Real `/compact`: summarize the transcript with the active model, then the
// renderer swaps the conversation for the returned digest. Same retry/failover
// path as a normal turn, so a transient 429/502 or offline environment never
// breaks compaction (falls back deterministically to structured extraction).
ipcMain.handle('autobot:compact', async (event, payload) => {
  const msgs = (payload && payload.messages) || [];
  const text = (c) => {
    if (c == null) return '';
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) return c.map((x) => (x && typeof x === 'object' ? (x.text || '') : String(x))).join('\n');
    try { return JSON.stringify(c); } catch { return String(c); }
  };
  const buildLocalSummary = () => require('../compact-digest').buildLocalDigest(msgs);
  if (payload && payload.automatic) {
    return {
      ok: true,
      summary: buildLocalSummary(),
      usage: null,
      model: (payload && payload.provider && payload.provider.model) || '',
      before: msgs.length,
      automatic: true,
    };
  }
  try {
    const { chatOnce } = require('../llm');
    let p;
    try { p = await resolveCallableProvider(payload && payload.provider, 'Summarize conversation transcript concisely'); } catch (_) { p = null; }
    if (!p) {
      return { ok: true, summary: buildLocalSummary(), usage: null, model: (payload && payload.provider && payload.provider.model) || '', before: msgs.length, fallback: true };
    }
    const lines = [];
    for (const m of msgs) {
      if (!m || !m.role || m.role === 'system') continue;
      const who = m.role === 'user' ? 'User' : m.role === 'assistant' ? 'Assistant' : m.role;
      let body = text(m.content).trim();
      if (!body && Array.isArray(m.tools) && m.tools.length) {
        body = m.tools.map((t) => `${t.name || 'tool'}(${JSON.stringify(t.args || {}).slice(0, 160)})`).join('; ');
      }
      if (!body) continue;
      lines.push(`${who}: ${body}`);
    }
    let transcript = lines.join('\n\n');
    const CAP = 120000;
    if (transcript.length > CAP) {
      transcript = '[earlier turns trimmed]\n…' + transcript.slice(-CAP);
    }
    const summaryPrompt = [
      {
        role: 'system',
        content: 'You are compacting a conversation so it can continue with the same context in far fewer tokens. Produce a dense, factual summary. Preserve: the user\'s goals and constraints, decisions made, files/paths/commands touched, code changes, open questions, errors and their fixes, and any pending tasks. Do not add commentary or invent details. Use terse markdown with short sections.',
      },
      { role: 'user', content: 'Summarize this conversation transcript.\n\n' + transcript },
    ];
    const res = await chatOnce({ provider: p, messages: summaryPrompt, maxTokens: Math.min(4000, Number(p.maxTokens) || 4000), feature: 'compact' });
    if (res && String(res.content || '').trim()) {
      return { ok: true, summary: res.content, usage: res.usage, model: res.model, before: msgs.length };
    }
    return { ok: true, summary: buildLocalSummary(), usage: (res && res.usage) || null, model: (res && res.model) || p.model, before: msgs.length, fallback: true };
  } catch (_) {
    return { ok: true, summary: buildLocalSummary(), usage: null, model: (payload && payload.provider && payload.provider.model) || '', before: msgs.length, fallback: true };
  }
});

// Version / environment + merged hook config (parity surfaces for /version,
// /status, /debug, /doctor and /hooks).
ipcMain.handle('autobot:getVersion', () => ({
  app: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
  arch: process.arch,
  user: (() => { try { return os.userInfo().username || ''; } catch (_) { return ''; } })(),
}));
ipcMain.handle('autobot:getHooks', async (e, cwd) => {
  try {
    const hooks = require('../hooks');
    return hooks.loadHookConfig(cwd || workspace.ROOT);
  } catch (err) {
    return {};
  }
});

// memory / skills / settings
ipcMain.handle('autobot:getMemory', () => store.getMemory());
ipcMain.handle('autobot:addMemory', (e, content) => store.addMemory(content));
ipcMain.handle('autobot:clearMemory', (e, opts) => store.clearMemory(opts && opts.manualOnly ? { manualOnly: true } : undefined));
// Item 46e: delete one hand-added or remembered note; the timestamp must still match.
ipcMain.handle('autobot:deleteMemoryEntry', (e, payload = {}) => {
  const m = store.getMemory();
  let i = Number(payload.index);
  if (!(m.entries[i] && m.entries[i].ts === payload.ts)) i = m.entries.findIndex((x) => x && x.ts === payload.ts && x.content === payload.content);
  if (i < 0) return { ok: false, error: 'That note changed or is gone; the list is fresh now.', entries: m.entries };
  return store.deleteMemory(i);
});
ipcMain.handle('autobot:projectMemoryList', (e, cwd) => { try { return require('../project-memory').list(cwd); } catch (err) { return { ok: false, error: oneLine(err), files: [] }; } });
ipcMain.handle('autobot:projectMemoryWrite', (e, cwd, key, text) => { try { return require('../project-memory').write(cwd, key, text); } catch (err) { return { ok: false, error: oneLine(err) }; } });
ipcMain.handle('autobot:projectMemoryRemoveLine', (e, cwd, key, line, text) => { try { return require('../project-memory').removeLine(cwd, key, line, text); } catch (err) { return { ok: false, error: oneLine(err) }; } });
ipcMain.handle('autobot:getSkills', () => store.getSkills());
ipcMain.handle('autobot:loadSkill', (e, name) => store.loadSkill(name));
ipcMain.handle('autobot:setSkillEnabled', (e, name, enabled) => store.setSkillEnabled(name, enabled));
ipcMain.handle('autobot:setAllSkillsEnabled', (e, enabled) => store.setAllSkillsEnabled(enabled));

// Custom skills: upload a .md file (or authored content) and delete one.
ipcMain.handle('autobot:addSkill', (e, name, content) => store.addCustomSkill(name, content));
ipcMain.handle('autobot:deleteSkill', (e, name) => store.deleteCustomSkill(name));
ipcMain.handle('autobot:pickSkillFile', async (event) => {
  const r = await dialog.showOpenDialog(winFor(event), {
    properties: ['openFile'],
    filters: [{ name: 'Markdown skill', extensions: ['md', 'markdown', 'txt'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const fp = r.filePaths[0];
  let content = '';
  try { content = fs.readFileSync(fp, 'utf8'); } catch (e) { return { ok: false, error: e.message }; }
  return { ok: true, name: path.basename(fp).replace(/\.(md|markdown|txt)$/i, ''), content, path: fp };
});

// Plugins & connectors directory.
ipcMain.handle('autobot:listPlugins', (e, opts) => pluginsDir.listPlugins(opts));
ipcMain.handle('autobot:pluginCategories', () => pluginsDir.categories());
ipcMain.handle('autobot:searchPlugins', (e, query, opts) => pluginsDir.search(query, opts));
ipcMain.handle('autobot:suggestPlugins', (e, goal, opts) => pluginsDir.suggest(goal, opts));
ipcMain.handle('autobot:installPlugin', async (e, id) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  if (!(await require('../ipc-confirm').confirm(e, { lines: [`install plugin "${require('../ipc-confirm').flat(id, 120)}" (it adds tools and may start a connector)`] }))) return { ok: false, declined: true, error: 'Declined' };
  const r = pluginsDir.install(id);
  if (!r.ok) return r;
  const entry = r.entry || {};
  const withTimeout = (p, ms) => Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error('connect timed out after ' + (ms / 1000) + 's')), ms)),
  ]);
  try {
    if (id === 'rea') {
      const res = await withTimeout(rea.ensureConnected(mcp, { userDataDir: app.getPath('userData') }), 20000);
      pluginsDir.setConfig(id, { connected: true, connectedAt: Date.now(), mode: 'built-in', toolCount: res.toolCount || 0 });
      const upd = pluginsDir.markConnected(id);
      return { ok: true, entry: upd || r.entry, serverId: 'rea', tools: res.tools || [] };
    }
    if (id === 'gdrive' || id === 'gdocs' || id === 'gsheets' || id === 'gslides') {
      const st = gdrive.status(mcp);
      if (st.connected) {
        pluginsDir.setConfig(id, { connected: true, connectedAt: Date.now(), mode: st.mode });
        const upd = pluginsDir.markConnected(id);
        return { ok: true, entry: upd || r.entry, gdriveStatus: st };
      }
      return { ok: true, entry: r.entry, needsSetup: 'gdrive', detectedLocalFolders: st.detectedLocalFolders || [] };
    }
    const storedKey = secretstore.get(`plugin:apikey:${id}`) || undefined;
    if ((entry.endpoint && entry.endpoint.url) || (entry.command && entry.command.command)) {
      const built = connectorRuntime.buildConnectConfig(entry, { secret: storedKey });
      if (!built.ok && built.needsValue) return { ok: true, entry: r.entry, needsValue: built.needsValue, connectError: built.reason };
      // stdio: npx / uvx may download the package on first start.
      const info = await withTimeout(connectorRuntime.connectEntry(mcp, entry, { secret: storedKey }), built.kind === 'stdio' ? connectorRuntime.STDIO_INIT_TIMEOUT_MS + 5000 : 15000);
      pluginsDir.setConfig(id, { connected: true, connectedAt: Date.now(), toolCount: (info.tools || []).length });
      const upd = pluginsDir.markConnected(id);
      return { ok: true, entry: upd || r.entry, serverId: info.serverId, tools: info.tools || [] };
    }
    if (storedKey) {
      const upd = pluginsDir.markConnected(id);
      return { ok: true, entry: upd || r.entry, mode: 'apikey' };
    }
  } catch (err) {
    // Install intent is preserved; surface the transport error without failing.
    const auth = entry.endpoint && entry.endpoint.url
      ? mcpoauth.isAuthChallenge(err.status || (/MCP HTTP (\d+)/.exec(String(err.message || '')) || [])[1], { 'www-authenticate': err.wwwAuthenticate })
      : { required: false };
    const out = { ok: true, entry: r.entry, connectError: describeConnectError(err) };
    if (auth.required) {
      out.needsAuth = true;
      out.resourceMetadataUrl = err.resourceMetadata || null;
      out.connectError = 'this connector requires sign-in before its tools work';
    }
    return out;
  }
  return r;
});
// Composer "+ → Plugins" switch: off disconnects the connector's tools and keeps it off across restarts;
// on clears the flag and reconnects through the normal install path.
ipcMain.handle('autobot:setPluginEnabled', async (e, id, enabled) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  if (enabled && !(await require('../ipc-confirm').confirm(e, { lines: [`enable plugin "${require('../ipc-confirm').flat(id, 120)}" (its tools become available to the agent)`] }))) return { ok: false, declined: true, error: 'Declined' };
  try {
    if (!pluginsDir.get(id)) return { ok: false, error: `Unknown plugin: ${id}` };
    pluginsDir.setConfig(id, { disabled: !enabled });
    if (!enabled) {
      try { const sid = connectorRuntime.serverIdFor(id); if (mcp.servers.get(sid)) await mcp.disconnect(sid); } catch (_) {}
      return { ok: true, enabled: false };
    }
    return { ok: true, enabled: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
});
ipcMain.handle('autobot:uninstallPlugin', (e, id) => {
  try { secretstore.del(`plugin:apikey:${id}`); } catch (_) {}
  return pluginsDir.uninstall(id);
});
ipcMain.handle('autobot:configurePlugin', async (e, id, cfg = {}) => {
  const entry = pluginsDir.get(id);
  if (!entry) return { ok: false, error: `Unknown plugin/connector id: ${id}` };
  if (!entry.installed) pluginsDir.install(id);

  const patch = {};
  let apiKey = null;
  if (Object.prototype.hasOwnProperty.call(cfg, 'apiKey')) {
    const cleanKey = String(cfg.apiKey || '').trim();
    if (cleanKey) {
      secretstore.set(`plugin:apikey:${id}`, cleanKey);
      patch.hasApiKey = true;
      apiKey = cleanKey;
    } else {
      secretstore.del(`plugin:apikey:${id}`);
      patch.hasApiKey = false;
    }
  } else {
    apiKey = secretstore.get(`plugin:apikey:${id}`) || null;
  }

  const endpointUrl = String(cfg.endpointUrl || '').trim();
  const cmdStr = String(cfg.command || '').trim();
  if (endpointUrl) {
    patch.customEndpoint = { type: cfg.transport === 'sse' ? 'sse' : 'http', url: endpointUrl };
  }
  if (cmdStr) {
    const parts = Array.isArray(cfg.args) ? cfg.args : String(cfg.args || '').trim().split(/\s+/).filter(Boolean);
    patch.customCommand = { command: cmdStr, args: parts };
  }

  let updated = pluginsDir.setConfig(id, patch);
  const effectiveEndpoint = (updated && updated.endpoint) || entry.endpoint;
  const effectiveCommand = (updated && updated.command) || entry.command;

  if (effectiveEndpoint && effectiveEndpoint.url) {
    try {
      const headers = {};
      if (apiKey) {
        const hdrName = String(cfg.headerName || entry.header || 'authorization').trim();
        headers[hdrName.toLowerCase()] = hdrName.toLowerCase() === 'authorization' ? `Bearer ${apiKey}` : apiKey;
      }
      const info = await mcp.connect({
        serverId: connectorRuntime.serverIdFor(id),
        url: effectiveEndpoint.url,
        transport: effectiveEndpoint.type === 'sse' ? 'sse' : 'http',
        name: entry.name,
        initTimeoutMs: 12000,
        headers,
        apiKey: apiKey || undefined,
      });
      const srv = mcp.servers.get(info.serverId);
      if (srv) srv.fullTools = info.tools || [];
      updated = pluginsDir.setConfig(id, {
        connected: true,
        connectedAt: Date.now(),
        mode: apiKey ? 'apikey+mcp' : 'mcp',
        toolCount: (info.tools || []).length,
        lastTestAt: Date.now(),
        lastTestOk: true,
      });
      return { ok: true, entry: updated, serverId: info.serverId, tools: info.tools || [] };
    } catch (err) {
      return { ok: false, entry: updated, error: describeConnectError(err) };
    }
  }
  if (effectiveCommand && effectiveCommand.command) {
    try {
      const info = await connectorRuntime.connectEntry(mcp, { ...entry, ...(updated || {}), command: effectiveCommand, available: true }, { secret: apiKey });
      updated = pluginsDir.setConfig(id, {
        connected: true,
        connectedAt: Date.now(),
        mode: 'stdio-mcp',
        toolCount: (info.tools || []).length,
        lastTestAt: Date.now(),
        lastTestOk: true,
      });
      return { ok: true, entry: updated, serverId: info.serverId, tools: info.tools || [] };
    } catch (err) {
      return { ok: false, entry: updated, error: err.needsValue ? `Paste the ${err.needsValue} first.` : describeConnectError(err) };
    }
  }
  if (patch.hasApiKey) {
    updated = pluginsDir.setConfig(id, { connected: true, connectedAt: Date.now(), mode: 'apikey', lastTestAt: Date.now(), lastTestOk: true });
    return { ok: true, entry: updated, detail: 'API key stored securely and marked connected.' };
  }
  return { ok: true, entry: updated };
});
ipcMain.handle('autobot:testPlugin', async (e, id) => {
  const entry = pluginsDir.get(id);
  if (!entry) return { ok: false, error: `Unknown plugin/connector id: ${id}` };
  try {
    if (id === 'rea') {
      const res = await rea.ensureConnected(mcp, { userDataDir: app.getPath('userData') });
      const upd = pluginsDir.setConfig(id, { connected: true, connectedAt: Date.now(), toolCount: res.toolCount || 0, lastTestAt: Date.now(), lastTestOk: true });
      return { ok: true, entry: upd, toolCount: res.toolCount || 0, detail: `REA connected (${res.toolCount || 0} MCP tools)` };
    }
    if (['gdrive', 'gdocs', 'gsheets', 'gslides'].includes(id)) {
      const st = gdrive.status(mcp);
      if (!st.connected) return { ok: false, needsSetup: 'gdrive', error: 'Google Drive is not set up yet.' };
      const res = await gdrive.searchFiles('', { limit: 1 }, mcp);
      const upd = pluginsDir.setConfig(id, { connected: true, connectedAt: Date.now(), lastTestAt: Date.now(), lastTestOk: true });
      return { ok: true, entry: upd, detail: `Drive ${st.mode} OK (${(res.files || []).length} sample result)` };
    }
    if (entry.type === 'plugin') {
      const upd = pluginsDir.setConfig(id, { connected: true, connectedAt: Date.now(), lastTestAt: Date.now(), lastTestOk: true });
      const cap = (entry.provides || []).join(', ') || 'built-in';
      return { ok: true, entry: upd, detail: `Plugin active (${cap})` };
    }
    const storedKey = secretstore.get(`plugin:apikey:${id}`) || null;
    const live = pluginsDir.getEntry ? pluginsDir.getEntry(id) : entry;
    if ((live.endpoint && live.endpoint.url) || (live.command && live.command.command)) {
      try {
        const info = await connectorRuntime.connectEntry(mcp, live, { secret: storedKey });
        const upd = pluginsDir.setConfig(id, { connected: true, connectedAt: Date.now(), toolCount: (info.tools || []).length, lastTestAt: Date.now(), lastTestOk: true });
        return { ok: true, entry: upd, toolCount: (info.tools || []).length, detail: `Connected (${(info.tools || []).length} MCP tools)` };
      } catch (err) {
        const msg = err.needsValue ? `Paste the ${err.needsValue} first (Configure).` : describeConnectError(err);
        pluginsDir.setConfig(id, { lastTestAt: Date.now(), lastTestOk: false });
        return { ok: false, error: msg };
      }
    }
    if (entry.available === false) return { ok: false, error: entry.unavailableReason || 'Not available yet' };
    if (storedKey || entry.auth === 'none') {
      const upd = pluginsDir.setConfig(id, { connected: true, connectedAt: Date.now(), lastTestAt: Date.now(), lastTestOk: true });
      return { ok: true, entry: upd, detail: entry.auth === 'none' ? 'Ready (no credentials needed)' : 'API key verified in local secret store' };
    }
    return { ok: false, error: 'Requires sign-in or API key configuration first.' };
  } catch (err) {
    pluginsDir.setConfig(id, { lastTestAt: Date.now(), lastTestOk: false });
    return { ok: false, error: oneLine(err) };
  }
});
ipcMain.handle('autobot:pluginStats', () => pluginsDir.stats());
ipcMain.handle('autobot:refreshRegistry', (e, opts) => pluginsDir.refreshRegistry(opts));
ipcMain.handle('autobot:registryStatus', () => pluginsDir.registryStatus());

// ---------------------------------------------------------------------------
// Connector OAuth sign-in
// ---------------------------------------------------------------------------
ipcMain.handle('autobot:pluginAuthStatus', (e, id) => {
  const entry = pluginsDir.get(id);
  if (!entry) return { ok: false, error: `Unknown plugin/connector id: ${id}` };
  const url = entry.endpoint && entry.endpoint.url;
  if (!url) return { ok: true, endpoint: false, authorized: false, auth: entry.auth };
  const rec = mcpoauth.readRecord(url, secretstore);
  return {
    ok: true,
    endpoint: url,
    auth: entry.auth,
    // A token the transport would actually send (hunt 53, item 6), not just "a record exists".
    authorized: mcpoauth.isUsableRecord(url, rec),
    connected: !!(pluginsDir.getState().config[id] || {}).connected,
    expiresAt: rec ? rec.expires_at || null : null,
    scope: rec ? rec.scope || null : null,
  };
});

ipcMain.handle('autobot:pluginSignOut', async (e, id) => {
  const entry = pluginsDir.get(id);
  if (!entry) return { ok: false, error: `Unknown plugin/connector id: ${id}` };
  const url = entry.endpoint && entry.endpoint.url;
  if (url) mcpoauth.signOut(url, secretstore);
  for (const [sid, srv] of mcp.servers) {
    if (srv && srv.url === url) { try { mcp.disconnect(sid); } catch (_) {} }
  }
  const upd = pluginsDir.setConfig(id, { connected: false, connectedAt: null });
  return { ok: true, entry: upd };
});

ipcMain.handle('autobot:pluginAuthStart', async (e, id, opts) => {
  const entry = pluginsDir.get(id);
  if (!entry) return { ok: false, error: `Unknown plugin/connector id: ${id}` };
  const url = entry.endpoint && entry.endpoint.url;
  if (!url) return { ok: false, error: 'this connector has no hosted MCP endpoint to sign in to' };

  // One window can be mid-flow per connector; a second click joins the first.
  if (authFlights.has(id)) return authFlights.get(id);

  const flight = (async () => {
    const parent = e && e.sender ? BrowserWindow.fromWebContents(e.sender) : null;
    try {
      const res = await mcpoauth.authorize({
        endpointUrl: url,
        store: secretstore,
        openExternal: async (authUrl) => {
          // Prefer an in-app window so the flow is visible and the callback
          // returns to the same session; fall back to the system browser.
          if (parent && !parent.isDestroyed()) {
            const w = new BrowserWindow({
              parent, modal: false, width: 520, height: 720,
              title: 'Sign in to ' + entry.name,
              backgroundColor: '#F5FAF8',
              webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
            });
            w.setMenuBarVisibility(false);
            // 46v: Google's page may open links; they go to the browser (web pages only), never a new bare window.
            w.webContents.setWindowOpenHandler(({ url }) => { if (require('../window-security').isSafeExternalUrl(url)) Promise.resolve(shell.openExternal(url)).catch(() => {}); return { action: 'deny' }; });
            w.loadURL(authUrl);
            const closeOnReturn = (ev, target) => {
              try {
                const u = new URL(target);
                if (u.hostname === mcpoauth.REDIRECT_HOST || u.pathname === mcpoauth.CALLBACK_PATH) {
                  setTimeout(() => { try { w.close(); } catch (_) {} }, 900);
                }
              } catch (_) {}
            };
            w.webContents.on('will-navigate', closeOnReturn);
            w.webContents.on('did-navigate', closeOnReturn);
            w.webContents.setWindowOpenHandler(({ url: pop }) => {
              try {
                const p = new URL(pop);
                // Only https: sign-in pop-ups are followed inside this window; plain http: could be read
                // or rewritten on the network mid-sign-in.
                if (p.protocol === 'https:') {
                  w.loadURL(pop);
                  return { action: 'deny' };
                }
              } catch (_) {}
              return { action: 'deny' };
            });
            return;
          }
          if (!require('../window-security').isSafeExternalUrl(authUrl)) throw new Error('This sign-in link cannot be opened.');
          await shell.openExternal(authUrl);
        },
        fetchImpl: globalThis.fetch,
        scope: opts && opts.scope,
        resourceMetadataUrl: opts && opts.resourceMetadataUrl,
        clientId: opts && opts.clientId,
        clientSecret: opts && opts.clientSecret,
        tokenEndpointAuthMethod: opts && opts.tokenEndpointAuthMethod,
      });

      // Reconnect now that we hold a bearer token.
      let tools = [];
      let serverId = null;
      try {
        const info = await mcp.connect({ url, transport: entry.endpoint.type === 'sse' ? 'sse' : 'http', name: entry.name });
        const srv = mcp.servers.get(info.serverId);
        if (srv) srv.fullTools = info.tools || [];
        tools = info.tools || [];
        serverId = info.serverId;
      } catch (err) {
        const upd = pluginsDir.markConnected(id);
        return { ok: true, entry: upd, connected: false, tools: [], connectError: describeConnectError(err) };
      }
      const upd = pluginsDir.markConnected(id);
      return { ok: true, entry: upd, connected: true, tools, serverId };
    } catch (err) {
      return { ok: false, error: mcpoauth.describeAuthError(err), code: err && err.oauthError || null };
    } finally {
      authFlights.delete(id);
    }
  })();

  authFlights.set(id, flight);
  return flight;
});

// Scheduled tasks.
ipcMain.handle('autobot:listScheduledTasks', () => scheduler.list());
// Re-hunt 29: unattended tasks run with their permissionMode (default auto): trusted sender + native confirm when looser than ask.
const schedModeLine = async (e, name, mode, prevMode) => {
  const ic = require('../ipc-confirm');
  const eff = (mode === undefined || mode === null || mode === '') ? 'auto' : mode;
  if (ic.modeRank(eff, 3) <= 1) return true;
  if (prevMode !== undefined && ic.modeRank(eff, 3) <= ic.modeRank(prevMode, 3)) return true;
  return ic.confirm(e, { lines: [`scheduled task "${ic.flat(name || 'untitled', 120)}" would run unattended in "${ic.flat(eff, 40)}" permission mode`] });
};
ipcMain.handle('autobot:createScheduledTask', async (e, input) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  if (!(await schedModeLine(e, input && input.name, input && input.permissionMode))) return { ok: false, declined: true, error: 'Declined' };
  return scheduler.create(input);
});
ipcMain.handle('autobot:updateScheduledTask', async (e, id, patch) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  if (patch && typeof patch === 'object' && 'permissionMode' in patch) {
    let prev = {};
    try { prev = (scheduler.list() || []).find((t) => t && t.id === id) || {}; } catch (_) {}
    if (!(await schedModeLine(e, patch.name || prev.name, patch.permissionMode, prev.permissionMode === undefined ? 'auto' : prev.permissionMode))) return { ok: false, declined: true, error: 'Declined' };
  }
  return scheduler.update(id, patch);
});
ipcMain.handle('autobot:deleteScheduledTask', (e, id) => scheduler.remove(id));
ipcMain.handle('autobot:runScheduledTask', (e, id) => scheduler.runNow(id));
ipcMain.handle('autobot:listScheduledTaskRuns', (e, id, opts) => scheduler.listRuns(id, opts || {}));
// Item 46d: the local webhook server's port and the GitHub poll state, for the Automations page.
ipcMain.handle('autobot:eventHookInfo', () => require('../event-triggers').defaultInfo());
// Slack thread replies (electron/slack-reply.js): the bot token and signing secret stay in the secret
// store; the window gets masked values only, and a masked value sent back keeps the stored one.
ipcMain.handle('autobot:slackConfigGet', () => require('../slack-reply').defaultSlack().getConfig());
ipcMain.handle('autobot:slackConfigSet', (e, patch) => require('../slack-reply').defaultSlack().setConfig(patch && typeof patch === 'object' ? { botToken: patch.botToken, signingSecret: patch.signingSecret } : {}));
ipcMain.handle('autobot:slackTest', (e, token) => require('../slack-reply').defaultSlack().test(typeof token === 'string' ? token : ''));

ipcMain.handle('autobot:getSettings', () => store.getSettings());
// ── Sandbox / network policy ──
ipcMain.handle('autobot:getSandbox', () => sandbox.describe());
ipcMain.handle('autobot:setSandbox', async (e, patch) => {
  const cur = store.getSettings() || {};
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const next = { sandbox: { ...obj(cur.sandbox), ...obj(patch && patch.sandbox) }, network: { ...obj(cur.network), ...obj(patch && patch.network) } };
  // Re-hunt 8: loosening the sandbox or network policy needs a yes in a native box page script cannot click.
  // Compared as the saved result (top-level replace of sandbox and network), by effective values.
  const loose = require('../ipc-confirm').loosenings(cur, require('../ipc-confirm').mergeSettings(cur, next));
  if (loose.length && !(await require('../ipc-confirm').confirm(e, { lines: loose }))) return { ...sandbox.describe(), declined: true };
  store.setSettings(next);
  return sandbox.describe();
});
ipcMain.handle('autobot:sandboxCheck', (e, { kind, value } = {}) => {
  if (kind === 'read') return sandbox.isReadAllowed(value);
  if (kind === 'write') return sandbox.isWriteAllowed(value);
  if (kind === 'host') return sandbox.isHostAllowed(value);
  return { allowed: true };
});
// ── Secret store (OS keychain) ──
ipcMain.handle('autobot:secretSet', (e, { name, value } = {}) => {
  const c = secretstore.checkUserSecretName(name); // internal names (licence token, file-secrets:, mcp-oauth: ...) are not the window's to write
  if (!c.ok) throw new Error(c.error);
  return secretstore.set(String(name), String(value));
});
// Round 16: reads are guarded like writes. The window never reads internal secrets (browser vault passwords and
// 2FA seeds, licence, OAuth records, provider slots); a script injected into the window could otherwise read all.
ipcMain.handle('autobot:secretGet', (e, name) => {
  const c = secretstore.checkUserSecretName(name);
  if (!c.ok) throw new Error(c.error);
  return secretstore.get(String(name));
});
ipcMain.handle('autobot:secretDelete', (e, name) => {
  const c = secretstore.checkUserSecretName(name);
  if (!c.ok) throw new Error(c.error);
  return secretstore.del(String(name));
});
ipcMain.handle('autobot:secretList', () => { const l = secretstore.list(); return Array.isArray(l) ? l.filter((r) => secretstore.checkUserSecretName(r && r.name).ok) : l; });
ipcMain.handle('autobot:secretStatus', () => secretstore.status());
// ── Transcript / workspace search & SQLite session store ──
ipcMain.handle('autobot:searchAll', (e, payload) => search.searchAll(payload || {}));
ipcMain.handle('autobot:searchFiles', (e, payload) => search.searchFiles(payload || {}));

ipcMain.handle('autobot:dbMigrate', (e, convs) => sessionDb.migrateFromLocalStorage(convs || []));
// Import Claude Code conversations (claude-import.js). `known` maps conversation
// id → the file time of its last import, so unchanged sessions are skipped.
ipcMain.handle('autobot:claudeImportPending', (e, known) => {
  try { return { ok: true, count: require('../claude-import').pendingCount({ known: known || {} }) }; } catch (err) { return { ok: false, count: 0, error: String(err && err.message || err) }; }
});
ipcMain.handle('autobot:claudeImportScan', async (e, known) => {
  try { return { ok: true, sessions: await require('../claude-import').scanAsync({ known: known || {} }) }; } catch (err) { return { ok: false, sessions: [], error: String(err && err.message || err) }; }
});
ipcMain.handle('autobot:claudeImportRun', async (e, payload) => {
  try {
    const p = payload || {};
    const seen = {};
    const ci = require('../claude-import');
    const found = await ci.importSessionsAsync({ known: p.known || {}, ids: Array.isArray(p.ids) ? p.ids : null, seen });
    // A chat the user continued in Akron is never replaced by a newer Claude Code copy of the session
    // (the caller's `known` may be empty or stale): the saved chat with more, newer or Akron-made
    // messages stays, and the session counts as skipped.
    const convs = [];
    const skipped = [];
    for (const c of found) {
      let stored = null;
      try { stored = await sessionDb.getConversation(c.id); } catch (_) { stored = null; }
      if (stored && ci.continuedLocally(stored, c)) { skipped.push(c.id); continue; }
      try { await sessionDb.upsertConversation(c); convs.push(c); } catch (_) {}
    }
    if (convs.length && typeof broadcast === 'function') broadcast({ type: 'conversations-imported', conversations: convs, source: 'claude-code' });
    return { ok: true, count: convs.length, ids: convs.map((c) => c.id), skipped, seen };
  } catch (err) { return { ok: false, count: 0, error: String(err && err.message || err) }; }
});
// Akron account & license (electron/license.js): sign-in gate for the app.
{
  const lic = require('../license');
  lic.configure({ secretstore, version: app.getVersion(), isPackaged: app.isPackaged });
  ipcMain.handle('autobot:licenseStatus', () => lic.status());
  // After a refresh or sign-in the plan cache is dropped (every feature is free, so nothing is stopped).
  // Phase 10: organisation policies, shared items and CyberHunt follow the signed licence.
  const orgSync = (force = true) => require('../org-sync').sync(undefined, { force }).catch(() => null);
  const afterPlanChange = (res) => {
    try { require('../entitlements').invalidate(); } catch (_) {}
    // Hunt 60: the IPC guard drops its 15 s licence cache when a licence call starts, but a call made while the
    // sign-in, sign-out or refresh was still on the network cached the old answer again: after a sign-out the main
    // process kept accepting every channel (and agent runs) for up to 15 s, after a sign-in it refused them.
    try { require('../license-guard').invalidate(); } catch (_) {}
    try {
      // A changed organisation policy also ends running Claude Code sessions: they were started with the old
      // --disallowedTools / MCP set (cli-runner claudeDisallowedArg), and the next turn starts with the new one.
      const op = require('../org-policy');
      const before = JSON.stringify(op.current() || null);
      op.invalidate();
      if (JSON.stringify(op.current() || null) !== before) { const cr = require('../cli-runner'); cr.disposeAllCliSessions('org-policy'); cr.clearWarmCliPool(); }
      op.enforceConnectedServers(mcp);
    } catch (_) {}
    orgSync(true);
    return res;
  };
  ipcMain.handle('autobot:licenseRefresh', () => Promise.resolve(lic.refresh()).then(afterPlanChange));
  ipcMain.handle('autobot:licenseStart', (e, email) => lic.startEmail(email));
  ipcMain.handle('autobot:licenseVerify', (e, email, code, opts) => Promise.resolve(lic.verifyCode(email, code, opts || {})).then(afterPlanChange));
  ipcMain.handle('autobot:licensePassword', (e, email, password, opts) => Promise.resolve(lic.signInPassword(email, password, opts || {})).then(afterPlanChange));
  ipcMain.handle('autobot:licenseLinkStart', () => lic.startLink());
  ipcMain.handle('autobot:licenseLinkPoll', (e, opts) => Promise.resolve(lic.pollLink(opts || {})).then((r) => (r && r.ok ? afterPlanChange(r) : r)));
  ipcMain.handle('autobot:licenseSignOut', () => Promise.resolve(lic.signOut()).then(afterPlanChange));
  require('../task-router').setManagedRouter(async ({ prompt, roster, timeoutMs }) => {
    if (!lic.routerAvailable() || !require('../net-policy').allowed('managedRouter')) return null;
    return lic.route({ prompt, roster }, timeoutMs);
  });
  // Shared org skills, plugins and automations: 40 s after start, then every 6 h (and after a sign-in or refresh).
  { const t = setTimeout(() => { if (lic.signedIn()) orgSync(true); }, 40000); if (t.unref) t.unref(); }
  { const t = setInterval(() => { if (lic.signedIn()) orgSync(true); }, 6 * 3600 * 1000); if (t.unref) t.unref(); }
  ipcMain.handle('autobot:orgStatus', () => ({ policy: require('../org-policy').summary(), shared: require('../org-sync').status(), cyberhunt: require('../cyberhunt').status() }));
  ipcMain.handle('autobot:orgSync', () => orgSync(true));
  ipcMain.handle('autobot:cyberhuntStatus', () => require('../cyberhunt').status());
}
// Network & Privacy (electron/net-policy.js): list and switch Akron's own outbound connections.
ipcMain.handle('autobot:netPolicyList', () => require('../net-policy').list());
ipcMain.handle('autobot:netPolicySet', async (e, patch) => {
  const np = require('../net-policy');
  patch = patch && typeof patch === 'object' ? patch : {};
  const next = {};
  if (typeof patch.localOnly === 'boolean') next.localOnly = patch.localOnly;
  if (patch.id && np.CONNECTIONS.some((c) => c.id === patch.id) && typeof patch.on === 'boolean') next['net_' + patch.id] = patch.on;
  if (Object.keys(next).length) {
    // Re-hunt 8: turning local-only off or switching an optional connection on widens what leaves the machine.
    const ic = require('../ipc-confirm');
    const loose = ic.featureLoosenings(store.getFeatures(), next);
    if (loose.length && !(await ic.confirm(e, { lines: loose }))) return { ...np.list(), declined: true };
    // Every window learns of it, the asking one too: each keeps a copy of all switches and sends it whole with its next change,
    // so an old copy would turn Local-only off again (seen on 27 December 2026).
    const features = store.setFeatures(next); broadcastToOthers(null, { type: 'features', features });
  }
  return np.list();
});
// Crash-proof replies (electron/live-runs.js).
ipcMain.handle('autobot:liveRunsPut', (e, windowId, entries) => require('../live-runs').put(windowId, entries));
ipcMain.handle('autobot:liveRunsList', () => require('../live-runs').list());
ipcMain.handle('autobot:liveRunsDrop', (e, pairs) => require('../live-runs').drop(pairs));
// Hunt 45: a window may only ask for a count; db path and other internals are never taken from the renderer.
const dbLimit = (opts, def, max) => { const n = Math.floor(Number(opts && opts.limit)); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : def; };
ipcMain.handle('autobot:dbListConvs', (e, opts) => sessionDb.listConversations({ limit: dbLimit(opts, 200, 5000) }));
ipcMain.handle('autobot:dbGetConv', (e, id) => sessionDb.getConversation(id));
ipcMain.handle('autobot:dbUpsertConv', (e, conv) => sessionDb.upsertConversation(conv));
// Hunt 41: a deleted (or trashed) chat takes its background jobs with it (a dev server it started,
// a persistent Monitor), so they no longer hold ports until Akron quits.
// Hunt 44: a chat deleted from outside its window (sidebar, phone, bulk delete) also stops its kept CLI
// process (Claude / Antigravity session, Codex app-server thread) and forgets its saved resume ids.
const stopChatJobs = (id) => {
  if (!id) return;
  const cid = String(id);
  try { require('../bg').stopOwnedBy(cid); } catch (_) { /* never block the delete */ }
  try { require('../cli-runner').disposeCliSession(cid, 'deleted'); } catch (_) {}
  try { require('../claude-resume').forgetChat(cid); } catch (_) {}
  try { require('../codex-app-server').forgetThread(cid); } catch (_) {}
  try { require('../opencode-cli').forgetSession(cid); } catch (_) {}
};
ipcMain.handle('autobot:dbDeleteConv', (e, id) => { stopChatJobs(id); return sessionDb.deleteConversation(id); });
// "Recently deleted" (plan item 78b): a deleted chat is kept 30 days and can be restored.
ipcMain.handle('autobot:dbTrashConv', (e, id, conv) => { stopChatJobs(id); return sessionDb.trashConversation(id, conv || null); });
ipcMain.handle('autobot:dbRestoreConv', (e, id) => sessionDb.restoreConversation(id));
ipcMain.handle('autobot:dbListTrash', () => sessionDb.listTrash());
ipcMain.handle('autobot:dbPurgeTrash', (e, opts) => sessionDb.purgeTrash({ all: Boolean(opts && opts.all), ids: opts && Array.isArray(opts.ids) ? opts.ids.map(String) : undefined }));
// Chats deleted over 30 days ago go for good, a minute after start. Guarded: a test that hands in a stub
// session store without purgeTrash ran over a minute on the Linux release runner and failed on this timer (1.7.48).
setTimeout(() => {
  try { if (sessionDb && typeof sessionDb.purgeTrash === 'function') Promise.resolve(sessionDb.purgeTrash()).catch(() => {}); } catch (_) { /* never let the clean-up throw */ }
}, 60000).unref();
// Roadmap Phase 9: provider keys, push tokens and the phone pairing secret move out of their plain JSON
// files into the secret store once, in the background after start-up (never on the start-up path).
setTimeout(() => { try { require('../secret-migration').runOnce(); } catch (_) { /* tried again next start */ } }, 8000).unref();
ipcMain.handle('autobot:dbSearch', (e, query, opts) => sessionDb.searchConversationsDb(typeof query === 'string' ? query.slice(0, 2000) : String(query == null ? '' : query).slice(0, 2000), { limit: dbLimit(opts, 30, 100) }));
ipcMain.handle('autobot:setSettings', async (e, patch) => {
  const cur = store.getSettings() || {};
  const storeMod = typeof store.mergeSettingsPatch === 'function' ? store : require('../store');
  // Hunt 41: a key typed after its mask ("••••abcdX") is refused and reported, never read as "unchanged".
  const forged = storeMod.rejectForgedKeys(patch);
  // Hunt 41: windows send only what they changed; uiSettings, uiState and provider merge per field and
  // providerKeys per endpoint, so one window never drops another window's newer values or keys.
  let normalized = storeMod.mergeSettingsPatch(cur, forged.patch);
  // Re-hunt 8: a patch that loosens safety (sandbox off, wider network, more permissive mode, more allow rules,
  // fewer deny/ask rules) asks first in a native box; the patch is dropped on Cancel, tightening applies at once.
  {
    const ic = require('../ipc-confirm');
    const loose = ic.loosenings(cur, { ...cur, ...normalized });
    if (loose.length) {
      if (!(await ic.confirm(e, { lines: loose }))) return { ...cur, declined: true };
      // Hunt 53 fix: another window may have saved while the box was open; uiSettings/uiState/provider were merged
      // against the copy read before it, so that save was overwritten. Merge the patch onto the current settings.
      const fresh = store.getSettings() || {};
      normalized = storeMod.mergeSettingsPatch(fresh, forged.patch);
    }
  }
  const next = store.setSettings(normalized);
  // The other windows adopt what was saved (masked), or their next save would show and keep old values.
  {
    const saved = {};
    for (const k of Object.keys(forged.patch)) {
      if (k === 'uiSettings' || k === 'uiState' || k === 'provider' || k === 'providerKeys') {
        const sent = forged.patch[k];
        if (!sent || typeof sent !== 'object') continue;
        const part = {};
        for (const f of Object.keys(sent)) part[f] = next[k] && Object.prototype.hasOwnProperty.call(next[k], f) ? next[k][f] : (k === 'providerKeys' ? null : undefined);
        saved[k] = part;
      } else if (k !== '_updatedAt') {
        saved[k] = next[k];
      }
    }
    if (Object.keys(saved).length) {
      try { broadcastToOthers(e && e.sender, { type: 'settings-saved', settings: require('../key-boundary').maskDeep(saved) }); } catch (_) {}
    }
  }
  // Launch-at-login is an OS setting, not just a stored flag: the switch changes
  // the login item itself.
  let loginNote = null;
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'launchAtLogin') && process.env.AKRON_COLD_BOOT_CHECK !== '1') {
    try {
      // Linux: an XDG autostart entry (setLoginItemSettings does nothing there).
      const r = require('../app-system').setLaunchAtLogin(!!patch.launchAtLogin, { app });
      // Microsoft Store copy: cannot start itself at login. The switch goes back off (stored and in every window)
      // instead of showing a setting that never takes effect.
      if (r && r.reason === 'store' && patch.launchAtLogin) {
        const off = { launchAtLogin: false, uiSettings: { launchAtLogin: false } };
        const saved = store.setSettings(storeMod.mergeSettingsPatch(store.getSettings() || {}, off)); if (next && typeof next === 'object') Object.assign(next, saved && typeof saved === 'object' ? saved : off);
        loginNote = { launchAtLoginUnsupported: 'store', error: 'The Microsoft Store version cannot start at login by itself. Turn it on in Windows Settings > Apps > Startup.' };
        try { for (const w of BrowserWindow.getAllWindows()) if (w && !w.isDestroyed()) w.webContents.send('autobot:event', { type: 'settings-saved', settings: off }); } catch (_) {}
      }
    } catch (err) { console.error('login item update failed:', err.message); }
  }
  const hasSleep = patch && (Object.prototype.hasOwnProperty.call(patch, 'preventSleep') || (patch.uiSettings && Object.prototype.hasOwnProperty.call(patch.uiSettings, 'preventSleep')));
  if (hasSleep && process.env.AKRON_COLD_BOOT_CHECK !== '1') {
    try { require('../app-system').setPreventSleep(Boolean((normalized.uiSettings && normalized.uiSettings.preventSleep !== undefined) ? normalized.uiSettings.preventSleep : next.preventSleep)); } catch (_) {}
  }
  const hasTray = patch && (Object.prototype.hasOwnProperty.call(patch, 'keepInTray') || (patch.uiSettings && Object.prototype.hasOwnProperty.call(patch.uiSettings, 'keepInTray')));
  if (hasTray) {
    try { require('../app-system').setKeepInTray(Boolean((normalized.uiSettings && normalized.uiSettings.keepInTray !== undefined) ? normalized.uiSettings.keepInTray : next.keepInTray)); } catch (_) {}
  }
  if (process.platform === 'win32' && patch && Object.prototype.hasOwnProperty.call(patch, 'theme')) {
    const overlay = winTitleBarOverlay(next.theme);
    for (const w of windows) {
      if (w && !w.isDestroyed() && typeof w.setTitleBarOverlay === 'function') {
        try { w.setTitleBarOverlay(overlay); } catch (_) {}
      }
    }
  }
  if (forged.rejected.length) {
    return { ...next, ...(loginNote || {}), keyRejected: forged.rejected, error: 'A key typed after its mask (••••) was not saved. Clear the field and type the whole key.' };
  }
  return loginNote ? { ...next, ...loginNote } : next;
});

// ── Example-parity config surface (commands / agents / memory / permissions / rewind) ──
// The renderer's slash menu and settings panes read the SAME `.claude/` files
// Claude Code reads, so anything defined there shows up here too.

ipcMain.handle('autobot:listCommands', (e, cwd) => {
  try { return require('../commands').listForUi(cwdFor(cwd)); } catch (_) { return []; }
});
ipcMain.handle('autobot:listSlashActions', async (e, cwd) => {
  try {
    const cmds = require('../commands');
    const dir = cwdFor(cwd);
    const seenMcp = new Set();
    const mcpPrompts = [];
    // Include live MCP prompts from all connected servers first
    for (const sid of [...mcp.servers.keys()]) {
      try {
        const items = await mcp.listPrompts(sid);
        for (const p of items) {
          const k = `${p.serverId}:${p.name}`;
          if (!seenMcp.has(k)) { seenMcp.add(k); mcpPrompts.push(p); }
        }
      } catch (_) {}
    }
    // Always surface built-in REA guided workflows immediately when REA is installed
    try {
      const reaSt = rea.status(mcp, { userDataDir: app.getPath('userData') });
      if (reaSt.available) {
        for (const p of (rea.REA_BUILTIN_PROMPTS || [])) {
          const k = `${p.serverId}:${p.name}`;
          if (!seenMcp.has(k)) { seenMcp.add(k); mcpPrompts.push(p); }
        }
      }
    } catch (_) {}
    let skills = [];
    try { skills = store.getSkills() || []; } catch (_) {}
    return cmds.listSlashActions({ cwd: dir, mcpPrompts, skills });
  } catch (_) {
    return [];
  }
});
ipcMain.handle('autobot:expandMcpPrompt', async (e, payload = {}) => {
  try {
    const serverId = String(payload.serverId || '').trim();
    const name = String(payload.name || '').trim();
    const argText = String(payload.argText || '').trim();
    const dir = cwdFor(payload.cwd);
    if (serverId === 'rea') {
      const text = await rea.expandReaPrompt(mcp, name, argText, dir);
      return { ok: true, prompt: text };
    }
    const srv = mcp.servers.get(serverId);
    if (!srv) return { ok: false, error: `MCP server "${serverId}" is not connected.` };
    const prompts = await mcp.listPrompts(serverId);
    const meta = prompts.find((p) => p.name === name);
    const parsedArgs = {};
    if (argText) {
      const kv = [...argText.matchAll(/(\w+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g)];
      if (kv.length) {
        for (const m of kv) parsedArgs[m[1]] = m[2] != null ? m[2] : (m[3] != null ? m[3] : m[4]);
      } else if (meta && meta.arguments && meta.arguments.length) {
        parsedArgs[meta.arguments[0].name] = argText;
      }
    }
    const res = await mcp.getPrompt(serverId, name, parsedArgs);
    return { ok: true, prompt: res.text || argText || `Run ${serverId}:${name}` };
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});
// Hunt 53 fix: the @ file list walked the tree synchronously on the main thread to depth 4 and stopped only at
// 250 hits, so a query matching nothing (or a cwd that fell back to the home folder) walked everything on every
// keystroke. The walk is async, visits at most LIST_WS_MAX_DIRS folders, skips build/cache folders, and the home
// folder or a drive root is never listed (no project: an empty list).
const LIST_WS_MAX_DIRS = 2000;
const LIST_WS_SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.cache', '.turbo', '.parcel-cache', 'coverage', '__pycache__', '.venv', 'venv', '.tox', 'target', '.gradle', 'Pods', 'DerivedData', '.idea', '.vscode-test', 'bower_components', '.pnpm-store', '.yarn']);
const listWsSkipDir = (name) => LIST_WS_SKIP.has(name) || /^release/i.test(name) || /caches?$/i.test(name);
ipcMain.handle('autobot:listWorkspaceFiles', async (e, cwd, query = '', opts = null) => {
  try {
    const dir = path.resolve(cwdFor(cwd));
    if (dir === path.resolve(os.homedir()) || dir === path.parse(dir).root) return [];
    const q = String(query || '').trim().toLowerCase();
    const results = [];
    // The @ list also offers folders (`dirs: true`); a folder's path ends with "/" (an @folder/ mention).
    const withDirs = !!(opts && opts.dirs);
    const dirHits = [];
    const stack = [{ d: dir, depth: 0 }];
    const read = require('../native/files').reader(stack, (x) => x.d);
    for (let i = 0; i < stack.length && results.length < 250 && i < LIST_WS_MAX_DIRS; i++) {
      const { d, depth } = stack[i];
      for (const ent of await read(i)) {
        if (listWsSkipDir(ent.name)) continue;
        const full = path.join(d, ent.name);
        const rel = path.relative(dir, full).replace(/\\/g, '/');
        if (ent.isDirectory()) {
          if (depth < 4) stack.push({ d: full, depth: depth + 1 });
          if (withDirs && dirHits.length < 250 && (!q || rel.toLowerCase().includes(q.replace(/\/+$/, '')))) dirHits.push({ name: ent.name + '/', path: rel + '/', fullPath: full, dir: true });
          continue;
        }
        if (!ent.isFile()) continue;
        if (q && !rel.toLowerCase().includes(q) && !ent.name.toLowerCase().includes(q)) continue;
        results.push({ name: ent.name, path: rel, fullPath: full });
        if (results.length >= 250) break;
      }
    }
    const rank = (a, b) => {
      if (!q) return a.path.localeCompare(b.path);
      const ap = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bp = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      return ap - bp || a.path.localeCompare(b.path);
    };
    results.sort(rank);
    if (!withDirs) return results.slice(0, 40);
    // Folders first, few and shallow ones before deep ones, then files.
    const dq = q.replace(/\/+$/, '');
    const pre = (x) => (dq && x.name.toLowerCase().startsWith(dq) ? 0 : 1);
    dirHits.sort((a, b) => (pre(a) - pre(b)) || (a.path.split('/').length - b.path.split('/').length) || a.path.localeCompare(b.path));
    return [...dirHits.slice(0, q ? 12 : 8), ...results.slice(0, 40)];
  } catch (_) {
    return [];
  }
});
ipcMain.handle('autobot:gdriveStatus', () => {
  try { return gdrive.status(mcp); } catch (err) { return { ok: false, connected: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:gdrivePickFolder', async (event) => {
  const cs = path.join(os.homedir(), 'Library', 'CloudStorage');
  const defaultPath = fs.existsSync(cs) ? cs : os.homedir();
  const r = await dialog.showOpenDialog(winFor(event), {
    defaultPath,
    properties: ['openDirectory'],
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('autobot:gdriveConnect', async (e, payload = {}) => {
  try {
    const mode = String(payload.mode || 'local');
    let res;
    if (mode === 'local') {
      res = gdrive.connectLocalFolder(payload.folderPath);
    } else if (mode === 'token') {
      res = await gdrive.connectToken({
        accessToken: payload.accessToken,
        refreshToken: payload.refreshToken,
        clientId: payload.clientId,
        clientSecret: payload.clientSecret,
        apiBaseUrl: payload.apiBaseUrl,
        uploadBaseUrl: payload.uploadBaseUrl,
        verify: payload.verify !== false,
      });
    } else if (mode === 'oauth') {
      const parent = e && e.sender ? BrowserWindow.fromWebContents(e.sender) : null;
      res = await gdrive.connectOAuth({
        clientId: payload.clientId,
        clientSecret: payload.clientSecret,
        apiBaseUrl: payload.apiBaseUrl,
        uploadBaseUrl: payload.uploadBaseUrl,
        openExternal: async (authUrl) => {
          if (parent && !parent.isDestroyed()) {
            const w = new BrowserWindow({
              parent, modal: false, width: 520, height: 720,
              title: 'Sign in with Google Drive',
              backgroundColor: '#F5FAF8',
              webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
            });
            w.setMenuBarVisibility(false);
            w.loadURL(authUrl);
            const closeOnReturn = (ev, target) => {
              try {
                const u = new URL(target);
                if (u.hostname === mcpoauth.REDIRECT_HOST || u.pathname === mcpoauth.CALLBACK_PATH) {
                  setTimeout(() => { try { w.close(); } catch (_) {} }, 900);
                }
              } catch (_) {}
            };
            w.webContents.on('will-navigate', closeOnReturn);
            w.webContents.on('did-navigate', closeOnReturn);
            return;
          }
          await shell.openExternal(authUrl);
        },
      });
    } else if (mode === 'mcp') {
      res = await gdrive.connectMcp(payload, mcp);
    } else {
      return { ok: false, error: `Unknown Google Drive connection mode: ${mode}` };
    }
    pluginsDir.install('gdrive');
    pluginsDir.setConfig('gdrive', { connected: true, connectedAt: Date.now(), mode });
    const st = gdrive.status(mcp);
    broadcast({ type: 'gdrive', status: st });
    return { ...res, status: st };
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});
ipcMain.handle('autobot:gdriveDisconnect', () => {
  try {
    const r = gdrive.disconnect(mcp);
    if (pluginsDir.get('gdrive') && pluginsDir.get('gdrive').installed) {
      pluginsDir.setConfig('gdrive', { connected: false, connectedAt: null, mode: null });
    }
    broadcast({ type: 'gdrive', status: r.status });
    return r;
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});
ipcMain.handle('autobot:gdriveSearch', async (e, query = '', opts = {}) => {
  try { return await gdrive.searchFiles(query, opts, mcp); } catch (err) { return { ok: false, error: oneLine(err), files: [] }; }
});
ipcMain.handle('autobot:gdriveRead', async (e, idOrPath) => {
  try { return await gdrive.readFile(idOrPath, mcp); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:resolveCommand', async (e, name, args, cwd) => {
  try {
    const cmds = require('../commands');
    const dir = cwdFor(cwd);
    const hit = cmds.resolve(name, dir);
    if (!hit) return null;
    return { name: hit.name, source: hit.source, prompt: await cmds.expand(hit, args || '', { cwd: dir }) };
  } catch (_) { return null; }
});
ipcMain.handle('autobot:listAgents', (e, cwd) => {
  try {
    return require('../agentdefs').discover(cwdFor(cwd), { fresh: true }).map((d) => ({
      name: d.name,
      role: d.role || '',
      description: d.description,
      model: d.model || null,
      tools: d.tools || null,
      body: d.body || '',
      file: d.file || null,
      source: d.source,
      scope: d.scope || (d.source === 'project' ? 'workspace' : (d.source === 'builtin' ? 'builtin' : 'global')),
      custom: !!d.custom,
    }));
  } catch (_) { return []; }
});
ipcMain.handle('autobot:listAgentDefs', (e, cwd) => {
  try {
    return require('../agentdefs').discover(cwdFor(cwd), { fresh: true });
  } catch (_) { return []; }
});
ipcMain.handle('autobot:saveAgentDef', (e, payload = {}) => {
  try { return require('../agentdefs').saveAgentDef(payload || {}, cwdFor(payload && payload.cwd)); }
  catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:deleteAgentDef', (e, payload = {}) => {
  try { return require('../agentdefs').deleteAgentDef(payload || {}, cwdFor(payload && payload.cwd)); }
  catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:listOutputStyles', (e, cwd) => {
  try { return require('../output-styles').listOutputStyles(cwdFor(cwd)); }
  catch (err) { return { ok: false, error: oneLine(err), defaultStyleId: 'default', styles: [] }; }
});
ipcMain.handle('autobot:saveOutputStyle', (e, payload = {}) => {
  try { return require('../output-styles').saveOutputStyle(payload || {}, cwdFor(payload && payload.cwd)); }
  catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:deleteOutputStyle', (e, payload = {}) => {
  try { return require('../output-styles').deleteOutputStyle(payload || {}, cwdFor(payload && payload.cwd)); }
  catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:getProjectMemory', (e, cwd) => {
  try {
    const mem = require('../memory');
    return { files: mem.listMemory(cwdFor(cwd)), text: mem.loadMemoryText(cwdFor(cwd)) };
  } catch (_) { return { files: [], text: '' }; }
});
ipcMain.handle('autobot:getPermissions', (e, cwd) => {
  try { return require('../permissions').loadPermissions(cwdFor(cwd)); } catch (_) { return { allow: [], deny: [], ask: [], defaultMode: 'auto' }; }
});
ipcMain.handle('autobot:addPermissionRule', async (e, payload) => {
  // Re-hunt 8: an allow rule (the default list) loosens; deny and ask rules tighten.
  try {
    const p = payload || {};
    const lst = p.list === 'deny' || p.list === 'ask' ? p.list : 'allow';
    if (lst === 'allow' && String(p.rule || '').trim() && !(await require('../ipc-confirm').confirm(e, { lines: [`permissions.allow: allows ${String(p.rule).trim().replace(/\s+/g, ' ').slice(0, 300)}`] }))) return { ok: false, declined: true, error: 'Declined' };
  } catch (_) { return { ok: false, error: 'Declined' }; }
  try { return require('../permissions').savePermissionRule({ ...(payload || {}), settingsPath: null }); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:removePermissionRule', async (e, payload) => {
  // Re-hunt 8: removing a deny or ask rule loosens; removing an allow rule tightens.
  try {
    const p = payload || {};
    if ((p.list === 'deny' || p.list === 'ask') && String(p.rule || '').trim() && !(await require('../ipc-confirm').confirm(e, { lines: [`permissions.${p.list}: no longer blocks ${String(p.rule).trim().replace(/\s+/g, ' ').slice(0, 300)}`] }))) return { ok: false, declined: true, error: 'Declined' };
  } catch (_) { return { ok: false, error: 'Declined' }; }
  try { return require('../permissions').removePermissionRule({ ...(payload || {}), settingsPath: null, cwd: cwdFor(payload && payload.cwd) }); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:installStarterRules', async (e) => {
  // Re-hunt 8: the starter pack only asks or hands off today; if an entry ever runs without asking, that loosens.
  try {
    const perms = require('../permissions');
    const loose = (perms.SAFE_STARTER_PACK || []).filter((r) => r && r.mode === 'auto').map((r) => `custom rule ${r.id}: ${r.pattern} runs without asking`);
    if (loose.length && !(await require('../ipc-confirm').confirm(e, { lines: loose }))) return { ok: false, declined: true, error: 'Declined' };
  } catch (_) { return { ok: false, error: 'Declined' }; }
  try { return require('../permissions').installSafeStarterPack(); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:saveCustomRule', async (e, payload) => {
  // Round 9: the window never picks the settings file, and a rule that runs commands without asking needs a yes.
  const p = { ...(payload || {}), settingsPath: null };
  try {
    // Re-hunt 28: overwriting a rule (same id or pattern, as saveCustomRule matches) with a looser mode also needs a yes.
    const perms = require('../permissions');
    const rank = { handoff: 3, ask: 2, explicit: 1, auto: 0 };
    const pat = String(p.pattern || '').trim();
    const newMode = Object.prototype.hasOwnProperty.call(rank, p.mode) ? p.mode : 'ask';
    const cur = perms.loadCustomRules();
    const old = (Array.isArray(cur) ? cur : []).find((r) => r && ((p.id && r.id === p.id) || perms.renamedRule(r.pattern) === perms.renamedRule(pat)));
    const oldMode = old ? (Object.prototype.hasOwnProperty.call(rank, old.mode) ? old.mode : 'ask') : null;
    if ((p.mode === 'auto' || newMode === 'auto' || (oldMode && rank[newMode] < rank[oldMode])) && !(await require('../ipc-confirm').confirm(e, { lines: [`custom rule: ${pat.replace(/\s+/g, ' ').slice(0, 300)} ${newMode === 'auto' ? 'runs without asking' : `is loosened from "${oldMode}" to "${newMode}"`}`] }))) return { ok: false, declined: true, error: 'Declined' };
  } catch (_) { return { ok: false, error: 'Declined' }; }
  try { return require('../permissions').saveCustomRule(p); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:deleteCustomRule', async (e, payload) => {
  // Round 9: deleting a rule that blocks or asks loosens, so it needs a yes; the settings file is never the window's choice.
  const p = { ...(payload || {}), settingsPath: null };
  try {
    const perms = require('../permissions');
    const cur = perms.loadCustomRules();
    const list = Array.isArray(cur) ? cur : ((cur && (cur.customRules || cur.rules)) || []);
    const gone = list.filter((r) => r && (r.id === p.id || (p.pattern && perms.renamedRule(r.pattern) === perms.renamedRule(p.pattern))) && r.mode !== 'auto');
    if (gone.length && !(await require('../ipc-confirm').confirm(e, { lines: gone.map((r) => `custom rule ${String(r.pattern || r.id).replace(/\s+/g, ' ').slice(0, 300)}: no longer ${r.mode === 'deny' ? 'blocked' : 'asks'}`) }))) return { ok: false, declined: true, error: 'Declined' };
  } catch (_) { return { ok: false, error: 'Declined' }; }
  try { return require('../permissions').deleteCustomRule(p); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:verifyAuditLedger', () => {
  try { return require('../audit-ledger').verifyAuditLedger(); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:listAuditLedger', (e, limit) => {
  try { return require('../audit-ledger').listAuditEntries({ limit: Number(limit) || 30 }); } catch (_) { return []; }
});

ipcMain.handle('autobot:checkPermission', (e, toolName, toolArgs, cwd, mode) => {
  try { return require('../permissions').decide(require('../permissions').loadPermissions(cwdFor(cwd)), toolName, toolArgs || {}, { cwd: cwdFor(cwd), mode: mode || store.getSettings().permissionMode || 'auto' }); } catch (_) { return { decision: 'ask' }; }
});
ipcMain.handle('autobot:listCheckpoints', (e, convId) => {
  try { return require('../checkpoints').listCheckpoints(convId); } catch (_) { return []; }
});
ipcMain.handle('autobot:rewind', (e, convId, checkpointId) => {
  try {
    const before = require('../checkpoints').listCheckpoints(convId);
    const r = require('../checkpoints').restore(convId, checkpointId);
    const ok = (r.errors || []).length === 0;
    if (ok) require('../model-quality').recordRewind(convId, checkpointId, before); // the undone turns count against the models that wrote them
    // Hunt 43: files rewind left alone (changed since, too large, unknown, outside the folder) are passed on, and
    // `partial` says not everything came back, so the UI never reports a clean rewind that was not one.
    const skippedFiles = r.skipped || [];
    return { ok, partial: skippedFiles.length > 0, restored: (r.restored || []).length, removed: (r.removed || []).length, skipped: skippedFiles.length, restoredFiles: r.restored || [], removedFiles: r.removed || [], skippedFiles, skippedReasons: r.skippedReasons || {}, errors: r.errors || [] };
  } catch (err) { return { ok: false, partial: false, restored: 0, removed: 0, skipped: 0, restoredFiles: [], removedFiles: [], skippedFiles: [], skippedReasons: {}, errors: [String(err && err.message || err)] }; }
});
ipcMain.handle('autobot:turnDiffs', (e, convId, checkpointId, cwd) => {
  try { return require('../checkpoints').computeTurnDiffs(convId, checkpointId, cwd); } catch (_) { return []; }
});
ipcMain.handle('autobot:gitDiffFiles', async (e, cwd) => {
  // Item 96 F3: with the paths git sees as changed, so Review drops the tools' guess for files git calls unchanged.
  // Item 70: off the main thread (it ran five git processes synchronously, a freeze on Windows).
  try { return await require('../git').reviewDiffs(cwd || workspace.ROOT); } catch (_) { return []; }
});
ipcMain.handle('autobot:duetReview', async (e, payload = {}) => {
  try {
    const duet = require('../duet-review');
    const rawPrimary = payload.provider || store.getSettings().provider || {};
    let primaryProvider;
    try {
      primaryProvider = await hydrateProvider(rawPrimary);
    } catch (err) {
      return { ok: false, error: err.message, needsSignIn: err.code === 'provider_needs_signin' };
    }
    const orch = payload.orchestrator || store.getOrchestrator();
    const pick = duet.pickSecondOpinionProvider({
      primary: primaryProvider,
      orchestrator: orch,
      withSpec: payload.withSpec || '',
    });
    let secondProvider = pick.provider || primaryProvider;
    if (secondProvider !== primaryProvider) {
      try {
        secondProvider = await hydrateProvider(secondProvider);
      } catch (_) {
        secondProvider = primaryProvider;
      }
    }
    return await duet.runDuetReview({
      cwd: payload.cwd || workspace.ROOT,
      convId: payload.convId || null,
      target: payload.target || null,
      primaryProvider,
      secondProvider,
      adversarial: Boolean(payload.adversarial),
      diffFiles: Array.isArray(payload.diffFiles) ? payload.diffFiles : null,
      // Blind test: the goal is what the user asked for in this conversation.
      blind: Boolean(payload.blind),
      goal: payload.blind ? await (async () => {
        if (payload.goal) return String(payload.goal);
        try {
          const conv = payload.convId && sessionDb ? await sessionDb.getConversation(payload.convId) : null;
          const asks = ((conv && conv.messages) || []).filter((m) => m && m.role === 'user' && typeof m.content === 'string').map((m) => m.content);
          return asks.slice(-3).join('\n\nThen:\n');
        } catch (_) { return ''; }
      })() : '',
      runAgentFn: runAgent,
    });
  } catch (err) {
    return { ok: false, error: humanizeLLMError(err) };
  }
});
ipcMain.handle('autobot:sessionHealth', (e, payload = {}) => {
  try {
    return require('../session-health').scoreSessionHealth(payload.convId, { messages: payload.messages || null });
  } catch (_) {
    return { status: 'ok', score: 100, flags: [], failingSteps: [], quickReplies: [] };
  }
});
ipcMain.handle('autobot:allSessionsHealth', (e, convsSummary = []) => {
  try {
    return require('../session-health').inspectAllSessionsHealth(convsSummary);
  } catch (_) {
    return {};
  }
});
ipcMain.handle('autobot:searchSessionIndex', async (e, payload = {}) => {
  try {
    return await require('../session-index').searchHistory({ query: payload.query || '', limit: payload.limit || 20 });
  } catch (err) {
    return { ok: false, hits: [], error: oneLine(err) };
  }
});
ipcMain.handle('autobot:askHistory', async (e, payload = {}) => {
  try {
    let p = (payload && payload.provider) || store.getSettings().provider || null;
    if (p) {
      try { p = await hydrateProvider(p); } catch (_) { p = null; }
    }
    return await require('../session-index').askAcrossHistory({
      question: payload.question || '',
      provider: p,
      chatFn: p ? require('../helper-lane').chatFnFor('history-answer') : null,
      limit: payload.limit || 12,
    });
  } catch (err) {
    return { ok: false, error: humanizeLLMError(err) };
  }
});
ipcMain.handle('autobot:rebuildSessionIndex', async () => {
  try {
    return await require('../session-index').syncSessionIndex({ forceRebuild: true });
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});
ipcMain.handle('autobot:proactiveState', () => {
  try { return require('../proactivity').loadState(); } catch (_) { return { matters: [], quietHours: { enabled: false, start: '22:00', end: '08:00' } }; }
});
ipcMain.handle('autobot:proactiveAction', (e, payload = {}) => {
  try { return require('../proactivity').actOnMatter(payload.matterKey, payload.action, { snoozeMs: payload.snoozeMs }); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:proactiveBrief', async (e, payload = {}) => {
  try {
    const pro = require('../proactivity');
    const tasks = scheduler.list();
    if (payload.kind === 'retro') return await pro.generateWeeklyRetro({ cwd: payload.cwd || workspace.ROOT, tasks });
    return await pro.generateMorningBrief({ cwd: payload.cwd || workspace.ROOT, tasks });
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});
ipcMain.handle('autobot:proactiveSuggest', (e, payload = {}) => {
  try { return require('../proactivity').suggestAutomationsFromHistory({ convs: payload.convs || [], existingTasks: scheduler.list(), maxSuggestions: 3 }); } catch (_) { return []; }
});
ipcMain.handle('autobot:setQuietHours', (e, patch = {}) => {
  try { return { ok: true, state: require('../proactivity').setQuietHours(patch) }; } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:getCuratedMemory', () => {
  try { return require('../memory-curator').loadState(); } catch (_) { return { enabled: false, autoCurate: false, entries: [] }; }
});
ipcMain.handle('autobot:setMemoryAutoCurate', (e, enabled) => {
  try { return { ok: true, state: require('../memory-curator').setAutoCurate(Boolean(enabled)) }; } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:curateMemory', async (e, payload = {}) => {
  try {
    let p = payload.provider || store.getSettings().provider || null;
    if (p) { try { p = await hydrateProvider(p); } catch (_) { p = null; } }
    return await require('../memory-curator').curateFromConversations({
      convs: payload.convs || [],
      provider: p,
      chatFn: p ? require('../helper-lane').chatFnFor('memory-curate') : null,
    });
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});
// Item 46e: Auto-Curate runs in the background (every 6 hours at most, first check 3 minutes after
// start), not only when the Memory page is open.
async function autoCurateTick(force = false) {
  const mc = require('../memory-curator');
  let p = store.getSettings().provider || null;
  if (p) { try { p = await hydrateProvider(p); } catch (_) { p = null; } }
  const res = await mc.runAutoCurate({
    listConvs: (o) => sessionDb.listConversations(o),
    getConv: (id) => sessionDb.getConversation(id),
    provider: p,
    chatFn: p ? require('../helper-lane').chatFnFor('memory-curate') : null,
    force,
  });
  if (res && !res.skipped) { try { broadcast({ type: 'memory-curated', added: res.added || 0 }); } catch (_) {} }
  return res;
}
const autoCurateFirst = setTimeout(() => { autoCurateTick().catch(() => {}); }, 3 * 60 * 1000);
const autoCurateTimer = setInterval(() => { autoCurateTick().catch(() => {}); }, 30 * 60 * 1000);
if (autoCurateFirst.unref) autoCurateFirst.unref();
if (autoCurateTimer.unref) autoCurateTimer.unref();
ipcMain.handle('autobot:autoCurateStatus', () => { try { return require('../memory-curator').autoCurateStatus(); } catch (_) { return { on: false }; } });
ipcMain.handle('autobot:autoCurateNow', async () => { try { return await autoCurateTick(true); } catch (err) { return { ok: false, error: oneLine(err) }; } });
ipcMain.handle('autobot:updateCuratedMemory', (e, payload = {}) => {
  try { return require('../memory-curator').updateCuratedEntry(payload.id, payload.patch || {}); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:deleteCuratedMemory', (e, id) => {
  try { return require('../memory-curator').deleteCuratedEntry(id); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:learnSkill', async (e, payload = {}) => {
  try {
    let p = payload.provider || store.getSettings().provider || null;
    if (p) { try { p = await hydrateProvider(p); } catch (_) { p = null; } }
    return await require('../skill-extractor').extractLearnedSkill({
      name: payload.name || '',
      messages: payload.messages || [],
      cwd: payload.cwd || workspace.ROOT,
      extraNames: payload.extraNames || [],
      provider: p,
      chatFn: p ? require('../helper-lane').chatFnFor('skill-extract') : null,
    });
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});

let activeOutboundRelay = null;
// The page gets the tokens masked ("••••abcd"); a masked value sent back means "unchanged".
ipcMain.handle('autobot:pushGetConfig', () => {
  try { const pc = require('../push-channels'); return pc.publicConfig(pc.loadConfig()); } catch (_) { return { enabled: false }; }
});
ipcMain.handle('autobot:pushSaveConfig', (e, patch = {}) => {
  try { const pc = require('../push-channels'); return { ok: true, config: pc.publicConfig(pc.saveConfig(patch)) }; } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:pushStartPairing', () => {
  try { return require('../push-channels').startPairing(); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:pushVerifyPairing', (e, { code, deviceMeta } = {}) => {
  try { return require('../push-channels').completePairing(code, deviceMeta || {}); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:pushTest', async () => {
  try {
    return await require('../push-channels').sendPushAlert({
      kind: 'info',
      title: 'Akron Code · Test Push Alert',
      body: 'Mobile push alert routing is active.',
      force: true,
    });
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});
ipcMain.handle('autobot:pushCommand', (e, text) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  try { return require('../push-channels').handleInboundPushCommand(text, permGate); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
require('../run-finish-alert').registerIpc(ipcMain); // item 46f: per-chat "Tell me when this finishes"
ipcMain.handle('autobot:remoteRelayStatus', () => {
  try {
    const rs = require('../remote-server');
    const savedRelay = (store.getSettings && store.getSettings().remoteRelay) || {};
    const liveStatus = activeOutboundRelay ? activeOutboundRelay.status() : { connected: false, relayUrl: savedRelay.relayUrl || '' };
    return {
      ...liveStatus,
      relayUrl: liveStatus.relayUrl || savedRelay.relayUrl || '',
      savedEnabled: !!savedRelay.enabled,
      killSwitchActive: rs.isKillSwitchActive(),
      killSwitchPath: rs.killSwitchPath(),
    };
  } catch (err) {
    return { connected: false, killSwitchActive: false, error: oneLine(err) };
  }
});
ipcMain.handle('autobot:remoteRelayConfigure', async (e, { action, relayUrl, token } = {}) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  try {
    const rs = require('../remote-server');
    if (action === 'disconnect') {
      if (activeOutboundRelay) activeOutboundRelay.disconnect('user');
      const prevRelay = (store.getSettings && store.getSettings().remoteRelay) || {};
      if (store.setSettings) store.setSettings({ remoteRelay: { ...prevRelay, enabled: false } });
      return { ok: true, ...(activeOutboundRelay ? activeOutboundRelay.status() : { connected: false, relayUrl: prevRelay.relayUrl || '' }) };
    }
    const savedUrl = String((store.getSettings && store.getSettings().remoteRelay && store.getSettings().remoteRelay.relayUrl) || '').trim();
    const resolvedUrl = String(relayUrl || savedUrl).trim();
    // The relay can approve tool permissions, so: wss:// only (ws:// on this computer), and the saved
    // token goes only to the saved relay; a new address needs its own token (hunt, 12 Dec 2026).
    let relayHost = '';
    try { const u = new URL(resolvedUrl); relayHost = u.hostname; if (!(u.protocol === 'wss:' || (u.protocol === 'ws:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)))) relayHost = ''; } catch (_) { relayHost = ''; }
    if (!relayHost) return { ok: false, error: 'Use a wss:// relay address (ws:// only for this computer).' };
    if (!token && resolvedUrl !== savedUrl) return { ok: false, error: 'Enter the relay token for this new relay address.' };
    const resolvedToken = String(token || (secretstore && secretstore.get && secretstore.get('REMOTE_RELAY_TOKEN')) || '');
    // Re-hunt 28: the relay can approve tool prompts, so a new address, a new token or switching it on asks first.
    {
      const savedRelay = (store.getSettings && store.getSettings().remoteRelay) || {};
      const savedToken = String((secretstore && secretstore.get && secretstore.get('REMOTE_RELAY_TOKEN')) || '');
      if (resolvedUrl !== savedUrl || (token && String(token) !== savedToken) || !savedRelay.enabled) {
        const ic = require('../ipc-confirm');
        const ok = await ic.confirm(e, { lines: ['A relay would be connected and could approve or deny tool permission prompts:', `Relay host: ${ic.flat(relayHost, 200)}`, ...ic.urlLines('Relay address: ', resolvedUrl).slice(1)] });
        if (!ok) return { ok: false, declined: true, error: 'Declined' };
      }
    }
    if (store.setSettings) store.setSettings({ remoteRelay: { enabled: true, relayUrl: resolvedUrl } });
    if (token && secretstore && secretstore.set) secretstore.set('REMOTE_RELAY_TOKEN', String(token));
    if (activeOutboundRelay) activeOutboundRelay.disconnect('reconfigure');
    activeOutboundRelay = rs.createOutboundRelay({
      relayUrl: resolvedUrl,
      token: resolvedToken,
      onCommand: async (msg) => {
        if (msg && msg.action === 'ping') return { pong: true, ts: Date.now() };
        if (msg && (msg.action === 'approve' || msg.action === 'deny')) {
          return require('../push-channels').handleInboundPushCommand(`${msg.action} ${msg.shortId || ''} ${msg.feedback || ''}`.trim(), permGate);
        }
        return { ok: true };
      },
    });
    const res = activeOutboundRelay.connect();
    return { ...res, ...activeOutboundRelay.status() };
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});
ipcMain.handle('autobot:remoteKillSwitch', (e, active) => {
  try { return { ok: true, ...require('../remote-server').setKillSwitch(Boolean(active)) }; } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:extBridgeStatus', () => {
  try { return require('../extbridge').status(); } catch (e) { return { running: false, error: e.message, tabs: [] }; }
});
ipcMain.handle('autobot:extBridgeOpenFolder', () => {
  try {
    const installer = require('../browser-ext-installer');
    const synced = installer.syncStandaloneExtension();
    require('../extbridge').forgetBrowserFacts();
    const dir = (synced && synced.extensionDir) || require('../extbridge').extensionDir();
    if (!fs.existsSync(dir)) return { ok: false, error: 'Extension folder not found' };
    shell.openPath(dir);
    return { ok: true, dir, ...(synced || {}) };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('autobot:extBridgeInstallBrowser', (_e, opts) => {
  try {
    const installer = require('../browser-ext-installer');
    const res = installer.installExternalExtension(opts || {});
    require('../extbridge').forgetBrowserFacts(); // the next status looks again
    // Chrome and Edge take the folder by hand only: show it, the page says what to do with it.
    if (res && res.ok && res.manualTargets && res.manualTargets.length && res.extensionDir) { try { shell.openPath(res.extensionDir); } catch (_) {} }
    return res;
  } catch (e) { return { ok: false, error: oneLine(e) }; }
});
ipcMain.handle('autobot:extBridgeLaunchBrowser', (_e, opts) => {
  try {
    const installer = require('../browser-ext-installer');
    const res = installer.launchBrowserWithExtension(opts || {});
    require('../extbridge').forgetBrowserFacts();
    if (res && res.ok && !res.launched && res.extensionDir) {
      try { shell.openPath(res.extensionDir); } catch (_) {}
    }
    return res;
  } catch (e) { return { ok: false, error: oneLine(e) }; }
});
ipcMain.handle('autobot:reaStatus', async () => {
  try { await rea.resolveNodeRuntimeAsync(); } catch (_) {} // the page asks at the start: `node -v` held the window for 218 ms
  try { return rea.status(mcp, { userDataDir: app.getPath('userData') }); } catch (e) { return { ok: false, available: false, connected: false, error: e.message }; }
});
ipcMain.handle('autobot:reaConnect', async () => {
  try {
    const res = await rea.ensureConnected(mcp, { userDataDir: app.getPath('userData'), force: true });
    return { ok: true, ...res, status: rea.status(mcp, { userDataDir: app.getPath('userData') }) };
  } catch (e) {
    return { ok: false, error: oneLine(e), status: rea.status(mcp, { userDataDir: app.getPath('userData') }) };
  }
});
ipcMain.handle('autobot:reaDoctor', async () => {
  try { return await rea.doctor(mcp, { userDataDir: app.getPath('userData') }); } catch (e) { return { ok: false, error: oneLine(e) }; }
});
ipcMain.handle('autobot:reaInstall', async () => {
  try { return await rea.installOrUpdate({ userDataDir: app.getPath('userData'), mcpClient: mcp }); } catch (e) { return { ok: false, error: oneLine(e) }; }
});
// Item 46i: the provider's endpoint is one listening engine; voice-io walks the
// setting's order (gateway → local whisper.cpp → the window's built-in Whisper).
async function gatewayTranscribe(payload = {}) {
  try {
    const wavB64 = String(payload.wavBase64 || '');
    if (!wavB64) return null;
    let base = '';
    let key = '';
    let model = 'whisper-large-v3-turbo';
    try {
      const cfg = freellm.loadConfig ? freellm.loadConfig() : null;
      if (cfg && cfg.token && cfg.providers && ((cfg.providers.groq && cfg.providers.groq.apiKey) || (cfg.providers.openai && cfg.providers.openai.apiKey))) {
        base = require('../local-router-url').routeLocal(`http://${cfg.host || '127.0.0.1'}:${cfg.port || 3001}/v1`);
        key = cfg.token;
      }
    } catch (_) {}
    if (!base || !key) {
      const s = store.getSettings() || {};
      const p = s.provider || {};
      // The key goes only to a host that IS OpenAI / Groq / the local router: parse the URL and compare the hostname
      // exactly or by a dotted suffix ("evil.com/?x=openai.com" and "openai.com.evil.com" do not match).
      let host = ''; let port = ''; let okUrl = false;
      try { const u = new URL(String(p.baseURL || '')); host = u.hostname.toLowerCase(); port = u.port; okUrl = (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password; } catch (_) {}
      const isOpenai = okUrl && (host === 'openai.com' || host.endsWith('.openai.com'));
      const isGroq = okUrl && (host === 'groq.com' || host.endsWith('.groq.com'));
      const isLocalRouter = okUrl && host === '127.0.0.1' && port === '3001';
      if (p.baseURL && p.apiKey && (isOpenai || isGroq || isLocalRouter)) {
        base = String(p.baseURL).replace(/\/+$/, '');
        key = String(p.apiKey);
        if (isOpenai) model = 'whisper-1';
      }
    }
    if (!base || !key) {
      try {
        const paradev = require('../paradev-client');
        if (paradev.resolveCredentials().configured) {
          const pv = await paradev.transcribeAudio({ audioBase64: wavB64, mimeType: 'audio/wav' });
          if (pv && pv.ok && pv.text) return pv;
        }
      } catch (_) {}
      return null;
    }
    const buf = Buffer.from(wavB64, 'base64');
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type: 'audio/wav' }), 'speech.wav');
    fd.append('model', model);
    if (payload.lang) fd.append('language', String(payload.lang).slice(0, 2));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const r = await fetch(`${base}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: fd,
        signal: ctrl.signal,
      });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      const txt = j && typeof j.text === 'string' ? j.text.trim() : '';
      return txt ? { ok: true, text: txt, engine: 'gateway' } : null;
    } finally {
      clearTimeout(timer);
    }
  } catch (_) {
    return null;
  }
}
ipcMain.handle('autobot:transcribeAudio', (e, payload = {}) => require('../voice-io').transcribe(payload || {}, { gateway: gatewayTranscribe }).catch(() => ({ ok: false, fallback: 'local-whisper' })));
  const broadcastToOthers = (sender, evt) => {
    try {
      if (BrowserWindow && typeof BrowserWindow.getAllWindows === 'function') {
        for (const w of BrowserWindow.getAllWindows()) {
          if (w && !w.isDestroyed() && w.webContents && w.webContents !== sender) {
            w.webContents.send('autobot:event', evt);
          }
        }
        return;
      }
    } catch (_) {}
    if (typeof broadcast === 'function') {
      try { broadcast(evt); } catch (_) {}
    }
  };
ipcMain.handle('autobot:getOrchestrator', () => store.getOrchestrator());
ipcMain.handle('autobot:setOrchestrator', async (e, patch) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  try {
    // Re-hunt 29: a patch that points a provider at a different endpoint or changes a key asks first.
    const ic = require('../ipc-confirm');
    const cur = store.getOrchestrator() || {};
    const curRows = Array.isArray(cur.providers) ? cur.providers : [];
    const lines = [];
    const rows = patch && Array.isArray(patch.providers) ? patch.providers : [];
    rows.forEach((r, i) => {
      if (!r || typeof r !== 'object') return;
      const old = curRows.find((o) => o && r.id && o.id === r.id) || curRows[i] || {};
      for (const k of ['baseURL', 'baseUrl', 'endpoint', 'apiKey', 'accessToken', 'refreshToken']) {
        if (r[k] === undefined || r[k] === null || r[k] === '' || r[k] === old[k]) continue;
        if (require('../secret-fields').isMasked(r[k])) continue;
        lines.push(/key|token/i.test(k) ? `provider ${i + 1} (${ic.flat(r.name || r.model || r.id || '', 60)}): ${k} changes` : `provider ${i + 1} (${ic.flat(r.name || r.model || r.id || '', 60)}): ${k} -> ${ic.flat(r[k], 200)}`);
      }
    });
    if (lines.length && !(await ic.confirm(e, { lines }))) return { ...require('../key-boundary').maskDeep(cur), declined: true };
  } catch (_) { return { ok: false, declined: true, error: 'Declined' }; }
  poolNoticeDeduper.reset();
  const next = store.setOrchestrator(patch);
  broadcastToOthers(e && e.sender, { type: 'orchestrator', orchestrator: require('../key-boundary').maskDeep(next) }); // other windows get masked keys too
  return next;
});
// Live model health for the Role pools editor: per-row cooldown / dead / inflight
// from the shared provider gate, plus the configured pools.
ipcMain.handle('autobot:poolStatus', () => {
  try {
    const router = require('../orch-router');
    const gate = require('../provider-gate');
    const orch = store.getOrchestrator() || {};
    const cfg = router.poolsConfig(orch);
    const snap = gate.snapshot();
    const roles = {};
    const rows = [];
    if (cfg) {
      for (const r of router.ROLES) {
        const list = router.resolve(orch, r, {}).filter((x) => x.role === r);
        roles[r] = list.map((x) => ({ model: x.model, max: x.maxConcurrent || 0 }));
        for (const x of list) {
          const key = gate.keyOf(x);
          if (rows.some((y) => y.key === key)) continue;
          const st = snap[key] || {};
          rows.push({ key, model: x.model, coolingMs: st.coolingMs || 0, dead: !!st.dead, deadWhy: st.deadWhy || '', inflight: st.inflight || 0, queued: st.queued || 0, strikes: st.strikes || 0 });
        }
      }
    }
    return { active: !!cfg, summary: cfg ? router.summary(orch, { baseURL: cfg.gateway && cfg.gateway.baseURL }) : '', roles, rows };
  } catch (e) {
    return { active: false, error: e.message, roles: {}, rows: [] };
  }
});
ipcMain.handle('autobot:sessionLog', (e, convId, opts) => sessionlog.read(convId || 'scratch', opts || {}));

// Creator Mode: hot-swappable user/agent custom tools (~/.autobot/custom-tools/*.json)
ipcMain.handle('autobot:customToolList', () => {
  try { return require('../customtools').listTools(); } catch (_) { return []; }
});
ipcMain.handle('autobot:customToolSave', async (e, spec) => {
  // A custom tool runs a shell command: a window script must not create one silently, so the native box asks.
  const one = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').slice(0, n);
  const sp = spec && typeof spec === 'object' ? spec : {};
  if (!(await require('../ipc-confirm').confirm(e, { lines: [`custom tool "${one(sp.name, 80)}" (${one(sp.runtime || 'script', 20)}) will run this script:`, String(sp.script == null ? '' : sp.script).slice(0, 3000)] }))) return { ok: false, declined: true, error: 'Declined' };
  const ct = require('../customtools');
  const toolsMod = require('../tools');
  return ct.saveTool(spec, {
    toolDefinitions: toolsMod.toolDefinitions,
    executorsByTool: toolsMod.executorsByTool,
    executors: toolsMod.executors,
  });
});
ipcMain.handle('autobot:customToolDelete', (e, name) => {
  const ct = require('../customtools');
  const toolsMod = require('../tools');
  return ct.deleteTool(name, {
    toolDefinitions: toolsMod.toolDefinitions,
    executorsByTool: toolsMod.executorsByTool,
    executors: toolsMod.executors,
  });
});

// Role pools: the FreeLLMAPI layout (planner / coder / vision / fast / longctx),
// pointed at the configured local router.
ipcMain.handle('autobot:poolsPreset', () => {
  let base = 'http://127.0.0.1:3001/v1';
  try {
    const c = freellm.loadConfig ? freellm.loadConfig() : null;
    if (c && c.port) base = 'http://' + (c.host || '127.0.0.1') + ':' + c.port + '/v1';
  } catch (_) {}
  return require('../orch-router').freellmPreset(base);
});
ipcMain.handle('autobot:getFeatures', () => store.getFeatures());
ipcMain.handle('autobot:setFeatures', async (e, patch) => {
  const prev = store.getFeatures ? store.getFeatures() : {};
  const nextPatch = { ...(patch && typeof patch === 'object' ? patch : {}) };
  let remoteChanged = false;
  let wantRemote = Boolean(prev.remoteControl || prev.remoteServerEnabled);
  if ('remoteControl' in nextPatch || 'remoteServerEnabled' in nextPatch) {
    if ('remoteServerEnabled' in nextPatch && nextPatch.remoteServerEnabled !== prev.remoteServerEnabled) {
      wantRemote = !!nextPatch.remoteServerEnabled;
    } else if ('remoteControl' in nextPatch) {
      wantRemote = !!nextPatch.remoteControl;
    }
    nextPatch.remoteControl = wantRemote;
    nextPatch.remoteServerEnabled = wantRemote;
    const hostRunning = Boolean(environments && environments.getState && environments.getState().hostServer && environments.getState().hostServer.running);
    remoteChanged = (wantRemote !== Boolean(prev.remoteControl)) || (wantRemote !== hostRunning);
  }
  // Re-hunt 8: auto-approving agent tools, switching Auto-Review off, local-only off or a connection on ask first.
  {
    const ic = require('../ipc-confirm');
    const loose = ic.featureLoosenings(prev, nextPatch);
    if (loose.length && !(await ic.confirm(e, { lines: loose }))) return { ...prev, declined: true };
  }
  const features = store.setFeatures(nextPatch);
  if (typeof applyFeatures === 'function') applyFeatures(features);
  if (remoteChanged && environments && typeof environments.toggleHostServer === 'function') {
    try {
      const wsRoot = (store.getSettings && store.getSettings().cwd) || undefined;
      const res = await environments.toggleHostServer(wantRemote, { workspaceRoot: wsRoot });
      broadcastEnvChanged(res && res.state);
    } catch (_) {}
  }
  broadcastToOthers(e && e.sender, { type: 'features', features });
  return features;
});
ipcMain.handle('autobot:getDefaultCwd', (event, convId, title) => {
  // Every conversation gets its own project folder under ~/Akron Bot/<slug>,
  // created lazily — "every build auto-creates a project folder" (Example parity).
  // Never rejects: a folder that cannot be created (drive unplugged, read-only,
  // full) falls back to a local one, with a notice — a rejected call here left
  // the chat spinning forever.
  let ws;
  try { ws = workspace.ensure(convId, title); } catch (e) { ws = { ...workspace.usable('', 'project'), reason: String((e && e.message) || e) }; }
  if (ws.fallback && ws.reason) {
    try { event.sender.send('autobot:event', { convId, type: 'notice', text: `Project folder: ${ws.reason}. Using ${ws.dir} for now.` }); } catch (_) {}
  }
  return ws.dir;
});
ipcMain.handle('autobot:getWorkspace', (event, convId) => {
  const ws = workspace.get(convId);
  return ws ? ws.dir : null;
});
// Where a conversation's files really are, worked out from the files it wrote.
ipcMain.handle('autobot:inferWorkspace', (event, paths) => {
  let dir = null;
  try { dir = workspace.projectRootOf(paths) || null; } catch (_) { dir = null; }
  try { require('../debug-logger').record('info', 'workspace', 'infer', { paths: Array.isArray(paths) ? paths.length : 0, dir }); } catch (_) {}
  return dir;
});
// `/cwd ~/project`: the window keeps the full path, never a "~" the IDE cannot open.
ipcMain.handle('autobot:expandPath', (event, p) => { try { const x = require('../paths').expandPath(String(p || '')); return x ? require('path').resolve(x) : ''; } catch (_) { return String(p || ''); } });
// Hunt 58 (d2): only the app's own window may point a conversation at a folder. setDir refuses the home folder
// itself, system folders, key stores and Akron's data folder; that refusal used to be swallowed here (the handler
// returned the old folder as if the change worked). A refused change now answers { ok:false, refused, error, dir }
// (dir = the folder the conversation keeps) so the renderer can say why; a change that worked still answers the
// folder string, as before. src/utils/workspaceResult.js reads both shapes.
ipcMain.handle('autobot:setWorkspace', (event, convId, dir) => {
  if (!require('../window-security').isTrustedRendererEvent(event)) return { ok: false, error: 'Untrusted renderer origin' };
  if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: 'No folder was given.' };
  try { require('../debug-logger').record('info', 'workspace', 'set', { convId: String(convId || '').slice(0, 24), dir }); } catch (_) {}
  let ws;
  try { ws = workspace.setDir(convId, dir); } catch (err) { return { ok: false, error: `The folder could not be used: ${String((err && err.message) || err).slice(0, 200)}` }; }
  if (ws && ws.refused) return { ok: false, refused: true, error: ws.error || 'That folder cannot be a conversation folder.', dir: ws.dir || '' };
  return ws.dir;
});
// Further folders of the project (extra-folders.js). The folder comes from the system's own window, never from the page.
ipcMain.handle('autobot:extraFolders', (e, cwd) => ({ ok: true, folders: require('../extra-folders').list(cwd) }));
ipcMain.handle('autobot:extraFolderAdd', async (event, cwd) => {
  const r = await dialog.showOpenDialog(winFor(event), { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return { ok: true, canceled: true };
  try { return require('../extra-folders').add(cwd, r.filePaths[0]); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:extraFolderRemove', (e, cwd, dir) => { try { return require('../extra-folders').remove(cwd, dir); } catch (err) { return { ok: false, error: oneLine(err) }; } });
// What a chat runs in the background (bg.js): the panel shows it as it is now and stops it, one by one or all.
ipcMain.handle('autobot:bgList', (e, convId) => { const bg = require('../bg'); return convId ? bg.listJobs({ convId: String(convId) }) : []; });
ipcMain.handle('autobot:bgStop', (e, convId, id) => ({ ok: Boolean(convId) && require('../bg').stopJob(String(id), { convId: String(convId) }) }));
ipcMain.handle('autobot:bgStopAll', (e, convId) => ({ ok: true, stopped: convId ? require('../bg').stopOwnedBy(String(convId)).length : 0 }));
ipcMain.handle('autobot:pickFolder', async (event) => {
  const r = await dialog.showOpenDialog(winFor(event), { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

// The rest of the handlers live in ipc-features-2.js (same ctx). The first half
// calls broadcastEnvChanged from there when an environment changes.
let part2 = null;
function broadcastEnvChanged(state) { return part2 && part2.broadcastEnvChanged(state); }
part2 = require('./ipc-features-2')(ctx);

};