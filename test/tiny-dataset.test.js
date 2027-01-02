'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Training data for Akron Tiny: off unless switched on, scrubbed, local, capped,
// and convertible into training pairs.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tiny-data-'));
const prevHome = process.env.AUTOBOT_HOME;
const prevFlag = process.env.AKRON_TINY_DATA;
process.env.AUTOBOT_HOME = tmp;
delete process.env.AKRON_TINY_DATA;
const td = require('../electron/tiny-dataset');

// The whole file runs against a temporary data folder, restored only after the
// LAST test. (Restoring it at the end of the first group once let the second
// group clear and write the real ~/.autobot/tiny-dataset.)
after(() => {
  if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome;
  if (prevFlag === undefined) delete process.env.AKRON_TINY_DATA; else process.env.AKRON_TINY_DATA = prevFlag;
  fs.rmSync(tmp, { recursive: true, force: true });
});
function isolated() {
  process.env.AUTOBOT_HOME = tmp;
  delete process.env.AKRON_TINY_DATA;
  assert.ok(td.dir().startsWith(tmp + path.sep), 'tests must never touch the real data folder: ' + td.dir());
  td.setCollecting(false);
  td.clear();
}

describe('Akron Tiny training data', () => {
  beforeEach(isolated);

  it('records nothing until the user switches it on', () => {
    assert.equal(td.collecting(), false);
    assert.equal(td.add({ kind: 'turn', prompt: 'fix the login bug' }), false);
    assert.equal(td.stats().count, 0);

    td.setCollecting(true);
    assert.equal(td.collecting(), true);
    assert.equal(td.add({ kind: 'turn', prompt: 'fix the login bug' }), true);
    assert.equal(td.stats().count, 1);
    assert.equal(td.add({ kind: 'something-else', prompt: 'x' }), false, 'unknown kinds are refused');

    // The environment switch wins both ways.
    assert.equal(td.collecting({ AKRON_TINY_DATA: 'off' }), false);
    td.setCollecting(false);
    assert.equal(td.collecting({ AKRON_TINY_DATA: 'on' }), true);
  });

  it('stays in the user data folder, readable only by the user', () => {
    td.setCollecting(true);
    td.add({ kind: 'turn', prompt: 'hello' });
    assert.equal(td.dir(), path.join(tmp, 'tiny-dataset'));
    const files = fs.readdirSync(td.dir()).filter((f) => f.startsWith('samples-'));
    assert.equal(files.length, 1);
    assert.match(files[0], /^samples-\d{4}-\d{2}\.jsonl$/);
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(td.dir(), files[0])).mode & 0o077, 0);
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'tiny-dataset.js'), 'utf8');
    assert.doesNotMatch(src, /https?:\/\/|fetch\(|require\('(https?|net)'\)/, 'the module has no way to send anything');
  });

  it('removes keys, emails and home folders and cuts long text', () => {
    const dirty = 'Use sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA and mail me at someone@example.com, project in /Users/someone/work/app. ' + 'x'.repeat(5000);
    const out = td.clean(dirty);
    assert.doesNotMatch(out, /sk-ant-api03-AAAA/);
    assert.doesNotMatch(out, /someone@example\.com/);
    assert.doesNotMatch(out, /\/Users\/someone/);
    assert.ok(out.length <= td.MAX_TEXT);
    assert.equal(td.clean(null), '');
    assert.equal(td.clean('  two   spaces  '), 'two spaces');
  });

  it('writes one record per turn with what the turn turned out to need', () => {
    td.setCollecting(true);
    let t = 1000;
    const rec = td.turnRecorder({
      messages: [{ role: 'user', content: 'earlier' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'Add a dark mode toggle to the settings page' }],
      routingMode: 'auto', swarm: false, trivial: false, source: 'chat', now: () => (t += 500),
    });
    rec.see({ type: 'model', model: 'account:claude::claude-sonnet-5-5', autoRouted: { tier: 3, role: 'coder', reason: 'multi-file UI change', via: 'deepseek' } });
    rec.see({ type: 'tool', id: 'a', name: 'Read', args: {} });
    rec.see({ type: 'tool', id: 'a', name: 'Read', args: { file_path: 'x' } }); // announced twice
    rec.see({ type: 'tool', id: 'b', name: 'Edit', args: {} });
    rec.see({ type: 'tool', id: 'c', name: 'Read', args: {} });
    rec.see({ type: 'orchestrator', from: 'a', to: 'b', reason: 'rate limit' });
    rec.see({ type: 'done', usage: { prompt_tokens: 900, completion_tokens: 100, total_tokens: 1000 } });
    rec.see({ type: 'done', usage: {} }); // a second `done` must not write a second record
    assert.equal(rec.finish({ error: new Error('late') }), false);

    const all = td.readAll();
    assert.equal(all.length, 1);
    const s = all[0];
    assert.equal(s.kind, 'turn');
    assert.equal(s.source, 'chat');
    assert.equal(s.prompt, 'Add a dark mode toggle to the settings page');
    assert.equal(s.model, 'claude-sonnet-5-5');
    assert.deepEqual(s.route, { tier: 3, role: 'coder', reason: 'multi-file UI change', via: 'deepseek' });
    assert.deepEqual(s.labels, { trivial: false, needs_tools: true, team: false, tools: ['Read', 'Edit'], toolCalls: 3 });
    assert.equal(s.context.turns, 2);
    assert.equal(s.context.mode, 'auto');
    assert.equal(s.outcome.ok, true);
    assert.equal(s.outcome.failovers, 1);
    assert.deepEqual(s.outcome.tokens, { prompt: 900, completion: 100, total: 1000 });
    assert.ok(s.outcome.ms > 0);
  });

  it('takes the turn\'s tokens from the running usage when the end event carries none (CLI turns)', () => {
    td.setCollecting(true);
    const rec = td.turnRecorder({ messages: [{ role: 'user', content: 'build the clinic app' }] });
    rec.see({ type: 'usage', usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 } });
    rec.see({ type: 'usage', usage: { prompt_tokens: 150000, completion_tokens: 21000, total_tokens: 171000 } });
    rec.see({ type: 'usage', subrun: true, usage: { total_tokens: 5 } }); // a sub-agent's own count is not the turn's
    rec.see({ type: 'done', usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
    assert.deepEqual(td.readAll().pop().outcome.tokens, { prompt: 150000, completion: 21000, total: 171000 });
  });

  it('records a turn that threw, a team turn, and drops the automation note', () => {
    td.setCollecting(true);
    const failed = td.turnRecorder({ messages: [{ role: 'user', content: 'deploy to production' }] });
    failed.see({ type: 'model', model: 'grok-4.7' });
    assert.equal(failed.finish({ error: new Error('provider unavailable') }), true);

    const team = td.turnRecorder({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Build a booking site with 7 pages' }, { type: 'image_url', image_url: {} }] }], swarm: true });
    team.see({ type: 'swarm', phase: 'plan' });
    team.see({ type: 'done', usage: {} });

    const auto = td.turnRecorder({ source: 'automation', messages: [{ role: 'user', content: '[Automation run — unattended. Nobody is watching.]\n\nList TODO comments' }] });
    auto.see({ type: 'done', usage: {} });

    const [a, b, c] = td.readAll();
    assert.equal(a.outcome.ok, false);
    assert.equal(a.outcome.error, 'provider unavailable');
    assert.equal(b.labels.team, true);
    assert.equal(b.context.hasImages, true);
    assert.equal(b.prompt, 'Build a booking site with 7 pages');
    assert.equal(c.prompt, 'List TODO comments');
    assert.equal(c.source, 'automation');
  });

  it('turns records into training pairs, and skips turns that teach nothing', () => {
    const ok = { ok: true, stopped: false };
    const pairs = (s) => td.toTrainingPairs(s).map((p) => [p.task, JSON.parse(p.assistant)]);

    assert.deepEqual(pairs({ kind: 'turn', prompt: 'hi', labels: { trivial: true, needs_tools: false, team: false, tools: [], toolCalls: 0 }, outcome: ok }),
      [['route', { tier: 'trivial', needs_tools: false, team: false }]]);
    assert.deepEqual(pairs({ kind: 'turn', prompt: 'fix the test', route: { tier: 3 }, labels: { needs_tools: true, team: false, tools: ['Read', 'Bash'], toolCalls: 6 }, outcome: ok }),
      [['route', { tier: 'heavy', needs_tools: true, team: false }], ['tools', { tools: ['Read', 'Bash'] }]]);
    assert.equal(td.tierOf({ labels: { toolCalls: 2 } }), 'small');
    assert.equal(td.tierOf({ labels: { toolCalls: 40 } }), 'critical');
    assert.equal(td.tierOf({ labels: { team: true, toolCalls: 1 } }), 'critical');
    assert.equal(td.tierOf({ route: { tier: 5 }, labels: {} }), 'critical');

    assert.deepEqual(td.toTrainingPairs({ kind: 'turn', prompt: 'x', labels: {}, outcome: { ok: false } }), [], 'a failed turn is not an example');
    assert.deepEqual(td.toTrainingPairs({ kind: 'turn', prompt: 'x', labels: {}, outcome: { ok: true, stopped: true } }), [], 'a stopped turn is not an example');

    const tri = td.toTrainingPairs({ kind: 'triage', action: 'queue', task: 'Building a site', message: 'after this, update the README' });
    assert.equal(tri[0].task, 'triage');
    assert.match(tri[0].user, /^Running task: Building a site\nNew message: after this/);
    assert.deepEqual(JSON.parse(tri[0].assistant), { action: 'queue' });
    assert.deepEqual(td.toTrainingPairs({ kind: 'triage', action: 'explode', message: 'x' }), []);

    const rc = td.toTrainingPairs({ kind: 'recap', recent: 'USER: a\n\nASSISTANT: b', summary: 'Did b.', prompts: ['one', 'two', 'three', 'four'] });
    assert.deepEqual(JSON.parse(rc[0].assistant), { summary: 'Did b.', prompts: ['one', 'two', 'three'] });
    assert.deepEqual(td.toTrainingPairs({ kind: 'recap', recent: 'x', prompts: ['only one'] }), []);
  });

  it('exports a chat-format training file and can delete everything', () => {
    td.setCollecting(true);
    td.add({ kind: 'turn', prompt: 'rename foo to bar', labels: { needs_tools: true, team: false, tools: ['Edit'], toolCalls: 1 }, outcome: { ok: true } });
    td.add({ kind: 'triage', action: 'steer_agent', task: 'Building a site', message: 'also add a footer' });
    td.add({ kind: 'recap', recent: 'USER: a', summary: 's', prompts: ['p1', 'p2', 'p3'] });
    const st = td.stats();
    assert.deepEqual(st.byKind, { turn: 1, triage: 1, recap: 1 });
    assert.ok(st.bytes > 0);
    assert.equal(st.full, false);

    const out = td.exportTrainset(path.join(tmp, 'out', 'trainset.jsonl'));
    assert.deepEqual(out.counts, { route: 1, tools: 1, triage: 1, recap: 1 });
    const lines = fs.readFileSync(out.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 4);
    for (const l of lines) {
      assert.deepEqual(l.messages.map((m) => m.role), ['system', 'user', 'assistant']);
      assert.doesNotThrow(() => JSON.parse(l.messages[2].content));
    }

    assert.equal(td.clear().count, 0);
    assert.equal(td.collecting(), true, 'deleting the data does not switch collecting off');
  });

  it('the window can add a queued message or a cloud summary, and nothing else', () => {
    const runs = new Map([['r1', { convId: 'c1', tinyTask: 'Building a site' }]]);
    const queued = { kind: 'triage', action: 'queue', convId: 'c1', message: 'after this, update the README for someone@example.com' };
    assert.deepEqual(td.sampleFromWindow(queued, runs), { ok: false }, 'nothing while collecting is off');
    td.setCollecting(true);
    assert.equal(td.taskOf([{ role: 'user', content: 'Build a booking site' }]), 'Build a booking site');
    assert.deepEqual(td.sampleFromWindow(queued, runs), { ok: true });
    assert.deepEqual(td.sampleFromWindow({ ...queued, convId: 'not-running' }, runs), { ok: false });
    assert.deepEqual(td.sampleFromWindow({ kind: 'recap', recent: 'USER: a', summary: 's', prompts: ['p1', 'p2'] }, runs), { ok: true });
    assert.deepEqual(td.sampleFromWindow({ kind: 'recap', recent: 'x', prompts: ['one'] }, runs), { ok: false });
    // The window cannot write a turn record or a "steer" it did not send.
    assert.deepEqual(td.sampleFromWindow({ kind: 'turn', prompt: 'forged' }, runs), { ok: false });
    assert.deepEqual(td.sampleFromWindow({ kind: 'triage', action: 'steer_agent', convId: 'c1', message: 'x' }, runs), { ok: false });
    assert.equal(td.noteSteer({ tinyTask: 'Building a site' }, 'also add a footer'), true);
    assert.equal(td.noteSteer({}, ''), false);

    const all = td.readAll();
    assert.deepEqual(all.map((x) => [x.kind, x.action || '']), [['triage', 'queue'], ['recap', ''], ['triage', 'steer_agent']]);
    assert.equal(all[0].task, 'Building a site');
    assert.doesNotMatch(all[0].message, /someone@example\.com/, 'text from the window is scrubbed too');
    td.setCollecting(false);
    assert.equal(td.taskOf([{ role: 'user', content: 'x' }]), '');
  });

  it('only user turns are recorded, and the window can only add the two kinds it owns', () => {
    const llm = require('./helpers/split-src').readSplit('electron/llm.js');
    assert.match(llm, /!opts\.tinyRecord \|\| opts\._chunked \|\| Number\(opts\.depth\) > 0 \|\| !tinyData\.collecting\(\)/);
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    assert.match(main, /tinyRecord: 'chat'/);
    assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8'), /tinyRecord: checkin \? '' : 'automation'/);
    // Swarm workers, sub-agents and probes must not opt in.
    for (const f of ['swarm.js', 'cowork.js', 'workflow.js', 'tools.js', 'daemon.js']) {
      assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'electron', f), 'utf8'), /tinyRecord/, f);
    }
    assert.match(main, /require\('\.\/tiny-dataset'\)\.registerIpc\(ipcMain, runs\)/);
    assert.match(main, /require\('\.\/tiny-dataset'\)\.noteSteer\(entry, note\)/);
    const card = fs.readFileSync(path.join(ROOT, 'src', 'components', 'settings', 'ExtendedSettingsPanels.jsx'), 'utf8');
    assert.match(card, /data-testid="akron-tiny-data-toggle"/);
    assert.match(card, /Nothing leaves this computer unless you turn on sharing below/);
    assert.doesNotMatch(card, /akron-tiny-remove/, 'Akron Tiny is a fixed part of the app: no Remove button');
    assert.match(card, /data-testid="akron-tiny-data-import"/);
  });
});

