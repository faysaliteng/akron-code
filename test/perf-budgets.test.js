'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 2, performance budgets: the budget logic and the report parsing only. The probes
// themselves (scripts/perf/run-budgets.js, electron/perf-probe.js) start the app and never run here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const B = require('../scripts/perf/budgets');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('perf-budgets.json: every platform resolves, with the roadmap targets', () => {
  const cfg = JSON.parse(read('perf-budgets.json'));
  for (const platform of ['darwin', 'linux', 'win32']) {
    const r = B.resolveBudgets(cfg, platform);
    assert.equal(r.platform, platform);
    assert.equal(r.budgets['coldStart.readyToShowMs'].max, 2000);
    assert.equal(r.budgets['coldStart.firstPaintMs'].max, 2000);
    assert.equal(r.budgets['firstToken.agentLoopMs'].max, 1500);
    assert.equal(r.budgets['frames.p95Ms'].max, 16.7);
    assert.equal(r.budgets['frames.p95Ms'].warnOnlyWithoutGpu, true);
    for (const [name, b] of Object.entries(r.budgets)) assert.ok(Number(b.max) > 0, `${platform} ${name} has a max`);
    assert.ok(r.runs >= 1 && r.frameSampleMs > 0 && r.timeoutMs > 0);
  }
  assert.deepEqual(B.resolveBudgets(cfg, 'linux').launchArgs, ['--no-sandbox']);
  assert.ok(B.resolveBudgets(cfg, 'linux').budgets['installer.maxMb'].max < B.resolveBudgets(cfg, 'darwin').budgets['installer.maxMb'].max);
});

test('resolveBudgets: platform values override defaults field by field', () => {
  const cfg = { tolerancePct: 5, runs: 2, defaults: { a: { max: 10, unit: 'ms' }, b: { max: 3 } }, platforms: { linux: { runs: 4, budgets: { a: { max: 20 } }, launchArgs: ['--x'] } } };
  const lin = B.resolveBudgets(cfg, 'linux');
  assert.deepEqual(lin.budgets.a, { max: 20, unit: 'ms' });
  assert.equal(lin.budgets.b.max, 3);
  assert.equal(lin.runs, 4);
  assert.deepEqual(lin.launchArgs, ['--x']);
  const mac = B.resolveBudgets(cfg, 'darwin');
  assert.equal(mac.budgets.a.max, 10);
  assert.equal(mac.runs, 2);
  assert.deepEqual(mac.launchArgs, []);
  assert.equal(B.resolveBudgets(null, 'linux').runs, 3);
});

test('percentile, median and frame stats', () => {
  assert.equal(B.percentile([], 95), null);
  assert.equal(B.percentile([5], 95), 5);
  const xs = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(B.percentile(xs, 95), 95);
  assert.equal(B.percentile(xs, 50), 50);
  assert.equal(B.percentile(xs, 100), 100);
  assert.equal(B.median([3, 1, 2]), 2);
  const frames = [...Array(95).fill(16.7), 33.4, 33.4, 50.1, 60, 70];
  const s = B.frameStats(frames);
  assert.equal(s.count, 100);
  assert.equal(s.p50Ms, 16.7);
  assert.equal(s.p95Ms, 16.7);
  assert.equal(s.p99Ms, 60);
  assert.equal(s.maxMs, 70);
  assert.equal(s.over50Ms, 3);
  assert.deepEqual(B.frameStats(null), { count: 0, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null, over50Ms: 0 });
  assert.equal(B.frameStats([0, -1, 'x', 20]).count, 1, 'junk deltas are dropped');
});

test('parseProbeOutput: the last PERF_PROBE_RESULT line, among Electron noise', () => {
  const stdout = [
    '[12345:ERROR:gpu_init.cc] something',
    'PERF_PROBE_RESULT {"times":{"mainStartAt":1}}',
    'PERF_PROBE_RESULT {not json',
    'other line',
    '2026-12-11 PERF_PROBE_RESULT {"times":{"mainStartAt":2},"turn":{"firstTokenMs":12}}',
    '',
  ].join('\n');
  assert.deepEqual(B.parseProbeOutput(stdout), { times: { mainStartAt: 2 }, turn: { firstTokenMs: 12 } });
  assert.equal(B.parseProbeOutput('nothing here'), null);
  assert.equal(B.parseProbeOutput(''), null);
  assert.deepEqual(B.parseProbeOutput('PERF_PROBE_RESULT {"a":1}\r\nPERF_PROBE_RESULT broken'), { a: 1 }, 'a broken last line falls back to the one before');
});

