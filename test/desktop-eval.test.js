'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The 50-task desktop benchmark (evals/desktop): task schema, the runner with a
// fake driver, the independent checks and the fixture server. The real run drives
// the mouse and keyboard, so it must refuse under node --test — checked here too.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { TASKS } = require('../evals/desktop/tasks');
const S = require('../evals/desktop/schema');
const R = require('../evals/desktop/runner');
const F = require('../evals/desktop/fixtures');
const RUN = require('../evals/desktop/run');

const ROOT = path.join(__dirname, '..');

test('the suite is exactly 50 valid tasks across the six areas, each with an independent check', () => {
  assert.strictEqual(TASKS.length, 50);
  assert.deepStrictEqual(S.validateSuite(TASKS), []);
  const per = {};
  for (const t of TASKS) per[t.category] = (per[t.category] || 0) + 1;
  for (const c of S.CATEGORIES) assert.ok(per[c] >= 5, `${c}: ${per[c]}`);
  for (const t of TASKS) {
    assert.ok(t.steps.length > 0 && t.check, t.id);
    // System Settings tasks only read: no step may type or press keys there.
    if (t.category === 'settings') assert.ok(t.steps.every((s) => ['open_url', 'wait'].includes(s.op)), `${t.id} changes nothing`);
  }
});

test('the schema catches broken tasks', () => {
  const good = TASKS[0];
  assert.deepStrictEqual(S.validateTask(good), []);
  assert.match(S.validateTask({ ...good, id: 'Bad Id' }).join(), /kebab-case/);
  assert.match(S.validateTask({ ...good, category: 'games' }).join(), /unknown category/);
  assert.match(S.validateTask({ ...good, steps: [] }).join(), /needs scripted steps/);
  assert.match(S.validateTask({ ...good, steps: [{ op: 'teleport' }] }).join(), /unknown op/);
  assert.match(S.validateTask({ ...good, steps: [{ op: 'ax_click', app: 'X' }] }).join(), /needs query or role/);
  assert.match(S.validateTask({ ...good, check: { type: 'clipboard' } }).join(), /needs equals, contains, number or matches/);
  assert.match(S.validateTask({ ...good, check: { type: 'all', checks: [] } }).join(), /non-empty/);
  assert.match(S.validateTask({ ...good, fixtures: { files: { '../escape.txt': 'x' } } }).join(), /inside \{dir\}/);
  assert.match(S.validateSuite([good, good]).join(), /duplicate id/);
});

test('numbers are read the way apps show them', () => {
  assert.strictEqual(R.parseShownNumber('‎42'), 42);
  assert.strictEqual(R.parseShownNumber('−42'), -42, 'Unicode minus');
  assert.strictEqual(R.parseShownNumber('3,75'), 3.75, 'decimal comma');
  assert.strictEqual(R.parseShownNumber('1,234.5'), 1234.5);
  assert.ok(Number.isNaN(R.parseShownNumber('Seven')));
  assert.ok(R.matchText('62.5', { number: 62.5 }));
  assert.ok(R.matchText(' final ', { equals: 'final' }));
  assert.ok(R.matchText('line one\nline two', { matches: 'line one\\s+line two' }));
  assert.ok(!R.matchText('abc', { contains: 'x' }));
});

test('templates fill {dir}, {dirname} and {base} everywhere', () => {
  const out = R.fill({ a: '{dir}/x', b: ['{base}/p', { c: '{dirname}' }], n: 3 }, { dir: '/t/run-1', dirname: 'run-1', base: 'http://h' });
  assert.deepStrictEqual(out, { a: '/t/run-1/x', b: ['http://h/p', { c: 'run-1' }], n: 3 });
});

function fakeDriver(state = {}) {
  const calls = [];
  const d = { calls, clipboard: state.clipboard || '', axItems: state.axItems || [], titles: state.titles || [] };
  for (const op of Object.keys(S.STEP_OPS)) d[op] = async (s) => { calls.push(s); if (state.on && state.on[op]) await state.on[op](s, d); };
  d.axFind = async () => d.axItems;
  d.clipboardRead = async () => d.clipboard;
  d.windowTitles = async () => d.titles;
  return d;
}

