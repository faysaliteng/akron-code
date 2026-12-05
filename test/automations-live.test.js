'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Automations: a run must be visible while it is going, the page must hear when
// it ends (manual, scheduled or file-triggered), and a long run must never undo
// what the user changed in the meantime.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { createScheduler } = require('../electron/scheduler');

const ROOT = path.join(__dirname, '..');
// Node 22 ends a test early when the only thing pending is an unref'ed timer.
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

function freshScheduler() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-auto-live-'));
  const sched = createScheduler({
    dataDir: path.join(tmp, 'autobot'),
    durableFile: path.join(tmp, '.claude', 'scheduled_tasks.json'),
  });
  return { tmp, sched, cleanup: () => { try { sched.stop(); } catch (_) {} fs.rmSync(tmp, { recursive: true, force: true }); } };
}

function gate() {
  let open;
  const wait = new Promise((r) => { open = r; });
  return { wait, open };
}

describe('Automations — live state and safe bookkeeping', () => {
  it('reports started, progress and ran, and lists the task as running in between', async () => {
    const { sched, cleanup } = freshScheduler();
    try {
      const events = [];
      const g = gate();
      const entered = gate();
      sched.start(async ({ onProgress }) => {
        onProgress('Reading src/app.js');
        entered.open();
        await g.wait;
        return { output: 'all good', convId: 'sched_x_1', model: 'test-model', toolsCount: 2 };
      }, (evt) => events.push(evt));

      const made = sched.create({ name: 'Live one', prompt: 'do it', cadence: 'manual' });
      assert.equal(made.ok, true);
      const id = made.task.id;

      const pending = sched.runNow(id);
      await entered.wait;

      const during = sched.list().find((t) => t.id === id);
      assert.ok(during.running, 'the list says it is running');
      assert.equal(during.running.trigger, 'manual');
      assert.equal(during.running.note, 'Reading src/app.js');
      assert.ok(during.running.startedAt > 0);
      assert.deepEqual(events.map((e) => e.type), ['started', 'progress']);
      assert.equal(events[1].note, 'Reading src/app.js');

      g.open();
      const res = await pending;
      assert.equal(res.ok, true);

      const after = sched.list().find((t) => t.id === id);
      assert.equal(after.running, null);
      assert.equal(after.runs.length, 1);
      assert.equal(after.runs[0].status, 'succeeded');
      assert.equal(after.runs[0].convId, 'sched_x_1');
      assert.equal(events[events.length - 1].type, 'ran');
      assert.equal(events[events.length - 1].taskId, id);
    } finally { cleanup(); }
  });

  it('refuses to start a second copy of an automation that is already running', async () => {
    const { sched, cleanup } = freshScheduler();
    try {
      const g = gate();
      const entered = gate();
      let calls = 0;
      sched.start(async () => { calls += 1; entered.open(); await g.wait; return 'done'; }, () => {});
      const id = sched.create({ name: 'Once at a time', prompt: 'p', cadence: 'manual' }).task.id;

      const first = sched.runNow(id);
      await entered.wait;
      const second = await sched.runNow(id);
      assert.equal(second.ok, false);
      assert.equal(second.alreadyRunning, true);
      g.open();
      await first;
      assert.equal(calls, 1);
      assert.equal(sched.list().find((t) => t.id === id).runCount, 1);
    } finally { cleanup(); }
  });

  it('a scheduled run keeps what the user created, edited or deleted while it ran', async () => {
    const { sched, cleanup } = freshScheduler();
    try {
      const g = gate();
      const entered = gate();
      const events = [];
      sched.start(async () => { entered.open(); await g.wait; return { output: 'swept', convId: 'c1' }; }, (e) => events.push(e));

      const due = sched.create({ name: 'Due now', prompt: 'p', cadence: 'every', everyMinutes: 5 }).task;
      const victim = sched.create({ name: 'Delete me', prompt: 'p', cadence: 'manual' }).task;
      const edited = sched.create({ name: 'Edit me', prompt: 'old prompt', cadence: 'manual' }).task;

      // Make the first task overdue, then let the ticker pick it up.
      const file = path.join(path.dirname(due.filePath), '..', '..', 'scheduled-tasks.json');
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      state.tasks.find((t) => t.id === due.id).nextRunAt = Date.now() - 1000;
      fs.writeFileSync(file, JSON.stringify(state));

      const ticking = sched.tick();
      await entered.wait;

      // While it runs: the user adds one, changes one and deletes one.
      const added = sched.create({ name: 'Added during the run', prompt: 'p', cadence: 'manual' }).task;
      assert.equal(sched.update(edited.id, { prompt: 'new prompt' }).ok, true);
      assert.equal(sched.remove(victim.id).ok, true);

      g.open();
      await ticking;

      const list = sched.list();
      assert.ok(list.find((t) => t.id === added.id), 'the automation added during the run is still there');
      assert.equal(list.find((t) => t.id === edited.id).prompt, 'new prompt');
      assert.equal(list.find((t) => t.id === victim.id), undefined, 'the deleted automation stays deleted');
      const ran = list.find((t) => t.id === due.id);
      assert.equal(ran.runCount, 1);
      assert.equal(ran.runs[0].trigger, 'scheduled');
      assert.ok(ran.nextRunAt > Date.now(), 'the next slot is in the future');
      assert.deepEqual(events.map((e) => e.type), ['started', 'ran']);
    } finally { cleanup(); }
  });

  it('a failing scheduled run is recorded as failed and queued for a retry', async () => {
    const { sched, cleanup } = freshScheduler();
    try {
      sched.start(async () => { throw new Error('provider unavailable'); }, () => {});
      const due = sched.create({ name: 'Will fail', prompt: 'p', cadence: 'every', everyMinutes: 5 }).task;
      const file = path.join(path.dirname(due.filePath), '..', '..', 'scheduled-tasks.json');
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      state.tasks.find((t) => t.id === due.id).nextRunAt = Date.now() - 1000;
      fs.writeFileSync(file, JSON.stringify(state));

      await sched.tick();
      const t = sched.list().find((x) => x.id === due.id);
      assert.equal(t.runs[0].status, 'failed');
      assert.equal(t.runs[0].error, 'provider unavailable');
      assert.equal(t.retryCount, 1);
      assert.ok(t.retryAt > Date.now());
      assert.match(t.waiting, /retrying automatically/);
      assert.equal(t.running, null);
    } finally { cleanup(); }
  });

  it('the window receives scheduler events under the name the page listens for', () => {
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    // `{ type: 'scheduled-task', ...evt }` let the event's own type win, so the
    // page never heard that a scheduled run had finished.
    assert.doesNotMatch(main, /broadcast\(\{\s*type:\s*'scheduled-task',\s*\.\.\.evt\s*\}\)/);
    assert.match(main, /broadcast\(\{\s*\.\.\.evt,\s*type:\s*'scheduled-task',\s*event:\s*evt && evt\.type\s*\}\)/);
    const view = fs.readFileSync(path.join(ROOT, 'src', 'components', 'AutomationsView.jsx'), 'utf8');
    assert.match(view, /data-testid="automation-live"/);
    // The folder picker must have an entry for the folder the automation uses.
    assert.match(view, /taskCwd && taskCwd !== cwd && !projects\.some\(\(p\) => p\.cwd === taskCwd\)/);
    assert.match(view, /data-testid="automation-cwd-path"/);
    assert.match(view, /reduceLiveRuns\(prev, evt\)/);
  });

  it('the page keeps a correct map of running automations from those events', async () => {
    const { formatElapsed, reduceLiveRuns } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'automationLive.js')).href);
    let live = {};
    live = reduceLiveRuns(live, { type: 'scheduled-task', event: 'started', taskId: 'a', trigger: 'scheduled', startedAt: 1000 });
    assert.deepEqual(live, { a: { startedAt: 1000, trigger: 'scheduled', note: '' } });
    live = reduceLiveRuns(live, { type: 'scheduled-task', event: 'progress', taskId: 'a', note: 'Running npm test' });
    assert.equal(live.a.note, 'Running npm test');
    assert.equal(live.a.startedAt, 1000);
    // Progress for a run whose start was missed (page opened mid-run) still shows.
    live = reduceLiveRuns(live, { type: 'scheduled-task', event: 'progress', taskId: 'b', note: 'Reading a file', startedAt: 500 });
    assert.equal(live.b.startedAt, 500);
    live = reduceLiveRuns(live, { type: 'scheduled-task', event: 'ran', taskId: 'a' });
    assert.deepEqual(Object.keys(live), ['b']);
    // Anything else leaves the map untouched (same object: no re-render).
    assert.equal(reduceLiveRuns(live, { type: 'scheduled-session', taskId: 'b' }), live);
    assert.equal(reduceLiveRuns(live, { type: 'scheduled-task', event: 'ran', taskId: 'zzz' }), live);

    assert.equal(formatElapsed(0), '0:00');
    assert.equal(formatElapsed(7400), '0:07');
    assert.equal(formatElapsed(161000), '2:41');
    assert.equal(formatElapsed(3800000), '1:03:20');
    assert.equal(formatElapsed(-5), '0:00');
  });
});

