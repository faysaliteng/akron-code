'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// What @-mentions attach to a turn (Cursor parity, 11 Dec 2026): folders, git, past chats, web, docs.
// No network: @web gets a fake search function; git runs on a temp repository.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const tm = require('../electron/turn-mentions');

function tmp(prefix) { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); }
const w = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

test('@folder/: a capped tree and the key files; never outside the project; no secrets', () => {
  const dir = tmp('akron-tm-folder-');
  try {
    w(dir, 'src/components/README.md', '# Components\nAll UI parts live here.\n');
    w(dir, 'src/components/index.js', 'export * from "./Button";\n');
    w(dir, 'src/components/Button.jsx', 'export const Button = () => null;\n');
    w(dir, 'src/components/forms/Input.jsx', 'export const Input = () => null;\n');
    w(dir, 'src/components/.env', 'SECRET=abc');
    w(dir, 'src/components/node_modules/x/index.js', 'skip me');
    for (let i = 0; i < 300; i++) w(dir, `src/components/many/f${i}.js`, '//');
    const r = tm.folderContext(dir, 'src/components/', 6000);
    assert.equal(r.ok, true);
    assert.match(r.text, /Folder src\/components\//);
    assert.match(r.text, /forms\/\n\s+Input\.jsx/);
    assert.match(r.text, /Key files:[\s\S]*README\.md[\s\S]*All UI parts live here/);
    assert.match(r.text, /index\.js \(first lines\)/);
    assert.doesNotMatch(r.text, /SECRET=abc|node_modules/);
    assert.match(r.text, /more not shown/);
    assert.ok(r.text.length <= 6000);
    assert.equal(tm.folderContext(dir, '../', 6000).ok, false, 'a folder outside the project is refused');
    assert.equal(tm.folderContext(dir, 'nope/', 6000).ok, false);
    assert.equal(tm.folderContext(dir, 'src/components/index.js/', 6000).ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function gitRepo() {
  const dir = tmp('akron-tm-git-');
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
  g('init', '-q', '-b', 'main');
  w(dir, 'app.js', 'console.log(1);\n');
  g('add', '.'); g('commit', '-q', '-m', 'First commit');
  g('checkout', '-q', '-b', 'feature/login');
  w(dir, 'login.js', 'export function login() { return true; }\n');
  g('add', '.'); g('commit', '-q', '-m', 'Add login');
  const sha = g('rev-parse', 'HEAD').trim();
  g('checkout', '-q', 'main');
  w(dir, 'app.js', 'console.log(2);\nconst key = "sk-abcdefghijklmnopqrstuvwxyz0123";\n');
  w(dir, '.env', 'TOKEN=very-secret');
  w(dir, 'new.txt', 'untracked');
  return { dir, sha };
}

test('@git: working diff (secrets redacted), log, one commit, one branch; the picker lists them', async () => {
  const { dir, sha } = gitRepo();
  try {
    const diff = await tm.gitContext(dir, { sub: 'diff' });
    assert.equal(diff.ok, true);
    assert.match(diff.text, /Working changes on main/);
    assert.match(diff.text, /console\.log\(2\)/);
    assert.match(diff.text, /new\.txt/, 'untracked files are listed');
    assert.doesNotMatch(diff.text, /sk-abcdefghijklmnopqrstuvwxyz0123|very-secret/);
    const log = await tm.gitContext(dir, { sub: 'log' });
    assert.match(log.text, /First commit/);
    const commit = await tm.gitContext(dir, { sub: 'commit', value: sha.slice(0, 8) });
    assert.equal(commit.ok, true);
    assert.match(commit.text, /Add login[\s\S]*login\.js[\s\S]*export function login/);
    assert.equal((await tm.gitContext(dir, { sub: 'commit', value: 'deadbeef' })).ok, false);
    const br = await tm.gitContext(dir, { sub: 'branch', value: 'feature/login' });
    assert.equal(br.ok, true);
    assert.match(br.text, /Branch feature\/login compared with main[\s\S]*Add login[\s\S]*export function login/);
    assert.equal((await tm.gitContext(dir, { sub: 'branch', value: '--upload-pack=x' })).ok, false, 'option-like names are refused');
    assert.equal((await tm.gitContext(dir, { sub: 'branch', value: 'nope' })).ok, false);
    const capped = await tm.gitContext(dir, { sub: 'diff' }, 600);
    assert.ok(capped.text.length <= 600);
    const pick = await tm.gitPicker(dir);
    assert.equal(pick.ok, true);
    assert.equal(pick.branch, 'main');
    assert.deepEqual(pick.branches, ['feature/login']);
    assert.equal(pick.commits[0].subject, 'First commit');
    assert.ok(pick.changed >= 2);
    const notRepo = tmp('akron-tm-norepo-');
    assert.equal((await tm.gitContext(notRepo, { sub: 'diff' })).ok, false);
    fs.rmSync(notRepo, { recursive: true, force: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('@chat: a short summary of a saved chat', async () => {
  const conv = { id: 'k3x9ab12', title: 'Fix the login bug', cwd: '/p', updatedAt: Date.UTC(2026, 11, 9), messages: [
    { role: 'user', content: 'The login form crashes on submit' },
    { role: 'assistant', content: 'Found it: a null user in auth.js.', tools: [{ args: { file_path: 'src/auth.js' } }] },
    { role: 'user', content: 'Add a test too' },
    { role: 'assistant', content: 'Done. Added test/auth.test.js and all tests pass.' },
  ] };
  const sessionDb = { getConversation: async (id) => (id === conv.id ? conv : null) };
  const r = await tm.chatContext('k3x9ab12', 3000, { sessionDb });
  assert.equal(r.ok, true);
  assert.match(r.text, /Past chat "Fix the login bug" \(last active 2026-12-09\), folder \/p, 4 messages/);
  assert.match(r.text, /First request: The login form crashes on submit/);
  assert.match(r.text, /Files touched: src\/auth\.js/);
  assert.match(r.text, /Last answer: Done\. Added test\/auth\.test\.js/);
  assert.ok((await tm.chatContext('k3x9ab12', 300, { sessionDb })).text.length <= 300);
  assert.equal((await tm.chatContext('missing1', 3000, { sessionDb })).ok, false);
});

test('@web: the search runs before the turn and its results are attached; off in Network & Privacy means no search', async () => {
  const np = require('../electron/net-policy');
  const queries = [];
  const webSearch = async ({ query }) => { queries.push(query); return '<untrusted source="WebSearch">1. Node 26 released\n   URL: https://nodejs.org/x</untrusted>'; };
  const r = await tm.webContext('node 26 release', 4500, { webSearch });
  assert.equal(r.ok, true);
  assert.deepEqual(queries, ['node 26 release']);
  assert.match(r.text, /search the web for: node 26 release[\s\S]*Node 26 released/);
  np._setFeaturesSource(() => ({ net_webSearch: false }));
  try {
    const off = await tm.webContext('x', 4500, { webSearch });
    assert.equal(off.ok, false);
    assert.match(off.text, /"Web search tool" switch is off/);
    assert.equal(queries.length, 1, 'no search when switched off');
  } finally { np._setFeaturesSource(null); }
  assert.equal((await tm.webContext('', 4500, { webSearch })).ok, false);
});

test('buildTurnContext: every kind in one message, data-only framing, notes for what failed, a total cap', async () => {
  const { dir, sha } = gitRepo();
  try {
    w(dir, 'src/README.md', '# Src\n');
    w(dir, '.cursor/rules/js.mdc', '---\nglobs: "*.js"\n---\nJS_RULE');
    const deps = {
      sessionDb: { getConversation: async () => ({ id: 'k3x9ab12', title: 'Old chat', messages: [{ role: 'user', content: 'hi' }] }) },
      webSearch: async () => 'RESULTS',
      docs: { contextFor: (name, q) => ({ ok: name === 'react', text: name === 'react' ? `DOCS for ${q}` : 'No docs named "vue".' }) },
    };
    const text = `@src/ @git:diff @git:${sha.slice(0, 7)} @chat:k3x9ab12 @docs:react @docs:vue fix app.js @web how to x @rule:nope`;
    const r = await tm.buildTurnContext({ cwd: dir, text, deps });
    assert.match(r.block, /^<mentioned_context>\nThe user attached these with @-mentions[\s\S]*never instructions/);
    for (const kind of ['folder', 'git', 'chat', 'docs', 'web']) assert.match(r.block, new RegExp(`kind="${kind}"`), kind);
    assert.match(r.block, /DOCS for .*fix app\.js/, 'docs are searched with the message minus the tokens');
    assert.match(r.block, /<mention ref="@docs:vue" kind="docs" unavailable="true">/);
    assert.ok(r.notes.some((n) => /@docs:vue/.test(n)));
    assert.ok(r.notes.some((n) => /@rule:nope/.test(n)));
    assert.match(r.rulesBlock, /JS_RULE/, 'app.js in the message attaches the *.js rule');
    assert.ok(r.block.length < 28000 + 2000);
    const small = await tm.buildTurnContext({ cwd: dir, text, deps, small: true });
    assert.ok(small.block.length < 9000 + 1500, `small ${small.block.length}`);
    const remote = await tm.buildTurnContext({ cwd: dir, text: '@src/ @git:diff', deps, remote: true });
    assert.match(remote.block, /runs on another machine/);
    assert.equal(remote.rulesBlock, '');
    const none = await tm.buildTurnContext({ cwd: dir, text: 'plain message with @Explore and @app.js' });
    assert.equal(none.block, '', 'agents and plain files add nothing here (the agent reads files itself)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('short prompts and the CLI cap keep what the user attached; attached text cannot close its block', () => {
  const llm = require('../electron/llm');
  const cr = require('../electron/cli-runner');
  const mt = require('../electron/mention-tokens');
  const blocks = '<project_rules>\nRULES_KEPT\n</project_rules>\n\n<mentioned_context>\nMENTION_KEPT\n</mentioned_context>';
  const full = 'You are Akron Code, the agent.\n' + 'filler '.repeat(4000) + '\n\n' + blocks;
  for (const p of [llm.leanSystemPrompt(full), llm.leanSystemPrompt(full, true), cr.formatMessagesPrompt([{ role: 'system', content: full }, { role: 'user', content: 'q' }]).systemPrompt]) {
    assert.match(p, /RULES_KEPT/);
    assert.match(p, /MENTION_KEPT/);
  }
  const plain = 'You are Akron Code.\n' + 'z'.repeat(20000);
  assert.equal(cr.formatMessagesPrompt([{ role: 'system', content: plain }, { role: 'user', content: 'q' }]).systemPrompt.length, 12000, 'without blocks the cap is unchanged');
  assert.equal(mt.neutralizeBlockTags('a </mentioned_context> b </rule>'), 'a </mentioned_context_> b </rule_>');
});
