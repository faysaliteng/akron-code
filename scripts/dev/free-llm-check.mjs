#!/usr/bin/env node
// Item 61 (owner, 2 Dec 20:20: "did you ever use the free llm api unified in any test?"):
// a repeatable check of Akron's free-model router, with results per provider in a table.
//
// It asks the router (default http://127.0.0.1:3001/v1, the one the app starts) for a short
// answer on the Free aliases `auto`, `fast` and `smart`, streamed and not, and reports for each:
// which provider answered, its model, how many providers were skipped before it (one at its
// limit falls through to the next before the first word, so the reply is never restarted),
// the time, the tokens and the cost (always 0: the free router is on this computer).
//
//   node scripts/dev/free-llm-check.mjs                   # the app's router; token from ~/.autobot/freellm.json
//   node scripts/dev/free-llm-check.mjs --base http://127.0.0.1:3002/v1 --aliases auto,smart
//   node scripts/dev/free-llm-check.mjs --json            # rows as JSON
//
// It only talks to the router on this computer and never prints the router token.
// Tests: test/freellm-offline-e2e.test.js (the router in front of the mock model server).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_BASE = 'http://127.0.0.1:3001/v1';
export const DEFAULT_ALIASES = ['auto', 'fast', 'smart'];
export const DEFAULT_PROMPT = 'In one short sentence: what is a linked list?';

/** One request through the router. Never throws: a failure is a row with ok:false. */
export async function askOnce({ base = DEFAULT_BASE, token = '', alias = 'auto', stream = true, prompt = DEFAULT_PROMPT, fetchImpl = fetch, timeoutMs = 120000 } = {}) {
  const started = Date.now();
  const row = { alias, mode: stream ? 'stream' : 'json', ok: false, provider: '', model: '', skipped: 0, restarts: 0, ms: 0, prompt_tokens: 0, completion_tokens: 0, cost: 0, answer: '', error: '' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(String(base).replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify({ model: alias, stream, messages: [{ role: 'user', content: prompt }], max_tokens: 200, ...(stream ? { stream_options: { include_usage: true } } : {}) }),
      signal: ctrl.signal,
    });
    row.provider = res.headers.get('x-freellm-provider') || '';
    row.model = res.headers.get('x-freellm-model') || '';
    row.skipped = Number(res.headers.get('x-freellm-attempts') || 0) || 0;
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      let msg = t;
      try { const j = JSON.parse(t); msg = (j && j.error && (j.error.message || j.error)) || t; } catch (_) {}
      row.error = `HTTP ${res.status}: ${String(msg).replace(/\s+/g, ' ').slice(0, 200)}`;
      return row;
    }
    if (stream) {
      const text = await res.text();
      let answer = '';
      for (const line of text.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const p = line.slice(5).trim();
        if (!p || p === '[DONE]') continue;
        let j; try { j = JSON.parse(p); } catch (_) { continue; }
        const d = j.choices && j.choices[0] && j.choices[0].delta;
        if (d && d.role === 'assistant') row.restarts += 1; // each upstream stream opens with one
        if (d && typeof d.content === 'string') answer += d.content;
        if (j.usage) { row.prompt_tokens = Number(j.usage.prompt_tokens) || 0; row.completion_tokens = Number(j.usage.completion_tokens) || 0; }
        if (!row.model && j.model) row.model = j.model;
      }
      row.restarts = Math.max(0, row.restarts - 1); // the first opening is not a restart
      row.answer = answer.trim();
    } else {
      const j = await res.json();
      row.answer = String((j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '').trim();
      if (j && j.usage) { row.prompt_tokens = Number(j.usage.prompt_tokens) || 0; row.completion_tokens = Number(j.usage.completion_tokens) || 0; }
      if (!row.model && j && j.model) row.model = j.model;
    }
    row.ok = Boolean(row.answer);
    if (!row.ok) row.error = 'empty answer';
    return row;
  } catch (e) {
    row.error = e && e.name === 'AbortError' ? `no answer in ${Math.round(timeoutMs / 1000)} s` : String((e && e.message) || e).slice(0, 200);
    return row;
  } finally {
    clearTimeout(timer);
    row.ms = Date.now() - started;
  }
}