test('runner: setup, steps, check, cleanup; success rate and median time in the summary', async () => {
  let t = 0;
  const tasks = [
    { id: 'a-pass', category: 'calculator', app: 'Calculator', title: 't', prompt: 'p', setup: [{ op: 'open_app', app: 'Calculator' }], steps: [{ op: 'type', text: '6*7=' }], check: { type: 'ax_text', app: 'Calculator', number: 42 } },
    { id: 'b-fail', category: 'calculator', app: 'Calculator', title: 't', prompt: 'p', steps: [{ op: 'type', text: '1' }], check: { type: 'clipboard', equals: 'nope' }, cleanup: [{ op: 'close_document', app: 'Calculator' }] },
    { id: 'c-throw', category: 'textedit', app: 'TextEdit', title: 't', prompt: 'p', steps: [{ op: 'key', keys: 'boom' }], check: { type: 'clipboard', equals: 'x' }, cleanup: [{ op: 'close_document', app: 'TextEdit' }] },
  ];
  const driver = fakeDriver({ axItems: [{ role: 'AXStaticText', value: '‎42' }], on: { key: async () => { throw new Error('key failed'); } } });
  const { summary, results } = await R.runSuite({ tasks, driver, now: () => (t += 100), tmpRoot: os.tmpdir(), settleMs: 0 });
  assert.deepStrictEqual(results.map((r) => [r.id, r.passed]), [['a-pass', true], ['b-fail', false], ['c-throw', false]]);
  assert.match(results[2].error, /key failed/);
  assert.strictEqual(summary.total, 3);
  assert.strictEqual(summary.passed, 1);
  assert.strictEqual(summary.successRate, 0.333);
  assert.ok(Number.isFinite(summary.medianMs));
  assert.deepStrictEqual(summary.byCategory, { calculator: { total: 2, passed: 1 }, textedit: { total: 1, passed: 0 } });
  assert.strictEqual(driver.calls.filter((c) => c.op === 'close_document').length, 2, 'cleanup runs even after a failure');
});

test('runner: fixtures live in a fresh temp folder per task and are removed after', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-desk-'));
  let seenDir = '';
  const task = {
    id: 'finder-x', category: 'finder', app: 'Finder', title: 't', prompt: 'p',
    fixtures: { files: { 'a.txt': 'alpha' }, dirs: ['deep'] },
    steps: [{ op: 'open_path', path: '{dir}' }],
    check: { type: 'all', checks: [{ type: 'file', path: '{dir}/a.txt', contains: 'alpha' }, { type: 'file', path: '{dir}/deep', dir: true }, { type: 'no_file', path: '{dir}/b.txt' }] },
  };
  const driver = fakeDriver({ on: { open_path: async (s) => { seenDir = s.path; } } });
  const { results } = await R.runSuite({ tasks: [task], driver, tmpRoot: root, settleMs: 0 });
  assert.strictEqual(results[0].passed, true, results[0].detail || results[0].error);
  assert.ok(seenDir.startsWith(fs.realpathSync(root)) && path.basename(seenDir).startsWith('finder-x-'));
  assert.strictEqual(fs.existsSync(seenDir), false, 'removed after the task');
  fs.rmSync(root, { recursive: true, force: true });
});

test('runner: a hung step times out instead of stalling the whole run', async () => {
  const task = { id: 'slow', category: 'textedit', app: 'TextEdit', title: 't', prompt: 'p', timeoutMs: 1000, steps: [{ op: 'wait', ms: 10 }], check: { type: 'clipboard', equals: '' } };
  const driver = fakeDriver({ on: { wait: () => new Promise(() => {}) } });
  const { results } = await R.runSuite({ tasks: [task], driver, settleMs: 0 });
  assert.match(results[0].error, /slow steps timed out after 1000 ms/);
});

test('agent mode hands over the filled prompt and still runs the independent check', async () => {
  const prompts = [];
  const task = TASKS.find((t) => t.id === 'x-finder-copy-path');
  const driver = fakeDriver();
  const agent = async (prompt) => { prompts.push(prompt); driver.clipboard = `${prompt.match(/showing (\S+),/)[1]}/a.txt`; };
  const { results, summary } = await R.runSuite({ tasks: [task], driver, mode: 'agent', agent, settleMs: 0 });
  assert.match(prompts[0], /^In the Finder window showing \/\S*x-finder-copy-path-\S+, copy the full path of a\.txt/);
  assert.ok(!prompts[0].includes('{dir}'), 'templates are filled');
  assert.strictEqual(results[0].passed, true, results[0].detail);
  assert.strictEqual(summary.mode, 'agent');
  assert.ok(!driver.calls.some((c) => c.op === 'type'), 'the scripted steps do not run in agent mode');
  await assert.rejects(R.runSuite({ tasks: [task], driver, mode: 'agent' }), /needs an agent/);
});

