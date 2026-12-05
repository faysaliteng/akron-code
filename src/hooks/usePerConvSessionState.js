import { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import {
  DRAFT_CONV_KEY,
  resolveConvSessionConfig,
  updateConvSessionConfig,
  buildEffectiveOrchestratorForSession,
} from '../utils/sessionModelState.js';
import { ORCH_SETUP_NOTICE, hasConfiguredOrchestratorModels } from '../utils/tutorialPresets.js';
import { extractPersistedSettings, mergeBootSettings, reconcileBootProvider, syncProviderForOrchestratorToggle, mergeBootUiState } from '../utils/settingsPersistence.js';
import { DEFAULT_APPEARANCE_SETTINGS, UI_DESIGN_PREFS_KEY } from '../components/settings/ExtendedSettingsPanels.jsx';
import { DEFAULT_PROVIDER, PRESETS, loadJSON, saveJSON } from '../utils/appHelpers.jsx';
import { hydrateProvider } from '../providerhydrate.mjs';
import { normBase } from '../providerstatus-ui.mjs';
import { normalizeTypography } from '../typography.js';
import { writtenPaths, newProjectFolder } from '../utils/workFolder.js';

export function usePerConvSessionState({
  activeId,
  activeIdRef,
  convs,
  convsRef,
  provider,
  setProvider,
  providerRef,
  orchestrator,
  orchRef,
  saveOrchestrator,
  swarmEnabled,
  swarmRef,
  cwd,
  setCwd,
  cwdRef,
  settingsAdopted,
  setNotice,
  setSettingsInitialSection,
  setShowSettings,
}) {
  const [sessionConfigs, setSessionConfigs] = useState(() => loadJSON('autobot:sessionConfigs', {}));
  const sessionConfigsRef = useRef(sessionConfigs);
  sessionConfigsRef.current = sessionConfigs;
  const [cwdByConv, setCwdByConv] = useState({});
  const cwdByConvRef = useRef(cwdByConv);
  cwdByConvRef.current = cwdByConv;

  useEffect(() => {
    if (!settingsAdopted) return;
    saveJSON('autobot:sessionConfigs', sessionConfigs);
  }, [sessionConfigs, settingsAdopted]);

  const getSessionBundle = useCallback((cid) => {
    const defaults = {
      provider: providerRef.current,
      orchestrator: orchRef.current,
      swarmEnabled: swarmRef.current,
    };
    const cfg = resolveConvSessionConfig({
      convId: cid || null,
      sessionConfigs: sessionConfigsRef.current,
      convs: convsRef.current,
      defaults,
    });
    return {
      cfg,
      provider: cfg.provider || providerRef.current,
      orchestrator: buildEffectiveOrchestratorForSession(orchRef.current, cfg),
      swarmEnabled: typeof cfg.swarmEnabled === 'boolean' ? cfg.swarmEnabled : swarmRef.current,
    };
  }, [providerRef, orchRef, swarmRef, convsRef]);

  const activeSessionBundle = useMemo(() => {
    const defaults = { provider, orchestrator, swarmEnabled };
    const cfg = resolveConvSessionConfig({
      convId: activeId || null,
      sessionConfigs,
      convs,
      defaults,
    });
    return {
      cfg,
      provider: cfg.provider || provider,
      orchestrator: buildEffectiveOrchestratorForSession(orchestrator, cfg),
      swarmEnabled: typeof cfg.swarmEnabled === 'boolean' ? cfg.swarmEnabled : swarmEnabled,
    };
  }, [activeId, sessionConfigs, convs, provider, orchestrator, swarmEnabled]);

  const activeProvider = activeSessionBundle.provider;
  const activeOrchestrator = activeSessionBundle.orchestrator;
  const activeSwarmEnabled = activeSessionBundle.swarmEnabled;
  const activeCwd = (activeId && cwdByConv[activeId]) || activeSessionBundle.cfg.cwd || cwd;
  const reasoningLevel = activeProvider.reasoningLevel || 'auto';

  const setSessionProvider = useCallback((nextOrFn, targetConvId = activeIdRef.current) => {
    const cid = targetConvId || null;
    const defaults = { provider: providerRef.current, orchestrator: orchRef.current, swarmEnabled: swarmRef.current };
    setSessionConfigs((prev) => {
      const updated = updateConvSessionConfig(prev, cid, (cur) => {
        const nextProv = typeof nextOrFn === 'function' ? nextOrFn(cur.provider) : nextOrFn;
        return { ...cur, provider: nextProv };
      }, defaults);
      sessionConfigsRef.current = updated;
      return updated;
    });
  }, [activeIdRef, providerRef, orchRef, swarmRef]);

  const setReasoningLevel = useCallback((lv) => {
    setSessionProvider((p) => ({ ...p, reasoningLevel: lv }));
  }, [setSessionProvider]);

  const setSessionSwarmEnabled = useCallback((nextOrFn, targetConvId = activeIdRef.current) => {
    const cid = targetConvId || null;
    const defaults = { provider: providerRef.current, orchestrator: orchRef.current, swarmEnabled: swarmRef.current };
    setSessionConfigs((prev) => {
      const updated = updateConvSessionConfig(prev, cid, (cur) => {
        const nextVal = typeof nextOrFn === 'function' ? nextOrFn(cur.swarmEnabled) : nextOrFn;
        return { ...cur, swarmEnabled: Boolean(nextVal) };
      }, defaults);
      sessionConfigsRef.current = updated;
      return updated;
    });
  }, [activeIdRef, providerRef, orchRef, swarmRef]);

  const setSessionCwd = useCallback((nextOrFn, targetConvId = activeIdRef.current) => {
    const cid = targetConvId || null;
    const prevDir = (cid && cwdByConvRef.current[cid]) || cwdRef.current || '';
    const dir = typeof nextOrFn === 'function' ? nextOrFn(prevDir) : nextOrFn;
    if (typeof dir !== 'string') return;
    if (cid && dir && pinnedFolders[cid] && pinnedFolders[cid] !== dir) delete pinnedFolders[cid]; // the user picked another folder: theirs wins
    if (cid) {
      setCwdByConv((m) => (m[cid] === dir ? m : { ...m, [cid]: dir }));
      saveJSON('autobot:workspace:' + cid, dir);
      if (dir) { try { window.autobot.setWorkspace?.(cid, dir); } catch (_) {} }
    } else {
      const defaults = { provider: providerRef.current, orchestrator: orchRef.current, swarmEnabled: swarmRef.current };
      setSessionConfigs((prev) => {
        const updated = updateConvSessionConfig(prev, null, { cwd: dir }, defaults);
        sessionConfigsRef.current = updated;
        return updated;
      });
    }
    if (!cid || cid === activeIdRef.current) setCwd(dir);
  }, [activeIdRef, cwdRef, providerRef, orchRef, swarmRef, setCwd]);

  const saveSessionOrchestrator = useCallback((nextOrFn, opts = {}, targetConvId = activeIdRef.current) => {
    const cid = targetConvId || null;
    const defaults = { provider: providerRef.current, orchestrator: orchRef.current, swarmEnabled: swarmRef.current };
    const curCfg = resolveConvSessionConfig({ convId: cid, sessionConfigs: sessionConfigsRef.current, convs: convsRef.current, defaults });
    const prev = buildEffectiveOrchestratorForSession(orchRef.current, curCfg);
    const next = typeof nextOrFn === 'function' ? nextOrFn(prev) : nextOrFn;
    if (!next || typeof next !== 'object') return;
    if (!prev?.enabled && next.enabled && !(opts && opts.allowUnconfigured) && !hasConfiguredOrchestratorModels(next)) {
      setNotice(ORCH_SETUP_NOTICE);
      setSettingsInitialSection('orchestrator');
      setShowSettings(true);
      return;
    }
    setSessionConfigs((prevMap) => {
      const updated = updateConvSessionConfig(prevMap, cid, (cur) => {
        const curEff = buildEffectiveOrchestratorForSession(orchRef.current, cur);
        const patch = {
          ...cur,
          orchEnabled: Boolean(next.enabled),
          orchActiveIndex: typeof next.activeIndex === 'number' ? next.activeIndex : cur.orchActiveIndex,
          executorModel: typeof next.executorModel === 'string' ? next.executorModel : cur.executorModel,
        };
        if (!curEff?.enabled && next.enabled && !(opts && opts.keepSwarmState)) patch.swarmEnabled = true;
        if (!(opts && opts.skipProviderSync) && Boolean(next.enabled) !== Boolean(curEff && curEff.enabled)) {
          patch.provider = syncProviderForOrchestratorToggle(cur.provider, next, curEff);
        }
        return patch;
      }, defaults);
      sessionConfigsRef.current = updated;
      return updated;
    });
  }, [activeIdRef, providerRef, orchRef, swarmRef, convsRef, setNotice, setSettingsInitialSection, setShowSettings]);

  const setProviderFromSettings = useCallback((nextOrFn) => {
    setProvider(nextOrFn);
    setSessionProvider(nextOrFn, activeIdRef.current);
  }, [setProvider, setSessionProvider, activeIdRef]);

  const saveOrchestratorFromSettings = useCallback((nextOrFn, opts = {}) => {
    const prevGlobal = orchRef.current;
    const nextGlobal = typeof nextOrFn === 'function' ? nextOrFn(prevGlobal) : nextOrFn;
    saveOrchestrator(nextGlobal, opts);
    if (!nextGlobal || typeof nextGlobal !== 'object') return;
    const activeCid = activeIdRef.current;
    if (!activeCid && !sessionConfigsRef.current[DRAFT_CONV_KEY]) return;
    saveSessionOrchestrator((curOrch) => ({
      ...nextGlobal,
      enabled: Boolean(nextGlobal.enabled) !== Boolean(prevGlobal && prevGlobal.enabled) ? Boolean(nextGlobal.enabled) : curOrch.enabled,
      activeIndex: typeof nextGlobal.activeIndex === 'number' ? nextGlobal.activeIndex : curOrch.activeIndex,
      executorModel: typeof nextGlobal.executorModel === 'string' ? nextGlobal.executorModel : curOrch.executorModel,
    }), opts, activeCid);
  }, [orchRef, activeIdRef, saveOrchestrator, saveSessionOrchestrator]);

  const promoteDraftSessionConfig = useCallback((convId, cfg) => {
    const defaults = { provider: providerRef.current, orchestrator: orchRef.current, swarmEnabled: swarmRef.current };
    setSessionConfigs((prev) => {
      const withConv = updateConvSessionConfig(prev, convId, cfg, defaults);
      const { [DRAFT_CONV_KEY]: _dropDraft, ...rest } = withConv;
      sessionConfigsRef.current = rest;
      return rest;
    });
  }, [providerRef, orchRef, swarmRef]);

  // A new chat starts from the chat the user was just in (model, routing mode,
  // orchestrator row, Swarm), like Claude's New chat. Without a seed it fell
  // back to the oldest saved global default, which can be a model whose
  // account has since run out of credit. The project folder is not copied.
  const resetDraftSessionConfig = useCallback((autoRoutingForNew, seedCfg = null) => {
    setSessionConfigs((prev) => {
      const defaults = { provider: providerRef.current, orchestrator: orchRef.current, swarmEnabled: swarmRef.current };
      const { [DRAFT_CONV_KEY]: _old, ...rest } = prev || {};
      let nextMap = rest;
      if (seedCfg && typeof seedCfg === 'object' && seedCfg.provider) {
        nextMap = updateConvSessionConfig(nextMap, null, {
          provider: { ...seedCfg.provider },
          orchEnabled: Boolean(seedCfg.orchEnabled),
          orchActiveIndex: seedCfg.orchActiveIndex,
          executorModel: seedCfg.executorModel,
          swarmEnabled: Boolean(seedCfg.swarmEnabled),
        }, defaults);
      }
      if (autoRoutingForNew) {
        const base = (seedCfg && seedCfg.provider) || providerRef.current;
        nextMap = updateConvSessionConfig(nextMap, null, { provider: { ...base, routingMode: 'auto' }, orchEnabled: false }, defaults);
      }
      sessionConfigsRef.current = nextMap;
      return nextMap;
    });
  }, [providerRef, orchRef, swarmRef]);

  // Fork / Split: the copy keeps the source chat's model, routing, Swarm and
  // project folder instead of falling back to global defaults and a new folder.
  const cloneSessionConfig = useCallback((srcId, dstId) => {
    if (!srcId || !dstId) return;
    const defaults = { provider: providerRef.current, orchestrator: orchRef.current, swarmEnabled: swarmRef.current };
    const src = resolveConvSessionConfig({ convId: srcId, sessionConfigs: sessionConfigsRef.current, convs: convsRef.current, defaults });
    setSessionConfigs((prev) => {
      const updated = updateConvSessionConfig(prev, dstId, { ...src, provider: { ...src.provider } }, defaults);
      sessionConfigsRef.current = updated;
      return updated;
    });
    const dir = cwdByConvRef.current[srcId] || src.cwd || '';
    if (dir) {
      setCwdByConv((m) => ({ ...m, [dstId]: dir }));
      saveJSON('autobot:workspace:' + dstId, dir);
      try { window.autobot.setWorkspace?.(dstId, dir); } catch (_) {}
    }
  }, [providerRef, orchRef, swarmRef, convsRef]);

  return {
    cloneSessionConfig,
    cwdByConv,
    cwdByConvRef,
    getSessionBundle,
    activeProvider,
    activeOrchestrator,
    activeSwarmEnabled,
    activeCwd,
    reasoningLevel,
    setSessionProvider,
    setReasoningLevel,
    setSessionSwarmEnabled,
    setSessionCwd,
    saveSessionOrchestrator,
    setProviderFromSettings,
    saveOrchestratorFromSettings,
    promoteDraftSessionConfig,
    resetDraftSessionConfig,
  };
}

export function useSettingsBootSync({
  activeId,
  activeProvider,
  activeOrchestrator,
  saveSessionOrchestrator,
  provider,
  setProvider,
  providerKeys,
  setProviderKeys,
  settings,
  setSettings,
  setOrchestrator,
  orchRef,
  setFeatures,
  featRef,
  permissions,
  setPermissions,
  swarmEnabled,
  setSwarmEnabled,
  webSearch,
  setWebSearch,
  styleId,
  setStyleId,
  sidebarCollapsed,
  setSidebarCollapsed,
  workbenchMode,
  setWorkbenchMode,
  projects,
  setProjects,
  activeProject,
  setActiveProject,
  account,
  settingsAdopted,
  setSettingsAdopted,
  applyTypographyToDocument,
}) {
  useEffect(() => { if (settingsAdopted) saveJSON('autobot:provider', { ...provider, _updatedAt: Date.now() }); }, [provider, settingsAdopted]);
  useEffect(() => { if (settingsAdopted) saveJSON('autobot:providerKeys', providerKeys); }, [providerKeys, settingsAdopted]);
  const bootRef = useRef(null);
  if (bootRef.current === null) {
    const hasKey = (k) => { try { return typeof localStorage !== 'undefined' && localStorage.getItem(k) !== null; } catch (_) { return false; } };
    const bootSettings = loadJSON('autobot:settings', null);
    bootRef.current = {
      own: loadJSON('autobot:provider', null),
      hasOwn: hasKey('autobot:provider'),
      keys: loadJSON('autobot:providerKeys', {}),
      rawSettings: bootSettings,
      hasSettings: hasKey('autobot:settings'),
      designPrefs: loadJSON(UI_DESIGN_PREFS_KEY, {}),
      uiTimestamps: loadJSON('autobot:uiTimestamps', {}),
      hasUi: { permissions: hasKey('autobot:permissions'), swarmEnabled: hasKey('autobot:swarmEnabled'), webSearch: hasKey('autobot:webSearch'), styleId: hasKey('autobot:styleId'), sidebarCollapsed: hasKey('autobot:sidebarCollapsed'), workbenchMode: hasKey('autobot:workbenchMode'), projects: hasKey('autobot:projects'), activeProject: hasKey('autobot:activeProject') },
    };
  }
  const hydrateAckRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      Promise.resolve(window.autobot.getSettings?.()).catch(() => null),
      Promise.resolve(window.autobot.getOrchestrator?.()).catch(() => null),
      Promise.resolve(window.autobot.getFeatures?.()).catch(() => null),
    ]).then(([s, diskOrch, diskFeat]) => {
      if (cancelled) return;
      if (diskOrch && typeof diskOrch === 'object') {
        orchRef.current = diskOrch;
        setOrchestrator(diskOrch);
        saveJSON('autobot:orchestrator', diskOrch);
      }
      if (diskFeat && typeof diskFeat === 'object') {
        featRef.current = diskFeat;
        setFeatures(diskFeat);
        saveJSON('autobot:features', diskFeat);
      }
      const boot = bootRef.current || {};
      if (s && typeof s === 'object') {
        const nextSet = mergeBootSettings({ localSettings: boot.rawSettings, hasLocalSettings: boot.hasSettings, designPrefs: boot.designPrefs, diskSettings: s, defaultAppearance: DEFAULT_APPEARANCE_SETTINGS, normalizeTypography });
        setSettings(nextSet);
        const provRes = reconcileBootProvider({ localProvider: boot.own, hasLocalProvider: boot.hasOwn, localKeys: boot.keys, diskProvider: s.provider || null, diskKeys: s.providerKeys || {}, diskOrchestrator: diskOrch, defaultProvider: DEFAULT_PROVIDER, presets: PRESETS, hydrateProviderFn: hydrateProvider });
        if (provRes.adoptedFromDisk || provRes.healedRoutingMode) {
          setProvider(provRes.provider);
          saveJSON('autobot:provider', provRes.provider);
          if (provRes.healedRoutingMode) {
            try { window.autobot.setSettings?.({ provider: { ...provRes.provider, _updatedAt: Date.now() } }); } catch (_) {}
          }
        }
        if (provRes.providerKeys && Object.keys(provRes.providerKeys).length) {
          setProviderKeys(provRes.providerKeys);
          saveJSON('autobot:providerKeys', provRes.providerKeys);
        }
        const ui = mergeBootUiState({
          localUiState: { permissions, swarmEnabled, webSearch, styleId, sidebarCollapsed, workbenchMode, projects, activeProject, _timestamps: boot.uiTimestamps },
          hasLocalKeyMap: boot.hasUi,
          diskUiState: s.uiState || null,
        });
        if (ui.permissions !== undefined && ui.permissions !== permissions) setPermissions(ui.permissions);
        if (ui.swarmEnabled !== undefined && Boolean(ui.swarmEnabled) !== Boolean(swarmEnabled)) setSwarmEnabled(Boolean(ui.swarmEnabled));
        if (ui.webSearch !== undefined && Boolean(ui.webSearch) !== Boolean(webSearch)) setWebSearch(Boolean(ui.webSearch));
        if (ui.styleId !== undefined && ui.styleId !== styleId) setStyleId(ui.styleId);
        if (ui.sidebarCollapsed !== undefined && Boolean(ui.sidebarCollapsed) !== Boolean(sidebarCollapsed)) setSidebarCollapsed(Boolean(ui.sidebarCollapsed));
        if (ui.workbenchMode !== undefined && ui.workbenchMode !== workbenchMode) setWorkbenchMode(ui.workbenchMode);
        if (Array.isArray(ui.projects)) setProjects(ui.projects);
        if (ui.activeProject !== undefined) setActiveProject(ui.activeProject);
      } else if (diskOrch && diskOrch.enabled === true && (!boot.own?.routingMode || boot.own?.routingMode === 'direct')) {
        setProvider((v) => ({ ...v, routingMode: 'orchestrator' }));
      }
      hydrateAckRef.current = 1;
    }).catch(() => {}).finally(() => { if (!cancelled) setSettingsAdopted(true); });
    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!settingsAdopted) return;
    if (hydrateAckRef.current === 1) { hydrateAckRef.current = 2; return; }
    try { window.autobot.setSettings?.({ provider: { ...provider, _updatedAt: Date.now() }, providerKeys }); } catch (_) {}
  }, [provider, providerKeys, settingsAdopted]);
  useEffect(() => {
    if (!settingsAdopted) return;
    if (activeProvider && (activeProvider.routingMode === 'direct' || activeProvider.routingMode === 'auto')) return;
    if (!activeOrchestrator || !activeOrchestrator.enabled || !Array.isArray(activeOrchestrator.providers) || !activeOrchestrator.providers.length) return;
    const selModel = String((activeProvider && activeProvider.model) || '').trim().toLowerCase();
    const selOauth = String((activeProvider && activeProvider.oauthProvider) || '').trim().toLowerCase();
    const selBase = normBase((activeProvider && activeProvider.baseURL) || '').toLowerCase();
    if (!selModel) return;
    const idx = activeOrchestrator.providers.findIndex((p) => {
      if (!p) return false;
      if (String(p.model || '').trim().toLowerCase() !== selModel) return false;
      if (selOauth) return String(p.oauthProvider || '').trim().toLowerCase() === selOauth;
      if (selBase) return normBase(p.baseURL || '').toLowerCase() === selBase;
      return true;
    });
    if (idx >= 0 && idx !== activeOrchestrator.activeIndex) {
      saveSessionOrchestrator({ ...activeOrchestrator, activeIndex: idx });
    }
  }, [activeId, activeProvider.model, activeProvider.oauthProvider, activeProvider.baseURL, settingsAdopted]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    applyTypographyToDocument(settings.typography);
    if (!settingsAdopted) return;
    const ts = Date.now();
    const persisted = { ...extractPersistedSettings(settings), _updatedAt: ts };
    saveJSON('autobot:settings', persisted);
    try { window.autobot.setSettings?.({ theme: persisted.theme, launchAtLogin: !!persisted.launchAtLogin, typography: persisted.typography, preventSleep: !!persisted.preventSleep, keepInTray: !!persisted.keepInTray, uiSettings: persisted }); } catch (_) {}
  }, [settings, settingsAdopted]);
  useEffect(() => { saveJSON('autobot:account', account); }, [account]);
  useEffect(() => {
    if (!settingsAdopted) return;
    const now = Date.now();
    const uiState = { permissions, swarmEnabled, webSearch, styleId, sidebarCollapsed, workbenchMode, projects, activeProject, _updatedAt: now };
    saveJSON('autobot:projects', projects);
    saveJSON('autobot:activeProject', activeProject);
    saveJSON('autobot:permissions', permissions);
    saveJSON('autobot:swarmEnabled', swarmEnabled);
    saveJSON('autobot:webSearch', webSearch);
    saveJSON('autobot:styleId', styleId);
    saveJSON('autobot:sidebarCollapsed', sidebarCollapsed);
    saveJSON('autobot:workbenchMode', workbenchMode);
    saveJSON('autobot:uiTimestamps', { permissions: now, swarmEnabled: now, webSearch: now, styleId: now, sidebarCollapsed: now, workbenchMode: now, projects: now, activeProject: now });
    try { window.autobot.setSettings?.({ uiState }); } catch (_) {}
  }, [permissions, swarmEnabled, webSearch, styleId, sidebarCollapsed, workbenchMode, projects, activeProject, settingsAdopted]);
}

