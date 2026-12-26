'use strict';
// `akron mcp serve`: the SaaS twin as MCP tools over stdio (newline-delimited
// JSON-RPC 2.0), for Claude Code, Codex, Antigravity, Cursor, Windsurf or Akron Code.
const readline = require('readline');
const { createTwin } = require('./twin');

const VERSION = require('../package.json').version;
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required });
const TOOLS = [
  { name: 'twin_start', description: 'Start the SaaS twin (fake Stripe webhooks, OAuth/OpenID sign-in, email/SMS code outbox, test clock) on this computer. Returns its base URL, the test secrets to put in the app\'s TEST configuration, and the test user. Start it before the other twin_ tools.', inputSchema: obj({ port: { type: 'number', description: 'Port (default: any free port)' } }) },
  { name: 'twin_info', description: 'The running twin: base URL, OpenID discovery URL, client id/secret, Stripe webhook secret, test user.', inputSchema: obj() },
  { name: 'twin_send_webhook', description: 'Send a Stripe-style event, signed exactly like Stripe (Stripe-Signature header), to the app under test. chaos: { duplicate, outOfOrder, badSignature, oldTimestamp, delayMs } tests that the app verifies signatures, ignores duplicates and handles late events. Returns each delivery with the app\'s HTTP status.', inputSchema: obj({ url: { type: 'string' }, type: { type: 'string', description: 'e.g. checkout.session.completed, invoice.paid, customer.subscription.deleted' }, data: { type: 'object' }, chaos: { type: 'object' } }, ['url']) },
  { name: 'twin_webhook_log', description: 'Every webhook delivery so far and how the app answered.', inputSchema: obj() },
  { name: 'twin_outbox', description: 'Messages the app sent to the twin\'s outbox (point the app\'s test mailer or SMS sender at <base>/outbox). Optional to: filter.', inputSchema: obj({ to: { type: 'string' } }) },
  { name: 'twin_latest_code', description: 'The latest 4–8 digit one-time code sent to an address (sign-in codes, 2FA).', inputSchema: obj({ to: { type: 'string' } }) },
  { name: 'twin_clock_advance', description: 'Move the twin\'s clock forward (for example 3600000 for one hour): its tokens and codes expire by this clock. Returns the new time.', inputSchema: obj({ ms: { type: 'number' } }, ['ms']) },
  { name: 'twin_reset', description: 'Forget all messages, deliveries, codes and tokens, and reset the clock.', inputSchema: obj() },
];

function createMcpHandler({ twinFactory = createTwin } = {}) {
  let twin = null;
  const need = () => { if (!twin) throw new Error('The twin is not running: call twin_start first.'); return twin; };
  const info = () => ({ base: twin.base, discovery: twin.base + '/.well-known/openid-configuration', outbox: twin.base + '/outbox', clientId: twin.secrets.oidcClientId, clientSecret: twin.secrets.oidcClientSecret, stripeWebhookSecret: twin.secrets.stripeWebhook, testUser: twin.users[0], note: 'Test values only: keep them in test configuration, never in production code.' });
  const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });

  async function call(name, args = {}) {
    switch (name) {
      case 'twin_start': if (!twin) { const t = twinFactory({ port: Number(args.port) || 0 }); await t.start(); twin = t; } return text(info());
      case 'twin_info': need(); return text(info());
      case 'twin_send_webhook': return text(await need().sendWebhook(args));
      case 'twin_webhook_log': return text({ deliveries: need().deliveries });
      case 'twin_outbox': return text({ messages: need().outbox.filter((m) => !args.to || m.to === args.to) });
      case 'twin_latest_code': {
        const m = [...need().outbox].reverse().find((x) => (!args.to || x.to === args.to) && /\b\d{4,8}\b/.test(`${x.subject} ${x.text}`));
        return m ? text({ code: /\b(\d{4,8})\b/.exec(`${m.subject} ${m.text}`)[1], to: m.to, at: m.at }) : text('No code in the outbox yet.');
      }
      case 'twin_clock_advance': return text({ now: need().advance(args.ms) });
      case 'twin_reset': need().reset(); return text('Twin reset.');
      default: throw Object.assign(new Error('unknown tool: ' + name), { code: -32602 });
    }
  }

  async function handle(msg) {
    const { id, method, params } = msg || {};
    const reply = (result) => ({ jsonrpc: '2.0', id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (typeof method !== 'string') return fail(-32600, 'invalid request');
    if (method.startsWith('notifications/')) return undefined;
    if (method === 'initialize') return reply({ protocolVersion: (params && params.protocolVersion) || '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'akron', version: VERSION }, instructions: 'Akron SaaS twin: test sign-in (OAuth/OpenID), payments webhooks (Stripe-signed, with chaos), email/SMS codes and expiry without real accounts. Call twin_start first and put the returned test secrets only in the app\'s test configuration.' });
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: TOOLS });
    if (method === 'tools/call') {
      try { return reply(await call(params && params.name, (params && params.arguments) || {})); } catch (e) {
        if (e.code === -32602) return fail(-32602, e.message);
        return reply({ content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true });
      }
    }
    return fail(-32601, 'method not found: ' + method);
  }
  return { handle, stop: () => (twin ? twin.stop() : Promise.resolve()) };
}

function serveStdio({ input = process.stdin, output = process.stdout } = {}) {
  const h = createMcpHandler();
  const rl = readline.createInterface({ input });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg; try { msg = JSON.parse(line); } catch (_) { output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n'); return; }
    const out = await h.handle(msg);
    if (out) output.write(JSON.stringify(out) + '\n');
  });
  rl.on('close', () => { h.stop().finally(() => process.exit(0)); });
  return h;
}

module.exports = { TOOLS, createMcpHandler, serveStdio };
