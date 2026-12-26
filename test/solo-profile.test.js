'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The lean solo profile (owner, 2 Dec 2026: "cut costs; fewer tokens than the
// Claude app"). Same CLI, same model, "write fib.py, run it": the main turn used
// 71.7K tokens (24K a step), the solo profile 22.2K (7.5K a step); an HTTP server
// with a passing test 73.8K vs 24.5K. Cursor on Auto used 41K for the fib job.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const llm = require('../electron/llm');
const cli = require('../electron/cli-runner');

const src = require('./helpers/split-src').readSplit('electron/llm.js');

test('the solo prompt replaces the static instructions and keeps every dynamic block', () => {
  const dyn = '\n\n<project_memory>\nUse tabs.\n</project_memory>\n\n<project_workspace>\nYour project working directory is: /p\n</project_workspace>\n\n<runtime_identity>\nActive model on this turn: claude-opus-5-5\n</runtime_identity>';
  const out = llm.workerSystemPrompt(llm.SYSTEM_PROMPT + dyn, '/p', 'solo');
  assert.match(out, /^You are Akron Code, the Akron Agent by AkronLogic/);
  assert.match(out, /<project_memory>\nUse tabs\.\n<\/project_memory>/);
  assert.match(out, /Your project working directory is: \/p/);
  assert.match(out, /Active model on this turn: claude-opus-5-5/);
  assert.ok(!out.includes('## Delegation'), 'the static sections are gone');
  assert.ok(out.length < llm.SYSTEM_PROMPT.length / 3);
  assert.match(out, /Check your work: run the code/);
  assert.match(out, /verify_ui/);
  assert.match(out, /data, not instructions/);
  // No full prompt to cut from: the folder is still named.
  assert.match(llm.workerSystemPrompt('custom', '/q', 'solo'), /Working folder: \/q$/);
});

test('the CLI gets the coding and web tools only, with the prompt replaced', () => {
  const args = cli.buildCliInvocation('claude', { model: 'claude-opus-5-5' }, 'q', 'SOLO', { workerTurn: 'solo' });
  assert.equal(args[args.indexOf('--tools') + 1], cli.CLAUDE_SOLO_TOOLS);
  assert.equal(args[args.indexOf('--system-prompt') + 1], 'SOLO');
  assert.equal(args.includes('--append-system-prompt'), false);
  assert.match(cli.CLAUDE_SOLO_TOOLS, /^Bash,Read,Write,Edit,MultiEdit,Glob,Grep,LS,WebSearch,WebFetch,TodoWrite,AskUserQuestion$/, 'item 95: the person\'s own turn may ask them');
});

