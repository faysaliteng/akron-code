'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const schedulerMod = require('./scheduler');
const schedulerLock = require('./scheduler-lock');
const remoteServer = require('./remote-server');
const providerHydrate = require('./provider-hydrate');
const llm = require('./llm');
const duetReview = require('./duet-review');
const serverVault = require('./server-vault');
const serverTasks = require('./server-tasks');
const serverPermissions = require('./server-permissions');

function defaultDataDir() {
  return process.env.AKRON_DAEMON_DATA_DIR
    ? path.resolve(process.env.AKRON_DAEMON_DATA_DIR)
    : path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
}

function pidFilePath(dataDir = defaultDataDir()) {
  return path.join(String(dataDir || defaultDataDir()), 'daemon.pid.json');
}

function logFilePath(dataDir = defaultDataDir()) {
  return path.join(String(dataDir || defaultDataDir()), 'daemon.log');
}

function readDaemonState(dataDir = defaultDataDir()) {
  const fp = pidFilePath(dataDir);
  try {
    if (!fs.existsSync(fp)) return null;
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function writeDaemonState(dataDir, info) {
  const fp = pidFilePath(dataDir);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(info, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
}

function removeDaemonState(dataDir) {
  const fp = pidFilePath(dataDir);
  try {
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch (_) {}
}

/**
 * When a process started, as an opaque string, or null when it cannot be read here. A pid file outlives a crash
 * or a reboot and the OS reuses pids, so a pid that answers kill(pid, 0) is the daemon only when its start time
 * is the one the daemon recorded (hunt 58). Linux: /proc/<pid>/stat field 22; macOS/BSD: `ps -o lstart=`;
 * Windows: Get-Process StartTime.
 */
function pidStartId(pid, { platform = process.platform } = {}) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return null;
  try {
    if (platform === 'linux') {
      const stat = fs.readFileSync(`/proc/${n}/stat`, 'utf8');
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return rest[19] ? `linux:${rest[19]}` : null; // field 22 overall; fields after ")" start at 3
    }
    const { execFileSync } = require('child_process');
    if (platform === 'win32') {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${n} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`], { encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return /^\d+$/.test(out) ? `win:${out}` : null;
    }
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(n)], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }).replace(/\s+/g, ' ').trim();
    return out ? `ps:${out}` : null;
  } catch (_) { return null; }
}

/**
 * True when the pid file's process is alive AND is still the daemon that wrote it. A file without a recorded start
 * time (written by an older version) falls back to the liveness check; a start time that cannot be read now does too.
 */
function isDaemonProcess(state) {
  if (!state || !schedulerLock.isPidAlive(state.pid)) return false;
  if (!state.procStart) return true;
  const now = pidStartId(state.pid);
  return now == null ? true : now === state.procStart;
}

function daemonStatus({ dataDir = defaultDataDir() } = {}) {
  const state = readDaemonState(dataDir);
  const alive = isDaemonProcess(state);
  const lease = schedulerLock.readSchedulerLease(dataDir);
  const leaseAlive = Boolean(lease && schedulerLock.isPidAlive(lease.pid));
  return {
    ok: true,
    running: alive,
    pid: alive ? state.pid : null,
    port: alive ? state.port : null,
    host: alive ? state.host : null,
    cwd: state?.cwd || null,
    startedAt: state?.startedAt || null,
    dataDir,
    pidFile: pidFilePath(dataDir),
    logFile: logFilePath(dataDir),
    schedulerLease: lease ? { ...lease, alive: leaseAlive } : null,
  };
}

// The scheduler calls its runner with { task, trigger, onProgress }. (It used to be read as the
// task itself, so a daemon run had no prompt and no folder.) A daemon run uses the task's own step
// limit, capped by AKRON_SERVER_MAX_STEPS, and a permission profile instead of approving every tool:
// the task's serverPermissions when the app set one, else "build" (files and commands, no screen,
// browser or secret stores).
async function runScheduledTaskInDaemon(arg) {
  const task = (arg && arg.task) || arg || {};
  let workDir = task.cwd || process.cwd();
  // Same as the desktop run: a task that asks for its own worktree works in one, and a worktree that cannot be
  // made fails the run (never the real checkout).
  if (task.useWorktree) {
    if (!task.cwd || !fs.existsSync(task.cwd)) throw new Error('This task needs its own worktree but its folder does not exist on this machine. It was not run.');
    workDir = await schedulerMod.prepareTaskWorktree(task);
  }
  const limit = serverTasks.stepLimitFromEnv();
  // One permission mapping everywhere (scheduler.profileFor): auto -> build, plan/default/ask/unknown -> read.
  const run = serverPermissions.forRun(schedulerMod.profileFor(task));
  const mode = schedulerMod.effectivePermissionMode(task.permissionMode) === 'plan' ? 'plan' : 'auto'; // the tool gate decides the rest
  const runtime = await providerHydrate.resolveRuntimeForTurn({
    modelOverride: task.model || '',
  });
  const history = await llm.runAgent({
    provider: runtime.provider,
    orchestrator: runtime.orchestrator,
    messages: [{ role: 'user', content: String(task.prompt || '') }],
    cwd: workDir,
    maxSteps: Math.max(1, Math.min(limit, Number(task.maxSteps) || limit)),
    permissionMode: mode,
    toolAllow: run.toolAllow,
    approveTool: run.approveTool,
    hydrateProvider: runtime.hydrateProvider,
    oauthAccounts: runtime.oauthAccounts,
    ollamaModels: runtime.ollamaModels,
    autoRouterConfig: runtime.autoRouterConfig,
  });
  const lastAssistant = Array.isArray(history)
    ? [...history].reverse().find((m) => m && m.role === 'assistant' && m.content)
    : null;
  const text = lastAssistant ? String(lastAssistant.content) : '';
  return {
    output: text.slice(0, 4000) || '(task finished with no output)',
    model: (runtime.provider && runtime.provider.model) || 'auto',
  };
}

async function runWebhookReviewInDaemon({ cwd, diffSummary, pr, prompt }) {
  const runtime = await providerHydrate.resolveRuntimeForTurn({});
  const provider = runtime && runtime.provider;
  const isOllama = provider && /11434/.test(String(provider.baseURL || '')) && provider.model;
  const hasCreds = Boolean(provider && (provider.apiKey || provider.oauthProvider || provider.accessToken || isOllama));
  if (typeof duetReview.runDuetReview === 'function' && hasCreds) {
    const rev = await duetReview.runDuetReview({
      cwd,
      diffText: diffSummary,
      primaryProvider: provider,
      orchestrator: runtime.orchestrator,
      hydrateProvider: runtime.hydrateProvider,
      adversarial: true,
    });
    if (rev && rev.ok) return rev;
  }
  const summary = pr
    ? `Akron Code automated review for PR #${pr.number || '?'} (${pr.title || 'update'})`
    : 'Akron Code automated webhook review completed';
  return {
    ok: true,
    summary: prompt ? `${summary}\n${String(prompt).slice(0, 300)}` : summary,
  };
}

const DEFAULT_SERVER_PORT = 9478;

/**
 * The port `akron daemon start` listens on: --port when given (0 = any free port), else
 * AKRON_SERVER_PORT, else 9478 (the documented default). Without --port it used to pass 0, so a
 * plain `akron daemon start` picked a random port and the pairing string pointed somewhere new
 * after every restart.
 */
function resolveServerPort(given, env = process.env) {
  if (given !== null && given !== undefined && given !== '') {
    const n = Number(given);
    if (Number.isInteger(n) && n >= 0 && n <= 65535) return n;
  }
  const fromEnv = Number(env.AKRON_SERVER_PORT);
  return Number.isInteger(fromEnv) && fromEnv > 0 && fromEnv <= 65535 ? fromEnv : DEFAULT_SERVER_PORT;
}

function packageVersion() {
  try { return require('../package.json').version || ''; } catch (_) { return ''; }
}

/**
 * The Akron Server pieces on top of the remote server: key vault, task runner, pushed schedules and
 * the session-sync mailbox. Kept apart so a test can build them without a daemon process.
 */
function createServerParts({ dataDir, cwd, token, runAgentImpl = null, resolveRuntime = null, push = null } = {}) {
  const vault = serverVault.createVault({ dataDir });
  const tasks = serverTasks.createTaskRunner({ dataDir, workspaceRoot: cwd, vault, token, runAgentImpl, resolveRuntime, push });
  const schedules = require('./server-schedules').createServerSchedules({
    dataDir,
    runner: tasks,
    canRun: () => schedulerLock.canOwnerRunScheduler({ dataDir, owner: 'daemon', pid: process.pid }),
  });
  const sync = require('./sync-store').createSyncStore({ dataDir });
  const api = require('./server-api').createServerApi({ vault, tasks, schedules, sync, version: packageVersion() });
  return { vault, tasks, schedules, sync, api };
}

async function startDaemonForeground({
  dataDir = defaultDataDir(),
  cwd = process.cwd(),
  port = Number(process.env.AKRON_SERVER_PORT) || 9478,
  host = process.env.AKRON_SERVER_HOST || '127.0.0.1',
  token = process.env.AKRON_REMOTE_TOKEN || '',
  webhookSecret = process.env.AKRON_GITHUB_WEBHOOK_SECRET || '',
  githubToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
} = {}) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The token survives restarts (server/token, 0600) so a paired app keeps working.
  const activeToken = serverVault.loadOrCreateToken(dataDir, token);
  const activeSecret = String(webhookSecret || '').trim();
  const sched = schedulerMod.createScheduler({ dataDir });

  const leaseCheck = schedulerLock.acquireSchedulerLease({
    dataDir,
    owner: 'daemon',
    pid: process.pid,
  });

  const parts = createServerParts({ dataDir, cwd, token: activeToken });

  const rs = remoteServer.createRemoteServer({
    port: Number(port) || 0,
    host,
    token: activeToken,
    workspaceRoot: cwd,
    dataDir,
    webhookSecret: activeSecret,
    githubToken,
    onWebhookReview: runWebhookReviewInDaemon,
    api: parts.api,
  });
  const started = await rs.start();

  sched.start(runScheduledTaskInDaemon, () => {}, {
    shouldSkipTick: () => !schedulerLock.canOwnerRunScheduler({ dataDir, owner: 'daemon', pid: process.pid }),
  });
  parts.tasks.recover();
  parts.schedules.start();
  // The fingerprint is public (the app shows it before sending keys); the token is never logged.
  try {
    const id = parts.vault.publicInfo();
    console.log(`[akron-server] listening on ${started.host}:${started.port} · key fingerprint ${id.fingerprint} · pairing string: akron server pair`);
  } catch (_) {}

  const hbTimer = setInterval(() => {
    try {
      schedulerLock.refreshSchedulerLease({ dataDir, owner: 'daemon', pid: process.pid });
    } catch (_) {}
  }, 10_000);
  if (typeof hbTimer.unref === 'function') hbTimer.unref();

  writeDaemonState(dataDir, {
    pid: process.pid,
    port: started.port,
    host: started.host,
    cwd,
    token: activeToken,
    startedAt: Date.now(),
    procStart: pidStartId(process.pid),
    schedulerAcquired: leaseCheck.acquired,
  });

  let stopped = false;
  const shutdown = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(hbTimer);
    try { sched.stop(); } catch (_) {}
    try { parts.schedules.stop(); } catch (_) {}
    try { await parts.tasks.stop(); } catch (_) {}
    try { schedulerLock.releaseSchedulerLease({ dataDir, owner: 'daemon', pid: process.pid }); } catch (_) {}
    try { await rs.stop(); } catch (_) {}
    removeDaemonState(dataDir);
  };

  process.once('SIGTERM', () => { shutdown().finally(() => process.exit(0)); });
  process.once('SIGINT', () => { shutdown().finally(() => process.exit(0)); });

  return {
    ok: true,
    foreground: true,
    pid: process.pid,
    port: started.port,
    host: started.host,
    dataDir,
    schedulerAcquired: leaseCheck.acquired,
    stop: shutdown,
  };
}

const b64url = (s) => Buffer.from(String(s), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * The one string the app needs to pair: address, token and the server key's fingerprint, so the app
 * can check the key it is shown over the network is really this server's. Printed on demand
 * (`akron server pair`), never written to the log.
 */
function pairingInfo({ dataDir = defaultDataDir(), url = process.env.AKRON_SERVER_PUBLIC_URL || '' } = {}) {
  const st = readDaemonState(dataDir);
  const token = (st && st.token) || serverVault.loadOrCreateToken(dataDir, process.env.AKRON_REMOTE_TOKEN || '');
  const vault = serverVault.createVault({ dataDir });
  const id = vault.publicInfo();
  let address = String(url || '').trim().replace(/\/+$/, '');
  if (!address) {
    const host = !st || !st.host || st.host === '0.0.0.0' || st.host === '::' ? '127.0.0.1' : st.host;
    address = `http://${host}:${(st && st.port) || Number(process.env.AKRON_SERVER_PORT) || 9478}`;
  }
  const pairing = 'akron-pair:1:' + b64url(JSON.stringify({ u: address, t: token, f: id.fingerprint.replace(/\s+/g, '') }));
  return { ok: true, url: address, fingerprint: id.fingerprint, pairing, running: isDaemonProcess(st) };
}

/** Healthcheck: GET /v1/server/info on this machine with this server's own token. */
async function serverHealth({ dataDir = defaultDataDir(), port, timeoutMs = 4000 } = {}) {
  try {
    const st = readDaemonState(dataDir);
    const token = (st && st.token) || serverVault.loadOrCreateToken(dataDir, process.env.AKRON_REMOTE_TOKEN || '');
    const p = Number(port) || (st && st.port) || Number(process.env.AKRON_SERVER_PORT) || 9478;
    const r = await fetch(`http://127.0.0.1:${p}/v1/server/info`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    const j = await r.json();
    return j && j.kind === 'akron-server' ? { ok: true, fingerprint: j.fingerprint } : { ok: false, error: 'not an Akron Server' };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

async function startDaemon({
  dataDir = defaultDataDir(),
  cwd = process.cwd(),
  port = 9478,
  host = process.env.AKRON_SERVER_HOST || '127.0.0.1',
  foreground = false,
  webhookSecret = process.env.AKRON_GITHUB_WEBHOOK_SECRET || '',
  githubToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
} = {}) {
  const existing = daemonStatus({ dataDir });
  if (existing.running) {
    return {
      ok: true,
      alreadyRunning: true,
      pid: existing.pid,
      port: existing.port,
      host: existing.host,
      dataDir,
    };
  }
  if (foreground) {
    return await startDaemonForeground({ dataDir, cwd, port, host, webhookSecret, githubToken });
  }

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const binScript = path.join(__dirname, '..', 'bin', 'akron.js');
  const logFp = logFilePath(dataDir);
  const outFd = fs.openSync(logFp, 'a');
  const childArgs = [binScript, 'daemon', 'start', '--foreground', '--cwd', cwd, '--port', String(port || 0), '--host', String(host || '127.0.0.1')];
  const child = spawn(process.execPath, childArgs, {
    cwd,
    detached: true,
    stdio: ['ignore', outFd, outFd],
    env: {
      ...process.env,
      AKRON_DAEMON_DATA_DIR: dataDir,
      ...(webhookSecret ? { AKRON_GITHUB_WEBHOOK_SECRET: webhookSecret } : {}),
      ...(githubToken ? { GITHUB_TOKEN: githubToken } : {}),
    },
  });
  try { fs.closeSync(outFd); } catch (_) {}
  child.unref();

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const st = readDaemonState(dataDir);
    if (st && st.pid === child.pid && schedulerLock.isPidAlive(st.pid)) {
      return {
        ok: true,
        pid: st.pid,
        port: st.port,
        host: st.host,
        dataDir,
        logFile: logFp,
      };
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  const alive = schedulerLock.isPidAlive(child.pid);
  return {
    ok: alive,
    pid: alive ? child.pid : null,
    dataDir,
    logFile: logFp,
    error: alive ? undefined : 'Daemon failed to become ready in 5s',
  };
}

function stopDaemon({ dataDir = defaultDataDir(), timeoutMs = 4000 } = {}) {
  const state = readDaemonState(dataDir);
  if (!state || !state.pid) {
    return { ok: true, stopped: false, reason: 'Daemon not running' };
  }
  // A pid the OS gave to another process since (the daemon crashed, the computer restarted) is never signalled.
  if (!isDaemonProcess(state)) {
    removeDaemonState(dataDir);
    return { ok: true, stopped: false, reason: 'Stale pid file cleaned' };
  }
  try {
    process.kill(state.pid, 'SIGTERM');
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!schedulerLock.isPidAlive(state.pid)) {
      removeDaemonState(dataDir);
      return { ok: true, stopped: true, pid: state.pid };
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  try { process.kill(state.pid, 'SIGKILL'); } catch (_) {}
  removeDaemonState(dataDir);
  return { ok: true, stopped: true, forced: true, pid: state.pid };
}

// Hunt 51: every path goes into a service file through the quoting its format needs, so a folder
// named like "R&D <x> 100% $HOME" neither breaks the file nor changes what it runs.
/** launchd plist: XML text escape. */
function xmlEscape(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
/** systemd: one Exec* argument, double-quoted with C escapes; $ and % (variables, specifiers) doubled. */
function systemdExecArg(v) {
  const s = String(v)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/\$/g, '$$$$')
    .replace(/%/g, '%%');
  return `"${s}"`;
}
/** systemd: a path setting (WorkingDirectory=) is taken as written apart from % specifiers. */
function systemdPathValue(v) {
  const s = String(v);
  if (/[\r\n]/.test(s)) throw new Error('A folder name with a line break cannot go into a systemd unit.');
  return s.replace(/%/g, '%%');
}
/** Windows .cmd: inside double quotes only % (variable expansion) needs escaping, as %%. */
function cmdQuoted(v) {
  const s = String(v);
  if (/["\r\n]/.test(s)) throw new Error('A path with a quote or line break cannot go into a Windows command file.');
  return `"${s.replace(/%/g, '%%')}"`;
}

function serviceDescriptor({
  platform = process.platform,
  homeDir = os.homedir(),
  nodeBin = process.execPath,
  cliPath = path.join(__dirname, '..', 'bin', 'akron.js'),
  dataDir = defaultDataDir(),
  cwd = process.cwd(),
} = {}) {
  if (platform === 'darwin') {
    const filePath = path.join(homeDir, 'Library', 'LaunchAgents', 'com.akronlogic.akron-code-daemon.plist');
    const content = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '  <key>Label</key><string>com.akronlogic.akron-code-daemon</string>',
      '  <key>ProgramArguments</key>',
      '  <array>',
      `    <string>${xmlEscape(nodeBin)}</string>`,
      `    <string>${xmlEscape(cliPath)}</string>`,
      '    <string>daemon</string><string>start</string><string>--foreground</string>',
      `    <string>--cwd</string><string>${xmlEscape(cwd)}</string>`,
      '  </array>',
      `  <key>WorkingDirectory</key><string>${xmlEscape(cwd)}</string>`,
      '  <key>RunAtLoad</key><true/>',
      '  <key>KeepAlive</key><true/>',
      `  <key>StandardOutPath</key><string>${xmlEscape(path.join(dataDir, 'daemon.log'))}</string>`,
      `  <key>StandardErrorPath</key><string>${xmlEscape(path.join(dataDir, 'daemon.log'))}</string>`,
      '</dict>',
      '</plist>',
      '',
    ].join('\n');
    return { kind: 'launchd', filePath, content };
  }
  if (platform === 'linux') {
    const filePath = path.join(homeDir, '.config', 'systemd', 'user', 'akron-code-daemon.service');
    const content = [
      '[Unit]',
      'Description=Akron Code Background Daemon',
      'After=network.target',
      '',
      '[Service]',
      `ExecStart=${systemdExecArg(nodeBin)} ${systemdExecArg(cliPath)} daemon start --foreground --cwd ${systemdExecArg(cwd)}`,
      `WorkingDirectory=${systemdPathValue(cwd)}`,
      'Restart=on-failure',
      'RestartSec=5',
      '',
      '[Install]',
      'WantedBy=default.target',
      '',
    ].join('\n');
    return { kind: 'systemd-user', filePath, content };
  }
  const winDir = path.join(homeDir, 'AppData', 'Roaming', 'AkronCode');
  const filePath = path.join(winDir, 'akron-code-daemon.cmd');
  const content = `@echo off\r\n${cmdQuoted(nodeBin)} ${cmdQuoted(cliPath)} daemon start --foreground --cwd ${cmdQuoted(cwd)}\r\n`;
  return {
    kind: 'windows-task',
    filePath,
    content,
    taskName: 'AkronCodeDaemon',
    schtasksArgs: ['/Create', '/F', '/SC', 'ONLOGON', '/TN', 'AkronCodeDaemon', '/TR', `"${filePath}"`],
  };
}

function installDaemonService(opts = {}) {
  let desc;
  try { desc = serviceDescriptor(opts); } catch (err) { return { ok: false, error: err.message }; }
  fs.mkdirSync(path.dirname(desc.filePath), { recursive: true });
  fs.writeFileSync(desc.filePath, desc.content, 'utf8');
  return { ok: true, installed: true, ...desc };
}

function uninstallDaemonService(opts = {}) {
  // The file's place does not depend on the folder names that go inside it: a name the file could
  // not hold never blocks removing it.
  let desc;
  try { desc = serviceDescriptor(opts); } catch (_) { desc = serviceDescriptor({ ...opts, nodeBin: 'node', cliPath: 'akron.js', cwd: '/', dataDir: '/' }); }
  let removed = false;
  try {
    if (fs.existsSync(desc.filePath)) {
      fs.unlinkSync(desc.filePath);
      removed = true;
    }
  } catch (err) {
    return { ok: false, error: err.message, filePath: desc.filePath };
  }
  return { ok: true, uninstalled: true, removed, kind: desc.kind, filePath: desc.filePath };
}

module.exports = {
  createServerParts,
  resolveServerPort,
  DEFAULT_SERVER_PORT,
  pairingInfo,
  serverHealth,
  runScheduledTaskInDaemon,
  pidFilePath,
  logFilePath,
  daemonStatus,
  startDaemon,
  startDaemonForeground,
  stopDaemon,
  pidStartId,
  isDaemonProcess,
  serviceDescriptor,
  installDaemonService,
  uninstallDaemonService,
};
