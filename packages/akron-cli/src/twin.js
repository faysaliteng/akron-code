'use strict';
// The SaaS twin: a local stand-in for the services an app under test talks to, so an
// agent can test sign-in, payments and email codes without real accounts or real money.
//
//   Stripe-style webhooks   POST /stripe/send      signed exactly like Stripe (Stripe-Signature: t=…,v1=…)
//                           chaos: duplicate, out of order, delay, bad signature
//                           GET  /stripe/log       every delivery and the app's answer
//   OAuth 2 / OpenID        /.well-known/openid-configuration, /oauth/authorize (PKCE S256),
//                           /oauth/token (code, refresh_token), /oauth/userinfo, /oauth/jwks
//   OTP outbox              POST /outbox (the app sends its email or SMS here),
//                           GET /outbox?to=, GET /outbox/code?to= (the latest 4–8 digit code)
//   Clock                   GET /clock, POST /clock/advance {ms}: tokens and codes expire by it
//
// Everything is in memory and made up: test secrets start with "twin_" so they are easy
// to spot (and the tripwires flag them in real code).
const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');

const b64u = (b) => Buffer.from(b).toString('base64url');

/** Stripe's scheme: v1 = HMAC-SHA256(secret, `${t}.${payload}`), hex. */
function stripeSignature(secret, payload, t) {
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  return `t=${t},v1=${v1}`;
}
/** The check an app should do (what stripe.webhooks.constructEvent does). */
function verifyStripeSignature(secret, payload, header, nowSec, toleranceSec = 300) {
  const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.split('=').map((s) => s.trim())));
  const t = Number(parts.t);
  if (!t || !parts.v1) return false;
  if (Math.abs(nowSec - t) > toleranceSec) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  return want.length === parts.v1.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(parts.v1));
}

