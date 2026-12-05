'use strict';
// Item 46d: event automations. Two trigger types the scheduler stores but never ticks:
//
//  - webhook: a small HTTP server on 127.0.0.1 (started only while some enabled automation has a
//    webhook trigger) takes POST /hooks/<taskId>/<triggerId> with the trigger's secret token in
//    ?token=, an X-Akron-Token header, or a GitHub X-Hub-Signature-256 made with the token as the
//    webhook secret. Slack url_verification is answered; Slack retries are acknowledged and dropped.
//    The body is summarised (Slack event, GitHub event, or clipped JSON/text) and the automation
//    runs with that summary as data in front of its prompt.
//  - github: polls the project's GitHub or GitLab (with the signed-in Git account) for new issues,
//    pull request comments and failed CI runs. No public address is needed. The first poll only
//    sets the starting point, so old events never fire.
//
// State (poll start times and seen ids, the last port) lives in <dataDir>/event-triggers-state.json.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE_PORT = 31483;
const PORT_TRIES = 10;
const MAX_BODY = 256 * 1024;
const MIN_GAP_MS = 10 * 1000;
const SYNC_MS = 15 * 1000;
const POLL_CHECK_MS = 30 * 1000;
const SEEN_KEEP = 300;
const KIND_LABEL = { issue_opened: 'New issue', pr_comment: 'Pull request comment', ci_failed: 'CI failed' };

