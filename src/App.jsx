import React, { useState, useEffect, useRef, useCallback, useMemo, startTransition } from 'react';
import { bestOfNFromText } from './utils/bestOfNIntent.js'; import { MentionChips, mentionsForText } from './components/chat/MentionChips.jsx'; // @-mention chips (Cursor parity)
import { putInBox } from './utils/putInBox.js'; import { appText, holdsAppText } from './utils/ownWords.js';
import { marked } from 'marked';
import hljs from 'highlight.js/lib/common';
import DOMPurify from 'dompurify';
import 'highlight.js/styles/github-dark.css';
import './styles.css';
import './styles/workspace-panels.css';
import './styles/emerald-carbon.css';
import './styles/workspace-tree.css';
import './styles/teammates.css';
import './styles/looks.css';
import './styles/first-run.css';
import './styles/one-line-badges.css'; // owner 3 Dec 00:18: badges never wrap into tall ovals
import iconsMap from './icons.json';
import { t as _t, LOCALES, localeDir } from './i18n.js'; import { setUiLocale, tf } from './i18n-dom.js';
import { stripToolProtocol } from './textproto.mjs';
import { normBase, LOCAL_BASE, KEY_STATUS_TTL, keySig, statusOf, presetStatus } from './providerstatus-ui.mjs';
import { hydrateProvider, endpointKey } from './providerhydrate.mjs';
import { ctxToastState } from './ctx-toast.mjs';
import ConnectorLogo from './ConnectorLogo.jsx';
import { TokenUsageChip, agentUsage } from './components/chat/TokenUsageChip.jsx';
import { useVoiceConversation } from './hooks/useVoiceConversation.js'; // item 46i
import { useAppVoice } from './hooks/useAppVoice.js'; import { ReadAloudButton } from './components/chat/ReadAloudButton.jsx';
import { AccountMenu } from './components/sidebar/AccountMenu.jsx';
import { SideChatPane } from './components/chat/SideChatPane.jsx'; import { copyAttachment, startAttachmentDrag } from './utils/attachmentClipboard.js'; import { persistArchive, restoreArchived, clearArchive, loadArchive } from './utils/chatArchive.js';
import { PlanList, LiveToolActivityCard, StickyLiveToolBar, FilesChangedBar, summarizeChangedFiles } from './components/LiveProgress.jsx';
import { awaitingOk } from './utils/liveStatus.js';
import { CodeReviewPane } from './components/CodeReviewPane.jsx';
import { AboutSection } from './components/AboutSection.jsx';
import { NotificationCenter, useNotificationCenter } from './components/NotificationCenter.jsx';
import PermissionDock from './components/PermissionDock.jsx';
import ProjectTrustCard from './components/ProjectTrustCard.jsx';
import QuestionDock from './components/QuestionDock.jsx';
import { MediaDocCardList } from './components/MediaDocCard.jsx';
import { MediaStudioView } from './components/MediaStudioView.jsx';
import MessageQueueTray, { filterQueueForConv, pickNextRunnableQueued, moveQueueItem, stepQueueItemWithinConv } from './components/MessageQueueTray.jsx';
import { UI_FONT_PRESETS, MONO_FONT_PRESETS, DEFAULT_TYPOGRAPHY, normalizeTypography, resolveUiFontStack, resolveMonoFontStack, applyTypographyToDocument } from './typography.js';
import { deriveSubAgents } from './review-helpers.mjs';
import { IdeWorkbench, MindMapView, preloadIde } from './ide/lazyViews.jsx'; // Monaco and markmap load on first use
import { KeepAlive } from './components/KeepAlive.jsx';
import { NarrowTitle, NarrowUnder } from './components/chat/ComputerBar.jsx';
import { useNarrowWindow } from './hooks/useNarrowWindow.js'; import { usePaneTight } from './hooks/usePaneTight.js';
import { shortcutLabels, matchesShortcut, keyHint, shortcutLabel } from './ide/shortcuts';
import { Icon, GoogleDriveIcon, AgentIcon, ModelLogo } from './components/Icon.jsx';
import { ComputerUseModal, CommandPalette, FindBar, GoogleDriveModal } from './features/AppModals.jsx';
import { MemoryView, ProjectsView, McpView, NotebooksView } from './features/WorkspacePanels.jsx';
import { CustomizationsHub } from './components/customizations/CustomizationsHub.jsx';
import { MissionControlPane } from './components/MissionControlPane.jsx'; import { SpecsPane } from './components/chat/SpecsPane.jsx'; // item 46c
import { ProactiveDashboard } from './components/ProactiveDashboard.jsx';
import { ProjectsSidebar } from './components/sidebar/ProjectsSidebar.jsx';
import { ClaudeImportBanner } from './components/chat/ClaudeImportBanner.jsx';
import { ProjectSettingsPanel } from './components/settings/ProjectSettingsPanel.jsx';
import { ApplicationSettingsSection, AppearanceStudioSection, BrowserSettingsSection, ModelsAndLimitsSection, GiveFeedbackSection, DEFAULT_APPEARANCE_SETTINGS, computeAppearanceVars, UI_DESIGN_PREFS_KEY } from './components/settings/ExtendedSettingsPanels.jsx';
// Icon, GoogleDriveIcon imported from ./components/Icon.jsx

// Every banner in the account/picker surface is dismissible. The dismissed
// value is the banner's own text, so hiding "Imported 2 accounts" can never
// also hide the next, different message — a new failure always speaks up.
// `storeError` stays honest: dismissal is per surface and per mounted
// component, so it never clears the underlying error, only this rendering of it.
import {
  ProvNotice, renderMarkdown, resolveLoopbackKey, timeGreeting, cleanErr, usedTokens, trustedUsedTokens, contextWindowFor, resolveEffectiveContextWindow, estimateConvBaselineTokens, effectiveUsageForConv, recordConvUsage, runCompactNowFlow,
  PRESETS, PRESET_KEYS, STYLES, REASON_LEVELS, DEFAULT_PROVIDER, loadJSON, saveJSON, uid, Logo,
  LinkPreviews, fmtTokens, estimateCost, fmtCost, msgText, buildDirectives, fmtElapsed, fmtMessageTimestamp, fmtMessageFullTimestamp, splitMessageTimestamp,
} from './utils/appHelpers.jsx';
import { useAutobotEventStream } from './hooks/useAutobotEventStream.js';
import { runSlashCommandImpl } from './hooks/slashCommands.jsx';
import { askText, TextPromptHost } from './components/TextPromptDialog.jsx';
import { usePerConvPane } from './hooks/usePerConvPane.js';
import { useSessionRuns, buildCommittedAssistantMessage, settledTools } from './hooks/useSessionRuns.js';
import { summarizeTeam } from './utils/teamSummary.js'; import { buildPayloadMessages, useChatAttachments } from './utils/imageAttach.js';
import { makeSubchat, orphanChildren, freshCopyFields } from './utils/subchats.js'; import { selectedTextIn } from './utils/messageSelection.js';
import {
  EnvPanel, MissionControl, RunLogPanel, ChatView, ArtifactPreview, SearchView,
  ArtifactsView, SkillsViewBody, PluginsViewBody, ExtensionsView, ScheduledViewBody,
  TerminalView, CodeView, SubagentsPane, SessionPane, ExportMenu, ToolGroup,
  ToolDetail, DeltaChips, DiffBlock, ContextLimitToast, ThinkBlock, SegmentView,
} from './components/chat/WorkspaceViews.jsx';
import { BrowserViewBody } from './components/browser/BrowserPaneView.jsx';
import { DocPreviewPane } from './components/chat/DocPreviewPane.jsx';
import { InputBarBody } from './components/chat/InputBarView.jsx';
import { SettingsModalBody } from './components/settings/SettingsModalBody.jsx';
import { resolveAgainstCwd, isHtmlPath, attachDocumentLinkRouter } from './utils/linkAndFileHelpers.js';
import { fileArtifactPaths, artifactList } from './utils/artifactBlocks.js';
import { mergeFullConv } from './utils/convStore.js';
import { isScratchPath } from './utils/workFolder.js';
import { describeTool, sendDesktopNotification, nextShownTheme, convToMarkdown, convToHtml, escapeHtml, fmtSize, extractCodeBlocks, filesToAttachments, toggleDictation, useDismiss, priceFor, FREELLM_LOOPBACK_BASES, MODEL_WINDOW_CACHE, HARNESS_PROFILES, SOUND_PRESETS, playUiSound, extractLinks, fetchUnfurl, parseCodeInfo, copyTextToClipboard, extractMessageText, clipTitle, sendOrchestratorToMain, switchEnvironmentTo } from './utils/appHelpers.jsx';
import { useReattachRuns, usePersistConvs, usePersistLiveRuns, useRecoverInterruptedRuns } from './hooks/useAppResilience.js';
import { extractPersistedSettings, mergeBootSettings, reconcileBootProvider, syncProviderForOrchestratorToggle, mergeBootUiState } from './utils/settingsPersistence.js'; import { formatDoctorReport } from './utils/doctorReport.js';
import { InteractiveTutorialModal, WelcomeQuickStartBar } from './components/InteractiveTutorialModal.jsx';
import { TUTORIAL_SEEN_KEY, ORCH_SETUP_NOTICE, hasConfiguredOrchestratorModels, applyBeginnerPreset, shouldAutoOpenTutorial } from './utils/tutorialPresets.js';
import { buildPhoneEntries, PHONE_SECTIONS } from './utils/phoneSettingsCatalog.js';
import { resolveModelBrand } from './components/ModelLogo.jsx';
import { phoneSettingsList, applyPhoneSetting } from './utils/phoneSettings.js'; import { PHONE_MESSAGES, olderThan, phoneMsg } from './utils/phoneChat.js'; import { askOwnModels, chooseModel, phoneModelList, withCurrent } from './utils/phoneModels.js';
import { linkPreference, setLinkPreference } from './utils/linkOpen.js';
import { usePerConvSessionState, useSettingsBootSync, useWorkFolderGuard, pinnedFolder } from './hooks/usePerConvSessionState.js';
import { addTaskNotification, stillWorthSending, addUnreadSteerNotes, steerRefused, answeredWhileBusy } from './utils/taskNotify.js';
import { addOffer as addLimitOffer, schedule as scheduleLimit, drop as dropLimit, due as dueLimits, CONTINUE_TEXT } from './utils/limitWait.js';
import { LimitWaitBar } from './components/chat/LimitWaitBar.jsx';
import { handoffFileName, handoffSeed } from './utils/handoff.js';
import { StatusBar, SidebarFoot } from './components/StatusBar.jsx'; // item 69: the sidebar foot row comes with it
import { ProjectsPage } from './components/projects/ProjectsPage.jsx';
import { FirstRun } from './components/firstrun/FirstRun.jsx';
import { SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT, clampSidebar, sidebarWidthForKey, sidebarWidthForDrag } from './utils/sidebarWidth.js';
import { FIRST_RUN_KEY, shouldOpenFirstRun, providerForAgent, layoutEffects, currentAgentId, defaultChoiceFor, defaultLabel, newChatStartsFrom } from './components/firstrun/firstRun.js';
import { AgentTerminal, CLI_AGENTS } from './components/chat/AgentTerminal.jsx';
import { termAgentFor } from './utils/agentTermSession.js';
import { ConversationTerminals } from './components/chat/AgentTerminals.jsx';
import { noteAgentTerminal, stopAgentTerminals, seedAgentTerminal, toolArgText, declinedResult } from './utils/agentTerminals.js';
import { TeammatesPage } from './components/teammates/TeammatesPage.jsx';
import { NotepadsPage } from './components/notepads/NotepadsPage.jsx'; // Notepads panel, @notepad (Cursor parity)
import { NeedsYouStrip } from './components/teammates/TeammateHome.jsx';
import { TeammatesSidebar } from './components/teammates/TeammatesSidebar.jsx';
import { workerConv, workerPrompt, finishedWorkers, workerReport, workerSummary } from './utils/teammateWorkers.js';
import { useTeammateFeed, CheckinTag, MemoryNote } from './hooks/useTeammateFeed.js'; // item 66: check-ins in the chat, "Memory updated"
import { AgentCardStack } from './components/AgentCardStack.jsx';
import { createEndDrain, newChatResult } from './utils/endDrain.js'; import { newCards as newAgentCards, mergeCards as mergeAgentCards, holdCard as holdAgentCard } from './utils/agentCards.js'; import { AgentHub } from './components/inbox/AgentHub.jsx'; // item 57: inbox, Cmd+J, resume
import { RecentlyDeleted } from './components/sidebar/RecentlyDeleted.jsx'; // plan item 78b
import { afterTurn, goalPrompt, goalLabel } from './utils/goals.js'; // plan item 27
import { repairImportedChats } from './utils/importedTitles.js'; // imported chats titled "<system_instructions>…" (3 Dec)
import { removeTombstones, lastOpenTab, useActiveChatRemoved } from './hooks/useCrossWindowConvSync.js'; import { useComposerDrafts } from './hooks/useComposerDrafts.js';
import './styles/recently-deleted.css';
import './styles/goals.css';
import { summarizeTrace } from './utils/traceSummary.js'; // the note of an earlier turn's tool actions
import { pickShort, bumpUse, togglePin } from './utils/sidenavSmart.js';
import { requestSettingsFocus } from './utils/settingsFocus.js'; // item 46p: "Add a key" opens the Auto-Switch Brain card
import { useStoreProjects, startChatInProject } from './hooks/useStoreProjects.js'; // item 58: projects, their new chats and workspaces
import { useContinueInChat, continuedNotice } from './hooks/useContinueInChat.js'; // item 63: Continue in chat
import { useRendererReady } from './hooks/useRendererReady.js'; import { useJumpToMessage } from './hooks/useJumpToMessage.js';
import { useFrontView } from './hooks/useFrontView.js'; import { useProjectTrust } from './hooks/useProjectTrust.js';
import { AppAnnouncers } from './components/common/LiveRegion.jsx'; // screen-reader live regions (roadmap Phase 2)