function createTwin({ port = 0, host = '127.0.0.1', fetchImpl = globalThis.fetch } = {}) {
  let offsetMs = 0;
  const now = () => Date.now() + offsetMs;
  const secrets = {
    stripeWebhook: 'twin_whsec_' + crypto.randomBytes(12).toString('hex'),
    oidcClientId: 'twin_client',
    oidcClientSecret: 'twin_secret_' + crypto.randomBytes(12).toString('hex'),
  };
  const users = [{ sub: 'twin-user-1', email: 'ada@twin.test', name: 'Ada Twin', email_verified: true }];
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'twin-' + crypto.randomBytes(4).toString('hex');
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const codes = new Map(); // auth code -> { clientId, redirectUri, challenge, user, nonce, exp }
  const tokens = new Map(); // access/refresh token -> { user, exp, kind }
  const outbox = [];
  const deliveries = [];
  let base = '';

  function signJwt(claims) {
    const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
    const body = b64u(JSON.stringify(claims));
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
  }
  function issue(user, nonce) {
    const iat = Math.floor(now() / 1000);
    const access = 'twin_at_' + crypto.randomBytes(16).toString('hex');
    const refresh = 'twin_rt_' + crypto.randomBytes(16).toString('hex');
    tokens.set(access, { user, exp: now() + 3600_000, kind: 'access' });
    tokens.set(refresh, { user, exp: now() + 30 * 86_400_000, kind: 'refresh' });
    return {
      access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh,
      id_token: signJwt({ iss: base, aud: secrets.oidcClientId, sub: user.sub, email: user.email, email_verified: true, name: user.name, iat, exp: iat + 3600, ...(nonce ? { nonce } : {}) }),
    };
  }

  /** Send one Stripe-style event to the app, with optional chaos. */
  async function sendWebhook({ url, type = 'checkout.session.completed', data = {}, chaos = {} } = {}) {
    if (!/^https?:\/\//.test(String(url || ''))) throw new Error('url must be http(s)');
    const t = Math.floor(now() / 1000);
    const event = { id: 'evt_twin_' + crypto.randomBytes(8).toString('hex'), object: 'event', type, created: t, livemode: false, data: { object: data } };
    const deliver = async (ev, opts = {}) => {
      const payload = JSON.stringify(ev);
      const sig = opts.badSignature ? stripeSignature('twin_whsec_wrong', payload, t) : stripeSignature(secrets.stripeWebhook, payload, opts.oldTimestamp ? t - 3600 : t);
      const rec = { id: ev.id, type: ev.type, url, at: new Date(now()).toISOString(), chaos: opts.label || '', status: 0, body: '' };
      try {
        const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sig, 'user-agent': 'Stripe/1.0 (+akron-twin)' }, body: payload });
        rec.status = r.status; rec.body = (await r.text()).slice(0, 500);
      } catch (e) { rec.status = 0; rec.body = 'unreachable: ' + e.message; }
      deliveries.push(rec);
      return rec;
    };
    const out = [];
    if (chaos.delayMs) await new Promise((r) => setTimeout(r, Math.min(Number(chaos.delayMs) || 0, 10_000)));
    if (chaos.outOfOrder) {
      // An older event about the same object arrives after the newer one.
      const older = { ...event, id: 'evt_twin_' + crypto.randomBytes(8).toString('hex'), type: chaos.olderType || 'checkout.session.async_payment_pending', created: t - 60 };
      out.push(await deliver(event, { label: 'newer first' }));
      out.push(await deliver(older, { label: 'older after' }));
    } else {
      out.push(await deliver(event, { badSignature: chaos.badSignature, oldTimestamp: chaos.oldTimestamp, label: chaos.badSignature ? 'bad signature' : (chaos.oldTimestamp ? 'stale timestamp' : '') }));
    }
    if (chaos.duplicate) out.push(await deliver(event, { label: 'duplicate' }));
    return { event, deliveries: out };
  }

  const json = (res, code, obj, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(obj)); };
  const readBody = (req) => new Promise((resolve) => { let raw = ''; req.setEncoding('utf8'); req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); }); req.on('end', () => resolve(raw)); });
  const parseBody = (raw, type) => {
    if (/json/.test(type || '')) { try { return JSON.parse(raw || '{}'); } catch (_) { return {}; } }
    return Object.fromEntries(new URLSearchParams(raw));
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, base || 'http://127.0.0.1');
    const p = u.pathname;
    try {
      if (req.method === 'GET' && p === '/') return json(res, 200, { twin: 'akron', base, endpoints: ['/stripe/send', '/stripe/log', '/.well-known/openid-configuration', '/outbox', '/outbox/code', '/clock'], secrets: { stripeWebhook: secrets.stripeWebhook, oidcClientId: secrets.oidcClientId, oidcClientSecret: secrets.oidcClientSecret }, testUser: users[0] });
      if (req.method === 'GET' && p === '/clock') return json(res, 200, { now: new Date(now()).toISOString(), offsetMs });
      if (req.method === 'POST' && p === '/clock/advance') { const b = parseBody(await readBody(req), req.headers['content-type']); offsetMs += Math.max(0, Number(b.ms) || 0); return json(res, 200, { now: new Date(now()).toISOString(), offsetMs }); }
      if (req.method === 'POST' && p === '/stripe/send') { const b = parseBody(await readBody(req), 'json'); return json(res, 200, await sendWebhook(b)); }
      if (req.method === 'GET' && p === '/stripe/log') return json(res, 200, { deliveries });
      if (req.method === 'POST' && p === '/outbox') {
        const b = parseBody(await readBody(req), req.headers['content-type']);
        const msg = { id: outbox.length + 1, to: String(b.to || ''), subject: String(b.subject || ''), text: String(b.text || b.body || ''), at: new Date(now()).toISOString() };
        outbox.push(msg); return json(res, 201, msg);
      }
      if (req.method === 'GET' && p === '/outbox') { const to = u.searchParams.get('to'); return json(res, 200, { messages: outbox.filter((m) => !to || m.to === to) }); }
      if (req.method === 'GET' && p === '/outbox/code') {
        const to = u.searchParams.get('to');
        const m = [...outbox].reverse().find((x) => (!to || x.to === to) && /\b\d{4,8}\b/.test(`${x.subject} ${x.text}`));
        if (!m) return json(res, 404, { error: 'no code yet' });
        return json(res, 200, { code: /\b(\d{4,8})\b/.exec(`${m.subject} ${m.text}`)[1], message: m });
      }
      if (req.method === 'GET' && p === '/.well-known/openid-configuration') {
        return json(res, 200, { issuer: base, authorization_endpoint: base + '/oauth/authorize', token_endpoint: base + '/oauth/token', userinfo_endpoint: base + '/oauth/userinfo', jwks_uri: base + '/oauth/jwks', response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], id_token_signing_alg_values_supported: ['RS256'], subject_types_supported: ['public'], scopes_supported: ['openid', 'email', 'profile'] });
      }
      if (req.method === 'GET' && p === '/oauth/jwks') return json(res, 200, { keys: [jwk] });
      if (req.method === 'GET' && p === '/oauth/authorize') {
        // The test user signs in and consents at once: the redirect carries the code.
        const q = u.searchParams;
        if (q.get('client_id') !== secrets.oidcClientId) return json(res, 400, { error: 'unauthorized_client' });
        if (q.get('response_type') !== 'code') return json(res, 400, { error: 'unsupported_response_type' });
        const redirect = q.get('redirect_uri') || '';
        if (!/^https?:\/\//.test(redirect)) return json(res, 400, { error: 'invalid_request', error_description: 'redirect_uri' });
        if (q.get('code_challenge') && q.get('code_challenge_method') !== 'S256') return json(res, 400, { error: 'invalid_request', error_description: 'only S256' });
        const code = 'twin_code_' + crypto.randomBytes(12).toString('hex');
        codes.set(code, { redirectUri: redirect, challenge: q.get('code_challenge') || '', user: users[0], nonce: q.get('nonce') || '', exp: now() + 600_000 });
        const back = new URL(redirect); back.searchParams.set('code', code); if (q.get('state')) back.searchParams.set('state', q.get('state'));
        res.writeHead(302, { location: back.toString() }); return res.end();
      }
      if (req.method === 'POST' && p === '/oauth/token') {
        const b = parseBody(await readBody(req), req.headers['content-type']);
        let id = b.client_id; let secret = b.client_secret;
        const basic = /^Basic (.+)$/.exec(String(req.headers.authorization || ''));
        if (basic) { [id, secret] = Buffer.from(basic[1], 'base64').toString().split(':'); }
        if (id !== secrets.oidcClientId) return json(res, 401, { error: 'invalid_client' });
        if (b.grant_type === 'authorization_code') {
          const c = codes.get(b.code); codes.delete(b.code);
          if (!c || c.exp < now() || c.redirectUri !== b.redirect_uri) return json(res, 400, { error: 'invalid_grant' });
          if (c.challenge) {
            const calc = crypto.createHash('sha256').update(String(b.code_verifier || '')).digest('base64url');
            if (calc !== c.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE' });
          } else if (secret !== secrets.oidcClientSecret) return json(res, 401, { error: 'invalid_client' });
          return json(res, 200, issue(c.user, c.nonce));
        }
        if (b.grant_type === 'refresh_token') {
          const t = tokens.get(b.refresh_token);
          if (!t || t.kind !== 'refresh' || t.exp < now()) return json(res, 400, { error: 'invalid_grant' });
          tokens.delete(b.refresh_token);
          return json(res, 200, issue(t.user));
        }
        return json(res, 400, { error: 'unsupported_grant_type' });
      }
      if (req.method === 'GET' && p === '/oauth/userinfo') {
        const tok = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''));
        const t = tok && tokens.get(tok[1]);
        if (!t || t.kind !== 'access' || t.exp < now()) return json(res, 401, { error: 'invalid_token' }, { 'www-authenticate': 'Bearer error="invalid_token"' });
        return json(res, 200, t.user);
      }
      return json(res, 404, { error: 'not_found' });
    } catch (e) {
      return json(res, 500, { error: String(e && e.message || e) });
    }
  });

  return {
    secrets, users, now,
    get base() { return base; },
    stripeSignature, verifyStripeSignature, sendWebhook,
    advance(ms) { offsetMs += Math.max(0, Number(ms) || 0); return new Date(now()).toISOString(); },
    reset() { outbox.length = 0; deliveries.length = 0; codes.clear(); tokens.clear(); offsetMs = 0; },
    outbox, deliveries,
    start() {
      return new Promise((resolve, reject) => {
        const fail = (e) => reject(e && e.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use: choose another one.`) : e);
        server.once('error', fail);
        server.listen(port, host, () => { server.removeListener('error', fail); base = `http://${host}:${server.address().port}`; resolve(base); });
      });
    },
    stop() { return new Promise((resolve) => server.close(() => resolve())); },
  };
}

module.exports = { createTwin, stripeSignature, verifyStripeSignature };
