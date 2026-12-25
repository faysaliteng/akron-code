'use strict';
// Token budget pool — Claude Code's `budget` workflow global.
//
// Example exposes `budget: { total, spent(), remaining() }` to workflow scripts and
// backs it with a per-turn output-token pool that is SHARED by the main agent loop
// and every workflow agent. `total` comes from a "+500k"-style directive in the
// user's message; null means "no target" and `remaining()` is Infinity. The target
// is a HARD ceiling: once spent() reaches total, further agent() calls throw.
//
// The pool lives here (not in llm.js) so workflow.js, parity.js and the agent loop
// all read the same counter without an import cycle.

const state = {
  total: null,
  spent: 0,
};

// "+500k", "+1.5m", "+1,500k" — an explicit '+' AND a k/m/b unit. A bare number is never a
// budget: "+1500 lines" or "+2000 -300" in a diff summary set a hard 1,500-token ceiling, after
// which agent() threw, and "+880…" phone numbers must not count either. In the number a comma
// before exactly three digits groups thousands (1,500k = 1.5m); otherwise it is a decimal point (1,5k).
const DIRECTIVE = /(?:^|\s)\+\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?)\s*([kmb])(?![a-z0-9])/i;

function parseDirective(text) {
  const s = String(text == null ? '' : text);
  const m = DIRECTIVE.exec(s);
  if (!m) return null;
  const num = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(m[1]) ? m[1].replace(/,/g, '') : m[1].replace(',', '.');
  const n = Number(num);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2].toLowerCase();
  const mult = unit === 'k' ? 1000 : unit === 'm' ? 1e6 : 1e9;
  return Math.round(n * mult);
}

// Set (or clear) the turn's target. Passing null/undefined/0 clears it.
function setTotal(n) {
  const v = Number(n);
  state.total = Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  return state.total;
}

// Scan a user message for a directive. Returns the parsed value (or null) and
// applies it only when one was found, so a plain message never clears the target.
function applyDirective(text) {
  const n = parseDirective(text);
  if (n != null) setTotal(n);
  return n;
}

function addOutput(n) {
  const v = Number(n);
  if (Number.isFinite(v) && v > 0) state.spent += Math.round(v);
  return state.spent;
}

function spent() { return state.spent; }

function remaining() {
  if (state.total == null) return Infinity;
  return Math.max(0, state.total - state.spent);
}

function exhausted() {
  return state.total != null && state.spent >= state.total;
}

// The object handed to workflow scripts (`budget.total` / `budget.spent()` /
// `budget.remaining()`). `spent` and `remaining` are live.
function view() {
  return {
    total: state.total,
    spent,
    remaining,
  };
}

function createPool() {
  const local = { total: null, spent: 0 };
  return {
    setTotal(n) {
      const v = Number(n);
      local.total = Number.isFinite(v) && v > 0 ? Math.round(v) : null;
      return local.total;
    },
    applyDirective(text) {
      const n = parseDirective(text);
      if (n != null) local.total = n;
      return n;
    },
    addOutput(n) {
      const v = Number(n);
      if (Number.isFinite(v) && v > 0) local.spent += Math.round(v);
      return local.spent;
    },
    spent() { return local.spent; },
    total() { return local.total; },
    remaining() { return local.total == null ? Infinity : Math.max(0, local.total - local.spent); },
    exhausted() { return local.total != null && local.spent >= local.total; },
    reset() { local.total = null; local.spent = 0; },
    snapshot() { return { total: local.total, spent: local.spent }; },
    // For workflow scripts, like the module's own view(): `total` is a figure here, not a function.
    view() { return { get total() { return local.total; }, spent: () => local.spent, remaining: () => (local.total == null ? Infinity : Math.max(0, local.total - local.spent)) }; },
  };
}

function reset() {
  state.total = null;
  state.spent = 0;
}

module.exports = { parseDirective, applyDirective, setTotal, addOutput, spent, remaining, exhausted, view, reset, createPool };
