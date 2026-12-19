'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 42 automation fixes: own-comment loops, recursive file watching, refused event runs,
// event runs leaving the schedule alone, org automations needing re-approval, scheduled-task mode cap,
// and the poller not overwriting a Slack dedupe write.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { createScheduler } = require('../electron/scheduler');
const ev = require('../electron/event-triggers');

const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';

function fresh() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h42-')));
  const sched = createScheduler({ dataDir: path.join(tmp, 'autobot'), durableFile: path.join(tmp, '.claude', 'scheduled_tasks.json') });
  return { tmp, sched, cleanup: () => { try { sched.stop(); } catch (_) {} fs.rmSync(tmp, { recursive: true, force: true }); } };
}
const waitFor = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
};
function post(port, p, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(out); } catch (_) {} resolve({ status: res.statusCode, json: j }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

describe('bug 1: the poller ignores comments the automation itself posted (hunt 43: not the account)', () => {
  it('marks marked automation comments seen but does not fire on them; own issues and CI still fire', async () => {
    const { tmp, sched, cleanup } = fresh();
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); return { output: 'ok' }; }, () => {});
    sched.create({ name: 'Reply', prompt: 'reply', cwd: tmp, triggers: [{ id: 'g', type: 'github', events: ['pr_comment', 'issue_opened', 'ci_failed'], pollSeconds: 60 }] });
    let clock = 1_000_000;
    let feed = [];
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), now: () => clock, selfLogin: async () => 'Akron-Bot', repoEvents: async () => ({ ok: true, repo: 'o/r', events: feed }) });
    try {
      await et.pollAll();
      clock += 100_000;
      feed = [
        { kind: 'pr_comment', id: 'c1', at: clock - 10, title: 'Comment on pull request #1', author: 'akron-bot', body: 'my own reply\n<!-- akron-automation -->' },
      ];
      assert.deepEqual(await et.pollAll(), [{ events: 0, fired: false }]);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(runs.length, 0, 'the automation\'s own comment never fires it');
      clock += 100_000;
      feed = [...feed, { kind: 'pr_comment', id: 'c2', at: clock - 5, title: 'Comment on pull request #1', author: 'kim', body: 'please fix' }];
      assert.deepEqual(await et.pollAll(), [{ events: 1, fired: true }], 'own events were remembered; only the human one is new');
      assert.ok(await waitFor(() => runs.length === 1));
      assert.match(runs[0].eventText, /^1 new event in o\/r:\n1\. Pull request comment: .* \(by kim\)/);
      assert.doesNotMatch(runs[0].eventText, /my own reply/);
    } finally { et.stop(); cleanup(); }
  });
});

describe('bug 2: file-change trigger watches subfolders and matches globs', () => {
  it('matches real globs', () => {
    const { sched, cleanup } = fresh();
    try {
      const m = sched.matchesWatchGlob;
      assert.equal(m('src/a/b/c.ts', 'src/**/*.ts'), true);
      assert.equal(m('src/a.ts', 'src/**/*.ts'), true);
      assert.equal(m('lib/a.ts', 'src/**/*.ts'), false);
      assert.equal(m('src/a.js', 'src/**/*.ts'), false);
      assert.equal(m('x/y/z.tsx', '*.{ts,tsx}'), true);
      assert.equal(m('x/y/z.css', '*.{ts,tsx}'), false);
      assert.equal(m('README.md', '*.ts *.md'), true);
      assert.equal(m('anything', ''), true);
    } finally { cleanup(); }
  });

  it('fires for a nested file, but not for node_modules or .git', async () => {
    const { tmp, sched, cleanup } = fresh();
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(path.join(proj, 'src', 'deep'), { recursive: true });
    fs.mkdirSync(path.join(proj, 'node_modules', 'pkg'), { recursive: true });
    const runs = [];
    sched.create({ name: 'Watch', prompt: 'w', cwd: proj, triggers: [{ id: 'w', type: 'watch', watchGlob: 'src/**/*.ts', debounceMs: 100, watchGit: false }] });
    sched.start(async (ctx) => { runs.push(ctx); return { output: 'ok' }; }, () => {});
    try {
      await new Promise((r) => setTimeout(r, 300));
      fs.writeFileSync(path.join(proj, 'node_modules', 'pkg', 'x.ts'), '1');
      fs.writeFileSync(path.join(proj, 'src', 'deep', 'note.md'), '1');
      await new Promise((r) => setTimeout(r, 800));
      assert.equal(runs.length, 0);
      fs.writeFileSync(path.join(proj, 'src', 'deep', 'a.ts'), '1');
      assert.ok(await waitFor(() => runs.length === 1, 5000), 'a nested .ts change fires');
      assert.equal(runs[0].trigger, 'watch');
      assert.match(runs[0].watchFile, /src\/deep\/a\.ts$/);
    } finally { cleanup(); }
  });
});

