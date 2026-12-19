'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Its own data folder (the runner shares one sealed home across files): set before any electron module loads.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-linear-e2e-home-'));
process.on('exit', () => { try { require('fs').rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); } catch (_) {} });
// Linear "assign to Akron" end to end (1.8.1 test round, docs/test-rounds/keys-integrations-1.8.1-slack-linear.md):
// a fake Linear GraphQL server, the real Linear client and agent with the real settings store (keys in the
// secret store), the real git steps on a temp repository whose origin pushes to a local bare remote, the real
// pull request call (git-accounts.createPullRequest) against a fake GitHub API, Akron's real agent loop against
// the mock model (which edits a file), and the real local event server for the signed webhook. Checks: the
// first poll only records what is assigned; a new assignment runs once in a worktree on akron/<id>; started,
// progress and result comments; the branch reaches the remote and the pull request is opened against main;
// polling and the webhook never start two runs for one assignment (regression: a late webhook delivery after
// the poll's run had finished started a second run); signature and age checks; keys never logged.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const la = require('../electron/linear-agent');
const ev = require('../electron/event-triggers');
const secretstore = require('../electron/secretstore');
const { startMockModel, makeRunner } = require('./helpers/mock-agent-runner');

const API_KEY = 'lin_api_e2eKeyValue0123456789';
const WH_SECRET = 'lin_wh_e2eSecretValue0123456789';
const GH_TOKEN = 'ghp_e2eGithubTokenValue0123456789';
const AKRON = 'user-akron-0001';
const TEAM = { id: 'team-eng-0001', key: 'ENG', name: 'Engineering' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => crypto.randomUUID();
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
const sign = (raw) => crypto.createHmac('sha256', WH_SECRET).update(raw).digest('hex');

async function listen(server) { await new Promise((r) => server.listen(0, '127.0.0.1', r)); return server.address().port; }
const closeServer = (s) => new Promise((r) => { s.close(() => r()); if (s.closeAllConnections) s.closeAllConnections(); });
function readJson(req) { return new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { try { resolve(JSON.parse(b)); } catch (_) { resolve(null); } }); }); }

/** Fake Linear GraphQL: issues assigned to a user, comments. */
function fakeLinear() {
  const issues = new Map();
  const comments = [];
  const auths = new Set();
  const server = http.createServer(async (req, res) => {
    const body = await readJson(req);
    auths.add(req.headers.authorization || '');
    const send = (data) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.headers.authorization !== API_KEY) { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ errors: [{ message: 'Authentication required' }] })); return; }
    const q = String(body && body.query || '');
    const v = (body && body.variables) || {};
    if (/commentCreate/.test(q)) {
      comments.push({ issueId: v.input.issueId, body: v.input.body });
      send({ data: { commentCreate: { success: true, comment: { id: uuid(), url: 'https://linear.example.com/c' } } } });
      return;
    }
    if (/issues\(/.test(q) && /assignee/.test(q)) {
      const nodes = [...issues.values()].filter((i) => i.assignee && i.assignee.id === v.uid && !['completed', 'canceled'].includes(i.state.type));
      send({ data: { issues: { nodes } } });
      return;
    }
    send({ errors: [{ message: 'unexpected query in fake: ' + q.slice(0, 60) }] });
  });
  const mkIssue = (n, { description = 'Please write a file for this fix.', assignee = null } = {}) => {
    const i = { id: uuid(), identifier: `ENG-${n}`, title: `Issue ${n}`, description, url: `https://linear.example.com/eng-${n}`, priority: 0, updatedAt: new Date().toISOString(), createdAt: new Date().toISOString(), state: { id: 's1', name: 'Todo', type: 'unstarted' }, assignee, team: TEAM, project: null };
    issues.set(i.id, i);
    return i;
  };
  const assign = (i, uid) => { i.assignee = uid ? { id: uid, name: uid } : null; i.updatedAt = new Date().toISOString(); };
  return { server, issues, comments, auths, mkIssue, assign };
}

