'use strict';
// Akron Tiny's router: a small classifier that picks the dispatcher's plan for a
// request (chat · solo-small · solo · solo-strong · team) and says how sure it is.
//
// Owner, 3 Dec 11:30: "train akron tiny with 200 cases". It is trained on the 200
// hand-checked requests in tiny-cases.jsonl, plus the turns this computer recorded
// (when recording is on), in a few milliseconds on the computer itself: softmax
// regression over words, word pairs, letter triples and a few shape signals. No GPU,
// no network, nothing leaves the computer.
//
// It never acts alone: tiny-advice.js lets it change the rules' plan only when it is
// at least as sure as the gate measured by cross-validation (scripts/tiny/eval-cases.js).

const PLANS = ['chat', 'solo-small', 'solo', 'solo-strong', 'team'];

const QUESTION_RE = /^\s*(what|whats|what's|why|how|is|are|can|could|should|would|does|do|which|who|when|where|explain|compare|describe|summari[sz]e|tell me)\b/i;
const PATH_RE = /(?:~|\.{1,2})?\/[\w.-]+|\b[\w-]+\.(?:html?|css|scss|js|mjs|jsx|ts|tsx|py|go|rs|java|kt|swift|rb|php|json|md|sql|sh|ya?ml|log|env)\b/i;
const MATH_RE = /[=^∑∫√≤≥]|\b(prove|proof|theorem|lemma|derive|integer|prime|probability|eigen|recurrence|undecidable|irrational|colou?rable|closed form)\b/i;

function words(text) {
  return String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9']+/g) || [];
}

/** Sparse features of one request: Map name -> value. */
function featurize(text) {
  const f = new Map();
  const add = (k, v = 1) => f.set(k, (f.get(k) || 0) + v);
  const t = String(text || '');
  const w = words(t).slice(0, 200);
  for (let i = 0; i < w.length; i++) {
    add('w:' + w[i]);
    if (i + 1 < w.length) add('b:' + w[i] + '_' + w[i + 1]);
    const padded = '^' + w[i] + '$';
    for (let j = 0; j + 3 <= padded.length; j++) add('c:' + padded.slice(j, j + 3), 0.3);
  }
  if (w.length) add('first:' + w[0], 1.5);
  const n = w.length;
  add(n <= 3 ? 'len:1-3' : n <= 8 ? 'len:4-8' : n <= 20 ? 'len:9-20' : n <= 60 ? 'len:21-60' : 'len:61+', 1.5);
  if (/\?\s*$/.test(t)) add('shape:ends-question', 1.5);
  if (QUESTION_RE.test(t)) add('shape:question-word', 1.5);
  if (PATH_RE.test(t)) add('shape:path-or-file', 1.5);
  if (MATH_RE.test(t)) add('shape:math', 1.5);
  const items = (t.match(/(?:^|\n)\s*(?:[-*•]|\d+[.)])\s+\S/g) || []).length;
  if (items >= 2) add('shape:list-' + Math.min(items, 4), 2);
  if (!w.length) add('shape:no-latin-words', 2);
  add('bias', 1);
  // Scale so long requests do not outvote short ones.
  let norm = 0;
  for (const v of f.values()) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (const [k, v] of f) f.set(k, v / norm);
  return f;
}

function softmax(z) {
  const m = Math.max(...z);
  const e = z.map((x) => Math.exp(x - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / s);
}

/**
 * Train on [{ text, plan, weight? }]. Plain stochastic gradient descent with L2,
 * a fixed shuffle seed so the same data always gives the same model. Written as a
 * generator that pauses every `slice` examples, so the app can train it without
 * blocking (trainAsync); train() runs it straight through.
 */
function* trainSteps(examples, { epochs = 60, lr = 0.5, l2 = 1e-4, seed = 7, slice = 40 } = {}) {
  const data = (examples || []).filter((e) => e && e.text && PLANS.includes(e.plan)).map((e) => ({ x: featurize(e.text), y: PLANS.indexOf(e.plan), w: e.weight || 1 }));
  const W = PLANS.map(() => new Map());
  let s = seed >>> 0;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const order = data.map((_, i) => i);
  let n = 0;
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const rate = lr / (1 + ep * 0.05);
    for (const idx of order) {
      const { x, y, w } = data[idx];
      const z = W.map((wc) => { let v = 0; for (const [k, xv] of x) v += (wc.get(k) || 0) * xv; return v; });
      const p = softmax(z);
      for (let c = 0; c < PLANS.length; c++) {
        const g = (p[c] - (c === y ? 1 : 0)) * w;
        const wc = W[c];
        for (const [k, xv] of x) {
          const old = wc.get(k) || 0;
          const next = old - rate * (g * xv + l2 * old);
          if (next === 0) wc.delete(k); else wc.set(k, next);
        }
      }
      if (++n % slice === 0) yield n;
    }
  }
  return { plans: PLANS.slice(), weights: W, examples: data.length };
}

