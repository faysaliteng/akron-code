#!/usr/bin/env node
// Real coding evals (item 5): the same fixed tasks for Akron Code, Claude Code
// alone and Antigravity alone, scored automatically by hidden tests that the
// agent never sees (they are added to a copy of its folder after it finishes).
//
//   node evals/real/run.mjs prepare <run> <tool>        copy starting files, write prompts
//   node evals/real/run.mjs cli <run> <tool> [--model M] [task...]  run claude-code / antigravity / cursor headless
//   node evals/real/run.mjs meta <run> akron <task> <seconds> <tokens> [model]   record a UI run
//   node evals/real/run.mjs score <run>                 hidden tests -> results.json + results.md
//   node evals/real/run.mjs verify [task...]            hidden tests fail on the seed, pass on reference/
//
// <run> is a folder name under ~/akron-evals. Akron runs in the installed app
// (prompt pasted into a new chat, Auto model, Swarm as the user has it); the
// other two run through their official CLIs on the same Mac and subscriptions.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TASKS = path.join(HERE, 'tasks');
const HOME = os.homedir();
const ROOT = process.env.AKRON_EVALS_ROOT ? path.resolve(process.env.AKRON_EVALS_ROOT) : path.join(HOME, 'akron-evals'); // the release benchmark runs in a temporary root
const RUNTIMES = path.join(HOME, 'Library', 'Application Support', 'Akron Code', 'runtimes');
const CLAUDE = path.join(RUNTIMES, 'claude-code', 'current', 'bin', 'claude');
const AGY = path.join(RUNTIMES, 'antigravity-cli', 'current', 'bin', 'agy');
const CURSOR = path.join(HOME, '.autobot', 'bin', 'cursor-agent');
const TOOLS = ['akron', 'claude-code', 'antigravity', 'cursor'];
const taskIds = () => fs.readdirSync(TASKS).filter((t) => fs.existsSync(path.join(TASKS, t, 'prompt.md'))).sort();
const tilde = (p) => (p.startsWith(HOME) ? '~' + p.slice(HOME.length) : p);
const dirOf = (run, tool, task) => path.join(ROOT, run, tool, task);
const promptFor = (run, tool, task) => fs.readFileSync(path.join(TASKS, task, 'prompt.md'), 'utf8').trim().split('{DIR}').join(tilde(dirOf(run, tool, task)));
const writeJson = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n');

function prepare(run, tool) {
  if (!TOOLS.includes(tool)) throw new Error('tool: ' + TOOLS.join(' | '));
  const lines = [];
  for (const t of taskIds()) {
    const d = dirOf(run, tool, t);
    fs.mkdirSync(d, { recursive: true });
    const seed = path.join(TASKS, t, 'seed');
    if (fs.existsSync(seed)) fs.cpSync(seed, d, { recursive: true });
    lines.push(`## ${t}\n${promptFor(run, tool, t)}\n`);
  }
  fs.writeFileSync(path.join(ROOT, run, tool, 'PROMPTS.md'), lines.join('\n'));
  console.log(`prepared ${taskIds().length} tasks in ${tilde(path.join(ROOT, run, tool))}`);
}

function tokensClaude(out) {
  const mu = out && out.modelUsage ? Object.values(out.modelUsage) : [];
  if (mu.length) {
    const s = (k) => mu.reduce((a, m) => a + (Number(m[k]) || 0), 0);
    return { input: s('inputTokens') + s('cacheCreationInputTokens'), cached: s('cacheReadInputTokens'), output: s('outputTokens'), costUsd: out.total_cost_usd || null };
  }
  const u = (out && out.usage) || {};
  return { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), cached: u.cache_read_input_tokens || 0, output: u.output_tokens || 0, costUsd: out && out.total_cost_usd };
}

