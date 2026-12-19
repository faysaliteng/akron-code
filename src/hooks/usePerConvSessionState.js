import { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import {
  DRAFT_CONV_KEY,
  resolveConvSessionConfig,
  updateConvSessionConfig,
  buildEffectiveOrchestratorForSession,
} from '../utils/sessionModelState.js';
import { ORCH_SETUP_NOTICE, hasConfiguredOrchestratorModels } from '../utils/tutorialPresets.js';
import { extractPersistedSettings, mergeBootSettings, reconcileBootProvider, syncProviderForOrchestratorToggle, mergeBootUiState, changedKeysSince, foreignSettingsChanges } from '../utils/settingsPersistence.js';
import { DEFAULT_APPEARANCE_SETTINGS, UI_DESIGN_PREFS_KEY } from '../components/settings/ExtendedSettingsPanels.jsx';
import { DEFAULT_PROVIDER, PRESETS, loadJSON, saveJSON } from '../utils/appHelpers.jsx';
import { hydrateProvider } from '../providerhydrate.mjs';
import { normBase } from '../providerstatus-ui.mjs';
import { normalizeTypography } from '../typography.js';
import { adoptSyncedSettings } from '../utils/r2-guards.js';
import { maskSecrets, maskKeyMap, migrateLegacyKeys } from '../utils/providerKeyMask.js';
import { writtenPaths, newProjectFolder } from '../utils/workFolder.js';


const UNSAFE_PART_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PROVIDER_SECRET_FIELDS = ['apiKey', 'accessToken', 'refreshToken'];

/**
 * Hunt 41: what this window sends main after a provider / key-map change: only the fields and endpoints it
 * changed since its last send (null when nothing changed). `lastProv` / `lastKeys` null = everything.
 * A changed key always travels with its base URL, since main resolves keys by endpoint. An endpoint this
 * window removed from its key map is sent as null (main deletes it); endpoints it never had are left alone.
 */
export function providerSavePatch(lastProv, prov, lastKeys, keys) {
  const out = {};
  const cur = prov && typeof prov === 'object' ? prov : {};
  const changed = changedKeysSince(lastProv, cur);
  if (changed) {
    if (PROVIDER_SECRET_FIELDS.some((f) => f in changed) && cur.baseURL !== undefined) changed.baseURL = cur.baseURL;
    // Hunt 42 fix: a new endpoint always takes its own key and tokens with it. Keys under 12 characters all mask to
    // a bare "••••", so A's "lm-studio" and B's "ollama" compared equal and main kept A's key for B. undefined
    // (no key on B) deletes the stored one in main's per-field merge.
    if ('baseURL' in changed) for (const f of PROVIDER_SECRET_FIELDS) changed[f] = cur[f];
    out.provider = { ...changed, _updatedAt: Date.now() };
  }
  const km = keys && typeof keys === 'object' ? keys : {};
  const kd = {};
  for (const [ep, v] of Object.entries(km)) if (!lastKeys || lastKeys[ep] !== v) kd[ep] = v;
  if (lastKeys) for (const ep of Object.keys(lastKeys)) if (!(ep in km)) kd[ep] = null;
  if (Object.keys(kd).length) out.providerKeys = kd;
  return Object.keys(out).length ? out : null;
}

/**
 * `cur` with the saved fields of `part` (another window's save, as main broadcast it) applied; the same
 * object when nothing differs. undefined removes a field; null too when `nullDeletes` (the key map).
 */
export function applySavedPart(cur, part, { nullDeletes = false } = {}) {
  if (!part || typeof part !== 'object') return cur;
  const base = cur && typeof cur === 'object' ? cur : {};
  let out = null;
  for (const [k, v] of Object.entries(part)) {
    if (k === '_updatedAt' || UNSAFE_PART_KEYS.has(k)) continue;
    if (v === undefined || (nullDeletes && v === null)) {
      if (k in base) { if (!out) out = { ...base }; delete out[k]; }
      continue;
    }
    if (JSON.stringify(base[k]) === JSON.stringify(v)) continue;
    if (!out) out = { ...base };
    out[k] = v;
  }
  return out || cur;
}

/** After main refused a key typed after its mask: the stored (masked) values to show again. */
export function rejectedKeyRestore(res) {
  const back = {};
  for (const path of (res && Array.isArray(res.keyRejected) ? res.keyRejected : [])) {
    const s = String(path || '');
    const dot = s.indexOf('.');
    if (dot < 0) continue;
    const head = s.slice(0, dot);
    const rest = s.slice(dot + 1);
    if (head === 'provider' && PROVIDER_SECRET_FIELDS.includes(rest)) {
      back.provider = { ...(back.provider || {}), [rest]: (res.provider && typeof res.provider[rest] === 'string') ? res.provider[rest] : '' };
    } else if (head === 'providerKeys' && rest) {
      const v = res.providerKeys && typeof res.providerKeys[rest] === 'string' ? res.providerKeys[rest] : null;
      back.providerKeys = { ...(back.providerKeys || {}), [rest]: v };
    }
  }
  return back;
}

// A key the user typed (provider row, key field, session pick) is masked in memory once no text field has
// focus: by then the settings save has sent it to main, and every IPC call that needs it is resolved by
// endpoint in main (electron/key-boundary.js). Checked again every 1.5 s while a field is focused.
export function useMaskTypedKeys(value, setValue, enabled, maskFn = maskSecrets) {
  useEffect(() => {
    if (!enabled || !value || typeof value !== 'object' || maskFn(value) === value) return undefined;
    let timer = null;
    const tick = () => {
      const el = typeof document !== 'undefined' ? document.activeElement : null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) { timer = setTimeout(tick, 1500); return; }
      setValue((cur) => maskFn(cur));
    };
    timer = setTimeout(tick, 1500);
    return () => clearTimeout(timer);
  }, [value, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
}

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
  useMaskTypedKeys(sessionConfigs, setSessionConfigs, settingsAdopted);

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
  // Provider keys are not kept in localStorage any more (providerKeyMask.js): main's secret store holds them.
  // A key typed in Settings is the one full key the window holds; once the field is left it is masked here
  // too (the settings save below has already sent it to main).
  useMaskTypedKeys(provider, setProvider, settingsAdopted);
  useMaskTypedKeys(providerKeys, setProviderKeys, settingsAdopted, maskKeyMap);
  const bootRef = useRef(null);
  if (bootRef.current === null) {
    const hasKey = (k) => { try { return typeof localStorage !== 'undefined' && localStorage.getItem(k) !== null; } catch (_) { return false; } };
    const bootSettings = loadJSON('autobot:settings', null);
    bootRef.current = {
      own: loadJSON('autobot:provider', null),
      hasOwn: hasKey('autobot:provider'),
      keys: {}, // older builds kept keys here; they are moved to main once (migrateLegacyKeys) and deleted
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
    ]).then(async ([s, diskOrch, diskFeat]) => {
      if (cancelled) return;
      // Keys an older build left in localStorage go to main first (only endpoints main has no key for).
      if (s && typeof s === 'object') {
        try {
          const mig = await migrateLegacyKeys({ storage: typeof localStorage !== 'undefined' ? localStorage : null, diskKeys: s.providerKeys || {}, setSettings: window.autobot.setSettings });
          s = { ...s, providerKeys: mig.providerKeys };
        } catch (_) { /* tried again next start; nothing was deleted */ }
        if (cancelled) return;
      }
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
          setProviderKeys(maskKeyMap(provRes.providerKeys));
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
  // Hunt 41: only the provider fields and key-map endpoints this window changed go to main (main merges them
  // per field / per endpoint), so a window with stale copies never overwrites another window's newer ones.
  const lastSentProviderRef = useRef(null);
  const lastSentKeysRef = useRef(null);
  useEffect(() => {
    if (!settingsAdopted) return;
    if (hydrateAckRef.current === 1) {
      hydrateAckRef.current = 2;
      lastSentProviderRef.current = { ...(provider || {}) };
      lastSentKeysRef.current = { ...(providerKeys || {}) };
      return;
    }
    const patch = providerSavePatch(lastSentProviderRef.current, provider, lastSentKeysRef.current, providerKeys);
    lastSentProviderRef.current = { ...(provider || {}) };
    lastSentKeysRef.current = { ...(providerKeys || {}) };
    if (!patch) return;
    try {
      Promise.resolve(window.autobot.setSettings?.(patch)).then((res) => {
        // Main refused a key typed after its mask: show the stored key again instead of keeping the refused text.
        if (!res || !Array.isArray(res.keyRejected) || !res.keyRejected.length) return;
        const back = rejectedKeyRestore(res);
        if (back.provider) { setProvider((p) => applySavedPart(p, back.provider)); lastSentProviderRef.current = applySavedPart(lastSentProviderRef.current, back.provider); }
        if (back.providerKeys) { setProviderKeys((m) => applySavedPart(m, back.providerKeys, { nullDeletes: true })); lastSentKeysRef.current = applySavedPart(lastSentKeysRef.current, back.providerKeys, { nullDeletes: true }); }
      }).catch(() => {});
    } catch (_) {}
  }, [provider, providerKeys, settingsAdopted]); // eslint-disable-line react-hooks/exhaustive-deps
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
  // Only the keys this window changed go to main (another window's newer values stay).
  const lastSentUiRef = useRef(null);
  const lastSentStateRef = useRef(null);
  useEffect(() => {
    applyTypographyToDocument(settings.typography);
    if (!settingsAdopted) return;
    const ts = Date.now();
    const full = extractPersistedSettings(settings);
    delete full._updatedAt;
    const changed = changedKeysSince(lastSentUiRef.current, full);
    lastSentUiRef.current = full;
    if (!changed) return;
    saveJSON('autobot:settings', { ...full, _updatedAt: ts });
    const patch = { uiSettings: { ...changed, _updatedAt: ts } };
    for (const k of ['theme', 'typography']) if (k in changed) patch[k] = changed[k];
    for (const k of ['launchAtLogin', 'preventSleep', 'keepInTray']) if (k in changed) patch[k] = !!changed[k];
    try { window.autobot.setSettings?.(patch); } catch (_) {}
  }, [settings, settingsAdopted]);
  // Another window saved settings or UI state (localStorage is shared): adopt them, or this
  // window's next save would show and keep the old values.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return undefined;
    const stateSetters = { 'autobot:permissions': ['permissions', setPermissions], 'autobot:swarmEnabled': ['swarmEnabled', setSwarmEnabled], 'autobot:webSearch': ['webSearch', setWebSearch], 'autobot:styleId': ['styleId', setStyleId], 'autobot:workbenchMode': ['workbenchMode', setWorkbenchMode], 'autobot:projects': ['projects', setProjects] };
    const onStorage = (ev) => {
      if (!ev || !ev.key || ev.newValue == null) return;
      if (ev.key === 'autobot:settings') {
        setSettings((prev) => {
          const diff = foreignSettingsChanges(prev, ev.newValue);
          if (!diff) return prev;
          if (diff.typography) diff.typography = normalizeTypography(diff.typography);
          lastSentUiRef.current = { ...(lastSentUiRef.current || {}), ...diff };
          return { ...prev, ...diff };
        });
        return;
      }
      const hit = stateSetters[ev.key];
      if (!hit) return;
      let val; try { val = JSON.parse(ev.newValue); } catch (_) { return; }
      const [name, set] = hit;
      lastSentStateRef.current = { ...(lastSentStateRef.current || {}), [name]: val };
      set((prev) => (JSON.stringify(prev) === JSON.stringify(val) ? prev : val));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Hunt 41: main tells the other windows what one window saved (masked keys). The provider and key map are
  // not in shared localStorage, so without this a window kept its old provider / keys and showed them.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.autobot || typeof window.autobot.onEvent !== 'function') return undefined;
    const stateSetters = { permissions: setPermissions, swarmEnabled: setSwarmEnabled, webSearch: setWebSearch, styleId: setStyleId, sidebarCollapsed: setSidebarCollapsed, workbenchMode: setWorkbenchMode, projects: setProjects, activeProject: setActiveProject };
    const off = window.autobot.onEvent((evt) => {
      if (!evt || evt.type !== 'settings-saved' || !evt.settings || typeof evt.settings !== 'object') return;
      const s = evt.settings;
      // The sent-copy refs move first, so adopting a value is never sent back as this window's own change.
      if (s.provider && typeof s.provider === 'object') {
        if (lastSentProviderRef.current) lastSentProviderRef.current = applySavedPart(lastSentProviderRef.current, s.provider);
        setProvider((p) => applySavedPart(p, s.provider));
      }
      if (s.providerKeys && typeof s.providerKeys === 'object') {
        if (lastSentKeysRef.current) lastSentKeysRef.current = applySavedPart(lastSentKeysRef.current, s.providerKeys, { nullDeletes: true });
        setProviderKeys((m) => applySavedPart(m, s.providerKeys, { nullDeletes: true }));
      }
      if (s.uiSettings && typeof s.uiSettings === 'object') {
        const part = { ...s.uiSettings };
        if (part.typography) part.typography = normalizeTypography(part.typography);
        if (lastSentUiRef.current) lastSentUiRef.current = applySavedPart(lastSentUiRef.current, part);
        setSettings((prev) => applySavedPart(prev, part));
      }
      if (s.uiState && typeof s.uiState === 'object') {
        for (const [k, v] of Object.entries(s.uiState)) {
          const set = stateSetters[k];
          if (!set || v === undefined) continue;
          if (lastSentStateRef.current) lastSentStateRef.current = { ...lastSentStateRef.current, [k]: v };
          set((prev) => (JSON.stringify(prev) === JSON.stringify(v) ? prev : v));
        }
      }
    });
    return typeof off === 'function' ? off : undefined;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Settings sync (electron/settings-sync.js) wrote settings from another computer: adopt them here
  // too, or the next save from this window would write the old values back.
  useEffect(() => {
    if (!window.autobot || !window.autobot.onSettingsSynced) return undefined;
    return window.autobot.onSettingsSynced(async (info) => {
      if (!info || !Array.isArray(info.sections) || !info.sections.includes('settings')) return;
      const s = await Promise.resolve(window.autobot.getSettings?.()).catch(() => null);
      if (!s || typeof s !== 'object') return;
      // Hunt 59: the sent copy moves with the adopted values (as on the other adoption paths), or the save
      // effect sent them back to main as this window's own change and the computers echoed each other.
      setSettings((prev) => {
        const { next, sent } = adoptSyncedSettings(prev, s, lastSentUiRef.current, { extract: extractPersistedSettings, normalizeTypography });
        lastSentUiRef.current = sent;
        return next;
      });
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { saveJSON('autobot:account', account); }, [account]);
  useEffect(() => {
    if (!settingsAdopted) return;
    const now = Date.now();
    const full = { permissions, swarmEnabled, webSearch, styleId, sidebarCollapsed, workbenchMode, projects, activeProject };
    const changed = changedKeysSince(lastSentStateRef.current, full);
    lastSentStateRef.current = full;
    if (!changed) return;
    // Only what this window changed is written (and stamped): rewriting all eight keys put this
    // window's stale copies of another window's newer values back (re-hunt 41).
    const stamps = loadJSON('autobot:uiTimestamps', {}) || {};
    for (const k of Object.keys(changed)) { saveJSON('autobot:' + k, full[k]); stamps[k] = now; }
    saveJSON('autobot:uiTimestamps', stamps);
    try { window.autobot.setSettings?.({ uiState: { ...changed, _updatedAt: now } }); } catch (_) {}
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