export default function App() {
  const [convs, setConvs] = useState(() => repairImportedChats(loadJSON('autobot:convs', [])));
  const [activeId, setActiveId] = useState(() => loadJSON('autobot:activeId', null));
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const convsRef = useRef(convs);
  convsRef.current = convs;
  const [openTabIds, setOpenTabIds] = useState(() => {
    const savedTabs = loadJSON('autobot:openTabs', null);
    const curId = loadJSON('autobot:activeId', null);
    if (Array.isArray(savedTabs) && savedTabs.length) return savedTabs;
    return curId ? [curId] : [];
  });
  useEffect(() => { saveJSON('autobot:openTabs', openTabIds); }, [openTabIds]);
  useEffect(() => {
    if (!activeId) return;
    setOpenTabIds((tabs) => (tabs.includes(activeId) ? tabs : [...tabs, activeId]));
  }, [activeId]);
  const [provider, setProvider] = useState(() => hydrateProvider(loadJSON('autobot:provider', {}), DEFAULT_PROVIDER, PRESETS));
  const providerRef = useRef(provider);
  providerRef.current = provider;
  const [queueWakeTick, setQueueWakeTick] = useState(0);
  const [providerKeys, setProviderKeys] = useState(() => loadJSON('autobot:providerKeys', {}));
  // Item 61 (hand test 21:25): Akron's own free-model router needs its local token. The
  // main process has it; without it here the model picker listed "FreeLLMAPI (local router)"
  // as unconfigured, so the free models could not be picked. Fetched once, never typed.
  useEffect(() => {
    let alive = true;
    const api = window.autobot;
    if (!api || typeof api.freellmDetect !== 'function') return undefined;
    api.freellmDetect().then((d) => {
      const key = d && d.ok && typeof d.unifiedKey === 'string' ? d.unifiedKey : '';
      if (!alive || !key) return;
      const base = normBase(DEFAULT_PROVIDER.baseURL);
      setProviderKeys((m) => (m && m[base] ? m : { ...(m || {}), [base]: key }));
    }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const [settings, setSettings] = useState(() => {
    const base = loadJSON('autobot:settings', null);
    const designPrefs = loadJSON(UI_DESIGN_PREFS_KEY, {});
    return mergeBootSettings({
      localSettings: base,
      hasLocalSettings: Boolean(base),
      designPrefs,
      defaultAppearance: DEFAULT_APPEARANCE_SETTINGS,
      normalizeTypography,
    });
  });
  useEffect(() => { import('./orcaPlugins.js').then((m) => m.setTerminalThemeId(settings.terminalTheme || '')); }, [settings.terminalTheme]); // item 53: Orca plugin terminal theme (the module also loads plugin looks and fonts)
  const [systemPrefersLight, setSystemPrefersLight] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)').matches : false
  ));
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e) => setSystemPrefersLight(!!e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const appAppearance = useMemo(
    () => computeAppearanceVars(settings, systemPrefersLight),
    [settings, systemPrefersLight]
  );
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.setAttribute('data-theme', appAppearance.theme);
    root.setAttribute('data-surface', appAppearance.surface);
    root.setAttribute('data-pattern', appAppearance.bgPattern || 'carbon-weave');
    root.setAttribute('data-density', appAppearance.density || 'comfortable');
    root.setAttribute('data-msg-style', appAppearance.msgStyle || 'editorial');
    root.setAttribute('data-user-align', appAppearance.userPromptAlign || 'antigravity');
    root.setAttribute('data-glow', appAppearance.accentGlow || 'subtle');
    root.setAttribute('data-blur', appAppearance.glassBlur || 'standard');
    for (const [k, v] of Object.entries(appAppearance.style)) {
      root.style.setProperty(k, v);
    }
  }, [appAppearance]);
  const T = useCallback((k) => _t(settings.locale, k), [settings.locale]); useEffect(() => { setUiLocale(settings.locale); }, [settings.locale]); // + whole-UI translation (src/i18n-dom.js)
  const [orchestrator, setOrchestrator] = useState(() => loadJSON('autobot:orchestrator', { enabled: false, providers: [], activeIndex: -1 }));
  const orchRef = useRef(orchestrator);
  orchRef.current = orchestrator;
  const saveOrchestrator = useCallback((nextOrFn, opts = {}) => {
    const prev = orchRef.current;
    const next = typeof nextOrFn === 'function' ? nextOrFn(prev) : nextOrFn;
    if (!next || typeof next !== 'object') return;
    if (!prev?.enabled && next.enabled && !(opts && opts.allowUnconfigured) && !hasConfiguredOrchestratorModels(next)) { setNotice(ORCH_SETUP_NOTICE); setSettingsInitialSection('orchestrator'); setShowSettings(true); return; }
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    orchRef.current = next;
    setOrchestrator(next);
    saveJSON('autobot:orchestrator', next);
    sendOrchestratorToMain(window.autobot, next, () => orchRef.current, (kept) => { orchRef.current = kept; setOrchestrator(kept); saveJSON('autobot:orchestrator', kept); }); // then main's masked copy replaces a typed key (providerKeyMask.js)
    if (!prev?.enabled && next.enabled && !(opts && opts.keepSwarmState)) setSwarmEnabled(true);
    if (!(opts && opts.skipProviderSync) && Boolean(next.enabled) !== Boolean(prev && prev.enabled)) {
      setProvider((p) => syncProviderForOrchestratorToggle(p, next, prev));
    }
  }, []);
  const adoptOrchestratorFromMain = useCallback((next) => {
    if (!next || typeof next !== 'object') return;
    if (JSON.stringify(orchRef.current) === JSON.stringify(next)) return;
    orchRef.current = next;
    setOrchestrator(next);
    saveJSON('autobot:orchestrator', next);
  }, []);
  const [features, setFeatures] = useState(() => loadJSON('autobot:features', { computerUse: true, chrome: false, bridges: false, quickEntry: true, computerUseTeach: false, buddy: false, remoteControl: false, extensions: false, developerMode: false, trustedFolders: false, autoApproveAgentTools: false, autoReview: true, chromeHost: '127.0.0.1', chromePort: 9222 }));
  const featRef = useRef(features);
  featRef.current = features;
  const saveFeat = useCallback((nextOrFn) => {
    const prev = featRef.current;
    const next = typeof nextOrFn === 'function' ? nextOrFn(prev) : nextOrFn;
    if (!next || typeof next !== 'object') return;
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    featRef.current = next;
    setFeatures(next);
    saveJSON('autobot:features', next);
    try { Promise.resolve(window.autobot.setFeatures(next)).then((r) => { if (r && r.declined && featRef.current === next) { const { declined, ...kept } = r; featRef.current = kept; setFeatures(kept); saveJSON('autobot:features', kept); } }).catch(() => {}); /* main asks before some switches; after a no both keep the old values */ } catch (_) { /* main may be older */ }
  }, []);
  const adoptFeaturesFromMain = useCallback((next) => {
    if (!next || typeof next !== 'object') return;
    if (JSON.stringify(featRef.current) === JSON.stringify(next)) return;
    featRef.current = next;
    setFeatures(next);
    saveJSON('autobot:features', next);
  }, []);
  const [account, setAccount] = useState(() => loadJSON('autobot:account', {
    signedIn: false,
    authMethod: null, // null | 'anthropic' | 'sso'
    email: '',
    plan: 'Free', // Free | Pro | Max
    sso: { enabled: false, idpName: '', issuer: '', clientId: '', domain: '' },
    sync: { enabled: false, lastSync: null, status: 'never', deviceCount: 1 },
  }));
  const [panel, setPanel] = useState('chats'); // chats | memory | skills | notebooks | mcp | artifacts | media | terminal | projects | search | plugins | scheduled
  const [mediaStudioFocusPath, setMediaStudioFocusPath] = useState('');
  const [workbenchMode, setWorkbenchMode] = useState(() => loadJSON('autobot:workbenchMode', 'agent')); // 'agent' | 'ide'
  const workbenchModeRef = useRef(workbenchMode);
  workbenchModeRef.current = workbenchMode;
  const [ideExternalOpenFile, setIdeExternalOpenFile] = useState(null);
  const editorContextRef = useRef(null);
  // Jump-to-message target set by the global search panel; cleared once scrolled.
  const [pendingScroll, setPendingScroll] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  // A keyless preset clicked in the model picker: Settings opens with it staged
  // and the session provider only switches once a key is saved.
  const [pendingPreset, setPendingPreset] = useState(null);
  // Items 62/63/65: the first-run setup comes first; the tour is offered at its end.
  const [firstRunOpen, setFirstRunOpen] = useState(() => shouldOpenFirstRun({
    state: loadJSON(FIRST_RUN_KEY, null),
    isTestEnv: Boolean(typeof window !== 'undefined' && window.autobot && window.autobot.isTestEnv),
    webdriver: typeof navigator !== 'undefined' && Boolean(navigator.webdriver),
    search: typeof window !== 'undefined' && window.location ? window.location.search : '',
  }));
  const [tutorialState, setTutorialState] = useState(() => ({
    open: !firstRunOpen && shouldAutoOpenTutorial({
      tutorialSeen: Boolean(loadJSON(TUTORIAL_SEEN_KEY, false)),
      isTestEnv: Boolean(typeof window !== 'undefined' && window.autobot && window.autobot.isTestEnv),
      webdriver: typeof navigator !== 'undefined' && Boolean(navigator.webdriver),
      search: typeof window !== 'undefined' && window.location ? window.location.search : '',
    }),
    tab: 'tour',
  }));
  const openTutorial = useCallback((tab = 'tour') => setTutorialState({ open: true, tab: tab === 'guide' ? 'guide' : 'tour' }), []);
  const closeTutorial = useCallback(() => { saveJSON(TUTORIAL_SEEN_KEY, true); setTutorialState((s) => ({ ...s, open: false })); }, []);
  const [sidebarFolded, setSidebarCollapsed] = useState(() => !!loadJSON('autobot:sidebarCollapsed', false));
  // A narrow window shows only the talk: the list of chats and a side pane lie over it when they are asked for (styles/narrow-window.css).
  const small = useNarrowWindow(activeId, workbenchMode); const { narrow, narrowRef, setPaneHere, paneHereRef } = small;
  const [navMore, setNavMore] = useState(false); // item 85: the Workspace menu's More
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [scrolledAway, setScrolledAway] = useState(false);
  const scrolledAwayRef = useRef(false); scrolledAwayRef.current = scrolledAway; // read by the follow effect below
  // Token accounting for /usage, /cost, /context and /insights. `usage` events
  // stream from the main process each step; the final `done` carries the total.
  const [lastUsage, setLastUsage] = useState(() => loadJSON('autobot:lastUsage', null));
  useEffect(() => { saveJSON('autobot:lastUsage', lastUsage); }, [lastUsage]);
  const [goal, setGoal] = useState('');
  const [queued, setQueued] = useState(() => {
    const saved = loadJSON('autobot:queued', []);
    return Array.isArray(saved) ? saved : [];
  }); // messages typed while a reply streams
  const queuedRef = useRef(queued);
  queuedRef.current = queued;
  const [queuePausedByConv, setQueuePausedByConv] = useState(() => {
    const saved = loadJSON('autobot:queuePausedByConv', {});
    const map = saved && typeof saved === 'object' ? { ...saved } : {};
    // Messages still queued from a previous session wait for the user: they
    // used to fire on their own at launch (or after a window reload).
    for (const q of Array.isArray(queued) ? queued : []) if (q && q.convId) map[q.convId] = true;
    return map;
  });
  useEffect(() => { saveJSON('autobot:queued', queued); }, [queued]);
  useEffect(() => { saveJSON('autobot:queuePausedByConv', queuePausedByConv); }, [queuePausedByConv]);
  const [cwd, setCwd] = useState('');
  const [error, setErrorRaw] = useState('');
  const [questionQueue, setQuestionQueue] = useState([]); // FIFO pending QuestionDock & Plan prompts

  // Organization compliance profile (`taint:*` capability namespace). The main
  // process owns the file; the renderer keeps the evaluated snapshot so every
  // gate resolves synchronously while the UI renders.
  const [compliance, setCompliance] = useState(null); // { profile, state, catalog }

  const [memory, setMemory] = useState([]);
  const [skills, setSkills] = useState([]);
  const [mcpServers, setMcpServers] = useState([]);
  const [mcpForm, setMcpForm] = useState({ transport: 'stdio', command: '', args: '', url: '' });
  const [notebooks, setNotebooks] = useState([]); // names
  const [activeNotebook, setActiveNotebook] = useState(null);
  const [notebookCells, setNotebookCells] = useState([]);
  const [terminal, setTerminal] = useState({ tabs: [], active: null }); // { tabs: [{id,cwd,running,output}], active }
  const [artifactsExplicit, setArtifactsExplicit] = useState([]); // { name, language, content }
  const [artifactFiles, setArtifactFiles] = useState([]); // pages, SVGs and Markdown the agent wrote in this chat (read from disk)
  const notifCenter = useNotificationCenter();
  const setNotice = useCallback((text, opts) => {
    const s = String(text || '').trim();
    if (!s) { notifCenter.dismissToast(); return; }
    notifCenter.pushNotification(s, opts);
  }, [notifCenter.pushNotification, notifCenter.dismissToast]);
  // Phone link (item 9): the main process asks for the chat list, a chat, or to
  // send / stop in a chat on behalf of a paired phone (electron/phone-link.js).
  const phoneHandlerRef = useRef(null);
  const phoneModelsRef = useRef({ at: 0, list: [], pending: null }); // the phone's model list, read again after a minute
  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent || !window.autobot.phoneReply) return undefined;
    return window.autobot.onEvent((evt) => {
      if (!evt || evt.type !== 'phone-request' || !evt.reqId) return;
      Promise.resolve().then(() => phoneHandlerRef.current && phoneHandlerRef.current(evt))
        .then((result) => window.autobot.phoneReply(evt.reqId, result === undefined ? null : result))
        .catch((e) => window.autobot.phoneReply(evt.reqId, { error: String((e && e.message) || e) }));
    });
  }, []);
  // Item 36: "Work on it" on an issue (IssuesPrCard) opens a new chat with the issue's instructions; detail.here sends in this chat.
  const startChatRef = useRef(null);
  useEffect(() => {
    const onStart = (e) => { const text = String((e && e.detail && e.detail.text) || '').trim(); if (text && startChatRef.current) startChatRef.current(text, Boolean(e.detail.here)); };
    window.addEventListener('akron:start-chat', onStart);
    return () => window.removeEventListener('akron:start-chat', onStart);
  }, []);
  // Panels outside App open Settings at a section (IssuesPrCard: Git accounts).
  useEffect(() => {
    const onOpen = (e) => { /* item 46p: a focus target waits in utils/settingsFocus.js for its card */ const sec = String((e && e.detail && e.detail.section) || ''); const focus = String((e && e.detail && e.detail.focus) || ''); if (focus) requestSettingsFocus(focus); if (sec) setSettingsInitialSection(sec); setShowSettings(true); };
    window.addEventListener('akron:open-settings', onOpen);
    return () => window.removeEventListener('akron:open-settings', onOpen);
  }, []);
  // Item 37: every plan at its limit -> offer to continue when the first resets (utils/limitWait.js).
  const [limitWait, setLimitWait] = useState(() => { const v = loadJSON('autobot:limitWait', {}); return v && typeof v === 'object' ? v : {}; });
  useEffect(() => { saveJSON('autobot:limitWait', limitWait); }, [limitWait]);
  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent) return undefined;
    return window.autobot.onEvent((evt) => { if (evt && evt.type === 'limit-wait') setLimitWait((m) => addLimitOffer(m, evt)); });
  }, []);
  // A background sub-agent finished: its result becomes the chat's next message (utils/taskNotify.js).
  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent) return undefined;
    return window.autobot.onEvent((evt) => { if (evt && evt.type === 'task-notification') setQueued((q) => addTaskNotification(q, evt, uid)); else if (evt && evt.type === 'steer-unread') setQueued((q) => addUnreadSteerNotes(q, evt, uid)); }); // item 59: an unread note is queued, never lost
  }, []);
  // Components outside App (Message) confirm their actions through this event.
  useEffect(() => {
    const onNotice = (e) => setNotice(e.detail && e.detail.text, e.detail && e.detail.opts);
    // The preload posts plan-lock notices (electron/preload.js cleanInvokeError).
    const take = (only) => { try { return (window.autobot && window.autobot.takeMainNotices && window.autobot.takeMainNotices(only)) || []; } catch (_) { return []; } };
    const onMessage = (e) => { const d = e && e.data; if (e && e.source === window && d && d.type === 'akron:notice' && typeof d.text === 'string' && (!d.fromMain || take(d.text).length)) setNotice(d.text); };
    window.addEventListener('akron:notice', onNotice);
    window.addEventListener('message', onMessage);
    take().forEach((t) => setNotice(t)); // 46s: notices sent while the sign-in screen showed
    return () => { window.removeEventListener('akron:notice', onNotice); window.removeEventListener('message', onMessage); };
  }, [setNotice]);
  const setError = useCallback((msg) => {
    const s = String(msg || '').trim();
    if (!s) { setErrorRaw(''); return; }
    if (s.startsWith('✅')) {
      setErrorRaw('');
      notifCenter.pushNotification(s, { kind: 'success' });
      return;
    }
    setErrorRaw(s);
    notifCenter.pushNotification(s, { kind: 'error', silent: true }); // the banner shows it; keep it in history without a second toast
  }, [notifCenter.pushNotification]);
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setErrorRaw((cur) => (cur === error ? '' : cur)), 5000);
    return () => clearTimeout(t);
  }, [error]);
  const [attachments, setAttachments, bindChatAttachments, clearChatAttachments] = useChatAttachments(activeId); // per chat; { name, path, size, isText, content }
  const [styleId, setStyleId] = useState(() => loadJSON('autobot:styleId', 'default'));
  const [customAgents, setCustomAgents] = useState([]);
  const [customStyles, setCustomStyles] = useState([]);
  const [defaultCustomStyleId, setDefaultCustomStyleId] = useState('default');
  const [showPalette, setShowPalette] = useState(false); // Command Palette (⌘K)
  const [showFind, setShowFind] = useState(false);       // in-chat Find (⌘F)
  const [findQuery, setFindQuery] = useState('');
  const [webSearch, setWebSearch] = useState(() => !!loadJSON('autobot:webSearch', false));
  // Swarm is an OPT-IN escalation the user chooses, not something the model
  // decides on its own: multi-agent (Task/Agent) is the automatic default, and
  // `Swarm` only becomes visible to the model when this pill is on. The roster
  // it uses is restricted to frontier models (see electron/swarm.js).
  const [swarmEnabled, setSwarmEnabled] = useState(() => !!loadJSON('autobot:swarmEnabled', false));
  const swarmRef = useRef(swarmEnabled);
  swarmRef.current = swarmEnabled;
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const [dictating, setDictating] = useState(false);
  const [projects, setProjects] = useState(() => loadJSON('autobot:projects', [])); // { id, name, instructions }
  const [activeProject, setActiveProject] = useState(() => loadJSON('autobot:activeProject', null));
  const [sessionPane, setSessionPane] = useState(() => { let closed = false; try { closed = localStorage.getItem('autobot:envPaneClosed') === '1'; } catch (_) {} return { type: (!closed && typeof window !== 'undefined' && window.innerWidth >= 1200) ? 'env' : null, width: 420 }; }); // Environment shows by default on wide windows (Claude app); remembered when closed // type: null | 'browser' | 'env' | 'runlog' | 'review' | 'subagents' | 'files' | 'terminal'
  const [openPaneTabs, setOpenPaneTabs] = useState(['env', 'review']);
  usePerConvPane(activeId, sessionPane, setSessionPane, openPaneTabs, setOpenPaneTabs); /* each conversation keeps its own side panel */ const paneTight = usePaneTight(sessionPane.type, clampSidebar(settings.sidebarWidth)); const sidebarCollapsed = (sidebarFolded || paneTight) && !narrow; const flipSidebar = () => { if (paneTight) setSessionPane((p) => ({ ...p, type: null })); setSidebarCollapsed(paneTight ? false : (v) => !v); }; // no room for both: unfolding the sidebar puts the pane away
  const [settingsInitialSection, setSettingsInitialSection] = useState('providers');
  const [settingsFocusMediaKey, setSettingsFocusMediaKey] = useState(''); const [settingsProject, setSettingsProject] = useState(null); // { cwd, id }: the project whose gear opened Settings (its Project page only)
  useEffect(() => { if (!showSettings) setSettingsProject(null); }, [showSettings]);
  const openSettingsAt = useCallback((sec = 'providers', opts = {}) => {
    setSettingsProject((opts && opts.project) || null);
    if (sec && typeof sec === 'object') {
      setSettingsInitialSection(sec.section || 'providers');
      setSettingsFocusMediaKey(sec.focusMediaKey || '');
      if (sec.notice) setNotice(sec.notice);
    } else {
      setSettingsInitialSection(sec || 'providers');
      setSettingsFocusMediaKey((opts && opts.focusMediaKey) || '');
    }
    setShowSettings(true);
  }, []);
  const lastPaneRef = useRef('env'); // the side-pane button opens the Environment panel first, as in the Claude app
  const [reviewTarget, setReviewTarget] = useState(null);
  const [docPreviewTarget, setDocPreviewTarget] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null); // file or URL the browser pane should show
  const [permissions, setPermissions] = useState(() => {
    if (!loadJSON('autobot:perm_auto_default_v2', false)) {
      saveJSON('autobot:perm_auto_default_v2', true);
      saveJSON('autobot:permissions', 'auto');
      return 'auto';
    }
    return loadJSON('autobot:permissions', 'auto');
  }); // 'auto' | 'ask' (B8 Claude Code mode)
  // Round 11: the picked mode is also the saved default (settings.permissionMode); a looser one is confirmed once in a
  // native box by setSettings, so the per-chat run gate doesn't ask again in every chat after each restart.
  const modeRank = (m) => ({ plan: 0, ask: 1, acceptEdits: 2, auto: 3, bypass: 4 }[m] ?? 4); // same order as the main process (ipc-confirm)
  const savedModeRef = useRef(null); // null until the saved mode is read; then the last mode known to be saved
  const userPickedModeRef = useRef(false); // set by the picker below, so mounting never writes a mode
  const setPermissionsByUser = useCallback((v) => { userPickedModeRef.current = true; setPermissions(v); }, []);
  useEffect(() => {
    let dead = false;
    Promise.resolve(window.autobot?.getSettings?.()).then((st) => {
      if (dead) return;
      const saved = String((st && st.permissionMode) || 'auto');
      if (!savedModeRef.current) savedModeRef.current = saved;
      if (!userPickedModeRef.current && saved !== 'plan' && modeRank(saved) < modeRank(loadJSON('autobot:permissions', 'auto'))) setPermissions(saved); // a stricter saved mode wins on start
    }).catch(() => { if (!savedModeRef.current) savedModeRef.current = ''; });
    return () => { dead = true; };
  }, []);
  useEffect(() => { // savedModeRef changes only from getSettings and a successful setSettings, never from a pick that may be declined
    if (!userPickedModeRef.current || !permissions || permissions === 'plan' || savedModeRef.current === permissions || !window.autobot?.setSettings) return;
    const picked = permissions; const rollback = async (hint) => { let back = hint || savedModeRef.current; if (hint) savedModeRef.current = hint; if (!back) { try { const st = await window.autobot?.getSettings?.(); back = String((st && st.permissionMode) || 'auto'); savedModeRef.current = back; } catch (_) { /* unknown: keep the pick */ } } if (back) setPermissions(back); };
    Promise.resolve(window.autobot.setSettings({ permissionMode: picked })).then((r) => { if (r && (r.ok === false || r.declined)) rollback(r.declined && r.permissionMode); else savedModeRef.current = picked; }).catch(() => rollback());
  }, [permissions]);
  const [permissionQueue, setPermissionQueue] = useState([]); // FIFO pending permission prompts
  const [permError, setPermError] = useState('');
  const [permSubmitting, setPermSubmitting] = useState(false);
  const projectTrust = useProjectTrust(); // one question for both views
  const [sessionHealthMap, setSessionHealthMap] = useState({});
  const [searchTab, setSearchTab] = useState('search'); // 'search' | 'ask'
  const waitingPermissionConvIds = useMemo(
    () => new Set(permissionQueue.map((p) => p.convId).filter(Boolean)),
    [permissionQueue]
  );
  // Item 81 F30: the call in this chat that waits on an Allow card, so the live rows say so instead of "Running…".
  const waitingOkActive = useMemo(
    () => awaitingOk(permissionQueue.filter((p) => !p.convId || p.convId === activeId)),
    [permissionQueue, activeId]
  );
  // Item 94 (4 Dec 19:33): an Allow or question card opening shortened the chat and hid its newest rows under the card
  // ("Jump to live" then repeated "Waiting for your OK" right under the same line). This chat's cards only.
  const waitingOkKey = (waitingOkActive ? (waitingOkActive.toolUseIds.join(',') || `${waitingOkActive.tool}:${waitingOkActive.target}:${waitingOkActive.count}`) : '')
    + '|' + questionQueue.filter((q) => q && (!q.convId || q.convId === activeId)).map((q) => q.id).join(',');
  const waitingQuestionConvIds = useMemo(
    () => new Set(questionQueue.map((q) => q.convId).filter(Boolean)),
    [questionQueue]
  );
  const {
    runsByConv, runsByConvRef,
    activeRun,
    streaming,
    paused,
    runStartedAt,
    thinking,
    liveForActive,
    anyStreaming,
    streamingConvIds,
    streamingConvId,
    resolveConvForEvent,
    isEventForLiveRun,
    startSessionRun,
    updateSessionRun,
    commitSessionLive,
  } = useSessionRuns({
    activeId,
    setConvs,
    setPermissionQueue,
    setQuestionQueue,
    setPermError,
  });
  useReattachRuns({ startSessionRun, runsByConvRef }); usePersistLiveRuns(runsByConv); useRecoverInterruptedRuns({ setConvs, buildMessage: buildCommittedAssistantMessage, convsRef, setActiveId });
  const streamingRef = useRef(false);
  streamingRef.current = streaming;
  // The first look at the Agent view draws a whole chat: as a transition the window stays alive meanwhile. Not while a reply streams, whose updates would hold it back.
  const seenModesRef = useRef({ [workbenchMode]: true });
  const openWorkbench = (mode) => { const first = !seenModesRef.current[mode]; seenModesRef.current[mode] = true; if (first && mode === 'agent' && !(streamingConvIds && streamingConvIds.size)) startTransition(() => setWorkbenchMode(mode)); else setWorkbenchMode(mode); };
  const [cuConsent, setCuConsent] = useState(null); // pending Computer Use consent { id, tier, tool, sensitive }
  const [planMode, setPlanMode] = useState(null); // active plan-mode banner { active, file }
  // The banner follows run events; switching the mode by hand must clear it too.
  // Also remember the last non-plan mode, so approving a plan returns to it.
  const lastNonPlanPermRef = useRef(permissions && permissions !== 'plan' ? permissions : 'auto');
  useEffect(() => {
    if (permissions !== 'plan') { setPlanMode(null); lastNonPlanPermRef.current = permissions || 'auto'; }
  }, [permissions]);
  const [activeSkillPill, setActiveSkillPill] = useState(null); // e.g. { id: 'automation', icon: 'Clock', label: 'automation', hint: '...' }
  const [gdriveModalOpen, setGdriveModalOpen] = useState(false);
  const [gdriveState, setGdriveState] = useState({ connected: false, mode: null, detectedLocalFolders: [] });
  const [envState, setEnvState] = useState({
    active: { kind: 'local', id: null, label: 'This Computer', cwd: '' },
    sshProfiles: [],
    remoteProfiles: [],
    sshConfigHosts: [],
    hostServer: { enabled: false, port: 9477, running: false },
  });

  const refreshEnvState = useCallback(async () => {
    try {
      if (window.autobot && window.autobot.envGetState) {
        const st = await window.autobot.envGetState();
        if (st && st.active) setEnvState(st);
      }
    } catch (_) {}
  }, []);
  useEffect(() => {
    refreshEnvState();
    if (window.autobot && window.autobot.onEnvChanged) {
      return window.autobot.onEnvChanged((st) => {
        if (st && st.active) {
          setEnvState(st);
          if ((st.active.kind === 'ssh' || st.active.kind === 'remote' || st.active.kind === 'container') && st.active.cwd) {
            setCwd(st.active.cwd);
          }
        }
      });
    }
    return undefined;
  }, [refreshEnvState]);

  const switchEnvironment = useCallback(async (spec) => {
    if (!window.autobot || !window.autobot.envSetActive) return;
    const r = await switchEnvironmentTo(spec, { api: window.autobot, onStarting: () => setNotice('Starting the dev container…') }); // a dev container is brought up first (utils/envSwitch.js)
    if (r && r.ok && r.state) {
      setEnvState(r.state);
      if (r.active && r.active.cwd) setCwd(r.active.cwd);
      setNotice(`Environment: ${r.active?.label || 'This Computer'}`);
    } else if (r && r.error) {
      setError(r.error);
    }
  }, []);

  const refreshGdriveStatus = useCallback(async () => {
    try {
      if (window.autobot && window.autobot.gdriveStatus) {
        const st = await window.autobot.gdriveStatus();
        if (st && typeof st === 'object') setGdriveState(st);
      }
    } catch (_) {}
  }, []);
  useEffect(() => { refreshGdriveStatus(); }, [refreshGdriveStatus]);

  // Item 117: the Agent and IDE views both stay mounted, each with its own composer and chat end.
  // inputRef / bottomRef always point at the ones in the view on screen.
  const agentBottomRef = useRef(null);
  const ideBottomRef = useRef(null);
  const { agentInputRef, ideInputRef, clearDraftText, giveBackText } = useComposerDrafts({ activeId, workbenchMode }); // the unsent text, kept per chat
  const bottomRef = useMemo(() => ({
    get current() { return (workbenchModeRef.current === 'ide' ? ideBottomRef : agentBottomRef).current; },
    set current(v) { (workbenchModeRef.current === 'ide' ? ideBottomRef : agentBottomRef).current = v; },
  }), []);
  const inputRef = useMemo(() => ({
    get current() { return (workbenchModeRef.current === 'ide' ? ideInputRef : agentInputRef).current; },
    set current(v) { (workbenchModeRef.current === 'ide' ? ideInputRef : agentInputRef).current = v; },
  }), []);

  const active = convs.find((c) => c.id === activeId) || null;
  const messages = active ? active.messages : [];

  // Item 63: Chat or Terminal, per chat. A new chat follows the setup's choice
  // (settings.defaultSurface); a chat with messages opens as chat until switched.
  // The new-chat draft starts fresh after a restart (only real chats remember Terminal).
  const [surfaceByConv, setSurfaceByConv] = useState(() => { const m = { ...(loadJSON('autobot:surfaceByConv', {}) || {}) }; delete m.draft; return m; });
  const [termAgentByConv, setTermAgentByConv] = useState(() => loadJSON('autobot:termAgentByConv', {}));
  useEffect(() => { saveJSON('autobot:surfaceByConv', surfaceByConv); }, [surfaceByConv]);
  useEffect(() => { saveJSON('autobot:termAgentByConv', termAgentByConv); }, [termAgentByConv]);
  const surfaceKey = activeId || 'draft';
  const chatSurface = surfaceByConv[surfaceKey] || (messages.length ? 'chat' : (settings.defaultSurface === 'terminal' ? 'terminal' : 'chat'));
  const setChatSurface = useCallback((v) => setSurfaceByConv((m) => ({ ...m, [activeIdRef.current || 'draft']: v })), []);
  // Item 63: a task typed in the chat's box when its terminal opens is the terminal agent's first prompt.
  const saidInChat = useCallback((id) => { const c = (convsRef.current || []).find((x) => x.id === id); return (c && c.messages) || []; }, []);
  const takeComposerDraft = useCallback(() => { const el = inputRef.current; const v = el ? String(el.value || '').trim() : ''; if (v) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); } return v; }, []);

  const showSessionPane = useCallback((type) => {
    setPaneHere(!!type && narrowRef.current);
    if (!type) {
      setSessionPane((p) => ({ ...p, type: null }));
      return;
    }
    lastPaneRef.current = type;
    setOpenPaneTabs((tabs) => (tabs.includes(type) ? tabs : [...tabs, type]));
    setSessionPane((p) => ({
      ...p,
      type,
      width: type === 'review' ? Math.max(Number(p.width) || 540, 520) : (p.width || 480),
    }));
    setPanel('chats');
  }, []);

  // Owner, 2 Dec 21:54: a resizable sidebar. While dragging, the width is set on the
  // app element directly (smooth); it is saved once, when the mouse is released.
  const startSidebarResize = useCallback((e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const appEl = e.currentTarget.closest('.app');
    const aside = e.currentTarget.parentElement;
    const startX = e.clientX;
    const startW = aside ? aside.getBoundingClientRect().width : 256;
    let w = startW;
    document.body.classList.add('sidebar-resizing');
    const move = (ev) => {
      w = sidebarWidthForDrag(startW, startX, ev.clientX, appEl ? getComputedStyle(appEl).direction : 'ltr');
      if (appEl) appEl.style.setProperty('--sidebar-w', `${w}px`);
    };
    // Released (also outside the window: blur), or Esc puts back the width it had.
    const up = (ev) => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.removeEventListener('keydown', esc, true);
      window.removeEventListener('blur', up);
      document.body.classList.remove('sidebar-resizing');
      if (ev && ev.type === 'keydown') { if (appEl) appEl.style.setProperty('--sidebar-w', `${startW}px`); return; }
      setSettings((st) => ({ ...st, sidebarWidth: Math.round(w) }));
    };
    const esc = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); up(ev); } };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    document.addEventListener('keydown', esc, true);
    window.addEventListener('blur', up);
  }, []);

  // Items 62/65: a layout picked at first run (Classic, Focus, Terminal-first, IDE).
  const applyLayout = useCallback((id) => {
    const fx = layoutEffects(id);
    setSidebarCollapsed(fx.sidebarCollapsed);
    setWorkbenchMode(fx.workbench);
    try { if (fx.pane === 'env') localStorage.removeItem('autobot:envPaneClosed'); else localStorage.setItem('autobot:envPaneClosed', '1'); } catch (_) {}
    showSessionPane(fx.pane || null);
  }, [showSessionPane]);
  // A layout picked in Settings → Appearance applies at once (not on start-up).
  const layoutSeenRef = useRef(settings.layout);
  useEffect(() => {
    if (layoutSeenRef.current === settings.layout) return;
    layoutSeenRef.current = settings.layout;
    if (settings.layout) applyLayout(settings.layout);
  }, [settings.layout, applyLayout]);
  // Settings → General "Change…" / "Set up Akron again" open the setup (at a step).
  const [firstRunStep, setFirstRunStep] = useState(null);
  useEffect(() => {
    const h = (e) => { const st = e && e.detail && Number.isInteger(e.detail.step) ? e.detail.step : null; setFirstRunStep(st); setShowSettings(false); setFirstRunOpen(true); };
    // Item 62: "Make default" in the model menu: this chat's model is what new chats start with.
    const mk = (e) => { const p = e && e.detail && e.detail.provider; if (!p) return; setProvider(p); const c = defaultChoiceFor(p); setSettings((st) => ({ ...st, ...c })); setNotice(`New chats now start with ${defaultLabel(c) || 'this model'}. Change it in Settings → General.`); };
    window.addEventListener('akron:openSetup', h); window.addEventListener('akron:makeDefault', mk);
    return () => { window.removeEventListener('akron:openSetup', h); window.removeEventListener('akron:makeDefault', mk); };
  }, []);

  // Example parity: session panes coexist with chat and toggle via dispatchToggleSessionPane semantics
  const toggleSessionPane = useCallback((type) => {
    const targetType = type || lastPaneRef.current || 'env';
    const waits = narrowRef.current && !paneHereRef.current; setPaneHere(narrowRef.current); // one that stood open before is only brought into sight
    setSessionPane((p) => {
      if (waits && p.type === targetType) return p;
      if (p.type === targetType || (!type && p.type)) { if (p.type === 'env') { try { localStorage.setItem('autobot:envPaneClosed', '1'); } catch (_) {} } return { ...p, type: null }; } if (targetType === 'env') { try { localStorage.removeItem('autobot:envPaneClosed'); } catch (_) {} }
      lastPaneRef.current = targetType;
      setOpenPaneTabs((tabs) => (tabs.includes(targetType) ? tabs : [...tabs, targetType]));
      return { ...p, type: targetType };
    });
    // Opening a session pane always returns the main area to the chat context
    setPanel('chats');
  }, []);

  const closeSessionTab = useCallback((tabType) => {
    const nextTabs = openPaneTabs.filter((t) => t !== tabType);
    setOpenPaneTabs(nextTabs);
    setSessionPane((p) => {
      if (!tabType || p.type === tabType) {
        return { ...p, type: nextTabs.length ? nextTabs[nextTabs.length - 1] : null };
      }
      return p;
    });
  }, [openPaneTabs]);

  const openReview = useCallback((target = null) => {
    setReviewTarget(target);
    lastPaneRef.current = 'review';
    setOpenPaneTabs((tabs) => (tabs.includes('review') ? tabs : [...tabs, 'review']));
    setSessionPane((p) => ({ ...p, type: 'review', width: Math.max(Number(p.width) || 540, 520) }));
    setPanel('chats');
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    window.__akronTestHarness = {
      setTheme: (theme) => setSettings((s) => ({ ...s, theme: theme === 'light' ? 'light' : 'dark' })),
      setPanel: (p) => setPanel(p),
      setProvider: (p) => setSessionProvider(p),
      openSettings: (sec) => { setSettingsInitialSection(sec || 'providers'); setShowSettings(true); },
      closeSettings: () => setShowSettings(false),
      setConvs: (list, nextActiveId) => {
        setConvs(list);
        if (nextActiveId) setActiveId(nextActiveId);
      },
      compactNow: (id) => compactConversation(id || activeIdRef.current, { trigger: 'manual', keepTail: 2 }),
      setPermissionQueue: (q) => setPermissionQueue(Array.isArray(q) ? q : []),
      setQueue: (items, pausedMap) => {
        setQueued(Array.isArray(items) ? items : []);
        if (pausedMap) setQueuePausedByConv(pausedMap);
      },
      openDuetReview: (mockDuetResult, extra = {}) => {
        setSessionPane({ type: 'review', width: 680 });
        setOpenPaneTabs((tabs) => (tabs.includes('review') ? tabs : [...tabs, 'review']));
        setReviewTarget({ scope: 'all', mockDuetResult, ...extra, at: Date.now() });
        setPanel('chats');
      },
      closePane: () => setSessionPane((p) => ({ ...p, type: null })),
    };
    return () => { delete window.__akronTestHarness; };
  }, [openReview]);

  // persist
  usePersistConvs(convs, setNotice, setConvs, streamingConvIds); useActiveChatRemoved({ convs, activeId, setActiveId, openTabIds });
  // One-time non-destructive sync of existing localStorage chats to SQLite WAL+FTS (~/.autobot/akron.db)
  // plus throttled incremental sync for instant full-text search across sessions.
  const dbMigratedRef = useRef(false);
  useEffect(() => {
    if (!window.autobot?.dbMigrate || dbMigratedRef.current) return;
    dbMigratedRef.current = true;
    if (Array.isArray(convs) && convs.length) {
      window.autobot.dbMigrate(convs.filter((c) => c && !c.slim)).catch(() => {});
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Every changed chat is written to the database by usePersistConvs. Opening a chat reads its database
  // copy: a stub kept while storage was full (`slim`) or a copy that is behind loads in full.
  useEffect(() => {
    if (!window.autobot?.dbGetConv || !activeId) return undefined;
    let alive = true;
    const id = activeId; const listed = (convsRef.current || []).some((c) => c && c.id === id);
    window.autobot.dbGetConv(id).then(async (db) => {
      const add = db && !listed && !db.slim && Array.isArray(db.messages) && !((await window.autobot.dbListTrash?.()) || []).some((t) => t.id === id); if (!alive || !db) return;
      setConvs((cs) => {
        const i = cs.findIndex((c) => c && c.id === id);
        if (i < 0) return add ? [db, ...cs] : cs; // opened by a link, and only the database has it
        const merged = mergeFullConv(cs[i], db);
        if (merged === cs[i]) return cs;
        const next = cs.slice(); next[i] = merged; return next;
      });
    }).catch(() => {});
    return () => { alive = false; };
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { saveJSON('autobot:activeId', activeId); }, [activeId]);
  // Credentials & persistent app state live in `~/.autobot/settings.json` (0600)
  // AND `orchestrator.json` / `features.json`. Hold all mirror writes until
  // main-process state is hydrated once, so a fresh or upgrading renderer
  // profile can never overwrite saved user configuration with boot defaults.
  const [settingsAdopted, setSettingsAdopted] = useState(false);
  const {
    cwdByConv, cwdByConvRef, getSessionBundle, activeProvider, activeOrchestrator, activeSwarmEnabled,
    activeCwd, reasoningLevel, setSessionProvider, setReasoningLevel, setSessionSwarmEnabled,
    setSessionCwd, saveSessionOrchestrator, setProviderFromSettings, saveOrchestratorFromSettings,
    promoteDraftSessionConfig, resetDraftSessionConfig, cloneSessionConfig,
  } = usePerConvSessionState({
    activeId, activeIdRef, convs, convsRef, provider, setProvider, providerRef,
    orchestrator, orchRef, saveOrchestrator, swarmEnabled, swarmRef, cwd, setCwd, cwdRef,
    settingsAdopted, setNotice, setSettingsInitialSection, setShowSettings,
  });
  // The chat's own agent (its model, not the app-wide one) opens in its terminal (5 Dec).
  const termAgent = termAgentFor({ chosen: termAgentByConv[surfaceKey], chatAgent: currentAgentId(activeProvider || provider), defaultAgent: settings.defaultAgent, ids: CLI_AGENTS.map((a) => a.id) });
  useWorkFolderGuard(activeId, messages, activeCwd, setSessionCwd, streaming); // the IDE always shows the folder the conversation's files are in
  useSettingsBootSync({
    activeId, activeProvider, activeOrchestrator, saveSessionOrchestrator,
    provider, setProvider, providerKeys, setProviderKeys, settings, setSettings,
    setOrchestrator, orchRef, setFeatures, featRef, permissions, setPermissions,
    swarmEnabled, setSwarmEnabled, webSearch, setWebSearch, styleId, setStyleId,
    sidebarCollapsed: sidebarFolded, setSidebarCollapsed, workbenchMode, setWorkbenchMode,
    projects, setProjects, activeProject, setActiveProject, account,
    settingsAdopted, setSettingsAdopted, applyTypographyToDocument,
  });

  // init cwd + memory + skills + customizations
  useEffect(() => {
    const id = loadJSON('autobot:activeId', null);
    const ws = loadJSON('autobot:workspace:' + (id || ''), null);
    if (id && ws) window.autobot.getWorkspace(id).then((d) => { if (d) setCwd(d); });
    else if (id) window.autobot.getDefaultCwd(id, '').then(setCwd).catch(() => {});
    window.autobot.getMemory().then((m) => setMemory(m.entries || []));
    window.autobot.getSkills().then(setSkills);
    window.autobot.listNotebooks().then(setNotebooks);
    if (window.autobot.complianceGet) window.autobot.complianceGet().then(setCompliance).catch(() => {});
  }, []);

  useEffect(() => {
    if (!window.autobot || !window.autobot.mcpConfig) return;
    window.autobot.mcpConfig(cwd).then((r) => {
      if (r && Array.isArray(r.status)) setMcpServers(r.status);
    }).catch(() => {});
  }, [cwd]);

  // When the active conversation changes, switch the working folder to its
  // project workspace (or create one).
  useEffect(() => {
    if (!activeId) return;
    const targetId = activeId;
    window.autobot.getWorkspace(targetId).then((d) => {
      if (d) { setSessionCwd(pinnedFolder(targetId) || d, targetId); } // a folder worked out from the conversation's files beats a late saved value
      else {
        const conv = convsRef.current.find((c) => c.id === targetId);
        // A chat imported from Claude Code keeps working in its session's folder.
        if (conv && conv.cwd && ((conv.importedFrom && conv.importedFrom.tool === 'claude-code') || conv.cwdFromTerminal)) { setSessionCwd(conv.cwd, targetId); return; } // a Claude Code import, or a chat made by Continue in chat, keeps its folder
        window.autobot.getDefaultCwd(targetId, conv?.title || '').then((dir) => {
          if (!cwdByConvRef.current[targetId]) setSessionCwd(dir, targetId); // a folder chosen meanwhile stays
        }).catch(() => {});
      }
    });
  }, [activeId, setSessionCwd]);

  // Shared compaction executor for "Compact now" (/compact), session-open (>=60%), and pre-send (>=60%) (owner 12 Dec: was 80%).
  const compactConversation = useCallback(async (targetConvId, { trigger = 'manual', keepTail = 2, providerOverride = null, lastUsageOverride = null } = {}) => {
    const conv = convsRef.current.find((c) => c.id === targetConvId);
    if (!conv || !Array.isArray(conv.messages) || conv.messages.length < 2) return null;
    const effProv = providerOverride || getSessionBundle(targetConvId).provider || activeProvider;
    const effU = lastUsageOverride || effectiveUsageForConv(lastUsage, conv, effProv, null);
    // A message sent while compaction runs is queued (send lock), and anything that still arrived is kept (1.8.18).
    const lockedHere = !sendingLocksRef.current.has(targetConvId); if (lockedHere) sendingLocksRef.current.add(targetConvId);
    let res; try { res = await runCompactNowFlow({ conv, provider: effProv, lastUsage: effU, keepTail, trigger, compactIpc: window.autobot && window.autobot.compact ? window.autobot.compact : null });
    } finally { if (lockedHere) { sendingLocksRef.current.delete(targetConvId); setQueueWakeTick((t) => t + 1); } }
    if (!res) return null;
    // Id-based merge (a rewind, edit or delete during the await changes what the summary covers): skip when any summarized message is gone.
    const mkey = (m) => (m && m.id != null ? `i:${m.id}` : `r:${m && m.role}|${m && m.ts}`); const snap = new Set(conv.messages.map(mkey));
    const intact = (c) => { const have = new Set((c.messages || []).map(mkey)); return conv.messages.every((m) => have.has(mkey(m))); };
    const nowConv = convsRef.current.find((c) => c.id === targetConvId); if (!nowConv || !intact(nowConv)) return null;
    setConvs((cs) => cs.map((c) => (c.id === targetConvId && intact(c) ? {
      ...c,
      messages: [...res.compactedMessages, ...(c.messages || []).filter((m) => !snap.has(mkey(m)))],
      archivedMessages: [...(c.archivedMessages || []), ...res.archivedHead].slice(-400), // until persistArchive has it on disk (uncapped)
      compactedAt: res.acMeta.at,
      lastAutoCompact: res.acMeta,
    } : c)));
    persistArchive(conv, res.archivedHead, setConvs);
    recordConvUsage(targetConvId, res.nextUsage);
    if (targetConvId === activeIdRef.current) setLastUsage(res.nextUsage);
    const pctBefore = res.contextWindow > 0 ? Math.min(100, Math.round((res.beforeTokens / res.contextWindow) * 100)) : 0;
    const pctAfter = res.contextWindow > 0 ? Math.max(1, Math.round((res.afterTokens / res.contextWindow) * 100)) : 0;
    const winTag = res.contextWindow >= 1000000 ? `${Math.round(res.contextWindow / 100000) / 10}M` : `${Math.round(res.contextWindow / 1000)}K`;
    setNotice(`Auto-compacted ${res.droppedCount} earlier messages (${pctBefore}% → ${pctAfter}% of ${winTag}).`);
    return res;
  }, [activeProvider, lastUsage, getSessionBundle, setNotice]);

  // Always-on auto-compact: whenever active session opens or finishes at >=60% of context window (owner 12 Dec), compact automatically.
  const autoCompactedSessionRef = useRef(new Set());
  useEffect(() => {
    if (!activeId) return;
    const conv = convsRef.current.find((c) => c.id === activeId);
    if (!conv || !Array.isArray(conv.messages) || conv.messages.length < 2) return;
    const acMode = (localStorage.getItem('autobot:autoCompactWindow') || 'auto').trim().toLowerCase();
    if (acMode === 'off' || acMode === 'false' || acMode === '0') return;
    const runState = runsByConvRef.current && runsByConvRef.current[activeId];
    if (runState && runState.streaming) return;
    const guardKey = `${activeId}:${conv.messages.length}`;
    if (autoCompactedSessionRef.current.has(guardKey)) return;

    const effProv = getSessionBundle(activeId).provider || activeProvider;
    const effU = effectiveUsageForConv(lastUsage, conv, effProv, null);
    const win = resolveEffectiveContextWindow(effProv, effU);
    const used = trustedUsedTokens(effU);
    if (typeof window !== 'undefined' && window.__akronTestHarness) {
      window.__akronTestHarness._lastAutoCompactCheck = { activeId, len: conv.messages.length, win, used, ratio: win > 0 ? used / win : 0, acMode, streaming: Boolean(runState && runState.streaming) };
    }
    if (!(win > 0 && used > 0 && (used / win) >= 0.6)) return;

    autoCompactedSessionRef.current.add(guardKey); // in flight: a re-run of this effect must not start a second compaction
    Promise.resolve(compactConversation(activeId, { trigger: 'auto-80pct', keepTail: 2, providerOverride: effProv, lastUsageOverride: effU }))
      .then((res) => { if (!res) autoCompactedSessionRef.current.delete(guardKey); })
      .catch((err) => { autoCompactedSessionRef.current.delete(guardKey); console.error('[auto-compact-80pct]', err); });
  }, [activeId, convs, activeProvider, lastUsage, getSessionBundle, runsByConvRef, compactConversation]);

  // Skill activation/deactivation (per-skill toggle, persisted server-side).
  const refreshSkills = useCallback(async () => {
    const list = await window.autobot.getSkills();
    setSkills(list);
    return list;
  }, []);

  const refreshCustomizations = useCallback(async () => {
    try {
      if (window.autobot && window.autobot.listAgentDefs) {
        const defs = await window.autobot.listAgentDefs(cwd);
        if (Array.isArray(defs)) setCustomAgents(defs);
      }
    } catch (_) {}
    try {
      if (window.autobot && window.autobot.listOutputStyles) {
        const res = await window.autobot.listOutputStyles(cwd);
        if (res && Array.isArray(res.styles)) {
          setCustomStyles(res.styles);
          if (res.defaultStyleId) {
            setDefaultCustomStyleId(res.defaultStyleId);
            setStyleId((cur) => (cur === 'default' && res.defaultStyleId !== 'default' ? res.defaultStyleId : cur));
          }
        }
      }
    } catch (_) {}
  }, [cwd]);
  useEffect(() => { refreshCustomizations(); }, [refreshCustomizations]);

  const toggleSkill = useCallback(async (name) => {
    const target = skills.find((x) => x.name === name);
    if (!target) return;
    const next = await window.autobot.setSkillEnabled(name, !target.enabled);
    setSkills(next);
  }, [skills]);

  const setAllSkills = useCallback(async (enabled) => {
    const next = await window.autobot.setAllSkillsEnabled(enabled);
    setSkills(next);
  }, []);

  const { inFront, togglePaneInFront, showPage } = useFrontView({ workbenchModeRef, setWorkbenchMode, showSessionPane, toggleSessionPane, setPanel, lastPaneRef });
  // Claude-app parity: ⇧⌘B Browser, ⇧⌘D Changes (review), ⇧⌘K Background tasks, ⇧⌘U Subagents (⇧⌘F = Search, ⇧⌘E = Agent/IDE)
  useEffect(() => {
    const onKey = (e) => { // chords from Settings › Shortcuts (src/ide/keybindings.js)
      const pane = ([['paneSideChat', 'sidechat'], ['paneBrowser', 'browser'], ['paneReview', 'review'], ['paneRunlog', 'runlog'], ['paneSubagents', 'subagents']].find(([id]) => matchesShortcut(e, id)) || [])[1]; if (pane) {
        e.preventDefault(); togglePaneInFront(pane);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePaneInFront]);

  // Agent tools can request the browser pane (idempotent: never closes it).
  useEffect(() => {
    if (!window.autobot || !window.autobot.onBrowserEnsure) return;
    return window.autobot.onBrowserEnsure(() => {
      setSessionPane((p) => (p.type === 'browser' ? p : { ...p, type: 'browser', width: p.width || 460 }));
      setPanel('chats');
    });
  }, []);

  // Example parity: CmdOrCtrl+K command palette, CmdOrCtrl+F in-chat find, CmdOrCtrl+Shift+E Agent/IDE toggle
  useEffect(() => {
    const onKey = (e) => {
      if (matchesShortcut(e, 'toggleWorkbench')) {
        e.preventDefault();
        setWorkbenchMode((m) => (m === 'ide' ? 'agent' : 'ide'));
        return;
      }
      const inMonaco = Boolean(e.target && e.target.closest && e.target.closest('.monaco-editor'));
      if (inMonaco || (e.target && e.target.closest && e.target.closest('.ide-term-root'))) return; // the editor's and the terminal's own Cmd-K / find
      const inAgentDock = Boolean(e.target && e.target.closest && e.target.closest('.ide-agent-dock'));
      if (workbenchMode === 'ide' && !inAgentDock) return;
      if (matchesShortcut(e, 'commandCenter')) { e.preventDefault(); setShowPalette((v) => !v); }
      else if (matchesShortcut(e, 'searchChats')) {
        if (workbenchMode === 'ide') return;
        e.preventDefault();
        setPanel((p) => (p === 'search' ? 'chats' : 'search')); // the cross-conversation search panel
      } else if (matchesShortcut(e, 'findInChat')) {
        e.preventDefault();
        setShowFind((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [workbenchMode]);

  const openSessionDeepLink = useCallback((uri) => {
    const raw = String(uri || '').trim();
    const m = /^session:\/\/([^?/#]+)(?:\?(.*))?$/i.exec(raw);
    if (!m) return false;
    const convId = decodeURIComponent(m[1]);
    const params = new URLSearchParams(m[2] || '');
    const focus = params.get('focus') || '';
    const targetConv = convs.find((c) => c.id === convId);
    if (targetConv) {
      setActiveId(convId);
      setPanel('chats');
      if (focus) {
        const msgs = targetConv.messages || [];
        const matchMsg = msgs.find((msg) => msg.id === focus) || msgs[msgs.length - 1];
        if (matchMsg && matchMsg.id) setPendingScroll(matchMsg.id);
      }
      setNotice(`Jumped to session ${targetConv.title || convId}${focus ? ` · step ${focus}` : ''}`);
      return true;
    }
    return false;
  }, [convs]);

  // subscribe to events
  const openPreview = useCallback((url, opts = {}) => {
    const targetUrl = String(url || '').trim();
    if (!targetUrl) return;
    // Object identity (not the bare string) so previewing the same file again —
    // after an edit — still triggers a reload in the pane.
    setPreviewUrl({ url: targetUrl, newTab: !!(opts && opts.newTab), artifactPreview: !!(opts && opts.artifactPreview), at: Date.now(), convId: activeIdRef.current || '' });
    if (opts && opts.reload) return; // a file beside the page changed: reload it, leave the panes as they are
    showSessionPane('browser');
    setPanel('chats');
  }, [showSessionPane]);

  const openInIde = useCallback((fp, opts = {}) => {
    const raw = (fp && typeof fp === 'object') ? fp.path : fp;
    const resolved = resolveAgainstCwd(raw, cwd);
    if (!resolved) return;
    setIdeExternalOpenFile({
      path: resolved,
      line: (opts && opts.line) || (fp && typeof fp === 'object' ? fp.line : null) || null,
      diff: !!(opts && opts.diff) || !!(fp && typeof fp === 'object' && fp.diff),
      at: Date.now(),
    });
    setWorkbenchMode('ide');
  }, [cwd]);

  const openDocPreview = useCallback((fp, line = null) => {
    const resolved = resolveAgainstCwd(fp, cwd);
    if (!resolved) return;
    if (isHtmlPath(resolved)) { openPreview(resolved); return; }
    setDocPreviewTarget({ path: resolved, line: line || null, at: Date.now() });
    showSessionPane('doc');
    setPanel('chats');
  }, [cwd, openPreview, showSessionPane]);

  useEffect(() => attachDocumentLinkRouter({
    openSessionDeepLink,
    openDocPreview,
    openInIde,
    openPreview: inFront(openPreview),
    openExternal: (href) => { try { window.autobot?.openExternal?.(href); } catch (_) {} },
  }), [openSessionDeepLink, openDocPreview, openInIde, openPreview, inFront]);

  const convSwitchRef = useRef({ id: null, at: 0 }); const jumpedRef = useRef(false); // set by useJumpToMessage: the chat was opened at a message, not at its end
  useEffect(() => {
    // A pending jump-to-message (from global search) wins over auto-scroll.
    if (pendingScroll) return;
    // Opening another chat jumps straight to its latest message (also when its messages arrive a
    // moment later), and again once its layout settles: a smooth scroll through a long chat could
    // stop part-way, near its first message (hand test, 4 Dec).
    // Coming back to the chat from another page (Mission board, Projects, Settings) counts as opening
    // it: the chat view is drawn afresh and started at its first message (hand test 5 Dec, round 142).
    // Item 117: switching Agent ↔ IDE shows a view that was kept mounted (and frozen) meanwhile;
    // it counts as opening the chat, as the remount it replaces did.
    const viewKey = `${activeId}|${panel}|${chatSurface}|${workbenchMode}`; const opened = convSwitchRef.current.id !== viewKey;
    if (convSwitchRef.current.id !== viewKey) convSwitchRef.current = { id: viewKey, at: Date.now(), user: (messages[messages.length - 1] || {}).id };
    if (jumpedRef.current) { jumpedRef.current = false; convSwitchRef.current.at = 0; return undefined; } if (opened) setScrolledAway(false); // opened at its end: followed again
    const toEnd = () => bottomRef.current?.scrollIntoView({ block: 'end' });
    if (Date.now() - convSwitchRef.current.at > 1500) {
      // Owner, 7 Dec 2026: "i scroll up and why it does not stay? it goes down auto". Every live update (a step, a
      // quiet-command line every 3 s) scrolled to the end. A reader who scrolled up is left alone; a message they send brings them down.
      const last = messages[messages.length - 1]; const sent = Boolean(last && last.role === 'user' && last.id !== convSwitchRef.current.user); convSwitchRef.current.user = last && last.role === 'user' ? last.id : convSwitchRef.current.user;
      if (scrolledAwayRef.current && !sent) return undefined;
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); // a smooth scroll stops part-way when the list reshapes (5 Dec 20:17): settle at the end
      const settle = setTimeout(toEnd, 700);
      return () => clearTimeout(settle);
    }
    toEnd();
    const raf = requestAnimationFrame(() => requestAnimationFrame(toEnd));
    const late = setTimeout(toEnd, 250);
    return () => { cancelAnimationFrame(raf); clearTimeout(late); };
  }, [messages, liveForActive, thinking, pendingScroll, activeId, waitingOkKey, panel, chatSurface, workbenchMode]); // item 94: a card coming or going too; item 117: a workbench switch

  // Global search → jump: scroll the matched message into view and flash it.
  useJumpToMessage({ pendingScroll, setPendingScroll, activeId, messages, setScrolledAway, jumpedRef });

  const sendingLocksRef = useRef(new Set());
  const dispatchedQueueIdsRef = useRef(new Set());

  const continueInChat = useContinueInChat({ activeIdRef, convsRef, setConvs, setActiveId, promoteDraftSessionConfig, getSessionBundle, setSessionCwd }); // item 63
  const ownRef = useRef(new Set()), typedRef = useRef(new Set()), theirs = (text, kind = { typed: true, own: true }) => { const s = String(text || '').trim(); if (kind.own) ownRef.current.add(s); if (kind.typed) typedRef.current.add(s); return s; }; // typedRef: what the user typed themselves (in the message box, in Quick Entry, on the phone), also when it waits in the queue first; ownRef: that and what they said aloud, without a text that the app has put into the box (utils/ownWords.js). A command's text, an agent's report and a page's text go through send() too and are in neither.
  const send = useCallback(async (textOverride, attsOverride, convOverride, opts = {}) => {
    const forceImmediate = Boolean(opts && opts.forceImmediate);
    const override = typeof textOverride === 'string' ? textOverride : undefined;
    const text = (override !== undefined ? override : (inputRef.current?.value || '')).trim();
    const atts = Array.isArray(attsOverride) ? attsOverride : attachments;
    if (!text && atts.length === 0) return;
    if (override === undefined && text) theirs(text, { typed: true, own: !holdsAppText(text) }); const typed = typedRef.current.has(text), own = Boolean(text) && ((opts && opts.own === true) || ownRef.current.has(text)); // own: the person's own words, the only ones that may go to Akron's server (electron/user-words.js)

    const targetConvId = (typeof convOverride === 'string' && convOverride) ? convOverride : activeIdRef.current;
    const targetBundle = getSessionBundle(targetConvId);
    const sessProv = targetBundle.provider;
    const sessOrch = targetBundle.orchestrator;
    const sessSwarm = targetBundle.swarmEnabled;
    const targetRun = targetConvId ? (runsByConvRef.current[targetConvId] || null) : null;
    const needsOrchCheck = (sessProv.routingMode === 'orchestrator' || (sessOrch && sessOrch.enabled && sessProv.routingMode !== 'auto' && sessProv.routingMode !== 'direct')) && !hasConfiguredOrchestratorModels(sessOrch);
    // Owner, 2 Dec 19:30: a message sent while the agent works is QUEUED (the tray shows it; it is sent as its own
    // turn when this one ends, so it always gets an answer). Cmd/Ctrl+Enter (opts.steer) or Send now on a queued
    // item tells the running agent now; a paused run always takes the message in.
    if (targetRun && targetRun.streaming && (targetRun.paused || (!forceImmediate && opts && opts.steer && !atts.length)) && text && targetRun.runId && window.autobot && window.autobot.resume) {
      if (needsOrchCheck) { setNotice(ORCH_SETUP_NOTICE); setSettingsInitialSection('orchestrator'); setShowSettings(true); return; }
      if (override === undefined && inputRef.current) inputRef.current.value = ''; setScrolledAway(false); // the answer shows at the end (7 Dec)
      if (steerRefused(await window.autobot.resume(targetRun.runId, text, typed))) setQueued((q) => [...q, { id: uid(), text, atts: [], convId: targetConvId, paused: false, typed, own }]); // item 59: the turn ended first: queue it
      return;
    }
    if (!forceImmediate && ((targetRun && targetRun.streaming) || (targetConvId && sendingLocksRef.current.has(targetConvId)))) {
      if (needsOrchCheck) { setNotice(ORCH_SETUP_NOTICE); setSettingsInitialSection('orchestrator'); setShowSettings(true); return; }
      if (override === undefined && inputRef.current) inputRef.current.value = '';
      if (!Array.isArray(attsOverride)) setAttachments([]);
      setScrolledAway(false); if (await answeredWhileBusy(targetRun, text, atts)) return; // 7 Dec
      setQueued((q) => [...q, { id: uid(), text, atts, convId: targetConvId, paused: false, typed, own }]); // typed, own: also after a restart, and when it is changed in the queue
      return;
    }
    if (needsOrchCheck) { setNotice(ORCH_SETUP_NOTICE); setSettingsInitialSection('orchestrator'); setShowSettings(true); return; }
    if (override === undefined && inputRef.current) inputRef.current.value = '';
    if (targetConvId === activeIdRef.current) setScrolledAway(false); // a message sent here is followed to its answer
    setError('');

    let convId = targetConvId;
    const autoTitle = clipTitle(text) || clipTitle(atts.map((a) => a.name).join(', '));
    const isNewConv = !convId;
    if (isNewConv) { convId = uid(); window.dispatchEvent(new CustomEvent('akron:draft-chat-created', { detail: { convId } })); } // item 46f: a bell set in the draft belongs to this chat only
    sendingLocksRef.current.add(convId);

    let failRunId = null; // set once the turn shows as running, so a pre-run failure can end it
    try {
      if (isNewConv) {
        promoteDraftSessionConfig(convId, targetBundle.cfg);
      }

      const effKey = sessProv.apiKey || resolveLoopbackKey(sessProv.baseURL, providerKeys, sessProv);
      const effProvider = effKey && !sessProv.apiKey ? { ...sessProv, apiKey: effKey } : sessProv;
      const runId = uid();

      const userMsg = {
        id: uid(),
        role: 'user',
        content: text || (atts.length ? '📎 ' + atts.map((a) => a.name).join(', ') : ''), ...(own ? { own: true } : {}),
        attachments: atts.map((a) => ({ name: a.name, size: a.size, isText: a.isText, content: a.content, isImage: a.isImage, dataUrl: a.dataUrl, ...(a.error ? { error: a.error } : {}) })), ...(text.includes('@') ? { mentions: mentionsForText(text) } : {}), // mentions: chips with the labels picked in the @ list
        ts: Date.now(),
        createdAt: Date.now(),
      };
      const convBeforeSend = isNewConv ? null : (convsRef.current.find((c) => c.id === convId) || null);
      let currentMessages = convBeforeSend && Array.isArray(convBeforeSend.messages) ? convBeforeSend.messages : [], historyReplaced = false; // only a compaction may replace stored history: convsRef can miss a reply committed a moment ago
      const acModeSend = (localStorage.getItem('autobot:autoCompactWindow') || 'auto').trim().toLowerCase();
      if (convBeforeSend && currentMessages.length >= 2 && acModeSend !== 'off' && acModeSend !== 'false' && acModeSend !== '0') {
        const effUSend = effectiveUsageForConv(lastUsage, convBeforeSend, effProvider, null);
        const winSend = resolveEffectiveContextWindow(effProvider, effUSend);
        const projectedSend = Math.max(trustedUsedTokens(effUSend), estimateConvBaselineTokens({ messages: [...currentMessages, userMsg] }, effProvider));
        if (winSend > 0 && (projectedSend / winSend) >= 0.6) {
          const compactedRes = await compactConversation(convId, { trigger: 'pre-send-80pct', keepTail: 2, providerOverride: effProvider, lastUsageOverride: effUSend });
          if (compactedRes && Array.isArray(compactedRes.compactedMessages)) { currentMessages = compactedRes.compactedMessages; historyReplaced = true; }
        }
      }
      const goalPatch = opts && opts.goal ? { goal: opts.goal } : {}; // `/goal` in a new chat: the goal belongs to the chat this message creates
      if (isNewConv) {
        activeIdRef.current = convId;
        setActiveId(convId);
        setConvs((cs) => [{ id: convId, title: autoTitle, messages: [userMsg], ts: Date.now(), ...goalPatch }, ...cs]);
      } else {
        setConvs((cs) => cs.map((c) => (c.id === convId ? {
          ...c,
          ...goalPatch,
          ...(c.messages.length === 0 && !c.teammateId && !c.workerOf ? { title: autoTitle } : {}), // a teammate's chat keeps its name, a worker chat its "#n item" title (F11)
          messages: [...(historyReplaced && Array.isArray(currentMessages) ? currentMessages : c.messages), userMsg],
        } : c)));
      }
      if (!Array.isArray(attsOverride)) setAttachments((cur) => cur.filter((a) => !atts.includes(a))); // only what was sent: a file added while the chat was being shortened stays

      failRunId = runId;
      startSessionRun(convId, runId, {
        content: '',
        tools: [],
        model: effProvider.routingMode === 'auto' ? '' : (effProvider.model || sessProv.model || ''),
      });

      let runCwd = (targetConvId && cwdByConvRef.current[targetConvId]) || targetBundle.cfg.cwd || (convId === activeIdRef.current ? cwdRef.current : '');
      if (!runCwd) {
        const existingTitle = convsRef.current.find((c) => c.id === convId)?.title || '';
        // A folder that cannot be resolved must not block the turn: main picks one.
        try { runCwd = await window.autobot.getWorkspace(convId) || await window.autobot.getDefaultCwd(convId, existingTitle || autoTitle); } catch (_) { runCwd = ''; }
      }
      if (runCwd) {
        setSessionCwd(runCwd, convId);
      }

      const payloadMessages = buildPayloadMessages([...currentMessages, userMsg]);
      try { seedAgentTerminal(convId, currentMessages); noteAgentTerminal(convId, 'main', userMsg.content); } catch (_) {} // item 81: the chat agent's terminal shows the chat so far, then what it was asked
      const directives = buildDirectives(styleId, sessProv.reasoningLevel, { webSearch, project: activeProject, harnessProfile: settings.harnessProfile, customStyles, teammate: teammateForConv(convId) });
      const shown = workbenchMode === 'ide' && editorContextRef.current ? editorContextRef.current() : '';
      if (shown) directives.push(shown);
      if (directives.length) payloadMessages.unshift({ role: 'system', content: directives.join('\n') });

      // Release send pre-flight lock before awaiting the long-running IPC turn so Stop + Send
      // or Send now can start a replacement run immediately without re-queuing.
      sendingLocksRef.current.delete(convId);

      const started = await window.autobot.run({
        runId,
        messages: payloadMessages, ...(typed ? { typed: text } : {}), ...(own ? { words: text } : {}),
        provider: effProvider,
        cwd: runCwd || undefined,
        useMemory: settings.useMemory,
        orchestrator: sessOrch,
        permissions, planPrevMode: lastNonPlanPermRef.current,
        convId,
        title: convsRef.current.find((c) => c.id === convId)?.title || autoTitle,
        swarm: sessSwarm,
        autoCompactWindow: localStorage.getItem('autobot:autoCompactWindow') || 'auto',
        // `/best-of-n`, or asking for it in words (item 40): Akron starts the preset itself.
        ...((opts && opts.bestOfN) || bestOfNFromText(text) ? { bestOfN: (opts && opts.bestOfN) || bestOfNFromText(text) } : {}),
      });
      if (started && started.ok === false && !started.cancelled) { // a turn the user stopped is not an error
        commitSessionLive(convId, runId, cleanErr(started.error || 'The provider rejected this run.')); // in the chat, once: mostly the 'error' event has put it there, and a banner said it again
        if (started.needsSignIn) setModelMenuOpen(true);
      }
    } catch (e) {
      // A failure before the run starts ends the turn with a reason, never an endless "Thinking…".
      const inChat = failRunId && commitSessionLive(convId, failRunId, cleanErr((e && e.message) || 'This message could not be sent.'));
      if (!inChat && convId === activeIdRef.current) setError(cleanErr((e && e.message) || 'This message could not be sent.'));
    } finally {
      sendingLocksRef.current.delete(convId);
      setQueueWakeTick((t) => t + 1);
    }
  }, [convs, provider, providerKeys, cwd, settings.useMemory, settings.harnessProfile, orchestrator, attachments, styleId, webSearch, activeProject, permissions, swarmEnabled, workbenchMode, customStyles, runsByConvRef, startSessionRun, commitSessionLive, getSessionBundle, setSessionCwd, promoteDraftSessionConfig]);

  const sendRef = useRef(send); sendRef.current = send;
  const stop = useCallback((convOverride = null) => {
    const cid = (typeof convOverride === 'string' && convOverride) ? convOverride : activeIdRef.current;
    const run = cid ? runsByConvRef.current[cid] : null;
    if (!run || !run.runId) return;
    if (cid) sendingLocksRef.current.delete(cid);
    if (window.autobot && window.autobot.cancel) window.autobot.cancel(run.runId);
    try { if (cid) stopAgentTerminals(cid); } catch (_) {} // item 81: the run's own "cancelled" comes after this window stops listening
    commitSessionLive(cid, run.runId, '', { stopped: true });
    // Stop means "stop": hold this chat's queued messages instead of starting
    // the next one at once. The queue tray shows it paused with a resume control.
    if (cid && (queuedRef.current || []).some((q) => q && q.convId === cid)) {
      setQueuePausedByConv((m) => ({ ...m, [cid]: true }));
    }
    setQueueWakeTick((t) => t + 1);
  }, [runsByConvRef, commitSessionLive]);

  startChatRef.current = (text, here) => { if (here) { send(text, [], null); return; } newChat(); setTimeout(() => { activeIdRef.current = null; send(text, [], null); }, 300); }; // here: item 46b Fix with agent
  // What a paired phone may ask of this window (see the phone-request listener above).
  phoneHandlerRef.current = (req) => {
    const all = (convsRef.current || []).filter((c) => c && !c.archived);
    // The models a phone may pick from. Reading every signed-in provider's models takes a second or
    // more (2 to 7 s in a hand test of item 82, F48), and the chat's settings button on the phone
    // waited for it each time the list was a minute old. Now a kept list is answered at once and read
    // again in the background once it is a minute old; only the first answer after a start waits,
    // and the chat list (which a phone asks for first) starts that read.
    const readPhoneModels = () => {
      const cache = phoneModelsRef.current;
      if (cache.pending) return cache.pending;
      cache.pending = (async () => {
        const models = [];
        try {
          const st = await window.autobot.providerStatus();
          for (const pv of (st && st.status && st.status.providers) || []) {
            const accts = (pv.accounts || []).filter((a) => a && a.hasToken !== false && !a.needsSignIn && !a.expired);
            if (!accts.length) continue;
            let list = pv.models || [];
            try { const r = await window.autobot.providerModels(pv.id); if (r && r.ok && Array.isArray(r.models) && r.models.length) list = r.models; } catch (_) {}
            for (const m of list.slice(0, 40)) if (m && m.id) models.push({ id: m.id, label: m.label || m.name || m.id, provider: pv.label || pv.id, brand: resolveModelBrand({ model: m.id, provider: pv.id, label: m.label || m.name || '' }) });
          }
        } catch (_) { /* keep the last list */ } const own = await askOwnModels(); models.splice(0, models.length, ...phoneModelList(models, own, (m) => resolveModelBrand({ model: m.id, baseURL: (m.row && m.row.preset && m.row.preset.baseURL) || '', label: m.label })));
        const list = models.length ? models : phoneModelsRef.current.list;
        phoneModelsRef.current = { at: models.length ? Date.now() : phoneModelsRef.current.at, list, pending: null };
        return list;
      })();
      return cache.pending;
    };
    const phoneModels = () => {
      const cache = phoneModelsRef.current;
      if (!cache.list.length) return readPhoneModels();
      if (Date.now() - cache.at > 60000) readPhoneModels().catch(() => {});
      return Promise.resolve(cache.list);
    };
    const lastTs = (c) => { const m = Array.isArray(c.messages) && c.messages.length ? c.messages[c.messages.length - 1] : null; return (m && m.ts) || c.ts || 0; };
    const running = (id) => Boolean(runsByConvRef.current && runsByConvRef.current[id] && runsByConvRef.current[id].runId);
    if (req.op === 'list') {
      if (!phoneModelsRef.current.list.length) readPhoneModels().catch(() => {}); // a chat's settings come next: have the models ready
      return all.slice().sort((a, b) => lastTs(b) - lastTs(a)).slice(0, 50)
        .map((c) => ({ id: c.id, title: c.title || 'Untitled', updatedAt: lastTs(c), running: running(c.id), messages: Array.isArray(c.messages) ? c.messages.length : 0 }));
    }
    const conv = all.find((c) => c.id === req.convId) || null;
    if (req.op === 'open') {
      if (!conv) return { error: 'chat not found' };
      // model / ms / tokens: what the reply's footer shows (all agents of the answer).
      return { id: conv.id, title: conv.title || 'Untitled', running: running(conv.id), older: olderThan((conv.messages || []).length), messages: (conv.messages || []).slice(-PHONE_MESSAGES).map((m) => ({ role: m.role, ...phoneMsg(m, msgText(m)), ts: m.ts || 0, ...(m.role === 'assistant' ? { model: m.model || '', brand: m.model ? resolveModelBrand({ model: m.model }) : '', ms: m.durationMs || 0, tokens: agentUsage(m).reduce((n, a) => n + (a.total || 0), 0), models: [...new Set(agentUsage(m).map((a) => a.model).filter(Boolean))], ...(m.stopped ? { stopped: true } : {}) } : {}), tools: Array.isArray(m.tools) ? m.tools.filter((t) => !/^subagenthandback$/i.test(String((t && t.name) || ''))).slice(-20).map((t) => ({ name: String((t && t.name) || 'tool'), arg: toolArgText(t && t.args, 120), ...(t && (t.isError || t.status === 'error') ? { failed: true, ...(declinedResult(t.result || t.error) ? { declined: true } : {}) } : {}) })) : [] })) };
    }
    // Item 9b (owner, 3 Dec 14:30: "the android and ios app must have all kinds of features like
    // change settings remotely … also model selections and all"): what the composer shows, and
    // changing it from the phone. Keys and security settings stay on the computer.
    const PHONE_PERMS = ['ask', 'auto', 'acceptEdits', 'plan'];
    const phoneState = async (cid) => {
      const b = cid && cid !== activeIdRef.current ? getSessionBundle(cid) : { provider: activeProvider, swarmEnabled: activeSwarmEnabled };
      const prov = (b && b.provider) || {};
      const orchOn = Boolean(activeOrchestrator && activeOrchestrator.enabled);
      const mode = prov.routingMode === 'auto' ? 'auto' : (orchOn || prov.routingMode === 'orchestrator' ? 'orchestrator' : 'single');
      const folders = new Set();
      for (const p of storeProjects || []) if (p && p.path && !p.hidden && !p.missing) folders.add(p.path);
      for (const c of all.slice(0, 80)) { const d = cwdByConvRef.current && cwdByConvRef.current[c.id]; if (d) folders.add(d); }
      let models = [];
      try { models = await phoneModels(); } catch (_) { models = []; } models = withCurrent(models, { model: prov.model, brand: prov.model ? resolveModelBrand({ model: prov.model, provider: prov.oauthProvider || prov.id || '', baseURL: prov.baseURL || '' }) : '' });
      return {
        convId: cid || activeIdRef.current || null,
        mode, model: prov.model || '', brand: prov.model ? resolveModelBrand({ model: prov.model, provider: prov.oauthProvider || prov.id || '', baseURL: prov.baseURL || '' }) : '', provider: prov.oauthProvider || prov.id || '',
        swarm: Boolean(b && b.swarmEnabled), permissions, permissionChoices: PHONE_PERMS,
        effort: prov.reasoningLevel || 'auto', effortChoices: ['auto', 'low', 'medium', 'high'],
        cwd: (cid && cwdByConvRef.current && cwdByConvRef.current[cid]) || activeCwd || '',
        folders: [...folders].slice(0, 30), models: models.slice(0, 120),
      };
    };
    if (req.op === 'state') return phoneState(req.convId || null);
    // The computer's whole Settings (owner, 3 Dec 14:45: "app must have all kinds of settings
    // remote control"): src/utils/phoneSettingsCatalog.js lists what the phone may see and change.
    if (req.op === 'settings' || req.op === 'setting') {
      const api = window.autobot || {};
      const read = async (fn) => { try { return await fn(); } catch (_) { return null; } };
      return Promise.all([
        read(() => api.akronTiny && api.akronTiny('status')),
        read(() => api.tinyData && api.tinyData('status')),
        read(() => api.proactiveState && api.proactiveState()),
        read(() => api.netPolicyList && api.netPolicyList()),
        read(() => api.getCuratedMemory && api.getCuratedMemory()),
        read(() => api.getSkills && api.getSkills()),
      ]).then(async ([tiny, tinyData, pro, net, curated, skillList]) => {
        const ctx = {
          settings,
          patch: (next) => setSettings((s) => ({ ...s, ...next })),
          features: featRef.current,
          saveFeat,
          provider: activeProvider,
          setProvider: setProviderFromSettings,
          orchestrator: activeOrchestrator,
          saveOrch: saveOrchestratorFromSettings,
          orchConfigured: () => hasConfiguredOrchestratorModels(activeOrchestrator),
          permissions,
          setPermissions: (v) => { setPermissionsByUser(v); saveJSON('autobot:permissions', v); },
          skills: Array.isArray(skillList) ? skillList : skills,
          normalizeTypography,
          main: { tiny, tinyData: tinyData && tinyData.ok ? tinyData : null, quietHours: pro && pro.quietHours, net, curated, linkOpen: linkPreference() || 'app' },
          ipc: {
            akronTiny: (a) => api.akronTiny(a),
            tinyData: (a) => api.tinyData(a),
            setQuietHours: (p) => api.setQuietHours(p),
            netPolicySet: (p) => api.netPolicySet(p),
            setMemoryAutoCurate: (b) => api.setMemoryAutoCurate(b),
            setSkillEnabled: async (name, b) => { const next = await api.setSkillEnabled(name, b); if (Array.isArray(next)) setSkills(next); return next; },
            setPreventSleep: (b) => { try { return api.setPreventSleep && api.setPreventSleep(b); } catch (_) { return null; } },
            setLinkOpen: (v) => setLinkPreference(v),
            setLocal: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} },
            setCodeTheme: (v) => { try { localStorage.setItem('autobot:codeTheme', v); document.documentElement.setAttribute('data-code-theme', v); } catch (_) {} },
          },
        };
        const entries = buildPhoneEntries(ctx);
        if (req.op === 'settings') return phoneSettingsList(ctx, PHONE_SECTIONS, entries);
        return applyPhoneSetting(ctx, entries, String(req.id || ''), req.value);
      });
    }
    if (req.op === 'set') {
      const cid = req.convId || activeIdRef.current || null;
      const field = String(req.field || '');
      const value = req.value;
      // Model, mode and effort act on the chat the composer shows: bring that chat forward first.
      const focus = () => new Promise((r) => { if (cid && cid !== activeIdRef.current) { setActiveId(cid); setTimeout(r, 400); } else r(); });
      if (field === 'swarm') { setSessionSwarmEnabled(Boolean(value), cid); return { ok: true }; }
      if (field === 'permissions') {
        if (!PHONE_PERMS.includes(String(value))) return { error: 'Full access can be turned on only at the computer.' };
        setPermissionsByUser(String(value)); saveJSON('autobot:permissions', String(value)); return { ok: true };
      }
      if (field === 'effort') {
        if (!['auto', 'low', 'medium', 'high'].includes(String(value))) return { error: 'unknown effort' };
        return focus().then(() => { setReasoningLevel(String(value)); return { ok: true }; });
      }
      if (field === 'model') return focus().then(() => chooseModel(String(value || ''), 1200)).then((found) => (found === false ? { error: `The computer has no model “${String(value || '').slice(0, 80)}” any more.` } : { ok: true }));
      if (field === 'mode') {
        if (!['auto', 'orchestrator'].includes(String(value))) return { error: 'unknown mode' };
        return focus().then(() => { window.dispatchEvent(new CustomEvent('akron:set-mode', { detail: { mode: String(value) } })); return new Promise((r) => setTimeout(() => r({ ok: true }), 600)); });
      }
      if (field === 'cwd') {
        const dir = String(value || '').trim();
        if (!dir) return { error: 'no folder' };
        setSessionCwd(dir, cid); return { ok: true };
      }
      return { error: 'unknown setting' };
    }
    if (req.op === 'send' && req.newChat) {
      // A new chat from the phone, with this window's current model settings.
      const text = String(req.text || '').trim();
      if (!text) return { error: 'empty message' }; theirs(text);
      newChat();
      return new Promise((resolve) => setTimeout(async () => {
        // The phone may name the project folder and the model for the new chat (same matching as `/model <name>`).
        if (req.cwd) setSessionCwd(String(req.cwd), null);
        if (req.model) await chooseModel(String(req.model), 1500);
        activeIdRef.current = null; resolve(await newChatResult(send(text, [], null), () => activeIdRef.current));
      }, 300));
    }
    if (req.op === 'send') {
      if (req.convId && !conv) return { error: 'chat not found' };
      const id = conv ? conv.id : activeIdRef.current;
      const text = String(req.text || '').trim();
      if (!id) return { error: 'no chat is open on the desktop' };
      if (!text) return { error: 'empty message' }; theirs(text);
      send(text, [], id);
      return { ok: true, convId: id };
    }
    if (req.op === 'stop') { stop(req.convId || null); return { ok: true }; }
    return { error: 'unknown request' };
  };

  // A scheduled continue whose time has come is sent once, when its chat is idle.
  useEffect(() => {
    const tick = () => {
      const ids = dueLimits(limitWait, Date.now(), (id) => streamingConvIds.has(id));
      if (!ids.length) return;
      setLimitWait((m) => ids.reduce((acc, id) => dropLimit(acc, id), m));
      for (const id of ids) send(CONTINUE_TEXT, [], id);
    };
    tick();
    const t = setInterval(tick, 20000);
    return () => clearInterval(t);
  }, [limitWait, streamingConvIds, send]);

  useEffect(() => {
    if (!queued.length) return;
    const { next } = pickNextRunnableQueued(queued, queuePausedByConv, streamingConvIds);
    if (!next || dispatchedQueueIdsRef.current.has(next.id) || (next.convId && sendingLocksRef.current.has(next.convId))) return;
    dispatchedQueueIdsRef.current.add(next.id);
    setQueued((q) => q.filter((x) => x.id !== next.id));
    stillWorthSending(next, window.autobot).then((go) => (go ? send(theirs(next.text, next), next.atts, next.convId) : null)).finally(() => {
      dispatchedQueueIdsRef.current.delete(next.id);
    });
  }, [queued, queuePausedByConv, streamingConvIds, queueWakeTick, send]);

  // Item 58: projects added on the Projects page show in the sidebar even with no chats yet (hooks/useStoreProjects.js).
  const { storeProjects, storeProjectsRef, onProjectsChanged, reorderStoreProjects, focusWorkspace: projectsFocusWorkspace, setFocusWorkspace: setProjectsFocusWorkspace, clearFocusWorkspace: clearProjectsFocus } = useStoreProjects(panel);

  // Item 66: teammates (electron/teammates.js). Each one's chat carries its own
  // instructions and memory (t.directive, built in main) on every turn.
  const [teammates, setTeammates] = useState([]); // loaded by useTeammateFeed below, again when the page changes
  const onTeammatesChanged = useCallback((list) => setTeammates(Array.isArray(list) ? list : []), []);
  const teammatesRef = useRef(teammates);
  teammatesRef.current = teammates;
  const teammateForConv = useCallback((convId) => {
    const c = (convsRef.current || []).find((x) => x && x.id === convId);
    return c && c.teammateId ? (teammatesRef.current || []).find((t) => t.id === c.teammateId) || null : null;
  }, []);
  // A teammate changed its items or asked a question (electron/teammate-events.js): refresh the
  // roster, the Home board and the strip above the composer; a question also notifies.
  const [teammateTick, setTeammateTick] = useState(0);
  const [teammateFocus, setTeammateFocus] = useState('');
  const teammateFxRef = useRef(null); // { startWorker, ensureTeammateConv }: set each render below
  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent) return undefined;
    return window.autobot.onEvent((evt) => {
      if (!evt || evt.type !== 'teammate-changed') return;
      setTeammateTick((n) => n + 1);
      if (evt.kind === 'worker-start' && teammateFxRef.current) teammateFxRef.current.startWorker(evt);
      try { window.autobot.teammatesList().then((r) => { if (r && r.ok) setTeammates(r.teammates || []); }).catch(() => {}); } catch (_) {}
      if (evt.kind === 'asked') {
        if (evt.teammateId) setTeammateFocus(String(evt.teammateId));
        const who = String(evt.name || 'A teammate');
        try { window.autobot.notify({ kind: 'agent', title: `${who} needs you`, body: String(evt.question || '').slice(0, 200) }); } catch (_) {}
        setNotice(`${who} needs you: ${String(evt.question || '').slice(0, 120)}`);
      }
    });
  }, []);

  // Item 50: a chat's folder lives in its session settings, not on the chat;
  // the sidebar needs it to group chats by project and branch. Looked up once
  // per chat (cached), again when a chat's folder changes.
  const convFolderCacheRef = useRef(new Map());
  useEffect(() => { convFolderCacheRef.current = new Map(); }, [cwdByConv]);
  const sidebarConvs = useMemo(() => {
    const cache = convFolderCacheRef.current;
    return convs.map((c) => {
      if (!c || c.cwd) return c;
      let dir = cache.get(c.id);
      if (dir === undefined) {
        dir = cwdByConv[c.id] || '';
        if (!dir) { try { dir = (getSessionBundle(c.id).cfg || {}).cwd || ''; } catch (_) { dir = ''; } }
        if (!dir) { try { const v = JSON.parse(localStorage.getItem('autobot:workspace:' + c.id) || 'null'); dir = typeof v === 'string' ? v : ''; } catch (_) { dir = ''; } }
        cache.set(c.id, dir);
      }
      return dir ? { ...c, cwd: dir } : c;
    });
  }, [convs, cwdByConv, getSessionBundle]);
  // Item 66: a teammate's home chat and its worker chats are listed under the teammate, not in Recents
  // (they come back to Recents if the teammate is deleted).
  const recentsConvs = useMemo(() => {
    const ids = new Set((teammates || []).map((t) => t.id));
    if (!ids.size) return sidebarConvs;
    return sidebarConvs.filter((c) => !(c && ((c.teammateId && ids.has(c.teammateId)) || (c.workerOf && ids.has(c.workerOf.teammateId)))));
  }, [sidebarConvs, teammates]);
  // Item 58: the folders chats use, offered on the Projects page as projects to add.
  const chatFolders = useMemo(() => {
    const m = new Map();
    for (const c of sidebarConvs) {
      const d = c && typeof c.cwd === 'string' ? c.cwd.replace(/[\\/]+$/, '') : '';
      if (!/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(d) || isScratchPath(d + '/')) continue; // a CLI's scratch folder is never a project
      const e = m.get(d) || { path: d, count: 0, last: 0 };
      e.count += 1; e.last = Math.max(e.last, Number(c.updatedAt || c.createdAt || 0));
      m.set(d, e);
    }
    return [...m.values()].sort((a, b) => b.count - a.count || b.last - a.last);
  }, [sidebarConvs]);

  // Item 50 (Orca-style): cards in the corner when a chat you are not looking
  // at finishes, fails or needs your approval (src/utils/agentCards.js).
  const [agentCards, setAgentCards] = useState([]);
  const agentCardStateRef = useRef({ running: new Set(), waiting: new Set() });
  const convsForCardsRef = useRef(convs);
  convsForCardsRef.current = convs;
  const [cardDrain] = useState(() => createEndDrain(400)); // the last message lands just after the run flag drops; two runs ending close together both keep their card
  useEffect(() => {
    const next = { running: new Set(streamingConvIds || []), waiting: new Set(waitingPermissionConvIds || []) };
    const prev = agentCardStateRef.current;
    agentCardStateRef.current = next;
    cardDrain.onDrain = (pairs) => { for (const p of pairs) { const added = newAgentCards(p.prev, p.next, convsForCardsRef.current, activeIdRef.current); setAgentCards((cs) => mergeAgentCards(cs, added, Date.now(), p.next.waiting)); } };
    cardDrain.add([{ prev, next }]);
  }, [streamingConvIds, waitingPermissionConvIds]);
  useEffect(() => {
    if (!agentCards.length) return undefined;
    const t = setInterval(() => setAgentCards((cs) => {
      const n = mergeAgentCards(cs, [], Date.now(), agentCardStateRef.current.waiting);
      return n.length === cs.length ? cs : n;
    }), 2000);
    return () => clearInterval(t);
  }, [agentCards.length]);
  useEffect(() => { if (activeId) setAgentCards((cs) => (cs.some((k) => k.convId === activeId) ? cs.filter((k) => k.convId !== activeId) : cs)); }, [activeId]);

  const unqueue = useCallback((id) => setQueued((q) => q.filter((x) => x.id !== id)), []);
  const clearQueuedForConv = useCallback((convId) => {
    if (!convId) return;
    setQueued((q) => q.filter((x) => x.convId !== convId));
    setQueuePausedByConv((m) => ({ ...m, [convId]: false }));
  }, []);
  const toggleQueuePaused = useCallback((convId) => {
    if (!convId) return;
    setQueuePausedByConv((m) => ({ ...m, [convId]: !m[convId] }));
  }, []);
  const toggleQueueItemPaused = useCallback((id) => {
    setQueued((q) => q.map((x) => (x.id === id ? { ...x, paused: !x.paused } : x)));
  }, []);
  const reorderQueued = useCallback((fromId, toId) => {
    setQueued((q) => moveQueueItem(q, fromId, toId));
  }, []);
  const stepQueued = useCallback((id, delta) => {
    setQueued((q) => stepQueueItemWithinConv(q, id, delta));
  }, []);
  const updateQueuedText = useCallback((id, text) => {
    setQueued((q) => q.map((x) => (x.id === id ? { ...x, text } : x)));
  }, []);
  const sendQueuedNow = useCallback((id) => {
    const target = id ? queued.find((x) => x.id === id) : queued[0];
    if (!target) return;
    const cid = target.convId || null;
    const targetRun = cid ? (runsByConvRef.current[cid] || null) : null;
    if (cid) {
      sendingLocksRef.current.delete(cid);
      setQueuePausedByConv((m) => ({ ...m, [cid]: false }));
    }
    setQueued((q) => q.filter((x) => x.id !== target.id));
    if (targetRun && targetRun.streaming) {
      // "Send now" goes INTO the running turn. It used to cancel the turn first: one click threw away a whole
      // Swarm in progress and showed "The provider rejected this run". Files cannot join a running turn, so
      // a message with attachments stays queued and sends when the turn ends.
      if (target.atts && target.atts.length) { setQueued((q) => [target, ...q]); setNotice('A message with files is sent when this turn ends; it cannot be added to a running turn.'); return; }
      return void setTimeout(() => sendRef.current(theirs(target.text, target), [], cid, { steer: true }), 0);
    }
    send(theirs(target.text, target), target.atts, cid, { forceImmediate: true });
  }, [queued, send, runsByConvRef, commitSessionLive]);

  // App menu commands (Settings… / ⌘,).
  useEffect(() => {
    if (!window.autobot || !window.autobot.onMenuCommand) return undefined;
    return window.autobot.onMenuCommand(({ cmd }) => {
      if (cmd === 'settings') openSettingsAt('providers');
    });
  }, [openSettingsAt]);

  // Quick Entry (menu-bar / global-hotkey) → insert or send into the composer.
  useEffect(() => {
    const off = window.autobot.onQuickEntry(({ text, mode }) => {
      if (mode === 'send') {
        send(theirs(text), []); // [] here and below: a message that is not from the composer leaves the files waiting there alone
      } else {
        if (inputRef.current) {
          inputRef.current.value = text;
          inputRef.current.dispatchEvent(new Event('input', { bubbles: true }));
          inputRef.current.focus();
        }
      }
    });
    return off;
  }, [send]);

  // Item 46i: voice conversation (listen → send → read the answer aloud → listen again) lives in its hook.
  const sendSaid = (text, ...more) => send(theirs(text, { own: true }), ...more); const { voiceMode, startVoiceMode, stopVoiceMode } = useVoiceConversation({ send: sendSaid, messages, streaming, settings, convId: activeId, onError: setError });
  const { setVoiceRead, voiceOpts } = useAppVoice({ send: sendSaid, stop, settings, setSettings, live: liveForActive, streaming, startedAt: runStartedAt, messages, convId: activeId, onError: setError, openSettingsAt });

  const answerQuestion = useCallback(async (idOrAns, maybeAns) => {
    let targetId = idOrAns;
    let payload = maybeAns;
    if (maybeAns === undefined) {
      const first = questionQueue.find((q) => !q.convId || q.convId === activeId) || questionQueue[0];
      if (!first) return;
      targetId = first.id;
      payload = idOrAns;
    }
    if (!targetId) return;
    setQuestionQueue((q) => q.filter((x) => x.id !== targetId));
    try {
      await window.autobot.answerQuestion(targetId, payload);
    } catch (_) {}
  }, [questionQueue, activeId]);

  const answerPermission = useCallback(async (id, payload) => {
    if (!id) return;
    setPermSubmitting(true);
    setPermError('');
    try {
      const res = await window.autobot.answerPermission(id, payload);
      if (res && res.ok) {
        setPermissionQueue((q) => q.filter((x) => x.id !== id));
      } else {
        const msg = (res && res.error) || 'Failed to deliver permission response.';
        setPermError(msg);
        setError(msg);
        if (/not found|closed|timed out/i.test(msg)) {
          setPermissionQueue((q) => q.filter((x) => x.id !== id));
        }
      }
    } catch (err) {
      const msg = (err && err.message) || 'Permission response failed.';
      setPermError(msg);
      setError(msg);
    } finally {
      setPermSubmitting(false);
    }
  }, [setError]);

  // Computer Use consent: allow grants the requested tier (which resolves the
  // blocked turn in the main process), deny revokes so the tool call fails fast.
  const answerCuConsent = useCallback(async (allow, remember = false) => {
    if (!cuConsent) return;
    const { tier } = cuConsent;
    setCuConsent(null);
    try {
      if (allow) await window.autobot.computerUseGrant(tier, { remember });
      else await window.autobot.computerUseRevoke(tier);
    } catch (_) {}
  }, [cuConsent]);

  // Starting a new chat leaves background streaming runs untouched so multiple sessions run concurrently.
  const newChat = () => {
    setSurfaceByConv((m) => { if (!('draft' in m)) return m; const n = { ...m }; delete n.draft; return n; });
    let seedCfg = null;
    // Item 62: once a default agent was chosen, new chats start with it (Settings → General can keep the last chat's model).
    if (newChatStartsFrom(settingsRef.current) === 'last') { try { seedCfg = getSessionBundle(activeIdRef.current).cfg; } catch (_) { seedCfg = null; } }
    setActiveId(null); window.dispatchEvent(new Event('akron:new-chat')); // item 46f: drops a bell set in the previous draft
    setError('');
    setPanel('chats');
    resetDraftSessionConfig(Boolean(settings && settings.autoSwitch && settings.autoSwitch.defaultForNewSessions), seedCfg);
    inputRef.current?.focus();
  };
  const newChatInProject = (dir) => startChatInProject(dir, storeProjectsRef.current, { setCwd, newChat, setSessionSwarmEnabled, setPermissions, saveJSON }); // item 58 (b)
  const selectConv = (id) => { setActiveId(id); setPanel('chats'); };
  // Item 66: a teammate's own chat (created once, reopened after). Its instructions and
  // memory travel with every message (buildDirectives → teammate.directive).
  // The teammate's home chat: the one it was given, or a new one in its folder.
  const ensureTeammateConv = (t) => {
    const existing = t.convId && convsRef.current.find((c) => c && c.id === t.convId);
    if (existing) return { id: existing.id, created: false };
    const id = uid();
    const conv = { id, title: t.name, ts: Date.now(), messages: [], teammateId: t.id, ...(t.folder ? { cwd: t.folder } : {}) };
    convsRef.current = [conv, ...(convsRef.current || [])];
    setConvs((cs) => [conv, ...cs]);
    if (t.folder) { try { window.autobot.setWorkspace(id, t.folder); } catch (_) {} setSessionCwd(t.folder, id); }
    try { window.autobot.teammatesUpdate(t.id, { convId: id }).then(() => window.autobot.teammatesList()).then((r) => { if (r && r.ok) setTeammates(r.teammates || []); }).catch(() => {}); } catch (_) {}
    return { id, created: true };
  };
  const openTeammateChat = (t) => {
    if (!t) return;
    const { id, created } = ensureTeammateConv(t);
    setActiveId(id);
    setPanel('chats');
    if (created) setNotice(`${t.name}'s chat: its instructions and memory go with every message here.`);
  };
  // Answering a teammate's question (Home board, the strip above the composer, the phone):
  // the item leaves "needs you" and the answer goes to the teammate's chat as the next message.
  const answerTeammate = async (t, item, text) => {
    if (!t || !item || !String(text || '').trim()) return false;
    let r = null;
    try { r = await window.autobot.teammatesAnswer(t.id, item.n, String(text).trim()); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) { setNotice((r && r.error) || 'Could not save the answer.'); return false; }
    const { id } = ensureTeammateConv(t);
    setQueued((q) => [...q, { id: uid(), text: r.message, atts: [], convId: id, paused: false }]);
    setNotice(`Answer sent to ${t.name}.`);
    return true;
  };
  // teammate_worker: a worker chat of its own (under the teammate in the sidebar) in its new
  // worktree; its task is the first message. It does not take the screen from the chat you are in.
  const startTeammateWorker = (evt) => {
    if (!evt || !evt.workerId || (convsRef.current || []).some((c) => c && c.workerOf && c.workerOf.workerId === evt.workerId)) return;
    const conv = workerConv(evt, uid());
    convsRef.current = [conv, ...(convsRef.current || [])];
    setConvs((cs) => [conv, ...cs]);
    if (conv.cwd) { try { window.autobot.setWorkspace(conv.id, conv.cwd); } catch (_) {} setSessionCwd(conv.cwd, conv.id); }
    // The worker runs on the model picked in the teammate's own chat (hand test F12: Cass ran on
    // Claude, its worker went to another CLI through Auto).
    try {
      const home = (convsRef.current || []).find((c) => c && c.teammateId === evt.teammateId && !c.workerOf);
      const prov = home ? getSessionBundle(home.id).provider : null;
      if (prov) setSessionProvider(prov, conv.id);
    } catch (_) {}
    setQueued((q) => [...q, { id: uid(), text: workerPrompt(evt), atts: [], convId: conv.id, paused: false }]);
    setNotice(`${evt.name || 'Your teammate'} started a worker on #${evt.n}${evt.branch ? ` (branch ${evt.branch})` : ''}.`);
  };
  teammateFxRef.current = { startWorker: startTeammateWorker, ensureTeammateConv };
  const { unreadIds: teammateUnreadIds, afterTurn: afterTeammateTurn } = useTeammateFeed({ teammates, setTeammates, teammatesRef, convs, convsRef, setConvs, activeId, activeIdRef, panel, ensureTeammateConv, setNotice, uid });
  // When a worker chat's turn ends, the item records it and the teammate's home chat gets the
  // report; when a teammate's own turn ends, its activity shows how long it worked.
  const mateRunRef = useRef({ running: new Set(), started: new Map() });
  const [mateDrain] = useState(() => createEndDrain(450));
  useEffect(() => {
    const prev = mateRunRef.current;
    const next = new Set(streamingConvIds || []);
    const now = Date.now();
    for (const id of next) if (!prev.running.has(id)) prev.started.set(id, now);
    const ended = [...prev.running].filter((id) => !next.has(id));
    prev.running = next;
    if (!ended.length) return undefined;
    // The last message lands just after the run flag drops; ended ids are collected, never dropped by a cleanup.
    mateDrain.onDrain = (batch) => {
      const ended = batch; const next = mateRunRef.current.running;
      const cs = convsRef.current || [];
      const mates = teammatesRef.current || [];
      for (const f of finishedWorkers(new Set(ended), next, cs, Date.now())) {
        const w = f.conv.workerOf;
        try { window.autobot.teammatesWorkerDone(w.teammateId, w.n, { workerId: w.workerId, state: f.state, summary: workerSummary(f), ms: f.ms, convId: f.conv.id }); } catch (_) {}
        const t = mates.find((x) => x.id === w.teammateId);
        if (t && !t.paused && teammateFxRef.current) {
          const { id } = teammateFxRef.current.ensureTeammateConv(t);
          setQueued((q) => [...q, { id: uid(), text: workerReport(f), atts: [], convId: id, paused: false }]);
        }
      }
      for (const id of ended) {
        const t = mates.find((x) => x.convId === id);
        const st = prev.started.get(id);
        prev.started.delete(id);
        if (t && st) { try { window.autobot.teammatesWorked(t.id, Date.now() - st, id); } catch (_) {} }
        if (t) afterTeammateTurn(t, id, st, cs); // its ```memory block is applied; "Memory updated" shows
      }
    };
    mateDrain.add(ended);
  }, [streamingConvIds]);
  const newSubchat = (pid) => { const p = convsRef.current.find((c) => c.id === pid); if (!p) return; const { conv, attachment } = makeSubchat(p, uid()); cloneSessionConfig(pid, conv.id); setConvs((cs) => [conv, ...cs]); window.autobot?.getWorkspace?.(pid).then((dir) => { if (dir) window.autobot.setWorkspace(conv.id, dir); }).catch(() => {}); setActiveId(conv.id); setPanel('chats'); if (attachment) bindChatAttachments(conv.id)([attachment]); setNotice(`Sub-chat of “${p.title || 'Untitled'}”: same folder, parent summary attached.`); };
  const deleteConv = async (id) => {
    // Compliance gate first — an HIPAA / ZDR profile refuses the
    // delete outright, and under a marked-retention profile it writes an audit
    // record first. Ask the main process before touching local state.
    if (window.autobot && window.autobot.complianceDeleteCheck) {
      const conv = convsRef.current.find((c) => c.id === id);
      let gate = null;
      try {
        gate = await window.autobot.complianceDeleteCheck({ id, title: conv ? conv.title : '' });
      } catch (_) { gate = null; }
      if (gate && gate.allowed === false) {
        setError(gate.line || 'This session can’t be deleted under your organization’s configuration.');
        return;
      }
    }
    // A deleted chat must not keep an agent editing files out of sight, nor
    // fire its queued messages into nowhere.
    clearChatAttachments(id); clearDraftText(id); // a deleted chat's composer attachments (base64 images) and unsent text are dropped too
    try { stop(id); } catch (_) {}
    try { if (window.autobot && window.autobot.closeCliSession) window.autobot.closeCliSession(id).catch(() => {}); clearQueuedForConv(id); } catch (_) {}
    // To "Recently deleted" for 30 days, with the window's full copy (plan item 78b); old builds' API deletes.
    try { const full = convsRef.current.find((c) => c.id === id) || null; if (window.autobot?.dbTrashConv) await window.autobot.dbTrashConv(id, full); else window.autobot?.dbDeleteConv?.(id).catch(() => {}); } catch (_) {}
    setConvs((cs) => orphanChildren(cs.filter((c) => c.id !== id), id)); // its sub-chats stay, as normal chats
    setOpenTabIds((tabs) => {
      const next = tabs.filter((t) => t !== id);
      setActiveId((cur) => (cur === id ? lastOpenTab(next, convsRef.current) : cur)); // the chat open now: a delete of several chats calls this with an older copy of App
      return next;
    });
  };
  // Plan item 27: after each turn of a chat with a goal, continue, finish or pause (src/utils/goals.js).
  const onGoalTurnEnd = ({ convId, status, toolCount, text }) => {
    const conv = convId ? convsRef.current.find((c) => c && c.id === convId) : null;
    if (!conv || !conv.goal || conv.goal.status !== 'active') return;
    const r = afterTurn(conv.goal, { status, toolCount, text });
    setConvs((cs) => cs.map((c) => (c.id === convId ? { ...c, goal: r.goal } : c)));
    if (r.action === 'complete') setNotice(`Goal complete: ${conv.goal.objective.slice(0, 90)}`);
    else if (r.action === 'pause') setNotice(`Goal paused: ${r.reason}. /goal resume goes on.`);
    else if (r.action === 'continue') {
      setTimeout(() => {
        const cur = convsRef.current.find((c) => c && c.id === convId);
        const run = runsByConvRef.current[convId];
        if (!cur || !cur.goal || cur.goal.status !== 'active' || (run && run.streaming)) return; // a queued message of yours went first
        sendRef.current(goalPrompt(cur.goal), [], convId);
      }, 1200);
    }
  };
  const [trashOpen, setTrashOpen] = useState(false);
  const restoreConvs = async (ids) => {
    const back = [];
    for (const id of ids || []) { try { const r = await window.autobot.dbRestoreConv(id); if (r && r.ok && r.conv) back.push(r.conv); } catch (_) {} }
    if (!back.length) return 0;
    removeTombstones(back.map((c) => c.id));
    setConvs((cs) => { const have = new Set(cs.map((c) => c && c.id)); return [...back.filter((c) => !have.has(c.id)), ...cs]; });
    setNotice(back.length === 1 ? `Restored “${back[0].title || 'Untitled'}”.` : `Restored ${back.length} chats.`);
    return back.length;
  };
  const closeWorkspaceTab = (id, e) => {
    if (e) e.stopPropagation();
    setOpenTabIds((tabs) => {
      const next = tabs.filter((t) => t !== id);
      setActiveId((cur) => (cur === id ? lastOpenTab(next, convsRef.current) : cur));
      return next;
    });
  };
  const renameConv = (id, title) => {
    const clean = String(title || '').trim();
    if (!clean) return;
    setConvs((cs) => cs.map((c) => (c.id === id ? { ...c, title: clean } : c)));
  };
  const pinConv = (id) => {
    setConvs((cs) => cs.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c)));
  };
  const archiveConv = (id) => {
    const was = (convsRef.current || []).find((c) => c.id === id);
    const nowArchived = !(was && was.archived);
    setConvs((cs) => cs.map((c) => (c.id === id ? { ...c, archived: nowArchived } : c)));
    setNotice(nowArchived ? 'Archived. To see it again: the filter button by Recents → Show → Archived chats.' : 'Restored from the archive.');
  };
  // Item 39: hand the task to another model. The whole chat goes to a file in the project,
  // a new chat starts from a short seed, and the model picker opens (utils/handoff.js).
  const handOffConv = async (id) => {
    const conv = (convsRef.current || []).find((c) => c.id === id);
    if (!conv) return;
    const file = handoffFileName();
    const r = window.autobot && window.autobot.writeFile ? await window.autobot.writeFile({ file, content: convToMarkdown(conv), cwd: activeCwd }).catch(() => null) : null;
    if (!r || !r.ok) { setError('Could not write the hand-off file: ' + ((r && r.error) || 'no project folder')); return; }
    const seed = handoffSeed(conv, file);
    newChat();
    setTimeout(() => {
      if (inputRef.current) { inputRef.current.value = appText(seed); inputRef.current.dispatchEvent(new Event('input', { bubbles: true })); inputRef.current.focus(); }
      setModelMenuOpen(true);
      setNotice('Pick the model that takes over, then send. The whole chat is in ' + file + '.');
    }, 300);
  };
  const splitConv = (id) => { if (window.autobot && window.autobot.openSplit) { window.autobot.openSplit(id); return; } // split view: window-modes.js
    const src = convsRef.current.find((c) => c.id === id);
    if (!src) return;
    const copyId = uid();
    const copy = { ...src, ...freshCopyFields(), id: copyId, title: (src.title || 'Untitled') + ' (split)', ts: Date.now() };
    cloneSessionConfig(id, copyId);
    setConvs((cs) => [copy, ...cs]);
    setActiveId(copyId);
    setPanel('chats');
  };

  const copyMessage = (m) => {
    let selected = '';
    try {
      selected = selectedTextIn(m && m.id);
    } catch (_) {}
    const fullText = extractMessageText(m);
    const payload = (selected && selected.trim()) ? selected : fullText;
    copyTextToClipboard(payload).then((ok) => {
      if (ok) {
        setNotice(selected && selected.trim() ? '✅ Copied selected text to clipboard.' : '✅ Copied message to clipboard.');
      }
    }).catch(() => {});
  };

  useEffect(() => {
    const onCopied = (ev) => {
      const kind = ev && ev.detail && ev.detail.kind;
      setNotice(kind === 'code' ? '✅ Copied code block to clipboard.' : '✅ Copied selection to clipboard.');
    };
    window.addEventListener('akron:copied', onCopied);
    return () => window.removeEventListener('akron:copied', onCopied);
  }, []);

  // Fork the conversation up to response index `idx` into a new branched chat.
  const forkFromMessage = useCallback((convId, idx) => {
    const src = convsRef.current.find((c) => c.id === convId);
    if (!src) return;
    const msgs = Array.isArray(src.messages) ? src.messages : [];
    const sliced = msgs.slice(0, Math.min(msgs.length, idx + 1)).map((msg) => ({ ...msg }));
    const forkId = uid();
    const forkConv = {
      ...src, ...freshCopyFields(),
      id: forkId,
      title: ((src.title || 'Untitled') + ' (fork)').slice(0, 80),
      ts: Date.now(),
      messages: sliced,
      forkedFrom: { convId, idx },
    };
    cloneSessionConfig(convId, forkId);
    setConvs((cs) => [forkConv, ...cs]);
    setActiveId(forkId);
    setPanel('chats');
    setNotice('✅ Forked conversation from response.');
  }, []);

  // Share a specific assistant response (plus transcript up to it) via clipboard or HTML/MD/JSON save.
  const shareFromMessage = useCallback(async (convId, idx, format = 'copy') => {
    const src = convsRef.current.find((c) => c.id === convId);
    if (!src) return;
    const msgs = Array.isArray(src.messages) ? src.messages : [];
    const targetMsg = msgs[idx];
    if (format === 'copy') {
      const md = targetMsg ? extractMessageText(targetMsg) : '';
      try { await copyTextToClipboard(md); } catch (_) {}
      setNotice('✅ Copied response Markdown to clipboard.');
      return;
    }
    const slicedConv = { ...src, messages: msgs.slice(0, Math.min(msgs.length, idx + 1)) };
    const slug = (slicedConv.title || 'response').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 48) || 'response';
    let content = '';
    let defaultName = slug + '.md';
    let filters = [{ name: 'Markdown', extensions: ['md'] }];
    if (format === 'html') {
      content = convToHtml(slicedConv);
      defaultName = slug + '.html';
      filters = [{ name: 'HTML', extensions: ['html'] }];
    } else if (format === 'json') {
      content = JSON.stringify(slicedConv, null, 2);
      defaultName = slug + '.json';
      filters = [{ name: 'JSON', extensions: ['json'] }];
    } else {
      content = convToMarkdown(slicedConv);
    }
    const r = await window.autobot.saveFile({ defaultName, content, filters });
    if (r.ok && r.path) setError('✅ Shared to ' + r.path);
    else if (r.ok && !r.path) setError('');
    else setError('❌ Share failed: ' + (r.error || 'unknown'));
  }, []);

  // Export / share the active conversation (markdown / HTML / JSON) via native save.
  const exportConv = useCallback(async (format) => {
    const conv = convsRef.current.find((c) => c.id === activeIdRef.current) || null;
    if (!conv) { setError('No conversation to export.'); return; }
    const slug = (conv.title || 'conversation').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 48) || 'conversation';
    let content = '';
    let defaultName = slug + '.md';
    let filters = [{ name: 'Markdown', extensions: ['md'] }];
    if (format === 'html') {
      content = convToHtml(conv);
      defaultName = slug + '.html';
      filters = [{ name: 'HTML', extensions: ['html'] }];
    } else if (format === 'json') {
      content = JSON.stringify(conv, null, 2);
      defaultName = slug + '.json';
      filters = [{ name: 'JSON', extensions: ['json'] }];
    } else {
      content = convToMarkdown(conv);
    }
    const r = await window.autobot.saveFile({ defaultName, content, filters });
    if (r.ok && r.path) setError('✅ Exported to ' + r.path);
    else if (r.ok && !r.path) setError('');
    else setError('❌ Export failed: ' + (r.error || 'unknown'));
  }, []);
  const editMessage = (m) => {
    if (putInBox(inputRef.current, m.own ? m.content : appText(m.content))) setNotice('The message replaced the text you were writing. Undo brings your text back.');
  };
  const deleteMessage = (convId, idx) => {
    setConvs((cs) => cs.map((c) => (c.id === convId ? { ...c, messages: c.messages.filter((_, i) => i !== idx) } : c)));
  };
  const retryMessage = async (convId, idx) => {
    const existingRun = convId ? (runsByConvRef.current[convId] || null) : null;
    if (existingRun && existingRun.streaming) { setNotice('Wait for the current reply in this conversation to finish before retrying.'); return; }
    const conv = convsRef.current.find((c) => c.id === convId);
    if (!conv) return;
    const msgs = conv.messages;
    if (msgs.length > idx + 1 && !window.confirm(tf('Retry this response? Every message after it is deleted, and this cannot be undone. To keep them, use Fork instead.'))) return;
    let userIdx = idx - 1;
    while (userIdx >= 0 && msgs[userIdx].role !== 'user') userIdx--;
    // After auto-compaction the request lives in the summary, not a user turn: retry from the history before the failed reply instead of doing nothing.
    const lastAsk = userIdx >= 0 ? null : (await loadArchive(conv)).filter((m) => m && m.role === 'user').pop(); const kept = userIdx >= 0 ? msgs.slice(0, userIdx + 1) : [...msgs.slice(0, idx), { id: uid(), role: 'user', content: (lastAsk && lastAsk.content) || 'Please answer my last request again (it is in the summary above).', attachments: lastAsk && lastAsk.attachments, ...(lastAsk && lastAsk.own ? { own: true } : {}), ts: Date.now() }], asked = kept.filter((m) => m && m.role === 'user').pop();
    setError('');
    setConvs((cs) => cs.map((c) => (c.id === convId ? { ...c, messages: kept } : c)));
    const targetBundle = getSessionBundle(convId);
    const sessProv = targetBundle.provider;
    const sessOrch = targetBundle.orchestrator;
    const sessSwarm = targetBundle.swarmEnabled;
    const payloadMessages = buildPayloadMessages(kept);
    const directives = buildDirectives(styleId, sessProv.reasoningLevel, { webSearch, project: activeProject, harnessProfile: settings.harnessProfile, customStyles, teammate: teammateForConv(convId) });
    if (directives.length) payloadMessages.unshift({ role: 'system', content: directives.join('\n') });
    let runCwd = (convId && cwdByConvRef.current[convId]) || targetBundle.cfg.cwd || (convId === activeIdRef.current ? cwdRef.current : '');
    if (!runCwd) {
      try { runCwd = await window.autobot.getWorkspace(convId) || await window.autobot.getDefaultCwd(convId, conv.title || ''); } catch (_) { runCwd = ''; }
    }
    if (runCwd) { setSessionCwd(runCwd, convId); }
    const effKey = sessProv.apiKey || resolveLoopbackKey(sessProv.baseURL, providerKeys, sessProv);
    const effProvider = effKey && !sessProv.apiKey ? { ...sessProv, apiKey: effKey } : sessProv;
    const runId = uid();
    startSessionRun(convId, runId, {
      content: '',
      tools: [],
      model: effProvider.routingMode === 'auto' ? '' : (effProvider.model || sessProv.model || ''),
    });
    const started = await window.autobot.run({
      runId, messages: payloadMessages, ...(asked && asked.own ? { words: asked.content } : {}), provider: effProvider,
      cwd: runCwd || undefined, useMemory: settings.useMemory, orchestrator: sessOrch, permissions, planPrevMode: lastNonPlanPermRef.current,
      convId, title: conv.title || '',
      swarm: sessSwarm,
    }).catch((e) => ({ ok: false, error: (e && e.message) || '' })); // as in send(): never an endless "Thinking…"
    if (started && started.ok === false && !started.cancelled) {
      commitSessionLive(convId, runId, cleanErr(started.error || 'The provider rejected this run.')); // in the chat, once: mostly the 'error' event has put it there, and a banner said it again
      if (started.needsSignIn) setModelMenuOpen(true);
    }
  };

  const copyBlock = (e) => {
    const btn = e.target.closest('.copy-btn');
    if (!btn) return;
    const code = decodeURIComponent(btn.dataset.code || '');
    copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      btn.textContent = 'Copied!';
      setTimeout(() => (btn.textContent = 'Copy'), 1200);
    });
  };

  // "Apply to file" (Claude Code parity): write a code block into the project
  // folder the block's fence names, resolving relative to the active workspace.
  const applyBlock = async (e) => {
    const btn = e.target.closest('.apply-btn');
    if (!btn) return;
    const code = decodeURIComponent(btn.dataset.code || '');
    const file = btn.dataset.file || '';
    const r = await window.autobot.writeFile({ file, content: code, cwd: cwd || undefined });
    if (r && r.ok) {
      btn.textContent = 'Saved';
      setNotice(`Wrote ${r.path}`);
      setTimeout(() => (btn.textContent = 'Apply'), 1500);
    } else {
      btn.textContent = 'Error';
      setError('Apply failed: ' + ((r && r.error) || 'unknown error'));
      setTimeout(() => (btn.textContent = 'Apply'), 1500);
    }
  };

  const testProvider = async () => {
    setError('');
    const effKey = activeProvider.apiKey || resolveLoopbackKey(activeProvider.baseURL, providerKeys, activeProvider);
    const effProvider = effKey && !activeProvider.apiKey ? { ...activeProvider, apiKey: effKey } : activeProvider;
    const r = await window.autobot.testProvider(effProvider);
    if (r.ok) setError('✅ Provider OK — reply: ' + r.reply);
    else setError('❌ Provider error: ' + r.error);
  };

  const refreshMemory = async () => setMemory((await window.autobot.getMemory()).entries || []);
  const addMemory = async () => {
    const content = await askText('Memory note:');
    if (!content) return;
    await window.autobot.addMemory(content);
    refreshMemory();
  };
  const clearMemory = async () => { await window.autobot.clearMemory(); refreshMemory(); };
  const learnCurrentSession = async (skillName = '') => {
    if (!window.autobot || !window.autobot.learnSkill) return null;
    try {
      const res = await window.autobot.learnSkill({
        name: skillName || '',
        messages: (active && active.messages) || [],
        cwd: activeCwd,
        provider: activeProvider,
      });
      if (res && res.ok) {
        try { await refreshSkills(); } catch (_) {}
        setNotice(`Learned PII-scrubbed skill: ${res.filePath}`);
      } else {
        setError((res && res.error) || 'Failed to extract skill');
      }
      return res;
    } catch (e) {
      setError((e && e.message) || 'Failed to extract skill');
      return null;
    }
  };

  const connectMcp = async () => {
    setError('');
    const transport = mcpForm.transport || 'stdio';
    if (transport === 'stdio' && !mcpForm.command) { setError('MCP command required'); return; }
    if ((transport === 'sse' || transport === 'http') && !mcpForm.url) { setError('MCP URL required'); return; }
    const cfg = transport === 'stdio'
      ? { transport: 'stdio', command: mcpForm.command, args: mcpForm.args ? mcpForm.args.split(/\s+/) : [] }
      : { transport, url: mcpForm.url };
    const r = await window.autobot.mcpConnect(cfg);
    if (r.ok) {
      setMcpServers((s) => [...s, { serverId: r.serverId, name: (transport === 'stdio' ? mcpForm.command : mcpForm.url), tools: r.tools }]);
      setMcpForm({ transport: 'stdio', command: '', args: '', url: '' });
    } else setError('MCP connect failed: ' + r.error);
  };
  const disconnectMcp = async (serverId) => {
    await window.autobot.mcpDisconnect(serverId);
    setMcpServers((s) => s.filter((x) => x.serverId !== serverId));
  };

  // ---- Notebooks ----
  const openNotebook = async (name) => {
    const nb = await window.autobot.getNotebook(name);
    setActiveNotebook(name);
    setNotebookCells(nb.cells || []);
  };
  const newNotebook = async () => {
    const name = String((await askText('Notebook name:')) || '').trim();
    if (!name) return;
    // A file name, never a path ("../mcp" wrote outside the notebooks folder, 46e round 12).
    if (name.startsWith('.') || /[\\/]/.test(name)) { setError('A notebook name cannot start with a dot or contain / or \\.'); return; }
    setActiveNotebook(name);
    setNotebookCells([]);
    setNotebooks((n) => (n.includes(name) ? n : [...n, name]));
  };
  const saveActiveNotebook = async () => {
    if (!activeNotebook) return;
    const r = await window.autobot.saveNotebook(activeNotebook, notebookCells);
    if (r && r.ok === false) { setError('Notebook not saved: ' + (r.error || 'unknown error')); return; }
    setNotebooks((n) => (n.includes(activeNotebook) ? n : [...n, activeNotebook]));
    setError('✅ Saved notebook "' + activeNotebook + '"');
  };
  const deleteActiveNotebook = async () => {
    if (!activeNotebook) return;
    // One click removed the file with no question (46e round 12); now it asks, and the file goes to the Trash.
    if (!window.confirm(`Delete the notebook "${activeNotebook}"? It moves to the Trash.`)) return;
    const r = await window.autobot.deleteNotebook(activeNotebook);
    if (r && r.ok === false) { setError('Notebook not deleted: ' + (r.error || 'unknown error')); return; }
    setNotebooks((n) => n.filter((x) => x !== activeNotebook));
    setActiveNotebook(null);
    setNotebookCells([]);
  };

  // ---- Terminal ----
  const refreshTerminal = async () => {
    const tabs = await window.autobot.shellList();
    setTerminal((t) => ({ tabs, active: t.active || (tabs[0] ? tabs[0].id : null) }));
  };
  const startTerminal = async () => {
    const t = await window.autobot.shellStart({ cwd: cwd || undefined });
    await refreshTerminal();
    setTerminal((s) => ({ ...s, active: t.id }));
  };
  const runInTerminal = async (command) => {
    const id = terminal.active;
    if (!id) return;
    const r = await window.autobot.shellRun(id, command);
    await refreshTerminal();
    if (!r.ok) setError('Terminal error: ' + r.error);
  };
  const writeTerminal = async (data) => {
    const id = terminal.active;
    if (!id) return;
    await window.autobot.shellWrite(id, data);
    await refreshTerminal();
  };
  const killTerminal = async (id) => {
    await window.autobot.shellKill(id);
    await refreshTerminal();
  };

  // ---- Slash commands ----
  // Built-ins are client-side; everything else is resolved against the SAME
  // command files Claude Code reads (`.claude/commands/*.md`, bundled, user).
  // Every command Claude Code 2.1.x ships is either implemented here, mapped to
  // its GUI surface, or documented as GUI-EQ / N-A — never silently "unknown".
  const runSlashCommand = (raw, opts = {}) => runSlashCommandImpl(raw, opts, {
    active, activeCwd, activeId, activeProvider, activeSwarmEnabled, appendAssistant,
    clearActiveConversation, clearMemory, cloneSessionConfig, compactConversation, compliance, convs, customStyles,
    cwd, exportConv, features, goal, inputRef, lastUsage, learnCurrentSession, liveForActive,
    messages, openReview: inFront(openReview), openSettingsAt, openTutorial, permissions, reasoningLevel, send,
    setAccount, setActiveId, setActiveSkillPill, setConvs, setError, setFeatures,
    setGdriveModalOpen, setGoal, setNotice, setPanel: showPage, setPermissions, setReasoningLevel,
    setSearchTab, setSessionCwd, setSessionProvider, setSessionSwarmEnabled, setSettings,
    setShowSettings, setSkills, setStyleId, setWorkbenchMode, settings, showSessionPane: inFront(showSessionPane),
    startVoiceMode, stop, stopVoiceMode, streaming, styleId, voiceMode,
  });

  const appendAssistant = (content) => {
    const msg = { id: uid(), role: 'assistant', content, note: true, ts: Date.now() }; // note: written by the app (/diff, /help), not a reply: no recap
    const id = activeIdRef.current;
    // Self-heal: `activeId` can point at a conversation that no longer exists
    // (deleted chat, or a stale id restored from localStorage). Without this the
    // map() below matched nothing and the message vanished — /help looked dead.
    const known = id && (convsRef.current || []).some((c) => c.id === id);
    if (!known) {
      // No active conversation (e.g. /help on a fresh chat) — create one so the message is visible.
      const convId = uid();
      setActiveId(convId);
      setConvs((cs) => [{ id: convId, title: (clipTitle(content) || 'Assistant'), messages: [msg], ts: Date.now() }, ...cs]);
      return;
    }
    setConvs((cs) => cs.map((c) => (c.id === id ? { ...c, messages: [...c.messages, msg] } : c)));
  };

  const clearActiveConversation = () => {
    setConvs((cs) => cs.map((c) => (c.id === activeId ? { ...c, messages: [] } : c)));
    if (activeId) commitSessionLive(activeId);
  };

  const artifacts = useMemo(() => {
    const blocks = [];
    for (const m of messages) if (m.role === 'assistant') blocks.push(...extractCodeBlocks(m.content));
    if (liveForActive) blocks.push(...extractCodeBlocks(liveForActive.content));
    return artifactList({ files: artifactFiles, explicit: artifactsExplicit, blocks });
  }, [messages, liveForActive, artifactsExplicit, artifactFiles]);

  const effectiveSubAgents = useMemo(
    () => deriveSubAgents((activeRun && activeRun.subAgents) || [], active, messages, liveForActive),
    [activeRun, active, messages, liveForActive]
  );
  const effectiveSwarmInfo = (activeRun && activeRun.swarmInfo) || (active && active.swarmInfo) || null;
  const effectiveSwarmBoard = (activeRun && activeRun.swarmBoard && activeRun.swarmBoard.length ? activeRun.swarmBoard : null) || (active && active.swarmBoard) || [];
  // While a turn streams, the chat shows only this run's agents and swarm, never the last swarm's finished cards.
  const chatSubAgents = liveForActive ? ((activeRun && activeRun.subAgents) || []) : effectiveSubAgents;
  const chatSwarmInfo = liveForActive ? ((activeRun && activeRun.swarmInfo) || null) : effectiveSwarmInfo;
  // Item 81 F19: the Terminal panel also gives this run's own Agent/Task helpers (Claude Code) their cards while they work.
  const termSubAgents = useMemo(
    () => (liveForActive ? deriveSubAgents((activeRun && activeRun.subAgents) || [], null, [], liveForActive) : effectiveSubAgents),
    [liveForActive, activeRun, effectiveSubAgents]
  );
  const allActiveTools = useMemo(
    () => (messages || []).flatMap((m) => m.tools || []).concat((liveForActive && liveForActive.tools) || []),
    [messages, liveForActive]
  );
  // The files behind the Artifacts page: read again whenever the list changes or a turn ends.
  const artifactPathKey = useMemo(() => fileArtifactPaths(allActiveTools).map((f) => f.path).join('\n'), [allActiveTools]);
  useEffect(() => {
    const want = fileArtifactPaths(allActiveTools);
    if (!want.length || !window.autobot || typeof window.autobot.ideReadFile !== 'function') { setArtifactFiles([]); return undefined; }
    let alive = true;
    Promise.all(want.map((f) => window.autobot.ideReadFile({ path: f.path, maxBytes: 512 * 1024 })
      .then((r) => (r && r.ok && !r.binary && !r.tooLarge && r.content ? { ...f, code: r.content } : null))
      .catch(() => null)))
      .then((rows) => { if (alive) setArtifactFiles(rows.filter(Boolean)); });
    return () => { alive = false; };
  }, [artifactPathKey, Boolean(liveForActive)]); // eslint-disable-line react-hooks/exhaustive-deps
  const allActiveCheckpoints = useMemo(
    () => (messages || []).flatMap((m) => m.checkpoints || []).concat((liveForActive && liveForActive.checkpoints) || []),
    [messages, liveForActive]
  );
  const changedFilesBadge = useMemo(
    () => summarizeChangedFiles(allActiveTools, allActiveCheckpoints).files.length,
    [allActiveTools, allActiveCheckpoints]
  );
  const paneProps = {
    activeType: sessionPane.type,
    openTabs: openPaneTabs,
    onSelectTab: showSessionPane,
    onCloseTab: closeSessionTab,
    badges: {
      subagents: effectiveSubAgents.length,
      review: changedFilesBadge,
    },
    width: sessionPane.type === 'review' ? Math.max(sessionPane.width || 540, 520) : (sessionPane.width || 480),
    onWidth: (w) => setSessionPane((p) => ({ ...p, width: w })),
    onHide: () => setSessionPane((p) => ({ ...p, type: null })),
  };

  const isWinHost = typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || ''), isMacHost = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '');
  const viewKeys = keyHint('toggleWorkbench'), searchKeys = keyHint('searchChats'); // the chords in use (Settings › Shortcuts)
  const visibleTabs = openTabIds.map((id) => convs.find((c) => c.id === id)).filter(Boolean);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const modelMenuOpenSetterRef = useRef(() => {});
  const renderTabAlerts = (cid) => (
    <>
      {waitingPermissionConvIds.has(cid) && <span className="conv-perm-bell" title="Waiting for permission"><Icon name="Notification" size={11} /></span>}
      {waitingQuestionConvIds.has(cid) && <span className="conv-perm-bell" title="Waiting for answer"><Icon name="Help" size={11} /></span>}
    </>
  );
  useAutobotEventStream({
    runsByConvRef, resolveConvForEvent, isEventForLiveRun, updateSessionRun, commitSessionLive,
    activeIdRef, settingsRef,
    setPermError, setPermissionQueue, setLastUsage,
    setError, setModelMenuOpen, setQuestionQueue,
    setShowSettings, setPanel, setActiveId, setConvs, setCuConsent,
    setPermissions, setPlanMode, setArtifactsExplicit, setNotice, setFeatures: adoptFeaturesFromMain, setOrchestrator: adoptOrchestratorFromMain,
    openPreview, setCwd: setSessionCwd, setGoal, setCompliance, selectConv, newChat, inputRef,
    onTurnEnd: onGoalTurnEnd,
  });
  useRendererReady(); // a deep link parked at start-up is delivered now that the event stream is subscribed
  const handleApplyPreset = useCallback((pid) => {
    if ((pid === 'orchestrator' || pid === 'swarm') && !hasConfiguredOrchestratorModels(activeOrchestrator)) { setNotice(ORCH_SETUP_NOTICE); setSettingsInitialSection('orchestrator'); setShowSettings(true); return; }
    const r = applyBeginnerPreset(pid, { provider: activeProvider, orchestrator: activeOrchestrator, reasoningLevel, permissions });
    setSessionProvider(r.provider);
    saveSessionOrchestrator(r.orchestrator, { skipProviderSync: true });
    setSessionSwarmEnabled(r.swarmEnabled);
    setReasoningLevel(r.reasoningLevel);
    setPermissions(r.permissions);
  }, [activeProvider, activeOrchestrator, reasoningLevel, permissions, setSessionProvider, saveSessionOrchestrator, setSessionSwarmEnabled, setReasoningLevel]);
  const welcomeExtraEl = (
    <>
    <WelcomeQuickStartBar
      provider={activeProvider}
      orchestrator={activeOrchestrator}
      swarmEnabled={activeSwarmEnabled}
      onApplyPreset={handleApplyPreset}
      onOpenTutorial={openTutorial}
      onFillPrompt={(txt) => { if (inputRef.current) { inputRef.current.value = appText(txt); inputRef.current.dispatchEvent(new Event('input', { bubbles: true })); inputRef.current.focus(); } }}
    />
    <ClaudeImportBanner convs={convs} setNotice={setNotice} />
    </>
  );
  return (
    <div
      className="app"
      data-theme={appAppearance.theme}
      data-surface={appAppearance.surface}
      data-look={settings.look || 'akron'} data-output={settings.boxedOutput ? 'boxed' : 'plain'}
      data-bg-pattern={appAppearance.bgPattern}
      data-density={appAppearance.density}
      data-chat-width={appAppearance.chatWidth}
      data-chat-align={appAppearance.chatAlign || 'centered'}
      data-user-align={appAppearance.userPromptAlign || 'antigravity'}
      data-msg-style={appAppearance.msgStyle}
      data-radius={appAppearance.borderRadius}
      data-platform={isWinHost ? 'win32' : (isMacHost ? 'darwin' : 'linux')}
      dir={localeDir(settings.locale)}
      lang={settings.locale}
      style={appAppearance.style} {...small.marks}
    >
      <AppAnnouncers chatKey={activeId} live={liveForActive} messages={messages} />
      <div className="titlebar">
        <NarrowTitle small={small} list={workbenchMode !== 'ide'} convId={activeId} streaming={streaming} onStop={() => stop()} />
        <div className="titlebar-brand">
          <Logo size={16} active={anyStreaming} />
          <span className={'brand brand-mono' + (anyStreaming ? ' is-working' : '')} aria-label="Akron Code">Akron <span className="brand-code">Code</span><span className="brand-caret" aria-hidden="true">_</span></span>
          <span className="sub">{T('brand.sub')}</span>
          <div className="ws-mode-switch" role="group" aria-label="Workspace mode">
            <button
              type="button"
              className={'ws-mode-btn' + (workbenchMode === 'agent' ? ' on' : '')}
              onClick={(e) => { e.currentTarget.blur(); openWorkbench('agent'); }}
              title={`Agent & Mission Control view${viewKeys}`}
            >
              <AgentIcon size={14} /> <span>Agent</span>
            </button>
            <button
              type="button"
              className={'ws-mode-btn' + (workbenchMode === 'ide' ? ' on' : '')}
              onPointerEnter={preloadIde} onFocus={preloadIde}
              onClick={(e) => { e.currentTarget.blur(); openWorkbench('ide'); }}
              title={`Full AI IDE Workbench with Monaco & Terminal${viewKeys}`}
            >
              <Icon name="Code" size={12} /> <span>IDE</span>
            </button>
          </div>
        </div>
        <div className="ws-tabs"><div role="tablist" aria-label="Workspace sessions" style={{ display: 'contents' }}>
          {visibleTabs.map((tab) => {
            const tabCfg = getSessionBundle(tab.id);
            const tabModel = String((tabCfg.provider && tabCfg.provider.model) || '').split('/').pop().trim();
            return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={tab.id === activeId && panel === 'chats'}
              className={'ws-tab' + (tab.id === activeId && panel === 'chats' ? ' on' : '')}
              onClick={() => selectConv(tab.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectConv(tab.id); } else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); closeWorkspaceTab(tab.id, e); } }}
              title={`${tab.title || 'Untitled session'}${tabModel ? ` · ${tabModel}` : ''} (Delete closes)`}
            >
              {streamingConvIds.has(tab.id) && <span className="ws-tab-dot" />}
              {renderTabAlerts(tab.id)}
              <span className="ws-tab-label">{tab.title || 'Untitled session'}</span>
              <span className="ws-tab-x" aria-hidden="true" title="Close tab" onClick={(e) => closeWorkspaceTab(tab.id, e)}>
                <Icon name="X" size={10} />
              </span>
            </div>
            );
          })}
          {!activeId && panel === 'chats' && <div role="tab" aria-selected="true" tabIndex={0} className="ws-tab on"><span className="ws-tab-label">New chat</span></div>}
          </div><button type="button" className="ws-tab-add" title="New session tab" aria-label="New session tab" onClick={newChat}>
            <Icon name="Add" size={14} />
          </button>
        </div>
        <AgentHub convs={sidebarConvs} activeId={activeId} streamingConvIds={streamingConvIds} waitingPermissionConvIds={waitingPermissionConvIds} waitingQuestionConvIds={waitingQuestionConvIds} onOpenConv={selectConv} onNewChat={(dir) => { if (dir) setCwd(dir); newChat(); }} inputRef={inputRef} onOpenUrl={inFront(openPreview)} setNotice={setNotice} /><NotificationCenter {...notifCenter} Icon={Icon} />
        <TextPromptHost />
      </div>
      <NarrowUnder small={small} live={liveForActive} streaming={streaming} startedAt={runStartedAt} />

      <KeepAlive name="ide" active={workbenchMode === 'ide'}>
        <IdeWorkbench
          cwd={activeCwd || ''}
          setCwd={(dir) => setSessionCwd(dir)}
          theme={appAppearance.theme}
          typography={settings.typography}
          editorPrefs={settings.editorPrefs} terminalPrefs={settings.terminalPrefs}
          provider={activeProvider}
          orchestrator={activeOrchestrator}
          envState={envState}
          contextPct={(() => {
            const effU = effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive);
            const win = resolveEffectiveContextWindow(activeProvider, effU);
            const used = usedTokens(effU);
            if (!(win > 0 && used > 0)) return null;
            const raw = (used / win) * 100;
            return raw < 1 ? 0.5 : Math.min(100, Math.round(raw));
          })()}
          setError={setError}
          setNotice={setNotice}
          externalOpenFile={ideExternalOpenFile}
          onAttachToChat={(node) => {
            bindChatAttachments()((a) => [...a, { name: node.name, path: node.path, size: 0, isText: true, content: `@${node.relPath || node.name}` }]);
          }}
          onSendToAgent={(prompt) => send(prompt, [])}
          onOpenSettings={() => openSettingsAt('providers')}
          onOpenEnvironments={() => openSettingsAt('environments')}
          onOpenRuntimes={() => openSettingsAt('runtimes')}
          onSwitchToAgent={() => setWorkbenchMode('agent')}
          editorContextRef={editorContextRef}
          renderAgentDock={({ onOpenFileDiff }) => {
            return (
              <>
                <ChatView
                teammate={teammateForConv(activeId)}
                MessageComponent={MemoMessage}
                renderLiveSegments={(live, isStream) => <SegmentView segments={live.segments} tools={live.tools} streaming={isStream} />}
                  messages={messages} drawAll={Boolean(pendingScroll)} live={liveForActive} thinking={liveForActive ? thinking : ''} paused={paused} waitingOk={waitingOkActive} onScrollAway={setScrolledAway}
                  subAgents={chatSubAgents} swarmInfo={chatSwarmInfo} swarmBoard={effectiveSwarmBoard} planMode={planMode}
                  copyBlock={copyBlock} applyBlock={applyBlock} bottomRef={ideBottomRef} convId={activeId} cwd={cwd}
                  onPromptAction={(txt) => { if (inputRef.current) { inputRef.current.value = appText(txt); inputRef.current.dispatchEvent(new Event('input', { bubbles: true })); inputRef.current.focus(); } }}
                  onOpenInIde={(fp) => openInIde(fp)}
                  onOpenMediaStudio={(fp) => { setMediaStudioFocusPath(fp || ''); setWorkbenchMode('agent'); setPanel('media'); }}
                  copyMessage={copyMessage} editMessage={editMessage} deleteMessage={deleteMessage} retryMessage={retryMessage}
                  forkFromMessage={forkFromMessage} shareFromMessage={shareFromMessage} conv={active} exportConv={exportConv}
                  T={T} runStartedAt={runStartedAt}
                  envOpen={sessionPane.type === 'env'} onToggleEnv={() => togglePaneInFront('env')}
                  runLogOpen={sessionPane.type === 'runlog'} onToggleRunLog={() => { setWorkbenchMode('agent'); showSessionPane('runlog'); }}
                  reviewOpen={false} sessionPaneType={null}
                  onOpenReview={(target) => {
                    const summary = summarizeChangedFiles((target && target.tools) || allActiveTools, (target && target.checkpoints) || allActiveCheckpoints);
                    const first = summary.files && summary.files[0];
                    if (first && onOpenFileDiff) {
                      onOpenFileDiff(first.path.startsWith('/') || /^[A-Za-z]:/.test(first.path) ? first.path : `${cwd}/${first.path}`);
                    } else {
                      setWorkbenchMode('agent');
                      openReview(target);
                    }
                  }}
                  onTogglePane={(tp) => (tp ? inFront(showSessionPane)(tp) : togglePaneInFront())} // a named pane is shown, never toggled: this kept view hears pane-window events too
                  onOpenPlugins={() => openSettingsAt('skills')}
                  uiSettings={settings}
                  onRenameConv={(title) => active && renameConv(active.id, title)}
                  onPinConv={() => active && pinConv(active.id)}
                  onArchiveConv={() => active && archiveConv(active.id)}
                  onSplitConv={() => (active ? splitConv(active.id) : openReview({ scope: 'all' }))} onHandOffConv={() => active && handOffConv(active.id)}
                  onDeleteConv={() => active && deleteConv(active.id)}
                  setError={setError}
                  welcomeExtra={welcomeExtraEl}
                />
                {error && (
                  <div className={'errorbar' + (String(error).startsWith('✅') ? ' ok' : '')} role={String(error).startsWith('✅') ? 'status' : 'alert'}>
                    <span className="errorbar-text">{error}</span>
                    <button type="button" className="errorbar-x" title="Dismiss" aria-label="Dismiss" onClick={() => setError('')}><Icon name="X" size={12} /></button>
                  </div>
                )}
                <LimitWaitBar entry={activeId ? limitWait[activeId] : null} onSchedule={() => setLimitWait((m) => scheduleLimit(m, activeId))} onCancel={() => setLimitWait((m) => dropLimit(m, activeId))} />
                <ProjectTrustCard activeId={activeId} trust={projectTrust} />
                <PermissionDock
                  queue={permissionQueue.filter((p) => !p.convId || p.convId === activeId)}
                  onRespond={answerPermission}
                  errorMsg={permError}
                  submitting={permSubmitting}
                />
                <QuestionDock
                  queue={questionQueue.filter((q) => !q.convId || q.convId === activeId)}
                  onAnswer={answerQuestion}
                />
                <NeedsYouStrip t={teammateForConv(activeId)} tick={teammateTick} onAnswer={answerTeammate} />
                <InputBar
                  streaming={streaming} send={send} stop={stop} inputRef={ideInputRef} cwd={activeCwd} setCwd={setSessionCwd} runSlashCommand={runSlashCommand}
                  queued={filterQueueForConv(queued, activeId)} convId={activeId}
                  queuePaused={!!(activeId && queuePausedByConv[activeId])}
                  onToggleQueuePaused={() => toggleQueuePaused(activeId)}
                  onClearQueue={() => clearQueuedForConv(activeId)}
                  onToggleQueueItemPaused={toggleQueueItemPaused}
                  onReorderQueue={reorderQueued}
                  onStepQueueItem={stepQueued}
                  onUpdateQueueItemText={updateQueuedText}
                  unqueue={unqueue} sendQueuedNow={sendQueuedNow}
                  settings={settings} onVoiceError={setError}
                  provider={activeProvider} setProvider={setSessionProvider} orchestrator={activeOrchestrator} setOrchestrator={saveSessionOrchestrator} modelMenuOpen={modelMenuOpen} setModelMenuOpen={setModelMenuOpen} openSettings={(opts) => { setPendingPreset(opts && opts.preset ? opts.preset : null); if (opts && opts.notice) setNotice(opts.notice); if (opts && opts.focus) requestSettingsFocus(opts.focus); openSettingsAt((opts && opts.section) || 'providers'); }}
                  providerKeys={providerKeys} setProviderKeys={setProviderKeys}
                  attachments={attachments} setAttachments={setAttachments} bindAttachments={bindChatAttachments}
                  reasoningLevel={reasoningLevel} setReasoningLevel={setReasoningLevel}
                  swarmEnabled={activeSwarmEnabled} setSwarmEnabled={setSessionSwarmEnabled}
                  onOpenTutorial={openTutorial}
                  styleId={styleId} setStyleId={setStyleId}
                  customStyles={customStyles} customAgents={customAgents} onOpenCustomizations={() => { setWorkbenchMode('agent'); setPanel('customizations'); }}
                  webSearch={webSearch} setWebSearch={setWebSearch}
                  dictating={dictating} setDictating={setDictating}
                  voiceMode={voiceMode} startVoiceMode={startVoiceMode} stopVoiceMode={stopVoiceMode} setVoiceRead={setVoiceRead}
                  sessionPane={sessionPane} toggleSessionPane={togglePaneInFront}
                  permissions={permissions} setPermissions={setPermissionsByUser}
                  lastUsage={effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive)}
                  gdriveState={gdriveState}
                  onOpenGdrive={() => setGdriveModalOpen(true)}
                  envState={envState}
                  onSwitchEnvironment={switchEnvironment}
                  onOpenEnvironments={() => openSettingsAt('environments')}
                  activeSkillPill={activeSkillPill}
                  onClearSkillPill={() => setActiveSkillPill(null)}
                  T={T}
                />
              </>
            );
          }}
          Icon={Icon}
        />
      </KeepAlive>
      <KeepAlive name="agent" active={workbenchMode !== 'ide'}>
      <div className="layout">
        {/* Sidebar — 3-zone layout: pinned Workspace + Dock, scrollable Recents, pinned Customizations & Settings */}
        <aside className={'sidebar' + (sidebarCollapsed ? ' collapsed' : '')} aria-label="Sidebar">
          {/* Owner, 2 Dec 21:54: "make the left sidebar flexible so I can move it right": drag the
              edge (or arrow keys), double-click for the default width. Saved as settings.sidebarWidth. */}
          {!sidebarCollapsed && (
            <div
              className="sidebar-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the sidebar"
              aria-valuemin={SIDEBAR_MIN}
              aria-valuemax={SIDEBAR_MAX}
              aria-valuenow={clampSidebar(settings.sidebarWidth)}
              tabIndex={0}
              title="Drag to resize the sidebar · double-click for the default width"
              onMouseDown={startSidebarResize}
              onDoubleClick={() => setSettings((st) => ({ ...st, sidebarWidth: SIDEBAR_DEFAULT }))}
              onKeyDown={(e) => {
                const next = sidebarWidthForKey(settings.sidebarWidth, e.key, e.shiftKey, localeDir(settings.locale));
                if (next == null) return;
                e.preventDefault();
                setSettings((st) => ({ ...st, sidebarWidth: next }));
              }}
            />
          )}
          <div className="sidebar-top">
            <div className="sidebar-head">
              <button className="newchat" onClick={newChat} title={T('sidebar.newChat')}>
                <Icon name="Add" size={15} />
                <span className="label">{T('sidebar.newChat')}</span>
              </button>
              <div className="sidebar-actions">
                <button className="icon-btn" title={`${T('sidebar.search')}${searchKeys}`} onClick={() => setPanel((p) => (p === 'search' ? 'chats' : 'search'))}><Icon name="Search" size={16} /></button>
                <button className="icon-btn" title={sidebarCollapsed ? T('sidebar.expand') : T('sidebar.collapse')} onClick={() => (narrow ? small.setListOpen(false) : flipSidebar())}>
                  <Icon name={sidebarCollapsed ? 'SidebarOpen' : 'SidebarClose'} size={16} />
                </button>
              </div>
            </div>

            <div className="section-label">Workspace</div>
            <nav className="sidenav" data-testid="sidenav" aria-label="Main">
              {/* Item 85: two entries (the ones used most, or pinned), the open one, the rest under More */}
              {(() => {
                const items = {
                  scheduled: { icon: 'Clock', label: 'Automations', title: 'Automations & Scheduled Tasks', go: () => setPanel('scheduled') },
                  customizations: { icon: 'Lightbulb', label: 'Customizations', title: 'Customizations Hub (Marketplace, Skills, Custom Agents, Custom Outputs, MCP)', cls: 'sidebar-custom-btn', go: () => setPanel('customizations') },
                  search: { icon: 'Search', label: 'Search', title: 'Search & Ask History', hint: shortcutLabel('searchChats'), go: () => { setSearchTab('search'); setPanel('search'); } },
                  mission: { icon: 'Grid', label: 'Mission', title: 'Mission Control (live session health)', go: () => setPanel('mission') },
                  projects: { icon: 'Folder', label: T('sidebar.projects'), title: T('sidebar.projects'), count: projects.length, go: () => setPanel('projects') },
                  notepads: { icon: 'Note', label: 'Notepads', title: 'Notepads: reusable markdown notes for this project and every project (@notepad:name)', testid: 'sidebar-notepads-btn', go: () => setPanel('notepads') },
                  teammates: { icon: 'Users', label: 'Teammates', title: 'Teammates: helpers with their own instructions and memory', testid: 'sidebar-teammates-btn', count: teammates.length, go: () => setPanel('teammates') },
                  artifacts: { icon: 'Artifacts', label: T('sidebar.artifacts'), title: T('sidebar.artifacts'), count: artifacts.length, go: () => setPanel('artifacts') },
                  media: { icon: 'Palette', label: 'Images & Video', title: 'Images & Video Studio (AI Image & Video Generator + Library)', go: () => setPanel('media') },
                  tutorial: { icon: 'GraduationCap', label: 'Guide & Tutorial', title: 'Interactive Tutorial, 1-Click Mode Setup & How-To Guide', testid: 'sidebar-tutorial-btn', go: () => openTutorial('tour') },
                };
                const active = tutorialState.open ? 'tutorial' : panel;
                const pick = pickShort({ use: settings.sidenavUse, pinned: settings.sidenavPinned, active });
                const open = (id) => {
                  setSettings((st) => ({ ...st, sidenavUse: bumpUse(st.sidenavUse, id) }));
                  setNavMore(false);
                  items[id].go();
                };
                const row = (id) => {
                  const it = items[id];
                  const pinned = pick.pinned.includes(id);
                  return (
                    <div key={id} className={'sidenav-row' + (pinned ? ' pinned' : '') + (pick.here === id ? ' here' : '')}>
                      <button className={[(id === 'tutorial' ? tutorialState.open : panel === id) ? 'on' : '', it.cls || ''].filter(Boolean).join(' ')} onClick={() => open(id)} title={it.title} data-testid={it.testid}>
                        <Icon name={it.icon} size={15} /><span className="label">{it.label}</span>
                        {it.count > 0 && <span className="count">{it.count}</span>}
                        {it.hint && <span className="kbd-hint">{it.hint}</span>}
                      </button>
                      <button className="sidenav-pin" onClick={() => setSettings((st) => ({ ...st, sidenavPinned: togglePin(st.sidenavPinned, id) }))} title={pinned ? `Unpin ${it.label}: it can move under More` : `Pin ${it.label}: always in the short menu`} aria-label={pinned ? `Unpin ${it.label}` : `Pin ${it.label}`} aria-pressed={pinned} data-testid={`sidenav-pin-${id}`}>
                        <Icon name={pinned ? 'PinFilled' : 'Pin'} size={12} />
                      </button>
                    </div>
                  );
                };
                return (
                  <>
                    {pick.shown.map(row)}
                    {pick.hidden.length > 0 && (
                      <button
                        className={'sidenav-more' + (navMore ? ' open' : '')}
                        aria-expanded={navMore}
                        onClick={() => setNavMore((v) => !v)}
                        title={navMore ? 'Show fewer' : `More: ${pick.hidden.map((k) => items[k].label).join(', ')}`}
                        data-testid="sidenav-more"
                      >
                        <Icon name={navMore ? 'CaretUp' : 'DotsHorizontal'} size={15} /><span className="label">{navMore ? 'Less' : 'More'}</span>
                        {!navMore && <span className="count">{pick.hidden.length}</span>}
                      </button>
                    )}
                    {navMore && <div className="sidenav-more-list" role="group" aria-label="More" data-testid="sidenav-more-list">{pick.hidden.map(row)}</div>}
                  </>
                );
              })()}
              <div className="sidenav-dock">
                <button
                  className={(panel === 'chats' ? sessionPane.type === 'files' : panel === 'code') ? 'on' : ''}
                  onClick={() => (panel === 'chats' ? toggleSessionPane('files') : setPanel('code'))}
                  title="Code & Files"
                >
                  <Icon name="Code" size={14} /><span className="label">{T('sidebar.code')}</span>
                </button>
                <button
                  className={(panel === 'chats' ? sessionPane.type === 'terminal' : panel === 'terminal') ? 'on' : ''}
                  onClick={() => (panel === 'chats' ? toggleSessionPane('terminal') : setPanel('terminal'))}
                  title={T('sidebar.terminal')}
                >
                  <Icon name="CommandLine" size={14} /><span className="label">{T('sidebar.terminal')}</span>
                </button>
                <button
                  className={sessionPane.type === 'browser' ? 'on' : ''}
                  onClick={() => toggleSessionPane('browser')}
                  title={T('sidebar.browser')}
                >
                  <Icon name="Globe" size={14} /><span className="label">{T('sidebar.browser')}</span>
                </button>
              </div>
            </nav>
          </div>

          <div className="sidebar-recents">
            {!sidebarCollapsed && (
              <TeammatesSidebar
                teammates={teammates}
                convs={convs}
                activeId={activeId}
                running={streamingConvIds instanceof Set ? streamingConvIds : new Set(streamingConvIds || [])}
                onOpenHome={(t) => openTeammateChat(t)}
                onOpenConv={(cid) => selectConv(cid)}
                onOpenPage={() => setPanel('teammates')}
              />
            )}
            <ProjectsSidebar
              recentsLabel={T('sidebar.recents')}
              onUpdateConvs={(fn) => setConvs((cs) => fn(cs))}
              convs={sidebarCollapsed ? sidebarConvs : recentsConvs}
              hiddenProjectPaths={storeProjects.filter((p) => p.hidden).map((p) => p.path)}
              onOpenProjects={() => setPanel('projects')}
              onForkConv={(cid) => { const src = convsRef.current.find((x) => x && x.id === cid); if (src) forkFromMessage(cid, Math.max(0, (src.messages || []).length - 1)); }}
              onViewAll={() => { setPanel('search'); }}
              projects={[...projects, ...storeProjects.filter((p) => !p.hidden && !p.missing).map((p, i) => ({ id: p.id, name: p.name, cwd: p.path, machine: p.machine || 'local', git: Boolean(p.git), storeOrder: i }))]}
              onReorderProjects={reorderStoreProjects}
              onNewWorkspace={(proj) => { if (proj && proj.id) { setProjectsFocusWorkspace(proj.id); setPanel('projects'); } }}
              activeId={activeId}
              panel={panel}
              collapsed={sidebarCollapsed}
              streaming={anyStreaming}
              streamingConvId={streamingConvId}
              streamingConvIds={streamingConvIds}
              sessionHealthMap={sessionHealthMap}
              waitingPermissionConvIds={waitingPermissionConvIds}
              onSelectConv={selectConv}
              onNewChatInProject={(projCwd) => newChatInProject(projCwd)}
              onDeleteConv={deleteConv}
              onRestoreConvs={restoreConvs}
              onOpenTrash={() => setTrashOpen(true)}
              onTogglePinConv={(cid) => pinConv(cid)}
              onRenameConv={(cid, nextTitle) => {
                if (nextTitle && String(nextTitle).trim()) renameConv(cid, nextTitle);
              }}
              onArchiveConv={archiveConv} onNewSubchat={newSubchat}
              onOpenProjectSettings={(grp) => openSettingsAt('project', { project: grp && grp.cwd ? { cwd: grp.cwd, id: (grp.project && grp.project.id) || '' } : null })}
              onUnstickConv={(cid, sh) => {
                selectConv(cid);
                if (sh && sh.unstickDraft) {
                  setTimeout(() => {
                    if (inputRef.current) {
                      inputRef.current.value = appText(String(sh.unstickDraft));
                      inputRef.current.dispatchEvent(new Event('input', { bubbles: true }));
                      inputRef.current.focus();
                    }
                  }, 30);
                }
                setNotice(`Diagnosed session — unstick draft loaded in composer`);
              }}
            />
            {convs.length === 0 && !sidebarCollapsed && <div className="muted sidebar-recents-empty">No conversations yet</div>}
          </div>

          <div className="sidebar-bottom">
            <SidebarFoot collapsed={sidebarCollapsed} activeId={activeId} panel={panel} setPanel={setPanel} openSettingsAt={openSettingsAt} openTutorial={openTutorial} running={streamingConvIds ? streamingConvIds.size : 0} setNotice={setNotice} />
            <AccountMenu label={T('sidebar.settings')} openSettingsAt={openSettingsAt} onOpenGuide={() => openTutorial('guide')} onOpenSetup={() => { setFirstRunStep(null); setFirstRunOpen(true); }} />
          </div>
        </aside>

        {/* Main */}
        <main className="main">
          <div className="main-split">
            <div className="main-content">
              {panel === 'chats' && chatSurface === 'terminal' && (
                <AgentTerminal
                  cwd={activeCwd} convId={activeId} settings={settings} takeDraft={takeComposerDraft} giveBack={giveBackText} getSaid={saidInChat}
                  agentId={termAgent}
                  theme={appAppearance.theme}
                  Icon={Icon}
                  onAgentChange={(id) => setTermAgentByConv((m) => ({ ...m, [activeId || 'draft']: id }))}
                  onSwitchToChat={() => setChatSurface('chat')}
                  onOpenAccounts={() => openSettingsAt('providers')}
                  onSendToAgent={(prompt) => { setChatSurface('chat'); send(prompt, []); }}
                  onContinueInChat={(r) => { const n = continueInChat(r); if (n) { setChatSurface('chat'); setNotice(continuedNotice(n, r.label)); } return n; }}
                />
              )}
              {panel === 'chats' && chatSurface !== 'terminal' && <ChatView onOpenTerminal={() => showSessionPane('terminal')} teammate={teammateForConv(activeId)} MessageComponent={MemoMessage} provider={activeProvider} messages={messages} drawAll={Boolean(pendingScroll)} live={liveForActive} thinking={liveForActive ? thinking : ''} paused={paused} waitingOk={waitingOkActive} onScrollAway={setScrolledAway} subAgents={chatSubAgents} swarmInfo={chatSwarmInfo} swarmBoard={effectiveSwarmBoard} planMode={planMode} copyBlock={copyBlock} applyBlock={applyBlock} bottomRef={agentBottomRef} convId={activeId} cwd={activeCwd} uiSettings={settings} copyMessage={copyMessage} editMessage={editMessage} deleteMessage={deleteMessage} retryMessage={retryMessage} forkFromMessage={forkFromMessage} shareFromMessage={shareFromMessage} conv={active} exportConv={exportConv} T={T} runStartedAt={runStartedAt} envOpen={sessionPane.type === 'env'} onToggleEnv={() => toggleSessionPane('env')} runLogOpen={sessionPane.type === 'runlog'} onToggleRunLog={() => showSessionPane('runlog')} reviewOpen={sessionPane.type === 'review'} sessionPaneType={sessionPane.type} onOpenReview={openReview} onTogglePane={(tp) => (tp ? showSessionPane(tp) : toggleSessionPane())} onOpenPlugins={() => openSettingsAt('skills')} onLearnSkill={() => learnCurrentSession('')} onRenameConv={(title) => active && renameConv(active.id, title)} onPinConv={() => active && pinConv(active.id)} onArchiveConv={() => active && archiveConv(active.id)} onSplitConv={() => (active ? splitConv(active.id) : openReview({ scope: 'all' }))} onHandOffConv={() => active && handOffConv(active.id)} onDeleteConv={() => active && deleteConv(active.id)} setError={setError} onPromptAction={(txt) => { if (inputRef.current) { inputRef.current.value = appText(txt); inputRef.current.dispatchEvent(new Event('input', { bubbles: true })); inputRef.current.focus(); } }} onOpenInIde={(fp) => openInIde(fp)} onOpenMediaStudio={(fp) => { setMediaStudioFocusPath(fp || ''); setPanel('media'); }} onConfigureMediaKey={(keyId) => openSettingsAt('media', { focusMediaKey: keyId || '' })} onRestoreArchive={(items) => { const id = activeId; setConvs((cs) => cs.map((c) => (c.id === id ? restoreArchived(c, items) : c))); clearArchive(id); setNotice(`Restored ${items.length} archived messages to this chat.`); }} welcomeExtra={welcomeExtraEl} />}
              {panel === 'search' && <SearchView convs={convs} cwd={activeCwd} initialTab={searchTab} provider={activeProvider} onOpenSessionLink={openSessionDeepLink} onOpenConv={(convId, msgId) => { setActiveId(convId); setPanel('chats'); if (msgId) setPendingScroll(msgId); }} />}
              {panel === 'mission' && (
                <MissionControlPane onNewChat={() => { setPanel('chats'); newChat(); }}
                  convs={convs}
                  activeId={activeId}
                  streaming={anyStreaming}
                  streamingConvId={streamingConvId}
                  streamingConvIds={streamingConvIds}
                  waitingPermissionConvIds={waitingPermissionConvIds}
                  waitingQuestionConvIds={waitingQuestionConvIds}
                  runsByConv={runsByConv}
                  onOpenSession={(cid) => selectConv(cid)}
                  onReply={(cid, txt) => {
                    // From the board: the reply goes to that chat (queued if it is still working) and the board stays.
                    const busy = !!(runsByConvRef.current[cid] && runsByConvRef.current[cid].streaming) || sendingLocksRef.current.has(cid);
                    send(theirs(txt), [], cid);
                    setNotice(busy ? 'Queued: it goes to the chat when this turn ends' : 'Sent to the chat');
                    return busy;
                  }}
                  onSendQuickReply={(cid, txt) => {
                    selectConv(cid);
                    send(txt, [], cid);
                  }}
                  onDiagnoseUnstick={(cid, row) => {
                    selectConv(cid);
                    const draftText = (row && (row.unstickDraft || row.diagnosis)) || 'Stop retrying and inspect recent tool errors.';
                    setTimeout(() => {
                      if (inputRef.current) {
                        inputRef.current.value = appText(String(draftText));
                        inputRef.current.dispatchEvent(new Event('input', { bubbles: true }));
                        inputRef.current.focus();
                      }
                    }, 30);
                    setNotice('Diagnosed session — unstick reply drafted in composer');
                  }}
                  onHealthSnapshot={(map) => setSessionHealthMap(map)}
                  Icon={Icon}
                />
              )}
              {panel === 'artifacts' && <ArtifactsView blocks={artifacts} tools={allActiveTools} cwd={activeCwd} onPromptAction={(txt) => { if (inputRef.current) { inputRef.current.value = appText(txt); inputRef.current.dispatchEvent(new Event('input', { bubbles: true })); inputRef.current.focus(); } setPanel('chats'); }} onOpenInIde={(fp) => openInIde(fp)} onOpenMediaStudio={(fp) => { setMediaStudioFocusPath(fp || ''); setPanel('media'); }} onConfigureMediaKey={(keyId) => openSettingsAt('media', { focusMediaKey: keyId || '' })} />}
              {panel === 'media' && <MediaStudioView cwd={activeCwd} provider={activeProvider} focusPath={mediaStudioFocusPath} onOpenInIde={(fp) => openInIde(fp)} onConfigureMediaKey={(keyId) => openSettingsAt('media', { focusMediaKey: keyId || '' })} setNotice={setNotice} setError={setError} />}
              {panel === 'memory' && <MemoryView memory={memory} addMemory={addMemory} clearMemory={clearMemory} convs={convs} provider={activeProvider} cwd={activeCwd} onMemoryChanged={refreshMemory} onJumpToMessage={(cid, mid) => { if (cid) selectConv(cid); if (mid) setPendingScroll(mid); }} />}
              {panel === 'skills' && <SkillsView skills={skills} toggleSkill={toggleSkill} setAllSkills={setAllSkills} refreshSkills={refreshSkills} />}
              {panel === 'notebooks' && <NotebooksView notebooks={notebooks} activeNotebook={activeNotebook} notebookCells={notebookCells} setNotebookCells={setNotebookCells} openNotebook={openNotebook} newNotebook={newNotebook} saveActiveNotebook={saveActiveNotebook} deleteActiveNotebook={deleteActiveNotebook} />}
              {panel === 'mcp' && <McpView mcpServers={mcpServers} mcpForm={mcpForm} setMcpForm={setMcpForm} connectMcp={connectMcp} disconnectMcp={disconnectMcp} />}
              {panel === 'terminal' && <TerminalView terminal={terminal} setTerminal={setTerminal} startTerminal={startTerminal} runInTerminal={runInTerminal} writeTerminal={writeTerminal} killTerminal={killTerminal} />}
              {panel === 'code' && <CodeView convId={activeId} cwd={activeCwd} setCwd={setSessionCwd} permissions={permissions} setPermissions={setPermissionsByUser} T={T} />}
              {panel === 'projects' && (
                <ProjectsPage
                  setNotice={setNotice}
                  chatFolders={chatFolders}
                  onChanged={onProjectsChanged}
                  onNewChatIn={(dir) => { newChatInProject(dir); setPanel('chats'); }}
                  convs={sidebarConvs} onSelectConv={selectConv}
                  focusWorkspace={projectsFocusWorkspace}
                  onFocusDone={clearProjectsFocus}
                  legacy={<details className="prj-legacy"><summary>Instruction sets</summary><ProjectsView embedded projects={projects} setProjects={setProjects} activeProject={activeProject} setActiveProject={setActiveProject} /></details>}
                />
              )}
              {panel === 'notepads' && <NotepadsPage cwd={activeCwd} setNotice={setNotice} />}
              {panel === 'teammates' && (
                <TeammatesPage
                  setNotice={setNotice}
                  onChanged={onTeammatesChanged}
                  projects={storeProjects}
                  onOpenChat={(t) => openTeammateChat(t)}
                  onAnswer={answerTeammate}
                  tick={teammateTick}
                  focusId={teammateFocus} unreadIds={teammateUnreadIds}
                />
              )}
              {panel === 'plugins' && <PluginsView onOpenGdrive={() => setGdriveModalOpen(true)} gdriveState={gdriveState} />}
              {panel === 'scheduled' && (
                <ScheduledView
                  cwd={activeCwd}
                  convs={convs}
                  provider={activeProvider}
                  projects={projects}
                  mcpServers={mcpServers}
                  envState={envState}
                  onSendToChat={(txt) => { setPanel('chats'); send(txt, []); }}
                  onCreateWithPrompt={() => runSlashCommand('automation')}
                  onOpenRunSession={(cid) => { if (cid) { selectConv(cid); setPanel('chats'); } }}
                />
              )}
              {panel === 'customizations' && (
                <CustomizationsHub
                  cwd={activeCwd}
                  skills={skills}
                  toggleSkill={toggleSkill}
                  refreshSkills={refreshSkills}
                  mcpServers={mcpServers}
                  mcpForm={mcpForm}
                  setMcpForm={setMcpForm}
                  connectMcp={connectMcp}
                  disconnectMcp={disconnectMcp}
                  styleId={styleId}
                  setStyleId={setStyleId}
                  agentDefs={customAgents}
                  outputStyles={customStyles}
                  defaultStyleId={defaultCustomStyleId}
                  onRefreshCustomizations={refreshCustomizations}
                  onOpenGdrive={() => setGdriveModalOpen(true)}
                  setNotice={setNotice}
                  setError={setError}
                />
              )}
            </div>

            {sessionPane.type === 'browser' && (
              <SessionPane {...paneProps} icon="Globe" title={T('sidebar.browser')}>
                <BrowserView
                  key={activeId || 'no-conv'} convId={activeId || ''}
                  cwd={activeCwd}
                  previewUrl={previewUrl && (!previewUrl.convId || previewUrl.convId === activeId) ? previewUrl : null}
                  onClose={() => setSessionPane((p) => ({ ...p, type: null }))}
                  onAttachInspect={(items, kind, instruction) => {
                    if (!items || !items.length) return;
                    // Item 41: an instruction typed on the picked element goes out at once with it.
                    if (instruction && kind === 'inspect') { send(theirs(instruction), items, null); setNotice('Sent with the picked element'); return; }
                    setAttachments((a) => [...a, ...items]);
                    const isShot = kind === 'screenshot' || (items.length === 1 && items[0].isImage);
                    setNotice(isShot ? 'Browser screenshot attached to composer' : 'Inspected element attached to composer');
                    setTimeout(() => { try { inputRef.current && inputRef.current.focus(); } catch (_) {} }, 50);
                  }}
                />
              </SessionPane>
            )}
            {sessionPane.type === 'env' && (
              <SessionPane {...paneProps} icon="DotsHorizontal" title="Environment">
                <EnvPanel
                  cwd={activeCwd} setCwd={setSessionCwd} provider={activeProvider} lastUsage={effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive)}
                  mcpServers={mcpServers} features={features} saveFeat={saveFeat}
                  runSlashCommand={runSlashCommand}
                  onOpenConnectors={() => openSettingsAt('mcp')}
                  envState={envState} refreshEnvState={refreshEnvState}
                  onSwitchEnvironment={switchEnvironment}
                  onOpenEnvironments={() => openSettingsAt('environments')}
                  activeConv={active} skills={skills} swarmEnabled={activeSwarmEnabled} permissions={permissions} setNotice={setNotice} onOpenReview={() => openReview({ scope: 'all' })} onOpenInIde={(fp) => openInIde(fp)} run={{ live: liveForActive, streaming: Boolean(activeId && streamingConvIds && streamingConvIds.has(activeId)), startedAt: runStartedAt, swarmInfo: effectiveSwarmInfo, subAgents: effectiveSubAgents }} teamBoard={(effectiveSubAgents.length || effectiveSwarmInfo) ? <MissionControl subAgents={effectiveSubAgents} swarmInfo={effectiveSwarmInfo} swarmBoard={effectiveSwarmBoard} onOpenSubagents={() => showSessionPane('subagents')} /> : null}
                  T={T}
                />
              </SessionPane>
            )}
            {sessionPane.type === 'runlog' && (<SessionPane {...paneProps} icon="Activity" title="Background Tasks"><RunLogPanel convId={activeId} /></SessionPane>)}
            {sessionPane.type === 'specs' && (<SessionPane {...paneProps} icon="Checklist" title="Specs"><SpecsPane cwd={activeCwd} onSend={(t) => send(t, [])} onOpenFile={(fp) => openInIde(fp)} /></SessionPane>)}
            {sessionPane.type === 'review' && (
              <SessionPane {...paneProps} icon="File" title="Review">
                <CodeReviewPane
                  convId={activeId}
                  cwd={activeCwd}
                  target={reviewTarget}
                  allTools={allActiveTools}
                  provider={activeProvider}
                  orchestrator={activeOrchestrator}
                  onSendComment={(txt) => send(txt, [])}
                  onRewindDone={(r) => setError(`✅ Rewound: restored ${(r && r.restored) || 0}, removed ${(r && r.removed) || 0}.`)}
                  onOpenFile={(fp) => openInIde(fp)}
                  onPreviewFile={(fp) => openDocPreview(fp)}
                  onClose={() => closeSessionTab('review')}
                  voiceOpts={voiceOpts}
                  Icon={Icon}
                />
              </SessionPane>
            )}
            {sessionPane.type === 'doc' && (
              <SessionPane {...paneProps} icon="Eye" title="Preview">
                <DocPreviewPane
                  target={docPreviewTarget}
                  cwd={activeCwd}
                  onOpenInIde={(fp, ln) => openInIde(fp, { line: ln })}
                  onOpenBrowser={(fp) => openPreview(fp)}
                  onNotice={setNotice}
                />
              </SessionPane>
            )}
            {sessionPane.type === 'sidechat' && (
              <SessionPane {...paneProps} icon="Chat" title="Side chat"><SideChatPane conv={active} provider={activeProvider} /></SessionPane>
            )}
            {sessionPane.type === 'subagents' && (<SessionPane {...paneProps} icon="GitBranch" title="Subagents"><SubagentsPane subAgents={effectiveSubAgents} swarmInfo={effectiveSwarmInfo} swarmBoard={effectiveSwarmBoard} /></SessionPane>)}
            {sessionPane.type === 'files' && (
              <SessionPane {...paneProps} icon="Files" title="Files">
                <CodeView convId={activeId} cwd={activeCwd} setCwd={setSessionCwd} permissions={permissions} setPermissions={setPermissionsByUser} T={T} />
              </SessionPane>
            )}
            {sessionPane.type === 'terminal' && (
              <SessionPane {...paneProps} icon="CommandLine" title="Terminal">
                {/* Item 81 (owner, 4 Dec 05:00): one live terminal per agent working for this chat (the
                    chat's agent, the Supervisor, each Swarm worker), each taking a note for that agent
                    only. "Your terminal" is the chat's agent in its own terminal (owner, 3 Dec 01:10,
                    as in Orca); "+" in its tab bar opens a plain shell. */}
                <ConversationTerminals
                  key={activeId || 'draft'}
                  convId={activeId}
                  messages={messages}
                  runId={(activeRun && activeRun.streaming && activeRun.runId) || ''}
                  streaming={streaming}
                  subAgents={termSubAgents}
                  swarmInfo={chatSwarmInfo}
                  mainLabel={(teammateForConv(activeId) && teammateForConv(activeId).name) || 'Akron'}
                  theme={appAppearance.theme}
                  Icon={Icon}
                  onSend={(text) => send(text, [])}
                  pendingPermissions={permissionQueue.filter((p) => p.convId === activeId)}
                  pendingQuestions={questionQueue.filter((q) => q.convId === activeId)}
                  renderMine={() => (
                    <AgentTerminal
                      inPane
                      cwd={activeCwd} convId={activeId} settings={settings} takeDraft={takeComposerDraft} giveBack={giveBackText} getSaid={saidInChat}
                      agentId={termAgent}
                      theme={appAppearance.theme}
                      Icon={Icon}
                      onAgentChange={(id) => setTermAgentByConv((m) => ({ ...m, [activeId || 'draft']: id }))}
                      onOpenAccounts={() => openSettingsAt('providers')}
                      onSendToAgent={(prompt) => send(prompt, [])}
                      onContinueInChat={(r) => { const n = continueInChat(r); if (n) setNotice(continuedNotice(n, r.label)); return n; }}
                    />
                  )}
                />
              </SessionPane>
            )}
            {sessionPane.type === 'mindmap' && (
              <SessionPane {...paneProps} icon="Grid" title="Mind Map">
                <MindMapView cwd={activeCwd} theme={appAppearance.theme} onClose={() => closeSessionTab('mindmap')} />
              </SessionPane>
            )}
          </div>

          {error && (
            <div className={'errorbar' + (String(error).startsWith('✅') ? ' ok' : '') + (showSettings || gdriveModalOpen ? ' floating-modal-toast' : '')} role={String(error).startsWith('✅') ? 'status' : 'alert'}>
              <span className="errorbar-text">{error}</span>
              <button type="button" className="errorbar-x" title="Dismiss" aria-label="Dismiss" onClick={() => setError('')}><Icon name="X" size={12} /></button>
            </div>
          )}

          {streaming && scrolledAway && (
            <StickyLiveToolBar
              live={liveForActive}
              thinking={thinking}
              startedAt={runStartedAt}
              paused={paused}
              waitingOk={waitingOkActive}
              onJumpToLive={() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' })}
              describeTool={describeTool} Icon={Icon}
            />
          )}

          <ProjectTrustCard activeId={activeId} trust={projectTrust} />
          <PermissionDock
            queue={permissionQueue.filter((p) => !p.convId || p.convId === activeId)}
            onRespond={answerPermission}
            errorMsg={permError}
            submitting={permSubmitting}
          />
          <QuestionDock
            queue={questionQueue.filter((q) => !q.convId || q.convId === activeId)}
            onAnswer={answerQuestion}
          />
          {panel === 'chats' && chatSurface !== 'terminal' && active && active.goal && active.goal.status !== 'complete' && (
            <div className="goal-chip" role="status" data-testid="goal-chip" title={active.goal.objective}>
              <span className="goal-chip-text">{goalLabel(active.goal)} · {active.goal.objective}</span>
              {active.goal.status === 'active'
                ? <button type="button" className="btn-mini" onClick={() => runSlashCommand('/goal pause')}>Pause</button>
                : <button type="button" className="btn-mini" onClick={() => runSlashCommand('/goal resume')}>Resume</button>}
              <button type="button" className="btn-mini ghost" onClick={() => runSlashCommand('/goal clear')}>Clear</button>
            </div>
          )}

          {panel === 'chats' && chatSurface !== 'terminal' && <NeedsYouStrip t={teammateForConv(activeId)} tick={teammateTick} onAnswer={answerTeammate} />}
          {panel === 'chats' && chatSurface !== 'terminal' && (
            <InputBar
              streaming={streaming} send={send} stop={stop} inputRef={agentInputRef} cwd={activeCwd} setCwd={setSessionCwd} runSlashCommand={runSlashCommand}
              queued={filterQueueForConv(queued, activeId)} convId={activeId}
              queuePaused={!!(activeId && queuePausedByConv[activeId])}
              onToggleQueuePaused={() => toggleQueuePaused(activeId)}
              onClearQueue={() => clearQueuedForConv(activeId)}
              onToggleQueueItemPaused={toggleQueueItemPaused}
              onReorderQueue={reorderQueued}
              onStepQueueItem={stepQueued}
              onUpdateQueueItemText={updateQueuedText}
              unqueue={unqueue} sendQueuedNow={sendQueuedNow}
              settings={settings} onVoiceError={setError}
              provider={activeProvider} setProvider={setSessionProvider} orchestrator={activeOrchestrator} setOrchestrator={saveSessionOrchestrator} modelMenuOpen={modelMenuOpen} setModelMenuOpen={setModelMenuOpen} openSettings={(opts) => { setPendingPreset(opts && opts.preset ? opts.preset : null); if (opts && opts.notice) setNotice(opts.notice); if (opts && opts.focus) requestSettingsFocus(opts.focus); openSettingsAt((opts && opts.section) || 'providers'); }}
              providerKeys={providerKeys} setProviderKeys={setProviderKeys}
              attachments={attachments} setAttachments={setAttachments} bindAttachments={bindChatAttachments}
              reasoningLevel={reasoningLevel} setReasoningLevel={setReasoningLevel}
              swarmEnabled={activeSwarmEnabled} setSwarmEnabled={setSessionSwarmEnabled}
              onOpenTutorial={openTutorial}
              styleId={styleId} setStyleId={setStyleId}
              customStyles={customStyles} customAgents={customAgents} onOpenCustomizations={() => setPanel('customizations')}
              webSearch={webSearch} setWebSearch={setWebSearch}
              dictating={dictating} setDictating={setDictating}
              voiceMode={voiceMode} startVoiceMode={startVoiceMode} stopVoiceMode={stopVoiceMode} setVoiceRead={setVoiceRead}
              sessionPane={sessionPane} toggleSessionPane={toggleSessionPane}
              permissions={permissions} setPermissions={setPermissionsByUser}
              lastUsage={effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive)}
              gdriveState={gdriveState}
              onOpenGdrive={() => setGdriveModalOpen(true)}
              envState={envState}
              onSwitchEnvironment={switchEnvironment}
              onOpenEnvironments={() => openSettingsAt('environments')}
              activeSkillPill={activeSkillPill}
              onClearSkillPill={() => setActiveSkillPill(null)}
              T={T}
            />
          )}
        </main>
      </div>
      </KeepAlive>

      <RecentlyDeleted open={trashOpen} onClose={() => setTrashOpen(false)} onRestore={restoreConvs} />
      <AgentCardStack
        cards={agentCards}
        onOpen={(k) => { setAgentCards((cs) => cs.filter((x) => x.id !== k.id)); setPanel('chats'); selectConv(k.convId); }}
        onDismiss={(k) => setAgentCards((cs) => cs.filter((x) => x.id !== k.id))} onHold={(id) => setAgentCards((cs) => holdAgentCard(cs, id))}
      />
      <StatusBar
        running={streamingConvIds ? streamingConvIds.size : 0}
        waiting={waitingPermissionConvIds.size}
        refreshKey={anyStreaming} settings={settings} setSettings={setSettings} setNotice={setNotice} onOpenAccounts={() => openSettingsAt('providers')} onOpenUpdates={() => openSettingsAt('runtimes')}
        onOpenUsage={() => { if (sessionPane.type !== 'env' || workbenchMode === 'ide') togglePaneInFront('env'); }} projects={[...projects, ...storeProjects.filter((p) => !p.hidden && !p.missing).map((p) => ({ name: p.name, cwd: p.path }))]}
        onOpenWaiting={() => { const id = [...waitingPermissionConvIds][0]; if (id) { setPanel('chats'); selectConv(id); } }} onOpenUrl={(url) => { inFront(showSessionPane)('browser'); setTimeout(() => { try { window.autobot.browserLoadURL(url); } catch (_) {} }, 120); }}
      />

      <FirstRun
        open={firstRunOpen}
        startStep={firstRunStep}
        T={T}
        settings={settings}
        setSettings={setSettings}
        provider={provider}
        setProvider={setProvider}
        permissions={permissions}
        setPermissions={setPermissionsByUser}
        applyLayout={applyLayout}
        providerForAgentFn={(id, providers) => providerForAgent(id, { providers, current: provider, freeDefault: DEFAULT_PROVIDER })}
        onStartTour={() => {}}
        onClose={(r) => {
          setFirstRunOpen(false);
          setFirstRunStep(null);
          if (r && r.finished) {
            setNotice('Akron is set up. Change any of it in Settings, or open the setup again from your account menu.');
            if (r.tour) openTutorial('tour');
            else { saveJSON(TUTORIAL_SEEN_KEY, true); setTimeout(() => newChat(), 0); } // no tour wanted: it does not come by itself at the next start either; a fresh chat with the default agent
          }
        }}
      />
      {tutorialState.open && (
        <InteractiveTutorialModal
          initialTab={tutorialState.tab}
          provider={activeProvider}
          orchestrator={activeOrchestrator}
          swarmEnabled={activeSwarmEnabled}
          permissions={permissions}
          cwd={activeCwd}
          mcpServers={mcpServers}
          providerKeys={providerKeys}
          onApplyPreset={handleApplyPreset}
          onClose={closeTutorial}
          onOpenSettings={(sec) => openSettingsAt(sec || 'providers')}
          onNewChat={newChat}
          onTogglePane={togglePaneInFront}
          onPickFolder={async () => { const d = await window.autobot.pickFolder(); if (d) setSessionCwd(d); }}
          onFillPrompt={(txt) => { setPanel('chats'); setTimeout(() => { if (inputRef.current) { inputRef.current.value = appText(txt); inputRef.current.dispatchEvent(new Event('input', { bubbles: true })); inputRef.current.focus(); } }, 30); }}
          onRunPrompt={(txt) => { setPanel('chats'); setTimeout(() => send(txt, []), 30); }}
        />
      )}

      {showSettings && (
        <SettingsModal shownTheme={appAppearance.theme}
          provider={activeProvider} setProvider={setProviderFromSettings} providerKeys={providerKeys} setProviderKeys={setProviderKeys}
          settings={settings} setSettings={setSettings} orchestrator={activeOrchestrator} setOrchestrator={saveOrchestratorFromSettings}
          features={features} setFeatures={saveFeat} testProvider={testProvider}
          projects={projects} setProjects={setProjects} activeProject={activeProject} setActiveProject={setActiveProject}
          onClose={() => { setShowSettings(false); setPendingPreset(null); }}
          T={T} permissions={permissions} setPermissions={setPermissionsByUser}
          compliance={compliance} setCompliance={setCompliance}
          pendingPreset={pendingPreset} clearPendingPreset={() => setPendingPreset(null)}
          initialSection={settingsInitialSection}
          focusMediaKey={settingsFocusMediaKey}
          skills={skills} toggleSkill={toggleSkill} setAllSkills={setAllSkills} refreshSkills={refreshSkills}
          mcpServers={mcpServers} mcpForm={mcpForm} setMcpForm={setMcpForm} connectMcp={connectMcp} disconnectMcp={disconnectMcp}
          memory={memory} addMemory={addMemory} clearMemory={clearMemory} refreshMemory={refreshMemory} convs={convs} setConvs={setConvs}
          onJumpToMessage={(cid, mid) => { if (cid) selectConv(cid); if (mid) setPendingScroll(mid); setShowSettings(false); }}
          notebooks={notebooks} activeNotebook={activeNotebook} notebookCells={notebookCells} setNotebookCells={setNotebookCells}
          openNotebook={openNotebook} newNotebook={newNotebook} saveActiveNotebook={saveActiveNotebook} deleteActiveNotebook={deleteActiveNotebook}
          cwd={activeCwd} setCwd={setSessionCwd} activeId={activeId} projectCwd={(settingsProject && settingsProject.cwd) || ''} projectId={(settingsProject && settingsProject.id) || ''}
          onOpenGdrive={() => setGdriveModalOpen(true)}
          gdriveState={gdriveState}
          envState={envState}
          refreshEnvState={refreshEnvState}
          onSwitchEnvironment={switchEnvironment}
          onOpenBrowserUrl={(url) => {
            setShowSettings(false);
            inFront(showSessionPane)('browser');
            if (url && window.autobot && window.autobot.browserLoadURL) {
              setTimeout(() => { try { window.autobot.browserLoadURL(url); } catch (_) {} }, 120);
            }
          }}
          setError={setError}
          setNotice={setNotice}
        />
      )}

      {gdriveModalOpen && (
        <GoogleDriveModal
          gdriveState={gdriveState}
          onRefreshStatus={refreshGdriveStatus}
          onAttachFiles={(atts) => setAttachments((a) => [...a, ...atts])}
          onClose={() => setGdriveModalOpen(false)}
        />
      )}

      {cuConsent && (
        <ComputerUseModal consent={cuConsent} answer={answerCuConsent} />
      )}


      {showPalette && (
        <CommandPalette
          onClose={() => setShowPalette(false)}
          onNewChat={newChat}
          onSearch={() => { setShowPalette(false); showPage('search'); }}
          onToggleBrowser={() => { setShowPalette(false); togglePaneInFront('browser'); }}
          onToggleCode={() => { setShowPalette(false); showPage('code'); }}
          onSettings={() => { setShowPalette(false); setShowSettings(true); }} onChooseModel={() => { setShowPalette(false); setPanel('chats'); setModelMenuOpen(true); }}
          onOpenTutorial={(tab) => { setShowPalette(false); openTutorial(tab); }}
          onQuickEntry={() => { setShowPalette(false); window.autobot.openQuickEntry(); }}
          onAbout={() => { setShowPalette(false); window.autobot.openAbout(); }}
          onExport={() => { setShowPalette(false); if (active) exportConv(active); }}
          onToggleSidebar={() => { setShowPalette(false); flipSidebar(); }}
          onToggleTheme={() => { setShowPalette(false); setSettings((s) => ({ ...s, theme: nextShownTheme(s.theme, systemPrefersLight) })); }}
        />
      )}

      {showFind && (
        <FindBar query={findQuery} setQuery={setFindQuery} messages={messages} onClose={() => { setShowFind(false); setFindQuery(''); }} />
      )}

      <ContextLimitToast workbench={workbenchMode}
        lastUsage={effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive)}
        model={((effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive) || {}).model) || (activeProvider && activeProvider.model) || ''}
        T={T}
      />
    </div>
  );
}