// Folders the guard below worked out from a conversation's own files. A saved
// value that arrives late (the app answers "which folder?" a moment after the
// guard has corrected it) must not put the wrong folder back: the caller asks
// here first. Cleared as soon as the user picks a folder themselves.
const pinnedFolders = {};
export function pinnedFolder(convId) { return (convId && pinnedFolders[convId]) || ''; }

export { writtenPaths, newProjectFolder };

/**
 * The IDE, the Environment tab and the composer show a conversation's folder.
 * If the conversation wrote its files somewhere else (an older run in a folder
 * named in the prompt, an agent that changed directory), that folder is wrong
 * and the IDE looks empty. This puts it right from the evidence: the files the
 * conversation wrote. A folder the user then picks by hand is never overridden.
 */
export function useWorkFolderGuard(convId, messages, cwd, setSessionCwd, busy) {
  const corrected = useRef({});
  const movedInto = useRef({});
  const count = Array.isArray(messages) ? messages.length : 0;
  useEffect(() => {
    if (!convId || busy || !window.autobot || !window.autobot.inferWorkspace) return undefined;
    const paths = writtenPaths(messages);
    if (!paths.length) return undefined;
    const norm = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (norm && paths.some((p) => p.replace(/\\/g, '/').startsWith(norm + '/'))) {
      // The folder holds its files. If the latest turn started a new project in a
      // subfolder, the IDE moves into it, once per turn.
      const np = newProjectFolder(messages, cwd);
      const key = np ? convId + ':' + np.turn : '';
      if (np && !movedInto.current[key]) {
        movedInto.current[key] = true;
        pinnedFolders[convId] = np.dir;
        setSessionCwd(np.dir, convId);
      }
      return undefined;
    }
    // After a correction, only the same wrong folder coming back is undone (a
    // saved value re-applied a moment later did exactly that and the fix was
    // lost). Any other folder is the user's own choice and is left alone.
    const prev = corrected.current[convId];
    if (prev && (cwd !== prev.from || prev.n >= 5)) return undefined;
    let alive = true;
    window.autobot.inferWorkspace(paths.slice(-60)).then((dir) => {
      if (!alive || !dir || dir === cwd) return;
      corrected.current[convId] = { from: cwd, to: dir, n: (prev ? prev.n : 0) + 1 };
      pinnedFolders[convId] = dir;
      setSessionCwd(dir, convId);
    }).catch(() => {});
    return () => { alive = false; };
  }, [convId, busy, cwd, count]); // eslint-disable-line react-hooks/exhaustive-deps
}
