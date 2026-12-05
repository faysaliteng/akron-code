'use strict';
// Network & Privacy (roadmap Phase 9): every outbound connection Akron itself makes,
// what it sends and when — shown in Settings › Permissions & Privacy with a switch
// for each optional one. Model providers the user configured are always allowed
// (that is the product); everything else can be turned off, and "Local-only"
// turns every optional connection off at once.
//
// Switches live in features.json as `net_<id>` (true/false; missing = default).

const CONNECTIONS = [
  { id: 'updateCheck', group: 'Updates', label: 'Check for Akron updates', hosts: ['akroncode.dev'], when: '18 s after launch, then every 4 h', sends: 'Your Akron version (to compare); nothing personal', def: true },
  { id: 'runtimeUpdates', group: 'Updates', label: 'Update CLI runtimes, language servers and plugins', hosts: ['registry.npmjs.org', 'storage.googleapis.com', 'downloads.cursor.com', 'x.ai', 'github.com', 'plugin git remotes'], when: '20 s after launch, then every 6 h', sends: 'Package names and versions', def: true },
  { id: 'modelCatalog', group: 'Models', label: 'Refresh model lists', hosts: ['openrouter.ai', 'each signed-in provider'], when: '3 s after launch, then every 30 min', sends: 'Your provider sign-in (to that provider only); no chats', def: true },
  { id: 'managedRouter', group: 'Models', label: 'Auto mode routing by Akron', hosts: ['akroncode.dev'], when: 'In Auto mode, when you are signed in and have no routing key of your own', sends: 'The first 1,200 characters of your message and the names of your connected models. Akron does not store the text; it keeps only a count of routing requests per account', def: true },
  { id: 'tinyShare', group: 'Models', label: 'Share Akron Tiny examples', hosts: ['akroncode.dev'], when: 'Only if you turned on "Share my examples" (off by default): a few minutes after launch, then every 6 h', sends: 'The Akron Tiny records kept on this computer (requests cut to 2,000 characters, keys, emails and home folders removed), under your Akron account', def: true },
  { id: 'webSearch', group: 'Agent tools', label: 'Web search tool', hosts: ['html.duckduckgo.com', 'bing.com', 'wikipedia.org', 'developer.mozilla.org', 'api.stackexchange.com', 'hn.algolia.com', 'api.github.com', 'registry.npmjs.org', 'or Tavily / Brave / SearXNG if you set one'], when: 'When the agent searches the web', sends: 'The search query', def: true },
  { id: 'webFetch', group: 'Agent tools', label: 'Web page fetch tool', hosts: ['the URL the agent opens'], when: 'When the agent reads a web page', sends: 'A normal page request', def: true },
  { id: 'linkPreviews', group: 'Agent tools', label: 'Link previews in chat', hosts: ['the linked site'], when: 'When a message contains a link', sends: 'A normal page request', def: true },
  { id: 'keylessMedia', group: 'Media', label: 'Free keyless image fallback (Pollinations)', hosts: ['image.pollinations.ai'], when: 'Only when you generate an image and no image API key is set', sends: 'The image prompt', def: true },
  { id: 'mcpAutoConnect', group: 'Connectors', label: 'Connect installed MCP connectors at start', hosts: ['the connectors you installed'], when: 'At launch and per session', sends: 'The connector sign-in you set up', def: true },
];

const ALWAYS = [
  { group: 'Account', label: 'Akron account and license check', hosts: ['akroncode.dev'], when: 'At start, every 6 h, and when you sign in', sends: 'Your account email (at sign-in), a device id and name, and the app version — never prompts, code or files' },
  { group: 'Models', label: 'The model providers you set up (API keys, subscription CLIs, local models)', hosts: ['only the providers you configured'], when: 'When you send a message or a scheduled task runs', sends: 'Your prompt, files you attach or the agent reads, and tool results' },
  { group: 'Debug reports', label: 'Debug log upload', hosts: ['only a collector URL you enter'], when: 'Never unless you turn on auto-send and give a URL', sends: 'Scrubbed error logs (no prompts or code)' },
  { group: 'Telemetry', label: 'Usage telemetry', hosts: ['none'], when: 'Never — Akron has no telemetry', sends: 'Nothing' },
];

let featuresFn = null;
function features() {
  try {
    if (featuresFn) return featuresFn() || {};
    return require('./store').getFeatures() || {};
  } catch (_) { return {}; }
}

/** Is this optional connection allowed right now? */
function allowed(id, f = features()) {
  const c = CONNECTIONS.find((x) => x.id === id);
  if (!c) return true;
  if (f.localOnly === true) return false;
  const v = f['net_' + id];
  return typeof v === 'boolean' ? v : c.def;
}

function list(f = features()) {
  return {
    localOnly: f.localOnly === true,
    optional: CONNECTIONS.map((c) => ({ ...c, on: allowed(c.id, f) })),
    always: ALWAYS,
  };
}

/** Message for a tool or feature the user switched off. */
function offMessage(id) {
  const c = CONNECTIONS.find((x) => x.id === id);
  return `${c ? c.label : 'This connection'} is turned off in Settings › Permissions & Privacy › Network & Privacy${features().localOnly ? ' (Local-only mode)' : ''}.`;
}

function _setFeaturesSource(fn) { featuresFn = fn; }

module.exports = { CONNECTIONS, ALWAYS, allowed, list, offMessage, _setFeaturesSource };
