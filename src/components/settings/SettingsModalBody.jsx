import React, { useState, useEffect, useCallback, useRef } from 'react';
import { LookLayoutCard, WorkStyleCard, PluginAppearanceCard } from '../firstrun/FirstRunSettings.jsx';
import { NetworkPrivacyCard } from './NetworkPrivacyCard.jsx';
import { DocsIndexCard } from './DocsIndexCard.jsx'; // @docs index (Cursor parity)
import { OrgSection } from './OrgSection.jsx';
import { formatFooterModelSummary } from '../../utils/sessionModelState.js';
import { Icon } from '../Icon.jsx';
import { LOCALES } from '../../i18n.js';
import { normBase, LOCAL_BASE } from '../../providerstatus-ui.mjs';
import { useVoiceDictation } from '../../voice';
import { PRESETS, PRESET_KEYS, DEFAULT_PROVIDER, useDismiss, SOUND_PRESETS, playUiSound, sendDesktopNotification, HARNESS_PROFILES } from '../../utils/appHelpers.jsx';
import { isMaskedKey, typedKeyValue } from '../../utils/providerKeyMask.js';
import { ProjectSettingsPanel } from './ProjectSettingsPanel.jsx';
import { showMatch } from '../../utils/showMatch.js';
import { DeepdivePanel, DeepdiveAnchor } from '../deepdive/DeepdivePanel.jsx'; // Deepdive: Akron's own computer-use agent

const SETTINGS_GROUP_LABELS = { general: 'General', models: 'Models', agent: 'Agent', code: 'Code', integrations: 'Integrations', system: 'System' };
import { MigrationWizard } from './MigrationWizard.jsx';
import { PhoneLinkCard } from './PhoneLinkCard.jsx';
import { AkronTinyCard, ApplicationSettingsSection, AppUpdateSettingsSection, RemoteServerToggle, AppearanceStudioSection, BrowserSettingsSection, ModelsAndLimitsSection, GiveFeedbackSection, MediaStudioApiKeysSection, AutoSwitchBrainSection, FreeLLMAPISection, linkedAppearance } from './ExtendedSettingsPanels.jsx';
import { syncProviderForOrchestratorToggle } from '../../utils/settingsPersistence.js';
import { hasConfiguredOrchestratorModels, ORCH_SETUP_NOTICE } from '../../utils/tutorialPresets.js';
import { OrchPaidProvidersPanel } from './OrchPaidProvidersPanel.jsx';
import { AgentsMdSection } from './AgentsMdSection.jsx';
import { DoctorPanel, ResetAllCard, ResetSectionFooter } from './HealthResetPanel.jsx';
import { ParadevIntegrationCard } from './ParadevIntegrationCard.jsx';
import { LinearAgentCard } from './LinearAgentCard.jsx';
import { BugBotRelayCard } from './BugBotRelayCard.jsx'; // BugBot through akroncode.dev's relay (Cursor parity)
import { MemoryView, ProjectsView, McpView, NotebooksView } from '../../features/WorkspacePanels.jsx';
import { SkillsViewBody, PluginsViewBody } from '../chat/WorkspaceViews.jsx';
import { GitAccountsSettingsSection } from '../GitAccounts.jsx';
import { StorageSection } from './StorageSection.jsx';
import { UsageHistorySection } from './UsageHistorySection.jsx'; // item 46g
import { AutoPickCard } from './AutoPickCard.jsx';
import { InstructionsFileCard } from './InstructionsFileCard.jsx';
import {
  AccountSection, ComplianceSection, RuntimesSection, DependenciesAndUpdaterSection,
  OrchModelChecklist, RolePoolsEditor, EnvironmentsSection, PermissionRulesSection,
  QuietHoursSection, MobilePushSection, OutboundRelaySection, TypographySettingsSection,
} from './SettingsSections.jsx';
import { LinkOpenRow } from './LinkOpenRow.jsx';
import { StatusBarSegmentsCard } from '../statusbar/SegmentMenu.jsx'; // item 69
import { WorktreeActions, SleepingWorktrees } from '../worktrees/WorktreeActions.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';
import { nextIndex } from '../../utils/a11y.js';
import { SettingsSyncCard } from './SettingsSyncCard.jsx';
import { EditorBehaviourCard, NumberDraftInput } from './EditorBehaviourCard.jsx';
import { ShortcutsEditor } from './ShortcutsEditor.jsx';

// Words the settings search also knows for a section, next to the list in App.jsx.
const MORE_SEARCH_WORDS = { security: 'deepdive live agent mouse keyboard whole screen' };