function tokensAgy(streamText) {
  let usage = null;
  for (const line of streamText.split('\n')) {
    if (!line.trim()) continue;
    try { const o = JSON.parse(line); const u = o.usage || (o.result && o.result.usage) || (o.data && o.data.usage); if (u) usage = u; } catch (_) {}
  }
  if (!usage) return null;
  return { input: usage.input_tokens || 0, cached: usage.cache_read_tokens || 0, output: (usage.output_tokens || 0) + (usage.thinking_tokens || 0), costUsd: null };
}

// Cursor's stream reports usage per model call; the calls add up (as Akron's
// own Cursor integration counts them, electron/cursor-cli.js).
function tokensCursor(streamText) {
  let input = 0, cached = 0, output = 0, seen = false, final = null;
  for (const line of streamText.split('\n')) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch (_) { continue; }
    const u = o.usage || (o.message && o.message.usage) || (o.result && o.result.usage);
    if (!u) continue;
    const n = (v) => Number(v) || 0;
    const row = { input: n(u.input_tokens || u.inputTokens || u.prompt_tokens) + n(u.cache_creation_input_tokens || u.cacheWriteTokens), cached: n(u.cache_read_input_tokens || u.cacheReadTokens || u.cache_read_tokens), output: n(u.output_tokens || u.outputTokens || u.completion_tokens) + n(u.reasoning_tokens || u.reasoningTokens) };
    if (o.type === 'result') { final = row; continue; }
    input += row.input; cached += row.cached; output += row.output; seen = true;
  }
  const summed = { input, cached, output, costUsd: null };
  if (final && (!seen || final.input + final.cached + final.output > input + cached + output)) return { ...final, costUsd: null };
  return seen ? summed : null;
}

const DEFAULT_MODEL = { 'claude-code': 'claude-opus-5-5', antigravity: 'gemini-4-carbon-high', cursor: 'auto' };
// The model a run really used, from the tool's own output (Cursor's Auto never says).
function modelFromOutput(tool, stdout) {
  try {
    if (tool === 'claude-code') { const o = JSON.parse(stdout); return Object.keys(o.modelUsage || {}).join(' + ') || ''; }
    const seen = new Set();
    for (const line of String(stdout || '').split('\n')) { const m = /"model":"([^"]+)"/.exec(line); if (m) seen.add(m[1]); }
    return [...seen].join(' + ');
  } catch (_) { return ''; }
}

