'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 58 (round 20, group e2): keep-server only in shell-free modes; device keys never overwritten on a read
// error; dev-container/WSL commands stop in the guest; quit prompt survives a destroyed window; browser rules
// hold for `host.` and `host:port`; the --agents file is private; claude-sessions.json is written atomically;
// verify-gate matches whole paths with either slash; more secret files; project lookup by real path; scp
// review keys; budget needs a unit; Tiny's unknown plans; partial model lists; js-debug install deadline and
// lock; git-safe branch prefixes; picture size cap and real extension; unknown saved swarm modes; lane proxy
// errors and aborts; the terminal buffer trimmed by bytes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h58e2-')));
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// 1 ---------------------------------------------------------------------------
test('keep-server: a quoted localhost URL starts the project script only in Auto/Bypass and a trusted folder', async () => {
  const ks = require('../electron/keep-server');
  const calls = [];
  const ensure = async (o) => { calls.push(o); return null; };
  const messages = [{ role: 'assistant', content: 'Open http://localhost:5173 to see it.' }];
  for (const mode of [undefined, 'plan', 'ask', 'acceptEdits', 'default', 'readOnly']) ks.afterTurn({ cwd: tmp, messages, mode, ensure });
  ks.afterTurn({ cwd: tmp, messages, mode: 'auto', trusted: false, ensure });
  await tick(5);
  assert.equal(calls.length, 0, 'no script started outside a shell-free, trusted turn');
  ks.afterTurn({ cwd: tmp, messages, mode: 'auto', ensure });
  ks.afterTurn({ cwd: tmp, messages, mode: 'bypass', trusted: true, ensure });
  await tick(5);
  assert.equal(calls.length, 2);
  assert.equal(ks.mayStartServer({ mode: 'plan' }), false);
});

// 2 ---------------------------------------------------------------------------
test('device-keys: a failed or unreadable read never replaces the stored keys', () => {
  const dk = require('../electron/device-keys');
  const mk = (get, has) => { const st = { sets: 0 }; st.ss = { get, has, set: () => { st.sets += 1; } }; return st; };
  const throwing = mk(() => { throw new Error('keychain locked'); }, () => true);
  dk.configure({ secretstore: throwing.ss });
  assert.throws(() => dk.getOrCreate());
  assert.equal(throwing.sets, 0);
  const undecryptable = mk(() => null, () => true); // secretstore.get answers null for a record it cannot decrypt
  dk.configure({ secretstore: undecryptable.ss });
  assert.throws(() => dk.getOrCreate());
  assert.equal(undecryptable.sets, 0);
  const garbage = mk(() => '{not json', () => true);
  dk.configure({ secretstore: garbage.ss });
  assert.throws(() => dk.getOrCreate());
  assert.equal(garbage.sets, 0);
  const empty = mk(() => null, () => false);
  dk.configure({ secretstore: empty.ss });
  const k = dk.getOrCreate();
  assert.ok(k.x25519.privateKey && k.ed25519.privateKey);
  assert.equal(empty.sets, 1, 'keys are made only when none are stored');
  dk.configure({ secretstore: null });
});

