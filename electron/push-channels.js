'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_STORE = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'push-channels.json');

const pendingPairings = new Map(); // storePath -> { code, expiresAt }
const SHORT_PERM_TTL_MS = 15 * 60 * 1000; // a remote approve/deny is only good for this long
const shortPermMap = new Map(); // shortId -> { fullId, createdAt }

function defaultConfig() {
  return {
    enabled: false,
    ntfy: { enabled: false, topicUrl: '', token: '' },
    telegram: { enabled: false, botToken: '', chatId: '' },
    webhook: { enabled: false, url: '', secret: '' },
    events: { permissions: true, longRuns: true, stuckAlerts: true },
    pairedDevices: [],
    updatedAt: 0,
  };
}

// The tokens (ntfy token, Telegram bot token, webhook signing secret) live in the secret store, not in
// push-channels.json (secret-fields.js); loadConfig puts them back, saveConfig moves them out.
function secretFields() { return require('./secret-fields'); }
function secretsName(fp) {
  const abs = path.resolve(fp || DEFAULT_STORE);
  if (abs === path.resolve(DEFAULT_STORE)) return 'file-secrets:push-channels.json';
  return 'file-secrets:push-channels.json:' + crypto.createHash('sha256').update(abs).digest('hex').slice(0, 16);
}

function loadConfig(storePath = DEFAULT_STORE) {
  const fp = storePath || DEFAULT_STORE;
  try {
    if (fs.existsSync(fp)) {
      let p = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (p && typeof p === 'object') {
        try { p = secretFields().hydrate(p, secretsName(fp)); } catch (_) {}
        const def = defaultConfig();
        return {
          ...def,
          ...p,
          ntfy: { ...def.ntfy, ...(p.ntfy || {}) },
          telegram: { ...def.telegram, ...(p.telegram || {}) },
          webhook: { ...def.webhook, ...(p.webhook || {}) },
          events: { ...def.events, ...(p.events || {}) },
          pairedDevices: Array.isArray(p.pairedDevices) ? p.pairedDevices : [],
        };
      }
    }
  } catch (_) {}
  return defaultConfig();
}

// A masked value ("••••abcd", what the Settings page is given) means "unchanged": never stored.
function dropMasked(patch) {
  const out = { ...patch };
  for (const [sec, field] of [['ntfy', 'token'], ['telegram', 'botToken'], ['webhook', 'secret']]) {
    if (out[sec] && typeof out[sec] === 'object' && secretFields().isMasked(out[sec][field])) {
      out[sec] = { ...out[sec] };
      delete out[sec][field];
    }
  }
  return out;
}

function saveConfig(patch = {}, storePath = DEFAULT_STORE) {
  const fp = storePath || DEFAULT_STORE;
  patch = dropMasked(patch || {});
  const cur = loadConfig(fp);
  const next = {
    ...cur,
    ...patch,
    ntfy: { ...cur.ntfy, ...(patch.ntfy || {}) },
    telegram: { ...cur.telegram, ...(patch.telegram || {}) },
    webhook: { ...cur.webhook, ...(patch.webhook || {}) },
    events: { ...cur.events, ...(patch.events || {}) },
    pairedDevices: Array.isArray(patch.pairedDevices) ? patch.pairedDevices : cur.pairedDevices,
    updatedAt: Date.now(),
  };
  const sf = secretFields();
  sf.persist(fp, next, sf.SPECS.push, { name: secretsName(fp), trailingNewline: true });
  return next;
}

/** The config for the Settings page: tokens masked ("••••abcd"), never the values. */
function publicConfig(cfg) {
  const c = cfg || loadConfig();
  const m = secretFields().mask;
  return {
    ...c,
    ntfy: { ...c.ntfy, token: m(c.ntfy && c.ntfy.token) },
    telegram: { ...c.telegram, botToken: m(c.telegram && c.telegram.botToken) },
    webhook: { ...c.webhook, secret: m(c.webhook && c.webhook.secret) },
  };
}

/** One-time move of tokens still in push-channels.json into the secret store (background, after start-up). */
function migrateSecrets(storePath = DEFAULT_STORE) {
  const fp = storePath || DEFAULT_STORE;
  const sf = secretFields();
  return sf.migrateJsonFile(fp, sf.SPECS.push, { name: secretsName(fp), trailingNewline: true });
}

function startPairing({ storePath = DEFAULT_STORE, ttlMs = 10 * 60 * 1000, nowMs = Date.now() } = {}) {
  const code = String(crypto.randomInt(100000, 999999));
  const expiresAt = nowMs + ttlMs;
  pendingPairings.set(storePath || DEFAULT_STORE, { code, expiresAt });
  return { ok: true, code, expiresAt };
}

