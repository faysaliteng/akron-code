'use strict';
/**
 * Shell-wrapping environments: a dev container (devcontainer.js) or a WSL distro (wsl-env.js).
 * Unlike SSH and Remote Server, their files are this computer's own (bind-mounted, or reached
 * through /mnt/<drive>), so only commands and terminals move: tools.js sends the agent's `bash`
 * tool here and ide/pty.js asks for a terminal command line.
 *
 * active() → null when This Computer, SSH or Remote is active; else a wrapper:
 *   { kind, label, mapCwd(hostCwd), commandArgv(cmd, hostCwd) → { bin, args },
 *     terminalArgv(hostCwd) → { bin, args }, runBash(cmd, hostCwd, { timeout, signal }) → text }
 */
const { spawn } = require('child_process');

function envs() { return require('./environments'); }

function runArgv(bin, args, { timeout = 120000, signal } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: null, stdout: '', stderr: '', error: e }); return; }
    let stdout = '';
    let stderr = '';
    const cap = (s) => (s.length > 2e6 ? s.slice(-2e6) : s);
    child.stdout.on('data', (b) => { stdout = cap(stdout + b.toString('utf8')); });
    child.stderr.on('data', (b) => { stderr = cap(stderr + b.toString('utf8')); });
    const timer = timeout > 0 ? setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, timeout) : null;
    const onAbort = () => { try { child.kill('SIGKILL'); } catch (_) {} };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const done = (r) => { if (timer) clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); resolve(r); };
    child.on('error', (e) => done({ code: null, stdout, stderr, error: e }));
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}

/** Output in the SSH tool's shape: text, "(no output)", and "[exit code N]" on failure. */
function formatResult(r, where) {
  if (r.error) return `Error: could not run the command in ${where}: ${r.error.message || r.error}`;
  const out = (String(r.stdout || '') + (r.stderr ? '\n' + r.stderr : '')).trim();
  const ok = r.code === 0;
  return (out || (ok ? '(no output)' : '')) + (ok ? '' : `${out ? '\n' : ''}[exit code ${r.code == null ? 'killed' : r.code}]`);
}

function containerWrapper(profile, deps = {}) {
  const dc = require('./devcontainer');
  const run = deps.run || runArgv;
  const mapCwd = (hostCwd) => dc.toContainerPath(hostCwd, profile.folder, profile.workspaceFolder) || profile.workspaceFolder;
  const where = `the dev container "${profile.label || profile.containerId}"`;
  return {
    kind: 'container',
    label: `Dev container: ${profile.label || profile.containerId}`,
    profile,
    mapCwd,
    commandArgv: (cmd, hostCwd) => ({ bin: profile.cliPath, args: dc.execArgv(profile, cmd, { workdir: mapCwd(hostCwd) }) }),
    terminalArgv: (hostCwd) => ({ bin: profile.cliPath, args: dc.terminalArgv(profile, { workdir: mapCwd(hostCwd) }) }),
    runBash: async (cmd, hostCwd, opts = {}) => formatResult(await run(profile.cliPath, dc.execArgv(profile, cmd, { workdir: mapCwd(hostCwd) }), opts), where),
  };
}

function wslWrapper(distro, deps = {}) {
  const w = require('./wsl-env');
  const run = deps.run || runArgv;
  const mapCwd = (hostCwd) => w.toLinuxPath(hostCwd, distro) || '~';
  return {
    kind: 'wsl',
    label: `WSL: ${distro}`,
    distro,
    mapCwd,
    commandArgv: (cmd, hostCwd) => ({ bin: w.exePath(), args: w.commandArgv(distro, mapCwd(hostCwd), cmd) }),
    terminalArgv: (hostCwd) => ({ bin: w.exePath(), args: w.shellArgv(distro, mapCwd(hostCwd)) }),
    runBash: async (cmd, hostCwd, opts = {}) => formatResult(await run(w.exePath(), w.commandArgv(distro, mapCwd(hostCwd), cmd), opts), `WSL (${distro})`),
  };
}

/** The wrapper for the active environment, or null. */
function active(deps = {}) {
  const e = deps.environments || envs();
  const a = e.getActive() || {};
  if (a.kind === 'container') {
    const p = e.resolveProfile('container', a.id);
    return p && p.containerId && p.cliPath ? containerWrapper(p, deps) : null;
  }
  if (a.kind === 'wsl' && a.id) return wslWrapper(a.id, deps);
  return null;
}

module.exports = { active, containerWrapper, wslWrapper, formatResult, runArgv };