// 3 ---------------------------------------------------------------------------
test('exec-env: a pre-aborted run never starts, split UTF-8 stays whole, and a Stop kills the command in the guest', async () => {
  const ee = require('../electron/exec-env');
  const marker = path.join(tmp, 'ran.txt');
  const ac = new AbortController(); ac.abort();
  const r0 = await ee.runArgv(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`], { signal: ac.signal });
  assert.ok(r0.error);
  await tick(200);
  assert.equal(fs.existsSync(marker), false, 'the command did not run');
  const r1 = await ee.runArgv(process.execPath, ['-e', 'process.stdout.write(Buffer.from([0xe2, 0x82])); setTimeout(() => process.stdout.write(Buffer.from([0xac])), 80);']);
  assert.equal(r1.stdout, '\u20ac');
  // Guest side: the command is bounded by `timeout` there, and an abort runs the guest kill script.
  const calls = [];
  const live = new AbortController();
  const run = async (bin, args, opts) => {
    calls.push({ bin, script: args[args.length - 1], opts });
    if (calls.length === 1) { live.abort(); if (opts.onAbort) opts.onAbort(); return { code: null, stdout: '', stderr: '' }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  const w = ee.containerWrapper({ cliPath: 'docker', containerId: 'c1', folder: tmp, workspaceFolder: '/w' }, { run });
  await w.runBash('sleep 100', tmp, { timeout: 3000, signal: live.signal });
  await tick(5);
  assert.match(calls[0].script, /timeout -s KILL 3 sh -c/);
  assert.match(calls[0].script, /akron_c='sleep 100'/);
  assert.equal(calls.length, 2, 'a second exec stops it in the container');
  assert.match(calls[1].script, /kill -KILL -- -"\$p"/);
  const tag = /akron-run-([0-9a-f]+)\.pid/.exec(calls[0].script)[1];
  assert.ok(calls[1].script.includes(`akron-run-${tag}.pid`), 'the same run is killed');
});

// 4 ---------------------------------------------------------------------------
test('quit-guard: a destroyed window or a throwing dialog never leaves every later Quit held', async () => {
  const { createQuitGuard } = require('../electron/quit-guard');
  let shown = 0;
  const dialog = { showMessageBox: (...a) => { shown += 1; if (a.length === 2) throw new Error('Object has been destroyed'); return Promise.resolve({ response: 1 }); } };
  const app = { quit() {} };
  const g = createQuitGuard({ app, dialog, runs: new Map([['r', {}]]), ideIpc: {}, getWindow: () => ({ isDestroyed: () => true }) });
  const ev = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
  g.beforeQuit(ev());
  await tick(5);
  assert.equal(shown, 1, 'a parentless prompt was shown instead');
  g.beforeQuit(ev());
  await tick(5);
  assert.equal(shown, 2, 'the next Quit asks again');
  let n = 0;
  const g2 = createQuitGuard({ app, dialog: { showMessageBox: () => { n += 1; throw new Error('boom'); } }, runs: new Map([['r', {}]]), ideIpc: {}, getWindow: () => null });
  g2.beforeQuit(ev());
  await tick(5);
  const first = n; // the window-less retry counts too
  g2.beforeQuit(ev());
  await tick(5);
  assert.ok(first >= 1 && n === first * 2, 'promptOpen was reset after the dialog threw: the next Quit tried again');
});

// 5 ---------------------------------------------------------------------------
test('browser-rules: a trailing dot does not bypass a deny rule, and host:port patterns match', () => {
  const br = require('../electron/browser-rules');
  assert.equal(br.evaluateBrowserUrlRule('https://example.com./x', { denyList: 'example.com' }).allowed, false);
  assert.equal(br.evaluateBrowserUrlRule('https://a.example.com./', { denyList: '*.example.com' }).allowed, false);
  assert.equal(br.evaluateBrowserUrlRule('https://example.com./', { denyList: 'https://example.com/' }).allowed, false);
  assert.equal(br.evaluateBrowserUrlRule('http://localhost:3000/', { denyList: 'localhost:3000' }).allowed, false);
  assert.equal(br.evaluateBrowserUrlRule('http://localhost:4000/', { denyList: 'localhost:3000' }).allowed, true);
  assert.equal(br.evaluateBrowserUrlRule('http://localhost:3000/app', { allowList: 'localhost:3000' }).allowed, true);
  assert.equal(br.evaluateBrowserUrlRule('https://example.com.evil.net/', { allowList: 'https://example.com' }).allowed, false);
});

// 6 ---------------------------------------------------------------------------
test('claude-agents: the --agents file is in a private folder and never written through a planted link', () => {
  const ca = require('../electron/claude-agents');
  const f = ca.agentsFile({ features: {} });
  assert.ok(f, 'a payload was written');
  assert.notEqual(path.dirname(f), os.tmpdir(), 'not a predictable name in the shared temp folder');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
  if (process.platform === 'win32') return;
  const dir = fs.mkdtempSync(path.join(tmp, 'agents-'));
  const name = path.basename(ca.agentsFile({ features: { subagentModels: { verifier: 'strong' } }, dir }));
  fs.rmSync(path.join(dir, name));
  const victim = path.join(tmp, 'victim.txt');
  fs.writeFileSync(victim, 'keep');
  fs.symlinkSync(victim, path.join(dir, name));
  const again = ca.agentsFile({ features: { subagentModels: { verifier: 'strong' } }, dir });
  assert.equal(fs.readFileSync(victim, 'utf8'), 'keep', 'the link target is untouched');
  assert.equal(fs.lstatSync(again).isFile(), true, 'the link was replaced by a file of our own');
});

// 7 ---------------------------------------------------------------------------
test('claude-resume: claude-sessions.json is written to a temporary file and renamed into place', () => {
  const cr = require('../electron/claude-resume');
  const target = path.join(process.env.AUTOBOT_HOME, 'claude-sessions.json');
  const direct = [];
  const orig = fs.writeFileSync;
  fs.writeFileSync = function (p, ...rest) { if (String(p) === target) direct.push(p); return orig.call(this, p, ...rest); };
  try { assert.equal(cr.record('conv-h58', { sessionId: 'sess-h58', key: 'k', history: [{ role: 'user', content: 'hi' }] }), true); } finally { fs.writeFileSync = orig; }
  assert.equal(direct.length, 0, 'the real file is never written in place');
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).entries['conv-h58'].sessionId, 'sess-h58');
  assert.deepEqual(fs.readdirSync(path.dirname(target)).filter((n) => n.startsWith('claude-sessions.json.') && n.endsWith('.tmp')), []);
});

// 8 ---------------------------------------------------------------------------
test('verify-gate: forward-slash tool output matches a backslash path, and a.js never matches data.js', () => {
  const vg = require('../electron/verify-gate');
  const res = { ok: false, checks: [{ name: 'tsc', ok: false, output: 'C:/proj/src/a.ts(3,4): error TS1: bad\nsrc/data.js(1,1): error TS2: other' }] };
  const out = vg.problemsInChangedFiles(res, ['C:\\proj\\src\\a.ts'], 'C:\\proj');
  assert.match(out, /a\.ts\(3,4\)/);
  const res2 = { ok: false, checks: [{ name: 'eslint', ok: false, output: 'src/data.js:1:1 error x\nsrc/a.json:2 error y\nsrc/a.js:5:2 error z' }] };
  const out2 = vg.problemsInChangedFiles(res2, [path.join(tmp, 'a.js')], tmp);
  assert.doesNotMatch(out2, /data\.js|a\.json/);
  assert.match(out2, /src\/a\.js:5:2/);
});

// 9 ---------------------------------------------------------------------------
test('secret-paths: common secret files never leave the machine', () => {
  const { isSensitivePath } = require('../electron/ide/secret-paths');
  for (const p of ['prod.env', '.pgpass', '.my.cnf', 'kubeconfig', 'kubeconfig-prod.yaml', path.join('home', '.kube', 'config'),
    path.join('home', '.docker', 'config.json'), 'main.tfvars', 'terraform.tfstate', 'terraform.tfstate.backup', 'id_rsa.bak', 'id_rsa_work']) {
    assert.equal(isSensitivePath(p), true, p);
  }
  for (const p of ['src/kubeconfig.go', 'env.ts', 'docker/compose.yml']) assert.equal(isSensitivePath(p), false, p);
});

// 10 --------------------------------------------------------------------------
test('project-lookup: a chat folder reached through a link, or written in other case, finds its project', () => {
  const pl = require('../electron/project-lookup');
  const proj = path.join(tmp, 'Proj');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  const list = [{ path: proj, settings: { env: { FOO: '1' }, branchPrefix: 'team' }, workspaces: [] }];
  if (process.platform !== 'win32') {
    const link = path.join(tmp, 'proj-link');
    fs.symlinkSync(proj, link);
    assert.equal(pl.envFor(path.join(link, 'src'), list).FOO, '1');
  }
  assert.equal(pl.inside(path.join(tmp, 'proj', 'src'), proj, 'darwin'), true, 'case-folded on macOS/Windows');
  assert.equal(pl.inside(path.join(tmp, 'proj', 'src'), proj, 'linux'), fs.existsSync(path.join(tmp, 'proj')) && fs.realpathSync.native(path.join(tmp, 'proj')) === proj);
  assert.equal(pl.inside(path.join(tmp, 'Projx'), proj, 'darwin'), false);
});

// 11 --------------------------------------------------------------------------
test('plugin-reviews: an scp URL whose owner starts with a digit keys like its https form', () => {
  const pr = require('../electron/plugin-reviews');
  assert.equal(pr.reviewKey('git@github.com:1password/x.git', 'P'), 'github.com/1password/x#p');
  assert.equal(pr.reviewKey('git@github.com:1password/x.git', 'P'), pr.reviewKey('https://github.com/1password/x', 'P'));
  assert.equal(pr.reviewKey('git@github.com:Owner/Repo.git', 'P'), 'github.com/owner/repo#p');
  assert.equal(pr.reviewKey('https://git.example.com:8443/o/r.git', 'P'), 'git.example.com:8443/o/r#p');
});

// 12 --------------------------------------------------------------------------
test('budget: a bare number is never a token ceiling, and a comma groups thousands', () => {
  const bp = require('../electron/budget');
  assert.equal(bp.parseDirective('+1500 lines in this diff'), null);
  assert.equal(bp.parseDirective('changes: +2000 -300'), null);
  assert.equal(bp.parseDirective('+250000'), null);
  assert.equal(bp.parseDirective('go +1,500k'), 1500000);
  assert.equal(bp.parseDirective('go +1,5k'), 1500);
  assert.equal(bp.parseDirective('go big +500k'), 500000);
  assert.equal(bp.parseDirective('+2m please'), 2000000);
});

// 13 --------------------------------------------------------------------------
test('tiny-advice: a guess with a plan Akron does not know changes nothing and never throws', () => {
  const ta = require('../electron/tiny-advice');
  const decision = { plan: 'solo', tier: 'coder' };
  for (const plan of ['mystery', 'constructor', 'toString']) {
    assert.equal(ta.mayChange('solo', { plan, p: 0.99 }), false);
    const out = ta.advise(decision, 'hello there', { guess: { plan, p: 0.99 }, env: {} });
    assert.equal(out.plan, 'solo');
    assert.equal(out.tiny.acted, false);
  }
});

// 14 --------------------------------------------------------------------------
test('google-model-resolver: a list cut short by a failed later page is not cached and never says "no access"', async () => {
  const g = require('../electron/google-model-resolver');
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (!/pageToken=/.test(url)) return { ok: true, json: async () => ({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }], nextPageToken: 'p2' }) };
    return { ok: false, json: async () => ({}) };
  };
  const base = 'https://h58.invalid/v1beta';
  const headers = { 'x-goog-api-key': 'test-key-h58' };
  const m1 = await g.listModels({ base, headers, fetchImpl });
  assert.equal(m1.length, 1);
  assert.equal(m1.partial, true);
  await g.listModels({ base, headers, fetchImpl });
  assert.equal(calls, 4, 'the partial list was not cached');
  assert.equal(await g.resolveGoogleModel({ base, headers, wanted: 'veo-3.0-generate-001', fetchImpl }), 'veo-3.0-generate-001');
});

// 15 --------------------------------------------------------------------------
test('dap-install: a stalled lookup ends at its deadline, and two installs at once share one run', async (t) => {
  const prev = process.env.AKRON_DEBUG_ADAPTERS_DIR;
  process.env.AKRON_DEBUG_ADAPTERS_DIR = path.join(tmp, 'adapters');
  try {
    const di = require('../electron/ide/dap-install');
    let fetches = 0;
    const stalled = (_url, opts) => { fetches += 1; return new Promise((_res, rej) => { opts.signal.addEventListener('abort', () => rej(opts.signal.reason || new Error('aborted'))); }); };
    const keepAlive = setInterval(() => {}, 1000); // AbortSignal.timeout timers do not hold the test process open
    t.after(() => clearInterval(keepAlive));
    const t0 = Date.now();
    const p1 = di.installJsDebug({ fetchImpl: stalled, lookupTimeoutMs: 60 });
    const p2 = di.installJsDebug({ fetchImpl: stalled, lookupTimeoutMs: 60 });
    assert.equal(p1, p2, 'one install at a time');
    const r = await p1;
    assert.equal(r.ok, false);
    assert.ok(Date.now() - t0 < 5000, 'ended at the deadline');
    assert.equal(fetches, 1);
  } finally {
    if (prev === undefined) delete process.env.AKRON_DEBUG_ADAPTERS_DIR; else process.env.AKRON_DEBUG_ADAPTERS_DIR = prev;
  }
});

// 16 --------------------------------------------------------------------------
test('branch prefix: a prefix with dots never makes an invalid git ref', () => {
  const { cleanPrefix } = require('../electron/project-lookup');
  assert.equal(cleanPrefix('..'), '');
  assert.equal(cleanPrefix('.'), '');
  assert.equal(cleanPrefix('a..b'), 'a.b');
  assert.equal(cleanPrefix('x.lock'), 'x');
  assert.equal(cleanPrefix('.team.'), 'team');
  assert.equal(cleanPrefix('my team'), 'my-team');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'branch-prefix.js'), 'utf8');
  assert.match(src, /require\('\.\/project-lookup'\)\.cleanPrefix\(raw\)/, 'the global prefix gets the same cleaning');
});

// 17 --------------------------------------------------------------------------
test('cli-images: an oversized picture is not written, the extension follows the bytes, and a chat can be pruned', () => {
  const ci = require('../electron/cli-images');
  const big = Buffer.alloc(ci.MAX_BYTES + 10, 1);
  assert.equal(ci.saveDataUrl(`data:image/png;base64,${big.toString('base64')}`, 'chat-h58'), '');
  const avif = Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypavif'), Buffer.alloc(20)]);
  assert.match(ci.saveDataUrl(`data:image/avif;base64,${avif.toString('base64')}`, 'chat-h58'), /\.avif$/);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const f = ci.saveDataUrl(`data:image/png;base64,${jpeg.toString('base64')}`, 'chat-h58');
  assert.match(f, /\.jpg$/, 'jpeg bytes are not named .png');
  assert.ok(fs.existsSync(f));
  assert.equal(ci.removeChat('chat-h58'), true);
  assert.equal(fs.existsSync(f), false);
});

// 18 --------------------------------------------------------------------------
test('swarm-control: an unrecognised saved mode never resumes as the more permissive known one', () => {
  const s = require('../electron/swarm-control').stricterPermissionMode;
  assert.equal(s('dontAsk', 'bypass'), 'ask');
  assert.equal(s('bypass', 'somethingNew'), 'ask');
  assert.equal(s('dontAsk', 'plan'), 'plan');
  assert.equal(s(undefined, 'auto'), 'auto');
  assert.equal(s('', ''), 'ask');
});

// 19 --------------------------------------------------------------------------
test('lane-proxy: a client abort closes the upstream request, and a later server error is never uncaught', async () => {
  const lp = require('../electron/lane-proxy');
  let upstreamClosed = null;
  const closed = new Promise((r) => { upstreamClosed = r; });
  let gotRequest = null;
  const got = new Promise((r) => { gotRequest = r; });
  const upstream = http.createServer((req) => { req.socket.on('close', upstreamClosed); gotRequest(); });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  try {
    const addr = await lp.register(1, upstream.address().port, { ports: [0] });
    const proxyPort = Number(new URL(addr).port);
    const creq = http.request({ host: '127.0.0.1', port: proxyPort, path: '/slow', headers: { host: `lane-1.lane.localhost:${proxyPort}` } });
    creq.on('error', () => {});
    creq.end();
    await got;
    creq.destroy();
    const res = await Promise.race([closed.then(() => 'closed'), tick(3000).then(() => 'open')]);
    assert.equal(res, 'closed', 'the upstream socket was torn down');
    const srv = lp._server();
    assert.ok(srv);
    srv.emit('error', new Error('EADDRINUSE'));
    srv.emit('error', new Error('again'));
    assert.equal(lp._server(), null, 'the broken server is forgotten');
  } finally {
    lp.close();
    upstream.closeAllConnections && upstream.closeAllConnections();
    await new Promise((r) => upstream.close(r));
  }
});

// 20 --------------------------------------------------------------------------
test('layout-store: the saved terminal buffer is trimmed by bytes and never starts mid-character', () => {
  const ls = require('../electron/ide/layout-store');
  const out = ls.sanitizeLayout({ terminalSerialized: 'ab' + '\u20ac'.repeat(30000) });
  assert.ok(Buffer.byteLength(out.terminalSerialized, 'utf8') <= 65536);
  assert.ok(!out.terminalSerialized.includes('\ufffd'));
  assert.ok(out.terminalSerialized.endsWith('\u20ac'));
});

test('cli-images: deleting a chat in the session database also removes its saved CLI pictures', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h58-del-'));
  const prev = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  try {
    const sdb = require('../electron/session-db');
    const dbPath = path.join(home, 'sessions.db');
    const id = 'conv-h58-delete-pics';
    await sdb.upsertConversation({ id, title: 't', messages: [{ role: 'user', content: 'hi' }], updatedAt: Date.now() }, { dbPath });
    const dir = path.join(home, 'attachments', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await sdb.deleteConversation(id, { dbPath, removeFiles: true });
    assert.equal(fs.existsSync(dir), false, 'attachments/<chat> is gone with the chat');
  } finally {
    if (prev === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