function cli(run, tool, rest) {
  if (!['claude-code', 'antigravity', 'cursor'].includes(tool)) throw new Error('cli runs claude-code, antigravity or cursor');
  const mi = rest.indexOf('--model');
  const model = mi >= 0 ? rest[mi + 1] : DEFAULT_MODEL[tool];
  const only = mi >= 0 ? rest.filter((_, i) => i !== mi && i !== mi + 1) : rest;
  const empty = path.join(ROOT, 'empty-mcp.json');
  if (!fs.existsSync(empty)) { fs.mkdirSync(ROOT, { recursive: true }); writeJson(empty, { mcpServers: {} }); }
  for (const t of (only.length ? only : taskIds())) {
    const d = dirOf(run, tool, t);
    if (!fs.existsSync(d)) throw new Error('run prepare first: ' + d);
    const prompt = promptFor(run, tool, t);
    const t0 = Date.now();
    const r = tool === 'claude-code'
      ? spawnSync(CLAUDE, ['-p', prompt, '--model', model, '--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', empty, '--no-session-persistence', '--output-format', 'json'], { cwd: d, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30 * 60 * 1000 })
      : tool === 'antigravity'
        ? spawnSync(AGY, ['-p', prompt, '--output-format', 'stream-json', '--add-dir', d, '--model', model, '--dangerously-skip-permissions'], { cwd: d, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30 * 60 * 1000 })
        : spawnSync(CURSOR, ['-p', '--output-format', 'stream-json', '--trust', '--force', '--model', model, prompt], { cwd: d, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30 * 60 * 1000 });
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    let tokens = null;
    if (tool === 'claude-code') { try { tokens = tokensClaude(JSON.parse(r.stdout)); } catch (_) {} } else if (tool === 'antigravity') tokens = tokensAgy(r.stdout || ''); else tokens = tokensCursor(r.stdout || '');
    const logDir = path.join(ROOT, run, tool, '.logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(path.join(logDir, `${t}.out`), r.stdout || '');
    fs.writeFileSync(path.join(logDir, `${t}.err`), r.stderr || '');
    writeJson(path.join(ROOT, run, tool, `${t}.meta.json`), { tool, task: t, model, modelReported: modelFromOutput(tool, r.stdout), seconds, exit: r.status, signal: r.signal || null, tokens, at: new Date().toISOString() });
    console.log(`${tool} ${t}: ${seconds}s exit ${r.status}${tokens ? ` tokens ${tokens.input + tokens.cached + tokens.output}` : ''}`);
  }
}

function meta(run, tool, task, seconds, tokens, model) {
  writeJson(path.join(ROOT, run, tool, `${task}.meta.json`), { tool, task, model: model || '', seconds: Number(seconds), tokens: { total: Number(tokens) }, at: new Date().toISOString(), via: 'installed app (UI)' });
}

// Run a task's hidden tests in a folder; a crash before tests ran counts every test as failed.
function runHidden(dir, t) {
  fs.cpSync(path.join(TASKS, t, 'hidden'), path.join(dir, 'hidden'), { recursive: true });
  const files = fs.readdirSync(path.join(dir, 'hidden'));
  let pass = 0, total = 0, out = '';
  if (files.some((f) => f.endsWith('.py'))) {
    const r = spawnSync('python3', ['-m', 'unittest', 'discover', '-s', 'hidden', '-p', 'test_*.py', '-v'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
    out = (r.stdout || '') + (r.stderr || '');
    pass = (out.match(/ \.\.\. ok$/gm) || []).length;
    total = (out.match(/ \.\.\. (ok|FAIL|ERROR)$/gm) || []).length || Number((out.match(/Ran (\d+) test/) || [])[1] || 0);
  } else {
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files.map((f) => path.join('hidden', f))], { cwd: dir, encoding: 'utf8', timeout: 120000 });
    out = (r.stdout || '') + (r.stderr || '');
    pass = Number((out.match(/^# pass (\d+)/m) || [])[1] || 0);
    total = pass + Number((out.match(/^# fail (\d+)/m) || [])[1] || 0) + Number((out.match(/^# cancelled (\d+)/m) || [])[1] || 0);
  }
  const expected = files.reduce((a, f) => a + (fs.readFileSync(path.join(TASKS, t, 'hidden', f), 'utf8').match(/^(test\(|    def test_)/gm) || []).length, 0);
  if (total < expected) total = expected;
  return { pass, total, out };
}

// Before any tool runs: the starting files fail the hidden tests and reference/
// (laid over the starting files) passes all of them.
function verify(only) {
  let bad = 0;
  for (const t of (only.length ? only : taskIds())) {
    const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `verify-${t}-${tag}-`));
    const a = tmp('seed');
    if (fs.existsSync(path.join(TASKS, t, 'seed'))) fs.cpSync(path.join(TASKS, t, 'seed'), a, { recursive: true });
    const s0 = runHidden(a, t);
    const b = tmp('ref');
    if (fs.existsSync(path.join(TASKS, t, 'seed'))) fs.cpSync(path.join(TASKS, t, 'seed'), b, { recursive: true });
    if (!fs.existsSync(path.join(TASKS, t, 'reference'))) { console.log(`${t}: no reference/`); bad++; continue; }
    fs.cpSync(path.join(TASKS, t, 'reference'), b, { recursive: true });
    const s1 = runHidden(b, t);
    const ok = s0.pass < s0.total && s1.total > 0 && s1.pass === s1.total;
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'BAD '} ${t}: seed ${s0.pass}/${s0.total}, reference ${s1.pass}/${s1.total}${ok ? '' : '\n' + s1.out.split('\n').filter((l) => /not ok|FAIL|Error|assert/i.test(l)).slice(0, 8).join('\n')}`);
    fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true });
  }
  if (bad) { console.log(`${bad} task(s) not ready`); process.exit(1); }
}

function score(run) {
  const results = [];
  for (const tool of TOOLS) {
    if (!fs.existsSync(path.join(ROOT, run, tool))) continue;
    for (const t of taskIds()) {
      const d = dirOf(run, tool, t);
      // Only tasks this tool actually ran (a run can cover part of the set).
      if (!fs.existsSync(d) || !fs.existsSync(path.join(ROOT, run, tool, `${t}.meta.json`))) continue;
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `eval-${t}-`));
      fs.cpSync(d, tmp, { recursive: true, filter: (src) => !/[/\\](node_modules|\.git|hidden)([/\\]|$)/.test(src.slice(d.length)) });
      const { pass, total, out } = runHidden(tmp, t);
      let m = {};
      try { m = JSON.parse(fs.readFileSync(path.join(ROOT, run, tool, `${t}.meta.json`), 'utf8')); } catch (_) {}
      const tok = m.tokens ? (m.tokens.total || (m.tokens.input || 0) + (m.tokens.cached || 0) + (m.tokens.output || 0)) : null;
      results.push({ tool, task: t, model: m.model || '', modelReported: m.modelReported || '', pass, total, solved: total > 0 && pass === total, seconds: m.seconds ?? null, tokens: tok, costUsd: m.tokens && m.tokens.costUsd || null });
      fs.writeFileSync(path.join(ROOT, run, tool, `${t}.score.txt`), out);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  writeJson(path.join(ROOT, run, 'results.json'), results);
  const by = (tool) => results.filter((r) => r.tool === tool);
  const fmtTok = (n) => (n == null ? '—' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : Math.round(n / 1000) + 'K');
  const modelOf = (tool) => [...new Set(by(tool).map((r) => r.model).filter(Boolean))].join(', ') || '?';
  const lines = ['| Task | ' + TOOLS.filter((t) => by(t).length).map((t) => `${t} (${modelOf(t)})`).join(' | ') + ' |', '|---|' + TOOLS.filter((t) => by(t).length).map(() => '---').join('|') + '|'];
  for (const t of taskIds().filter((x) => results.some((r) => r.task === x))) {
    const cells = TOOLS.filter((tool) => by(tool).length).map((tool) => {
      const r = results.find((x) => x.tool === tool && x.task === t);
      return r ? `${r.solved ? '✓' : '✗'} ${r.pass}/${r.total} · ${r.seconds ?? '—'} s · ${fmtTok(r.tokens)}` : '—';
    });
    lines.push(`| ${t} | ${cells.join(' | ')} |`);
  }
  const sums = TOOLS.filter((tool) => by(tool).length).map((tool) => {
    const rs = by(tool); const solved = rs.filter((r) => r.solved).length; const tests = rs.reduce((a, r) => a + r.pass, 0); const all = rs.reduce((a, r) => a + r.total, 0);
    const secs = rs.reduce((a, r) => a + (r.seconds || 0), 0); const tok = rs.reduce((a, r) => a + (r.tokens || 0), 0);
    return `**${solved}/${rs.length} solved** · ${tests}/${all} tests · ${Math.round(secs)} s · ${fmtTok(tok)}`;
  });
  lines.push(`| **Total** | ${sums.join(' | ')} |`);
  fs.writeFileSync(path.join(ROOT, run, 'results.md'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

const [cmd, run, tool, ...rest] = process.argv.slice(2);
if (cmd === 'prepare') prepare(run, tool);
else if (cmd === 'cli') cli(run, tool, rest);
else if (cmd === 'meta') meta(run, tool, rest[0], rest[1], rest[2], rest[3]);
else if (cmd === 'verify') verify([run, tool, ...rest].filter(Boolean));
else if (cmd === 'score') score(run);
else { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 12).join('\n')); process.exit(1); }
