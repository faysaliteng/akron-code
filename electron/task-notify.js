'use strict';
// A background sub-agent reports back as a turn (item 24; Cursor's
// BACKGROUND_TASK_COMPLETION, docs/teardown/cursor-grok-build 02 §3.3).
//
// Before: a Task / Agent started with run_in_background only showed a notice
// when it finished, and the model had to poll TaskOutput, so a chat that had
// already answered never learned the result. Now the finished job sends one
// message into its own chat (through the chat's queue: right away when the chat
// is idle, after the current reply when it is busy), unless the model already
// read the final result with TaskOutput.

const MAX_RESULT_CHARS = 6000;

/** Should this finished job still be reported? */
function due(job) {
  if (!job || job.kind !== 'agent') return false;
  if (job.status !== 'completed' && job.status !== 'failed') return false; // stopped by the user or still running
  return !job.resultDelivered && !job.notified;
}

/** The message the chat receives. Plain words: the user sees it too. */
function message(job, label) {
  const name = String(label || (job && job.meta && (job.meta.label || job.meta.description)) || 'sub-agent');
  const id = job && job.id ? job.id : '';
  if (job && job.status === 'failed') {
    return `[Background agent "${name}" (${id}) failed]\n\n${String(job.error || 'no error text').slice(0, 1000)}\n\nTell me briefly what failed and what you will do instead.`;
  }
  let result = String((job && job.result) || '').trim() || '(it finished with no text)';
  if (result.length > MAX_RESULT_CHARS) {
    result = `${result.slice(0, MAX_RESULT_CHARS)}\n…[${result.length - MAX_RESULT_CHARS} more characters; TaskOutput {"task_id":"${id}"} has all of it]`;
  }
  return `[Background agent "${name}" (${id}) finished]\n\n${result}\n\nUse this result to continue the request it was started for. Do not start this agent again.`;
}

/**
 * Wire a background agent job: when it ends, emit one `task-notification`
 * event (the run's emit adds the chat id). `delayMs` lets a TaskOutput that
 * was already waiting for the job collect the result first.
 */
function watch(job, { label, emit, delayMs = 1500, setTimeoutFn = setTimeout } = {}) {
  if (!job || !job.done || typeof emit !== 'function') return;
  Promise.resolve(job.done).then(() => new Promise((r) => setTimeoutFn(r, delayMs))).then(() => {
    if (!due(job)) return;
    job.notified = true;
    emit({ type: 'task-notification', taskId: job.id, label: label || '', status: job.status, text: message(job, label) });
  }).catch(() => {});
}

/** Called right before the queued message is sent: still worth a turn? */
function stillDue(taskId) {
  let bg = null;
  try { bg = require('./bg'); } catch (_) { return true; }
  const job = bg.getJob(String(taskId || ''));
  if (!job) return true; // the registry forgot it (old job): the message itself carries the result
  return !job.resultDelivered;
}

module.exports = { due, message, watch, stillDue, MAX_RESULT_CHARS };
