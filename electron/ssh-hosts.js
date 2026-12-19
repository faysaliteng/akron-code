'use strict';
/**
 * SSH / VPS host config validation and known_hosts verification.
 *
 * Transport: the `ssh2` package (already a dependency, used by environments.js)
 * rather than the system `ssh` binary with ControlMaster. ssh2 runs the same on
 * macOS, Windows and Linux (Windows OpenSSH has no ControlMaster support), keeps
 * one connection per host open in-process (environments.js pools them, which
 * gives the same "one handshake, many commands" benefit as ControlMaster), and
 * gives SFTP for the remote directory browser and file read/write.
 *
 * ssh2 accepts every host key unless a `hostVerifier` is set, so this module
 * supplies the verifier: it checks ~/.ssh/known_hosts the way OpenSSH does with
 * StrictHostKeyChecking=yes. An unknown host is refused with HOST_KEY_UNKNOWN and
 * its SHA256 fingerprint; only after the user confirms that fingerprint in the
 * UI is the key appended to known_hosts. A changed key (HOST_KEY_MISMATCH) or a
 * @revoked key is always refused; the app never offers to overwrite it.
 *
 * Passwords are never stored. Auth is ssh-agent or a private-key path; only the
 * path is saved.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const AUTH_METHODS = ['agent', 'key'];
const SECRET_FIELDS = ['password', 'passphrase', 'secret', 'token', 'privateKey', 'privateKeyData'];
const PROFILE_FIELDS = ['id', 'name', 'host', 'port', 'username', 'authMethod', 'identityFile', 'remoteCwd'];

// Hostname, IPv4, or IPv6 (optionally in brackets). No whitespace, no leading '-'
// (an argument starting with '-' could be read as an ssh option somewhere).
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,252})|\[?[0-9A-Fa-f:.]+(?:%[A-Za-z0-9]+)?\]?)$/;
const USER_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}$/;
// Hunt 57: the key types OpenSSH writes to known_hosts. A key type is one field of the line, so anything
// else (whitespace, a "@cert-authority" marker, a second line) can never be written through it.
const HOST_KEY_TYPES = [
  'ssh-ed25519', 'ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521',
  'sk-ssh-ed25519@openssh.com', 'sk-ecdsa-sha2-nistp256@openssh.com',
  'ssh-ed25519-cert-v01@openssh.com', 'ssh-rsa-cert-v01@openssh.com', 'ssh-dss-cert-v01@openssh.com',
  'ecdsa-sha2-nistp256-cert-v01@openssh.com', 'ecdsa-sha2-nistp384-cert-v01@openssh.com', 'ecdsa-sha2-nistp521-cert-v01@openssh.com',
  'sk-ssh-ed25519-cert-v01@openssh.com', 'sk-ecdsa-sha2-nistp256-cert-v01@openssh.com',
];
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}=?$/;

/**
 * Hunt 57: every field of a host-key entry the renderer hands over is checked before it can reach
 * known_hosts: the host against HOST_RE (no whitespace, control characters or leading "-"), the port
 * range, the key type against HOST_KEY_TYPES, the key as base64 and the fingerprint as "SHA256:...".
 * Returns { ok, error, entry } with the normalised entry.
 */
