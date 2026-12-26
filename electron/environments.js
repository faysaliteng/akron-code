'use strict';
/**
 * Execution Environments Manager:
 *   1. This Computer (local)
 *   2. SSH Host (ssh2 + ~/.ssh/config discovery; ssh-agent or a key path, never a
 *      password; host keys checked against ~/.ssh/known_hosts — see ssh-hosts.js)
 *   3. Remote Server (HTTP + WebSocket Bearer-token endpoints)
 *   4. Dev container (devcontainer.js) and 5. WSL distro (wsl-env.js): files stay on this
 *      computer; only commands and terminals run inside (exec-env.js). isRemoteActive() is
 *      false for them.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { StringDecoder } = require('string_decoder');
const secretstore = require('./secretstore');
const sshHosts = require('./ssh-hosts');
const { detectLanguage } = require('./ide/fs-watcher');

const DEFAULT_HOST_PORT = 9477;

function configFile() {
  if (process.env.AUTOBOT_ENVIRONMENTS_FILE) return process.env.AUTOBOT_ENVIRONMENTS_FILE;
  const dir = process.env.AUTOBOT_DATA_DIR || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
  return path.join(dir, 'environments.json');
}

const SECRET_KEYS = ['password', 'passphrase', 'token', 'secret'];

function defaultConfig() {
  return {
    active: { kind: 'local', id: null, label: 'This Computer', cwd: '' },
    sshProfiles: [],
    remoteProfiles: [],
    containers: [],
    hostServer: { enabled: false, port: DEFAULT_HOST_PORT },
  };
}

// Dev container profiles: what is needed to exec into the container again. Nothing secret
// (remoteEnv values come from devcontainer.json, which lives in the project).
const CONTAINER_KEYS = ['id', 'label', 'folder', 'configPath', 'containerId', 'cli', 'cliPath', 'source', 'workspaceFolder', 'user', 'remoteEnv', 'ports', 'composeFiles', 'service', 'postCreateFor'];
function sanitizeContainer(p) {
  if (!p || typeof p !== 'object' || !p.id) return null;
  const out = {};
  for (const k of CONTAINER_KEYS) if (p[k] !== undefined) out[k] = p[k];
  return out;
}

function readRawConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    const base = defaultConfig();
    if (!raw || typeof raw !== 'object') return base;
    return {
      active: raw.active && typeof raw.active === 'object' ? { ...base.active, ...raw.active } : base.active,
      sshProfiles: Array.isArray(raw.sshProfiles) ? raw.sshProfiles : [],
      remoteProfiles: Array.isArray(raw.remoteProfiles) ? raw.remoteProfiles : [],
      containers: Array.isArray(raw.containers) ? raw.containers.map(sanitizeContainer).filter(Boolean) : [],
      hostServer: raw.hostServer && typeof raw.hostServer === 'object' ? { ...base.hostServer, ...raw.hostServer } : base.hostServer,
    };
  } catch (_) {
    return defaultConfig();
  }
}

function stripSecrets(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const copy = { ...obj };
  for (const k of SECRET_KEYS) delete copy[k];
  return copy;
}

function writeRawConfig(cfg) {
  const cf = configFile();
  fs.mkdirSync(path.dirname(cf), { recursive: true });
  const sanitized = {
    active: cfg.active || defaultConfig().active,
    sshProfiles: (cfg.sshProfiles || []).map((p) => sshHosts.sanitizeProfileForDisk(stripSecrets(p))),
    remoteProfiles: (cfg.remoteProfiles || []).map(stripSecrets),
    containers: (cfg.containers || []).map((c) => sanitizeContainer(stripSecrets(c))).filter(Boolean),
    hostServer: cfg.hostServer || defaultConfig().hostServer,
  };
  const tmp = cf + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(sanitized, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, cf);
  try { fs.chmodSync(cf, 0o600); } catch (_) {}
  return sanitized;
}

function sshSecretKey(id) { return 'env:ssh:' + id; }
function remoteSecretKey(id) { return 'env:remote:' + id; }
function hostTokenKey() { return 'env:hostServer:token'; }

function parseSshConfig(text) {
  const lines = String(text || '').split(/\r?\n/);
  const entries = [];
  let cur = null;
  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = /^(\S+?)(?:\s*=\s*|\s+)(.+)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    if (key === 'match') {
      // A Match block has its own conditions: its keys must not leak onto the previous Host.
      cur = null;
    } else if (key === 'host') {
      const alias = val.split(/\s+/)[0];
      if (!alias || alias === '*' || alias.includes('*') || alias.includes('?')) {
        cur = null;
        continue;
      }
      cur = {
        id: 'sshcfg:' + alias,
        name: alias,
        host: alias,
        port: 22,
        username: '',
        identityFile: '',
        remoteCwd: '',
        source: 'ssh-config',
      };
      entries.push(cur);
    } else if (cur) {
      if (key === 'hostname') cur.host = val;
      else if (key === 'user') cur.username = val;
      else if (key === 'port' && Number.isFinite(Number(val))) cur.port = Number(val);
      else if (key === 'identityfile' && !cur.identityFile) cur.identityFile = val;
    }
  }
  return entries;
}

function discoverSshConfigHosts() {
  const fp = path.join(os.homedir(), '.ssh', 'config');
  try {
    if (!fs.existsSync(fp)) return [];
    return parseSshConfig(fs.readFileSync(fp, 'utf8'));
  } catch (_) {
    return [];
  }
}

let hostServerInstance = null;
let lastHostServerInfo = null;

const WSL_WAIT_MS = 4000;

/** getState for a window that asks: when no WSL distro is known yet they are read first, off the main thread; a hung WSL is not waited for longer. */
async function getStateReady({ waitMs = WSL_WAIT_MS } = {}) {
  let timer = null;
  try {
    const w = require('./wsl-env');
    if (w.isAvailable() && !w.listKnown().length) await Promise.race([w.list(), new Promise((resolve) => { timer = setTimeout(resolve, waitMs); })]);
  } catch (_) {}
  if (timer) clearTimeout(timer);
  return getState();
}

/** Never waits for wsl.exe: it answers with the distros known so far. */
function getState() {
  const cfg = readRawConfig();
  const sshProfiles = (cfg.sshProfiles || []).map((p) => ({
    ...stripSecrets(p),
    authMethod: p.authMethod || (p.identityFile ? 'key' : 'agent'),
    // A password saved by an older version. It is no longer used; re-saving the host deletes it.
    legacySecret: !!secretstore.get(sshSecretKey(p.id)),
  }));
  const remoteProfiles = (cfg.remoteProfiles || []).map((p) => ({
    ...stripSecrets(p),
    hasToken: !!secretstore.get(remoteSecretKey(p.id)),
  }));
  const sshConfigHosts = discoverSshConfigHosts();
  let wsl = { available: false, distros: [] };
  try { const w = require('./wsl-env'); if (w.isAvailable()) wsl = { available: true, distros: w.listKnown() }; } catch (_) {}
  return {
    active: cfg.active,
    sshProfiles,
    remoteProfiles,
    containers: cfg.containers || [],
    wsl,
    sshConfigHosts,
    knownHostsFile: sshHosts.knownHostsPath(),
    hostServer: {
      enabled: !!(cfg.hostServer && cfg.hostServer.enabled),
      port: (cfg.hostServer && cfg.hostServer.port) || DEFAULT_HOST_PORT,
      running: !!hostServerInstance,
      url: lastHostServerInfo ? lastHostServerInfo.url : '',
      hasToken: !!secretstore.get(hostTokenKey()),
    },
    secretStatus: secretstore.status(),
  };
}

function saveSshProfile(input) {
  const v = sshHosts.validateHostConfig(input || {});
  if (!v.ok) return { ok: false, error: v.errors.join(' '), errors: v.errors, warnings: v.warnings };
  const cfg = readRawConfig();
  const id = String(v.profile.id || '').trim() || ('ssh_' + crypto.randomBytes(4).toString('hex'));
  const entry = sshHosts.sanitizeProfileForDisk({ ...v.profile, id, source: 'saved' });
  // Passwords are never stored. Remove one an older version may have saved.
  try { secretstore.del(sshSecretKey(id)); } catch (_) {}
  const idx = cfg.sshProfiles.findIndex((p) => p.id === id);
  if (idx >= 0) cfg.sshProfiles[idx] = entry;
  else cfg.sshProfiles.push(entry);
  writeRawConfig(cfg);
  return { ok: true, profile: entry, warnings: v.warnings, state: getState() };
}

function deleteSshProfile(id) {
  const cfg = readRawConfig();
  cfg.sshProfiles = cfg.sshProfiles.filter((p) => p.id !== id);
  secretstore.del(sshSecretKey(id));
  if (cfg.active && cfg.active.kind === 'ssh' && cfg.active.id === id) {
    cfg.active = defaultConfig().active;
  }
  writeRawConfig(cfg);
  return { ok: true, state: getState() };
}

