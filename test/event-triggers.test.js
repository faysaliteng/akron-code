'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46d: event automations — webhook and GitHub-event triggers (electron/event-triggers.js,
// electron/scheduler.js, electron/git-flow.js repoEvents, the Automations dialog). Every file goes
// to a temp folder; the webhook server listens on 127.0.0.1 on a test port only.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const { createScheduler } = require('../electron/scheduler');
const ev = require('../electron/event-triggers');
const gitFlow = require('../electron/git-flow');

const ROOT = path.join(__dirname, '..');
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';

function fresh() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-evt-'));
  const sched = createScheduler({ dataDir: path.join(tmp, 'autobot'), durableFile: path.join(tmp, '.claude', 'scheduled_tasks.json') });
  return { tmp, sched, cleanup: () => { try { sched.stop(); } catch (_) {} fs.rmSync(tmp, { recursive: true, force: true }); } };
}

function post(port, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(out); } catch (_) {} resolve({ status: res.statusCode, json: j, text: out }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)); }
  return false;
};

describe('scheduler keeps webhook and github triggers', () => {
  it('normalises them, never ticks them, and describes them', () => {
    const { sched, cleanup } = fresh();
    try {
      const made = sched.create({ name: 'On event', prompt: 'look', cwd: os.tmpdir(), triggers: [
        { id: 'h1', type: 'webhook', token: TOKEN + '!!', source: 'slack' },
        { id: 'g1', type: 'github', events: ['ci_failed', 'nope', 'ci_failed'], pollSeconds: 5 },
      ] });
      assert.equal(made.ok, true);
      const t = sched.list().find((x) => x.id === made.task.id);
      assert.deepEqual(t.triggers[0], { id: 'h1', type: 'webhook', token: TOKEN, source: 'slack' });
      assert.deepEqual(t.triggers[1], { id: 'g1', type: 'github', events: ['ci_failed'], pollSeconds: 60 });
      assert.equal(t.cadence, 'manual', 'no schedule trigger: the tick never runs it');
      assert.equal(t.nextRunAt, null);
      assert.match(t.schedule, /^webhook \(Slack\) \(\+1 trigger\)$/);
      const weak = sched.create({ name: 'Weak', prompt: 'x', triggers: [{ id: 'h', type: 'webhook', token: 'short' }] });
      assert.equal(sched.list().find((x) => x.id === weak.task.id).triggers[0].token, '', 'a short token is dropped, so the hook stays closed');
    } finally { cleanup(); }
  });
});

