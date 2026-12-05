'use strict';
const { BrowserWindow, webContents, shell } = require('electron');
const fsWatcher = require('./fs-watcher');
const search = require('./search');
const ptyMod = require('./pty');
const lspMod = require('./lsp');
const aiInline = require('./ai-inline');
const fim = require('./fim');
const { isSensitivePath } = require('./secret-paths');
const notebookRunner = require('./notebook-runner');
const debuggerMod = require('./debugger');
const dapSession = require('./dap-session');
const testRunner = require('./test-runner');
const git = require('../git');
const { humanizeLLMError } = require('../llm');
const environments = require('../environments');
const layoutStore = require('./layout-store');
const previewNet = require('./preview-net');

const inlineEditControllers = new Map();

// A chat's folder can arrive as `~/project` (typed with /cwd, or saved by an older
// build): every IDE handler gets it expanded, or the explorer looked for a folder
// literally named "~" and showed "Empty folder" (found while recording, 3 Dec).
const { expandPath } = require('../paths');
function withHomeExpanded(raw) {
  const fix = (p) => (p && typeof p === 'object' && typeof p.cwd === 'string' && /^~(?=$|[\\/])/.test(p.cwd) ? { ...p, cwd: expandPath(p.cwd) } : p);
  return { handle: (channel, fn) => raw.handle(channel, (e, payload, ...rest) => fn(e, fix(payload), ...rest)) };
}