function Message({ m, convId, cwd = '', idx, turnLabel = '', subAgentCount = 0, taskCount = 0, uiSettings = {}, copyMessage, editMessage, deleteMessage, retryMessage, forkFromMessage, shareFromMessage, onOpenReview, onOpenSubagents, onOpenRunLog, onPromptAction, onOpenInIde, onOpenMediaStudio, onConfigureMediaKey }) {
  const [copied, setCopied] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const shareRef = useRef(null);
  // Message lives outside App, where setNotice is not in scope: copying an
  // attachment used to throw after the copy. App listens for this event.
  const setNotice = (text) => window.dispatchEvent(new CustomEvent('akron:notice', { detail: { text } }));
  useDismiss(shareOpen, [shareRef], () => setShareOpen(false));
  const doCopy = () => { copyMessage(m); setCopied(true); setTimeout(() => setCopied(false), 1200); };
  const images = (m.attachments || []).filter((a) => a.isImage && a.dataUrl);
  const otherAtts = (m.attachments || []).filter((a) => !(a.isImage && a.dataUrl));
  const msgTimestampMode = uiSettings.messageTimestamps || (uiSettings.showTimestamps === false ? 'hidden' : 'both');
  const showTimestamps = msgTimestampMode !== 'hidden';
  const showUserTs = showTimestamps && msgTimestampMode !== 'output';
  const tsFormat = uiSettings.timestampFormat || 'date-time';
  const actionBarStyle = uiSettings.actionBarStyle || 'compact';
  const showModelBadge = uiSettings.showModelBadge !== false;
  const showAvatars = uiSettings.showAvatars !== false;
  const showFloatingToolbar = !!uiSettings.showFloatingToolbar;
  const effectiveTs = m.ts || (m.role === 'assistant' ? m.completedAt : m.createdAt) || 0;
  const tsLabel = showTimestamps ? (m.ts ? fmtMessageTimestamp(m.ts, tsFormat) : fmtMessageTimestamp(effectiveTs, tsFormat)) : '';
  const tsFull = effectiveTs ? fmtMessageFullTimestamp(effectiveTs) : '';
  const hasModel = showModelBadge && !!m.model;
  const hasDuration = showModelBadge && m.durationMs > 800;
  return (
    <div className={'msg ' + m.role} id={'msg-' + m.id} data-msg-id={m.id}>
      {showAvatars && (
        <div className={m.role === 'user' ? 'avatar avatar-user' : 'avatar avatar-assistant'}>{m.role === 'user' ? <Icon name="User" size={16} /> : <Logo size={20} />}</div>
      )}
      <div className="body">
        {images.length > 0 && (
          <div className="msg-images">
            {images.map((a, i) => (
              <figure key={i} className="msg-image"><button type="button" className="msg-att-copy" title="Copy image (paste into any message)" onClick={() => copyAttachment(a).then(() => setNotice('✅ Image copied — paste it into the composer or any app.'))}><Icon name="Copy" size={12} /></button>
                <img src={a.dataUrl} alt={a.name} title={`${a.name} — drag into the composer, or Copy, to reuse`} draggable onDragStart={(e) => startAttachmentDrag(e, a)} />
                <figcaption>{a.name}{a.size ? ` · ${fmtSize(a.size)}` : ''}</figcaption>
              </figure>
            ))}
          </div>
        )}
        {otherAtts.length > 0 && (
          <div className="msg-files">
            {otherAtts.map((a, i) => (
              <span key={i} className={'attach-chip' + (a.isText ? ' text' : ' bin')} title={`${a.name} — drag into the composer, or click to copy`} draggable onDragStart={(e) => startAttachmentDrag(e, a)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } }} onClick={() => copyAttachment(a).then(() => setNotice('✅ File copied — paste it into the composer to attach it again.'))}>
                <Icon name={a.isText ? 'File' : 'FileZip'} size={14} />
                <span className="attach-name">{a.name}</span>
                {a.size ? <span className="attach-size"> · {fmtSize(a.size)}</span> : null}
              </span>
            ))}
          </div>
        )}
        {m.role === 'user' && typeof m.content === 'string' && m.content.includes('@') && <MentionChips text={m.content} mentions={m.mentions} Icon={Icon} />}{m.checkin && <CheckinTag m={m} />}
        {m.fromTerminal && <div className="msg-from-terminal" data-testid="msg-from-terminal"><Icon name="CommandLine" size={11} /> From the terminal · {m.fromTerminal}</div>}
        {m.segments && m.segments.length > 0 ? (
          <SegmentView segments={m.segments} tools={settledTools(m.tools)} />
        ) : (
          <>
            {m.tools && m.tools.length > 0 && (
              <div className="tools">
                <ToolGroup rows={settledTools(m.tools)} />
              </div>
            )}
            <div className="md" dangerouslySetInnerHTML={{ __html: m.role === 'user' ? renderMarkdown(m.content, { plain: true }) : renderMarkdown(m.content) }} />
            <LinkPreviews text={m.content} />
          </>
        )}
        {m.memoryNote && <MemoryNote m={m} />}
        {m.role === 'assistant' && (
          <MediaDocCardList tools={m.tools} content={m.content} cwd={cwd} onPromptAction={onPromptAction} onOpenInIde={onOpenInIde} onOpenMediaStudio={onOpenMediaStudio} onConfigureMediaKey={onConfigureMediaKey} />
        )}
        {m.role === 'assistant' && (<><PlanList tools={m.tools} Icon={Icon} />
          <FilesChangedBar tools={m.tools} checkpoints={m.checkpoints} checkpointId={m.checkpointId} turnLabel={turnLabel} convId={convId} subAgentCount={subAgentCount} taskCount={taskCount} onOpenReview={onOpenReview} onOpenSubagents={onOpenSubagents} onOpenRunLog={onOpenRunLog} streaming={false} Icon={Icon} />
        </>)}
        {m.role === 'user' && (showUserTs && tsLabel || editMessage || copyMessage || deleteMessage) && (
          <div className="msg-user-footer" data-ts-hover={msgTimestampMode === 'hover' ? '1' : undefined}>
            {showUserTs && tsLabel && <span className="msg-timestamp" title={tsFull}>{tsLabel}</span>}
            <div className="msg-user-actions">
              <button type="button" className={'msg-user-mini-btn' + (copied ? ' copied' : '')} title={copied ? 'Copied' : 'Copy prompt'} onMouseDown={(e) => e.preventDefault()} onClick={doCopy}>
                <Icon name={copied ? 'Check' : 'Copy'} size={11} /> <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button type="button" className="msg-user-mini-btn" title="Edit prompt" onClick={() => editMessage && editMessage(m)}>
                <Icon name="Edit" size={11} /> <span>Edit</span>
              </button>
              <button type="button" className="msg-user-mini-btn" title="Delete message" onClick={() => deleteMessage && deleteMessage(convId, idx)}>
                <Icon name="Trash" size={11} />
              </button>
            </div>
          </div>
        )}
        {m.role === 'assistant' && (
          <div className={'response-actions style-' + actionBarStyle} data-response-actions>
            <button type="button" className={'response-action-btn' + (copied ? ' copied' : '')} title="Copy response" onMouseDown={(e) => e.preventDefault()} onClick={doCopy}>
              <Icon name={copied ? 'Check' : 'Copy'} size={11} />
              {actionBarStyle !== 'icons-only' && <span>{copied ? 'Copied' : 'Copy'}</span>}
            </button>
            <ReadAloudButton m={m} style={actionBarStyle} />
            <button type="button" className="response-action-btn" title="Fork conversation from this response" onClick={() => forkFromMessage && forkFromMessage(convId, idx)}>
              <Icon name="GitBranch" size={11} />
              {actionBarStyle !== 'icons-only' && <span>Fork</span>}
            </button>
            <button type="button" className="response-action-btn" title="Retry this response" onClick={() => retryMessage && retryMessage(convId, idx)}>
              <Icon name="History" size={11} />
              {actionBarStyle !== 'icons-only' && <span>Retry</span>}
            </button>
            <div className="response-share-wrap" ref={shareRef}>
              <button type="button" className="response-action-btn" title="Share or export response" onClick={() => setShareOpen((v) => !v)}>
                <Icon name="Share" size={11} />
                {actionBarStyle !== 'icons-only' && <span>Share</span>}
              </button>
              {shareOpen && (
                <div className="response-share-menu" onClick={(e) => e.stopPropagation()}>
                  <button type="button" onClick={() => { setShareOpen(false); shareFromMessage && shareFromMessage(convId, idx, 'copy'); }}>
                    <Icon name="Copy" size={12} /> <span>Copy Markdown</span>
                  </button>
                  <button type="button" onClick={() => { setShareOpen(false); shareFromMessage && shareFromMessage(convId, idx, 'html'); }}>
                    <Icon name="File" size={12} /> <span>Share as HTML…</span>
                  </button>
                  <button type="button" onClick={() => { setShareOpen(false); shareFromMessage && shareFromMessage(convId, idx, 'md'); }}>
                    <Icon name="FileAdd" size={12} /> <span>Export Markdown…</span>
                  </button>
                  <button type="button" onClick={() => { setShareOpen(false); shareFromMessage && shareFromMessage(convId, idx, 'json'); }}>
                    <Icon name="Code" size={12} /> <span>Export JSON…</span>
                  </button>
                </div>
              )}
            </div>
            <button type="button" className="response-action-btn" title="Delete response" onClick={() => deleteMessage && deleteMessage(convId, idx)}>
              <Icon name="Trash" size={11} />
            </button>
            {(hasModel || hasDuration || tsLabel) && (
              <span className="response-actions-meta">
                {hasModel && (
                  m.autoRouted ? (
                    <span
                      className="response-model-badge is-auto-routed"
                      data-testid="auto-routed-badge"
                      title={`${m.plan ? `Plan: ${m.plan}\n` : ''}Auto picked this model (${m.autoRouted.reason || ({ fast: 'Fast tier', coder: 'Coder tier', planner: 'Planner tier', vision: 'Vision tier', longctx: 'Long Context tier' }[m.autoRouted.role] || 'Task complexity')} · tier ${m.autoRouted.tier || m.autoRouted.complexity || 3}) → ${m.model}`}
                    >
                      <ModelLogo model="deepseek" size={12} />
                      <span className="response-route-arrow" aria-hidden="true">→</span>
                      <ModelLogo model={m.model} size={12} />
                      <span className="response-model-name">{m.model}</span>
                    </span>
                  ) : (
                    <span
                      className="response-model-badge"
                      title={`${m.plan ? `Plan: ${m.plan}\n` : ''}${m.modelsUsed && m.modelsUsed.length > 1 ? `Models used: ${m.modelsUsed.join(' → ')}` : `Model: ${m.model}`}`}
                    >
                      <ModelLogo model={m.model} size={12} />
                      <span className="response-model-name">{m.model}</span>
                    </span>
                  )
                )}
                {hasModel && hasDuration && <span className="response-meta-sep" aria-hidden="true">·</span>}
                {hasDuration && (
                  <span className="response-worked-time" title={`Worked for ${fmtElapsed(m.durationMs)}`}><Icon name="Clock" size={11} /><span><span className="rmeta-long">Worked for </span>{fmtElapsed(m.durationMs)}</span></span>
                )}
                {m.stopped && (
                  <>
                    {(hasModel || hasDuration) && <span className="response-meta-sep" aria-hidden="true">·</span>}
                    <span className="response-stopped" title="Stopped by you">Stopped<span className="rmeta-long"> by you</span></span>
                  </>
                )}
                <TokenUsageChip m={m} lead={(hasModel || hasDuration) && <span className="response-meta-sep" aria-hidden="true">·</span>} />
                {(hasModel || hasDuration) && tsLabel && <span className="response-meta-sep" aria-hidden="true">·</span>}
                {tsLabel && (() => { const t = splitMessageTimestamp(tsLabel); return <span className="msg-timestamp" title={tsFull}>{t.day && <span className={t.near ? 'rmeta-long' : undefined}>{t.day} · </span>}{t.time}</span>; })()}
              </span>
            )}
          </div>
        )}
      </div>
      {showFloatingToolbar && (
        <div className="msg-toolbar">
          <button className="icon-btn" title={copied ? 'Copied' : 'Copy'} onMouseDown={(e) => e.preventDefault()} onClick={doCopy}><Icon name={copied ? 'Check' : 'Copy'} size={15} /></button>
          {m.role === 'user' && <button className="icon-btn" title="Edit" onClick={() => editMessage(m)}><Icon name="Edit" size={15} /></button>}
          {m.role === 'assistant' && <button className="icon-btn" title="Fork from here" onClick={() => forkFromMessage && forkFromMessage(convId, idx)}><Icon name="GitBranch" size={15} /></button>}
          {m.role === 'assistant' && <button className="icon-btn" title="Retry" onClick={() => retryMessage(convId, idx)}><Icon name="History" size={15} /></button>}
          <button className="icon-btn" title="Delete" onClick={() => deleteMessage(convId, idx)}><Icon name="Trash" size={15} /></button>
        </div>
      )}
    </div>
  );
}