describe('Automations — progress lines', () => {
  it('the last line of a burst always reaches the page', async () => {
    const { sched, cleanup } = freshScheduler();
    try {
      const events = [];
      const g = gate();
      const entered = gate();
      sched.start(async ({ onProgress }) => {
        onProgress('Getting ready');
        onProgress('Running a command');
        onProgress('Running ls -la'); // milliseconds later: must not be dropped
        entered.open();
        await g.wait;
        return 'ok';
      }, (e) => events.push(e));
      const id = sched.create({ name: 'Burst', prompt: 'p', cadence: 'manual' }).task.id;
      const pending = sched.runNow(id);
      await entered.wait;
      assert.deepEqual(events.filter((e) => e.type === 'progress').map((e) => e.note), ['Getting ready']);
      assert.equal(sched.list().find((t) => t.id === id).running.note, 'Running ls -la');
      await new Promise((r) => setTimeout(r, 1150));
      assert.deepEqual(events.filter((e) => e.type === 'progress').map((e) => e.note), ['Getting ready', 'Running ls -la']);
      assert.deepEqual(Object.keys(sched.list().find((t) => t.id === id).running).sort(), ['note', 'startedAt', 'trigger']);
      g.open();
      await pending;
    } finally { cleanup(); }
  });
});

describe('Automations — file watch', () => {
  it('fires on a change, and its own writes do not start it again', async () => {
    const { tmp, sched, cleanup } = freshScheduler();
    try {
      const proj = path.join(tmp, 'proj');
      fs.mkdirSync(proj, { recursive: true });
      let calls = 0;
      const ran = gate();
      sched.start(async ({ trigger, watchFile }) => {
        calls += 1;
        // The run writes into the folder it watches, as real automations do.
        fs.writeFileSync(path.join(proj, 'report.md'), 'run ' + calls);
        fs.mkdirSync(path.join(proj, '.autobot'), { recursive: true });
        fs.writeFileSync(path.join(proj, '.autobot', 'MINDMAP.md'), 'map ' + calls);
        ran.open();
        return { output: `${trigger}:${watchFile}`, convId: 'w' + calls };
      }, () => {});
      const made = sched.create({ name: 'Watcher', prompt: 'p', cwd: proj, triggers: [{ type: 'watch', watchGit: false, debounceMs: 100 }] });
      assert.equal(made.ok, true);
      await new Promise((r) => setTimeout(r, 400)); // let the watcher attach
      fs.writeFileSync(path.join(proj, 'input.txt'), 'changed');
      // On a loaded machine the first event can be missed while the watcher
      // attaches: touch the file again until the run starts (at most ~8 s).
      let fired = false;
      ran.wait.then(() => { fired = true; });
      for (let i = 0; i < 16 && !fired; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if (!fired) fs.writeFileSync(path.join(proj, 'input.txt'), 'changed ' + i);
      }
      await ran.wait;
      await new Promise((r) => setTimeout(r, 1200)); // time for an echo to fire, if it were going to
      const t = sched.list().find((x) => x.id === made.task.id);
      assert.equal(calls, 1, 'one change, one run');
      assert.equal(t.runs[0].trigger, 'watch');
      // macOS sometimes reports the watched folder instead of the file under load.
      assert.match(t.runs[0].output, /^watch:(input\.txt|proj)$/);
      const src = fs.readFileSync(path.join(ROOT, 'electron', 'scheduler.js'), 'utf8');
      assert.match(src, /WATCH_SETTLE_MS = 5000/);
    } finally { cleanup(); }
  });
});

