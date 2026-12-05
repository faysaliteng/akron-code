'use strict';
// Akron Tiny's example memory: learning without a training run.
//
// Fine-tuning a model needs a GPU and hours. This needs neither: every finished
// turn is an example of what a request turned out to need, and a new request is
// compared with the most similar past ones. It gets better with each turn, on
// this computer, the moment the turn is recorded.
//
// It runs in "shadow" first: its guess is saved next to what really happened,
// so its accuracy on this user's own work is a measured number, not a claim.
// Nothing acts on a guess until that number is good enough.

const tinyData = require('./tiny-dataset');

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'you', 'your', 'are', 'can', 'please', 'into', 'then', 'have', 'has', 'was', 'will', 'all', 'not', 'but', 'its', 'our', 'out', 'use', 'how', 'what', 'why', 'does', 'did', 'any', 'also', 'just', 'now', 'here', 'there', 'they', 'them', 'who', 'when', 'where', 'which', 'would', 'could', 'should', 'about', 'like', 'want', 'need', 'make', 'get', 'let', 'via', 'per', 'too', 'very', 'more', 'some', 'one', 'two']);

// Words and neighbouring word pairs, so "run the tests" and "write tests" differ.
function tokens(text) {
  const words = (String(text || '').toLowerCase().match(/[a-z][a-z0-9_]+|[0-9]+[a-z]+/g) || []).filter((w) => w.length > 1 && !STOP.has(w)).slice(0, 300);
  const out = words.slice();
  for (let i = 0; i + 1 < words.length; i++) out.push(words[i] + ' ' + words[i + 1]);
  return out;
}

function usable(s) {
  return Boolean(s && s.kind === 'turn' && s.prompt && s.labels && s.outcome && s.outcome.ok && !s.outcome.stopped);
}

// The plan a recorded turn turned out to need, in the dispatcher's words
// (electron/dispatch.js). A maths or research turn cannot be told apart from what
// was recorded, so "solo-strong" comes only from the hand-checked cases.
function planOf(s) {
  const l = s.labels || {};
  if (l.team) return 'team';
  const tier = tinyData.tierOf(s);
  if (tier === 'trivial') return 'chat';
  return tier === 'small' ? 'solo-small' : 'solo';
}

// 200 hand-checked requests with their right plan (electron/tiny-cases.jsonl): what
// Tiny knows before this computer has recorded a single turn (owner, 3 Dec 11:30:
// "train akron tiny with 200 cases").
let seedCache = null;
function seedCases() {
  if (seedCache) return seedCache;
  try {
    const raw = require('fs').readFileSync(require('path').join(__dirname, 'tiny-cases.jsonl'), 'utf8');
    seedCache = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c && c.text && c.plan);
  } catch (_) { seedCache = []; }
  return seedCache;
}

/** Build the memory from stored turn samples; `seed: true` adds the hand-checked cases (or pass a list). */
function buildIndex(samples, { seed = false } = {}) {
  const items = [];
  for (const s of samples || []) {
    if (!usable(s)) continue;
    items.push({ text: s.prompt, at: s.at || 0, labels: { needs_tools: Boolean(s.labels.needs_tools), team: Boolean(s.labels.team), tier: tinyData.tierOf(s), plan: planOf(s), tools: Array.isArray(s.labels.tools) ? s.labels.tools : [] } });
  }
  const seeds = seed === true ? seedCases() : (Array.isArray(seed) ? seed : []);
  for (const c of seeds) {
    items.push({ text: c.text, at: 0, seed: true, id: c.id, labels: { needs_tools: Boolean(c.needs_tools), team: Boolean(c.team), tier: c.tier, plan: c.plan, tools: [] } });
  }
  const docs = [];
  const df = new Map();
  for (const it of items) {
    const tf = new Map();
    for (const t of tokens(it.text)) tf.set(t, (tf.get(t) || 0) + 1);
    if (!tf.size) continue;
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    docs.push({ tf, labels: it.labels, at: it.at, seed: Boolean(it.seed), id: it.id || '' });
  }
  const n = docs.length;
  const idf = (t) => Math.log((n + 1) / ((df.get(t) || 0) + 1)) + 1;
  for (const d of docs) {
    let norm = 0;
    d.vec = new Map();
    for (const [t, c] of d.tf) { const w = (1 + Math.log(c)) * idf(t); d.vec.set(t, w); norm += w * w; }
    d.norm = Math.sqrt(norm) || 1;
    delete d.tf;
  }
  return { docs, idf, size: n };
}

