'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Items 62, 63, 65 (owner, 2 Dec 20:07–20:12): the first-run setup. Pick how you work,
// the default agent (no silent free-router default), permissions, a look and a layout,
// and when to be told. Logic in src/components/firstrun/firstRun.js; the sheet is FirstRun.jsx.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const esm = () => import(path.join(__dirname, '..', 'src', 'components', 'firstrun', 'firstRun.js'));
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('agent tiles: ready, sign in, installing, not available', async () => {
  const { AGENTS, agentTileState } = await esm();
  const a = (id) => AGENTS.find((x) => x.id === id);
  const providers = [{ id: 'claude', signedIn: true, active: 'me@example.com' }, { id: 'grok', signedIn: false }];
  const runtimes = [{ id: 'grok', source: 'bundled' }, { id: 'kimi-code', busy: true, source: 'missing' }, { id: 'codex', source: 'missing' }];
  assert.deepStrictEqual(agentTileState(a('claude'), { providers, runtimes }), { state: 'ready', account: 'me@example.com' });
  assert.strictEqual(agentTileState(a('grok'), { providers, runtimes }).state, 'signin');
  assert.strictEqual(agentTileState(a('kimi'), { providers, runtimes }).state, 'installing');
  assert.strictEqual(agentTileState(a('chatgpt'), { providers, runtimes }).state, 'unavailable');
  assert.deepStrictEqual(agentTileState(a('cursor'), { providers, runtimes }), { state: 'signin', note: 'Installs when you sign in' });
  assert.strictEqual(agentTileState(a('auto'), {}).state, 'ready');
  assert.strictEqual(agentTileState(a('free'), {}).state, 'ready');
  assert.strictEqual(AGENTS[0].id, 'auto', 'Auto is the first tile');
});

test('the picked agent becomes the provider; the free router is a choice, never the silent default', async () => {
  const { providerForAgent, currentAgentId, agentModel, AGENTS } = await esm();
  const providers = [{ id: 'claude', active: 'me@example.com', transport: 'cli', models: [{ id: 'claude-fable-5-2' }] }, { id: 'grok', active: 'g', transport: 'cli', models: [{ id: 'grok-4.7' }] }];
  const c = providerForAgent('claude', { providers, current: { temperature: 0.5 } });
  assert.strictEqual(c.oauthProvider, 'claude:me@example.com');
  assert.strictEqual(c.model, 'claude-sonnet-5-6', 'our pick for Claude, not the first listed model');
  assert.strictEqual(c.transport, 'cli');
  assert.strictEqual(c.oauth, true);
  assert.strictEqual(c.baseURL, '');
  assert.strictEqual(c.temperature, 0.5);
  assert.strictEqual(providerForAgent('grok', { providers }).model, 'grok-4.7');
  const free = providerForAgent('free', { freeDefault: { baseURL: 'http://localhost:3001/v1', model: 'auto' }, current: { oauthProvider: 'claude:x' } });
  assert.strictEqual(free.baseURL, 'http://localhost:3001/v1');
  assert.strictEqual(free.oauthProvider, '');
  assert.strictEqual(providerForAgent('auto', { current: { model: 'x' } }).routingMode, 'auto');
  assert.strictEqual(providerForAgent('nope', {}), null);
  assert.strictEqual(currentAgentId({ oauthProvider: 'claude:me' }), 'claude');
  assert.strictEqual(currentAgentId({ baseURL: 'http://localhost:3001/v1', model: 'auto' }), 'free');
  assert.strictEqual(currentAgentId({}), '');
  assert.strictEqual(agentModel(AGENTS.find((a) => a.id === 'kimi'), []), '');
});

