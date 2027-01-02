'use strict';
// Chrome extension host: unpacked Chrome extensions run in windows of Akron
// Code, and this module answers what they ask of the browser.
//
// Two halves:
//
//   1. HOST PROTOCOL (this module, main process)
//      The 11 channels of CHANNELS below, between an extension's page
//      (extension-preload.js) and the main process.
//
//      `invoke(api, args)` takes a `chrome.*` path ("tabs.query",
//      "storage.local.get", "cookies.getAll") and answers it. Namespaces Akron
//      Code can serve itself are answered natively (tabs, windows, storage,
//      cookies, notifications, action, alarms, i18n, runtime, permissions,
//      management, commands, contextMenus, debugger). Everything else is
//      forwarded to a connected Chrome extension over the bridge.
//
//   2. EXTENSION BRIDGE (loopback WebSocket)
//      A real MV3 extension running in the user's Chrome connects to
//      127.0.0.1:<port> and either serves `invoke` requests (so agentic mode
//      and Chrome-only namespaces work) or pushes `event` frames that become
//      `chrome.runtime.onMessage` deliveries in the hosted page.
//
// Every answer is `{ok:true,value}` or `{ok:false,message}`. A page gets only
// the files that `web_accessible_resources` lets it have, and a path that
// leaves the extension's folder is refused before the disk is touched.
//
// The names of the `chrome.*` namespaces, methods, events and permissions, and
// the error texts that extensions look for ("Receiving end does not exist"),
// are Chrome's own: an extension written for Chrome runs only with them.

const fs = require('fs');
const path = require('path');
const os = require('os');

// Electron is optional so every contract in test/extensionhost.test.js runs
// headless (`node test/extensionhost.test.js`).
let electron = null;
try { electron = require('electron'); } catch (_) { electron = null; }

// ---------------------------------------------------------------------------
// 1. Channel table. The other ends are extension-preload.js and, in the Rust
//    version, src-tauri/sidecar/electron-shim/links.js.
// ---------------------------------------------------------------------------
const CHANNELS = Object.freeze({
  call: 'akron-ext:call',                // page -> host: one chrome.* call
  page: 'akron-ext:page',                // page -> host: a file of an extension
  hear: 'akron-ext:hear',                // page -> host: wants to hear an event
  news: 'akron-ext:news',                // both ways: an event
  heard: 'akron-ext:heard',              // page -> host: the event has arrived
  about: 'akron-ext:about',              // page -> host: what is known about an extension
  greet: 'akron-ext:greet',              // page -> host: send chrome.runtime.onInstalled once more
  portOpen: 'akron-ext:port-open',       // both ways: a port was opened
  portSay: 'akron-ext:port-say',         // both ways: a message in a port, or its end
  agentAsk: 'akron-ext:agent-ask',       // page -> host: an agent operation
  agentAnswer: 'akron-ext:agent-answer', // page -> host: its result
});

// Short name -> canonical channel, so callers may use either form.
const CHANNEL_ALIASES = (() => {
  const m = new Map();
  for (const [short, full] of Object.entries(CHANNELS)) {
    m.set(short, full);
    m.set(full, full);
    m.set(full.replace(/^akron-ext:/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase()), full);
  }
  return m;
})();

function canonicalChannel(name) {
  const key = String(name == null ? '' : name);
  return CHANNEL_ALIASES.get(key) || CHANNEL_ALIASES.get(key.toLowerCase()) || null;
}

// ---------------------------------------------------------------------------
// 2. What a permission means for the person, one sentence each. `warning`
//    stands for what reaches the person's own data, `plain` for the rest. The
//    keys are Chrome's names of the permissions.
// ---------------------------------------------------------------------------
const PERMISSIONS = Object.freeze(new Map(Object.entries({
  clipboardRead: { warning: 'See everything you copy' },
  contextMenus: { plain: 'Put its own entries into the right-click menu' },
  cookies: { plain: 'See and set cookies, only for the sites it may open' },
  gcm: { plain: 'Receive push messages through Google' },
  identity: { plain: 'Open a sign-in window for you' },
  nativeMessaging: { warning: 'Talk to other programs on this computer' },
  notifications: { warning: 'Show you notices on the desktop' },
  privacy: { warning: 'Switch the browser’s privacy options on and off' },
  tabs: { warning: 'See which pages you open' },
  webNavigation: { warning: 'See which pages you open' },
})));

// The one extension that may drive the agent operations: Claude in Chrome. Its
// public id in Chrome's store and the names of the three operations are what
// that extension knows them by.
const AGENT_EXTENSION_IDS = Object.freeze(['gejiddohjgogedgjnonbofjigllpkmbf']);
const AGENTIC_OPS = Object.freeze([
  'agenticMode.enable',
  'agenticMode.disable',
  'agenticAutofill.fillCredential',
]);
function isAgenticOp(op) {
  return typeof op === 'string' && AGENTIC_OPS.includes(op);
}

// ---------------------------------------------------------------------------
// 3. Limits
// ---------------------------------------------------------------------------
const MAX_ARGS_BYTES = 4 * 1024 * 1024;
const MAX_DEPTH = 32;
const MAX_PORT_MESSAGE = 64 * 1024 * 1024;
const MAX_PATH_LEN = 4096;
const MAX_RESOURCE_RULES = 100;
const INVOKE_TIMEOUT_MS = 30000;
const AGENTIC_TIMEOUT_MS = 25000;
// Hunt 57: how many recent event acks (owners and late answers) the host remembers; older ones are dropped.
const ACK_MEMORY = 1024;

const EXT_ID_RE = /^[a-p]{32}$/;
const SAFE_PATH_RE = /^[A-Za-z0-9._\-/]+$/;

// ---------------------------------------------------------------------------
// 4. Namespace registry
//
// `native` namespaces are answered by Akron Code itself. The rest exist so the
// hosted page sees the full `chrome` object and gets a clear answer when the
// permission is missing or only a real Chrome can do it.
// ---------------------------------------------------------------------------
function ns(namespace, opts = {}) {
  return {
    namespace,
    permission: opts.permission === undefined ? null : opts.permission,
    manifestKey: opts.manifestKey || null,
    methods: opts.methods || [],
    events: opts.events || [],
    constants: opts.constants || null,
    native: !!opts.native,
  };
}

const NAMESPACES = Object.freeze([
  ns('action', { manifestKey: 'action', native: true, methods: ['setTitle', 'getTitle', 'setIcon', 'setPopup', 'getPopup', 'setBadgeText', 'getBadgeText', 'setBadgeBackgroundColor', 'getBadgeBackgroundColor', 'setBadgeTextColor', 'getBadgeTextColor', 'enable', 'disable', 'isEnabled', 'getUserSettings', 'openPopup'], events: ['onClicked', 'onUserSettingsChanged'] }),
  ns('alarms', { native: true, methods: ['create', 'get', 'getAll', 'clear', 'clearAll'], events: ['onAlarm'] }),
  ns('bookmarks', { permission: 'bookmarks', methods: ['get', 'getChildren', 'search', 'create'], events: ['onCreated', 'onRemoved', 'onChanged'] }),
  ns('browsingData', { permission: 'browsingData', methods: ['remove', 'removeCookies', 'removeHistory'] }),
  ns('commands', { manifestKey: 'commands', native: true, methods: ['getAll'], events: ['onCommand'] }),
  ns('contentSettings', { permission: 'contentSettings', methods: ['get', 'set', 'clear'] }),
  ns('contextMenus', { permission: 'contextMenus', native: true, methods: ['create', 'update', 'remove', 'removeAll'], events: ['onClicked'] }),
  ns('cookies', { permission: 'cookies', native: true, methods: ['get', 'getAll', 'set', 'remove', 'getAllCookieStores'], events: ['onChanged'], constants: { SameSiteStatus: { LAX: 'lax', NO_RESTRICTION: 'no_restriction', STRICT: 'strict', UNSPECIFIED: 'unspecified' } } }),
  ns('debugger', { permission: 'debugger', native: true, methods: ['attach', 'detach', 'sendCommand', 'getTargets'], events: ['onDetach', 'onEvent'] }),
  ns('declarativeContent', { permission: 'declarativeContent', methods: ['onPageChanged'] }),
  ns('desktopCapture', { permission: 'desktopCapture', methods: ['chooseDesktopMedia'] }),
  ns('downloads', { permission: 'downloads', methods: ['download', 'search', 'cancel', 'pause', 'resume'], events: ['onCreated', 'onChanged'] }),
  ns('extension', { native: true, methods: ['isAllowedIncognitoAccess', 'isAllowedFileSchemeAccess', 'getViews'], events: [] }),
  ns('extensionPageClipboard', { native: true, methods: ['writeText'] }),
  ns('fontSettings', { permission: 'fontSettings', methods: ['getFont', 'setFont', 'clearFont'] }),
  ns('gcm', { permission: 'gcm', methods: ['register', 'unregister', 'send'], events: ['onMessage', 'onMessagesDeleted', 'onSendError'], constants: { MAX_MESSAGE_SIZE: 4096 } }),
  ns('history', { permission: 'history', methods: ['search', 'addUrl', 'deleteUrl'], events: ['onVisited', 'onVisitRemoved'] }),
  ns('i18n', { native: true, methods: ['getMessage', 'getUILanguage', 'getAcceptLanguages'] }),
  ns('identity', { permission: 'identity', methods: ['getProfileUserInfo', 'getAuthToken', 'removeCachedAuthToken', 'clearAllCachedAuthTokens'], events: ['onSignInChanged'], constants: { AccountStatus: { ANY: 'ANY', SYNC: 'SYNC' } } }),
  ns('idle', { permission: 'idle', methods: ['queryState', 'setDetectionInterval'], events: ['onStateChanged'] }),
  ns('instanceID', { methods: ['getID', 'deleteID', 'getCreationTime'] }),
  ns('management', { permission: 'management', native: true, methods: ['getAll', 'get', 'setEnabled', 'uninstall', 'getSelf'], events: ['onInstalled', 'onEnabled', 'onDisabled'] }),
  ns('notifications', { permission: 'notifications', native: true, methods: ['create', 'update', 'clear', 'getAll', 'getPermissionLevel'], events: ['onClicked', 'onClosed', 'onButtonClicked'] }),
  ns('omnibox', { manifestKey: 'omnibox', methods: ['setDefaultSuggestion'], events: ['onInputStarted', 'onInputChanged', 'onInputEntered'] }),
  ns('pageCapture', { permission: 'pageCapture', methods: ['saveAsMHTML'] }),
  ns('permissions', { native: true, methods: ['getAll', 'contains', 'request', 'remove'], events: ['onAdded', 'onRemoved'] }),
  ns('power', { permission: 'power', methods: ['requestKeepAwake', 'releaseKeepAwake'] }),
  ns('privacy', { permission: 'privacy', methods: ['network', 'services', 'websites'] }),
  ns('readingList', { permission: 'readingList', methods: ['addEntry', 'query', 'removeEntry'], events: ['onEntryAdded', 'onEntryRemoved'] }),
  ns('runtime', { native: true, methods: ['getManifest', 'getURL', 'getPlatformInfo', 'sendMessage', 'sendNativeMessage', 'connect', 'reload', 'setUninstallURL', 'getBackgroundPage', 'openOptionsPage', 'getContexts'], events: ['onMessage', 'onInstalled', 'onStartup', 'onConnect', 'onSuspend'] }),
  ns('scripting', { permission: 'scripting', native: true, methods: ['executeScript', 'insertCSS', 'removeCSS', 'getRegisteredContentScripts', 'registerContentScripts', 'unregisterContentScripts'], events: [] }),
  ns('search', { permission: 'search', methods: ['query'] }),
  ns('sessions', { permission: 'sessions', methods: ['getRecentlyClosed', 'getDevices', 'restore'], events: ['onChanged'] }),
  ns('sidePanel', { permission: 'sidePanel', native: true, methods: ['setOptions', 'getOptions', 'setPanelBehavior', 'open'] }),
  ns('storage', { native: true, methods: ['get', 'set', 'remove', 'clear', 'getBytesInUse'], events: ['onChanged'] }),
  ns('system', { methods: ['getInfo'] }),
  ns('tabCapture', { permission: 'tabCapture', methods: ['getMediaStreamId', 'capture'], events: ['onStatusChanged'] }),
  ns('tabGroups', { permission: 'tabGroups', native: true, methods: ['get', 'query', 'update'], events: ['onCreated', 'onUpdated', 'onRemoved'] }),
  ns('tabs', { native: true, methods: ['get', 'getCurrent', 'query', 'create', 'update', 'remove', 'reload', 'duplicate', 'goBack', 'goForward', 'sendMessage', 'executeScript', 'captureVisibleTab'], events: ['onCreated', 'onUpdated', 'onRemoved', 'onActivated', 'onHighlighted'] }),
  ns('topSites', { permission: 'topSites', methods: ['get'] }),
  ns('tts', { permission: 'tts', methods: ['speak', 'stop', 'getVoices'], events: [] }),
  ns('ttsEngine', { permission: 'ttsEngine', events: ['onSpeak', 'onStop'] }),
  ns('webAuthenticationProxy', { permission: 'webAuthenticationProxy', methods: ['attach', 'detach'] }),
  ns('webNavigation', { permission: 'webNavigation', methods: ['getFrame', 'getAllFrames'], events: ['onBeforeNavigate', 'onCommitted', 'onCompleted', 'onDOMContentLoaded', 'onHistoryStateUpdated'] }),
  ns('windows', { native: true, methods: ['get', 'getCurrent', 'getLastFocused', 'getAll', 'create', 'update', 'remove'], events: ['onCreated', 'onRemoved', 'onFocusChanged'] }),
]);

