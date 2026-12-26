'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// scripts/perf/packaged-start.js starts finished apps and reads the numbers they print. Here a shell script stands for the
// app: nothing with a window is started by a test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs, startOnce, table, main } = require('../scripts/perf/packaged-start');

const posix = { skip: process.platform === 'win32' ? 'the app here is a shell script' : false };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-packaged-start-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const app = (name, text) => { const f = path.join(dir, `${name}.app`, 'Contents', 'MacOS', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `#!/bin/sh\n${text}\n`, { mode: 0o755 }); return path.join(dir, `${name}.app`); };
const answer = (more) => `NOW=$(( $(date +%s) * 1000 ))\necho 'noise'\necho "PERF_PROBE_RESULT {\\"times\\":{\\"readyToShowAt\\":$((NOW + 5000)),\\"firstPaintAt\\":$((NOW + 6000))},\\"memory\\":{\\"afterStart\\":{\\"mainMb\\":100,\\"rendererMb\\":80,\\"totalMb\\":250.4,\\"processes\\":[{},{},{}]},\\"afterStartDetail\\":{\\"children\\":[{\\"cmd\\":\\"node\\",\\"mb\\":40}]}}}"\n${more || ''}`;

test('one start: an empty home, the memory of every process, and nothing left running', posix, async () => {
  const r = await startOnce(app('good', `[ "$(ls -A "$AUTOBOT_HOME")" = "" ] || exit 9\necho "$HOME $AKRON_PERF_SETTLE_MS $AKRON_PARTS_URL" > '${dir}/env'\nsleep 60 & echo $! > '${dir}/left'\n${answer()}`), { rest: 1, server: 'http://127.0.0.1:9/' });
  assert.ok(r.ready > 3000 && r.ready <= 6000 && r.paint - r.ready === 1000, JSON.stringify(r));
  assert.deepEqual([r.memory, r.processes], [290, 4]);
  const [home, settle, server] = fs.readFileSync(path.join(dir, 'env'), 'utf8').trim().split(' ');
  assert.ok(home.startsWith(fs.realpathSync(os.tmpdir())) && !fs.existsSync(home), 'a throwaway home, gone afterwards');
  assert.deepEqual([settle, server], ['17000', 'http://127.0.0.1:9/']);
  const left = Number(fs.readFileSync(path.join(dir, 'left'), 'utf8'));
  await new Promise((ok) => setTimeout(ok, 200));
  assert.throws(() => process.kill(left, 0), { code: 'ESRCH' });
});

test('an app that says nothing is an error with its reason, never a number', posix, async () => {
  const r = await startOnce(app('dumb', 'echo "Could not start: no screen" >&2; exit 3'), { rest: 1 });
  assert.equal(r.error, 'no answer (3)');
  assert.match(r.tail, /no screen/);
  assert.equal((await startOnce(app('late', "echo 'PERF_PROBE_RESULT {\"error\":\"probe timed out\"}'"), { rest: 1 })).error, 'probe timed out');
});

test('it does not open a window where somebody works, and the apps take turns', posix, async (t) => {
  const good = app('turns', answer());
  await assert.rejects(main([`small=${good}`], {}), /comes to the front/);
  const said = []; t.mock.method(console, 'log', (l) => said.push(String(l)));
  const sum = path.join(dir, 'summary.md'); const out = path.join(dir, 'out.json');
  assert.equal(await main([`small=${good}`, `full=${good}`, '--runs', '2', '--rest', '1', '--out', out], { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: sum }), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')).rows.map((r) => `${r.app} ${r.run}`), ['small 1', 'full 1', 'full 2', 'small 2']);
  assert.match(fs.readFileSync(sum, 'utf8'), /\| \*\*small\*\* \| \*\*middle of 2\*\* \| .*\n[^]*Parts asked for during all starts: 0\./);
});

test('an app that asks for a part at the start fails the measurement', { skip: posix.skip || (process.platform !== 'darwin' && 'curl is certain only on a Mac') }, async (t) => {
  t.mock.method(console, 'log', () => {});
  assert.equal(await main([`small=${app('asks', `curl -s "$AKRON_PARTS_URL"node.tar.zst >/dev/null\n${answer()}`)}`, '--runs', '1', '--rest', '1', '--here'], {}), 1);
});

test('the middle start counts, and a failed one is shown', () => {
  const rows = [{ app: 'small', run: 1, ready: 9000, paint: 9100, memory: 500, processes: 5, load: 1 }, { app: 'small', run: 2, ready: 2000, paint: 2100, memory: 300, processes: 5, load: 1 }, { app: 'small', run: 3, ready: 3000, paint: 3100, memory: 310, processes: 5, load: 1 }, { app: 'full', run: 1, error: 'no answer (1)' }];
  const text = table(rows, { rest: 60 });
  assert.match(text, /\| \*\*small\*\* \| \*\*middle of 3\*\* \| 3\.00 \| 3\.10 \| 310 \| {2}\| 5 \| {2}\|/);
  assert.match(text, /\| full \| 1 \| no answer \(1\) \|/);
  assert.throws(() => parseArgs([]), /at least one app/);
  assert.throws(() => parseArgs(['small=x', '--runs', 'many']), /--runs needs a number/);
});

test('on a Mac the memory is counted from outside, with every process of the app', { skip: process.platform !== 'darwin' && 'counted from outside only on a Mac' }, async () => {
  const r = await startOnce(app('outside', `sleep 60 &\nsleep 11\n${answer()}`), { rest: 1 });
  assert.equal(r.processes, 3, JSON.stringify(r)); // the shell and its two sleeps, not the four of its own answer
  assert.ok(r.memory > 0 && r.memory < 60, JSON.stringify(r));
});
