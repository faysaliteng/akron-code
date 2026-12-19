#!/usr/bin/env node
'use strict';
// First-token budget, headless (npm run perf:budgets starts this in a sealed temp HOME): Akron's own
// agent loop (electron/llm.js runAgent) against the mock model server (scripts/dev/mock-llm.mjs, no
// added latency), timed from the call to the first streamed token ('delta' event). The modules are
// loaded before the clock starts; the first run is reported apart (cold caches) and the budget uses
// the median of the rest.
//   node scripts/perf/first-token.js [--runs 4]
// Prints one line: FIRST_TOKEN_RESULT {"runs":[ms...],"coldMs":n,"medianMs":n} (or {"skipped":"why"}).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const TAG = 'FIRST_TOKEN_RESULT';
const PROMPT = 'Explain how a binary search works.';

function out(obj) { process.stdout.write(`${TAG} ${JSON.stringify(obj)}\n`); }

function coreMissing() {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'agent-loop.js'), 'utf8');
    return src.includes('akron-public-core-placeholder') ? 'protected core is a placeholder in the public copy' : '';
  } catch (_) { return 'electron/agent-loop.js is missing'; }
}

async function main() {
  if (!process.env.AUTOBOT_HOME || !process.env.AKRON_PERF_SEALED) { out({ skipped: 'refusing to run outside a sealed temp home (start it through scripts/perf/run-budgets.js)' }); return; }
  const why = coreMissing();
  if (why) { out({ skipped: why }); return; }
  const i = process.argv.indexOf('--runs');
  const runs = Math.max(2, Number(i >= 0 ? process.argv[i + 1] : 4) || 4);
  const mock = await import(pathToFileURL(path.join(ROOT, 'scripts', 'dev', 'mock-llm.mjs')).href);
  const srv = mock.createMockServer({ latencyMs: 0, chunkDelayMs: 0, log: () => {} });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const provider = { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'mock-frontier', apiKey: 'perf-probe', supportsTools: true };
  const llm = require(path.join(ROOT, 'electron', 'llm'));
  const times = [];
  try {
    for (let n = 0; n < runs; n++) {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-perf-ft-'));
      let first = null;
      const t0 = performance.now();
      await llm.runAgent({
        provider, messages: [{ role: 'user', content: PROMPT }], cwd, permissions: 'auto', permissionMode: 'auto',
        emit: (e) => { if (first == null && e && ((e.type === 'delta' && e.text) || (e.type === 'text' && e.delta))) first = performance.now() - t0; },
      });
      try { fs.rmSync(cwd, { recursive: true, force: true }); } catch (_) {}
      if (first == null) throw new Error('the agent loop streamed no token');
      times.push(Math.round(first * 10) / 10);
    }
  } finally {
    await new Promise((r) => srv.close(() => r()));
  }
  const warm = times.slice(1).sort((a, b) => a - b);
  out({ runs: times, coldMs: times[0], medianMs: warm[Math.floor((warm.length - 1) / 2)] });
}

main().then(() => process.exit(0), (e) => { out({ error: String((e && e.message) || e) }); process.exit(1); });
