'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Slack thread replies for webhook automations (electron/slack-reply.js, electron/event-triggers.js):
// signature checks, bot/duplicate filtering, the "@Akron do X" mention trigger, masked settings, and
// replies posted into the event's thread. Slack is a fake HTTP server on 127.0.0.1; the bot token
// lives in an in-memory secret store; nothing reaches the network.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const sr = require('../electron/slack-reply');
const ev = require('../electron/event-triggers');
const { createScheduler } = require('../electron/scheduler');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345'; // the webhook address secret
const BOT = 'xoxb-1111-2222-fakeFAKEfake'; // never a real token
const SIGNING = 'f00dfeedf00dfeedf00dfeedf00dfeed';

function memSecrets(init = {}) {
  const m = new Map(Object.entries(init));
  return { get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => { m.set(k, String(v)); return true; }, del: (k) => m.delete(k), has: (k) => m.has(k), _m: m };
}

/** A fake Slack Web API: records calls; `plan` can force a status for the next call of a method. */
function fakeSlack() {
  const calls = [];
  const plan = {};
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const method = req.url.replace(/^\/api\//, '');
      let json = {};
      try { json = JSON.parse(body || '{}'); } catch (_) {}
      calls.push({ method, auth: req.headers.authorization, json });
      const forced = plan[method] && plan[method].shift();
      if (forced === 429) { res.writeHead(429, { 'Retry-After': '1', 'Content-Type': 'application/json' }); res.end('{"ok":false,"error":"ratelimited"}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.headers.authorization !== `Bearer ${BOT}`) { res.end('{"ok":false,"error":"invalid_auth"}'); return; }
      if (method === 'auth.test') { res.end(JSON.stringify({ ok: true, team: 'Acme', user: 'akron', user_id: 'UBOT', bot_id: 'BBOT' })); return; }
      if (method === 'chat.postMessage') { res.end(JSON.stringify({ ok: true, ts: String(1700000000 + calls.length) + '.000100' })); return; }
      res.end('{"ok":false,"error":"unknown_method"}');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, plan, base: `http://127.0.0.1:${server.address().port}/api` })));
}

function post(port, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(out); } catch (_) {} resolve({ status: res.statusCode, json: j }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}
const waitFor = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)); }
  return false;
};
const sign = (body, secret = SIGNING, ts = Math.floor(Date.now() / 1000)) => ({
  'X-Slack-Request-Timestamp': String(ts),
  'X-Slack-Signature': 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex'),
});
const mentionEvent = (id, text, extra = {}) => ({
  type: 'event_callback', event_id: id, authorizations: [{ user_id: 'UBOT', is_bot: true }],
  event: { type: 'app_mention', user: 'UHUMAN', channel: 'C1', ts: '1700000000.000' + id.slice(-3), text, ...extra },
});

describe('request checks', () => {
  it('verifies Slack signatures: fresh and right passes, stale, wrong or missing fails, no secret skips', () => {
    const body = '{"a":1}';
    const now = 1_800_000_000;
    assert.equal(sr.verifySignature(body, lower(sign(body, SIGNING, now)), SIGNING, now).ok, true);
    assert.equal(sr.verifySignature(Buffer.from(body), lower(sign(body, SIGNING, now)), SIGNING, now + 60).ok, true);
    assert.equal(sr.verifySignature(body, lower(sign(body, SIGNING, now - 600)), SIGNING, now).reason, 'stale Slack request');
    assert.equal(sr.verifySignature(body, lower(sign(body, 'otherotherotherother', now)), SIGNING, now).reason, 'bad Slack signature');
    assert.equal(sr.verifySignature(body + ' ', lower(sign(body, SIGNING, now)), SIGNING, now).ok, false, 'a changed body fails');
    assert.equal(sr.verifySignature(body, {}, SIGNING, now).reason, 'missing Slack signature');
    assert.equal(sr.verifySignature(body, {}, '', now).skipped, true);
  });

  it('strips the bot mention and ignores bots, own messages, edits and non-mentions', () => {
    assert.equal(sr.stripMention('<@UBOT> fix the build please', 'UBOT'), 'fix the build please');
    assert.equal(sr.stripMention('<@UBOT|akron>: deploy <@UOTHER>', 'UBOT'), 'deploy <@UOTHER>');
    assert.equal(sr.stripMention('<@UX> <@UY>, hello'), 'hello');
    const ok = sr.classifyEvent(mentionEvent('Ev001', '<@UBOT> run the tests'), { slackMention: true });
    assert.equal(ok.action, 'run');
    assert.equal(ok.request, 'run the tests');
    assert.equal(ok.channel, 'C1');
    assert.equal(ok.threadTs, '1700000000.000001');
    assert.equal(ok.mention, true);
    const inThread = sr.classifyEvent(mentionEvent('Ev002', '<@UBOT> again', { thread_ts: '1690000000.000100' }), {});
    assert.equal(inThread.threadTs, '1690000000.000100', 'a mention inside a thread answers in that thread');
    const ign = (json, trg = {}) => sr.classifyEvent(json, trg).reason;
    assert.equal(ign(mentionEvent('E3', 'x', { bot_id: 'B1' })), 'bot message');
    assert.equal(ign(mentionEvent('E4', 'x', { user: 'UBOT' })), 'own message');
    assert.equal(ign(mentionEvent('E5', 'x', { subtype: 'message_changed' })), 'message message_changed');
    assert.equal(ign(mentionEvent('E6', '<@UBOT>  ')), 'empty mention');
    assert.equal(ign({ type: 'event_callback', event: { type: 'message', user: 'U1', channel: 'C1', ts: '1', text: 'hi' } }, { slackMention: true }), 'not a mention');
    assert.equal(sr.classifyEvent({ type: 'event_callback', event: { type: 'message', user: 'U1', channel: 'C1', ts: '1', text: 'hi' } }, {}).action, 'run');
    assert.equal(ign({ type: 'url_verification' }), 'not a Slack event');
  });

  it('turns a run into reply text', () => {
    assert.equal(sr.resultText({ ok: true, result: { ok: true, output: 'All 12 tests pass.' } }), 'All 12 tests pass.');
    assert.match(sr.resultText({ ok: true, result: { ok: false, error: 'model down' } }), /failed: model down/);
    assert.match(sr.resultText({ ok: false, error: 'This automation is already running.' }), /Could not run: This automation is already running/);
    assert.equal(sr.resultText({ ok: true, result: { ok: true, output: '' } }), 'Done (no text output).');
    assert.ok(sr.resultText({ ok: true, result: { ok: true, output: 'x'.repeat(10000) } }).length <= sr.MAX_TEXT);
  });
});