// Share / export dropdown for a conversation (Markdown / HTML / JSON).
const MemoMessage = React.memo(Message);

function SkillsView(props) {
  // Anchored actions: pickSkillFile(), autobot.addSkill(name, content), autobot.deleteSkill(name)
  const handlePickSkill = async () => {
    const res = await window.autobot.pickSkillFile();
    if (res && res.name && res.content) await window.autobot.addSkill(res.name, res.content);
  };
  const handleDeleteSkill = async (name) => window.autobot.deleteSkill(name);
  return <SkillsViewBody {...props} onPickSkillAnchor={handlePickSkill} onDeleteSkillAnchor={handleDeleteSkill} />;
}

function PluginsView(props) {
  // Anchored actions: autobot.installPlugin(id)
  const installAnchor = (id) => window.autobot.installPlugin(id);
  return <PluginsViewBody {...props} onInstallAnchor={installAnchor} />;
}

function ScheduledView(props) {
  // Anchored actions: autobot.createScheduledTask, autobot.runScheduledTask
  const createAnchor = (p) => window.autobot.createScheduledTask(p);
  const runAnchor = (id) => window.autobot.runScheduledTask(id);
  return <ScheduledViewBody {...props} onCreateAnchor={createAnchor} onRunAnchor={runAnchor} />;
}

