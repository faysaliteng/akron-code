#!/usr/bin/env node
'use strict';
/**
 * swoopdive — the standalone demo / CLI of the swoopdive package (no Akron needed).
 *
 *   swoopdive see [--app Calculator]                      the current view as the agent reads it (element lines)
 *   swoopdive run "add 2 and 3" [--app Calculator] [--mode drive|background] [--backend claude|codex|grok|…|openai|gemini] [--allow-grants]
 *   swoopdive run "…" --file photo.jpg [--file list.pdf]  files for the job, up to 300 MB each; they stay where they are
 *   swoopdive warm [--app Calculator]                     helper, first look and live session opened ahead (no picture sent)
 *   swoopdive run "…" --ai openrouter --model x/y          any AI service: its name or its address (key in SWOOPDIVE_AI_KEY)
 *   swoopdive services                                    the names --ai knows, and the AI servers running on this computer
 *   swoopdive models --ai groq                            the models of a service that can do jobs
 *   swoopdive mcp                                         an MCP server on stdin/stdout: Claude gives the steps, no key needed
 *   swoopdive marks [clear]                              what is dealt with already in jobs over many things (names and reasons, kept 90 days)
 *   swoopdive help
 *
 * --ai takes a name (openrouter, anthropic, mistral, ollama, …) or an address that speaks the OpenAI chat or the Anthropic
 * messages format; --format openai|anthropic and --blind (a model without eyes) save trying it first; --calls has it call functions instead of writing one action per line. SWOOPDIVE_AI and
 * SWOOPDIVE_AI_MODEL are the same from the environment. A server on this computer (ollama, lmstudio, …) needs no key.
 *
 * Without a key, or with --backend claude, Claude Code does the job when it is installed and signed in (--model haiku|sonnet|opus,
 * --effort low|medium|high). --backend codex|grok|copilot|cursor|kimi|opencode uses that program and your plan there instead (--model
 * NAME; swoopdive models --backend codex lists them). A live-video model comes from the environment: OPENAI_API_KEY (OpenAI Realtime) or
 * GEMINI_API_KEY (--backend gemini); --model overrides the model id (default gpt-realtime-2.1 / gemini-4-live).
 * SWOOPDIVE_PROVIDER / SWOOPDIVE_API_KEY (+ SWOOPDIVE_MODEL, SWOOPDIVE_BASE_URL) optionally name a chat model for the
 * safety judge's reasoning tier. Keys are read from the environment and kept nowhere. Approval cards become
 * questions in the terminal; --allow-grants answers the per-app grant card with yes (the gate's own cards still ask).
 * --allow-captcha (with run and mcp): SwoopDive answers "I am not a robot" itself; without it that step is yours.
 * --show-password-managers (with run and mcp): the windows of password managers are not hidden from the AI; without it they are black in every picture.
 * --works-beside (with run and mcp): it works on while you click or type in another window; without it, it waits until you hand the computer back or let go for ten seconds.
 * --leave-system-questions (with run and mcp): what the computer itself asks (permissions, its password window) stays yours; without it SwoopDive answers there like anywhere else.
 * --json prints the result as JSON. Events (frames, commands, three latencies per step) go to stderr.
 */
for (const [k, v] of Object.entries(process.env)) { const m = /^DEEPDIVE_(\w+)$/.exec(k); if (m && process.env[`SWOOPDIVE_${m[1]}`] === undefined) process.env[`SWOOPDIVE_${m[1]}`] = v; } // the old name of the settings
const readline = require('readline');
const path = require('path');
const os = require('os');
const dd = require('..');

const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'help';
const positional = argv.slice(1).filter((a, i, all) => !a.startsWith('--') && !(i > 0 && all[i - 1].startsWith('--') && !/^--(live|no-live|json|quiet|ask|blind|calls|allow-grants|show-password-managers|leave-system-questions)$|^--file=/.test(all[i - 1])));
function flag(name, def) { const i = argv.indexOf(`--${name}`); if (i < 0) return def; const v = argv[i + 1]; return v && !v.startsWith('--') ? v : true; }

