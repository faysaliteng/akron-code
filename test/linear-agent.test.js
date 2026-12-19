'use strict';
require('./helpers/seal-home');
// Linear: the GraphQL client (create / update / comment), the Linear tool, the settings with masked
// secrets, and "assign to Akron" (poll + webhook → run → comments → pull request), all against a fake
// Linear server, a fake runner and fake git steps. One test drives the real git steps on a temp repo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const sf = require('../electron/secret-fields');
const memStore = () => {
  const m = new Map();
  return { get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => { m.set(k, v); }, del: (k) => { m.delete(k); }, has: (k) => m.has(k), _m: m };
};
const secrets = memStore();
sf._setStoreForTest(secrets);

const lin = require('../electron/linear-api');
const la = require('../electron/linear-agent');

const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const KEY = 'lin_api_' + 'x'.repeat(30) + 'wxyz';
const AKRON = '11111111-1111-4111-8111-111111111111';

/** A fake Linear GraphQL server: records every request and answers by operation. */
function fakeLinear() {
  const calls = [];
  const issues = new Map();
  let comments = [];
  let assigned = [];
  const team = { id: '22222222-2222-4222-8222-222222222222', key: 'ENG', name: 'Engineering' };
  const mkIssue = (n, extra = {}) => ({ id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, identifier: `ENG-${n}`, title: `Issue ${n}`, description: `Fix thing ${n}`, url: `https://linear.app/x/issue/ENG-${n}`, priority: 0, updatedAt: '', createdAt: '', state: { id: 's1', name: 'Todo', type: 'unstarted' }, assignee: null, team, project: null, comments: { nodes: [] }, ...extra });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const j = JSON.parse(body || '{}');
      calls.push({ auth: req.headers.authorization, query: j.query, variables: j.variables || {} });
      const q = String(j.query || '');
      const v = j.variables || {};
      const send = (data, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (req.headers.authorization !== KEY) return send({ errors: [{ message: 'Authentication required, not authenticated' }] }, 401);
      if (q.includes('viewer')) return send({ data: { viewer: { id: 'me', name: 'Owner', email: 'o@example.test' } } });
      if (q.includes('teams(')) return send({ data: { teams: { nodes: [team] } } });
      if (q.includes('users(')) return send({ data: { users: { nodes: [{ id: AKRON, name: 'akron', displayName: 'Akron', active: true }] } } });
      if (q.includes('issueCreate')) {
        const i = mkIssue(100 + issues.size, { title: v.input.title, description: v.input.description || '' });
        issues.set(i.id, i);
        return send({ data: { issueCreate: { success: true, issue: i } } });
      }
      if (q.includes('issueUpdate')) {
        const i = [...issues.values()].find((x) => x.id === v.id);
        if (!i) return send({ errors: [{ message: 'Entity not found' }] });
        Object.assign(i, v.input.title ? { title: v.input.title } : {}, v.input.assigneeId ? { assignee: { id: v.input.assigneeId, name: 'Akron' } } : {});
        return send({ data: { issueUpdate: { success: true, issue: i } } });
      }
      if (q.includes('commentCreate')) {
        comments.push({ issueId: v.input.issueId, body: v.input.body });
        return send({ data: { commentCreate: { success: true, comment: { id: 'c' + comments.length, url: 'https://linear.app/c' } } } });
      }
      if (q.includes('searchIssues')) return send({ data: { searchIssues: { nodes: [...issues.values()].filter((i) => i.title.includes(v.term)) } } });
      if (q.includes('issue(id')) {
        const i = [...issues.values()].find((x) => x.id === v.id || x.identifier === v.id);
        return send({ data: { issue: i || null } });
      }
      if (q.includes('filter: { assignee')) return send({ data: { issues: { nodes: assigned.filter((i) => v.uid === AKRON) } } });
      if (q.includes('issues(')) return send({ data: { issues: { nodes: [...issues.values()] } } });
      send({ errors: [{ message: 'unknown query' }] });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}/graphql`,
    calls, issues, mkIssue,
    get comments() { return comments; },
    clearComments() { comments = []; },
    setAssigned(list) { assigned = list; for (const i of list) issues.set(i.id, i); },
    close: () => new Promise((r) => server.close(r)),
  })));
}

test('linear-api: create, update, comment, search and get go through GraphQL variables with the key', async () => {
  const f = await fakeLinear();
  try {
    const c = lin.createLinearClient({ apiKey: KEY, endpoint: f.url });
    const created = await c.createIssue({ team: 'eng', title: 'Add "quotes" safely', description: 'body' });
    assert.equal(created.identifier, 'ENG-100');
    const createCall = f.calls.find((x) => x.query.includes('issueCreate'));
    assert.equal(createCall.variables.input.title, 'Add "quotes" safely', 'the title travels as a variable');
    assert.equal(createCall.variables.input.teamId, '22222222-2222-4222-8222-222222222222', 'the team key resolves to its id');
    assert.ok(!createCall.query.includes('quotes'), 'no value is spliced into the query');

    const updated = await c.updateIssue('ENG-100', { title: 'New title', priority: 9 });
    assert.equal(updated.title, 'New title');
    const upd = f.calls.find((x) => x.query.includes('issueUpdate'));
    assert.equal(upd.variables.id, created.id, 'the identifier resolves to the issue id');
    assert.equal(upd.variables.input.priority, undefined, 'an out-of-range priority is dropped');

    await c.createComment('ENG-100', 'Looks good');
    assert.deepEqual(f.comments, [{ issueId: created.id, body: 'Looks good' }]);

    assert.equal((await c.searchIssues('New')).length, 1);
    assert.equal((await c.getIssue('ENG-100')).id, created.id);
    await assert.rejects(c.createComment('ENG-100', '  '), /needs some text/);
    await assert.rejects(c.updateIssue('ENG-100', {}), /Nothing to change/);
    await assert.rejects(lin.createLinearClient({ apiKey: 'wrong', endpoint: f.url }).viewer(), (e) => e.code === 'auth');
    await assert.rejects(lin.createLinearClient({ apiKey: '' }).viewer(), (e) => e.code === 'no_key');
  } finally { await f.close(); }
});

test('linear-api: auth header for personal keys and OAuth tokens', () => {
  assert.equal(lin.authHeader('lin_api_abc'), 'lin_api_abc');
  assert.equal(lin.authHeader('lin_oauth_abc'), 'Bearer lin_oauth_abc');
  assert.equal(lin.authHeader('Bearer t'), 'Bearer t');
});

test('settings: the key and webhook secret go to the secret store, come back masked, and a masked value keeps them', () => {
  const dataDir = tmpDir('akron-linear-cfg-');
  const pub = la.saveConfig({ apiKey: KEY, webhookSecret: 'whsec_' + 'y'.repeat(20), akronUserId: AKRON, enabled: true, pollSeconds: 5, repos: [{ teamKey: 'ENG', cwd: '/r' }, { cwd: '' }] }, { dataDir });
  assert.equal(pub.apiKey, '••••wxyz');
  assert.ok(pub.hasApiKey && pub.hasWebhookSecret);
  assert.equal(pub.pollSeconds, 60, 'polling is at least once a minute');
  assert.equal(pub.repos.length, 1, 'a row without a folder is dropped');
  const onDisk = fs.readFileSync(path.join(dataDir, 'linear.json'), 'utf8');
  assert.ok(!onDisk.includes(KEY) && !onDisk.includes('whsec_'), 'no secret in linear.json');
  // A masked value sent back means unchanged.
  la.saveConfig({ apiKey: pub.apiKey, webhookSecret: pub.webhookSecret, enabled: false }, { dataDir });
  const full = la.loadConfig({ dataDir });
  assert.equal(full.apiKey, KEY);
  assert.equal(full.enabled, false);
  // An empty value clears it.
  la.saveConfig({ apiKey: '' }, { dataDir });
  assert.equal(la.loadConfig({ dataDir }).apiKey, '');
  assert.ok(la.loadConfig({ dataDir }).webhookSecret.startsWith('whsec_'));
});

test('matchRepo: project row, then team row, then the catch-all row', () => {
  const cfg = { repos: [{ cwd: '/any' }, { teamKey: 'eng', cwd: '/eng' }, { projectId: 'p1', cwd: '/proj' }] };
  assert.equal(la.matchRepo(cfg, { team: { key: 'ENG' }, project: { id: 'p1' } }).cwd, '/proj');
  assert.equal(la.matchRepo(cfg, { team: { key: 'ENG' }, project: { id: 'p2' } }).cwd, '/eng');
  assert.equal(la.matchRepo(cfg, { team: { key: 'OPS' } }).cwd, '/any');
  assert.equal(la.matchRepo({ repos: [{ teamKey: 'ENG', cwd: '/eng' }] }, { team: { key: 'OPS' } }), null);
});

function fakeGit({ commits = 1, prOk = true } = {}) {
  const log = [];
  return {
    log,
    async prepare(cwd, { branch, dir }) { log.push(['prepare', cwd, branch]); return { cwd: dir, isGit: true, worktree: true, root: cwd, branch, baseSha: 'base' }; },
    async finish(ws, { message }) { log.push(['finish', message]); return { commits }; },
    async openPr(cwd, { title, body }) { log.push(['openPr', title, body]); return prOk ? { ok: true, url: 'https://github.com/o/r/pull/7' } : { ok: false, error: 'Sign in to github.com' }; },
    async cleanup(ws, o) { log.push(['cleanup', Boolean(o && o.dropBranch)]); },
  };
}

function makeAgent(f, { dataDir, repoDir, git = fakeGit(), runner, cfgPatch = {}, ...rest } = {}) {
  const cfg = la.normalize({ enabled: true, apiKey: KEY, akronUserId: AKRON, akronUserName: 'Akron', webhookSecret: 'whsec_test_secret', repos: [{ teamKey: 'ENG', cwd: repoDir }], ...cfgPatch });
  const runs = [];
  const agent = la.createLinearAgent({
    dataDir,
    getConfig: () => cfg,
    clientFor: (c) => lin.createLinearClient({ apiKey: c.apiKey, endpoint: f.url }),
    getRunner: () => runner || (async (ctx) => { runs.push(ctx); ctx.onProgress('Reading the code'); ctx.onProgress('Editing src/a.js'); return { output: 'Fixed the thing in src/a.js.', convId: 'sched_x' }; }),
    gitOps: git,
    progressEveryMs: 0,
    ...rest,
  });
  return { agent, runs, git, cfg };
}

test('assign to Akron by polling: baseline first, a new assignment runs once, comments and a pull request follow', async () => {
  const f = await fakeLinear();
  const dataDir = tmpDir('akron-linear-poll-');
  const repoDir = tmpDir('akron-linear-repo-');
  try {
    const { agent, runs, git } = makeAgent(f, { dataDir, repoDir });
    f.setAssigned([f.mkIssue(1)]);
    assert.deepEqual(await agent.pollOnce({ force: true }), { baseline: 1 }, 'what is already assigned never starts a run');
    assert.equal(runs.length, 0);

    f.setAssigned([f.mkIssue(1), f.mkIssue(2)]);
    const r = await agent.pollOnce({ force: true });
    assert.deepEqual(r.started, ['ENG-2']);
    await agent.idle();
    assert.equal(runs.length, 1);
    assert.equal(runs[0].trigger, 'linear');
    assert.match(runs[0].task.prompt, /\[Issue ENG-2\] Issue 2/);
    assert.match(runs[0].task.prompt, /Fix thing 2/);
    assert.equal(runs[0].task.cwd, path.join(dataDir, 'linear-worktrees', 'eng-2'));
    assert.deepEqual(git.log[0], ['prepare', repoDir, 'akron/eng-2']);
    const bodies = f.comments.map((c) => c.body);
    assert.match(bodies[0], /picked this up/);
    assert.ok(bodies.some((b) => b === 'Progress: Reading the code'), 'progress is posted');
    const last = bodies[bodies.length - 1];
    assert.match(last, /Fixed the thing in src\/a\.js/);
    assert.match(last, /Pull request: https:\/\/github.com\/o\/r\/pull\/7/);
    const pr = git.log.find((x) => x[0] === 'openPr');
    assert.equal(pr[1], 'ENG-2: Issue 2');
    assert.match(pr[2], /Resolves ENG-2/);
    assert.deepEqual(git.log[git.log.length - 1], ['cleanup', false], 'the worktree goes once the pull request is open');
    const st = agent.status();
    assert.equal(st.runs[0].status, 'done');
    assert.equal(st.runs[0].prUrl, 'https://github.com/o/r/pull/7');

    // Still assigned: no second run.
    const again = await agent.pollOnce({ force: true });
    assert.deepEqual(again.started, []);
    assert.equal(runs.length, 1);

    // Unassigned, then assigned again: a new run.
    f.setAssigned([f.mkIssue(1)]);
    await agent.pollOnce({ force: true });
    f.setAssigned([f.mkIssue(1), f.mkIssue(2)]);
    assert.deepEqual((await agent.pollOnce({ force: true })).started, ['ENG-2']);
    await agent.idle();
    assert.equal(runs.length, 2);
  } finally { await f.close(); }
});

test('a run already going is never started twice, and a restart marks it interrupted', async () => {
  const f = await fakeLinear();
  const dataDir = tmpDir('akron-linear-dup-');
  const repoDir = tmpDir('akron-linear-repo-');
  try {
    let release;
    const gate = new Promise((r) => { release = r; });
    const { agent } = makeAgent(f, { dataDir, repoDir, runner: async () => { await gate; return { output: 'ok' }; } });
    const issue = f.mkIssue(5);
    assert.equal(agent.startForIssue(issue).started, true);
    assert.deepEqual(agent.startForIssue(issue), { started: false, reason: 'running' });
    assert.deepEqual(agent.status().running, ['ENG-5']);
    // A second agent over the same state (the app restarted mid-run).
    const again = makeAgent(f, { dataDir, repoDir, checkMs: 3600000, firstPollMs: 3600000 }).agent;
    again.start();
    again.stop();
    const state = JSON.parse(fs.readFileSync(path.join(dataDir, la.STATE_FILE), 'utf8'));
    assert.equal(Object.values(state.assigned)[0].status, 'interrupted');
    // 1.8.1 round: the issue is told (its last comment said Akron was working on it) and the run is listed.
    for (let i = 0; i < 100 && !f.comments.some((c) => /closed before it finished/.test(c.body)); i++) await new Promise((r) => setTimeout(r, 10));
    const note = f.comments.find((c) => /closed before it finished/.test(c.body));
    assert.ok(note, 'the interrupted issue gets a comment');
    assert.match(note.body, /akron\/eng-5/);
    assert.equal(again.status().runs[0].status, 'interrupted');
    release();
    await agent.idle();
  } finally { await f.close(); }
});

test('no linked repository: Akron says so on the issue and runs nothing', async () => {
  const f = await fakeLinear();
  try {
    const { agent, runs } = makeAgent(f, { dataDir: tmpDir('akron-linear-norepo-'), repoDir: '/nowhere', cfgPatch: { repos: [{ teamKey: 'OPS', cwd: '/ops' }] } });
    agent.startForIssue(f.mkIssue(3));
    await agent.idle();
    assert.equal(runs.length, 0);
    assert.match(f.comments[0].body, /no repository is linked to ENG/);
    assert.equal(agent.status().runs[0].status, 'no-repo');
  } finally { await f.close(); }
});

test('a failed run posts the failure; no changes means no pull request and the branch is dropped', async () => {
  const f = await fakeLinear();
  const repoDir = tmpDir('akron-linear-repo-');
  try {
    const failing = makeAgent(f, { dataDir: tmpDir('akron-linear-fail-'), repoDir, runner: async () => { throw new Error('model unavailable'); } });
    failing.agent.startForIssue(f.mkIssue(4));
    await failing.agent.idle();
    assert.match(f.comments[f.comments.length - 1].body, /failed: model unavailable/);
    assert.equal(failing.agent.status().runs[0].status, 'failed');
    assert.ok(!failing.git.log.some((x) => x[0] === 'openPr'));

    f.clearComments();
    const noChange = makeAgent(f, { dataDir: tmpDir('akron-linear-nochange-'), repoDir, git: fakeGit({ commits: 0 }) });
    noChange.agent.startForIssue(f.mkIssue(6));
    await noChange.agent.idle();
    assert.match(f.comments[f.comments.length - 1].body, /No code changes were made/);
    assert.ok(!noChange.git.log.some((x) => x[0] === 'openPr'));
    assert.deepEqual(noChange.git.log[noChange.git.log.length - 1], ['cleanup', true]);

    f.clearComments();
    const prFails = makeAgent(f, { dataDir: tmpDir('akron-linear-prfail-'), repoDir, git: fakeGit({ prOk: false }) });
    prFails.agent.startForIssue(f.mkIssue(7));
    await prFails.agent.idle();
    assert.match(f.comments[f.comments.length - 1].body, /on the branch akron\/eng-7 .*could not be opened: Sign in to github.com/);
    assert.ok(!prFails.git.log.some((x) => x[0] === 'cleanup'), 'the worktree stays when its work is not in a pull request');
    assert.equal(prFails.agent.status().runs[0].status, 'needs-attention');
  } finally { await f.close(); }
});

test('progress comments are limited', async () => {
  const f = await fakeLinear();
  try {
    const { agent } = makeAgent(f, {
      dataDir: tmpDir('akron-linear-prog-'), repoDir: tmpDir('akron-linear-repo-'),
      runner: async ({ onProgress }) => { for (let i = 0; i < 20; i++) onProgress('step ' + i); return { output: 'done' }; },
    });
    agent.startForIssue(f.mkIssue(8));
    await agent.idle();
    assert.equal(f.comments.filter((c) => c.body.startsWith('Progress:')).length, 4);
  } finally { await f.close(); }
});

const sign = (raw, secret) => crypto.createHmac('sha256', secret).update(raw).digest('hex');

test('webhook: signature and age checked, duplicates dropped, assignment starts a run, unassignment forgets it', async () => {
  const f = await fakeLinear();
  const t = 1_800_000_000_000;
  try {
    const whDir = tmpDir('akron-linear-wh-');
    const { agent, runs } = makeAgent(f, { dataDir: whDir, repoDir: tmpDir('akron-linear-repo-'), now: () => t });
    const issue = f.mkIssue(9);
    const payload = (extra) => Buffer.from(JSON.stringify({ action: 'update', type: 'Issue', data: { id: issue.id, identifier: 'ENG-9', title: 'Issue 9', description: 'd', teamId: issue.team.id, team: issue.team, assigneeId: AKRON }, updatedFrom: { assigneeId: null }, webhookTimestamp: t, ...extra }));
    const raw = payload();
    assert.equal(agent.handleWebhook({ raw, headers: { 'linear-signature': sign(raw, 'wrong') } }).status, 404);
    assert.equal(agent.handleWebhook({ raw, headers: {} }).status, 404);
    const stale = payload({ webhookTimestamp: t - 5 * 60 * 1000 });
    assert.equal(agent.handleWebhook({ raw: stale, headers: { 'linear-signature': sign(stale, 'whsec_test_secret') } }).status, 400);
    const ok = agent.handleWebhook({ raw, headers: { 'linear-signature': sign(raw, 'whsec_test_secret'), 'linear-delivery': 'd1' } });
    assert.equal(ok.status, 202);
    assert.deepEqual(agent.handleWebhook({ raw, headers: { 'linear-signature': sign(raw, 'whsec_test_secret'), 'linear-delivery': 'd1' } }).body.ignored, 'duplicate');
    await agent.idle();
    assert.equal(runs.length, 1);
    assert.equal(runs[0].task.name, 'Linear ENG-9: Issue 9');

    // A title edit is not an assignment.
    const edit = Buffer.from(JSON.stringify({ action: 'update', type: 'Issue', data: { id: issue.id, assigneeId: AKRON, title: 'x' }, updatedFrom: { title: 'y' }, webhookTimestamp: t }));
    assert.equal(agent.handleWebhook({ raw: edit, headers: { 'linear-signature': sign(edit, 'whsec_test_secret') } }).body.ignored, 'no new assignment');
    // Unassigned: forgotten.
    const un = Buffer.from(JSON.stringify({ action: 'update', type: 'Issue', data: { id: issue.id, assigneeId: 'someone' }, updatedFrom: { assigneeId: AKRON }, webhookTimestamp: t }));
    assert.equal(agent.handleWebhook({ raw: un, headers: { 'linear-signature': sign(un, 'whsec_test_secret') } }).body.unassigned, true);
    const state = JSON.parse(fs.readFileSync(path.join(whDir, la.STATE_FILE), 'utf8'));
    assert.equal(state.assigned[issue.id], undefined, 'an unassigned issue is forgotten, so a new assignment runs again');
    // Comments are not issue events.
    const c = Buffer.from(JSON.stringify({ action: 'create', type: 'Comment', data: { id: 'c' }, webhookTimestamp: t }));
    assert.equal(agent.handleWebhook({ raw: c, headers: { 'linear-signature': sign(c, 'whsec_test_secret') } }).body.ignored, 'not an issue event');
  } finally { await f.close(); }
});

test('webhook is off without a secret', async () => {
  const f = await fakeLinear();
  try {
    const { agent } = makeAgent(f, { dataDir: tmpDir('akron-linear-nowh-'), repoDir: tmpDir('r-'), cfgPatch: { webhookSecret: '' } });
    const raw = Buffer.from('{}');
    assert.equal(agent.handleWebhook({ raw, headers: { 'linear-signature': sign(raw, '') } }).status, 404);
    assert.equal(agent.wantsWebhook(), false);
  } finally { await f.close(); }
});

test('the local event server routes POST /hooks/linear to the Linear agent and starts for it', async () => {
  const { createEventTriggers } = require('../electron/event-triggers');
  const seen = [];
  const linear = { wantsWebhook: () => true, handleHttp: (req, res) => { seen.push(req.url); res.writeHead(202, { 'content-type': 'application/json' }); res.end('{"ok":true}'); } };
  const et = createEventTriggers({ scheduler: { list: () => [] }, dataDir: tmpDir('akron-linear-et-'), basePort: 42000 + Math.floor(Math.random() * 2000), linear });
  try {
    await et.sync();
    assert.ok(et.port, 'the server runs although no automation has a webhook');
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: et.port, path: '/hooks/linear', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.end('{}');
    });
    assert.equal(status, 202);
    assert.deepEqual(seen, ['/hooks/linear']);
  } finally { et.stop(); }
});

test('the Linear tool creates, updates, comments and assigns to Akron with the saved key', async () => {
  const f = await fakeLinear();
  const prevUrl = process.env.AKRON_LINEAR_API_URL;
  process.env.AKRON_LINEAR_API_URL = f.url;
  try {
    la.saveConfig({ apiKey: KEY, akronUserId: AKRON, akronUserName: 'Akron', enabled: true });
    const { executors } = require('../electron/tools');
    const created = await executors.linear({ action: 'create', team: 'ENG', title: 'From the tool', description: 'x' });
    assert.match(created, /^Created ENG-\d+: From the tool/);
    const ident = created.match(/ENG-\d+/)[0];
    assert.match(await executors.linear({ action: 'update', id: ident, title: 'Renamed' }), /^Updated .*Renamed/);
    assert.match(await executors.linear({ action: 'comment', id: ident, body: 'Hello' }), new RegExp(`^Commented on ${ident}`));
    assert.match(await executors.linear({ action: 'assign_to_akron', id: ident }), new RegExp(`^Assigned ${ident} to Akron`));
    const upd = f.calls.filter((c) => c.query.includes('issueUpdate')).pop();
    assert.equal(upd.variables.input.assigneeId, AKRON);
    assert.match(await executors.linear({ action: 'get', id: ident }), /Renamed/);
    assert.match(await executors.linear({ action: 'teams' }), /ENG: Engineering/);
    assert.match(await executors.linear({ action: 'nope' }), /Unsupported Linear action/);
    assert.ok(f.calls.every((c) => c.auth === KEY));
  } finally {
    if (prevUrl === undefined) delete process.env.AKRON_LINEAR_API_URL; else process.env.AKRON_LINEAR_API_URL = prevUrl;
    la.saveConfig({ apiKey: '', enabled: false });
    await f.close();
  }
});

test('the Linear tool schema lists the write actions', () => {
  const { toolDefinitions } = require('../electron/tools');
  const defs = typeof toolDefinitions === 'function' ? toolDefinitions() : toolDefinitions;
  const def = (Array.isArray(defs) ? defs : []).find((d) => (d.name || (d.function && d.function.name)) === 'Linear');
  assert.ok(def, 'Linear tool defined');
  const params = def.parameters || (def.function && def.function.parameters);
  for (const a of ['create', 'update', 'comment', 'assign_to_akron']) assert.ok(params.properties.action.enum.includes(a), a);
});

test('the real git steps: worktree on akron/<id>, commit of what the agent left, commit count, clean-up', async () => {
  const repo = tmpDir('akron-linear-git-');
  const g = (args, cwd = repo) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }).trim();
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'init']);
  const ops = la.defaultGitOps();
  const dir = path.join(tmpDir('akron-linear-wt-'), 'eng-1');
  const ws = await ops.prepare(repo, { branch: 'akron/eng-1', dir });
  assert.ok(ws.isGit && ws.worktree, JSON.stringify(ws));
  assert.equal(fs.realpathSync(ws.cwd), fs.realpathSync(dir));
  assert.equal(g(['rev-parse', '--abbrev-ref', 'HEAD'], ws.cwd), 'akron/eng-1');
  assert.equal((await ops.finish(ws, { message: 'ENG-1: nothing' })).commits, 0);
  fs.writeFileSync(path.join(ws.cwd, 'a.txt'), 'two\n');
  const fin = await ops.finish(ws, { message: 'ENG-1: change a' });
  assert.equal(fin.commits, 1, JSON.stringify(fin));
  assert.equal(g(['log', '-1', '--pretty=%s'], ws.cwd), 'ENG-1: change a');
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'one\n', 'the checked-out folder is untouched');
  await ops.cleanup(ws, { dropBranch: true });
  assert.ok(!fs.existsSync(dir));
  assert.ok(!g(['branch', '--list', 'akron/eng-1']));
  // Not a repository: the run works in the folder, with no branch.
  const plain = tmpDir('akron-linear-plain-');
  const ws2 = await ops.prepare(plain, { branch: 'akron/x', dir: path.join(plain, 'wt') });
  assert.equal(ws2.isGit, false);
});

test('Network & Privacy: with the Linear connection off, nothing polls and nothing starts', async () => {
  const f = await fakeLinear();
  try {
    const { agent, runs } = makeAgent(f, { dataDir: tmpDir('akron-linear-net-'), repoDir: tmpDir('r-'), netAllowed: () => false });
    f.setAssigned([f.mkIssue(1)]);
    assert.deepEqual(await agent.pollOnce({ force: true }), { skipped: 'not configured' });
    assert.equal(agent.startForIssue(f.mkIssue(2)).started, false);
    assert.equal(runs.length, 0);
    assert.equal(f.calls.length, 0, 'no request reached Linear');
    assert.ok(require('../electron/net-policy').CONNECTIONS.some((c) => c.id === 'linearAgent' && c.hosts.includes('api.linear.app')));
  } finally { await f.close(); }
});