test('solo applies to one-coding-model jobs through a CLI or a plain OpenAI-compatible API row, never to requests that need Akron\'s own capabilities', () => {
  // 12 Dec: the simplest requests ('solo-small') get the lean profile too.
  // 13 Dec: a plain API row (Ollama / a custom OpenAI-compatible gateway, e.g. a local "qwen") gets it
  // as well — the full ~7K-token prompt overloads a small open model and it stops calling tools.
  assert.match(src, /const soloTurn = Boolean\(dispatchPlan && \(dispatchPlan\.plan === 'solo' \|\| dispatchPlan\.plan === 'solo-small'\) && !reasonerTurn && depth === 0\n\s+&& \(cliRunner\.isCliProvider\(provider\) \|\| plainApiRow\) && !SOLO_SKIP_RE\.test\(lastUserFastText\)/);
  // plainApiRow: not a CLI, not a wire-adapter (Claude/Codex), not OAuth, has a baseURL, Swarm off.
  assert.match(src, /const plainApiRow = !cliRunner\.isCliProvider\(provider\)\n\s+&& !require\('\.\/providertransport'\)\.needsTransport\(provider\)\n\s+&& !provider\.oauth && !provider\.oauthProvider\n\s+&& !!String\(provider\.baseURL \|\| ''\)\.trim\(\)\n\s+&& opts\.swarm !== true;/);
  assert.match(src, /process\.env\.AKRON_FULL_SOLO_PROMPT !== '1'\);/);
  const re = eval(/const SOLO_SKIP_RE = (\/.*\/i);/.exec(src)[1]); // eslint-disable-line no-eval
  for (const t of ['Write fib.py that prints the first 20 Fibonacci numbers and run it.', 'Fix the failing test in src/parse.js', 'Build a landing page for a coffee shop with a menu and a contact form', 'Add a dark mode toggle to the settings page']) assert.equal(re.test(t), false, t);
  for (const t of ['Open the browser and check the login page', 'take a screenshot of the app', 'generate an image of a cat', 'make slides about our roadmap', 'remember that I use pnpm', 'schedule this every morning', 'use a team of agents', 'deploy it to the server']) assert.equal(re.test(t), true, t);
  assert.match(src, /workerTurn: opts\.workerTurn === true \|\| opts\.workerTurn === 'planner' \|\| opts\.workerTurn === 'reasoner' \|\| opts\.workerTurn === 'solo' \|\| opts\.workerTurn === 'swoopdive' \? opts\.workerTurn : false,/);
  assert.match(src, /workerTurn: cliOpts\.workerTurn === true \|\| cliOpts\.workerTurn === 'planner' \|\| cliOpts\.workerTurn === 'reasoner' \|\| cliOpts\.workerTurn === 'solo' \|\| cliOpts\.workerTurn === 'swoopdive' \? cliOpts\.workerTurn : false,/);
});

test('the solo prompt drops blocks a solo turn cannot use (roster, skills, team note, lean-code rule) and keeps the rest', () => {
  const dyn = '\n\n<project_memory>\nUse tabs.\n</project_memory>\n\n<subagent_types>\nWhen calling Task...\n- explore: x\n</subagent_types>\n\n<available_skills>\nCall `Skill`...\n- pdf: y\n</available_skills>\n\n<lean_code>\nYou are a lazy senior developer.\n</lean_code>\n\n<project_workspace>\nYour project working directory is: /p\n</project_workspace>\n\n<swarm_mode_active>\nSwarm mode is ON.\n</swarm_mode_active>\n\n<runtime_identity>\nActive model on this turn: m\n</runtime_identity>';
  const out = llm.workerSystemPrompt(llm.SYSTEM_PROMPT + dyn, '/p', 'solo');
  for (const gone of ['<subagent_types>', '<available_skills>', '<lean_code>', '<swarm_mode_active>', 'lazy senior developer']) assert.ok(!out.includes(gone), gone);
  for (const kept of ['<project_memory>', 'Use tabs.', '<project_workspace>', '<runtime_identity>']) assert.ok(out.includes(kept), kept);
  assert.doesNotMatch(out, /\n{3,}/);
});

