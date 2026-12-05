// Live state for the Automations page: which automations are running, for how
// long, and what they are doing right now.

// "0:07", "2:41", "1:03:20" — how long a run has been going.
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// Apply one scheduler event to the map of runs in progress (taskId -> info).
export function reduceLiveRuns(prev, evt) {
  if (!evt || evt.type !== 'scheduled-task' || !evt.taskId) return prev;
  const id = evt.taskId;
  if (evt.event === 'started') return { ...prev, [id]: { startedAt: evt.startedAt || Date.now(), trigger: evt.trigger || '', note: '' } };
  if (evt.event === 'progress') {
    const cur = prev[id] || { startedAt: evt.startedAt || Date.now(), trigger: '' };
    return { ...prev, [id]: { ...cur, note: evt.note || cur.note || '' } };
  }
  if (evt.event === 'ran' && prev[id]) { const next = { ...prev }; delete next[id]; return next; }
  return prev;
}