test('checks: window titles, clipboard numbers, the accessibility tree', async () => {
  const driver = fakeDriver({ titles: ['Displays', 'Other'], clipboard: '‎42', axItems: [{ role: 'AXTextArea', value: 'hello world' }] });
  assert.strictEqual((await R.evaluateCheck({ type: 'window_title', app: 'System Settings', contains: 'displays' }, { driver })).passed, true);
  assert.strictEqual((await R.evaluateCheck({ type: 'clipboard', number: 42 }, { driver })).passed, true);
  assert.strictEqual((await R.evaluateCheck({ type: 'ax_text', app: 'TextEdit', role: 'textarea', equals: 'hello world' }, { driver })).passed, true);
  const miss = await R.evaluateCheck({ type: 'ax_text', app: 'TextEdit', equals: 'bye' }, { driver });
  assert.strictEqual(miss.passed, false);
  assert.match(miss.detail, /no element text matched/);
});

test('fixture server: pages have labelled controls, and submissions are recorded for the check', async () => {
  for (const tpl of ['name', 'contact', 'checkbox', 'radio', 'select', 'textarea', 'enter', 'tab', 'counter', 'link']) {
    assert.doesNotMatch(F.renderTemplate(tpl, 'k'), /No such page/, tpl);
  }
  assert.match(F.renderTemplate('name', 'web-name'), /<label for="name">Full name<\/label>/);
  assert.match(F.renderTemplate('name', '<x>'), /action="\/submit\/%3Cx%3E"/, 'keys are escaped');
  const srv = await F.startFixtureServer();
  try {
    assert.match(srv.base, /^http:\/\/127\.0\.0\.1:\d+$/);
    const page = await (await fetch(`${srv.base}/page/contact/web-contact`)).text();
    assert.match(page, /Email address/);
    await fetch(`${srv.base}/submit/web-contact`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'name=Grace+Hopper&email=grace%40example.test' });
    await fetch(`${srv.base}/event/web-counter?count=3`);
    await fetch(`${srv.base}/visited/web-link`);
    const contact = TASKS.find((t) => t.id === 'web-contact').check;
    assert.strictEqual((await R.evaluateCheck(contact, { driver: fakeDriver(), records: srv.records })).passed, true);
    assert.strictEqual((await R.evaluateCheck(TASKS.find((t) => t.id === 'web-counter').check, { driver: fakeDriver(), records: srv.records })).passed, true);
    assert.strictEqual((await R.evaluateCheck(TASKS.find((t) => t.id === 'web-link').check, { driver: fakeDriver(), records: srv.records })).passed, true);
    const none = await R.evaluateCheck(TASKS.find((t) => t.id === 'web-name').check, { driver: fakeDriver(), records: srv.records });
    assert.strictEqual(none.passed, false);
    assert.match(none.detail, /sent nothing/);
  } finally { await srv.close(); }
});

test('the real run refuses under node --test and without --yes; it is never part of npm test', () => {
  assert.throws(() => RUN.assertMayDriveScreen({ env: { NODE_TEST_CONTEXT: 'child' }, args: { yes: true }, platform: 'darwin' }), /never runs under node --test/);
  assert.throws(() => RUN.assertMayDriveScreen({ env: {}, args: {}, platform: 'darwin' }), /--yes/);
  assert.throws(() => RUN.assertMayDriveScreen({ env: {}, args: { yes: true }, platform: 'linux' }), /macOS apps/);
  assert.doesNotThrow(() => RUN.assertMayDriveScreen({ env: { AKRON_DESKTOP_EVAL: '1' }, args: {}, platform: 'darwin' }));
  // The CLI itself, with this test's environment (NODE_TEST_CONTEXT set): refuses before any input.
  const r = spawnSync(process.execPath, [path.join(ROOT, 'evals', 'desktop', 'run.js'), '--yes', '--only', 'calc-add'], { encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /never runs under node --test/);
  const list = spawnSync(process.execPath, [path.join(ROOT, 'evals', 'desktop', 'run.js'), '--validate'], { encoding: 'utf8', timeout: 20000 });
  assert.match(list.stdout, /50 tasks, schema OK/);
  const runner = fs.readFileSync(path.join(ROOT, 'scripts', 'run-tests.js'), 'utf8');
  assert.doesNotMatch(runner, /evals/, 'npm test only runs test/ and mobile/test/');
  assert.deepStrictEqual(RUN.parseArgs(['--yes', '--only', 'a,b', '--mode', 'agent', '--agent-cmd', 'akron -p {prompt}']).only, ['a', 'b']);
  assert.deepStrictEqual(RUN.selectTasks(TASKS, { category: 'settings' }).length, 7);
});