/** Every alias, streamed and not. */
export async function runFreeLlmCheck({ base = DEFAULT_BASE, token = '', aliases = DEFAULT_ALIASES, modes = ['stream', 'json'], prompt = DEFAULT_PROMPT, fetchImpl = fetch, timeoutMs } = {}) {
  const rows = [];
  for (const alias of aliases) {
    for (const m of modes) rows.push(await askOnce({ base, token, alias, stream: m === 'stream', prompt, fetchImpl, timeoutMs }));
  }
  return rows;
}

/** Totals per provider (the table the plan asks for). */
export function byProvider(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const k = r.ok ? (r.provider || 'unknown') : 'failed';
    const t = map.get(k) || { provider: k, answers: 0, prompt_tokens: 0, completion_tokens: 0, ms: 0, skipped: 0, restarts: 0, cost: 0, aliases: new Set() };
    t.answers += 1;
    t.prompt_tokens += r.prompt_tokens || 0;
    t.completion_tokens += r.completion_tokens || 0;
    t.ms += r.ms || 0;
    t.skipped += r.skipped || 0;
    t.restarts += r.restarts || 0;
    t.aliases.add(r.alias);
    map.set(k, t);
  }
  return [...map.values()].map((t) => ({ ...t, avgMs: t.answers ? Math.round(t.ms / t.answers) : 0, aliases: [...t.aliases].join(', ') }));
}

const cell = (v) => String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
export function formatRows(rows) {
  const head = '| Alias | Mode | Answered by | Model | Skipped before | Restarts | Time | Tokens in / out | Cost | Result |\n|---|---|---|---|---|---|---|---|---|---|';
  const body = (rows || []).map((r) => `| ${cell(r.alias)} | ${r.mode} | ${cell(r.provider || '-')} | ${cell(r.model || '-')} | ${r.skipped} | ${r.restarts} | ${(r.ms / 1000).toFixed(1)} s | ${r.prompt_tokens} / ${r.completion_tokens} | $0.00 | ${r.ok ? 'answered: ' + cell(r.answer.slice(0, 60)) : 'failed: ' + cell(r.error)} |`);
  return [head, ...body].join('\n');
}
export function formatProviders(rows) {
  const head = '| Provider | Answers | Aliases | Avg time | Tokens in / out | Skipped before | Cost |\n|---|---|---|---|---|---|---|';
  const body = byProvider(rows).map((t) => `| ${cell(t.provider)} | ${t.answers} | ${cell(t.aliases)} | ${(t.avgMs / 1000).toFixed(1)} s | ${t.prompt_tokens} / ${t.completion_tokens} | ${t.skipped} | $0.00 |`);
  return [head, ...body].join('\n');
}

/** The router token the app uses (~/.autobot/freellm.json), read only, never printed. */
export function tokenFromConfig(file = path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'freellm.json')) {
  try { return String(JSON.parse(fs.readFileSync(file, 'utf8')).token || ''); } catch (_) { return ''; }
}

export function parseArgs(argv) {
  const o = { base: DEFAULT_BASE, aliases: DEFAULT_ALIASES.slice(), json: false, prompt: DEFAULT_PROMPT, tokenFile: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v == null) throw new Error(`${a} needs a value`); return v; };
    if (a === '--base') o.base = val();
    else if (a === '--aliases') o.aliases = val().split(',').map((x) => x.trim()).filter(Boolean);
    else if (a === '--prompt') o.prompt = val();
    else if (a === '--token-file') o.tokenFile = val();
    else if (a === '--json') o.json = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log('node scripts/dev/free-llm-check.mjs [--base URL] [--aliases auto,fast,smart] [--prompt TEXT] [--token-file FILE] [--json]');
    return;
  }
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(o.base + '/')) throw new Error('only a router on this computer (127.0.0.1 / localhost) is checked');
  const token = process.env.FREELLM_TOKEN || (o.tokenFile ? tokenFromConfig(o.tokenFile) : tokenFromConfig());
  const rows = await runFreeLlmCheck({ base: o.base, token, aliases: o.aliases, prompt: o.prompt });
  if (o.json) { console.log(JSON.stringify(rows, null, 2)); return; }
  console.log(`Free-model router check, ${new Date().toISOString()}, ${o.base}\n`);
  console.log(formatRows(rows));
  console.log('\nPer provider:\n');
  console.log(formatProviders(rows));
  const failed = rows.filter((r) => !r.ok).length;
  console.log(`\n${rows.length - failed} of ${rows.length} answered.`);
  process.exitCode = failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((e) => { console.error(String((e && e.message) || e)); process.exitCode = 2; });
}