describe('webhook server', () => {
  it('runs the automation with the event, only with the right secret', async () => {
    const { tmp, sched, cleanup } = fresh();
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); return { output: 'ok' }; }, () => {});
    const made = sched.create({ name: 'Hook', prompt: 'react', triggers: [{ id: 'h1', type: 'webhook', token: TOKEN, source: 'generic' }] });
    const id = made.task.id;
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), basePort: 31583 });
    try {
      await et.sync();
      assert.ok(et.port >= 31583, 'server started because a webhook trigger exists');
      const port = et.port;
      assert.equal((await post(port, `/hooks/${id}/h1?token=wrong${TOKEN.slice(5)}`, { a: 1 })).status, 404);
      assert.equal((await post(port, `/hooks/${id}/nope?token=${TOKEN}`, { a: 1 })).status, 404);
      assert.equal((await post(port, `/hooks/${id}/h1`, { a: 1 })).status, 404, 'no token, no run');
      const ok = await post(port, `/hooks/${id}/h1?token=${TOKEN}`, { deploy: 'failed', service: 'api' });
      assert.equal(ok.status, 202);
      assert.ok(await waitFor(() => runs.length === 1));
      assert.equal(runs[0].trigger, 'webhook');
      assert.match(runs[0].eventText, /Webhook payload:\n\{\n {2}"deploy": "failed"/);
      const again = await post(port, `/hooks/${id}/h1`, { b: 2 }, { 'X-Akron-Token': TOKEN });
      assert.equal(again.status, 429, 'a second run within 10 seconds is refused');
      const tooBig = await post(port, `/hooks/${id}/h1?token=${TOKEN}`, 'x'.repeat(ev.MAX_BODY + 10), { 'Content-Type': 'text/plain' }).catch((e) => ({ status: 'reset', e }));
      assert.ok(tooBig.status === 413 || tooBig.status === 'reset');
      assert.equal(runs.length, 1);
    } finally { et.stop(); cleanup(); }
  });

  it('answers Slack url_verification and GitHub ping, accepts a GitHub signature, drops Slack retries', async () => {
    const { tmp, sched, cleanup } = fresh();
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); return { output: 'ok' }; }, () => {});
    const a = sched.create({ name: 'Slack', prompt: 'x', triggers: [{ id: 's', type: 'webhook', token: TOKEN, source: 'slack' }] }).task.id;
    const b = sched.create({ name: 'GH', prompt: 'y', triggers: [{ id: 'g', type: 'webhook', token: TOKEN, source: 'github' }] }).task.id;
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), basePort: 31593 });
    try {
      await et.sync();
      const port = et.port;
      const ch = await post(port, `/hooks/${a}/s?token=${TOKEN}`, { type: 'url_verification', challenge: 'c-123' });
      assert.deepEqual(ch.json, { challenge: 'c-123' });
      assert.equal((await post(port, `/hooks/${a}/s?token=${TOKEN}`, { type: 'event_callback', event: { type: 'message', text: 'hi' } }, { 'X-Slack-Retry-Num': '1' })).json.ignored, 'slack retry');
      assert.equal(runs.length, 0);
      const payload = JSON.stringify({ action: 'opened', repository: { full_name: 'o/r' }, sender: { login: 'dev' }, issue: { number: 7, title: 'Crash on save', html_url: 'https://example.invalid/7', body: 'Steps…' } });
      const sig = 'sha256=' + crypto.createHmac('sha256', TOKEN).update(payload).digest('hex');
      assert.equal((await post(port, `/hooks/${b}/g`, '{"zen":"x"}', { 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': 'sha256=' + crypto.createHmac('sha256', TOKEN).update('{"zen":"x"}').digest('hex') })).json.pong, true);
      assert.equal((await post(port, `/hooks/${b}/g`, payload, { 'X-GitHub-Event': 'issues', 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) })).status, 404, 'a bad signature is refused');
      assert.equal((await post(port, `/hooks/${b}/g`, payload, { 'X-GitHub-Event': 'issues', 'X-Hub-Signature-256': sig })).status, 202);
      assert.ok(await waitFor(() => runs.length === 1));
      assert.match(runs[0].eventText, /^GitHub event: issues \(opened\) in o\/r by dev\nIssue #7: Crash on save/);
    } finally { et.stop(); cleanup(); }
  });

  it('stops when no webhook trigger is left', async () => {
    const { tmp, sched, cleanup } = fresh();
    const made = sched.create({ name: 'Hook', prompt: 'react', triggers: [{ id: 'h1', type: 'webhook', token: TOKEN }] });
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), basePort: 31603 });
    try {
      await et.sync();
      assert.equal(et.info().running, true);
      sched.update(made.task.id, { enabled: false });
      await et.sync();
      assert.equal(et.info().running, false);
    } finally { et.stop(); cleanup(); }
  });
});

describe('describeEvent', () => {
  it('summarises Slack events and commands, GitHub CI and plain text', () => {
    assert.equal(ev.describeEvent('slack', {}, { json: { type: 'event_callback', event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'deploy please' } } }), 'Slack event: app_mention in channel C1 from U1\ndeploy please');
    assert.equal(ev.describeEvent('slack', {}, { json: { command: '/akron', text: 'fix the build', user_name: 'sam', channel_name: 'dev' } }), 'Slack command /akron from sam in #dev: fix the build');
    assert.match(ev.describeEvent('github', { 'x-github-event': 'workflow_run' }, { json: { action: 'completed', workflow_run: { name: 'CI', conclusion: 'failure', head_branch: 'main', html_url: 'u' } } }), /Workflow "CI" failure on main\nu/);
    assert.equal(ev.describeEvent('generic', {}, { json: null, text: 'hello' }), 'Webhook body:\nhello');
  });
});

