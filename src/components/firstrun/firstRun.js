// Items 62, 63, 65 (owner, 2 Dec 20:07–20:12): Akron's first run, in our own design
// (docs/plans/first-run.md). Pick how you work (chat or terminal), the default agent
// (no silent free-router default), how much agents may do, a look and a layout, and
// when to be told. Every choice is also in Settings; Help → "Set up Akron again".
// Pure logic only (tested in node); the sheet is FirstRun.jsx.

import { surfaceFinishOf, bgPatternOf } from '../../utils/surfaceFinish.js';
import { tf } from '../../i18n-dom.js';

export const FIRST_RUN_VERSION = 1;
export const FIRST_RUN_KEY = 'autobot:firstRun';

export const STEPS = [
  { id: 'surface', title: 'How do you like to work?' },
  { id: 'agent', title: 'Your default agent' },
  { id: 'permissions', title: 'How much may agents do without asking?' },
  { id: 'look', title: 'Look and layout' },
  { id: 'notify', title: 'Tell me when' },
];

export const SURFACES = [
  { id: 'chat', label: 'Chat', badge: 'Recommended', sub: 'Akron\'s chat with every control: models, Swarm, review, the Environment panel, the queue.' },
  { id: 'terminal', label: 'Terminal', sub: 'Each agent\'s own command-line screen, exactly as it ships, started in the chat\'s folder. Switch a chat back to Akron\'s chat any time from its menu.' },
];

// The agents Akron installs and keeps updated (electron/runtimes.js), plus Auto and
// the free models. `id` is the sign-in provider (electron/provider-oauth.js).
export const AGENTS = [
  { id: 'auto', kind: 'auto', label: 'Auto', sub: 'Akron picks the agent and model for each request from the ones you are signed in to.' },
  { id: 'claude', runtime: 'claude-code', label: 'Claude Code', vendor: 'Anthropic', model: 'claude-sonnet-5-6', cli: 'claude' },
  { id: 'chatgpt', runtime: 'codex', label: 'Codex', vendor: 'OpenAI', cli: 'codex' },
  { id: 'antigravity', runtime: 'antigravity-cli', label: 'Gemini / Antigravity', vendor: 'Google', cli: 'agy' },
  { id: 'grok', runtime: 'grok', label: 'Grok', vendor: 'xAI', cli: 'grok' },
  { id: 'kimi', runtime: 'kimi-code', label: 'Kimi Code', vendor: 'Moonshot', cli: 'kimi' },
  { id: 'copilot', runtime: 'github-copilot', label: 'GitHub Copilot', vendor: 'GitHub', cli: 'copilot', firstUse: true },
  { id: 'cursor', runtime: 'cursor-agent', label: 'Cursor Agent', vendor: 'Cursor', cli: 'cursor-agent', firstUse: true },
  // Item 64: OpenCode in Akron's chat (opencode-cli.js) and in the Terminal surface (its own TUI).
  { id: 'opencode', runtime: 'opencode', label: 'OpenCode', vendor: 'OpenCode', cli: 'opencode', firstUse: true },
  { id: 'free', kind: 'free', label: 'Free models', sub: 'Akron\'s free model router on this computer, with free keys of your own; slower and less capable.' },
];

export const STATE_TEXT = { ready: 'Ready', signin: 'Not signed in', needskey: 'Needs a key', installing: 'Installing…', unavailable: 'Not available' };

/** The provider list from `window.autobot.providerStatus()` ({ ok, status: { providers } }). */
export function providersFromStatus(r) {
  if (!r || typeof r !== 'object') return [];
  if (r.status && Array.isArray(r.status.providers)) return r.status.providers;
  return Array.isArray(r.providers) ? r.providers : [];
}

/**
 * One tile's state from the sign-in status and the runtime list.
 * ready: signed in (or needs no account) · signin: installed (or installs on first
 * use) but not signed in · needskey: the free router without a key · installing: its
 * runtime is downloading · unavailable.
 */
