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
  { id: 'parts', group: 'Updates', label: 'Fetch Git, Python, Node.js, language servers and video tools', hosts: ['github.com', 'release-assets.githubusercontent.com', 'pypi.org and registry.npmjs.org for packages of an older version'], when: 'The first time something needs one that is not on this computer; the packages when you press the button', sends: 'The name of the file or package; nothing else', def: true },
  { id: 'modelCatalog', group: 'Models', label: 'Refresh model lists', hosts: ['openrouter.ai', 'each signed-in provider'], when: '3 s after launch, then every 30 min', sends: 'Your provider sign-in (to that provider only); no chats', def: true },
  { id: 'managedRouter', group: 'Models', label: 'Auto mode routing by Akron', hosts: ['akroncode.dev'], when: 'In Auto mode, when you are signed in and have no routing key of your own', sends: 'The first 1,200 characters of what you wrote or said (no attached files) and the names of your connected models. Akron does not store the text; it keeps daily counts of requests, tokens and errors per account, with the device and IP address of the most recent request', def: true },
  { id: 'tinyServer', group: 'Models', label: 'Akron Tiny (small talk and reply recaps)', hosts: ['akroncode.dev'], when: 'When you send small talk (hi, thanks) or a reply finishes and its recap is written; also the shared routing model, every 6 h', sends: 'The one small-talk sentence you wrote, or a reply with the message of yours that it answers, the names of the files it changed and of the programs it ran, cut to 6,000 characters, for the recap. No attached files, no commands. Akron does not store the text; it is answered by Akron Tiny on Akron\'s own server and costs you no tokens. Off: a greeting or a thank-you gets the built-in reply, and your own models answer other small talk and write the recaps', def: true },
  { id: 'tinyShare', group: 'Models', label: 'Share Akron Tiny examples', hosts: ['akroncode.dev'], when: 'Only if you turned on "Share my examples" (off by default): a few minutes after launch, then every 6 h', sends: 'The requests you wrote yourself among the Akron Tiny records kept on this computer since version 1.9.1 (cut to 2,000 characters, keys, emails and home folders removed), with the model, the tools used and how each ended, under your Akron account', def: true },
  { id: 'webSearch', group: 'Agent tools', label: 'Web search tool', hosts: ['html.duckduckgo.com', 'bing.com', 'wikipedia.org', 'developer.mozilla.org', 'api.stackexchange.com', 'hn.algolia.com', 'api.github.com', 'registry.npmjs.org', 'or Tavily / Brave / SearXNG if you set one'], when: 'When the agent searches the web', sends: 'The search query', def: true },
  { id: 'webFetch', group: 'Agent tools', label: 'Web page fetch tool', hosts: ['the URL the agent opens'], when: 'When the agent reads a web page', sends: 'A normal page request', def: true },
  { id: 'docsIndexing', group: 'Agent tools', label: 'Docs indexing (@docs)', hosts: ['the documentation sites you add'], when: 'Only when you add or re-index a docs site, or a crawl that Akron quit in the middle of, or that got no answer from the site, carries on (after the next start; after a minute, then less and less often, for about a day): its robots.txt, then its pages one at a time', sends: 'Normal page requests (user agent AkronCode-DocsIndexer); nothing about you or your code', def: true },
  { id: 'tempMail', group: 'Agent tools', label: 'Temporary email for sign-ups (SwoopDive)', hosts: ['api.guerrillamail.com'], when: 'Only when SwoopDive needs a temporary address for a sign-up you asked for', sends: 'A request for an address and for the messages sent to it', def: true },
  { id: 'linkPreviews', group: 'Agent tools', label: 'Link previews in chat', hosts: ['the linked site'], when: 'When a message contains a link', sends: 'A normal page request', def: true },
  { id: 'keylessMedia', group: 'Media', label: 'Free keyless image fallback (Pollinations)', hosts: ['image.pollinations.ai'], when: 'Only when you generate an image and no image API key is set', sends: 'The image prompt', def: true },
  { id: 'pluginReviews', group: 'Plugins', label: 'Plugin ratings and reviews', hosts: ['akroncode.dev'], when: 'When you open Plugin marketplaces, and when you rate a plugin', sends: 'The marketplace and names of the plugins shown (to fetch their stars); your rating and review, under your Akron account, only when you post one', def: true },
  { id: 'connectorIcons', group: 'Connectors', label: 'Connector icons and directory', hosts: ['the website of each connector shown', 'icons.duckduckgo.com', 'www.google.com', 'registry.modelcontextprotocol.io'], when: 'When you open a list of connectors or plugins: each icon comes from the website of its maker, and from DuckDuckGo or Google when that one has none; the directory of connectors at most once a day, or when you refresh it', sends: 'A normal picture request, or the website name of the connector; nothing about you. Off: a tile with the first letters is shown', def: true },
  { id: 'mcpAutoConnect', group: 'Connectors', label: 'Connect installed MCP connectors at start', hosts: ['the connectors you installed'], when: 'At launch and per session', sends: 'The connector sign-in you set up', def: true },
  { id: 'lightPackages', group: 'Updates', label: 'Light installer package downloads', hosts: ['akroncode.dev'], when: 'Light build only: at first start ("Setting up Akron") and when one of its packages changes', sends: 'A request signed by this device with its id, platform and architecture, and your Akron sign-in. Off: a light install cannot finish setting up', def: true },
  { id: 'phoneRelay', group: 'Remote Control', label: 'Remote Control phone relay', hosts: ['akroncode.dev (wss://akroncode.dev/v1/relay)'], when: 'Only while Remote Control is on (it is off until you turn it on)', sends: 'Chats, approvals and replies for your paired phones, end-to-end encrypted on this computer: the relay passes the sealed frames along and cannot read them', def: true },
  { id: 'bugbotRelay', group: 'Connectors', label: 'BugBot pull request reviews (GitHub webhooks through akroncode.dev)', hosts: ['akroncode.dev (wss://akroncode.dev/v1/relay)'], when: 'Only after you set up BugBot in Settings › Git: while Akron runs, to receive the GitHub events akroncode.dev holds for you', sends: 'Your Akron sign-in and this computer\'s public key when you set it up; then only acknowledgements. GitHub\'s events arrive sealed to this computer\'s key; reviews run here and post through your Git account', def: true },
  { id: 'remoteSignin', group: 'Remote Control', label: 'Remote sign-in requests', hosts: ['akroncode.dev'], when: 'Every 5 s while Remote Control is on and you are signed in', sends: 'Your Akron sign-in, to ask whether a browser signed in to your account wants to connect; a fresh public key when one asks; the sealed pairing only after you click Allow', def: true },
  { id: 'pushChannels', group: 'Notifications', label: 'Push alerts (ntfy, Telegram, webhook)', hosts: ['the ntfy topic, api.telegram.org or the webhook URL you set up'], when: 'Only when you set one up: an approval is waiting, a long run finished or a run looks stuck', sends: 'The alert title and a short text (for example which tool waits for approval)', def: true },
  { id: 'settingsSync', group: 'Account', label: 'Settings sync', hosts: ['akroncode.dev'], when: 'Only if you turned on Settings sync (off by default): when you press Sync now, at start and every 30 min', sends: 'Your settings, keybindings, skills and custom commands, end-to-end encrypted on this computer with your sync passphrase: the server stores only ciphertext. Never API keys or other secrets', def: true },
  { id: 'slackReplies', group: 'Connectors', label: 'Slack thread replies', hosts: ['slack.com'], when: 'Only when you saved a Slack bot token and a Slack webhook automation replies in the thread or answers @mentions', sends: 'The automation\'s result (or why it could not run), to the Slack thread the event came from', def: true },
  { id: 'linearAgent', group: 'Connectors', label: 'Linear: issues assigned to Akron', hosts: ['api.linear.app'], when: 'Only when you turned on "Work on issues assigned to Akron" in Settings › Git › Linear: every 2 minutes (or the interval you chose), and while an assigned issue is worked on', sends: 'Your Linear API key (to Linear only), a request for the open issues assigned to Akron\'s Linear user, and comments on those issues (started, progress, the result and the pull request link)', def: true },
  { id: 'crashReports', group: 'Crash & problem reports', label: 'Crash reports and Report a Problem uploads', hosts: ['akroncode.dev (/api/crash)', 'or a collector URL you enter'], when: 'Crash reports: only if you turned them on in Settings › Give Feedback (off by default). Report a Problem: only when you click Send in its "Send this report to Akron?" step', sends: 'A crash: the error type, the stack trace cut to Akron\'s own files, the app version and the OS. A problem report: also recent warning and error lines (scrubbed) and what you wrote. Never prompts, code, file contents, paths in your home folder, keys or emails', def: true },
];

