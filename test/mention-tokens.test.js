'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// @-mention tokens (Cursor parity, 11 Dec 2026): the main process (electron/mention-tokens.js) and the
// renderer (src/utils/mentionTokens.mjs) read the same tokens from the same text; the composer's
// @ list (src/components/chat/mentionList.mjs) offers every kind.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const main = require('../electron/mention-tokens');

const load = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);

const SAMPLES = [
  'look at @src/components/ and @src/app.jsx please',
  '@git:diff what changed? also @git:log and @git:a1b2c3d4 and @git:branch:feature/x-1',
  'continue from @chat:k3x9ab12 with @docs:react hooks',
  '@web latest node release notes\nthen @rule:react-components.',
  'mail me at me@example.com, @Explore the repo, see @README.md.',
  'half typed @git: and @chat: and @docs: stay text; @git:nothex too',
  '@web',
  'dup @src/ @src/ @git:diff @git:diff',
];

test('main and renderer parse the same tokens', async () => {
  const r = await load('src/utils/mentionTokens.mjs');
  for (const s of SAMPLES) {
    const a = main.parseMentions(s).map(({ kind, sub, value, token }) => ({ kind, sub, value, token }));
    const b = r.parseMentions(s).map(({ kind, sub, value, token }) => ({ kind, sub, value, token }));
    assert.deepEqual(b, a, s);
  }
});

test('each kind is classified', () => {
  const kinds = (s) => main.parseMentions(s).map((m) => `${m.kind}${m.sub ? ':' + m.sub : ''}=${m.value}`);
  assert.deepEqual(kinds(SAMPLES[0]), ['folder=src/components/', 'file=src/app.jsx']);
  assert.deepEqual(kinds(SAMPLES[1]), ['git:diff=diff', 'git:log=log', 'git:commit=a1b2c3d4', 'git:branch=feature/x-1']);
  assert.deepEqual(kinds(SAMPLES[2]), ['chat=k3x9ab12', 'docs=react']);
  assert.deepEqual(kinds(SAMPLES[3]), ['web=', 'rule=react-components']);
  assert.deepEqual(kinds(SAMPLES[4]), ['agent=Explore', 'file=README.md'], 'an e-mail address is not a mention');
  assert.deepEqual(kinds(SAMPLES[5]), [], 'half-typed and malformed context tokens are plain text');
  assert.deepEqual(kinds(SAMPLES[7]), ['folder=src/', 'git:diff=diff'], 'duplicates count once');
});

test('@web takes the rest of its line; the whole message when nothing follows', () => {
  assert.equal(main.webQuery('@web latest node release notes\nthen more'), 'latest node release notes');
  assert.equal(main.webQuery('what is new in vite 7 @web'), 'what is new in vite 7');
  assert.equal(main.webQuery('@web bun 2 changes @src/ compare'), 'bun 2 changes');
  assert.equal(main.webQuery('no web here'), '');
  assert.ok(main.webQuery('@web ' + 'x '.repeat(400)).length <= 300);
  assert.equal(main.stripContextTokens('@git:diff explain @docs:react hooks in @src/'), 'explain hooks in @src/');
});

test('the renderer keeps the labels picked in the @ list for the sent chips', async () => {
  const r = await load('src/utils/mentionTokens.mjs');
  r.rememberMentionLabel('@chat:k3x9ab12', 'chat: Fix the login bug');
  const ms = r.mentionsForText('see @chat:k3x9ab12 and @git:diff and @Explore and @web now');
  assert.deepEqual(ms.map((m) => m.label), ['chat: Fix the login bug', 'git: working changes', 'web']);
  assert.ok(!ms.some((m) => m.kind === 'agent'), 'agents are not context chips');
  for (const k of ['folder', 'file', 'git', 'chat', 'docs', 'rule', 'web']) assert.ok(r.MENTION_ICONS[k], k + ' has an icon');
});

