#!/usr/bin/env node
// Orchestrator tax: how many tokens a tool adds to every model call when it
// drives Claude Code, measured with one real call per profile.
//
//   node evals/real/overhead.mjs [--repeat N] [profile...]   default: 3 rounds, every profile in overhead-profiles/
//
// A profile (evals/real/overhead-profiles/<name>.json for the controls,
// ~/akron-evals/overhead/profiles/<name>.json built by build-overhead-profiles.py
// for the other tools) recreates what a tool
// puts around the official Claude Code CLI, taken from its source and shipped
// build (docs/teardown/<tool>/): extra flags, an appended system prompt, files
// in the project (CLAUDE.md, .claude/skills/...), settings (hooks), and MCP
// servers, given as tool lists served by mcp-stub.mjs. The same prompt is sent
// once with each profile in a fresh empty folder; the call's prompt size
// (new input + cache writes + cache reads) minus the "bare" profile's is the
// tax that tool adds to every call. Nothing of the tools themselves is run.
//
// Results go to ~/akron-evals/overhead/<profile>.json and a table on stdout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROFILES = path.join(HERE, 'overhead-profiles'); // controls (bare, empty settings)
const BUILT = path.join(os.homedir(), 'akron-evals', 'overhead', 'profiles'); // other tools' setups: build-overhead-profiles.py
const STUB = path.join(HERE, 'mcp-stub.mjs');
const HOME = os.homedir();
const OUT = path.join(HOME, 'akron-evals', 'overhead');
const CLAUDE = path.join(HOME, 'Library', 'Application Support', 'Akron Code', 'runtimes', 'claude-code', 'current', 'bin', 'claude');
const PROMPT = 'Reply with the single word OK. Do not use any tools.';
const MODEL = process.env.OVERHEAD_MODEL || 'claude-opus-5-5';

export function profileArgs(p, dir) {
  const args = ['-p', PROMPT, '--model', MODEL, '--output-format', 'json', '--no-session-persistence',
    '--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions',
    '--setting-sources', p.settingSources ?? ''];
  const servers = {};
  for (const [name, s] of Object.entries(p.mcpServers || {})) {
    const tools = path.join(dir, `.mcp-${name}.json`);
    fs.writeFileSync(tools, JSON.stringify(s.tools || []));
    servers[name] = { command: process.execPath, args: [STUB, tools] };
  }
  const cfg = path.join(dir, '.mcp-config.json');
  fs.writeFileSync(cfg, JSON.stringify({ mcpServers: servers }));
  args.push('--strict-mcp-config', '--mcp-config', cfg);
  if (p.settings) {
    const f = path.join(dir, '.profile-settings.json');
    fs.writeFileSync(f, JSON.stringify(p.settings));
    args.push('--settings', f);
  }
  if (p.appendSystemPrompt) args.push('--append-system-prompt', p.appendSystemPrompt);
  return args.concat(p.extraArgs || []);
}

export function promptTokens(out) {
  const mu = out && out.modelUsage ? Object.values(out.modelUsage) : [];
  const u = (out && out.usage) || {};
  const one = (input, write, read) => ({ input, cacheWrite: write, cacheRead: read, prompt: input + write + read });
  if (u.input_tokens != null) return one(u.input_tokens || 0, u.cache_creation_input_tokens || 0, u.cache_read_input_tokens || 0);
  const s = (k) => mu.reduce((a, m) => a + (Number(m[k]) || 0), 0);
  return one(s('inputTokens'), s('cacheCreationInputTokens'), s('cacheReadInputTokens'));
}

function runProfile(name) {
  const file = [PROFILES, BUILT].map((d) => path.join(d, `${name}.json`)).find((f) => fs.existsSync(f));
  if (!file) throw new Error(`no profile ${name} (run evals/real/build-overhead-profiles.py for other tools)`);
  const p = JSON.parse(fs.readFileSync(file, 'utf8'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `overhead-${name}-`));
  for (const [rel, text] of Object.entries(p.files || {})) {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
  const r = spawnSync(CLAUDE, profileArgs(p, dir), { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 5 * 60 * 1000, env: { ...process.env, ...(p.env || {}) } });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch (_) {}
  const tokens = out ? promptTokens(out) : null;
  const rec = { profile: name, tool: p.tool || name, source: p.source || '', model: MODEL, turns: out && out.num_turns, exit: r.status, tokens, reply: out && String(out.result || '').slice(0, 80), at: new Date().toISOString() };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(rec, null, 2) + '\n');
  fs.writeFileSync(path.join(OUT, `${name}.out.json`), r.stdout || '');
  if (!tokens) fs.writeFileSync(path.join(OUT, `${name}.err.txt`), `${r.stderr || ''}\n${r.stdout || ''}`);
  fs.rmSync(dir, { recursive: true, force: true });
  return rec;
}

export const median = (xs) => { const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2); };

// Rounds are interleaved (bare, then each profile) and each profile's delta is
// taken against the bare call of the same round, so drift in Claude Code's own
// prompt between rounds cancels out; the table shows the median of the rounds.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  const ri = argv.indexOf('--repeat');
  const rounds = ri >= 0 ? Math.max(1, Number(argv[ri + 1]) || 3) : 3;
  const picked = ri >= 0 ? argv.filter((_, i) => i !== ri && i !== ri + 1) : argv;
  const listed = [PROFILES, BUILT].filter((d) => fs.existsSync(d)).flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)));
  const names = (picked.length ? picked : [...new Set(listed)].sort()).filter((n) => n !== 'bare');
  const per = Object.fromEntries(names.map((n) => [n, { prompts: [], deltas: [], last: null }]));
  const bares = [];
  for (let i = 0; i < rounds; i++) {
    const b = runProfile('bare');
    const bp = b.tokens ? b.tokens.prompt : null;
    bares.push(bp);
    for (const n of names) {
      const r = runProfile(n);
      const t = r.tokens ? r.tokens.prompt : null;
      per[n].prompts.push(t); per[n].last = r;
      if (t != null && bp != null) per[n].deltas.push(t - bp);
    }
  }
  const summary = { model: MODEL, rounds, bare: { prompts: bares, median: median(bares) }, profiles: {} };
  console.log(`| Profile | Prompt tokens of one call (median of ${rounds}) | Added per call vs bare Claude Code (median) | Rounds |\n|---|---|---|---|`);
  console.log(`| bare | ${median(bares)} | 0 | ${bares.join(', ')} |`);
  for (const n of names) {
    const x = per[n];
    summary.profiles[n] = { tool: x.last && x.last.tool, source: x.last && x.last.source, prompts: x.prompts, deltas: x.deltas, medianPrompt: median(x.prompts), medianDelta: median(x.deltas) };
    const d = median(x.deltas);
    console.log(`| ${n} | ${median(x.prompts) ?? 'failed'} | ${d == null ? '—' : (d >= 0 ? '+' : '') + d} | ${x.deltas.join(', ')} |`);
  }
  fs.writeFileSync(path.join(OUT, `summary-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`), JSON.stringify(summary, null, 2) + '\n');
}