function originOf(u) {
  try { return new URL(String(u || '')).origin; } catch (_) { return ''; }
}
function sameOrigin(a, b) {
  const oa = originOf(a);
  const ob = originOf(b);
  return !!oa && oa === ob;
}
// The token saved for a profile id, only when the URL being used is the origin it was saved for.
function storedRemoteToken(profile) {
  if (!profile || !profile.id) return '';
  const cfg = readRawConfig();
  const saved = (cfg.remoteProfiles || []).find((p) => p.id === profile.id);
  if (saved && !sameOrigin(saved.url, profile.url)) return '';
  return secretstore.get(remoteSecretKey(profile.id)) || '';
}

function saveRemoteProfile(input) {
  const cfg = readRawConfig();
  const id = String((input && input.id) || '').trim() || ('rem_' + crypto.randomBytes(4).toString('hex'));
  const rawUrl = String((input && input.url) || '').trim().replace(/\/+$/, '');
  const entry = {
    id,
    name: String((input && input.name) || rawUrl || 'Remote Server').trim(),
    url: rawUrl,
    remoteCwd: String((input && input.remoteCwd) || '').trim(),
  };
  const idx = cfg.remoteProfiles.findIndex((p) => p.id === id);
  if (input && input.token) {
    secretstore.set(remoteSecretKey(id), String(input.token).trim());
  } else if (idx >= 0 && !sameOrigin(cfg.remoteProfiles[idx].url, rawUrl)) {
    // The stored token belongs to the server it was saved for: a new origin needs a new token.
    try { secretstore.del(remoteSecretKey(id)); } catch (_) {}
  }
  if (idx >= 0) cfg.remoteProfiles[idx] = entry;
  else cfg.remoteProfiles.push(entry);
  writeRawConfig(cfg);
  return { ok: true, profile: { ...entry, hasToken: !!secretstore.get(remoteSecretKey(id)) }, state: getState() };
}

function deleteRemoteProfile(id) {
  const cfg = readRawConfig();
  cfg.remoteProfiles = cfg.remoteProfiles.filter((p) => p.id !== id);
  secretstore.del(remoteSecretKey(id));
  if (cfg.active && cfg.active.kind === 'remote' && cfg.active.id === id) {
    cfg.active = defaultConfig().active;
  }
  writeRawConfig(cfg);
  return { ok: true, state: getState() };
}

function resolveProfile(kind, id) {
  const cfg = readRawConfig();
  if (kind === 'ssh') {
    const saved = cfg.sshProfiles.find((p) => p.id === id);
    if (saved) return saved;
    const discovered = discoverSshConfigHosts().find((p) => p.id === id || p.name === id);
    return discovered || null;
  }
  if (kind === 'remote') {
    return cfg.remoteProfiles.find((p) => p.id === id) || null;
  }
  if (kind === 'container') {
    return (cfg.containers || []).find((p) => p.id === id) || null;
  }
  if (kind === 'wsl') {
    const w = require('./wsl-env');
    if (!w.isAvailable()) return null;
    const d = w.listSync().find((x) => x.name === id);
    return d ? { id: d.name, name: d.name } : null;
  }
  return null;
}

/** Save (add or replace) a dev container profile. */
function saveContainerProfile(input) {
  const entry = sanitizeContainer(input);
  if (!entry) return { ok: false, error: 'Invalid dev container profile' };
  const cfg = readRawConfig();
  const idx = cfg.containers.findIndex((p) => p.id === entry.id);
  if (idx >= 0) cfg.containers[idx] = entry;
  else cfg.containers.push(entry);
  writeRawConfig(cfg);
  return { ok: true, profile: entry };
}

function deleteContainerProfile(id) {
  const cfg = readRawConfig();
  cfg.containers = cfg.containers.filter((p) => p.id !== id);
  if (cfg.active && cfg.active.kind === 'container' && cfg.active.id === id) cfg.active = defaultConfig().active;
  writeRawConfig(cfg);
  return { ok: true, state: getState() };
}

function formatActiveLabel(kind, profile) {
  if (kind === 'ssh' && profile) {
    const u = profile.username ? `${profile.username}@` : '';
    return `SSH: ${u}${profile.host}`;
  }
  if (kind === 'remote' && profile) {
    return `Remote: ${profile.name || profile.url}`;
  }
  if (kind === 'container' && profile) return `Dev container: ${profile.label || profile.containerId}`;
  if (kind === 'wsl' && profile) return `WSL: ${profile.name}`;
  return 'This Computer';
}

function setActive(spec) {
  const cfg = readRawConfig();
  const kind = spec && spec.kind ? spec.kind : 'local';
  if (kind === 'local') {
    cfg.active = defaultConfig().active;
    writeRawConfig(cfg);
    return { ok: true, active: cfg.active, state: getState() };
  }
  const prof = resolveProfile(kind, spec.id);
  if (!prof && kind === 'wsl') return { ok: false, error: require('./wsl-env').isAvailable() ? `No WSL distro named "${spec.id}"` : 'WSL is not available on this computer' };
  if (!prof) return { ok: false, error: 'Environment profile not found' };
  cfg.active = {
    kind,
    id: prof.id,
    label: formatActiveLabel(kind, prof),
    // A container's or WSL distro's files are this computer's: cwd stays a local folder.
    cwd: String((spec && spec.cwd) || prof.remoteCwd || (kind === 'container' ? prof.folder : '') || '').trim(),
  };
  writeRawConfig(cfg);
  return { ok: true, active: cfg.active, state: getState() };
}

function getActive() {
  return readRawConfig().active || defaultConfig().active;
}

function isRemoteActive() {
  const a = getActive();
  return a.kind === 'ssh' || a.kind === 'remote';
}

function expandLocalFile(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  if (s.startsWith('~')) return path.join(os.homedir(), s.slice(1).replace(/^[/\\]+/, ''));
  return path.resolve(s);
}