function vectorOf(index, text) {
  const tf = new Map();
  for (const t of tokens(text)) tf.set(t, (tf.get(t) || 0) + 1);
  const vec = new Map();
  let norm = 0;
  for (const [t, c] of tf) { const w = (1 + Math.log(c)) * index.idf(t); vec.set(t, w); norm += w * w; }
  return { vec, norm: Math.sqrt(norm) || 1 };
}

function nearest(index, text, { k = 7, skip = -1, exclude = null } = {}) {
  if (!index || !index.size) return [];
  const q = vectorOf(index, text);
  if (!q.vec.size) return [];
  const hits = [];
  for (let i = 0; i < index.docs.length; i++) {
    if (i === skip) continue;
    const d = index.docs[i];
    if (exclude && exclude(d)) continue;
    let dot = 0;
    for (const [t, w] of q.vec) { const dw = d.vec.get(t); if (dw) dot += w * dw; }
    if (dot > 0) hits.push({ i, sim: dot / (q.norm * d.norm) });
  }
  hits.sort((a, b) => b.sim - a.sim);
  return hits.slice(0, k);
}

const MIN_SIM = 0.08; // below this the "similar" turns are not similar

/** What the most similar past turns needed. null = nothing similar enough yet. */
function predict(index, text, opts = {}) {
  const hits = nearest(index, text, opts).filter((h) => h.sim >= MIN_SIM);
  if (!hits.length) return null;
  let total = 0; let tools = 0; let team = 0;
  const tier = {}; const toolW = {}; const plan = {};
  for (const h of hits) {
    const l = index.docs[h.i].labels;
    total += h.sim;
    if (l.needs_tools) tools += h.sim;
    if (l.team) team += h.sim;
    tier[l.tier] = (tier[l.tier] || 0) + h.sim;
    if (l.plan) plan[l.plan] = (plan[l.plan] || 0) + h.sim;
    for (const t of l.tools) toolW[t] = (toolW[t] || 0) + h.sim;
  }
  const needsTools = tools / total > 0.5;
  const topPlan = Object.entries(plan).sort((a, b) => b[1] - a[1])[0] || ['', 0];
  return {
    needs_tools: needsTools,
    team: team / total > 0.5,
    tier: Object.entries(tier).sort((a, b) => b[1] - a[1])[0][0],
    plan: topPlan[0],
    // How sure: the share of the neighbours' weight that agrees with the plan, and how alike the nearest one is.
    planShare: Math.round((topPlan[1] / total) * 100) / 100,
    tools: needsTools ? Object.entries(toolW).filter(([, w]) => w / total >= 0.4).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t) : [],
    sim: Math.round(hits[0].sim * 100) / 100,
    from: hits.length,
  };
}

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
function jaccard(a, b) {
  const A = new Set(a); const B = new Set(b);
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}

/**
 * How good is the memory on the examples it already has? Each one is predicted
 * from all the others (never from itself). `baseline` is what always answering
 * the most common value would score: the number to beat.
 */