function register({ ipcMain: rawIpcMain, normalizeProvider, hydrateProvider, hydrateOrchestrator, store, broadcast }) {
  const ipcMain = withHomeExpanded(rawIpcMain);
  // ---- Per-Workspace IDE Layout Persistence ----
  ipcMain.handle('ide:loadLayout', (e, payload) => layoutStore.loadLayout(payload && payload.cwd));
  ipcMain.handle('ide:saveLayout', (e, payload) => layoutStore.saveLayout(payload && payload.cwd, payload && payload.layout));
  const sendToSender = (event, channel, payload) => {
    try {
      const win = event && event.sender ? BrowserWindow.fromWebContents(event.sender) : null;
      if (win && !win.isDestroyed()) {
        win.webContents.send(channel, payload);
        return;
      }
    } catch (_) {}
    if (typeof broadcast === 'function') broadcast({ ...payload, ideChannel: channel });
  };

  // ---- File Tree & File CRUD + Watcher ----
  const guardIdeFile = (e, targetPath) => {
    const winSec = require('../window-security');
    if (!winSec.isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
    if (targetPath && winSec.isBlockedCredentialTarget(targetPath, require('../sandbox'))) {
      return { ok: false, error: 'Access to Akron credential store is blocked' };
    }
    return null;
  };
  ipcMain.handle('ide:readTree', (e, payload) => {
    const blocked = guardIdeFile(e);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'readTree', payload || {});
    return fsWatcher.readTree(payload && payload.cwd, payload || {});
  });
  ipcMain.handle('ide:readFile', (e, payload) => {
    const blocked = guardIdeFile(e, payload && payload.path);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'readFile', payload || {});
    return fsWatcher.readFile(payload && payload.path, payload || {});
  });
  ipcMain.handle('ide:writeFile', (e, payload) => {
    const blocked = guardIdeFile(e, payload && payload.path);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'writeFile', payload || {});
    return fsWatcher.writeFile(payload && payload.path, payload && payload.content);
  });
  ipcMain.handle('ide:createEntry', (e, payload) => {
    const blocked = guardIdeFile(e, payload && payload.path);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'createEntry', payload || {});
    return fsWatcher.createEntry(payload && payload.path, payload && payload.kind);
  });
  ipcMain.handle('ide:renameEntry', (e, payload) => {
    const blocked = guardIdeFile(e, (payload && payload.oldPath) || (payload && payload.newPath));
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'renameEntry', payload || {});
    return fsWatcher.renameEntry(payload && payload.oldPath, payload && payload.newPath);
  });
  ipcMain.handle('ide:duplicateEntry', (e, payload) => {
    const blocked = guardIdeFile(e, payload && payload.path);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'duplicateEntry', payload || {});
    return fsWatcher.duplicateEntry(payload && payload.path);
  });
  ipcMain.handle('ide:deleteEntry', (e, payload) => {
    const blocked = guardIdeFile(e, payload && payload.path);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'deleteEntry', payload || {});
    return fsWatcher.deleteEntry(payload && payload.path);
  });
  ipcMain.handle('ide:revealInOS', (e, payload) => fsWatcher.revealInOS(payload && payload.path));
  ipcMain.handle('ide:watchWorkspace', (e, payload) => {
    if (environments.isRemoteActive()) return { ok: true, remote: true };
    const cwd = payload && payload.cwd;
    return fsWatcher.watchWorkspace(cwd, (events) => {
      sendToSender(e, 'ide:fsChanged', { cwd, events });
    });
  });
  ipcMain.handle('ide:unwatchWorkspace', (e, payload) => {
    fsWatcher.unwatchWorkspace(payload && payload.cwd);
    return { ok: true };
  });

  // ---- Search & Replace ----
  ipcMain.handle('ide:search', (e, payload) => {
    if (environments.isRemoteActive()) return environments.dispatchIde('search', 'search', payload || {});
    return search.searchWorkspace(payload || {});
  });
  ipcMain.handle('ide:replace', (e, payload) => {
    if (environments.isRemoteActive()) return environments.dispatchIde('search', 'replace', payload || {});
    return search.replaceInWorkspace(payload || {});
  });

  // ---- Real Interactive PTY ----
  const senderPtys = new Map(); // webContents -> Set<ptyId>
  const removeTrackedPty = (wc, id) => {
    const set = wc ? senderPtys.get(wc) : null;
    if (set) set.delete(id);
  };

  ipcMain.handle('ide:ptyShells', () => { try { return { ok: true, shells: ptyMod.listShells() }; } catch (err) { return { ok: false, shells: [] }; } });
  ipcMain.handle('ide:ptyCreate', (e, payload) => {
    const wc = e && e.sender;
    let res = null;
    if (wc && typeof wc.once === 'function' && !senderPtys.has(wc)) {
      const set = new Set();
      senderPtys.set(wc, set);
      wc.once('destroyed', () => {
        for (const pid of [...set]) {
          try { ptyMod.killPty(pid); } catch (_) {}
        }
        senderPtys.delete(wc);
      });
    }
    res = ptyMod.createPty(payload || {}, {
      onData: (id, data) => sendToSender(e, 'ide:ptyData', { id, data }),
      onExit: (id, exitCode) => {
        removeTrackedPty(wc, id);
        sendToSender(e, 'ide:ptyExit', { id, exitCode });
      },
    });
    if (res && res.ok && res.id && wc && senderPtys.has(wc)) {
      senderPtys.get(wc).add(res.id);
    }
    return res;
  });
  ipcMain.handle('ide:ptyWrite', (e, payload) => ptyMod.writePty(payload && payload.id, payload && payload.data));
  ipcMain.handle('ide:ptyResize', (e, payload) => ptyMod.resizePty(payload && payload.id, payload && payload.cols, payload && payload.rows));
  ipcMain.handle('ide:ptyKill', (e, payload) => {
    if (payload && payload.id && e && e.sender) removeTrackedPty(e.sender, payload.id);
    return ptyMod.killPty(payload && payload.id);
  });
  ipcMain.handle('ide:ptyList', () => ptyMod.listPtys());
  // Item 69: the status bar's terminal count. A session is "stray" when no open window owns it
  // (its window went without ending it); `mine` marks this window's own, which it checks
  // against the terminals it shows.
  ipcMain.handle('ide:ptyStatus', (e) => {
    const owned = new Set();
    for (const [wc, set] of senderPtys) {
      let alive = false;
      try { alive = !wc.isDestroyed(); } catch (_) {}
      if (alive) for (const id of set) owned.add(id);
    }
    const mine = (e && e.sender && senderPtys.get(e.sender)) || new Set();
    return { ok: true, sessions: ptyMod.listPtys().map((s) => ({ ...s, owned: owned.has(s.id), mine: mine.has(s.id) })) };
  });
  // What the agent sees of the IDE (terminal output, commands, debugger) — memory only.
  ipcMain.handle('ide:agentSnapshot', (e, payload) => require('./agent-snapshot').set(payload));
  ipcMain.handle('ide:agentSnapshotClear', () => { require('./agent-snapshot').clear(); return { ok: true }; });

  // ---- Pluggable LSP ----
  ipcMain.handle('ide:lspStatus', (e, payload) => lspMod.lspStatus(payload && payload.cwd));
  ipcMain.handle('ide:lspEnsure', (e, payload) => lspMod.lspEnsure(
    payload && payload.cwd,
    payload && payload.language,
    (diag) => sendToSender(e, 'ide:lspDiagnostics', diag),
    payload && payload.customCommand,
    payload && payload.file
  ));
  ipcMain.handle('ide:lspNotify', (e, payload) => lspMod.lspNotify(
    payload && payload.cwd,
    payload && payload.language,
    payload && payload.method,
    payload && payload.params,
    (diag) => sendToSender(e, 'ide:lspDiagnostics', diag)
  ));
  ipcMain.handle('ide:lspRequest', (e, payload) => lspMod.lspRequest(
    payload && payload.cwd,
    payload && payload.language,
    payload && payload.method,
    payload && payload.params,
    (diag) => sendToSender(e, 'ide:lspDiagnostics', diag)
  ));
  ipcMain.handle('ide:lspServers', (e, payload) => ({ ok: true, servers: lspMod.lspServers(payload && payload.cwd) }));
  ipcMain.handle('ide:lspRestart', (e, payload) => lspMod.lspRestart(payload && payload.serverId));
  // Runs a registry installCmd: only on an explicit user click, and only a registry server id is accepted.
  ipcMain.handle('ide:lspInstall', (e, payload) => {
    const blocked = guardIdeFile(e);
    if (blocked) return blocked;
    const serverId = payload && typeof payload.serverId === 'string' ? payload.serverId : '';
    return lspMod.lspInstall(serverId, {
      onProgress: (evt) => sendToSender(e, 'ide:lspInstallProgress', evt),
    });
  });

  // ---- AI Inline Edit (Cmd+K), Ghost Text Completion & AI Commit Msg ----
  const resolveAuth = async (payload) => {
    const provRaw = (payload && payload.provider) || (store.getSettings().provider) || {};
    const provider = await hydrateProvider(normalizeProvider(provRaw));
    const orchRaw = (payload && payload.orchestrator) || store.getOrchestrator();
    const hy = await hydrateOrchestrator(orchRaw, hydrateProvider);
    return { provider, orchestrator: hy.orch || orchRaw };
  };

  ipcMain.handle('ide:inlineEdit', async (e, payload) => {
    const editId = (payload && payload.editId) || ('edit_' + Date.now());
    const ac = new AbortController();
    inlineEditControllers.set(editId, ac);
    try {
      const { provider, orchestrator } = await resolveAuth(payload);
      const res = await aiInline.runInlineEdit({
        ...(payload || {}),
        provider,
        orchestrator,
        signal: ac.signal,
        onDelta: (delta, full) => {
          sendToSender(e, 'ide:inlineEditDelta', { editId, delta, full });
        },
      });
      return { ...res, editId };
    } catch (err) {
      if (ac.signal.aborted) return { ok: false, editId, aborted: true };
      return { ok: false, editId, error: humanizeLLMError(err) };
    } finally {
      inlineEditControllers.delete(editId);
    }
  });

  ipcMain.handle('ide:inlineEditCancel', (e, editId) => {
    const ac = inlineEditControllers.get(editId);
    if (ac) { try { ac.abort(); } catch (_) {} }
    return { ok: true };
  });

  // FIM ghost text: one in-flight request per renderer; a newer keystroke aborts the older one.
  const fimChannel = (e) => 'wc' + ((e && e.sender && e.sender.id) || 0);
  ipcMain.handle('ide:inlineComplete', async (e, payload) => {
    try {
      if (isSensitivePath(payload && payload.filePath)) return { ok: true, insertText: '', blocked: 'sensitive-file' };
      const { provider, orchestrator } = await resolveAuth(payload);
      const fimConfig = (store.getSettings() || {}).fim || {};
      return await fim.getSharedPipeline().complete({ ...(payload || {}), provider, orchestrator, fimConfig, channel: fimChannel(e) });
    } catch (err) {
      return { ok: false, insertText: '', error: humanizeLLMError(err) };
    }
  });
  ipcMain.handle('ide:inlineCompleteCancel', (e) => fim.getSharedPipeline().cancel(fimChannel(e)));
  ipcMain.handle('ide:fimStatus', async (e, payload) => {
    try {
      const { provider, orchestrator } = await resolveAuth(payload);
      const fimConfig = (store.getSettings() || {}).fim || {};
      const pipe = fim.getSharedPipeline();
      const cands = await pipe.pickProviders({ provider, orchestrator, fimConfig });
      return { ok: true, stats: pipe.stats(), providers: cands.map((c) => ({ model: c.model, format: c.fimFormat, why: c.why })) };
    } catch (err) {
      return { ok: false, error: humanizeLLMError(err) };
    }
  });

  // ---- Inline-completion (FIM) settings: mode, model pick, per-language disable list ----
  // On/off stays the per-workspace Ghost toggle; these live in settings.fim.
  ipcMain.handle('ide:fimConfig', async (e, payload) => {
    try {
      const p = payload || {};
      if (p.action === 'set' && p.config && typeof p.config === 'object') {
        const cur = (store.getSettings() || {}).fim || {};
        store.setSettings({ fim: fim.sanitizeFimConfig({ ...cur, ...p.config }) });
      }
      const cfg = fim.sanitizeFimConfig((store.getSettings() || {}).fim || {});
      const pipe = fim.getSharedPipeline();
      if (p.action === 'probe') pipe.resetProbe();
      const localAll = await pipe.probeOllama();
      const local = localAll.filter((n) => fim.isOllamaFimModel(n) || fim.fimTemplateFor(n));
      let providers = [];
      let cloud = [];
      try {
        const { provider, orchestrator } = await resolveAuth(p);
        providers = (await pipe.pickProviders({ provider, orchestrator, fimConfig: cfg }))
          .map((c) => ({ model: c.model, format: c.fimFormat, why: c.why }));
        const rows = [provider, ...((orchestrator && Array.isArray(orchestrator.providers)) ? orchestrator.providers : [])].filter(Boolean);
        cloud = [...new Set(rows.filter((r) => r.model && fim.detectFimFormat(r) !== 'none').map((r) => r.model))];
      } catch (_) {}
      return { ok: true, config: cfg, local, cloud, providers };
    } catch (err) {
      return { ok: false, error: humanizeLLMError(err) };
    }
  });

  // ---- Codebase-search embeddings (Auto / Local Ollama / Cloud / Off) ----
  ipcMain.handle('ide:embedConfig', async (e, payload) => {
    const embedder = require('./embedder');
    const p = payload || {};
    if (p.action === 'set' && p.config && typeof p.config === 'object') {
      const cur = (store.getSettings() || {}).codebaseEmbed || {};
      const next = { ...cur, ...p.config };
      if (p.config.cloud) next.cloud = { ...(cur.cloud || {}), ...p.config.cloud };
      if (!['auto', 'local', 'cloud', 'off'].includes(String(next.mode || 'auto'))) next.mode = 'auto';
      store.setSettings({ codebaseEmbed: next });
    }
    const cfg = (store.getSettings() || {}).codebaseEmbed || { mode: 'auto' };
    const local = await embedder.detectLocalEmbedder({ baseURL: cfg.ollamaURL, preferModel: cfg.localModel || '', fresh: p.action === 'probe' });
    const active = await embedder.resolveAutoEmbedConfig({ settings: cfg });
    const redacted = { ...cfg, cloud: cfg.cloud ? { ...cfg.cloud, apiKey: cfg.cloud.apiKey ? '••••' : '' } : undefined };
    return {
      ok: true,
      config: redacted,
      local: local ? { model: local.model, installed: local.installed } : null,
      active: active ? { provider: active.provider, model: active.model, local: Boolean(active.local) } : null,
    };
  });

  ipcMain.handle('ide:generateCommitMsg', async (e, payload) => {
    try {
      const { provider, orchestrator } = await resolveAuth(payload);
      return await aiInline.generateCommitMessage({ ...(payload || {}), provider, orchestrator });
    } catch (err) {
      return { ok: false, error: humanizeLLMError(err) };
    }
  });

  // ---- Extended Git Source Control ----
  require('./scm').register(ipcMain, { resolveAuth, isRemote: () => environments.isRemoteActive(), guard: guardIdeFile, humanize: humanizeLLMError }); // diffs (HEAD/index/working), merge conflicts, AI commit message + PR summary
  require('../ide-extensions').register(ipcMain, { resourcesDir: require('electron').app.isPackaged ? require('path').join(process.resourcesPath, 'ide-extensions') : require('path').join(__dirname, '..', '..', 'resources', 'ide-extensions') }); // IDE extensions (VS Code themes, snippets, languages; Akron extensions)
  require('../git-accounts').register(ipcMain); // Git accounts (GitHub, GitLab, Gitea, any host): push / pull / sync, clone, publish
  ipcMain.handle('ide:gitStatus', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'status', payload || {}) : git.gitStatusDetailed(payload && payload.cwd));
  ipcMain.handle('ide:gitStage', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'stage', payload || {}) : git.stageFiles(payload && payload.cwd, payload && payload.files));
  ipcMain.handle('ide:gitUnstage', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'unstage', payload || {}) : git.unstageFiles(payload && payload.cwd, payload && payload.files));
  ipcMain.handle('ide:gitStagePatch', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'stagePatch', payload || {}) : git.stagePatch(payload && payload.cwd, payload && payload.patch, !!(payload && payload.reverse)));
  ipcMain.handle('ide:gitDiscard', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'discard', payload || {}) : git.discardFiles(payload && payload.cwd, payload && payload.files));
  ipcMain.handle('ide:gitCommit', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'commit', payload || {}) : git.commitChanges(payload && payload.cwd, payload && payload.message));
  ipcMain.handle('ide:gitBranches', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'branches', payload || {}) : git.listBranches(payload && payload.cwd));
  ipcMain.handle('ide:gitCheckout', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'checkout', payload || {}) : git.checkoutBranch(payload && payload.cwd, payload && payload.branch, !!(payload && payload.createNew)));
  ipcMain.handle('ide:gitFileAtHead', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'fileAtHead', payload || {}) : git.fileAtHead(payload && payload.cwd, payload && payload.path));

  // ---- Interactive Notebooks (.ipynb) ----
  ipcMain.handle('ide:notebookStatus', (e, payload) => notebookRunner.kernelStatus(payload && payload.notebookPath));
  ipcMain.handle('ide:notebookExec', (e, payload) => notebookRunner.executeCell(payload || {}));
  ipcMain.handle('ide:notebookInterrupt', (e, payload) => notebookRunner.interruptKernel(payload && payload.notebookPath, payload && payload.kernel));
  ipcMain.handle('ide:notebookRestart', (e, payload) => notebookRunner.restartKernel(payload && payload.notebookPath, payload && payload.kernel));

  // ---- Integrated Debugger (Node CDP & Python pdb) ----
  ipcMain.handle('ide:debugStart', (e, payload) => debuggerMod.startDebug({
    ...(payload || {}),
    onEvent: (evt) => sendToSender(e, 'ide:debugEvent', evt),
  }));
  ipcMain.handle('ide:debugCommand', (e, payload) => debuggerMod.debugCommand(payload || {}));

  // ---- DAP debugger (js-debug, debugpy, delve, CodeLLDB; falls back to the above) ----
  ipcMain.handle('ide:dapAdapters', (e, payload) => require('./dap-adapters').listAdapters({ cwd: payload && payload.cwd, fresh: !!(payload && payload.fresh) }));
  // One-click debug adapter install (js-debug today), only when the user clicks Install.
  ipcMain.handle('ide:dapInstallAdapter', async (e, payload) => {
    if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
    const r = await require('./dap-install').installAdapter(payload && payload.id, { onProgress: (m) => sendToSender(e, 'ide:dapInstallProgress', { id: payload && payload.id, message: m }) });
    return r;
  });
  ipcMain.handle('ide:dapConfigs', (e, payload) => require('./dap-launch-config').listConfigs(payload || {}));
  ipcMain.handle('ide:dapStart', (e, payload) => !require('../window-security').isTrustedRendererEvent(e) ? { ok: false, error: 'Untrusted renderer origin' } : dapSession.startDap({ ...(payload || {}), _startAdapter: undefined, onEvent: (evt) => sendToSender(e, 'ide:dapEvent', evt) }));
  ipcMain.handle('ide:dapCommand', (e, payload) => dapSession.dapCommand(payload || {}));
  // ---- Live Preview: failed-request watcher for the preview <webview> ----
  ipcMain.handle('ide:livePreviewNetWatch', (e, payload) => {
    if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
    const sender = e.sender;
    return previewNet.watch({
      webContents,
      sender,
      webContentsId: payload && payload.webContentsId,
      enable: !(payload && payload.enable === false),
      onEvent: (evt) => { try { if (!sender.isDestroyed()) sender.send('ide:livePreviewNet', evt); } catch (_) {} },
      openExternal: (url) => shell && shell.openExternal(url),
    });
  });
  // ---- Inline Test Runner (vitest / jest / pytest / go test / cargo test) ----
  const guardTests = (e) => {
    if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
    if (environments.isRemoteActive()) return { ok: false, remote: true, error: 'The inline test runner works on This Computer only; use the terminal for remote environments.' };
    return null;
  };
  ipcMain.handle('ide:testDetect', (e, payload) => guardTests(e) || testRunner.detectFrameworks(payload && payload.cwd));
  ipcMain.handle('ide:testRun', (e, payload) => guardTests(e) || testRunner.runTests(payload || {}, {
    onOutput: (evt) => sendToSender(e, 'ide:testOutput', evt),
  }));
  ipcMain.handle('ide:testCancel', (e, payload) => testRunner.cancelTestRun(payload && payload.runId));

  // ---- Next-Edit Prediction (Tab-to-Jump) ----
  ipcMain.handle('ide:predictNextEdit', async (e, payload) => {
    try {
      const { provider, orchestrator } = await resolveAuth(payload);
      // Deterministic stages still run for credential files; the model stage never sees them.
      const sensitive = isSensitivePath(payload && payload.filePath);
      return await aiInline.predictNextEdit({ ...(payload || {}), provider: sensitive ? null : provider, orchestrator: sensitive ? null : orchestrator });
    } catch (err) {
      return { ok: false, prediction: null, error: humanizeLLMError(err) };
    }
  });
}


function hasActivePtys() {
  return ptyMod.hasActiveSessions();
}

function cleanup() {
  try { fsWatcher.unwatchAll(); } catch (_) {}
  try { lspMod.lspStopAll(); } catch (_) {}
  try { notebookRunner.shutdownAllKernels(); } catch (_) {}
  try { debuggerMod.stopAllDebuggers(); } catch (_) {}
  try { dapSession.stopAll(); } catch (_) {}
  try { previewNet.unwatchAll(); } catch (_) {}
  try { testRunner.cancelAll(); } catch (_) {}
  for (const [, ac] of inlineEditControllers) {
    try { ac.abort(); } catch (_) {}
  }
  inlineEditControllers.clear();
  try { return ptyMod.shutdown(); } catch (_) { return Promise.resolve(); }
}

module.exports = { withHomeExpanded, register, cleanup, hasActivePtys };