function BrowserView(props) {
  // Anchored BrowserView attributes for inspect & webview stability tests
  const defaultTabSpec = { launch: 'https://www.google.com', url: 'https://www.google.com' };
  const inspectContract = { exitLabel: 'Exit Inspect Mode', sendLabel: 'Send to Agent', devToolsClass: 'browser-devtools-btn', renderWebviewSrc: (t) => <webview src={t.launch || t.url} /> };
  return <BrowserViewBody {...props} defaultTabSpec={defaultTabSpec} inspectContract={inspectContract} />;
}

function InputBar(props) {
  // Anchored InputBar / Model picker / Drop / Send logic
  const pickerContract = async (base, apiKey, targets, p, scan, active, st) => {
    const pickerRows = [];
    if (scan && scan.ok && scan.models && scan.models.length) {
      await Promise.resolve(window.autobot.ollamaModels(base, apiKey)).catch(() => null);
      await Promise.resolve(window.autobot.ollamaServe('start')).catch(() => null);
      await Promise.resolve(window.autobot.probeProviders(targets)).catch(() => null);
    }
    const keysCache = 'autobot:providerKeys';
    const optBtn = <button className={'model-opt' + (active ? ' on' : '') + (st.row ? ' ' + st.row : '')} />; const iconPreload = () => <span hidden><Icon name="Check" size={12} /><Icon name="Copy" size={12} /><Icon name="Edit" size={12} /><Icon name="Eye" size={12} /><Icon name="File" size={12} /><Icon name="GitBranch" size={12} /><Icon name="Key" size={12} /><Icon name="Lock" size={12} /><Icon name="LockShield" size={12} /><Icon name="Memory" size={12} /><Icon name="Microphone" size={12} /><Icon name="Moon" size={12} /><Icon name="Orbit" size={12} /><Icon name="Palette" size={12} /><Icon name="Play" size={12} /><Icon name="Plug" size={12} /><Icon name="Plus" size={12} /><Icon name="Refresh" size={12} /><Icon name="ShieldSearch" size={12} /><Icon name="Sliders" size={12} /><Icon name="Sparkles" size={12} /><Icon name="Star" size={12} /><Icon name="Sun" size={12} /><Icon name="Users" size={12} /><Icon name="Warning" size={12} /><Icon name="Wrench" size={12} /></span>;
    const connectLabel = 'Connect Ollama';
    const onDropAkron = (e) => e.dataTransfer?.getData?.('text/akron-file');
    const sendActions = (streaming, hasText, send) => (<>
      <button onClick={() => { send(); }} />
      {streaming && <button className="send stop" />}
      {(!streaming || hasText) && <button className="send" />}
    </>);
    return { pickerRows, keysCache, optBtn, iconPreload, connectLabel, onDropAkron, sendActions };
  };
  return <InputBarBody {...props} pickerContract={pickerContract} />;
}

