'use strict';
// Akron Server: its identity, its access token and its key vault (roadmap Phase 7, part 3).
//
// Files, all under <dataDir>/server/ (0700 folder, 0600 files):
//   identity.json   the server's X25519 key pair; the private half encrypted at rest
//   token           the remote access token when none is given in AKRON_REMOTE_TOKEN (kept across restarts)
//   vault.key       the at-rest key, only when neither AKRON_SERVER_VAULT_KEY nor
//                   AKRON_SERVER_VAULT_KEY_FILE (a Docker secret) supplies one
//   vault.json      provider keys and push channels the app sent, each encrypted at rest
//   nonces.json     transfer ids already used (a captured transfer cannot be replayed)
//
// The app seals a transfer to identity.publicKey (fingerprint shown at pairing). Nothing here is ever
// logged: list() returns names and endpoints only, never a key.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cc = require('./cloud-crypto');

const TRANSFER_MAX_AGE_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 50;
const MAX_NONCES = 500;

function serverDir(dataDir) { return path.join(String(dataDir), 'server'); }

function writePrivate(fp, text) {
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const tmp = `${fp}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
  try { fs.chmodSync(fp, 0o600); } catch (_) {}
}

function readJson(fp, fallback) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (_) { return fallback; }
}

function parseKey(raw) {
  const s = String(raw || '').trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, 'hex');
  const b = Buffer.from(s, 'base64');
  return b.length === 32 ? b : null;
}

/** The persistent remote token: the configured one, else the saved one, else a new one saved 0600. */
function loadOrCreateToken(dataDir, configured = '') {
  const given = String(configured || '').trim();
  if (given) return given;
  const fp = path.join(serverDir(dataDir), 'token');
  try {
    const saved = fs.readFileSync(fp, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch (_) {}
  const tok = crypto.randomBytes(32).toString('hex');
  writePrivate(fp, tok + '\n');
  return tok;
}

function createVault({ dataDir, env = process.env, now = () => Date.now() } = {}) {
  if (!dataDir) throw new Error('createVault needs a dataDir');
  const dir = serverDir(dataDir);
  const files = {
    identity: path.join(dir, 'identity.json'),
    key: path.join(dir, 'vault.key'),
    vault: path.join(dir, 'vault.json'),
    nonces: path.join(dir, 'nonces.json'),
  };
  let atRestKey = null;

  function restKey() {
    if (atRestKey) return atRestKey;
    let k = parseKey(env.AKRON_SERVER_VAULT_KEY);
    // Hunt 58: a key that is set but does not parse used to be ignored, and a vault.key was made
    // beside the vault while the operator believed the key was external. Refuse it, as for _KEY_FILE.
    if (!k && String(env.AKRON_SERVER_VAULT_KEY || '').trim()) {
      throw new Error('AKRON_SERVER_VAULT_KEY does not hold a 32-byte key (64 hex characters or 32 bytes in base64)');
    }
    if (!k && env.AKRON_SERVER_VAULT_KEY_FILE) {
      try { k = parseKey(fs.readFileSync(env.AKRON_SERVER_VAULT_KEY_FILE, 'utf8')); } catch (_) { k = null; }
      if (!k) throw new Error('AKRON_SERVER_VAULT_KEY_FILE does not hold a 32-byte key (64 hex characters)');
    }
    if (!k) {
      try { k = parseKey(fs.readFileSync(files.key, 'utf8')); } catch (_) { k = null; }
    }
    if (!k) {
      k = crypto.randomBytes(32);
      writePrivate(files.key, k.toString('hex') + '\n');
    }
    atRestKey = k;
    return k;
  }

  function identity() {
    const saved = readJson(files.identity, null);
    if (saved && saved.publicKey && saved.privateKeyEnc) {
      return { publicKey: saved.publicKey, privateKey: cc.decryptWith(restKey(), saved.privateKeyEnc, 'identity'), createdAt: saved.createdAt };
    }
    const kp = cc.generateKeyPair();
    const rec = { v: 1, publicKey: kp.publicKey, privateKeyEnc: cc.encryptWith(restKey(), kp.privateKey, 'identity'), createdAt: now() };
    writePrivate(files.identity, JSON.stringify(rec, null, 2));
    return { publicKey: kp.publicKey, privateKey: kp.privateKey, createdAt: rec.createdAt };
  }

  function publicInfo() {
    const id = identity();
    return { publicKey: id.publicKey, fingerprint: cc.fingerprint(id.publicKey), createdAt: id.createdAt };
  }

  function loadVault() {
    const v = readJson(files.vault, null);
    return v && v.entries && typeof v.entries === 'object' ? v : { v: 1, entries: {} };
  }
  function saveVault(v) { writePrivate(files.vault, JSON.stringify(v, null, 2)); }

  function useNonce(nonce) {
    const n = String(nonce || '');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(n)) throw new Error('the transfer has no valid id');
    const list = readJson(files.nonces, []);
    const arr = Array.isArray(list) ? list : [];
    if (arr.includes(n)) throw new Error('this transfer was already used');
    arr.push(n);
    writePrivate(files.nonces, JSON.stringify(arr.slice(-MAX_NONCES)));
  }

  function cleanItem(raw) {
    const it = raw && typeof raw === 'object' ? raw : {};
    const kind = it.kind === 'push' ? 'push' : 'provider';
    const id = String(it.id || '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 64) || (kind + '_' + crypto.randomBytes(4).toString('hex'));
    if (kind === 'provider') {
      const apiKey = String(it.apiKey || '').trim();
      const baseURL = String(it.baseURL || '').trim();
      if (!apiKey) throw new Error(`item ${id}: no key`);
      if (baseURL && !/^https?:\/\//i.test(baseURL)) throw new Error(`item ${id}: the endpoint must be http(s)`);
      return {
        id, kind,
        meta: { name: String(it.name || it.label || id).slice(0, 80), baseURL: baseURL.slice(0, 300), model: String(it.model || '').slice(0, 120), keyHint: apiKey.length > 8 ? '…' + apiKey.slice(-4) : '' },
        secret: { apiKey },
      };
    }
    const cfg = it.config && typeof it.config === 'object' ? it.config : {};
    const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] != null).map((k) => [k, o[k]]));
    const config = {
      enabled: true,
      ntfy: pick(cfg.ntfy, ['enabled', 'topicUrl', 'token']),
      telegram: pick(cfg.telegram, ['enabled', 'botToken', 'chatId']),
      webhook: pick(cfg.webhook, ['enabled', 'url', 'secret']),
      events: pick(cfg.events, ['finishMode', 'longRuns', 'permissions', 'stuckAlerts']),
    };
    const chans = ['ntfy', 'telegram', 'webhook'].filter((c) => config[c] && config[c].enabled);
    return { id: 'push', kind, meta: { name: 'Push channels', channels: chans }, secret: { config } };
  }

  /**
   * Open a transfer sealed to this server and store its items encrypted. The transfer is
   * { v: 1, nonce, ts, items: [ { kind: 'provider', id, name, baseURL, model, apiKey } | { kind: 'push', config } ] }.
   * Returns the stored ids and names only.
   */
  function importSealed(box) {
    const id = identity();
    const payload = cc.open(box, id.privateKey, 'keys');
    if (!payload || payload.v !== 1 || !Array.isArray(payload.items)) throw new Error('not a key transfer');
    const age = Math.abs(now() - Number(payload.ts || 0));
    if (!payload.ts || age > TRANSFER_MAX_AGE_MS) throw new Error('the transfer is too old; send it again');
    useNonce(payload.nonce);
    const items = payload.items.slice(0, 20).map(cleanItem);
    const v = loadVault();
    for (const it of items) {
      v.entries[it.id] = {
        id: it.id, kind: it.kind, meta: it.meta, addedAt: now(),
        blob: cc.encryptWith(restKey(), JSON.stringify(it.secret), 'vault:' + it.id),
      };
    }
    const ids = Object.keys(v.entries);
    if (ids.length > MAX_ENTRIES) {
      ids.sort((a, b) => (v.entries[a].addedAt || 0) - (v.entries[b].addedAt || 0));
      for (const old of ids.slice(0, ids.length - MAX_ENTRIES)) delete v.entries[old];
    }
    saveVault(v);
    return { ok: true, stored: items.map((it) => ({ id: it.id, kind: it.kind, ...it.meta })) };
  }

  /** What is stored, without any secret. */
  function list() {
    const v = loadVault();
    return Object.values(v.entries).map((e) => ({ id: e.id, kind: e.kind, addedAt: e.addedAt, ...e.meta }));
  }

  /** Remove one entry, or every entry with 'all'. */
  function revoke(entryId) {
    const v = loadVault();
    const before = Object.keys(v.entries).length;
    if (entryId === 'all') v.entries = {};
    else delete v.entries[String(entryId || '')];
    saveVault(v);
    return { ok: true, removed: before - Object.keys(v.entries).length };
  }

  function secretOf(e) {
    try { return JSON.parse(cc.decryptWith(restKey(), e.blob, 'vault:' + e.id)); } catch (_) { return null; }
  }

  /** Provider rows for a run, decrypted in memory only: [{ id, name, baseURL, model, apiKey }]. */
  function providers() {
    const out = [];
    for (const e of Object.values(loadVault().entries)) {
      if (e.kind !== 'provider') continue;
      const s = secretOf(e);
      if (s && s.apiKey) out.push({ id: e.id, name: e.meta.name, baseURL: e.meta.baseURL, model: e.meta.model, apiKey: s.apiKey });
    }
    return out;
  }

  /** The push-channel config the app sent, or null. */
  function pushConfig() {
    const e = loadVault().entries.push;
    if (!e) return null;
    const s = secretOf(e);
    return s && s.config ? s.config : null;
  }

  /** Every secret string held, for redacting task logs. */
  function secrets() {
    const out = [];
    for (const p of providers()) out.push(p.apiKey);
    const pc = pushConfig();
    if (pc) {
      if (pc.ntfy && pc.ntfy.token) out.push(pc.ntfy.token);
      if (pc.telegram && pc.telegram.botToken) out.push(pc.telegram.botToken);
      if (pc.webhook && pc.webhook.secret) out.push(pc.webhook.secret);
    }
    return out;
  }

  return { identity, publicInfo, importSealed, list, revoke, providers, pushConfig, secrets, files };
}

module.exports = { createVault, loadOrCreateToken, serverDir, TRANSFER_MAX_AGE_MS };