function validateHostKeyEntry(input) {
  const src = input && typeof input === 'object' ? input : {};
  const bad = (error) => ({ ok: false, error, entry: null });
  let host = String(src.host || '').trim();
  if (/^\[.*\]$/.test(host)) host = host.slice(1, -1);
  if (!host) return bad('Host is required.');
  // eslint-disable-next-line no-control-regex
  if (/[\s\x00-\x1f\x7f]/.test(host) || host.startsWith('-') || host.length > 253 || !HOST_RE.test(host)) return bad('Host must be a hostname or IP address.');
  const port = src.port == null || src.port === '' ? 22 : Number(src.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return bad('Port must be a whole number from 1 to 65535.');
  const keyType = String(src.keyType || '').trim();
  if (!HOST_KEY_TYPES.includes(keyType)) return bad('Unknown host key type.');
  const keyB64 = String(src.keyB64 || '').trim();
  if (!keyB64 || keyB64.length > 16384 || !BASE64_RE.test(keyB64)) return bad('Host key is not valid base64.');
  if (keyTypeFromBlob(keyB64) !== keyType) return bad('Host key type does not match the key.');
  const fingerprint = String(src.fingerprint || '').trim();
  if (fingerprint && !FINGERPRINT_RE.test(fingerprint)) return bad('Fingerprint has an unexpected form.');
  return { ok: true, error: '', entry: { host, port, keyType, keyB64, fingerprint } };
}

function expandHome(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
  return s;
}

/**
 * Validate and normalise an "Add SSH / VPS Host" form. Password-type fields are
 * dropped (never returned in `profile`) and reported in `droppedSecrets`.
 */
function validateHostConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const errors = [];
  const warnings = [];
  const droppedSecrets = SECRET_FIELDS.filter((k) => src[k] != null && String(src[k]) !== '');
  if (droppedSecrets.length) {
    warnings.push('Passwords and passphrases are never saved. Use ssh-agent, or a key file (load a passphrase-protected key into ssh-agent first).');
  }

  let host = String(src.host || '').trim();
  if (/^\[.*\]$/.test(host)) host = host.slice(1, -1);
  if (!host) errors.push('Host is required.');
  else if (host.startsWith('-') || /\s/.test(host) || !HOST_RE.test(host)) errors.push('Host must be a hostname or IP address.');

  const portRaw = src.port == null || src.port === '' ? 22 : src.port;
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('Port must be a whole number from 1 to 65535.');

  const username = String(src.username || src.user || '').trim();
  if (!username) errors.push('User is required.');
  else if (!USER_RE.test(username)) errors.push('User may contain letters, digits, ".", "_", "-" and "@", and cannot start with "-".');

  const identityFile = String(src.identityFile || src.keyPath || '').trim();
  let authMethod = String(src.authMethod || (identityFile ? 'key' : 'agent')).trim();
  if (!AUTH_METHODS.includes(authMethod)) {
    errors.push('Auth must be "agent" (ssh-agent) or "key" (private-key file).');
    authMethod = 'agent';
  }
  if (authMethod === 'key') {
    if (!identityFile) errors.push('Choose the private-key file.');
    else if (/\.pub$/i.test(identityFile)) errors.push('Choose the private key, not the .pub public key.');
    else if (/^-----BEGIN/.test(identityFile)) errors.push('Enter the path to the key file, not the key itself.');
  }

  const remoteCwd = String(src.remoteCwd || '').trim();
  if (remoteCwd && /[\0\n\r]/.test(remoteCwd)) errors.push('Workspace path has invalid characters.');

  const profile = {
    ...(src.id ? { id: String(src.id).trim() } : {}),
    name: String(src.name || '').trim() || (username && host ? `${username}@${host}` : host),
    host,
    port: Number.isInteger(port) ? port : 22,
    username,
    authMethod,
    identityFile: authMethod === 'key' ? identityFile : '',
    remoteCwd,
  };
  return { ok: errors.length === 0, errors, warnings, droppedSecrets, profile };
}

/** Only the whitelisted, non-secret fields; used before anything is written to disk. */
function sanitizeProfileForDisk(p) {
  const out = {};
  if (!p || typeof p !== 'object') return out;
  for (const k of PROFILE_FIELDS) if (p[k] !== undefined) out[k] = p[k];
  if (p.source) out.source = p.source;
  return out;
}

// ---------------- known_hosts ----------------

function knownHostsPath() {
  if (process.env.AUTOBOT_KNOWN_HOSTS_FILE) return process.env.AUTOBOT_KNOWN_HOSTS_FILE;
  return path.join(os.homedir(), '.ssh', 'known_hosts');
}

/** The name OpenSSH writes in known_hosts: "host" on port 22, "[host]:port" otherwise. */
function hostPatternFor(host, port) {
  const h = String(host || '').trim().toLowerCase();
  const p = Number(port) || 22;
  return p === 22 ? h : `[${h}]:${p}`;
}

