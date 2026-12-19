// Item 58: pure helpers for the project system in the renderer (no React, no window):
// which project a folder belongs to, what a new chat in it starts with, the saved
// drag order, and the machine groups in the sidebar. Tested in test/projects-58-*.test.js.

const trimSlash = (p) => String(p || '').replace(/[\\/]+$/, '');
// One spelling per folder (hunt 59 r4, item 10): Windows folders come with either slash (git gives
// "C:/a/b", the folder picker "C:\a\b") and either drive-letter case, and a project at the
// root "/" trimmed to "" and matched nothing.
const normDir = (p) => {
  let s = String(p || '').trim().replace(/\\/g, '/');
  const unc = s.startsWith('//');
  s = s.replace(/\/{2,}/g, '/');
  if (unc) s = '/' + s;
  if (/^[A-Za-z]:(\/|$)/.test(s) || unc) s = s.toLowerCase(); // Windows paths ignore case
  return s === '/' ? s : s.replace(/\/+$/, '');
};
const inside = (dir, root) => {
  const d = normDir(dir);
  const r = normDir(root);
  if (!d || !r) return false;
  if (r === '/') return d.startsWith('/');
  return d === r || d.startsWith(r + '/');
};

/** The project (from projects.json) that `dir` is in: its folder, a folder inside it, or one of its workspaces. */
export function projectForDir(dir, projects) {
  if (!dir) return null;
  let best = null;
  let bestLen = -1;
  for (const p of Array.isArray(projects) ? projects : []) {
    if (!p || !p.path || p.missing) continue;
    const roots = [p.path, ...((Array.isArray(p.workspaces) ? p.workspaces : []).map((w) => w && w.path).filter(Boolean))];
    for (const r of roots) if (inside(dir, r) && trimSlash(r).length > bestLen) { best = p; bestLen = trimSlash(r).length; }
  }
  return best;
}

const PERMISSION_MODES = ['ask', 'auto', 'acceptEdits', 'plan'];

/**
 * What a new chat in this project starts with (item 58 b). Empty fields mean "keep what
 * the app has". model 'auto' picks Auto routing; any other name is matched against the
 * signed-in models the way `/model <name>` does. Environment variables and the branch
 * prefix are applied in the main process for every command in the project's folders.
 */
export function newChatPlan(project) {
  const s = (project && project.settings) || {};
  const model = String(s.model || '').trim();
  return {
    project: project ? { id: project.id, name: project.name } : null,
    mode: model.toLowerCase() === 'auto' ? 'auto' : '',
    modelQuery: model && model.toLowerCase() !== 'auto' ? model : '',
    swarm: typeof s.swarm === 'boolean' ? s.swarm : null,
    permissions: PERMISSION_MODES.includes(s.permissions) ? s.permissions : '',
    envCount: Object.keys(s.env || {}).length,
    branchPrefix: String(s.branchPrefix || '').trim(),
  };
}

/** Move `fromId` to where `toId` is (before it when moving up, after it when moving down). */
export function moveId(ids, fromId, toId) {
  const list = (Array.isArray(ids) ? ids : []).filter((x, i, a) => a.indexOf(x) === i);
  const from = list.indexOf(fromId);
  const to = list.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return list;
  const out = list.slice();
  out.splice(from, 1);
  out.splice(to, 0, fromId);
  return out;
}

/** "This Mac" for the computer Akron runs on; an SSH host's name for a remote machine. */
export function machineLabel(machine, platform = (typeof navigator !== 'undefined' && navigator.platform) || '') {
  const m = String(machine || 'local');
  if (m === 'local') return /mac/i.test(platform) ? 'This Mac' : /win/i.test(platform) ? 'This PC' : 'This computer';
  return m.replace(/^(ssh|remote|vm):/, '') || m;
}

/** Machine key of a sidebar group: its project's machine, else this computer. */
export const machineOf = (grp) => String((grp && grp.project && grp.project.machine) || 'local');

/** Machines in display order (this computer first), each with how many projects it has. */
export function machineGroups(groups) {
  const counts = new Map();
  for (const g of groups || []) {
    if (!g || g.userFolder || g.flat) continue;
    const m = machineOf(g);
    counts.set(m, (counts.get(m) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => (a[0] === 'local' ? -1 : b[0] === 'local' ? 1 : a[0].localeCompare(b[0]))).map(([machine, count]) => ({ machine, count }));
}
