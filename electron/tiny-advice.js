'use strict';
// Akron Tiny acting on its guesses (plan items 8 and 78c). The rule dispatcher
// (dispatch.js) decides first; Tiny's router (tiny-router.js) may change that plan
// only when it is sure enough for the direction of the change. Thresholds come from
// 10-fold cross-validation on the 200 hand-checked cases (scripts/tiny/eval-router.js);
// a change Tiny makes there was right every time.
//
//   up    (a stronger plan: chat < solo-small < solo < solo-strong)   p >= UP
//   down  (a weaker, cheaper plan)                                      p >= DOWN
//   chat  (no tools at all) only for a short message without an action word
//   team  never removed when the rules chose it (the user asked, or the work splits),
//         added only with Swarm on, very sure, and none of the rules' "one job" signs
//   solo-strong chosen by the rules (maths, proofs, research) is never overridden

const RANK = { chat: 0, 'solo-small': 1, solo: 2, 'solo-strong': 3 };
const UP = 0.85;
const DOWN = 0.9;
const TEAM = 0.9;
const ACTION_RE = /\b(run|install|fix|add|make|create|build|open|show|list|delete|remove|rename|change|update|upgrade|commit|push|pull|merge|start|stop|write|read|check|test|deploy|move|copy|find|search|set|edit|refactor|debug|implement|generate|convert|explain|summari[sz]e|translate|review)\b/i;

const PLAN_FIELDS = {
  chat: { tier: 'fast', thinking: 'off', profile: 'none' },
  'solo-small': { tier: 'fast', thinking: 'low', profile: 'coder' },
  solo: { tier: 'coder', thinking: 'medium', profile: 'coder' },
  'solo-strong': { tier: 'planner', thinking: 'high', profile: 'reasoner' },
  team: { tier: 'planner', thinking: 'high', profile: 'coder' },
};
const WHAT = {
  chat: 'a quick reply', 'solo-small': 'a fast model', solo: 'a coding model', 'solo-strong': 'a strong reasoning model', team: 'a Supervisor and a team',
};

/** Whether Tiny may replace `rulePlan` with its guess. Pure. */
function mayChange(rulePlan, guess, { text = '', swarmOn = false } = {}) {
  if (!guess || !guess.plan || guess.plan === rulePlan) return false;
  // Only a plan Akron knows how to run: anything else made advise() throw on PLAN_FIELDS[plan].tier.
  if (!Object.prototype.hasOwnProperty.call(PLAN_FIELDS, guess.plan)) return false;
  const p = Number(guess.p) || 0;
  // The rules' own small-talk check (a greeting, a thank-you) is exact; a model for it changes nothing useful.
  if (rulePlan === 'solo-strong' || rulePlan === 'team' || rulePlan === 'chat') return false;
  if (guess.plan === 'team') {
    if (!swarmOn || p < TEAM) return false;
    const dsp = require('./dispatch');
    const t = String(text || '');
    return !dsp.SINGLE_RE.test(t) && !dsp.FIX_RE.test(t) && !dsp.SEQUENTIAL_RE.test(t);
  }
  if (guess.plan === 'chat') {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    return p >= DOWN && words.length <= 8 && !ACTION_RE.test(text) && !/[/\\.][\w-]+\.\w{1,5}\b/.test(text);
  }
  const up = RANK[guess.plan] > RANK[rulePlan];
  return p >= (up ? UP : DOWN);
}

/**
 * The rules' decision, possibly changed by Tiny. Always carries `tiny` (what it
 * guessed and whether it acted) so the chat and the recorded sample can show it.
 */
function advise(decision, text, { swarmOn = false, guess = undefined, env = process.env } = {}) {
  if (!decision || env.AKRON_TINY_ACT === '0') return decision;
  let g = guess;
  if (g === undefined) { try { g = require('./tiny-router').predictNow(text); } catch (_) { g = null; } }
  if (!g) return decision;
  const tiny = { plan: g.plan, p: g.p, acted: false };
  if (!mayChange(decision.plan, g, { text, swarmOn })) return { ...decision, tiny };
  // The rules' floor (dispatch.js: a build or a request in another language, which Tiny was not
  // trained on) is never lowered to a fast model.
  if (decision.floor === 'coder' && (RANK[g.plan] ?? 9) < RANK.solo) return { ...decision, tiny };
  const f = PLAN_FIELDS[g.plan];
  return {
    ...decision,
    plan: g.plan,
    tier: f.tier,
    thinking: f.thinking,
    profile: f.profile,
    team: g.plan === 'team',
    reason: `Akron Tiny: requests like this one did best with ${WHAT[g.plan]} (${Math.round(g.p * 100)}% sure; the rules said ${WHAT[decision.plan] || decision.plan})`,
    tiny: { ...tiny, acted: true, rulesPlan: decision.plan },
  };
}

module.exports = { advise, mayChange, UP, DOWN, TEAM };
