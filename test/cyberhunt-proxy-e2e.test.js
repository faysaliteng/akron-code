'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// CyberHunt end to end through the REAL website proxy (website/app: route, gate, key pool) on 127.0.0.1,
// with a fake upstream model behind the pool (no real model, no real network). The desktop side is the
// real licence module (a licence the server signed), the real cyberhunt transport and the real agent loop.
//   - the model asks for a tool; the tool runs here; the result goes back as its own proxy call
//   - the verified flag is read from the database on every step (revoke mid-turn → next step refused)
//   - a mutating tool goes through the permission prompt; declined → nothing changes on disk
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-cyber-e2e-'));
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const privatePart = require('./helpers/private-part');

const ROOT = path.join(__dirname, '..');
const SKIP = privatePart('website/app/lib/cyberhunt.js', 'website/app/test/helpers.js', 'website/app/node_modules/pg-mem')
  || privatePart.core('agent-loop') || false;
const UA_VERSION = '1.8.1';
const DEVICE = 'device-cy-e2e-01';

/** Scripted upstream: the first call of a turn asks for `tool`, a call carrying tool results answers in text. */
function fakeUpstream() {
  const calls = [];
  let tool = null; // () => { name, arguments }
  return {
    calls,
    set tool(fn) { tool = fn; },
    fetchImpl: async (url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push({ url, body, auth: opts.headers.authorization });
      const last = body.messages[body.messages.length - 1];
      let message;
      if (last.role === 'tool') message = { role: 'assistant', content: `Done. Tool said: ${String(last.content).slice(0, 60)}` };
      else if (tool && Array.isArray(body.tools) && body.tools.length) {
        const t = tool();
        message = { role: 'assistant', content: null, tool_calls: [{ id: `call_${calls.length}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.arguments) } }] };
      } else message = { role: 'assistant', content: 'No tools needed.' };
      return new Response(JSON.stringify({ model: 'sec-model', choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 10 } }), { status: 200 });
    },
  };
}

async function startSite() {
  const helpers = await import(pathToFileURL(path.join(ROOT, 'website/app/test/helpers.js')).href);
  const orgHelpers = await import(pathToFileURL(path.join(ROOT, 'website/app/test/org-helpers.js')).href);
  const up = fakeUpstream();
  const h = await helpers.makeApp({ fetchImpl: up.fetchImpl });
  const { org } = await orgHelpers.orgWithDomain(h);
  await orgHelpers.addMember(h, org, 'mem@acme.test');
  await h.db.query('UPDATE orgs SET cyber_verified = TRUE, cyber_verified_at = now() WHERE id = $1', [org.id]);
  const { user: admin } = await helpers.signupVerified(h, { email: 'boss@example.com', name: 'Boss' });
  await helpers.promoteAdmin(h, admin.id);
  await h.app.ctx.cyberhunt.pool.add({ provider: 'custom', label: 'Sec', api_key: 'sk-cyber-0123456789abcdefghij', model: 'sec-model', base_url: 'https://llm.sec.test/v1', priority: 10 }, admin.id);
  h.app.ctx.cyberhunt.invalidate();
  const dev = await orgHelpers.deviceToken(h, 'mem@acme.test', DEVICE);
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const url = `http://127.0.0.1:${h.app.server.address().port}`;
  const pub = crypto.createPublicKey(crypto.createPrivateKey({ key: Buffer.from(helpers.TEST_LICENSE_KEY, 'base64'), format: 'der', type: 'pkcs8' }))
    .export({ type: 'spki', format: 'der' }).toString('base64');
  const setVerified = (v) => h.db.query('UPDATE orgs SET cyber_verified = $2 WHERE id = $1', [org.id, v]);
  return { h, up, org, dev, url, pub, setVerified };
}

/** The desktop signed in to the local site with the licence the site signed. */
function signInDesktop(site) {
  const lic = require('../electron/license');
  process.env.AKRON_ACCOUNT_API = site.url;
  const store = new Map([['akron:account-token', site.dev.token]]);
  site.proxyCalls = [];
  const countingFetch = async (u, o) => { const r = await globalThis.fetch(u, o); site.proxyCalls.push({ url: String(u), status: r.status }); return r; };
  lic.configure({ secretstore: { get: (k) => store.get(k), set: (k, v) => store.set(k, v), del: (k) => store.delete(k) }, version: UA_VERSION, fetch: countingFetch, isPackaged: false, testKey: site.pub });
  fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });
  fs.writeFileSync(path.join(process.env.AUTOBOT_HOME, 'account.json'), JSON.stringify({ email: 'mem@acme.test', deviceId: DEVICE, license: site.dev.license }));
  return lic;
}

const provider = { transport: 'cyberhunt', model: 'akron-cyberhunt', contextWindow: 128000, routingMode: 'direct' };

test('CyberHunt e2e through the real website proxy: tool loop, per-step verification, revoke mid-turn, permission prompt', { skip: SKIP }, async () => {
  const site = await startSite();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cyber-e2e-work-'));
  try {
    const lic = signInDesktop(site);
    const cyber = require('../electron/cyberhunt');
    const llm = require('../electron/llm');
    // The site signed the `cy` claim (the org is verified and the member holds a seat).
    assert.strictEqual(lic.status().cyber, true, 'CyberHunt offered from the signed licence');
    assert.strictEqual(cyber.providerRow().transport, 'cyberhunt');

    // 1) Read-only tool: model asks to Read a file, the agent loop runs it here, the result goes back.
    fs.writeFileSync(path.join(work, 'target.c'), 'char buf[8]; strcpy(buf, input); // CANARY-READ');
    site.up.tool = () => ({ name: 'Read', arguments: { file_path: path.join(work, 'target.c'), path: path.join(work, 'target.c') } });
    const asked1 = [];
    let out = await llm.runAgent({ provider, messages: [{ role: 'user', content: 'Audit target.c' }], cwd: work, emit: () => {}, turnStart: false, approveTool: async (n) => { asked1.push(n); return true; } });
    assert.strictEqual(site.up.calls.length, 2, 'two upstream calls: the turn and the tool step');
    assert.ok(site.up.calls[0].body.tools.some((t) => t.function.name === 'Read'), 'the app\'s tool definitions reached the upstream');
    assert.strictEqual(site.up.calls[0].auth, 'Bearer sk-cyber-0123456789abcdefghij', 'the pool key is used on the server only');
    const stepMsgs = site.up.calls[1].body.messages;
    const toolMsg = stepMsgs.find((m) => m.role === 'tool');
    assert.match(toolMsg.content, /CANARY-READ/, 'the tool ran on this computer and its result went back');
    assert.match(String([...out].reverse().find((m) => m.role === 'assistant').content), /Done\. Tool said/);
    const usage = await site.h.db.one('SELECT requests FROM cyber_usage WHERE org_id = $1', [site.org.id]);
    assert.strictEqual(Number(usage.requests), 2, 'each step is its own proxied, counted call');

    // 2) Mutating tool: Write must go through the permission prompt. Declined → nothing written.
    const target = path.join(work, 'pwned.txt');
    site.up.tool = () => ({ name: 'Write', arguments: { file_path: target, path: target, content: 'WRITTEN' } });
    const asked2 = [];
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'Write pwned.txt' }], cwd: work, emit: () => {}, turnStart: false, approveTool: async (n) => { asked2.push(n); return false; } });
    assert.ok(asked2.includes('Write'), `the permission prompt was asked for Write: ${JSON.stringify(asked2)}`);
    assert.strictEqual(fs.existsSync(target), false, 'declined: nothing written');
    const denied = site.up.calls[site.up.calls.length - 1].body.messages.find((m) => m.role === 'tool');
    assert.match(denied.content, /Denied|declined|denied/i, 'the model is told the call was declined');
    // A shell command that changes files is prompted for too.
    const touched = path.join(work, 'touched.txt');
    site.up.tool = () => ({ name: 'Bash', arguments: { command: `touch ${JSON.stringify(touched)}` } });
    const asked3 = [];
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'touch it' }], cwd: work, emit: () => {}, turnStart: false, approveTool: async (n) => { asked3.push(n); return false; } });
    assert.ok(asked3.includes('Bash'), `the permission prompt was asked for Bash: ${JSON.stringify(asked3)}`);
    assert.strictEqual(fs.existsSync(touched), false, 'declined: the command never ran');
    // Allowed → written.
    site.up.tool = () => ({ name: 'Write', arguments: { file_path: target, path: target, content: 'WRITTEN' } });
    const ev4 = []; const asked4 = [];
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'Write pwned.txt' }], cwd: work, emit: (e) => ev4.push(e), turnStart: false, approveTool: async (n) => { asked4.push(n); return true; } });
    assert.ok(asked4.includes('Write'), `asked again on the next turn (a decline is not remembered as allow): ${JSON.stringify(asked4)}`);
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'WRITTEN');

    // 3) Revoke mid-turn: the org loses verification while the tool prompt is open; the next step is refused
    //    by the server (fresh database read), and the upstream never sees it.
    const before = site.up.calls.length;
    const proxyBefore = site.proxyCalls.length;
    const events = [];
    let prompts = 0;
    const target3 = path.join(work, 'after-revoke.txt');
    site.up.tool = () => ({ name: 'Write', arguments: { file_path: target3, path: target3, content: 'X' } });
    await llm.runAgent({
      provider, messages: [{ role: 'user', content: 'Write after-revoke.txt' }], cwd: work, emit: (e) => events.push(e), turnStart: false,
      approveTool: async () => { prompts += 1; await site.setVerified(false); return true; },
    }).catch((e) => events.push({ type: 'error', text: String(e && e.message) }));
    assert.strictEqual(prompts, 1);
    assert.strictEqual(site.up.calls.length, before + 1, 'only the first step reached the upstream; the step after the revoke was refused');
    assert.match(JSON.stringify(events), /verified cybersecurity companies/, 'the refusal reaches the user');
    const after = site.proxyCalls.slice(proxyBefore);
    assert.deepStrictEqual(after.map((c) => c.status), [200, 403], `one refused step, not retried: ${JSON.stringify(after)}`);
    assert.ok(after.every((c) => c.url === `${site.url}/api/app/cyberhunt/chat`));
    const refused = await site.h.db.one('SELECT requests FROM cyber_usage WHERE org_id = $1', [site.org.id]);
    assert.strictEqual(Number(refused.requests), 2 + 2 + 2 + 2 + 1, 'the refused step was not counted as a served request');

    // 4) Re-verified: works again on the very next turn without a new licence.
    await site.setVerified(true);
    site.up.tool = null;
    out = await llm.runAgent({ provider, messages: [{ role: 'user', content: 'Anything else?' }], cwd: work, emit: () => {}, turnStart: false, approveTool: async () => true });
    assert.match(String([...out].reverse().find((m) => m.role === 'assistant').content), /No tools needed/);
  } finally {
    try { require('../electron/license').configure({ secretstore: null, fetch: globalThis.fetch, testKey: null }); } catch (_) {}
    delete process.env.AKRON_ACCOUNT_API;
    await site.h.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
});
