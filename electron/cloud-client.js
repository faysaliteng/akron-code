'use strict';
// The app side of "Your server" (roadmap Phase 7): pairing, keys, Run on server, pushed automations
// and end-to-end encrypted session sync. Main process only; the window reaches it through
// electron/ipc/ipc-cloud.js.
//
// Pairing: the server prints one string (`akron server pair`) holding its address, its token and its
// key fingerprint. The app checks the key the server shows against that fingerprint, saves the
// address and token as a Remote Server environment (token in the secret store) and pins the key.
// Keys are only ever sealed to that pinned key, never to one fetched later.
//
// State (no secrets) in ~/.autobot/cloud-server.json; the sync device keys in the secret store.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cc = require('./cloud-crypto');
const syncEngine = require('./sync-engine');

const PROFILE_ID = 'rem_yourserver';
const SYNC_SECRET = 'akron:cloud-sync-v1';
const SYNC_PENDING = 'akron:cloud-sync-pending-v1';

const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const toB64url = (s) => Buffer.from(String(s), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** "akron-pair:1:<base64url JSON {u, t, f}>" → { url, token, fingerprint }. */
function parsePairing(str) {
  const m = /^akron-pair:1:([A-Za-z0-9_-]+)$/.exec(String(str || '').trim());
  if (!m) throw new Error('That is not an Akron Server pairing string (run `akron server pair` on the server).');
  let o;
  try { o = JSON.parse(fromB64url(m[1])); } catch (_) { throw new Error('The pairing string is damaged.'); }
  const url = String(o.u || '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/.test(url)) throw new Error('The pairing string has no server address.');
  if (!o.t || String(o.t).length < 16) throw new Error('The pairing string has no token.');
  return { url, token: String(o.t), fingerprint: String(o.f || '') };
}

/** True for a server address whose bearer token stays on this computer: https://, or http:// to loopback. */
function isSecureServerUrl(raw) {
  try {
    const u = new URL(String(raw));
    if (u.protocol === 'https:') return true;
    if (u.protocol !== 'http:') return false;
    const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
  } catch (_) { return false; }
}

function parseJoin(str) {
  const m = /^akron-sync:1:([A-Za-z0-9_-]+)$/.exec(String(str || '').trim());
  if (!m) throw new Error('That is not a sync invitation.');
  const o = JSON.parse(fromB64url(m[1]));
  if (!o.u || !o.d) throw new Error('The sync invitation is incomplete.');
  return { url: String(o.u), deviceToken: String(o.d) };
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (typeof b === 'string' ? b : (b && b.text) || '')).join('');
  return '';
}

function createCloudClient(deps = {}) {
  const home = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
  const statePath = deps.statePath || path.join(home(), 'cloud-server.json');
  const now = deps.now || (() => Date.now());
  const env = () => deps.environments || require('./environments');
  const secrets = () => deps.secretstore || require('./secretstore');
  const sessionDb = () => deps.sessionDb || require('./session-db');
  const scheduler = () => deps.scheduler || require('./scheduler');
  const broadcast = (evt) => { try { if (deps.broadcast) deps.broadcast(evt); } catch (_) {} };

  function load() {
    try {
      const s = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (s && typeof s === 'object') return { keysSent: [], pushed: {}, tasks: {}, runsSince: 0, sync: {}, ...s };
    } catch (_) {}
    return { server: null, keysSent: [], pushed: {}, tasks: {}, runsSince: 0, sync: {} };
  }
  function save(s) {
    fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
    const tmp = `${statePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, statePath);
    return s;
  }

  function profile() {
    const s = load();
    if (!s.server) return null;
    return { id: s.server.profileId || PROFILE_ID, url: s.server.url, name: s.server.name || 'Your server' };
  }
  async function request(method, endpoint, body) {
    const p = profile();
    if (!p) throw new Error('No server is paired. Settings → Environments → Your server.');
    return env().remoteFetch(p, method, endpoint, body);
  }

  // ---------------- pairing ----------------

  /**
   * Pair with a server. `pairing` is the string from `akron server pair`; or give url + token and
   * then confirm the fingerprint the server shows (`confirmFingerprint`).
   */
  async function pair({ pairing = '', url = '', token = '', confirmFingerprint = '', name = 'Your server', remoteCwd = '', allowInsecureHttp = false } = {}) {
    let target;
    if (pairing) target = parsePairing(pairing);
    else {
      const u = String(url || '').trim().replace(/\/+$/, '');
      if (!/^https?:\/\/[^\s/]+/.test(u)) return { ok: false, error: 'Enter the server address (http:// or https://).' };
      if (!token) return { ok: false, error: 'Enter the server token, or paste the pairing string.' };
      target = { url: u, token: String(token).trim(), fingerprint: String(confirmFingerprint || '') };
    }
    // The token is a bearer secret sent on every call: never over plain http:// to another machine unless the owner said so.
    if (!allowInsecureHttp && !isSecureServerUrl(target.url)) {
      return { ok: false, insecure: true, error: 'That server address uses plain http://, so its token would travel unencrypted. Use an https:// address (or http:// to this computer only).' };
    }
    let info;
    try {
      info = await env().remoteFetch({ url: target.url, token: target.token }, 'GET', '/v1/server/info');
    } catch (e) {
      return { ok: false, error: `Could not reach the server: ${e.message}` };
    }
    if (!info || info.kind !== 'akron-server' || !info.publicKey) return { ok: false, error: 'That address answers, but it is not an Akron Server (update it, then try again).' };
    const shown = cc.fingerprint(info.publicKey);
    if (shown !== info.fingerprint) return { ok: false, error: 'The server sent a key that does not match its own fingerprint.' };
    if (!target.fingerprint) return { ok: false, needsConfirm: true, fingerprint: shown, url: target.url };
    if (!cc.sameFingerprint(shown, target.fingerprint)) {
      return { ok: false, error: 'The server key does not match the fingerprint in the pairing string. Do not continue: something between you and the server may have changed it.' };
    }
    let ping = null;
    try { ping = await env().remoteFetch({ url: target.url, token: target.token }, 'GET', '/v1/env/ping'); } catch (_) {}
    env().saveRemoteProfile({ id: PROFILE_ID, name, url: target.url, token: target.token, remoteCwd: remoteCwd || (ping && ping.cwd) || '' });
    const s = load();
    s.server = { profileId: PROFILE_ID, url: target.url, name, publicKey: info.publicKey, fingerprint: shown, pairedAt: now(), version: info.version || '', stepLimit: info.stepLimit || 0, cwd: (ping && ping.cwd) || '' };
    save(s);
    return { ok: true, fingerprint: shown, url: target.url, info: { version: info.version, stepLimit: info.stepLimit } };
  }

  async function unpair({ revokeKeys = true } = {}) {
    const s = load();
    if (!s.server) return { ok: true, already: true };
    if (revokeKeys) { try { await request('DELETE', '/v1/keys/all'); } catch (_) {} }
    try { await request('DELETE', '/v1/schedules/lease'); } catch (_) {}
    try { env().deleteRemoteProfile(s.server.profileId || PROFILE_ID); } catch (_) {}
    try { secrets().del(SYNC_SECRET); } catch (_) {}
    save({ server: null, keysSent: [], pushed: {}, tasks: {}, runsSince: 0, sync: {} });
    try { scheduler().setRunGate(null); } catch (_) {}
    return { ok: true };
  }

  async function status() {
    const s = load();
    if (!s.server) return { ok: true, paired: false };
    const base = {
      ok: true, paired: true, url: s.server.url, name: s.server.name, fingerprint: s.server.fingerprint, pairedAt: s.server.pairedAt,
      keysSent: s.keysSent, pushed: Object.keys(s.pushed || {}), sync: { groupKeyFingerprint: groupKeyFingerprint((syncKeys() || {}).groupKey), enabled: Boolean(s.sync && s.sync.enabled), deviceId: s.sync && s.sync.deviceId, lastAt: s.sync && s.sync.lastAt, lastError: s.sync && s.sync.lastError },
      pendingTasks: Object.entries(s.tasks || {}).filter(([, t]) => !t.collected).map(([id, t]) => ({ id, ...t })),
    };
    try {
      const info = await request('GET', '/v1/server/info');
      if (!cc.sameFingerprint(cc.fingerprint(info.publicKey), s.server.fingerprint)) {
        return { ...base, online: true, keyChanged: true, error: 'The server key changed since pairing. Pair again before sending anything.' };
      }
      return { ...base, online: true, version: info.version, stepLimit: info.stepLimit, keys: info.keys || [], schedules: info.schedules, macActive: info.macActive, syncDevices: info.syncDevices };
    } catch (e) {
      return { ...base, online: false, error: e.message };
    }
  }

  // ---------------- keys ----------------

  /** API-key providers set up in this app (subscriptions stay on the Mac). Never returns the key. */
  async function keyRows() {
    if (deps.keySource) return deps.keySource();
    const store = require('./store');
    const hydrate = require('./provider-hydrate').hydrateProviderNode;
    const settings = (store.getSettings && store.getSettings()) || {};
    const rows = [];
    const add = async (raw, id) => {
      if (!raw || raw.oauthProvider || raw.oauth || raw.transport === 'cli') return;
      let p = raw;
      try { p = await hydrate(raw, { settings }); } catch (_) {}
      const apiKey = String((p && p.apiKey) || '').trim();
      if (!apiKey || !p.baseURL || /127\.0\.0\.1|localhost/.test(String(p.baseURL))) return;
      rows.push({ id, name: String(p.name || p.model || p.baseURL).slice(0, 80), baseURL: p.baseURL, model: p.model || '', apiKey });
    };
    await add(settings.provider, 'main');
    const orch = (store.getOrchestrator && store.getOrchestrator()) || {};
    for (const [i, row] of (orch.providers || []).entries()) await add(row, String(row.id || `orch_${i}`).replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 60));
    const seen = new Set();
    return rows.filter((r) => { const k = r.baseURL + '|' + r.apiKey; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  async function listSendable() {
    const rows = await keyRows();
    let pushReady = false;
    try { pushReady = require('./run-finish-alert').pushReady((deps.pushConfig || (() => require('./push-channels').loadConfig()))()); } catch (_) {}
    return { ok: true, keys: rows.map(({ apiKey, ...r }) => ({ ...r, hint: apiKey.length > 8 ? '…' + apiKey.slice(-4) : '' })), pushReady };
  }

  /** Seal the chosen keys (and the push channels) to the pinned server key and send them once. */
  async function sendKeys({ ids = [], includePush = false } = {}) {
    const s = load();
    if (!s.server || !s.server.publicKey) return { ok: false, error: 'Pair with your server first.' };
    const rows = (await keyRows()).filter((r) => ids.includes(r.id));
    const items = rows.map((r) => ({ kind: 'provider', id: r.id, name: r.name, baseURL: r.baseURL, model: r.model, apiKey: r.apiKey }));
    if (includePush) {
      const cfg = (deps.pushConfig || (() => require('./push-channels').loadConfig()))();
      items.push({ kind: 'push', config: { ntfy: cfg.ntfy, telegram: cfg.telegram, webhook: cfg.webhook, events: cfg.events } });
    }
    if (!items.length) return { ok: false, error: 'Choose at least one key.' };
    const box = cc.seal({ v: 1, nonce: crypto.randomBytes(16).toString('base64url'), ts: now(), items }, s.server.publicKey, 'keys');
    let r;
    try { r = await request('POST', '/v1/keys', { box }); } catch (e) { return { ok: false, error: e.message }; }
    const stored = (r && r.stored) || [];
    const s2 = load();
    const others = (s2.keysSent || []).filter((k) => !stored.some((x) => x.id === k.id));
    s2.keysSent = [...others, ...stored.map((x) => ({ id: x.id, kind: x.kind, name: x.name, at: now() }))];
    save(s2);
    return { ok: true, stored: stored.map(({ id, kind, name, model, keyHint }) => ({ id, kind, name, model, keyHint })) };
  }

  async function revokeKey(id) {
    let r;
    try { r = await request('DELETE', `/v1/keys/${encodeURIComponent(id)}`); } catch (e) { return { ok: false, error: e.message }; }
    const s = load();
    s.keysSent = id === 'all' ? [] : (s.keysSent || []).filter((k) => k.id !== id);
    save(s);
    return { ok: true, removed: (r && r.removed) || 0 };
  }

  // ---------------- Run on server ----------------

  async function upsertChat(conv) {
    let res = null;
    // A failed save is reported (failed: true), not hidden: a caller that acks a server result must not do so after one.
    try { res = await sessionDb().upsertConversation(conv); } catch (e) { res = { ok: false, failed: true, error: (e && e.message) || 'save failed' }; }
    // A chat in "Recently deleted" keeps its saved copy up to date but is not shown again.
    try { if (typeof sessionDb().isTrashed === 'function' && await sessionDb().isTrashed(conv.id)) return res; } catch (_) {}
    broadcast({ type: 'scheduled-session', convId: conv.id, conversation: conv });
    return res;
  }

  /** Hand a chat's next message to the server. The chat shows it as running until the result comes back. */
  async function submitTask({ chatId = '', prompt = '', title = '', cwd = '', repo = '', branch = '', model = '', keyId = '', permissions = { profile: 'edit' }, maxSteps = 0 } = {}) {
    const text = String(prompt || '').trim();
    if (!text) return { ok: false, error: 'Type what the server should do.' };
    let conv = null;
    if (chatId) { try { conv = await sessionDb().getConversation(chatId); } catch (_) { conv = null; } }
    const history = conv && Array.isArray(conv.messages)
      ? conv.messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant')).slice(-20).map((m) => ({ role: m.role, content: textOf(m.content).slice(0, 8000) }))
      : [];
    let r;
    try {
      r = await request('POST', '/v1/tasks', { prompt: text, title: title || (conv && conv.title) || text.split('\n')[0].slice(0, 80), chatId, cwd, repo, branch, model, keyId, permissions, maxSteps, history });
    } catch (e) { return { ok: false, error: e.message }; }
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'The server refused the task.' };
    const task = r.task;
    const at = now();
    const id = chatId || `srv_${task.id}`;
    // The network call took a while: re-read the chat so messages typed meanwhile are kept.
    if (chatId) { try { const fresh = await sessionDb().getConversation(chatId); if (fresh) conv = fresh; } catch (_) {} }
    const next = conv ? { ...conv, messages: [...(conv.messages || [])] } : { id, title: `🖥 ${task.title}`, cwd: '', createdAt: at, messages: [] };
    next.messages.push({ id: `${task.id}_u`, role: 'user', content: text, ts: at });
    next.messages.push({ id: `${task.id}_a`, role: 'assistant', content: `🖥 Running on your server (task ${task.id}). You can close the lid: the result comes back here the next time this Mac is online.`, serverTask: { id: task.id, status: task.status }, ts: at + 1 });
    next.updatedAt = Math.max(Number(next.updatedAt) || 0, Number(conv && conv.updatedAt) || 0, at + 1, Date.now());
    await upsertChat(next);
    const s = load();
    s.tasks[task.id] = { chatId: id, title: task.title, submittedAt: at, status: task.status, collected: false };
    save(s);
    return { ok: true, task, chatId: id };
  }

  async function listTasks() {
    const s = load();
    let remote = [];
    try { remote = (await request('GET', '/v1/tasks?limit=30')).tasks || []; } catch (e) { return { ok: false, error: e.message, tasks: [] }; }
    return { ok: true, tasks: remote.map((t) => ({ ...t, local: s.tasks[t.id] || null })) };
  }

  async function cancelTask(id) {
    try { return await request('POST', `/v1/tasks/${encodeURIComponent(id)}/cancel`); } catch (e) { return { ok: false, error: e.message }; }
  }

  /** Bring every finished, not yet collected task back into its chat, then mark it collected there. */
  async function collectResults() {
    let list = [];
    try { list = (await request('GET', '/v1/tasks?uncollected=1&limit=100')).tasks || []; } catch (e) { return { ok: false, error: e.message, collected: 0 }; }
    let collected = 0;
    // The loop awaits the network and the chat store, so other calls (push an automation, unpair, turn
    // sync on) save in the meantime. Collect only this pass's task updates and merge them into a fresh
    // read at the end; writing back the copy read here undid those saves (hunt, 12 Dec 2026).
    const updates = {};
    for (const t of list) {
      if (t.origin === 'schedule') { try { await request('POST', `/v1/tasks/${t.id}/ack`); } catch (_) {} continue; }
      const local = load().tasks[t.id] || {};
      const chatId = local.chatId || t.chatId || `srv_${t.id}`;
      let conv = null;
      try { conv = await sessionDb().getConversation(chatId); } catch (_) { conv = null; }
      if (!conv) conv = { id: chatId, title: `🖥 ${t.title}`, createdAt: t.createdAt, messages: [{ id: `${t.id}_u`, role: 'user', content: t.promptPreview || t.title, ts: t.createdAt }] };
      const ok = t.status === 'succeeded';
      const body = ok
        ? String((t.result && t.result.text) || '(the task finished with no report)')
        : `The task on your server ${t.status === 'cancelled' ? 'was cancelled' : t.status === 'interrupted' ? 'was interrupted' : 'failed'}${t.error ? `: ${t.error}` : '.'}${t.result && t.result.text ? `\n\n${t.result.text}` : ''}`;
      const msg = { id: `${t.id}_a`, role: 'assistant', content: body, model: (t.result && t.result.model) || undefined, serverTask: { id: t.id, status: t.status, durationMs: t.durationMs, toolCount: t.result && t.result.toolCount }, ts: t.finishedAt || now() };
      const messages = [...(conv.messages || [])];
      const at = messages.findIndex((m) => m && m.id === msg.id);
      if (at >= 0) messages[at] = msg; else messages.push(msg);
      // Monotonic: a server clock behind this Mac must not make the saved row look older and get kept as-is.
      const saved = await upsertChat({ ...conv, messages, updatedAt: Math.max(Number(conv.updatedAt) || 0, Number(msg.ts) || 0, Date.now()) });
      if (saved && (saved.kept || saved.failed || saved.ok === false)) continue; // the store kept its older copy or the save failed: do not ack, retry next time
      try { await request('POST', `/v1/tasks/${t.id}/ack`); } catch (_) {}
      updates[t.id] = { ...local, chatId, status: t.status, collected: true, collectedAt: now() };
      collected++;
    }
    const s = load();
    if (!s.server) return { ok: true, collected }; // unpaired while this ran: do not bring the old record back
    for (const [id, v] of Object.entries(updates)) s.tasks[id] = { ...(s.tasks[id] || {}), ...v };
    // Keep the local list short.
    const ids = Object.keys(s.tasks);
    if (ids.length > 200) for (const id of ids.slice(0, ids.length - 200)) delete s.tasks[id];
    save(s);
    return { ok: true, collected };
  }

  // ---------------- scheduled automations ----------------

  /** Push chosen automations to the server. They keep their ids; the server runs them while the Mac is off. */
  async function pushSchedules({ ids = [], permissions = { profile: 'edit' }, serverCwd = '' } = {}) {
    const all = scheduler().list();
    const chosen = all.filter((t) => ids.includes(t.id));
    if (!chosen.length) return { ok: false, error: 'Choose at least one automation.' };
    const tasks = chosen.map((t) => ({ ...t, serverPermissions: permissions, serverCwd }));
    let r;
    try { r = await request('POST', '/v1/schedules', { tasks }); } catch (e) { return { ok: false, error: e.message }; }
    const s = load();
    for (const res of (r && r.results) || []) if (res.ok) s.pushed[res.id] = { at: now(), permissions };
    save(s);
    installRunGate();
    try { await heartbeat(); } catch (_) {}
    return { ok: Boolean(r && r.ok), results: (r && r.results) || [] };
  }

  async function unpushSchedule(id) {
    try { await request('DELETE', `/v1/schedules/${encodeURIComponent(id)}`); } catch (e) { return { ok: false, error: e.message }; }
    const s = load();
    delete s.pushed[id];
    save(s);
    return { ok: true };
  }

  async function heartbeat() {
    const s = load();
    if (!s.server || !Object.keys(s.pushed || {}).length) return { ok: true, skipped: true };
    return request('POST', '/v1/schedules/lease', { device: 'desktop' });
  }

  async function releaseLease() {
    const s = load();
    if (!s.server || !Object.keys(s.pushed || {}).length) return { ok: true, skipped: true };
    try { return await request('DELETE', '/v1/schedules/lease'); } catch (e) { return { ok: false, error: e.message }; }
  }

  /** Before the Mac runs a pushed automation's slot, claim it on the server (first claim wins). */
  async function gate(task, trigger) {
    const s = load();
    if (!s.server || !s.pushed || !s.pushed[task.id]) return null;
    if (!['scheduled', 'missed', 'retry'].includes(trigger) || !task.nextRunAt) return null;
    try {
      const r = await request('POST', '/v1/schedules/claim', { taskId: task.id, slot: task.nextRunAt });
      return r && r.ok === false ? { skip: true, reason: 'This slot already ran on your server.' } : null;
    } catch (_) {
      return null; // the server cannot be reached, so it cannot be running it either
    }
  }
  function installRunGate() { try { scheduler().setRunGate(gate); } catch (_) {} }

  /** Server runs of pushed automations, added to their history here and shown as automation chats. */
  async function pullScheduleRuns() {
    const s = load();
    if (!s.server || !Object.keys(s.pushed || {}).length) return { ok: true, imported: 0 };
    let r;
    try { r = await request('GET', `/v1/schedules/runs?since=${Number(s.runsSince) || 0}`); } catch (e) { return { ok: false, error: e.message, imported: 0 }; }
    let imported = 0;
    // Hunt 58: the cursor moves past a run only once it is saved. A failed history or chat save (disk full, a
    // locked database) used to be skipped while runsSince still moved to the server's "now": that run was lost.
    // The chat is saved first and the history entry second, so a retry (deduplicated by run id) completes both.
    let firstFailedAt = null;
    const local = new Map(scheduler().list().map((t) => [t.id, t]));
    const runs = ((r && r.runs) || []).slice().sort((a, b) => (Number(a.completedAt) || 0) - (Number(b.completedAt) || 0));
    for (const run of runs) {
      const t = local.get(run.taskId);
      if (!t) continue;
      const runId = `srv_${run.runId}`;
      if ((t.runs || []).some((x) => x && x.runId === runId)) continue; // already imported (chat and history)
      let saved;
      try {
        saved = await upsertChat({
          id: `srvrun_${run.runId}`,
          title: `🕒 ${t.name || 'Automation'} (on your server)`,
          createdAt: run.startedAt,
          updatedAt: run.completedAt,
          automationId: t.id,
          automationName: t.name,
          triggerReason: 'server',
          messages: [
            { id: `srvrun_${run.runId}_u`, role: 'user', content: t.prompt, ts: run.startedAt },
            { id: `srvrun_${run.runId}_a`, role: 'assistant', content: run.status === 'failed' ? `The run on your server failed: ${run.error || 'unknown error'}` : (run.output || '(no output)'), model: run.model || undefined, ts: run.completedAt },
          ],
        });
      } catch (e) { saved = { ok: false, failed: true, error: e && e.message }; }
      let res = null;
      if (!(saved && saved.failed)) {
        try { res = scheduler().importRun(run.taskId, { ...run, runId, convId: `srvrun_${run.runId}` }); } catch (e) { res = { ok: false, error: e && e.message }; }
      }
      if (!res || !res.ok) {
        if (firstFailedAt == null) firstFailedAt = Number(run.completedAt) || 0;
        continue;
      }
      if (!res.duplicate) imported++;
    }
    const s2 = load();
    const prev = Number(s2.runsSince) || 0;
    // The server lists runs that completed after `since`: stop just before the first run that did not save.
    if (firstFailedAt == null) s2.runsSince = Number(r && r.now) || prev;
    else s2.runsSince = Math.max(prev, firstFailedAt - 1);
    save(s2);
    return firstFailedAt == null ? { ok: true, imported } : { ok: false, imported, error: 'Some server runs could not be saved here; they are tried again on the next check.' };
  }

  // ---------------- session sync ----------------

  const FP_NOTE = 'Compare this fingerprint on each device (read it out or message it over another channel). Different values mean a device holds a different group key (the key was handed over without authentication).';
  function syncKeys() {
    try { const raw = secrets().get(SYNC_SECRET); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }
  function syncRequest(keys) {
    const s = load();
    return (method, endpoint, body) => env().remoteFetch({ url: s.server.url, token: keys.deviceToken }, method, endpoint, body);
  }

  /** Turn sync on for this Mac. The first device makes the group key; later devices join (joinSync). */
  async function enableSync({ deviceName = 'Mac', reset = false } = {}) {
    const s = load();
    if (!s.server) return { ok: false, error: 'Pair with your server first.' };
    let keys = syncKeys();
    if (!keys) {
      let devices = [];
      try { devices = ((await request('GET', '/v1/sync/devices')).devices || []).filter((d) => !d.revoked); } catch (e) { return { ok: false, error: e.message }; }
      if (devices.length && !reset) return { ok: false, needsJoin: true, error: 'Sync is already set up on this server by another device. Join from that device, or start over (the old synced history stays unreadable).' };
      if (reset) for (const d of devices) { try { await request('DELETE', `/v1/sync/devices/${d.id}`); } catch (_) {} }
      const dk = syncEngine.newDeviceKeys({ withGroupKey: true });
      let r;
      try { r = await request('POST', '/v1/sync/devices', { name: deviceName, publicKey: dk.publicKey, wrappedKey: syncEngine.sealGroupKeyFor(dk.groupKey, dk.publicKey) }); } catch (e) { return { ok: false, error: e.message }; }
      keys = { deviceId: r.deviceId, deviceToken: r.deviceToken, publicKey: dk.publicKey, privateKey: dk.privateKey, groupKey: dk.groupKey };
      try { secrets().set(SYNC_SECRET, JSON.stringify(keys)); } catch (e) {
        // The keys could not be stored here: remove the device the server just registered, or every later try
        // would say "already set up by another device" (round 15).
        try { await request('DELETE', `/v1/sync/devices/${r.deviceId}`); } catch (_) {}
        return { ok: false, error: 'Sync was not turned on: the sync keys could not be saved on this computer (' + ((e && e.message) || 'error') + ').' };
      }
    }
    const s2 = load();
    s2.sync = { ...(s2.sync || {}), enabled: true, deviceId: keys.deviceId, state: (s2.sync && s2.sync.state) || {} };
    save(s2);
    return { ok: true, deviceId: keys.deviceId };
  }

  /** Short, groupable fingerprint of the group key (first 8 bytes of its sha256, hex in groups of 4). Devices that share
   *  one group key show the same value, so users can compare them out of band (the wrapped key itself is unauthenticated). */
  function groupKeyFingerprint(groupKey) {
    try {
      const raw = Buffer.isBuffer(groupKey) ? groupKey : Buffer.from(String(groupKey || ''), 'base64');
      if (!raw.length) return '';
      return require('crypto').createHash('sha256').update(raw).digest('hex').slice(0, 16).replace(/(.{4})(?=.)/g, '$1 ');
    } catch (_) { return ''; }
  }

  /** Turn sync off. With forget:true this device is also removed from the server and its keys deleted here, but only when
   *  the server confirmed the removal; otherwise nothing is forgotten (it would leave "already set up by another device").
   *  forgetLocalOnly:true deletes the local keys and state without reaching the server (the device row stays there). */
  async function disableSync({ forget = false, forgetLocalOnly = false } = {}) {
    const s = load();
    const keys = syncKeys();
    if ((forget || forgetLocalOnly) && keys && s.server) {
      let removed = false;
      if (!forgetLocalOnly) {
        try { await request('DELETE', `/v1/sync/devices/${keys.deviceId}`); removed = true; } catch (_) { removed = false; }
        if (!removed) return { ok: false, error: 'Could not reach the server to remove this device, so nothing was forgotten: the sync keys and settings are still here. Try again when the server is reachable, or choose "forget on this computer only" (the server will still list this device).' };
      }
      try { secrets().del(SYNC_SECRET); } catch (_) {}
      const s2 = load();
      s2.sync = {};
      save(s2);
      return { ok: true, forgotten: true, serverRemoved: removed };
    }
    s.sync = { ...(s.sync || {}), enabled: false };
    save(s);
    return { ok: true };
  }

  /** Invite another device (a phone, another Mac) by its public key; returns the invitation for it. */
  async function addSyncDevice({ name = 'Phone', publicKey = '' } = {}) {
    const keys = syncKeys();
    const s = load();
    if (!keys || !s.server) return { ok: false, error: 'Turn sync on here first.' };
    let r;
    try { r = await request('POST', '/v1/sync/devices', { name, publicKey: String(publicKey).trim(), wrappedKey: syncEngine.sealGroupKeyFor(keys.groupKey, String(publicKey).trim()) }); } catch (e) { return { ok: false, error: e.message }; }
    return { ok: true, deviceId: r.deviceId, groupKeyFingerprint: groupKeyFingerprint(keys.groupKey), fingerprintNote: FP_NOTE, invitation: 'akron-sync:1:' + toB64url(JSON.stringify({ u: s.server.url, d: r.deviceToken })), fingerprint: cc.fingerprint(String(publicKey).trim()) };
  }

  /** Joining device, step 1: make this device's key pair and show its public key to an existing device. */
  function prepareJoin() {
    const dk = syncEngine.newDeviceKeys();
    secrets().set(SYNC_PENDING, JSON.stringify(dk));
    return { ok: true, publicKey: dk.publicKey, fingerprint: cc.fingerprint(dk.publicKey) };
  }

  /** Joining device, step 2: the invitation from the existing device unlocks the group key. */
  async function joinSync({ invitation = '' } = {}) {
    let pend = null;
    try { pend = JSON.parse(secrets().get(SYNC_PENDING) || 'null'); } catch (_) { pend = null; }
    if (!pend) return { ok: false, error: 'Start with "Join from another device" so this device has its key.' };
    const s = load();
    if (!s.server) return { ok: false, error: 'Pair with your server first.' };
    let inv;
    try { inv = parseJoin(invitation); } catch (e) { return { ok: false, error: e.message }; }
    let me;
    try { me = await env().remoteFetch({ url: s.server.url, token: inv.deviceToken }, 'GET', '/v1/sync/me'); } catch (e) { return { ok: false, error: e.message }; }
    let groupKey;
    try { groupKey = syncEngine.openGroupKey(me.wrappedKey, pend.privateKey); } catch (_) { return { ok: false, error: 'This invitation was made for another device key.' }; }
    const keys = { deviceId: me.deviceId, deviceToken: inv.deviceToken, publicKey: pend.publicKey, privateKey: pend.privateKey, groupKey };
    secrets().set(SYNC_SECRET, JSON.stringify(keys));
    try { secrets().del(SYNC_PENDING); } catch (_) {}
    const s2 = load();
    s2.sync = { enabled: true, deviceId: keys.deviceId, state: {} };
    save(s2);
    return { ok: true, deviceId: keys.deviceId, groupKeyFingerprint: groupKeyFingerprint(groupKey), fingerprintNote: FP_NOTE };
  }

  async function listSyncDevices() {
    try {
      const me = (syncKeys() || {}).deviceId || '';
      const fp = groupKeyFingerprint((syncKeys() || {}).groupKey);
      const devices = ((await request('GET', '/v1/sync/devices')).devices || []).map((d) => (d && d.id === me ? { ...d, groupKeyFingerprint: fp } : d));
      return { ok: true, devices, me, groupKeyFingerprint: fp, fingerprintNote: FP_NOTE };
    } catch (e) { return { ok: false, error: e.message, devices: [] }; }
  }
  /** Revoke a device. The sync engine has one group key and no key epochs, so the key is NOT rotated: a revoked device
   *  can still read history it already holds (and anything sealed with that key). Full rotation = start over. */
  async function revokeSyncDevice(id) {
    try {
      const r = await request('DELETE', `/v1/sync/devices/${encodeURIComponent(id)}`);
      return { ...(r && typeof r === 'object' ? r : {}), ok: !(r && r.ok === false), keyNotRotated: true, message: 'Device revoked: it can no longer reach the server. The sync key was not rotated, so that device can still read the history it already has. For full rotation, turn sync off with "forget", start over with a reset (enableSync reset:true on one device), and join your other devices again; the old synced history then stays unreadable.' };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  const SYNC_BATCH = 500;
  function localAdapter() {
    return {
      // Oldest first and in batches: taking the 500 newest and then moving `since` to now left every older
      // chat unsynced for good on a first sync (hunt, 12 Dec 2026). The engine walks on from the last row.
      // Keyset paging (time, id): 500+ chats sharing one timestamp no longer stall the walk.
      keyset: true,
      listChanged: async (since, afterId) => {
        const rows = await sessionDb().listChangedSince(Number(since || 0), { limit: SYNC_BATCH, afterId: afterId || undefined });
        return rows.map((r) => ({ id: r.id, updatedAt: Number(r.updated_at || 0) }));
      },
      batch: SYNC_BATCH,
      get: async (id) => { try { return await sessionDb().getConversation(id); } catch (_) { return null; } },
      upsert: async (conv) => upsertChat(conv),
    };
  }

  // Hunt 58: one sync at a time. The background tick and a manual "Sync now" overlapped, and each saveState
  // overwrote the other's sync.state (sent ids lost, items sent again). A second caller shares the running pass.
  let syncInFlight = null;
  function syncNow() {
    if (!syncInFlight) syncInFlight = syncOnce().finally(() => { syncInFlight = null; });
    return syncInFlight;
  }
  async function syncOnce() {
    const s = load();
    if (!s.server || !s.sync || !s.sync.enabled) return { ok: true, skipped: true };
    const keys = syncKeys();
    if (!keys) return { ok: false, error: 'This Mac has no sync key; turn sync off and on again.' };
    const engine = syncEngine.createSyncEngine({
      request: syncRequest(keys),
      keys: { deviceId: keys.deviceId, groupKey: Buffer.from(keys.groupKey, 'base64') },
      state: s.sync.state || {},
      saveState: (st) => { const cur = load(); cur.sync = { ...(cur.sync || {}), state: st }; save(cur); },
      local: localAdapter(),
      now,
    });
    try {
      const r = await engine.tick();
      const cur = load();
      cur.sync = { ...(cur.sync || {}), lastAt: now(), lastError: '' };
      save(cur);
      return { ok: true, pushed: r.pushed, pulled: r.pulled };
    } catch (e) {
      const cur = load();
      cur.sync = { ...(cur.sync || {}), lastError: e.message };
      save(cur);
      return { ok: false, error: e.message };
    }
  }

  /** One background pass: lease heartbeat, results, automation runs, sync. Never throws. */
  async function backgroundTick() {
    const s = load();
    if (!s.server) return { ok: true, paired: false };
    const out = {};
    try { out.heartbeat = await heartbeat(); } catch (e) { out.heartbeat = { ok: false, error: e.message }; }
    try { out.results = await collectResults(); } catch (e) { out.results = { ok: false, error: e.message }; }
    try { out.runs = await pullScheduleRuns(); } catch (e) { out.runs = { ok: false, error: e.message }; }
    try { out.sync = await syncNow(); } catch (e) { out.sync = { ok: false, error: e.message }; }
    return { ok: true, ...out };
  }

  return {
    pair, unpair, status, listSendable, sendKeys, revokeKey,
    submitTask, listTasks, cancelTask, collectResults,
    pushSchedules, unpushSchedule, heartbeat, releaseLease, gate, installRunGate, pullScheduleRuns,
    enableSync, disableSync, addSyncDevice, prepareJoin, joinSync, listSyncDevices, revokeSyncDevice, syncNow,
    backgroundTick, load,
  };
}

module.exports = { createCloudClient, parsePairing, parseJoin, isSecureServerUrl, PROFILE_ID };