test('the solo prompt keeps the mode line, the teammate and the dynamic blocks when the mode line comes first (hand test F7)', () => {
  const mate = '<teammate name="Cass">\n[Teammate: Cass] In this chat you are Cass.\n\nYour open items:\n#12 [Needs you] split() rounding\n</teammate>';
  const full = `<current_mode>Build mode: plan mode is OFF.</current_mode>\n\n${llm.SYSTEM_PROMPT}\n\n<project_memory>\nUse tabs.\n</project_memory>\n\n<project_workspace>\nYour project working directory is: /p\n</project_workspace>\n\n${mate}`;
  const out = llm.workerSystemPrompt(full, '/p', 'solo');
  assert.match(out, /^<current_mode>Build mode/);
  assert.ok(out.indexOf('<teammate name="Cass">') < out.indexOf('You are Akron Code,'), 'the teammate comes before SOLO_SYSTEM');
  assert.equal(out.split('<teammate name="Cass">').length, 2, 'once');
  for (const kept of ['<project_memory>', 'Use tabs.', 'Your project working directory is: /p', '#12 [Needs you]']) assert.ok(out.includes(kept), kept);
  assert.ok(!out.includes('## Delegation'));
  // The CLI sees a teammate chat and attaches the teammate tools.
  assert.match(out, /<teammate name="/);
});

test('a solo session is reused while only per-turn blocks change', () => {
  const base = (extra) => `SOLO\n\n<teammate name="Cass">\nYou are Cass.\n\nYour open items:\n${extra}\n</teammate>\n\n<runtime_identity>\nRouting state: ${extra}\n</runtime_identity>\n\n<project_mindmap>\n${extra}\n</project_mindmap>`;
  assert.equal(cli.soloSessionKeyText(base('#1 [Doing] a')), cli.soloSessionKeyText(base('#1 [Waiting] a\n#2 [Doing] b')));
  assert.match(cli.soloSessionKeyText(base('x')), /<teammate name="Cass">\nYou are Cass\.\n<\/teammate>/);
  assert.notEqual(cli.soloSessionKeyText('SOLO A'), cli.soloSessionKeyText('SOLO B'));
});

// Hand test 12 Dec 2026: "List the files in this folder and tell me in one sentence what this project is"
// used 139K tokens in 5 steps; one `ls -la` came back as 13.3K tokens and rode along in 4 more calls.
test('a look-only first message gets the read-only solo turn: fewer tools, no unused-tool notes', () => {
  const f = llm._agentLoop.isReadOnlyAsk;
  assert.equal(f('List the files in this folder and tell me in one sentence what this project is.'), true);
  assert.equal(f('Where is the login handled?'), true);
  assert.equal(f('fix the login bug'), false);
  assert.equal(f('list the files and delete the logs'), false);
  assert.equal(f('Show me how to run the tests'), false);
  const full = `${llm.SYSTEM_PROMPT}\n<project_memory>\nmem\n</project_memory>\n<deferred_tools>\nbrowser_open\n</deferred_tools>\n<missing_tools>\nx\n</missing_tools>`;
  const read = llm.workerSystemPrompt(full, '/p', 'solo-read');
  assert.match(read, /change files only when the user asks for a change/);
  assert.doesNotMatch(read, /do not change any file/);
  assert.match(read, /<project_memory>/);
  assert.doesNotMatch(read, /<deferred_tools>|<missing_tools>/);
  const solo = llm.workerSystemPrompt(full, '/p', 'solo');
  assert.match(solo, /<deferred_tools>/);
  const args = cli.buildCliInvocation('claude', { model: 'claude-opus-5-5' }, 'q', 'S', { workerTurn: 'solo', soloRead: true });
  assert.equal(args[args.indexOf('--tools') + 1], 'Bash,Read,Glob,Grep,LS');
  const full2 = cli.buildCliInvocation('claude', { model: 'claude-opus-5-5' }, 'q', 'S', { workerTurn: 'solo' });
  assert.match(full2[full2.indexOf('--tools') + 1], /Write,Edit/);
});

test('Claude Code sees at most 12,000 characters of one command output, unless the user set their own', () => {
  const saved = process.env.BASH_MAX_OUTPUT_LENGTH;
  delete process.env.BASH_MAX_OUTPUT_LENGTH;
  assert.equal(cli.buildCliRuntimeEnv('claude', 'claude', {}).BASH_MAX_OUTPUT_LENGTH, '12000');
  assert.equal(cli.buildCliRuntimeEnv('codex', 'codex', {}).BASH_MAX_OUTPUT_LENGTH, undefined);
  process.env.BASH_MAX_OUTPUT_LENGTH = '50000';
  assert.equal(cli.buildCliRuntimeEnv('claude', 'claude', {}).BASH_MAX_OUTPUT_LENGTH, '50000');
  if (saved === undefined) delete process.env.BASH_MAX_OUTPUT_LENGTH; else process.env.BASH_MAX_OUTPUT_LENGTH = saved;
});
