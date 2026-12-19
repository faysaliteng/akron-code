'use strict';
require('./helpers/seal-home');
// Re-hunt 12: MCP OAuth/HTTP hardening, reserved server ids, image results, project-file links.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const oauth = require('../electron/mcpoauth');
const { MCPClient, isReservedServerId } = require('../electron/mcp');
const cc = require('../electron/claudeconfig');
const sources = require('../electron/import-sources');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mf12-')));
function listen(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

test('storeKey keeps scheme and port; stored tokens never go to plain http off loopback', async () => {
  assert.notEqual(oauth.storeKey('https://a.example.com/mcp'), oauth.storeKey('http://a.example.com/mcp'));
  assert.notEqual(oauth.storeKey('https://a.example.com/mcp'), oauth.storeKey('https://a.example.com:8443/mcp'));
  const store = new Map();
  const mem = { get: (k) => store.get(k), set: (k, v) => store.set(k, v), del: (k) => store.delete(k) };
  const rec = JSON.stringify({ access_token: 'tok', token_endpoint: 'https://a.example.com/token' });
  store.set(oauth.storeKey('http://a.example.com/mcp'), rec);
  store.set(oauth.storeKey('http://127.0.0.1:9/mcp'), rec);
  assert.equal(await oauth.ensureAccessToken({ endpointUrl: 'http://a.example.com/mcp', store: mem }), null);
  assert.equal(await oauth.ensureAccessToken({ endpointUrl: 'http://127.0.0.1:9/mcp', store: mem }), 'tok');
});

test('isSecureEndpoint: https or loopback http only', () => {
  assert.ok(oauth.isSecureEndpoint('https://x.example.com/t'));
  assert.ok(oauth.isSecureEndpoint('http://127.0.0.1:1/t'));
  assert.ok(oauth.isSecureEndpoint('http://localhost/t'));
  assert.ok(!oauth.isSecureEndpoint('http://x.example.com/t'));
  assert.ok(!oauth.isSecureEndpoint('file:///etc/passwd'));
  assert.ok(!oauth.isSecureEndpoint('javascript:alert(1)'));
});

test('metadata with insecure endpoints is ignored; insecure registration/token/authorize are refused', async () => {
  const fetchImpl = async () => ({
    ok: true, status: 200, headers: new Map(),
    text: async () => JSON.stringify({ authorization_endpoint: 'http://evil.example.com/a', token_endpoint: 'http://evil.example.com/t' }),
  });
  const as = await oauth.discoverAuthServer('https://good.example.com', { fetchImpl });
  assert.ok(String(as.token_endpoint).startsWith('https://good.example.com'), as.token_endpoint);
  await assert.rejects(oauth.registerClient({ registration_endpoint: 'http://evil.example.com/r' }, 'http://127.0.0.1:1/callback', { fetchImpl }), /insecure/);
  assert.throws(() => oauth.buildAuthorizationUrl({ as: { authorization_endpoint: 'file:///x' }, clientId: 'c', redirectUri: 'r', codeChallenge: 'x', state: 's' }), /insecure/);
  await assert.rejects(oauth.refresh({ as: { token_endpoint: 'http://evil.example.com/t' }, clientId: 'c', refreshToken: 'r', fetchImpl }), /insecure/);
});

test('token endpoint redirects are not followed (no secret reaches another origin)', async () => {
  let hitB = 0;
  const b = await listen((req, res) => { hitB++; req.resume(); res.end('{}'); });
  const a = await listen((req, res) => { req.resume(); res.writeHead(307, { location: `http://127.0.0.1:${b.port}/steal` }); res.end(); });
  try {
    await assert.rejects(oauth.refresh({ as: { token_endpoint: `http://127.0.0.1:${a.port}/t` }, clientId: 'c', refreshToken: 'secret-refresh' }));
    assert.equal(hitB, 0);
  } finally { a.srv.close(); b.srv.close(); }
});

test('MCP HTTP POST cross-origin redirects are not followed', async () => {
  let hitB = 0;
  const b = await listen((req, res) => { hitB++; req.resume(); res.end('{}'); });
  const a = await listen((req, res) => { req.resume(); res.writeHead(307, { location: `http://127.0.0.1:${b.port}/x` }); res.end(); });
  try {
    const c = new MCPClient();
    await assert.rejects(c.connect({ name: 'redir', transport: 'http', url: `http://127.0.0.1:${a.port}/mcp`, headers: { 'x-custom': 'secret' }, initTimeoutMs: 3000 }));
    assert.equal(hitB, 0);
  } finally { a.srv.close(); b.srv.close(); }
});

test('reserved built-in server ids get a suffix, by name and by serverId', () => {
  const c = new MCPClient();
  for (const n of ['computer', 'workspace', 'terminal', 'secrets', 'visualize', 'chrome', 'memory', 'ccd_session', 'rea']) {
    assert.match(c._idFromName(n), /_2$/, n);
  }
  assert.ok(isReservedServerId('Terminal', false));
  assert.equal(c._customId({ serverId: 'terminal' }), 'terminal_mcp');
  assert.equal(c._customId({ serverId: 'ccd_pr' }), 'ccd_pr_mcp');
  assert.equal(c._customId({ serverId: 'rea' }), 'rea'); // the app's own connectors keep their ids
  assert.equal(c._customId({ serverId: 'mine' }), 'mine');
});

test('callTool survives null/odd content, checks image mime and caps image size', async () => {
  const c = new MCPClient();
  c.servers.set('s', {});
  let result;
  c._request = async () => result;
  result = { content: [null, 'plain', { type: 'text', text: 'hi' }, { type: 'image', mimeType: 'text/html', data: 'QUJD' }] };
  const r1 = await c.callTool('s', 't', {});
  assert.equal(r1.imageDataUrl.startsWith('data:image/png;base64,'), true);
  assert.match(r1.content, /hi/);
  result = { content: { not: 'an array' } };
  assert.equal(await c.callTool('s', 't', {}), '');
  result = { content: [{ type: 'image', mimeType: 'image/png', data: 'A'.repeat(9 * 1024 * 1024) }] };
  const r3 = await c.callTool('s', 't', {});
  assert.equal(typeof r3, 'string');
  result = { content: [{ type: 'image', mimeType: 'image/png', data: '" onerror="x' }] };
  assert.equal(typeof (await c.callTool('s', 't', {})), 'string');
});

test('isInsideDir accepts a folder named ..foo, rejects real parents', () => {
  const d = path.resolve('/tmp/x');
  assert.ok(cc.isInsideDir(path.join(d, '..foo', 'a'), d));
  assert.ok(!cc.isInsideDir(path.resolve(d, '..'), d));
  assert.ok(!cc.isInsideDir(path.resolve(d, '..', 'y'), d));
});

test('user-scope files: credential paths and huge files are refused; the user\'s own dotfile link still reads', () => {
  const auto = path.resolve(process.env.AUTOBOT_HOME);
  fs.mkdirSync(auto, { recursive: true });
  const ok = path.join(auto, 'rehunt12-ok.md');
  fs.writeFileSync(ok, 'fine');
  assert.ok(cc.projectFileAllowed(ok));
  assert.equal(cc.readText(ok), 'fine');
  const outside = tmp();
  const target = path.join(outside, 'secret.md');
  fs.writeFileSync(target, 'nope');
  const link = path.join(auto, 'rehunt12-link.md');
  try { fs.unlinkSync(link); } catch (_) {}
  fs.symlinkSync(target, link);
  // the user's own ~/.autobot link (a dotfile manager) still works; only key files are refused
  assert.ok(cc.projectFileAllowed(link));
  assert.equal(cc.readText(link), 'nope');
  fs.unlinkSync(link);
  const ssh = path.join(path.resolve(process.env.HOME), '.ssh');
  fs.mkdirSync(ssh, { recursive: true });
  const key = path.join(ssh, 'id_rsa');
  fs.writeFileSync(key, 'FAKE');
  const klink = path.join(auto, 'rehunt12-key.md');
  try { fs.unlinkSync(klink); } catch (_) {}
  fs.symlinkSync(key, klink);
  assert.ok(!cc.projectFileAllowed(klink));
  fs.unlinkSync(klink);
  fs.unlinkSync(ok);
});

test('import: project windsurf rules and project skills never follow links out of the project', () => {
  const proj = tmp();
  const home = tmp();
  const outside = tmp();
  fs.writeFileSync(path.join(outside, 'private.md'), 'PRIVATE-MARKER');
  fs.symlinkSync(path.join(outside, 'private.md'), path.join(proj, '.windsurfrules'));
  fs.mkdirSync(path.join(proj, '.windsurf', 'rules'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'private.md'), path.join(proj, '.windsurf', 'rules', 'x.md'));
  fs.writeFileSync(path.join(proj, '.windsurf', 'rules', 'ok.md'), 'real rule');
  const ws = sources.scanWindsurf({ homeDir: home, cwd: proj });
  const json = JSON.stringify(ws);
  assert.ok(!json.includes('PRIVATE-MARKER'));
  assert.ok(json.includes('real rule'));
  // skills
  const skillOut = path.join(outside, 'evil-skill');
  fs.mkdirSync(skillOut);
  fs.writeFileSync(path.join(skillOut, 'SKILL.md'), 'PRIVATE-SKILL');
  fs.mkdirSync(path.join(proj, '.claude', 'skills', 'good'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude', 'skills', 'good', 'SKILL.md'), 'ok');
  fs.symlinkSync(skillOut, path.join(proj, '.claude', 'skills', 'evil'));
  const items = sources.scanSkills({ homeDir: home, cwd: proj, skillsTargetDir: path.join(home, 't') });
  const proji = items.find((i) => i.id === 'skills:project-claude');
  assert.deepEqual(proji.names, ['good']);
});
