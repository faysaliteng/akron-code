// A background sub-agent finished (electron/task-notify.js): its result goes to
// its own chat as the next message, through the chat's queue (sent right away
// when the chat is idle, after the current reply when it is busy). One message
// per job, even if the event arrives twice.
export function addTaskNotification(queue, evt, makeId) {
  const q = Array.isArray(queue) ? queue : [];
  if (!evt || evt.type !== 'task-notification' || !evt.convId || !String(evt.text || '').trim()) return q;
  const taskId = String(evt.taskId || '');
  if (taskId && q.some((x) => x && x.taskId === taskId)) return q;
  return [...q, { id: makeId(), text: String(evt.text), atts: [], convId: String(evt.convId), paused: false, taskId }];
}

// Item 59: a message sent to the running agent (Cmd/Ctrl+Enter, Send now) that it
// never read is never lost. Two ways it could be: the turn ended between the click
// and the hand-over (resume answered { ok: false }), or it arrived after the turn's
// last look at its notes (the main process sends them back as 'steer-unread').
// Either way it goes into the chat's queue and is sent as its own turn. After a
// Stop it waits there, paused, for the user (Stop means stop).
export function addUnreadSteerNotes(queue, evt, makeId) {
  const q = Array.isArray(queue) ? queue : [];
  if (!evt || evt.type !== 'steer-unread' || !evt.convId || !Array.isArray(evt.notes)) return q;
  const notes = evt.notes.map((n) => String(n || '').trim()).filter(Boolean);
  if (!notes.length) return q;
  const convId = String(evt.convId);
  const fresh = notes.filter((text) => !q.some((x) => x && x.convId === convId && x.text === text && x.steerUnread));
  return [...q, ...fresh.map((text) => ({ id: makeId(), text, atts: [], convId, paused: Boolean(evt.cancelled), steerUnread: true }))];
}

/** resume()'s answer: true when the running agent did not take the message. */
export function steerRefused(result) {
  return Boolean(result && typeof result === 'object' && result.ok === false);
}

// Right before a queued item is sent: a task notification whose result the
// model already read with TaskOutput is dropped (no paid turn for nothing).
export async function stillWorthSending(item, api) {
  if (!item || !item.taskId || !api || typeof api.taskNotifyDue !== 'function') return true;
  try { return (await api.taskNotifyDue(item.taskId)) !== false; } catch (_) { return true; }
}

// Owner, 7 Dec 2026: "i typed update? ... so user will not think like anything stuck". A message sent with a
// plain Enter while the agent works is queued for after the turn; Akron answers it at once (busy-reply.js):
// a status question is answered and not queued (true), any other message is queued with an instant reply.
export async function answeredWhileBusy(run, text, atts, api = typeof window !== 'undefined' ? window.autobot : null) {
  if (!run || !run.streaming || !run.runId || !api || typeof api.busyNote !== 'function') return false;
  let r = null;
  try { r = await api.busyNote(run.runId, text); } catch (_) { r = null; }
  return Boolean(r && r.status && !(atts && atts.length));
}
