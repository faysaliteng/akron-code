#!/usr/bin/env node
'use strict';
// Live latency check: the warm-pool path (fresh process + full history every
// turn) against a persistent per-conversation session, on the real CLI
// binaries Akron installs. Uses the signed-in subscription, so it costs a few
// tiny turns. Usage:
//   node scripts/bench-cli-sessions.js [claude|agy|all] [rounds]
//   BENCH_HISTORY_CHARS=40000 node scripts/bench-cli-sessions.js   (long chat)
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const cliRunner = require('../electron/cli-runner');

const RT = path.join(os.homedir(), 'Library', 'Application Support', 'Akron Code', 'runtimes');
const TARGETS = {
  claude: { transport: 'cli', cliKind: 'claude', cliBin: path.join(RT, 'claude-code', 'current', 'bin', 'claude'), model: process.env.BENCH_CLAUDE_MODEL || 'claude-haiku-5-5' },
  agy: { transport: 'cli', cliKind: 'antigravity', cliBin: path.join(RT, 'antigravity-cli', 'current', 'bin', 'agy'), model: process.env.BENCH_AGY_MODEL || 'gemini-3.8-flash-low' },
};
// About the size of Akron's real system prompt (~12K chars).
const SYSTEM = ('You are Akron Code, a coding agent. Follow the user\'s instructions exactly. Keep answers short. ').repeat(120);
const ASKS = [
  'Remember the number 4817. Reply with just OK.',
  'What number did I ask you to remember? Reply with just the number.',
  'Add 1 to it. Reply with just the number.',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-bench-'));

async function runConversation(provider, convId) {
  const history = [{ role: 'system', content: SYSTEM }];
  // BENCH_HISTORY_CHARS=40000 starts from a long earlier conversation.
  const histChars = Number(process.env.BENCH_HISTORY_CHARS) || 0;
  for (let i = 0; histChars && i < Math.ceil(histChars / 4000); i++) {
    history.push({ role: 'user', content: `Earlier question ${i}: ` + 'Explain the module layout again. '.repeat(60) });
    history.push({ role: 'assistant', content: `Earlier answer ${i}: ` + 'The module layout is unchanged. '.repeat(60) });
  }
  const rows = [];
  if (!convId) {
    // Same as the app at launch / first keystroke: a warm worker is waiting.
    await cliRunner.warmCliWorker(provider, { cwd, permissions: 'auto' });
    await sleep(2500);
  }
  for (const ask of ASKS) {
    history.push({ role: 'user', content: ask });
    const t0 = Date.now();
    let first = 0;
    const res = await cliRunner.runCliTurn({
      provider, messages: history, cwd, permissions: 'auto', fastTurn: true,
      conversationId: convId || '',
      onDelta: (t, thinking) => { if (!thinking && !first) first = Date.now() - t0; },
    });
    rows.push({ firstMs: first, doneMs: Date.now() - t0, reply: String(res.content || '').trim().slice(0, 20) });
    history.push({ role: 'assistant', content: res.content });
    // The user reads and types; the warm pool refills in this gap.
    await sleep(3000);
  }
  return rows;
}

(async () => {
  const which = process.argv[2] || 'all';
  const rounds = Number(process.argv[3]) || 1;
  const out = {};
  for (const name of Object.keys(TARGETS)) {
    if (which !== 'all' && which !== name) continue;
    const prov = TARGETS[name];
    if (!fs.existsSync(prov.cliBin)) { console.log(`skip ${name}: ${prov.cliBin} missing`); continue; }
    out[name] = { warmPool: [], session: [] };
    for (let r = 0; r < rounds; r++) {
      out[name].warmPool.push(await runConversation(prov, ''));
      cliRunner.clearWarmCliPool();
      out[name].session.push(await runConversation(prov, `bench-${name}-${r}-${Date.now()}`));
      cliRunner.disposeAllCliSessions('bench');
    }
  }
  for (const [name, modes] of Object.entries(out)) {
    console.log(`\n${name}`);
    for (const [mode, runs] of Object.entries(modes)) {
      for (let t = 0; t < ASKS.length; t++) {
        const firsts = runs.map((rs) => rs[t].firstMs);
        const dones = runs.map((rs) => rs[t].doneMs);
        const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
        console.log(`  ${mode.padEnd(8)} turn ${t + 1}: first token ${String(med(firsts)).padStart(5)}ms  done ${String(med(dones)).padStart(5)}ms  (${runs.map((rs) => rs[t].reply).join(' | ')})`);
      }
    }
  }
  console.log('\nJSON ' + JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
