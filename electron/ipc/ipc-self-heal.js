'use strict';
/**
 * IPC for Akron Doctor (electron/self-heal.js) and Reset settings
 * (electron/settings-reset.js). Registered from ipc-features.js so main.js
 * stays under its line cap. Also schedules the non-blocking startup pass.
 */
const STARTUP_DELAY_MS = 25000; // after runtimes hydrate and the bridges start
const FOLDER_WATCH_MS = 3 * 60 * 1000; // project-folder drive check while running

module.exports = function registerSelfHealIpc(ctx) {
  const {
    app, ipcMain, shell, store, mcp, autoConnectMcp, pluginsDir, secretstore,
    getRuntimes, startRuntimes, broadcast, applyFeatures, oneLine,
  } = ctx;
  let Notification = null;
  try { ({ Notification } = require('electron')); } catch (_) {}
  const selfHeal = require('../self-heal');
  const settingsReset = require('../settings-reset');
  const home = store.DATA_DIR;
  const err = (e) => (typeof oneLine === 'function' ? oneLine(e) : String((e && e.message) || e));
  let doctor = null;
  let running = null;

  function buildDeps() {
    return {
      getRuntimes: () => (typeof getRuntimes === 'function' ? getRuntimes() : null),
      features: () => store.getFeatures(),
      openExternal: (url) => shell.openExternal(url),
      openPath: (p) => shell.openPath(p),
      extBridgeState: () => {
        const eb = require('../extbridge');
        const s = eb._internal.state;
        return { running: !!(s.running && s.server), shared: !!s.shared, port: s.port, locked: !!(eb.browserBotLocked && eb.browserBotLocked()) };
      },
      toolBridgeState: () => require('../tool-bridge')._state(),
      restartExtBridge: () => require('../extbridge').start({}),
      restartToolBridge: () => (typeof startRuntimes === 'function' ? startRuntimes() : null),
      extensionStatus: async () => {
        const st = await require('../extbridge').status();
        return { running: !!st.running, connected: !!st.extensionConnected, version: st.extensionVersion || '', locked: !!st.locked };
      },
      // The same path the app runs at startup and from Settings → Browser Extension.
      repairBrowserExtension: async () => {
        const eb = require('../extbridge');
        if (eb.browserBotLocked && eb.browserBotLocked()) return { ok: false, detail: require('../entitlements').upgradeMessage('browser_bot') }; // Free: never copy the extension out
        const installer = require('../browser-ext-installer');
        try { installer.installExternalExtension(); } catch (_) {}
        const res = installer.launchBrowserWithExtension({}) || {};
        if (res.ok && !res.launched && res.extensionDir) { try { shell.openPath(res.extensionDir); } catch (_) {} }
        return {
          ok: res.ok !== false,
          detail: res.launched
            ? 'Re-registered the extension and reopened ' + (res.browser || 'your browser') + ' with it. Give it a few seconds to connect.'
            : (res.error || 'Re-registered the extension. Open your browser so it can connect; the extension folder was opened in case you load it by hand.'),
        };
      },
      mcpServers: () => [...mcp.servers.entries()].map(([id, e]) => ({ id, name: (e && e.name) || id, exited: !!(e && e.exited) })),
      installedConnectors: () => {
        const out = [];
        // Connectors start lazily with the first turn. Until the app has tried
        // (nothing is connected at all), "not running" is normal, not a fault.
        if (!mcp.servers.size) return out;
        try {
          const { serverIdFor } = require('../connector-runtime');
          const state = pluginsDir.getState();
          for (const id of Object.keys(state.installed || {})) {
            const entry = typeof pluginsDir.getEntry === 'function' ? pluginsDir.getEntry(id) : pluginsDir.get(id);
            if (!entry || entry.type !== 'connector' || entry.builtIn || ['rea', 'gdrive', 'gdocs', 'gsheets', 'gslides'].includes(id)) continue;
            const cfg = (state.config && state.config[id]) || {};
            if (!cfg.connected) continue; // never signed in / configured: nothing to heal
            out.push({ id, name: entry.name || id, serverId: serverIdFor(id) });
          }
        } catch (_) {}
        return out;
      },
      reconnectMcp: async (before) => {
        let error = '';
        for (const s of ((before && before.crashed) || [])) {
          const entry = mcp.servers.get(s.id);
          const raw = entry && entry.rawConfig;
          if (!raw) continue;
          try {
            mcp.disconnect(s.id);
            await mcp.connect({ ...raw, transport: raw.type && raw.url ? raw.type : undefined, name: entry.name, serverId: /^[A-Za-z0-9_]+$/.test(s.id) ? s.id : undefined });
          } catch (e) { error = err(e); }
        }
        try { await require('../connector-runtime').reconnectInstalled(mcp, pluginsDir, secretstore, { waitMs: 20000 }); } catch (e) { error = error || err(e); }
        try { if (typeof autoConnectMcp === 'function') await Promise.race([autoConnectMcp(), new Promise((r) => setTimeout(r, 20000))]); } catch (_) {}
        return { error };
      },
      macPermissions: () => {
        const { systemPreferences } = require('electron');
        let screen = '';
        let accessibility;
        try { screen = systemPreferences.getMediaAccessStatus('screen'); } catch (_) {}
        try { accessibility = !!systemPreferences.isTrustedAccessibilityClient(false); } catch (_) {}
        return { screen, accessibility };
      },
    };
  }

  function getDoctor() {
    if (!doctor) doctor = selfHeal.createDoctor({ home, userData: app.getPath('userData'), deps: buildDeps() });
    return doctor;
  }

  // One run at a time: a click during the startup pass waits for it.
  function serial(fn) {
    const next = (running || Promise.resolve()).catch(() => {}).then(fn);
    running = next;
    return next;
  }

  function announce(res) {
    const fixed = ((res && res.results) || []).filter((r) => r.fixed);
    if (!fixed.length) return;
    const text = 'Akron Doctor fixed ' + fixed.length + ' problem' + (fixed.length === 1 ? '' : 's') + ' automatically: ' + fixed.map((r) => r.title).join(', ') + '. Details in Settings → General.';
    try { broadcast({ type: 'notice', text }); } catch (_) {}
    try { broadcast({ type: 'doctor', fixed: fixed.map((r) => ({ id: r.id, title: r.title, detail: r.fixDetail })) }); } catch (_) {}
  }

  // Problems the doctor found but cannot fix (a drive to reconnect, a permission
  // to grant) are told to the owner too: once when they appear, once when cleared.
  const told = new Map();
  function tellProblems(res) {
    for (const r of ((res && res.results) || [])) {
      if (r.skipped) continue;
      const bad = r.status === 'fail' && !r.fixed; // warnings stay in Settings → General
      const was = told.get(r.id);
      if (bad && was !== r.detail) {
        told.set(r.id, r.detail);
        try { broadcast({ type: 'notice', text: 'Akron Doctor: ' + r.title + ' — ' + r.detail }); } catch (_) {}
        try { if (Notification && Notification.isSupported()) new Notification({ title: 'Akron Doctor: ' + r.title, body: String(r.detail || '').slice(0, 220) }).show(); } catch (_) {}
      } else if (!bad && was) {
        told.delete(r.id);
        try { broadcast({ type: 'notice', text: 'Akron Doctor: ' + r.title + ' is OK again.' }); } catch (_) {}
      }
    }
  }
  const watchFolders = () => serial(() => getDoctor().run({ ids: ['project-folders'], fix: 'none', trigger: 'watch' })).then(tellProblems).catch(() => {});
  try { require('../workspace').onFallback(() => watchFolders()); } catch (_) {}

  ipcMain.handle('autobot:doctorList', () => { try { return getDoctor().list(); } catch (e) { return []; } });
  ipcMain.handle('autobot:doctorStatus', () => { try { return getDoctor().status(); } catch (e) { return { error: err(e) }; } });
  ipcMain.handle('autobot:doctorRun', (_e, opts = {}) => serial(async () => {
    try {
      const o = opts || {};
      // 'all' or one check id: the user clicked. Anything else only reports.
      const known = getDoctor().list().map((c) => c.id);
      const fix = (o.fix === 'all' || known.includes(o.fix)) ? o.fix : 'none';
      return await getDoctor().run({ ids: Array.isArray(o.ids) ? o.ids.map(String) : null, fix, context: { storage: o.storage || null }, trigger: 'manual' });
    } catch (e) { return { ok: false, error: err(e), results: [] }; }
  }));
  ipcMain.handle('autobot:doctorOnError', (_e, text) => serial(async () => {
    try {
      const res = await getDoctor().onError(String(text || '').slice(0, 4000));
      announce(res); tellProblems(res);
      return { ok: true, matched: res.matched || [], fixed: res.fixed || 0 };
    } catch (e) { return { ok: false, error: err(e) }; }
  }));

  ipcMain.handle('autobot:settingsDefaults', () => settingsReset.defaults());
  ipcMain.handle('autobot:settingsBackupList', () => { try { return settingsReset.listBackups(home); } catch (_) { return []; } });
  // Re-hunt 8: a backup snapshots what is on disk (never objects the window sends); a restore or reset that would
  // loosen a safety setting asks in a native box first, and Cancel writes nothing.
  ipcMain.handle('autobot:settingsBackupCreate', (_e, p = {}) => {
    try { return settingsReset.createBackup({ home, reason: (p || {}).reason, section: (p || {}).section }); } catch (e) { return { ok: false, error: err(e) }; }
  });
  ipcMain.handle('autobot:settingsBackupRestore', async (e, p = {}) => {
    try {
      const ic = require('../ipc-confirm');
      const b = settingsReset.readBackup(home, (p || {}).id);
      if (!b) return { ok: false, error: 'That backup no longer exists.' };
      const curF = settingsReset.readFeatures(home);
      const curS = settingsReset.currentSettings(home);
      const loose = [...ic.featureLoosenings(curF, ic.replacementPatch(curF, b.features)), ...ic.loosenings(curS, b.settings)];
      if (loose.length && !(await ic.confirm(e, { lines: loose }))) return { ok: false, declined: true, error: 'Cancelled: nothing was restored.' };
      const res = settingsReset.restoreBackup({ home, id: p.id });
      if (res.ok && typeof applyFeatures === 'function') { try { applyFeatures(store.getFeatures()); } catch (_) {} }
      return res;
    } catch (e2) { return { ok: false, error: err(e2) }; }
  });
  ipcMain.handle('autobot:settingsResetFeatures', async (e, p = {}) => {
    try {
      const ic = require('../ipc-confirm');
      const plan = settingsReset.planReset({ home, keys: Array.isArray((p || {}).keys) ? p.keys : null });
      const loose = plan.changed.length ? ic.featureLoosenings(plan.cur, ic.replacementPatch(plan.cur, plan.next)) : [];
      if (loose.length && !(await ic.confirm(e, { lines: loose }))) return { ok: false, declined: true, error: 'Cancelled: nothing was reset.', features: plan.cur, changed: [] };
      const res = settingsReset.resetFeatures({ home, keys: Array.isArray(p.keys) ? p.keys : null });
      if (res.ok && res.changed.length && typeof applyFeatures === 'function') { try { applyFeatures(res.features); } catch (_) {} }
      return res;
    } catch (e2) { return { ok: false, error: err(e2) }; }
  });

  // Startup pass: auto-safe checks only, off the launch path, rate-limited.
  if (process.env.AKRON_COLD_BOOT_CHECK !== '1' && process.env.AKRON_DISABLE_DOCTOR !== '1' && app && typeof app.whenReady === 'function') {
    app.whenReady().then(() => {
      const t = setTimeout(() => {
        serial(() => getDoctor().autoRun({ trigger: 'startup' })).then((res) => { announce(res); tellProblems(res); }).catch(() => {});
      }, STARTUP_DELAY_MS);
      if (t && typeof t.unref === 'function') t.unref();
      // Housekeeping (like Claude Code's cleanupPeriodDays): age out run records, cap
      // logs, drop replaced CLI copies. At startup, then daily. Retention: features.retentionDays.
      const housekeep = () => {
        let days;
        try { const f = store.getFeatures() || {}; if (f.retentionDays !== undefined) days = Number(f.retentionDays); } catch (_) {}
        return require('../housekeeping').run({
          home,
          userData: app.getPath('userData'),
          retentionDays: days,
          worktreeDir: require('os').tmpdir(), // worker worktrees: 25 / 50 GB caps
          freeBytes: selfHeal.freeBytes,
          clearCaches: async () => { try { await require('electron').session.defaultSession.clearCache(); } catch (_) {} },
        }).then((r) => {
          try { require('../debug-logger').record('info', 'housekeeping', 'run', 'freed ' + Math.round(r.freed / 1048576) + ' MB: ' + r.items.map((i) => i.label).join(', ')); } catch (_) {}
        }).catch(() => {});
      };
      const hk = setTimeout(housekeep, STARTUP_DELAY_MS + 30000);
      if (hk && typeof hk.unref === 'function') hk.unref();
      const hkDaily = setInterval(housekeep, 24 * 60 * 60 * 1000);
      if (hkDaily && typeof hkDaily.unref === 'function') hkDaily.unref();
      // A drive can be unplugged while Akron runs: re-check the folders every few minutes.
      const w = setInterval(watchFolders, FOLDER_WATCH_MS);
      if (w && typeof w.unref === 'function') w.unref();
    }).catch(() => {});
  }

  return { getDoctor };
};
