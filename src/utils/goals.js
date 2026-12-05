// Plan item 27, part 2 (study: docs/teardown/cursor-grok-build/02 §5.1): goals that keep going.
// `/goal <objective>` used to send one "[AUTONOMOUS GOAL MODE]" message and stop there. Now a chat
// keeps its goal: after every finished turn Akron sends a continuation that keeps the whole objective,
// until the model proves it is done ("GOAL COMPLETE:" with the evidence), the user pauses or stops it,
// or three continuations in a row did no work at all (no tool used): the idle brake.

export const IDLE_LIMIT = 3;
export const MAX_CONTINUATIONS = 25;

export function startGoal(objective, now = Date.now()) {
  const text = String(objective || '').trim();
  if (!text) return null;
  return { objective: text.slice(0, 4000), status: 'active', continuations: 0, idleStreak: 0, createdAt: now, updatedAt: now, reason: '' };
}

const DONE_RE = /(^|\n)\s*\**\s*GOAL COMPLETE\b/i;

/**
 * What to do after a turn of a chat with a goal.
 * turn: { status: 'done' | 'cancelled' | 'error', toolCount, text }
 * → { goal, action: 'continue' | 'complete' | 'pause' | 'none', reason }
 */
export function afterTurn(goal, turn = {}, { now = Date.now(), idleLimit = IDLE_LIMIT, maxContinuations = MAX_CONTINUATIONS } = {}) {
  if (!goal || goal.status !== 'active') return { goal, action: 'none', reason: '' };
  const g = { ...goal, updatedAt: now };
  if (turn.status === 'cancelled') return { goal: { ...g, status: 'paused', reason: 'stopped by you' }, action: 'pause', reason: 'stopped by you' };
  if (turn.status === 'error') return { goal: { ...g, status: 'paused', reason: 'the last turn failed' }, action: 'pause', reason: 'the last turn failed' };
  if (DONE_RE.test(String(turn.text || ''))) return { goal: { ...g, status: 'complete', reason: 'the model showed it is done' }, action: 'complete', reason: 'done' };
  const worked = Number(turn.toolCount) > 0;
  g.idleStreak = worked ? 0 : (Number(g.idleStreak) || 0) + 1;
  if (g.idleStreak >= idleLimit) {
    const why = `${idleLimit} continuations in a row did no work`;
    return { goal: { ...g, status: 'paused', reason: why }, action: 'pause', reason: why };
  }
  if ((Number(g.continuations) || 0) >= maxContinuations) {
    const why = `${maxContinuations} continuations reached`;
    return { goal: { ...g, status: 'paused', reason: why }, action: 'pause', reason: why };
  }
  g.continuations = (Number(g.continuations) || 0) + 1;
  return { goal: g, action: 'continue', reason: '' };
}

/** The first message of a goal and every continuation after it. */
export function goalPrompt(goal, { first = false } = {}) {
  const head = first
    ? `Goal: ${goal.objective}`
    : `↻ Goal, continuation ${goal.continuations} of ${MAX_CONTINUATIONS}: ${goal.objective}`;
  return [
    head,
    '',
    'Keep the whole goal: do not redefine success as a smaller or easier task, and do not swap in a narrower solution because it is more likely to pass the current tests.',
    'Work from evidence: the files and command output as they are now are what counts.',
    'Before you say it is done, check every explicit requirement against concrete evidence (a test run, the file, the output); uncertain or indirect evidence means not done.',
    'When every requirement is proven done, start your reply with "GOAL COMPLETE:" and list the evidence. Otherwise do the next piece of work now.',
  ].join('\n');
}

export function goalLabel(goal) {
  if (!goal) return '';
  if (goal.status === 'active') return `Goal · working · ${goal.continuations || 0} of ${MAX_CONTINUATIONS} continuations`;
  if (goal.status === 'paused') return `Goal · paused${goal.reason ? ` (${goal.reason})` : ''}`;
  if (goal.status === 'complete') return 'Goal · complete';
  return 'Goal';
}