function shQuote(s) {
  return "'" + String(s == null ? '' : s).replace(/'/g, "'\\''") + "'";
}

// `cd '~'` looks for a folder literally named "~": keep the tilde outside the quotes.
function remoteCd(dir) {
  const d = String(dir || '').trim() || '~';
  if (d === '~') return 'cd ~';
  if (d.startsWith('~/')) return 'cd ~/' + shQuote(d.slice(2));
  return 'cd ' + shQuote(d);
}

function sshAgentSocket() {
  if (process.env.SSH_AUTH_SOCK) return process.env.SSH_AUTH_SOCK;
  if (process.platform === 'win32') return '\\\\.\\pipe\\openssh-ssh-agent';
  return '';
}

/** A private key ssh2 can use without a passphrase, or an explanation of why not. */
function loadUsableKey(fp) {
  try {
    if (!fp || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) return { error: `Key file not found: ${fp}` };
    const buf = fs.readFileSync(fp);
    const parsed = require('ssh2').utils.parseKey(buf);
    if (parsed instanceof Error) {
      return /encrypt|passphrase/i.test(parsed.message)
        ? { error: `The key ${fp} is passphrase-protected. Add it to ssh-agent (ssh-add "${fp}") and use ssh-agent auth; passphrases are never saved.`, encrypted: true }
        : { error: `Cannot read key ${fp}: ${parsed.message}` };
    }
    return { key: buf };
  } catch (e) {
    return { error: `Cannot read key ${fp}: ${e.message}` };
  }
}

function buildSshAuth(profile) {
  const method = profile.authMethod || (profile.identityFile ? 'key' : 'agent');
  const agent = sshAgentSocket();
  const out = { agent: agent || undefined, privateKey: undefined, notes: [] };
  if (method === 'key') {
    const r = loadUsableKey(expandLocalFile(profile.identityFile));
    if (r.key) out.privateKey = r.key;
    else out.notes.push(r.error);
  } else {
    // ssh-agent first; like OpenSSH, also offer an unencrypted default key if one exists.
    for (const def of ['id_ed25519', 'id_ecdsa', 'id_rsa']) {
      const fp = path.join(os.homedir(), '.ssh', def);
      if (!fs.existsSync(fp)) continue;
      const r = loadUsableKey(fp);
      if (r.key) { out.privateKey = r.key; break; }
    }
    if (!agent) out.notes.push('No ssh-agent found (SSH_AUTH_SOCK is not set).');
  }
  return out;
}

function connectSshClient(profileOrId, { readyTimeout = 12000 } = {}) {
  const { Client } = require('ssh2');
  const profile = typeof profileOrId === 'string' ? resolveProfile('ssh', profileOrId) : profileOrId;
  if (!profile || !profile.host) return Promise.reject(new Error('SSH host is required'));
  const port = Number(profile.port) || 22;
  const auth = buildSshAuth(profile);
  if (!auth.agent && !auth.privateKey) {
    return Promise.reject(new Error(auth.notes.join(' ') || 'No ssh-agent or private key available.'));
  }
  const hv = sshHosts.createHostVerifier({ host: profile.host, port });
  const preferred = sshHosts.preferredHostKeyAlgorithms(profile.host, port);
  const opts = {
    host: profile.host,
    port,
    username: profile.username || os.userInfo().username,
    readyTimeout,
    keepaliveInterval: 15000,
    keepaliveCountMax: 4,
    hostVerifier: hv.verifier,
    tryKeyboard: false,
    ...(auth.agent ? { agent: auth.agent } : {}),
    ...(auth.privateKey ? { privateKey: auth.privateKey } : {}),
    ...(preferred.length ? { algorithms: { serverHostKey: { prepend: preferred } } } : {}),
  };

  return new Promise((resolve, reject) => {
    const conn = new Client();
    let settled = false;
    conn.on('error', (err) => {
      if (settled) return;
      settled = true;
      try { conn.end(); } catch (_) {}
      const hostErr = hv.error();
      if (hostErr) return reject(hostErr);
      const msg = err && err.message ? err.message : String(err);
      reject(new Error(/authentication methods failed/i.test(msg) && auth.notes.length ? `${msg}. ${auth.notes.join(' ')}` : msg));
    });
    conn.once('ready', () => {
      if (settled) return;
      settled = true;
      resolve(conn);
    });
    try { conn.connect(opts); } catch (e) {
      if (!settled) { settled = true; reject(e); }
    }
  });
}

// One open connection per host, reused by every command, file read and directory
// listing (the in-process equivalent of OpenSSH ControlMaster). Closed after idle.
const SSH_POOL_IDLE_MS = 5 * 60 * 1000;
const sshPool = new Map();
function sshPoolKey(p) {
  return [p.username || '', p.host, Number(p.port) || 22, p.authMethod || '', p.identityFile || ''].join('|');
}
function touchPoolEntry(ent) {
  if (ent.timer) clearTimeout(ent.timer);
  // A command that runs longer than the idle window must not lose its connection:
  // only close when nothing is in flight, otherwise look again later.
  ent.timer = setTimeout(() => {
    if (ent.inflight > 0) { touchPoolEntry(ent); return; }
    try { if (ent.conn) ent.conn.end(); } catch (_) {}
  }, ent._idleMs || SSH_POOL_IDLE_MS);
  if (ent.timer.unref) ent.timer.unref();
}
function dropPoolEntry(key, ent) {
  if (sshPool.get(key) === ent) sshPool.delete(key);
  if (ent.timer) clearTimeout(ent.timer);
  try { if (ent.conn) ent.conn.end(); } catch (_) {}
}
function resolveSshProfile(profileOrId) {
  const p = typeof profileOrId === 'string' ? resolveProfile('ssh', profileOrId) : profileOrId;
  if (!p || !p.host) throw new Error('SSH host profile not found');
  return p;
}
function getPooledSsh(profileOrId) {
  let profile;
  try { profile = resolveSshProfile(profileOrId); } catch (e) { return Promise.reject(e); }
  const key = sshPoolKey(profile);
  const have = sshPool.get(key);
  if (have) { touchPoolEntry(have); return have.ready.then(() => have); }
  const ent = { key, conn: null, sftp: null, timer: null, ready: null, inflight: 0 };
  ent.ready = connectSshClient(profile).then((conn) => {
    ent.conn = conn;
    conn.on('error', () => {});
    conn.on('close', () => dropPoolEntry(key, ent));
    touchPoolEntry(ent);
    return conn;
  }, (err) => { if (sshPool.get(key) === ent) sshPool.delete(key); throw err; });
  sshPool.set(key, ent);
  return ent.ready.then(() => ent);
}
function closeSshPool() {
  for (const [key, ent] of [...sshPool.entries()]) dropPoolEntry(key, ent);
}

function execOnConn(conn, command, timeoutMs, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('aborted'));
    let stdout = '';
    let stderr = '';
    let finished = false;
    let streamRef = null;
    let onAbort = null;
    // Closing the channel alone leaves the remote process running: kill it first.
    const killStream = (st) => {
      try { if (st && typeof st.signal === 'function') st.signal('KILL'); } catch (_) {}
      try { if (st) st.close(); } catch (_) {}
    };
    const finish = (fn, val) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (signal && onAbort && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
      fn(val);
    };
    const timer = setTimeout(() => {
      if (finished) return;
      killStream(streamRef);
      finish(resolve, { ok: false, code: -1, stdout, stderr: stderr + '\n[SSH timed out]', timedOut: true });
    }, timeoutMs);
    // Stop (hunt 44): kill the remote command and close its channel, as the timeout does.
    if (signal && typeof signal.addEventListener === 'function') {
      onAbort = () => {
        if (finished) return;
        killStream(streamRef);
        finish(resolve, { ok: false, code: -1, stdout, stderr: stderr + '\n[SSH: stopped by the user]', aborted: true, interrupted: true });
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    conn.exec(command, (err, stream) => {
      if (err) return finish(reject, err);
      // Stopped (or timed out) before the channel opened: kill what just started.
      if (finished) { killStream(stream); return; }
      streamRef = stream;
      // A character may arrive in two packets: decode across them, not packet by packet.
      const outText = new StringDecoder('utf8');
      const errText = new StringDecoder('utf8');
      stream.on('data', (d) => { if (stdout.length < 4 * 1024 * 1024) stdout += outText.write(d); });
      stream.stderr.on('data', (d) => { if (stderr.length < 1024 * 1024) stderr += errText.write(d); });
      stream.on('close', (code, sig) => {
        if (finished) return;
        // No exit code means the command was killed by a signal or the connection
        // dropped: the output is partial, never report that as success.
        if (code == null) {
          const why = sig ? `the command was killed by signal ${sig}` : 'the SSH connection was lost before the command finished';
          return finish(resolve, { ok: false, code: -1, stdout, stderr: stderr + `\n[SSH: ${why}; output may be incomplete]`, signal: sig || undefined, interrupted: true });
        }
        finish(resolve, { ok: code === 0, code, stdout, stderr });
      });
    });
  });
}

async function execSsh(profileOrId, command, { timeoutMs = 60000, signal = null } = {}) {
  if (signal && signal.aborted) throw new Error('aborted');
  let ent = await getPooledSsh(profileOrId);
  const run = async () => {
    if (signal && signal.aborted) throw new Error('aborted');
    ent.inflight = (ent.inflight || 0) + 1;
    try { return await execOnConn(ent.conn, command, timeoutMs, signal); } finally {
      ent.inflight = Math.max(0, (ent.inflight || 1) - 1);
      if (ent.conn && sshPool.get(ent.key) === ent) touchPoolEntry(ent);
    }
  };
  try {
    return await run();
  } catch (err) {
    // Stopped by the user: never reconnect and run the command a second time.
    if (signal && signal.aborted) throw err;
    // The pooled connection went away (server restart, network change): reconnect once.
    dropPoolEntry(ent.key, ent);
    ent = await getPooledSsh(profileOrId);
    return run();
  }
}

function hostKeyResult(err, started) {
  return {
    ok: false,
    latencyMs: Date.now() - started,
    code: err.code,
    hostKey: err.hostKey ? { ...err.hostKey } : undefined,
    error: err.message,
  };
}

async function testSsh(profileOrId) {
  const started = Date.now();
  let profile = profileOrId;
  if (profile && typeof profile === 'object' && !profile.source) {
    const v = sshHosts.validateHostConfig(profile);
    if (!v.ok) return { ok: false, latencyMs: 0, error: v.errors.join(' ') };
    profile = v.profile;
  }
  try {
    const res = await execSsh(profile, 'uname -a; pwd; command -v python3 >/dev/null 2>&1 && echo py3=yes || echo py3=no', { timeoutMs: 12000 });
    const lines = res.stdout.trim().split(/\r?\n/);
    return {
      ok: res.ok,
      latencyMs: Date.now() - started,
      uname: lines[0] || '',
      remoteCwd: lines[1] || '~',
      python3: lines.includes('py3=yes'),
      error: res.ok ? '' : (res.stderr || `SSH exited ${res.code}`).trim(),
    };
  } catch (err) {
    if (err && err.hostKey) return hostKeyResult(err, started);
    return { ok: false, latencyMs: Date.now() - started, error: err && err.message ? err.message : String(err) };
  }
}

/** The user confirmed this fingerprint in the UI: record it in known_hosts. */
function trustHostKey(hostKey) {
  if (!hostKey || typeof hostKey !== 'object') return { ok: false, error: 'Missing host key' };
  return sshHosts.appendKnownHost({
    host: String(hostKey.host || ''),
    port: Number(hostKey.port) || 22,
    keyType: String(hostKey.keyType || ''),
    keyB64: String(hostKey.keyB64 || ''),
    fingerprint: String(hostKey.fingerprint || ''),
  });
}