export function agentTileState(agent, { providers = [], runtimes = [], freeEmpty = false } = {}) {
  if (!agent) return { state: 'unavailable' };
  // The free router has no model before it has a key: nothing to start a chat with.
  if (agent.kind === 'free' && freeEmpty) return { state: 'needskey', note: 'Ready once you add a free key in Settings → Models & Accounts, for example from Groq or Google.' };
  if (agent.kind === 'auto' || agent.kind === 'free') return { state: 'ready' };
  const p = providers.find((x) => x && x.id === agent.id);
  const r = runtimes.find((x) => x && x.id === agent.runtime);
  if (p && p.signedIn) return { state: 'ready', account: p.active || '' };
  if (r && r.busy) return { state: 'installing' };
  if (r && r.source && r.source !== 'missing') return { state: 'signin' };
  if (agent.firstUse) return { state: 'signin', note: 'Installs when you sign in' };
  return { state: 'unavailable' };
}

/**
 * The provider list with the models each account really has (`window.autobot.providerModels`).
 * The built-in lists go stale: Codex' still began with gpt-5-4, which ChatGPT plans refuse.
 */
export function withLiveModels(providers = [], live = {}) {
  return (Array.isArray(providers) ? providers : []).map((p) => (p && Array.isArray(live[p.id]) && live[p.id].length ? { ...p, models: live[p.id], liveModels: true } : p));
}

/** The model an agent starts on: our pick (when the account has it), else the account's default or its first. */
export function agentModel(agent, providers = []) {
  if (!agent) return '';
  const p = providers.find((x) => x && x.id === agent.id);
  const list = p && Array.isArray(p.models) ? p.models : [];
  if (agent.model && !(p && p.liveModels && !list.some((m) => m && m.id === agent.model))) return agent.model;
  const m = list.find((x) => x && x.recommended) || list[0];
  return (m && m.id) || '';
}

/**
 * The provider settings for a picked agent (the same shape the model menu writes),
 * or null when nothing changes. `free` is the router the app already ships with.
 */
export function providerForAgent(agentId, { providers = [], current = {}, freeDefault = null } = {}) {
  const agent = AGENTS.find((a) => a.id === agentId);
  if (!agent) return null;
  const cur = current && typeof current === 'object' ? current : {};
  if (agent.kind === 'auto') return { ...cur, routingMode: 'auto', reasoningLevel: 'auto', activePresetId: 'auto' };
  if (agent.kind === 'free') return { ...(freeDefault || {}), ...pickKeep(cur), routingMode: 'direct', oauthProvider: '', transport: '', oauth: false, accessToken: '' };
  const p = providers.find((x) => x && x.id === agent.id);
  const account = (p && p.active) || '';
  return {
    ...cur,
    baseURL: '',
    apiKey: '',
    model: agentModel(agent, providers),
    maxTokens: 32000,
    contextWindow: 0,
    supportsTools: true,
    oauthProvider: account ? `${agent.id}:${account}` : agent.id,
    transport: (p && p.transport) || 'cli',
    oauth: true,
    accessToken: '',
    routingMode: 'direct',
    activePresetId: 'direct',
  };
}
function pickKeep(cur) {
  const keep = {};
  for (const k of ['temperature', 'reasoningLevel']) if (cur[k] != null) keep[k] = cur[k];
  return keep;
}

/** Which tile matches the provider the app is using now (for returning users). */
export function currentAgentId(provider = {}) {
  // In Auto the account on the provider is only the last one the router used.
  if (provider.routingMode === 'auto') return 'auto';
  const op = String(provider.oauthProvider || '').split(':')[0];
  if (op && AGENTS.some((a) => a.id === op)) return op;
  // The free router by either name of this computer (localhost or 127.0.0.1; :31415 is its compatibility port).
  if (/^https?:\/\/(?:localhost|127\.0\.0\.1):(?:3001|31415)(?:\/|$)/i.test(String(provider.baseURL || '').trim())) return 'free';
  return '';
}

// Item 62: "Make default" in the model menu, and what the default is called everywhere.
/** What is saved as the default for the provider a chat uses now: the agent tile and the model. */
export function defaultChoiceFor(provider = {}) {
  const p = provider && typeof provider === 'object' ? provider : {};
  const agent = currentAgentId(p);
  return { defaultAgent: agent || '', defaultModel: agent === 'auto' ? 'auto' : String(p.model || '').trim() };
}

