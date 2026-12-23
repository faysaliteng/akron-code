#!/usr/bin/env node
'use strict';
/**
 * deepdive — the standalone demo / CLI of the akron-deepdive package (no Akron needed).
 *
 *   deepdive see [--app Calculator]                      the current view as the agent reads it (element lines)
 *   deepdive run "add 2 and 3" [--app Calculator] [--mode drive|background] [--backend claude|openai|gemini] [--allow-grants]
 *   deepdive warm [--app Calculator]                     helper, first look and live session opened ahead (no picture sent)
 *   deepdive mcp                                         an MCP server on stdin/stdout: Claude gives the steps, no key needed
 *   deepdive help
 *
 * Without a key, or with --backend claude, Claude Code does the job when it is installed and signed in (--model haiku|sonnet|opus,
 * --effort low|medium|high). A live-video model comes from the environment: OPENAI_API_KEY (OpenAI Realtime) or
 * GEMINI_API_KEY (--backend gemini); --model overrides the model id (default gpt-realtime-2.1 / gemini-4-live).
 * DEEPDIVE_PROVIDER / DEEPDIVE_API_KEY (+ DEEPDIVE_MODEL, DEEPDIVE_BASE_URL) optionally name a chat model for the
 * safety judge's reasoning tier. Keys are read from the environment and kept nowhere. Approval cards become
 * questions in the terminal; --allow-grants answers the per-app grant card with yes (the gate's own cards still ask).
 * --json prints the result as JSON. Events (frames, commands, three latencies per step) go to stderr.
 */
const readline = require('readline');
const path = require('path');
const os = require('os');
const dd = require('..');

const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'help';
const positional = argv.slice(1).filter((a, i, all) => !a.startsWith('--') && !(i > 0 && all[i - 1].startsWith('--') && !/^--(live|no-live|json|quiet)$/.test(all[i - 1])));
function flag(name, def) { const i = argv.indexOf(`--${name}`); if (i < 0) return def; const v = argv[i + 1]; return v && !v.startsWith('--') ? v : true; }

function provider() {
  // Optional: a chat model for the judge's reasoning tier.
  const kind = flag('provider', process.env.DEEPDIVE_PROVIDER || '');
  const env = { ...process.env };
  if (kind) env.DEEPDIVE_PROVIDER = String(kind);
  if (flag('judge-model', '')) env.DEEPDIVE_MODEL = String(flag('judge-model'));
  if (flag('base-url', '')) env.DEEPDIVE_BASE_URL = String(flag('base-url'));
  if (!env.DEEPDIVE_PROVIDER && !env.DEEPDIVE_BASE_URL) return null;
  try { return dd.providerFromEnv(env); } catch (_) { return null; }
}
function realtime() {
  const backend = String(flag('backend', process.env.DEEPDIVE_LIVE_BACKEND || (process.env.OPENAI_API_KEY ? 'openai' : process.env.GEMINI_API_KEY ? 'gemini' : 'openai'))).toLowerCase();
  const key = backend === 'gemini' ? process.env.GEMINI_API_KEY : process.env.OPENAI_API_KEY;
  if (!key) return null;
  return dd.createRealtime({ backend, apiKey: key, model: String(flag('model', process.env.DEEPDIVE_LIVE_MODEL || '')) });
}
function ask(question) {
  if (!process.stdin.isTTY) { console.error(`${question}\n(no terminal to answer: declined)`); return Promise.resolve(false); }
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((res) => rl.question(question, (a) => { rl.close(); res(/^y(es)?$/i.test(String(a || '').trim())); }));
}
const fmt = (n) => (n == null ? '–' : `${n} ms`);
function printEvent(e) {
  const t = new Date().toISOString().slice(11, 23);
  switch (e.kind) {
    case 'started': return console.error(`${t} run ${e.runId}: ${e.task}${e.app ? ` in ${e.app}` : ''} (${e.mode || 'live'}${e.speed ? `, ${e.speed}` : ''})`);
    case 'warm': return console.error(`${t} warmed in ${e.ms} ms${e.view ? ' (first view ready)' : ''}`);
    case 'turn': return console.error(`${t} turn ${e.turn}: ${e.elements} elements${e.app && e.app.name ? ` in ${e.app.name}` : ''}`);
    case 'frame': return process.env.DEEPDIVE_VERBOSE ? console.error(`${t} frame ${e.frameId}`) : null;
    case 'action': return console.error(`${t}   ${e.command}  run ${fmt(e.ms)} · see→cmd ${fmt(e.obsToCmdMs)} · wait ${fmt(e.queueMs)}`);
    case 'nack': return console.error(`${t}   refused stale: ${e.command}`);
    case 'confirm': return console.error(`${t}   asking you: ${e.command} — ${e.reason}`);
    case 'confirm_pill': return console.error(`${t}   about to: ${e.reason} (Ctrl-C or Esc twice to stop)`);
    case 'paused': return console.error(`${t}   paused: ${e.reason}`);
    case 'resumed': return console.error(`${t}   resumed after ${e.afterMs} ms`);
    case 'say': return console.log(e.text);
    case 'live': return e.ok === false ? console.error(`${t} ${e.error}`) : console.error(`${t} ${e.streaming ? `live stream open: ${e.backend}${e.scope ? ` (${e.scope})` : ''}` : 'live stream closed'}`);
    case 'model_text': return process.env.DEEPDIVE_VERBOSE ? console.error(`${t}   model: ${e.text}`) : null;
    case 'judged': return console.error(`${t}   safety check (${e.tier}): ${e.command} → ${e.verdict}`);
    case 'ended': {
      const tm = e.timing || {};
      console.error(`${t} ${e.status}: ${e.message} — ${e.actions || 0} actions, ${Math.round((e.ms || 0) / 100) / 10} s`);
      if (tm.obsToCmdMs != null || tm.execMs != null || tm.actionMs != null) console.error(`      latency per step: see→cmd ${fmt(tm.obsToCmdMs)} · wait ${fmt(tm.queueMs)} · run ${fmt(tm.execMs != null ? tm.execMs : tm.actionMs)}${tm.planMs != null ? ` · plan ${fmt(tm.planMs)} (first line ${fmt(tm.firstLineMs)})` : ''}${tm.lookMs != null ? ` · look ${fmt(tm.lookMs)}` : ''}${tm.judgeMs != null ? ` · judge ${fmt(tm.judgeMs)}` : ''}`);
      return null;
    }
    default: return null;
  }
}