function provider() {
  // Optional: a chat model for the judge's reasoning tier.
  const kind = flag('provider', process.env.SWOOPDIVE_PROVIDER || '');
  const env = { ...process.env };
  if (kind) env.SWOOPDIVE_PROVIDER = String(kind);
  if (flag('judge-model', '')) env.SWOOPDIVE_MODEL = String(flag('judge-model'));
  if (flag('base-url', '')) env.SWOOPDIVE_BASE_URL = String(flag('base-url'));
  if (!env.SWOOPDIVE_PROVIDER && !env.SWOOPDIVE_BASE_URL) return null;
  try { return dd.providerFromEnv(env); } catch (_) { return null; }
}
function realtime() {
  const backend = String(flag('backend', process.env.SWOOPDIVE_LIVE_BACKEND || (process.env.OPENAI_API_KEY ? 'openai' : process.env.GEMINI_API_KEY ? 'gemini' : 'openai'))).toLowerCase();
  const key = backend === 'gemini' ? process.env.GEMINI_API_KEY : process.env.OPENAI_API_KEY;
  if (!key) return null;
  return dd.createRealtime({ backend, apiKey: key, model: String(flag('model', process.env.SWOOPDIVE_LIVE_MODEL || '')) });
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
    case 'frame': return process.env.SWOOPDIVE_VERBOSE ? console.error(`${t} frame ${e.frameId}`) : null;
    case 'action': return console.error(`${t}   ${e.command}  run ${fmt(e.ms)} · see→cmd ${fmt(e.obsToCmdMs)} · wait ${fmt(e.queueMs)}`);
    case 'nack': return console.error(`${t}   refused stale: ${e.command}`);
    case 'confirm': return console.error(`${t}   asking you: ${e.command} — ${e.reason}`);
    case 'confirm_pill': return console.error(`${t}   about to: ${e.reason} (Ctrl-C or Esc twice to stop)`);
    case 'system_asks': return console.error(`${t}   ${e.reason}`);
    case 'paused': return console.error(`${t}   paused: ${e.reason}`);
    case 'resumed': return console.error(`${t}   resumed after ${e.afterMs} ms`);
    case 'say': return console.log(e.text);
    case 'live': return e.ok === false ? console.error(`${t} ${e.error}`) : console.error(`${t} ${e.streaming ? `live stream open: ${e.backend}${e.scope ? ` (${e.scope})` : ''}` : 'live stream closed'}`);
    case 'model_text': return process.env.SWOOPDIVE_VERBOSE ? console.error(`${t}   model: ${e.text}`) : null;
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

/** Files for the job: what they are is found out here, the hands may open these and no others. */
let given = []; const withFiles = (o) => dd.createAgent({ ...o, files: () => given.map((f) => f.path) });
async function takeFiles(sees) {
  const paths = argv.flatMap((a, i) => (a === '--file' ? [argv[i + 1]] : /^--file=/.test(a) ? [a.slice(7)] : [])); if (!paths.length) return null; if (paths.some((p) => !p || p.startsWith('--'))) { console.error('--file needs the path of a file'); process.exit(2); }
  const r = await dd.files.gather(paths); if (r.why.length) { console.error(r.why.join('\n')); process.exit(2); } given = r.files; if (sees) for (const f of given) f.pictures = await dd.files.picturesOf(f); console.error(dd.files.shown(given, { sees })); return { text: dd.files.told(given, { sees }), own: true, pictures: sees ? dd.files.pictured(given) : [] };
}
/** One job by a driver (Claude Code, or any AI service), told step by step on stderr, its answer on stdout. */
let leaves = false; // it ends the program itself, a moment later
async function drive(driver, tools, sees = true) {
  leaves = true;
  const files = await takeFiles(sees);
  const app = String(flag('app', '') || ''); const t0 = Date.now(); const s = (ms) => (ms / 1000).toFixed(1);
  process.on('SIGINT', () => { driver.stop(); setTimeout(() => process.exit(130), 1500); });
  const out = await driver.run({ task: app && app !== 'true' ? `${positional[0]} (in ${app})` : positional[0], files, onEvent: (e) => { if (e.kind === 'action') console.error(require('../src/claude-driver').told(e, Date.now() - t0)); } });
  if (flag('json', false)) console.log(JSON.stringify(out, null, 2)); else { console.log(out.message); console.error(`${out.status}: ${out.actions} actions, ${s(out.ms)} s`); }
  driver.close(); if (tools) await tools.close(); setTimeout(() => process.exit(out.status === 'done' ? 0 : 1), 1600);
}

/** Off unless the user says so: who answers "I am not a robot" (src/human-check.js). */
const CAPTCHA = process.argv.includes('--allow-captcha');
/** The windows of password managers stay hidden from the AI unless the user says otherwise (src/managers.js). */
const SHOWN = { ...(process.argv.includes('--show-password-managers') ? { hideManagers: false } : {}), ...(process.argv.includes('--leave-system-questions') ? { systemQuestions: false } : {}), ...(process.argv.includes('--works-beside') ? {} : { givesWay: () => true }) };
/** What is dealt with already in jobs over many things: one short file in SwoopDive's own folder. */
const marks = () => require('../src/marks').createMarks({ file: require('path').join(process.env.SWOOPDIVE_HOME || require('path').join(require('os').homedir(), '.swoopdive'), 'marks.json') });
async function main() {
  if (cmd === 'marks') { const m = marks(); if (process.argv.includes('clear')) { m.clear(); return console.log('Cleared.'); } const all = m.list(); if (!all.length) return console.log('Nothing is marked.'); for (const x of all) console.log(`${new Date(x.at).toISOString().slice(0, 10)}  ${x.state.padEnd(7)}  ${x.item}${x.why ? `  (${x.why})` : ''}`); return; }
  if (cmd === 'help' || cmd === '--help') { console.error(require('fs').readFileSync(__filename, 'utf8').split('\n').slice(3).filter((l, i, all) => i < all.indexOf(' */')).map((l) => l.replace(/^ \* ?/, '')).join('\n')); return; }
  if (cmd === 'mcp') {
    const { createSwoopDiveTools, serve } = require('../src/mcp');
    await serve({ tools: createSwoopDiveTools({ createAgent: dd.createAgent, agentOptions: SHOWN, humanChecks: CAPTCHA, marks: marks(), guides: dd.guides.ours(), ...(process.argv.includes('--ask') ? { approvals: 'ask' } : {}) }), version: require('../package.json').version });
    process.exit(0);
  }
  if (cmd === 'services') {
    for (const s of dd.services.SERVICES) if (!s.live) console.log(`${s.id.padEnd(12)} ${s.name.padEnd(28)} ${s.url}`);
    const here = await dd.services.findLocal(); console.log(here.length ? `\nRunning on this computer:\n${here.map((s) => `  ${s.id}: ${s.models.slice(0, 12).join(', ') || 'no models yet'}`).join('\n')}` : '\nNo AI server is running on this computer.'); return;
  }
  const ai = String(flag('ai', flag('backend', '') ? '' : process.env.SWOOPDIVE_AI || '') || '').trim();
  if (ai && ai !== 'true' && ['run', 'models'].includes(cmd)) {
    const known = dd.services.byId(ai.toLowerCase()); const baseUrl = known && !known.live ? known.url : known ? dd.services.byId(`${known.id}-chat`).url : ai; const apiKey = process.env.SWOOPDIVE_AI_KEY || '';
    if (cmd === 'models') { for (const m of await dd.listModels({ baseUrl, apiKey })) console.log(m); return; }
    if (!positional[0]) { console.error('run needs a task in quotes'); process.exit(2); }
    let model = String(flag('model', process.env.SWOOPDIVE_AI_MODEL || (known && known.model) || '')); if (model === 'true') model = '';
    if (!model && known && known.local) { const here = (await dd.services.findLocal()).find((s) => s.id === known.id); model = (here && here.models[0]) || ''; }
    if (!model) { console.error(`Which model? --model NAME; swoopdive models --ai ${ai} lists them.`); process.exit(2); }
    const said = String(flag('format', '')); const door = ['openai', 'anthropic'].includes(said) ? { base: dd.baseOf(baseUrl), format: said, sees: !flag('blind', false) } : await dd.findDoor({ baseUrl, apiKey, model });
    const tools = require('../src/mcp').createSwoopDiveTools({ createAgent: withFiles, agentOptions: SHOWN, inWords: true, humanChecks: CAPTCHA, marks: marks(), ...(process.argv.includes('--ask') ? { approvals: 'ask' } : {}) });
    await drive(dd.createChatDriver({ baseUrl: door.base, apiKey, model, format: door.format, sees: door.sees !== false && !flag('blind', false), hands: flag('calls', false) ? 'calls' : 'lines', humanChecks: CAPTCHA, tools: () => tools }), tools, door.sees !== false && !flag('blind', false)); return;
  }
  const wanted = String(flag('backend', process.env.SWOOPDIVE_LIVE_BACKEND || '')).toLowerCase();
  if (dd.AGENTS[wanted] && ['run', 'models'].includes(cmd)) {
    const command = dd.findAgent(wanted); if (!command) { console.error(`${dd.AGENTS[wanted]} is not on this computer.`); process.exit(2); }
    if (cmd === 'models') { for (const m of await dd.agentModels({ kind: wanted, command })) console.log(`${m.id}${m.own ? '   (its own choice)' : ''}${m.sees ? '' : '   (takes no pictures)'}`); return; }
    if (!positional[0]) { console.error('run needs a task in quotes'); process.exit(2); }
    const model = flag('model', ''); const effort = flag('effort', ''); const tools = require('../src/mcp').createSwoopDiveTools({ createAgent: withFiles, agentOptions: SHOWN, inWords: true, humanChecks: CAPTCHA, marks: marks(), ...(process.argv.includes('--ask') ? { approvals: 'ask' } : {}) });
    await drive(dd.createCliLines({ kind: wanted, command, humanChecks: CAPTCHA, tools: () => tools, sees: !flag('blind', false), ...(model && model !== true ? { model: String(model) } : {}), ...(effort && effort !== true ? { effort: String(effort) } : {}), maxMs: Number(flag('max-ms', 900000)) }), tools, !flag('blind', false)); return;
  }
  if (cmd === 'run' && (wanted === 'claude' || (!wanted && !process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY))) {
    const model = flag('model', ''); const effort = flag('effort', ''); const tools = flag('calls', false) ? null : require('../src/mcp').createSwoopDiveTools({ createAgent: withFiles, agentOptions: SHOWN, inWords: true, humanChecks: CAPTCHA, marks: marks(), ...(process.argv.includes('--ask') ? { approvals: 'ask' } : {}) }); const claude = dd.createClaudeDriver({ humanChecks: CAPTCHA, entry: { command: process.execPath, args: [__filename, 'mcp', ...(CAPTCHA ? ['--allow-captcha'] : []), ...['--ask', '--show-password-managers', '--leave-system-questions'].filter((f) => process.argv.includes(f))] }, ...(tools ? { tools: () => tools, hands: 'lines' } : {}), ...(model ? { model: String(model) } : {}), ...(effort ? { effort: String(effort) } : {}), maxMs: Number(flag('max-ms', 900000)) });
    if (claude.installed() || wanted === 'claude') {
      if (!positional[0]) { console.error('run needs a task in quotes'); process.exit(2); }
      await drive(claude, tools); return;
    }
  }
  const p = provider();
  const rt = realtime();
  if (cmd === 'models') { if (!p || !p.listModels) return console.log('(no chat provider with a model list; the live backend is ' + (rt ? `${rt.backend} ${rt.model}` : 'not configured') + ')'); for (const m of await p.listModels()) console.log(m); return; }
  const home = process.env.SWOOPDIVE_HOME || path.join(os.homedir(), '.swoopdive');
  const agent = withFiles({
    ...SHOWN, humanChecks: CAPTCHA, realtime: rt, provider: p || undefined, journalDir: path.join(home, 'journal'), grantsFile: path.join(home, 'grants.json'),
    confirm: async ({ title, lines }) => ask(`\n${title || 'SwoopDive asks'}\n  ${lines.join('\n  ')}\nAllow? [y/N] `),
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
      const files = await takeFiles(false);
      const w = await agent.warm({ app }).catch(() => null);
      if (w && !w.live) { console.error(w.liveError ? `The live model could not be reached: ${w.liveError}` : `${dd.NO_LIVE} Install Claude Code and sign in, or set OPENAI_API_KEY or GEMINI_API_KEY (--backend gemini).`); process.exitCode = 2; return; }
      const out = await agent.run({ task: files ? `${task}\n\n${files.text}` : task, app, speed: String(flag('speed', 'balanced')), mode: String(flag('mode', 'drive')), maxMs: Number(flag('max-ms', 300000)) });
      if (out.evidence && out.evidence.text) console.error(`      on screen (${out.evidence.app || 'app'}): ${out.evidence.text.replace(/\s+/g, ' ').slice(0, 300)}`);
      if (out.timing && Array.isArray(out.timing.steps)) for (const st of out.timing.steps) console.error(`      step ${st.cmd}: see→cmd ${fmt(st.obsToCmdMs)} · wait ${fmt(st.queueMs)} · run ${fmt(st.execMs)}${st.under ? ` · under ${st.under}` : ''}`);
      if (flag('json', false)) console.log(JSON.stringify(out, null, 2));
      process.exitCode = out.status === 'done' ? 0 : 1;
      return;
    }
    console.error(`unknown command "${cmd}"`); process.exitCode = 2;
  } finally { await agent.close(); }
}
// Node ends by itself when nothing is left to do; the engine of the app, which runs this file too, has to be told.
main().then(() => { if (process.versions.swoopdive && cmd !== 'mcp' && !leaves) process.exit(process.exitCode || 0); }).catch((e) => { console.error(e && e.message || e); process.exit(1); });