/** Is this provider the saved default? (false while nothing was ever made the default) */
export function isDefaultChoice(provider, settings) {
  const s = settings || {};
  if (!s.defaultAgent && !s.defaultModel) return false;
  const c = defaultChoiceFor(provider);
  if (c.defaultAgent !== (s.defaultAgent || '')) return false;
  // A default saved by the setup before models were saved names only the agent.
  return !s.defaultModel || c.defaultModel === s.defaultModel;
}

/** The default in words: "Claude Code · claude-sonnet-5-6", "Auto", "Free models", or a model name. */
export function defaultLabel({ defaultAgent = '', defaultModel = '' } = {}) {
  const a = AGENTS.find((x) => x.id === defaultAgent);
  const model = String(defaultModel || '').trim();
  if (a && a.kind === 'auto') return 'Auto';
  if (a && a.kind === 'free') return model && model !== 'auto' ? `Free models · ${model}` : 'Free models';
  if (a) return model ? `${a.label} · ${model}` : a.label;
  return model;
}

/** Skipping the setup says what new chats will use (owner, 2 Dec 20:07: no silent default). */
export function skipMessage(provider) {
  // Nothing picked yet: the free models when there is one, else what the user is signed in to (electron/free-default.js). The message box calls that Auto, too.
  const choice = defaultChoiceFor(provider);
  const label = choice.defaultAgent === 'free' && /^(?:auto)?$/i.test(choice.defaultModel) ? 'Auto' : defaultLabel(choice);
  return label
    ? tf('Skip setup? New chats will use {model}. You can open it again from the account menu (bottom left) → Set up Akron again.', { model: label })
    : tf("Skip setup? New chats will use the model picked in the chat's model menu. You can open it again from the account menu (bottom left) → Set up Akron again.");
}

export const NEW_CHAT_STARTS = [
  { id: 'default', label: 'Default agent', sub: 'Every new chat starts with your default agent and model.' },
  { id: 'last', label: 'Last chat\'s model', sub: 'A new chat starts with the model of the chat you were in.' },
];
/** Where a new chat takes its model from. Once a default was chosen, the default (unless changed in Settings). */
export function newChatStartsFrom(settings) {
  const s = settings || {};
  if (s.newChatModel === 'default' || s.newChatModel === 'last') return s.newChatModel;
  return s.defaultAgent || s.defaultModel ? 'default' : 'last';
}

export const PERMISSION_CHOICES = [
  { id: 'ask', label: 'Ask first', sub: 'Agents ask before every action.' },
  { id: 'auto', label: 'Automatic', badge: 'Recommended', sub: 'Agents work without stopping to ask. Your rules in Settings → Permissions can still block or ask about specific commands.' },
  { id: 'acceptEdits', label: 'Edits only', sub: 'File edits run on their own; every command asks first.' },
  { id: 'bypass', label: 'Full access', sub: 'Agents run commands and change files without asking. Use only in projects you trust.', warn: true },
];

// Looks: Akron's own palettes and well-known open palettes (all MIT-licensed:
// Nord, Catppuccin, Solarized, Gruvbox, Dracula, Tokyo Night). Each sets the
// accent; the surfaces come from src/styles/looks.css ([data-look]).
export const LOOKS = [
  { id: 'akron', label: 'Akron', accent: '#10b981', dark: ['#1c1c1b', '#222221', '#f4f4f6'], light: ['#ffffff', '#faf9f7', '#111114'] },
  { id: 'graphite', label: 'Graphite', accent: '#3b82f6', lightAccent: '#2563eb', dark: ['#17181b', '#1e2024', '#eceef2'], light: ['#fbfbfc', '#f2f3f5', '#15171a'] },
  { id: 'nord', label: 'Nord', accent: '#88c0d0', lightAccent: '#5e81ac', dark: ['#2e3440', '#3b4252', '#eceff4'], light: ['#eceff4', '#e5e9f0', '#2e3440'] },
  { id: 'catppuccin', label: 'Catppuccin', accent: '#cba6f7', lightAccent: '#8839ef', dark: ['#1e1e2e', '#181825', '#cdd6f4'], light: ['#eff1f5', '#e6e9ef', '#4c4f69'] },
  { id: 'solarized', label: 'Solarized', accent: '#268bd2', lightAccent: '#268bd2', dark: ['#002b36', '#073642', '#eee8d5'], light: ['#fdf6e3', '#eee8d5', '#073642'] },
  { id: 'gruvbox', label: 'Gruvbox', accent: '#fe8019', lightAccent: '#af3a03', dark: ['#282828', '#32302f', '#ebdbb2'], light: ['#fbf1c7', '#f2e5bc', '#3c3836'] },
  { id: 'dracula', label: 'Dracula', accent: '#bd93f9', lightAccent: '#644ac9', dark: ['#282a36', '#21222c', '#f8f8f2'], light: ['#f8f8f2', '#efeff6', '#282a36'] },
  { id: 'tokyo-night', label: 'Tokyo Night', accent: '#7aa2f7', lightAccent: '#2e7de9', dark: ['#1a1b26', '#16161e', '#c0caf5'], light: ['#e1e2e7', '#d5d6db', '#3760bf'] },
];

