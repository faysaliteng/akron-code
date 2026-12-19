'use strict';
// Slack thread replies for event automations (roadmap gap 6).
//
// A Slack app's Event Subscriptions can POST to an automation's webhook address (event-triggers.js).
// This module adds the Slack side of that conversation:
//  - the workspace connection: a bot token (xoxb-…) and, optionally, the app's signing secret. Both
//    live in the secret store (secretstore.js); the window only ever sees them masked ("••••abcd"),
//    and a masked value sent back means "unchanged".
//  - request checks: the X-Slack-Signature (v0 HMAC of "v0:<timestamp>:<body>", at most 5 minutes
//    old) when a signing secret is set; the bot's own messages, edits and other bots are ignored; an
//    event id is handled once.
//  - the mention trigger: "@Akron do X" (an app_mention event) becomes the request "do X".
//  - replies: chat.postMessage into the event's thread (thread_ts, else the message ts), with an
//    optional "Working on it…" first and the automation's result (or why it could not run) after.
//  - slash commands ("/akron do X" pointed at the same webhook address): Slack wants an answer within
//    3 seconds, so the HTTP answer itself is an ephemeral "Working on it…" (or why it cannot run), and
//    the result goes to the command's response_url when the run ends (no token needed there; only
//    Slack's own hooks.slack.com addresses are used). After 30 minutes Slack retires a response_url, so
//    a late result falls back to the bot token (chat.postEphemeral, or chat.postMessage when the
//    automation replies in the channel).
//
// The Web API base is injectable (tests run a fake Slack server); nothing here prints a token.

const crypto = require('crypto');

const TOKEN_NAME = 'slack:botToken';
const SIGNING_NAME = 'slack:signingSecret';
const DEFAULT_API = 'https://slack.com/api';
const MAX_SKEW_S = 5 * 60;
const MAX_TEXT = 3900; // Slack shows 4,000 characters of a message before "Show more"
const SEEN_KEEP = 500;
const TIMEOUT_MS = 10000;
// Slack's response_url hosts (commercial and GovSlack). Tests add a local base with AKRON_SLACK_RESPONSE_BASE.
const RESPONSE_URL_RE = /^https:\/\/hooks\.slack(?:-gov)?\.com\/commands\/[A-Za-z0-9/_-]{8,400}$/;
const ACK_TEXT = ':hourglass_flowing_sand: Working on it…';

function defaultSecrets() { return require('./secretstore'); }
function maskOf(v) { return require('./secret-fields').mask(v); }
function isMasked(v) { return require('./secret-fields').isMasked(v); }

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

/**
 * Slack's request signature check. `raw` is the exact body (Buffer or string). Returns
 * { ok: true } or { ok: false, reason }.
 */
function verifySignature(raw, headers = {}, secret, nowS = Math.floor(Date.now() / 1000)) {
  if (!secret) return { ok: true, skipped: true };
  const ts = String(headers['x-slack-request-timestamp'] || '');
  const sig = String(headers['x-slack-signature'] || '');
  if (!/^\d{1,12}$/.test(ts) || !sig.startsWith('v0=')) return { ok: false, reason: 'missing Slack signature' };
  if (Math.abs(nowS - Number(ts)) > MAX_SKEW_S) return { ok: false, reason: 'stale Slack request' };
  const body = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '');
  const want = 'v0=' + crypto.createHmac('sha256', String(secret)).update(`v0:${ts}:${body}`).digest('hex');
  return sameSecret(sig, want) ? { ok: true } : { ok: false, reason: 'bad Slack signature' };
}

/** The bot's own user id, when Slack says it in the event envelope. */
function botUserIdOf(json) {
  const a = json && Array.isArray(json.authorizations) ? json.authorizations.find((x) => x && x.is_bot) || json.authorizations[0] : null;
  return (a && a.user_id) || '';
}

