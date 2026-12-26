'use strict';
// The device side of end-to-end encrypted session sync (roadmap Phase 7, part 5). Opt-in.
//
// Every device has its own X25519 key pair. One 32-byte group key encrypts every event; the server
// holds it only sealed to each device's public key (sync-store.js), so it never sees a chat.
//
// Events are append-only and carry a random id (eid), so a retry or a second copy is harmless:
//   { eid, chatId, type: 'chat',    createdAt, cwd, ts, device }
//   { eid, chatId, type: 'message', message: { id, role, content, ts, model }, ts, device }
//   { eid, chatId, type: 'message', edit: true, message: { … same id, new content }, ts, device }
//     (hunt 47: a message whose text changed after it was sent, e.g. a reply sent mid-stream; ts is
//     when it was resent, and the newest edit wins. A client that only knows the first form keeps
//     the first copy, as before.)
//   { eid, chatId, type: 'title',   title, ts, device }
// Conflicts: messages are merged by id and ordered by time; the title is last-writer-wins on
// (ts, device). Nothing is ever deleted through sync.
const crypto = require('crypto');
const cc = require('./cloud-crypto');

const MAX_SENT_IDS = 4000;
const MAX_CONTENT = 200_000;
// What the server's mailbox takes (sync-store.js MAX_BATCH / MAX_CT, remote-server.js MAX_BODY). It skips what is
// over without an error, so the client has to stay under: a chat with more than 200 messages lost the rest of
// them and its title, and a very long message was never stored, while both counted as sent (hunt 61).
const MAX_EVENTS_PER_POST = 200;
const MAX_POST_CHARS = 8 * 1024 * 1024;
const MAX_CT_CHARS = 256 * 1024;

function eid() { return crypto.randomBytes(12).toString('base64url'); }

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (typeof b === 'string' ? b : (b && b.text) || '')).join('');
  return content == null ? '' : String(content);
}

/** A stable id for a message: its own id, else a hash of who said what when. */
function messageId(m) {
  if (m && m.id) return String(m.id);
  return 'h_' + cc.sha256Hex(`${m && m.role}|${m && m.ts}|${textOf(m && m.content).slice(0, 2000)}`).slice(0, 24);
}

function encryptEvent(groupKey, logId, event) { return cc.encryptWith(groupKey, JSON.stringify(event), 'sync:' + logId); }
function decryptEvent(groupKey, logId, ct) {
  try { return JSON.parse(cc.decryptWith(groupKey, ct, 'sync:' + logId)); } catch (_) { return null; }
}

/** The ciphertext of an event, with a message too long for the mailbox cut at its end instead of being lost. */
function sealEvent(groupKey, logId, event) {
  let ct = encryptEvent(groupKey, logId, event);
  let e = event;
  while (ct.length > MAX_CT_CHARS && e.message && e.message.content) {
    const keep = Math.floor(e.message.content.length * Math.min(0.95, (MAX_CT_CHARS * 0.98) / ct.length));
    e = { ...e, message: { ...e.message, content: e.message.content.slice(0, keep) } };
    ct = encryptEvent(groupKey, logId, e);
  }
  return ct;
}

/**
 * When this device's title was set. A chat has no rename time of its own, so it is the chat's
 * titleUpdatedAt when present, else its updatedAt (a rename saves the chat), and never earlier than
 * the last title this device synced: a rename made after taking a remote title is newer than it.
 */
function localTitleTs(conv, sent = {}, now = Date.now()) {
  const own = Number(conv && conv.titleUpdatedAt) || Number(conv && conv.updatedAt) || now;
  return Math.max(own, (Number(sent.titleTs) || 0) + 1);
}

/** A short hash of the text a message event carries (what other devices hold for that id). */
function contentHash(content) { return cc.sha256Hex(String(content || '')).slice(0, 16); }

/** An assistant reply still being written (a flag the writer sets): it goes out once it is complete. */
function stillStreaming(m) {
  return Boolean(m && m.role === 'assistant' && (m.streaming === true || m.partial === true || m.inProgress === true || m.pending === true));
}