const NS_BY_NAME = new Map(NAMESPACES.map((n) => [n.namespace, n]));

// `chrome.storage.local.get` -> { namespace:'storage', path:['local','get'] }
function parseApi(api) {
  if (typeof api !== 'string' || !api.trim()) return null;
  const parts = api.trim().split('.').filter(Boolean);
  if (parts.length < 2) return null;
  const namespace = parts.shift();
  if (!NS_BY_NAME.has(namespace)) return null;
  return { namespace, path: parts };
}

// ---------------------------------------------------------------------------
// 5. Argument check: plain data only, not too deep and not too big
// ---------------------------------------------------------------------------
function assertArgs(args, budget = MAX_ARGS_BYTES) {
  let bytes = 0;
  const walk = (v, depth) => {
    if (v == null) return v;
    const t = typeof v;
    if (t === 'string') { bytes += v.length + 2; }
    else if (t === 'number' || t === 'boolean') { bytes += 8; }
    else if (t === 'object') {
      if (depth > MAX_DEPTH) throw new Error(`Extension call refused: its data goes more than ${MAX_DEPTH} levels deep.`);
      if (Array.isArray(v)) {
        for (const item of v) walk(item, depth + 1);
      } else {
        for (const k of Object.keys(v)) { bytes += k.length + 2; walk(v[k], depth + 1); }
      }
    } else {
      throw new Error(`Extension call refused: a ${t} cannot be sent, only plain data.`);
    }
    if (bytes > budget) throw new Error(`Extension call refused: its data is over ${Math.floor(budget / (1024 * 1024))} MiB.`);
    return v;
  };
  walk(args, 0);
  return true;
}

// Never let a raw JSON-RPC envelope, stack, or HTML body escape to the UI.
function sanitizeError(err) {
  const message = err && err.message != null ? String(err.message) : '';
  // `new Error('')` stringifies to "Error" — that is noise, not a reason.
  const isErrorLike = err instanceof Error || (err && typeof err.name === 'string' && typeof err.message === 'string');
  const raw = (message || (isErrorLike ? '' : String(err == null ? '' : err))).trim();
  if (!raw) return 'extension call failed';
  const first = raw.split('\n')[0];
  const clean = first
    .replace(/<[^>]{1,200}>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (clean || 'extension call failed').slice(0, 300);
}

function normalizeExtensionId(id) {
  const s = String(id == null ? '' : id).trim().toLowerCase();
  return EXT_ID_RE.test(s) ? s : null;
}

// ---------------------------------------------------------------------------
// 6. Page serving — chrome-extension://<id>/<path>
// ---------------------------------------------------------------------------
const PAGE_SCHEMES = Object.freeze(['chrome-extension:', 'autobot-extension:', 'helio-extension:']);

function parseExtensionUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch (_) { return null; }
  if (!PAGE_SCHEMES.includes(u.protocol)) return null;
  const id = normalizeExtensionId(u.hostname);
  if (!id) return null;
  if (u.username || u.password || u.port) return null;
  let rel = u.pathname || '/';
  try { rel = decodeURIComponent(rel); } catch (_) { return null; }
  rel = rel.replace(/^\/+/, '');
  if (rel === '') rel = 'index.html';
  return { extensionId: id, path: rel, href: u.href };
}

// Reject encoded separators, dot segments, trailing dots/spaces and NULs
// before anything touches the filesystem.
function safeExtensionPath(rel) {
  const p = String(rel || '');
  if (!p || p.length > MAX_PATH_LEN) return null;
  if (/[\\\0]/.test(p)) return null;
  if (!SAFE_PATH_RE.test(p)) return null;
  const segments = p.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') return null;
    if (/[. ]$/.test(seg)) return null;
  }
  return p;
}

function globToRegExp(glob) {
  const g = String(glob || '');
  let out = '^';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { out += '.*'; i++; }
      else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(out + '$');
}

function matchPatternToRegExp(pattern) {
  const p = String(pattern || '');
  const m = /^(\*|https?|file|ftp):\/\/([^/]*)(\/.*)$/.exec(p);
  if (!m) return null;
  const [, scheme, host, rest] = m;
  const schemeRe = scheme === '*' ? 'https?' : scheme;
  // Escape the literal first, then splice in the wildcard, otherwise the
  // escaping pass would mangle the `(?:...)` group we just inserted.
  const esc = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  let hostRe;
  if (host === '*') hostRe = '[^/]+';
  else if (host.startsWith('*.')) hostRe = '(?:[^/]+\\.)?' + esc(host.slice(2));
  else hostRe = esc(host);
  const pathRe = rest.split('*').map(esc).join('.*');
  return new RegExp('^' + schemeRe + '://' + hostRe + pathRe + '$');
}

function matchesAnyPattern(url, patterns) {
  if (!url) return false;
  for (const pat of patterns || []) {
    if (pat === '<all_urls>') { if (/^(?:https?|file|ftp):/i.test(url)) return true; continue; }
    const re = matchPatternToRegExp(pat);
    if (re && re.test(url)) return true;
  }
  return false;
}

// MV2: array of globs. MV3: [{ resources:[glob], matches:[pattern] }].
function isWebAccessible(manifest, rel, initiatorUrl) {
  const war = manifest && manifest.web_accessible_resources;
  if (!Array.isArray(war)) return false;
  if (manifest.manifest_version === 2) {
    return war.slice(0, MAX_RESOURCE_RULES).some((glob) => globToRegExp(glob).test(rel));
  }
  const rules = war.slice(0, MAX_RESOURCE_RULES).filter((r) => r && typeof r === 'object');
  return rules.some((rule) => {
    if (!Array.isArray(rule.resources) || rule.resources.length > MAX_RESOURCE_RULES) return false;
    const hit = rule.resources.some((glob) => globToRegExp(glob).test(rel));
    if (!hit) return false;
    return matchesAnyPattern(initiatorUrl, rule.matches);
  });
}

// ---------------------------------------------------------------------------
// 7. Durable state (~/.autobot, never ~/.claude)
// ---------------------------------------------------------------------------
const DATA_DIR = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
const EXT_DIR = path.join(DATA_DIR, 'extensions');
const STORAGE_FILE = path.join(DATA_DIR, 'extension-storage.json');
const STATE_FILE = path.join(DATA_DIR, 'extension-state.json');

function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }
// Hunt 57: storage and state are written to a temp file and renamed into place (a crash mid-write used to
// leave half a file), the last good copy is kept as <file>.bak, and a corrupt file falls back to that copy
// instead of silently resetting every extension's storage to {}.
function parseJSONFile(file) {
  if (!fs.existsSync(file)) return undefined;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function readJSON(file, fallback) {
  for (const f of [file, file + '.bak']) {
    try { const v = parseJSONFile(f); if (v !== undefined && v !== null) return v; } catch (_) {}
  }
  return fallback;
}
function writeJSON(file, v) {
  ensureDir(path.dirname(file));
  try { if (parseJSONFile(file) !== undefined) fs.copyFileSync(file, file + '.bak'); } catch (_) {}
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} throw e; }
}

