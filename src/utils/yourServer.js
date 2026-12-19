// "Your server" (roadmap Phase 7): small pure helpers shared by the Settings section and the
// composer's Run on server button. Tested in test/your-server-ui.test.js.

export const PROFILE_OPTIONS = [
  { id: 'read', label: 'Read only' },
  { id: 'edit', label: 'Read and edit files' },
  { id: 'build', label: 'Edit files and run commands' },
  { id: 'full', label: 'Everything except screen and browser' },
];

/** "npm test, git status" → ['npm test', 'git status'] (no chaining characters). */
export function parseCommands(text) {
  return String(text || '')
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter((s) => s && s.length <= 80 && !/[;&|`$<>\\]/.test(s))
    .slice(0, 30);
}

/** The permission spec sent with a task or a pushed automation. */
export function permissionSpec(profile, commandsText = '') {
  const p = PROFILE_OPTIONS.some((o) => o.id === profile) ? profile : 'edit';
  const commands = p === 'build' || p === 'full' ? parseCommands(commandsText) : [];
  return commands.length ? { profile: p, commands } : { profile: p };
}

export function taskStatusLabel(status) {
  return ({
    queued: 'Waiting',
    running: 'Running',
    succeeded: 'Done',
    failed: 'Failed',
    cancelled: 'Cancelled',
    interrupted: 'Interrupted',
  })[status] || String(status || '');
}

export const isTaskActive = (status) => status === 'queued' || status === 'running';

/** "3m 05s" style duration for a task row. */
export function shortDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** True when the text looks like the string `akron server pair` prints. */
export const looksLikePairing = (text) => /^akron-pair:1:[A-Za-z0-9_-]{20,}$/.test(String(text || '').trim());
