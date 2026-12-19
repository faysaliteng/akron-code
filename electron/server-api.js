'use strict';
// HTTP routes of the Akron Server (roadmap Phase 7), mounted on the remote server (remote-server.js).
// Every route needs the server token (constant-time Bearer check in remote-server.js), except the
// session-sync log routes, which also take a device token that is good for nothing else.
//
//   GET    /v1/server/info                  identity (public key + fingerprint), limits, what is stored
//   POST   /v1/keys        { box }          a key transfer sealed to this server   GET /v1/keys   DELETE /v1/keys/:id|all
//   POST   /v1/tasks                        submit { prompt, cwd | repo, branch, model, keyId, permissions, maxSteps, chatId, title, history }
//   GET    /v1/tasks[?uncollected=1&chatId=]  list     GET /v1/tasks/:id   GET /v1/tasks/:id/events?after=n
//   GET    /v1/tasks/:id/stream             server-sent events until the task ends
//   POST   /v1/tasks/:id/cancel | /ack
//   POST   /v1/schedules { tasks }          GET /v1/schedules   DELETE /v1/schedules/:id
//   POST   /v1/schedules/lease | DELETE     the app's heartbeat (server leaves slots to the Mac meanwhile)
//   POST   /v1/schedules/claim { taskId, slot }   GET /v1/schedules/runs?since=ms
//   POST   /v1/sync/devices                 GET /v1/sync/devices   DELETE /v1/sync/devices/:id
//   GET    /v1/sync/me | /v1/sync/changes?since= | /v1/sync/logs/:logId?after=   POST /v1/sync/logs/:logId
const SYNC_DEVICE_ROUTES = /^\/v1\/sync\/(me|changes|logs\/[a-f0-9]{16,64})$/;

// Hunt 58: ?limit= was passed through as is (limit=1e9 or a negative number); it is now 1..MAX_TASK_LIST.
const MAX_TASK_LIST = 500;
function clampLimit(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return 50;
  return Math.min(n, MAX_TASK_LIST);
}
// An event stream whose client does not read: once this much is waiting in the socket buffer, the stream ends
// (the client reconnects with ?after= and loses nothing) instead of the server holding it all in memory.
const MAX_STREAM_BACKLOG = 4 * 1024 * 1024;