function evaluate(samples, opts = {}) {
  const index = buildIndex(samples);
  const n = index.size;
  const out = { examples: n, answered: 0, needsTools: 0, team: 0, tier: 0, toolsOverlap: 0, toolTurns: 0, baseline: { needsTools: 0, team: 0, tier: 0 } };
  if (n < 2) return out;
  const count = (f) => { const c = {}; for (const d of index.docs) { const v = String(f(d.labels)); c[v] = (c[v] || 0) + 1; } return Math.max(...Object.values(c)); };
  out.baseline = { needsTools: pct(count((l) => l.needs_tools), n), team: pct(count((l) => l.team), n), tier: pct(count((l) => l.tier), n) };
  let ok = { tools: 0, team: 0, tier: 0 }; let overlap = 0; let toolTurns = 0;
  for (let i = 0; i < n; i++) {
    const d = index.docs[i];
    // The text is not kept in the index; score against the stored vector instead.
    const hits = [];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const e = index.docs[j];
      let dot = 0;
      for (const [t, w] of d.vec) { const ew = e.vec.get(t); if (ew) dot += w * ew; }
      if (dot > 0) hits.push({ i: j, sim: dot / (d.norm * e.norm) });
    }
    hits.sort((a, b) => b.sim - a.sim);
    const top = hits.slice(0, opts.k || 7).filter((h) => h.sim >= MIN_SIM);
    if (!top.length) continue;
    out.answered += 1;
    let total = 0; let tw = 0; let mw = 0; const tier = {}; const toolW = {};
    for (const h of top) {
      const l = index.docs[h.i].labels;
      total += h.sim; if (l.needs_tools) tw += h.sim; if (l.team) mw += h.sim;
      tier[l.tier] = (tier[l.tier] || 0) + h.sim;
      for (const t of l.tools) toolW[t] = (toolW[t] || 0) + h.sim;
    }
    const guessTools = tw / total > 0.5;
    if (guessTools === d.labels.needs_tools) ok.tools += 1;
    if ((mw / total > 0.5) === d.labels.team) ok.team += 1;
    if (Object.entries(tier).sort((a, b) => b[1] - a[1])[0][0] === d.labels.tier) ok.tier += 1;
    if (d.labels.needs_tools) {
      toolTurns += 1;
      const guess = guessTools ? Object.entries(toolW).filter(([, w]) => w / total >= 0.4).map(([t]) => t) : [];
      overlap += jaccard(guess, d.labels.tools);
    }
  }
  out.needsTools = pct(ok.tools, out.answered);
  out.team = pct(ok.team, out.answered);
  out.tier = pct(ok.tier, out.answered);
  out.toolsOverlap = pct(overlap, toolTurns);
  out.toolTurns = toolTurns;
  return out;
}

/** Guesses made before a turn ran, scored against what the turn then needed. */
function liveScore(samples) {
  const out = { turns: 0, needsTools: 0, team: 0, tier: 0 };
  let a = 0; let b = 0; let c = 0;
  for (const s of samples || []) {
    if (!usable(s) || !s.predicted) continue;
    out.turns += 1;
    if (Boolean(s.predicted.needs_tools) === Boolean(s.labels.needs_tools)) a += 1;
    if (Boolean(s.predicted.team) === Boolean(s.labels.team)) b += 1;
    if (s.predicted.tier === tinyData.tierOf(s)) c += 1;
  }
  out.needsTools = pct(a, out.turns); out.team = pct(b, out.turns); out.tier = pct(c, out.turns);
  return out;
}

// One index per data state: rebuilt only when the stored bytes change.
let cached = { bytes: -1, index: null };
function current() {
  const bytes = tinyData.stats().bytes;
  if (cached.index && cached.bytes === bytes) return cached.index;
  cached = { bytes, index: buildIndex(tinyData.readAll()) };
  return cached.index;
}
// The shadow guess saved with each recorded turn (this computer's examples only; the
// router in tiny-router.js is what acts, from the hand-checked cases and these turns).
function predictNow(text) {
  try { return tinyData.collecting() ? predict(current(), text) : null; } catch (_) { return null; }
}
// Scoring compares every example with every other one, so it is done on the
// newest 600 and only when the data changed.
let scored = { bytes: -1, value: null };
function report() {
  const bytes = tinyData.stats().bytes;
  if (scored.value && scored.bytes === bytes) return scored.value;
  const all = tinyData.readAll();
  const turns = all.filter(usable);
  scored = { bytes, value: { memory: evaluate(turns.slice(-600)), live: liveScore(all) } };
  return scored.value;
}

module.exports = { tokens, buildIndex, nearest, predict, evaluate, liveScore, predictNow, report, planOf, seedCases, current, MIN_SIM };
