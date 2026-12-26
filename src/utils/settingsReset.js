/**
 * Reset settings (pure helpers, shared by the Settings UI and Node tests).
 *
 * Which keys belong to which Settings section lives here; the default VALUES do
 * not. Settings defaults come from mergeBootSettings() + the Appearance and
 * typography defaults (the same code the app boots with); the Appearance
 * defaults and the main store's DEFAULT_FEATURES are handed in by the caller.
 *
 * A reset never touches API keys, sign-ins, chats, memory, plugins / extensions
 * or git accounts: none of those are in the maps below, and the tests assert it.
 */
import { PERSISTED_SETTINGS_KEYS, mergeBootSettings } from './settingsPersistence.js';
import { normalizeTypography } from '../typography.js';

/**
 * `env` on the functions below carries the defaults that live elsewhere:
 *   defaultAppearance: DEFAULT_APPEARANCE_SETTINGS (ExtendedSettingsPanels.jsx)
 *   featureDefaults:   DEFAULT_FEATURES from the main store (IPC settingsDefaults)
 */
const APPEARANCE = '@appearance'; // expands to the keys of env.defaultAppearance

/** section id -> the preference keys edited in that section. */
export const SECTION_RESET_MAP = {
  system: { settings: ['locale', 'launchAtLogin', 'preventSleep', 'keepAwakeMode', 'keepInTray', 'defaultSurface', 'defaultAgent', 'defaultModel', 'newChatModel'], features: ['quickEntry'] },
  appearance: { settings: [APPEARANCE, 'look', 'terminalTheme', 'layout', 'typography', 'editorPrefs', 'terminalPrefs', 'transcriptView', 'promptSuggestions', 'summaryNextSteps', 'statusLabels', 'boxedOutput', 'codeTheme', 'sidenavUse', 'sidenavPinned', 'statusBarHidden', 'usageDisplay'], features: [] },
  notifications: { settings: ['notifications', 'sounds'], features: [] },
  providers: { settings: ['orchestratorModel', 'executorModel'], features: [] },
  orchestrator: { settings: ['autoSwitch', 'autoRouter', 'harnessProfile'], features: [] },
  memory: { settings: ['useMemory'], features: [] },
  harness: { settings: [], features: ['extensions', 'developerMode', 'buddy', 'remoteControl'] },
  worktrees: { settings: ['branchPrefix'], features: [] },
  browser: { settings: ['browserLinkMode', 'browserDownloadsDir', 'browserAllowUrls', 'browserDenyUrls'], features: [] },
  server: { settings: [], features: ['remoteServerEnabled'] },
  voice: { settings: ['voiceEngine', 'voiceLang', 'voiceModel', 'voiceRead', 'voiceSpeaker', 'voiceSpeed', 'voiceWake', 'voiceName'], features: [] },
  security: { settings: [], features: ['computerUse', 'deepdive', 'autoApproveAgentTools', 'autoReview', 'trustedFolders', 'chrome', 'chromeHost', 'chromePort', 'bridges'] },
  runtimes: { settings: ['autoUpdateScheduler', 'updateChannel'], features: [] },
};

/** What no reset ever changes (shown in the confirm dialog). */
export const NEVER_RESET_TEXT = 'Never reset or deleted: API keys and secrets, sign-ins, chats, memory, installed plugins / skills / extensions, git accounts, and your projects.';

/** localStorage copies some settings keep for code that reads them outside React. */
export const SETTING_MIRRORS = {
  transcriptView: 'autobot:transcriptView',
  statusLabels: 'autobot:statusLabels',
  codeTheme: 'autobot:codeTheme',
};

export function resettableSections() { return Object.keys(SECTION_RESET_MAP); }

export function sectionKeys(sectionId, env = {}) {
  const m = SECTION_RESET_MAP[sectionId];
  const settings = [];
  for (const k of (m ? m.settings : [])) {
    if (k === APPEARANCE) settings.push(...Object.keys(env.defaultAppearance || {})); else settings.push(k);
  }
  return { settings, features: m ? [...m.features] : [] };
}

export function hasResettableKeys(sectionId) {
  const m = SECTION_RESET_MAP[sectionId];
  return Boolean(m && (m.settings.length + m.features.length > 0));
}

/** The settings object a fresh install boots with (same code path as boot). */
export function defaultSettings(env = {}) {
  return mergeBootSettings({ defaultAppearance: env.defaultAppearance || {}, normalizeTypography });
}

function same(a, b) {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return false; }
}

export function prettyKey(key) {
  const s = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function prettyValue(v) {
  if (v === undefined) return 'default';
  if (v === true) return 'on';
  if (v === false) return 'off';
  if (v === '') return 'empty';
  if (typeof v === 'object') { try { const s = JSON.stringify(v); return s.length > 60 ? s.slice(0, 57) + '…' : s; } catch (_) { return 'custom'; } }
  const s = String(v);
  return s.length > 60 ? s.slice(0, 57) + '…' : s;
}

/**
 * Work out a reset without applying it.
 * @param {string|string[]} sections one section id, a list, or 'all'
 * @param {{defaultAppearance: object, featureDefaults: object}} env where the defaults come from
 * @returns {{changes: Array, nextSettings: object, nextFeatures: object, featureKeys: string[], settingKeys: string[]}}
 */
export function computeReset(sections, { settings = {}, features = {} } = {}, env = {}) {
  const featureDefaults = env.featureDefaults || {};
  const ids = sections === 'all' ? resettableSections() : (Array.isArray(sections) ? sections : [sections]);
  const defs = defaultSettings(env);
  const nextSettings = { ...(settings || {}) };
  const nextFeatures = { ...(features || {}) };
  const changes = [];
  const settingKeys = [];
  const featureKeys = [];
  for (const id of ids) {
    const { settings: sKeys, features: fKeys } = sectionKeys(id, env);
    for (const k of sKeys) {
      if (settingKeys.includes(k)) continue;
      settingKeys.push(k);
      const from = nextSettings[k];
      const to = defs[k];
      if (to === undefined) delete nextSettings[k]; else nextSettings[k] = (to && typeof to === 'object') ? JSON.parse(JSON.stringify(to)) : to;
      if (!same(from, to)) changes.push({ store: 'settings', section: id, key: k, label: prettyKey(k), from, to });
    }
    for (const k of fKeys) {
      if (featureKeys.includes(k)) continue;
      featureKeys.push(k);
      const from = nextFeatures[k];
      const has = Object.prototype.hasOwnProperty.call(featureDefaults || {}, k);
      const to = has ? featureDefaults[k] : undefined;
      if (has) nextFeatures[k] = to; else delete nextFeatures[k];
      if (!same(from, to)) changes.push({ store: 'features', section: id, key: k, label: prettyKey(k), from, to });
    }
  }
  return { changes, nextSettings, nextFeatures, settingKeys, featureKeys };
}

/** Apply a restored backup on top of the live settings object. */
export function applyRestoredSettings(current = {}, restored = {}) {
  const next = { ...(current || {}) };
  for (const k of PERSISTED_SETTINGS_KEYS) {
    if (restored && restored[k] !== undefined) next[k] = restored[k]; else delete next[k];
  }
  return next;
}

/** Appearance keys the Appearance Studio mirrors into its own design-prefs entry. */
export function designPrefsFrom(settings = {}, env = {}) {
  const out = {};
  for (const k of Object.keys(env.defaultAppearance || {})) if (settings[k] !== undefined) out[k] = settings[k];
  return out;
}
