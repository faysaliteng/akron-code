'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 62 (owner, 2 Dec 20:07: "which agent we want by default … an option for the user when
// installing or after install"): the default agent is chosen at first run, in Settings → General,
// and from the model menu ("Make default"); new chats start with it; skipping the setup says what
// will be used. Logic in src/components/firstrun/firstRun.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const esm = () => import(path.join(__dirname, '..', 'src', 'components', 'firstrun', 'firstRun.js'));
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

const CLAUDE = { oauthProvider: 'claude:me@example.com', model: 'claude-sonnet-5-5', transport: 'cli', routingMode: 'direct' };
const FREE = { baseURL: 'http://localhost:3001/v1', model: 'auto', routingMode: 'direct' };
const AUTO = { routingMode: 'auto', oauthProvider: 'grok:me', model: 'grok-4.7' };
const API = { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-v4', routingMode: 'direct' };

test('what "Make default" saves: the agent tile and its model', async () => {
  const { defaultChoiceFor } = await esm();
  assert.deepStrictEqual(defaultChoiceFor(CLAUDE), { defaultAgent: 'claude', defaultModel: 'claude-sonnet-5-5' });
  assert.deepStrictEqual(defaultChoiceFor(FREE), { defaultAgent: 'free', defaultModel: 'auto' });
  assert.deepStrictEqual(defaultChoiceFor(AUTO), { defaultAgent: 'auto', defaultModel: 'auto' }, 'Auto is Auto, not the last account the router used');
  assert.deepStrictEqual(defaultChoiceFor(API), { defaultAgent: '', defaultModel: 'deepseek-v4' }, 'an API model is saved by its model name');
  assert.deepStrictEqual(defaultChoiceFor(null), { defaultAgent: '', defaultModel: '' });
});

test('the model menu knows when the chat already uses the default', async () => {
  const { isDefaultChoice } = await esm();
  assert.strictEqual(isDefaultChoice(CLAUDE, {}), false, 'nothing was made the default yet');
  assert.strictEqual(isDefaultChoice(CLAUDE, { defaultAgent: 'claude', defaultModel: 'claude-sonnet-5-5' }), true);
  assert.strictEqual(isDefaultChoice({ ...CLAUDE, model: 'claude-opus-5-5' }, { defaultAgent: 'claude', defaultModel: 'claude-sonnet-5-5' }), false, 'another model of the same agent');
  assert.strictEqual(isDefaultChoice(CLAUDE, { defaultAgent: 'claude' }), true, 'a default saved by the setup names only the agent');
  assert.strictEqual(isDefaultChoice(FREE, { defaultAgent: 'claude', defaultModel: 'claude-sonnet-5-5' }), false);
  assert.strictEqual(isDefaultChoice(API, { defaultAgent: '', defaultModel: 'deepseek-v4' }), true);
  assert.strictEqual(isDefaultChoice(AUTO, { defaultAgent: 'auto', defaultModel: 'auto' }), true);
});

test('the default in words, and skipping the setup names what new chats will use', async () => {
  const { defaultLabel, skipMessage } = await esm();
  assert.strictEqual(defaultLabel({ defaultAgent: 'claude', defaultModel: 'claude-sonnet-5-5' }), 'Claude Code · claude-sonnet-5-5');
  assert.strictEqual(defaultLabel({ defaultAgent: 'claude' }), 'Claude Code');
  assert.strictEqual(defaultLabel({ defaultAgent: 'auto', defaultModel: 'auto' }), 'Auto');
  assert.strictEqual(defaultLabel({ defaultAgent: 'free', defaultModel: 'auto' }), 'Free models');
  assert.strictEqual(defaultLabel({ defaultAgent: 'free', defaultModel: 'smart' }), 'Free models · smart');
  assert.strictEqual(defaultLabel({ defaultModel: 'deepseek-v4' }), 'deepseek-v4');
  assert.strictEqual(defaultLabel({}), '');
  assert.match(skipMessage({ ...FREE, model: 'smart' }), /^Skip setup\? New chats will use Free models · smart\. /);
  assert.strictEqual(skipMessage(FREE), 'Skip setup? New chats will use Auto. You can open it again from the account menu (bottom left) → Set up Akron again.');
  assert.match(skipMessage(CLAUDE), /^Skip setup\? New chats will use Claude Code · claude-sonnet-5-5\. /);
  assert.match(skipMessage({}), /New chats will use the model picked in the chat's model menu\./);
});

test('new chats start with the default once one was chosen; Settings can keep the last chat\'s model', async () => {
  const { newChatStartsFrom, NEW_CHAT_STARTS } = await esm();
  assert.strictEqual(newChatStartsFrom({}), 'last', 'no default yet: as before, the chat you were in');
  assert.strictEqual(newChatStartsFrom(null), 'last');
  assert.strictEqual(newChatStartsFrom({ defaultAgent: 'claude' }), 'default');
  assert.strictEqual(newChatStartsFrom({ defaultModel: 'deepseek-v4' }), 'default');
  assert.strictEqual(newChatStartsFrom({ defaultAgent: 'claude', newChatModel: 'last' }), 'last');
  assert.strictEqual(newChatStartsFrom({ newChatModel: 'default' }), 'default');
  assert.strictEqual(newChatStartsFrom({ defaultAgent: 'claude', newChatModel: 'junk' }), 'default');
  assert.deepStrictEqual(NEW_CHAT_STARTS.map((x) => x.id), ['default', 'last']);
});

test('wired: Make default in the model menu, the app saves it, new chats and Settings follow', () => {
  const menu = read('src', 'components', 'chat', 'ModelPickerPopover.jsx');
  assert.match(menu, /data-testid="mp-make-default"/);
  assert.match(menu, /new CustomEvent\('akron:makeDefault', \{ detail: \{ provider: \{ \.\.\.provider \} \} \}\)/);
  assert.match(menu, /isDefaultChoice\(provider, settings\) \? \(/, 'shows "Default" when the chat already uses it');
  assert.match(menu, /effectiveRoutingMode !== 'orchestrator' && /, 'not offered for an orchestrator team');
  const app = read('src', 'App.jsx');
  assert.match(app, /window\.addEventListener\('akron:makeDefault', mk\);/);
  assert.match(app, /const mk = \(e\) => \{ const p = e && e\.detail && e\.detail\.provider; if \(!p\) return; setProvider\(p\); const c = defaultChoiceFor\(p\); setSettings\(\(st\) => \(\{ \.\.\.st, \.\.\.c \}\)\);/);
  assert.match(app, /if \(newChatStartsFrom\(settingsRef\.current\) === 'last'\) \{ try \{ seedCfg = getSessionBundle/, 'a new chat copies the last chat only when asked to');
  assert.match(app, /if \(r\.tour\) openTutorial\('tour'\);\s*else \{[^}]*setTimeout\(\(\) => newChat\(\), 0\); \}/, 'Finish opens a fresh chat with the default agent');
  const sheet = read('src', 'components', 'firstrun', 'FirstRun.jsx');
  assert.match(sheet, /onClick=\{\(\) => \(confirmSkip \? skip\(\) : setConfirmSkip\(true\)\)\}>Set up later/, 'Set up later asks once');
  assert.match(sheet, /<span>\{skipMessage\(provider\)\}<\/span>/);
  assert.match(sheet, /setSettings\(\(s\) => \(\{ \.\.\.s, defaultModel: defaultChoiceFor\(next\)\.defaultModel \}\)\)/, 'the setup saves the model too');
  const card = read('src', 'components', 'firstrun', 'FirstRunSettings.jsx');
  assert.match(card, /aria-label="New chats start with"/);
  assert.match(card, /onClick=\{\(\) => setSettings\(\{ \.\.\.s, newChatModel: x\.id \}\)\}/);
  assert.match(card, /<strong>\{label \|\| 'Not chosen yet'\}<\/strong>/);
  const persist = read('src', 'utils', 'settingsPersistence.js');
  for (const k of ['defaultModel', 'newChatModel']) assert.ok(persist.includes(`  '${k}',`), `${k} is saved`);
  assert.match(read('src', 'utils', 'settingsReset.js'), /'defaultAgent', 'defaultModel', 'newChatModel'\]/);
});

test('the free router is the Free models tile by either name of this computer (scripted rounds 1.7.55)', async () => {
  const { defaultChoiceFor, currentAgentId, isDefaultChoice, defaultLabel } = await esm();
  for (const baseURL of ['http://localhost:3001/v1', 'http://127.0.0.1:3001/v1', 'http://127.0.0.1:31415/v1', ' http://LOCALHOST:3001/v1 ']) {
    assert.strictEqual(currentAgentId({ baseURL, model: 'auto' }), 'free', baseURL);
    const c = defaultChoiceFor({ baseURL, model: 'smart' });
    assert.deepStrictEqual(c, { defaultAgent: 'free', defaultModel: 'smart' });
    assert.strictEqual(defaultLabel(c), 'Free models · smart');
    assert.strictEqual(isDefaultChoice({ baseURL: 'http://localhost:3001/v1', model: 'smart' }, c), true);
  }
  for (const baseURL of ['http://127.0.0.1:30011/v1', 'https://evil.example/localhost:3001/v1', 'http://127.0.0.1:11434/v1']) {
    assert.strictEqual(currentAgentId({ baseURL }), '', baseURL);
  }
});