/** Events this device still has to send for one chat. Pure. */
function eventsForChat(conv, sent = {}, { deviceId = '', now = Date.now() } = {}) {
  const out = [];
  const ids = new Set(sent.ids || []);
  const hashes = sent.hashes && typeof sent.hashes === 'object' ? sent.hashes : {};
  if (!sent.started) out.push({ eid: eid(), chatId: conv.id, type: 'chat', createdAt: conv.createdAt || now, ts: now, device: deviceId });
  for (const m of Array.isArray(conv.messages) ? conv.messages : []) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    if (stillStreaming(m)) continue; // hunt 47: never freeze a half-written reply on other devices
    const id = messageId(m);
    const content = textOf(m.content).slice(0, MAX_CONTENT);
    const message = { id, role: m.role, content, ts: Number(m.ts) || now, model: m.model ? String(m.model) : undefined };
    if (ids.has(id)) {
      // Hunt 47: sent before with other text (a reply saved mid-stream, then finished): send the new
      // text as an edit. An id sent before hashes were kept has none: nothing to compare, nothing sent.
      const was = hashes[id];
      if (was && was !== contentHash(content)) out.push({ eid: eid(), chatId: conv.id, type: 'message', edit: true, ts: Math.max(now, Number(m.ts) || 0), device: deviceId, message });
      continue;
    }
    out.push({ eid: eid(), chatId: conv.id, type: 'message', ts: Number(m.ts) || now, device: deviceId, message });
  }
  const title = String(conv.title || '').trim();
  // The title event carries the time of the rename, not of this push: last-writer-wins compares
  // when each device renamed, so a rename made offline is not beaten by any push that came first.
  if (title && title !== sent.title) out.push({ eid: eid(), chatId: conv.id, type: 'title', title: title.slice(0, 240), ts: localTitleTs(conv, sent, now), device: deviceId });
  return out;
}

/** The hashes of the ids still remembered (the list is capped at MAX_SENT_IDS). */
function keepHashes(hashes, ids) {
  const out = {};
  for (const id of ids || []) if (hashes && hashes[id]) out[id] = hashes[id];
  return out;
}

const later = (a, b) => (a.ts !== b.ts ? a.ts > b.ts : String(a.device || '') > String(b.device || ''));

/** Merge remote events into a local conversation (or make one). Pure: returns { conv, changed, titleTs }. */
function mergeEvents(localConv, chatId, events, { titleTs = 0 } = {}) {
  const conv = localConv ? { ...localConv, messages: [...(localConv.messages || [])] } : { id: chatId, title: 'Synced chat', createdAt: 0, messages: [], synced: true };
  let changed = !localConv;
  const have = new Set(conv.messages.map(messageId));
  let bestTitle = null;
  for (const e of events) {
    if (!e || e.chatId !== chatId) continue;
    if (e.type === 'chat' && !conv.createdAt) { conv.createdAt = Number(e.createdAt) || 0; changed = true; }
    if (e.type === 'message' && e.message && e.edit === true && have.has(e.message.id)) {
      // Hunt 47: newer text for a message already here. The newest edit wins (by when it was sent).
      const at = conv.messages.findIndex((x) => messageId(x) === e.message.id);
      const cur = at >= 0 ? conv.messages[at] : null;
      const content = String(e.message.content || '');
      if (cur && (Number(e.ts) || 0) >= (Number(cur.syncEditTs) || 0) && textOf(cur.content) !== content) {
        conv.messages[at] = { ...cur, content, model: e.message.model || cur.model, syncEditTs: Number(e.ts) || 0 };
        changed = true;
      }
      continue;
    }
    if (e.type === 'message' && e.message && !have.has(e.message.id)) {
      have.add(e.message.id);
      conv.messages.push({ id: e.message.id, role: e.message.role === 'assistant' ? 'assistant' : 'user', content: String(e.message.content || ''), ts: Number(e.message.ts) || Number(e.ts) || 0, model: e.message.model, syncedFrom: e.device || undefined });
      changed = true;
    }
    if (e.type === 'title' && e.title && (!bestTitle || later(e, bestTitle))) bestTitle = e;
  }
  let newTitleTs = titleTs;
  if (bestTitle && bestTitle.ts > titleTs && bestTitle.title !== conv.title) {
    conv.title = bestTitle.title;
    newTitleTs = bestTitle.ts;
    changed = true;
  } else if (bestTitle && bestTitle.ts > titleTs) newTitleTs = bestTitle.ts;
  if (changed) {
    // Order by time, keeping the original order for messages without one.
    let last = 0;
    const keyed = conv.messages.map((m, i) => { const t = Number(m.ts) || last; last = t; return { m, t, i }; });
    keyed.sort((a, b) => (a.t - b.t) || (a.i - b.i));
    conv.messages = keyed.map((k) => k.m);
    if (!conv.createdAt) conv.createdAt = (conv.messages[0] && conv.messages[0].ts) || Date.now();
    conv.updatedAt = Math.max(Number(conv.updatedAt) || 0, ...conv.messages.map((m) => Number(m.ts) || 0));
  }
  return { conv, changed, titleTs: newTitleTs };
}