test('opens once per setup version, never under tests or ?nosetup; progress is clamped', async () => {
  const { shouldOpenFirstRun, normalizeFirstRun, FIRST_RUN_VERSION, STEPS } = await esm();
  assert.strictEqual(shouldOpenFirstRun({ state: null }), true);
  assert.strictEqual(shouldOpenFirstRun({ state: { version: FIRST_RUN_VERSION, done: true } }), false);
  assert.strictEqual(shouldOpenFirstRun({ state: { version: FIRST_RUN_VERSION, skipped: true } }), false);
  assert.strictEqual(shouldOpenFirstRun({ state: { version: FIRST_RUN_VERSION, step: 2 } }), true, 'quit mid-way: opens again where it stopped');
  assert.strictEqual(shouldOpenFirstRun({ state: { version: 0, done: true } }), true, 'a newer setup opens once more');
  assert.strictEqual(shouldOpenFirstRun({ state: null, isTestEnv: true }), false);
  assert.strictEqual(shouldOpenFirstRun({ state: null, webdriver: true }), false);
  assert.strictEqual(shouldOpenFirstRun({ state: null, search: '?nosetup' }), false);
  assert.strictEqual(normalizeFirstRun({ step: 99 }).step, 0);
  assert.strictEqual(normalizeFirstRun({ step: STEPS.length - 1 }).step, STEPS.length - 1);
  assert.deepStrictEqual(normalizeFirstRun('junk').choices, {});
});

test('layouts, looks, permissions, sounds', async () => {
  const { layoutEffects, lookSettings, LOOKS, LAYOUTS, PERMISSION_CHOICES, NOTIFY_CHOICES } = await esm();
  assert.deepStrictEqual(layoutEffects('focus'), { sidebarCollapsed: true, pane: null, workbench: 'agent' });
  assert.deepStrictEqual(layoutEffects('terminal'), { sidebarCollapsed: false, pane: 'terminal', workbench: 'agent' });
  assert.deepStrictEqual(layoutEffects('ide'), { sidebarCollapsed: false, pane: null, workbench: 'ide' });
  assert.deepStrictEqual(layoutEffects('anything'), { sidebarCollapsed: false, pane: 'env', workbench: 'agent' });
  assert.deepStrictEqual(LAYOUTS.map((l) => l.id), ['classic', 'focus', 'terminal', 'ide']);
  assert.strictEqual(lookSettings('nord').accentColor, '#88c0d0');
  assert.strictEqual(lookSettings('missing').look, 'akron');
  const css = read('src', 'styles', 'looks.css');
  for (const l of LOOKS.filter((x) => x.id !== 'akron')) {
    assert.ok(css.includes(`.app.app[data-look="${l.id}"]:not([data-theme="light"])`), `${l.id} dark`);
    assert.ok(css.includes(`.app.app[data-look="${l.id}"][data-theme="light"]`), `${l.id} light`);
  }
  assert.deepStrictEqual(PERMISSION_CHOICES.map((p) => p.id), ['ask', 'auto', 'acceptEdits', 'bypass'], 'the app\'s own permission modes');
  assert.ok(PERMISSION_CHOICES.find((p) => p.id === 'bypass').warn);
  const helpers = read('src', 'utils', 'appHelpers.jsx');
  for (const n of NOTIFY_CHOICES) assert.ok(helpers.includes(`id: '${n.sound}'`), `sound ${n.sound} exists`);
});