function lower(h) { return Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v])); }

describe('the Slack connection', () => {
  it('keeps the token and secret in the secret store and hands out masked values only', () => {
    const secrets = memSecrets();
    const s = sr.createSlackReply({ secrets, allowed: () => true });
    assert.deepEqual([s.getConfig().botToken, s.getConfig().hasToken], ['', false]);
    let r = s.setConfig({ botToken: BOT, signingSecret: SIGNING });
    assert.equal(r.ok, true);
    assert.equal(secrets.get(sr.TOKEN_NAME), BOT);
    assert.equal(secrets.get(sr.SIGNING_NAME), SIGNING);
    const cfg = s.getConfig();
    assert.equal(cfg.botToken, '••••' + BOT.slice(-4));
    assert.ok(!JSON.stringify(cfg).includes(BOT.slice(0, 12)) && !JSON.stringify(cfg).includes(SIGNING.slice(0, 12)), 'no full value leaves');
    r = s.setConfig({ botToken: cfg.botToken, signingSecret: cfg.signingSecret });
    assert.equal(secrets.get(sr.TOKEN_NAME), BOT, 'a masked value sent back keeps the stored one');
    assert.equal(secrets.get(sr.SIGNING_NAME), SIGNING);
    r = s.setConfig({ botToken: 'not-a-token' });
    assert.equal(r.ok, false);
    assert.equal(secrets.get(sr.TOKEN_NAME), BOT, 'a bad value changes nothing');
    s.setConfig({ signingSecret: '' });
    assert.equal(secrets.has(sr.SIGNING_NAME), false, 'an empty field removes it');
    assert.equal(s.getConfig().hasToken, true);
  });

  it('posts into the thread with the bot token, retries once on 429, and obeys Network & Privacy', async () => {
    const fake = await fakeSlack();
    try {
      let on = true;
      const s = sr.createSlackReply({ secrets: memSecrets({ [sr.TOKEN_NAME]: BOT }), apiBase: fake.base, allowed: () => on });
      const t = await s.test();
      assert.deepEqual([t.ok, t.team, t.user], [true, 'Acme', 'akron']);
      fake.plan['chat.postMessage'] = [429];
      const r = await s.postInThread('C1', '1700000000.000100', 'Result *here*');
      assert.equal(r.ok, true);
      const posts = fake.calls.filter((c) => c.method === 'chat.postMessage');
      assert.equal(posts.length, 2, 'the 429 was retried once');
      assert.equal(posts[1].auth, `Bearer ${BOT}`);
      assert.deepEqual([posts[1].json.channel, posts[1].json.thread_ts, posts[1].json.text], ['C1', '1700000000.000100', 'Result *here*']);
      on = false;
      const off = await s.postInThread('C1', '1', 'x');
      assert.equal(off.ok, false);
      assert.match(off.error, /turned off/);
      assert.equal(fake.calls.filter((c) => c.method === 'chat.postMessage').length, 2, 'nothing sent while switched off');
      const none = await sr.createSlackReply({ secrets: memSecrets(), apiBase: fake.base, allowed: () => true }).postInThread('C1', '1', 'x');
      assert.match(none.error, /no Slack bot token/);
      const bad = await sr.createSlackReply({ secrets: memSecrets({ [sr.TOKEN_NAME]: 'xoxb-wrong-wrong-wrong' }), apiBase: fake.base, allowed: () => true }).test();
      assert.deepEqual([bad.ok, bad.error], [false, 'invalid_auth']);
    } finally { fake.server.close(); }
  });
});