/**
 * The sync loop for one device.
 *   request(method, path, body)  → parsed JSON, authenticated with this device's token
 *   keys      { deviceId, groupKey (Buffer) }
 *   state     { since, logs: { logId: { seq, chatId } }, sent: { chatId: { ids, title, titleTs, started } } }
 *   local     { listChanged(sinceMs) → [conv], get(chatId) → conv|null, upsert(conv) }
 */
function createSyncEngine({ request, keys, state, saveState = () => {}, local, now = () => Date.now() }) {
  const st = state && typeof state === 'object' ? state : {};
  st.since = Number(st.since) || 0;
  st.localSince = Number(st.localSince) || 0;
  st.logs = st.logs || {};
  st.sent = st.sent || {};
  const logIdFor = (chatId) => cc.opaqueId(keys.groupKey, chatId);

  async function pushLocal() {
    const started = now();
    const convs = await local.listChanged(st.localSince, st.localLastId || '');
    let pushed = 0;
    for (const summary of convs) {
      const conv = summary && summary.messages ? summary : await local.get(summary.id);
      if (!conv || !conv.id || conv.synced === 'skip') continue;
      const sent = st.sent[conv.id] || { ids: [], title: '', titleTs: 0, started: false };
      sent.hashes = sent.hashes && typeof sent.hashes === 'object' ? sent.hashes : {};
      // Ids sent before hashes were kept: remember their text now, so a later change goes out as an edit.
      let backfilled = false;
      const sentIds = new Set(sent.ids || []);
      for (const msg of Array.isArray(conv.messages) ? conv.messages : []) {
        if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
        const mid = messageId(msg);
        if (sentIds.has(mid) && !sent.hashes[mid]) { sent.hashes[mid] = contentHash(textOf(msg.content).slice(0, MAX_CONTENT)); backfilled = true; }
      }
      const events = eventsForChat(conv, sent, { deviceId: keys.deviceId, now: now() });
      if (!events.length) { if (backfilled) st.sent[conv.id] = sent; continue; }
      const logId = logIdFor(conv.id);
      for (let i = 0; i < events.length;) {
        const part = [];
        const body = [];
        let size = 0;
        while (i < events.length && part.length < MAX_EVENTS_PER_POST) {
          const ct = sealEvent(keys.groupKey, logId, events[i]);
          if (part.length && size + ct.length > MAX_POST_CHARS) break;
          part.push(events[i]);
          body.push({ eid: events[i].eid, ct });
          size += ct.length;
          i++;
        }
        const r = await request('POST', `/v1/sync/logs/${logId}`, { events: body });
        if (!r || r.ok === false) throw new Error((r && r.error) || 'sync push failed');
        for (const e of part) {
          if (e.type === 'message') { if (!e.edit) sent.ids.push(e.message.id); sent.hashes[e.message.id] = contentHash(e.message.content); }
          if (e.type === 'title') { sent.title = e.title; sent.titleTs = Math.max(sent.titleTs || 0, e.ts); }
          if (e.type === 'chat') sent.started = true;
        }
      }
      sent.ids = sent.ids.slice(-MAX_SENT_IDS);
      sent.hashes = keepHashes(sent.hashes, sent.ids);
      st.sent[conv.id] = sent;
      st.logs[logId] = { ...(st.logs[logId] || {}), chatId: conv.id, mine: true };
      pushed += events.length;
    }
    // A full batch: more are waiting, so go on from the last chat sent, not from now.
    const full = local.batch && convs.length >= local.batch;
    const lastRow = full ? convs[convs.length - 1] : null;
    const last = lastRow ? Number(lastRow.updatedAt) || 0 : 0;
    if (full && last && local.keyset && lastRow.id != null) {
      // Keyset cursor (time, id): the next batch starts right after this row, however many share its time.
      st.localSince = last;
      st.localLastId = String(lastRow.id);
    } else {
      // An adapter without keyset paging: -1 re-reads chats sharing that time; sent ids drop repeats.
      st.localSince = full && last ? last - 1 : started;
      st.localLastId = '';
    }
    saveState(st);
    return pushed;
  }

  async function pullRemote() {
    const ch = await request('GET', `/v1/sync/changes?since=${st.since}`);
    if (!ch || ch.ok === false) throw new Error((ch && ch.error) || 'sync pull failed');
    const changedChats = [];
    let unsaved = false;
    for (const { logId, seq } of ch.logs || []) {
      const known = st.logs[logId] || {};
      if ((known.seq || 0) >= seq) continue;
      // The server returns a page at a time (up to 1000 events): keep asking until this log is read to
      // the seq the change list reported, or a page comes back empty or without progress.
      const evs = [];
      let after = known.seq || 0;
      for (let page = 0; page < 1000; page++) {
        const r = await request('GET', `/v1/sync/logs/${logId}?after=${after}`);
        const got = (r && r.events) || [];
        if (!got.length) break;
        evs.push(...got);
        const top = got.reduce((m, e) => Math.max(m, Number(e.seq) || 0), after);
        if (top <= after) break;
        after = top;
        if (after >= seq) break;
      }
      const plain = [];
      let maxSeq = known.seq || 0;
      for (const e of evs) {
        maxSeq = Math.max(maxSeq, e.seq);
        const ev = decryptEvent(keys.groupKey, logId, e.ct);
        if (ev && ev.chatId && logIdFor(ev.chatId) === logId) plain.push(ev);
      }
      const chatId = known.chatId || (plain[0] && plain[0].chatId);
      // Only events from other devices change anything here.
      const foreign = plain.filter((ev) => ev.device !== keys.deviceId);
      if (chatId && foreign.length) {
        const sent = st.sent[chatId] || { ids: [], title: '', titleTs: 0, started: true };
        const before = await local.get(chatId);
        // A rename here that is not sent yet competes with the remote titles on its own time.
        // (Merging used to compare remote titles only with the last synced one, so a newer local
        // rename was overwritten by an older remote one before it could be pushed.)
        const localTitle = before ? String(before.title || '').trim() : '';
        const pendingTs = localTitle && localTitle !== sent.title ? localTitleTs(before, sent, now()) : 0;
        const floor = Math.max(sent.titleTs || 0, pendingTs);
        const m = mergeEvents(before, chatId, foreign, { titleTs: floor });
        if (m.changed) {
          const saved = await local.upsert(m.conv);
          // Not saved here (disk full, a locked database): these events are read again on the next pass. They used
          // to count as read, so the messages never reached this device (hunt 61).
          if (saved && (saved.failed || saved.ok === false)) { unsaved = true; continue; }
          changedChats.push(m.conv);
        }
        // What came in is not ours to send back (its text is what the other devices hold now).
        sent.hashes = sent.hashes && typeof sent.hashes === 'object' ? sent.hashes : {};
        for (const ev of foreign) {
          if (ev.type !== 'message' || !ev.message) continue;
          if (!ev.edit) sent.ids.push(ev.message.id);
          // If the text here differs (a newer edit of ours), the next push sends it as an edit.
          sent.hashes[ev.message.id] = contentHash(String(ev.message.content || '').slice(0, MAX_CONTENT));
        }
        // Only a remote title that won counts as synced; a local rename that won still has to go out.
        if (m.titleTs > floor) { sent.titleTs = m.titleTs; sent.title = m.conv.title; }
        sent.started = true;
        sent.ids = sent.ids.slice(-MAX_SENT_IDS);
        sent.hashes = keepHashes(sent.hashes, sent.ids);
        st.sent[chatId] = sent;
      }
      st.logs[logId] = { ...known, chatId, seq: maxSeq };
    }
    if (!unsaved) st.since = Number(ch.now) || st.since;
    saveState(st);
    return changedChats;
  }

  async function tick() {
    const pulled = await pullRemote();
    const pushed = await pushLocal();
    return { ok: true, pushed, pulled: pulled.length, changedChats: pulled };
  }

  return { tick, pushLocal, pullRemote, state: st };
}

/** A new device identity, and (for the first device) a new group key. */
function newDeviceKeys({ withGroupKey = false } = {}) {
  const kp = cc.generateKeyPair();
  return { ...kp, groupKey: withGroupKey ? crypto.randomBytes(32).toString('base64') : '' };
}

/** The group key sealed to another device's public key (to add that device). */
function sealGroupKeyFor(groupKeyB64, devicePublicKey) { return cc.seal({ groupKey: groupKeyB64 }, devicePublicKey, 'sync-key'); }
function openGroupKey(box, devicePrivateKey) {
  const v = cc.open(box, devicePrivateKey, 'sync-key');
  if (!v || !v.groupKey) throw new Error('No sync key in the box.');
  return v.groupKey;
}

module.exports = { createSyncEngine, eventsForChat, mergeEvents, contentHash, stillStreaming, localTitleTs, messageId, encryptEvent, decryptEvent, newDeviceKeys, sealGroupKeyFor, openGroupKey };