test('metricsFromProbe: times from the spawn, memory as main + renderer, frames as p95', () => {
  const probe = {
    times: { processCreatedAt: 1050, mainStartAt: 1300, readyToShowAt: 2600, pageLoadedAt: 2700, firstPaintAt: 2800.4, firstContentfulPaintAt: 2750 },
    memory: { afterStart: { mainMb: 200.4, rendererMb: 300.2, totalMb: 700 }, afterTurn: { mainMb: 220, rendererMb: 410, totalMb: 900.6 } },
    turn: { firstTokenMs: 432.6, frameDeltas: [16.7, 16.7, 16.6, 33.3] },
    gpu: { enabled: true },
  };
  const m = B.metricsFromProbe(probe, { spawnedAt: 1000 });
  assert.equal(m['coldStart.readyToShowMs'], 1600);
  assert.equal(m['coldStart.firstPaintMs'], 1800);
  assert.equal(m['coldStart.firstContentfulPaintMs'], 1750);
  assert.equal(m['coldStart.mainScriptMs'], 300);
  assert.equal(m['firstToken.appMs'], 433);
  assert.equal(m['memory.afterStartMb'], 501);
  assert.equal(m['memory.afterTurnMb'], 630);
  assert.equal(m['memory.totalAfterTurnMb'], 901);
  assert.equal(m['frames.p95Ms'], 33.3);
  assert.equal(m['frames.count'], 4);
  // Without the launcher's clock, the process creation time is the start.
  assert.equal(B.metricsFromProbe(probe)['coldStart.readyToShowMs'], 1550);
  // A probe that measured nothing gives nulls, never NaN.
  const empty = B.metricsFromProbe({});
  for (const [k, v] of Object.entries(empty)) assert.ok(v === null || v === 0, `${k} = ${v}`);
});

test('combineRuns: the median of each metric across runs, skipping missing values', () => {
  const out = B.combineRuns([{ a: 10, b: 1 }, { a: 30, b: null }, { a: 20 }]);
  assert.equal(out.a, 20);
  assert.equal(out.b, 1);
  assert.deepEqual(B.combineRuns([]), {});
});

test('evaluate: pass, near (within tolerance), fail, warn-only, no-GPU warn and skipped', () => {
  const resolved = {
    tolerancePct: 10,
    budgets: {
      cold: { max: 2000, unit: 'ms' },
      near: { max: 2000 },
      over: { max: 2000, note: 'why it matters' },
      soft: { max: 100, warnOnly: true, note: 'known issue' },
      frames: { max: 16.7, tolerancePct: 20, warnOnlyWithoutGpu: true },
      missing: { max: 5 },
      needed: { max: 5, required: true },
    },
  };
  const metrics = { cold: 1500, near: 2150, over: 2300, soft: 900, frames: 40, 'missing.why': 'no installer in release' };
  const withGpu = B.evaluate(metrics, resolved, { gpu: true });
  const by = Object.fromEntries(withGpu.results.map((r) => [r.name, r]));
  assert.equal(by.cold.status, 'pass');
  assert.equal(by.near.status, 'near');
  assert.equal(by.near.limit, 2200);
  assert.equal(by.over.status, 'fail');
  assert.equal(by.over.note, 'why it matters');
  assert.equal(by.soft.status, 'warn');
  assert.equal(by.soft.note, 'known issue');
  assert.equal(by.frames.status, 'fail', 'with a GPU the frame budget is hard');
  assert.equal(by.frames.limit, 20.04);
  assert.equal(by.missing.status, 'skipped');
  assert.equal(by.missing.note, 'no installer in release');
  assert.equal(by.needed.status, 'fail');
  assert.equal(withGpu.ok, false);
  const noGpu = B.evaluate({ ...metrics, over: 1000, needed: 1 }, resolved, { gpu: false });
  assert.equal(noGpu.results.find((r) => r.name === 'frames').status, 'warn');
  assert.equal(noGpu.ok, true, 'warnings and skips never fail the run');
  assert.match(B.formatResults(noGpu), /perf budgets: OK/);
  assert.match(B.formatResults(withGpu), /FAIL {2}over/);
  assert.match(B.formatResults(withGpu), /perf budgets: FAILED/);
});

test('installerSizes: only this version\'s Akron Code installers, biggest one in MB', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-inst-'));
  const put = (n, bytes) => fs.writeFileSync(path.join(dir, n), Buffer.alloc(bytes));
  put('AkronCode-9.9.9-arm64.dmg', 3 * 1024 * 1024);
  put('AkronCode-9.9.9-arm64.zip', 1024 * 1024);
  put('AkronCode-9.9.8-arm64.dmg', 9 * 1024 * 1024); // an older version
  put('AkronBrowserBot-1.0.0.zip', 9 * 1024 * 1024); // not the app
  put('latest-mac.yml', 10);
  const r = B.installerSizes(dir, { version: '9.9.9' });
  assert.deepEqual(r.files.map((f) => f.name).sort(), ['AkronCode-9.9.9-arm64.dmg', 'AkronCode-9.9.9-arm64.zip']);
  assert.equal(r.maxMb, 3);
  assert.deepEqual(B.installerSizes(path.join(dir, 'nope'), { version: '9.9.9' }), { files: [], maxMb: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stream mock: long reply only for the probe prompt, in the asked number of chunks', () => {
  const { splitChunks, replyText, lastUserText } = require('../scripts/perf/stream-mock');
  const text = replyText(3000);
  assert.ok(text.length >= 3000);
  assert.match(text, /Separate chaining/, 'the probe checks this phrase is shown in the chat');
  const parts = splitChunks(text, 500);
  assert.equal(parts.join(''), text);
  assert.equal(parts.length, 500);
  assert.deepEqual(splitChunks('abc', 10), ['a', 'b', 'c']);
  assert.equal(lastUserText({ messages: [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'x' }, { role: 'user', content: [{ type: 'text', text: 'two' }] }] }), 'two');
});