describe('Akron Tiny example memory', () => {
  const tm = require('../electron/tiny-memory');
  const turn = (prompt, labels, extra = {}) => ({ kind: 'turn', prompt, labels: { trivial: false, needs_tools: false, team: false, tools: [], toolCalls: 0, ...labels }, outcome: { ok: true, stopped: false }, ...extra });
  const SAMPLES = [
    turn('fix the failing login test in auth.test.js', { needs_tools: true, tools: ['Read', 'Edit', 'Bash'], toolCalls: 6 }),
    turn('fix the failing checkout test', { needs_tools: true, tools: ['Read', 'Edit', 'Bash'], toolCalls: 5 }),
    turn('run the tests and fix what fails', { needs_tools: true, tools: ['Bash', 'Edit'], toolCalls: 9 }),
    turn('what is a closure in javascript', {}),
    turn('explain what a promise is in javascript', {}),
    turn('what does this regex mean', {}),
    turn('build a complete booking website with seven pages and tests', { needs_tools: true, team: true, tools: ['Swarm'], toolCalls: 30 }),
    turn('build a complete inventory web app with reports and tests', { needs_tools: true, team: true, tools: ['Swarm'], toolCalls: 40 }),
    turn('hi there', { trivial: true }),
    turn('this one failed', { needs_tools: true, tools: ['Bash'], toolCalls: 2 }, { outcome: { ok: false } }),
  ];

  beforeEach(isolated);

  it('predicts what a new request needs from the most similar past ones', () => {
    const index = tm.buildIndex(SAMPLES);
    assert.equal(index.size, 9, 'a failed turn is not an example');

    const fix = tm.predict(index, 'fix the failing signup test');
    assert.equal(fix.needs_tools, true);
    assert.equal(fix.team, false);
    assert.ok(fix.tools.includes('Edit') && fix.tools.includes('Read'));

    const ask = tm.predict(index, 'what is hoisting in javascript');
    assert.equal(ask.needs_tools, false);
    assert.deepEqual(ask.tools, []);
    assert.equal(ask.tier, 'small');

    const big = tm.predict(index, 'build a complete clinic web app with tests');
    assert.equal(big.team, true);
    assert.equal(big.tier, 'critical');

    assert.equal(tm.predict(index, 'zzz qqq xyzzy'), null, 'nothing similar: it says it does not know');
    assert.equal(tm.predict(tm.buildIndex([]), 'anything'), null);
  });

  it('scores itself honestly: each example from the others, next to the guess-the-usual baseline', () => {
    const r = tm.evaluate(SAMPLES);
    assert.equal(r.examples, 9);
    assert.ok(r.answered >= 6);
    assert.ok(r.needsTools >= 80, 'needs tools ' + r.needsTools);
    assert.ok(r.baseline.needsTools > 50 && r.baseline.needsTools < 60, 'baseline is the share of the commoner answer');
    assert.equal(tm.evaluate([]).answered, 0);

    const live = tm.liveScore([
      turn('a', { needs_tools: true, toolCalls: 2 }, { predicted: { needs_tools: true, team: false, tier: 'small' } }),
      turn('b', { needs_tools: false }, { predicted: { needs_tools: true, team: false, tier: 'small' } }),
      turn('c', { needs_tools: false }),
    ]);
    assert.deepEqual(live, { turns: 2, needsTools: 50, team: 100, tier: 100 });
  });

  it('learns from each recorded turn at once, and guesses before the next one', () => {
    assert.equal(tm.predictNow('fix the failing login test'), null, 'off: no guesses');
    td.setCollecting(true);
    assert.equal(tm.predictNow('fix the failing login test'), null, 'no examples yet');
    for (const s of SAMPLES) td.add(s);
    const p = tm.predictNow('fix the failing payment test');
    assert.equal(p.needs_tools, true);

    // The guess is saved next to what the turn then really needed.
    const rec = td.turnRecorder({ messages: [{ role: 'user', content: 'fix the failing payment test' }], predicted: p });
    rec.see({ type: 'tool', id: 'x', name: 'Bash', args: {} });
    rec.see({ type: 'done', usage: {} });
    const saved = td.readAll().pop();
    assert.equal(saved.predicted.needs_tools, true);
    assert.equal(saved.labels.needs_tools, true);
    assert.equal(tm.report().live.turns, 1);
    assert.match(require('./helpers/split-src').readSplit('electron/llm.js'), /predicted: require\('\.\/tiny-memory'\)\.predictNow\(lastText\)/);
  });

  it('imports past conversations once, as examples', () => {
    const convs = [{
      id: 'c1',
      messages: [
        { id: 'u1', role: 'user', content: 'rename foo to bar in utils.js for someone@example.com' },
        { id: 'a1', role: 'assistant', content: 'Done.', model: 'account:claude::claude-sonnet-5-5', durationMs: 4000, ts: 1700000000000, tools: [{ id: 't1', name: 'Read' }, { id: 't2', name: 'Edit' }, { id: 't3', name: 'Read' }] },
        { id: 'u2', role: 'user', content: 'hi' },
        { id: 'a2', role: 'assistant', content: 'Hello!', model: 'Akron built-in' },
        { id: 'u3', role: 'user', content: 'build the whole site' },
        { id: 'a3', role: 'assistant', content: 'Built.', subAgents: [{ id: 's1' }], tools: [] },
        { id: 'u4', role: 'user', content: 'this one broke' },
        { id: 'a4', role: 'assistant', content: '', error: 'provider failed' },
      ],
    }];
    assert.deepEqual(td.importHistory(convs), { added: 0, skipped: 0 }, 'nothing while collecting is off');
    td.setCollecting(true);
    assert.deepEqual(td.importHistory(convs, { isTrivial: (t) => t === 'hi' }), { added: 4, skipped: 0 });
    assert.deepEqual(td.importHistory(convs), { added: 0, skipped: 4 }, 'a second import adds nothing');
    const [a, b, c, d] = td.readAll();
    assert.equal(a.source, 'history');
    assert.equal(a.ref, 'h:c1:a1');
    assert.doesNotMatch(a.prompt, /someone@example\.com/);
    assert.equal(a.model, 'claude-sonnet-5-5');
    assert.deepEqual(a.labels, { trivial: false, needs_tools: true, team: false, tools: ['Read', 'Edit'], toolCalls: 3 });
    assert.equal(b.labels.trivial, true);
    assert.equal(c.labels.team, true);
    assert.equal(d.outcome.ok, false);
    assert.equal(td.toTrainingPairs(d).length, 0);
  });
});