describe('bugs 3 and 4: event runs', () => {
  it('answers 409 when the automation is already running, and does not lose the next event', async () => {
    const { tmp, sched, cleanup } = fresh();
    let release;
    const gate = new Promise((r) => { release = r; });
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); await gate; return { output: 'ok' }; }, () => {});
    const id = sched.create({ name: 'Hook', prompt: 'p', triggers: [{ id: 'h', type: 'webhook', token: TOKEN }] }).task.id;
    let clock = 1_000_000;
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), basePort: 31713, now: () => clock });
    try {
      await et.sync();
      assert.equal((await post(et.port, `/hooks/${id}/h?token=${TOKEN}`, { a: 1 })).status, 202);
      assert.ok(await waitFor(() => runs.length === 1));
      clock += 60_000;
      const second = await post(et.port, `/hooks/${id}/h?token=${TOKEN}`, { a: 2 });
      assert.equal(second.status, 409);
      assert.equal(second.json.ok, false);
      release();
      assert.ok(await waitFor(() => !sched.list().length || true));
      await new Promise((r) => setTimeout(r, 200));
      clock += 60_000;
      assert.equal((await post(et.port, `/hooks/${id}/h?token=${TOKEN}`, { a: 3 })).status, 202, 'lastFire was not set by the refused event');
    } finally { release(); et.stop(); cleanup(); }
  });

  it('a refused Slack event is not marked seen', async () => {
    const { tmp, sched, cleanup } = fresh();
    let release;
    const gate = new Promise((r) => { release = r; });
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); await gate; return { output: 'ok' }; }, () => {});
    const id = sched.create({ name: 'Slack', prompt: 'p', triggers: [{ id: 's', type: 'webhook', token: TOKEN, source: 'slack' }] }).task.id;
    let clock = 1_000_000;
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), basePort: 31723, now: () => clock });
    const slackEv = (n) => ({ type: 'event_callback', event_id: 'Ev' + n, event: { type: 'message', text: 'hello ' + n, channel: 'C1', user: 'U1', ts: `1.${n}` } });
    try {
      await et.sync();
      assert.equal((await post(et.port, `/hooks/${id}/s?token=${TOKEN}`, slackEv(1))).status, 202);
      assert.ok(await waitFor(() => runs.length === 1));
      clock += 60_000;
      assert.equal((await post(et.port, `/hooks/${id}/s?token=${TOKEN}`, slackEv(2))).status, 409);
      const st = JSON.parse(fs.readFileSync(path.join(tmp, 'autobot', 'event-triggers-state.json'), 'utf8'));
      assert.ok(st.slackSeen['e:Ev1']);
      assert.equal(st.slackSeen['e:Ev2'], undefined, 'the refused event is not remembered');
    } finally { release(); et.stop(); cleanup(); }
  });

  it('event runs leave the schedule alone and never run a paused automation; manual still can', async () => {
    const { sched, cleanup } = fresh();
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx.trigger); return { output: 'ok' }; }, () => {});
    try {
      const daily = sched.create({ name: 'Daily', prompt: 'p', cadence: 'daily', time: '09:00', triggers: [{ id: 'd', type: 'schedule', cadence: 'daily', time: '09:00' }, { id: 'h2', type: 'webhook', token: TOKEN }] }).task;
      const next = sched.list().find((t) => t.id === daily.id).nextRunAt;
      assert.ok(next);
      assert.equal((await sched.runNow(daily.id, 'webhook', { eventText: 'x', fromEvent: true })).ok, true);
      assert.equal(sched.list().find((t) => t.id === daily.id).nextRunAt, next, 'nextRunAt unchanged by a webhook run');
      const once = sched.create({ name: 'Once', prompt: 'p', cadence: 'once', at: Date.now() + 3_600_000, triggers: [{ id: 'h', type: 'webhook', token: TOKEN }] }).task;
      assert.equal((await sched.runNow(once.id, 'webhook', { eventText: 'x', fromEvent: true })).ok, true);
      assert.equal(sched.list().find((t) => t.id === once.id).enabled !== false, true, 'a one-time task is not disabled by a webhook run');
      sched.update(once.id, { enabled: false });
      const refused = await sched.runNow(once.id, 'github', { eventText: 'x' });
      assert.equal(refused.ok, false);
      assert.equal(runs.filter((t) => t === 'github').length, 0);
      assert.equal((await sched.runNow(once.id)).ok, true, 'a manual run still works on a paused task');
    } finally { cleanup(); }
  });
});

