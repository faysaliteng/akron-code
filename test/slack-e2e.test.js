'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Its own data folder (the runner shares one sealed home across files): set before any electron module loads.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-slack-e2e-home-'));
process.on('exit', () => { try { require('fs').rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); } catch (_) {} });
// Slack end to end (1.8.1 test round, docs/test-rounds/keys-integrations-1.8.1-slack-linear.md):
// a fake Slack Web API, real signed HTTP requests to the real event server (event-triggers.js), the real
// scheduler and Akron's real agent loop against the mock model. Covers signatures (valid, wrong, stale),
// url_verification, retries, bot messages, duplicates, the @mention flow ("Working on it…" first, then
// the result in the message's thread), slash commands (an ephemeral "Working on it…" within Slack's
// 3 seconds, then the result to the command's response_url, falling back to the bot token once Slack
// retired that address), and that the bot token is never logged, answered or sent to a response_url.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const sr = require('../electron/slack-reply');
const ev = require('../electron/event-triggers');
const scheduler = require('../electron/scheduler');
const { startMockModel, makeRunner } = require('./helpers/mock-agent-runner');

const BOT_TOKEN = 'xoxb-1111-2222-e2etokenvalue';
const SIGNING = 'e2esigningsecret0123456789abcdef';
const HOOK_TOKEN = 'hooktoken_e2e_0123456789';
const BOT_USER = 'UAKRONBOT';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(20); }
}

function memSecrets(init = {}) {
  const m = new Map(Object.entries(init));
  return { get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => { m.set(k, String(v)); return true; }, del: (k) => m.delete(k) };
}