const ALWAYS = [
  { group: 'Account', label: 'Akron account and license check', hosts: ['akroncode.dev'], when: 'At start, every 6 h, and when you sign in', sends: 'Your account email (at sign-in), a device id and name, and the app version — never prompts, code or files' },
  { group: 'Models', label: 'The model providers you set up (API keys, subscription CLIs, local models)', hosts: ['only the providers you configured'], when: 'When you send a message or a scheduled task runs', sends: 'Your prompt, files you attach or the agent reads, and tool results' },
  { group: 'Downloads', label: 'Speech models and voices', hosts: ['github.com', 'release-assets.githubusercontent.com', 'huggingface.co (Whisper)'], when: 'When you choose one in the voice settings, or when voice input needs one for the first time', sends: 'The name of the file; your voice is not sent' },
  { group: 'Downloads', label: 'Tools you install or use for the first time: AI command-line tools, language servers for other languages, the JavaScript debugger', hosts: ['registry.npmjs.org', 'github.com', 'other package registries', 'the maker\'s own server'], when: 'When you first use one, or click Install', sends: 'The name and version of the package' },
  { group: 'Help', label: 'Report a Problem contact page', hosts: ['akroncode.dev/contact, in your browser'], when: 'Only when you choose Help › Report a Problem', sends: 'Opens the contact page with your Akron version, OS and recent scrubbed error lines filled in. Your browser shows them to you and does not send them; nothing reaches Akron until you email the report' },
  { group: 'Telemetry', label: 'Usage telemetry', hosts: ['none'], when: 'Never — Akron collects no usage analytics. The only reports it can send are the opt-in crash reports and the Report a Problem uploads you approve (listed above)', sends: 'Nothing' },
];

