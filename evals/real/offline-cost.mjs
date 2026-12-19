#!/usr/bin/env node
// Offline cost measure for item 72 (no model calls, no keys, no network).
//
//   node evals/real/offline-cost.mjs [--json]
//
// overhead.mjs needs one live Claude Code call per profile, so the item-72
// changes are measured here from what Akron would SEND, built by Akron's own
// code: the helper requests (model, input size, files a diff shows), the
// Anthropic API request bodies of a fixed 10-turn conversation run through a
// prompt-cache simulator, and the script-tool guidance. Run it before and after
// a change; every number is deterministic.
//
// Prices (Claude API list, cached 3 Nov 2026): Opus 5.5 $4 in / $20 out, cache
// read 0.05x input, 5-minute cache write 1.25x, 1-hour cache write 2x; Haiku 5.5
// $0.10 / $0.50 (cache read 0.1x). Akron's own usage-estimator table is not used
// here because it still lists older Opus prices.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
if (!process.env.AUTOBOT_HOME) process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-offline-cost-'));
process.env.AKRON_TEST = '1';
const require = createRequire(import.meta.url);
const el = (m) => require(path.join(ROOT, 'electron', m));
const tryEl = (m) => { try { return el(m); } catch (_) { return null; } };

export const PRICES = {
  'claude-opus-5-5': { in: 4, out: 20, read: 0.05 },
  'claude-sonnet-5-5': { in: 2, out: 10, read: 0.05 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, read: 0.1 },
  'claude-haiku-4-5-20251001': { in: 1, out: 5, read: 0.1 },
};
const WRITE = { '5m': 1.25, '1h': 2 };
const tok = (chars) => Math.round(chars / 4);
const usd = (model, inTok, outTok) => { const p = PRICES[model] || PRICES['claude-opus-5-5']; return (inTok * p.in + outTok * p.out) / 1e6; };

// ── (a) helper calls ───────────────────────────────────────────────────────
function line(n, w) { return `+${'x'.repeat(w)} ${n}`; }
function fileDiff(p, lines, w = 60) {
  return [`diff --git a/${p} b/${p}`, `--- a/${p}`, `+++ b/${p}`, `@@ -0,0 +1,${lines} @@`, ...Array.from({ length: lines }, (_, i) => line(i, w))].join('\n') + '\n';
}
// 12 staged files as git orders them: a lock file early, eleven small source files.
export function sampleDiff() {
  const files = [['electron/main.js', 30], ['electron/util.js', 25], ['package-lock.json', 1400], ['src/App.jsx', 40], ['src/api.js', 35],
    ['src/hooks/useThing.js', 20], ['src/ui/Button.jsx', 18], ['src/ui/Card.jsx', 22], ['src/ui/List.jsx', 26], ['test/api.test.js', 30], ['test/ui.test.js', 24], ['vite.config.js', 12]];
  return { files: files.map((f) => f[0]), text: files.map(([p, n]) => fileDiff(p, n)).join('') };
}