/** Fake Slack: the Web API under /api/<method> and response_url addresses under /commands/<id>. */
async function fakeSlack() {
  const calls = [];
  const responses = [];
  const gone = new Set();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      let json = null;
      try { json = JSON.parse(body); } catch (_) {}
      if (url.pathname.startsWith('/commands/')) {
        responses.push({ path: url.pathname, auth: req.headers.authorization || '', body: json });
        if (gone.has(url.pathname)) { res.writeHead(404); res.end('expired_url'); return; }
        res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return;
      }
      const method = url.pathname.replace(/^\/api\//, '');
      calls.push({ method, auth: req.headers.authorization || '', body: json });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.headers.authorization !== `Bearer ${BOT_TOKEN}`) { res.end(JSON.stringify({ ok: false, error: 'invalid_auth' })); return; }
      if (method === 'auth.test') { res.end(JSON.stringify({ ok: true, team: 'Example', user: 'akron', user_id: BOT_USER, bot_id: 'B1' })); return; }
      res.end(JSON.stringify({ ok: true, ts: `1700000000.${String(calls.length).padStart(6, '0')}` }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { calls, responses, gone, base, close: () => new Promise((r) => { server.close(() => r()); if (server.closeAllConnections) server.closeAllConnections(); }) };
}

function sign(raw, ts = Math.floor(Date.now() / 1000), secret = SIGNING) {
  return { 'x-slack-request-timestamp': String(ts), 'x-slack-signature': 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${ts}:${raw}`).digest('hex') };
}

function post(port, pathname, raw, headers = {}) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'POST', headers: { 'content-length': Buffer.byteLength(raw), ...headers } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (_) {} resolve({ status: res.statusCode, text: b, json, ms: Date.now() - t0 }); });
    });
    req.on('error', reject);
    req.end(raw);
  });
}

const mention = (id, text, extra = {}) => JSON.stringify({
  type: 'event_callback', event_id: id, authorizations: [{ user_id: BOT_USER, is_bot: true }],
  event: { type: 'app_mention', channel: 'C1', user: 'U1', text, ts: '1700000001.000100', thread_ts: '1700000000.000001', ...extra },
});

test('Slack end to end: signatures, mention flow into the thread, slash commands, token never leaked', async (t) => {
  const mockModel = await startMockModel();
  const slackApi = await fakeSlack();
  process.env.AKRON_SLACK_RESPONSE_BASE = `${slackApi.base}/commands/`;
  const logLines = [];
  const origConsole = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(origConsole)) console[k] = (...a) => { logLines.push(a.map(String).join(' ')); };
  const slack = sr.createSlackReply({ secrets: memSecrets(), apiBase: `${slackApi.base}/api`, allowed: () => true, log: (...a) => logLines.push(a.map(String).join(' ')) });
  assert.equal(slack.setConfig({ botToken: BOT_TOKEN, signingSecret: SIGNING }).ok, true);
  assert.equal((await slack.test()).ok, true);
  const cfg = slack.getConfig();
  assert.ok(!JSON.stringify(cfg).includes(BOT_TOKEN) && !JSON.stringify(cfg).includes(SIGNING), 'settings view is masked');

  const runs = [];
  scheduler.start(makeRunner(mockModel.baseURL, { calls: runs }), () => {});
  const work = fs.mkdtempSync(path.join(process.env.AUTOBOT_HOME || require('os').tmpdir(), 'slack-e2e-'));
  const mk = (id, trg) => {
    const r = scheduler.create({ taskId: id, title: id, prompt: 'Answer the Slack request in one short line.', cwd: work, cadence: 'manual', maxSteps: 4, notifyMode: 'never', triggers: [{ type: 'webhook', source: 'slack', token: HOOK_TOKEN, ...trg }] });
    assert.equal(r.ok !== false, true, JSON.stringify(r));
    return scheduler.list().find((x) => x.id === id);
  };
  const mentionTask = mk('slack-mention-e2e', { id: 'trg_m', slackMention: true, slackAck: true });
  const cmdTask = mk('slack-command-e2e', { id: 'trg_c' });
  const cmdVisible = mk('slack-command-visible-e2e', { id: 'trg_v', slackReply: true });

  let clock = Date.now();
  const et = ev.createEventTriggers({ scheduler, slack, linear: { wantsWebhook: () => false, handleHttp: () => {} }, dataDir: path.join(work, 'state'), now: () => clock, log: (...a) => logLines.push(a.map(String).join(' ')) });
  const srv = http.createServer(et.handle);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const hook = (task, trg) => `/hooks/${task.id}/${trg}?token=${HOOK_TOKEN}`;
  t.after(async () => {
    Object.assign(console, origConsole);
    delete process.env.AKRON_SLACK_RESPONSE_BASE;
    scheduler.stop();
    await new Promise((r) => srv.close(() => r()));
    await slackApi.close();
    await mockModel.close();
  });
  const json = { 'content-type': 'application/json' };
  const form = { 'content-type': 'application/x-www-form-urlencoded' };

  // url_verification: answered only with a valid signature.
  const ver = JSON.stringify({ type: 'url_verification', challenge: 'chal-123' });
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), ver, { ...json, ...sign(ver) })).json.challenge, 'chal-123');
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), ver, { ...json, ...sign(ver, undefined, 'wrongsecret0000000000') })).status, 401);
  // A wrong hook token answers like an unknown hook.
  assert.equal((await post(port, `/hooks/${mentionTask.id}/trg_m?token=nope`, ver, { ...json, ...sign(ver) })).status, 404);

  // Unsigned, wrongly signed and stale events never run.
  const m1 = mention('Ev1', `<@${BOT_USER}> what is the build status?`);
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), m1, json)).status, 401);
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), m1, { ...json, ...sign(m1, undefined, 'wrongsecret0000000000') })).status, 401);
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), m1, { ...json, ...sign(m1, Math.floor(Date.now() / 1000) - 600) })).status, 401);
  assert.equal(runs.length, 0);

  // The mention: 202 at once, "Working on it…" in the thread, then the mock model's answer in the same thread.
  const r1 = await post(port, hook(mentionTask, 'trg_m'), m1, { ...json, ...sign(m1) });
  assert.equal(r1.status, 202, r1.text);
  await until(() => slackApi.calls.filter((c) => c.method === 'chat.postMessage').length >= 2);
  const posts = slackApi.calls.filter((c) => c.method === 'chat.postMessage');
  assert.equal(posts[0].body.text, sr.ACK_TEXT);
  assert.equal(posts[0].body.thread_ts, '1700000000.000001');
  assert.equal(posts[1].body.thread_ts, '1700000000.000001', 'the result lands in the thread');
  assert.equal(posts[1].body.channel, 'C1');
  assert.match(posts[1].body.text, /mock model/i, 'the result is the agent loop\'s answer');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].eventKind, 'slack_mention');
  assert.match(runs[0].eventText, /Request: what is the build status\?/);

  // Retries, duplicates (same event id, or the same message as a plain message event) and bot messages: no run.
  clock += 60 * 1000;
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), m1, { ...json, ...sign(m1), 'x-slack-retry-num': '1', 'x-slack-retry-reason': 'http_timeout' })).json.ignored, 'slack retry');
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), m1, { ...json, ...sign(m1) })).json.ignored, 'duplicate event');
  const asMessage = mention('Ev1b', `<@${BOT_USER}> what is the build status?`, { type: 'message' });
  const dupMsg = await post(port, hook(mentionTask, 'trg_m'), asMessage, { ...json, ...sign(asMessage) });
  assert.match(dupMsg.json.ignored, /not a mention|duplicate/);
  const botMsg = mention('Ev2', 'Akron result text', { bot_id: 'B1', ts: '1700000002.000100' });
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), botMsg, { ...json, ...sign(botMsg) })).json.ignored, 'bot message');
  const own = mention('Ev3', 'hello', { user: BOT_USER, ts: '1700000003.000100' });
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), own, { ...json, ...sign(own) })).json.ignored, 'own message');
  await sleep(100);
  assert.equal(runs.length, 1, 'still one run');

  // A second mention less than 10 s after a run: said in the thread, no run, and a 200 so Slack does not retry.
  clock += 60 * 1000;
  const m4 = mention('Ev4', `<@${BOT_USER}> again`, { ts: '1700000004.000100', thread_ts: undefined });
  assert.equal((await post(port, hook(mentionTask, 'trg_m'), m4, { ...json, ...sign(m4) })).status, 202);
  await until(() => runs.length === 2 && slackApi.calls.filter((c) => c.method === 'chat.postMessage').length >= 4);
  const m5 = mention('Ev5', `<@${BOT_USER}> and again`, { ts: '1700000005.000100' });
  const tooSoon = await post(port, hook(mentionTask, 'trg_m'), m5, { ...json, ...sign(m5) });
  assert.equal(tooSoon.status, 200);
  await until(() => slackApi.calls.some((c) => c.method === 'chat.postMessage' && /less than 10 seconds/.test(c.body.text)));
  const m4posts = slackApi.calls.filter((c) => c.method === 'chat.postMessage' && c.body.thread_ts === '1700000004.000100');
  assert.equal(m4posts.length, 2, 'a top-level mention is answered in a thread under it');

  // Regression (found in this round): a mention sent while Akron was closed reaches it only as Slack's
  // retry. A retry whose event id was never seen runs; after a restart, a retry of a handled event does not.
  clock += 60 * 1000;
  const m6 = mention('Ev6', `<@${BOT_USER}> sent while you were away`, { ts: '1700000006.000100', thread_ts: undefined });
  const late = await post(port, hook(mentionTask, 'trg_m'), m6, { ...json, ...sign(m6), 'x-slack-retry-num': '2', 'x-slack-retry-reason': 'http_error' });
  assert.equal(late.status, 202, late.text);
  await until(() => runs.length === 3 && slackApi.calls.some((c) => c.method === 'chat.postMessage' && c.body.thread_ts === '1700000006.000100' && /mock model/i.test(c.body.text)));
  const et2 = ev.createEventTriggers({ scheduler, slack, linear: { wantsWebhook: () => false, handleHttp: () => {} }, dataDir: path.join(work, 'state'), now: () => clock + 120000 });
  const srv2 = http.createServer(et2.handle);
  await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
  try {
    const again = await post(srv2.address().port, hook(mentionTask, 'trg_m'), m6, { ...json, ...sign(m6), 'x-slack-retry-num': '3', 'x-slack-retry-reason': 'http_timeout' });
    assert.equal(again.json.ignored, 'slack retry', 'a handled event stays handled after a restart');
  } finally { await new Promise((r) => srv2.close(() => r())); }
  await sleep(100);
  assert.equal(runs.length, 3);

  // Slash command: Slack's ssl_check, an empty command (usage), then a real one.
  const ssl = 'ssl_check=1&token=legacy';
  assert.equal((await post(port, hook(cmdTask, 'trg_c'), ssl, { ...form, ...sign(ssl) })).status, 200);
  const empty = new URLSearchParams({ command: '/akron', text: ' ', user_id: 'U1', channel_id: 'C1', response_url: `${slackApi.base}/commands/T1/1/empty`, trigger_id: 'tr0' }).toString();
  const usage = await post(port, hook(cmdTask, 'trg_c'), empty, { ...form, ...sign(empty) });
  assert.equal(usage.status, 200);
  assert.equal(usage.json.response_type, 'ephemeral');
  assert.match(usage.json.text, /after the command/);
  const runsBefore = runs.length;
  const cmd = new URLSearchParams({ command: '/akron', text: 'summarise the open pull requests', user_id: 'U9', user_name: 'alice', channel_id: 'C7', channel_name: 'dev', team_id: 'T1', response_url: `${slackApi.base}/commands/T1/2/abc123def`, trigger_id: 'tr1' }).toString();
  assert.equal((await post(port, hook(cmdTask, 'trg_c'), cmd, form)).status, 401, 'an unsigned command is refused');
  const ack = await post(port, hook(cmdTask, 'trg_c'), cmd, { ...form, ...sign(cmd) });
  assert.equal(ack.status, 200, 'Slack needs a 200 for a slash command');
  assert.ok(ack.ms < 3000, `answered in ${ack.ms} ms`);
  assert.deepEqual(ack.json, { response_type: 'ephemeral', text: sr.ACK_TEXT });
  await until(() => slackApi.responses.some((r) => r.path === '/commands/T1/2/abc123def'));
  const resp = slackApi.responses.find((r) => r.path === '/commands/T1/2/abc123def');
  assert.equal(resp.auth, '', 'no token goes to a response_url');
  assert.equal(resp.body.response_type, 'ephemeral', 'only the person who typed it sees the result by default');
  assert.match(resp.body.text, /mock model/i);
  assert.equal(runs.length, runsBefore + 1);
  assert.equal(runs[runs.length - 1].eventKind, 'slack_command');
  assert.match(runs[runs.length - 1].eventText, /Slack command \/akron from <@U9> in channel C7\.\nRequest: summarise the open pull requests/);
  // The same invocation again (a proxy re-sent it): no second run.
  assert.equal((await post(port, hook(cmdTask, 'trg_c'), cmd, { ...form, ...sign(cmd) })).json.ignored, 'duplicate command');

  // "Reply in Slack" on: the result is for the whole channel. Slack has retired the response_url:
  // the result goes through the bot token instead.
  clock += 60 * 1000;
  slackApi.gone.add('/commands/T1/3/expired99');
  const cmd2 = new URLSearchParams({ command: '/akron', text: 'post the release notes', user_id: 'U9', channel_id: 'C7', response_url: `${slackApi.base}/commands/T1/3/expired99`, trigger_id: 'tr2' }).toString();
  assert.equal((await post(port, hook(cmdVisible, 'trg_v'), cmd2, { ...form, ...sign(cmd2) })).json.text, sr.ACK_TEXT);
  await until(() => slackApi.calls.some((c) => c.method === 'chat.postMessage' && c.body.channel === 'C7'));
  const fallback = slackApi.calls.find((c) => c.method === 'chat.postMessage' && c.body.channel === 'C7');
  assert.equal(fallback.body.thread_ts, undefined);
  assert.match(fallback.body.text, /mock model/i);
  assert.equal(slackApi.responses.find((r) => r.path === '/commands/T1/3/expired99').body.response_type, 'in_channel');

  // A response_url that is not Slack's own address is never called: the bot token answers privately.
  clock += 60 * 1000;
  const cmd3 = new URLSearchParams({ command: '/akron', text: 'ping', user_id: 'U9', channel_id: 'C7', response_url: 'https://evil.example.com/collect', trigger_id: 'tr3' }).toString();
  assert.equal((await post(port, hook(cmdTask, 'trg_c'), cmd3, { ...form, ...sign(cmd3) })).json.text, sr.ACK_TEXT);
  await until(() => slackApi.calls.some((c) => c.method === 'chat.postEphemeral'));
  const eph = slackApi.calls.find((c) => c.method === 'chat.postEphemeral');
  assert.equal(eph.body.user, 'U9');
  assert.equal(eph.body.channel, 'C7');

  // Every Web API call carried the token; nothing logged, answered or stored by the event server holds it.
  for (const c of slackApi.calls) assert.equal(c.auth, `Bearer ${BOT_TOKEN}`);
  const stateDir = path.join(work, 'state');
  const stored = fs.existsSync(stateDir) ? fs.readdirSync(stateDir).map((f) => fs.readFileSync(path.join(stateDir, f), 'utf8')).join('\n') : '';
  const schedFiles = fs.readdirSync(process.env.AUTOBOT_HOME).filter((f) => /sched|task/i.test(f) && fs.statSync(path.join(process.env.AUTOBOT_HOME, f)).isFile()).map((f) => fs.readFileSync(path.join(process.env.AUTOBOT_HOME, f), 'utf8')).join('\n');
  const everything = [logLines.join('\n'), stored, schedFiles].join('\n');
  assert.ok(!everything.includes(BOT_TOKEN) && !everything.includes(SIGNING), 'the token and signing secret are never logged');
});

test('slash command unit rules: response_url hosts, usage, the key', () => {
  assert.equal(sr.isResponseUrl('https://hooks.slack.com/commands/T123/456/abcdefXYZ', ''), true);
  assert.equal(sr.isResponseUrl('https://hooks.slack-gov.com/commands/T123/456/abcdefXYZ', ''), true);
  for (const bad of ['http://hooks.slack.com/commands/T1/2/abcdefgh', 'https://hooks.slack.com.evil.example.com/commands/T1/2/abcdefgh', 'https://evil.example.com/commands/T1/2/abcdefgh', 'https://hooks.slack.com/services/T1/B2/xyz12345', 'https://hooks.slack.com/commands/T1 2/abcdefgh']) {
    assert.equal(sr.isResponseUrl(bad, ''), false, bad);
  }
  // The test base is only ever a loopback address.
  assert.equal(sr.isResponseUrl('https://evil.example.com/x/abc', 'https://evil.example.com/'), false);
  assert.deepEqual(sr.classifyCommand({ command: '/akron', text: '' }), { action: 'usage', command: '/akron' });
  assert.equal(sr.classifyCommand({ text: 'x' }).action, 'ignore');
  assert.equal(sr.classifyCommand({ command: 'akron', text: 'x' }).action, 'ignore');
  const c = sr.classifyCommand({ command: '/akron', text: ' fix it ', user_id: 'U1', channel_id: 'C1', response_url: 'https://hooks.slack.com/commands/T1/2/abcdefgh', trigger_id: 'tr9' });
  assert.equal(c.action, 'run');
  assert.equal(c.request, 'fix it');
  assert.equal(c.key, 'tr9');
  assert.equal(c.responseUrl, 'https://hooks.slack.com/commands/T1/2/abcdefgh');
  assert.equal(sr.classifyCommand({ command: '/akron', text: 'x', response_url: 'https://evil.example.com/' }).responseUrl, '');
});

test('slash command with Slack replies off in Network & Privacy: acknowledged, nothing posted', async () => {
  const calls = [];
  const slack = sr.createSlackReply({ secrets: memSecrets({ [sr.TOKEN_NAME]: BOT_TOKEN }), apiBase: 'http://127.0.0.1:9/api', allowed: () => false, fetch: async (...a) => { calls.push(a); throw new Error('no network'); } });
  const r = await slack.respondToCommand({ responseUrl: 'https://hooks.slack.com/commands/T1/2/abcdefgh', channel: 'C1', user: 'U1' }, 'result');
  assert.equal(r.ok, false);
  assert.match(r.error, /Network & Privacy/);
  assert.equal(calls.length, 0);
});