let featuresFn = null;
function features() {
  try {
    if (featuresFn) return featuresFn() || {};
    return require('./store').getFeatures() || {};
  } catch (_) { return {}; }
}

/** Is this optional connection allowed right now? */
// Phase 10: an organisation policy with "local models only" turns every optional connection off.
const orgLocalOnly = () => { try { return require('./org-policy').localOnly(); } catch (_) { return false; } };

function allowed(id, f = features()) {
  const c = CONNECTIONS.find((x) => x.id === id);
  if (!c) return true;
  if (f.localOnly === true || orgLocalOnly()) return false;
  const v = f['net_' + id];
  return typeof v === 'boolean' ? v : c.def;
}

function list(f = features()) {
  return {
    localOnly: f.localOnly === true || orgLocalOnly(),
    orgLocalOnly: orgLocalOnly(),
    optional: CONNECTIONS.map((c) => ({ ...c, on: allowed(c.id, f) })),
    always: ALWAYS,
  };
}

/** Message for a tool or feature the user switched off. */
function offMessage(id) {
  const c = CONNECTIONS.find((x) => x.id === id);
  if (orgLocalOnly()) return `Blocked by your organisation's policy: ${c ? c.label : 'this connection'} is off because your organisation allows local models only.`;
  return `${c ? `The "${c.label}" switch` : 'This connection'} is off in Settings › Permissions & Privacy › Network & Privacy${features().localOnly ? ' (Local-only mode)' : ''}.`;
}

function _setFeaturesSource(fn) { featuresFn = fn; }

module.exports = { CONNECTIONS, ALWAYS, allowed, list, offMessage, _setFeaturesSource };
