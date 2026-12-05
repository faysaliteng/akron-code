'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 13: the free Akron CLI (packages/akron-cli): the SaaS twin, its MCP server and
// `akron mcp install`. Configs are written only under a temporary home.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const PKG = path.join(__dirname, '..', 'packages', 'akron-cli');
const { createTwin, verifyStripeSignature } = require(path.join(PKG, 'src', 'twin.js'));
const install = require(path.join(PKG, 'src', 'install.js'));

async function appUnderTest(secretRef) {
  // A webhook endpoint written the way Stripe's docs say: verify, then dedupe by event id.
  const seen = []; const processed = new Set();
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const ok = verifyStripeSignature(secretRef.value, raw, req.headers['stripe-signature'], Math.floor(Date.now() / 1000));
      if (!ok) { res.writeHead(400); return res.end('bad signature'); }
      const ev = JSON.parse(raw); seen.push(ev);
      if (processed.has(ev.id)) { res.writeHead(200); return res.end('duplicate ignored'); }
      processed.add(ev.id); res.writeHead(200); res.end('ok');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/webhooks/stripe`, seen, close: () => new Promise((r) => server.close(r)) };
}

test('webhooks are signed like Stripe; chaos tests the app\'s checks', async (t) => {
  const twin = createTwin(); await twin.start(); t.after(() => twin.stop());
  const secret = { value: twin.secrets.stripeWebhook };
  const app = await appUnderTest(secret); t.after(() => app.close());
  assert.match(twin.secrets.stripeWebhook, /^twin_whsec_/);

  const r = await twin.sendWebhook({ url: app.url, type: 'invoice.paid', data: { id: 'in_1', amount_paid: 1900 } });
  assert.equal(r.deliveries[0].status, 200);
  // Independent check of the header against Stripe's documented scheme.
  const ev = app.seen[0];
  const payload = JSON.stringify(ev);
  const hdr = Object.fromEntries(r.deliveries.length && twin.stripeSignature(twin.secrets.stripeWebhook, payload, ev.created).split(',').map((p) => p.split('=')));
  assert.equal(hdr.v1, crypto.createHmac('sha256', twin.secrets.stripeWebhook).update(`${ev.created}.${payload}`).digest('hex'));

  assert.equal((await twin.sendWebhook({ url: app.url, chaos: { badSignature: true } })).deliveries[0].status, 400, 'a bad signature is refused');
  assert.equal((await twin.sendWebhook({ url: app.url, chaos: { oldTimestamp: true } })).deliveries[0].status, 400, 'a replayed old event is refused');
  const dup = await twin.sendWebhook({ url: app.url, chaos: { duplicate: true } });
  assert.deepEqual(dup.deliveries.map((d) => d.body), ['ok', 'duplicate ignored']);
  const order = await twin.sendWebhook({ url: app.url, type: 'checkout.session.completed', chaos: { outOfOrder: true } });
  assert.deepEqual(order.deliveries.map((d) => d.chaos), ['newer first', 'older after']);
  assert.equal(twin.deliveries.length, 7, '1 + bad signature + stale + 2 duplicates + 2 out of order');
});

test('OpenID sign-in: PKCE code flow, RS256 ID token from JWKS, refresh, expiry by the test clock', async (t) => {
  const twin = createTwin(); await twin.start(); t.after(() => twin.stop());
  const base = twin.base;
  const disco = await (await fetch(base + '/.well-known/openid-configuration')).json();
  assert.equal(disco.issuer, base);
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const authz = `${disco.authorization_endpoint}?response_type=code&client_id=twin_client&redirect_uri=${encodeURIComponent('http://localhost:3000/cb')}&state=s1&nonce=n1&code_challenge=${challenge}&code_challenge_method=S256&scope=openid%20email`;
  const a = await fetch(authz, { redirect: 'manual' });
  assert.equal(a.status, 302);
  const loc = new URL(a.headers.get('location'));
  assert.equal(loc.searchParams.get('state'), 's1');
  const code = loc.searchParams.get('code');
  const tokenReq = (body) => fetch(disco.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });

  assert.equal((await tokenReq({ grant_type: 'authorization_code', code, redirect_uri: 'http://localhost:3000/cb', client_id: 'twin_client', code_verifier: 'wrong' })).status, 400, 'wrong PKCE verifier');
  // The code was spent by the failed try: sign in again for a fresh one.
  const code2 = new URL((await fetch(authz, { redirect: 'manual' })).headers.get('location')).searchParams.get('code');
  const tok = await (await tokenReq({ grant_type: 'authorization_code', code: code2, redirect_uri: 'http://localhost:3000/cb', client_id: 'twin_client', code_verifier: verifier })).json();
  assert.ok(tok.access_token.startsWith('twin_at_') && tok.refresh_token && tok.id_token);
  assert.equal((await tokenReq({ grant_type: 'authorization_code', code: code2, redirect_uri: 'http://localhost:3000/cb', client_id: 'twin_client', code_verifier: verifier })).status, 400, 'a code works once');

  const [h, p, s] = tok.id_token.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  const jwks = await (await fetch(disco.jwks_uri)).json();
  const key = crypto.createPublicKey({ key: jwks.keys.find((k) => k.kid === header.kid), format: 'jwk' });
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url')), 'ID token verifies with the published key');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.iss, base); assert.equal(claims.aud, 'twin_client'); assert.equal(claims.nonce, 'n1'); assert.equal(claims.email, 'ada@twin.test');

  const me = (token) => fetch(disco.userinfo_endpoint, { headers: { authorization: `Bearer ${token}` } });
  assert.equal((await me(tok.access_token)).status, 200);
  await fetch(base + '/clock/advance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ms: 2 * 3600_000 }) });
  assert.equal((await me(tok.access_token)).status, 401, 'expired by the twin clock');
  const fresh = await (await tokenReq({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: 'twin_client' })).json();
  assert.equal((await me(fresh.access_token)).status, 200, 'refresh gives a working token');
});

test('the outbox keeps what the app sends and finds the latest code', async (t) => {
  const twin = createTwin(); await twin.start(); t.after(() => twin.stop());
  const send = (to, text) => fetch(twin.base + '/outbox', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, subject: 'Your sign-in code', text }) });
  await send('ada@twin.test', 'Your code is 111111');
  await send('bob@twin.test', 'Your code is 222222');
  await send('ada@twin.test', 'Use 482913 within 10 minutes');
  const r = await (await fetch(twin.base + '/outbox/code?to=ada%40twin.test')).json();
  assert.equal(r.code, '482913');
  assert.equal((await (await fetch(twin.base + '/outbox?to=bob%40twin.test')).json()).messages.length, 1);
  assert.equal((await fetch(twin.base + '/outbox/code?to=nobody%40twin.test')).status, 404);
});

test('akron mcp serve speaks MCP over stdio and drives the twin', async (t) => {
  const child = spawn(process.execPath, [path.join(PKG, 'bin', 'akron.js'), 'mcp', 'serve'], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  let buf = ''; const waiters = new Map(); let id = 0;
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } } });
  const rpc = (method, params) => new Promise((r) => { const n = ++id; waiters.set(n, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'akron');
  const names = (await rpc('tools/list', {})).result.tools.map((x) => x.name);
  assert.ok(['twin_start', 'twin_send_webhook', 'twin_latest_code', 'twin_clock_advance'].every((n) => names.includes(n)));
  const notYet = await rpc('tools/call', { name: 'twin_info', arguments: {} });
  assert.equal(notYet.result.isError, true);
  const started = JSON.parse((await rpc('tools/call', { name: 'twin_start', arguments: {} })).result.content[0].text);
  assert.match(started.base, /^http:\/\/127\.0\.0\.1:\d+$/);
  await fetch(started.outbox, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: 'ada@twin.test', text: 'code 735102' }) });
  const code = JSON.parse((await rpc('tools/call', { name: 'twin_latest_code', arguments: { to: 'ada@twin.test' } })).result.content[0].text);
  assert.equal(code.code, '735102');
});

test('akron mcp install writes each tool\'s own format, keeps other entries, and undoes cleanly', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-install-'));
  const w = (rel, text) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  const cursor = w('.cursor/mcp.json', JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }));
  const codex = w('.codex/config.toml', 'model = "gpt-5.5"\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n');
  const claude = w('.claude.json', JSON.stringify({ numStartups: 7, mcpServers: {} }));

  const dry = install.run(['cursor'], { home, dryRun: true });
  assert.equal(dry.results[0].changed, true);
  assert.equal(JSON.parse(fs.readFileSync(cursor, 'utf8')).mcpServers.akron, undefined, 'dry run writes nothing');

  const out = install.run(['all'], { home });
  assert.deepEqual(out.results.map((r) => [r.target, r.ok, r.changed]), [['claude-code', true, true], ['codex', true, true], ['antigravity', true, true], ['cursor', true, true], ['windsurf', true, true]]);
  const cj = JSON.parse(fs.readFileSync(cursor, 'utf8'));
  assert.equal(cj.mcpServers.github.command, 'gh-mcp', 'other servers kept');
  assert.deepEqual(cj.mcpServers.akron.args.slice(-2), ['mcp', 'serve']);
  const cl = JSON.parse(fs.readFileSync(claude, 'utf8'));
  assert.equal(cl.numStartups, 7); assert.equal(cl.mcpServers.akron.type, 'stdio');
  const toml = fs.readFileSync(codex, 'utf8');
  assert.match(toml, /\[mcp_servers\.docs\]\ncommand = "docs-mcp"/);
  assert.match(toml, /\[mcp_servers\.akron\]\ncommand = ".+"\nargs = \[".+akron\.js", "mcp", "serve"\]/);
  assert.ok(fs.existsSync(path.join(home, '.gemini', 'antigravity', 'mcp_config.json')));
  assert.ok(fs.existsSync(path.join(home, '.codeium', 'windsurf', 'mcp_config.json')));
  assert.ok(fs.existsSync(cursor + '.akron-backup'), 'backed up before the first change');

  assert.ok(install.run(['all'], { home }).results.every((r) => r.changed === false), 'a second install changes nothing');
  install.run(['all'], { home, uninstall: true });
  assert.equal(JSON.parse(fs.readFileSync(cursor, 'utf8')).mcpServers.akron, undefined);
  assert.equal(JSON.parse(fs.readFileSync(cursor, 'utf8')).mcpServers.github.command, 'gh-mcp');
  assert.doesNotMatch(fs.readFileSync(codex, 'utf8'), /mcp_servers\.akron/);
  assert.match(fs.readFileSync(codex, 'utf8'), /\[mcp_servers\.docs\]/);

  w('.cursor/mcp.json', '{ broken');
  const bad = install.run(['cursor'], { home });
  assert.equal(bad.results[0].ok, false);
  assert.equal(fs.readFileSync(cursor, 'utf8'), '{ broken', 'a broken file is reported, never overwritten');
  fs.rmSync(home, { recursive: true, force: true });
});