function fresh() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-slack-'));
  const sched = createScheduler({ dataDir: path.join(tmp, 'autobot'), durableFile: path.join(tmp, '.claude', 'scheduled_tasks.json') });
  return { tmp, sched, cleanup: () => { try { sched.stop(); } catch (_) {} fs.rmSync(tmp, { recursive: true, force: true }); } };
}

describe('Slack webhook automations', () => {
  it('scheduler keeps the Slack reply switches only on a Slack webhook', () => {
    const { sched, cleanup } = fresh();
    try {
      const a = sched.create({ name: 'S', prompt: 'x', triggers: [{ id: 's', type: 'webhook', token: TOKEN, source: 'slack', slackReply: true, slackMention: true, slackAck: 'yes' }] }).task;
      assert.deepEqual(a.triggers[0], { id: 's', type: 'webhook', token: TOKEN, source: 'slack', slackReply: true, slackMention: true });
      const b = sched.create({ name: 'G', prompt: 'x', triggers: [{ id: 'g', type: 'webhook', token: TOKEN, source: 'generic', slackReply: true }] }).task;
      assert.deepEqual(b.triggers[0], { id: 'g', type: 'webhook', token: TOKEN, source: 'generic' });
    } finally { cleanup(); }
  });

  it('"@Akron do X" runs the automation with the request and answers in the thread', async () => {
    const fake = await fakeSlack();
    const { tmp, sched, cleanup } = fresh();
    const runs = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    sched.start(async (ctx) => { runs.push(ctx); await gate; return { output: 'Fixed: the build passes now.' }; }, () => {});
    const id = sched.create({ name: 'Slack bot', prompt: 'Do what is asked.', triggers: [{ id: 's', type: 'webhook', token: TOKEN, source: 'slack', slackMention: true, slackAck: true }] }).task.id;
    const slack = sr.createSlackReply({ secrets: memSecrets({ [sr.TOKEN_NAME]: BOT }), apiBase: fake.base, allowed: () => true });
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), basePort: 31623, slack });
    try {
      await et.sync();
      const url = `/hooks/${id}/s?token=${TOKEN}`;
      // A plain channel message is not a mention: acknowledged, nothing runs.
      const plain = await post(et.port, url, { type: 'event_callback', event_id: 'Ev100', event: { type: 'message', user: 'UHUMAN', channel: 'C1', ts: '1.1', text: 'hello' } });
      assert.deepEqual([plain.status, plain.json.ignored], [200, 'not a mention']);
      const r = await post(et.port, url, mentionEvent('Ev101', '<@UBOT> fix the failing build'));
      assert.equal(r.status, 202);
      assert.ok(await waitFor(() => runs.length === 1));
      assert.equal(runs[0].trigger, 'webhook');
      assert.equal(runs[0].eventKind, 'slack_mention');
      assert.match(runs[0].eventText, /^Slack mention from <@UHUMAN> in channel C1\.\nRequest: fix the failing build$/);
      // The same event again (Slack delivered twice) and our own reply coming back are ignored.
      assert.equal((await post(et.port, url, mentionEvent('Ev101', '<@UBOT> fix the failing build'))).json.ignored, 'duplicate event');
      assert.equal((await post(et.port, url, mentionEvent('Ev102', 'Working on it', { bot_id: 'BBOT' }))).json.ignored, 'bot message');
      assert.ok(await waitFor(() => fake.calls.some((c) => c.method === 'chat.postMessage')));
      release();
      assert.ok(await waitFor(() => fake.calls.filter((c) => c.method === 'chat.postMessage').length === 2));
      const posts = fake.calls.filter((c) => c.method === 'chat.postMessage').map((c) => c.json);
      assert.match(posts[0].text, /Working on it/);
      assert.equal(posts[1].text, 'Fixed: the build passes now.');
      for (const p of posts) assert.deepEqual([p.channel, p.thread_ts], ['C1', '1700000000.000101']);
      assert.equal(runs.length, 1);
    } finally { release(); et.stop(); cleanup(); fake.server.close(); }
  });

  it('with a signing secret, refuses unsigned requests; a busy automation says so in the thread', async () => {
    const fake = await fakeSlack();
    const { tmp, sched, cleanup } = fresh();
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); return { output: 'done' }; }, () => {});
    const id = sched.create({ name: 'Replies', prompt: 'x', triggers: [{ id: 's', type: 'webhook', token: TOKEN, source: 'slack', slackReply: true }] }).task.id;
    const slack = sr.createSlackReply({ secrets: memSecrets({ [sr.TOKEN_NAME]: BOT, [sr.SIGNING_NAME]: SIGNING }), apiBase: fake.base, allowed: () => true });
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), basePort: 31633, slack });
    try {
      await et.sync();
      const url = `/hooks/${id}/s?token=${TOKEN}`;
      const body = JSON.stringify({ type: 'event_callback', event_id: 'Ev200', event: { type: 'message', user: 'UHUMAN', channel: 'C9', ts: '1700000001.000200', text: 'deploy failed' } });
      assert.equal((await post(et.port, url, body)).status, 401, 'no signature');
      assert.equal((await post(et.port, url, body, sign(body, 'wrongwrongwrongwrong'))).status, 401, 'wrong signature');
      const ch = JSON.stringify({ type: 'url_verification', challenge: 'c-9' });
      assert.deepEqual((await post(et.port, url, ch, sign(ch))).json, { challenge: 'c-9' });
      assert.equal((await post(et.port, url, body, sign(body))).status, 202);
      assert.ok(await waitFor(() => fake.calls.filter((c) => c.method === 'chat.postMessage').length === 1));
      const first = fake.calls.find((c) => c.method === 'chat.postMessage').json;
      assert.deepEqual([first.channel, first.thread_ts, first.text], ['C9', '1700000001.000200', 'done']);
      assert.match(runs[0].eventText, /^Slack event: message in channel C9 from UHUMAN\ndeploy failed/);
      assert.equal(runs[0].eventKind, undefined, 'a plain message stays data, not a request');
      // A second message within 10 seconds: the run is refused, Slack gets a 200 and the thread hears why.
      const body2 = JSON.stringify({ type: 'event_callback', event_id: 'Ev201', event: { type: 'message', user: 'UHUMAN', channel: 'C9', ts: '1700000002.000300', text: 'again' } });
      const busy = await post(et.port, url, body2, sign(body2));
      assert.equal(busy.status, 200);
      assert.ok(await waitFor(() => fake.calls.filter((c) => c.method === 'chat.postMessage').length === 2));
      const second = fake.calls.filter((c) => c.method === 'chat.postMessage')[1].json;
      assert.equal(second.thread_ts, '1700000002.000300');
      assert.match(second.text, /less than 10 seconds ago/);
      assert.equal(runs.length, 1);
    } finally { et.stop(); cleanup(); fake.server.close(); }
  });

  it('without a bot token the Slack webhook still runs and posts nothing', async () => {
    const fake = await fakeSlack();
    const { tmp, sched, cleanup } = fresh();
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); return { output: 'done' }; }, () => {});
    const id = sched.create({ name: 'NoToken', prompt: 'x', triggers: [{ id: 's', type: 'webhook', token: TOKEN, source: 'slack', slackReply: true }] }).task.id;
    const slack = sr.createSlackReply({ secrets: memSecrets(), apiBase: fake.base, allowed: () => true });
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), basePort: 31643, slack });
    try {
      await et.sync();
      assert.equal((await post(et.port, `/hooks/${id}/s?token=${TOKEN}`, mentionEvent('Ev300', '<@UBOT> hi'))).status, 202);
      assert.ok(await waitFor(() => runs.length === 1));
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(fake.calls.length, 0);
    } finally { et.stop(); cleanup(); fake.server.close(); }
  });
});

describe('wiring', () => {
  it('the runner frames a Slack mention as a request; IPC, preload and the dialog carry the switches', () => {
    const rt = read('electron', 'ipc', 'ipc-runtimes.js');
    assert.match(rt, /eventKind === 'slack_mention'/);
    assert.match(rt, /\(trigger === 'webhook' \|\| trigger === 'github'\) && eventText/, 'other events stay data, not instructions');
    const feat = read('electron', 'ipc', 'ipc-features.js');
    for (const ch of ['slackConfigGet', 'slackConfigSet', 'slackTest']) {
      assert.match(feat, new RegExp(`'autobot:${ch}'`));
      assert.match(read('electron', 'preload.js'), new RegExp(`${ch}: `));
    }
    assert.match(read('src', 'components', 'AutomationsView.jsx'), /slackReply: tr\.slackReply === true/);
    const ui = read('src', 'components', 'EventTriggerFields.jsx');
    assert.match(ui, /<SlackReplyFields/);
    assert.match(ui, /type="password"/);
    assert.ok(!/secretGet/.test(ui), 'the window never reads the token back');
    assert.equal(require('../electron/net-policy').CONNECTIONS.some((c) => c.id === 'slackReplies'), true);
  });
});