test('the @ list offers every kind and drills into git, chats, docs and rules', async () => {
  const L = await load('src/components/chat/mentionList.mjs');
  const root = L.buildMentionItems('', { agents: [{ name: 'Explore', description: 'Read-only search' }], files: [{ name: 'components/', path: 'src/components/', dir: true }, { name: 'app.jsx', path: 'src/app.jsx' }] });
  assert.deepEqual(root.slice(0, 5).map((i) => i.label), ['@web', '@git', '@chat', '@docs', '@rule']);
  assert.ok(root.find((i) => i.kind === 'folder' && i.insert === '@src/components/ '));
  assert.ok(root.find((i) => i.kind === 'file' && i.insert === '@src/app.jsx '));
  assert.ok(root.find((i) => i.kind === 'agent'));
  assert.ok(root.filter((i) => i.drill).every((i) => /:$/.test(i.insert)), 'kind rows insert their prefix and keep the list open');
  assert.deepEqual(L.buildMentionItems('gi', {}).map((i) => i.label), ['@git']);

  const git = { branch: 'main', changed: 3, commits: [{ sha: 'a1b2c3d', date: '2026-12-10', author: 'A', subject: 'Fix login' }], branches: ['feature/x'] };
  const g = L.buildMentionItems('git:', { git });
  assert.deepEqual(g.map((i) => i.insert), ['@git:diff ', '@git:log ', '@git:a1b2c3d ', '@git:branch:feature/x ']);
  assert.equal(g[0].badge, '3');
  assert.deepEqual(L.buildMentionItems('git:login', { git }).map((i) => i.insert), ['@git:a1b2c3d ']);
  assert.ok(L.buildMentionItems('git:', { git: null })[0].disabled, 'no repository: a hint row, not a dead list');

  const c = L.buildMentionItems('chat:', { chats: [{ convId: 'k3x9ab12', title: 'Fix the login bug', updatedAt: Date.now() }] });
  assert.equal(c[0].insert, '@chat:k3x9ab12 ');
  assert.equal(c[0].mentionLabel, 'chat: Fix the login bug');

  const d = L.buildMentionItems('docs:', { docs: [{ name: 'react', url: 'https://react.dev/reference/react', status: 'ready', pages: 40 }] });
  assert.equal(d[0].insert, '@docs:react ');
  assert.equal(d[d.length - 1].action, 'addDocs', '"+ Add docs" is always the last row');

  const rl = L.buildMentionItems('rule:', { rules: [{ name: 'react', rel: '.cursor/rules/react.mdc', description: 'React rules', type: 'auto' }] });
  assert.equal(rl[0].insert, '@rule:react ');
});

test('the composer uses the @ list, the Add docs dialog, and the message shows mention chips', () => {
  const fs = require('fs');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const bar = read('src/components/chat/InputBarView.jsx');
  assert.match(bar, /buildMentionItems\(mentionQuery,/);
  assert.match(bar, /listWorkspaceFiles\(cwd, mentionQuery, \{ dirs: true \}\)/);
  assert.match(bar, /if \(!item\.drill\) setMentionDismissed\(true\)/);
  assert.match(bar, /item\.action === 'addDocs'/);
  assert.match(bar, /<AddDocsDialog /);
  const app = read('src/App.jsx');
  assert.match(app, /mentions: mentionsForText\(text\)/);
  assert.match(app, /<MentionChips text=\{m\.content\} mentions=\{m\.mentions\}/);
  const pre = read('electron/preload.js');
  for (const ch of ['mentionGit', 'mentionChats', 'mentionRules', 'docsList', 'docsAdd', 'docsReindex', 'docsStop', 'docsRemove']) {
    assert.match(pre, new RegExp(`${ch}: \\(`), ch + ' in preload');
    assert.match(read('electron/ipc/ipc-mentions.js'), new RegExp(`'autobot:${ch}'`), ch + ' handled');
  }
  assert.match(read('electron/main.js'), /require\('\.\/ipc\/ipc-mentions'\)\(\{ ipcMain, cwdFor \}\)/);
});