function measureHelpers() {
  const scm = el('ide/scm.js');
  const lane = tryEl('helper-lane.js');
  const d = sampleDiff();
  const f = scm.filterDiffForModel(d.text);
  // A file "shows" when at least one of its added lines reached the model.
  const shown = d.files.filter((p) => { const i = f.diff.indexOf(`diff --git a/${p} `); return i >= 0 && /\n\+x/.test(f.diff.slice(i, f.diff.indexOf('\ndiff --git', i + 1) >>> 0 || undefined)); });
  const provider = { transport: 'anthropic', model: 'claude-opus-5-5', apiKey: 'sk-ant-api-offline', baseURL: 'https://api.anthropic.com' };
  const features = [
    { feature: 'commit-message', inChars: f.diff.length + 600, out: 300 },
    { feature: 'pr-summary', inChars: Math.min(f.diff.length + 2400, 40000), out: 900 },
    { feature: 'reply-suggestions', inChars: 8200, out: 360 },
    { feature: 'memory-curate', inChars: 30000, out: 1600 },
  ];
  const rows = features.map((x) => {
    let model = provider.model; let cap = Infinity; let outCap = x.out;
    if (lane && lane.rowsFor) {
      const r = lane.rowsFor({ feature: x.feature, provider });
      model = (r[0] && r[0].model) || model;
      const spec = lane.FEATURES[x.feature] || {};
      cap = spec.inputChars || Infinity; outCap = Math.min(x.out, spec.outputTokens || x.out);
    }
    const inTok = tok(Math.min(x.inChars, cap));
    return { feature: x.feature, model, inputTokens: inTok, outputTokens: outCap, usd: +usd(model, inTok, outCap).toFixed(5) };
  });
  return {
    diff: { files: d.files.length, filesWithContent: shown.length, bytesSent: f.bytes, truncated: f.truncated },
    calls: rows,
    usdPerRound: +rows.reduce((a, r) => a + r.usd, 0).toFixed(5),
  };
}

// ── (b) side calls metered ─────────────────────────────────────────────────
function measureSideCalls() {
  const lane = tryEl('helper-lane.js');
  const doc = path.join(ROOT, 'docs', 'SIDE-CALLS.md');
  const listed = fs.existsSync(doc) ? (fs.readFileSync(doc, 'utf8').match(/^\| `[a-z0-9-]+` \|/gm) || []).length : 0;
  return { documented: listed, meteredFeatures: lane && lane.FEATURES ? Object.keys(lane.FEATURES).length : 0, ledger: Boolean(lane && lane.ledger) };
}

// ── (c)+(e) Anthropic request bodies through a prompt-cache simulator ──────
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
function blocksOf(body) {
  const out = [];
  for (const t of body.tools || []) out.push({ s: JSON.stringify({ ...t, cache_control: undefined }), cc: t.cache_control });
  for (const b of body.system || []) out.push({ s: JSON.stringify({ ...b, cache_control: undefined }), cc: b.cache_control });
  for (const m of body.messages || []) for (const b of m.content) out.push({ s: m.role + JSON.stringify({ ...b, cache_control: undefined }), cc: b.cache_control });
  return out;
}

/** Anthropic-style cache: entries at breakpoint prefixes, a 20-block lookback, reads refresh the TTL. */
export function makeCache() {
  const entries = new Map(); // prefix hash -> { exp, ttlMs }
  return function request(body, nowMs, priceKey = 'claude-opus-5-5') {
    const bl = blocksOf(body);
    const cum = []; let acc = 0; let h = '';
    const hashes = [];
    for (const b of bl) { acc += b.s.length; cum.push(acc); h = sha(h + b.s); hashes.push(h); }
    const bps = bl.map((b, i) => (b.cc ? i : -1)).filter((i) => i >= 0);
    let hit = -1;
    for (const bp of bps) for (let j = bp; j >= Math.max(0, bp - 20); j--) {
      const e = entries.get(hashes[j]);
      if (e && e.exp > nowMs && j > hit) hit = j;
    }
    if (hit >= 0) { const e = entries.get(hashes[hit]); e.exp = nowMs + e.ttlMs; }
    const pr = PRICES[priceKey];
    const res = { read: hit >= 0 ? tok(cum[hit]) : 0, write5m: 0, write1h: 0, fresh: 0 };
    let prev = hit;
    for (const bp of bps) {
      if (bp <= hit) continue;
      const ttl = bl[bp].cc.ttl === '1h' ? '1h' : '5m';
      const n = tok(cum[bp] - (prev >= 0 ? cum[prev] : 0));
      res[ttl === '1h' ? 'write1h' : 'write5m'] += n;
      entries.set(hashes[bp], { exp: nowMs + (ttl === '1h' ? 3600e3 : 300e3), ttlMs: ttl === '1h' ? 3600e3 : 300e3 });
      prev = bp;
    }
    const last = Math.max(prev, hit);
    res.fresh = tok(acc - (last >= 0 ? cum[last] : 0));
    res.units = res.fresh + res.read * pr.read + res.write5m * WRITE['5m'] + res.write1h * WRITE['1h'];
    return res;
  };
}

