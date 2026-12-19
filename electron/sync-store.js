'use strict';
// Akron Server side of end-to-end encrypted session sync (roadmap Phase 7, part 5).
//
// The server is a mailbox that cannot read the mail. It keeps:
//   <dataDir>/sync/devices.json      each device: name, public key, the group key sealed to that
//                                    device's public key, and a hash of its sync token
//   <dataDir>/sync/logs/<logId>.jsonl  one append-only log per chat: { seq, ts, device, eid, ct }
//   <dataDir>/sync/index.json        the last seq and time per log, for "what changed since"
//
// logId is an HMAC of the chat id under the group key and ct is AES-GCM ciphertext under the group
// key, so the server sees neither chat ids, titles nor messages. A device token (dev_<id>.<secret>)
// can only use the sync routes for itself; adding or removing a device needs the server token.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cc = require('./cloud-crypto');

const MAX_CT = 256 * 1024;
const MAX_BATCH = 200;
const MAX_DEVICES = 20;
const MAX_READ = 1000;
const validLogId = (s) => /^[a-f0-9]{16,64}$/.test(String(s || ''));
const validEid = (s) => /^[A-Za-z0-9_-]{8,64}$/.test(String(s || ''));

function createSyncStore({ dataDir, now = () => Date.now() } = {}) {
  if (!dataDir) throw new Error('createSyncStore needs a dataDir');
  const dir = path.join(dataDir, 'sync');
  const logsDir = path.join(dir, 'logs');
  const devicesFile = path.join(dir, 'devices.json');
  const indexFile = path.join(dir, 'index.json');
  fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });

  const readJson = (fp, fb) => { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (_) { return fb; } };
  const writeJson = (fp, v) => {
    const tmp = `${fp}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(v, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, fp);
  };
  const devices = () => { const d = readJson(devicesFile, null); return d && d.devices ? d : { devices: {} }; };
  const index = () => { const i = readJson(indexFile, null); return i && i.logs ? i : { logs: {} }; };

  /** Add (or replace) a device. Returns its token once; only a hash is kept. */
  function addDevice({ deviceId = '', name = '', publicKey = '', wrappedKey = null } = {}) {
    if (!publicKey || typeof publicKey !== 'string' || publicKey.length > 200) throw new Error('A device needs its public key.');
    try { cc.fingerprint(publicKey); crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }); } catch (_) { throw new Error('That is not a valid device public key.'); }
    if (!wrappedKey || wrappedKey.v !== 1) throw new Error('A device needs the sync key sealed to it.');
    const d = devices();
    const id = /^[a-z0-9]{6,32}$/.test(String(deviceId)) ? String(deviceId) : crypto.randomBytes(6).toString('hex');
    const live = Object.values(d.devices).filter((x) => !x.revoked && x.id !== id);
    if (live.length >= MAX_DEVICES) throw new Error(`At most ${MAX_DEVICES} devices can sync.`);
    const secret = crypto.randomBytes(24).toString('hex');
    d.devices[id] = {
      id,
      name: String(name || 'Device').slice(0, 60),
      publicKey,
      fingerprint: cc.fingerprint(publicKey),
      wrappedKey,
      tokenHash: cc.sha256Hex(secret),
      addedAt: now(),
      revoked: false,
    };
    writeJson(devicesFile, d);
    return { deviceId: id, deviceToken: `dev_${id}.${secret}` };
  }

  function listDevices() {
    return Object.values(devices().devices).map(({ tokenHash, wrappedKey, ...rest }) => rest);
  }

  function revokeDevice(id) {
    const d = devices();
    if (!d.devices[id]) return { ok: false, error: 'No such device.' };
    d.devices[id] = { ...d.devices[id], revoked: true, revokedAt: now(), tokenHash: '', wrappedKey: null };
    writeJson(devicesFile, d);
    return { ok: true };
  }

  /** The device a bearer token belongs to, or null (constant-time on the secret). */
  function authDevice(bearer) {
    const m = /^dev_([a-z0-9]{6,32})\.([a-f0-9]{48})$/.exec(String(bearer || '').trim());
    if (!m) return null;
    const dev = devices().devices[m[1]];
    if (!dev || dev.revoked || !dev.tokenHash) return null;
    return cc.safeEqual(cc.sha256Hex(m[2]), dev.tokenHash) ? { id: dev.id, name: dev.name } : null;
  }

  function me(deviceId) {
    const dev = devices().devices[deviceId];
    if (!dev || dev.revoked) return null;
    return { deviceId: dev.id, name: dev.name, wrappedKey: dev.wrappedKey, fingerprint: dev.fingerprint };
  }

  const logFile = (logId) => path.join(logsDir, `${logId}.jsonl`);

  function readLog(logId) {
    let lines = [];
    try { lines = fs.readFileSync(logFile(logId), 'utf8').split('\n').filter(Boolean); } catch (_) {}
    const out = [];
    for (const l of lines) { try { out.push(JSON.parse(l)); } catch (_) {} }
    return out;
  }

  /** Append ciphertext events to one chat's log. Events already there (same eid) are skipped. */
  function append(logId, events, deviceId) {
    if (!validLogId(logId)) throw new Error('Bad log id.');
    const list = Array.isArray(events) ? events.slice(0, MAX_BATCH) : [];
    const existing = readLog(logId);
    const seen = new Set(existing.map((e) => e.eid));
    const idx = index();
    let seq = (idx.logs[logId] && idx.logs[logId].seq) || (existing.length ? existing[existing.length - 1].seq : 0);
    const lines = [];
    let added = 0;
    for (const e of list) {
      if (!e || !validEid(e.eid) || typeof e.ct !== 'string' || !e.ct || e.ct.length > MAX_CT) continue;
      if (seen.has(e.eid)) continue;
      seen.add(e.eid);
      seq += 1;
      added += 1;
      lines.push(JSON.stringify({ seq, ts: now(), device: deviceId, eid: e.eid, ct: e.ct }));
    }
    if (lines.length) {
      fs.appendFileSync(logFile(logId), lines.join('\n') + '\n', { mode: 0o600 });
      idx.logs[logId] = { seq, updatedAt: now() };
      writeJson(indexFile, idx);
    }
    return { ok: true, added, seq };
  }

  function read(logId, after = 0) {
    if (!validLogId(logId)) throw new Error('Bad log id.');
    return readLog(logId).filter((e) => e.seq > Number(after || 0)).slice(0, MAX_READ);
  }

  /** Logs changed after a server time, with their last seq. */
  function changes(since = 0) {
    const idx = index();
    const logs = Object.entries(idx.logs)
      .filter(([, v]) => v.updatedAt >= Number(since || 0))
      .map(([logId, v]) => ({ logId, seq: v.seq, updatedAt: v.updatedAt }));
    return { logs, now: now() };
  }

  return { addDevice, listDevices, revokeDevice, authDevice, me, append, read, changes };
}

module.exports = { createSyncStore, validLogId };
