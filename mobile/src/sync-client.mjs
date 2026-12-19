// Akron Remote: encrypted session sync on the phone, read only (roadmap Phase 7, part 5).
//
// The phone joins the sync group the way another Mac does (electron/cloud-client.js prepareJoin /
// joinSync), against the same Akron Server routes (electron/server-api.js):
//   1. the phone makes its own X25519 key pair and keeps it in the Keychain / Keystore;
//   2. on the Mac, Settings → Your server → Encrypted chat sync → "Add a device" takes the phone's
//      public key, seals the group key to it and gives back an invitation "akron-sync:1:…";
//   3. the phone opens the invitation: GET /v1/sync/me with the device token in it returns the group
//      key sealed to this phone, which only this phone's private key opens.
// Then it reads: GET /v1/sync/changes?since= and GET /v1/sync/logs/<logId>?after=. Events are decrypted
// on the phone only and merged like sync-engine.js mergeEvents (messages by id in time order, the title
// last-writer-wins on time then device). The phone never writes to the logs.
//
// Kept on the phone:  secure store  "akron-sync-device"  { publicKey, privateKey }
//                                   "akron-sync-join"    { url, deviceId, deviceToken, groupKey, name, joinedAt }
//                     cache          "akron-sync-cache-v1" { since, logs: { logId: { seq, events: [{ seq, eid, ct }] } } }
// The cache holds ciphertext only; without the group key from the secure store it reads as nothing.
import * as sc from './sync-crypto.mjs';

export const DEVICE_KEY = 'akron-sync-device';
export const JOIN_KEY = 'akron-sync-join';
export const CACHE_KEY = 'akron-sync-cache-v1';
const READ_PAGE = 1000; // the server's MAX_READ (electron/sync-store.js)
const MAX_PAGES = 200;
const TOKEN_RE = /^dev_[a-z0-9]{6,32}\.[a-f0-9]{48}$/;
const LOG_RE = /^[a-f0-9]{16,64}$/;

/** "akron-sync:1:<base64url JSON { u, d }>" → { url, deviceToken } (cloud-client.js parseJoin, stricter). */
export function parseInvitation(str) {
  const m = /^akron-sync:1:([A-Za-z0-9_-]+)$/.exec(String(str || '').trim());
  if (!m) throw new Error('That is not a sync invitation. It starts with akron-sync:1:');
  let o;
  try { o = JSON.parse(sc.fromB64url(m[1])); } catch (_) { throw new Error('The sync invitation is damaged. Copy it again on your computer.'); }
  if (!o || !o.u || !o.d) throw new Error('The sync invitation is incomplete.');
  const url = String(o.u).trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/.test(url)) throw new Error('The sync invitation has no server address.');
  const deviceToken = String(o.d).trim();
  if (!TOKEN_RE.test(deviceToken)) throw new Error('The sync invitation has no valid device token.');
  return { url, deviceToken };
}

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (typeof b === 'string' ? b : (b && b.text) || '')).join('') : c == null ? '' : String(c));
const later = (a, b) => (a.ts !== b.ts ? a.ts > b.ts : String(a.device || '') > String(b.device || ''));

/** One chat from its decrypted events (sync-engine.js mergeEvents, starting from nothing). Pure. */
export function chatFromEvents(chatId, events) {
  const msgs = new Map();
  let createdAt = 0;
  let best = null;
  for (const e of events) {
    if (!e || e.chatId !== chatId) continue;
    if (e.type === 'chat' && !createdAt) createdAt = Number(e.createdAt) || 0;
    if (e.type === 'message' && e.message && e.message.id && e.edit === true && msgs.has(String(e.message.id))) {
      // Hunt 47: newer text for a message already here (a reply first sent mid-stream). The newest edit wins.
      const cur = msgs.get(String(e.message.id));
      if ((Number(e.ts) || 0) >= (cur.editTs || 0)) msgs.set(cur.id, { ...cur, content: textOf(e.message.content), model: e.message.model ? String(e.message.model) : cur.model, editTs: Number(e.ts) || 0 });
      continue;
    }
    if (e.type === 'message' && e.message && e.message.id && !msgs.has(String(e.message.id))) {
      msgs.set(String(e.message.id), {
        id: String(e.message.id),
        role: e.message.role === 'assistant' ? 'assistant' : 'user',
        content: textOf(e.message.content),
        ts: Number(e.message.ts) || Number(e.ts) || 0,
        model: e.message.model ? String(e.message.model) : undefined,
        device: e.device || undefined,
      });
    }
    if (e.type === 'title' && e.title && (!best || later(e, best))) best = e;
  }
  let last = 0;
  const keyed = [...msgs.values()].map((m, i) => { const t = Number(m.ts) || last; last = t; return { m, t, i }; });
  keyed.sort((a, b) => (a.t - b.t) || (a.i - b.i));
  const messages = keyed.map((k) => k.m);
  let updatedAt = createdAt;
  for (const m of messages) updatedAt = Math.max(updatedAt, Number(m.ts) || 0);
  for (const e of events) if (e && e.chatId === chatId) updatedAt = Math.max(updatedAt, Number(e.ts) || 0);
  return {
    id: chatId,
    title: best ? String(best.title) : 'Synced chat',
    createdAt: createdAt || (messages[0] && messages[0].ts) || 0,
    updatedAt,
    messages,
  };
}

