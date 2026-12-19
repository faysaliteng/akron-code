// A Swarm turn's work lives in its workers, not in the reply text. Without this a
// follow-up ("continue") after a stopped Swarm run reached the model with no
// record of which tasks were finished and which never started.
export function summarizeTeam(subAgents) {
  const team = (Array.isArray(subAgents) ? subAgents : []).filter((a) => a && a.role !== 'supervisor' && (a.title || a.name));
  if (!team.length) return '';
  const word = (st) => (st === 'done' ? 'DONE' : st === 'error' ? 'FAILED' : (st === 'stopped' || st === 'killed') ? 'STOPPED before finishing' : (st === 'queued' || st === 'pending') ? 'NOT STARTED' : 'INTERRUPTED while running');
  const clip = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const lines = team.slice(0, 24).map((a) => {
    const res = clip(a.result || a.summary || a.error || '', 300);
    return `- ${clip(a.title || a.name, 140)} — ${word(String(a.status || ''))}${a.model ? ` (${a.model})` : ''}${res ? `: ${res}` : ''}`;
  });
  const open = team.filter((a) => a.status !== 'done').length;
  return '\n\n[Swarm tasks from your previous turn — finished ones are already on disk, do not redo them]\n' + lines.join('\n')
    + (open ? `\n${open} task${open === 1 ? ' is' : 's are'} not finished. Check the files first, then complete what is left.` : '');
}
