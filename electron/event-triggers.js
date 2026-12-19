'use strict';
// Item 46d: event automations. Two trigger types the scheduler stores but never ticks:
//
//  - webhook: a small HTTP server on 127.0.0.1 (started only while some enabled automation has a
//    webhook trigger) takes POST /hooks/<taskId>/<triggerId> with the trigger's secret token in
//    ?token=, an X-Akron-Token header, or a GitHub X-Hub-Signature-256 made with the token as the
//    webhook secret. Slack url_verification is answered; Slack retries are acknowledged and dropped.
//    Slack webhooks (electron/slack-reply.js) also check the app's signing secret when one is saved,
//    skip bot messages and repeated events, turn an "@Akron do X" mention into the request, and can
//    answer in the message's thread with the run's result (chat.postMessage with thread_ts).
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
// Invisible marker appended to comments Akron itself posts; the poller skips pr_comment events that carry it.
const AUTOMATION_MARKER = '<!-- akron-automation -->';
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
  // Slack thread replies and the mention trigger (electron/slack-reply.js); injectable for tests.
  const slackApi = () => opts.slack || require('./slack-reply').defaultSlack();
  // Linear's webhook (electron/linear-agent.js); injectable for tests.
  const linearAgent = () => opts.linear || require('./linear-agent');

  let server = null;
  let port = 0;
  let serverError = '';
  let starting = null;
  let syncTimer = null;
  let pollTimer = null;
  const lastFire = new Map();
  // When each automation last ran (start, end): comments its own account posts during a run (or just after)
  // are the automation's replies, so they must not fire it again.
  const runWindows = new Map();
  const SELF_REPLY_GRACE_MS = 3 * 60 * 1000;
  const polling = new Set();
  const lastPoll = new Map();

  // Hunt 58: the state file is written whole through a temp file and a rename, so a crash mid-write can no
  // longer leave a truncated file that reads back as {} (every Slack dedupe id and GitHub cursor lost). The last
  // state read or written is kept in memory too: an unreadable file falls back to it, not to nothing.
  let lastState = null;
  const copyState = (s) => JSON.parse(JSON.stringify(s));
  const readState = () => {
    try {
      const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (s && typeof s === 'object' && !Array.isArray(s)) { lastState = copyState(s); return s; }
    } catch (_) {}
    return lastState ? copyState(lastState) : {};
  };
  const writeState = (s) => {
    const text = JSON.stringify(s, null, 2);
    try { lastState = JSON.parse(text); } catch (_) {}
    const tmp = `${stateFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(tmp, text, { mode: 0o600 });
      fs.renameSync(tmp, stateFile);
    } catch (_) { try { fs.unlinkSync(tmp); } catch (_) {} }
  };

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

  // Starts the run and answers whether it was accepted. runNow refuses (ok:false, alreadyRunning) in its first
  // synchronous steps, so a refusal shows up before the next macrotask; that is answered 409 (and the event is
  // not counted as handled) instead of "started" for a run that never began.
  async function fireTask(task, triggerName, eventText, { ctx = {}, onDone = null } = {}) {
    const key = task.id;
    const t = now();
    if (lastFire.has(key) && t - lastFire.get(key) < MIN_GAP_MS) return { ok: false, status: 429, error: 'This automation ran less than 10 seconds ago.' };
    if (shouldSkip()) return { ok: false, status: 503, error: 'Another Akron window runs automations right now.' };
    const hadFire = lastFire.has(key);
    const prevFire = lastFire.get(key);
    lastFire.set(key, t);
    const p = Promise.resolve().then(() => scheduler.runNow(task.id, triggerName, { eventText, fromEvent: true, ...ctx }));
    const early = await Promise.race([p.then((r) => r, () => undefined), new Promise((resolve) => setImmediate(() => resolve(undefined)))]);
    if (early && early.ok === false) {
      if (hadFire) lastFire.set(key, prevFire); else lastFire.delete(key);
      return { ok: false, status: 409, error: early.alreadyRunning ? 'This automation is already running.' : String(early.error || 'The automation could not start.') };
    }
    runWindows.set(key, { start: t, end: Infinity });
    p.then(() => { runWindows.set(key, { start: t, end: now() }); }, () => { runWindows.set(key, { start: t, end: now() }); });
    p.then((r) => { if (onDone) return onDone(r); return null; }, (e) => {
      log('event trigger run failed', e && e.message);
      if (onDone) return onDone({ ok: false, error: String((e && e.message) || e) });
      return null;
    }).catch((e) => log('event trigger reply failed', e && e.message));
    return { ok: true };
  }

  // Never throws: a reply after the socket closed (a 413 already sent, the client gone) is dropped.
  const send = (res, status, obj) => {
    if (!res || res.headersSent || res.writableEnded || res.destroyed) return;
    try {
      const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
      res.writeHead(status, { 'Content-Type': typeof obj === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch (_) {}
  };

  function handle(req, res) {
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch (_) { send(res, 400, { ok: false, error: 'Bad address.' }); return; }
    // Linear "assign to Akron" webhook (electron/linear-agent.js checks its own signature).
    if (/^\/hooks\/linear\/?$/.test(url.pathname)) {
      // A throw or a rejected promise from the Linear handler answers 500 instead of escaping (hunt 58).
      const failed = (e) => { log('linear webhook failed', e && e.message); send(res, 500, { ok: false, error: 'Webhook failed.' }); };
      try {
        const p = linearAgent().handleHttp(req, res);
        if (p && typeof p.catch === 'function') p.catch(failed);
      } catch (e) { failed(e); }
      return;
    }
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
    req.on('end', async () => {
      // Hunt 58: one guard around the whole handler. A throw from the Slack or Linear path, or fireTask, used to
      // become an unhandled rejection with the request left hanging.
      try {
        if (tooBig) return;
        const raw = Buffer.concat(chunks);
        const token = hit && hit.trg.token;
        const authed = Boolean(token) && (sameSecret(url.searchParams.get('token'), token)
          || sameSecret(req.headers['x-akron-token'], token)
          || githubSignatureOk(raw, req.headers['x-hub-signature-256'], token));
        // Unknown hook and wrong token answer the same, so ids cannot be probed.
        if (!hit || !authed) { send(res, 404, { ok: false, error: 'Not found.' }); return; }
        const isSlack = hit.trg.source === 'slack';
        if (isSlack) {
          // With the Slack app's signing secret saved, every request must carry a valid fresh signature.
          const v = slackApi().verify(raw, req.headers);
          if (!v.ok) { send(res, 401, { ok: false, error: v.reason || 'bad Slack signature' }); return; }
        }
        const body = parseBody(raw, req.headers['content-type']);
        if (body.json && body.json.type === 'url_verification' && body.json.challenge) { send(res, 200, { challenge: String(body.json.challenge) }); return; }
        // Slack re-sends an event it got no quick 2xx for (Akron was asleep, offline or restarting). A retry of
        // an event already handled is dropped; one whose event id was never seen is the first delivery that
        // reached Akron, so it runs (dropping it lost "@Akron" mentions sent while the app was closed).
        if (req.headers['x-slack-retry-num']) {
          const j = body.json;
          const firstReachedUs = isSlack && j && j.type === 'event_callback' && j.event_id && !slackSeenHas('e:' + j.event_id);
          if (!firstReachedUs) { send(res, 200, { ok: true, ignored: 'slack retry' }); return; }
        }
        if (req.headers['x-github-event'] === 'ping') { send(res, 200, { ok: true, pong: true }); return; }
        if (isSlack && body.json && body.json.type === 'event_callback') { await handleSlackEvent(hit, body, req.headers, res); return; }
        // Slack checks a slash command's address now and then with ssl_check=1; it only wants a 200.
        if (isSlack && body.json && String(body.json.ssl_check || '') === '1' && !body.json.command) { send(res, 200, ''); return; }
        if (isSlack && body.json && typeof body.json.command === 'string' && !body.json.type) { await handleSlackCommand(hit, body, res); return; }
        const r = await fireTask(hit.task, 'webhook', describeEvent(hit.trg.source, req.headers, body));
        if (!r.ok) { send(res, r.status, { ok: false, error: r.error }); return; }
        send(res, 202, { ok: true, started: hit.task.id });
      } catch (e) {
        log('webhook failed', e && e.message);
        send(res, 500, { ok: false, error: 'Webhook failed.' });
      }
    });
  }

  // A Slack event: skip bots and repeats, turn "@Akron do X" into the request, and (when the trigger
  // says so and a bot token is saved) answer in the message's thread.
  // Seen event ids, message keys and command ids are kept in the state file for two hours, so a Slack
  // retry that arrives after a restart is still known.
  const SLACK_SEEN_KEEP = 500;
  const SLACK_SEEN_MS = 2 * 60 * 60 * 1000;
  let slackSeen = null;
  function slackSeenMap() {
    if (slackSeen) return slackSeen;
    slackSeen = new Map();
    const saved = readState().slackSeen;
    const cutoff = now() - SLACK_SEEN_MS;
    if (saved && typeof saved === 'object') for (const [k, t] of Object.entries(saved)) if (Number(t) > cutoff) slackSeen.set(k, Number(t));
    return slackSeen;
  }
  const slackSeenHas = (key) => Boolean(key) && slackSeenMap().has(key);
  function slackFirstTime(key) {
    if (!key) return true;
    const seen = slackSeenMap();
    if (seen.has(key)) return false;
    seen.set(key, now());
    while (seen.size > SLACK_SEEN_KEEP) seen.delete(seen.keys().next().value);
    writeState({ ...readState(), slackSeen: Object.fromEntries(seen) });
    return true;
  }
  function slackForget(key) {
    if (!key) return;
    const seen = slackSeenMap();
    if (!seen.delete(key)) return;
    writeState({ ...readState(), slackSeen: Object.fromEntries(seen) });
  }
  async function handleSlackEvent(hit, body, headers, res) {
    const sr = require('./slack-reply');
    const trg = hit.trg;
    const ev = sr.classifyEvent(body.json, trg);
    if (ev.action !== 'run') { send(res, 200, { ok: true, ignored: ev.reason }); return; }
    const evKey = ev.eventId && 'e:' + ev.eventId;
    const msgKey = ev.msgKey && 'm:' + ev.msgKey;
    const freshEvent = slackFirstTime(evKey);
    if (!freshEvent || !slackFirstTime(msgKey)) { if (freshEvent) slackForget(evKey); send(res, 200, { ok: true, ignored: 'duplicate event' }); return; }
    const slack = slackApi();
    const reply = Boolean((trg.slackReply || trg.slackMention) && ev.channel && slack.botToken());
    const post = (text) => slack.postInThread(ev.channel, ev.threadTs, text).catch((e) => log('slack reply failed', e && e.message));
    const eventText = ev.mention ? sr.describeMention(ev) : describeEvent('slack', headers, body);
    let ackSent = null; // the result goes after the "Working on it…" note, never before it
    const r = await fireTask(hit.task, 'webhook', eventText, {
      ctx: ev.mention ? { eventKind: 'slack_mention' } : {},
      onDone: reply ? (out) => Promise.resolve(ackSent).then(() => post(sr.resultText(out))) : null,
    });
    if (!r.ok) {
      // A refused run is not "seen": Slack's retry (or a later delivery) may still run it.
      slackForget(evKey); slackForget(msgKey);
      // Slack would retry a non-2xx answer (and retries are dropped), so say why in the thread instead.
      if (reply) post(`:hourglass: ${r.error}`);
      send(res, reply ? 200 : r.status, { ok: false, error: r.error });
      return;
    }
    if (reply && trg.slackAck) ackSent = post(sr.ACK_TEXT);
    send(res, 202, { ok: true, started: hit.task.id });
  }

  // A slash command ("/akron do X"). Slack shows an error unless it gets an HTTP 200 within 3 seconds,
  // so the answer to its request is the ephemeral "Working on it…" (or why the run cannot start) and
  // the result goes to the command's response_url when the run ends. A slash command always answers:
  // only the person who typed it sees the result, unless the trigger replies in Slack (then the channel does).
  async function handleSlackCommand(hit, body, res) {
    const sr = require('./slack-reply');
    const trg = hit.trg;
    const cmd = sr.classifyCommand(body.json);
    const ephemeral = (text) => send(res, 200, { response_type: 'ephemeral', text });
    if (cmd.action === 'ignore') { send(res, 200, { ok: true, ignored: cmd.reason }); return; }
    if (cmd.action === 'usage') { ephemeral(`Say what you want done after the command, for example: ${cmd.command} summarise today's failing tests`); return; }
    const cmdKey = cmd.key && 'c:' + cmd.key;
    if (!slackFirstTime(cmdKey)) { send(res, 200, { ok: true, ignored: 'duplicate command' }); return; }
    const slack = slackApi();
    const visible = Boolean(trg.slackReply);
    const respond = (text) => Promise.resolve()
      .then(() => slack.respondToCommand(cmd, text, { visible }))
      .then((r) => { if (r && r.ok === false) log('slack command reply failed', r.error); })
      .catch((e) => log('slack command reply failed', e && e.message));
    const r = await fireTask(hit.task, 'webhook', sr.describeCommand(cmd), {
      ctx: { eventKind: 'slack_command' },
      onDone: (out) => respond(sr.resultText(out)),
    });
    if (!r.ok) { slackForget(cmdKey); ephemeral(`:hourglass: ${r.error}`); return; }
    ephemeral(sr.ACK_TEXT);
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

  async function selfLogin(task, r) {
    try {
      let who = r && r.login;
      if (!who && typeof opts.selfLogin === 'function') who = await opts.selfLogin(task.cwd, r);
      if (!who && !opts.repoEvents) {
        const ga = require('./git-accounts');
        const info = await ga.remoteInfo(task.cwd);
        const acct = info && info.origin && ga.accountForHost(info.origin.host);
        who = acct && acct.login;
      }
      return String(who || '').trim().toLowerCase();
    } catch (_) { return ''; }
  }

  // A comment by the polling account made while this automation ran (or within a few minutes after) is its own reply.
  function isOwnRunReply(task, e, me) {
    if (!me || e.kind !== 'pr_comment' || String(e.author || '').toLowerCase() !== me) return false;
    const w = runWindows.get(task.id);
    const at = Number(e.at) || 0;
    return !!(w && at >= w.start && at <= w.end + SELF_REPLY_GRACE_MS);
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
    // The state file is shared with the Slack dedupe writes, which can land while a poll awaits the network:
    // re-read it and replace only this trigger's entry, never the whole file from before the await.
    const putGithub = (val) => { const cs = readState(); cs.github = { ...(cs.github || {}), [key]: val }; writeState(cs); };
    try {
      const st = readState();
      st.github = st.github || {};
      const cur = st.github[key];
      const kinds = (trg.events || []).slice().sort().join(',');
      if (!cur || cur.kinds !== kinds) {
        // First poll (or the event kinds changed): start from now, so old events never fire.
        putGithub({ since: t, seen: [], kinds });
        return { baseline: true };
      }
      const r = await repoEvents(task.cwd, { kinds: trg.events, since: cur.since });
      if (!r || !r.ok) {
        const failed = { ...cur, error: (r && r.error) || 'Could not read the repository.', checkedAt: t };
        putGithub(failed);
        return { error: failed.error };
      }
      const seen = new Set(cur.seen || []);
      const fresh = (r.events || []).filter((e) => e && e.id && !seen.has(e.id));
      const since = Math.max(cur.since || 0, ...((r.events || []).map((e) => Number(e.at) || 0)));
      const next = { since, seen: [...(cur.seen || []), ...fresh.map((e) => e.id)].slice(-SEEN_KEEP), kinds, checkedAt: t, error: '' };
      let fired = false;
      // Only comments the automation itself posted (they carry an invisible marker) are marked seen but never
      // fire it again; issues and failed runs by the user's own account must still fire.
      const me = runWindows.has(task.id) ? await selfLogin(task, r) : '';
      const deliver = fresh.filter((e) => !(e.kind === 'pr_comment' && (e.automated || String(e.body || '').includes(AUTOMATION_MARKER) || isOwnRunReply(task, e, me))));
      if (deliver.length) {
        const f = await fireTask(task, 'github', describeRepoEvents(deliver, r.repo));
        fired = f.ok;
        // A run that could not start (too soon, another window) keeps the events for the next poll.
        if (!f.ok) { next.seen = cur.seen || []; next.since = cur.since; }
      }
      putGithub(next);
      return { events: deliver.length, fired };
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
    const want = triggersOf('webhook').some((x) => x.trg.token) || Boolean(linearAgent().wantsWebhook());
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