async function getSftp(profileOrId) {
  const ent = await getPooledSsh(profileOrId);
  if (ent.sftp) return { ent, sftp: ent.sftp };
  const sftp = await new Promise((resolve, reject) => ent.conn.sftp((err, s) => (err ? reject(err) : resolve(s))));
  ent.sftp = sftp;
  sftp.on('close', () => { if (ent.sftp === sftp) ent.sftp = null; });
  sftp.on('error', () => {});
  return { ent, sftp };
}
const sftpCall = (sftp, fn, ...args) => new Promise((resolve, reject) => sftp[fn](...args, (err, val) => (err ? reject(err) : resolve(val))));

async function sftpResolve(sftp, p) {
  const raw = String(p || '').trim();
  if (!raw || raw === '~') return sftpCall(sftp, 'realpath', '.');
  if (raw.startsWith('~/')) return path.posix.join(await sftpCall(sftp, 'realpath', '.'), raw.slice(2));
  return raw;
}

/**
 * Remote directory browser: one level of a remote folder over SFTP, folders
 * first. Works without python3 on the host.
 */
async function sshListDir(profileOrId, dirPath, { includeFiles = true, showHidden = false, limit = 2000 } = {}) {
  try {
    const { sftp } = await getSftp(profileOrId);
    const resolved = await sftpCall(sftp, 'realpath', await sftpResolve(sftp, dirPath));
    const list = await sftpCall(sftp, 'readdir', resolved);
    const entries = [];
    let links = 0;
    for (const it of list) {
      const name = it.filename;
      if (name === '.' || name === '..') continue;
      if (!showHidden && name.startsWith('.')) continue;
      const full = path.posix.join(resolved, name);
      let isDir = it.attrs && typeof it.attrs.isDirectory === 'function' ? it.attrs.isDirectory() : String(it.longname || '').startsWith('d');
      const isLink = String(it.longname || '').startsWith('l');
      if (isLink && links < 100) {
        links++;
        try { const st = await sftpCall(sftp, 'stat', full); isDir = st.isDirectory(); } catch (_) {}
      }
      if (!isDir && !includeFiles) continue;
      entries.push({ name, path: full, isDir, isLink, size: (it.attrs && it.attrs.size) || 0 });
      if (entries.length >= limit) break;
    }
    entries.sort((x, y) => (x.isDir === y.isDir ? x.name.localeCompare(y.name) : (x.isDir ? -1 : 1)));
    const home = await sftpCall(sftp, 'realpath', '.').catch(() => '');
    const parent = resolved === '/' ? null : path.posix.dirname(resolved);
    return { ok: true, path: resolved, parent, home, entries, truncated: entries.length >= limit };
  } catch (err) {
    if (err && err.hostKey) return hostKeyResult(err, Date.now());
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

async function sftpReadFile(profile, p, maxBytes = 2 * 1024 * 1024) {
  const { sftp } = await getSftp(profile);
  const target = await sftpResolve(sftp, p);
  let st;
  try { st = await sftpCall(sftp, 'stat', target); } catch (_) { return { ok: false, error: 'File not found: ' + target }; }
  if (!st.isFile()) return { ok: false, error: 'Not a file: ' + target };
  if (st.size > maxBytes) return { ok: true, path: target, content: '', size: st.size, tooLarge: true, binary: false };
  const data = await new Promise((resolve, reject) => sftp.readFile(target, (err, buf) => (err ? reject(err) : resolve(buf))));
  const binary = data.subarray(0, 4096).includes(0);
  let content = '';
  let invalidUtf8 = false;
  if (!binary) {
    try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); } catch (_) {
      invalidUtf8 = true;
      content = data.toString('utf8'); // lossy: fine to show, never to write back
    }
  }
  return { ok: true, path: target, content, mtimeMs: st.mtime * 1000, size: st.size, binary, invalidUtf8, hash: crypto.createHash('sha1').update(data).digest('hex') };
}

// Save over SFTP without ever truncating the live file: write `<target>.akron-tmp-<rand>`, keep the remote
// mode, then rename over the target (posix-rename when the server has it, else remove + rename). A failure
// removes the temp file and leaves the original whole. A new file is written straight to its path.
async function sftpWriteFile(profile, p, content, opts = {}) {
  const { sftp } = await getSftp(profile);
  let target = await sftpResolve(sftp, p);
  // A leading U+FEFF stays in the text (the read keeps it, ignoreBOM), so the UTF-8 BOM round-trips as bytes.
  const data = Buffer.from(String(content == null ? '' : content), 'utf8');
  // stat follows links; a symlink must stay a link: write beside, and rename over, the resolved target.
  try {
    const ls = await sftpCall(sftp, 'lstat', target);
    if (ls && typeof ls.isSymbolicLink === 'function' && ls.isSymbolicLink()) {
      try { target = await sftpCall(sftp, 'realpath', target); } catch (_) {}
    }
  } catch (_) {}
  const putFile = (dest) => new Promise((resolve, reject) => sftp.writeFile(dest, data, 'utf8', (err) => (err ? reject(err) : resolve())));
  let st = null;
  try { st = await sftpCall(sftp, 'stat', target); } catch (_) {}
  if (st && st.isFile && !st.isFile()) return { ok: false, error: 'Not a file' };
  if (st && !opts.allowReadOnly && typeof st.mode === 'number' && (st.mode & 0o200) === 0) {
    return { ok: false, readOnlyFile: true, error: 'This file is read-only (no write permission). Make it writable first, or save it elsewhere.' };
  }
  if (!st) {
    try { await putFile(target); } catch (err) {
      if (err && err.code === 2) { // no such file: create the parent folders, then retry
        await execSsh(profile, `mkdir -p ${shQuote(path.posix.dirname(target))}`, { timeoutMs: 15000 });
        await putFile(target);
      } else throw err;
    }
  } else {
    const tmp = `${target}.akron-tmp-${crypto.randomBytes(4).toString('hex')}`;
    let renamed = false;
    let removed = false;
    try {
      await putFile(tmp);
      if (typeof st.mode === 'number') { try { await sftpCall(sftp, 'chmod', tmp, st.mode & 0o7777); } catch (_) {} }
      const hasPosixRename = !!(sftp._extensions && sftp._extensions['posix-rename@openssh.com']) && typeof sftp.ext_openssh_rename === 'function';
      if (hasPosixRename) {
        await sftpCall(sftp, 'ext_openssh_rename', tmp, target);
      } else {
        try { await sftpCall(sftp, 'unlink', target); removed = true; } catch (_) {}
        try { await sftpCall(sftp, 'rename', tmp, target); } catch (err) {
          if (removed) { // the target is gone: try once more, and keep the temp copy rather than lose the text
            await sftpCall(sftp, 'rename', tmp, target).catch(() => { throw new Error(`${err.message || err}; the new text is kept in ${tmp}`); });
          } else throw err;
        }
      }
      renamed = true;
    } finally {
      // Never delete the temp copy once the target was removed and the rename did not happen: it is the only copy.
      if (!renamed && !removed) { try { await sftpCall(sftp, 'unlink', tmp); } catch (_) {} }
    }
  }
  const out = await sftpCall(sftp, 'stat', target);
  return { ok: true, path: target, mtimeMs: out.mtime * 1000, size: out.size, hash: crypto.createHash('sha1').update(data).digest('hex') };
}

/** Shallow file tree over SFTP, used when the host has no python3. */
async function sftpReadTree(profile, cwd, { maxDepth = 3, maxEntries = 2000 } = {}) {
  const IGNORE = new Set(['.git', 'node_modules', 'dist', 'release', 'build', '.next', '.turbo', '__pycache__', '.venv', '.DS_Store']);
  const { sftp } = await getSftp(profile);
  const root = await sftpCall(sftp, 'realpath', await sftpResolve(sftp, cwd || '~'));
  let count = 0;
  const walk = async (dir, depth) => {
    if (depth > maxDepth || count >= maxEntries) return [];
    let list = [];
    try { list = await sftpCall(sftp, 'readdir', dir); } catch (_) { return []; }
    list.sort((a, b) => a.filename.localeCompare(b.filename));
    const dirs = [];
    const files = [];
    for (const it of list) {
      if (count >= maxEntries) break;
      if (IGNORE.has(it.filename) || it.filename === '.' || it.filename === '..') continue;
      count++;
      const full = path.posix.join(dir, it.filename);
      const isDir = it.attrs.isDirectory();
      const node = { name: it.filename, path: full, relPath: path.posix.relative(root, full), isDir, children: isDir ? (depth < maxDepth ? await walk(full, depth + 1) : []) : null };
      (isDir ? dirs : files).push(node);
    }
    return dirs.concat(files);
  };
  return { ok: true, root, nodes: await walk(root, 0), count, engine: 'sftp', truncated: count >= maxEntries };
}

async function openSshShell(profileOrId, { cwd, cols = 100, rows = 28 } = {}) {
  // A terminal gets its own connection so closing the tab never drops the pooled one.
  const conn = await connectSshClient(profileOrId);
  conn.on('error', () => {});
  return new Promise((resolve, reject) => {
    conn.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
      if (err) {
        try { conn.end(); } catch (_) {}
        return reject(err);
      }
      if (cwd) {
        try { stream.write(`${remoteCd(cwd)}\n`); } catch (_) {}
      }
      resolve({ conn, stream });
    });
  });
}

