'use strict';
/**
 * SwoopDive speed settings: Deliberate / Balanced / Fast. One profile decides how much the loop
 * does per model call, how long it waits for the screen to settle, whether pixels are sent, and
 * which model tier plans a routine step. The user picks it in the panel (or `/swoopdive --fast`);
 * the loop reads the profile once per run.
 *
 *   deliberate   one small step at a time, a fresh view after every change, screenshots on,
 *                the main model for every step; the mode for an unfamiliar app or a careful task.
 *   balanced     (default) up to 8 commands per call, chaining allowed when the targets are already
 *                on screen, the fast tier for routine continuation steps, settle budget 900 ms.
 *   fast         up to 12 commands per call, the fast tier first for every step (the main model when
 *                it produces nothing usable), settle budget 500 ms, no pixels unless asked.
 */
const PROFILES = { __proto__: null,
  deliberate: { name: 'deliberate', maxCommands: 4, settleBudgetMs: 1500, settleMinWaitMs: 80, settleIntervalMs: 120, settleQuietMs: 300, withImage: true, chain: false, fastTier: 'never', reuseViewMs: 0, maxTokens: 400 },
  balanced: { name: 'balanced', maxCommands: 8, settleBudgetMs: 900, settleMinWaitMs: 40, settleIntervalMs: 80, settleQuietMs: 200, withImage: 'auto', chain: true, fastTier: 'routine', reuseViewMs: 1500, maxTokens: 400 },
  fast: { name: 'fast', maxCommands: 12, settleBudgetMs: 500, settleMinWaitMs: 20, settleIntervalMs: 60, settleQuietMs: 150, withImage: false, chain: true, fastTier: 'always', reuseViewMs: 2500, maxTokens: 320 },
};
const NAMES = Object.keys(PROFILES);

function normalizeSpeed(s) {
  const k = String(s || '').trim().toLowerCase();
  return PROFILES[k] ? k : 'balanced';
}
/** A copy of the profile (callers may override single knobs without touching the table). */
function profile(s, overrides = {}) {
  return { ...PROFILES[normalizeSpeed(s)], ...(overrides && typeof overrides === 'object' ? overrides : {}) };
}
/**
 * Is this turn routine enough for the fast tier? Balanced mode asks the small model only when the
 * last turn went through cleanly (no refusal, no decline, no error, no question) in the same app, and
 * the run is past its first look. Everything else goes to the main model.
 */
function isRoutineTurn({ turn = 1, feedback = [], sameApp = true, interrupted = false } = {}) {
  if (turn <= 1 || !sameApp || interrupted) return false;
  const bad = /refused|declined|failed|unknown id|not run|stopped|handed over|no grant|changed after/i;
  return !feedback.some((f) => bad.test(String(f || '')));
}

module.exports = { PROFILES, NAMES, normalizeSpeed, profile, isRoutineTurn };