function completePairing(code, deviceMeta = {}, { storePath = DEFAULT_STORE, nowMs = Date.now() } = {}) {
  const key = storePath || DEFAULT_STORE;
  const pending = pendingPairings.get(key);
  if (!pending) return { ok: false, error: 'No active pairing code.' };
  if (nowMs > pending.expiresAt) {
    pendingPairings.delete(key);
    return { ok: false, error: 'Pairing code expired.' };
  }
  const supplied = String(code || '').trim();
  if (supplied.length !== pending.code.length || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(pending.code))) {
    return { ok: false, error: 'Invalid pairing code.' };
  }
  pendingPairings.delete(key);
  const cfg = loadConfig(key);
  const device = {
    id: 'dev_' + crypto.randomBytes(6).toString('hex'),
    label: String(deviceMeta.label || 'Mobile / Remote Client').slice(0, 80),
    channel: String(deviceMeta.channel || 'webhook'),
    pairedAt: nowMs,
  };
  const next = saveConfig({ pairedDevices: [...cfg.pairedDevices.slice(-19), device] }, key);
  return { ok: true, device, config: next };
}

function createRateLimiter({ maxPerWindow = 10, windowMs = 60 * 1000 } = {}) {
  const timestamps = [];
  return {
    tryConsume(nowMs = Date.now()) {
      const cutoff = nowMs - windowMs;
      while (timestamps.length && timestamps[0] <= cutoff) timestamps.shift();
      if (timestamps.length >= maxPerWindow) {
        return { allowed: false, rateLimited: true, remaining: 0 };
      }
      timestamps.push(nowMs);
      return { allowed: true, rateLimited: false, remaining: maxPerWindow - timestamps.length };
    },
    reset() {
      timestamps.length = 0;
    },
  };
}

const defaultLimiter = createRateLimiter({ maxPerWindow: 10, windowMs: 60 * 1000 });

/** True when a request's text reached the remote reviewer whole: not cut by the app ("… (+N more characters)") and not over the phone-card size. */
function remoteReviewComplete(text) {
  const t = String(text == null ? '' : text);
  return t.length <= 600 && !/… \(\+\d+ more characters\)/.test(t);
}

function registerShortPermission(fullId, summary) {
  if (!fullId) return '';
  for (const [sid, rec] of shortPermMap.entries()) {
    if (rec.fullId === fullId) { if (summary !== undefined) rec.complete = remoteReviewComplete(summary); return sid; }
  }
  // 6 hex chars; on a collision with a different request, a longer slice (never overwrite another request's id).
  const hex = crypto.createHash('sha256').update(String(fullId)).digest('hex');
  let sid = '';
  for (const n of [6, 8, 12, 16, 24]) {
    const c = hex.slice(0, n);
    const other = shortPermMap.get(c);
    if (!other || other.fullId === String(fullId)) { sid = c; break; }
  }
  if (!sid) return '';
  shortPermMap.set(sid, { fullId: String(fullId), createdAt: Date.now(), ...(summary !== undefined ? { complete: remoteReviewComplete(summary) } : {}) });
  if (shortPermMap.size > 500) {
    const firstKey = shortPermMap.keys().next().value;
    if (firstKey) shortPermMap.delete(firstKey);
  }
  return sid;
}

function resolveShortPermission(shortId) {
  const rec = shortPermMap.get(String(shortId || '').trim().toLowerCase());
  return rec ? rec.fullId : null;
}

function parseInboundPushCommand(text) {
  const raw = String(text || '').trim();
  const m = /^(approve|deny)\s+([A-Za-z0-9_-]{4,24})(?:\s+([\s\S]+))?$/i.exec(raw);
  if (!m) return null;
  return {
    verb: m[1].toLowerCase(),
    allow: m[1].toLowerCase() === 'approve',
    shortId: m[2].trim().toLowerCase(),
    feedback: String(m[3] || '').trim(),
  };
}

function handleInboundPushCommand(text, permGate) {
  const cmd = parseInboundPushCommand(text);
  if (!cmd) return { ok: false, error: 'Unrecognized push command. Use: approve <shortId> | deny <shortId> [reason]' };
  const rec = shortPermMap.get(cmd.shortId);
  if (rec && Date.now() - (rec.createdAt || 0) > SHORT_PERM_TTL_MS) { shortPermMap.delete(cmd.shortId); return { ok: false, error: 'This request has expired. Open Akron on the computer.', shortId: cmd.shortId, allow: false }; }
  const fullId = (rec && rec.fullId) || cmd.shortId;
  // The same rule as the phone link: a remote reviewer may deny anything but allow only a request it saw in
  // full (one the app cut, or one over the card size, is allowed on the computer), and only by its short id.
  if (cmd.allow && (!rec || rec.complete === false)) {
    return { ok: false, error: !rec ? 'Unknown request. Open Akron on the computer to allow it.' : 'This request is too long to review remotely. Open Akron on the computer to allow it.', shortId: cmd.shortId, allow: false };
  }
  if (!permGate || typeof permGate.answer !== 'function') {
    return { ok: false, error: 'Permission gate not wired' };
  }
  const res = permGate.answer(fullId, {
    allow: cmd.allow,
    scope: 'once',
    feedback: cmd.feedback,
  });
  if (rec) shortPermMap.delete(cmd.shortId); // single use: a replayed "approve <id>" finds nothing
  return { ...res, shortId: cmd.shortId, fullId, allow: cmd.allow };
}