describe('GitHub event poller', () => {
  it('sets a baseline first, then fires once for new events and never twice', async () => {
    const { tmp, sched, cleanup } = fresh();
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); return { output: 'ok' }; }, () => {});
    sched.create({ name: 'Triage', prompt: 'triage', cwd: tmp, triggers: [{ id: 'g1', type: 'github', events: ['issue_opened', 'ci_failed'], pollSeconds: 60 }] });
    let clock = 1_000_000;
    let feed = [];
    const asked = [];
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), now: () => clock, repoEvents: async (cwd, q) => { asked.push(q); return { ok: true, repo: 'o/r', events: feed }; } });
    try {
      assert.deepEqual(await et.pollAll(), [{ baseline: true }]);
      assert.equal(asked.length, 0);
      clock += 30_000;
      assert.deepEqual(await et.pollAll(), [{ skipped: 'not due' }]);
      clock += 31_000;
      feed = [{ kind: 'issue_opened', id: 'i1', at: clock - 5000, title: 'Issue #3: Login broken', url: 'https://example.invalid/3', author: 'kim', body: 'It fails' }];
      assert.deepEqual(await et.pollAll(), [{ events: 1, fired: true }]);
      assert.deepEqual(asked[0], { kinds: ['issue_opened', 'ci_failed'], since: 1_000_000 });
      assert.ok(await waitFor(() => runs.length === 1));
      assert.equal(runs[0].trigger, 'github');
      assert.match(runs[0].eventText, /^1 new event in o\/r:\n1\. New issue: Issue #3: Login broken \(by kim\)\n {3}https:\/\/example\.invalid\/3\n {3}It fails$/);
      clock += 61_000;
      assert.deepEqual(await et.pollAll(), [{ events: 0, fired: false }], 'the same event never fires twice');
      assert.equal(asked[1].since, 1_061_000 - 5000);
    } finally { et.stop(); cleanup(); }
  });

  it('keeps events for later when the run cannot start, and reports read errors', async () => {
    const { tmp, sched, cleanup } = fresh();
    sched.start(async () => ({ output: 'ok' }), () => {});
    const t = sched.create({ name: 'CI', prompt: 'fix', cwd: tmp, triggers: [{ id: 'g', type: 'github', events: ['ci_failed'] }] }).task;
    let clock = 5_000_000;
    let skip = true;
    let res = { ok: true, repo: 'o/r', events: [{ kind: 'ci_failed', id: 'w1', at: clock + 1, title: 'CI failed on main' }] };
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), now: () => clock, shouldSkip: () => skip, repoEvents: async () => res });
    try {
      await et.pollAll();
      clock += 200_000;
      assert.deepEqual(await et.pollAll(), [{ events: 1, fired: false }]);
      skip = false;
      clock += 200_000;
      assert.deepEqual(await et.pollAll(), [{ events: 1, fired: true }], 'the kept event fires once runs are allowed');
      res = { ok: false, error: 'Sign in to github.com (Settings → Git accounts) to see issues and pull requests.' };
      clock += 200_000;
      assert.match((await et.pollAll())[0].error, /Sign in to github\.com/);
      assert.match(et.info().github[`${t.id}:g`].error, /Sign in/);
    } finally { et.stop(); cleanup(); }
  });
});