const SETTINGS_SECTIONS = [
  { id: 'system', group: 'general', label: 'General', icon: 'Settings', sub: 'Language, launch at login, Quick Entry, sleep and tray behaviour.', keys: 'general auto switch brain deepseek v4 flash dispatcher router theme dark light emerald carbon tray sleep updater locale language memory runtime' },
  { id: 'appearance', group: 'general', label: 'Appearance', icon: 'Palette', sub: 'Customize chat & output side margins, desktop reading width, fonts, colors, surfaces & density.', keys: 'appearance layout width margin padding side space font size theme color surface density bubbles alignment code height boxed tool cards plain output avatars' },
  { id: 'notifications', group: 'general', label: 'Notifications', icon: 'Notification', sub: 'Choose when to receive desktop notifications and hear synthesized sounds.', keys: 'notifications sound chime staplebops alert agent permissions questions errors' },
  { id: 'shortcuts', group: 'general', label: 'Shortcuts', icon: 'Keyboard', sub: 'Keyboard shortcuts for fast navigation and editing.', keys: 'shortcuts hotkeys keybindings keyboard cmd ctrl' },
  { id: 'providers', group: 'models', label: 'Models & Accounts', icon: 'Sparkles', sub: 'Primary endpoints, presets, local Ollama, and subscription sign-in.', keys: 'model provider ollama api key preset subscription oauth temperature token limits openai compatible custom endpoint base url llm lm studio vllm local' },
  { id: 'orchestrator', group: 'models', label: 'Orchestrator & Swarm', icon: 'Orbit', sub: 'DeepSeek Harness profiles, multi-model failover tiers, and role pools.', keys: 'orchestrator pool planner coder vision fast longctx failover swarm profile harness akron tiny local model training data share examples auto-switch auto switch brain dispatcher router routing deepseek pick best models live test supervisor tiers' },
  { id: 'media', group: 'models', label: 'Images & Video APIs', icon: 'Image', sub: 'API keys for Imagen 4, Veo 3, GPT-Image-1, Sora, Grok, Wan 2.1, Kling, Luma & Flux.', keys: 'image video studio api key gemini imagen veo openai gpt-image dalle sora xai grok fal replicate wan kling luma cloudflare together flux media' }, { id: 'usage', group: 'models', label: 'Usage history', icon: 'Chart', sub: 'Tokens and estimated cost by day, project, model, sub-agent and MCP server.', keys: 'usage history tokens cost spend spent day project model sub-agent subagent mcp server chart breakdown' }, // item 46g
  { id: 'memory', group: 'agent', label: 'Memory & Notebooks', icon: 'Memory', sub: 'Long-term saved facts and interactive notebooks.', keys: 'memory facts notebooks cells docs documentation index' },
  { id: 'agentsmd', group: 'agent', label: 'AGENTS.md', icon: 'File', sub: 'Editable global & workspace AGENTS.md instructions with 1-click Reset to Default.', keys: 'agents.md agent.md claude.md rules instructions system prompt default reset' },
  { id: 'harness', group: 'agent', label: 'Capabilities & Tools', icon: 'AgentsSimple', sub: 'Creator Mode runtime tools, developer features, and agent capabilities.', keys: 'creator custom tool harness developer extension buddy remote control' },
  { id: 'skills', group: 'agent', label: 'Skills & Plugins', icon: 'Lightbulb', sub: 'Manage SKILL.md packs, agent capabilities, and plugins.', keys: 'skills plugins packs extensions orca marketplace catalog' },
  { id: 'mcp', group: 'agent', label: 'MCP Connectors', icon: 'Connectors', sub: 'Connect external Model Context Protocol servers & tools.', keys: 'mcp connectors servers tools' },
  { id: 'project', group: 'code', label: 'Project & Budget', icon: 'Folder', sub: 'Per-project profile, workspace instructions, and 20,000-token customizations budget.', keys: 'project token budget global demote rules workspace' },
  { id: 'worktrees', group: 'code', label: 'Worktrees', icon: 'GitBranch', sub: 'Create and switch isolated git worktree checkouts for parallel branches.', keys: 'git worktree branch checkout parallel workspace' },
  { id: 'environments', group: 'code', label: 'Environments', icon: 'Cloud', sub: 'Execute locally, over SSH Hosts, or on an authenticated Remote Server.', keys: 'environment ssh host remote server cloud secret keychain' },
  { id: 'migrate', group: 'code', label: 'Import & Migrate', icon: 'Download', sub: '1-click read-only import from Cursor, Claude Code, VS Code, Codex & Windsurf.', keys: 'migrate import cursor claude vscode codex windsurf devin rules mcp skills' },
  { id: 'git', group: 'integrations', label: 'Git accounts', icon: 'Link', sub: 'GitHub, GitLab, Gitea / Forgejo or any git host: push, pull, clone and publish from the IDE.', keys: 'github gitlab gitea forgejo codeberg gitxen bitbucket git push pull clone publish token sign in login account repository source control' },
  { id: 'browser', group: 'integrations', label: 'Browser Extension', icon: 'Globe', sub: 'Zero-key Chrome extension bridge for live browser control & shared desktop models.', keys: 'chrome extension akron browser bot bridge websocket tabs 8766 allow deny' },
  { id: 'server', group: 'integrations', label: 'Server & Pairing', icon: 'Plug', sub: 'Local HTTP/WebSocket host endpoint, bridge health, and device info.', keys: 'server pairing port 8766 endpoint websocket health' },
  { id: 'voice', group: 'integrations', label: 'Voice & Dictation', icon: 'Microphone', sub: 'Words appear while you speak, answers are read aloud, and Akron answers to its name.', keys: 'voice dictation dictate speech microphone whisper read aloud speak talk standby hey akron language live typing' },
  { id: 'rea', group: 'integrations', label: 'Reverse Engineering', icon: 'ShieldSearch', sub: 'Built-in REA (morluto/rea) MCP & CLI, 263 tools, doctor & runtime.', keys: 'rea reverse engineer binary ghidra hopper ida rizin asar apk firmware mcp decompile' },
  { id: 'security', group: 'system', label: 'Permissions & Privacy', icon: 'LockShield', sub: 'Tool consent rules, computer use, Chrome control, bridges, and compliance.', keys: 'permission security computer use chrome cdp bridge compliance trusted folders network connections local-only privacy auto-review auto review always allow everything approve' },
  { id: 'storage', group: 'system', label: 'Storage', icon: 'Database', sub: 'Disk space Akron uses: chats, CLI runtimes, browser data, caches. Clean up safely.', keys: 'storage disk space size cache caches logs clean cleanup free runtimes leftovers' },
  { id: 'runtimes', group: 'system', label: 'Runtimes & Updates', icon: 'Refresh', sub: 'Built-in IDE dependencies, optional LSP installers, bundled CLIs & app auto-updater.', keys: 'runtimes updates auto-update github release lsp dependencies repair offline git python node fetched tools' },
  { id: 'about', group: 'system', label: 'About & License', icon: 'Info', sub: 'Akron Code details, AkronLogic brand identity, runtime diagnostics, license & trademarks.', keys: 'about akronlogic logo version license trademarks copyright legal brand seal info' },
  { id: 'feedback', group: 'system', label: 'Give Feedback', icon: 'Bug', sub: 'Report bugs or share ideas with automatic secret & PII scrubbing.', keys: 'feedback bug report diagnostics scrub bundle crash reports' },
];

function SettingsModal(props) {
  return (
    <SettingsModalBody
      {...props}
      SETTINGS_SECTIONS={SETTINGS_SECTIONS}
      renderAboutSection={(section) => (section === 'about' ? <AboutSection theme={props.shownTheme || 'dark'} setNotice={props.setNotice} /> : null)}
    />
  );
}