export const COLOR_MODES = [
  { id: 'auto', label: 'System' },
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
];

export const LAYOUTS = [
  { id: 'classic', label: 'Classic', sub: 'Sidebar, chat and the Environment panel.' },
  { id: 'focus', label: 'Focus', sub: 'Just the chat; open the sidebar and panels when you need them.' },
  { id: 'terminal', label: 'Terminal-first', sub: 'Sidebar, chat and a terminal beside it.' },
  { id: 'ide', label: 'IDE', sub: 'Files, editor and terminal, with the agent alongside.' },
];

/** What a layout changes: the sidebar, the side panel and the workbench mode. */
export function layoutEffects(id) {
  switch (id) {
    case 'focus': return { sidebarCollapsed: true, pane: null, workbench: 'agent' };
    case 'terminal': return { sidebarCollapsed: false, pane: 'terminal', workbench: 'agent' };
    case 'ide': return { sidebarCollapsed: false, pane: null, workbench: 'ide' };
    default: return { sidebarCollapsed: false, pane: 'env', workbench: 'agent' };
  }
}

/** look id -> { dark, light } accents: a look's accent is darker in light mode, unless the user picked their own. */
export const LOOK_ACCENTS = Object.fromEntries(LOOKS.map((l) => [l.id, { dark: l.accent, light: l.lightAccent || l.accent }]));

// Item 53: looks from installed Orca plugins (src/orcaPlugins.js fills this from the main
// process; their CSS is generated there from the plugin's theme tokens).
export const PLUGIN_LOOKS = [];
const HEX = /^#[0-9a-f]{6}$/i;
export function registerPluginLooks(list) {
  const ok = (Array.isArray(list) ? list : []).filter((l) => l && /^orca-[a-z0-9-]+$/.test(String(l.id)) && Array.isArray(l.dark) && Array.isArray(l.light));
  PLUGIN_LOOKS.splice(0, PLUGIN_LOOKS.length, ...ok.map((l) => ({
    id: l.id, label: String(l.label || l.id), plugin: String(l.plugin || ''), only: l.only === 'dark' || l.only === 'light' ? l.only : '',
    accent: HEX.test(l.accent) ? l.accent : '#10b981', lightAccent: HEX.test(l.lightAccent) ? l.lightAccent : (HEX.test(l.accent) ? l.accent : '#10b981'),
    dark: l.dark.slice(0, 3), light: l.light.slice(0, 3),
  })));
  for (const k of Object.keys(LOOK_ACCENTS)) if (k.startsWith('orca-')) delete LOOK_ACCENTS[k];
  for (const l of PLUGIN_LOOKS) LOOK_ACCENTS[l.id] = { dark: l.accent, light: l.lightAccent };
  return PLUGIN_LOOKS;
}
/** Akron's looks, then the looks installed Orca plugins add. */
export function allLooks() { return [...LOOKS, ...PLUGIN_LOOKS]; }

/** Settings patch for a look: Akron's own look is the carbon weave in black and green (owner, 4 Dec 18:18);
 *  the other looks are flat in their own colours. Picking a look is not picking Clean by hand (keepClean false). */
export function lookSettings(lookId) {
  const look = allLooks().find((l) => l.id === lookId) || LOOKS[0];
  const carbon = look.id === 'akron';
  const out = { look: look.id, accentColor: look.accent, surfaceFinish: carbon ? 'emerald-carbon' : 'clean', keepEmerald: carbon, keepClean: false, keepSolid: false, bgPattern: carbon ? 'carbon-weave' : 'solid' };
  // A plugin theme made for one mode only (Orca themes have a light or dark base) switches to it.
  if (look.only) { out.theme = look.only; if (look.only === 'light') out.accentColor = look.lightAccent || look.accent; }
  return out;
}