describe('repoEvents (git-flow)', () => {
  const acct = { kind: 'github' };
  const d = (routes) => ({
    remoteInfo: async () => ({ origin: { host: 'github.com', url: 'https://github.com/o/r.git' } }),
    accountFor: () => acct,
    repoPathOf: () => 'o/r',
    api: async (_a, _m, p) => { const k = Object.keys(routes).find((x) => p.startsWith(x)); return k ? { ok: true, data: routes[k] } : { ok: false, status: 404, data: {} }; },
  });
  it('reads new issues, PR comments and failed runs after the start time, oldest first', async () => {
    const since = Date.parse('2026-12-05T10:00:00Z');
    const r = await gitFlow.repoEvents('/x', { kinds: ['issue_opened', 'pr_comment', 'ci_failed'], since }, d({
      '/repos/o/r/issues?': [
        { id: 1, number: 9, title: 'New bug', created_at: '2026-12-05T10:05:00Z', html_url: 'u9', user: { login: 'a' }, body: 'b' },
        { id: 2, number: 8, title: 'Old', created_at: '2026-12-05T09:00:00Z' },
        { id: 3, number: 10, title: 'A PR', created_at: '2026-12-05T10:06:00Z', pull_request: {} },
      ],
      '/repos/o/r/issues/comments': [
        { id: 11, html_url: 'https://github.com/o/r/pull/4#c', created_at: '2026-12-05T10:02:00Z', user: { login: 'rev' }, body: 'Please rename' },
        { id: 12, html_url: 'https://github.com/o/r/issues/9#c', created_at: '2026-12-05T10:03:00Z', body: 'issue talk' },
      ],
      '/repos/o/r/pulls/comments': [{ id: 13, pull_request_url: 'https://api.github.com/repos/o/r/pulls/4', path: 'a.js', line: 3, created_at: '2026-12-05T10:01:00Z', body: 'nit' }],
      '/repos/o/r/actions/runs': { workflow_runs: [{ id: 21, name: 'CI', head_branch: 'main', updated_at: '2026-12-05T10:07:00Z', html_url: 'w' }] },
    }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.events.map((e) => [e.kind, e.id, e.title]), [
      ['pr_comment', 'r13', 'Review comment on pull request #4 (a.js:3)'],
      ['pr_comment', 'c11', 'Comment on pull request #4'],
      ['issue_opened', 'i1', 'Issue #9: New bug'],
      ['ci_failed', 'w21', 'CI failed on main'],
    ]);
    const none = await gitFlow.repoEvents('/x', { kinds: [], since }, d({}));
    assert.deepEqual(none.events, []);
  });
});

describe('wired', () => {
  const read = (...q) => fs.readFileSync(path.join(ROOT, ...q), 'utf8');
  it('runner, IPC, preload, main and the Automations dialog', () => {
    assert.match(read('electron', 'ipc', 'ipc-runtimes.js'), /\(trigger === 'webhook' \|\| trigger === 'github'\) && eventText/);
    assert.match(read('electron', 'ipc', 'ipc-features.js'), /'autobot:eventHookInfo'/);
    assert.match(read('electron', 'preload.js'), /eventHookInfo: \(\) => ipcRenderer\.invoke\('autobot:eventHookInfo'\)/);
    const main = read('electron', 'main.js');
    assert.match(main, /require\('\.\/event-triggers'\)\.startDefault\(\{\s*scheduler,/);
    assert.match(main, /require\('\.\/event-triggers'\)\.stopDefault\(\)/);
    const view = read('src', 'components', 'AutomationsView.jsx');
    assert.match(view, /addTrigger\('webhook'\)\}>\+ Webhook</);
    assert.match(view, /addTrigger\('github'\)\}>\+ GitHub event</);
    assert.match(view, /<WebhookFields tr=\{tr\} taskId=\{editingId\}/);
    assert.match(view, /type: 'github', events: ev, pollSeconds/);
  });
  it('hook tokens are long and random; the address needs a saved automation', async () => {
    const m = await import(path.join(ROOT, 'src', 'components', 'EventTriggerFields.jsx')).catch(() => null);
    const src = read('src', 'components', 'EventTriggerFields.jsx');
    assert.match(src, /new Uint8Array\(32\)/);
    assert.match(src, /getRandomValues/);
    if (m) {
      assert.equal(m.hookUrl(31483, '', 'h', 't'), '');
      assert.equal(m.hookUrl(31484, 'task_1', 'h1', 'tok'), 'http://127.0.0.1:31484/hooks/task_1/h1?token=tok');
    }
  });
});
