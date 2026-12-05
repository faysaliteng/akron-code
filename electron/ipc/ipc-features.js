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
ipcMain.handle('autobot:activeRuns', () => {
  const out = [];
  if (runs && typeof runs.entries === 'function') {
    for (const [runId, entry] of runs.entries()) {
      if (entry && !entry.cancelled && entry.convId) out.push({ runId, convId: entry.convId });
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

// ---- Akron Tiny: the small local model (akron-tiny.js) ------------------------
const akronTiny = require('../akron-tiny');
function akronTinyNode() {
  try { const rt = require('../rea').resolveNodeRuntime(); if (rt && rt.nodePath) { akronTiny.configure({ nodePath: rt.nodePath }); return rt.nodePath; } } catch (_) {}
  return '';
}
ipcMain.handle('autobot:akronTiny', async (event, action) => {
  try {
    const nodePath = akronTinyNode();
    const withNode = () => ({ ...akronTiny.status(), nodeFound: Boolean(nodePath) });
    if (action === 'install') {
      if (!nodePath) return { ok: false, error: 'Node.js 20 or newer is needed to run Akron Tiny. Install it from nodejs.org, then try again.', ...withNode() };
      akronTiny.install({ nodePath }).catch(() => {}); // item 46r: the helper starts on first use, not now
      return { ok: true, ...withNode() };
    }
    if (action === 'remove') { akronTiny.remove(); return { ok: true, ...withNode() }; }
    if (action === 'enable' || action === 'disable') { akronTiny.setEnabled(action === 'enable'); return { ok: true, ...withNode() }; }
    // Item 46r: minutes without a request before the helper stops ("idle:10").
    if (typeof action === 'string' && /^idle:\d+$/.test(action)) { akronTiny.setIdleMinutes(Number(action.slice(5))); return { ok: true, ...withNode() }; }
    return { ok: true, ...withNode() };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});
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

// The recap under a reply (summary + three next prompts), from Akron Tiny when it
// is installed. { ok: false } tells the renderer to use its normal model call.
ipcMain.handle('autobot:replyRecap', async (event, payload) => {
  try {
    akronTinyNode();
    if (!akronTiny.isReady()) return { ok: false };
    const r = await akronTiny.recap(String((payload && payload.recent) || ''));
    if (r.prompts.length < 2) return { ok: false }; // an incomplete recap: let the selected model write it
    return { ok: true, summary: (payload && payload.withSummary) ? r.summary : '', prompts: r.prompts, local: true };
  } catch (_) {
    return { ok: false };
  }
});
// Item 46r: no warm start at launch. It held the model (about 2 GB, measured 3 Dec) from six seconds
// after launch until the first request, even when none came. The helper loads in under a second on
// first use and stops again after the idle minutes in Settings (akron-tiny.js idleMinutes).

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
  const buildLocalSummary = () => {
    const asks = [];
    const files = new Set();
    const outcomes = [];
    for (const m of msgs) {
      if (!m || !m.role || m.role === 'system') continue;
      const body = text(m.content).replace(/\s+/g, ' ').trim();
      if (m.role === 'user' && body) asks.push(body.slice(0, 160));
      else if (m.role === 'assistant' && body) outcomes.push(body.slice(0, 160));
      if (Array.isArray(m.tools)) {
        for (const t of m.tools) {
          const a = (t && t.args) || {};
          const fp = a.path || a.file_path || a.filePath;
          if (fp && files.size < 25) files.add(String(fp));
        }
      }
    }
    return [
      `Compacted ${msgs.length} earlier messages into working digest.`,
      asks.length ? `- User requests: ${[...new Set(asks)].slice(-6).map((x) => `"${x}"`).join(' · ')}` : '',
      files.size ? `- Files touched: ${[...files].join(', ')}` : '',
      outcomes.length ? `- Recent progress: ${outcomes.slice(-4).join(' · ')}` : '',
    ].filter(Boolean).join('\n');
  };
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
// Connector OAuth sign-in (Desktop `oauth:*` / `custom-3p` parity)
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
    authorized: !!rec,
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
                if (p.protocol === 'https:' || p.protocol === 'http:') {
                  w.loadURL(pop);
                  return { action: 'deny' };
                }
              } catch (_) {}
              return { action: 'deny' };
            });
            return;
          }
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
ipcMain.handle('autobot:createScheduledTask', (e, input) => scheduler.create(input));
ipcMain.handle('autobot:updateScheduledTask', (e, id, patch) => scheduler.update(id, patch));
ipcMain.handle('autobot:deleteScheduledTask', (e, id) => scheduler.remove(id));
ipcMain.handle('autobot:runScheduledTask', (e, id) => scheduler.runNow(id));
ipcMain.handle('autobot:listScheduledTaskRuns', (e, id, opts) => scheduler.listRuns(id, opts || {}));
// Item 46d: the local webhook server's port and the GitHub poll state, for the Automations page.
ipcMain.handle('autobot:eventHookInfo', () => require('../event-triggers').defaultInfo());

ipcMain.handle('autobot:getSettings', () => store.getSettings());
// ── Sandbox / network policy (Desktop `sandbox.*` + `network.*` parity) ──
ipcMain.handle('autobot:getSandbox', () => sandbox.describe());
ipcMain.handle('autobot:setSandbox', (e, patch) => {
  const cur = store.getSettings() || {};
  store.setSettings({ sandbox: { ...(cur.sandbox || {}), ...((patch && patch.sandbox) || {}) }, network: { ...(cur.network || {}), ...((patch && patch.network) || {}) } });
  return sandbox.describe();
});
ipcMain.handle('autobot:sandboxCheck', (e, { kind, value } = {}) => {
  if (kind === 'read') return sandbox.isReadAllowed(value);
  if (kind === 'write') return sandbox.isWriteAllowed(value);
  if (kind === 'host') return sandbox.isHostAllowed(value);
  return { allowed: true };
});
// ── Secret store (OS keychain) ──
ipcMain.handle('autobot:secretSet', (e, { name, value } = {}) => secretstore.set(String(name), String(value)));
ipcMain.handle('autobot:secretGet', (e, name) => secretstore.get(String(name)));
ipcMain.handle('autobot:secretDelete', (e, name) => secretstore.del(String(name)));
ipcMain.handle('autobot:secretList', () => secretstore.list());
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
ipcMain.handle('autobot:claudeImportScan', (e, known) => {
  try { return { ok: true, sessions: require('../claude-import').scan({ known: known || {} }) }; } catch (err) { return { ok: false, sessions: [], error: String(err && err.message || err) }; }
});
ipcMain.handle('autobot:claudeImportRun', async (e, payload) => {
  try {
    const p = payload || {};
    const seen = {};
    const convs = require('../claude-import').importSessions({ known: p.known || {}, ids: Array.isArray(p.ids) ? p.ids : null, seen });
    for (const c of convs) { try { await sessionDb.upsertConversation(c); } catch (_) {} }
    if (convs.length && typeof broadcast === 'function') broadcast({ type: 'conversations-imported', conversations: convs, source: 'claude-code' });
    return { ok: true, count: convs.length, ids: convs.map((c) => c.id), seen };
  } catch (err) { return { ok: false, count: 0, error: String(err && err.message || err) }; }
});
// Akron account & license (electron/license.js): sign-in gate for the app.
{
  const lic = require('../license');
  lic.configure({ secretstore, version: app.getVersion(), isPackaged: app.isPackaged });
  ipcMain.handle('autobot:licenseStatus', () => lic.status());
  // Plans v2: start-up may run on a cached licence; when a refresh or sign-in moves the account to Free, stop
  // what Free does not include (REA servers, the Browser Bot bridge) instead of leaving them running.
  const afterPlanChange = (res) => {
    try { require('../entitlements').invalidate(); } catch (_) {}
    try { rea.enforcePlan(mcp, { start: !store.getFeatures().reaDisabled, userDataDir: app.getPath('userData') }); } catch (_) {}
    try { require('../extbridge').enforcePlan(); } catch (_) {}
    return res;
  };
  ipcMain.handle('autobot:licenseRefresh', () => Promise.resolve(lic.refresh()).then(afterPlanChange));
  ipcMain.handle('autobot:licenseStart', (e, email) => lic.startEmail(email));
  ipcMain.handle('autobot:licenseVerify', (e, email, code, opts) => Promise.resolve(lic.verifyCode(email, code, opts || {})).then(afterPlanChange));
  ipcMain.handle('autobot:licensePassword', (e, email, password, opts) => Promise.resolve(lic.signInPassword(email, password, opts || {})).then(afterPlanChange));
  ipcMain.handle('autobot:licenseSignOut', () => Promise.resolve(lic.signOut()).then(afterPlanChange));
  require('../task-router').setManagedRouter(async ({ prompt, roster, timeoutMs }) => {
    if (!lic.routerAvailable() || !require('../net-policy').allowed('managedRouter')) return null;
    return lic.route({ prompt, roster }, timeoutMs);
  });
}
// Network & Privacy (electron/net-policy.js): list and switch Akron's own outbound connections.
ipcMain.handle('autobot:netPolicyList', () => require('../net-policy').list());
ipcMain.handle('autobot:netPolicySet', (e, patch = {}) => {
  const np = require('../net-policy');
  const next = {};
  if (typeof patch.localOnly === 'boolean') next.localOnly = patch.localOnly;
  if (patch.id && np.CONNECTIONS.some((c) => c.id === patch.id) && typeof patch.on === 'boolean') next['net_' + patch.id] = patch.on;
  if (Object.keys(next).length) store.setFeatures(next);
  return np.list();
});
// Crash-proof replies (electron/live-runs.js).
ipcMain.handle('autobot:liveRunsPut', (e, windowId, entries) => require('../live-runs').put(windowId, entries));
ipcMain.handle('autobot:liveRunsList', () => require('../live-runs').list());
ipcMain.handle('autobot:liveRunsDrop', (e, pairs) => require('../live-runs').drop(pairs));
ipcMain.handle('autobot:dbListConvs', (e, opts) => sessionDb.listConversations(opts || {}));
ipcMain.handle('autobot:dbGetConv', (e, id) => sessionDb.getConversation(id));
ipcMain.handle('autobot:dbUpsertConv', (e, conv) => sessionDb.upsertConversation(conv));
ipcMain.handle('autobot:dbDeleteConv', (e, id) => sessionDb.deleteConversation(id));
// "Recently deleted" (plan item 78b): a deleted chat is kept 30 days and can be restored.
ipcMain.handle('autobot:dbTrashConv', (e, id, conv) => sessionDb.trashConversation(id, conv || null));
ipcMain.handle('autobot:dbRestoreConv', (e, id) => sessionDb.restoreConversation(id));
ipcMain.handle('autobot:dbListTrash', () => sessionDb.listTrash());
ipcMain.handle('autobot:dbPurgeTrash', (e, opts) => sessionDb.purgeTrash({ all: Boolean(opts && opts.all), ids: opts && Array.isArray(opts.ids) ? opts.ids.map(String) : undefined }));
// Chats deleted over 30 days ago go for good, a minute after start. Guarded: a test that hands in a stub
// session store without purgeTrash ran over a minute on the Linux release runner and failed on this timer (1.7.48).
setTimeout(() => {
  try { if (sessionDb && typeof sessionDb.purgeTrash === 'function') Promise.resolve(sessionDb.purgeTrash()).catch(() => {}); } catch (_) { /* never let the clean-up throw */ }
}, 60000).unref();
ipcMain.handle('autobot:dbSearch', (e, query, opts) => sessionDb.searchConversationsDb(query, opts || {}));
ipcMain.handle('autobot:setSettings', (e, patch) => {
  const cur = store.getSettings() || {};
  const normalized = (patch && typeof patch === 'object') ? { ...patch } : {};
  if (normalized.uiSettings && typeof normalized.uiSettings === 'object') {
    normalized.uiSettings = { ...(cur.uiSettings || {}), ...normalized.uiSettings };
  }
  if (normalized.uiState && typeof normalized.uiState === 'object') {
    normalized.uiState = { ...(cur.uiState || {}), ...normalized.uiState };
  }
  const next = store.setSettings(normalized);
  // Launch-at-login is an OS setting, not just a stored flag (Desktop parity:
  // its General pane toggles the login item directly).
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'launchAtLogin') && process.env.AKRON_COLD_BOOT_CHECK !== '1') {
    try {
      app.setLoginItemSettings({ openAtLogin: !!patch.launchAtLogin, openAsHidden: false });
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
  return next;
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
ipcMain.handle('autobot:listWorkspaceFiles', async (e, cwd, query = '') => {
  try {
    const dir = path.resolve(cwdFor(cwd));
    const q = String(query || '').trim().toLowerCase();
    const results = [];
    const skip = new Set(['node_modules', '.git', 'dist', 'release', 'build', '.next', '.cache', '__pycache__']);
    const stack = [{ d: dir, depth: 0 }];
    while (stack.length && results.length < 250) {
      const { d, depth } = stack.pop();
      let ents;
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { continue; }
      for (const ent of ents) {
        if (skip.has(ent.name)) continue;
        const full = path.join(d, ent.name);
        const rel = path.relative(dir, full).replace(/\\/g, '/');
        if (ent.isDirectory()) {
          if (depth < 4) stack.push({ d: full, depth: depth + 1 });
          continue;
        }
        if (!ent.isFile()) continue;
        if (q && !rel.toLowerCase().includes(q) && !ent.name.toLowerCase().includes(q)) continue;
        results.push({ name: ent.name, path: rel, fullPath: full });
        if (results.length >= 250) break;
      }
    }
    results.sort((a, b) => {
      if (!q) return a.path.localeCompare(b.path);
      const ap = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bp = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      return ap - bp || a.path.localeCompare(b.path);
    });
    return results.slice(0, 40);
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
ipcMain.handle('autobot:addPermissionRule', (e, payload) => {
  try { return require('../permissions').savePermissionRule(payload || {}); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:removePermissionRule', (e, payload) => {
  try { return require('../permissions').removePermissionRule(payload || {}); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:installStarterRules', () => {
  try { return require('../permissions').installSafeStarterPack(); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:saveCustomRule', (e, payload) => {
  try { return require('../permissions').saveCustomRule(payload || {}); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:deleteCustomRule', (e, payload) => {
  try { return require('../permissions').deleteCustomRule(payload || {}); } catch (err) { return { ok: false, error: err.message }; }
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
    const r = require('../checkpoints').restore(convId, checkpointId);
    const ok = (r.errors || []).length === 0;
    return { ok, restored: (r.restored || []).length, removed: (r.removed || []).length, restoredFiles: r.restored || [], removedFiles: r.removed || [], errors: r.errors || [] };
  } catch (err) { return { ok: false, restored: 0, removed: 0, restoredFiles: [], removedFiles: [], errors: [String(err && err.message || err)] }; }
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
ipcMain.handle('autobot:pushGetConfig', () => {
  try { return require('../push-channels').loadConfig(); } catch (_) { return { enabled: false }; }
});
ipcMain.handle('autobot:pushSaveConfig', (e, patch = {}) => {
  try { return { ok: true, config: require('../push-channels').saveConfig(patch) }; } catch (err) { return { ok: false, error: oneLine(err) }; }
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
ipcMain.handle('autobot:remoteRelayConfigure', (e, { action, relayUrl, token } = {}) => {
  try {
    const rs = require('../remote-server');
    if (action === 'disconnect') {
      if (activeOutboundRelay) activeOutboundRelay.disconnect('user');
      const prevRelay = (store.getSettings && store.getSettings().remoteRelay) || {};
      if (store.setSettings) store.setSettings({ remoteRelay: { ...prevRelay, enabled: false } });
      return { ok: true, ...(activeOutboundRelay ? activeOutboundRelay.status() : { connected: false, relayUrl: prevRelay.relayUrl || '' }) };
    }
    const resolvedUrl = String(relayUrl || (store.getSettings && store.getSettings().remoteRelay && store.getSettings().remoteRelay.relayUrl) || '').trim();
    const resolvedToken = String(token || (secretstore && secretstore.get && secretstore.get('REMOTE_RELAY_TOKEN')) || '');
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
    const dir = (synced && synced.extensionDir) || require('../extbridge').extensionDir();
    if (!fs.existsSync(dir)) return { ok: false, error: 'Extension folder not found' };
    shell.openPath(dir);
    return { ok: true, dir, ...(synced || {}) };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('autobot:extBridgeInstallBrowser', (_e, opts) => {
  try {
    const installer = require('../browser-ext-installer');
    return installer.installExternalExtension(opts || {});
  } catch (e) { return { ok: false, error: oneLine(e) }; }
});
ipcMain.handle('autobot:extBridgeLaunchBrowser', (_e, opts) => {
  try {
    const installer = require('../browser-ext-installer');
    const res = installer.launchBrowserWithExtension(opts || {});
    if (res && res.ok && !res.launched && res.extensionDir) {
      try { shell.openPath(res.extensionDir); } catch (_) {}
    }
    return res;
  } catch (e) { return { ok: false, error: oneLine(e) }; }
});
ipcMain.handle('autobot:reaStatus', () => {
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
      if (p.baseURL && p.apiKey && /openai\.com|groq\.com|127\.0\.0\.1:3001/i.test(String(p.baseURL))) {
        base = String(p.baseURL).replace(/\/+$/, '');
        key = String(p.apiKey);
        if (/openai\.com/i.test(base)) model = 'whisper-1';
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
ipcMain.handle('autobot:setOrchestrator', (e, patch) => {
  poolNoticeDeduper.reset();
  const next = store.setOrchestrator(patch);
  broadcastToOthers(e && e.sender, { type: 'orchestrator', orchestrator: next });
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
ipcMain.handle('autobot:customToolSave', (e, spec) => {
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
ipcMain.handle('autobot:setWorkspace', (event, convId, dir) => {
  try { require('../debug-logger').record('info', 'workspace', 'set', { convId: String(convId || '').slice(0, 24), dir }); } catch (_) {}
  const ws = workspace.setDir(convId, dir);
  return ws.dir;
});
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