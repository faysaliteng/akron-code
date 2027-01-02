import { appText } from '../../utils/ownWords.js';
import { AKRON_ATTACHMENT_MIME, attachmentForPaste } from '../../utils/attachmentClipboard.js';
import { WandIcon } from './WandIcon.jsx';
import { isSlashCommandText } from '../../utils/imageAttach.js';
import { tildePath, remoteTildePath } from '../../utils/homePath.js';
import { keepInViewport } from '../../utils/keepInViewport.js';
import { PluginsMenu, usePluginsAttention } from './PluginsMenu.jsx';
import { CloneDialog } from '../../ide/CloneDialog.jsx';
import { FigmaDialog } from './FigmaDialog.jsx';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Icon, GoogleDriveIcon, ModelLogo } from '../Icon.jsx';
import MessageQueueTray from '../MessageQueueTray.jsx';
import { normBase, LOCAL_BASE, keySig, statusOf, presetStatus, isUncoveredRemoteBase, customEndpointRows, CUSTOM_ENDPOINT_TTL } from '../../providerstatus-ui.mjs';
import { maskKey } from '../../utils/providerKeyMask.js';
import { hydrateProvider, endpointKey, routerDedupeKey } from '../../providerhydrate.mjs';
import { useComposerVoice, stopTalkReading } from '../../hooks/useComposerVoice.js';
import { voicePhaseLabel } from '../../voice-loop.mjs';
import { ClaudeReconnectPanel, useClaudeReconnect } from '../settings/SettingsSections.jsx';
import { SessionModelList, EnvironmentPicker, PERM_MODES, PERM_SHORT, BUILTIN_MENTION_AGENTS, ContextMeter, ProvModelList } from './WorkspaceViews.jsx';
import { filesAreRemote } from '../../utils/envSwitch.js'; // a dev container / WSL keeps this computer's folder (1.8.1)
import { ModelPickerPopover } from './ModelPickerPopover.jsx';
import { PRESETS, PRESET_KEYS, resolveLoopbackKey, STYLES, REASON_LEVELS, REASON_LABELS, MODEL_CAPABILITY_CACHE, thinkingCapabilitiesForUi, contextWindowFor, resolveEffectiveContextWindow, loadJSON, saveJSON, useDismiss, toggleDictation, filesToAttachments, uid, ProvNotice, fmtInt, MODEL_WINDOW_CACHE, usedTokens } from '../../utils/appHelpers.jsx';
import { rescueFor, rescueTitle } from '../../utils/modelRescue.js';
import { guardOrchestratorAction } from '../../utils/tutorialPresets.js';
import { keyHint, platformKeys } from '../../ide/shortcuts.js';
import { CacheTimerChip } from './CacheTimerChip.jsx'; // item 57l
import { WorktreeChip } from './WorktreeChip.jsx'; // item 46k
import { FinishAlertBell } from './FinishAlertBell.jsx'; // item 46f
import { useWindowShape } from '../../hooks/useWindowShape.js';
import { SwoopDivePill, SwoopDiveSends, SwoopDiveYes, useSwoopDiveState, SwoopDiveRest } from './SwoopDivePill.jsx'; // this chat works only through SwoopDive
import { RunOnServerButton } from './RunOnServerButton.jsx'; // Phase 7: Your server
import { buildMentionItems, mentionMode } from './mentionList.mjs'; // @folders, @git, @chat, @web, @docs, @rule (Cursor parity)
import { rememberMentionLabel, MENTION_ICONS } from '../../utils/mentionTokens.mjs';
import { AddDocsDialog } from './AddDocsDialog.jsx';
import { applyWorkspaceResult } from '../../utils/workspaceResult.js';
import { usePointerMoved } from '../../hooks/usePointerMoved.js';
import { matchModel, ownModels } from '../../utils/phoneModels.js';
import { filterSlash, loadSlashActions, slashNames } from './slashList.js'; // read when a message begins with "/", shared by both composers

// Start the likely CLI while the user is still typing, so it is loaded by the
// time they press Enter. At most once a minute per folder.
let lastPrewarm = { at: 0, key: '' };
import { useWorkbenchHiddenRef } from '../KeepAlive.jsx';
// Hunt 41: the custom-endpoint /models cache. An entry is fresh only for the key it was fetched with (a new
// key fetched nothing until the cache ran out), a failed fetch keeps no models (a 401 or unreachable endpoint
// still listed its old models), and a reply for an endpoint no longer configured is dropped (it evicted real
// entries from the four kept).
/** The key's signature for the cache: its mask, so a typed key and the masked copy of it match. */
export function customEpKeySig(apiKey) { return apiKey ? maskKey(apiKey) : ''; }
/** True when the cached entry can be reused for this key signature. */
export function customEpFresh(prev, sig) {
  return Boolean(prev && prev.at && (prev.sig || '') === (sig || '') && Date.now() - prev.at < CUSTOM_ENDPOINT_TTL);
}
/**
 * The cache after a /models reply `r` for `base`, fetched with key signature `sig`. `targets` / `sigNow`:
 * the endpoints configured now and the key signature for `base` now. Returns `cur` unchanged when the reply
 * is stale (endpoint dropped, or its key changed while the fetch ran).
 */