function parseKnownHosts(text) {
  const entries = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    let marker = '';
    if (parts[0] && parts[0].startsWith('@')) marker = parts.shift();
    if (parts.length < 3) continue;
    entries.push({
      line: i + 1,
      marker,
      hosts: parts[0],
      keyType: parts[1],
      keyB64: parts[2],
      hashed: parts[0].startsWith('|1|'),
    });
  }
  return entries;
}

function globToRegExp(glob) {
  const esc = String(glob).replace(/[.+^${}()|\\]/g, '\\$&').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  return new RegExp('^' + esc.replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
}

function hashedMatches(hashedField, target) {
  const m = /^\|1\|([^|]+)\|([^|]+)$/.exec(hashedField);
  if (!m) return false;
  try {
    const salt = Buffer.from(m[1], 'base64');
    const want = Buffer.from(m[2], 'base64');
    const got = crypto.createHmac('sha1', salt).update(target).digest();
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch (_) {
    return false;
  }
}

/** Does a known_hosts host field (comma list, wildcards, !negation, or |1| hash) cover host:port? */
function hostFieldMatches(field, host, port) {
  const target = hostPatternFor(host, port);
  if (String(field).startsWith('|1|')) return hashedMatches(field, target);
  let positive = false;
  for (const raw of String(field).split(',')) {
    const pat = raw.trim();
    if (!pat) continue;
    const neg = pat.startsWith('!');
    const p = neg ? pat.slice(1) : pat;
    if (globToRegExp(p).test(target)) {
      if (neg) return false;
      positive = true;
    }
  }
  return positive;
}

function keyTypeFromBlob(blob) {
  try {
    const b = Buffer.isBuffer(blob) ? blob : Buffer.from(String(blob), 'base64');
    const len = b.readUInt32BE(0);
    if (len <= 0 || len > 64 || 4 + len > b.length) return '';
    return b.slice(4, 4 + len).toString('ascii');
  } catch (_) {
    return '';
  }
}

/** OpenSSH-style fingerprint: "SHA256:" + unpadded base64 of sha256(key blob). */
function fingerprintSha256(blob) {
  const b = Buffer.isBuffer(blob) ? blob : Buffer.from(String(blob), 'base64');
  return 'SHA256:' + crypto.createHash('sha256').update(b).digest('base64').replace(/=+$/, '');
}

/**
 * Check a presented host key against known_hosts text.
 * status: 'match' | 'unknown' | 'mismatch' | 'revoked'
 * knownTypes: key types already recorded for this host (to prefer them, and to warn).
 */
function checkHostKey({ host, port, keyType, keyB64 }, knownHostsText) {
  const entries = parseKnownHosts(knownHostsText).filter((e) => hostFieldMatches(e.hosts, host, port));
  const sameKey = (e) => e.keyB64 === keyB64;
  if (entries.some((e) => e.marker === '@revoked' && sameKey(e))) return { status: 'revoked', knownTypes: [] };
  const plain = entries.filter((e) => !e.marker);
  const knownTypes = [...new Set(plain.map((e) => e.keyType))];
  const hit = plain.find((e) => e.keyType === keyType && sameKey(e));
  if (hit) return { status: 'match', line: hit.line, knownTypes };
  const changed = plain.find((e) => e.keyType === keyType && !sameKey(e));
  if (changed) return { status: 'mismatch', line: changed.line, knownTypes };
  return { status: 'unknown', knownTypes };
}

function readKnownHosts(file) {
  try { return fs.readFileSync(file || knownHostsPath(), 'utf8'); } catch (_) { return ''; }
}

/** Key types known for this host, in a form ssh2's `algorithms.serverHostKey` accepts. */
function preferredHostKeyAlgorithms(host, port, file) {
  const types = checkHostKey({ host, port, keyType: '', keyB64: '' }, readKnownHosts(file)).knownTypes;
  const out = [];
  for (const t of types) {
    if (t === 'ssh-rsa') out.push('rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa');
    else out.push(t);
  }
  return [...new Set(out)];
}

/**
 * Append a user-confirmed key. Refuses when the host already has a different key
 * of the same type (that is a changed key and must be fixed by hand), and when
 * the fingerprint the user saw does not match the key being written.
 */
function appendKnownHost(input, file) {
  const fp = file || knownHostsPath();
  if (!input || !input.host || !input.keyType || !input.keyB64) return { ok: false, error: 'Missing host key details.' };
  // Hunt 57: a host with a space or newline (or a made-up key type) used to be written as given, which let a
  // page script append its own "@cert-authority" line. Every field is validated first.
  const v = validateHostKeyEntry(input);
  if (!v.ok) return { ok: false, error: v.error };
  const { host, port, keyType, keyB64, fingerprint } = v.entry;
  if (fingerprint && fingerprintSha256(keyB64) !== fingerprint) return { ok: false, error: 'Fingerprint does not match the key; not trusted.' };
  const existing = readKnownHosts(fp);
  const chk = checkHostKey({ host, port, keyType, keyB64 }, existing);
  if (chk.status === 'match') return { ok: true, already: true, file: fp };
  if (chk.status === 'mismatch' || chk.status === 'revoked') {
    return { ok: false, error: `known_hosts already has a different ${keyType} key for ${hostPatternFor(host, port)} (line ${chk.line || '?'}). Not overwriting.` };
  }
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(fp, `${prefix}${hostPatternFor(host, port)} ${keyType} ${keyB64}\n`, { mode: 0o600 });
  return { ok: true, file: fp };
}

class HostKeyError extends Error {
  constructor(code, message, hostKey) {
    super(message);
    this.code = code;
    this.hostKey = hostKey;
  }
}

/**
 * Build an ssh2 hostVerifier for host:port. `verifier(key)` returns true only on
 * a known_hosts match; `error()` then explains a refusal as a HostKeyError.
 */
function createHostVerifier({ host, port, file }) {
  let outcome = null;
  const verifier = (key) => {
    const blob = Buffer.isBuffer(key) ? key : Buffer.from(String(key || ''), 'hex');
    const keyType = keyTypeFromBlob(blob);
    const keyB64 = blob.toString('base64');
    const hostKey = { host, port: Number(port) || 22, keyType, keyB64, fingerprint: fingerprintSha256(blob), knownHostsFile: file || knownHostsPath() };
    const res = checkHostKey(hostKey, readKnownHosts(file));
    outcome = { ...res, hostKey: { ...hostKey, knownTypes: res.knownTypes } };
    return res.status === 'match';
  };
  const error = () => {
    if (!outcome || outcome.status === 'match') return null;
    const hk = outcome.hostKey;
    const name = hostPatternFor(hk.host, hk.port);
    if (outcome.status === 'unknown') {
      return new HostKeyError('HOST_KEY_UNKNOWN', `The authenticity of host ${name} can't be established. ${hk.keyType} key fingerprint is ${hk.fingerprint}. Confirm it to connect.`, hk);
    }
    if (outcome.status === 'revoked') {
      return new HostKeyError('HOST_KEY_REVOKED', `The ${hk.keyType} host key for ${name} is marked @revoked in known_hosts. Connection refused.`, hk);
    }
    return new HostKeyError('HOST_KEY_MISMATCH', `REMOTE HOST IDENTIFICATION HAS CHANGED for ${name}: the server sent ${hk.fingerprint}, which is not the key in ${hk.knownHostsFile} (line ${outcome.line}). Connection refused. If the change is expected, remove the old key with: ssh-keygen -R "${name}"`, hk);
  };
  return { verifier, error, outcome: () => outcome };
}

module.exports = {
  AUTH_METHODS,
  SECRET_FIELDS,
  validateHostConfig,
  sanitizeProfileForDisk,
  expandHome,
  knownHostsPath,
  hostPatternFor,
  parseKnownHosts,
  hostFieldMatches,
  keyTypeFromBlob,
  fingerprintSha256,
  checkHostKey,
  readKnownHosts,
  preferredHostKeyAlgorithms,
  HOST_KEY_TYPES,
  validateHostKeyEntry,
  appendKnownHost,
  createHostVerifier,
  HostKeyError,
};
