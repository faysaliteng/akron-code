require('./helpers/seal-home');
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm transcript on disk (needs the protected core)', { skip: why }, () => {}); return; } }
// 1.8.0 test round: after a hard kill (SIGKILL, a crash, power loss) a running worker's transcript was
// lost, because it reached the saved state only when the worker stopped. It is now written while the
// worker runs (throttled), so a resume after a crash still knows what the worker did.
process.env.AKRON_SWARM_TRANSCRIPT_SAVE_MS = '1';
process.env.AKRON_SWARM_STATE_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-stl-state-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const swarm = require('../electron/swarm');
const swarmState = require('../electron/swarm-state');
const swarmRouting = require('../electron/swarm-routing');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(15); } // eslint-disable-line no-await-in-loop
  throw new Error('timed out waiting');
}

test('a running worker\'s transcript is on disk before it stops (hard-kill safe)', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-stl-')));
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '-q', '-b', 'main']); fs.writeFileSync(path.join(root, 'README.md'), 'x\n'); git(['add', '-A']); git(['commit', '-qm', 'init']);
  const ac = new AbortController();
  let started = false;
  const runAgent = async (o) => {
    const text = String(o.messages[o.messages.length - 1].content || '');
    if (!/YOUR SUBTASK/.test(text)) return [{ role: 'assistant', content: 'ok' }];
    started = true;
    o.emit({ type: 'delta', text: 'Reading the config first' });
    o.emit({ type: 'tool', name: 'Read', args: { file_path: 'README.md' } });
    await sleep(5);
    o.emit({ type: 'toolResult', name: 'Read', result: 'x' });
    await new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  };
  const run = swarm.swarm('long job', {
    runAgent, cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false,
    worktreeIsolation: 'off', concurrency: 1, provider: { model: 'mock-model', baseURL: 'https://x.example/v1', apiKey: 'k' },
    emit: () => {}, signal: ac.signal,
    tasks: [{ id: 't1', title: 'long part', prompt: 'do it' }],
  }).catch(() => null);
  await until(() => started);
  const runId = await until(() => { const r = swarmRouting.state().runs.find((x) => x.goal === 'long job'); return r && r.id; });
  // Read the file the way a fresh process would after a SIGKILL: no in-memory state involved.
  const saved = await until(() => { const s = swarmState.load(runId); const t = s && s.results && s.results.t1; return t && /→ x/.test(t.transcript || '') ? s : null; });
  assert.equal(saved.results.t1.status, 'running');
  assert.match(saved.results.t1.transcript, /Reading the config first[\s\S]*TOOL Read[\s\S]*→ x/);
  ac.abort();
  await run;
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(process.env.AKRON_SWARM_STATE_DIR, { recursive: true, force: true });
});