test('the probes are wired but never run inside npm test, and the hooks stay small', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts['perf:budgets'], 'node scripts/perf/run-budgets.js');
  assert.ok(!/perf/.test(pkg.scripts.test), 'npm test does not start the probes');
  // electron/main.js: a single call on an existing line, inert without AKRON_PERF_PROBE=1.
  const main = read('electron', 'main.js');
  assert.equal((main.match(/require\('\.\/perf-probe'\)\.install\(app\)/g) || []).length, 1);
  assert.ok(main.split('\n').length < 1600, 'main.js stays under 1600 lines');
  const probe = require('../electron/perf-probe');
  let touched = false;
  const fakeApp = new Proxy({}, { get() { touched = true; return () => {}; } });
  assert.equal(probe.install(fakeApp, {}), false);
  assert.equal(touched, false, 'without AKRON_PERF_PROBE the probe touches nothing');
  // The renderer mark the probe reads.
  assert.match(read('src', 'main.jsx'), /markFirstMeaningfulPaint\(\)/);
  assert.match(read('src', 'utils', 'perfMarks.js'), new RegExp(probe.FIRST_PAINT_MARK));
  // CI: a perf job on Linux (xvfb) and macOS that uploads the report, and the installer budget after packaging.
  const ci = read('.github', 'workflows', 'build-desktop.yml');
  assert.match(ci, /perf-budgets:\n/);
  assert.match(ci, /npm run perf:budgets -- --only first-token\n/, 'the starts need a finished build and a graphics card: a real computer, before a release');
  assert.match(ci, /macos-latest\]/);
  assert.match(ci, /path: perf-report\/perf-report\.json/);
  assert.match(ci, /run-budgets\.js --only installer --installers release/);
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'PERF-BUDGETS.md')));
});

test('the turn script sends through the UI and samples frames only while the reply streams', () => {
  const { turnScript } = require('../electron/perf-probe');
  const src = turnScript({ prompt: 'say "hi"', frameSampleMs: 3000, timeoutMs: 60000 });
  assert.match(src, /akron:start-chat/);
  assert.match(src, /requestAnimationFrame\(tick\)/);
  assert.match(src, /firstAt \+ 3000/);
  assert.ok(src.includes(JSON.stringify('say "hi"')), 'the prompt is quoted safely');
  assert.doesNotThrow(() => new Function(`return ${src}`), 'the script parses');
});

test('resolveBudgets: the CI overlay applies only with ci: true, marks its budgets, and leaves memory alone (hunt 53)', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'perf-budgets.json'), 'utf8'));
  const mac = B.resolveBudgets(cfg, 'darwin');
  assert.equal(mac.ci, false);
  assert.equal(mac.budgets['coldStart.readyToShowMs'].max, 2000);
  assert.equal(mac.budgets['coldStart.readyToShowMs'].ciRunner, undefined);
  const ci = B.resolveBudgets(cfg, 'darwin', { ci: true });
  assert.equal(ci.ci, true);
  assert.ok(ci.budgets['coldStart.readyToShowMs'].max >= 4000 && ci.budgets['coldStart.readyToShowMs'].ciRunner === true);
  assert.equal(ci.budgets['frames.p95Ms'].warnOnly, true);
  assert.deepEqual(ci.budgets['memory.afterStartMb'], mac.budgets['memory.afterStartMb'], 'memory budgets are the same on the runner');
  // The 19 Dec 2026 runner numbers pass on the runner and still fail the product budgets.
  const runner = { 'coldStart.readyToShowMs': 3621, 'coldStart.firstPaintMs': 3864, 'frames.p95Ms': 88, 'memory.afterStartMb': 474 };
  assert.equal(B.evaluate(runner, ci, { gpu: true }).ok, true);
  assert.equal(B.evaluate(runner, mac, { gpu: true }).ok, false);
  const text = B.formatResults(B.evaluate(runner, ci, { gpu: true }));
  assert.match(text, /coldStart\.readyToShowMs.*CI runner/);
  // Linux has no overlay: ci: true changes nothing there.
  assert.deepEqual(B.resolveBudgets(cfg, 'linux', { ci: true }).budgets, B.resolveBudgets(cfg, 'linux').budgets);
});
