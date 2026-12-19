// Where a chat runs: the dev containers and WSL distros set up in Settings › Environments, as choices for
// the chat's environment picker and the sidebar's Run elsewhere (1.8.1), and the switch itself.
//
// A dev container's and a WSL distro's files are this computer's own (the project is mounted, or reached
// through /mnt), so the chat keeps its local folder and only the agent's shell and the terminals move
// inside (electron/exec-env.js). Picking a dev container brings it up first (it may have been stopped,
// or Docker restarted): electron/ipc/ipc-exec-env.js `devcontainerUp` reuses the container made for that
// folder, starts it, runs the start/attach commands and makes it the active environment.

const tail = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || '';

/** Dev container profiles (environments.json `containers`) as picker rows. */
export function containerChoices(st) {
  const s = st && typeof st === 'object' ? st : {};
  const act = s.active || { kind: 'local' };
  const out = [];
  const seen = new Set();
  for (const c of Array.isArray(s.containers) ? s.containers : []) {
    if (!c || !c.id || seen.has(c.id) || !c.folder) continue;
    seen.add(c.id);
    const cli = c.cli === 'podman' ? 'Podman' : 'Docker';
    out.push({
      kind: 'container',
      id: c.id,
      label: c.label || tail(c.folder) || c.id,
      sub: `${cli} · ${tail(c.folder)}${c.workspaceFolder ? ` → ${c.workspaceFolder}` : ''}`,
      cwd: c.folder,
      folder: c.folder,
      icon: 'Box',
      on: act.kind === 'container' && act.id === c.id,
    });
  }
  return out;
}

/** WSL distros (Windows only: `wsl.available` is false elsewhere) as picker rows. */
export function wslChoices(st) {
  const s = st && typeof st === 'object' ? st : {};
  const act = s.active || { kind: 'local' };
  const w = s.wsl && typeof s.wsl === 'object' ? s.wsl : null;
  if (!w || !w.available || !Array.isArray(w.distros)) return [];
  const out = [];
  const seen = new Set();
  for (const d of w.distros) {
    const name = d && typeof d.name === 'string' ? d.name : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const bits = [d.version ? `WSL ${d.version}` : 'WSL', d.state || '', d.isDefault ? 'default' : ''].filter(Boolean);
    out.push({ kind: 'wsl', id: name, label: name, sub: bits.join(' · '), cwd: '', icon: 'CommandLinePrompt', on: act.kind === 'wsl' && act.id === name });
  }
  return out;
}

/** The icon for an environment kind (the picker button and rows). */
export function envIcon(kind) {
  if (kind === 'remote') return 'Globe';
  if (kind === 'ssh') return 'CommandLine';
  if (kind === 'container') return 'Box';
  if (kind === 'wsl') return 'CommandLinePrompt';
  return 'Window';
}

/** True when the environment's files are on another computer (SSH host, remote server). */
export function filesAreRemote(active) {
  return Boolean(active && (active.kind === 'ssh' || active.kind === 'remote'));
}

/**
 * What switching to `spec` means: { action: 'up', cwd } for a dev container (bring it up for its folder),
 * { action: 'set', spec } for everything else, or { action: 'error', error } when the container is unknown.
 */
export function envSwitchPlan(spec, st) {
  const kind = spec && spec.kind ? spec.kind : 'local';
  if (kind !== 'container') return { action: 'set', spec: kind === 'local' ? { kind: 'local' } : { kind, id: spec.id, cwd: spec.cwd || '' } };
  const c = containerChoices(st).find((x) => x.id === spec.id);
  if (!c) return { action: 'error', error: 'That dev container is no longer set up. Open Settings › Environments to reopen it.' };
  return { action: 'up', cwd: c.folder };
}

/**
 * Switch the environment. → { ok, active, state, error } like `envSetActive`.
 * `api` is window.autobot (envSetActive, envGetState, devcontainerUp); `st` the current environment state
 * (asked from main when a dev container is picked and none is given); `onStarting()` is called before a
 * dev container is brought up (it can take a while).
 */
export async function switchEnvironmentTo(spec, { api, st = null, onStarting = null } = {}) {
  if (!api || typeof api.envSetActive !== 'function') return { ok: false, error: 'Environments are not available in this window.' };
  if (spec && spec.kind === 'container' && !st && typeof api.envGetState === 'function') {
    try { st = await api.envGetState(); } catch (_) { st = null; }
  }
  const plan = envSwitchPlan(spec, st);
  if (plan.action === 'error') return { ok: false, error: plan.error };
  if (plan.action === 'set') return api.envSetActive(plan.spec);
  if (typeof api.devcontainerUp !== 'function') return { ok: false, error: 'Dev containers are not available in this window.' };
  if (typeof onStarting === 'function') { try { onStarting(); } catch (_) {} }
  const r = await api.devcontainerUp({ cwd: plan.cwd });
  if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'The dev container did not start.' };
  let state = null;
  try { state = typeof api.envGetState === 'function' ? await api.envGetState() : null; } catch (_) { state = null; }
  const active = r.active || (state && state.active) || { kind: 'container', id: spec.id, label: r.label || '', cwd: plan.cwd };
  return { ok: true, active, state: state || (st ? { ...st, active } : null) };
}