describe('Automations — what a run records', () => {
  const { scheduledProgressNote, unattendedNote, recordScheduledEvent } = require('../electron/scheduled-run-trace');

  it('records the model and tools from the events the agent loop really sends', () => {
    // The runner listened for `route`, `tool_start` and `tool_end`, which nothing
    // emits: every saved run showed 0 tools and the default row's model name.
    const st = { out: '', toolTraces: [], usedModel: 'grok-4.7', autoRouted: null };
    recordScheduledEvent({ type: 'model', model: 'claude-sonnet-5-5', autoRouted: { tier: 'heavy' } }, st);
    recordScheduledEvent({ type: 'tool', id: 'a1', name: 'Bash', args: {} }, st);
    recordScheduledEvent({ type: 'tool', id: 'a1', name: 'Bash', args: { command: 'npm test' } }, st);
    recordScheduledEvent({ type: 'tool', id: 'a2', name: 'Read', args: { file_path: '/p/src/app.js' } }, st);
    recordScheduledEvent({ type: 'toolResult', id: 'a1', result: '31 passing', isError: false }, st);
    recordScheduledEvent({ type: 'toolResult', id: 'a2', result: 'boom', isError: true }, st);
    recordScheduledEvent({ type: 'delta', text: 'All ' }, st);
    recordScheduledEvent({ type: 'delta', text: 'green.' }, st);

    assert.equal(st.usedModel, 'claude-sonnet-5-5');
    assert.equal(st.sawModel, true);
    assert.deepEqual(st.autoRouted, { tier: 'heavy' });
    assert.equal(st.toolTraces.length, 2, 'a call announced twice is one row');
    assert.deepEqual(st.toolTraces[0].args, { command: 'npm test' });
    assert.equal(st.toolTraces[0].status, 'done');
    assert.equal(st.toolTraces[0].output, '31 passing');
    assert.equal(st.toolTraces[1].status, 'error');
    assert.equal(st.out, 'All green.');
  });

  it('says in plain words what a run is doing', () => {
    assert.equal(scheduledProgressNote({ type: 'tool', name: 'Bash', args: { command: 'npm test' } }), 'Running npm test');
    assert.equal(scheduledProgressNote({ type: 'tool', name: 'Read', args: { file_path: '/a/b/src/app.js' } }), 'Reading src/app.js');
    assert.equal(scheduledProgressNote({ type: 'tool', name: 'Grep', args: { pattern: 'TODO' } }), 'Searching TODO');
    assert.equal(scheduledProgressNote({ type: 'model', model: 'account:claude::claude-sonnet-5-5' }), 'Working with claude-sonnet-5-5');
    assert.equal(scheduledProgressNote({ type: 'delta', text: 'x' }), 'Writing the result');
    assert.equal(scheduledProgressNote({ type: 'tool', name: 'Bash', args: {} }), 'Running a command');
    assert.equal(scheduledProgressNote({ type: 'tool', name: 'Read' }), 'Reading a file');
    assert.equal(scheduledProgressNote({ type: 'usage' }), '');
    assert.equal(scheduledProgressNote(null), '');
  });

  it('tells the model the run is unattended, and read-only in plan mode', () => {
    const auto = unattendedNote('auto');
    assert.match(auto, /unattended/);
    assert.match(auto, /do not say you will report later/);
    assert.doesNotMatch(auto, /read-only/);
    assert.match(unattendedNote('plan'), /read-only: do not change files/);
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8');
    assert.match(src, /content: unattendedNote\(permMode\) \+ userContent/);
    assert.match(src, /recordScheduledEvent\(evt, trace\)/);
  });
});