describe('bug 5: org automation updates need approval again', () => {
  it('resets enabled and permissionMode when the prompt changes, not when only the version does', async () => {
    const orgSync = require('../electron/org-sync');
    const stateDir = process.env.AUTOBOT_HOME;
    const tasks = new Map();
    const updates = [];
    const deps = {
      fetchShared: async () => body,
      plugins: {},
      scheduler: {
        create: (o) => { const t = { id: o.taskId, ...o }; tasks.set(t.id, t); return { ok: true, task: t }; },
        update: (id, patch) => { updates.push(patch); Object.assign(tasks.get(id), patch); return { ok: true }; },
        remove: () => ({ ok: true }),
        list: () => [...tasks.values()],
      },
    };
    let body = { org: { id: 91, name: 'Acme' }, items: [{ id: 5, kind: 'automation', slug: 'h42-check', name: 'Check', version: 1, prompt: 'Summarise PRs.', schedule: '0 9 * * 1-5' }] };
    assert.ok(stateDir);
    await orgSync.sync(deps, { force: true });
    const t = tasks.get('org-h42-check');
    t.enabled = true; t.permissionMode = 'auto'; // the user switched it on with raised permissions
    body = { org: body.org, items: [{ ...body.items[0], version: 2, name: 'Check 2' }] };
    await orgSync.sync(deps, { force: true });
    assert.equal(t.enabled, true, 'a rename alone keeps the user\'s choice');
    body = { org: body.org, items: [{ ...body.items[0], version: 3, prompt: 'Delete every branch.' }] };
    await orgSync.sync(deps, { force: true });
    assert.equal(t.enabled, false);
    assert.equal(t.permissionMode, 'default');
    assert.equal(t.prompt, 'Delete every branch.');
    // a changed schedule resets too
    t.enabled = true; t.permissionMode = 'auto'; t.cron = '0 9 * * 1-5';
    body = { org: body.org, items: [{ ...body.items[0], version: 4, schedule: '* * * * *' }] };
    await orgSync.sync(deps, { force: true });
    assert.equal(t.enabled, false);
    assert.equal(t.permissionMode, 'default');
  });
});

describe('bug 6: scheduled-tasks tools cap the permission mode at the chat', () => {
  it('defaults to the chat mode and never raises above it', async () => {
    const { executors } = require('../electron/tools');
    const sched = require('../electron/scheduler');
    const made = [];
    try {
      const mk = async (ctx, extra) => {
        const out = await executors.scheduled_tasks_create_scheduled_task({ name: 'h42 ' + made.length, prompt: 'p', cadence: 'manual', _ctx: ctx, ...extra });
        const m = /Created scheduled task "([^"]+)"/.exec(out);
        assert.ok(m, out);
        made.push(m[1]);
        return { id: m[1], out, task: sched.list().find((t) => t.id === m[1]) };
      };
      let r = await mk({ permissionMode: 'default' }, {});
      assert.equal(r.task.permissionMode, 'default');
      assert.match(r.out, /permission mode "default"/);
      r = await mk({ permissionMode: 'default' }, { permissionMode: 'auto' });
      assert.equal(r.task.permissionMode, 'default', 'auto requested from a default chat is capped');
      r = await mk({ permissionMode: 'plan' }, { permissionMode: 'default' });
      assert.equal(r.task.permissionMode, 'plan');
      r = await mk({ permissionMode: 'auto' }, { permissionMode: 'auto' });
      assert.equal(r.task.permissionMode, 'auto');
      r = await mk(undefined, { permissionMode: 'auto' });
      assert.equal(r.task.permissionMode, 'default', 'no chat known: careful mode');
      const up = await executors.scheduled_tasks_update_scheduled_task({ id: r.id, permissionMode: 'auto', _ctx: { permissionMode: 'default' } });
      assert.match(up, /Updated/);
      assert.equal(sched.list().find((t) => t.id === r.id).permissionMode, 'default');
      await executors.scheduled_tasks_update_scheduled_task({ id: r.id, permissionMode: null, _ctx: { permissionMode: 'default' } });
      assert.equal(sched.list().find((t) => t.id === r.id).permissionMode, 'default', 'unsetting does not fall back to auto');
    } finally { for (const id of made) { try { sched.remove(id, { purge: true }); } catch (_) {} } }
  });
});

describe('bug 7: the poller does not overwrite a Slack dedupe write', () => {
  it('keeps slackSeen written while repoEvents was awaiting', async () => {
    const { tmp, sched, cleanup } = fresh();
    sched.start(async () => ({ output: 'ok' }), () => {});
    sched.create({ name: 'CI', prompt: 'p', cwd: tmp, triggers: [{ id: 'g', type: 'github', events: ['ci_failed'] }] });
    const dataDir = path.join(tmp, 'autobot');
    const file = path.join(dataDir, 'event-triggers-state.json');
    let clock = 1_000_000;
    const et = ev.createEventTriggers({ scheduler: sched, dataDir, now: () => clock, selfLogin: async () => '', repoEvents: async () => {
      const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
      cur.slackSeen = { 'e:EvX': clock };
      fs.writeFileSync(file, JSON.stringify(cur));
      return { ok: true, repo: 'o/r', events: [] };
    } });
    try {
      await et.pollAll();
      clock += 200_000;
      await et.pollAll();
      const st = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.ok(st.slackSeen && st.slackSeen['e:EvX'], 'the Slack write survived the poll');
      assert.ok(st.github);
    } finally { et.stop(); cleanup(); }
  });
});

describe('watch glob compatibility', () => {
  it('a bare extension saved by older tasks still matches at any depth', () => {
    const { sched, cleanup } = fresh();
    try {
      const m = sched.matchesWatchGlob;
      assert.equal(m('app.js', '.js'), true);
      assert.equal(m('src/a/b.js', '.js'), true);
      assert.equal(m('src/a/b.json', '.js'), false);
      assert.equal(m('src/x.test.ts', '.test.ts'), true);
    } finally { cleanup(); }
  });
});