/** "<@U123> <@U999|akron> do X" → "do X" (the bot's mention, or any leading mentions when its id is unknown). */
function stripMention(text, botUserId = '') {
  let t = String(text || '');
  if (botUserId) {
    const re = new RegExp(`<@${botUserId.replace(/[^A-Za-z0-9]/g, '')}(?:\\|[^>]*)?>`, 'g');
    t = t.replace(re, ' ');
  } else {
    t = t.replace(/^\s*(?:<@[A-Z0-9]+(?:\|[^>]*)?>[\s,:]*)+/i, ' ');
  }
  return t.replace(/^[\s,:]+/, '').replace(/[ \t]+/g, ' ').trim();
}

/**
 * Decide what a Slack event_callback means for a trigger. Returns one of:
 *   { action: 'ignore', reason }
 *   { action: 'run', channel, threadTs, user, request, eventId, mention }
 * `trg` carries slackMention (only app_mention events run) and slackReply.
 */
function classifyEvent(json, trg = {}) {
  if (!json || json.type !== 'event_callback' || !json.event || typeof json.event !== 'object') return { action: 'ignore', reason: 'not a Slack event' };
  const e = json.event;
  const botId = botUserIdOf(json);
  // Never react to a bot (our own replies come back as message events with bot_id), an edit or a deletion.
  if (e.bot_id || e.subtype === 'bot_message' || (e.bot_profile && e.bot_profile.id)) return { action: 'ignore', reason: 'bot message' };
  if (botId && e.user === botId) return { action: 'ignore', reason: 'own message' };
  if (e.subtype && !['thread_broadcast', 'file_share'].includes(e.subtype)) return { action: 'ignore', reason: `message ${e.subtype}` };
  const mention = e.type === 'app_mention';
  if (trg.slackMention && !mention) return { action: 'ignore', reason: 'not a mention' };
  const request = mention ? stripMention(e.text, botId) : String(e.text || '').trim();
  if (mention && !request) return { action: 'ignore', reason: 'empty mention' };
  return {
    action: 'run',
    channel: String(e.channel || ''),
    threadTs: String(e.thread_ts || e.ts || ''),
    user: String(e.user || ''),
    request,
    eventId: String(json.event_id || ''),
    // A mention also arrives as a plain message event when the app subscribes to both: the message
    // (channel + ts) is the same, so it is handled once.
    msgKey: e.channel && e.ts ? `${e.channel}:${e.ts}` : '',
    mention,
  };
}

/** The text an automation gets for a Slack mention. */
function describeMention(ev) {
  return [`Slack mention${ev.user ? ` from <@${ev.user}>` : ''}${ev.channel ? ` in channel ${ev.channel}` : ''}.`, `Request: ${clip(ev.request, 3000)}`].join('\n');
}

/** True for a response_url Slack itself made (or the test base given in AKRON_SLACK_RESPONSE_BASE). */
function isResponseUrl(u, extraBase = process.env.AKRON_SLACK_RESPONSE_BASE || '') {
  const s = String(u || '').trim();
  if (!s || s.length > 500 || /\s/.test(s)) return false;
  if (RESPONSE_URL_RE.test(s)) return true;
  const base = String(extraBase || '').trim();
  return Boolean(base) && /^http:\/\/127\.0\.0\.1:\d{2,5}\//.test(base) && s.startsWith(base);
}

/**
 * Decide what a slash command (the form Slack posts) means. Returns one of:
 *   { action: 'ignore', reason }
 *   { action: 'usage', command }                         (no text after the command)
 *   { action: 'run', command, request, user, userName, channel, channelName, responseUrl, key }
 */
function classifyCommand(form) {
  if (!form || typeof form !== 'object' || typeof form.command !== 'string' || !/^\/[^\s]{1,40}$/.test(form.command)) return { action: 'ignore', reason: 'not a Slack command' };
  const command = form.command;
  const request = String(form.text == null ? '' : form.text).trim();
  if (!request) return { action: 'usage', command };
  return {
    action: 'run',
    command,
    request,
    user: String(form.user_id || ''),
    userName: String(form.user_name || '').slice(0, 80),
    channel: String(form.channel_id || ''),
    channelName: String(form.channel_name || '').slice(0, 80),
    responseUrl: isResponseUrl(form.response_url) ? String(form.response_url).trim() : '',
    // trigger_id is unique per invocation; Slack never sends a command twice, but a proxy might.
    key: String(form.trigger_id || ''),
  };
}

