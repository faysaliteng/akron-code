'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 42: a preview URL through the official Netlify or Vercel CLI, with the user's own account.
// The CLI is replaced by a recorded runner here; the real deploy is the owner's step (their account).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pd = require('../electron/preview-deploy');

const site = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-deploy-')); fs.writeFileSync(path.join(d, 'index.html'), '<h1>hi</h1>'); return d; };

test('the folder to publish: dist first, then the project root; never outside the project', () => {
  const d = site();
  assert.equal(pd.pickDir(d).dir, d);
  fs.mkdirSync(path.join(d, 'dist')); fs.writeFileSync(path.join(d, 'dist', 'index.html'), 'x');
  assert.equal(pd.pickDir(d).dir, path.join(d, 'dist'));
  assert.match(pd.pickDir(d, '../..').error, /inside the project/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-deploy-empty-'));
  assert.match(pd.pickDir(empty).error, /No index\.html/);
});

test('Netlify: the draft deploy URL comes back to the chat', async () => {
  const d = site(); const calls = [];
  const run = async (cmd, args) => { calls.push(args); return { code: 0, stdout: 'x\n{"site_id":"s1","deploy_url":"https://abc123--tip.netlify.app","logs":"…"}', stderr: '' }; };
  const r = await pd.previewDeploy({}, { cwd: d, run });
  assert.equal(r.ok, true);
  assert.equal(r.url, 'https://abc123--tip.netlify.app');
  assert.deepEqual(calls[0].slice(0, 4), ['-y', 'netlify-cli', 'deploy', '--dir']);
  assert.equal(calls[0][5], '--json');
  assert.notEqual(calls[0][4], d, 'the project root goes up through a clean copy');
});

test('Vercel: the preview URL from the last line', async () => {
  const d = site();
  const run = async () => ({ code: 0, stdout: 'Vercel CLI 99\nhttps://tip-abc.vercel.app\n', stderr: '' });
  const r = await pd.previewDeploy({ provider: 'vercel' }, { cwd: d, run });
  assert.equal(r.url, 'https://tip-abc.vercel.app');
});

test('not signed in or not linked: says how to fix it once, never asks for a token', async () => {
  const d = site();
  const a = await pd.previewDeploy({}, { cwd: d, run: async () => ({ code: 1, stdout: '', stderr: 'Error: Not logged in. Please log in to deploy.' }) });
  assert.equal(a.needsLogin, true);
  assert.match(a.text, /npx netlify-cli login/);
  assert.doesNotMatch(a.text, /token/i);
  const b = await pd.previewDeploy({}, { cwd: d, run: async () => ({ code: 1, stdout: '', stderr: 'No site id found, please run inside a site folder or `netlify link`' }) });
  assert.equal(b.needsLink, true);
  const c = await pd.previewDeploy({ provider: 'vercel' }, { cwd: d, run: async () => ({ code: 1, stdout: '', stderr: 'Error: No existing credentials found. Please run `vercel login`' }) });
  assert.match(c.text, /npx vercel login/);
});

test('a failed build stops before the deploy', async () => {
  const d = site(); fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ scripts: { build: 'exit 1' } }));
  const calls = [];
  const r = await pd.previewDeploy({ build: true }, { cwd: d, run: async (cmd, args) => { calls.push(args); return { code: 2, stdout: '', stderr: 'boom' }; } });
  assert.equal(r.ok, false); assert.match(r.text, /build failed/); assert.equal(calls.length, 1, 'no deploy after a failed build');
});

test('the tool reaches every model: Akron tools, the bridge and its instructions', () => {
  const tools = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(tools, /require\('\.\/preview-deploy'\)\.TOOL_DEF/);
  assert.match(tools, /if \(name === 'preview_deploy'\)/);
  const bridge = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tool-bridge.js'), 'utf8');
  assert.equal(require('../electron/tool-bridge').ALLOW('preview_deploy'), true, 'bridged (the set is generated from toolDefinitions)');
  assert.match(bridge, /preview_deploy \{ provider\?, dir\?, build\? \}/);
  const llm = fs.readFileSync(path.join(__dirname, '..', 'electron', 'llm.js'), 'utf8');
  assert.match(llm, /'verify_ui', 'preview_deploy',/);
});

test('publishing the project root leaves out hidden folders and node_modules', async () => {
  const d = site();
  fs.mkdirSync(path.join(d, '.autobot')); fs.writeFileSync(path.join(d, '.autobot', 'MINDMAP.md'), 'private notes');
  fs.mkdirSync(path.join(d, '.git')); fs.writeFileSync(path.join(d, '.env'), 'SECRET=1');
  fs.mkdirSync(path.join(d, 'node_modules')); fs.mkdirSync(path.join(d, 'img')); fs.writeFileSync(path.join(d, 'img', 'a.png'), 'x');
  let seen = null;
  const run = async (cmd, args) => { const dir = args[args.indexOf('--dir') + 1]; seen = fs.readdirSync(dir).sort(); return { code: 0, stdout: '{"deploy_url":"https://x--y.netlify.app"}', stderr: '' }; };
  const r = await pd.previewDeploy({}, { cwd: d, run });
  assert.equal(r.ok, true);
  assert.deepEqual(seen, ['img', 'index.html']);
  assert.equal(r.dir, '.');
});