/** Settings patch for a colour mode. A plugin look made for one mode only goes back to the Akron look
 *  when another mode is picked (hand test 5 Dec: Orca Midnight, dark only, in Light kept its white
 *  accent on light surfaces, so Done and the title's "Code_" could not be seen). */
export function modeSettings(lookId, mode) {
  const look = allLooks().find((l) => l.id === lookId);
  if (look && look.only && mode !== look.only) return { ...lookSettings('akron'), theme: mode };
  return { theme: mode };
}

/** Item 65: Settings → Appearance "Reset to default": the Akron look (dark carbon, emerald), dark mode,
 *  the Classic layout. Matches DEFAULT_APPEARANCE_SETTINGS in settings/ExtendedSettingsPanels.jsx. */
export const LOOK_DEFAULTS = Object.freeze({
  theme: 'dark', look: 'akron', layout: 'classic', accentColor: '#10b981',
  surfaceFinish: 'emerald-carbon', keepEmerald: false, keepClean: false, keepSolid: false, bgPattern: 'carbon-weave',
});

/** Does this look, colour mode and layout already draw as the defaults (missing keys read as defaults)? */
export function isLookDefault(settings = {}) {
  const s = settings || {};
  return (s.look || 'akron') === 'akron'
    && (s.theme || 'dark') === 'dark'
    && (s.layout || 'classic') === 'classic'
    && String(s.accentColor || LOOK_DEFAULTS.accentColor).toLowerCase() === LOOK_DEFAULTS.accentColor
    && surfaceFinishOf(s) === LOOK_DEFAULTS.surfaceFinish
    && bgPatternOf(s) === LOOK_DEFAULTS.bgPattern;
}

export const NOTIFY_CHOICES = [
  { id: 'agent', label: 'An agent finishes', sound: 'staplebops-01' },
  { id: 'permissions', label: 'An agent needs your approval', sound: 'staplebops-02' },
  { id: 'questions', label: 'An agent asks you a question', sound: 'staplebops-05' },
  { id: 'errors', label: 'A run fails', sound: 'soft-pulse' },
];

/** The saved progress, safe against anything odd in storage. */
export function normalizeFirstRun(v) {
  const s = v && typeof v === 'object' ? v : {};
  const step = Number.isInteger(s.step) && s.step >= 0 && s.step < STEPS.length ? s.step : 0;
  return { version: Number(s.version) || 0, step, done: Boolean(s.done), skipped: Boolean(s.skipped), choices: s.choices && typeof s.choices === 'object' ? s.choices : {} };
}

/**
 * What the setup starts with: `base` is what the app uses now. Only an unfinished setup brings its own picks back.
 * A finished or skipped one used to as well, so "Change…" next to the default agent, then Finish, put back the look,
 * layout, permissions and sounds of the first setup over everything changed in Settings since (hunt 61).
 */
export function setupChoices(base = {}, saved = null) {
  const sv = normalizeFirstRun(saved);
  const picks = sv.done || sv.skipped ? {} : sv.choices;
  return { ...base, ...picks, notify: { ...(base.notify || {}), ...(picks.notify || {}) } };
}

/** The settings Finish writes for the look. Looks from Orca plugins count too; opened again with the look left as it
 *  was, nothing is written, so the user's own accent and finish stay (hunt 61). */
export function finishedLook(lookId, lookBefore, saved = null) {
  const sv = normalizeFirstRun(saved);
  if ((sv.done || sv.skipped) && lookId === (lookBefore || 'akron')) return {};
  return lookSettings(lookId);
}

/** Open on its own only once per setup version, never under tests or ?nosetup. */
export function shouldOpenFirstRun({ state, isTestEnv, webdriver, search } = {}) {
  const s = normalizeFirstRun(state);
  if ((s.done || s.skipped) && s.version >= FIRST_RUN_VERSION) return false;
  if (isTestEnv || webdriver) return false;
  if (typeof search === 'string' && /(?:[?&])(?:nosetup|notour)(?:=|&|$)/i.test(search)) return false;
  return true;
}