function createServerApi({ vault, tasks, schedules = null, sync = null, version = '' } = {}) {
  // Kill switch (remote.OFF): end open SSE streams and cancel every task still queued or running.
  const openStreams = new Set();
  function cancelAllTasks() {
    try {
      for (const t of tasks.list({ limit: 1000 }) || []) {
        if (t && (t.status === 'queued' || t.status === 'running')) { try { tasks.cancel(t.id); } catch (_) {} }
      }
    } catch (_) {}
  }
  function onKill(active) {
    if (!active) return;
    for (const end of [...openStreams]) { try { end(); } catch (_) {} }
    cancelAllTasks();
  }
  let offKill = () => {};
  try { offKill = require('./remote-server').onKillSwitch(onKill); } catch (_) {}
  function close() { try { offKill(); } catch (_) {} offKill = () => {}; for (const end of [...openStreams]) { try { end(); } catch (_) {} } }

  /** True when an unauthenticated (by server token) request may still be served here. */
  function acceptsDeviceToken(pathname) { return Boolean(sync) && SYNC_DEVICE_ROUTES.test(pathname); }

  async function handle(req, res, { authed, bearer, sendJson, readJsonBody, url }) {
    const p = url.pathname;
    const m = req.method;
    const q = url.searchParams;

    // ---- session sync (device token or server token) ----
    if (sync && p.startsWith('/v1/sync/')) {
      const device = authed ? { id: 'owner', name: 'Server token' } : sync.authDevice(bearer);
      if (!device) return sendJson(res, 401, { ok: false, error: 'Unauthorized' }), true;
      if (m === 'GET' && p === '/v1/sync/me') {
        const me = authed ? null : sync.me(device.id);
        return sendJson(res, me ? 200 : 404, me ? { ok: true, ...me } : { ok: false, error: 'Use a device token.' }), true;
      }
      if (m === 'GET' && p === '/v1/sync/changes') return sendJson(res, 200, { ok: true, ...sync.changes(Number(q.get('since')) || 0) }), true;
      const lm = /^\/v1\/sync\/logs\/([a-f0-9]{16,64})$/.exec(p);
      if (lm && m === 'GET') return sendJson(res, 200, { ok: true, events: sync.read(lm[1], Number(q.get('after')) || 0) }), true;
      if (lm && m === 'POST') {
        const b = await readJsonBody(req);
        return sendJson(res, 200, sync.append(lm[1], b.events, device.id)), true;
      }
      if (!authed) return sendJson(res, 401, { ok: false, error: 'Unauthorized' }), true;
      if (m === 'POST' && p === '/v1/sync/devices') {
        const b = await readJsonBody(req);
        try { return sendJson(res, 200, { ok: true, ...sync.addDevice(b) }), true; } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }), true; }
      }
      if (m === 'GET' && p === '/v1/sync/devices') return sendJson(res, 200, { ok: true, devices: sync.listDevices() }), true;
      const dm = /^\/v1\/sync\/devices\/([a-z0-9]{6,32})$/.exec(p);
      if (dm && m === 'DELETE') return sendJson(res, 200, sync.revokeDevice(dm[1])), true;
      return false;
    }
    if (!authed) return false;

    if (m === 'GET' && p === '/v1/server/info') {
      const id = vault.publicInfo();
      return sendJson(res, 200, {
        ok: true,
        kind: 'akron-server',
        version,
        publicKey: id.publicKey,
        fingerprint: id.fingerprint,
        stepLimit: tasks.stepLimit,
        keys: vault.list(),
        schedules: schedules ? schedules.list().length : 0,
        macActive: schedules ? schedules.macActive() : false,
        syncDevices: sync ? sync.listDevices().filter((d) => !d.revoked).length : 0,
      }), true;
    }

    // ---- keys ----
    if (p === '/v1/keys' && m === 'POST') {
      const b = await readJsonBody(req);
      try { return sendJson(res, 200, vault.importSealed(b.box)), true; } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }), true; }
    }
    if (p === '/v1/keys' && m === 'GET') return sendJson(res, 200, { ok: true, keys: vault.list() }), true;
    const km = /^\/v1\/keys\/([A-Za-z0-9_.:-]{1,64})$/.exec(p);
    if (km && m === 'DELETE') return sendJson(res, 200, vault.revoke(km[1])), true;

    // ---- tasks ----
    if (p === '/v1/tasks' && m === 'POST') {
      const b = await readJsonBody(req);
      const r = tasks.submit({ ...b, origin: 'app' });
      return sendJson(res, r.ok ? 200 : 400, r), true;
    }
    if (p === '/v1/tasks' && m === 'GET') {
      return sendJson(res, 200, { ok: true, tasks: tasks.list({ limit: clampLimit(q.get('limit')), uncollected: q.get('uncollected') === '1', chatId: q.get('chatId') || '' }) }), true;
    }
    const tm = /^\/v1\/tasks\/(tsk_[a-z0-9]{6,40})(?:\/(events|stream|cancel|ack|result))?$/.exec(p);
    if (tm) {
      const [, id, sub] = tm;
      if (!sub && m === 'GET') { const t = tasks.get(id); return sendJson(res, t ? 200 : 404, t ? { ok: true, task: t } : { ok: false, error: 'No such task.' }), true; }
      if (sub === 'result' && m === 'GET') {
        const t = tasks.get(id);
        if (!t) return sendJson(res, 404, { ok: false, error: 'No such task.' }), true;
        return sendJson(res, 200, { ok: true, status: t.status, result: t.result, error: t.error }), true;
      }
      if (sub === 'events' && m === 'GET') { const e = tasks.events(id, Number(q.get('after')) || 0); return sendJson(res, e ? 200 : 404, e ? { ok: true, ...e } : { ok: false, error: 'No such task.' }), true; }
      if (sub === 'cancel' && m === 'POST') return sendJson(res, 200, tasks.cancel(id)), true;
      if (sub === 'ack' && m === 'POST') return sendJson(res, 200, tasks.ack(id)), true;
      if (sub === 'stream' && m === 'GET') return stream(req, res, id, Number(q.get('after')) || 0, sendJson), true;
    }

    // ---- scheduled automations ----
    if (schedules && p.startsWith('/v1/schedules')) {
      if (p === '/v1/schedules' && m === 'POST') { const b = await readJsonBody(req); return sendJson(res, 200, schedules.upsert(b.tasks)), true; }
      if (p === '/v1/schedules' && m === 'GET') return sendJson(res, 200, { ok: true, schedules: schedules.list(), macActive: schedules.macActive() }), true;
      if (p === '/v1/schedules/lease' && m === 'POST') { const b = await readJsonBody(req); return sendJson(res, 200, schedules.heartbeat(b)), true; }
      if (p === '/v1/schedules/lease' && m === 'DELETE') return sendJson(res, 200, schedules.release()), true;
      if (p === '/v1/schedules/claim' && m === 'POST') { const b = await readJsonBody(req); return sendJson(res, 200, schedules.claim(String(b.taskId || ''), Number(b.slot) || 0, 'desktop')), true; }
      if (p === '/v1/schedules/runs' && m === 'GET') return sendJson(res, 200, { ok: true, ...schedules.runs(Number(q.get('since')) || 0) }), true;
      const sm = /^\/v1\/schedules\/([A-Za-z0-9_.-]{1,80})$/.exec(p);
      if (sm && m === 'DELETE') return sendJson(res, 200, schedules.remove(sm[1])), true;
    }
    return false;
  }

  function stream(req, res, id, after, sendJson) {
    const first = tasks.events(id, after);
    if (!first) return sendJson(res, 404, { ok: false, error: 'No such task.' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    // Hunt 58: `beat` and `unsub` were consts declared after end(), so a 'done' delivered while subscribing (or an
    // early close) hit them in their temporal dead zone. They are declared first and end() copes with either unset.
    let closed = false;
    let beat = null;
    let unsub = null;
    const send = (e) => {
      if (closed) return;
      let ok = true;
      try { ok = res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`); } catch (_) { ok = true; }
      if (!ok && Number(res.writableLength) > MAX_STREAM_BACKLOG) end();
    };
    const end = () => {
      if (closed) return;
      closed = true;
      openStreams.delete(end);
      if (beat) clearInterval(beat);
      if (typeof unsub === 'function') { try { unsub(); } catch (_) {} }
      try { res.write('event: end\ndata: {}\n\n'); res.end(); } catch (_) {}
      try { res.destroy(); } catch (_) {}
    };
    openStreams.add(end);
    let last = after;
    for (const e of first.events) { send(e); last = e.seq; }
    const off = tasks.subscribe(id, (e) => {
      if (closed || e.seq <= last) return;
      last = e.seq;
      send(e);
      if (e.type === 'done') end();
    });
    if (closed) { try { if (typeof off === 'function') off(); } catch (_) {} return undefined; }
    unsub = off;
    beat = setInterval(() => { try { res.write(': keep-alive\n\n'); } catch (_) {} }, 15_000);
    if (beat.unref) beat.unref();
    req.on('close', end);
    if (first.done) end();
    return undefined;
  }

  return { handle, acceptsDeviceToken, close, cancelAllTasks };
}

module.exports = { createServerApi, clampLimit, MAX_TASK_LIST };