// Remote Server HTTP Client
async function remoteFetch(profileOrId, method, endpoint, body, { signal = null } = {}) {
  const profile = typeof profileOrId === 'string' ? resolveProfile('remote', profileOrId) : profileOrId;
  if (!profile || !profile.url) throw new Error('Remote server URL is required');
  const token = (profile.token && String(profile.token).trim())
    || storedRemoteToken(profile)
    || '';
  if (!token) throw new Error('Remote server token is missing');

  const url = String(profile.url).replace(/\/+$/, '') + endpoint;
  if (signal && signal.aborted) throw new Error('aborted');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  // A caller's Stop / tool deadline aborts the request too (hunt 44).
  const onAbort = () => { try { controller.abort(); } catch (_) {} };
  if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await readCapped(res, MAX_REMOTE_RESPONSE);
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    if (!res.ok) {
      throw new Error((json && json.error) || `HTTP ${res.status}: ${text.slice(0, 180)}`);
    }
    return json || { ok: true };
  } finally {
    clearTimeout(timer);
    if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
  }
}

const MAX_REMOTE_RESPONSE = 8 * 1024 * 1024;
/** Read a response body as text, refusing more than `max` bytes (a server must not be able to fill memory). */
async function readCapped(res, max) {
  const len = Number(res.headers && res.headers.get && res.headers.get('content-length'));
  if (len > max) { try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch (_) {} throw new Error('The server answer is too large.'); }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text();
    if (Buffer.byteLength(t) > max) throw new Error('The server answer is too large.');
    return t;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { try { await reader.cancel(); } catch (_) {} throw new Error('The server answer is too large.'); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function testRemote(profileOrId) {
  const started = Date.now();
  try {
    if (profileOrId && typeof profileOrId === 'object' && profileOrId.id && !(profileOrId.token && String(profileOrId.token).trim())) {
      // A stored id without a fresh token: test the stored URL, never a caller-supplied one.
      const saved = resolveProfile('remote', profileOrId.id);
      if (saved) profileOrId = { ...profileOrId, url: saved.url };
    }
    const ping = await remoteFetch(profileOrId, 'GET', '/v1/env/ping');
    let workspaces = [];
    try {
      const wsRes = await remoteFetch(profileOrId, 'GET', '/v1/env/workspaces');
      if (wsRes && Array.isArray(wsRes.workspaces)) workspaces = wsRes.workspaces;
    } catch (_) {}
    return {
      ok: !!ping.ok,
      latencyMs: Date.now() - started,
      hostname: ping.hostname || '',
      platform: ping.platform || '',
      cwd: ping.cwd || '',
      workspaces,
    };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: err && err.message ? err.message : String(err) };
  }
}

function getRemoteWsUrl(profileOrId, opts = {}) {
  const profile = typeof profileOrId === 'string' ? resolveProfile('remote', profileOrId) : profileOrId;
  if (!profile || !profile.url) throw new Error('Remote server URL required');
  const token = (profile.token && String(profile.token).trim())
    || storedRemoteToken(profile)
    || '';
  const u = new URL(profile.url);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/v1/env/pty';
  if (opts.cwd) u.searchParams.set('cwd', opts.cwd);
  if (opts.cols) u.searchParams.set('cols', String(opts.cols));
  if (opts.rows) u.searchParams.set('rows', String(opts.rows));
  return { wsUrl: u.toString(), token };
}

// ---------- Unified SSH Remote FS / Search / Git / Tool Helpers ----------
function runSshPy(profile, pyCode, args = [], timeoutMs = 45000) {
  const b64 = Buffer.from(pyCode, 'utf8').toString('base64');
  const argStr = args.map(shQuote).join(' ');
  const cmd = `python3 -c "import base64,sys; exec(base64.b64decode('${b64}').decode('utf-8'))" ${argStr}`;
  return execSsh(profile, cmd, { timeoutMs }).then((r) => {
    if (!r.ok && !r.stdout.trim()) return { ok: false, error: (r.stderr || `SSH exit ${r.code}`).trim() };
    try {
      return JSON.parse(r.stdout.trim());
    } catch (e) {
      return { ok: false, error: r.stderr.trim() || r.stdout.trim() || e.message };
    }
  });
}

async function sshFsOp(profile, op, payload = {}) {
  // File read/write go over SFTP: binary-safe, no python3 needed, and no argv size
  // limit (Linux caps one argument at 128 KiB, which broke large writes).
  if (op === 'readFile' || op === 'writeFile') {
    try {
      if (op === 'writeFile') {
        if (payload.encoding && payload.encoding !== 'utf8') return { ok: false, error: "This file isn't UTF-8; it can't be saved safely over SSH yet." };
        const hasM = Number.isFinite(Number(payload.expectedMtimeMs));
        const hasS = Number.isFinite(Number(payload.expectedSize));
        if ((hasM || hasS) && payload.force !== true) {
          // Conflict check from the remote stat (mtime in ms, size): refuse when the file is not the one the tab loaded.
          const { sftp } = await getSftp(profile);
          const target = await sftpResolve(sftp, payload.path);
          let st = null;
          try { st = await sftpCall(sftp, 'stat', target); } catch (_) {}
          if (st && ((hasM && st.mtime * 1000 !== Number(payload.expectedMtimeMs)) || (hasS && st.size !== Number(payload.expectedSize)))) {
            // Same size but a new mtime: the text may still be identical (a touch, a sync tool). The tab keeps the
            // sha1 of what it read, so compare the remote bytes before calling it a conflict.
            let sameBytes = false;
            if (payload.expectedHash && hasS && st.size === Number(payload.expectedSize) && st.size <= 8 * 1024 * 1024) {
              try {
                const cur = await new Promise((resolve, reject) => sftp.readFile(target, (err, b) => (err ? reject(err) : resolve(b))));
                sameBytes = crypto.createHash('sha1').update(cur).digest('hex') === payload.expectedHash;
              } catch (_) {}
            }
            if (!sameBytes) return { ok: false, conflict: true, error: 'The file changed on disk', mtimeMs: st.mtime * 1000, size: st.size };
          }
        }
      }
      const r = op === 'readFile'
        ? await sftpReadFile(profile, payload.path, Number(payload.maxBytes) || undefined)
        : await sftpWriteFile(profile, payload.path, payload.content, { allowReadOnly: payload.allowReadOnly === true });
      if (r.ok && op === 'readFile') {
        r.language = detectLanguage(r.path);
        // Not UTF-8: the text shown is lossy, so the tab stays read-only and a save is refused.
        if (r.invalidUtf8) { r.readOnly = true; r.encoding = 'invalid-utf8'; } else if (!r.binary && !r.tooLarge) r.encoding = 'utf8';
      }
      return r;
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }
  const py = `
import os, sys, json, base64, shutil, time
op = sys.argv[1]
arg = json.loads(base64.b64decode(sys.argv[2]).decode('utf-8'))
IGNORE = {'.git','node_modules','dist','release','build','.next','.turbo','__pycache__','.venv'}
HOME = os.path.realpath(os.path.expanduser('~'))
CWD = os.path.abspath(os.path.expanduser(arg.get('cwd') or '~'))
CWD_REAL = os.path.realpath(CWD)

def fail(msg):
    print(json.dumps({'ok': False, 'error': msg}))
    sys.exit(0)

def resolve(v, label='Path'):
    # Empty must never fall back to $HOME; relative paths are relative to the project, not $HOME.
    if not isinstance(v, str) or not v.strip():
        fail(label + ' is required')
    v = os.path.expanduser(v)
    if not os.path.isabs(v):
        v = os.path.join(CWD, v)
    return os.path.abspath(v)

def protected(p):
    q = p if os.path.islink(p) else os.path.realpath(p)
    return q == '/' or q == HOME or CWD_REAL == q or CWD_REAL.startswith(q.rstrip('/') + '/')

def refuse_protected(p):
    if protected(p):
        fail('Refusing to change ' + p + ': it is the root, the home folder, or contains the project folder')

if op == 'readTree':
    root = os.path.expanduser(arg.get('cwd') or '~')
    root = os.path.abspath(root)
    if not os.path.isdir(root):
        print(json.dumps({'ok': False, 'error': 'Workspace path does not exist', 'nodes': []}))
        sys.exit(0)
    maxDepth = int(arg.get('maxDepth') or 6)
    maxEntries = int(arg.get('maxEntries') or 3000)
    cnt = [0]
    def walk(d, depth):
        if depth > maxDepth or cnt[0] >= maxEntries:
            return []
        try:
            names = sorted(os.listdir(d))
        except Exception:
            return []
        dirs, files = [], []
        for n in names:
            if cnt[0] >= maxEntries: break
            if n in IGNORE or n in ('.DS_Store','Thumbs.db'): continue
            full = os.path.join(d, n)
            rel = os.path.relpath(full, root).replace(os.sep, '/')
            cnt[0] += 1
            isDir = os.path.isdir(full)
            node = {'name': n, 'path': full, 'relPath': rel, 'isDir': isDir, 'children': walk(full, depth+1) if (isDir and depth < maxDepth) else ([] if isDir else None)}
            (dirs if isDir else files).append(node)
        return dirs + files
    print(json.dumps({'ok': True, 'root': root, 'nodes': walk(root, 0), 'count': cnt[0]}))

elif op == 'readFile':
    p = resolve(arg.get('path'))
    if not os.path.isfile(p):
        print(json.dumps({'ok': False, 'error': 'File not found: ' + p}))
        sys.exit(0)
    st = os.stat(p)
    if st.st_size > int(arg.get('maxBytes') or 2*1024*1024):
        print(json.dumps({'ok': True, 'path': p, 'content': '', 'size': st.st_size, 'tooLarge': True, 'binary': False}))
        sys.exit(0)
    data = open(p, 'rb').read()
    is_bin = b'\\x00' in data[:4096]
    print(json.dumps({'ok': True, 'path': p, 'content': '' if is_bin else data.decode('utf-8', 'replace'), 'mtimeMs': st.st_mtime * 1000, 'size': st.st_size, 'binary': is_bin}))

elif op == 'writeFile':
    p = resolve(arg.get('path'))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    open(p, 'w', encoding='utf-8').write(arg.get('content') or '')
    st = os.stat(p)
    print(json.dumps({'ok': True, 'path': p, 'mtimeMs': st.st_mtime * 1000, 'size': st.st_size}))

elif op == 'createEntry':
    p = resolve(arg.get('path'))
    if os.path.exists(p):
        print(json.dumps({'ok': False, 'error': 'Target already exists'}))
    elif arg.get('kind') in ('dir', 'folder'):
        os.makedirs(p, exist_ok=True)
        print(json.dumps({'ok': True, 'path': p}))
    else:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, 'w', encoding='utf-8').write('')
        print(json.dumps({'ok': True, 'path': p}))

elif op == 'renameEntry':
    o = resolve(arg.get('oldPath'), 'Old path')
    n = resolve(arg.get('newPath'), 'New path')
    if not os.path.lexists(o):
        fail('Path not found: ' + o)
    refuse_protected(o)
    if os.path.lexists(n):
        fail('Target already exists: ' + n)
    if n.startswith(o.rstrip('/') + '/'):
        fail('Cannot move a folder into itself')
    os.makedirs(os.path.dirname(n), exist_ok=True)
    os.rename(o, n)
    print(json.dumps({'ok': True, 'oldPath': o, 'newPath': n}))

elif op == 'duplicateEntry':
    p = resolve(arg.get('path'))
    if not os.path.lexists(p):
        fail('Path not found: ' + p)
    base, ext = os.path.splitext(p)
    dest = base + ' copy' + ext
    k = 2
    while os.path.lexists(dest):
        dest = base + ' copy ' + str(k) + ext
        k += 1
    shutil.copytree(p, dest) if os.path.isdir(p) else shutil.copy2(p, dest)
    print(json.dumps({'ok': True, 'path': dest}))

elif op == 'deleteEntry':
    p = resolve(arg.get('path'))
    if not os.path.lexists(p):
        fail('Path not found: ' + p)
    refuse_protected(p)
    trash = os.path.join(HOME, '.akron-trash')
    trash_real = os.path.realpath(trash)
    # Compare real locations on both sides (symlinked $HOME, '..'); the entry itself is not followed.
    p_real = os.path.join(os.path.realpath(os.path.dirname(p)), os.path.basename(p))
    inside_trash = p_real == trash_real or p_real.startswith(trash_real.rstrip('/') + '/')
    permanent = arg.get('permanent') is True
    if inside_trash or permanent:
        if not permanent:
            fail('This is already in the trash: deleting it is permanent and needs an explicit confirmation')
        if os.path.isdir(p) and not os.path.islink(p):
            shutil.rmtree(p)
        else:
            os.remove(p)
        print(json.dumps({'ok': True, 'path': p, 'trashed': False}))
        sys.exit(0)
    moved = ''
    try:
        os.makedirs(trash, exist_ok=True)
        stamp = time.strftime('%Y%m%d-%H%M%S')
        moved = os.path.join(trash, stamp + '-' + os.path.basename(p))
        k = 2
        while os.path.lexists(moved):
            moved = os.path.join(trash, stamp + '-' + str(k) + '-' + os.path.basename(p))
            k += 1
        try:
            os.rename(p, moved)
        except OSError:
            # Another device: copy first, delete the source only after the copy is complete.
            try:
                if os.path.isdir(p) and not os.path.islink(p):
                    shutil.copytree(p, moved, symlinks=True)
                else:
                    shutil.copy2(p, moved, follow_symlinks=False)
            except BaseException:
                if os.path.lexists(moved):
                    try:
                        shutil.rmtree(moved) if os.path.isdir(moved) and not os.path.islink(moved) else os.remove(moved)
                    except Exception:
                        pass
                raise
            try:
                shutil.rmtree(p) if os.path.isdir(p) and not os.path.islink(p) else os.remove(p)
            except Exception as e2:
                print(json.dumps({'ok': True, 'path': p, 'trashed': True, 'trashPath': moved, 'warning': 'Copied to the trash but the original could not be fully removed: ' + str(e2)}))
                sys.exit(0)
        print(json.dumps({'ok': True, 'path': p, 'trashed': True, 'trashPath': moved}))
    except SystemExit:
        raise
    except Exception as e:
        fail('Could not move to the trash: ' + str(e))
`;
  const payloadB64 = Buffer.from(JSON.stringify(payload || {}), 'utf8').toString('base64');
  let res = await runSshPy(profile, py, [op, payloadB64]);
  if (op === 'readTree' && res && !res.ok && /python3?\b.*(not found|No such file)|not found.*python3?/i.test(String(res.error || ''))) {
    try { res = await sftpReadTree(profile, payload.cwd); } catch (err) { res = { ok: false, error: err.message, nodes: [] }; }
  }
  if (op === 'readTree' && res && res.ok && Array.isArray(res.nodes)) {
    const tag = (nodes) => {
      for (const n of nodes) {
        if (!n.isDir) n.language = detectLanguage(n.path);
        else if (n.children) tag(n.children);
      }
    };
    tag(res.nodes);
  }
  if (op === 'readFile' && res && res.ok) res.language = detectLanguage(res.path);
  return res;
}

async function sshGitOp(profile, op, payload = {}) {
  const cwd = payload.cwd || '~';
  if (op === 'status') {
    const r = await execSsh(profile, `${remoteCd(cwd)} && git rev-parse --show-toplevel --show-prefix && git rev-parse --abbrev-ref HEAD && git status --porcelain=v1 -z`);
    if (!r.ok) return { ok: true, isRepo: false, staged: [], unstaged: [], untracked: [] };
    // First three lines: repo root, cwd prefix inside the repo (empty at the top), branch. Then NUL-separated entries.
    let rest = r.stdout;
    const head = [];
    for (let i = 0; i < 3; i++) {
      const nl = rest.indexOf('\n');
      if (nl < 0) { head.push(rest); rest = ''; } else { head.push(rest.slice(0, nl)); rest = rest.slice(nl + 1); }
    }
    const root = head[0] || cwd;
    const prefix = head[1] || '';
    const branch = head[2] || 'main';
    const cwdAbs = path.posix.join(root, prefix);
    const staged = [];
    const unstaged = [];
    const untracked = [];
    const entries = rest.split('\0');
    for (let i = 0; i < entries.length; i++) {
      const ent = entries[i];
      if (!ent || ent.length < 4) continue;
      const x = ent[0];
      const y = ent[1];
      const repoRel = ent.slice(3);
      // A rename or copy is followed by its original path as its own NUL field.
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++;
      const abs = path.posix.join(root, repoRel);
      // Relative to cwd, because the stage/unstage/discard commands run from cwd.
      const rel = path.posix.relative(cwdAbs, abs) || repoRel;
      if (x === '?' && y === '?') untracked.push({ relPath: rel, path: abs, status: 'U' });
      else {
        if (x && x !== ' ') staged.push({ relPath: rel, path: abs, status: x });
        if (y && y !== ' ') unstaged.push({ relPath: rel, path: abs, status: y });
      }
    }
    return { ok: true, isRepo: true, root, branch, staged, unstaged, untracked };
  }
  if (op === 'fileAtHead') {
    // status returns absolute remote paths, and the default cwd is '~': path.posix.relative('~', abs) resolved the
    // tilde against the LOCAL cwd and built a bogus ../ path, so `git show` failed and the whole file showed as
    // added (hunt 53). Run git in the file's own remote folder instead: `HEAD:./name` is relative to that folder.
    const p = String(payload.path || '');
    const absolute = p.startsWith('/') || p === '~' || p.startsWith('~/');
    const cmd = absolute
      ? `${remoteCd(path.posix.dirname(p))} && git show ${shQuote('HEAD:./' + path.posix.basename(p))}`
      : `${remoteCd(cwd)} && git show ${shQuote('HEAD:' + (p.startsWith('../') ? '' : './') + p)}`;
    const r = await execSsh(profile, cmd);
    if (r.ok) return { ok: true, content: r.stdout, existsAtHead: true };
    const err = String(r.stderr || r.stdout || '').trim();
    // A file git has never seen (untracked, or added since HEAD) is really "empty at HEAD"; anything else is an error.
    if (/exists on disk, but not in|does not exist in 'HEAD'|not in 'HEAD'|is in the index, but not at stage|Path '.*' does not exist/i.test(err)) {
      return { ok: true, content: '', existsAtHead: false };
    }
    return { ok: false, content: '', error: err || 'git show failed' };
  }
  if (op === 'stage') {
    const files = (payload.files || []).map(shQuote).join(' ');
    const r = await execSsh(profile, `${remoteCd(cwd)} && git add -- ${files}`);
    return { ok: r.ok, status: await sshGitOp(profile, 'status', { cwd }), error: r.stderr };
  }
  if (op === 'unstage') {
    const files = (payload.files || []).map(shQuote).join(' ');
    const r = await execSsh(profile, `${remoteCd(cwd)} && git reset HEAD -- ${files}`);
    return { ok: r.ok, status: await sshGitOp(profile, 'status', { cwd }), error: r.stderr };
  }
  if (op === 'discard') {
    const files = (payload.files || []).map(shQuote).join(' ');
    const r = await execSsh(profile, `${remoteCd(cwd)} && git checkout -- ${files}`);
    return { ok: r.ok, status: await sshGitOp(profile, 'status', { cwd }), error: r.stderr };
  }
  if (op === 'commit') {
    const r = await execSsh(profile, `${remoteCd(cwd)} && git commit -m ${shQuote(payload.message || '')}`);
    return { ok: r.ok, status: await sshGitOp(profile, 'status', { cwd }), error: r.stderr };
  }
  if (op === 'branches') {
    const r = await execSsh(profile, `${remoteCd(cwd)} && git branch ${shQuote('--format=%(HEAD)|%(refname:short)')}`);
    if (!r.ok) return { ok: false, branches: [] };
    const branches = [];
    let current = '';
    for (const ln of r.stdout.split(/\r?\n/)) {
      const [h, name] = ln.split('|');
      if (!name) continue;
      if (h === '*') current = name;
      branches.push({ name, current: h === '*' });
    }
    return { ok: true, current, branches };
  }
  if (op === 'checkout') {
    const branch = String(payload.branch || '');
    // A leading '-' would be read as a git option (e.g. -f discards local changes).
    if (!branch.trim() || branch.startsWith('-') || /[\r\n\0]/.test(branch)) {
      return { ok: false, error: 'Invalid branch name: ' + branch.slice(0, 80) };
    }
    const flag = payload.createNew ? '-b ' : '';
    const r = await execSsh(profile, `${remoteCd(cwd)} && git check-ref-format --branch ${shQuote(branch)} >/dev/null && git checkout ${flag}${shQuote(branch)} --`);
    return { ...(await sshGitOp(profile, 'branches', { cwd })), ok: r.ok, error: r.stderr };
  }
  return { ok: false, error: 'Unsupported SSH git op: ' + op };
}

// Route IDE FS / Search / Git to active Remote or SSH environment
async function dispatchIde(group, op, payload = {}) {
  const act = getActive();
  if (act.kind === 'remote') {
    const prof = resolveProfile('remote', act.id);
    if (!prof) return { ok: false, error: 'Remote profile missing' };
    const effective = { ...payload, cwd: payload.cwd || act.cwd || prof.remoteCwd };
    return remoteFetch(prof, 'POST', `/v1/env/${group}`, { op, ...effective });
  }
  if (act.kind === 'ssh') {
    const prof = resolveProfile('ssh', act.id);
    if (!prof) return { ok: false, error: 'SSH profile missing' };
    const effective = { ...payload, cwd: payload.cwd || act.cwd || prof.remoteCwd || '~' };
    if (group === 'fs') return sshFsOp(prof, op, effective);
    if (group === 'git') return sshGitOp(prof, op, effective);
    if (group === 'search') {
      const py = `
import os, sys, json, re, base64, fnmatch
arg = json.loads(base64.b64decode(sys.argv[1]).decode('utf-8'))
root = os.path.abspath(os.path.expanduser(arg.get('cwd') or '~'))
q = arg.get('query') or ''
flags = 0 if arg.get('caseSensitive') else re.I
try:
    rx = re.compile(q if arg.get('isRegex') else re.escape(q), flags)
except re.error as e:
    print(json.dumps({'ok': False, 'error': 'bad regular expression: ' + str(e), 'matches': []}))
    sys.exit(0)
def globs(g):
    m = re.search(r'\\{([^{}]*)\\}', g)
    if not m: return [g]
    return [x for part in m.group(1).split(',') for x in globs(g[:m.start()] + part + g[m.end():])]
pats = [g[3:] if g.startswith('**/') else g for g in globs(arg.get('glob') or '') if g]
def wanted(fp):
    rel = os.path.relpath(fp, root).replace(os.sep, '/')
    return not pats or any(fnmatch.fnmatch(rel if '/' in g else os.path.basename(fp), g) for g in pats)
one = os.path.isfile(root)
walk = [(os.path.dirname(root), [], [os.path.basename(root)])] if one else os.walk(root)
if one:
    root = os.path.dirname(root)
matches = []
IGNORE = {'.git','node_modules','dist','release','build'}
for dp, dn, fn in walk:
    dn[:] = [d for d in dn if d not in IGNORE]
    for f in fn:
        fp = os.path.join(dp, f)
        if not wanted(fp): continue
        try:
            raw = open(fp, 'rb').read(1024*1024)
            if b'\\x00' in raw[:4096]: continue
            lines = raw.decode('utf-8', 'replace').split('\\n')
            for idx, ln in enumerate(lines, 1):
                m = rx.search(ln)
                if m:
                    matches.append({'file': fp, 'relPath': os.path.relpath(fp, root).replace(os.sep, '/'), 'line': idx, 'column': m.start()+1, 'text': ln[:300]})
                    if len(matches) >= 400: break
        except Exception: pass
    if len(matches) >= 400: break
print(json.dumps({'ok': True, 'engine': 'ssh-py', 'matches': matches, 'truncated': len(matches) >= 400}))
`;
      return runSshPy(prof, py, [Buffer.from(JSON.stringify(effective), 'utf8').toString('base64')]);
    }
  }
  return { ok: false, error: 'Not in remote environment' };
}

/** Why a remote file must not be edited as text, or '' when it is safe. */
function editBlockReason(r) {
  if (r && r.tooLarge) return 'remote file is too large to edit safely (nothing was changed)';
  if (r && r.binary) return 'remote file is binary and cannot be edited as text (nothing was changed)';
  if (r && r.invalidUtf8) return 'remote file is not valid UTF-8; editing it would corrupt it (nothing was changed)';
  return '';
}

// `signal` (hunt 44): Stop or the tool deadline aborts the remote request / kills the SSH command.
/** The Bash tool's timeout is in milliseconds, but models often send seconds: under 1000 is read as seconds, as in the local Bash. */
function remoteTimeoutMs(t) {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return 120000;
  return Math.min(Math.max(Math.round(n < 1000 ? n * 1000 : n), 1000), 600000);
}

async function runActiveTool(name, args = {}, { signal = null } = {}) {
  if (signal && signal.aborted) throw new Error('aborted');
  const act = getActive();
  if (act.kind === 'remote') {
    const prof = resolveProfile('remote', act.id);
    if (!prof) return 'Error: Remote server profile not found.';
    const res = await remoteFetch(prof, 'POST', '/v1/env/tool', {
      name,
      args: { ...args, cwd: args.cwd || act.cwd || prof.remoteCwd },
    }, { signal });
    return res.result;
  }
  if (act.kind === 'ssh') {
    const prof = resolveProfile('ssh', act.id);
    if (!prof) return 'Error: SSH profile not found.';
    const cwd = args.cwd || act.cwd || prof.remoteCwd || '~';
    if (name === 'bash') {
      const r = await execSsh(prof, `${remoteCd(cwd)} && { ${args.command}\n}`, { timeoutMs: remoteTimeoutMs(args.timeout), signal });
      if (r && r.aborted) throw new Error('aborted');
      const out = (r.stdout + (r.stderr ? '\n' + r.stderr : '')).trim();
      // The exit code is part of the answer: "tests failed" was only visible when
      // the command printed nothing.
      return (out || (r.ok ? '(no output)' : '')) + (r.ok ? '' : `${out ? '\n' : ''}[exit code ${r.code}]`);
    }
    if (name === 'read_file') {
      const p = args.path || args.file_path || '';
      const target = path.posix.isAbsolute(p) || p.startsWith('~') ? p : path.posix.join(cwd, p);
      const r = await sshFsOp(prof, 'readFile', { path: target });
      if (!r.ok) return 'Error: ' + r.error;
      // Not an empty file: said so, or the model takes it for one and writes over it.
      if (r.tooLarge) return `Error: ${r.path} is ${r.size} bytes, too large to read whole; read a part with bash (sed -n '1,200p').`;
      if (r.binary) return `Error: ${r.path} is a binary file (${r.size} bytes).`;
      return require('./tools/fs-helpers').formatNumbered(r.content, r.path, args.offset, args.limit, '(empty file)');
    }
    if (name === 'write_file') {
      const p = args.path || args.file_path || '';
      const target = path.posix.isAbsolute(p) || p.startsWith('~') ? p : path.posix.join(cwd, p);
      const r = await sshFsOp(prof, 'writeFile', { path: target, content: args.content || '' });
      return r.ok ? `Wrote ${r.size} bytes to ${r.path} (SSH)` : 'Error: ' + r.error;
    }
    if (name === 'edit_file') {
      const p = args.path || args.file_path || '';
      const target = path.posix.isAbsolute(p) || p.startsWith('~') ? p : path.posix.join(cwd, p);
      const cur = await sshFsOp(prof, 'readFile', { path: target });
      if (!cur.ok) return 'Error: ' + cur.error;
      const unsafe = editBlockReason(cur);
      if (unsafe) return 'Error: ' + unsafe;
      if (!String(args.old_string || '')) return 'Error: old_string must not be empty';
      const raw = String(cur.content || '');
      if (!raw.includes(String(args.old_string || ''))) return 'Error: old_string not found in remote file';
      const hits = raw.split(String(args.old_string)).length - 1;
      if (hits > 1 && !args.replace_all) return `Error: old_string occurs ${hits} times in the remote file; include more of the surrounding lines, or set replace_all (nothing was changed)`;
      const next = raw.split(String(args.old_string)).join(String(args.new_string || '')); // never String.replace: "$&" or "$$" in the new text is text
      const w = await sshFsOp(prof, 'writeFile', { path: target, content: next });
      return w.ok ? `Edited ${w.path} (SSH)` : 'Error: ' + w.error;
    }
    if (name === 'grep') {
      // The pattern is a regular expression, as in the local Grep; `path` may be a folder or one file.
      const p = String(args.path || args.file_path || '');
      const where = !p ? cwd : (path.posix.isAbsolute(p) || p.startsWith('~') ? p : path.posix.join(cwd, p));
      const r = await dispatchIde('search', 'search', { cwd: where, query: args.pattern, isRegex: true, caseSensitive: !(args['-i'] || args.case_insensitive || args.ignoreCase), glob: args.glob ? String(args.glob) : '' });
      if (!r.ok) return 'Error: ' + r.error;
      const found = r.matches || [];
      const files = [...new Set(found.map((m) => m.relPath))];
      let lines = found.map((m) => `${m.relPath}:${m.line}:${m.text}`);
      if (args.output_mode === 'files_with_matches') lines = files;
      else if (args.output_mode === 'count') lines = files.map((f) => `${f}:${found.filter((m) => m.relPath === f).length}`);
      return lines.join('\n') + (r.truncated ? `\n…[only the first ${found.length} matches: narrow the pattern, path or glob]` : '') || '(no matches)';
    }
    if (name === 'multi_edit') {
      const p = args.path || args.file_path || '';
      const target = path.posix.isAbsolute(p) || p.startsWith('~') ? p : path.posix.join(cwd, p);
      const cur = await sshFsOp(prof, 'readFile', { path: target });
      if (!cur.ok) return 'Error: ' + cur.error;
      const unsafe = editBlockReason(cur);
      if (unsafe) return 'Error: ' + unsafe;
      let next = String(cur.content || '');
      for (const [i, ed] of (Array.isArray(args.edits) ? args.edits : []).entries()) {
        const from = String((ed && ed.old_string) || '');
        if (!from) return `Error: edit ${i + 1}: old_string must not be empty (no changes written)`;
        if (!next.includes(from)) return `Error: edit ${i + 1}: old_string not found in remote file (no changes written)`;
        const hits = next.split(from).length - 1;
        if (hits > 1 && !ed.replace_all) return `Error: edit ${i + 1}: old_string occurs ${hits} times in the remote file; include more of the surrounding lines, or set replace_all (no changes written)`;
        next = next.split(from).join(String(ed.new_string || ''));
      }
      const w = await sshFsOp(prof, 'writeFile', { path: target, content: next });
      return w.ok ? `Edited ${w.path} (SSH, ${(args.edits || []).length} edits)` : 'Error: ' + w.error;
    }
    if (name === 'glob') {
      // find(1) -path: '*' also matches '/', so '**/' collapses to '*'.
      const pat = String(args.pattern || '').trim();
      const base = args.path ? (path.posix.isAbsolute(args.path) || String(args.path).startsWith('~') ? args.path : path.posix.join(cwd, args.path)) : cwd;
      const filt = pat ? `-path ${shQuote('./' + pat.replace(/^\.\//, '').replace(/\*\*\//g, '*').replace(/\*\*/g, '*'))}` : '';
      const r = await execSsh(prof, `${remoteCd(base)} && find . -maxdepth 12 -not -path '*/.git/*' -not -path '*/node_modules/*' ${filt} -print 2>/dev/null | head -500`, { signal });
      return r.stdout.trim() || '(no matches)';
    }
  }
  return 'Error: Unsupported remote tool ' + name;
}

let hostToggleChain = Promise.resolve();
// Toggles run one at a time: two at once used to leave an orphan listener behind.
function toggleHostServer(enabled, opts = {}) {
  const run = hostToggleChain.then(() => toggleHostServerNow(enabled, opts));
  hostToggleChain = run.catch(() => {});
  return run;
}

async function safeStop(inst) {
  if (!inst) return;
  try { await inst.stop(); } catch (_) {}
}

// The toggle waits seconds (stop, then start) between reading the config and writing it: a profile saved or
// an environment activated meanwhile was overwritten by the stale copy (hunt 53). Re-read right before writing
// and change only the host server's own field.
function saveHostServerConfig(hostServer) {
  const fresh = readRawConfig();
  fresh.hostServer = hostServer;
  writeRawConfig(fresh);
}

async function toggleHostServerNow(enabled, opts = {}) {
  const cfg = readRawConfig();
  const port = Number(opts.port || (cfg.hostServer && cfg.hostServer.port) || DEFAULT_HOST_PORT);
  if (!enabled) {
    const old = hostServerInstance;
    hostServerInstance = null;
    lastHostServerInfo = null;
    await safeStop(old);
    saveHostServerConfig({ enabled: false, port });
    return { ok: true, running: false, state: getState() };
  }
  let token = secretstore.get(hostTokenKey());
  if (!token || opts.rotateToken) {
    token = crypto.randomBytes(24).toString('hex');
    secretstore.set(hostTokenKey(), token);
  }
  const old = hostServerInstance;
  if (old) {
    hostServerInstance = null;
    lastHostServerInfo = null;
    await safeStop(old);
  }
  const { createRemoteServer } = require('./remote-server');
  const next = createRemoteServer({
    port,
    host: opts.host || '127.0.0.1',
    token,
    workspaceRoot: opts.workspaceRoot || os.homedir(),
  });
  let info;
  try {
    info = await next.start();
  } catch (err) {
    // The new server never started: do not keep it, and do not claim anything is running.
    await safeStop(next);
    saveHostServerConfig({ enabled: false, port });
    return { ok: false, running: false, error: err && err.message ? err.message : String(err), state: getState() };
  }
  hostServerInstance = next;
  lastHostServerInfo = info;
  saveHostServerConfig({ enabled: true, port: info.port });
  return { ok: true, running: true, url: info.url, token: info.token, state: getState() };
}

function getHostServerToken() {
  return secretstore.get(hostTokenKey()) || '';
}

module.exports = {
  _remoteTimeoutMs: remoteTimeoutMs,
  getState,
  getStateReady,
  getActive,
  setActive,
  isRemoteActive,
  resolveProfile,
  parseSshConfig,
  discoverSshConfigHosts,
  saveSshProfile,
  deleteSshProfile,
  saveRemoteProfile,
  deleteRemoteProfile,
  saveContainerProfile,
  deleteContainerProfile,
  testSsh,
  execSsh,
  openSshShell,
  trustHostKey,
  sshListDir,
  closeSshPool,
  sshFsOpForTest: sshFsOp,
  _internal: { execOnConn, touchPoolEntry, sshPool, editBlockReason, remoteCd, sshGitOp },
  testRemote,
  remoteFetch,
  getRemoteWsUrl,
  dispatchIde,
  runActiveTool,
  toggleHostServer,
  getHostServerToken,
};
