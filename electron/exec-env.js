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
const crypto = require('crypto');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');

function envs() { return require('./environments'); }

function abortError() { const e = new Error('The command was stopped.'); e.name = 'AbortError'; return e; }

function runArgv(bin, args, { timeout = 120000, signal, onAbort: onAbortHook } = {}) {
  return new Promise((resolve) => {
    // A turn already stopped never starts the command.
    if (signal && signal.aborted) { resolve({ code: null, stdout: '', stderr: '', error: abortError() }); return; }
    let child;
    try { child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: null, stdout: '', stderr: '', error: e }); return; }
    let stdout = '';
    let stderr = '';
    const cap = (s) => (s.length > 2e6 ? s.slice(-2e6) : s);
    // One decoder per stream: a multibyte character split across two chunks stays whole.
    const outDec = new StringDecoder('utf8');
    const errDec = new StringDecoder('utf8');
    child.stdout.on('data', (b) => { stdout = cap(stdout + outDec.write(b)); });
    child.stderr.on('data', (b) => { stderr = cap(stderr + errDec.write(b)); });
    const timer = timeout > 0 ? setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, timeout) : null;
    const onAbort = () => {
      try { child.kill('SIGKILL'); } catch (_) {}
      try { if (typeof onAbortHook === 'function') onAbortHook(); } catch (_) {}
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const done = (r) => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (!r.error) { stdout = cap(stdout + outDec.end()); stderr = cap(stderr + errDec.end()); r.stdout = stdout; r.stderr = stderr; }
      resolve(r);
    };
    child.on('error', (e) => done({ code: null, stdout, stderr, error: e }));
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}

/** 'text' as one single-quoted POSIX shell word. */
function shq(s) { return `'${String(s).replace(/'/g, "'\\''")}'`; }

/**
 * Killing `docker exec` or `wsl.exe` on the host leaves the command running inside the container or the
 * distro. So the command runs in the guest under its own deadline (`timeout -s KILL`, which also puts it in a
 * process group of its own), and it writes its pid to a file so a Stop can kill that group from inside the
 * guest (guestKillScript). Without `timeout` in the guest it still runs, and a Stop kills its shell.
 */
function guestScript(cmd, { timeoutMs = 120000, tag } = {}) {
  const pidFile = `/tmp/akron-run-${tag}.pid`;
  const secs = Math.max(1, Math.ceil((Number(timeoutMs) || 120000) / 1000));
  return [
    `akron_c=${shq(cmd)}`,
    // pid files of runs that have ended (exec leaves no shell to remove its own) go on the next run
    'for akron_f in /tmp/akron-run-*.pid; do [ -f "$akron_f" ] || continue; kill -0 "$(cat "$akron_f" 2>/dev/null)" 2>/dev/null || rm -f "$akron_f"; done',
    `echo $$ > ${pidFile} 2>/dev/null`,
    `if timeout -s KILL 5 true >/dev/null 2>&1; then exec timeout -s KILL ${secs} sh -c "$akron_c"; else exec sh -c "$akron_c"; fi`,
  ].join('; ');
}

/** The guest-side Stop for guestScript(…, { tag }): the whole process group, else the shell and its children. */
function guestKillScript(tag) {
  const pidFile = `/tmp/akron-run-${tag}.pid`;
  return `p=$(cat ${pidFile} 2>/dev/null); if [ -n "$p" ]; then kill -KILL -- -"$p" 2>/dev/null || { pkill -KILL -P "$p" 2>/dev/null; kill -KILL "$p" 2>/dev/null; }; fi; rm -f ${pidFile}`;
}

/** runBash for a wrapper: the command bounded in the guest, and a Stop (or the host deadline) kills it there. */
async function runInGuest(run, argvFor, cmd, opts = {}) {
  const tag = crypto.randomBytes(8).toString('hex');
  const timeoutMs = opts.timeout > 0 ? opts.timeout : 120000;
  const stopInGuest = () => { try { const a = argvFor(guestKillScript(tag)); Promise.resolve(run(a.bin, a.args, { timeout: 15000 })).catch(() => {}); } catch (_) {} };
  const a = argvFor(guestScript(cmd, { timeoutMs, tag }));
  const r = await run(a.bin, a.args, { ...opts, timeout: timeoutMs + 10000, onAbort: stopInGuest });
  if (r && r.code === null && !r.error && !(opts.signal && opts.signal.aborted)) stopInGuest(); // the host-side deadline hit first
  return r;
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
    runBash: async (cmd, hostCwd, opts = {}) => formatResult(await runInGuest(run, (c) => ({ bin: profile.cliPath, args: dc.execArgv(profile, c, { workdir: mapCwd(hostCwd) }) }), cmd, opts), where),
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
    runBash: async (cmd, hostCwd, opts = {}) => formatResult(await runInGuest(run, (c) => ({ bin: w.exePath(), args: w.commandArgv(distro, mapCwd(hostCwd), c) }), cmd, opts), `WSL (${distro})`),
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

module.exports = { active, containerWrapper, wslWrapper, formatResult, runArgv, guestScript, guestKillScript };