/** Fake GitHub (Enterprise-shaped host ghe.test): repo info and pull requests. */
function fakeGithub(bare) {
  const pulls = [];
  const server = http.createServer(async (req, res) => {
    const body = await readJson(req);
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.headers.authorization !== `Bearer ${GH_TOKEN}`) { send(401, { message: 'Bad credentials' }); return; }
    if (req.method === 'GET' && req.url === '/api/v3/repos/alice/demo') { send(200, { full_name: 'alice/demo', default_branch: 'main' }); return; }
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && u.pathname === '/api/v3/repos/alice/demo/pulls') {
      const head = String(u.searchParams.get('head') || '').replace(/^alice:/, '');
      send(200, pulls.map((p, i) => ({ number: i + 1, title: p.title, html_url: `https://ghe.test/alice/demo/pull/${i + 1}`, head: { ref: p.head, sha: p.sha }, draft: false })).filter((p) => p.head.ref === head));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/v3/repos/alice/demo/pulls') {
      if (pulls.some((p) => p.head === body.head)) { send(422, { message: 'Validation Failed', errors: [{ resource: 'PullRequest', code: 'custom', message: `A pull request already exists for alice:${body.head}.` }] }); return; }
      // The branch must already be on the remote when the pull request is opened.
      let onRemote = '';
      try { onRemote = execFileSync('git', ['rev-parse', `refs/heads/${body.head}`], { cwd: bare, encoding: 'utf8' }).trim(); } catch (_) {}
      if (!onRemote) { send(422, { message: 'Validation Failed', errors: [{ message: `No commits between main and ${body.head}` }] }); return; }
      pulls.push({ ...body, sha: onRemote });
      send(201, { number: pulls.length, html_url: `https://ghe.test/alice/demo/pull/${pulls.length}` });
      return;
    }
    send(404, { message: 'Not Found' });
  });
  return { server, pulls };
}

async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(25); }
}