async function main() {
  if (cmd === 'help' || cmd === '--help') { console.error(require('fs').readFileSync(__filename, 'utf8').split('\n').slice(3, 18).map((l) => l.replace(/^ \* ?/, '')).join('\n')); return; }
  if (cmd === 'mcp') {
    const { createDeepdiveTools, serve } = require('../src/mcp');
    await serve({ tools: createDeepdiveTools({ createAgent: dd.createAgent, ...(process.argv.includes('--ask') ? { approvals: 'ask' } : {}) }), version: require('../package.json').version });
    process.exit(0);
  }
  const wanted = String(flag('backend', process.env.DEEPDIVE_LIVE_BACKEND || '')).toLowerCase();
  if (cmd === 'run' && (wanted === 'claude' || (!wanted && !process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY))) {
    const model = flag('model', ''); const effort = flag('effort', ''); const claude = dd.createClaudeDriver({ entry: { command: process.execPath, args: [__filename, 'mcp'] }, ...(model ? { model: String(model) } : {}), ...(effort ? { effort: String(effort) } : {}), maxMs: Number(flag('max-ms', 900000)) });
    if (claude.installed() || wanted === 'claude') {
      if (!positional[0]) { console.error('run needs a task in quotes'); process.exit(2); }
      process.on('SIGINT', () => { claude.stop(); setTimeout(() => process.exit(130), 1500); });
      const t0 = Date.now(); const out = await claude.run({ task: positional[0], onEvent: (e) => { if (e.kind === 'action') console.error(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${e.ok ? '' : 'not done: '}${e.command}`); } });
      if (flag('json', false)) console.log(JSON.stringify(out, null, 2)); else { console.log(out.message); console.error(`${out.status}: ${out.actions} actions, ${(out.ms / 1000).toFixed(1)} s`); }
      claude.close(); setTimeout(() => process.exit(out.status === 'done' ? 0 : 1), 1600); return;
    }
  }
  const p = provider();
  const rt = realtime();
  if (cmd === 'models') { if (!p || !p.listModels) return console.log('(no chat provider with a model list; the live backend is ' + (rt ? `${rt.backend} ${rt.model}` : 'not configured') + ')'); for (const m of await p.listModels()) console.log(m); return; }
  const home = process.env.DEEPDIVE_HOME || path.join(os.homedir(), '.deepdive');
  const agent = dd.createAgent({
    realtime: rt, provider: p || undefined, journalDir: path.join(home, 'journal'), grantsFile: path.join(home, 'grants.json'),
    confirm: async ({ title, lines }) => ask(`\n${title || 'Deepdive asks'}\n  ${lines.join('\n  ')}\nAllow? [y/N] `),
    // --allow-grants: the per-app grant is given without a question (the safety gate's own cards still ask).
    ...(flag('allow-grants', false) ? { requestGrant: async ({ app }) => { console.error(`(grant for ${(app && app.name) || 'the app'}: allowed by --allow-grants)`); return true; } } : {}),
    emit: printEvent,
  });
  const app = String(flag('app', '') || '');
  process.on('SIGINT', () => { agent.stop('ctrl-c'); setTimeout(() => process.exit(130), 1500); });
  try {
    if (cmd === 'see') { const v = await agent.see({ app: app || undefined }); console.log(v.text); return; }
    if (cmd === 'warm') { console.log(JSON.stringify(await agent.warm({ app }))); return; }
    if (cmd === 'run') {
      const task = positional[0];
      if (!task) { console.error('run needs a task in quotes'); process.exit(2); }
      const w = await agent.warm({ app }).catch(() => null);
      if (w && !w.live) { console.error(`${dd.NO_LIVE} Install Claude Code and sign in, or set OPENAI_API_KEY or GEMINI_API_KEY (--backend gemini).`); process.exitCode = 2; return; }
      const out = await agent.run({ task, app, speed: String(flag('speed', 'balanced')), mode: String(flag('mode', 'drive')), maxMs: Number(flag('max-ms', 300000)) });
      if (out.evidence && out.evidence.text) console.error(`      on screen (${out.evidence.app || 'app'}): ${out.evidence.text.replace(/\s+/g, ' ').slice(0, 300)}`);
      if (out.timing && Array.isArray(out.timing.steps)) for (const st of out.timing.steps) console.error(`      step ${st.cmd}: see→cmd ${fmt(st.obsToCmdMs)} · wait ${fmt(st.queueMs)} · run ${fmt(st.execMs)}${st.under ? ` · under ${st.under}` : ''}`);
      if (flag('json', false)) console.log(JSON.stringify(out, null, 2));
      process.exitCode = out.status === 'done' ? 0 : 1;
      return;
    }
    console.error(`unknown command "${cmd}"`); process.exitCode = 2;
  } finally { await agent.close(); }
}
main().catch((e) => { console.error(e && e.message || e); process.exit(1); });