const TOOLS = Array.from({ length: 40 }, (_, i) => ({ type: 'function', function: { name: `Tool${i}`, description: `Tool ${i}. ` + 'Does a useful thing with files and commands. '.repeat(30), parameters: { type: 'object', properties: { a: { type: 'string', description: 'x'.repeat(80) }, b: { type: 'number' } } } } }));
const CORE = 'You are Akron Code, the Akron Agent. ' + 'Guidance about tools, files, verification and tone. '.repeat(220);
const FILE = Array.from({ length: 600 }, (_, i) => `export const v${i} = ${i}; // some attached source line`).join('\n');

function systemFor(turn) {
  return CORE
    + `\n\n<project_workspace>\nYour project working directory is: /work/app\n</project_workspace>`
    + `\n\n<runtime_identity>\nActive model on this turn: claude-opus-5-5\nRouting state: single model\n</runtime_identity>`
    + `\n\n<long_term_memory>\n- prefers short answers\n- uses pnpm\n</long_term_memory>`
    + `\n\n<project_mindmap>\nfiles changed so far: ${turn * 3}\nsrc/App.jsx (edited turn ${turn})\n</project_mindmap>`
    + `\n\n<editor_context>\nOpen file: src/App.jsx, cursor line ${40 + turn * 7}\n</editor_context>`;
}
function userText(turn) {
  const ask = `Turn ${turn}: please change the next part of the app. ` + 'More detail about what to change. '.repeat(30);
  if (turn === 2 || turn === 6) return ask + `\n\nAttached files:\n\n--- FILE: data.js ---\n${FILE}\n--- END FILE: data.js ---`;
  return ask;
}

/** The fixed reference conversation: 10 user turns x 6 requests; returns [{ body, t }] for one gap pattern (minutes). */
export function conversationBodies(gapsMin, { stepSec = 20 } = {}) {
  const pt = el('providertransport.js');
  const provider = { transport: 'anthropic', model: 'claude-opus-5-5', apiKey: 'sk-ant-api-offline' };
  const hist = [];
  const out = [];
  let t = 0;
  for (let turn = 0; turn < 10; turn++) {
    if (turn > 0) t += (gapsMin[(turn - 1) % gapsMin.length] || 1) * 60e3;
    hist.push({ role: 'user', content: userText(turn) });
    for (let step = 0; step < 6; step++) {
      const messages = [{ role: 'system', content: systemFor(turn) }, ...hist];
      out.push({ body: pt._internal.toAnthropicBody(provider, messages, TOOLS, 4096), t, turn, step });
      t += stepSec * 1000;
      if (step < 5) {
        const id = `call_${turn}_${step}`;
        hist.push({ role: 'assistant', content: 'Working on it.', tool_calls: [{ id, type: 'function', function: { name: 'Tool1', arguments: JSON.stringify({ a: `step ${step}` }) } }] });
        hist.push({ role: 'tool', tool_call_id: id, content: `result of turn ${turn} step ${step}\n` + 'output line\n'.repeat(330) });
      } else {
        hist.push({ role: 'assistant', content: `Done with turn ${turn}. ` + 'Summary sentence. '.repeat(20) });
      }
    }
  }
  return out;
}

export const SCENARIOS = {
  'quick (1 min between turns)': [1],
  'pauses (15 min between turns)': [15],
  'mixed (1,1,15,1,30,1,90,1,10 min)': [1, 1, 15, 1, 30, 1, 90, 1, 10],
};