function train(examples, opts = {}) {
  const it = trainSteps(examples, opts);
  for (;;) { const r = it.next(); if (r.done) return r.value; }
}

/** The same model as train(), built in slices that let the event loop run in between. */
async function trainAsync(examples, opts = {}) {
  const it = trainSteps(examples, opts);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** { plan, p, probs } for one request. */
function predict(model, text) {
  if (!model || !model.examples) return null;
  const x = featurize(text);
  const z = model.weights.map((wc) => { let v = 0; for (const [k, xv] of x) v += (wc.get(k) || 0) * xv; return v; });
  const probs = softmax(z);
  let best = 0;
  for (let c = 1; c < probs.length; c++) if (probs[c] > probs[best]) best = c;
  return { plan: model.plans[best], p: Math.round(probs[best] * 1000) / 1000, probs: Object.fromEntries(model.plans.map((pl, i) => [pl, Math.round(probs[i] * 1000) / 1000])) };
}

/** Out-of-fold predictions: every example predicted by a model that never saw it. */
function crossValidate(examples, { folds = 10, ...opts } = {}) {
  const out = new Array(examples.length);
  for (let f = 0; f < folds; f++) {
    const trainSet = examples.filter((_, i) => i % folds !== f);
    const model = train(trainSet, opts);
    examples.forEach((e, i) => { if (i % folds === f) out[i] = predict(model, e.text); });
  }
  return out;
}

// One model per data state. It is trained in the background on first use (about a
// second of work in small slices); until it is ready Tiny gives no guess and the
// rules decide alone.
let cached = { key: '', model: null, training: null };
function examplesNow() {
  const mem = require('./tiny-memory');
  const data = require('./tiny-dataset');
  const on = data.collecting();
  const key = on ? 'rec:' + data.stats().bytes : 'seed';
  const examples = mem.seedCases().map((c) => ({ text: c.text, plan: c.plan }));
  if (on) {
    // This computer's own turns count too, newest 400, at half the weight of a
    // hand-checked case (what a turn used is a noisier label than a checked answer).
    const turns = data.readAll().filter((s) => s && s.kind === 'turn' && s.prompt && s.outcome && s.outcome.ok && !s.outcome.stopped).slice(-400);
    for (const s of turns) examples.push({ text: s.prompt, plan: mem.planOf(s), weight: 0.5 });
  }
  return { key, examples };
}
function current() {
  let want;
  try { want = examplesNow(); } catch (_) { return cached.model; }
  if (cached.model && cached.key === want.key) return cached.model;
  if (!cached.training || cached.training.key !== want.key) {
    const key = want.key;
    const job = trainAsync(want.examples).then((model) => { if (cached.training && cached.training.key === key) cached = { key, model, training: null }; return model; }).catch(() => { cached.training = null; return null; });
    cached.training = { key, job };
  }
  // The previous model (if any) answers while the new one trains.
  return cached.model;
}
/** Train now and wait (start-up warm-up and tests). */
async function ready() {
  current();
  if (cached.training) await cached.training.job;
  return cached.model;
}
function predictNow(text) {
  try { const m = current(); return m ? predict(m, text) : null; } catch (_) { return null; }
}

module.exports = { PLANS, featurize, train, trainAsync, predict, crossValidate, predictNow, current, ready };