test('wired: the sheet, App, the account menu, saved settings', () => {
  const sheet = read('src', 'components', 'firstrun', 'FirstRun.jsx');
  for (const t of ['Set up later', '{skipMessage(provider)}', 'No agent is signed in yet. Sign in to one now, or add a free key later in Settings → Models & Accounts.', 'Play a test', 'Finish and take the tour', 'Pick one to continue.']) assert.ok(sheet.includes(t), t);
  const app = read('src', 'App.jsx');
  assert.match(app, /<FirstRun\n/);
  assert.match(app, /open: !firstRunOpen && shouldAutoOpenTutorial\(/, 'the tour waits for the setup');
  assert.match(app, /data-look=\{settings\.look \|\| 'akron'\}/);
  assert.match(app, /import '\.\/styles\/looks\.css';/);
  assert.match(app, /onOpenSetup=\{\(\) => \{ setFirstRunStep\(null\); setFirstRunOpen\(true\); \}\}/);
  assert.match(read('src', 'components', 'sidebar', 'AccountMenu.jsx'), /label: 'Set up Akron again'/);
  const persist = read('src', 'utils', 'settingsPersistence.js');
  for (const k of ['look', 'layout', 'defaultSurface', 'defaultAgent']) assert.ok(persist.includes(`  '${k}',`), `${k} is saved`);
});

test('item 63: the Terminal surface starts the agent\'s own CLI in the chat folder', async () => {
  const mod = read('src', 'components', 'chat', 'AgentTerminal.jsx');
  assert.match(mod, /initialCommand=\{launch\.command\}/);
  assert.match(mod, /is not installed on this computer yet\./);
  assert.match(mod, /runtimesUpdate\(a\.runtime, false\)/, 'Install uses Akron\'s own updater');
  assert.match(mod, /`Install \$\{agent\.label\}`/);
  // The start command: the binary Akron installed, quoted for the shell when needed.
  const quote = (bin) => (/^[\w@%+=:,./-]+$/.test(bin) ? bin : `'${bin.replace(/'/g, `'\\''`)}'`);
  assert.ok(mod.includes("/^[\\w@%+=:,./-]+$/.test(bin) ? bin : `'${bin.replace(/'/g, `'\\\\''`)}'`"), 'same quoting as tested here');
  assert.strictEqual(quote('/Users/me/.autobot/runtimes/claude-code/bin/claude'), '/Users/me/.autobot/runtimes/claude-code/bin/claude');
  // Hand test 21:01: the bare name ran whatever PATH found; the managed binary's full path is used now.
  assert.match(mod, /row\.binPath && \/\^\\\/\/\.test\(row\.binPath\) \? row\.binPath/);
  assert.match(read('electron', 'runtimes.js'), /binPath: runtime\.bin \|\| ''/);
  assert.match(read('src', 'components', 'firstrun', 'FirstRun.jsx'), /signin: 'Installed\. Sign in to use it\.'/);
  assert.strictEqual(quote("/Users/me/Akron Bot/it's/claude"), `'/Users/me/Akron Bot/it'\\''s/claude'`);
  const term = read('src', 'ide', 'TerminalPanel.jsx');
  assert.match(term, /initialCommand = '', firstTabTitle = ''/);
  assert.match(term, /createTab\(false\)\.then\(runStart\)/);
  const app = read('src', 'App.jsx');
  assert.match(app, /\{panel === 'chats' && chatSurface === 'terminal' && \(\n\s+<AgentTerminal/);
  assert.match(app, /\{panel === 'chats' && chatSurface !== 'terminal' && \(\n\s+<InputBar/, 'no composer over the terminal');
  assert.match(app, /messages\.length \? 'chat' : \(settings\.defaultSurface === 'terminal'/, 'old chats stay chats; new ones follow the setup');
  assert.match(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /<span>Open in terminal<\/span>/);
  const { SURFACES } = await esm();
  assert.ok(!/still shows when it is working/.test(SURFACES[1].sub), 'no promise the build does not keep');
});

test('hand test 20:52: sign-in state read from the real status shape; Auto is Auto; light accents', async () => {
  const { providersFromStatus, currentAgentId, STATE_TEXT, LOOK_ACCENTS } = await esm();
  // window.autobot.providerStatus() answers { ok, status: { providers } }; the sheet read r.providers and saw nobody signed in.
  assert.deepStrictEqual(providersFromStatus({ ok: true, status: { providers: [{ id: 'claude', signedIn: true }] } }), [{ id: 'claude', signedIn: true }]);
  assert.deepStrictEqual(providersFromStatus({ providers: [{ id: 'x' }] }), [{ id: 'x' }]);
  assert.deepStrictEqual(providersFromStatus(null), []);
  // In Auto the provider still carries the last account the router used (Grok was pre-picked).
  assert.strictEqual(currentAgentId({ routingMode: 'auto', oauthProvider: 'grok:me' }), 'auto');
  assert.strictEqual(STATE_TEXT.signin, 'Not signed in', 'the pill does not repeat the Sign in button');
  assert.deepStrictEqual(LOOK_ACCENTS.nord, { dark: '#88c0d0', light: '#5e81ac' });
  assert.deepStrictEqual(LOOK_ACCENTS.akron, { dark: '#10b981', light: '#10b981' }, 'Akron\'s own look keeps its accent');
  const sheet = read('src', 'components', 'firstrun', 'FirstRun.jsx');
  assert.match(sheet, /providers = providersFromStatus\(r\)/);
  assert.match(sheet, /chosenTile\.state === 'ready'/, 'a signed-out agent cannot be the default');
  assert.match(read('src', 'components', 'firstrun', 'firstRun.js'), /from the account menu \(bottom left\) → Set up Akron again/);
  assert.match(read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx'), /theme === 'light' && lookAccent/);
});

test('every first-run choice is also in Settings (General and Appearance)', () => {
  const cards = read('src', 'components', 'firstrun', 'FirstRunSettings.jsx');
  assert.match(cards, /New chats open as/);
  assert.match(cards, /onClick=\{\(\) => openSetup\(1\)\}>Change…/, 'Change… opens the setup at the agent step');
  assert.match(cards, /new CustomEvent\('akron:openSetup'/);
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.match(body, /\{section === 'appearance' && \(\n\s+<>\n\s+<LookLayoutCard /);
  assert.match(body, /<WorkStyleCard settings=\{settings\} setSettings=\{setSettings\} \/>/);
  const app = read('src', 'App.jsx');
  assert.match(app, /window\.addEventListener\('akron:openSetup', h\)/);
  assert.match(app, /startStep=\{firstRunStep\}/);
  assert.match(app, /if \(settings\.layout\) applyLayout\(settings\.layout\);/, 'a layout picked in Settings applies at once');
  assert.match(read('src', 'components', 'firstrun', 'FirstRun.jsx'), /Number\.isInteger\(startStep\)/);
});

test('item 64: OpenCode is a chat agent and a Terminal agent', async () => {
  const { AGENTS } = await esm();
  const oc = AGENTS.find((a) => a.id === 'opencode');
  assert.ok(oc && !oc.terminalOnly && oc.runtime === 'opencode' && oc.cli === 'opencode' && oc.firstUse);
  assert.match(read('src', 'components', 'firstrun', 'FirstRun.jsx'), /AGENTS\.filter\(\(a\) => !a\.terminalOnly\)/, 'a Terminal-only agent still stays out of the default-agent tiles');
  const term = read('src', 'components', 'chat', 'AgentTerminal.jsx');
  assert.match(term, /export const CLI_AGENTS = AGENTS\.filter\(\(a\) => a\.runtime\)/, 'but in the Terminal agent picker');
  assert.match(read('src', 'components', 'firstrun', 'FirstRun.jsx'), /Date\.now\(\) - runtimesAtRef\.current\.at > 15000/, 'the runtime list is not polled every 4 s');
});

test('hand test 21:12: the terminal finds its agent from disk, and the draft does not stay a terminal after a restart', () => {
  const term = read('src', 'components', 'chat', 'AgentTerminal.jsx');
  assert.match(term, /api\.runtimeResolve\(a\.runtime\)/, 'no network version check before the terminal starts');
  assert.match(read('electron', 'ipc', 'ipc-runtimes.js'), /ipcMain\.handle\('autobot:runtimeResolve'/);
  assert.match(read('electron', 'preload.js'), /  runtimeResolve: \(id\) => ipcRenderer\.invoke\('autobot:runtimeResolve', id\),/);
  assert.match(read('src', 'App.jsx'), /delete m\.draft; return m;/);
});

test('hand test 21:15: the terminal agent picker is Akron\'s own menu, not a native select', () => {
  const term = read('src', 'components', 'chat', 'AgentTerminal.jsx');
  assert.ok(!/<select[ >]|<\/select>/.test(term.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')), 'no native popup');
  assert.match(term, /role="menuitemradio"/);
  assert.match(term, /'not installed'/);
});

test('item 61: the app supplies its own free-router token to the model picker (no typing)', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /api\.freellmDetect\(\)\.then\(\(d\) => \{/);
  assert.match(app, /setProviderKeys\(\(m\) => \(m && m\[base\] \? m : \{ \.\.\.\(m \|\| \{\}\), \[base\]: key \}\)\)/, 'a key the user saved is never replaced');
});

test('the welcome steps start an agent on a model the account really has', async () => {
  const { AGENTS, agentModel, withLiveModels, providerForAgent } = await esm();
  const of = (id) => AGENTS.find((a) => a.id === id);
  const built = [{ id: 'chatgpt', active: 'me', models: [{ id: 'gpt-5-4' }] }, { id: 'claude', active: 'me', models: [{ id: 'claude-sonnet-5-6' }] }];
  assert.strictEqual(agentModel(of('chatgpt'), built), 'gpt-5-4', 'before the account answered, the built-in list');
  const live = withLiveModels(built, { chatgpt: [{ id: 'gpt-6.3-astra' }, { id: 'gpt-6-luna' }], claude: [{ id: 'claude-opus-5-6' }, { id: 'claude-sonnet-5-6' }] });
  assert.strictEqual(agentModel(of('chatgpt'), live), 'gpt-6.3-astra'); assert.strictEqual(providerForAgent('chatgpt', { providers: live }).model, 'gpt-6.3-astra');
  assert.strictEqual(agentModel(of('claude'), live), 'claude-sonnet-5-6', 'our own pick stays while the account has it');
  assert.strictEqual(agentModel(of('claude'), withLiveModels(built, { claude: [{ id: 'a' }, { id: 'b', recommended: true }] })), 'b', 'else what the account recommends');
  assert.strictEqual(withLiveModels(built, { chatgpt: [] })[0], built[0]); assert.deepStrictEqual(withLiveModels(null), []);
});

test('"Free models" is not called ready before there is a key', async () => {
  const { AGENTS, agentTileState, STATE_TEXT } = await esm(); const free = AGENTS.find((a) => a.id === 'free');
  assert.strictEqual(agentTileState(free, {}).state, 'ready');
  const t = agentTileState(free, { freeEmpty: true }); assert.strictEqual(t.state, 'needskey'); assert.match(t.note, /free key in Settings → Models & Accounts/); assert.ok(STATE_TEXT.needskey);
  assert.strictEqual(agentTileState(AGENTS[0], { freeEmpty: true }).state, 'ready', 'Auto stays');
  assert.ok(!/No account needed/.test(free.sub));
});

test('a model that is gone is never replaced by a small one of the same number', () => {
  const cat = require('../electron/model-catalog'); const set = (id, ids) => cat.register(id, ids.map((x) => ({ id: x })));
  set('t-gpt', ['gpt-6.3-astra', 'gpt-6-luna', 'gpt-5.6-luna']); assert.strictEqual(cat.resolveReplacementModel('t-gpt', 'gpt-5-4').id, 'gpt-6.3-astra');
  set('t-gpt2', ['gpt-6.3-astra', 'gpt-5.6-luna', 'gpt-5.6-sol']); assert.strictEqual(cat.resolveReplacementModel('t-gpt2', 'gpt-5-4').id, 'gpt-5.6-sol', 'a full one of the same line is still the first choice');
  set('t-small', ['gpt-6.3-astra', 'gpt-5.6-luna']); assert.strictEqual(cat.resolveReplacementModel('t-small', 'gpt-5-mini').id, 'gpt-5.6-luna', 'small for small');
});