function measureCache() {
  const res = {};
  for (const [name, gaps] of Object.entries(SCENARIOS)) {
    const reqs = conversationBodies(gaps);
    const cache = makeCache();
    const sum = { requests: reqs.length, read: 0, write5m: 0, write1h: 0, fresh: 0, units: 0, firstOfTurnReadShare: 0 };
    let firstShares = 0; let firsts = 0;
    for (const r of reqs) {
      const c = cache(r.body, r.t);
      for (const k of ['read', 'write5m', 'write1h', 'fresh', 'units']) sum[k] += c[k];
      if (r.step === 0 && r.turn > 0) { firsts++; firstShares += c.read / Math.max(1, c.read + c.write5m + c.write1h + c.fresh); }
    }
    sum.units = Math.round(sum.units);
    sum.firstOfTurnReadShare = +(firstShares / firsts).toFixed(3);
    sum.usd = +(sum.units * PRICES['claude-opus-5-5'].in / 1e6).toFixed(4);
    res[name] = sum;
  }
  return res;
}

// ── (d) the script tool for multi-file edits ───────────────────────────────
function measureScriptTool() {
  const llm = el('llm.js');
  const tools = el('tools.js');
  const def = (tools.toolDefinitions || []).find((t) => (t.name || (t.function && t.function.name)) === 'RunToolScript');
  const codemodeSrc = fs.readFileSync(path.join(ROOT, 'electron', 'codemode.js'), 'utf8');
  const bridges = (/ALLOWED_BRIDGES = new Set\(\[([^\]]*)\]/.exec(codemodeSrc) || [, ''])[1].split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean);
  const guided = /(3|three) or more[^\n]{0,200}RunToolScript|RunToolScript[^\n]{0,200}(3|three) or more/i.test(llm.SYSTEM_PROMPT);
  // Modelled requests for "the same change in N files": one Read+Edit round per file vs one script.
  const N = 6;
  return { systemPromptChars: llm.SYSTEM_PROMPT.length, defaultGuidance: guided, bridges, toolDescription: def ? String(def.description || '').slice(0, 160) : '', requestsForNFileEdit: { N, perFile: 2 * N + 1, script: guided ? 2 : 2 * N + 1 } };
}

export function measureAll() {
  return { helpers: measureHelpers(), sideCalls: measureSideCalls(), cache: measureCache(), scriptTool: measureScriptTool() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = measureAll();
  if (process.argv.includes('--json')) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }
  console.log('(a) helper calls');
  console.log(`  diff: ${r.helpers.diff.filesWithContent}/${r.helpers.diff.files} files reach the model, ${r.helpers.diff.bytesSent} bytes, truncated=${r.helpers.diff.truncated}`);
  for (const c of r.helpers.calls) console.log(`  ${c.feature.padEnd(18)} ${c.model.padEnd(26)} in ${String(c.inputTokens).padStart(6)}  out ${String(c.outputTokens).padStart(5)}  $${c.usd}`);
  console.log(`  one round of these four: $${r.helpers.usdPerRound}`);
  console.log('(b) side calls');
  console.log(`  documented ${r.sideCalls.documented}, metered features ${r.sideCalls.meteredFeatures}, ledger ${r.sideCalls.ledger}`);
  console.log('(c)+(e) Anthropic API path, 10 turns x 6 requests, Opus 5.5 base-token units');
  for (const [k, v] of Object.entries(r.cache)) console.log(`  ${k.padEnd(36)} units ${String(v.units).padStart(8)}  $${v.usd}  read ${v.read}  write5m ${v.write5m}  write1h ${v.write1h}  fresh ${v.fresh}  first-request read share ${v.firstOfTurnReadShare}`);
  console.log('(d) script tool');
  console.log(`  default guidance ${r.scriptTool.defaultGuidance}, bridges ${r.scriptTool.bridges.join(',')}, requests for a ${r.scriptTool.requestsForNFileEdit.N}-file edit: ${r.scriptTool.requestsForNFileEdit.script} (per-file loop ${r.scriptTool.requestsForNFileEdit.perFile}), system prompt ${r.scriptTool.systemPromptChars} chars`);
}