test('Linear end to end: poll and webhook assignments run once, comment, push and open a pull request', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-linear-e2e-')));
  const dataDir = process.env.AUTOBOT_HOME; // the real settings store and secret store, in the sealed home
  const bare = path.join(root, 'remote.git');
  const repo = path.join(root, 'demo');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(root, 'init', '-q', '-b', 'main', repo);
  fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', 'https://ghe.test/alice/demo.git');
  git(repo, 'config', `url.${bare}.pushInsteadOf`, 'https://ghe.test/alice/demo.git'); // pushes land in the local bare remote
  git(repo, 'push', '-q', 'origin', 'main');

  const mockModel = await startMockModel();
  const linear = fakeLinear();
  const linPort = await listen(linear.server);
  const gh = fakeGithub(bare);
  const ghPort = await listen(gh.server);
  process.env.AKRON_LINEAR_API_URL = `http://127.0.0.1:${linPort}/graphql`;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => realFetch(String(url).startsWith('https://ghe.test/api/v3') ? String(url).replace('https://ghe.test', `http://127.0.0.1:${ghPort}`) : url, opts);
  secretstore.set('git.accounts', JSON.stringify([{ host: 'ghe.test', kind: 'github', token: GH_TOKEN, username: 'x-access-token', login: 'akron-bot' }]));

  const logLines = [];
  const origConsole = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(origConsole)) console[k] = (...a) => { logLines.push(a.map(String).join(' ')); };
  const runs = [];
  const pub = la.saveConfig({ enabled: true, apiKey: API_KEY, webhookSecret: WH_SECRET, akronUserId: AKRON, akronUserName: 'Akron', pollSeconds: 60, repos: [{ teamKey: 'ENG', cwd: repo }] }, { dataDir });
  assert.ok(!JSON.stringify(pub).includes(API_KEY) && !JSON.stringify(pub).includes(WH_SECRET), 'Settings sees masked secrets');
  assert.ok(!fs.readFileSync(path.join(dataDir, la.CONFIG_FILE), 'utf8').includes(API_KEY), 'linear.json never holds the key');
  const agent = la.createLinearAgent({ dataDir, getRunner: () => makeRunner(mockModel.baseURL, { calls: runs }), progressEveryMs: 0, worktreesDir: path.join(root, 'worktrees'), log: (...a) => logLines.push(a.map(String).join(' ')) });
  const et = ev.createEventTriggers({ scheduler: { list: () => [], runNow: async () => ({ ok: false }) }, linear: agent, dataDir: path.join(root, 'events') });
  const evSrv = http.createServer(et.handle);
  const evPort = await listen(evSrv);
  t.after(async () => {
    Object.assign(console, origConsole);
    globalThis.fetch = realFetch;
    delete process.env.AKRON_LINEAR_API_URL;
    agent.stop();
    await closeServer(evSrv);
    await closeServer(linear.server);
    await closeServer(gh.server);
    await mockModel.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // First poll: an issue already assigned before Akron was set up is only recorded.
  const old = linear.mkIssue(1, { assignee: { id: AKRON, name: 'Akron' } });
  assert.deepEqual(await agent.pollOnce({ force: true }), { baseline: 1 });
  assert.equal(runs.length, 0);

  // A new assignment found by polling: one run.
  const i2 = linear.mkIssue(2);
  linear.assign(i2, AKRON);
  const p1 = await agent.pollOnce({ force: true });
  assert.deepEqual(p1.started, ['ENG-2']);
  assert.equal((await agent.pollOnce({ force: true })).started.length, 0, 'a poll while it runs starts nothing');
  await agent.idle();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].trigger, 'linear');
  assert.equal(path.basename(runs[0].cwd), 'eng-2', 'the run works in its own worktree');

  const c2 = linear.comments.filter((c) => c.issueId === i2.id).map((c) => c.body);
  assert.match(c2[0], /picked this up and is working on it in demo on the branch akron\/eng-2/);
  assert.ok(c2.some((b) => /^Progress: Running Write/.test(b)), 'a progress comment: ' + JSON.stringify(c2));
  const final2 = c2[c2.length - 1];
  assert.match(final2, /^Akron finished:/);
  assert.match(final2, /Pull request: https:\/\/ghe\.test\/alice\/demo\/pull\/1/);
  assert.equal(gh.pulls.length, 1);
  assert.equal(gh.pulls[0].head, 'akron/eng-2');
  assert.equal(gh.pulls[0].base, 'main');
  assert.match(gh.pulls[0].title, /^ENG-2: Issue 2/);
  assert.match(gh.pulls[0].body, /Resolves ENG-2/);
  assert.equal(execFileSync('git', ['show', 'akron/eng-2:mock-llm-main.txt'], { cwd: bare, encoding: 'utf8' }), 'written by the mock model server\n', 'the mock model\'s edit is on the remote branch');
  assert.equal(fs.existsSync(path.join(root, 'worktrees', 'eng-2')), false, 'the worktree is removed once its work is in a pull request');
  assert.equal(git(repo, 'status', '--porcelain'), '', 'the user\'s checkout is untouched');
  assert.equal(agent.status().runs[0].status, 'done');
  assert.equal((await agent.pollOnce({ force: true })).started.length, 0, 'still assigned: no second run');

  // Regression: Linear's webhook for the same assignment arrives after the poll's run finished.
  const hook = (body, headers = {}) => new Promise((resolve, reject) => {
    const raw = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: evPort, path: '/hooks/linear', method: 'POST', headers: { 'content-type': 'application/json', 'linear-signature': sign(raw), 'content-length': raw.length, ...headers } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b || '{}') }));
    });
    req.on('error', reject);
    req.end(raw);
  });
  const whFor = (issue, extra = {}) => ({ action: 'update', type: 'Issue', data: { id: issue.id, identifier: issue.identifier, title: issue.title, description: issue.description, url: issue.url, teamId: TEAM.id, team: TEAM, assigneeId: AKRON, updatedAt: issue.updatedAt }, updatedFrom: { assigneeId: null }, webhookTimestamp: Date.now(), ...extra });
  const late = await hook(whFor(i2), { 'linear-delivery': 'del-late-2' });
  assert.equal(late.status, 200);
  assert.equal(late.json.ignored, 'already handled');
  await agent.idle();
  assert.equal(runs.length, 1, 'never two runs for one assignment');

  // The webhook path: wrong signature and stale deliveries refused, a fresh assignment runs once.
  const i3 = linear.mkIssue(3);
  linear.assign(i3, AKRON);
  assert.equal((await hook(whFor(i3), { 'linear-signature': '0'.repeat(64), 'linear-delivery': 'bad' })).status, 404);
  assert.equal((await hook(whFor(i3, { webhookTimestamp: Date.now() - 5 * 60 * 1000 }), { 'linear-delivery': 'stale' })).status, 400);
  const w3 = await hook(whFor(i3), { 'linear-delivery': 'del-3' });
  assert.equal(w3.status, 202, JSON.stringify(w3.json));
  assert.equal((await hook(whFor(i3), { 'linear-delivery': 'del-3' })).json.ignored, 'duplicate');
  const second = (await hook(whFor(i3), { 'linear-delivery': 'del-3b' })).json;
  assert.ok(second.ignored === 'already handled' || second.started === false, 'a second delivery while it runs starts nothing: ' + JSON.stringify(second));
  assert.equal((await agent.pollOnce({ force: true })).started.length, 0, 'the poll does not start it again');
  await agent.idle();
  assert.equal(runs.length, 2);
  await until(() => gh.pulls.length === 2);
  assert.equal(gh.pulls[1].head, 'akron/eng-3');
  assert.equal((await agent.pollOnce({ force: true })).started.length, 0);

  // Unassigned, then assigned again: a new run on the same branch, whose open pull request is updated and
  // named (regression: "the pull request could not be opened: A pull request already exists").
  linear.assign(i3, 'someone-else');
  assert.equal((await hook({ ...whFor(i3, { updatedFrom: { assigneeId: AKRON } }), data: { ...whFor(i3).data, assigneeId: 'someone-else' } }, { 'linear-delivery': 'del-3-un' })).json.unassigned, true);
  await sleep(5);
  linear.assign(i3, AKRON);
  const again = await hook(whFor(i3), { 'linear-delivery': 'del-3-again' });
  assert.equal(again.status, 202, JSON.stringify(again.json));
  await agent.idle();
  assert.equal(runs.length, 3);
  const last3 = linear.comments.filter((c) => c.issueId === i3.id).map((c) => c.body).pop();
  assert.match(last3, /Pull request: https:\/\/ghe\.test\/alice\/demo\/pull\/2 \(the branch's open pull request, now updated\)/);
  assert.equal(gh.pulls.length, 2, 'no second pull request for the branch');
  assert.equal(agent.status().runs[0].status, 'done');

  // An issue in a team with no linked repository: said on the issue, nothing runs.
  const other = { ...linear.mkIssue(4), team: { id: 'team-ops', key: 'OPS', name: 'Ops' }, identifier: 'OPS-4' };
  linear.issues.set(other.id, other);
  linear.assign(other, AKRON);
  await agent.pollOnce({ force: true });
  await agent.idle();
  assert.equal(runs.length, 3);
  assert.match(linear.comments.filter((c) => c.issueId === other.id).map((c) => c.body).join('\n'), /no repository is linked to OPS/);
  assert.ok(!linear.comments.some((c) => c.issueId === old.id), 'the baseline issue never got a comment');

  // Keys: Linear saw the key on every call; nothing logged, commented or stored in plain files holds a key.
  assert.deepEqual([...linear.auths], [API_KEY]);
  const plain = ['linear.json', la.STATE_FILE].map((f) => { try { return fs.readFileSync(path.join(dataDir, f), 'utf8'); } catch (_) { return ''; } }).join('\n');
  const everything = [logLines.join('\n'), linear.comments.map((c) => c.body).join('\n'), JSON.stringify(gh.pulls), plain].join('\n');
  for (const secret of [API_KEY, WH_SECRET, GH_TOKEN]) assert.ok(!everything.includes(secret), 'a secret leaked into logs, comments or plain files');
});