const clip = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\r\n/g, '\n').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (!x.length || x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function githubSignatureOk(raw, header, secret) {
  const h = String(header || '');
  if (!h.startsWith('sha256=') || !secret) return false;
  const want = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return sameSecret(h, want);
}

function parseBody(raw, contentType) {
  const text = raw.toString('utf8');
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    const form = Object.fromEntries(new URLSearchParams(text));
    if (form.payload) { try { return { json: JSON.parse(form.payload), text }; } catch (_) {} }
    return { json: form, text };
  }
  if (ct.includes('json') || /^\s*[[{]/.test(text)) { try { return { json: JSON.parse(text), text }; } catch (_) {} }
  return { json: null, text };
}

/** A short plain-text account of what the webhook says happened. */
function describeEvent(source, headers = {}, body = {}) {
  const j = body.json;
  const h = (k) => headers[k] || headers[k.toLowerCase()] || '';
  const ghEvent = h('x-github-event');
  if (ghEvent && j && typeof j === 'object') {
    const repo = (j.repository && j.repository.full_name) || '';
    const who = (j.sender && j.sender.login) || '';
    const lines = [`GitHub event: ${ghEvent}${j.action ? ` (${j.action})` : ''}${repo ? ` in ${repo}` : ''}${who ? ` by ${who}` : ''}`];
    const item = j.pull_request || j.issue;
    if (item) lines.push(`${j.pull_request ? 'Pull request' : 'Issue'} #${item.number}: ${clip(item.title, 200)}`, item.html_url || '');
    if (j.comment) lines.push(`Comment: ${clip(j.comment.body, 1500)}`, j.comment.html_url || '');
    else if (item && item.body && (j.action === 'opened' || j.action === 'edited')) lines.push(clip(item.body, 1500));
    if (j.workflow_run) lines.push(`Workflow "${j.workflow_run.name || ''}" ${j.workflow_run.conclusion || j.workflow_run.status || ''} on ${j.workflow_run.head_branch || ''}`, j.workflow_run.html_url || '');
    if (j.check_run) lines.push(`Check "${j.check_run.name || ''}" ${j.check_run.conclusion || j.check_run.status || ''}`, j.check_run.html_url || '');
    if (ghEvent === 'push') lines.push(`Push to ${String(j.ref || '').replace('refs/heads/', '')}: ${(j.commits || []).slice(0, 5).map((c) => clip(c.message, 120)).join(' | ')}`);
    return lines.filter(Boolean).join('\n');
  }
  if (j && typeof j === 'object' && j.type === 'event_callback' && j.event) {
    const e = j.event;
    return [`Slack event: ${e.type || ''}${e.subtype ? ` (${e.subtype})` : ''}${e.channel ? ` in channel ${e.channel}` : ''}${e.user ? ` from ${e.user}` : ''}`, clip(e.text, 3000)].filter(Boolean).join('\n');
  }
  if (j && typeof j === 'object' && j.command && j.text != null) {
    return `Slack command ${j.command}${j.user_name ? ` from ${j.user_name}` : ''}${j.channel_name ? ` in #${j.channel_name}` : ''}: ${clip(j.text, 3000)}`;
  }
  if (j && typeof j === 'object') return `Webhook${source && source !== 'generic' ? ` (${source})` : ''} payload:\n${clip(JSON.stringify(j, null, 2), 4000)}`;
  return `Webhook${source && source !== 'generic' ? ` (${source})` : ''} body:\n${clip(body.text, 4000)}`;
}

/** The text an automation gets for new repository events. */
function describeRepoEvents(events, repo) {
  const list = (events || []).slice(0, 10);
  const head = `${list.length} new event${list.length === 1 ? '' : 's'}${repo ? ` in ${repo}` : ''}${events.length > list.length ? ` (showing the first ${list.length} of ${events.length})` : ''}:`;
  return [head, ...list.map((e, i) => [
    `${i + 1}. ${KIND_LABEL[e.kind] || e.kind}: ${e.title}${e.author ? ` (by ${e.author})` : ''}`,
    e.url ? `   ${e.url}` : '',
    e.body ? '   ' + clip(e.body, 800).replace(/\n/g, '\n   ') : '',
  ].filter(Boolean).join('\n'))].join('\n');
}

function createEventTriggers(opts = {}) {
  const scheduler = opts.scheduler;
  const dataDir = opts.dataDir || process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
  const stateFile = path.join(dataDir, 'event-triggers-state.json');
  const shouldSkip = typeof opts.shouldSkip === 'function' ? opts.shouldSkip : () => false;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const repoEvents = opts.repoEvents || ((cwd, q) => require('./git-flow').repoEvents(cwd, q));
  const basePort = Number(opts.basePort) || BASE_PORT;
  const log = opts.log || (() => {});

  let server = null;
  let port = 0;
  let serverError = '';
  let starting = null;
  let syncTimer = null;
  let pollTimer = null;
  const lastFire = new Map();
  const polling = new Set();
  const lastPoll = new Map();

  const readState = () => { try { const s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); return s && typeof s === 'object' ? s : {}; } catch (_) { return {}; } };
  const writeState = (s) => { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s, null, 2)); } catch (_) {} };

  function triggersOf(type) {
    let tasks = [];
    try { tasks = scheduler.list() || []; } catch (_) {}
    const out = [];
    for (const t of tasks) {
      if (!t || t.enabled === false) continue;
      for (const tr of Array.isArray(t.triggers) ? t.triggers : []) if (tr && tr.type === type) out.push({ task: t, trg: tr });
    }
    return out;
  }

  function fireTask(task, triggerName, eventText) {
    const key = task.id;
    const t = now();
    if (lastFire.has(key) && t - lastFire.get(key) < MIN_GAP_MS) return { ok: false, status: 429, error: 'This automation ran less than 10 seconds ago.' };
    if (shouldSkip()) return { ok: false, status: 503, error: 'Another Akron window runs automations right now.' };
    lastFire.set(key, t);
    Promise.resolve()
      .then(() => scheduler.runNow(task.id, triggerName, { eventText }))
      .catch((e) => log('event trigger run failed', e && e.message));
    return { ok: true };
  }

  const send = (res, status, obj) => {
    const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': typeof obj === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store' });
    res.end(body);
  };

  function handle(req, res) {
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch (_) { send(res, 400, { ok: false, error: 'Bad address.' }); return; }
    const m = url.pathname.match(/^\/hooks\/([A-Za-z0-9_.-]{1,80})\/([A-Za-z0-9_.-]{1,80})\/?$/);
    if (!m) { send(res, 404, { ok: false, error: 'Not found.' }); return; }
    if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'Use POST.' }); return; }
    const hit = triggersOf('webhook').find((x) => x.task.id === m[1] && x.trg.id === m[2]);
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => {
      if (tooBig) return;
      size += c.length;
      if (size <= MAX_BODY) { chunks.push(c); return; }
      tooBig = true;
      res.setHeader('Connection', 'close');
      send(res, 413, { ok: false, error: 'Body too large.' });
      setImmediate(() => req.destroy());
    });
    req.on('error', () => {});
    req.on('end', () => {
      if (tooBig) return;
      const raw = Buffer.concat(chunks);
      const token = hit && hit.trg.token;
      const authed = Boolean(token) && (sameSecret(url.searchParams.get('token'), token)
        || sameSecret(req.headers['x-akron-token'], token)
        || githubSignatureOk(raw, req.headers['x-hub-signature-256'], token));
      // Unknown hook and wrong token answer the same, so ids cannot be probed.
      if (!hit || !authed) { send(res, 404, { ok: false, error: 'Not found.' }); return; }
      const body = parseBody(raw, req.headers['content-type']);
      if (body.json && body.json.type === 'url_verification' && body.json.challenge) { send(res, 200, { challenge: String(body.json.challenge) }); return; }
      if (req.headers['x-slack-retry-num']) { send(res, 200, { ok: true, ignored: 'slack retry' }); return; }
      if (req.headers['x-github-event'] === 'ping') { send(res, 200, { ok: true, pong: true }); return; }
      const r = fireTask(hit.task, 'webhook', describeEvent(hit.trg.source, req.headers, body));
      if (!r.ok) { send(res, r.status, { ok: false, error: r.error }); return; }
      send(res, 202, { ok: true, started: hit.task.id });
    });
  }

  function listenOn(p) {
    return new Promise((resolve) => {
      const s = http.createServer(handle);
      s.requestTimeout = 15000;
      s.headersTimeout = 10000;
      s.once('error', (e) => resolve({ ok: false, error: e }));
      s.listen(p, '127.0.0.1', () => resolve({ ok: true, server: s }));
    });
  }

  async function startServer() {
    if (server) return true;
    if (starting) return starting;
    starting = (async () => {
      const st = readState();
      const tries = [];
      if (st.port >= basePort && st.port < basePort + PORT_TRIES) tries.push(st.port);
      for (let i = 0; i < PORT_TRIES; i++) if (!tries.includes(basePort + i)) tries.push(basePort + i);
      for (const p of tries) {
        const r = await listenOn(p);
        if (r.ok) {
          server = r.server;
          port = p;
          serverError = '';
          if (st.port !== p) writeState({ ...readState(), port: p });
          return true;
        }
      }
      serverError = `No free port between ${basePort} and ${basePort + PORT_TRIES - 1}.`;
      return false;
    })();
    try { return await starting; } finally { starting = null; }
  }

  function stopServer() {
    if (!server) return;
    try { server.close(); } catch (_) {}
    server = null;
    port = 0;
  }

  async function pollOne({ task, trg }) {
    const key = `${task.id}:${trg.id}`;
    if (polling.has(key)) return { skipped: 'busy' };
    const t = now();
    const every = Math.max(60, Number(trg.pollSeconds) || 120) * 1000;
    if (lastPoll.has(key) && t - lastPoll.get(key) < every) return { skipped: 'not due' };
    lastPoll.set(key, t);
    if (!task.cwd) return { error: 'This automation has no project folder.' };
    polling.add(key);
    try {
      const st = readState();
      st.github = st.github || {};
      const cur = st.github[key];
      const kinds = (trg.events || []).slice().sort().join(',');
      if (!cur || cur.kinds !== kinds) {
        // First poll (or the event kinds changed): start from now, so old events never fire.
        st.github[key] = { since: t, seen: [], kinds };
        writeState(st);
        return { baseline: true };
      }
      const r = await repoEvents(task.cwd, { kinds: trg.events, since: cur.since });
      if (!r || !r.ok) {
        st.github[key] = { ...cur, error: (r && r.error) || 'Could not read the repository.', checkedAt: t };
        writeState(st);
        return { error: st.github[key].error };
      }
      const seen = new Set(cur.seen || []);
      const fresh = (r.events || []).filter((e) => e && e.id && !seen.has(e.id));
      const since = Math.max(cur.since || 0, ...((r.events || []).map((e) => Number(e.at) || 0)));
      const next = { since, seen: [...(cur.seen || []), ...fresh.map((e) => e.id)].slice(-SEEN_KEEP), kinds, checkedAt: t, error: '' };
      let fired = false;
      if (fresh.length) {
        const f = fireTask(task, 'github', describeRepoEvents(fresh, r.repo));
        fired = f.ok;
        // A run that could not start (too soon, another window) keeps the events for the next poll.
        if (!f.ok) { next.seen = cur.seen || []; next.since = cur.since; }
      }
      st.github[key] = next;
      writeState(st);
      return { events: fresh.length, fired };
    } finally {
      polling.delete(key);
    }
  }

  async function pollAll() {
    const out = [];
    for (const x of triggersOf('github')) {
      try { out.push(await pollOne(x)); } catch (e) { out.push({ error: String((e && e.message) || e) }); }
    }
    return out;
  }

  async function sync() {
    const want = triggersOf('webhook').some((x) => x.trg.token);
    if (want) await startServer(); else stopServer();
  }

  function start() {
    if (syncTimer) return;
    sync().catch(() => {});
    syncTimer = setInterval(() => { sync().catch(() => {}); }, SYNC_MS);
    pollTimer = setInterval(() => { pollAll().catch(() => {}); }, POLL_CHECK_MS);
    if (syncTimer.unref) syncTimer.unref();
    if (pollTimer.unref) pollTimer.unref();
  }

  function stop() {
    if (syncTimer) clearInterval(syncTimer);
    if (pollTimer) clearInterval(pollTimer);
    syncTimer = null;
    pollTimer = null;
    stopServer();
  }

  function info() {
    const st = readState();
    const github = {};
    for (const [k, v] of Object.entries(st.github || {})) github[k] = { checkedAt: v.checkedAt || null, error: v.error || '', since: v.since || null };
    return { running: Boolean(server), port: port || st.port || basePort, error: serverError, github };
  }

  return { start, stop, sync, info, pollAll, pollOne, handle, startServer, stopServer, get port() { return port; } };
}

let _default = null;
function startDefault(opts) {
  if (_default) return _default;
  _default = createEventTriggers(opts);
  _default.start();
  return _default;
}
function defaultInfo() { return _default ? _default.info() : { running: false, port: BASE_PORT, error: '', github: {} }; }
function stopDefault() { if (_default) { _default.stop(); _default = null; } }

module.exports = { createEventTriggers, describeEvent, describeRepoEvents, parseBody, githubSignatureOk, sameSecret, startDefault, stopDefault, defaultInfo, BASE_PORT, MAX_BODY, MIN_GAP_MS };