/**
 * The phone's sync client.
 *   http(method, url, { token }) → { status, data }   (the app passes CapacitorHttp: the server sends no CORS headers)
 *   secure   { get(k) → string|null, set(k, v), remove(k) }   the Keychain / Keystore
 *   cache    { get(k) → string|null, set(k, v), remove(k) }   localStorage (ciphertext only)
 */
export function createPhoneSync({ http, secure, cache, cryptoOpts = {} } = {}) {
  if (!http || !secure) throw new Error('createPhoneSync needs http and secure storage');
  const kv = cache || { get: () => null, set: () => {}, remove: () => {} };
  const readJson = async (store, k) => { try { const v = await store.get(k); return v ? JSON.parse(v) : null; } catch (_) { return null; } };
  let mem = null; // the cache, in memory
  const plain = new Map(); // eid → decrypted event (this run only)

  function loadCache() {
    if (mem) return mem;
    let c = null;
    try { c = JSON.parse(kv.get(CACHE_KEY) || 'null'); } catch (_) { c = null; }
    mem = c && typeof c === 'object' && c.logs ? c : { since: 0, logs: {} };
    return mem;
  }
  function saveCache() {
    try { kv.set(CACHE_KEY, JSON.stringify(mem)); } catch (_) {
      // Full (a phone's web storage is a few MB): keep it in memory; the next start reads from the server again.
      try { kv.remove(CACHE_KEY); } catch (_) {}
    }
  }
  function dropCache() { mem = { since: 0, logs: {} }; plain.clear(); try { kv.remove(CACHE_KEY); } catch (_) {} }

  /** This phone's sync key: made once, kept in the secure store. */
  async function deviceKey() {
    const have = await readJson(secure, DEVICE_KEY);
    if (have && have.publicKey && have.privateKey) return have;
    const kp = await sc.generateKeyPair(cryptoOpts);
    await secure.set(DEVICE_KEY, JSON.stringify(kp));
    return kp;
  }
  /** What the Mac needs to add this phone: the public key, and its fingerprint to compare. */
  async function publicInfo() {
    const k = await deviceKey();
    return { publicKey: k.publicKey, fingerprint: await sc.fingerprint(k.publicKey) };
  }
  const joined = () => readJson(secure, JOIN_KEY);

  async function call(join, method, path) {
    let r;
    try { r = await http(method, join.url + path, { token: join.deviceToken }); } catch (e) {
      throw new Error(`Your server did not answer (${(e && e.message) || e}).`);
    }
    const data = r && r.data && typeof r.data === 'object' ? r.data : (() => { try { return JSON.parse(String((r && r.data) || '')); } catch (_) { return null; } })();
    if (r && r.status === 401) { const e = new Error('This phone is no longer allowed to sync. It was removed on your computer: join again with a new invitation.'); e.code = 'revoked'; throw e; }
    if (!r || r.status < 200 || r.status >= 300 || !data || data.ok === false) throw new Error((data && data.error) || `Your server answered ${r ? r.status : 'nothing'}.`);
    return data;
  }

  /** Accept an invitation made on the Mac for this phone's key; returns { ok, deviceId, name } or { ok: false, error }. */
  async function acceptInvitation(invitation) {
    let inv;
    try { inv = parseInvitation(invitation); } catch (e) { return { ok: false, error: e.message }; }
    const key = await deviceKey();
    let me;
    try { me = await call({ url: inv.url, deviceToken: inv.deviceToken }, 'GET', '/v1/sync/me'); } catch (e) { return { ok: false, error: e.message }; }
    const mine = await sc.fingerprint(key.publicKey);
    // Hunt 57 (13): the server must say which key the invitation was made for. Without the fingerprint the phone
    // cannot tell a mis-made invitation from one made for it, so it refuses instead of trying the wrapped key blind.
    if (!me.fingerprint) return { ok: false, error: 'Your server did not say which device this invitation is for (no fingerprint). Update Akron Code on your computer and make a new invitation.' };
    if (!sc.sameFingerprint(me.fingerprint, mine)) return { ok: false, error: 'This invitation was made for another device key. On your computer, add this phone with the key shown here.' };
    let groupKey;
    try { groupKey = await sc.openGroupKey(me.wrappedKey, key.privateKey, cryptoOpts); } catch (_) { return { ok: false, error: 'This invitation was made for another device key. On your computer, add this phone with the key shown here.' }; }
    const join = { url: inv.url, deviceId: String(me.deviceId || ''), deviceToken: inv.deviceToken, groupKey, name: String(me.name || 'Phone'), joinedAt: Date.now() };
    await secure.set(JOIN_KEY, JSON.stringify(join));
    dropCache();
    return { ok: true, deviceId: join.deviceId, name: join.name };
  }

  /** Stop syncing on this phone: the invitation, the group key and the cache go; the device key stays (to be added again). */
  async function forget() {
    try { await secure.remove(JOIN_KEY); } catch (_) {}
    dropCache();
    return { ok: true };
  }

  /** Fetch what changed on the server since the last time (ciphertext into the cache). */
  async function refresh() {
    const join = await joined();
    if (!join) return { ok: false, error: 'Join sync first.' };
    const c = loadCache();
    const ch = await call(join, 'GET', `/v1/sync/changes?since=${Number(c.since) || 0}`);
    let fetched = 0;
    for (const { logId, seq } of Array.isArray(ch.logs) ? ch.logs : []) {
      if (!LOG_RE.test(String(logId || ''))) continue;
      const log = c.logs[logId] || (c.logs[logId] = { seq: 0, events: [] });
      for (let page = 0; page < MAX_PAGES && (log.seq || 0) < Number(seq || 0); page++) {
        const r = await call(join, 'GET', `/v1/sync/logs/${logId}?after=${log.seq || 0}`);
        const evs = (Array.isArray(r.events) ? r.events : []).filter((e) => e && Number(e.seq) > (log.seq || 0) && typeof e.ct === 'string');
        if (!evs.length) break;
        const seen = new Set(log.events.map((e) => e.eid));
        for (const e of evs) {
          log.seq = Math.max(log.seq || 0, Number(e.seq));
          if (seen.has(e.eid)) continue;
          seen.add(e.eid);
          log.events.push({ seq: Number(e.seq), eid: String(e.eid || ''), ct: e.ct });
          fetched += 1;
        }
        if (evs.length < READ_PAGE) break;
      }
    }
    c.since = Number(ch.now) || c.since;
    saveCache();
    return { ok: true, fetched };
  }

  async function decryptLog(groupKey, logId, log) {
    const out = [];
    for (const e of log.events) {
      const k = logId + ':' + e.eid;
      if (!plain.has(k)) {
        const ev = await sc.decryptEvent(groupKey, logId, e.ct);
        // An event only counts in the log its chat id maps to (the server cannot move one between chats).
        plain.set(k, ev && ev.chatId && (await sc.opaqueId(groupKey, ev.chatId)) === logId ? ev : null);
      }
      const ev = plain.get(k);
      if (ev) out.push(ev);
    }
    return out;
  }

  /** Every synced chat, newest first: [{ id, title, createdAt, updatedAt, messages: [...] }]. */
  async function chats() {
    const join = await joined();
    if (!join) return [];
    const groupKey = sc.unb64(join.groupKey);
    const c = loadCache();
    const list = [];
    for (const [logId, log] of Object.entries(c.logs)) {
      const evs = await decryptLog(groupKey, logId, log);
      const chatId = evs[0] && evs[0].chatId;
      if (chatId) list.push(chatFromEvents(chatId, evs));
    }
    return list.sort((a, b) => (b.updatedAt - a.updatedAt) || String(a.id).localeCompare(String(b.id)));
  }
  async function chat(chatId) { return (await chats()).find((x) => x.id === chatId) || null; }

  /** What the screen shows: joined or not, and this phone's key. */
  async function status() {
    const join = await joined();
    const info = await publicInfo();
    return { joined: Boolean(join), server: join ? join.url : '', deviceId: join ? join.deviceId : '', name: join ? join.name : '', ...info };
  }

  return { deviceKey, publicInfo, acceptInvitation, forget, refresh, chats, chat, status };
}
