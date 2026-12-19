'use strict';
// ---- Cost guard: no run may burn tokens without limit --------------------------
//
// In a real Swarm run one worker on an API key made 540 tool calls and used 34
// million tokens while the other four workers together used half a million.
// Nothing stopped it. The guard puts a ceiling on one worker and on one team
// run; when a ceiling is reached the work stops with a plain reason and the
// Supervisor carries on with what is on disk.
//
//   AKRON_WORKER_TOKEN_CAP   tokens one Swarm worker may use   (default 3,000,000; 0 = no limit)
//   AKRON_RUN_TOKEN_CAP      tokens one team run may use       (default 12,000,000; 0 = no limit)
//
// A budget the user set for the run (Project & Budget) always wins over the default.

const DEFAULTS = Object.freeze({ workerTokens: 3000000, runTokens: 12000000 });

function fromEnv(name, fallback, env) {
  const raw = (env || process.env || {})[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function limits(env) {
  return {
    workerTokens: fromEnv('AKRON_WORKER_TOKEN_CAP', DEFAULTS.workerTokens, env),
    runTokens: fromEnv('AKRON_RUN_TOKEN_CAP', DEFAULTS.runTokens, env),
  };
}

const fmt = (n) => Number(n || 0).toLocaleString('en-US');

// null while under the ceiling (or when there is none), else the reason to show.
function overWorker(usedTokens, env) {
  const cap = limits(env).workerTokens;
  if (!cap || Number(usedTokens) < cap) return null;
  return `cost guard: this agent used ${fmt(usedTokens)} tokens (limit ${fmt(cap)}) and was stopped`;
}

// The run budget to apply: the user's own, else the default ceiling.
function runBudgetTokens(userTokens, env) {
  const own = Number(userTokens);
  if (Number.isFinite(own) && own > 0) return Math.round(own);
  return limits(env).runTokens;
}

module.exports = { DEFAULTS, limits, overWorker, runBudgetTokens };