function readManifest(dir) {
  const file = path.join(dir, 'manifest.json');
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function declaredPermissions(manifest) {
  const perms = new Set();
  for (const k of ['permissions', 'optional_permissions']) {
    for (const p of (manifest && manifest[k]) || []) if (typeof p === 'string') perms.add(p);
  }
  for (const entry of ((manifest && manifest.host_permissions) || [])) if (typeof entry === 'string') perms.add(entry);
  return perms;
}

// ---------------------------------------------------------------------------
// 8. Native namespace implementations
//
// Each handler receives (path, args, ctx) and returns the value the caller
// gets back in `{ok:true,value}`. `ctx` = { host, extensionId, manifest }.
// ---------------------------------------------------------------------------
function electronApi() {
  if (!electron) throw new Error('extension host native APIs are unavailable outside the app');
  return electron;
}

const STORAGE_AREAS = Object.freeze(['local', 'sync', 'session', 'managed']);

// Per-extension storage: host.storage[extensionId][area]. The old on-disk shape was one bag shared by every
// extension (host.storage[area]); it is moved to the extension when exactly one is installed, else left untouched.
function storageBag(host, extensionId) {
  if (!host.storage || typeof host.storage !== 'object') host.storage = {};
  const id = extensionId ? String(extensionId) : '_none';
  if (STORAGE_AREAS.includes(id)) throw new Error('invalid extension id');
  const legacy = STORAGE_AREAS.filter((a) => host.storage[a] && typeof host.storage[a] === 'object');
  const cur = host.storage[id];
  const missing = !cur || typeof cur !== 'object';
  const empty = missing || STORAGE_AREAS.every((a) => !cur[a] || typeof cur[a] !== 'object' || !Object.keys(cur[a]).length);
  if (missing) host.storage[id] = {};
  if (empty && legacy.length && host.extensions && host.extensions.size === 1 && host.extensions.has(id)) {
    for (const a of legacy) { if (a !== 'session') host.storage[id][a] = host.storage[a]; delete host.storage[a]; }
    try { host.saveStorage(); } catch (_) {}
  }
  for (const area of STORAGE_AREAS) {
    if (!host.storage[id][area] || typeof host.storage[id][area] !== 'object') host.storage[id][area] = {};
  }
  return host.storage[id];
}

function pickKeys(bag, keys) {
  if (keys == null) return { ...bag };
  if (typeof keys === 'string') return { [keys]: Object.prototype.hasOwnProperty.call(bag, keys) ? bag[keys] : undefined };
  if (Array.isArray(keys)) {
    const out = {};
    for (const k of keys) out[k] = Object.prototype.hasOwnProperty.call(bag, k) ? bag[k] : undefined;
    return out;
  }
  if (typeof keys === 'object') {
    const out = { ...keys };
    for (const k of Object.keys(keys)) if (Object.prototype.hasOwnProperty.call(bag, k)) out[k] = bag[k];
    return out;
  }
  return {};
}

function redactTabFor(manifest, t) {
  if (!t || declaredPermissions(manifest).has('tabs') || hasHostAccess(manifest, t)) return t;
  const { url, title, favIconUrl, ...rest } = t;
  return rest;
}

function browserTabs() {
  const browser = require('./browser');
  const state = browser.listTabs() || {};
  const tabs = Array.isArray(state.tabs) ? state.tabs : [];
  return tabs.map((t, i) => ({
    id: Number.isFinite(t.id) ? t.id : i + 1,
    index: i,
    active: t.active != null ? !!t.active : t.id === state.activeId,
    highlighted: !!t.active,
    pinned: false,
    url: t.url || '',
    title: t.title || '',
    windowId: 1,
    incognito: false,
  }));
}

// Resolve an extension tab id (browserTabs numbering) to the pane's own tab; throws for an unknown id.
function resolvePaneTab(id) {
  const browser = require('./browser');
  const want = Number(id);
  const state = browser.listTabs() || {};
  const list = Array.isArray(state.tabs) ? state.tabs : [];
  const idx = list.findIndex((t, i) => (Number.isFinite(t.id) ? t.id : i + 1) === want);
  if (idx < 0) throw new Error(`No tab with id: ${id}.`);
  const t = list[idx];
  const active = t.active != null ? !!t.active : t.id === state.activeId;
  return { id: want, paneId: t.id, url: t.url || '', active, index: idx };
}

// True when the manifest's host permissions (or activeTab, for the active tab) cover the URL.
function hasHostAccess(manifest, tab, opts = {}) {
  const pats = [];
  for (const k of ['host_permissions', 'permissions', 'optional_host_permissions']) {
    for (const p of (manifest && manifest[k]) || []) if (typeof p === 'string') pats.push(p);
  }
  if (pats.includes('<all_urls>')) return true;
  if (matchesAnyPattern(tab.url, pats)) return true;
  return !opts.noActiveTab && !!(tab.active && pats.includes('activeTab'));
}

function activeTabOrThrow(args0, ctx, what) {
  const browser = require('./browser');
  let tab;
  if (args0 != null && args0 !== '') tab = resolvePaneTab(args0);
  else {
    const state = browser.listTabs() || {};
    const list = Array.isArray(state.tabs) ? state.tabs : [];
    const idx = list.findIndex((t) => (t.active != null ? !!t.active : t.id === state.activeId));
    if (idx < 0) throw new Error('No active tab.');
    tab = resolvePaneTab(Number.isFinite(list[idx].id) ? list[idx].id : idx + 1);
  }
  if (!hasHostAccess(ctx.manifest, tab)) throw new Error(`Cannot access contents of the page for ${what}. Extension manifest must request permission to access this host.`);
  return tab;
}

async function runScriptInTab(spec, tabId, ctx) {
  const browser = require('./browser');
  let code;
  if (typeof spec.code === 'string') code = spec.code;
  else if (spec.func != null) {
    if (typeof spec.func !== 'string') throw new Error('scripting.executeScript: func must be passed as a source string; functions cannot cross the extension IPC boundary.');
    code = `(${spec.func})(...${JSON.stringify(Array.isArray(spec.args) ? spec.args : [])})`;
  } else code = 'undefined';
  const tab = activeTabOrThrow(tabId, ctx, 'executeScript');
  if (!tab.active) throw new Error(`Cannot run a script in tab ${tab.id}: scripts can only run in the active tab. Activate it first.`);
  const r = await browser.executeJS(code, true);
  if (!r.ok) throw new Error(r.error || 'script failed');
  return [{ frameId: 0, result: r.result, documentId: '0' }];
}

function extensionStorage(method, path, args, ctx) {
  const area = path[0] && STORAGE_AREAS.includes(path[0]) ? path[0] : 'local';
  const op = area === path[0] ? path[1] : path[0];
  const bag = storageBag(ctx.host, ctx.extensionId)[area];
  if (area === 'managed' && ['set', 'remove', 'clear'].includes(op)) throw new Error('storage.managed is read-only');
  switch (op) {
    case 'get': return pickKeys(bag, args[0]);
    case 'getBytesInUse': {
      const picked = pickKeys(bag, args[0]);
      return Buffer.byteLength(JSON.stringify(picked), 'utf8');
    }
    case 'set': {
      const patch = args[0] && typeof args[0] === 'object' ? args[0] : {};
      const changes = {};
      for (const [k, v] of Object.entries(patch)) {
        changes[k] = { oldValue: bag[k], newValue: v };
        bag[k] = v;
      }
      ctx.host.saveStorage();
      ctx.host.deliverEvent('storage.onChanged', { changes, areaName: area }, { extensionId: ctx.extensionId });
      return undefined;
    }
    case 'remove': {
      const keys = Array.isArray(args[0]) ? args[0] : [args[0]];
      const changes = {};
      for (const k of keys) { if (k in bag) { changes[k] = { oldValue: bag[k] }; delete bag[k]; } }
      ctx.host.saveStorage();
      if (Object.keys(changes).length) ctx.host.deliverEvent('storage.onChanged', { changes, areaName: area }, { extensionId: ctx.extensionId });
      return undefined;
    }
    case 'clear': {
      const changes = {};
      for (const k of Object.keys(bag)) { changes[k] = { oldValue: bag[k] }; delete bag[k]; }
      ctx.host.saveStorage();
      if (Object.keys(changes).length) ctx.host.deliverEvent('storage.onChanged', { changes, areaName: area }, { extensionId: ctx.extensionId });
      return undefined;
    }
    default: throw new Error(`storage.${op} is not supported`);
  }
}

const BUILTINS = Object.freeze({
  async runtime(path, args, ctx) {
    const op = path[0];
    if (op === 'getManifest') return ctx.manifest || {};
    if (op === 'getURL') {
      const rel = String(args[0] == null ? '' : args[0]).replace(/^\/+/, '');
      return `chrome-extension://${ctx.extensionId}/${safeExtensionPath(rel) || ''}`;
    }
    if (op === 'getPlatformInfo') {
      return { os: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux', arch: process.arch === 'x64' ? 'x86-64' : process.arch, nacl_arch: 'x86-64' };
    }
    if (op === 'sendMessage') {
      // Chromium hands listeners (message, sender, sendResponse); keep that
      // shape so extensions written against real Chrome behave identically.
      const message = args[0];
      const sender = {
        id: ctx.extensionId,
        url: `chrome-extension://${ctx.extensionId}/${ctx.page || ''}`,
        origin: `chrome-extension://${ctx.extensionId}`,
        tab: undefined,
      };
      if (ctx.senderId != null) return ctx.host.askPages(ctx.extensionId, message, sender, ctx.senderId);
      ctx.host.deliverEvent('runtime.onMessage', [message, sender], { extensionId: ctx.extensionId });
      return undefined;
    }
    // Two calls of our own page script (extension-preload.js): what a listener said to a message, and the end of a port.
    if (op === 'answered') { ctx.host.pageAnswered(args[0], ctx.senderId, args[1] === true, args[2]); return undefined; }
    if (op === 'closePort') { ctx.host.closePort(args[0], { senderId: ctx.senderId }); return undefined; }
    if (op === 'getBackgroundPage') return null;
    if (op === 'openOptionsPage' || op === 'reload' || op === 'setUninstallURL') return undefined;
    if (op === 'getContexts') return [];
    throw new Error(`runtime.${op} is not supported`);
  },

  async storage(path, args, ctx) { return extensionStorage('storage', path, args, ctx); },

  async tabs(path, args, ctx) {
    const op = path[0];
    // Without the "tabs" permission or host access to a tab's URL, Chrome hides url/title/favIconUrl.
    const hasTabs = declaredPermissions(ctx.manifest).has('tabs');
    const redact = (t) => redactTabFor(ctx.manifest, t);
    // Deliver a tab event once per installed extension, each payload redacted against that receiver's manifest.
    const deliverTab = (name, build) => {
      for (const [eid, entry] of ctx.host.extensions) ctx.host.deliverEvent(name, build((t) => redactTabFor(entry.manifest, t)), { extensionId: eid });
    };
    if (op === 'query') {
      const q = (args[0] && typeof args[0] === 'object') ? args[0] : {};
      let tabs = browserTabs();
      if (q.active != null) tabs = tabs.filter((t) => t.active === !!q.active);
      if (q.currentWindow != null) tabs = tabs.filter((t) => t.windowId === 1);
      if (q.url) {
        const list = Array.isArray(q.url) ? q.url : [q.url];
        tabs = tabs.filter((t) => (hasTabs || hasHostAccess(ctx.manifest, t)) && matchesAnyPattern(t.url, list));
      }
      if (Number.isFinite(q.index)) tabs = tabs.filter((t) => t.index === q.index);
      if (Number.isFinite(q.windowId)) tabs = tabs.filter((t) => t.windowId === q.windowId);
      return tabs.map(redact);
    }
    if (op === 'get' || op === 'getCurrent') {
      const tabs = browserTabs();
      if (op === 'getCurrent') return redact(tabs.find((t) => t.active) || tabs[0] || null);
      const id = Number(args[0]);
      return redact(tabs.find((t) => t.id === id) || null);
    }
    if (op === 'create') {
      const spec = (args[0] && typeof args[0] === 'object') ? args[0] : {};
      const browser = require('./browser');
      if (spec.url) await browser.loadURL(spec.url);
      const tabs = browserTabs();
      const created = tabs[tabs.length - 1] || { id: 1, url: spec.url || '', title: '' };
      deliverTab('tabs.onCreated', (r) => ({ tab: r(created) }));
      return redact(created);
    }
    if (op === 'update') {
      // chrome.tabs.update(props) targets the active tab.
      const noId = args[0] != null && typeof args[0] === 'object';
      const spec = noId ? args[0] : ((args[1] && typeof args[1] === 'object') ? args[1] : {});
      const browser = require('./browser');
      let tid = args[0];
      if (noId || tid == null || tid === '') {
        const st = browser.listTabs() || {};
        const lst = Array.isArray(st.tabs) ? st.tabs : [];
        const ai = lst.findIndex((t) => (t.active != null ? !!t.active : t.id === st.activeId));
        if (ai < 0) throw new Error('No active tab.');
        tid = Number.isFinite(lst[ai].id) ? lst[ai].id : ai + 1;
      }
      const target = resolvePaneTab(tid);
      const id = target.id;
      if (spec.url) {
        if (!target.active) throw new Error(`Cannot navigate tab ${id}: only the active tab can be navigated. Activate it first.`);
        await browser.loadURL(spec.url);
      }
      if (spec.active === true && !target.active) browser.sendTabCommand({ type: 'switch', tabId: target.paneId });
      const tab = browserTabs().find((t) => t.id === id) || null;
      if (tab) deliverTab('tabs.onUpdated', (r) => { const t = r(tab); return { tabId: id, changeInfo: t.url !== undefined ? { url: t.url } : {}, tab: t }; });
      return redact(tab);
    }
    if (op === 'remove') {
      const browser = require('./browser');
      // Map the extension's tab id (browserTabs numbering) back to the pane's own tab id; the pane reads `tabId`
      // and, without one, closes the ACTIVE tab, so an unknown id must close nothing.
      const want = Number(args[0]);
      const state = browser.listTabs() || {};
      const list = Array.isArray(state.tabs) ? state.tabs : [];
      const idx = list.findIndex((t, i) => (Number.isFinite(t.id) ? t.id : i + 1) === want);
      if (idx < 0) throw new Error(`No tab with id: ${args[0]}.`);
      browser.sendTabCommand({ type: 'close', tabId: list[idx].id });
      deliverTab('tabs.onRemoved', () => ({ tabId: want, isWindowClosing: false, windowId: 1, removeInfo: { isWindowClosing: false, windowId: 1 } }));
      return undefined;
    }
    if (op === 'reload' || op === 'goBack' || op === 'goForward') {
      const browser = require('./browser');
      if (op === 'reload') await browser.reload();
      else if (op === 'goBack') await browser.goBack();
      else await browser.goForward();
      return undefined;
    }
    if (op === 'duplicate') {
      const tab = browserTabs().find((t) => t.id === Number(args[0]));
      if (!tab) throw new Error('no such tab');
      const browser = require('./browser');
      await browser.loadURL(tab.url);
      return redact(tab);
    }
    if (op === 'executeScript') {
      // chrome.tabs.executeScript([tabId,] details) (MV2)
      const hasId = typeof args[0] === 'number' || (typeof args[0] === 'string' && args[0] !== '');
      const spec = (hasId ? args[1] : args[0]) || {};
      return runScriptInTab(spec, hasId ? args[0] : null, ctx);
    }
    if (op === 'captureVisibleTab') {
      const browser = require('./browser');
      activeTabOrThrow(null, ctx, 'captureVisibleTab');
      const shot = await browser.screenshot();
      if (!shot || !shot.ok) throw new Error((shot && shot.error) || 'screenshot failed');
      return shot.dataUrl || shot.png || 'data:image/png;base64,';
    }
    if (op === 'sendMessage') {
      const target = resolvePaneTab(args[0]);
      ctx.host.deliverEvent('tabs.onMessage', { tabId: target.id, message: args[1] }, { extensionId: ctx.extensionId });
      return undefined;
    }
    throw new Error(`tabs.${op} is not supported`);
  },

  async windows(path, args, ctx) {
    const e = electronApi();
    const list = () => e.BrowserWindow.getAllWindows().map((w, i) => {
      const b = w.getBounds();
      return { id: w.id || i + 1, focused: w.isFocused(), alwaysOnTop: w.isAlwaysOnTop(), top: b.y, left: b.x, width: b.width, height: b.height, type: 'normal', incognito: false, state: w.isMaximized() ? 'maximized' : w.isMinimized() ? 'minimized' : 'normal' };
    });
    const op = path[0];
    if (op === 'getAll') return list();
    if (op === 'getCurrent' || op === 'getLastFocused') return list().find((w) => w.focused) || list()[0] || null;
    if (op === 'get') return list().find((w) => w.id === Number(args[0])) || null;
    if (op === 'create') {
      const spec = (args[0] && typeof args[0] === 'object') ? args[0] : {};
      // 46v: an extension may open a web page in a window, nothing else (no file:, no app pages), sandboxed, and
      // that window can neither leave the web nor open bare pop-ups.
      const target = spec.url ? String(spec.url) : '';
      if (target && !/^https?:\/\//i.test(target)) throw new Error('windows.create: only http and https pages can be opened');
      const win = new e.BrowserWindow({ width: spec.width || 900, height: spec.height || 700, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      const webOnly = (ev, u) => { if (!/^https?:\/\//i.test(String(u || ''))) { try { ev.preventDefault(); } catch (_) {} } };
      win.webContents.on('will-navigate', webOnly);
      win.webContents.on('will-redirect', webOnly);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      if (target) win.loadURL(target);
      return { id: win.id, width: spec.width || 900, height: spec.height || 700, focused: true, type: 'normal' };
    }
    if (op === 'update') {
      const win = e.BrowserWindow.fromId(Number(args[0]));
      const spec = (args[1] && typeof args[1] === 'object') ? args[1] : {};
      if (win && [spec.width, spec.height, spec.left, spec.top].some((v) => Number.isFinite(v))) {
        const cur = win.getBounds();
        win.setBounds({ x: Number.isFinite(spec.left) ? spec.left : cur.x, y: Number.isFinite(spec.top) ? spec.top : cur.y, width: spec.width || cur.width, height: spec.height || cur.height });
      }
      if (win && spec.focused) win.focus();
      return win ? { id: win.id, focused: win.isFocused() } : null;
    }
    if (op === 'remove') {
      const win = e.BrowserWindow.fromId(Number(args[0]));
      if (win) win.close();
      return undefined;
    }
    throw new Error(`windows.${op} is not supported`);
  },

  async cookies(path, args, ctx) {
    const e = electronApi();
    const jar = (e.session && (e.session.defaultSession || e.session.fromPartition('persist:main'))) || null;
    if (!jar) throw new Error('no cookie store available');
    const op = path[0];
    const need = (url) => {
      if (!url || !hasHostAccess(ctx.manifest, { url: String(url) }, { noActiveTab: true })) throw new Error(`No host permissions for cookies at url: "${String(url).slice(0, 200)}".`);
    };
    const cookieAllowed = (c) => {
      const dom = String(c.domain || '').replace(/^\./, '');
      const p = String(c.path || '/');
      return ['https', 'http'].some((sch) => hasHostAccess(ctx.manifest, { url: `${sch}://${dom}${p.startsWith('/') ? p : '/' + p}` }, { noActiveTab: true }));
    };
    if (op === 'get') {
      const d = args[0] || {};
      need(d.url);
      const list = await jar.cookies.get({ url: d.url, name: d.name, domain: d.domain, path: d.path, secure: d.secure, session: d.session });
      return list[0] || null;
    }
    if (op === 'getAll') {
      const d = args[0] || {};
      if (d.url) need(d.url);
      const all = await jar.cookies.get({ url: d.url, name: d.name, domain: d.domain, path: d.path, secure: d.secure, session: d.session });
      return (Array.isArray(all) ? all : []).filter(cookieAllowed);
    }
    if (op === 'set') {
      const d = args[0] || {};
      if (!d.url || !d.name) throw new Error('cookies.set requires url and name');
      need(d.url);
      await jar.cookies.set({ url: d.url, name: d.name, value: String(d.value == null ? '' : d.value), domain: d.domain, path: d.path, secure: !!d.secure, httpOnly: !!d.httpOnly, expirationDate: d.expirationDate, sameSite: d.sameSite });
      return null;
    }
    if (op === 'remove') {
      const d = args[0] || {};
      if (!d.url || !d.name) throw new Error('cookies.remove requires url and name');
      need(d.url);
      await jar.cookies.remove(d.url, d.name);
      return null;
    }
    if (op === 'getAllCookieStores') return [{ id: '0', tabIds: browserTabs().map((t) => t.id), incognito: false }];
    throw new Error(`cookies.${op} is not supported`);
  },

  async notifications(path, args, ctx) {
    const e = electronApi();
    const op = path[0];
    if (op === 'getPermissionLevel') return 'granted';
    if (op === 'create') {
      const id = `n${++ctx.host.seq}`;
      const spec = args[1] || args[0] || {};
      try {
        const n = new e.Notification({ title: String(spec.title || 'Akron Code'), body: String(spec.message || '') });
        n.show();
      } catch (_) { /* headless: record only */ }
      ctx.host.state.notifications = ctx.host.state.notifications || {};
      ctx.host.state.notifications[id] = { id, title: spec.title || '', message: spec.message || '', createdAt: Date.now() };
      ctx.host.saveState();
      return id;
    }
    if (op === 'getAll') return Object.values(ctx.host.state.notifications || {});
    if (op === 'clear') { const id = args[0]; if (id) delete (ctx.host.state.notifications || {})[id]; else ctx.host.state.notifications = {}; ctx.host.saveState(); return true; }
    if (op === 'update') return true;
    throw new Error(`notifications.${op} is not supported`);
  },

  async action(path, args, ctx) {
    const op = path[0];
    const st = ctx.host.state.action = ctx.host.state.action || {};
    if (op === 'setBadgeText') { st.badgeText = String(args[0] && args[0].text != null ? args[0].text : ''); ctx.host.saveState(); return undefined; }
    if (op === 'getBadgeText') return st.badgeText || '';
    if (op === 'setBadgeBackgroundColor') { st.badgeColor = args[0] && args[0].color; ctx.host.saveState(); return undefined; }
    if (op === 'getBadgeBackgroundColor') return st.badgeColor || [0, 0, 0, 255];
    if (op === 'setBadgeTextColor') { st.badgeTextColor = args[0] && args[0].color; ctx.host.saveState(); return undefined; }
    if (op === 'getBadgeTextColor') return st.badgeTextColor || [255, 255, 255, 255];
    if (op === 'setTitle') { st.title = String(args[0] && args[0].title != null ? args[0].title : ''); ctx.host.saveState(); return undefined; }
    if (op === 'getTitle') return st.title || '';
    if (op === 'setIcon') { st.icon = args[0] && args[0].path; ctx.host.saveState(); return undefined; }
    if (op === 'setPopup') { st.popup = String(args[0] && args[0].popup != null ? args[0].popup : ''); ctx.host.saveState(); return undefined; }
    if (op === 'getPopup') return st.popup || '';
    if (op === 'enable' || op === 'disable') { st.enabled = op === 'enable'; ctx.host.saveState(); return undefined; }
    if (op === 'isEnabled') return st.enabled !== false;
    if (op === 'getUserSettings') return { isOnToolbar: true };
    if (op === 'openPopup') return undefined;
    throw new Error(`action.${op} is not supported`);
  },

  async alarms(path, args, ctx) {
    const op = path[0];
    const eid = ctx.extensionId;
    const key = (n) => `${eid}:${n}`;
    const view = (a) => ({ name: a.name, scheduledTime: a.scheduledTime, periodInMinutes: a.periodInMinutes });
    const mine = () => [...ctx.host.alarms.entries()].filter(([, a]) => a.extensionId === eid);
    if (op === 'create') {
      const name = typeof args[0] === 'string' ? args[0] : 'default';
      const info = (typeof args[0] === 'object' ? args[0] : args[1]) || {};
      ctx.host.armAlarm(eid, name, info);
      return undefined;
    }
    if (op === 'get') { const a = ctx.host.alarms.get(key(String(args[0]))); return a ? view(a) : undefined; }
    if (op === 'getAll') return mine().map(([, a]) => view(a));
    if (op === 'clear') { const k = key(String(args[0])); const a = ctx.host.alarms.get(k); if (a && a.timer) clearTimeout(a.timer); ctx.host.alarms.delete(k); return true; }
    if (op === 'clearAll') { for (const [k, a] of mine()) { if (a.timer) clearTimeout(a.timer); ctx.host.alarms.delete(k); } return true; }
    throw new Error(`alarms.${op} is not supported`);
  },

  async i18n(apiPath, args, ctx) { // not `path`: the module is used below
    const op = apiPath[0];
    if (op === 'getUILanguage') return 'en-US';
    if (op === 'getAcceptLanguages') return ['en-US', 'en'];
    if (op === 'getMessage') {
      const key = String(args[0] || '');
      const msgs = ctx.host.messagesOf(ctx.extensionId, ctx.manifest);
      const entry = msgs[key];
      if (!entry) return '';
      let text = String(entry.message || '');
      const subs = Array.isArray(args[1]) ? args[1] : args[1] != null ? [args[1]] : [];
      // $NAME$ stands for the message's own placeholder of that name, whose content may hold $1, $2…
      const named = new Map(Object.entries(entry.placeholders || {}).map(([k, v]) => [k.toLowerCase(), String((v && v.content) || '')]));
      text = text.replace(/\$([A-Za-z0-9_@]+)\$/g, (m, n) => (named.has(n.toLowerCase()) ? named.get(n.toLowerCase()) : m));
      text = text.replace(/\$(\d+)/g, (m, n) => (subs[Number(n) - 1] != null ? String(subs[Number(n) - 1]) : m));
      return text;
    }
    throw new Error(`i18n.${op} is not supported`);
  },

  async permissions(path, args, ctx) {
    const op = path[0];
    const granted = declaredPermissions(ctx.manifest);
    if (op === 'getAll') return { permissions: [...granted].filter((p) => !p.includes('://') && !p.startsWith('*')), origins: [...granted].filter((p) => p.includes('://') || p.startsWith('*')) };
    if (op === 'contains') {
      const ask = args[0] || {};
      const want = [...(ask.permissions || []), ...(ask.origins || [])];
      return want.every((p) => granted.has(p));
    }
    if (op === 'request') return op === 'request' ? true : undefined;
    if (op === 'remove') return false;
    throw new Error(`permissions.${op} is not supported`);
  },

  async management(path, args, ctx) {
    const op = path[0];
    const rows = [...ctx.host.extensions.values()].map((x) => ctx.host.extensionInfo(x.id));
    if (op === 'getAll') return rows;
    if (op === 'get') return rows.find((r) => r.id === String(args[0])) || null;
    if (op === 'getSelf') return ctx.host.extensionInfo(ctx.extensionId);
    if (op === 'setEnabled') return undefined;
    if (op === 'uninstall') return undefined;
    throw new Error(`management.${op} is not supported`);
  },

  async commands(path, args, ctx) {
    if (path[0] !== 'getAll') throw new Error(`commands.${path[0]} is not supported`);
    const cmds = (ctx.manifest && ctx.manifest.commands) || {};
    return Object.entries(cmds).map(([name, spec]) => ({ name, description: (spec && spec.description) || '', shortcut: (spec && spec.suggested_key && (spec.suggested_key.default || spec.suggested_key.mac)) || '' }));
  },

  async contextMenus(path, args, ctx) {
    const op = path[0];
    const list = ctx.host.state.contextMenus = ctx.host.state.contextMenus || [];
    if (op === 'create') {
      const spec = args[0] || {};
      const id = String(spec.id != null ? spec.id : `menu${list.length + 1}`);
      const row = { id, title: spec.title || '', contexts: spec.contexts || ['page'], parentId: spec.parentId, enabled: spec.enabled !== false };
      const at = list.findIndex((m) => m.id === id);
      if (at >= 0) list[at] = row; else list.push(row);
      ctx.host.saveState();
      return id;
    }
    if (op === 'update') {
      const at = list.findIndex((m) => m.id === String(args[0]));
      if (at >= 0) list[at] = { ...list[at], ...(args[1] || {}) };
      ctx.host.saveState();
      return undefined;
    }
    if (op === 'remove') { ctx.host.state.contextMenus = list.filter((m) => m.id !== String(args[0])); ctx.host.saveState(); return undefined; }
    if (op === 'removeAll') { ctx.host.state.contextMenus = []; ctx.host.saveState(); return undefined; }
    throw new Error(`contextMenus.${op} is not supported`);
  },

  async extension(path, args, ctx) {
    const op = path[0];
    if (op === 'isAllowedIncognitoAccess' || op === 'isAllowedFileSchemeAccess') return false;
    if (op === 'getViews') return [];
    throw new Error(`extension.${op} is not supported`);
  },

  async tabGroups(path, args, ctx) {
    const op = path[0];
    if (op === 'query') return [];
    if (op === 'get') return null;
    if (op === 'update') return null;
    throw new Error(`tabGroups.${op} is not supported`);
  },

  async scripting(path, args, ctx) {
    const op = path[0];
    if (op === 'executeScript') {
      const spec = (args[0] && typeof args[0] === 'object') ? args[0] : {};
      const target = spec.target && typeof spec.target === 'object' ? spec.target : {};
      if (target.tabId == null) throw new Error('scripting.executeScript: target.tabId is required.');
      return runScriptInTab(spec, target.tabId, ctx);
    }
    if (op === 'insertCSS' || op === 'removeCSS') return undefined;
    if (op === 'getRegisteredContentScripts') return [];
    if (op === 'registerContentScripts' || op === 'unregisterContentScripts') return undefined;
    throw new Error(`scripting.${op} is not supported`);
  },

  async sidePanel(path, args, ctx) {
    const st = ctx.host.state.sidePanel = ctx.host.state.sidePanel || {};
    const op = path[0];
    if (op === 'setOptions') { Object.assign(st, args[0] || {}); ctx.host.saveState(); return undefined; }
    if (op === 'getOptions') return { ...st };
    if (op === 'setPanelBehavior') return undefined;
    if (op === 'open') { ctx.host.emitToSinks(CHANNELS.news, { eventName: 'sidePanel.open', listenerId: '*', args: [args[0] || {}] }); return undefined; }
    throw new Error(`sidePanel.${op} is not supported`);
  },

  async debugger(path, args, ctx) {
    const chromeCtl = require('./chrome');
    const op = path[0];
    if (op === 'getTargets') {
      try { return await chromeCtl.getTargets(); } catch (e) { return []; }
    }
    if (op === 'attach') { ctx.host.debugTargets = ctx.host.debugTargets || new Map(); ctx.host.debugTargets.set(String(args[0] && args[0].tabId), true); return undefined; }
    if (op === 'detach') { if (ctx.host.debugTargets) ctx.host.debugTargets.delete(String(args[0] && args[0].tabId)); return undefined; }
    if (op === 'sendCommand') {
      const target = args[0] && args[0].tabId;
      try {
        const r = await chromeCtl.evaluate('1');
        return r;
      } catch (e) { throw new Error(sanitizeError(e)); }
    }
    throw new Error(`debugger.${op} is not supported`);
  },
});

// ---------------------------------------------------------------------------
// 9. MIME table for served extension pages
// ---------------------------------------------------------------------------
const MIME = Object.freeze({
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  pdf: 'application/pdf',
  xml: 'application/xml',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  wav: 'audio/wav',
});

function mimeFor(rel) {
  const ext = String(rel || '').split('.').pop().toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

const TEXTUAL = new Set(['html', 'htm', 'js', 'mjs', 'css', 'json', 'map', 'txt', 'md', 'svg', 'xml']);

function readPageBody(file, rel) {
  const ext = String(rel || '').split('.').pop().toLowerCase();
  const buf = fs.readFileSync(file);
  return TEXTUAL.has(ext) ? buf.toString('utf8') : buf;
}

// The page Chromium makes for `background.scripts`, under Chromium's own name for it. Where the web view loads no
// extensions itself (the Rust version), a `background.service_worker` runs in it too: extension-preload.js gives that
// page what a worker has (importScripts, clients, the install and activate events).
const BACKGROUND_PAGE = '_generated_background_page.html';
const MESSAGE_MS = 5 * 60 * 1000; // a listener that promised an answer and never gave one
function backgroundPage(manifest) {
  const b = (manifest && manifest.background) || {};
  const files = (b.service_worker ? [b.service_worker] : Array.isArray(b.scripts) ? b.scripts : []).map(safeExtensionPath).filter(Boolean);
  if (!files.length) return null;
  const tags = files.map((f) => `<script src="/${f.split('/').map(encodeURIComponent).join('/')}"${b.type === 'module' ? ' type="module"' : ''}></script>`);
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>${tags.join('')}</body></html>`;
}
/** Where an extension's background runs: its own page, or the one made for its scripts; '' when it has none. */
function backgroundPath(manifest) {
  const b = (manifest && manifest.background) || {};
  if (b.page) return safeExtensionPath(b.page) || '';
  return backgroundPage(manifest) ? BACKGROUND_PAGE : '';
}

// ---------------------------------------------------------------------------
// 10. ExtensionHost — the main-process side of the 11 channels
// ---------------------------------------------------------------------------
class ExtensionHost {
  constructor(opts = {}) {
    this.dataDir = opts.dataDir || DATA_DIR;
    this.extDir = path.join(this.dataDir, 'extensions');
    this.storageFile = path.join(this.dataDir, 'extension-storage.json');
    this.stateFile = path.join(this.dataDir, 'extension-state.json');

    this.storage = readJSON(this.storageFile, {});
    this.state = readJSON(this.stateFile, {});
    if (!this.storage || typeof this.storage !== 'object') this.storage = {};
    for (const k of Object.keys(this.storage)) { const b = this.storage[k]; if (b && typeof b === 'object' && !Array.isArray(b) && !STORAGE_AREAS.includes(k)) delete b.session; }
    delete this.storage.session;
    if (!this.state || typeof this.state !== 'object') this.state = {};

    this.sinks = new Set();            // webContents-like { send(channel, payload), id }
    this.listeners = new Map();        // listenerId -> { extensionId, eventName, ns }
    this.pendingAcks = new Map();      // ackId -> { resolve, timer }
    this.ports = new Map();            // portId -> { portId, extensionId, portName, contextId }
    this.alarms = new Map();           // name -> { name, scheduledTime, timer, periodInMinutes }
    this.extensions = new Map();       // extensionId -> { id, dir, manifest }
    this.debugTargets = new Map();
    this.seq = 0;
    this.asked = new Map();            // messageId -> { waiting: Set of webContents ids, done } (askPages)
    this.bridge = null;                // real-Chrome bridge (see startBridge)
    this.bridgePending = new Map();    // reqId -> { resolve, reject, timer }
    this.bridgeSockets = new Set();
    this.scan();
  }

  // -- persistence -------------------------------------------------------
  saveState() { try { writeJSON(this.stateFile, this.state); } catch (_) {} }
  saveStorage() {
    try {
      // storage.session is memory-only: never persisted.
      const out = {};
      for (const [k, v] of Object.entries(this.storage)) {
        if (k === 'session') continue;
        if (v && typeof v === 'object' && !STORAGE_AREAS.includes(k)) { const { session, ...rest } = v; out[k] = rest; } else out[k] = v;
      }
      writeJSON(this.storageFile, out);
    } catch (_) {}
  }

  nextId(prefix) { return `${prefix}${++this.seq}`; }

  // Per-extension alarm: keyed `${extensionId}:${name}`; onAlarm goes only to the owner; periodic alarms re-arm for the same owner.
  armAlarm(extensionId, name, info, _state) {
    info = info || {};
    const k = `${extensionId}:${name}`;
    const existing = this.alarms.get(k);
    if (existing && existing.timer) clearTimeout(existing.timer);
    const MIN = 0.5, MAX_T = 2147483647;
    const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
    const periodRaw = Number(info.periodInMinutes);
    const period = Number.isFinite(periodRaw) && periodRaw > 0 ? Math.max(MIN, periodRaw) : 0;
    let delay;
    if (_state) delay = _state.delay;
    else if (Number.isFinite(info.when)) delay = Math.max(0, info.when - Date.now());
    else {
      const d = num(info.delayInMinutes);
      delay = d ? Math.max(MIN, d) * 60000 : (period ? period * 60000 : 60000);
    }
    const scheduledTime = Date.now() + delay;
    const alarm = { name, scheduledTime, periodInMinutes: period || undefined };
    const fire = () => {
      const cur = this.alarms.get(k);
      if (!cur || cur.timer !== timer) return;
      const remain = scheduledTime - Date.now();
      if (remain > 0) { timer = setTimeout(fire, Math.min(remain, MAX_T)); if (timer.unref) timer.unref(); cur.timer = timer; return; }
      this.deliverEvent('alarms.onAlarm', { alarm }, { extensionId });
      if (period > 0) this.armAlarm(extensionId, name, { periodInMinutes: period });
      else this.alarms.delete(k);
    };
    let timer = setTimeout(fire, Math.min(delay, MAX_T));
    if (timer.unref) timer.unref();
    this.alarms.set(k, { ...alarm, extensionId, timer });
  }

  clearAlarmsFor(extensionId) {
    for (const [k, a] of [...this.alarms.entries()]) {
      if (a.extensionId === extensionId) { if (a.timer) clearTimeout(a.timer); this.alarms.delete(k); }
    }
  }

  // -- installed extension discovery -------------------------------------
  scan() {
    this.extensions.clear();
    try {
      if (!fs.existsSync(this.extDir)) return this;
      for (const dirent of fs.readdirSync(this.extDir, { withFileTypes: true })) {
        if (!dirent.isDirectory()) continue;
        const id = normalizeExtensionId(dirent.name);
        if (!id) continue;
        const dir = path.join(this.extDir, dirent.name);
        const manifest = readManifest(dir);
        if (!manifest) continue;
        this.extensions.set(id, { id, dir, manifest });
      }
    } catch (_) {}
    for (const a of [...this.alarms.values()]) if (!this.extensions.has(a.extensionId)) this.clearAlarmsFor(a.extensionId);
    return this;
  }

  /** The words of an extension in its own language (_locales/<default_locale>/messages.json). */
  messagesOf(extensionId, manifest) {
    const locale = String((manifest && manifest.default_locale) || 'en').replace(/[^\w-]/g, '');
    return readJSON(path.join(this.extensionDir(extensionId) || '', '_locales', locale, 'messages.json'), {}) || {};
  }

  extensionDir(extensionId) {
    const id = normalizeExtensionId(extensionId);
    if (!id) return null;
    return path.join(this.extDir, id);
  }

  extensionInfo(extensionId) {
    const id = normalizeExtensionId(extensionId);
    const entry = this.extensions.get(id);
    if (!entry) return null;
    const m = entry.manifest || {};
    return {
      id,
      name: String(m.name || id),
      shortName: String(m.short_name || m.name || id),
      version: String(m.version || '0.0.0'),
      description: String(m.description || ''),
      enabled: true,
      type: 'extension',
      installType: 'development',
      mayDisable: true,
      icons: m.icons || {},
    };
  }

  // -- channel: about ------------------------------------------------
  installed(extensionId) {
    this.scan();
    const id = normalizeExtensionId(extensionId);
    if (!id) return { ok: false, error: 'Invalid extension id' };
    const entry = this.extensions.get(id);
    if (!entry) return { ok: false, error: 'Extension is not installed', id };
    const m = entry.manifest || {};
    const granted = declaredPermissions(m);

    const warnings = [];
    for (const p of granted) {
      const copy = PERMISSIONS.get(p);
      if (!copy) continue;
      if (copy.warning) warnings.push({ permission: p, text: copy.warning, level: 'warning' });
      else if (copy.plain) warnings.push({ permission: p, text: copy.plain, level: 'plain' });
    }

    return {
      ok: true,
      id,
      name: String(m.name || id),
      version: String(m.version || '0.0.0'),
      manifestVersion: Number(m.manifest_version || 3),
      manifest: m,
      permissions: warnings,
      namespaces: this.namespacesFor(m),
      hostPermissions: ((m.host_permissions) || []).slice(0, MAX_RESOURCE_RULES),
      hasBackground: !!(m.background && (m.background.service_worker || m.background.scripts)),
      contentScripts: Array.isArray(m.content_scripts) ? m.content_scripts.length : 0,
    };
  }

  // -- channel: greet ---------------------------------------------
  // Re-delivers chrome.runtime.onInstalled to the extension's pages: for a page
  // that attached after the event had gone out.
  reportAgain(extensionId, reason = 'install') {
    const id = normalizeExtensionId(extensionId);
    if (!id) return { ok: false, error: 'Invalid extension id' };
    const info = this.extensionInfo(id);
    if (!info) return { ok: false, error: 'Extension is not installed', id };
    const ackId = this.deliverEvent('runtime.onInstalled', { reason, previousVersion: undefined }, { extensionId: id });
    return { ok: true, id, ackId };
  }

  // -- namespace surface -------------------------------------------------
  namespacesFor(manifest) {
    const granted = declaredPermissions(manifest || {});
    const out = [];
    for (const n of NAMESPACES) {
      if (n.permission && !granted.has(n.permission)) continue;
      if (n.manifestKey && !(manifest && manifest[n.manifestKey])) continue;
      out.push({
        namespace: n.namespace,
        methods: n.methods.slice(),
        events: n.events.slice(),
        constants: n.constants || null,
        native: n.native,
      });
    }
    return out;
  }

  // -- channel: page -----------------------------------------------
  servePage(input) {
    const req = (typeof input === 'string' ? { url: input } : input) || {};
    let extensionId = normalizeExtensionId(req.extensionId);
    let rel = req.path;
    if (req.url) {
      const parsed = parseExtensionUrl(req.url);
      if (!parsed) return { ok: false, error: 'Not an extension page URL' };
      extensionId = extensionId || parsed.extensionId;
      rel = rel || parsed.path;
    }
    if (!extensionId) return { ok: false, error: 'Invalid extension id' };

    this.scan();
    const entry = this.extensions.get(extensionId);
    if (!entry) return { ok: false, error: 'Extension is not installed' };

    const safe = safeExtensionPath(rel);
    if (!safe) return { ok: false, error: 'Invalid resource path' };

    // A page inside the extension itself may load anything it ships. Anything
    // else has to be declared in web_accessible_resources.
    const initiator = String(req.initiatorUrl || '');
    const ownPage = !initiator || initiator.startsWith(`chrome-extension://${extensionId}/`) || initiator.startsWith('autobot-extension://') || initiator.startsWith(`helio-extension://${extensionId}/`);
    if (!ownPage && !isWebAccessible(entry.manifest, safe, initiator)) {
      return { ok: false, error: 'Resource is not web accessible', status: 403 };
    }

    if (safe === BACKGROUND_PAGE) {
      const body = backgroundPage(entry.manifest); if (!body) return { ok: false, error: 'Not found', status: 404 };
      return { ok: true, extensionId, path: safe, mime: mimeFor(safe), size: Buffer.byteLength(body), body };
    }

    const root = path.resolve(entry.dir);
    const file = path.resolve(root, safe);
    if (!file.startsWith(root + path.sep) && file !== root) return { ok: false, error: 'Invalid resource path' };

    let stat = null;
    try { stat = fs.statSync(file); } catch (_) { return { ok: false, error: 'Not found', status: 404 }; }
    if (!stat.isFile()) return { ok: false, error: 'Not found', status: 404 };
    if (stat.size > 64 * 1024 * 1024) return { ok: false, error: 'Resource is too large', status: 413 };

    try {
      return { ok: true, extensionId, path: safe, mime: mimeFor(safe), size: stat.size, body: readPageBody(file, safe) };
    } catch (e) {
      return { ok: false, error: sanitizeError(e) };
    }
  }

  // -- channel: call ---------------------------------------------------
  async invoke(api, args, opts = {}) {
    const started = Date.now();
    try {
      assertArgs(args);
      const parsed = parseApi(api);
      if (!parsed) return { ok: false, message: `Unknown API "${String(api).slice(0, 80)}"` };

      const spec = NS_BY_NAME.get(parsed.namespace);
      const extensionId = normalizeExtensionId(opts.extensionId) || (this.extensions.size === 1 ? [...this.extensions.keys()][0] : null);
      const entry = extensionId ? this.extensions.get(extensionId) : null;
      const manifest = (entry && entry.manifest) || null;
      const granted = declaredPermissions(manifest || {});

      if (spec.permission && !granted.has(spec.permission)) {
        return { ok: false, message: `chrome.${parsed.namespace} requires the "${spec.permission}" permission` };
      }

      const ctx = { host: this, extensionId, manifest: manifest || {}, started, senderId: opts.senderId == null ? null : opts.senderId };
      const handler = BUILTINS[parsed.namespace];
      if (handler) {
        const value = await handler(parsed.path, Array.isArray(args) ? args : [args], ctx);
        return { ok: true, value: value === undefined ? null : value };
      }

      // No native implementation: this namespace only exists if a real Chrome
      // extension is bridged in.
      if (!this.bridge || !this.bridge.ready) {
        return { ok: false, message: `chrome.${parsed.namespace} is not available: connect a Chrome extension to use it` };
      }
      const value = await this.bridgeInvoke(api, args);
      return { ok: true, value: value === undefined ? null : value };
    } catch (e) {
      return { ok: false, message: sanitizeError(e) };
    }
  }

  // -- channel: hear ---------------------------------------------------
  listen(extensionId, eventName) {
    const id = normalizeExtensionId(extensionId);
    const name = String(eventName || '');
    const [nsName, eventKey] = name.split('.');
    const spec = NS_BY_NAME.get(nsName);
    if (!spec) return { ok: false, error: `Unknown namespace "${nsName}"` };
    if (!spec.events.includes(eventKey)) return { ok: false, error: `Unknown event "${name}"` };
    const listenerId = this.nextId('l');
    this.listeners.set(listenerId, { listenerId, extensionId: id, eventName: name, ns: nsName });
    return { ok: true, listenerId, eventName: name };
  }

  unlisten(listenerId) {
    const had = this.listeners.delete(String(listenerId));
    return { ok: had };
  }

  // -- channel: news / heard ---------------------------------------
  // Hunt 57: a sink leaves the set when its webContents is destroyed (the Set used to keep every closed
  // window's webContents for the life of the app), and emits are routed per extension (below).
  attachSink(sink) {
    if (!sink || typeof sink.send !== 'function') return false;
    if (typeof sink.isDestroyed === 'function') { try { if (sink.isDestroyed()) return false; } catch (_) { return false; } }
    if (!this.sinks.has(sink)) {
      this.sinks.add(sink);
      if (typeof sink.once === 'function') {
        try { sink.once('destroyed', () => { try { this.pageGone(sink); } catch (_) {} }); } catch (_) {}
      }
    }
    return true;
  }

  // The extension a sink belongs to (null for the app's own windows and plain test sinks).
  sinkExtensionId(sink) {
    try { return this.senderExtensionId(sink) || null; } catch (_) { return null; }
  }

  detachSink(sink) {
    this.sinks.delete(sink);
    return true;
  }

  // A page went away: nobody waits for its answers any more, and its ports end at the other side too.
  pageGone(sink) {
    this.sinks.delete(sink);
    if (sink.id == null) return;
    for (const id of [...this.asked.keys()]) this.pageAnswered(id, sink.id, false);
    for (const [portId, port] of [...this.ports]) if (port.ownerId === sink.id || port.guestId === sink.id) this.closePort(portId, { senderId: sink.id });
  }

  // chrome.runtime.sendMessage between the pages of one extension (its window and its background page): every other page
  // of it hears the message, the first answer counts, and without one the promise ends with nothing, as in Chrome.
  askPages(extensionId, message, sender, senderId) {
    const id = this.nextId('m');
    const frame = { ackId: this.nextId('a'), eventName: 'runtime.onMessage', extensionId, listenerId: null, args: [message, sender], messageId: id, at: Date.now() };
    const waiting = new Set();
    for (const sink of this.sinks) if (sink.id != null && sink.id !== senderId && this.sinkExtensionId(sink) === extensionId) waiting.add(sink.id);
    const answer = waiting.size ? new Promise((resolve) => {
      const timer = setTimeout(() => { this.asked.delete(id); resolve(undefined); }, MESSAGE_MS); if (timer.unref) timer.unref();
      this.asked.set(id, { waiting, done: (v) => { clearTimeout(timer); this.asked.delete(id); resolve(v); } });
    }) : null;
    this.emitToSinks(CHANNELS.news, frame, { except: senderId });
    if (!answer) throw new Error('Could not establish connection. Receiving end does not exist.');
    return answer;
  }

  pageAnswered(messageId, senderId, answered, value) {
    const asked = this.asked.get(String(messageId)); if (!asked || !asked.waiting.delete(senderId)) return;
    if (answered) asked.done(value); else if (!asked.waiting.size) asked.done(undefined);
  }

  // -- which extension a webContents is ---------------------------------
  // Main's own record of an extension window (bindSender), or the extension page the window shows.
  // Never the id a renderer passes as an argument: any page could claim the agent extension's id.
  bindSender(webContents, extensionId) {
    const id = normalizeExtensionId(extensionId);
    if (!webContents || !id) return false;
    if (!this.boundSenders) this.boundSenders = new WeakMap();
    this.boundSenders.set(webContents, id);
    try { if (typeof webContents.once === 'function') webContents.once('destroyed', () => { try { this.boundSenders.delete(webContents); } catch (_) {} }); } catch (_) {}
    return true;
  }

  setSenderResolver(fn) {
    this.senderResolver = typeof fn === 'function' ? fn : null;
  }

  senderExtensionId(webContents) {
    if (!webContents) return null;
    if (this.senderResolver) {
      try {
        const r = this.senderResolver(webContents);
        if (r !== undefined) return normalizeExtensionId(r);
      } catch (_) { return null; }
    }
    if (this.boundSenders && this.boundSenders.has(webContents)) return this.boundSenders.get(webContents);
    let url = '';
    try { url = typeof webContents.getURL === 'function' ? String(webContents.getURL() || '') : ''; } catch (_) { url = ''; }
    const parsed = parseExtensionUrl(url);
    if (!parsed) return null;
    if (!url.toLowerCase().startsWith('chrome-extension:')) return parsed.extensionId;
    // A natively loaded extension runs under Chromium's own id: map it back through the folder
    // Akron installed it in (<extDir>/<extension id>).
    try {
      const ses = webContents.session;
      const api = ses && ses.extensions && typeof ses.extensions.getExtension === 'function' ? ses.extensions : ses;
      const ext = api && typeof api.getExtension === 'function' ? api.getExtension(parsed.extensionId) : null;
      if (ext && ext.path && path.resolve(path.dirname(ext.path)) === path.resolve(this.extDir)) {
        return normalizeExtensionId(path.basename(ext.path));
      }
    } catch (_) {}
    return null;
  }

  // Diagnostics: how many extension pages are currently listening for events.
  sinkCount() {
    return this.sinks.size;
  }

  // Push an event into every attached page. The frame carries an ackId; the
  // page answers it on CHANNELS.heard with null or an error-class string.
  deliverEvent(eventName, args, opts = {}) {
    const ackId = this.nextId('a');
    const frame = {
      ackId,
      eventName: String(eventName),
      extensionId: opts.extensionId ? normalizeExtensionId(opts.extensionId) : null,
      listenerId: opts.listenerId || null,
      args: Array.isArray(args) ? args : [args],
      at: Date.now(),
    };
    const receivers = this.emitToSinks(CHANNELS.news, frame, { receivers: true });
    // Hunt 57: remember which webContents got the frame, so only one of them can ack it (bounded).
    this.ackOwners = this.ackOwners || new Map();
    this.ackOwners.set(ackId, receivers);
    while (this.ackOwners.size > ACK_MEMORY) this.ackOwners.delete(this.ackOwners.keys().next().value);
    return ackId;
  }

  ack(ackId, errorClass = null, { senderId = null } = {}) {
    const id = String(ackId == null ? '' : ackId);
    if (!id) return { ok: false, error: 'ackId required' };
    if (senderId != null) {
      // Hunt 57: an ack over IPC counts only from a webContents the frame went to. Ack ids are sequential, so
      // any page could otherwise answer (or flood) another extension's events.
      const owners = this.ackOwners && this.ackOwners.get(id);
      if (!owners || !owners.has(senderId)) return { ok: false, error: 'Not your event' };
    }
    const pending = this.pendingAcks.get(id);
    if (pending) {
      if (pending.timer) clearTimeout(pending.timer);
      this.pendingAcks.delete(id);
      pending.resolve({ ackId: id, errorClass: errorClass || null });
      return { ok: true };
    }
    this.lastAcks = this.lastAcks || new Map();
    this.lastAcks.set(id, errorClass || null);
    while (this.lastAcks.size > ACK_MEMORY) this.lastAcks.delete(this.lastAcks.keys().next().value);
    return { ok: true, late: true };
  }

  // Hunt 57: a frame that names an extension goes to that extension's pages and to the app's own windows,
  // never to another extension's page (every attached page used to get every extension's events, ports and
  // messages). Destroyed webContents are dropped on the way. With { receivers: true } the Set of receiving
  // webContents ids comes back instead of the count.
  emitToSinks(channel, payload, { receivers = false, except = null } = {}) {
    let sent = 0;
    const got = receivers ? new Set() : null;
    const target = payload && typeof payload === 'object' && payload.extensionId ? normalizeExtensionId(payload.extensionId) : '';
    for (const sink of [...this.sinks]) {
      try {
        if (typeof sink.isDestroyed === 'function' && sink.isDestroyed()) { this.sinks.delete(sink); continue; }
        if (except != null && sink.id === except) continue;
        if (target) { const own = this.sinkExtensionId(sink); if (own && own !== target) continue; }
        sink.send(channel, payload); sent++;
        if (got && sink.id != null) got.add(sink.id);
      } catch (_) {}
    }
    return receivers ? got : sent;
  }

  // -- channel: port-open / port-say ---------------------------
  // Hunt 57: a port remembers the webContents that opened it (ownerId); messages over IPC from any other
  // webContents are refused (port ids are sequential, so a page could otherwise post into another's port).
  portToHost(extensionId, portName, contextId, { ownerId = null } = {}) {
    const id = normalizeExtensionId(extensionId);
    const portId = this.nextId('p');
    const port = { portId, extensionId: id, portName: String(portName || 'port'), contextId: contextId || null, at: Date.now() };
    this.ports.set(portId, { ...port, ownerId });
    this.emitToSinks(CHANNELS.portOpen, port);
    return { ok: true, portId, portName: port.portName, extensionId: id };
  }

  portToContext(portId, message, { senderId = null } = {}) {
    const id = String(portId == null ? '' : portId);
    const port = this.ports.get(id);
    if (!port) return { ok: false, error: 'Unknown port' };
    // The other end is the first page of the same extension that writes into the port; after that nobody else may.
    if (senderId != null && port.ownerId != null && port.ownerId !== senderId && port.guestId !== senderId) {
      const page = [...this.sinks].find((s) => s.id === senderId);
      if (port.guestId != null || !page || !port.extensionId || this.sinkExtensionId(page) !== port.extensionId) return { ok: false, error: 'Port belongs to another window' };
      port.guestId = senderId;
    }
    const encoded = JSON.stringify(message == null ? null : message);
    if (Buffer.byteLength(encoded, 'utf8') > MAX_PORT_MESSAGE) return { ok: false, error: 'Port message is too large' };
    this.emitToSinks(CHANNELS.portSay, { portId: id, extensionId: port.extensionId || null, message: message == null ? null : message, by: senderId == null ? null : senderId === port.guestId ? 'guest' : 'owner' }); // each end leaves out what it wrote itself
    return { ok: true };
  }

  closePort(portId, { senderId = null } = {}) {
    const id = String(portId == null ? '' : portId); const port = this.ports.get(id);
    if (senderId != null && port && senderId !== port.ownerId && senderId !== port.guestId) return { ok: false };
    if (port) this.emitToSinks(CHANNELS.portSay, { portId: id, extensionId: port.extensionId || null, closed: true }, { except: senderId });
    return { ok: this.ports.delete(id) };
  }

  // -- channel: agent-ask / agent-answer ----------------------------
  async agenticCall(op, payload, opts = {}) {
    if (!isAgenticOp(op)) return { ok: false, reason: 'op', message: `Unknown agentic operation "${String(op).slice(0, 60)}"` };
    const extensionId = normalizeExtensionId(opts.extensionId);
    // A caller that names an extension (every IPC caller does, bound to its webContents) must name an
    // allowed one: an empty or malformed id is a rejection, never a way around the allowlist.
    const named = Object.prototype.hasOwnProperty.call(opts || {}, 'extensionId');
    if ((named && !extensionId) || (extensionId && !AGENT_EXTENSION_IDS.includes(extensionId))) {
      return { ok: false, reason: 'extension', message: 'This extension cannot drive agentic mode' };
    }
    if (!this.bridge || !this.bridge.ready) {
      return { ok: false, reason: 'unavailable', message: 'Connect a Chrome extension to use agentic mode' };
    }
    try {
      const callId = opts.callId || this.nextId('c');
      const value = await this.bridgeRequest({ type: 'agentic', callId, op, payload: payload == null ? null : payload }, AGENTIC_TIMEOUT_MS);
      return { ok: true, callId, value: value === undefined ? null : value };
    } catch (e) {
      return { ok: false, reason: 'error', message: sanitizeError(e) };
    }
  }

  agenticReply(callId, result) {
    const id = String(callId == null ? '' : callId);
    if (!id) return { ok: false, error: 'callId required' };
    const pending = this.bridgePending.get(id);
    if (!pending) return { ok: false, error: 'Unknown agentic call' };
    this.bridgePending.delete(id);
    if (pending.timer) clearTimeout(pending.timer);
    pending.resolve(result && result.error ? Promise.reject(new Error(result.error)) : result && result.value);
    return { ok: true };
  }

  // -- bridge (real Chrome extension over loopback WebSocket) -----------
  bridgeInvoke(api, args, timeoutMs = INVOKE_TIMEOUT_MS) {
    const reqId = this.nextId('r');
    return this.bridgeRequest({ type: 'invoke', reqId, api, args }, timeoutMs);
  }

  bridgeRequest(frame, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = frame.reqId || frame.callId;
      const timer = setTimeout(() => {
        this.bridgePending.delete(id);
        reject(new Error('The connected Chrome extension did not answer in time'));
      }, timeoutMs || INVOKE_TIMEOUT_MS);
      if (timer.unref) timer.unref();
      this.bridgePending.set(id, { resolve, reject, timer });
      let payload;
      try { payload = JSON.stringify(frame); } catch (e) { clearTimeout(timer); this.bridgePending.delete(id); reject(e); return; }
      let sent = 0;
      for (const sock of this.bridgeSockets) {
        try { if (sock.readyState === 1) { sock.send(payload); sent++; } } catch (_) {}
      }
      if (!sent) {
        clearTimeout(timer);
        this.bridgePending.delete(id);
        reject(new Error('No Chrome extension is connected'));
      }
    });
  }

  // Loopback listener: a packed MV3 extension connects to
  // ws://127.0.0.1:<port> and speaks {type:'hello'|'invoke-reply'|'agentic-reply'|'event'}.
  async startBridge(preferredPort = 0, bindHost = '127.0.0.1') {
    if (this.bridge && this.bridge.ready) return { ok: true, port: this.bridge.port };
    let WebSocketServer;
    try {
      ({ WebSocketServer } = require('ws'));
    } catch (_) {
      this.bridge = { ready: false, port: 0, reason: 'ws is not installed' };
      return { ok: false, error: this.bridge.reason };
    }
    return new Promise((resolve) => {
      const state = { ready: false, port: 0, reason: null, server: null };
      // Web pages may not connect (any page can open ws://127.0.0.1:<port>): only local programs (no Origin)
      // and extensions, on a local Host header (hunt, 12 Dec 2026).
      const server = new WebSocketServer({ host: bindHost, port: preferredPort, verifyClient: (info) => require('./extbridge').bridgeRequestAllowed(info && info.req) });
      state.server = server;
      this.bridge = state;

      server.on('listening', () => {
        state.ready = true;
        state.port = server.address().port;
        resolve({ ok: true, port: state.port });
      });

      server.on('error', (err) => {
        state.ready = false;
        state.reason = sanitizeError(err);
        resolve({ ok: false, error: state.reason });
      });

      server.on('connection', (sock) => {
        this.bridgeSockets.add(sock);
        sock.on('message', (raw) => this.onBridgeFrame(raw));
        sock.on('close', () => { this.bridgeSockets.delete(sock); });
        sock.on('error', () => { this.bridgeSockets.delete(sock); });
        try { sock.send(JSON.stringify({ type: 'hello', protocol: 1, app: 'helio-bot' })); } catch (_) {}
      });
    });
  }

  stopBridge() {
    for (const sock of this.bridgeSockets) { try { sock.close(); } catch (_) {} }
    this.bridgeSockets.clear();
    const server = this.bridge && this.bridge.server;
    if (server) { try { server.close(); } catch (_) {} }
    this.bridge = { ready: false, port: 0, reason: 'stopped' };
    return { ok: true };
  }

  onBridgeFrame(raw) {
    let frame = null;
    try { frame = JSON.parse(String(raw)); } catch (_) { return; }
    if (!frame || typeof frame !== 'object') return;
    const id = frame.reqId || frame.callId || frame.id;

    if (frame.type === 'invoke-reply' || frame.type === 'agentic-reply' || frame.type === 'reply') {
      const pending = this.bridgePending.get(String(id));
      if (!pending) return;
      this.bridgePending.delete(String(id));
      if (pending.timer) clearTimeout(pending.timer);
      if (frame.error) pending.reject(new Error(sanitizeError(frame.error)));
      else pending.resolve(frame.value);
      return;
    }

    if (frame.type === 'event') {
      const ackId = this.deliverEvent(String(frame.eventName || ''), frame.args || [], { extensionId: frame.extensionId });
      for (const sock of this.bridgeSockets) {
        try { if (sock.readyState === 1) sock.send(JSON.stringify({ type: 'event-ack', ackId, errorClass: null })); } catch (_) {}
      }
      return;
    }

    if (frame.type === 'hello') {
      this.emitToSinks(CHANNELS.about, { extensionId: frame.extensionId ? normalizeExtensionId(frame.extensionId) : null, bridge: true });
    }
  }

  // -- test / diagnostics helpers ---------------------------------------
  listenerCount() { return this.listeners.size; }
  sinkCount() { return this.sinks.size; }
  pendingAckCount() { return this.pendingAcks.size; }
}

// ---------------------------------------------------------------------------
// 11. IPC registration (main process)
// ---------------------------------------------------------------------------
// Wires all 11 channels to one ExtensionHost instance. `onEvent` is the
// renderer-side callback used when a page registers `listen`; we keep the
// listener registry in the host so multiple windows share it.
function registerIpc(ipcMain, host) {
  if (!ipcMain || !host) throw new Error('registerIpc requires ipcMain and a host');
  // The webContents id of an IPC event (null for calls made inside the main process).
  const senderIdOf = (event) => (event && event.sender && event.sender.id != null ? event.sender.id : null);

  ipcMain.handle(CHANNELS.call, async (event, api, args, opts) => {
    host.attachSink(event.sender);
    return host.invoke(api, args, { ...(opts || {}), senderId: senderIdOf(event) });
  });

  ipcMain.handle(CHANNELS.page, async (event, input) => {
    host.attachSink(event.sender);
    return host.servePage(input);
  });

  ipcMain.handle(CHANNELS.hear, async (event, extensionId, eventName) => {
    host.attachSink(event.sender);
    return host.listen(extensionId, eventName);
  });

  ipcMain.handle(CHANNELS.news, async (event, eventName, args, opts) => {
    host.attachSink(event.sender);
    return { ok: true, ackId: host.deliverEvent(eventName, args, opts || {}) };
  });

  ipcMain.on(CHANNELS.heard, (event, ackId, errorClass) => {
    host.ack(ackId, errorClass, { senderId: senderIdOf(event) });
  });

  ipcMain.handle(CHANNELS.about, async (event, extensionId) => {
    host.attachSink(event.sender);
    return host.installed(extensionId);
  });

  ipcMain.handle(CHANNELS.greet, async (event, extensionId, reason) => {
    host.attachSink(event.sender);
    return host.reportAgain(extensionId, reason);
  });

  ipcMain.handle(CHANNELS.portOpen, async (event, extensionId, portName, contextId) => {
    host.attachSink(event.sender);
    return host.portToHost(extensionId, portName, contextId, { ownerId: senderIdOf(event) });
  });

  ipcMain.on(CHANNELS.portSay, (event, portId, message) => {
    host.portToContext(portId, message, { senderId: senderIdOf(event) });
  });

  ipcMain.handle(CHANNELS.agentAsk, async (event, op, payload, opts) => {
    host.attachSink(event.sender);
    // The extension id comes from the calling webContents, not from the argument the page sent.
    // The call id is made here too: a page-chosen id could collide with another pending call.
    void opts;
    const extensionId = host.senderExtensionId(event && event.sender) || '';
    return host.agenticCall(op, payload, { extensionId });
  });

  ipcMain.on(CHANNELS.agentAnswer, (event, callId, result) => {
    // Hunt 57: agentic calls are answered by the agent extension (over the bridge, or its own page); a reply
    // from any other webContents is dropped, otherwise a page could resolve another call with its own value.
    const ext = host.senderExtensionId(event && event.sender);
    if (!ext || !AGENT_EXTENSION_IDS.includes(ext)) return;
    host.agenticReply(callId, result);
  });

  return host;
}

function createExtensionHost(opts) {
  return new ExtensionHost(opts || {});
}

module.exports = {
  CHANNELS,
  CHANNEL_ALIASES,
  canonicalChannel,
  PERMISSIONS,
  NAMESPACES,
  NS_BY_NAME,
  AGENT_EXTENSION_IDS,
  AGENTIC_OPS,
  isAgenticOp,
  MAX_ARGS_BYTES,
  MAX_PORT_MESSAGE,
  MAX_DEPTH,
  assertArgs,
  sanitizeError,
  normalizeExtensionId,
  parseApi,
  parseExtensionUrl,
  safeExtensionPath,
  globToRegExp,
  matchPatternToRegExp,
  isWebAccessible,
  declaredPermissions,
  mimeFor,
  backgroundPath,
  ExtensionHost,
  createExtensionHost,
  registerIpc,
  BUILTINS,
  STORAGE_AREAS,
  PAGE_SCHEMES,
};