/**
 * The ntfy Title header. A header value must be Latin-1 without control characters (fetch throws a ByteString
 * TypeError otherwise), and run titles are often Hindi, Chinese or carry an emoji: those go as an RFC 2047
 * encoded word, which ntfy decodes (hunt 58). Plain ASCII titles are sent as they are.
 */
function ntfyTitleHeader(title) {
  const clean = String(title == null ? '' : title).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

async function defaultHttpPost(url, headers, bodyStr) {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: bodyStr,
    signal: AbortSignal.timeout(8000),
  });
  return { ok: res.ok, status: res.status };
}

async function sendPushAlert({
  kind = 'info',
  title = 'Akron Code',
  body = '',
  shortId = '',
  storePath = DEFAULT_STORE,
  config = null, // a config held elsewhere (the Akron Server keeps it encrypted in its vault)
  force = false,
  rateLimiter = defaultLimiter,
  transportFn = defaultHttpPost,
  nowMs = Date.now(),
} = {}) {
  if (shortId && kind === 'permission') { const rec = shortPermMap.get(String(shortId).toLowerCase()); if (rec && !remoteReviewComplete(body)) rec.complete = false; }
  const cfg = config && typeof config === 'object' ? { ...defaultConfig(), ...config } : loadConfig(storePath);
  if (!force && !cfg.enabled) return { ok: false, skipped: 'disabled' };
  // Settings › Network & Privacy: push alerts can be switched off (or Local-only), test sends included.
  const np = require('./net-policy');
  if (!np.allowed('pushChannels')) return { ok: false, skipped: 'net_off', error: np.offMessage('pushChannels') };
  if (!force) {
    if (kind === 'permission' && cfg.events && cfg.events.permissions === false) return { ok: false, skipped: 'event_disabled' };
    if (kind === 'longRun' && cfg.events && cfg.events.longRuns === false) return { ok: false, skipped: 'event_disabled' };
    if (kind === 'stuck' && cfg.events && cfg.events.stuckAlerts === false) return { ok: false, skipped: 'event_disabled' };
  }

  const rl = rateLimiter.tryConsume(nowMs);
  if (!rl.allowed) return { ok: false, rateLimited: true, error: 'Push rate limit exceeded' };

  try {
    const { redactSecrets } = require('./audit-stream');
    title = redactSecrets(String(title == null ? '' : title)).text;
    body = redactSecrets(String(body == null ? '' : body)).text;
  } catch (_) { /* redaction unavailable: send as is */ }
  const fullText = shortId
    ? `${body}\nReply: approve ${shortId} | deny ${shortId} <reason>`
    : body;

  const deliveries = [];

  if (cfg.ntfy && cfg.ntfy.enabled && cfg.ntfy.topicUrl) {
    const headers = { Title: ntfyTitleHeader(title), Priority: kind === 'permission' || kind === 'stuck' ? 'high' : 'default' };
    if (cfg.ntfy.token) headers.Authorization = `Bearer ${cfg.ntfy.token}`;
    try {
      const r = await transportFn(cfg.ntfy.topicUrl, headers, fullText);
      deliveries.push({ channel: 'ntfy', ok: Boolean(r && r.ok !== false), status: r && r.status });
    } catch (e) {
      deliveries.push({ channel: 'ntfy', ok: false, error: e.message });
    }
  }

  if (cfg.telegram && cfg.telegram.enabled && cfg.telegram.botToken && cfg.telegram.chatId) {
    const tgUrl = `https://api.telegram.org/bot${cfg.telegram.botToken}/sendMessage`;
    const payload = JSON.stringify({ chat_id: cfg.telegram.chatId, text: `${title}\n${fullText}` });
    try {
      const r = await transportFn(tgUrl, { 'Content-Type': 'application/json' }, payload);
      deliveries.push({ channel: 'telegram', ok: Boolean(r && r.ok !== false), status: r && r.status });
    } catch (e) {
      deliveries.push({ channel: 'telegram', ok: false, error: e.message });
    }
  }

  if (cfg.webhook && cfg.webhook.enabled && cfg.webhook.url) {
    const payload = JSON.stringify({ kind, title, body: fullText, shortId: shortId || null, ts: nowMs });
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.webhook.secret) {
      headers['X-Akron-Signature'] = crypto.createHmac('sha256', cfg.webhook.secret).update(payload).digest('hex');
    }
    try {
      const r = await transportFn(cfg.webhook.url, headers, payload);
      deliveries.push({ channel: 'webhook', ok: Boolean(r && r.ok !== false), status: r && r.status });
    } catch (e) {
      deliveries.push({ channel: 'webhook', ok: false, error: e.message });
    }
  }

  return {
    ok: deliveries.some((d) => d.ok) || deliveries.length === 0,
    deliveries,
    remainingRateQuota: rl.remaining,
  };
}

module.exports = {
  loadConfig,
  saveConfig,
  publicConfig,
  migrateSecrets,
  startPairing,
  completePairing,
  createRateLimiter,
  registerShortPermission,
  resolveShortPermission,
  parseInboundPushCommand,
  handleInboundPushCommand,
  sendPushAlert,
  ntfyTitleHeader,
};
