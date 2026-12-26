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
const ideProtectedOk = new Map(); // window id -> protected paths the user allowed in that window (re-hunt 41)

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
  // opts.dropIfGone: the window that owns this output is gone, so drop it (terminal output must never reach
  // another window, hunt 43). Without it the old fallback to every window stays for the other channels.
  const sendToSender = (event, channel, payload, opts) => {
    try {
      const win = event && event.sender ? BrowserWindow.fromWebContents(event.sender) : null;
      if (win && !win.isDestroyed()) {
        win.webContents.send(channel, payload);
        return;
      }
    } catch (_) {}
    if (opts && opts.dropIfGone) return;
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
  // Re-hunt 41: the IDE's write, create, rename, duplicate and delete handlers can be called by page script too,
  // so a path where a write runs code later (shell start-up files, login items, Git hooks/config, Akron's own
  // settings) asks through a native box the page cannot click, like autobot:writeFile does. A confirm, not a
  // block: the user may really be editing ~/.zshrc in the editor.
  const guardIdeWrite = async (e, targetPaths, verb) => {
    for (const t of targetPaths) {
      const blocked = guardIdeFile(e, t);
      if (blocked) return blocked;
    }
    if (environments.isRemoteActive()) return null; // the remote machine's paths, not this computer's
    const ipcConfirm = require('../ipc-confirm');
    for (const t of targetPaths) {
      if (!t) continue;
      const why = ipcConfirm.protectedWriteReason(t);
      if (!why) continue;
      // One yes per file and window: an editor that saves the same ~/.zshrc again does not ask each time.
      const sid = e && e.sender && e.sender.id !== undefined ? e.sender.id : 'default';
      const key = `${verb}\u0000${String(t)}`;
      const seen = ideProtectedOk.get(sid);
      if (seen && seen.has(key)) continue;
      const lines = [`${verb}:`, String(t), 'This is a protected path: files here can run code later (shell start-up files, login items, Git hooks or config, or Akron\'s own settings).'];
      if (!(await ipcConfirm.confirm(e, { lines }))) return { ok: false, error: `Cancelled: ${String(t)} was not changed (${why}).`, declined: true };
      if (!ideProtectedOk.has(sid)) {
        ideProtectedOk.set(sid, new Set());
        try { if (e && e.sender && typeof e.sender.once === 'function') e.sender.once('destroyed', () => ideProtectedOk.delete(sid)); } catch (_) {}
      }
      ideProtectedOk.get(sid).add(key);
    }
    return null;
  };
  ipcMain.handle('ide:readTree', (e, payload) => {
    const blocked = guardIdeFile(e);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'readTree', payload || {});
    return fsWatcher.readTreeAsync(payload && payload.cwd, payload || {});
  });
  ipcMain.handle('ide:readFile', (e, payload) => {
    const blocked = guardIdeFile(e, payload && payload.path);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'readFile', payload || {});
    return fsWatcher.readFile(payload && payload.path, payload || {});
  });
  ipcMain.handle('ide:writeFile', async (e, payload) => {
    const blocked = await guardIdeWrite(e, [payload && payload.path], 'Write the file');
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'writeFile', payload || {});
    return fsWatcher.writeFile(payload && payload.path, payload && payload.content, payload || {});
  });
  ipcMain.handle('ide:createEntry', async (e, payload) => {
    const blocked = await guardIdeWrite(e, [payload && payload.path], 'Create');
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'createEntry', payload || {});
    return fsWatcher.createEntry(payload && payload.path, payload && payload.kind);
  });
  ipcMain.handle('ide:renameEntry', async (e, payload) => {
    const blocked = await guardIdeWrite(e, [payload && payload.oldPath, payload && payload.newPath], 'Rename');
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'renameEntry', payload || {});
    return fsWatcher.renameEntry(payload && payload.oldPath, payload && payload.newPath);
  });
  ipcMain.handle('ide:duplicateEntry', async (e, payload) => {
    const blocked = await guardIdeWrite(e, [payload && payload.path], 'Duplicate (the copy goes in the same folder)');
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'duplicateEntry', payload || {});
    return fsWatcher.duplicateEntry(payload && payload.path);
  });
  ipcMain.handle('ide:deleteEntry', async (e, payload) => {
    const blocked = await guardIdeWrite(e, [payload && payload.path], 'Delete');
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('fs', 'deleteEntry', payload || {});
    return fsWatcher.deleteEntry(payload && payload.path);
  });
  ipcMain.handle('ide:revealInOS', (e, payload) => fsWatcher.revealInOS(payload && payload.path));
  // One 'destroyed' listener per sender (not one per watch call: re-watching on every folder switch
  // piled up listeners and hit MaxListenersExceeded). It unwatches every folder that sender still watches.
  const senderWatches = new Map(); // webContents -> { cwds: Set<string>, onDestroyed }
  ipcMain.handle('ide:watchWorkspace', (e, payload) => {
    if (environments.isRemoteActive()) return { ok: true, remote: true };
    const cwd = payload && payload.cwd;
    const owner = e && e.sender && e.sender.id !== undefined ? e.sender.id : 'default';
    try {
      const wc = e && e.sender;
      if (wc && typeof wc.once === 'function' && cwd) {
        let rec = senderWatches.get(wc);
        if (!rec) {
          rec = { cwds: new Set(), onDestroyed: null };
          rec.onDestroyed = () => {
            senderWatches.delete(wc);
            for (const c of rec.cwds) { try { fsWatcher.unwatchWorkspace(c, owner); } catch (_) {} }
            rec.cwds.clear();
          };
          senderWatches.set(wc, rec);
          wc.once('destroyed', rec.onDestroyed);
        }
        rec.cwds.add(cwd);
      }
    } catch (_) {}
    return fsWatcher.watchWorkspace(cwd, (events) => {
      try { if (e && e.sender && typeof e.sender.isDestroyed === 'function' && e.sender.isDestroyed()) return false; } catch (_) {}
      sendToSender(e, 'ide:fsChanged', { cwd, events });
    }, owner);
  });
  ipcMain.handle('ide:unwatchWorkspace', (e, payload) => {
    fsWatcher.unwatchWorkspace(payload && payload.cwd, e && e.sender && e.sender.id !== undefined ? e.sender.id : 'default');
    try {
      const wc = e && e.sender;
      const rec = wc ? senderWatches.get(wc) : null;
      if (rec) {
        rec.cwds.delete(payload && payload.cwd);
        if (!rec.cwds.size) {
          senderWatches.delete(wc);
          if (typeof wc.removeListener === 'function') wc.removeListener('destroyed', rec.onDestroyed);
        }
      }
    } catch (_) {}
    return { ok: true };
  });

  // ---- Search & Replace ----
  ipcMain.handle('ide:search', (e, payload) => {
    const blocked = guardIdeFile(e, payload && payload.cwd);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('search', 'search', payload || {});
    return search.searchWorkspace(payload || {});
  });
  ipcMain.handle('ide:replace', (e, payload) => {
    const blocked = guardIdeFile(e, payload && payload.cwd);
    if (blocked) return blocked;
    if (environments.isRemoteActive()) return environments.dispatchIde('search', 'replace', payload || {});
    return search.replaceInWorkspace(payload || {});
  });

  // ---- Real Interactive PTY ----
  const senderPtys = new Map(); // webContents -> Set<ptyId>
  const flow = ptyMod.createOutputFlow({ set: (id, on) => { ptyMod.flowPty(id, on); } });
  const removeTrackedPty = (wc, id) => {
    flow.drop(id);
    const set = wc ? senderPtys.get(wc) : null;
    if (set) set.delete(id);
  };

  // Write / resize / kill / release act only on a terminal this window created or restored. Without this any
  // window (or a script in a page) could type into another window's shell, or the agent's, by id. The agent
  // terminal owned by main (agent-terminals, remote-server) calls ptyMod directly, never through these channels.
  // ide:ptyCreate stays open to every IDE window by design (a window may start its own shells).
  const NOT_YOURS = { ok: false, error: 'PTY session not found' };
  const ownsPty = (e, payload) => {
    const id = payload && payload.id;
    if (typeof id !== 'string' || !id) return false;
    const set = e && e.sender ? senderPtys.get(e.sender) : null;
    return !!(set && set.has(id));
  };

  ipcMain.handle('ide:ptyShells', () => { try { return { ok: true, shells: ptyMod.listShells() }; } catch (err) { return { ok: false, shells: [] }; } });
  // "Keep terminals running after quit" (Settings: terminalPersist, on unless turned off).
  ptyMod.configurePersistence({ enabled: () => (((store && store.getSettings && store.getSettings()) || {}).terminalPersist !== false) });
  // A host left from a run with the setting on, while it is now off: end it and its shells.
  if (!ptyMod.persistenceEnabled()) {
    const t = setTimeout(() => { require('./pty-host-client').client().shutdown().catch(() => {}); }, 4000);
    if (t.unref) t.unref();
  }
  // Bumped each time a window navigates or reloads: a create that was pending across it belongs to the old page.
  const senderGen = new Map(); // webContents -> number
  const isDestroyedWc = (wc) => { try { return !wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed()); } catch (_) { return true; } };
  // The window no longer shows these terminals (closed, reloaded, or its renderer died): a persistent terminal
  // stays running, detached, so the next page can restore it; any other ends.
  const releaseSender = (wc) => {
    const set = senderPtys.get(wc);
    if (!set) return;
    for (const pid of [...set]) {
      flow.drop(pid);
      try { ptyMod.releasePty(pid); } catch (_) {}
    }
    set.clear();
  };
  const trackSender = (wc) => {
    if (wc && typeof wc.once === 'function' && !senderPtys.has(wc)) {
      const set = new Set();
      senderPtys.set(wc, set);
      senderGen.set(wc, 0);
      wc.once('destroyed', () => {
        releaseSender(wc);
        senderPtys.delete(wc);
        senderGen.delete(wc);
      });
      // A reload (Cmd+R, location.reload) or navigation keeps the same webContents, so 'destroyed' never fires:
      // the old page's terminals would stay owned by a page that no longer exists, and the new page could not restore them.
      if (typeof wc.on === 'function') {
        const bump = () => { senderGen.set(wc, (senderGen.get(wc) || 0) + 1); releaseSender(wc); };
        // Release only when a main-frame navigation COMMITS (the page is really replaced). did-start-navigation also
        // fires for navigations that never replace the page (a download, ERR_ABORTED, 204/205, a cancelled load).
        // did-navigate fires for committed main-frame, cross-document navigations only (not in-page ones).
        wc.on('did-navigate', bump);
        wc.on('render-process-gone', bump);
      }
    }
  };
  const ownerGone = (e) => {
    try {
      const wc = e && e.sender;
      if (isDestroyedWc(wc)) return true;
      const win = BrowserWindow.fromWebContents(wc);
      return !win || win.isDestroyed();
    } catch (_) { return true; }
  };
  const ptyHandlers = (e) => {
    // Output is batched per terminal (~16 ms or 64 KB, capped at 2 MB) and never sent to another window.
    const batch = ptyMod.createOutputBatcher({
      send: (id, data) => { flow.sent(id, data.length); sendToSender(e, 'ide:ptyData', { id, data }, { dropIfGone: true }); },
      isGone: () => ownerGone(e),
    });
    return {
      onData: (id, data) => batch.push(id, data),
      onExit: (id, exitCode) => {
        batch.flush(id); // the last output arrives before the exit
        removeTrackedPty(e && e.sender, id);
        sendToSender(e, 'ide:ptyExit', { id, exitCode }, { dropIfGone: true });
      },
    };
  };
  ipcMain.handle('ide:ptyCreate', async (e, payload) => {
    const wc = e && e.sender;
    trackSender(wc);
    const gen = senderGen.get(wc);
    const res = await ptyMod.createPtyAsync(payload || {}, ptyHandlers(e));
    if (res && res.ok && res.id) {
      // The window went away, or reloaded, while the shell was starting: nobody can use it, so release it now.
      if (!wc || !senderPtys.has(wc) || isDestroyedWc(wc) || senderGen.get(wc) !== gen) {
        try { ptyMod.releasePty(res.id); } catch (_) {}
        return { ok: false, error: 'Window closed while the terminal was starting' };
      }
      senderPtys.get(wc).add(res.id);
    }
    return res;
  });
  // Persistent terminals (pty-host.js): reattach a workspace's shells after a restart, keep a tab's
  // name and colour with its shell, detach instead of ending, and the setting itself.
  ipcMain.handle('ide:ptyRestore', async (e, payload) => {
    const wc = e && e.sender;
    trackSender(wc);
    const p = payload || {};
    const gen = senderGen.get(wc);
    const list = await ptyMod.restorePersistent({ cwd: p.cwd, scope: p.scope, cols: p.cols, rows: p.rows }, () => ptyHandlers(e));
    if (!wc || !senderPtys.has(wc) || isDestroyedWc(wc) || senderGen.get(wc) !== gen) {
      for (const s of list) { try { ptyMod.releasePty(s.id); } catch (_) {} }
      return { ok: true, sessions: [] };
    }
    for (const s of list) senderPtys.get(wc).add(s.id);
    return { ok: true, sessions: list };
  });
  ipcMain.handle('ide:ptySetMeta', (e, payload) => {
    if (!ownsPty(e, payload)) return NOT_YOURS;
    // The shell-integration nonce is main's secret: the page never sets or replaces it.
    const meta = payload.meta && typeof payload.meta === 'object' ? { ...payload.meta } : {};
    delete meta.siNonce;
    return ptyMod.setPtyMeta(payload.id, meta);
  });
  ipcMain.handle('ide:ptyRelease', (e, payload) => {
    if (!ownsPty(e, payload)) return NOT_YOURS;
    if (payload && payload.id && e && e.sender) removeTrackedPty(e.sender, payload.id);
    return ptyMod.releasePty(payload && payload.id);
  });
  ipcMain.handle('ide:ptyPersistConfig', async (e, payload) => {
    const p = payload || {};
    if (p.action === 'set' && typeof p.enabled === 'boolean') {
      store.setSettings({ terminalPersist: p.enabled });
      // Turned off: shells nobody shows any more end now; the open ones end when the app quits.
      if (!p.enabled) { try { await require('./pty-host-client').client().killDetached(); } catch (_) {} }
    }
    return { ok: true, enabled: ptyMod.persistenceEnabled() };
  });
  ipcMain.handle('ide:ptyWrite', (e, payload) => (ownsPty(e, payload) ? ptyMod.writePty(payload.id, payload.data) : NOT_YOURS));
  // The window has drawn n more characters of this terminal's output (createOutputFlow in pty.js).
  ipcMain.handle('ide:ptyAck', (e, payload) => { if (!ownsPty(e, payload)) return NOT_YOURS; flow.drawn(payload.id, Number(payload.n)); return { ok: true }; });
  ipcMain.handle('ide:ptyResize', (e, payload) => (ownsPty(e, payload) ? ptyMod.resizePty(payload.id, payload.cols, payload.rows) : NOT_YOURS));
  ipcMain.handle('ide:ptyKill', (e, payload) => {
    if (!ownsPty(e, payload)) return NOT_YOURS;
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
  // Breakpoints the agent sets or clears (IdeDebug tool) go to the IDE windows, so the gutter matches the debugger.
  require('./agent-debug').setNotifier((evt) => {
    for (const w of BrowserWindow.getAllWindows()) { try { if (!w.isDestroyed()) w.webContents.send('ide:agentDebug', evt); } catch (_) {} }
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
      if (!payload || !String(payload.filePath || '').trim()) return { ok: true, insertText: '', blocked: 'no-file' };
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
  require('./terminal-cmdk').register(ipcMain, { resolveAuth, guard: guardIdeFile, humanize: humanizeLLMError }); // Terminal Cmd-K: plain English → one shell command (shown, never run)
  require('../ide-extensions').register(ipcMain, { resourcesDir: require('electron').app.isPackaged ? require('path').join(process.resourcesPath, 'ide-extensions') : require('path').join(__dirname, '..', '..', 'resources', 'ide-extensions') }); // IDE looks: declarative themes, icon themes, snippets, grammars (no VS Code extension host)
  require('../git-accounts').register(ipcMain); // Git accounts (GitHub, GitLab, Gitea, any host): push / pull / sync, clone, publish
  require('../pr-review').register(ipcMain); // Review someone else's pull request: list, files, worktree checkout, post review
  ipcMain.handle('ide:gitStatus', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'status', payload || {}) : git.gitStatusDetailed(payload && payload.cwd));
  ipcMain.handle('ide:gitStage', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'stage', payload || {}) : git.stageFiles(payload && payload.cwd, payload && payload.files));
  ipcMain.handle('ide:gitUnstage', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'unstage', payload || {}) : git.unstageFiles(payload && payload.cwd, payload && payload.files));
  ipcMain.handle('ide:gitStagePatch', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'stagePatch', payload || {}) : git.stagePatch(payload && payload.cwd, payload && payload.patch, !!(payload && payload.reverse)));
  ipcMain.handle('ide:gitDiscard', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'discard', payload || {}) : git.discardFiles(payload && payload.cwd, payload && payload.files));
  ipcMain.handle('ide:gitCommit', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'commit', payload || {}) : git.commitChanges(payload && payload.cwd, payload && payload.message));
  ipcMain.handle('ide:gitBranches', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'branches', payload || {}) : git.listBranches(payload && payload.cwd));
  ipcMain.handle('ide:gitCheckout', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'checkout', payload || {}) : git.checkoutBranch(payload && payload.cwd, payload && payload.branch, !!(payload && payload.createNew)));
  ipcMain.handle('ide:gitFileAtIndex', (e, payload) => environments.isRemoteActive() ? { ok: false, content: '', error: 'Not available on remote environments' } : git.fileAtIndex(payload && payload.cwd, payload && payload.path));
  ipcMain.handle('ide:gitFileAtHead', (e, payload) => environments.isRemoteActive() ? environments.dispatchIde('git', 'fileAtHead', payload || {}) : git.fileAtHead(payload && payload.cwd, payload && payload.path));

  // ---- Interactive Notebooks (.ipynb) ----
  ipcMain.handle('ide:notebookStatus', (e, payload) => notebookRunner.kernelStatus(payload && payload.notebookPath));
  ipcMain.handle('ide:notebookExec', (e, payload) => notebookRunner.executeCell(payload || {}));
  ipcMain.handle('ide:notebookInterrupt', (e, payload) => notebookRunner.interruptKernel(payload && payload.notebookPath, payload && payload.kernel));
  ipcMain.handle('ide:notebookRestart', (e, payload) => notebookRunner.restartKernel(payload && payload.notebookPath, payload && payload.kernel));

  // ---- Integrated Debugger (Node CDP & Python pdb) ----
  // Debug sessions belong to the window that started them: a command for a session id from another window
  // (or from page script guessing ids) is refused, and every debug handler needs a trusted sender.
  const debugOwners = new Map(); // sessionId -> sender webContents id
  const senderId = (e) => (e && e.sender && e.sender.id != null ? e.sender.id : null);
  const untrusted = (e) => (!require('../window-security').isTrustedRendererEvent(e) ? { ok: false, error: 'Untrusted renderer origin' } : null);
  const recordOwner = (e, res) => { if (res && res.ok && res.sessionId) debugOwners.set(res.sessionId, senderId(e)); return res; };
  const forgetOwner = (evt) => { if (evt && evt.sessionId && (evt.type === 'terminated')) debugOwners.delete(evt.sessionId); };
  const guardDebugSession = (e, payload) => {
    const blocked = untrusted(e);
    if (blocked) return blocked;
    const id = payload && payload.sessionId;
    if (!id || !debugOwners.has(id)) return { ok: false, error: `Debug session not running: ${id || ''}` };
    if (debugOwners.get(id) !== senderId(e)) return { ok: false, error: 'This debug session belongs to another window' };
    return null;
  };
  ipcMain.handle('ide:debugStart', async (e, payload) => untrusted(e) || recordOwner(e, await debuggerMod.startDebug({
    ...(payload || {}),
    onEvent: (evt) => { forgetOwner(evt); sendToSender(e, 'ide:debugEvent', evt); },
  })));
  ipcMain.handle('ide:debugCommand', (e, payload) => guardDebugSession(e, payload) || debuggerMod.debugCommand(payload || {}));

  // ---- DAP debugger (js-debug, debugpy, delve, CodeLLDB; falls back to the above) ----
  // Hunt 58 (d2): the adapter list probes the folder (and may run its trust check); only the app's own window asks, like ide:dapConfigs.
  ipcMain.handle('ide:dapAdapters', (e, payload) => untrusted(e) || require('./dap-adapters').listAdapters({ cwd: payload && payload.cwd, fresh: !!(payload && payload.fresh) }));
  // One-click debug adapter install (js-debug today), only when the user clicks Install.
  ipcMain.handle('ide:dapInstallAdapter', async (e, payload) => {
    if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
    const r = await require('./dap-install').installAdapter(payload && payload.id, { onProgress: (m) => sendToSender(e, 'ide:dapInstallProgress', { id: payload && payload.id, message: m }) });
    return r;
  });
  ipcMain.handle('ide:dapConfigs', (e, payload) => untrusted(e) || require('./dap-launch-config').listConfigs(payload || {}));
  ipcMain.handle('ide:dapStart', async (e, payload) => untrusted(e) || recordOwner(e, await dapSession.startDap({ ...(payload || {}), _startAdapter: undefined, confirmPreLaunch: (pl) => require('../ipc-confirm').confirm(e, { kind: 'safety', lines: ['This project\'s debug settings (.vscode/launch.json) choose programs to run:', ...String(pl.line || '').split('\n').filter(Boolean), `In folder: ${pl.cwd || ''}`] }), onEvent: (evt) => { forgetOwner(evt); sendToSender(e, 'ide:dapEvent', evt); } })));
  ipcMain.handle('ide:dapCommand', (e, payload) => guardDebugSession(e, payload) || dapSession.dapCommand(payload || {}));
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
  let watchersClosed = Promise.resolve();
  try { watchersClosed = fsWatcher.unwatchAll() || watchersClosed; } catch (_) {}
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
  let ptysDone = Promise.resolve();
  try { ptysDone = ptyMod.shutdown() || ptysDone; } catch (_) {}
  // Quit waits for in-flight native watcher (un)subscribes too: exiting under one crashes the process.
  const capped = Promise.race([watchersClosed, new Promise((r) => { const t = setTimeout(r, 2000); if (t && t.unref) t.unref(); })]);
  return Promise.all([ptysDone, capped]).then(() => undefined);
}

module.exports = { withHomeExpanded, register, cleanup, hasActivePtys };