export function customEpsAfterFetch(cur, base, r, { targets = [], sig = '', sigNow = '', now = Date.now(), ttl = CUSTOM_ENDPOINT_TTL } = {}) {
  if (!targets.includes(base) || (sig || '') !== (sigNow || '')) return cur;
  const listed = r && r.ok && Array.isArray(r.models)
    ? r.models.map((m) => ({ id: String((m && m.id) || ''), contextWindow: Number(m && m.contextWindow) || 0 })).filter((m) => m.id)
    : [];
  const live = listed.length ? listed : null;
  const next = { ...(cur || {}), [base]: {
    ok: Boolean(live),
    models: live || [],
    detail: live ? '' : String((r && (r.detail || r.error)) || (r && r.ok ? 'The endpoint listed no models.' : 'The endpoint did not answer.')),
    sig: sig || '',
    // A failed fetch is tried again after 30 s, not after the full cache time.
    at: live ? now : now - ttl + 30000,
  } };
  // Keep the four most recent bases only.
  const keep = Object.entries(next).sort((a, b) => ((b[1] && b[1].at) || 0) - ((a[1] && a[1].at) || 0)).slice(0, 4);
  return Object.fromEntries(keep);
}
/** The picker's line for endpoints whose model list failed with the current key ('' when none did). */
export function customEpNotice(customEps, targets, sigs = null) {
  const bad = [];
  for (const b of targets || []) {
    const e = (customEps || {})[b];
    if (!e || e.ok !== false || !e.detail) continue;
    if (sigs && (e.sig || '') !== (sigs[b] || '')) continue;
    let host = b;
    try { host = new URL(b).host || b; } catch (_) {}
    bad.push(`Could not list models for ${host}: ${String(e.detail).replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  }
  return bad.join(' · ');
}

/**
 * What the box has to know of its text to draw itself: the whole text only while a list for "/" or "@" follows it, else that
 * there is some. So a letter in a plain message draws nothing anew; each one used to draw the whole box (16 ms on a fast Mac).
 */
const SOME_TEXT = 'text';
const drawnText = (v) => { const s = String(v || ''); return !s || /^\s*\//.test(s) || /(?:^|\s)@[^\s@\n]*$/.test(s) ? s : SOME_TEXT; };

function prewarmCli(cwd, permissions) {
  const key = String(cwd || '') + '|' + String(permissions || '');
  const now = Date.now();
  if (key === lastPrewarm.key && now - lastPrewarm.at < 60000) return;
  lastPrewarm = { at: now, key };
  try { if (window.autobot && window.autobot.prewarmCli) window.autobot.prewarmCli({ cwd, permissions }).catch(() => {}); } catch (_) {}
}

export function InputBarBody({ streaming, send, stop, inputRef, cwd, setCwd, runSlashCommand, provider, setProvider, orchestrator, setOrchestrator, providerKeys, setProviderKeys, modelMenuOpen, setModelMenuOpen, openSettings, onOpenTutorial, attachments, setAttachments, bindAttachments, reasoningLevel, setReasoningLevel, swarmEnabled, setSwarmEnabled, styleId, setStyleId, customStyles = [], customAgents = [], onOpenCustomizations, webSearch, setWebSearch, dictating, setDictating, voiceMode, startVoiceMode, stopVoiceMode, sessionPane, toggleSessionPane, permissions, setPermissions, queued, queuePaused, onToggleQueuePaused, onClearQueue, onToggleQueueItemPaused, onReorderQueue, onStepQueueItem, onUpdateQueueItemText, unqueue, sendQueuedNow, lastUsage, settings, onVoiceError, setVoiceRead, gdriveState, onOpenGdrive, envState, onSwitchEnvironment, onOpenEnvironments, activeSkillPill, onClearSkillPill, convId, T }) {
  // Build ↔ Plan: Build returns to the permission mode you used before planning.
  const lastBuildModeRef = useRef(permissions && permissions !== 'plan' ? permissions : 'auto');
  useEffect(() => { if (permissions && permissions !== 'plan') lastBuildModeRef.current = permissions; }, [permissions]);
  const isPlan = permissions === 'plan';
  const togglePlan = (toPlan) => setPermissions(toPlan ? 'plan' : (lastBuildModeRef.current || 'auto'));
  const [cloneOpen, setCloneOpen] = useState(false);
  const [swoopdiveOnly, setSwoopDiveOnly] = useState(false);
  const swoopdiveWorks = useSwoopDiveState(convId).working; // the agent has started it by itself
  const toSwoopDive = streaming && (swoopdiveOnly || swoopdiveWorks); // what is written now goes to the job on the screen
  const [moreRow, setMoreRow] = useState(false); // a narrow window: the row above the box is open
  const { narrow, compact } = useWindowShape(); // a narrow window: fewer words in the box, one row under it
  const [figmaOpen, setFigmaOpen] = useState(false);
  const attachFilesRef = useRef(null);
  const [addCtxView, setAddCtxView] = useState('main'); // 'main' | 'plugins' inside the + menu
  const pluginsAttention = usePluginsAttention();
  // Magic wand: rewrite the prompt for the agent (DeepSeek → TokenRouter → current model), with one-step undo.
  const [wandBusy, setWandBusy] = useState(false);
  const [wandUndo, setWandUndo] = useState(null);
  const [wandMsg, setWandMsg] = useState(null); // { text, error }
  useEffect(() => { setWandUndo(null); }, [convId]); // Undo belongs to the chat it was used in (hunt 61)
  const flashWand = (text, error = false) => { setWandMsg({ text, error }); setTimeout(() => setWandMsg((m) => (m && m.text === text ? null : m)), 5000); };
  const setComposerText = (txt) => {
    const el = inputRef && inputRef.current;
    if (!el) return;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
    if (setter && setter.set) setter.set.call(el, txt); else el.value = txt;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.focus();
  };
  const runWand = async () => {
    const el = inputRef && inputRef.current;
    const text = el ? String(el.value || '') : '';
    if (!text.trim()) { flashWand('Type a prompt first', true); return; }
    if (!window.autobot || typeof window.autobot.enhancePrompt !== 'function') return;
    setWandBusy(true);
    try {
      const res = await window.autobot.enhancePrompt({ text, provider });
      // Typed on, or another chat opened, while it was rewriting: the box holds newer text, which stays (hunt 61).
      if (String(el.value || '') !== text) { flashWand('Could not improve the prompt', true); return; }
      if (res && res.ok && res.text) {
        setWandUndo(text);
        setComposerText(appText(res.text)); // a model has written it
        flashWand('Improved' + (res.via ? ' · ' + res.via : ''));
      } else {
        flashWand((res && res.error) || 'Could not improve the prompt', true);
      }
    } catch (e) {
      flashWand((e && e.message) || 'Could not improve the prompt', true);
    } finally { setWandBusy(false); }
  };
  const [reasonOpen, setReasonOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [permOpen, setPermOpen] = useState(false);
  const [addCtxOpen, setAddCtxOpen] = useState(false);
  const [orchExpanded, setOrchExpanded] = useState(false);
  const [inputText, setInputText] = useState(() => drawnText(inputRef.current && inputRef.current.value)); // drawnText, not every letter
  const [slashActions, setSlashActions] = useState([]);
  const [slashIdx, setSlashIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionFiles, setMentionFiles] = useState([]);
  const [fetchedAgents, setFetchedAgents] = useState([]);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [mentionGit, setMentionGit] = useState(null);
  const [mentionChats, setMentionChats] = useState([]);
  const [mentionDocs, setMentionDocs] = useState([]);
  const [mentionRules, setMentionRules] = useState([]);
  const [mentionNotepads, setMentionNotepads] = useState([]);
  const [addDocsOpen, setAddDocsOpen] = useState(false);
  const addCtxWrapRef = useRef(null);
  const slashPaletteRef = useRef(null);
  const sendBtnRef = useRef(null);
  const mentionPaletteRef = useRef(null);
  useDismiss(addCtxOpen, [addCtxWrapRef], () => { setAddCtxOpen(false); setAddCtxView('main'); });
  // ⌘U / Ctrl+U adds files or photos (the paperclip moved into the + menu).
  const wbHiddenRef = useWorkbenchHiddenRef();
  useEffect(() => {
    const onKey = (e) => {
      if (wbHiddenRef.current) return; // item 117: this view is mounted but hidden
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && String(e.key).toLowerCase() === 'u') {
        const el = inputRef && inputRef.current;
        if (!el || !document.body.contains(el)) return;
        e.preventDefault();
        attachFilesRef.current && attachFilesRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const reasonWrapRef = useRef(null);
  const toolsWrapRef = useRef(null);
  useDismiss(reasonOpen, [reasonWrapRef], () => setReasonOpen(false));
  useDismiss(toolsOpen, [toolsWrapRef], () => setToolsOpen(false));

  const cwdNowRef = useRef(cwd);
  cwdNowRef.current = cwd;
  const slashActionsRef = useRef({ cwd: null, list: [] }); // the list as it came, before the next render
  const refreshSlashActions = useCallback(() => loadSlashActions(cwd).then((list) => {
    if (cwdNowRef.current !== cwd) return;
    slashActionsRef.current = { cwd, list };
    setSlashActions(list);
  }), [cwd]);
  const beginsWithSlash = /^\s*\//.test(inputText); // typed, pasted, dictated or restored
  useEffect(() => { if (beginsWithSlash) refreshSlashActions(); }, [beginsWithSlash, refreshSlashActions]);
  // "/dev x" and "/home" are commands only where one of that name is installed, which only the list can tell. Sent
  // while the list is still on its way, such a text waits for it, and `again` presses the same key or button.
  const slashWaitRef = useRef(false);
  const waitForSlashList = (typed, again) => {
    if (slashActionsRef.current.cwd === cwd || isSlashCommandText(typed) || !isSlashCommandText(typed, [typed.split(/\s/)[0]])) return false;
    if (slashWaitRef.current) return true;
    slashWaitRef.current = true;
    refreshSlashActions().then(() => {
      slashWaitRef.current = false;
      if (slashActionsRef.current.cwd === cwdNowRef.current && inputRef.current && inputRef.current.value.trim() === typed) again();
    });
    return true;
  };

  // Slash token detection: active whenever text starts with `/<token>` (no spaces/newlines yet),
  // regardless of whether attachments are present in the composer (Antigravity Screenshot 2 parity).
  const slashMatch = /^\/([^\s\n]*)$/.exec(inputText);
  const slashQuery = slashMatch ? slashMatch[1].toLowerCase() : null;
  const filteredSlashActions = useMemo(() => (slashQuery === null ? [] : filterSlash(slashActions, slashQuery)), [slashQuery, slashActions]);
  const slashOpen = slashQuery !== null && !slashDismissed && filteredSlashActions.length > 0;
  useEffect(() => { setSlashIdx(0); }, [slashQuery]);

  // @ Mentions detection when typing `@<query>` (either empty or immediately after whitespace)
  const mentionMatch = !slashOpen ? /(?:^|\s)@([^\s@\n]*)$/.exec(inputText) : null;
  const mentionQuery = mentionMatch ? mentionMatch[1] : null;
  // What the list needs depends on the prefix: git:, chat:, docs:, rule:, or files, folders and agents.
  const mentionModeNow = mentionQuery === null ? null : mentionMode(mentionQuery);
  const mentionModeKey = mentionModeNow ? mentionModeNow.mode : '';
  const mentionRest = mentionModeNow ? mentionModeNow.rest : '';
  const mentionActive = mentionQuery !== null && !mentionDismissed;
  // Git, docs and rules are read once when their list opens (the typed rest only filters them).
  useEffect(() => {
    if (!mentionActive || !['git', 'docs', 'rule', 'notepad'].includes(mentionModeKey)) return;
    let cancelled = false;
    const api = window.autobot || {};
    const take = (p, fn) => Promise.resolve(p).then((r) => { if (!cancelled) fn(r); }).catch(() => {});
    if (mentionModeKey === 'git') { if (api.mentionGit) take(api.mentionGit(cwd), (r) => setMentionGit(r && r.ok ? r : null)); }
    else if (mentionModeKey === 'docs') { if (api.docsList) take(api.docsList(), (r) => setMentionDocs((r && r.sources) || [])); }
    else if (mentionModeKey === 'notepad') { if (api.notepadsList) take(api.notepadsList(cwd), (r) => setMentionNotepads((r && r.notepads) || [])); }
    else if (api.mentionRules) take(api.mentionRules(cwd), (r) => setMentionRules((r && r.rules) || []));
    return () => { cancelled = true; };
  }, [mentionActive, mentionModeKey, cwd]);
  // Past chats are searched as you type; files and folders follow the query.
  useEffect(() => {
    if (!mentionActive || ['git', 'docs', 'rule', 'notepad'].includes(mentionModeKey)) return;
    let cancelled = false;
    const api = window.autobot || {};
    const take = (p, fn) => Promise.resolve(p).then((r) => { if (!cancelled) fn(r); }).catch(() => {});
    if (mentionModeKey === 'chat') { if (api.mentionChats) take(api.mentionChats(mentionRest, { excludeId: convId || '' }), (r) => setMentionChats((r && r.results) || [])); }
    else if (api.listWorkspaceFiles) take(api.listWorkspaceFiles(cwd, mentionQuery, { dirs: true }), (list) => { if (Array.isArray(list)) setMentionFiles(list); });
    return () => { cancelled = true; };
  }, [mentionActive, mentionQuery, mentionModeKey, mentionRest, cwd, convId]);
  // Agents are read once when the list opens: every agent file is read from disk (0.2 s with many), which was done for each letter.
  useEffect(() => {
    if (!mentionActive || ['git', 'docs', 'rule', 'notepad', 'chat'].includes(mentionModeKey) || !window.autobot?.listAgentDefs) return undefined;
    let cancelled = false;
    Promise.resolve(window.autobot.listAgentDefs(cwd)).then((defs) => { if (!cancelled && Array.isArray(defs)) setFetchedAgents(defs); }).catch(() => {});
    return () => { cancelled = true; };
  }, [mentionActive, mentionModeKey, cwd]);

  const mentionItems = useMemo(() => {
    if (mentionQuery === null) return [];
    const byName = new Map();
    for (const a of BUILTIN_MENTION_AGENTS) byName.set(a.name.toLowerCase(), a);
    for (const src of [fetchedAgents, customAgents]) {
      for (const a of (Array.isArray(src) ? src : [])) {
        if (!a || !a.name) continue;
        byName.set(String(a.name).toLowerCase(), { name: a.name, description: a.description || a.role || 'Custom sub-agent' });
      }
    }
    return buildMentionItems(mentionQuery, { agents: [...byName.values()], files: mentionFiles, git: mentionGit, chats: mentionChats, docs: mentionDocs, rules: mentionRules, notepads: mentionNotepads });
  }, [mentionQuery, mentionFiles, customAgents, fetchedAgents, mentionGit, mentionChats, mentionDocs, mentionRules, mentionNotepads]);
  const mentionOpen = mentionQuery !== null && !mentionDismissed && mentionItems.length > 0;
  const pointerMoved = usePointerMoved(slashOpen ? 'slash' : mentionOpen ? 'mention' : ''); // a resting mouse does not choose
  useEffect(() => { setMentionIdx(0); }, [mentionQuery]);

  const sizedRef = useRef({ el: null, n: 0, lines: 0, w: 0 });
  const resizeTextarea = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    try {
      // One more letter on the same line changes no height. Asking for it anew ('auto') lays out the whole chat above, twice.
      const was = sizedRef.current; const now = sizedRef.current = { el, n: el.value.length, lines: el.value.split('\n').length, w: el.clientWidth };
      if (was.el === el && now.n >= was.n && now.lines >= was.lines && now.w === was.w && (el.scrollHeight <= el.clientHeight || el.style.height === '200px')) return;
      el.style.height = 'auto';
      const next = Math.min(200, Math.max(24, el.scrollHeight || 24));
      el.style.height = next + 'px';
      el.style.overflowY = el.scrollHeight > 200 ? 'auto' : 'hidden';
    } catch (_) {}
  }, [inputRef]);

  const syncInputState = useCallback((val) => {
    setInputText(drawnText(val));
    setHasText(!!String(val || '').trim());
    setSlashDismissed(false);
    setMentionDismissed(false);
    resizeTextarea();
  }, [resizeTextarea]);

  useEffect(() => {
    resizeTextarea();
  }, [inputText, resizeTextarea]);


  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onClipImage = (ev) => {
      if (wbHiddenRef.current) return; // the hidden workbench's composer hears it too: the picture came twice
      const detail = ev && ev.detail;
      if (!detail || !detail.hasImage || !detail.dataUrl) return;
      const addHere = bindAttachments ? bindAttachments() : setAttachments;
      addHere((a) => [...a, {
        id: uid(),
        name: `clipboard-image-${Date.now()}.png`,
        size: detail.dataUrl.length,
        isImage: true,
        dataUrl: detail.dataUrl,
      }]);
      resizeTextarea();
    };
    window.addEventListener('akron:clipboard-image', onClipImage);
    return () => window.removeEventListener('akron:clipboard-image', onClipImage);
  }, [setAttachments, bindAttachments, resizeTextarea]);

  const applySlashItem = useCallback((item, mode = 'enter') => {
    if (!item || !inputRef.current) return;
    const el = inputRef.current;
    if (mode === 'tab' || item.takesArgs) {
      const next = '/' + item.name + ' ';
      el.value = next;
      syncInputState(next);
      el.focus();
      try { el.setSelectionRange(next.length, next.length); } catch (_) {}
      setSlashDismissed(true);
      return;
    }
    el.value = '';
    syncInputState('');
    runSlashCommand(item.name);
  }, [inputRef, runSlashCommand, syncInputState]);

  const applyMentionItem = useCallback((item) => {
    if (!item || item.disabled || !inputRef.current) return;
    if (item.action === 'addDocs') { setMentionDismissed(true); setAddDocsOpen(true); return; }
    const el = inputRef.current;
    const cur = el.value || '';
    const updated = cur.replace(/(^|\s)@([^\s@\n]*)$/, '$1' + item.insert);
    el.value = updated;
    syncInputState(updated);
    el.focus();
    try { el.setSelectionRange(updated.length, updated.length); } catch (_) {}
    if (item.mentionLabel) rememberMentionLabel(item.insert.trim(), item.mentionLabel);
    // A kind row ("@git") opens its own list: the composer now ends in "@git:", so keep the list open.
    if (!item.drill) setMentionDismissed(true);
  }, [inputRef, syncInputState]);

  // "+ Add docs" finished: the new source is indexing; mention it right away.
  const onDocsAdded = useCallback((name) => {
    setAddDocsOpen(false);
    const el = inputRef.current;
    if (!el || !name) return;
    const cur = el.value || '';
    const token = '@docs:' + name + ' ';
    const updated = /(^|\s)@([^\s@\n]*)$/.test(cur) ? cur.replace(/(^|\s)@([^\s@\n]*)$/, '$1' + token) : (cur && !/\s$/.test(cur) ? cur + ' ' : cur) + token;
    el.value = updated;
    syncInputState(updated);
    rememberMentionLabel(token.trim(), 'docs: ' + name);
    setMentionDismissed(true);
    el.focus();
  }, [inputRef, syncInputState]);

  const attachFolderContext = useCallback(async () => {
    setAddCtxOpen(false);
    if (!window.autobot || !window.autobot.pickFolder) return;
    const addHere = bindAttachments ? bindAttachments() : setAttachments; // the chat the picker opened from
    const dir = await window.autobot.pickFolder();
    if (!dir) return;
    let listing = '';
    try {
      const files = await window.autobot.listWorkspaceFiles(dir, '');
      if (Array.isArray(files) && files.length) {
        listing = '\nFiles:\n' + files.slice(0, 30).map((f) => `- ${f.path}`).join('\n');
      }
    } catch (_) {}
    const folderName = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
    addHere((a) => [...a, {
      name: `📁 ${folderName}`,
      path: dir,
      size: 0,
      isText: true,
      content: `Attached workspace folder context: ${dir}${listing}`,
    }]);
  }, [setAttachments, bindAttachments]);

  const attachBrowserContext = useCallback(async () => {
    setAddCtxOpen(false);
    const addHere = bindAttachments ? bindAttachments() : setAttachments; // the chat the menu opened in
    try {
      const ext = window.autobot && window.autobot.extBridgeStatus ? await window.autobot.extBridgeStatus() : null;
      const liveTab = ext && Array.isArray(ext.tabs) && ext.tabs.find((t) => t.active) || (ext && ext.tabs && ext.tabs[0]);
      if (liveTab && liveTab.url) {
        addHere((a) => [...a, {
          name: `🌐 ${liveTab.title || liveTab.url}`,
          path: liveTab.url,
          size: 0,
          isText: true,
          content: `External Browser tab context (Akron Browser Bot):\nTitle: ${liveTab.title || ''}\nURL: ${liveTab.url}`,
        }]);
        return;
      }
      const inAppUrl = window.autobot && window.autobot.browserGetURL ? await window.autobot.browserGetURL() : '';
      if (inAppUrl) {
        const title = await window.autobot.browserGetTitle().catch(() => '');
        const text = await window.autobot.browserRead().catch(() => '');
        addHere((a) => [...a, {
          name: `🌐 ${title || inAppUrl}`,
          path: inAppUrl,
          size: String(text || '').length,
          isText: true,
          content: `Built-in Browser context:\nTitle: ${title || ''}\nURL: ${inAppUrl}\n\n${String(text || '').slice(0, 12000)}`,
        }]);
        return;
      }
    } catch (_) {}
    toggleSessionPane('browser');
  }, [setAttachments, bindAttachments, toggleSessionPane]);

  const triggerMentionInsert = useCallback(() => {
    setAddCtxOpen(false);
    if (!inputRef.current) return;
    const el = inputRef.current;
    const cur = el.value || '';
    const next = cur && !/\s$/.test(cur) ? cur + ' @' : cur + '@';
    el.value = next;
    syncInputState(next);
    el.focus();
    try { el.setSelectionRange(next.length, next.length); } catch (_) {}
  }, [inputRef, syncInputState]);

  // + → Figma design: start a prompt that imports a Figma frame into code. The agent uses
  // the Figma connector (access token or desktop app) when one is connected, and says
  // which one to connect when none is.
  const triggerFigmaInsert = useCallback(() => { setAddCtxOpen(false); setFigmaOpen(true); }, []);
  const insertFigmaPrompt = useCallback((text) => {
    if (!inputRef.current) return;
    const el = inputRef.current;
    const next = (el.value && !el.value.endsWith(' ') && el.value.trim() ? el.value + '\n' : '') + appText(text);
    el.value = next;
    syncInputState(next);
    el.focus();
    try { el.setSelectionRange(next.length, next.length); } catch (_) {}
  }, [inputRef, syncInputState]);
  const triggerActionsInsert = useCallback(() => {
    setAddCtxOpen(false);
    refreshSlashActions();
    if (!inputRef.current) return;
    const el = inputRef.current;
    const cur = el.value || '';
    const next = cur.startsWith('/') ? cur : '/';
    el.value = next;
    syncInputState(next);
    el.focus();
    try { el.setSelectionRange(next.length, next.length); } catch (_) {}
  }, [inputRef, syncInputState, refreshSlashActions]);
  const voice = useComposerVoice({
    inputRef, inputText, changed: syncInputState, settings, convId, hiddenRef: wbHiddenRef,
    onError: (msg) => { if (onVoiceError) onVoiceError(msg); },
  });
  useEffect(() => {
    setDictating(voice.state !== 'idle');
  }, [voice.state, setDictating]);
  // Tracks whether the composer holds text so that, while a reply is streaming,
  // the send arrow can appear alongside the stop button (Example parity: type a
  // follow-up mid-stream and the arrow queues it instead of being lost).
  const [hasText, setHasText] = useState(() => !!((inputRef.current && inputRef.current.value) || '').trim());
  const permWrapRef = useRef(null);
  const [keyStatus, setKeyStatus] = useState(() => loadJSON('autobot:keyStatus', {}));
  const [keyProbing, setKeyProbing] = useState(false);
  // The probe effects read the cache through a ref: having keyStatus in their
  // deps while they also write it re-ran them on every verdict.
  const keyStatusRef = useRef(keyStatus);
  keyStatusRef.current = keyStatus;
  // Local model discovery: an Ollama box only runs the models that were pulled,
  // so the preset's hard-coded `llama3.1` pointed at a model that often does not
  // exist (404 → "cannot use"), and nothing else ever showed up in the picker.
  const [ollama, setOllama] = useState({});
  const [ollamaBusy, setOllamaBusy] = useState(false);
  // Subscription accounts (Claude Max, ChatGPT, Antigravity, Grok). The
  // renderer only ever sees non-secret metadata; tokens are minted in main.
  const [provOauth, setProvOauth] = useState(null);
  const [provBusy, setProvBusy] = useState('');
  const [provNotice, setProvNotice] = useState('');
  // Bearer providers (xAI/Grok) have no browser flow: the user pastes a key.
  const [provToken, setProvToken] = useState({});
  // Manual code sign-in: the authorize page shows the code, the user pastes it
  // back. Used when the browser cannot reach the loopback listener.
  const [provManual, setProvManual] = useState(null);
  const provManualRef = useRef(null); // the flow this bar started: results of other windows' / panels' flows are not ours (hunt 57 item 12)
  provManualRef.current = provManual;
  // Live model inventory per provider (`autobot:providerModels`). The accounts
  // expose 5–40 models each and they change, so the picker asks the provider
  // instead of shipping a stale hardcoded list. Values carry the resolved
  // context window used for the per-model label and the auto-compact budget.
  const [provModels, setProvModels] = useState({});
  const [paidProviders, setPaidProviders] = useState([]);
  // The primary provider's own remote endpoint (Settings → LLM Provider, Custom preset): its live
  // /models list, fetched in main with the key held for exactly that base, cached per base (no key here).
  const [customEps, setCustomEps] = useState(() => loadJSON('autobot:customEndpointModels', {}) || {});
  const customEpsRef = useRef(customEps);
  customEpsRef.current = customEps;
  const customEpsBusy = useRef(new Set());

  // Context ring in the composer: measure the window of the model that served
  // the last turn. `provider.model` is right on a fresh chat, but switching
  // models (or sitting on a gateway alias like `auto`) would otherwise rescale
  // an existing conversation against the wrong window.
  const ctxWindow = resolveEffectiveContextWindow(provider, lastUsage);

  const loadPaidProviders = useCallback(async () => {
    try {
      if (!window.autobot || typeof window.autobot.orchPaidProvidersGet !== 'function') return;
      const res = await window.autobot.orchPaidProvidersGet();
      const list = Array.isArray(res) ? res : (res && Array.isArray(res.providers) ? res.providers : []);
      setPaidProviders(list);
    } catch (_) {}
  }, []);

  // Reload on every picker open, not only on mount: a provider added in Settings (or by Akron
  // itself) while this chat box is open must show up without restarting the app.
  useEffect(() => {
    loadPaidProviders();
  }, [loadPaidProviders, modelMenuOpen]);

  const loadProvOauth = useCallback(async () => {
    const r = await Promise.resolve(window.autobot.providerStatus()).catch(() => null);
    if (r && r.ok && r.status) setProvOauth(r.status);
    return r && r.status;
  }, []);

  const loadProvModels = useCallback(async (provId, account) => {
    if (!provId || !window.autobot.providerModels) return null;
    // Cache under the account-specific key when we know it, and always also
    // under the bare provider id so the warm-up fetch and the picker agree.
    const key = account ? provId + ':' + account : provId;
    try {
      const r = await window.autobot.providerModels(key);
      if (r && r.ok) {
        setProvModels((m) => (account ? { ...m, [provId]: r, [key]: r } : { ...m, [provId]: r }));
        // Share the resolved windows with the `/context` command, which runs
        // outside this component and cannot see this state.
        try {
          const cache = loadJSON(MODEL_WINDOW_CACHE, {}) || {};
          const caps = loadJSON(MODEL_CAPABILITY_CACHE, {}) || {};
          for (const m of r.models || []) {
            if (!m || !m.id) continue;
            if (m.contextWindow > 0) cache[m.id] = m.contextWindow;
            caps[m.id] = {
              thinking: m.thinking !== undefined ? !!m.thinking : undefined,
              thinkingLevels: Array.isArray(m.thinkingLevels) ? m.thinkingLevels : undefined,
              thinkingVariants: m.thinkingVariants || undefined,
            };
          }
          saveJSON(MODEL_WINDOW_CACHE, cache);
          saveJSON(MODEL_CAPABILITY_CACHE, caps);
        } catch (_) {}
        return r;
      }
    } catch (_) {}
    return null;
  }, []);

  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent) return undefined;
    return window.autobot.onEvent((evt) => {
      if (!evt || evt.type !== 'model-catalog-updated' || !evt.providerId || !Array.isArray(evt.models)) return;
      const r = { ok: true, providerId: evt.providerId, live: true, count: evt.models.length, models: evt.models };
      setProvModels((prev) => ({
        ...prev,
        [evt.providerId]: r,
        ...(evt.accountId ? { [evt.accountId]: r } : {}),
      }));
      try {
        const cache = loadJSON(MODEL_WINDOW_CACHE, {}) || {};
        const caps = loadJSON(MODEL_CAPABILITY_CACHE, {}) || {};
        for (const m of evt.models) {
          if (!m || !m.id) continue;
          if (m.contextWindow > 0) cache[m.id] = m.contextWindow;
          caps[m.id] = {
            thinking: m.thinking !== undefined ? !!m.thinking : undefined,
            thinkingLevels: Array.isArray(m.thinkingLevels) ? m.thinkingLevels : undefined,
            thinkingVariants: m.thinkingVariants || undefined,
          };
        }
        saveJSON(MODEL_WINDOW_CACHE, cache);
        saveJSON(MODEL_CAPABILITY_CACHE, caps);
      } catch (_) {}
    });
  }, []);

  useEffect(() => {
    if (modelMenuOpen) {
      loadProvOauth();
      loadPaidProviders();
    }
  }, [modelMenuOpen, loadProvOauth, loadPaidProviders]);

  const [autoRouterInfo, setAutoRouterInfo] = useState(null);
  useEffect(() => {
    let alive = true;
    if (window.autobot && typeof window.autobot.autoRouterGet === 'function') {
      window.autobot.autoRouterGet().then((res) => {
        if (alive && res && res.ok) setAutoRouterInfo(res);
      }).catch(() => {});
    }
    return () => { alive = false; };
  }, [modelMenuOpen]);
  const managedRouter = Boolean(autoRouterInfo && autoRouterInfo.managed);
  const hasDeepSeekKey = Boolean((settings && settings.autoRouter && settings.autoRouter.hasKey) || (autoRouterInfo && autoRouterInfo.hasKey));

  // Warm the per-provider model lists as soon as the menu opens so the picker
  // shows every model (and its window) without a second click. The account the
  // conversation is actually using is fetched first — that is the one whose
  // catalog the composer pill reports.
  useEffect(() => {
    if (!modelMenuOpen || !provOauth) return;
    const sel = String(provider.oauthProvider || '');
    for (const pv of provOauth.providers || []) {
      const accounts = pv.accounts || [];
      if (!accounts.length) continue;
      const acct = sel.startsWith(pv.id + ':') ? sel.slice(pv.id.length + 1) : '';
      if (acct && accounts.some((a) => a.account === acct)) loadProvModels(pv.id, acct);
      else loadProvModels(pv.id);
    }
  }, [modelMenuOpen, provOauth, provider.oauthProvider, loadProvModels]);

  // Sign in / import / sign out always refresh the list so the picker reflects
  // the real account state (never an optimistic guess).
  //
  // Claude is special: its credential is owned by the Claude Code CLI, so this
  // surface drives the CLI's own login (the same flow Settings → Accounts uses)
  // instead of a second independent OAuth, which would sign the CLI out.
  const claudeSignIn = useClaudeReconnect({ t: T, onChanged: loadProvOauth });

  // Stop a browser sign-in that is still waiting for the redirect. Without this
  // the row spins until the 10-minute timeout when the browser never returns.
  const cancelBrowserSignIn = async (id) => {
    try { await window.autobot.providerSignInCancel(id); } catch (_) {}
  };

  const providerAction = async (kind, id, account) => {
    if (kind === 'signin' && id === 'claude') return claudeSignIn.start();
    setProvBusy(kind + ':' + (id || ''));
    try {
      let r;
      if (kind === 'signin') r = await window.autobot.providerSignIn(id);
      else if (kind === 'signout') r = await window.autobot.providerSignOut(id, account);
      else if (kind === 'import') r = await window.autobot.providerImport();
      else if (kind === 'autoheal') r = await window.autobot.providerAutoHeal({ importMissing: true });
      else if (kind === 'bearer') r = await window.autobot.providerAddBearer(id, account);
      if (r && r.cancelled) {
        // The user stopped it — that is not a failure and must not read like one.
        setProvNotice('Sign-in cancelled — no account was added.');
      } else if (kind === 'autoheal' && r && r.ok !== false) {
        setProvNotice(`Auto-Heal: repaired ${r.healed || 0} · imported ${r.imported || 0} · ${r.healthy || 0} healthy.`);
      } else if (kind === 'import' && r && r.ok !== false && r.result) {
        // A scan that finds nothing new must still say so — otherwise the button
        // flashes "Scanning…" and appears dead.
        const im = (r.result.imported || []).length;
        const sk = (r.result.skipped || []).length;
        const er = (r.result.errors || []).length;
        const parts = ['Imported ' + im];
        if (sk) parts.push('already present ' + sk);
        if (er) parts.push('failed ' + er);
        setProvNotice(parts.join(' · ') + (im ? '.' : ' — nothing new to import.'));
      } else if (r && r.ok === false && r.error) {
        // One human line, never a stack trace or raw markup.
        setProvNotice(String(r.error).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220));
      } else {
        setProvNotice('');
        if (kind === 'bearer') setProvToken({});
      }
      await loadProvOauth();
      return r;
    } finally {
      setProvBusy('');
    }
  };

  // Start the paste-the-code fallback: no loopback listener, the provider page
  // shows a code and we hand it back. This is what the Claude CLI does when it
  // cannot get the browser to return to localhost.
  const startManualSignIn = async (id) => {
    setProvBusy('manual:' + id);
    try {
      const r = await window.autobot.providerSignInManual(id);
      if (!r || r.ok === false) {
        setProvNotice(String((r && r.error) || 'could not start sign-in').replace(/<[^>]*>/g, ' ').slice(0, 220));
        return;
      }
      setProvNotice('');
      setProvManual({ flowId: r.flowId, provId: id, url: r.url || '', code: '', sent: false });
    } catch (e) {
      setProvNotice(String((e && e.message) || 'could not start sign-in').slice(0, 220));
    } finally {
      setProvBusy('');
    }
  };

  const submitManualCode = async () => {
    const m = provManual;
    if (!m || !String(m.code || '').trim()) return;
    setProvBusy('manual:' + m.provId);
    try {
      const r = await window.autobot.providerSubmitCode(m.flowId, String(m.code).trim());
      if (r && r.ok === false) {
        setProvNotice(String(r.error || 'paste the code the sign-in page shows').slice(0, 220));
        return;
      }
      setProvNotice('');
      setProvManual({ ...m, code: '', sent: true });
    } finally {
      setProvBusy('');
    }
  };

  // The main process reports the outcome of a manual sign-in here — success
  // brings a new account (refresh the list), failure is one human line.
  useEffect(() => {
    if (!window.autobot.onProviderManualResult) return undefined;
    return window.autobot.onProviderManualResult(async (flowId, result) => {
      const mine = provManualRef.current;
      if (!mine || mine.flowId !== flowId) return; // another component's sign-in (Settings, a second window)
      setProvManual((cur) => (cur && cur.flowId === flowId ? null : cur));
      if (result && result.ok) {
        setProvNotice('');
        await loadProvOauth();
      } else {
        setProvNotice(String((result && result.error) || 'sign-in did not complete').replace(/<[^>]*>/g, ' ').slice(0, 220));
      }
    });
  }, [loadProvOauth]);

  const scanOllama = useCallback(async () => {
    const bases = new Set();
    for (const p of PRESETS) {
      const b = normBase(p.baseURL);
      if (b && LOCAL_BASE.test(b)) bases.add(b);
    }
    const activeBase = normBase(provider.baseURL);
    if (activeBase && LOCAL_BASE.test(activeBase)) bases.add(activeBase);
    if (!bases.size) return {};
    // A keyed local router (FreeLLMAPI on :3001) refuses an anonymous
    // GET /models, so the scan must carry the same bearer the turn will use —
    // otherwise a working endpoint renders as "not set up" and lists nothing.
    const keyForBase = (b) => resolveLoopbackKey(b, providerKeys, provider);
    const found = {};
    for (const b of bases) {
      const res = await Promise.resolve(window.autobot.ollamaModels(b, keyForBase(b))).catch(() => null);
      if (res) found[b] = res;
    }
    setOllama((prev) => ({ ...prev, ...found }));
    return found;
  }, [provider, providerKeys]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    scanOllama();
  }, [modelMenuOpen, scanOllama]);

  const cleanProviderSwitch = useCallback((prev, patch) => {
    const next = { ...(prev || {}), ...(patch || {}) };
    delete next.name;
    delete next.type;
    delete next.lastDirectModel;
    return next;
  }, []);

  // One-click "Connect Ollama": start the server if it is not up, then jump
  // straight onto the first installed model.
  const connectOllama = async () => {
    setOllamaBusy(true);
    try {
      const r = await Promise.resolve(window.autobot.ollamaServe('start')).catch(() => null);
      const found = await scanOllama();
      const base = normBase((r && r.base) || 'http://localhost:11434/v1');
      const scan = (r && r.ok ? r : null) || found[base] || null;
      const first = scan && scan.models && scan.models[0];
      if (first) {
        setProvider((v) => cleanProviderSwitch(v, {
          baseURL: base,
          model: first.name,
          apiKey: '',
          supportsTools: true,
          maxTokens: 32000,
          contextWindow: 0,
          routingMode: 'direct',
          oauthProvider: '',
          transport: '',
          accessToken: '',
          oauth: false,
        }));
        if (setOrchestrator && orchestrator && orchestrator.enabled) {
          setOrchestrator({ ...orchestrator, enabled: false });
        }
        setModelMenuOpen(false);
      }
      return { ok: !!first, detail: (r && r.detail) || (scan && scan.detail) || '' };
    } finally {
      setOllamaBusy(false);
    }
  };

  const keyFor = useCallback((p) => {
    return (p && p.apiKey) || resolveLoopbackKey(p && p.baseURL, providerKeys, provider);
  }, [providerKeys, provider]);

  // When the picker opens (or a key changes), ask each configured endpoint for
  // its status once — a cheap authenticated GET /models, no tokens burned.
  // Entries are stamped with the key signature + timestamp; anything stale is
  // re-probed and anything whose signature no longer matches is ignored.
  useEffect(() => {
    if (!modelMenuOpen) return;
    const seen = new Set();
    const targets = [];
    for (const p of PRESETS) {
      const base = normBase(p.baseURL);
      if (!base) continue;
      const apiKey = keyFor(p);
      if (!apiKey && !LOCAL_BASE.test(base)) continue;
      const sig = base + '|' + keySig(apiKey);
      if (seen.has(sig)) continue;
      seen.add(sig);
      if (statusOf(keyStatusRef.current, base, apiKey)) continue; // fresh verdict already cached
      targets.push({ baseURL: base, apiKey });
    }
    if (!targets.length) return;
    let cancelled = false;
    setKeyProbing(true);
    Promise.resolve(window.autobot.probeProviders(targets)).then((res) => {
      if (cancelled || !res || res._error) return;
      const sigByBase = {};
      for (const t of targets) sigByBase[normBase(t.baseURL)] = keySig(t.apiKey);
      const at = Date.now();
      setKeyStatus((prev) => {
        const next = { ...prev };
        for (const [base, v] of Object.entries(res)) {
          next[base] = { state: v.state, detail: v.detail, sig: sigByBase[base] || '', at };
        }
        saveJSON('autobot:keyStatus', next);
        return next;
      });
    }).catch(() => {}).finally(() => { if (!cancelled) setKeyProbing(false); });
    // A cancelled probe must not leave "checking keys…" stuck in the header.
    return () => { cancelled = true; setKeyProbing(false); };
  }, [modelMenuOpen, keyFor]);

  // The composer pill mirrors the active endpoint, so probe it once on load too.
  useEffect(() => {
    if (modelMenuOpen) return;
    const base = normBase(provider.baseURL);
    if (!base) return;
    const apiKey = resolveLoopbackKey(base, providerKeys, provider);
    if (!apiKey && !LOCAL_BASE.test(base)) return;
    if (statusOf(keyStatusRef.current, base, apiKey)) return;
    let cancelled = false;
    Promise.resolve(window.autobot.probeProviders([{ baseURL: base, apiKey }])).then((res) => {
      if (cancelled || !res || res._error) return;
      const v = res[base];
      if (!v) return;
      setKeyStatus((prev) => {
        const next = { ...prev, [base]: { state: v.state, detail: v.detail, sig: keySig(apiKey), at: Date.now() } };
        saveJSON('autobot:keyStatus', next);
        return next;
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [provider, providerKeys, modelMenuOpen]);

  // Which custom endpoints the picker lists: the primary provider's base, plus up to three it listed
  // before (so switching to another model does not hide them), when no preset or paid provider already
  // covers that base and the app holds a key for it.
  const customTargets = useMemo(() => {
    const cand = [normBase(provider.baseURL), ...Object.entries(customEps || {})
      .sort((a, b) => ((b[1] && b[1].at) || 0) - ((a[1] && a[1].at) || 0))
      .slice(0, 3).map(([b]) => normBase(b))];
    const out = [];
    for (const b of cand) {
      if (!b || out.includes(b)) continue;
      if (!isUncoveredRemoteBase(b, PRESETS, paidProviders)) continue;
      if (!resolveLoopbackKey(b, providerKeys, provider)) continue;
      out.push(b);
    }
    return out;
  }, [provider, providerKeys, paidProviders, customEps]);
  const customTargetsSig = customTargets.join('\n');
  // Each target's key signature: a key change fetches that endpoint's list again.
  const customKeySigs = useMemo(() => {
    const m = {};
    for (const b of customTargets) m[b] = customEpKeySig(resolveLoopbackKey(b, providerKeys, provider));
    return m;
  }, [customTargets, providerKeys, provider]);
  const customKeysSig = customTargets.map((b) => b + '=' + customKeySigs[b]).join('\n');
  const customLatestRef = useRef({ targets: customTargets, sigs: customKeySigs });
  customLatestRef.current = { targets: customTargets, sigs: customKeySigs };
  const [customEpsTick, setCustomEpsTick] = useState(0);

  // Fetch each target's /models when the picker opens or the provider's base changes; a cached list is
  // reused for CUSTOM_ENDPOINT_TTL, so the endpoint is not asked again on every render or open.
  useEffect(() => {
    if (!customTargets.length || !window.autobot || typeof window.autobot.primaryProviderModels !== 'function') return undefined;
    if (!modelMenuOpen && !customTargets.includes(normBase(provider.baseURL))) return undefined;
    for (const base of customTargets) {
      const sig = customKeySigs[base] || '';
      if (customEpFresh((customEpsRef.current || {})[base], sig)) continue;
      if (customEpsBusy.current.has(base)) continue;
      customEpsBusy.current.add(base);
      Promise.resolve(window.autobot.primaryProviderModels(base)).catch(() => null).then((r) => {
        customEpsBusy.current.delete(base);
        const now = customLatestRef.current;
        const sigNow = (now.sigs || {})[base] || '';
        // The key changed while this fetch ran: fetch again with the new one (this reply is dropped).
        if (now.targets.includes(base) && sigNow !== sig) { setCustomEpsTick((t) => t + 1); return; }
        setCustomEps((cur) => {
          const next = customEpsAfterFetch(cur, base, r, { targets: now.targets, sig, sigNow });
          if (next !== cur) saveJSON('autobot:customEndpointModels', next);
          return next;
        });
      });
    }
    return undefined;
  }, [modelMenuOpen, provider.baseURL, customTargetsSig, customKeysSig, customEpsTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeBase = normBase(provider.baseURL);
  const activeKey = resolveLoopbackKey(activeBase, providerKeys, provider);
  const activeKeyState = statusOf(keyStatus, activeBase, activeKey);
  const activeDot = activeKeyState ? (activeKeyState.state === 'ok' ? 'ok' : (activeKeyState.state === 'out' || activeKeyState.state === 'badkey') ? 'out' : null) : null;
  const modelMenuRef = useRef(null);
  const modelWrapRef = useRef(null);
  useDismiss(modelMenuOpen, [modelWrapRef], () => setModelMenuOpen(false));

  // What the picker lists: every preset, except a reachable Ollama preset, which
  // expands into one row per model the server actually reports.
  // Memoized: SessionModelList memoizes its 1000-row grouping on `rows`, which
  // a fresh array every render defeated.
  const pickerRows = useMemo(() => {
  const pickerRows = [];
  const seenPairs = new Set();
  // Item 111 F5: Akron's router answers on :3001 and on its :31415 stand-in (or forwards to the
  // FreeLLMAPI app there), so while :3001 is up both list one catalog: show it once, under :3001.
  const routerKey = routerDedupeKey(ollama);
  for (const p of PRESETS) {
    const base = normBase(p.baseURL);
    const scan = ollama[base];
    if (scan && scan.ok && scan.models && scan.models.length) {
      // A local router lists its whole catalog. Label it for what it is
      // ("live" = the key authenticated the endpoint) and keep the model the
      // user already picked selectable even when it is a router alias that the
      // catalog does not enumerate (FreeLLMAPI's `auto:fast`).
      const isOllamaBase = /:11434\b/.test(base);
      const list = scan.models.slice();
      if (base === normBase(provider.baseURL) && provider.model && !list.some((m) => m.name === provider.model)) {
        list.unshift({ name: provider.model, size: 0, family: '' });
      }
      // Plan item 29b: a router (thousands of models) lists its own aliases (auto, auto:fast) first,
      // labelled as the router, so its row is easy to find and does not move while the catalog
      // loads; a name seen twice on one endpoint is one row; "electronhub/auto" keeps its prefix
      // instead of becoming one of many identical "auto" rows.
      const isRouter = !isOllamaBase && list.length > 40;
      const isAlias = (n) => isRouter && /^auto(?::[\w.-]+)?$/i.test(String(n || ''));
      const ordered = isRouter ? [...list.filter((m) => isAlias(m.name)), ...list.filter((m) => !isAlias(m.name))] : list;
      for (const m of ordered) {
        const pair = routerKey(base) + '|' + String(m.name || '').toLowerCase();
        if (!m.name || seenPairs.has(pair)) continue;
        seenPairs.add(pair);
        const parts = String(m.name).replace(/:latest$/, '').split('/');
        const rawLabel = parts.pop();
        const ctxMatch = rawLabel.match(/^\[ctx:(\d+)\]\s*/i);
        let ctxBadge = '';
        if (ctxMatch) {
          const n = parseInt(ctxMatch[1], 10);
          ctxBadge = n >= 1000000 ? `${Math.round(n / 100000) / 10}M` : (n >= 1000 ? `${Math.round(n / 1024)}K` : String(n));
        }
        const shortLabel = rawLabel.replace(/^\[ctx:\d+\]\s*/i, '');
        pickerRows.push({
          key: base + '|' + m.name,
          preset: p,
          model: m.name,
          label: isAlias(m.name) ? `${shortLabel} · router` : (parts.length ? `${shortLabel} · ${parts.join('/')}` : shortLabel),
          ctxBadge,
          prov: p.name.replace(/\s*\(.*\)$/, '') + (isOllamaBase ? ' · installed' : ' · live'),
          local: true,
          ...(isAlias(m.name) ? { routerAlias: true } : {}),
        });
      }
      continue;
    }
    if (base && p.model) {
      const pair = routerKey(base) + '|' + String(p.model).toLowerCase();
      if (routerKey(base) !== endpointKey(base) && seenPairs.has(pair)) continue;
      seenPairs.add(pair);
    }
    pickerRows.push({ key: p.name, preset: p, model: p.model, label: (p.model || 'custom').split('/').pop(), prov: p.name });
  }
  for (const p of (Array.isArray(paidProviders) ? paidProviders : [])) {
    if (!p || !p.baseURL) continue;
    const base = normBase(p.baseURL);
    if (!base) continue;
    // A detected-from-Settings entry for a custom endpoint is listed below with its whole live /models list.
    if (p.detectedFromSettings && customTargets.includes(base)) continue;
    const hasConfiguredKey = Boolean(p.hasKey || resolveLoopbackKey(base, providerKeys, provider));
    if (!p.custom && !hasConfiguredKey) continue;
    const list = Array.isArray(p.models) && p.models.length
      ? p.models
      : (p.model ? [{ id: p.model, label: p.model, contextWindow: Number(p.contextWindow) || 0 }] : []);
    for (const m of list) {
      const mid = String((m && (m.id || m.model)) || m || '').trim();
      if (!mid) continue;
      const pairKey = endpointKey(base) + '|' + mid.toLowerCase();
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      const ctxWin = Number((m && m.contextWindow) || p.contextWindow) || 0;
      const ctxBadge = ctxWin >= 1000000
        ? `${Math.round(ctxWin / 100000) / 10}M`
        : (ctxWin > 0 ? `${ctxWin % 1024 === 0 ? ctxWin / 1024 : Math.round(ctxWin / 1000)}K` : '');
      const preset = {
        name: p.name || p.id || mid,
        baseURL: p.baseURL,
        model: mid,
        apiKey: '',
        supportsTools: true,
        contextWindow: ctxWin,
        maxTokens: ctxWin > 0 && ctxWin <= 16384 ? 4096 : 32000,
      };
      pickerRows.push({
        key: 'paid|' + (p.id || base) + '|' + mid,
        preset,
        model: mid,
        label: String((m && m.label) || mid).split('/').pop(),
        ctxBadge,
        prov: (p.name || p.id || 'Custom') + (LOCAL_BASE.test(base) ? ' · local' : ' · custom'),
        local: Boolean(hasConfiguredKey || LOCAL_BASE.test(base)),
      });
    }
  }
  // The primary provider's own remote endpoint (Custom preset), with every model its /models lists.
  // A list fetched with another key is not shown (it is fetched again with the current one).
  const customEndpoints = customTargets.map((b) => { const e = (customEps || {})[b]; return { base: b, models: (e && (e.sig || '') === (customKeySigs[b] || '') && e.models) || [] }; });
  for (const r of customEndpointRows(customEndpoints, provider)) {
    const pair = endpointKey(r.preset.baseURL) + '|' + r.model.toLowerCase();
    if (seenPairs.has(pair)) continue;
    seenPairs.add(pair);
    pickerRows.push(r);
  }
  return pickerRows;
  }, [ollama, paidProviders, providerKeys, provider.baseURL, provider.model, provider.contextWindow, provider.supportsTools, customTargets, customEps, customKeySigs]);
  const pickerRowsRef = useRef(pickerRows); pickerRowsRef.current = pickerRows;
  const ollamaEmpty = PRESETS.some((p) => {
    const b = normBase(p.baseURL);
    return /:11434\b/.test(b) && ollama[b] && !(ollama[b].ok && ollama[b].models && ollama[b].models.length);
  });

  // Always start the popover at the top so Routing Mode (Auto DeepSeek & Orchestrator)
  // is never scrolled out of sight when a lower subscription model is active.
  useEffect(() => {
    if (!modelMenuOpen || !modelMenuRef.current) return;
    modelMenuRef.current.scrollTop = 0;
  }, [modelMenuOpen]);

  // The picker hangs off the model chip's right edge; in a narrow window (the
  // "Using your computer" panel) that pushed its left part off-screen. Slide it back in.
  useEffect(() => {
    if (!modelMenuOpen || !modelMenuRef.current) return;
    return keepInViewport(modelMenuRef.current);
  }, [modelMenuOpen]);

  // Permissions dropdown: outside-click dismiss + 1..5 shortcut selection (Example parity)
  useEffect(() => {
    if (!permOpen) return;
    const onDocDown = (e) => {
      if (permWrapRef.current && !permWrapRef.current.contains(e.target)) setPermOpen(false);
    };
    const onMenuKey = (e) => {
      if (e.key === 'Escape') { setPermOpen(false); return; }
      const n = parseInt(e.key, 10);
      if (!Number.isNaN(n) && n >= 1 && n <= PERM_MODES.length) {
        e.preventDefault();
        setPermissions(PERM_MODES[n - 1].id);
        setPermOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onMenuKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onMenuKey);
    };
  }, [permOpen, setPermissions]);

  const onDropFiles = async (e) => {
    e.preventDefault(); setDragOver(false);
    // An image or file dragged from a message in this or another chat.
    const akronAttRaw = e.dataTransfer?.getData?.(AKRON_ATTACHMENT_MIME);
    if (akronAttRaw) {
      try {
        const att = JSON.parse(akronAttRaw);
        if (att && (att.dataUrl || att.content != null || att.path)) { setAttachments((a) => [...a, { ...att, id: uid() }]); return; }
      } catch (_) {}
    }
    const akronImageRaw = e.dataTransfer?.getData?.('text/akron-image');
    if (akronImageRaw) {
      try {
        const img = JSON.parse(akronImageRaw);
        if (img && /^data:image\//.test(String(img.dataUrl || ''))) {
          setAttachments((a) => [...a, { id: uid(), name: img.name || `image-${Date.now()}.png`, size: img.size || img.dataUrl.length, isImage: true, mimeType: img.mimeType, dataUrl: img.dataUrl }]);
          return;
        }
      } catch (_) {}
    }
    const akronFileRaw = e.dataTransfer?.getData?.('text/akron-file');
    if (akronFileRaw) {
      try {
        const meta = JSON.parse(akronFileRaw);
        if (meta && meta.path) {
          const addHere = bindAttachments ? bindAttachments() : setAttachments; // the chat the drop started in
          let content = null; let size = 0;
          if (window.autobot?.ideReadFile) {
            const r = await window.autobot.ideReadFile({ path: meta.path }).catch(() => null);
            if (r && r.ok && !r.binary && !r.tooLarge) content = r.content || '';
            size = (r && r.size) || 0;
          }
          addHere((a) => [...a, {
            id: uid(),
            kind: 'text',
            name: meta.relPath || meta.name || meta.path,
            path: meta.path,
            // Bytes, measured in the renderer: Buffer does not exist here (no
            // Node integration), and referencing it made this drop throw.
            size: content == null ? size : new TextEncoder().encode(content).length,
            // Without isText the send drops the content and tells the model the file is binary (hunt 61).
            isText: content != null,
            content,
          }]);
          return;
        }
      } catch (_) {}
    }
    const files = e.dataTransfer?.files;
    if (files && files.length) {
      const addHere = bindAttachments ? bindAttachments() : setAttachments; // the chat the drop started in
      // A dropped folder reads as an empty file: find those by their directory entry and tell the user instead.
      const dirNames = new Set();
      try { for (const it of Array.from(e.dataTransfer.items || [])) { const en = it.kind === 'file' && typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null; if (en && en.isDirectory) dirNames.add(en.name); } } catch (_) {}
      const atts = await filesToAttachments(files, { dirNames });
      addHere((a) => [...a, ...atts]);
    }
  };
  const onPasteFiles = async (e) => {
    const items = e.clipboardData?.items;
    const files = [];
    if (items) {
      for (const it of items) {
        if (it.kind === 'file') { const f = it.getAsFile(); if (f) files.push(f); }
      }
    }
    if (files.length) {
      // Cells from Excel / Word carry text AND a rendered picture: keep the text, skip the picture.
      const textOnClip = e.clipboardData && typeof e.clipboardData.getData === 'function' ? e.clipboardData.getData('text/plain') : '';
      if (textOnClip && textOnClip.trim()) return;
      e.preventDefault();
      const addHere = bindAttachments ? bindAttachments() : setAttachments; // the chat the drop started in
      const atts = await filesToAttachments(files);
      addHere((a) => [...a, ...atts]);
      return;
    }
    // Check if clipboardData holds plain text; sync React state & auto-expand composer height.
    const plain = e.clipboardData && typeof e.clipboardData.getData === 'function'
      ? e.clipboardData.getData('text/plain')
      : '';
    // A file copied from an earlier message: paste attaches it again.
    const copiedAtt = attachmentForPaste(plain);
    if (copiedAtt) {
      e.preventDefault();
      setAttachments((a) => [...a, { ...copiedAtt, id: uid() }]);
      return;
    }
    if (!plain && window.autobot && typeof window.autobot.clipboardReadImage === 'function') {
      const addHere = bindAttachments ? bindAttachments() : setAttachments; // the chat the paste started in
      const imgRes = await window.autobot.clipboardReadImage().catch(() => null);
      if (imgRes && imgRes.ok && imgRes.hasImage && imgRes.dataUrl) {
        e.preventDefault();
        addHere((a) => [...a, {
          id: uid(),
          name: `clipboard-image-${Date.now()}.png`,
          size: imgRes.dataUrl.length,
          isImage: true,
          dataUrl: imgRes.dataUrl,
        }]);
        return;
      }
    }
    setTimeout(() => {
      if (inputRef.current) {
        syncInputState(inputRef.current.value);
        resizeTextarea();
      }
    }, 0);
  };

  const onKey = (e) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // an IME is composing: Enter picks a candidate, it does not send
    if (e.key === 'Tab' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !slashOpen && !mentionOpen) {
      e.preventDefault();
      togglePlan(!isPlan); // ⇧Tab flips Build / Plan, as in Claude Code
      return;
    }
    if (slashOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIdx((i) => Math.min(i + 1, filteredSlashActions.length - 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIdx((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        applySlashItem(filteredSlashActions[slashIdx] || filteredSlashActions[0], 'tab');
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const picked = filteredSlashActions[slashIdx] || filteredSlashActions[0];
        if (picked) {
          // If the exact token already matches `/${picked.name}` and it is an MCP workflow (which has a default workspace action),
          // run it directly when pressed twice or on exact Enter match for no-arg commands.
          if (slashQuery === picked.name.toLowerCase() && /^mcp:/i.test(picked.name)) {
            inputRef.current.value = '';
            syncInputState('');
            runSlashCommand(picked.name);
          } else {
            applySlashItem(picked, 'enter');
          }
        }
        return;
      }
    }
    if (mentionOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((i) => Math.min(i + 1, mentionItems.length - 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionDismissed(true);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        applyMentionItem(mentionItems[mentionIdx] || mentionItems[0]);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const text = (inputRef.current?.value || '').trim();
      const { metaKey, ctrlKey } = e;
      if (waitForSlashList(text, () => inputRef.current.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey, ctrlKey, bubbles: true, cancelable: true })))) return;
      // hunt 46: registered commands named like a root folder (/dev, /home) still run
      if (isSlashCommandText(text, slashNames(slashActionsRef.current.list))) {
        inputRef.current.value = '';
        syncInputState('');
        runSlashCommand(text.slice(1));
      } else if (activeSkillPill && activeSkillPill.id === 'automation') {
        inputRef.current.value = '';
        syncInputState('');
        if (onClearSkillPill) onClearSkillPill();
        runSlashCommand('automation' + (text ? ' ' + text : ''), { direct: true });
      } else {
        // While the agent works, Enter queues the message (sent as its own turn
        // when this one ends, so it is always answered); Cmd/Ctrl+Enter tells
        // the running agent now.
        // An example for Akron Tiny (saved only when collecting is on): a queued
        // message was a separate task for later, not a change to the running one.
        try { if (streaming && !toSwoopDive && !(e.metaKey || e.ctrlKey) && text && window.autobot?.tinySample) window.autobot.tinySample({ kind: 'triage', action: 'queue', convId: convId || null, message: text, provider }).catch(() => {}); } catch (_) {}
        if (toSwoopDive || (streaming && (e.metaKey || e.ctrlKey))) send(undefined, undefined, undefined, { steer: true });
        else send();
        syncInputState('');
      }
    }
  };

  const disableOrchestrator = useCallback(() => {
    if (setOrchestrator && orchestrator && orchestrator.enabled) {
      setOrchestrator({ ...orchestrator, enabled: false });
    }
  }, [setOrchestrator, orchestrator]);

  const pickModel = (p, model) => {
    const base = normBase(p.baseURL);
    const key = keyFor(p);
    const ctxWin = Number(p.contextWindow) > 0 ? Number(p.contextWindow) : 0;
    const nextMaxTokens = p.maxTokens != null ? p.maxTokens : (ctxWin > 0 && ctxWin <= 16384 ? 4096 : 32000);
    setProvider((v) => cleanProviderSwitch(v, {
      baseURL: p.baseURL,
      model: model || p.model,
      apiKey: key,
      supportsTools: p.supportsTools !== false,
      maxTokens: nextMaxTokens,
      contextWindow: ctxWin,
      reasoningLevel: p.reasoningLevel || 'auto',
      oauthProvider: '',
      transport: '',
      accessToken: '',
      oauth: false,
      routingMode: 'direct',
    }));
    if (key && base) setProviderKeys((m) => ({ ...(m || {}), [base]: key }));
    disableOrchestrator();
    setModelMenuOpen(false);
  };

  // Pick a subscription account. Only the *id* goes into provider state: main
  // resolves it to a short-lived bearer token at the start of every turn.
  // Selecting an *account* keeps the menu open so its model list is visible;
  // selecting a *model* commits the choice and closes it.
  const pickOauthAccount = (prov, account, model) => {
    const key = prov.id + ':' + account;
    const live = provModels[key] || provModels[prov.id];
    const list = (live && live.models) || prov.models || [];
    const ids = list.map((m) => m.id);
    const dflt = model || (ids.includes(provider.model) ? provider.model : '') || ids[0] || provider.model;
    const nextModel = dflt || vModelFallback();
    function vModelFallback() { return provider.model; }
    const suffixMatch = /-(minimal|low|medium|high|xhigh)$/i.exec(String(dflt || ''));
    setProvider((v) => cleanProviderSwitch(v, {
      baseURL: '',
      apiKey: '',
      model: dflt || v.model,
      maxTokens: 32000,
      contextWindow: 0,
      reasoningLevel: suffixMatch ? suffixMatch[1].toLowerCase() : (model ? 'auto' : v.reasoningLevel),
      supportsTools: true,
      oauthProvider: prov.id + ':' + account,
      transport: prov.transport,
      oauth: true,
      accessToken: '',
      routingMode: 'direct',
    }));
    disableOrchestrator();
    // Loaded per account, so two accounts of the same vendor never show each
    // other's catalogs (plan tiers expose different model sets).
    if (!provModels[key]) loadProvModels(prov.id, account);
    if (model) setModelMenuOpen(false);
  };

  // `/model <name>` (as in Claude Code): switch this chat to a signed-in model by
  // name without opening the picker, e.g. "/model opus 5.5" or "/model claude-opus-5-5".
  // Subscribed once: the handlers close over this render's state and are read
  // through a ref, so no event falls between a remove and a re-add on re-render.
  const modelEventsRef = useRef({ onSet: () => {}, onMode: () => {}, onList: () => {} });
  {
    const norm = (s) => String(s || '').toLowerCase().replace(/[\s._]+/g, '-');
    const onSet = async (e) => {
      const q = norm(e && e.detail && e.detail.query);
      if (!q) return;
      const say = (text) => window.dispatchEvent(new CustomEvent('akron:notice', { detail: { text } }));
      const st = provOauth || await loadProvOauth();
      const cands = [];
      for (const pv of (st && st.providers) || []) {
        const accts = (pv.accounts || []).filter((a) => a && a.hasToken !== false && !a.needsSignIn && !a.expired);
        if (!accts.length) continue;
        const acct = accts.find((a) => a.account === pv.active) || accts[0];
        const live = provModels[pv.id + ':' + acct.account] || provModels[pv.id] || await loadProvModels(pv.id, acct.account);
        const list = live && live.models && live.models.length ? live.models : (pv.models || []);
        for (const m of list) if (m && m.id) cands.push({ pv, acct, id: m.id });
      }
      let hit = matchModel(cands, q); if (!hit) hit = matchModel(await ownRows(), q);
      if (e.detail.done) e.detail.done(Boolean(hit));
      if (!hit) { say(`No model matches “${e.detail.query}”. Open the model picker to see them all.`); return; }
      if (hit.row) pickModel(hit.row.preset, hit.row.model); else pickOauthAccount(hit.pv, hit.acct.account, hit.id);
      say(`Model: ${hit.id} (${hit.row ? hit.provider : hit.pv.label || hit.pv.id}), Single Model.`);
    };
    // The computer's own models and the services with a key, as the picker lists them when it opens (src/utils/phoneModels.js).
    const ownRows = async () => { await scanOllama().catch(() => {}); await new Promise((r) => setTimeout(r, 80)); return ownModels(pickerRowsRef.current); };
    const onList = async (e) => e.detail.done(await ownRows());
    // The phone (item 9b) switches between Auto and the Orchestrator the way the picker does.
    const onMode = (e) => {
      const m = e && e.detail && e.detail.mode;
      if (m === 'auto') selectAutoMode();
      else if (m === 'orchestrator') activateOrchestratorSupervisor(null, { preset: 'auto-orchestrator' });
    };
    modelEventsRef.current = { onSet, onMode };
    modelEventsRef.current.onList = onList;
  }
  useEffect(() => {
    const onSet = (e) => modelEventsRef.current.onSet(e);
    const onMode = (e) => modelEventsRef.current.onMode(e);
    const onList = (e) => modelEventsRef.current.onList(e);
    window.addEventListener('akron:set-model', onSet);
    window.addEventListener('akron:set-mode', onMode);
    window.addEventListener('akron:list-models', onList);
    return () => { window.removeEventListener('akron:set-model', onSet); window.removeEventListener('akron:set-mode', onMode); window.removeEventListener('akron:list-models', onList); };
  }, []);

  const selectAutoMode = () => {
    setProvider((v) => ({ ...v, routingMode: 'auto' }));
    if (setOrchestrator && orchestrator && orchestrator.enabled) {
      setOrchestrator({ ...orchestrator, enabled: false }, { skipProviderSync: true });
    }
    setModelMenuOpen(false);
  };

  const activateOrchestratorSupervisor = (row = null, modeOpts = {}) => {
    const preset = String((modeOpts && modeOpts.preset) || '').trim();
    const baseRows = (orchestrator && Array.isArray(orchestrator.providers)) ? orchestrator.providers : [];
    const seededRows = baseRows.length ? baseRows : (Array.isArray(orchModelChoices) ? orchModelChoices.slice(0, 6) : []);

    if (!row && !preset && !guardOrchestratorAction(orchestrator, openSettings)) {
      setModelMenuOpen(false);
      return;
    }

    let pickedRow = row;
    if (!pickedRow && preset === 'gemini-4-orchestrator') {
      pickedRow = (Array.isArray(orchModelChoices) && orchModelChoices.find((r) => r && /gemini-pro-orchestrator|gemini-4-orchestrator/i.test(String(r.model || ''))))
        || (Array.isArray(orchModelChoices) && orchModelChoices.find((r) => r && String(r.oauthProvider || '').startsWith('antigravity')))
        || { model: 'gemini-pro-orchestrator-neon', oauthProvider: 'antigravity:agy', transport: 'cli', oauth: true, role: 'planner' };
    } else if (!pickedRow && (preset === 'swarm-parallel' || preset === 'auto-orchestrator')) {
      pickedRow = (Array.isArray(orchModelChoices) && (orchModelChoices.find((r) => r && (r.role === 'planner' || /opus|gemini-4-orchestrator|gemini-4-carbon|gpt-5|grok-4\.7/i.test(String(r.model || '')))) || orchModelChoices[0]))
        || null;
    }

    if (!pickedRow && !guardOrchestratorAction({ ...(orchestrator || {}), providers: seededRows }, openSettings)) {
      setModelMenuOpen(false);
      return;
    }

    const wantSwarm = modeOpts && typeof modeOpts.swarm === 'boolean'
      ? modeOpts.swarm
      : (preset === 'auto-orchestrator' ? false : true);

    if (pickedRow && pickedRow.model) {
      const idx = seededRows.findIndex((p) => p && p.model === pickedRow.model && String(p.oauthProvider || '') === String(pickedRow.oauthProvider || ''));
      const nextRows = idx >= 0 ? seededRows : [pickedRow, ...seededRows];
      const nextIdx = idx >= 0 ? idx : 0;
      const isOauthRow = !!(pickedRow.oauth || pickedRow.oauthProvider);
      const ctxWin = isOauthRow ? 0 : (Number(pickedRow.contextWindow) > 0 ? Number(pickedRow.contextWindow) : 0);
      const nextMaxTokens = pickedRow.maxTokens != null ? pickedRow.maxTokens : (ctxWin > 0 && ctxWin <= 16384 ? 4096 : 32000);
      setProvider((v) => cleanProviderSwitch(v, {
        baseURL: pickedRow.baseURL != null ? pickedRow.baseURL : (pickedRow.oauthProvider ? '' : v.baseURL),
        apiKey: pickedRow.apiKey != null ? pickedRow.apiKey : (pickedRow.oauthProvider ? '' : v.apiKey),
        model: pickedRow.model,
        maxTokens: nextMaxTokens,
        contextWindow: ctxWin,
        supportsTools: pickedRow.supportsTools !== false,
        oauthProvider: pickedRow.oauthProvider || '',
        transport: pickedRow.transport || '',
        oauth: isOauthRow,
        accessToken: '',
        routingMode: 'orchestrator',
      }));
      if (setOrchestrator) {
        setOrchestrator({ ...(orchestrator || {}), enabled: true, providers: nextRows, activeIndex: nextIdx });
      }
      if (typeof setSwarmEnabled === 'function') {
        if (wantSwarm) setSwarmEnabled(true);
        else setSwarmEnabled(false);
      }
    } else {
      setProvider((v) => ({ ...v, routingMode: 'orchestrator' }));
      if (setOrchestrator) {
        setOrchestrator({ ...(orchestrator || {}), enabled: true, providers: seededRows, activeIndex: seededRows.length ? Math.max(0, Number(orchestrator?.activeIndex) || 0) : 0 });
      }
      if (typeof setSwarmEnabled === 'function') {
        if (wantSwarm) setSwarmEnabled(true);
        else setSwarmEnabled(false);
      }
    }
    setModelMenuOpen(false);
  };

  // Unconfigured preset → open Settings with that preset staged. The session
  // provider is NOT switched here: it only changes once a key is saved, so
  // closing Settings leaves the working model untouched.
  const configurePreset = (p) => {
    setModelMenuOpen(false);
    openSettings({ preset: p });
  };

  const attachFiles = async () => {
    const files = await window.autobot.pickFiles();
    if (files && files.length) setAttachments((a) => [...a, ...files]);
  };
  const removeAttachment = (i) => setAttachments((a) => a.filter((_, j) => j !== i));

  const effectiveRoutingMode = provider.routingMode
    || (String(provider.model || '').trim().toLowerCase() === 'auto'
      ? 'auto'
      : (orchestrator && orchestrator.enabled ? 'orchestrator' : 'direct'));
  const modelLabel = (provider.model || '').split('/').pop() || 'Select model';
  // Swarm in Single Model mode runs every agent on the one selected model; say so
  // and offer the Orchestrator team (only when the user has more than one model there).
  const orchTeamCount = orchestrator && Array.isArray(orchestrator.providers) ? orchestrator.providers.filter((r) => r && r.enabled !== false).length : 0;
  const swarmSingleModel = Boolean(swarmEnabled && effectiveRoutingMode === 'direct' && orchTeamCount > 1);
  const lastRoutedModel = (lastUsage && lastUsage.model && String(lastUsage.model).trim().toLowerCase() !== 'auto')
    ? String(lastUsage.model).split('/').pop()
    : '';
  // The chosen model could not run and the chat continued on another account (modelRescue.js).
  const [, setRescueTick] = useState(0);
  useEffect(() => { const on = () => setRescueTick((n) => n + 1); window.addEventListener('akron:rescue', on); return () => window.removeEventListener('akron:rescue', on); }, []);
  const rescue = effectiveRoutingMode === 'direct' ? rescueFor(convId || null, provider.model) : null;
  const pillDisplayLabel = effectiveRoutingMode === 'auto'
    ? (lastRoutedModel ? `Auto → ${lastRoutedModel}` : 'Auto')
    : (effectiveRoutingMode === 'orchestrator' ? `Orch · ${modelLabel}` : (rescue ? `${modelLabel} → ${String(rescue.to).split('/').pop()}` : modelLabel));
  const orchModelChoices = useMemo(() => {
    const out = [];
    const seen = new Set();
    const add = (row, roleHint = '') => {
      if (!row || !row.model) return;
      const m = String(row.model).trim();
      if (!m) return;
      const sig = `${m.toLowerCase()}|${String(row.oauthProvider || '').toLowerCase()}`;
      if (seen.has(sig)) return;
      seen.add(sig);
      out.push({ ...row, model: m, roleHint: roleHint || row.role || '' });
    };
    for (const r of ((orchestrator && orchestrator.providers) || [])) {
      if (r && r.enabled !== false) add(r);
    }
    if (orchestrator && orchestrator.pools && orchestrator.pools.enabled) {
      const gw = orchestrator.pools.gateway || {};
      const roles = orchestrator.pools.roles || {};
      for (const [roleName, def] of Object.entries(roles)) {
        if (!def || !Array.isArray(def.models)) continue;
        for (const raw of def.models) {
          const m = typeof raw === 'string' ? raw.replace(/@\d+$/, '').trim() : (raw && raw.model);
          if (m) add({ model: m, baseURL: gw.baseURL || provider.baseURL || '', apiKey: gw.apiKey || provider.apiKey || '', role: roleName }, roleName);
        }
      }
    }
    // Also surface live signed-in subscription account models so Orchestrator pairs work out of the box.
    if (provOauth && Array.isArray(provOauth.providers)) {
      for (const pv of provOauth.providers) {
        const accts = (pv.accounts || []).filter((a) => a && a.hasToken !== false && !a.needsSignIn && !a.expired);
        if (!accts.length) continue;
        const firstAcct = accts.find((a) => a.account === pv.active) || accts[0];
        const live = provModels[pv.id + ':' + firstAcct.account] || provModels[pv.id];
        const list = (live && live.models && live.models.length ? live.models : (pv.models || []));
        for (const m of list) {
          if (!m || !m.id) continue;
          add({
            model: m.id,
            oauthProvider: firstAcct.id,
            transport: pv.transport,
            oauth: true,
            baseURL: '',
            apiKey: '',
            role: /opus|fable|high/i.test(m.id) ? 'planner' : (/haiku|low|fast/i.test(m.id) ? 'fast' : 'coder'),
          }, pv.label || pv.id);
        }
      }
    }
    return out;
  }, [orchestrator, provider.baseURL, provider.apiKey, provOauth, provModels]);
  // Short window chip ("1M", "200K") next to the model name so the user can see
  // the effective context length without opening the picker. Backed by the
  // live per-model window cached from `autobot:providerModels`.
  const modelWindowLabel = (() => {
    const w = resolveEffectiveContextWindow(provider, lastUsage);
    if (!w) return '';
    if (w >= 1000000) return Math.round(w / 100000) / 10 + 'M';
    if (w % 1024 === 0 && w >= 1024 && w < 1000000) return Math.round(w / 1024) + 'K';
    return Math.round(w / 1000) + 'K';
  })();
  const allStyles = useMemo(() => {
    const byId = new Map();
    for (const s of STYLES) byId.set(s.id, s);
    for (const cs of (Array.isArray(customStyles) ? customStyles : [])) {
      if (!cs || !cs.id) continue;
      byId.set(cs.id, { ...cs, prompt: cs.prompt || cs.directive || '' });
    }
    return [...byId.values()];
  }, [customStyles]);
  const activeStyle = allStyles.find((s) => s.id === styleId) || allStyles[0];

  // A narrow window has one row, under the words: add, SwoopDive, and a key that opens the row above the box (thinking, team, tools,
  // Build | Plan, permissions; the wand and the bell stand there too). A wide window has room for both rows.
  const divePill = <SwoopDivePill convId={convId} openSettings={openSettings} onChange={setSwoopDiveOnly} streaming={streaming} small={narrow} />;
  const bellPart = <FinishAlertBell convId={convId} streaming={streaming} openSettings={openSettings} />;
  const wandPart = (
    <>
      <button type="button" className={'icon-btn wand-btn' + (wandBusy ? ' busy' : '')} title="Improve prompt — rewrites it so the agent executes it precisely (DeepSeek, TokenRouter or your current model)" aria-label="Improve prompt" onClick={runWand} disabled={wandBusy}><WandIcon size={22} /></button>
      {wandMsg && <span className={'wand-msg' + (wandMsg.error ? ' error' : '')} role="status">{wandMsg.text}</span>}
      {wandUndo != null && !wandBusy && <button type="button" className="wand-undo" title="Put your original prompt back" onClick={() => { setComposerText(wandUndo); setWandUndo(null); }}>Undo</button>}
    </>
  );
  const moreOn = swarmEnabled || webSearch || styleId !== 'default';
  const moreKey = (
    <button
      type="button"
      className={'icon-btn composer-more' + (moreRow ? ' open' : '') + (moreOn ? ' active' : '') + (isPlan ? ' plan' : '')}
      data-testid="composer-more"
      title="Thinking, team, Build or Plan, permissions, answer tools"
      aria-label="More for your message"
      aria-expanded={moreRow}
      onClick={() => setMoreRow((v) => !v)}
    >
      <Icon name="DotsHorizontal" size={17} />
      {isPlan && <span>Plan</span>}
      {!isPlan && permissions === 'bypass' && <i className="composer-more-dot" role="img" aria-label={T('perm.bypass')} title={T('perm.bypass')} />}
    </button>
  );

  attachFilesRef.current = attachFiles;
  return (
    <div className={'inputbar' + (dragOver ? ' drag-over' : '')} onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={(e) => { e.preventDefault(); setDragOver(false); }} onDrop={onDropFiles}>
      <div className="cwdbar">
        <EnvironmentPicker
          envState={envState}
          onSwitchEnvironment={onSwitchEnvironment}
          onOpenEnvironments={onOpenEnvironments}
        />
        <span className="cwd" title={filesAreRemote(envState && envState.active) ? `${envState.active.cwd || '~'} on ${envState.active.label || 'the remote host'}` : (cwd || '~')}><Icon name="Folder" size={13} /><span className="cwd-text">{filesAreRemote(envState && envState.active) ? remoteTildePath(envState.active.cwd || '~') : (cwd ? tildePath(cwd) : '~')}</span></span>
        {!filesAreRemote(envState && envState.active) ? (
          <>{/* The folder goes to the chat this composer belongs to (convId): localStorage's active chat is shared by all windows. */}
          <WorktreeChip cwd={cwd} streaming={!!streaming} onSwitch={(d) => { if (!d) return; setCwd(d, convId || undefined); const id = convId; if (id) window.autobot.setWorkspace(id, d).then((r) => applyWorkspaceResult(r, (dir) => setCwd(dir, id))).catch(() => {}); }} />
          <button className="cwd-pick" onClick={async () => { const id = convId; const d = await window.autobot.pickFolder(); if (d) { setCwd(d, id || undefined); if (id) window.autobot.setWorkspace(id, d).then((r) => applyWorkspaceResult(r, (dir) => setCwd(dir, id))).catch(() => {}); } }}>Change</button>
          <button className="cwd-pick" title="Clone a git repository (GitHub, GitLab, any host) and work in it" onClick={() => setCloneOpen(true)}>Clone…</button>
          <CloneDialog open={cloneOpen} onClose={() => setCloneOpen(false)} onCloned={(d) => { const id = convId; setCwd(d, id || undefined); if (id) window.autobot.setWorkspace(id, d).then((r) => applyWorkspaceResult(r, (dir) => setCwd(dir, id))).catch(() => {}); }} Icon={Icon} />
        <FigmaDialog open={figmaOpen} onClose={() => setFigmaOpen(false)} onInsert={insertFigmaPrompt} Icon={Icon} /></>
        ) : (
          <button className="cwd-pick" onClick={() => onSwitchEnvironment && onSwitchEnvironment({ kind: 'local' })}>Disconnect</button>
        )}
      </div>

      <MessageQueueTray
        items={queued}
        queuePaused={queuePaused}
        streaming={streaming}
        onToggleQueuePaused={onToggleQueuePaused}
        onClearAll={onClearQueue}
        onToggleItemPaused={onToggleQueueItemPaused}
        onReorder={onReorderQueue}
        onStepItem={onStepQueueItem}
        onUpdateItemText={onUpdateQueueItemText}
        onSendNow={sendQueuedNow}
        onDeleteItem={unqueue}
        hidden={wbHiddenRef.current}
        Icon={Icon}
      />

      {/* Settings row — outside the composer box, above it (Claude-style).
          The box itself keeps only what Claude keeps in it: the command hint,
          attach, the context ring, the model pill and send. Every control that
          carries a label lives up here, because a labelled control inside a
          682 px flex footer overflows the row, and `overflow: hidden` then
          clips it out of existence — which is exactly why the tools button was
          unclickable at every width above 1100 px while the context ring sat
          on top of it. Nothing can be squeezed past the border now. */}
      <div className={'composer-topbar' + (narrow && !moreRow ? ' folded' : '')}>
        <div className="topbar-left">
            {/* Reasoning / thinking level — adapts dynamically to active model's capabilities & sibling tiers. */}
            {(() => {
              const effModel = effectiveRoutingMode === 'auto' ? 'auto' : (provider.model || 'auto');
              const tCaps = thinkingCapabilitiesForUi(effModel);
              const allowedSet = new Set(tCaps.levels && tCaps.levels.length ? tCaps.levels : ['auto', 'low', 'medium', 'high']);
              const visibleLevels = REASON_LEVELS.filter((lv) => allowedSet.has(lv.id));
              const discreteVariantMatch = /-(minimal|low|medium|high|xhigh)$/i.exec(effModel);
              const displayedLevel = (discreteVariantMatch && reasoningLevel === 'auto')
                ? discreteVariantMatch[1].toLowerCase()
                : reasoningLevel;
              const applyThinkingPick = (lvId) => {
                if (tCaps.variants && tCaps.variants[lvId] && tCaps.variants[lvId] !== provider.model) {
                  setProvider((p) => ({ ...p, model: tCaps.variants[lvId], reasoningLevel: lvId }));
                } else {
                  setReasoningLevel(lvId);
                }
                setReasonOpen(false);
              };
              return (
                <div className="style-wrap f-think" ref={reasonWrapRef}>
                  <button
                    type="button"
                    className={'reason-pick' + (!tCaps.supported ? ' unsupported' : (displayedLevel !== 'auto' ? ' active' : ''))}
                    title={!tCaps.supported
                      ? `${effModel} does not expose adjustable thinking levels`
                      : ('Thinking level — ' + (displayedLevel === 'auto' ? 'model decides' : displayedLevel) + (tCaps.variants ? ' (auto-switches discrete model variant)' : ''))}
                    onClick={() => { if (tCaps.supported) setReasonOpen(!reasonOpen); }}
                    disabled={!tCaps.supported}
                    aria-haspopup={tCaps.supported ? 'listbox' : undefined}
                    aria-expanded={tCaps.supported ? reasonOpen : undefined}
                    aria-label="Thinking level"
                  >
                    <Icon name="ExtendedThinking" size={16} />
                    <span className="reason-label">Thinking</span>
                    <span className="reason-val">{!tCaps.supported ? 'N/A' : (REASON_LABELS[displayedLevel] || 'Auto')}</span>
                    {tCaps.supported && <Icon name="CaretDown" size={10} className="reason-caret" />}
                  </button>
                  {tCaps.supported && reasonOpen && (
                    <div className="style-menu reason-menu" role="listbox">
                      <div className="model-menu-head">Thinking level{tCaps.variants ? ' · Sibling Variants' : ''}</div>
                      {visibleLevels.map((lv) => {
                        const targetVariant = tCaps.variants && tCaps.variants[lv.id];
                        return (
                          <button
                            key={lv.id}
                            type="button"
                            role="option"
                            aria-selected={displayedLevel === lv.id}
                            className={'model-opt' + (displayedLevel === lv.id ? ' on' : '')}
                            onClick={() => applyThinkingPick(lv.id)}
                          >
                            <span className="model-opt-name">{lv.name}</span>
                            <span className="model-opt-prov">{targetVariant ? targetVariant : lv.hint}</span>
                            {displayedLevel === lv.id && <Icon name="Check" size={13} className="model-check" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Swarm — user-opted escalation to a frontier-model team. Off by
                default; multi-agent (Task/Agent) still happens automatically.
                Labelled on purpose: an icon-only toggle was invisible. */}
            <button
              type="button"
              className={'swarm-pill' + (swarmEnabled ? ' active' : '') + (swarmSingleModel ? ' single' : '') + (swoopdiveOnly ? ' unused' : '')}
              title={swoopdiveOnly ? 'Swarm is not used while SwoopDive is on' : swarmSingleModel
                ? `Swarm ON in Single Model mode: every agent uses ${modelLabel}. Use your Orchestrator team to spread agents across your models.`
                : swarmEnabled
                  ? 'Swarm ON — Planner coordinates parallel role-pooled workers across a shared message board with automatic failover'
                  : 'Swarm OFF — click to enable multi-model Swarm orchestration (multi-agent Task/Agent still runs automatically)'}
              aria-pressed={swarmEnabled}
              aria-label={'Swarm ' + (swarmEnabled ? 'on' : 'off')}
              onClick={() => setSwarmEnabled(!swarmEnabled)}
            >
              <Icon name="Users" size={15} />
              <span className="swarm-label">Swarm</span>
              <span className="swarm-state">{swarmEnabled ? (swarmSingleModel ? 'On · 1 model' : 'On') : 'Off'}</span>
            </button>
            {swarmSingleModel && (
              <button
                type="button"
                className="swarm-team-btn"
                title={`Single Model mode runs every agent on ${modelLabel}. Switch this chat to your Orchestrator team (${orchTeamCount} models) so agents use the right model per role.`}
                onClick={() => activateOrchestratorSupervisor(null, { swarm: true })}
              >
                Use team
              </button>
            )}
            {!narrow && divePill}
            {narrow && toSwoopDive && <SwoopDiveRest convId={convId} />}

            {/* Secondary answer tools live behind one button, the
                `+` menu. Nine inline controls could not fit a
                712 px composer and spilled past the border; a popover keeps
                every one of them reachable at any width without moving the
                primary row (attach · thinking · swarm  |  context · model · send). */}
            <div className="tools-wrap" ref={toolsWrapRef}>
              <button
                type="button"
                className={'icon-btn tools-btn' + ((webSearch || (sessionPane && sessionPane.type === 'browser') || voiceMode || (settings && settings.voiceRead === true) || styleId !== 'default') ? ' active' : '')}
                title="Answer tools — style, web search, browser, voice"
                aria-haspopup="menu"
                aria-expanded={toolsOpen}
                onClick={() => setToolsOpen(!toolsOpen)}
              >
                <Icon name="Sliders" size={17} />
              </button>
              {toolsOpen && (
                <div className="tools-menu" role="menu">
                  <div className="model-menu-head">Answer tools</div>
                  <button type="button" role="menuitemcheckbox" aria-checked={!!webSearch} className="tools-row" onClick={() => setWebSearch(!webSearch)}>
                    <Icon name="Globe" size={15} />
                    <span className="tools-row-label">Web search</span>
                    <span className={'tools-state' + (webSearch ? ' on' : '')}>{webSearch ? 'On' : 'Off'}</span>
                  </button>
                  <button type="button" role="menuitem" className="tools-row" onClick={() => { toggleSessionPane('browser'); setToolsOpen(false); }}>
                    <Icon name="Window" size={15} />
                    <span className="tools-row-label">Browser</span>
                    <span className={'tools-state' + (sessionPane && sessionPane.type === 'browser' ? ' on' : '')}>{sessionPane && sessionPane.type === 'browser' ? 'Open' : 'Closed'}</span>
                  </button>
                  {setVoiceRead && (
                    <button type="button" role="menuitemcheckbox" aria-checked={!!(settings && settings.voiceRead === true)} className="tools-row" onClick={() => setVoiceRead(!(settings && settings.voiceRead === true))}>
                      <Icon name="Volume" size={15} />
                      <span className="tools-row-label" title="Every new answer is read to you while it is written">Read new answers aloud</span>
                      <span className={'tools-state' + (settings && settings.voiceRead === true ? ' on' : '')}>{settings && settings.voiceRead === true ? 'On' : 'Off'}</span>
                    </button>
                  )}
                  <button type="button" role="menuitemcheckbox" aria-checked={!!voiceMode} className="tools-row" onClick={() => (voiceMode ? stopVoiceMode() : startVoiceMode())}>
                    <Icon name="Voice" size={15} />
                    <span className="tools-row-label" title="Talk, hear the answer read aloud, and talk again">Voice conversation</span>
                    <span className={'tools-state' + (voiceMode ? ' on' : '')}>{voiceMode ? voicePhaseLabel(voiceMode) : 'Off'}</span>
                  </button>
                  <div className="model-menu-divider" />
                  <div className="model-menu-head">Style</div>
                  {allStyles.map((st) => (
                    <button key={st.id} type="button" role="menuitemradio" aria-checked={styleId === st.id} className={'model-opt' + (styleId === st.id ? ' on' : '')} onClick={() => { setStyleId(st.id); setToolsOpen(false); }}>
                      <span className="model-opt-name">{st.name}</span>
                      {(st.hint || st.custom) && <span className="model-opt-prov">{st.hint || 'Custom'}</span>}
                      {styleId === st.id && <Icon name="Check" size={13} className="model-check" />}
                    </button>
                  ))}
                  {onOpenCustomizations && (
                    <button type="button" className="model-opt" onClick={() => { setToolsOpen(false); onOpenCustomizations(); }}>
                      <Icon name="Add" size={13} />
                      <span className="model-opt-name">Manage Custom Outputs…</span>
                    </button>
                  )}
                </div>
              )}
            </div>
            {narrow && wandPart}
            {narrow && bellPart}
        </div>
        <div className="topbar-right">
            <div className="mode-toggle" role="radiogroup" aria-label="Build or Plan" title={platformKeys('Build makes changes · Plan explores read-only and proposes a plan for approval (⇧Tab)')}>
              <button type="button" role="radio" aria-checked={!isPlan} className={!isPlan ? 'on' : ''} onClick={() => togglePlan(false)}>Build</button>
              <button type="button" role="radio" aria-checked={isPlan} className={isPlan ? 'on' : ''} onClick={() => togglePlan(true)}>Plan</button>
            </div>
            {!isPlan && <div className="perm-pill-wrap" ref={permWrapRef}>
              <button className={'perm-pill' + (permOpen ? ' open' : '')} onClick={() => setPermOpen(!permOpen)} title={T('perm.sessionHead')}>
                <span className="perm-name">{T(PERM_SHORT[permissions] || 'perm.auto')}</span>
              </button>
              {permOpen && (
                <div className="perm-menu">
                  <div className="perm-menu-head">{T('perm.sessionHead')}</div>
                  {PERM_MODES.map((m, i) => {
                    const active = permissions === m.id;
                    return (
                      <button key={m.id} className={'perm-opt' + (active ? ' on' : '')} onClick={() => { setPermissions(m.id); setPermOpen(false); }}>
                        <span className="perm-opt-body">
                          <span className="perm-opt-title">{T(m.title)}</span>
                          <span className="perm-opt-desc">{T(m.desc)}</span>
                        </span>
                        <span className="perm-opt-meta">
                          {active && <Icon name="Check" size={14} className="model-check" />}
                          <span className="perm-opt-num">{i + 1}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>}
        </div>
      </div>

      <div className={'composer-shell' + (slashOpen || mentionOpen ? ' has-palette' : '')}>
        {slashOpen && (
          <div className="slash-palette" ref={slashPaletteRef} role="listbox" aria-label="Slash actions">
            {filteredSlashActions.map((item, idx) => (
              <button
                key={item.name}
                type="button"
                role="option"
                aria-selected={idx === slashIdx}
                className={'slash-row' + (idx === slashIdx ? ' sel' : '')}
                onMouseMove={(e) => pointerMoved(e) && setSlashIdx(idx)}
                onMouseDown={(e) => { e.preventDefault(); applySlashItem(item, 'enter'); }}
                ref={idx === slashIdx ? (el) => { if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' }); } : undefined}
              >
                <span className="slash-ico">
                  <Icon
                    name={item.icon === 'btw' ? 'ChatAdd' : item.icon === 'mcp' ? 'CommandLinePrompt' : item.icon === 'goal' ? 'Clock' : item.icon === 'skill' ? 'Sparkles' : 'CommandLine'}
                    size={15}
                  />
                </span>
                <span className="slash-name">{item.name}</span>
                <span className="slash-desc">{item.description}</span>
              </button>
            ))}
          </div>
        )}

        {mentionOpen && (
          <div className="mention-palette" ref={mentionPaletteRef} role="listbox" aria-label="Mentions" data-testid="mention-palette">
            <div className="mention-head">{mentionModeKey === 'git' ? 'Git · working changes, commits, branches' : mentionModeKey === 'chat' ? 'Past chats' : mentionModeKey === 'docs' ? 'Docs' : mentionModeKey === 'rule' ? 'Project rules' : mentionModeKey === 'notepad' ? 'Notepads' : 'Mentions · web, git, chats, docs, rules, notepads, agents, folders, files'}</div>
            {mentionItems.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === mentionIdx}
                aria-disabled={item.disabled ? 'true' : undefined}
                data-mention-kind={item.kind}
                data-no-i18n={item.noI18n ? '' : undefined}
                className={'slash-row' + (idx === mentionIdx ? ' sel' : '') + (item.disabled ? ' is-disabled' : '')}
                onMouseMove={(e) => pointerMoved(e) && setMentionIdx(idx)}
                onMouseDown={(e) => { e.preventDefault(); applyMentionItem(item); }}
                ref={idx === mentionIdx ? (el) => { if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' }); } : undefined}
              >
                <span className="slash-ico">
                  <Icon name={item.icon || MENTION_ICONS[item.kind] || 'File'} size={14} />
                </span>
                <span className="slash-name">{item.label}</span>
                <span className="slash-desc">{item.sub}{item.badge ? <span className="mention-badge"> · {item.badge}</span> : null}{item.drill ? <span className="mention-drill" aria-hidden="true"> ›</span> : null}</span>
              </button>
            ))}
          </div>
        )}
        <AddDocsDialog open={addDocsOpen} onClose={() => setAddDocsOpen(false)} onAdded={onDocsAdded} Icon={Icon} />

      <div className={'composer' + (streaming ? ' is-streaming' : '')}>
        {activeSkillPill && (
          <div className="composer-skill-bar" data-testid="composer-skill-pill">
            <span className="composer-skill-pill">
              <Icon name={activeSkillPill.icon || 'Clock'} size={12} />
              <strong>{activeSkillPill.label}</strong>
              <span className="composer-skill-hint">{activeSkillPill.hint}</span>
              <button
                type="button"
                className="composer-skill-start"
                onClick={() => {
                  const text = (inputRef.current?.value || '').trim();
                  if (inputRef.current) inputRef.current.value = '';
                  syncInputState('');
                  if (onClearSkillPill) onClearSkillPill();
                  runSlashCommand((activeSkillPill.id || 'automation') + (text ? ' ' + text : ''), { direct: true });
                }}
              >
                Start →
              </button>
              <button
                type="button"
                className="attach-x"
                title="Remove skill"
                aria-label="Remove automation skill pill"
                onClick={() => onClearSkillPill && onClearSkillPill()}
              >
                <Icon name="X" size={11} />
              </button>
            </span>
          </div>
        )}
        {attachments.length > 0 && (
          <div className="attach-chips">
            {attachments.map((a, i) => (
              <span key={i} className={'attach-chip' + (a.isImage ? ' img' : a.isText ? ' text' : ' bin')} title={a.path || a.name}>
                {a.isImage && a.dataUrl
                  ? <img className="attach-thumb" src={a.dataUrl} alt={a.name} />
                  : <Icon name={a.isText ? 'File' : 'Attachment'} size={12} />}
                <span className="attach-name">{a.name}</span>
                {a.isText || a.isImage ? null : <span className="attach-size"> · {a.size} B</span>}
                <button className="attach-x" aria-label="Remove" title="Remove" onClick={() => removeAttachment(i)}><Icon name="X" size={11} /></button>
              </span>
            ))}
          </div>
        )}
        {!streaming && <SwoopDiveYes convId={convId} send={send} />}
        <textarea aria-label="Message"
          ref={inputRef}
          rows={1}
          placeholder={narrow && toSwoopDive ? 'Tell SwoopDive what to change' : narrow && streaming ? 'Write what comes next' : narrow && swoopdiveOnly ? 'What should SwoopDive do?' : toSwoopDive ? 'SwoopDive is working. What you write goes to the job at once.' : streaming ? 'Akron is working. Enter queues this for when it finishes; Cmd/Ctrl+Enter tells it now.' : swoopdiveOnly ? 'Tell SwoopDive what to do on your computer' : T('composer.placeholder')}
          onFocus={() => { if (beginsWithSlash) refreshSlashActions(); }}
          onKeyDown={onKey}
          onInput={(e) => { syncInputState(e.target.value); if (e.target.value) prewarmCli(cwd, permissions); }}
          onPaste={onPasteFiles}
        />
        <div className="composer-foot">
          <div className="composer-actions">
            <div className="add-context-wrap" ref={addCtxWrapRef}>
              <button
                type="button"
                className={'icon-btn add-context-btn' + (addCtxOpen ? ' open' : '')}
                title="Add Context (Files, Folder, @Mentions, /Actions, Browser, Drive)"
                aria-label="Add Context"
                aria-haspopup="menu"
                aria-expanded={addCtxOpen}
                onClick={() => setAddCtxOpen((v) => !v)}
              >
                <Icon name="Plus" size={16} />
              </button>
              {addCtxOpen && (
                <div className="add-context-menu" role="menu">
                  {addCtxView === 'plugins' ? (
                    <PluginsMenu Icon={Icon} onBack={() => setAddCtxView('main')} onManage={() => { setAddCtxOpen(false); setAddCtxView('main'); onOpenCustomizations && onOpenCustomizations(); }} />
                  ) : (<>
                  <div className="add-context-head">Add Context</div>
                  <button type="button" role="menuitem" className="add-context-item" onClick={() => { setAddCtxOpen(false); attachFiles(); }}>
                    <Icon name="Attachment" size={15} />
                    <span className="add-context-label">Add files or photos</span>
                    <kbd className="add-context-kbd">{platformKeys('⌘U')}</kbd>
                  </button>
                  <button type="button" role="menuitem" className="add-context-item" onClick={attachFolderContext}>
                    <Icon name="Folder" size={15} />
                    <span className="add-context-label">Folder</span>
                  </button>
                  <button type="button" role="menuitem" className="add-context-item" onClick={triggerMentionInsert}>
                    <span className="add-context-glyph">@</span>
                    <span className="add-context-label">Mentions</span>
                  </button>
                  <button type="button" role="menuitem" className="add-context-item" onClick={triggerActionsInsert}>
                    <Icon name="CommandLinePrompt" size={15} />
                    <span className="add-context-label">Actions</span>
                  </button>
                  <button type="button" role="menuitem" className="add-context-item" onClick={triggerFigmaInsert} data-testid="add-context-figma">
                    <Icon name="Palette" size={15} />
                    <span className="add-context-label">Figma design</span>
                  </button>
                  <button type="button" role="menuitem" className="add-context-item" onClick={attachBrowserContext}>
                    <Icon name="Globe" size={15} />
                    <span className="add-context-label">Browser</span>
                  </button>
                  <button type="button" role="menuitem" className="add-context-item" onClick={() => { setAddCtxOpen(false); onOpenGdrive && onOpenGdrive(); }}>
                    <GoogleDriveIcon size={15} />
                    <span className="add-context-label">Drive</span>
                    <span className={'add-context-badge' + (gdriveState && gdriveState.connected ? ' ok' : ' setup')}>
                      {gdriveState && gdriveState.connected ? 'Connected' : 'Set up'}
                    </span>
                  </button>
                  <button type="button" role="menuitem" className="add-context-item" onClick={() => setAddCtxView('plugins')}>
                    <Icon name="Plugin" size={15} />
                    <span className="add-context-label">Plugins</span>
                    {pluginsAttention > 0 && <span className="add-context-badge setup">{pluginsAttention} need{pluginsAttention === 1 ? 's' : ''} attention</span>}
                    <span className="add-context-chev">›</span>
                  </button>
                  </>)}
                </div>
              )}
            </div>
            {narrow ? divePill : wandPart}
            {narrow && moreKey}
          </div>

          <div className="composer-right">
            <RunOnServerButton convId={convId} inputRef={inputRef} streaming={streaming} />
            {!narrow && bellPart}
            <CacheTimerChip usage={lastUsage} provider={provider} streaming={streaming} />
            {(() => {
              const usedTok = usedTokens(lastUsage);
              const acMode = (typeof localStorage !== 'undefined' && localStorage.getItem('autobot:autoCompactWindow')) || 'auto';
              const acOn = !['off', 'false', '0'].includes(acMode.trim().toLowerCase());
              const acInfo = (lastUsage && lastUsage.lastAutoCompact) || null;
              const pctVal = ctxWindow > 0 && usedTok > 0 ? Math.min(100, Math.round((usedTok / ctxWindow) * 100)) : 0;
              const acNote = acInfo && Number(acInfo.beforeTokens) > 0
                ? `\nLast auto-compact: ${fmtInt(acInfo.beforeTokens)} → ${fmtInt(acInfo.afterTokens)} tokens (${acInfo.trigger || 'auto'})`
                : '';
              return (
                <button
                  type="button"
                  className="ctx-btn"
                  data-testid="composer-context-ring"
                  data-context-pct={pctVal}
                  data-context-window={ctxWindow}
                  title={`Context: ${fmtInt(usedTok)} / ${fmtInt(ctxWindow)} tokens (${pctVal}%) · Auto-compact: ${acOn ? 'ON (60%)' : 'OFF'}${acNote} — click for Environment`}
                  onClick={() => toggleSessionPane('env')}
                >
                  <ContextMeter used={usedTok} win={ctxWindow} size={26} lastAutoCompact={acInfo} autoCompactEnabled={acOn} />
                </button>
              );
            })()}
            <div className="model-pill-wrap" ref={modelWrapRef}>
              <button
                className={'model-pill' + (modelMenuOpen ? ' open' : '') + (effectiveRoutingMode === 'auto' ? ' mode-auto' : effectiveRoutingMode === 'orchestrator' ? ' mode-orchestrator' : '')}
                data-testid="model-picker-pill"
                data-routing-mode={effectiveRoutingMode}
                onClick={() => setModelMenuOpen(!modelMenuOpen)}
                title={effectiveRoutingMode === 'auto'
                  ? 'Smart AI Complexity Router active — click to switch routing mode or model'
                  : effectiveRoutingMode === 'orchestrator'
                    ? 'Orchestrator Supervisor + Pool active — click to switch routing mode or model'
                    : 'Change model'}
              >
                <ModelLogo
                  model={effectiveRoutingMode === 'auto' ? 'deepseek' : (effectiveRoutingMode === 'orchestrator' ? (provider.model || 'orchestrator') : provider.model)}
                  provider={provider.oauthProvider || provider.baseURL}
                  baseURL={provider.baseURL}
                  size={14}
                  className="model-ico"
                />
                {effectiveRoutingMode === 'auto' && lastRoutedModel && (
                  <ModelLogo model={lastRoutedModel} size={13} className="model-ico-routed" />
                )}
                <span className={'model-name' + (rescue ? ' rescued' : '')} title={rescue ? rescueTitle(rescue) : undefined}>{pillDisplayLabel}</span>
                {effectiveRoutingMode !== 'auto' && modelWindowLabel && <span className="model-win" data-testid="composer-model-ctx" title={'Context window: ' + modelWindowLabel + ' tokens'}>{modelWindowLabel}</span>}
                {effectiveRoutingMode === 'direct' && activeDot && <span className={'model-dot ' + activeDot} title={activeKeyState.detail || ''} />}
                <Icon name={modelMenuOpen ? 'CaretUp' : 'CaretDown'} size={12} className="model-caret" />
              </button>
              {modelMenuOpen && (
                <ModelPickerPopover
                  modelMenuRef={modelMenuRef}
                  effectiveRoutingMode={effectiveRoutingMode}
                  provider={provider}
                  orchestrator={orchestrator}
                  setOrchestrator={setOrchestrator}
                  setModelMenuOpen={setModelMenuOpen}
                  openSettings={openSettings}
                  onOpenTutorial={onOpenTutorial}
                  hasDeepSeekKey={hasDeepSeekKey}
                  managedRouter={managedRouter}
                  selectAutoMode={selectAutoMode}
                  orchExpanded={orchExpanded}
                  setOrchExpanded={setOrchExpanded}
                  orchModelChoices={orchModelChoices}
                  activateOrchestratorSupervisor={activateOrchestratorSupervisor}
                  keyProbing={keyProbing}
                  keyStatus={keyStatus}
                  keyFor={keyFor}
                  pickerRows={pickerRows}
                  ollama={ollama}
                  ollamaEmpty={ollamaEmpty}
                  ollamaBusy={ollamaBusy}
                  connectOllama={connectOllama}
                  configurePreset={configurePreset}
                  pickModel={pickModel}
                  provOauth={provOauth}
                  provModels={provModels}
                  loadProvOauth={loadProvOauth}
                  loadPaidProviders={loadPaidProviders}
                  provBusy={provBusy}
                  providerAction={providerAction}
                  pickOauthAccount={pickOauthAccount}
                  provNotice={provNotice || (modelMenuOpen ? customEpNotice(customEps, customTargets, customKeySigs) : '')}
                  swarmEnabled={swarmEnabled}
                  setSwarmEnabled={setSwarmEnabled}
                  settings={settings}
                  T={T}
                />
              )}
            </div>

            {(compact || swoopdiveOnly || swoopdiveWorks) && <SwoopDiveSends convId={convId} />}
            {voiceMode && (
              <span className={'voice-live ' + voiceMode} role="status" aria-live="polite" title="Voice conversation is on: talk, and the answer is read aloud. Talk over it to interrupt.">
                <span className="voice-live-dot" aria-hidden="true" />
                <span className="voice-live-label">{voicePhaseLabel(voiceMode)}</span>
                {voiceMode === 'speaking' && (
                  <button type="button" className="voice-live-btn" title="Stop reading and listen" onClick={stopTalkReading}>
                    <Icon name="Stop" size={11} />
                  </button>
                )}
                <button type="button" className="voice-live-btn" title="Turn voice conversation off" aria-label="Turn voice conversation off" onClick={stopVoiceMode}>
                  <Icon name="X" size={11} />
                </button>
              </span>
            )}
            <button
              type="button"
              className={'mic-btn' + (voice.state !== 'idle' ? ' ' + voice.state : '')}
              onClick={voice.toggle}
              disabled={!!voiceMode && voice.state === 'idle'}
              aria-pressed={voice.state === 'recording'}
              title={voice.statusNote || (voice.state === 'recording' ? 'Listening. Click to stop.' : (voice.state === 'transcribing' ? 'Writing down the last words…' : 'Voice typing')) + (voice.state === 'transcribing' ? '' : keyHint('dictate'))}
            >
              <Icon name={voice.state === 'transcribing' ? 'Spinner' : 'Microphone'} size={15} className={voice.state === 'transcribing' ? 'spin' : ''} />
              {voice.state === 'recording' && <span className="mic-time">{Math.floor(voice.seconds / 60)}:{String(voice.seconds % 60).padStart(2, '0')}</span>}
            </button>

            {streaming && <button className="send stop" onClick={stop} title="Stop"><Icon name="Stop" size={16} /></button>}
            {(!streaming || hasText || Boolean(activeSkillPill)) && (
              <button
                ref={sendBtnRef}
                className={'send' + (streaming ? ' queued' : '')}
                onClick={() => {
                  const text = (inputRef.current?.value || '').trim();
                  if (activeSkillPill && activeSkillPill.id === 'automation') {
                    if (inputRef.current) inputRef.current.value = '';
                    syncInputState('');
                    if (onClearSkillPill) onClearSkillPill();
                    runSlashCommand('automation' + (text ? ' ' + text : ''), { direct: true });
                    return;
                  }
                  // A slash command goes to its handler, as with Enter (the button used to send
                  // "/goal …" or "/best-of-n …" to the model as plain text; found 3 Dec).
                  if (waitForSlashList(text, () => sendBtnRef.current && sendBtnRef.current.click())) return;
                  if (isSlashCommandText(text, slashNames(slashActionsRef.current.list))) {
                    if (inputRef.current) inputRef.current.value = '';
                    syncInputState('');
                    runSlashCommand(text.slice(1));
                    return;
                  }
                  if (toSwoopDive) send(undefined, undefined, undefined, { steer: true }); else send();
                  syncInputState('');
                }}
                title={toSwoopDive ? 'Tell SwoopDive now' : streaming ? 'Queue for when this turn ends (Cmd/Ctrl+Enter tells the running agent now)' : 'Send'}
              >
                <Icon name="ArrowUp" size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}

// ---------- Settings ----------
// ---------- Accounts ----------

/**
 * One human-readable line out of any error value: strip markup, collapse
 * whitespace, cap the length. Every surface that shows a provider error uses
 * this so nothing raw (HTML, stack trace, JSON) ever reaches the user.
 */