/** The text an automation gets for a slash command. */
function describeCommand(c) {
  return [`Slack command ${c.command}${c.user ? ` from <@${c.user}>` : ''}${c.channel ? ` in channel ${c.channel}` : ''}.`, `Request: ${clip(c.request, 3000)}`].join('\n');
}

/** The reply text for a finished automation run (scheduler.runNow's answer). */
function resultText(r) {
  const res = r && r.result;
  if (!r || r.ok === false) return `:warning: Could not run: ${clip((r && r.error) || 'unknown error', 500)}`;
  if (!res) return 'Done.';
  if (res.ok === false) return `:warning: The automation failed: ${clip(res.error || 'unknown error', 1500)}`;
  if (res.skippedByAttentionGate || res.skippedByServer) return clip(res.output || 'Skipped.', MAX_TEXT);
  const out = clip(res.output == null ? '' : String(res.output), MAX_TEXT);
  return out || 'Done (no text output).';
}

function createSlackReply(opts = {}) {
  const secrets = opts.secrets || defaultSecrets();
  const apiBase = String(opts.apiBase || process.env.AKRON_SLACK_API_BASE || DEFAULT_API).replace(/\/+$/, '');
  const fetchImpl = opts.fetch || ((...a) => fetch(...a));
  const allowed = typeof opts.allowed === 'function' ? opts.allowed : () => require('./net-policy').allowed('slackReplies');
  const log = opts.log || (() => {});
  const seen = new Map(); // event id -> time
  let authCache = null; // { token tail, user_id, team, ... }

  const readSecret = (name) => { try { const v = secrets.get(name); return typeof v === 'string' ? v : ''; } catch (_) { return ''; } };
  const botToken = () => readSecret(TOKEN_NAME);
  const signingSecret = () => readSecret(SIGNING_NAME);

  /** Settings view: masked values only. */
  function getConfig() {
    const t = botToken();
    const s = signingSecret();
    return { botToken: t ? maskOf(t) : '', signingSecret: s ? maskOf(s) : '', hasToken: Boolean(t), hasSigningSecret: Boolean(s), team: authCache && authCache.team || '', botUser: authCache && authCache.user || '' };
  }

  /** Save from the settings form: a masked value keeps the stored one, '' removes it. */
  function setConfig(patch = {}) {
    const put = (name, v, check) => {
      if (v === undefined || v === null || isMasked(v)) return null;
      const val = String(v).trim();
      if (!val) { try { secrets.del(name); } catch (_) {} return null; }
      if (check && !check(val)) return 'bad';
      secrets.set(name, val);
      return null;
    };
    const tokenBad = put(TOKEN_NAME, patch.botToken, (v) => /^xox[bpae]-[A-Za-z0-9-]{8,}$/.test(v));
    if (tokenBad) return { ok: false, error: 'That does not look like a Slack bot token (it starts with xoxb-).', ...getConfig() };
    const secretBad = put(SIGNING_NAME, patch.signingSecret, (v) => /^[A-Za-z0-9]{16,128}$/.test(v));
    if (secretBad) return { ok: false, error: 'That does not look like a Slack signing secret (letters and digits only).', ...getConfig() };
    if (patch.botToken !== undefined && !isMasked(patch.botToken)) authCache = null;
    return { ok: true, ...getConfig() };
  }

  async function call(method, body, { token = botToken(), retry = true } = {}) {
    if (!token) return { ok: false, error: 'no Slack bot token saved' };
    if (!allowed()) return { ok: false, error: 'Slack replies are turned off in Network & Privacy' };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    if (timer.unref) timer.unref();
    try {
      const res = await fetchImpl(`${apiBase}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body || {}),
        signal: ctl.signal,
      });
      if (res.status === 429 && retry) {
        const wait = Math.min(30, Math.max(1, Number(res.headers && res.headers.get && res.headers.get('retry-after')) || 1));
        await new Promise((r) => { const t = setTimeout(r, wait * 1000); if (t.unref) t.unref(); });
        return call(method, body, { token, retry: false });
      }
      let j = null;
      try { j = await res.json(); } catch (_) { j = null; }
      if (!j) return { ok: false, error: `Slack answered HTTP ${res.status}` };
      return j.ok ? j : { ok: false, error: String(j.error || 'Slack error') };
    } catch (e) {
      return { ok: false, error: e && e.name === 'AbortError' ? 'Slack did not answer in time' : String((e && e.message) || e) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** auth.test with the saved (or given, unsaved) token: who the bot is. */
  async function test(token) {
    const tk = token && !isMasked(token) ? String(token).trim() : botToken();
    const r = await call('auth.test', {}, { token: tk });
    if (!r.ok) return { ok: false, error: r.error };
    const info = { ok: true, team: r.team || '', user: r.user || '', userId: r.user_id || '', botId: r.bot_id || '' };
    if (tk === botToken()) authCache = { team: info.team, user: info.user, user_id: info.userId };
    return info;
  }

  async function postInThread(channel, threadTs, text) {
    if (!channel) return { ok: false, error: 'no channel' };
    const r = await call('chat.postMessage', { channel, thread_ts: threadTs || undefined, text: clip(text, MAX_TEXT), unfurl_links: false, unfurl_media: false });
    if (!r.ok) log('slack reply failed:', r.error);
    return r.ok ? { ok: true, ts: r.ts || '' } : r;
  }

  /**
   * A slash command's result (or a late notice): to its response_url first; when Slack has retired it
   * (30 minutes, 5 uses) or none was given, with the bot token into the channel. `visible` posts for the
   * whole channel, else only the person who typed the command sees it.
   */
  async function respondToCommand(cmd, text, { visible = false } = {}) {
    const body = { response_type: visible ? 'in_channel' : 'ephemeral', replace_original: false, text: clip(text, MAX_TEXT) };
    if (cmd.responseUrl && isResponseUrl(cmd.responseUrl)) {
      if (!allowed()) return { ok: false, error: 'Slack replies are turned off in Network & Privacy' };
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      if (timer.unref) timer.unref();
      try {
        // No Authorization header: a response_url needs none, and the bot token never goes to it.
        const res = await fetchImpl(cmd.responseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(body), signal: ctl.signal });
        if (res.ok) return { ok: true, via: 'response_url' };
        log('slack command reply failed: HTTP', res.status);
      } catch (e) {
        log('slack command reply failed:', e && e.name === 'AbortError' ? 'timeout' : String((e && e.message) || e).slice(0, 200));
      } finally {
        clearTimeout(timer);
      }
    }
    if (!cmd.channel || !botToken()) return { ok: false, error: 'the command reply address expired and no bot token is saved' };
    const r = visible || !cmd.user
      ? await call('chat.postMessage', { channel: cmd.channel, text: body.text, unfurl_links: false, unfurl_media: false })
      : await call('chat.postEphemeral', { channel: cmd.channel, user: cmd.user, text: body.text });
    if (!r.ok) log('slack command reply failed:', r.error);
    return r.ok ? { ok: true, via: 'bot' } : r;
  }

  /** True the first time an event id is seen (Slack can deliver an event twice). */
  function firstTime(eventId, now = Date.now()) {
    if (!eventId) return true;
    if (seen.has(eventId)) return false;
    seen.set(eventId, now);
    if (seen.size > SEEN_KEEP) seen.delete(seen.keys().next().value);
    return true;
  }

  return { getConfig, setConfig, test, call, postInThread, respondToCommand, firstTime, botToken: () => Boolean(botToken()), signingSecret, verify: (raw, headers, nowS) => verifySignature(raw, headers, signingSecret(), nowS) };
}

let _default = null;
function defaultSlack() { if (!_default) _default = createSlackReply(); return _default; }
function _setDefaultForTest(s) { _default = s || null; }

module.exports = {
  createSlackReply, defaultSlack, verifySignature, classifyEvent, stripMention, describeMention, resultText, botUserIdOf,
  classifyCommand, describeCommand, isResponseUrl, ACK_TEXT,
  TOKEN_NAME, SIGNING_NAME, DEFAULT_API, MAX_TEXT, _setDefaultForTest,
};