// Round 40: a text field that saves on blur / Enter / close, not per keystroke. Typed per
// keystroke, a base URL being retyped was saved empty (and half-typed) to disk each time.
export function DraftField({ value, onCommit, ...rest }) {
  const [draft, setDraft] = useState(value == null ? '' : String(value));
  const focused = useRef(false);
  const atFocus = useRef(null); // the value when the field was focused: only a real edit is saved
  const latest = useRef({ value, onCommit, draft });
  latest.current = { value, onCommit, draft };
  useEffect(() => { if (!focused.current) setDraft(value == null ? '' : String(value)); }, [value]);
  const commit = (raw) => {
    const t = String(raw == null ? '' : raw).trim();
    const cur = String(latest.current.value == null ? '' : latest.current.value);
    // Not edited since focus: a value that changed underneath (another window, a preset) stays.
    if (atFocus.current !== null && String(raw == null ? '' : raw) === atFocus.current) { if (!focused.current) setDraft(cur); return; }
    // onCommit returns false when it refused the value (an empty or invalid base URL): show the saved one again.
    if (t !== cur && latest.current.onCommit(t) === false && !focused.current) setDraft(cur);
  };
  useEffect(() => () => { if (focused.current) commit(latest.current.draft); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input
      {...rest}
      value={draft}
      onFocus={(e) => { focused.current = true; atFocus.current = e.target.value; }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => { focused.current = false; commit(e.target.value); atFocus.current = null; }}
      onKeyDown={(e) => { if (e.key === 'Enter') { commit(e.currentTarget.value); atFocus.current = e.currentTarget.value; } }}
    />
  );
}

// Hunt 41: a saved key is shown masked ("••••abcd"). Typing after the mask sent "••••abcdX", which main read
// as "unchanged" and the new key was lost. Focused, the field shows empty (the mask is the placeholder), so
// typing replaces the key; leaving it untouched keeps the saved one.
export function KeyField({ value, onChange, placeholder, ...rest }) {
  const [fresh, setFresh] = useState(false); // focused on a masked key, nothing typed yet
  const masked = isMaskedKey(value);
  return (
    <input
      type="password"
      autoComplete="off"
      {...rest}
      value={fresh && masked ? '' : (value == null ? '' : value)}
      placeholder={masked ? value + ' (saved; type to replace)' : placeholder}
      onFocus={(e) => { setFresh(true); if (rest.onFocus) rest.onFocus(e); }}
      onBlur={(e) => { setFresh(false); if (rest.onBlur) rest.onBlur(e); }}
      onChange={(e) => { setFresh(false); onChange({ target: { value: typedKeyValue(value, e.target.value) } }); }}
    />
  );
}

export const PROVIDER_NUMBER_FIELDS = ['temperature', 'maxTokens'];
/** Temperature / max tokens as numbers (they were stored and sent as "8192" or ''); default on NaN or empty. */
export function coerceProviderNumber(k, raw) {
  const s = String(raw == null ? '' : raw).trim();
  const n = s === '' ? NaN : Number(s);
  if (!Number.isFinite(n)) return DEFAULT_PROVIDER[k];
  if (k === 'maxTokens') return n >= 1 ? Math.round(n) : DEFAULT_PROVIDER.maxTokens;
  if (k === 'temperature') return n >= 0 ? n : DEFAULT_PROVIDER.temperature;
  return n;
}
/** An http(s) URL with a host: the only base URL the provider card saves (never '' or half-typed). */
export function isValidBaseUrl(v) {
  const s = String(v == null ? '' : v).trim();
  if (!/^https?:\/\//i.test(s)) return false;
  try { return Boolean(new URL(s).hostname); } catch (_) { return false; }
}
/**
 * The provider after the user edited field `k` in the LLM Provider card, or null when the value is refused.
 * A new base URL takes the key saved for THAT endpoint ('' when none): keeping the old one sent the old
 * endpoint's key to the new host on the next turn. Editing the endpoint or key drops the OAuth binding.
 */
export function providerFieldEdit(provider, k, raw, keyForEntry) {
  const cur = provider || {};
  const oauthOff = { oauthProvider: '', transport: '', accessToken: '', oauth: false };
  if (k === 'baseURL') {
    const v = String(raw == null ? '' : raw).trim();
    if (!isValidBaseUrl(v)) return null;
    const key = typeof keyForEntry === 'function' ? keyForEntry(v) : '';
    return { ...cur, baseURL: v, apiKey: key || '', ...oauthOff };
  }
  if (k === 'apiKey') return { ...cur, apiKey: raw == null ? '' : String(raw), ...oauthOff };
  if (PROVIDER_NUMBER_FIELDS.includes(k)) return { ...cur, [k]: coerceProviderNumber(k, raw) };
  return { ...cur, [k]: raw };
}

export function SettingsModalBody({
  provider, setProvider, providerKeys, setProviderKeys, settings, setSettings, orchestrator, setOrchestrator,
  features, setFeatures, testProvider, onClose, T, permissions, setPermissions, compliance, setCompliance,
  pendingPreset, clearPendingPreset, initialSection = 'providers', focusMediaKey = '', SETTINGS_SECTIONS = [], AboutSectionComponent = null, renderAboutSection = null,
  skills = [], toggleSkill, setAllSkills, refreshSkills,
  mcpServers = [], mcpForm, setMcpForm, connectMcp, disconnectMcp,
  memory = [], addMemory, clearMemory, refreshMemory, convs = [], setConvs = null, onJumpToMessage,
  notebooks = [], activeNotebook, notebookCells = [], setNotebookCells, openNotebook, newNotebook, saveActiveNotebook, deleteActiveNotebook,
  cwd, setCwd, activeId, projects = [], setProjects, activeProject = null, setActiveProject,
  onOpenGdrive, gdriveState,
  envState, refreshEnvState, onSwitchEnvironment, setError, setNotice, onOpenBrowserUrl,
}) {
  const [section, setSection] = useState(initialSection || 'providers');
  const [navFilter, setNavFilter] = useState('');
  // Escape closes Settings like Done (46e round 30), unless something else used the key: a dialog above
  // Settings (a text box, the reset preview) or a pop-up inside it that closes on Escape and marks it handled.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (document.querySelectorAll('.modal-overlay').length > 1) return;
      // Never drop a draft: Escape inside a text area or editor (a project memory file, AGENTS.md) stays there.
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
      // Pop-ups listen on document and window too; decide once every listener has seen the key.
      setTimeout(() => { if (!e.defaultPrevented && onCloseRef.current) onCloseRef.current(); }, 0);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [orchPaidProviders, setOrchPaidProviders] = useState([]);
  const [orchReloadTick, setOrchReloadTick] = useState(0);
  // Item 104: no made-up version while the real one loads (Settings first read "v1.6.0" in 1.7.47).
  const [appVer, setAppVer] = useState('');
  useEffect(() => {
    if (window.autobot && typeof window.autobot.getVersion === 'function') {
      window.autobot.getVersion().then((v) => {
        if (v && (v.app || v.version)) setAppVer(String(v.app || v.version));
      }).catch(() => {});
    }
  }, []);
  useEffect(() => {
    if (initialSection) setSection(initialSection);
  }, [initialSection]);
  // A new section opens at its top, not at the previous section's scroll offset.
  const bodyRef = useRef(null);
  // Keyboard users start on the open section in the list (Up/Down then switch sections), unless
  // Settings opened to type something: a key for a picked model, or one media key.
  const navRef = useRef(null);
  useEffect(() => {
    if (pendingPreset || focusMediaKey) return undefined;
    const t = setTimeout(() => {
      const cur = navRef.current && navRef.current.querySelector('[aria-current="page"]');
      const ae = document.activeElement;
      if (cur && (!ae || ae === document.body || !ae.closest('.settings-modal') || ae.closest('.settings-sidebar'))) cur.focus({ preventScroll: true });
    }, 0);
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [section]);

  // Editing an endpoint/model by hand means this is no longer a signed-in
  // subscription selection — drop the OAuth binding so the gateway path wins.
  // Returns false when the value was refused (DraftField then shows the saved value again).
  const set = (k) => (e) => { const next = providerFieldEdit(provider, k, e.target.value, keyForEntry); if (!next) return false; setProvider(next); return true; };
  // Persist every key against its own endpoint so switching models never reuses
  // (or loses) another provider's credential.
  const keyForEntry = (baseURL) => (providerKeys || {})[normBase(baseURL)] || PRESET_KEYS[normBase(baseURL)] || '';
  const setKeyForEntry = (baseURL, value) => {
    const base = normBase(baseURL);
    if (!base) return;
    setProviderKeys((m) => ({ ...(m || {}), [base]: value }));
  };

  const saveOrch = (next) => { setOrchestrator(next); };
  const saveFeat = (next) => { setFeatures(next); };

  // Staged preset from the model picker (no key yet). Nothing is committed to
  // the session provider until "Save key & use" — Cancel leaves it untouched.
  const [stage, setStage] = useState(() => (pendingPreset ? { baseURL: pendingPreset.baseURL || '', model: pendingPreset.model || '', apiKey: keyForEntry(pendingPreset.baseURL) } : null));
  useEffect(() => {
    setStage(pendingPreset ? { baseURL: pendingPreset.baseURL || '', model: pendingPreset.model || '', apiKey: keyForEntry(pendingPreset.baseURL) } : null);
    if (pendingPreset) setSection('providers');
  }, [pendingPreset]); // eslint-disable-line react-hooks/exhaustive-deps
  const stageNeedsKey = !!(stage && !LOCAL_BASE.test(normBase(stage.baseURL)));
  const stageReady = !!(stage && normBase(stage.baseURL) && stage.model && (!stageNeedsKey || String(stage.apiKey || '').trim()));
  const commitStage = () => {
    if (!stageReady) return;
    const p = pendingPreset || {};
    const key = String(stage.apiKey || '').trim();
    setKeyForEntry(stage.baseURL, key);
    setProvider((v) => ({ ...v, baseURL: stage.baseURL, model: stage.model, apiKey: key, supportsTools: p.supportsTools !== false, maxTokens: p.maxTokens != null ? p.maxTokens : v.maxTokens, reasoningLevel: p.reasoningLevel || v.reasoningLevel || 'auto', oauthProvider: '', transport: '', accessToken: '', oauth: false }));
    if (clearPendingPreset) clearPendingPreset();
  };

  // Local Ollama
  const [ollama, setOllama] = useState({ ok: false, base: '', models: [], detail: '' });
  const [ollamaBusy, setOllamaBusy] = useState(false);
  const applyOllamaModel = (name) => {
    const base = ollama.base || 'http://localhost:11434/v1';
    setProvider((v) => ({ ...v, baseURL: base, model: name, apiKey: '', supportsTools: true, oauthProvider: '', transport: '', accessToken: '', oauth: false }));
    setKeyForEntry(base, '');
  };
  const connectOllama = async (start) => {
    setOllamaBusy(true);
    try {
      const r = start
        ? await Promise.resolve(window.autobot.ollamaServe('start')).catch(() => null)
        : await Promise.resolve(window.autobot.ollamaModels(ollama.base || 'http://localhost:11434/v1')).catch(() => null);
      if (r) setOllama({ ok: !!r.ok, base: r.base || '', models: r.models || [], detail: r.detail || '' });
      const first = r && r.ok && r.models && r.models[0];
      if (first) {
        const base = r.base || 'http://localhost:11434/v1';
        // Hunt 61: drop the subscription account too (as applyOllamaModel does), or the next turn still
        // goes to it. A model of this server that is already in use stays in use.
        setProvider((v) => {
          const keep = !v.oauthProvider && normBase(v.baseURL) === normBase(base) && r.models.some((m) => m.name === v.model);
          return { ...v, baseURL: base, model: keep ? v.model : first.name, apiKey: '', supportsTools: true, oauthProvider: '', transport: '', accessToken: '', oauth: false };
        });
        setKeyForEntry(base, '');
      }
      return r;
    } finally {
      setOllamaBusy(false);
    }
  };
  useEffect(() => {
    window.autobot.ollamaModels('http://localhost:11434/v1')
      .then((r) => r && setOllama({ ok: !!r.ok, base: r.base || '', models: r.models || [], detail: r.detail || '' }))
      .catch(() => {});
  }, []);

  // Custom runtime tools (Creator Mode)
  const [customTools, setCustomTools] = useState([]);
  const [ctDraft, setCtDraft] = useState({ name: '', description: '', runtime: 'node', script: 'const args = JSON.parse(process.env.TOOL_ARGS_JSON || "{}");\nconsole.log("ok", args);' });
  const [ctMsg, setCtMsg] = useState('');
  const refreshCustomTools = useCallback(async () => {
    if (!window.autobot || !window.autobot.customToolList) return;
    try {
      const list = await window.autobot.customToolList();
      setCustomTools(Array.isArray(list) ? list : []);
    } catch (_) {}
  }, []);
  useEffect(() => { refreshCustomTools(); }, [refreshCustomTools]);

  // Built-in REA (morluto/rea) status & diagnostics
  const [reaInfo, setReaInfo] = useState(null);
  const [reaDiagOut, setReaDiagOut] = useState('');
  const [reaBusy, setReaBusy] = useState(false);
  const refreshReaStatus = useCallback(async () => {
    if (!window.autobot || !window.autobot.reaStatus) return;
    try {
      const res = await window.autobot.reaStatus();
      if (res) setReaInfo(res);
    } catch (_) {}
  }, []);
  useEffect(() => {
    refreshReaStatus();
  }, [refreshReaStatus]);

  // Browser extension bridge status
  const [extStatus, setExtStatus] = useState(null);
  const [extBusy, setExtBusy] = useState('');
  const [extActionMsg, setExtActionMsg] = useState('');
  const refreshExtStatus = useCallback(async () => {
    if (!window.autobot || !window.autobot.extBridgeStatus) return;
    try {
      const res = await window.autobot.extBridgeStatus();
      if (res) setExtStatus(res);
    } catch (_) {}
  }, []);
  const handleInstallExtBrowser = useCallback(async (browserId = '') => {
    if (!window.autobot || !window.autobot.extBridgeInstallBrowser) return;
    setExtBusy('install');
    setExtActionMsg('');
    try {
      const res = await window.autobot.extBridgeInstallBrowser(browserId ? { browserId } : {});
      if (res && res.ok) {
        const targets = (res.registeredTargets || []).map((t) => t.name).join(', ');
        const byHand = (res.manualTargets || []).map((t) => t.name).join(' and ');
        setExtActionMsg(
          byHand
            ? `${targets ? `✅ Added Akron Browser Bot to: ${targets}. ` : ''}${byHand} only take extensions from their own store or by hand: open the Extensions page of the browser, turn on Developer mode, click "Load unpacked" and pick this folder (it is open now): ${res.extensionDir}`
            : targets
            ? `✅ Added Akron Browser Bot (${res.extensionId}) to: ${targets}. Folder synced at ${res.extensionDir}`
            : `✅ Synced standalone CRX3 & unpacked folder at ${res.extensionDir} (${res.extensionId}). Click "Launch Browser with Extension Pre-Loaded" or load unpacked in chrome://extensions.`
        );
        if (setNotice) setNotice('✅ Akron Browser Bot synced & ready');
      } else {
        setExtActionMsg('⚠️ ' + ((res && res.error) || 'Could not register extension'));
      }
      await refreshExtStatus();
    } finally {
      setExtBusy('');
    }
  }, [refreshExtStatus, setNotice]);
  const handleLaunchExtBrowser = useCallback(async (browserId = '') => {
    if (!window.autobot || !window.autobot.extBridgeLaunchBrowser) return;
    setExtBusy('launch');
    setExtActionMsg('');
    try {
      const res = await window.autobot.extBridgeLaunchBrowser(browserId ? { browserId } : {});
      if (res && res.ok && res.launched) {
        setExtActionMsg(`🚀 Launched ${res.browser?.name || 'browser'} with Akron Browser Bot pre-loaded.`);
      } else {
        setExtActionMsg((res && res.message) || 'Opened standalone extension folder.');
      }
      await refreshExtStatus();
    } finally {
      setExtBusy('');
    }
  }, [refreshExtStatus]);
  useEffect(() => {
    refreshExtStatus();
    if (section !== 'browser') return undefined;
    const id = setVisibleInterval(refreshExtStatus, 3000, { idleMs: 15000 });
    return () => clearVisibleInterval(id);
  }, [section, refreshExtStatus]);

  // Voice tester inside Voice settings tab
  const [voiceTestOut, setVoiceTestOut] = useState('');
  const [voiceTestErr, setVoiceTestErr] = useState('');
  const testVoice = useVoiceDictation({
    engine: settings.voiceEngine || 'auto',
    lang: settings.voiceLang || 'en-US',
    onTranscript: (t) => { setVoiceTestErr(''); setVoiceTestOut(t); },
    onError: (e) => setVoiceTestErr(e),
  });

  // Worktrees & local Server info
  const [wtInfo, setWtInfo] = useState({ isRepo: false, root: null, worktrees: [] });
  const [wtBranch, setWtBranch] = useState('');
  const [wtBusy, setWtBusy] = useState(false);
  const [wtMsg, setWtMsg] = useState('');
  const refreshWorktrees = useCallback(async () => {
    if (!window.autobot || !window.autobot.worktreeList) return;
    try {
      const r = await window.autobot.worktreeList(cwd || undefined);
      if (r) setWtInfo(r);
    } catch (_) {}
  }, [cwd]);
  useEffect(() => {
    if (section === 'worktrees') refreshWorktrees();
  }, [section, refreshWorktrees]);

  const [serverMeta, setServerMeta] = useState(null);
  const refreshServerMeta = useCallback(async () => {
    if (!window.autobot || !window.autobot.serverInfo) return;
    try {
      const r = await window.autobot.serverInfo();
      if (r) setServerMeta(r);
    } catch (_) {}
  }, []);
  useEffect(() => {
    if (section === 'server') refreshServerMeta();
  }, [section, refreshServerMeta]);

  const notifCfg = { agent: true, permissions: true, questions: true, errors: false, notifyWhenFocused: false, sound: false, ...(settings.notifications || {}) };
  const soundCfg = { agent: 'staplebops-01', permissions: 'staplebops-02', questions: 'staplebops-05', errors: 'none', ...(settings.sounds || {}) };
  const toggleNotif = (k) => setSettings({ ...settings, notifications: { ...notifCfg, [k]: !notifCfg[k] } });
  const setSoundPreset = (k, val) => {
    setSettings({ ...settings, sounds: { ...soundCfg, [k]: val } });
    if (val && val !== 'none') playUiSound(val);
  };

  const q = navFilter.trim().toLowerCase();
  // Every typed word must appear somewhere in the section's name, keywords or line, in any order, and a hyphen
  // counts as a space, so "openai compatible" and "OpenAI-compatible" both find Models & Accounts.
  const qWords = q.replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  const visibleSections = q
    ? SETTINGS_SECTIONS.filter((s) => {
      const hay = `${s.label} ${s.keys} ${s.sub} ${MORE_SEARCH_WORDS[s.id] || ''}`.toLowerCase().replace(/-/g, ' ');
      return qWords.every((w) => hay.includes(w));
    })
    : SETTINGS_SECTIONS;
  const activeMeta = SETTINGS_SECTIONS.find((s) => s.id === section) || SETTINGS_SECTIONS[0];

  const badgeFor = (id) => {
    if (id === 'providers') return provider.model ? '' : 'Setup';
    if (id === 'notifications') return notifCfg.agent ? 'On' : 'Off';
    if (id === 'orchestrator') return (orchestrator.pools && orchestrator.pools.enabled) ? 'Pools' : (orchestrator.enabled ? 'On' : '');
    if (id === 'media') return 'Studio';
    if (id === 'environments') return envState && envState.active && envState.active.kind !== 'local' ? envState.active.kind.toUpperCase() : 'Local';
    if (id === 'worktrees') return wtInfo.worktrees && wtInfo.worktrees.length ? `${wtInfo.worktrees.length}` : '';
    if (id === 'skills') { const n = skills.filter((s) => s.enabled !== false).length; return n > 0 ? `${n}` : ''; }
    if (id === 'mcp') return mcpServers.length > 0 ? `${mcpServers.length}` : '';
    if (id === 'memory') return memory.length > 0 ? `${memory.length}` : '';
    if (id === 'harness') return customTools.length ? `${customTools.length}` : '';
    if (id === 'rea') return reaInfo && reaInfo.connected ? `${reaInfo.toolCount}` : (reaInfo && reaInfo.available ? 'Ready' : '');
    if (id === 'browser') return extStatus && extStatus.extensionConnected ? 'Live' : extStatus && extStatus.shared ? 'Shared' : '8766';
    if (id === 'server') return extStatus && extStatus.shared ? 'Shared' : '8766';
    if (id === 'voice') return settings.voiceEngine === 'local' ? 'Whisper' : 'Auto';
    if (id === 'security') return permissions;
    if (id === 'appearance') return settings.theme || 'dark';
    if (id === 'about') return appVer ? `v${appVer}` : '';
    return '';
  };

  return (
    <div className="modal-overlay settings-fullscreen" onClick={onClose}>
      <div className="modal settings-modal" role="dialog" aria-modal="true" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
        <aside className="settings-sidebar" aria-label="Settings categories">
          <button type="button" className="settings-back-btn" onClick={onClose}>
            <Icon name="ArrowLeft" size={14} />
            <span>Back to app</span>
          </button>
          <div className="settings-filter">
            <Icon name="Search" size={13} />
            <input aria-label="Search settings…"
              value={navFilter}
              onChange={(e) => setNavFilter(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && q && visibleSections[0]) { setSection(visibleSections[0].id); showMatch(() => bodyRef.current, q); } }}
              placeholder="Search settings…"
            />
          </div>
          {/* Up/Down (Home/End) move through the categories and open each one, like a tab list. */}
          <nav
            ref={navRef}
            className="settings-nav"
            onKeyDown={(e) => {
              if (!e.target || e.target.tagName !== 'BUTTON' || !e.target.dataset.section) return;
              const to = nextIndex(visibleSections.findIndex((s) => s.id === e.target.dataset.section), visibleSections.length, e.key);
              if (to < 0) return;
              e.preventDefault();
              const id = visibleSections[to].id;
              setSection(id);
              const btn = e.currentTarget.querySelector(`[data-section="${id}"]`);
              if (btn) btn.focus();
            }}
          >
            {visibleSections.map((s, idx) => {
              const badge = badgeFor(s.id);
              const showSep = !q && idx > 0 && visibleSections[idx - 1].group !== s.group;
              return (
                <React.Fragment key={s.id}>
                  {!q && (idx === 0 || showSep) && <div className="settings-nav-group">{SETTINGS_GROUP_LABELS[s.group] || ''}</div>}
                  <button
                    type="button"
                    className={'settings-nav-btn' + (section === s.id ? ' on' : '')}
                    data-section={s.id}
                    aria-current={section === s.id ? 'page' : undefined}
                    onClick={() => { setSection(s.id); if (q) showMatch(() => bodyRef.current, q); }}
                  >
                    <Icon name={s.icon} size={15} />
                    <span>{s.label}</span>
                    {badge && <span className="settings-nav-pill">{badge}</span>}
                  </button>
                </React.Fragment>
              );
            })}
            {q && visibleSections.length === 0 && <div className="settings-nav-empty">No settings match “{navFilter.trim()}”.</div>}
          </nav>
          <button
            type="button"
            className="settings-side-foot"
            onClick={() => setSection('about')}
            title="Open About & License"
          >
            <span>Akron Code{appVer ? ` v${appVer}` : ''}</span>
            <span>{settings.theme === 'auto' ? 'System' : settings.theme === 'light' ? 'Light' : 'Dark'}</span>
          </button>
        </aside>

        <section className="settings-main">
          <header className="settings-head">
            <div className="settings-head-inner">
              <div>
                <h2>{activeMeta.label}</h2>
                <p className="settings-head-sub">{activeMeta.sub}</p>
              </div>
              <button type="button" className="icon-btn" data-dismiss onClick={onClose} title="Close settings" aria-label="Close settings">
                <Icon name="X" size={16} />
              </button>
            </div>
          </header>

          <div className="settings-body" ref={bodyRef}>
            <div className="settings-body-inner">
            {section === 'providers' && (
              <>
                {stage && (
                  <div className="stage-key">
                    <div className="stage-key-head">
                      <Icon name="Lock" size={13} /> Set up <b>{(pendingPreset && pendingPreset.name) || 'provider'}</b>
                      <span className="muted"> — your current model stays active until you save.</span>
                    </div>
                    <div className="row">
                      <label>Base URL<input value={stage.baseURL} onChange={(e) => setStage({ ...stage, baseURL: e.target.value })} placeholder="https://api.example.com/v1" /></label>
                      <label>Model<input value={stage.model} onChange={(e) => setStage({ ...stage, model: e.target.value })} placeholder="model-id" /></label>
                    </div>
                    <label>API key{stageNeedsKey ? '' : ' (optional for a local endpoint)'}
                      <KeyField autoFocus value={stage.apiKey} onChange={(e) => setStage({ ...stage, apiKey: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') commitStage(); }} placeholder="sk-…" />
                    </label>
                    <div className="stage-key-actions">
                      <button type="button" className="btn-mini" onClick={() => { if (clearPendingPreset) clearPendingPreset(); }}>Cancel</button>
                      <button type="button" className="btn-mini primary" disabled={!stageReady} onClick={commitStage}>Save key &amp; use</button>
                    </div>
                  </div>
                )}

                <div className="settings-card">
                  <AccountSection T={T} provider={provider} setProvider={setProvider} />
                </div>

                <OrgSection provider={provider} setProvider={setProvider} />

                <div className="settings-card">
                  <h3>{T('settings.provider')}</h3>
                  <div className="presets">
                    {PRESETS.map((p) => (
                      <button key={p.name} className={provider.baseURL === p.baseURL && provider.model === p.model ? 'on' : ''} onClick={() => { const k = p.apiKey || keyForEntry(p.baseURL); setProvider((v) => ({ ...v, baseURL: p.baseURL, model: p.model, apiKey: k, supportsTools: p.supportsTools !== false, maxTokens: p.maxTokens != null ? p.maxTokens : v.maxTokens, reasoningLevel: p.reasoningLevel || v.reasoningLevel || 'auto', oauthProvider: '', transport: '', accessToken: '', oauth: false })); if (k) setKeyForEntry(p.baseURL, k); }}>{p.name}</button>
                    ))}
                  </div>
                  <div className="ollama-box">
                    <div className="ollama-head">
                      <span><Icon name="Plug" size={13} /> Ollama (local)</span>
                      <span className="ollama-actions">
                        <button type="button" className="btn-mini" disabled={ollamaBusy} onClick={() => connectOllama(false)}>
                          <Icon name="Refresh" size={12} /> Scan
                        </button>
                        <button type="button" className="btn-mini primary" disabled={ollamaBusy} onClick={() => connectOllama(true)}>
                          {ollamaBusy ? 'Connecting…' : (ollama.ok ? 'Start / reconnect' : 'Connect')}
                        </button>
                      </span>
                    </div>
                    <div className="ollama-detail">
                      {ollama.ok
                        ? (ollama.detail || (ollama.models.length + ' models installed'))
                        : (ollama.detail && ollama.detail !== 'Unreachable' ? ollama.detail : 'Not running — press Connect to launch ollama serve')}
                    </div>
                    {ollama.ok && ollama.models.length > 0 && (
                      <div className="ollama-models">
                        {ollama.models.map((m) => (
                          <button type="button" key={m.name} className={'ollama-model' + (provider.model === m.name ? ' on' : '')} title={m.family ? m.family : m.name} onClick={() => applyOllamaModel(m.name)}>
                            {m.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <label>Base URL<DraftField value={provider.baseURL} onCommit={(v) => set('baseURL')({ target: { value: v } })} placeholder="http://localhost:11434/v1" /></label>
                  <label>API Key (optional)<KeyField type="password" autoComplete="off" value={provider.apiKey} onChange={(e) => { const v = e.target.value; set('apiKey')(e); setKeyForEntry(provider.baseURL, v); }} placeholder="sk-…" /></label>
                  <label>Model<DraftField value={provider.model} onCommit={(v) => set('model')({ target: { value: v } })} placeholder="llama3.1" /></label>
                  <div className="row">
                    <label>Temperature<DraftField type="number" step="0.1" value={provider.temperature} onCommit={(v) => set('temperature')({ target: { value: v } })} /></label>
                    <label>Max tokens<DraftField type="number" value={provider.maxTokens} onCommit={(v) => set('maxTokens')({ target: { value: v } })} /></label>
                  </div>
                  <label>Reasoning / thinking level
                    <select value={provider.reasoningLevel || 'auto'} onChange={(e) => setProvider({ ...provider, reasoningLevel: e.target.value })}>
                      <option value="auto">Auto (provider default)</option>
                      <option value="low">Low — fast, minimal thinking</option>
                      <option value="medium">Medium — balanced</option>
                      <option value="high">High — deep, thorough reasoning</option>
                    </select>
                  </label>
                  <p className="muted" style={{ marginTop: -6 }}>Sent to OpenAI-compatible APIs as <code>reasoning_effort</code>; providers that reject it auto-retry without it.</p>
                  <label className="check"><input type="checkbox" checked={provider.supportsTools} onChange={(e) => setProvider({ ...provider, supportsTools: e.target.checked })} /> Function calling / tools</label>
                </div>

                <ModelsAndLimitsSection settings={settings} setSettings={setSettings} />

                <FreeLLMAPISection settings={settings} setSettings={setSettings} orchestrator={orchestrator} saveOrch={saveOrch} setNotice={setNotice} onOpenBrowserUrl={onOpenBrowserUrl} />

                <div className="settings-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <div>
                      <h3 style={{ margin: 0 }}><Icon name="Palette" size={14} /> Images &amp; Video Studio APIs</h3>
                      <p className="muted" style={{ margin: '4px 0 0' }}>Configure GEMINI_API_KEY, OPENAI_API_KEY, XAI_API_KEY, FAL_KEY, Replicate, Kling, Luma &amp; Cloudflare for premium image/video models.</p>
                    </div>
                    <button type="button" className="btn-mini primary" onClick={() => setSection('media')}>
                      Configure →
                    </button>
                  </div>
                </div>
              </>
            )}

            {section === 'media' && (
              <MediaStudioApiKeysSection focusKeyId={focusMediaKey} setNotice={setNotice} onOpenBrowserUrl={onOpenBrowserUrl} />
            )}

            {section === 'appearance' && (
              <>
                <LookLayoutCard settings={settings} setSettings={setSettings} />
                <PluginAppearanceCard settings={settings} setSettings={setSettings} />
                <div className="settings-card">
                  <h3><Icon name="ListBullet" size={14} /> Default transcript view</h3>
                  <p className="muted" style={{ margin: '0 0 8px' }}>How much detail new replies show: Normal folds thinking and tool steps, Thinking opens the model's reasoning, Verbose also opens every tool step.</p>
                  <div className="seg-control" role="radiogroup">
                    {[['normal', 'Normal'], ['thinking', 'Thinking'], ['verbose', 'Verbose']].map(([v, lbl]) => (
                      <button key={v} type="button" role="radio" aria-checked={(settings.transcriptView || 'normal') === v}
                        className={'seg-btn' + ((settings.transcriptView || 'normal') === v ? ' on' : '')}
                        onClick={() => { try { localStorage.setItem('autobot:transcriptView', v); } catch (_) {} setSettings({ ...settings, transcriptView: v }); }}>
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <label className="check" style={{ marginTop: 10 }}>
                    <input type="checkbox" checked={!!settings.promptSuggestions} onChange={(e) => setSettings({ ...settings, promptSuggestions: e.target.checked })} />
                    Prompt suggestions — offer three follow-up prompts after a reply (uses a little of your plan)
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={!!settings.summaryNextSteps} onChange={(e) => setSettings({ ...settings, summaryNextSteps: e.target.checked })} />
                    Summary and next steps — a short recap plus suggested next steps after a reply (uses a little of your plan)
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={settings.statusLabels !== false} onChange={(e) => { try { localStorage.setItem('autobot:statusLabels', e.target.checked ? '1' : '0'); } catch (_) {} setSettings({ ...settings, statusLabels: e.target.checked }); }} />
                    Label sessions by status in the sidebar (blocked · review · done)
                  </label>
                  <label style={{ display: 'block', marginTop: 10 }}>Code theme
                    <select value={settings.codeTheme || 'akron'} onChange={(e) => { const v = e.target.value; try { localStorage.setItem('autobot:codeTheme', v); document.documentElement.setAttribute('data-code-theme', v); } catch (_) {} setSettings({ ...settings, codeTheme: v }); }}>
                      <option value="akron">Akron (emerald)</option>
                      <option value="github-dark">GitHub Dark</option>
                      <option value="one-dark">One Dark</option>
                      <option value="light">Light</option>
                    </select>
                  </label>
                </div>
                <StatusBarSegmentsCard settings={settings} setSettings={setSettings} />
                <AppearanceStudioSection settings={settings} setSettings={setSettings} setNotice={setNotice} />
                <div className="settings-card">
                  <TypographySettingsSection
                    typography={settings.typography}
                    onChange={(nextTypo) => setSettings({ ...settings, ...linkedAppearance(settings.typography, nextTypo), typography: nextTypo })}
                    setNotice={setNotice}
                  />
                </div>
                <EditorBehaviourCard settings={settings} setSettings={setSettings} />
              </>
            )}

            {section === 'notifications' && (
              <>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
                    <h3 className="oc-sec-title" style={{ margin: 0 }}>Desktop notifications</h3>
                    <button
                      type="button"
                      className="btn-mini"
                      data-testid="test-desktop-notification-btn"
                      onClick={() => {
                        sendDesktopNotification(
                          'agent',
                          'Akron Code',
                          'Desktop notifications and the Akron Code logo are working across OS targets.',
                          settings,
                          { force: true, convId: activeId || null }
                        );
                        setNotice && setNotice('Sent test desktop notification');
                      }}
                    >
                      <Icon name="Notification" size={12} /> Test Notification
                    </button>
                  </div>
                  <div className="oc-group">
                    {[
                      { k: 'agent', title: 'Agent', sub: 'Show system notification when the agent is complete or needs attention' },
                      { k: 'permissions', title: 'Permissions', sub: 'Show system notification when a permission is required' },
                      { k: 'questions', title: 'Questions', sub: 'Show system notification when the agent asks a question' },
                      { k: 'errors', title: 'Errors', sub: 'Show system notification when an error occurs' },
                      { k: 'notifyWhenFocused', title: 'Notify when focused', sub: 'Also deliver OS notifications even when Akron Code is the active window' },
                      { k: 'sound', title: 'OS notification sound', sub: 'Play native OS alert chime alongside desktop banners' },
                    ].map((row) => (
                      <div key={row.k} className="oc-row">
                        <div className="oc-row-meta">
                          <div className="oc-row-title">{row.title}</div>
                          <div className="oc-row-sub">{row.sub}</div>
                        </div>
                        <div className="oc-row-ctrl">
                          <button
                            type="button"
                            role="switch"
                            aria-label={row.title}
                            aria-checked={!!notifCfg[row.k]}
                            className={'oc-switch' + (notifCfg[row.k] ? ' on' : '')}
                            onClick={() => toggleNotif(row.k)}
                          >
                            <span className="oc-switch-knob" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className="oc-sec-title">Sound effects</h3>
                  <div className="oc-group">
                    {[
                      { k: 'agent', title: 'Agent', sub: 'Play sound when the agent is complete or needs attention' },
                      { k: 'permissions', title: 'Permissions', sub: 'Play sound when a permission is required' },
                      { k: 'questions', title: 'Questions', sub: 'Play sound when the agent asks a question' },
                      { k: 'errors', title: 'Errors', sub: 'Play sound when an error occurs' },
                    ].map((row) => (
                      <div key={row.k} className="oc-row">
                        <div className="oc-row-meta">
                          <div className="oc-row-title">{row.title}</div>
                          <div className="oc-row-sub">{row.sub}</div>
                        </div>
                        <div className="oc-row-ctrl">
                          <select aria-label="Sound" className="oc-select" value={soundCfg[row.k] || 'none'} onChange={(e) => setSoundPreset(row.k, e.target.value)}>
                            {SOUND_PRESETS.map((sp) => <option key={sp.id} value={sp.id}>{sp.label}</option>)}
                          </select>
                          <button type="button" className="btn-mini" title="Preview sound" onClick={() => playUiSound(soundCfg[row.k] || 'staplebops-01')}>
                            <Icon name="Play" size={11} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                <QuietHoursSection setNotice={setNotice} />
                <MobilePushSection setNotice={setNotice} />
              </>
            )}

            {section === 'orchestrator' && (
              <>
                <AkronTinyCard setNotice={setNotice} />
                <div className="settings-card" data-testid="subagent-models">
                  <h3><Icon name="Users" size={14} /> Sub-agent models</h3>
                  <p className="muted" style={{ marginTop: 0 }}>Which model each kind of sub-agent uses. Default keeps each one&apos;s own choice (Explore and Bash fast, Plan and the code reviewer strong); Inherit uses this chat&apos;s model; Off makes that kind unavailable. This applies to Claude Code chats too, except that Off cannot remove Claude Code&apos;s own Explore and Plan.</p>
                  <div className="subagent-model-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8 }}>
                    {['Explore', 'Plan', 'Bash', 'verifier', 'code-reviewer'].map((k) => (
                      <label key={k} className="field" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>{k}</span>
                        <select value={((features && features.subagentModels) || {})[k] || ''} onChange={(e) => { const next = { ...((features && features.subagentModels) || {}) }; if (e.target.value) next[k] = e.target.value; else delete next[k]; saveFeat({ ...features, subagentModels: next }); }}>
                          <option value="">Default</option>
                          <option value="fast">Fast</option>
                          <option value="strong">Strong</option>
                          <option value="inherit">Inherit (this chat&apos;s model)</option>
                          <option value="off">Off</option>
                        </select>
                      </label>
                    ))}
                  </div>
                </div>
                <AutoSwitchBrainSection settings={settings} setSettings={setSettings} provider={provider} setProvider={setProvider} orchestrator={orchestrator} setNotice={setNotice} onOpenBrowserUrl={onOpenBrowserUrl} />
                <div>
                  <h3 className="oc-sec-title">DeepSeek Harness Runtime Profile</h3>
                  <div className="oc-group">
                    <div className="oc-row">
                      <div className="oc-row-meta">
                        <div className="oc-row-title">Active harness profile</div>
                        <div className="oc-row-sub">Controls system instruction focus, cache-prefix discipline, and agent aggressiveness.</div>
                      </div>
                      <div className="oc-row-ctrl">
                        <select aria-label="Harness profile" className="oc-select" value={settings.harnessProfile || 'full'} onChange={(e) => setSettings({ ...settings, harnessProfile: e.target.value })}>
                          {HARNESS_PROFILES.map((hp) => <option key={hp.id} value={hp.id}>{hp.name}</option>)}
                        </select>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="settings-card">
                  <h3><Icon name="Settings" size={14} /> {T('settings.orchestrator')}</h3>
                  <label className="check">
                    <input
                      type="checkbox"
                      data-testid="orch-enable-checkbox"
                      checked={!!orchestrator.enabled}
                      onChange={(e) => {
                        const wantOn = e.target.checked;
                        if (wantOn && !hasConfiguredOrchestratorModels(orchestrator)) {
                          if (setNotice) setNotice(ORCH_SETUP_NOTICE);
                          return;
                        }
                        const nextOrch = { ...orchestrator, enabled: wantOn };
                        saveOrch(nextOrch);
                        setProvider((v) => syncProviderForOrchestratorToggle(v, nextOrch, orchestrator));
                      }}
                    />
                    {' '}Enable — multi-model pool + Swarm ON by default
                  </label>
                  {!hasConfiguredOrchestratorModels(orchestrator) && (
                    <div className="orch-setup-banner" data-testid="orch-setup-banner" style={{ margin: '8px 0 10px', padding: '8px 10px', borderRadius: 8, border: '1px solid rgba(245,158,11,0.35)', background: 'rgba(245,158,11,0.08)', fontSize: 12 }}>
                      <b>Setup Required Before Using Orchestrator:</b> Connect an OAuth account or add/auto-detect an API key below, then check at least 1 model in the checklist.
                    </div>
                  )}
                  <AutoPickCard orchestrator={orchestrator} saveOrch={saveOrch} setNotice={setNotice} onApplied={() => setOrchReloadTick((n) => n + 1)} />
                  <OrchPaidProvidersPanel
                    orchestrator={orchestrator}
                    saveOrch={saveOrch}
                    onProvidersLoaded={setOrchPaidProviders}
                    onPoolMutated={() => setOrchReloadTick((n) => n + 1)}
                    onOpenAccounts={() => setSection('providers')}
                  />
                  <p className="muted" style={{ marginTop: 4 }}>
                    Tick the models this pool may use — OAuth subscriptions (Claude, ChatGPT, Google Antigravity, Grok),
                    API providers (Kimi, Z.ai/GLM, Grok, DeepSeek, OpenAI, Anthropic, Gemini, OpenRouter, Custom),
                    and local endpoints. <b>Tier</b> assigns subtasks: <b>small</b> = quick work,
                    <b> heavy</b> = implementation, <b>critical</b> = architecture/supervisor.
                  </p>
                  <OrchModelChecklist
                    orchestrator={orchestrator}
                    provider={provider}
                    localModels={ollama.ok ? ollama.models : []}
                    localBase={ollama.base}
                    paidProviders={orchPaidProviders}
                    reloadTick={orchReloadTick}
                    saveOrch={saveOrch}
                  />
                </div>

                <div className="settings-card" data-testid="review-changes-card">
                  <h3><Icon name="Check" size={14} /> Quality checks</h3>
                  <label className="check">
                    <input type="checkbox" checked={features.reviewChanges !== false} onChange={(e) => saveFeat({ ...features, reviewChanges: e.target.checked })} />
                    {' '}Second-model review — when a turn changes code, a different model from your pool reads the diff and the writer fixes real problems before finishing (one extra short call per coding turn).
                  </label>
                </div>

                <div className="settings-card" data-testid="swarm-budget-card">
                  <h3><Icon name="Clock" size={14} /> Swarm budget</h3>
                  <p className="muted" style={{ marginTop: 0 }}>Limits for one Swarm run. When the token or dollar budget is spent no new worker starts (you are warned at 80% of the dollar budget); when the time budget is up, running workers stop. Finished work is kept and the reason is reported. Dollars are estimated from each model's price; models on this computer cost nothing. 0 = no limit.</p>
                  <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                    <label>Max tokens per run{' '}
                      <input type="number" min="0" step="10000" style={{ width: 120 }} value={Number(features.swarmBudgetTokens) || 0}
                        onChange={(e) => saveFeat({ ...features, swarmBudgetTokens: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
                    </label>
                    <label>Max minutes per run{' '}
                      <input type="number" min="0" step="5" style={{ width: 90 }} value={Number(features.swarmBudgetMinutes) || 0}
                        onChange={(e) => saveFeat({ ...features, swarmBudgetMinutes: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
                    </label>
                    <label>Max cost per run (USD){' '}
                      <input type="number" min="0" step="0.5" style={{ width: 90 }} value={Number(features.swarmBudgetUsd) || 0} data-testid="swarm-budget-usd"
                        onChange={(e) => saveFeat({ ...features, swarmBudgetUsd: Math.max(0, Math.round((Number(e.target.value) || 0) * 100) / 100) })} />
                    </label>
                  </div>
                </div>

                <div className="settings-card">
                  <h3><Icon name="Users" size={14} /> Role pools</h3>
                  <RolePoolsEditor orchestrator={orchestrator} saveOrch={saveOrch} />
                </div>

                <InstructionsFileCard
                  title="Swarm instructions (SWARM.md)"
                  intro="How the Swarm supervisor plans, picks models and skills, and reviews, and what every worker must do. The supervisor reads the whole file; workers get the Workers section. Rules marked (enforced) are also checked in code."
                  bridgeName="swarmRules"
                  testId="swarm-rules-card"
                />
              </>
            )}

            {section === 'harness' && (
              <>
                <div className="settings-card">
                  <h3><Icon name="Wrench" size={14} /> Creator Mode · Custom Runtime Tools</h3>
                  <p className="muted" style={{ marginTop: 0 }}>
                    Hot-swappable tools authored by you or the agent (<code>CreateCustomTool</code>). Saved under <code>~/.autobot/custom-tools/</code> and runnable immediately on Node, Bash/PowerShell, or Python.
                  </p>
                  <div className="row">
                    <label>Tool identifier<input value={ctDraft.name} onChange={(e) => setCtDraft({ ...ctDraft, name: e.target.value })} placeholder="repo_health_check" /></label>
                    <label>Runtime
                      <select value={ctDraft.runtime} onChange={(e) => setCtDraft({ ...ctDraft, runtime: e.target.value })}>
                        <option value="node">Node.js</option>
                        <option value="bash">Shell (zsh / PowerShell)</option>
                        <option value="python3">Python 3</option>
                      </select>
                    </label>
                  </div>
                  <label>Description<input value={ctDraft.description} onChange={(e) => setCtDraft({ ...ctDraft, description: e.target.value })} placeholder="Check git & lint status in one command" /></label>
                  <label>Script (receives JSON args in <code>process.env.TOOL_ARGS_JSON</code> &amp; stdin)
                    <textarea rows={4} style={{ width: '100%', marginTop: 5, fontFamily: 'var(--mono)', fontSize: 12, padding: 8, background: 'var(--bg-000)', color: 'var(--text-000)', border: '1px solid var(--border-strong)', borderRadius: 8 }} value={ctDraft.script} onChange={(e) => setCtDraft({ ...ctDraft, script: e.target.value })} />
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <button
                      type="button"
                      className="btn-mini primary"
                      onClick={async () => {
                        setCtMsg('');
                        try {
                          // Hunt 61: "no" in the native question comes back as { ok: false }, not as an error; the
                          // draft was wiped with "Saved" for a tool that was never saved.
                          const r = await window.autobot.customToolSave(ctDraft);
                          if (r && r.ok === false) { setCtMsg(r.error || 'Not saved.'); return; }
                          setCtMsg(`Saved tool "${ctDraft.name}".`);
                          setCtDraft({ name: '', description: '', runtime: 'node', script: 'const args = JSON.parse(process.env.TOOL_ARGS_JSON || "{}");\nconsole.log("ok", args);' });
                          refreshCustomTools();
                        } catch (e) { setCtMsg('Error: ' + String(e?.message || e)); }
                      }}
                    >
                      Save custom tool
                    </button>
                    {ctMsg && <span className="muted" style={{ margin: 0 }}>{ctMsg}</span>}
                  </div>
                  {customTools.length > 0 && (
                    <div className="ct-list">
                      {customTools.map((ct) => (
                        <div key={ct.name} className="ct-row">
                          <div>
                            <b>{ct.name}</b> <span className="muted">({ct.runtime})</span>
                            <div className="muted" style={{ margin: 0 }}>{ct.description}</div>
                          </div>
                          <button type="button" className="btn-mini" onClick={async () => { await window.autobot.customToolDelete(ct.name); refreshCustomTools(); }}>Delete</button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="settings-card">
                  <h3><Icon name="Code" size={14} /> Developer &amp; Agent Capabilities</h3>
                  <label className="check"><input type="checkbox" checked={!!features.extensions} onChange={(e) => saveFeat({ ...features, extensions: e.target.checked })} /> Extensions (custom tools / MCP servers)</label>
                  <label className="check"><input type="checkbox" checked={!!features.developerMode} onChange={(e) => saveFeat({ ...features, developerMode: e.target.checked })} /> Developer mode (debug tools + local exec consent)</label>
                  <label className="check"><input type="checkbox" checked={!!features.buddy} onChange={(e) => saveFeat({ ...features, buddy: e.target.checked })} /> Buddy (pair-hunting co-pilot)</label>
                  <label className="check"><input type="checkbox" checked={!!features.remoteControl} onChange={(e) => saveFeat({ ...features, remoteControl: e.target.checked })} /> Remote Control (Drive / co-browsing session)</label>
                </div>

                <div className="settings-card" data-testid="coding-checks-card">
                  <h3><Icon name="ShieldSearch" size={14} /> Coding checks</h3>
                  <label className="check" data-testid="verify-tests-toggle"><input type="checkbox" checked={features.verifyTests !== false} onChange={(e) => saveFeat({ ...features, verifyTests: e.target.checked })} /> Run related tests after a coding turn</label>
                  <p className="muted">After the agent changes code, Akron also runs the tests that belong to the changed files (same-name tests and tests that import them), capped in files and time, never the whole suite. Failures go back to the agent to fix.</p>
                  <label className="check" data-testid="relevant-code-toggle"><input type="checkbox" checked={features.relevantCode !== false} onChange={(e) => saveFeat({ ...features, relevantCode: e.target.checked })} /> Relevant code at the start of a turn</label>
                  <p className="muted">Before the model reads a coding request, Akron adds a short list of the files and symbols in the project that match it best, so it starts where the work is. Small and time-boxed; skipped for short messages and projects without a code index.</p>
                </div>
              </>
            )}

            {section === 'rea' && (
              <>
                <div className="settings-card">
                  <h3><Icon name="Orbit" size={14} /> Built-In REA Engine (<code>morluto/rea</code>)</h3>
                  <div className="ext-card-status">
                    <div>
                      <span className={'ext-dot' + (reaInfo && reaInfo.connected ? ' on' : '')} />
                      <b>
                        {reaInfo && reaInfo.connected
                          ? `Connected (${reaInfo.toolCount} MCP tools active${reaInfo.version ? ' · v' + reaInfo.version : ''})`
                          : (reaInfo && reaInfo.available ? `Ready (${reaInfo.mode}${reaInfo.version ? ' · v' + reaInfo.version : ''})` : 'Node 22+ or rea-agents not found')}
                      </b>
                      <p className="muted" style={{ margin: '4px 0 0' }}>
                        Built-in reverse engineering across native binaries (Hopper / Ghidra / IDA / Rizin), Electron/ASAR/JS, Android APKs, Apple bundles, firmware, PCAP/HAR captures, and AgentEnv via <code>rea</code>, <code>find_mcp_tools</code>, and bundled skill <code>reverse-engineer-anything</code>.
                      </p>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                    <button
                      type="button"
                      className="btn-mini primary"
                      disabled={reaBusy}
                      onClick={async () => {
                        if (!window.autobot || !window.autobot.reaConnect) return;
                        setReaBusy(true); setReaDiagOut('');
                        try {
                          const r = await window.autobot.reaConnect();
                          if (r && r.status) setReaInfo(r.status); else refreshReaStatus();
                          setReaDiagOut(r && r.ok ? `Connected ${r.toolCount} REA tools.` : `Connect error: ${(r && r.error) || 'unknown'}`);
                        } catch (e) {
                          setReaDiagOut(String((e && e.message) || e));
                        } finally { setReaBusy(false); }
                      }}
                    >
                      <Icon name={reaBusy ? 'Spinner' : 'Refresh'} size={12} className={reaBusy ? 'spin' : ''} /> Connect / Reconnect MCP
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      disabled={reaBusy}
                      onClick={async () => {
                        if (!window.autobot || !window.autobot.reaDoctor) return;
                        setReaBusy(true); setReaDiagOut('');
                        try {
                          const r = await window.autobot.reaDoctor();
                          if (r && r.status) setReaInfo(r.status);
                          setReaDiagOut((r && r.output) || (r && r.error) || 'Doctor finished.');
                        } catch (e) { setReaDiagOut(String((e && e.message) || e)); } finally { setReaBusy(false); }
                      }}
                    >
                      Run REA Doctor
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      disabled={reaBusy}
                      onClick={async () => {
                        if (!window.autobot || !window.autobot.reaInstall) return;
                        setReaBusy(true); setReaDiagOut('Installing/updating rea-agents...');
                        try {
                          const r = await window.autobot.reaInstall();
                          if (r && r.status) setReaInfo(r.status);
                          setReaDiagOut((r && r.output) || (r && r.error) || 'Done.');
                        } catch (e) { setReaDiagOut(String((e && e.message) || e)); } finally { setReaBusy(false); }
                      }}
                    >
                      Install / Update REA
                    </button>
                  </div>
                  {reaInfo && (
                    <div className="ct-list" style={{ marginTop: 12 }}>
                      <div className="ct-row"><span>Node runtime</span><code>{reaInfo.nodeVersion ? `${reaInfo.nodeVersion} (${reaInfo.nodePath})` : 'Not detected'}</code></div>
                      <div className="ct-row"><span>REA package</span><code>{reaInfo.reaPath || 'Unavailable'}</code></div>
                      <div className="ct-row"><span>Bundled skill</span><code>{reaInfo.skillBundled ? 'reverse-engineer-anything (active)' : 'Missing'}</code></div>
                    </div>
                  )}
                  {reaDiagOut && (
                    <pre className="tool-result" style={{ marginTop: 12, maxHeight: 220, overflow: 'auto' }}>{reaDiagOut}</pre>
                  )}
                </div>
              </>
            )}

            {section === 'browser' && (
              <>
                <div className="settings-card" data-testid="browser-ext-card">
                  <h3><Icon name="Globe" size={14} /> Akron Browser Bot · Standalone &amp; Auto-Installer</h3>
                  <div className="ext-card-status">
                    <div>
                      <span className={'ext-dot' + (extStatus && extStatus.extensionConnected ? ' on' : '')} />
                      <b>{(extStatus && extStatus.extensionConnected ? `Connected (v${extStatus.extensionVersion || '1.6.7'})` : extStatus && extStatus.shared ? `Port ${extStatus.port || 8766} is shared with another Akron Code window` : extStatus && extStatus.running === false ? 'The bridge is not running (account menu → Diagnose & repair restarts it)' : 'Listening for extension on ws://127.0.0.1:8766')}</b>
                      <p className="muted" style={{ margin: '4px 0 0' }}>
                        All models configured in Akron Code Desktop are shared automatically at <code>http://127.0.0.1:8766/v1</code> — zero separate API keys required.
                      </p>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button type="button" className="btn-mini" onClick={refreshExtStatus}><Icon name="Refresh" size={12} /> Refresh</button>
                      <button type="button" className="btn-mini" onClick={() => window.autobot.extBridgeOpenFolder && window.autobot.extBridgeOpenFolder()}>
                        <Icon name="Folder" size={12} /> Open Standalone Extension Folder
                      </button>
                    </div>
                  </div>

                  <div className="ct-list" style={{ marginTop: 10 }}>
                    <div className="ct-row">
                      <span>Standalone Folder</span>
                      <code>{(extStatus && extStatus.extensionDir) || '~/Applications/Akron Browser Bot'}</code>
                    </div>
                    {extStatus && extStatus.extensionId && (
                      <div className="ct-row">
                        <span>Signed Extension ID (CRX3)</span>
                        <code>{extStatus.extensionId}</code>
                      </div>
                    )}
                    <div className="ct-row">
                      <span>Detected Default Browser</span>
                      <code>
                        {(extStatus && extStatus.defaultBrowser && extStatus.defaultBrowser.name) || 'Detecting…'}
                        {extStatus && extStatus.preferredChromiumBrowser && extStatus.defaultBrowser && !extStatus.defaultBrowser.isChromium
                          ? ` (Chromium target: ${extStatus.preferredChromiumBrowser.name})`
                          : ''}
                      </code>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                    <button
                      type="button"
                      className="btn-mini primary"
                      data-testid="ext-install-browser-btn"
                      disabled={!!extBusy}
                      onClick={() => handleInstallExtBrowser((extStatus && extStatus.preferredChromiumBrowser && extStatus.preferredChromiumBrowser.id) || '')}
                    >
                      🧩 {extBusy === 'install'
                        ? 'Installing CRX3…'
                        : `Add Akron Web Bot to ${(extStatus && extStatus.preferredChromiumBrowser && extStatus.preferredChromiumBrowser.name) || 'Browser'}`}
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      data-testid="ext-launch-browser-btn"
                      disabled={!!extBusy}
                      onClick={() => handleLaunchExtBrowser((extStatus && extStatus.preferredChromiumBrowser && extStatus.preferredChromiumBrowser.id) || '')}
                    >
                      🚀 {extBusy === 'launch'
                        ? 'Launching…'
                        : `Launch ${(extStatus && extStatus.preferredChromiumBrowser && extStatus.preferredChromiumBrowser.name) || 'Browser'} with Extension Pre-Loaded`}
                    </button>
                  </div>
                  {extActionMsg && (
                    <div className="muted" style={{ marginTop: 8, fontSize: 12, color: extActionMsg.startsWith('⚠️') ? '#f59e0b' : '#34d399' }}>
                      {extActionMsg}
                    </div>
                  )}
                </div>

                <div className="settings-card">
                  <h3>Manual Load Fallback (Any Chromium Browser)</h3>
                  <ol className="muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.65 }}>
                    <li>Click <b>Open Standalone Extension Folder</b> above — it lives outside the app bundle at <code>{(extStatus && extStatus.extensionDir) || '~/Applications/Akron Browser Bot'}</code> with <code>akron-browser-bot.crx</code>.</li>
                    <li>Open <code>{(extStatus && extStatus.preferredChromiumBrowser && extStatus.preferredChromiumBrowser.schemeUrl) || 'chrome://extensions'}</code>, enable <b>Developer mode</b>, click <b>Load unpacked</b>, and select that folder.</li>
                    <li>Open the Akron Browser Bot side panel — it connects automatically with access to <code>akron-default</code>, <code>akron-planner</code>, <code>akron-coder</code>, <code>akron-vision</code>, <code>akron-fast</code>, and <code>akron-longctx</code>, and Desktop agents can drive tabs via <code>ext_browser</code>.</li>
                  </ol>
                  {extStatus && Array.isArray(extStatus.tabs) && extStatus.tabs.length > 0 && (
                    <div className="ct-list" style={{ marginTop: 12 }}>
                      {extStatus.tabs.slice(0, 6).map((t) => (
                        <div key={t.id} className="ct-row">
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.active ? '● ' : ''}{t.title || t.url}</span>
                          <span className="muted" style={{ margin: 0 }}>tab #{t.id}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <BrowserSettingsSection settings={settings} setSettings={setSettings} setNotice={setNotice} />
              </>
            )}

            {section === 'voice' && (
              <>
                <div className="settings-card">
                  <h3><Icon name="Microphone" size={14} /> Built-In Voice Model &amp; Dictation</h3>
                  <p className="muted" style={{ marginTop: 0 }}>
                    Speak into the composer or Code Review comments, or turn on Voice conversation in the composer's answer tools to talk and hear each answer read aloud. Speech is turned into text by your provider's Whisper endpoint when one is set up, by whisper.cpp (whisper-cli) with a ggml model already on this computer, or by the built-in offline Whisper model.
                  </p>
                  <div className="row">
                    <label>Voice recognition engine
                      <select value={settings.voiceEngine || 'auto'} onChange={(e) => setSettings({ ...settings, voiceEngine: e.target.value })}>
                        <option value="auto">Auto (Gateway Whisper → whisper.cpp → Built-in Offline Whisper)</option>
                        <option value="local">On this computer only (whisper.cpp → Built-in Whisper)</option>
                        <option value="gateway">Gateway Whisper only</option>
                      </select>
                    </label>
                    <label>Dictation language
                      <select value={settings.voiceLang || 'en-US'} onChange={(e) => setSettings({ ...settings, voiceLang: e.target.value })}>
                        <option value="en-US">English (US)</option>
                        <option value="en-GB">English (UK)</option>
                        <option value="pl-PL">Polish</option>
                        <option value="de-DE">German</option>
                        <option value="es-ES">Spanish</option>
                        <option value="fr-FR">French</option>
                        <option value="ja-JP">Japanese</option>
                        <option value="zh-CN">Chinese</option>
                      </select>
                    </label>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6 }}>
                    <button type="button" className={'btn-mini ' + (testVoice.state !== 'idle' ? 'primary' : '')} onClick={testVoice.toggle}>
                      <Icon name={testVoice.state === 'transcribing' ? 'Spinner' : 'Microphone'} size={13} className={testVoice.state === 'transcribing' ? 'spin' : ''} />
                      {testVoice.state === 'recording' ? ` Stop recording (${testVoice.seconds}s)` : (testVoice.state === 'transcribing' ? ' Transcribing…' : ' Test Microphone')}
                    </button>
                    {testVoice.statusNote && <span className="muted" style={{ margin: 0 }}>{testVoice.statusNote}</span>}
                    {voiceTestErr && <span style={{ color: '#f87171', fontSize: 12 }}>{voiceTestErr}</span>}
                  </div>
                  {voiceTestOut && (
                    <div className="ct-row" style={{ marginTop: 10 }}>
                      <span>Heard: <b>{voiceTestOut}</b></span>
                    </div>
                  )}
                </div>
              </>
            )}

            {section === 'environments' && (
              <>
                <EnvironmentsSection
                  envState={envState}
                  refreshEnvState={refreshEnvState}
                  onSwitchEnvironment={onSwitchEnvironment}
                  setError={setError}
                  setNotice={setNotice}
                  cwd={cwd}
                />
                <ParadevIntegrationCard setNotice={setNotice} />
              </>
            )}

            {section === 'security' && (
              <>
                <NetworkPrivacyCard Icon={Icon} />
                <div className="settings-card">
                  <h3><Icon name="LockShield" size={14} /> Permissions &amp; Automation</h3>
                  <div className="row">
                    <label>{T('code.permissions')}
                      <select value={permissions} onChange={(e) => setPermissions(e.target.value)}>
                        <option value="auto">{T('code.permissions.auto')}</option>
                        <option value="ask">{T('code.permissions.ask')}</option>
                        <option value="acceptEdits">{T('code.permissions.acceptEdits')}</option>
                        <option value="plan">{T('code.permissions.plan')}</option>
                        <option value="bypass">{T('perm.bypass')}</option>
                      </select>
                    </label>
                  </div>
                  <p className="muted">{T('code.permissions.hint')}</p>
                  <label className="check"><input type="checkbox" checked={!!features.trustedFolders} onChange={(e) => saveFeat({ ...features, trustedFolders: e.target.checked })} /> Trusted folders (pre-approve shell exec in these dirs)</label>
                  <label className="check"><input type="checkbox" checked={!!features.computerUse} onChange={(e) => saveFeat({ ...features, computerUse: e.target.checked })} /> Computer Use (3-OS screen + mouse glide + keyboard + emerald HUD)</label>
                  <label className="check" data-testid="auto-review-toggle" title="Ordinary work runs at once. A push, a password or key, an upload, a delete outside the project, a global install or a message sent for you is checked first by a small fast model against what you asked; if it is not clearly what you asked for, you get the Allow card."><input type="checkbox" checked={features.autoReview !== false} onChange={(e) => saveFeat({ ...features, autoReview: e.target.checked })} /> Auto-Review in Auto mode: risky actions are checked against what you asked before they run</label>
                  <label className="check"><input type="checkbox" checked={!!features.autoApproveAgentTools} onChange={(e) => saveFeat({ ...features, autoApproveAgentTools: e.target.checked })} /> Always allow everything: commands, Computer Use and Akron&apos;s own tools (never asks, like Bypass)</label>
                  <label className="check"><input type="checkbox" checked={!!features.computerUseTeach} onChange={(e) => saveFeat({ ...features, computerUseTeach: e.target.checked })} /> Computer Use — teach &amp; watch/record</label>
                  <label className="check" data-testid="cu-verify-toggle" title="After each click, typed text, key, ax_click or drag, Akron compares the screen and the focused control before and after; if nothing changed it retries once and tells the agent."><input type="checkbox" checked={features.computerUseVerify !== false} onChange={(e) => saveFeat({ ...features, computerUseVerify: e.target.checked })} /> Computer Use — check every action for a visible change (retry once)</label>
                  <div style={{ display: 'flex', gap: 8, margin: '6px 0 10px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn-mini"
                      data-testid="cu-preview-hud-btn"
                      onClick={async () => {
                        try {
                          const r = await window.autobot?.computerUsePreviewHud?.();
                          if (setNotice) setNotice(r && r.previewed ? 'Previewing Computer Use HUD + Stop pill…' : 'HUD preview ready (macOS/Win11/Linux desktop).');
                        } catch (_) {}
                      }}
                    >
                      Preview Emerald Screen HUD
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      data-testid="cu-doctor-btn"
                      onClick={async () => {
                        try {
                          const d = await window.autobot?.computerUseDoctor?.();
                          if (setNotice && d) setNotice(d.ready
                            ? `Computer Use (${d.platform}): Ready · ${d.screen?.width || 0}x${d.screen?.height || 0}`
                            : `Computer Use (${d.platform}): missing ${(d.missing && d.missing.length ? d.missing.join(' + ') : 'OS permissions')} — ${d.hint || 'open System Settings › Privacy & Security and enable it for Akron Code.'}`);
                        } catch (_) {}
                      }}
                    >
                      Check 3-OS Driver Status
                    </button>
                  </div>
                  <DeepdiveAnchor /><label className="check" data-testid="deepdive-toggle" title="Akron's own computer-use agent: it watches your whole screen live and does a job you give it with the real mouse and keyboard, in any app and any browser. Start it from a chat (just ask, or /deepdive) or from the panel below. Moving the mouse or typing pauses it; Escape twice stops it. It needs an OpenAI or Gemini key. Works on macOS and Windows."><input type="checkbox" checked={!!features.deepdive} onChange={(e) => saveFeat({ ...features, deepdive: e.target.checked })} /> Deepdive — Akron&apos;s own live computer agent (any app, any browser, voice)</label>
                  {features.deepdive && <DeepdivePanel settings={settings} setNotice={setNotice} />}
                  <label className="check"><input type="checkbox" checked={!!features.chrome} onChange={(e) => saveFeat({ ...features, chrome: e.target.checked })} /> Chrome control (CDP)</label>
                  {features.chrome && (
                    <div className="row">
                      <label>Chrome host<input value={features.chromeHost} onChange={(e) => saveFeat({ ...features, chromeHost: e.target.value })} /></label>
                      <label>Chrome port<NumberDraftInput min={1} max={65535} step={1} integer clamp={false} live={false} value={features.chromePort} onCommit={(n) => saveFeat({ ...features, chromePort: n })} /></label>
                    </div>
                  )}
                  <label className="check"><input type="checkbox" checked={!!features.bridges} onChange={(e) => saveFeat({ ...features, bridges: e.target.checked })} /> Bot bridges (webhook server for hearthbot/slackbot/teamsbot/webagent)</label>
                </div>

                <div className="settings-card">
                  <PermissionRulesSection cwd={cwd} setNotice={setNotice} />
                </div>

                <div className="settings-card">
                  <ComplianceSection compliance={compliance} setCompliance={setCompliance} />
                </div>
              </>
            )}

            {section === 'skills' && (
              <>
                <div className="settings-card">
                  <h3><Icon name="Lightbulb" size={14} /> Skills</h3>
                  <SkillsViewBody skills={skills} toggleSkill={toggleSkill} setAllSkills={setAllSkills} refreshSkills={refreshSkills} />
                </div>
                <div className="settings-card">
                  <h3><Icon name="Plugin" size={14} /> Plugins &amp; Connectors</h3>
                  <PluginsViewBody onOpenGdrive={onOpenGdrive} gdriveState={gdriveState} />
                </div>
              </>
            )}

            {section === 'git' && (
              <>
                <GitAccountsSettingsSection />
                <BugBotRelayCard setNotice={setNotice} />
                <LinearAgentCard setNotice={setNotice} />
              </>
            )}

            {section === 'mcp' && (
              <>
                <div className="settings-card">
                  <McpView mcpServers={mcpServers} mcpForm={mcpForm} setMcpForm={setMcpForm} connectMcp={connectMcp} disconnectMcp={disconnectMcp} />
                </div>
              </>
            )}

            {section === 'agentsmd' && (
              <AgentsMdSection cwd={cwd} setNotice={setNotice} />
            )}

            {section === 'memory' && (
              <>
                <div className="settings-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <h3 style={{ margin: 0 }}><Icon name="Memory" size={14} /> Long-Term Memory</h3>
                    <button type="button" className="btn-mini" onClick={() => setSection('agentsmd')}>Edit AGENTS.md →</button>
                  </div>
                  <label className="check"><input type="checkbox" checked={settings.useMemory} onChange={(e) => setSettings({ ...settings, useMemory: e.target.checked })} /> Inject long-term memory into prompts</label>
                  <MemoryView memory={memory} addMemory={addMemory} clearMemory={clearMemory} convs={convs} provider={provider} cwd={cwd || ''} onMemoryChanged={refreshMemory} onJumpToMessage={onJumpToMessage} />
                </div>
                <DocsIndexCard Icon={Icon} setNotice={setNotice} />
                <div className="settings-card">
                  <h3><Icon name="Book" size={14} /> Notebooks</h3>
                  <NotebooksView notebooks={notebooks} activeNotebook={activeNotebook} notebookCells={notebookCells} setNotebookCells={setNotebookCells} openNotebook={openNotebook} newNotebook={newNotebook} saveActiveNotebook={saveActiveNotebook} deleteActiveNotebook={deleteActiveNotebook} />
                </div>
              </>
            )}

            {section === 'worktrees' && (
              <>
                <div className="settings-card">
                  <h3><Icon name="GitBranch" size={14} /> Branch prefix</h3>
                  <p className="muted" style={{ margin: '0 0 8px' }}>Added to the start of every branch name Akron creates on its own (Swarm and sub-agent worktrees), e.g. <code>akron/swm-…</code>. Leave empty for none.</p>
                  <input aria-label="Branch prefix"
                    className="text-input"
                    value={settings.branchPrefix || ''}
                    placeholder="e.g. akron"
                    onChange={(e) => setSettings({ ...settings, branchPrefix: e.target.value.replace(/[^\w.-]+/g, '-') })}
                    style={{ maxWidth: 260 }}
                  />
                </div>
                <div>
                  <h3 className="oc-sec-title">Create isolated git worktree</h3>
                  <div className="settings-card">
                    <p className="muted" style={{ marginTop: 0 }}>
                      Check out another branch in a parallel directory without disturbing your active workspace. Switch any session into a worktree in one click.
                    </p>
                    <div className="row">
                      <label>New or existing branch
                        <input value={wtBranch} onChange={(e) => setWtBranch(e.target.value)} placeholder="feat/native-win32-perf" />
                      </label>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <button
                        type="button"
                        className="btn-mini primary"
                        disabled={wtBusy || !wtBranch.trim()}
                        onClick={async () => {
                          if (!window.autobot || !window.autobot.worktreeAdd) return;
                          setWtBusy(true); setWtMsg('');
                          try {
                            const r = await window.autobot.worktreeAdd(cwd || undefined, wtBranch.trim());
                            if (r && r.ok) {
                              setWtInfo(r);
                              setWtBranch('');
                              setWtMsg(`✅ Created worktree at ${r.path}`);
                            } else {
                              setWtMsg(`❌ ${(r && r.error) || 'Failed to create worktree'}`);
                            }
                          } finally { setWtBusy(false); }
                        }}
                      >
                        <Icon name="GitBranch" size={12} /> Create worktree
                      </button>
                      <button type="button" className="btn-mini" onClick={refreshWorktrees}><Icon name="Refresh" size={12} /> Refresh</button>
                      {wtMsg && <span className="muted" style={{ margin: 0 }}>{wtMsg}</span>}
                    </div>
                  </div>
                </div>

                <div>
                  <h3 className="oc-sec-title">Repository worktrees {wtInfo.root ? `(${wtInfo.worktrees.length})` : ''}</h3>
                  <div className="oc-group">
                    {!wtInfo.isRepo ? (
                      <div className="oc-row"><div className="oc-row-meta"><div className="oc-row-title">Open a git repository workspace to inspect worktrees</div><div className="oc-row-sub">Current workspace: {cwd || '~'}</div></div></div>
                    ) : wtInfo.worktrees.map((w) => (
                      <div key={w.path} className="oc-row">
                        <div className="oc-row-meta">
                          <div className="oc-row-title">{w.branch || '(detached)'} {w.main ? '· main' : ''}</div>
                          <div className="oc-row-sub">{w.path} {w.head ? `· ${w.head}` : ''}</div>
                        </div>
                        <div className="oc-row-ctrl">
                          <button type="button" className="btn-mini" onClick={() => { if (setCwd) { setCwd(w.path); setWtMsg(`✅ Workspace switched to ${w.path}`); } }}>
                            {cwd === w.path ? 'Active' : 'Use'}
                          </button>
                          {/* Item 57k: checked before it goes (changed, new and ignored files); the branch stays. */}
                          {!w.main && <WorktreeActions path={w.path} onChanged={refreshWorktrees} setMsg={setWtMsg} />}
                        </div>
                      </div>
                    ))}
                  </div>
                  {wtInfo.isRepo && <SleepingWorktrees root={wtInfo.root} onWoke={refreshWorktrees} setMsg={setWtMsg} />}
                </div>
              </>
            )}

            {section === 'server' && (
              <div>
                <PhoneLinkCard setNotice={setNotice} />
                <div className="settings-card"><RemoteServerToggle features={features} saveFeat={saveFeat} /></div>
                <h3 className="oc-sec-title">Local Host &amp; Bridge Endpoints</h3>
                <div className="oc-group">
                  <div className="oc-row">
                    <div className="oc-row-meta">
                      <div className="oc-row-title">Local Gateway API (Zero-Key Extension Bridge)</div>
                      <div className="oc-row-sub"><code>{(serverMeta && serverMeta.url) || 'http://127.0.0.1:8766'}</code> · {!serverMeta ? 'Checking…' : serverMeta.shared ? 'Shared with another Akron Code window' : serverMeta.extensionConnected ? 'Akron Browser Bot connected' : serverMeta.running ? 'Ready for connections' : 'Not running'}</div>
                    </div>
                    <div className="oc-row-ctrl">
                      <button type="button" className="btn-mini" onClick={() => { navigator.clipboard?.writeText((serverMeta && serverMeta.url) || 'http://127.0.0.1:8766'); setError('✅ Copied server URL'); }}>Copy URL</button>
                      <button type="button" className="btn-mini" aria-label="Refresh" title="Refresh" onClick={refreshServerMeta}><Icon name="Refresh" size={12} /></button>
                    </div>
                  </div>
                  <div className="oc-row">
                    <div className="oc-row-meta">
                      <div className="oc-row-title">WebSocket Control Channel</div>
                      <div className="oc-row-sub"><code>{(serverMeta && serverMeta.wsUrl) || 'ws://127.0.0.1:8766'}</code> · {!serverMeta ? 'Checking…' : serverMeta.shared ? 'Shared with another Akron Code window' : `${serverMeta.connectedClients || 0} client(s)`}</div>
                    </div>
                  </div>
                  <div className="oc-row">
                    <div className="oc-row-meta">
                      <div className="oc-row-title">Host Runtime</div>
                      <div className="oc-row-sub">{serverMeta ? `${serverMeta.platform} / ${serverMeta.arch} · PID ${serverMeta.pid}` : 'Akron Code Desktop Host'}</div>
                    </div>
                  </div>
                </div>
                <OutboundRelaySection setNotice={setNotice} />
              </div>
            )}

            {section === 'shortcuts' && <ShortcutsEditor setNotice={setNotice} />}

            {section === 'usage' && <UsageHistorySection />}

            {section === 'storage' && <StorageSection setNotice={setNotice} />}

            {section === 'runtimes' && (
              <>
                <DependenciesAndUpdaterSection setNotice={setNotice} updateSettings={<AppUpdateSettingsSection settings={settings} setSettings={setSettings} />} />
                <div className="settings-card">
                  <RuntimesSection />
                </div>
              </>
            )}

            {section === 'system' && (
              <>
                {/* Theme, surface, fonts: Appearance. Auto-Switch Brain: Orchestrator.
                    Memory toggle: Memory. Runtimes: Runtimes & Updates. One home each. */}
                <div className="settings-card">
                  <h3>{T('settings.behavior')}</h3>
                  <div className="row">
                    <label>{T('settings.locale')}
                      <select value={settings.locale || 'en'} onChange={(e) => setSettings({ ...settings, locale: e.target.value })}>
                        {LOCALES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                      </select>
                    </label>
                  </div>
                  <LinkOpenRow />
                  {window.autobot && window.autobot.storeCopy
                    ? <p className="muted">To start Akron Code when you sign in, turn it on in Windows Settings › Apps › Startup.</p>
                    : <label className="check"><input type="checkbox" checked={!!settings.launchAtLogin} onChange={(e) => setSettings({ ...settings, launchAtLogin: e.target.checked })} /> Launch Akron Code at login</label>}
                  <label className="check"><input type="checkbox" checked={!!features.quickEntry} onChange={(e) => saveFeat({ ...features, quickEntry: e.target.checked })} /> Quick Entry (global hotkey CmdOrCtrl+Shift+Space)</label>
                </div>
                <WorkStyleCard settings={settings} setSettings={setSettings} />
                <SettingsSyncCard setNotice={setNotice} />

                <ApplicationSettingsSection settings={settings} setSettings={setSettings} features={features} saveFeat={saveFeat} setNotice={setNotice} />
                {/* Health & Reset: the one home for Akron Doctor and Reset all settings. */}
                <DoctorPanel convs={convs} setConvs={setConvs} setNotice={setNotice} />
                <ResetAllCard settings={settings} setSettings={setSettings} features={features} saveFeat={saveFeat} setNotice={setNotice} />
              </>
            )}

            {section === 'project' && (
              <ProjectSettingsPanel
                cwd={cwd}
                setCwd={setCwd}
                projects={projects}
                setProjects={setProjects}
                activeProject={activeProject}
                setActiveProject={setActiveProject}
                skills={skills}
                mcpServers={mcpServers}
                setNotice={setNotice}
              />
            )}

            {section === 'migrate' && (
              <MigrationWizard cwd={cwd} setNotice={setNotice} settings={settings} setSettings={setSettings} convs={convs} />
            )}

            {section === 'about' && (
              AboutSectionComponent ? <AboutSectionComponent theme={settings.theme || 'dark'} setNotice={setNotice} /> : (renderAboutSection ? renderAboutSection('about') : null)
            )}

            {section === 'feedback' && (
              <GiveFeedbackSection settings={settings} provider={provider} setNotice={setNotice} />
            )}

            <ResetSectionFooter key={section} section={section} label={activeMeta.label} settings={settings} setSettings={setSettings} features={features} saveFeat={saveFeat} setNotice={setNotice} />
            </div>
          </div>

          <footer className="settings-foot">
            <div className="settings-foot-inner">
              <span className="muted" style={{ margin: 0 }}>{formatFooterModelSummary(provider, orchestrator)}</span>
              <div className="modal-actions">
                <button onClick={testProvider}>Test connection</button>
                <button className="primary" onClick={onClose}>{T('settings.done')}</button>
              </div>
            </div>
          </footer>
        </section>
      </div>
    </div>
  );
}

// QuestionModal extracted to src/features/AppModals.jsx
