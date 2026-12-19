// Item 66: a teammate's workers (electron/teammate-tools.js `worker`). Each worker is a chat of its
// own, shown under the teammate in the sidebar, working in a new worktree. When its turn ends the
// app records it on the item and sends a short report to the teammate's home chat. Pure helpers.

export const REPORT_CHARS = 1500;

/** The chat a worker runs in. `workerOf` (not `teammateId`) so it does not take the teammate's instructions. */
export function workerConv(evt, id, now = Date.now()) {
  return {
    id,
    title: `#${evt.n} ${String(evt.title || 'Worker').slice(0, 60)}`,
    ts: now,
    messages: [],
    workerOf: { teammateId: String(evt.teammateId || ''), n: Number(evt.n), workerId: String(evt.workerId || ''), name: String(evt.name || ''), startedAt: now, branch: String(evt.branch || '') },
    ...(evt.cwd ? { cwd: String(evt.cwd) } : {}),
  };
}

/** The first message of a worker chat. */
export function workerPrompt(evt) {
  const where = evt.branch ? `You work in a new Git worktree on branch ${evt.branch}; commit your work there (never push).` : 'You work in this folder.';
  return [
    `${evt.name || 'A teammate'} handed you item #${evt.n}: ${evt.title || ''}`.trim(),
    '',
    String(evt.task || '').trim(),
    '',
    `${where} When you are done, end with a short report: what you changed (files), the checks you ran and their result, and anything left or risky.`,
  ].join('\n');
}

const lastAssistant = (c) => {
  const ms = (c && Array.isArray(c.messages)) ? c.messages : [];
  for (let i = ms.length - 1; i >= 0; i -= 1) if (ms[i] && ms[i].role === 'assistant') return ms[i];
  return null;
};

const textOf = (m) => {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('\n');
  return '';
};

/**
 * Worker chats that just stopped running. `prevRunning` / `nextRunning` are Sets of chat ids.
 * Returns [{ conv, state: done|failed|stopped, text, ms }].
 */
export function finishedWorkers(prevRunning, nextRunning, convs, now = Date.now()) {
  const byId = new Map((Array.isArray(convs) ? convs : []).filter(Boolean).map((c) => [c.id, c]));
  const out = [];
  for (const id of prevRunning || []) {
    if (nextRunning && nextRunning.has(id)) continue;
    const c = byId.get(id);
    if (!c || !c.workerOf || !c.workerOf.teammateId) continue;
    const ms = Array.isArray(c.messages) ? c.messages : []; // an old or damaged record has none (hunt 59 r4, item 19)
    const last = ms[ms.length - 1] || null;
    const a = lastAssistant(c);
    const state = last && last.interrupted ? 'stopped' : (last && last.error ? 'failed' : 'done');
    const text = (state === 'failed' ? String((last && last.error) || '') + '\n' : '') + textOf(a);
    out.push({ conv: c, state, text: text.trim(), ms: Math.max(0, now - (Number(c.workerOf.startedAt) || now)) });
  }
  return out;
}

export function fmtMs(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** What the teammate's home chat receives. */
export function workerReport(f) {
  const w = f.conv.workerOf;
  const said = f.text.length > REPORT_CHARS ? `${f.text.slice(0, REPORT_CHARS)}\n…(the rest is in the worker chat)` : f.text;
  const verb = f.state === 'done' ? 'finished' : f.state === 'failed' ? 'failed' : 'was stopped by the user';
  return [
    `[Worker report] The worker on #${w.n} ${verb} after ${fmtMs(f.ms)}${w.branch ? ` (branch ${w.branch})` : ''}. Its last words:`,
    '',
    said || '(no text)',
    '',
    `Check what it says against "done means" for #${w.n}, then link what it made, move the item (or start another worker, or ask the user) and tell the user in one or two lines.`,
  ].join('\n');
}

/** One-line summary kept on the item. */
export function workerSummary(f) {
  const line = f.text.split('\n').map((x) => x.trim()).filter(Boolean).slice(-1)[0] || '';
  return line.slice(0, 200);
}
