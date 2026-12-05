import React, { useState, useEffect, useCallback, useRef } from 'react';
import { LookLayoutCard, WorkStyleCard, PluginAppearanceCard } from '../firstrun/FirstRunSettings.jsx';
import { NetworkPrivacyCard } from './NetworkPrivacyCard.jsx';
import { formatFooterModelSummary } from '../../utils/sessionModelState.js';
import { Icon } from '../Icon.jsx';
import { LOCALES } from '../../i18n.js';
import { normBase, LOCAL_BASE } from '../../providerstatus-ui.mjs';
import { shortcutLabels } from '../../ide/shortcuts.js';
import { useVoiceDictation } from '../../voice';
import { PRESETS, PRESET_KEYS, useDismiss, SOUND_PRESETS, playUiSound, sendDesktopNotification, HARNESS_PROFILES } from '../../utils/appHelpers.jsx';
import { ProjectSettingsPanel } from './ProjectSettingsPanel.jsx';

const SETTINGS_GROUP_LABELS = { general: 'General', models: 'Models', agent: 'Agent', code: 'Code', integrations: 'Integrations', system: 'System' };
import { MigrationWizard } from './MigrationWizard.jsx';
import { PhoneLinkCard } from './PhoneLinkCard.jsx';
import { AkronTinyCard, ApplicationSettingsSection, AppUpdateSettingsSection, RemoteServerToggle, AppearanceStudioSection, BrowserSettingsSection, ModelsAndLimitsSection, GiveFeedbackSection, MediaStudioApiKeysSection, AutoSwitchBrainSection, FreeLLMAPISection } from './ExtendedSettingsPanels.jsx';
import { syncProviderForOrchestratorToggle } from '../../utils/settingsPersistence.js';
import { hasConfiguredOrchestratorModels, ORCH_SETUP_NOTICE } from '../../utils/tutorialPresets.js';
import { OrchPaidProvidersPanel } from './OrchPaidProvidersPanel.jsx';
import { AgentsMdSection } from './AgentsMdSection.jsx';
import { DoctorPanel, ResetAllCard, ResetSectionFooter } from './HealthResetPanel.jsx';
import { ParadevIntegrationCard } from './ParadevIntegrationCard.jsx';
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
import { openBilling } from '../../utils/plans.js';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';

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
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [section]);

  // Editing an endpoint/model by hand means this is no longer a signed-in
  // subscription selection — drop the OAuth binding so the gateway path wins.
  const set = (k) => (e) => setProvider({ ...provider, [k]: e.target.value, ...(k === 'baseURL' || k === 'apiKey' ? { oauthProvider: '', transport: '', accessToken: '', oauth: false } : {}) });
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
        setProvider((v) => ({ ...v, baseURL: base, model: first.name, apiKey: '', supportsTools: true }));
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
        setExtActionMsg(
          targets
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
    onTranscript: (t) => setVoiceTestOut(t),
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
  const visibleSections = q
    ? SETTINGS_SECTIONS.filter((s) => s.label.toLowerCase().includes(q) || s.keys.includes(q) || s.sub.toLowerCase().includes(q))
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
    if (id === 'rea') return reaInfo && reaInfo.locked ? 'Pro' : reaInfo && reaInfo.connected ? `${reaInfo.toolCount}` : (reaInfo && reaInfo.available ? 'Ready' : '');
    if (id === 'browser') return extStatus && extStatus.locked ? 'Pro' : extStatus && extStatus.extensionConnected ? 'Live' : extStatus && extStatus.shared ? 'Shared' : '8766';
    if (id === 'server') return extStatus && extStatus.locked ? 'Off' : extStatus && extStatus.shared ? 'Shared' : '8766'; // Free: the gateway does not listen
    if (id === 'voice') return settings.voiceEngine === 'local' ? 'Whisper' : 'Auto';
    if (id === 'security') return permissions;
    if (id === 'appearance') return settings.theme || 'dark';
    if (id === 'about') return appVer ? `v${appVer}` : '';
    return '';
  };

  return (
    <div className="modal-overlay settings-fullscreen" onClick={onClose}>
      <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
        <aside className="settings-sidebar" aria-label="Settings categories">
          <button type="button" className="settings-back-btn" onClick={onClose}>
            <Icon name="ArrowLeft" size={14} />
            <span>Back to app</span>
          </button>
          <div className="settings-filter">
            <Icon name="Search" size={13} />
            <input
              value={navFilter}
              onChange={(e) => setNavFilter(e.target.value)}
              placeholder="Search settings…"
            />
          </div>
          <nav className="settings-nav">
            {visibleSections.map((s, idx) => {
              const badge = badgeFor(s.id);
              const showSep = !q && idx > 0 && visibleSections[idx - 1].group !== s.group;
              return (
                <React.Fragment key={s.id}>
                  {!q && (idx === 0 || showSep) && <div className="settings-nav-group">{SETTINGS_GROUP_LABELS[s.group] || ''}</div>}
                  <button
                    type="button"
                    className={'settings-nav-btn' + (section === s.id ? ' on' : '')}
                    onClick={() => setSection(s.id)}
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
              <button type="button" className="icon-btn" onClick={onClose} title="Close settings">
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
                      <input type="password" autoFocus value={stage.apiKey} onChange={(e) => setStage({ ...stage, apiKey: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') commitStage(); }} placeholder="sk-…" />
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
                  <label>Base URL<input value={provider.baseURL} onChange={set('baseURL')} placeholder="http://localhost:11434/v1" /></label>
                  <label>API Key (optional)<input value={provider.apiKey} onChange={(e) => { const v = e.target.value; setProvider({ ...provider, apiKey: v }); setKeyForEntry(provider.baseURL, v); }} placeholder="sk-…" /></label>
                  <label>Model<input value={provider.model} onChange={set('model')} placeholder="llama3.1" /></label>
                  <div className="row">
                    <label>Temperature<input type="number" step="0.1" value={provider.temperature} onChange={set('temperature')} /></label>
                    <label>Max tokens<input type="number" value={provider.maxTokens} onChange={set('maxTokens')} /></label>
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
                    onChange={(nextTypo) => setSettings({ ...settings, typography: nextTypo })}
                    setNotice={setNotice}
                  />
                </div>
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
                          <select className="oc-select" value={soundCfg[row.k] || 'none'} onChange={(e) => setSoundPreset(row.k, e.target.value)}>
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
                        <select className="oc-select" value={settings.harnessProfile || 'full'} onChange={(e) => setSettings({ ...settings, harnessProfile: e.target.value })}>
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
                  <p className="muted" style={{ marginTop: 0 }}>Limits for one Swarm run. When the token budget is spent no new worker starts; when the time budget is up, running workers stop. Finished work is kept and the reason is reported. 0 = no limit.</p>
                  <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                    <label>Max tokens per run{' '}
                      <input type="number" min="0" step="10000" style={{ width: 120 }} value={Number(features.swarmBudgetTokens) || 0}
                        onChange={(e) => saveFeat({ ...features, swarmBudgetTokens: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
                    </label>
                    <label>Max minutes per run{' '}
                      <input type="number" min="0" step="5" style={{ width: 90 }} value={Number(features.swarmBudgetMinutes) || 0}
                        onChange={(e) => saveFeat({ ...features, swarmBudgetMinutes: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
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
                          await window.autobot.customToolSave(ctDraft);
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
              </>
            )}

            {section === 'rea' && (
              <>
                <div className="settings-card">
                  <h3><Icon name="Orbit" size={14} /> Built-In REA Engine (<code>morluto/rea</code>)</h3>
                  <div className="ext-card-status">
                    <div>
                      <span className={'ext-dot' + (reaInfo && reaInfo.connected && !reaInfo.locked ? ' on' : '')} />
                      <b>
                        {reaInfo && reaInfo.locked
                          ? 'Part of Pro and Lifetime: REA does not start on Free'
                          : reaInfo && reaInfo.connected
                          ? `Connected (${reaInfo.toolCount} MCP tools active${reaInfo.version ? ' · v' + reaInfo.version : ''})`
                          : (reaInfo && reaInfo.available ? `Ready (${reaInfo.mode}${reaInfo.version ? ' · v' + reaInfo.version : ''})` : 'Node 22+ or rea-agents not found')}
                      </b>
                      <p className="muted" style={{ margin: '4px 0 0' }}>
                        Built-in reverse engineering across native binaries (Hopper / Ghidra / IDA / Rizin), Electron/ASAR/JS, Android APKs, Apple bundles, firmware, PCAP/HAR captures, and AgentEnv via <code>rea</code>, <code>find_mcp_tools</code>, and bundled skill <code>reverse-engineer-anything</code>.
                      </p>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                    {reaInfo && reaInfo.locked && (
                      <button type="button" className="btn-mini primary" onClick={() => openBilling()}>Upgrade</button>
                    )}
                    <button
                      type="button"
                      className={'btn-mini' + (reaInfo && reaInfo.locked ? '' : ' primary')}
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
                      <b>{extStatus && extStatus.locked ? 'Part of Pro and Lifetime: the Browser Bot does not run on Free' : (extStatus && extStatus.extensionConnected ? `Connected (v${extStatus.extensionVersion || '1.6.7'})` : extStatus && extStatus.shared ? `Port ${extStatus.port || 8766} is shared with another Akron Code window` : extStatus && extStatus.running === false ? 'The bridge is not running (account menu → Diagnose & repair restarts it)' : 'Listening for extension on ws://127.0.0.1:8766')}</b>
                      <p className="muted" style={{ margin: '4px 0 0' }}>
                        {extStatus && extStatus.locked
                          ? 'Upgrade to Pro or Lifetime to install the Browser Bot and share your models with it.'
                          : <>All models configured in Akron Code Desktop are shared automatically at <code>http://127.0.0.1:8766/v1</code> — zero separate API keys required.</>}
                      </p>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {extStatus && extStatus.locked && (
                        <button type="button" className="btn-mini primary" onClick={() => openBilling()}>Upgrade</button>
                      )}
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
                  <label className="check"><input type="checkbox" checked={!!features.chrome} onChange={(e) => saveFeat({ ...features, chrome: e.target.checked })} /> Chrome control (CDP)</label>
                  {features.chrome && (
                    <div className="row">
                      <label>Chrome host<input value={features.chromeHost} onChange={(e) => saveFeat({ ...features, chromeHost: e.target.value })} /></label>
                      <label>Chrome port<input type="number" value={features.chromePort} onChange={(e) => saveFeat({ ...features, chromePort: Number(e.target.value) })} /></label>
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

            {section === 'git' && <GitAccountsSettingsSection />}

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
                  <input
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
                      <div className="oc-row-sub"><code>{(serverMeta && serverMeta.url) || 'http://127.0.0.1:8766'}</code> · {!serverMeta ? 'Checking…' : serverMeta.locked ? 'Off on Free (part of Pro and Lifetime)' : serverMeta.shared ? 'Shared with another Akron Code window' : serverMeta.extensionConnected ? 'Akron Browser Bot connected' : serverMeta.running ? 'Ready for connections' : 'Not running'}</div>
                    </div>
                    <div className="oc-row-ctrl">
                      <button type="button" className="btn-mini" onClick={() => { navigator.clipboard?.writeText((serverMeta && serverMeta.url) || 'http://127.0.0.1:8766'); setError('✅ Copied server URL'); }}>Copy URL</button>
                      <button type="button" className="btn-mini" onClick={refreshServerMeta}><Icon name="Refresh" size={12} /></button>
                    </div>
                  </div>
                  <div className="oc-row">
                    <div className="oc-row-meta">
                      <div className="oc-row-title">WebSocket Control Channel</div>
                      <div className="oc-row-sub"><code>{(serverMeta && serverMeta.wsUrl) || 'ws://127.0.0.1:8766'}</code> · {!serverMeta ? 'Checking…' : serverMeta.locked ? 'Off on Free' : serverMeta.shared ? 'Shared with another Akron Code window' : `${serverMeta.connectedClients || 0} client(s)`}</div>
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

            {section === 'shortcuts' && (() => {
              const sc = shortcutLabels();
              return (
                <div>
                  <h3 className="oc-sec-title">Keyboard Shortcuts</h3>
                  <div className="oc-group">
                    {[
                      ['New conversation tab', sc.newTab],
                      ['Quick Open / Command Center', sc.quickOpen],
                      ['Jump to a chat, branch, PR or port (agent view)', sc.jumpTo],
                      ['Inline AI Edit', sc.inlineEdit],
                      ['Project Search & Replace', sc.globalSearch],
                      ['Go to Symbol in Editor', sc.goToSymbol],
                      ['Toggle Terminal / Problems (IDE view)', sc.toggleTerminal],
                      ['Toggle Sidebar / Agent Dock', sc.toggleAgent],
                      ['Find in Chat / Terminal', sc.find],
                      ['Open Settings', sc.settings],
                      ['Slash actions & skills menu', '/'],
                      ['File & agent @mentions', '@'],
                      ['Quick Entry global launcher', sc.quickEntry],
                    ].map(([title, kbd]) => (
                      <div key={title} className="oc-row">
                        <div className="oc-row-meta"><div className="oc-row-title">{title}</div></div>
                        <div className="oc-row-ctrl"><span className="oc-kbd">{kbd}</span></div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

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
                  <label className="check"><input type="checkbox" checked={!!settings.launchAtLogin} onChange={(e) => setSettings({ ...settings, launchAtLogin: e.target.checked })} /> Launch Akron Code at login</label>
                  <label className="check"><input type="checkbox" checked={!!features.quickEntry} onChange={(e) => saveFeat({ ...features, quickEntry: e.target.checked })} /> Quick Entry (global hotkey CmdOrCtrl+Shift+Space)</label>
                </div>
                <WorkStyleCard settings={settings} setSettings={setSettings} />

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
              <MigrationWizard cwd={cwd} setNotice={setNotice} settings={settings} setSettings={setSettings} />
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
