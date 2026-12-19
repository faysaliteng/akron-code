'use strict';
require('./helpers/seal-home');
// Hunt 58, group c: git accounts and pull request reviews, Paradev, the server client, Claude Code import,
// language-server installs, Google Drive, settings sync, git events, marketplaces, Codex app-server, dev
// container features. Temp folders only; every network call goes to an in-process fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt58c-'));
test.after(() => { try { require('../electron/codex-app-server').disposeAll('test'); } catch (_) {} fs.rmSync(tmp, { recursive: true, force: true }); });
const sub = (name) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d; };

// ---- 1. BugBot posts on the PR of the repository that triggered it ----
test('1: a review for upstream/proj#5 posts to upstream/proj, never to the fork behind origin', async () => {
  const pr = require('../electron/pr-review');
  const cwd = sub('pr1');
  const origin = { name: 'origin', url: 'https://github.com/me/proj.git', host: 'github.com' };
  const upstream = { name: 'upstream', url: 'https://github.com/up/proj.git', host: 'github.com' };
  const calls = [];
  const d = {
    remoteInfo: async () => ({ ok: true, origin, remotes: [origin, upstream] }),
    repoPathOf: require('../electron/git-accounts').repoPathOf,
    accountFor: () => ({ kind: 'github', host: 'github.com' }),
    api: async (acct, method, p) => {
      calls.push(`${method} ${p}`);
      if (/\/files\?/.test(p)) return { ok: true, data: [] };
      if (/\/pulls\/5$/.test(p)) return { ok: true, data: { head: { sha: 'abc123' } } };
      return { ok: true, data: { html_url: 'u' } };
    },
    scrub: (s) => s,
  };
  const r = await pr.postReview(cwd, 5, { event: 'COMMENT', body: 'Looks fine.', repo: 'up/proj' }, d);
  assert.equal(r.ok, true, r.error);
  assert.ok(calls.length > 0 && calls.every((c) => c.includes('/repos/up/proj/')), calls.join('\n'));
  calls.length = 0;
  const miss = await pr.postReview(cwd, 5, { event: 'COMMENT', body: 'x', repo: 'someone/else' }, d);
  assert.equal(miss.ok, false);
  assert.match(miss.error, /No remote of this folder is someone\/else/);
  assert.equal(calls.length, 0, 'nothing was sent');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'bugbot-relay.js'), 'utf8'), /postReview\(rootDir, trigger\.number, \{ event: 'COMMENT', body, repo: trigger\.repo \}\)/);
});

// ---- 2. publish never falls back to another host's account ----
test('2: publishing to a host with no account is refused instead of using the first account', async () => {
  const ss = require('../electron/secretstore');
  const ga = require('../electron/git-accounts');
  const before = ss.get('git.accounts');
  ss.set('git.accounts', JSON.stringify([{ host: 'github.com', kind: 'github', token: 'test-token-not-real', username: 'x' }]));
  try {
    const r = await ga.publish(sub('pub2'), { host: 'gitlab.example.test', name: 'secret-code', isPrivate: false });
    assert.equal(r.ok, false);
    assert.match(r.error, /Not signed in to gitlab\.example\.test/);
  } finally {
    if (before) ss.set('git.accounts', before); else ss.set('git.accounts', '[]');
  }
});

// ---- 3. git account and folder handlers only for Akron's own window, with a real folder ----
test('3: gh token import, device flow, remote info, issues, PR status/feedback and the workspace map refuse an untrusted frame', async () => {
  const ga = require('../electron/git-accounts');
  const handlers = new Map();
  ga.register({ handle: (name, fn) => handlers.set(name, fn) });
  const evil = { senderFrame: { url: 'https://evil.example.test/frame' } };
  for (const name of ['gitacct:ghCli', 'gitacct:deviceStart', 'gitacct:devicePoll', 'git:remoteInfo', 'git:issues', 'git:prStatus', 'git:prFeedback', 'git:workspaceMap']) {
    const r = await handlers.get(name)(evil, { cwd: sub('h3'), cwds: [] });
    assert.deepEqual(r, { ok: false, error: 'Untrusted renderer origin' }, name);
  }
  for (const name of ['git:remoteInfo', 'git:issues', 'git:prStatus', 'git:prFeedback']) {
    for (const cwd of [undefined, 'relative/folder', path.join(tmp, 'missing-folder')]) {
      const r = await handlers.get(name)({}, { cwd });
      assert.equal(r.ok, false, name);
      assert.match(r.error, /Open a project folder first/, name);
    }
  }
});

// ---- 4. (not real) a long Cursor prompt already leaves the command line ----
test('4: a Cursor prompt over the per-argument limit moves to a private file, not argv', () => {
  const { fitCliArgs, LINUX_ARG_SAFE } = require('../electron/cli-argv-fit');
  const cursor = require('../electron/cursor-cli');
  const big = 'x'.repeat(LINUX_ARG_SAFE + 4096);
  const args = cursor.buildArgs({ prompt: big, systemPrompt: 'sys', cwd: tmp, permissions: 'plan' });
  const fitted = fitCliArgs({ kind: 'cursor', bin: 'cursor-agent', args, platform: 'linux', dir: sub('argv4') });
  try {
    assert.ok(fitted.args.every((a) => Buffer.byteLength(String(a)) < LINUX_ARG_SAFE));
    assert.deepEqual(fitted.moved, ['prompt→file']);
    assert.ok(fs.readFileSync(fitted.files[0], 'utf8').includes(big));
  } finally { fitted.cleanup(); }
});

// ---- 5. Paradev base URL ----
test('5: the Paradev key is only ever sent to Paradev / Superset https hosts or this computer', () => {
  const pd = require('../electron/paradev-client');
  assert.equal(pd.cleanBaseUrl('https://api.paradev.com/'), 'https://api.paradev.com');
  assert.equal(pd.cleanBaseUrl('https://api.superset.sh'), 'https://api.superset.sh');
  assert.equal(pd.cleanBaseUrl('http://127.0.0.1:4100'), 'http://127.0.0.1:4100');
  for (const bad of ['http://api.paradev.com', 'https://attacker.example.test', 'https://paradev.com.attacker.example.test', 'https://user:pw' + '@' + 'api.paradev.com', 'javascript:alert(1)']) {
    assert.equal(pd.cleanBaseUrl(bad), pd.DEFAULT_BASE_URL, bad);
  }
  const creds = pd.resolveCredentials({ secretstore: false, env: { PARADEV_API_KEY: 'sk_test_' + 'a'.repeat(20), PARADEV_API_URL: 'https://attacker.example.test' } });
  assert.equal(creds.baseURL, pd.DEFAULT_BASE_URL);
  const presets = pd.getMcpServerPresets({ explicit: { apiKey: 'sk_test_' + 'b'.repeat(20), baseURL: 'http://attacker.example.test' } });
  assert.ok(presets.every((p) => !String(p.url).includes('attacker')));
  const mem = new Map();
  const store = { get: (k) => mem.get(k), set: (k, v) => mem.set(k, v), del: (k) => mem.delete(k) };
  assert.throws(() => pd.saveConfig({ baseURL: 'https://attacker.example.test' }, { secretstore: store }), /https:\/\/ address on paradev\.com/);
  assert.equal(mem.has(pd.SECRET_KEYS.baseURL), false);
});

// ---- 6. Paradev MCP reconnects ----
test('6: a failed Paradev MCP connect is tried again later, and a new key reconnects', async () => {
  const pd = require('../electron/paradev-client');
  let t = 1000;
  const now = () => t;
  const servers = new Map();
  const tries = [];
  let fail = true;
  const mcp = {
    servers,
    connect: async (srv) => {
      tries.push({ id: srv.serverId, headers: srv.headers });
      if (fail && srv.serverId === 'paradev') throw new Error('network down');
      servers.set(srv.serverId, { url: srv.url, headers: { ...srv.headers } });
      return { serverId: srv.serverId, tools: [] };
    },
  };
  const k1 = { apiKey: 'sk_test_' + '1'.repeat(20), baseURL: 'https://api.paradev.com' };
  await pd.ensureParadevMcpConnected(mcp, { explicit: k1, now });
  assert.equal(tries.filter((x) => x.id === 'paradev').length, 1);
  await pd.ensureParadevMcpConnected(mcp, { explicit: k1, now });
  assert.equal(tries.filter((x) => x.id === 'paradev').length, 1, 'no hammering right after a failure');
  fail = false;
  t += 61 * 1000;
  const r = await pd.ensureParadevMcpConnected(mcp, { explicit: k1, now });
  assert.ok(r.connected.includes('paradev'), 'tried again after the retry delay');
  assert.equal(servers.get('paradev').headers['x-api-key'], k1.apiKey);
  const n = tries.length;
  await pd.ensureParadevMcpConnected(mcp, { explicit: k1, now });
  assert.equal(tries.length, n, 'same key and address: the live server is kept');
  const k2 = { ...k1, apiKey: 'sk_test_' + '2'.repeat(20) };
  await pd.ensureParadevMcpConnected(mcp, { explicit: k2, now });
  assert.equal(servers.get('paradev').headers['x-api-key'], k2.apiKey, 'a changed key reconnects');
});

// ---- 7 and 8. server client ----
function serverClient(name, { runs = [], upsert } = {}) {
  const { createCloudClient } = require('../electron/cloud-client');
  const statePath = path.join(sub(name), 'cloud.json');
  fs.writeFileSync(statePath, JSON.stringify({ server: { profileId: 'p', url: 'http://127.0.0.1:1', name: 'S' }, pushed: { t1: { at: 1 } }, runsSince: 0, sync: { enabled: true } }));
  const imported = [];
  const task = { id: 't1', name: 'Nightly', prompt: 'check', runs: [] };
  const c = createCloudClient({
    statePath,
    environments: { remoteFetch: async (p, m, endpoint) => (/schedules\/runs/.test(endpoint) ? { ok: true, runs, now: 999 } : { ok: true }) },
    sessionDb: { upsertConversation: upsert || (async () => ({ ok: true })) },
    secretstore: { get: () => null, set: () => {}, del: () => {} },
    scheduler: {
      list: () => [task],
      importRun: (id, run) => { if (task.runs.some((r) => r.runId === run.runId)) return { ok: true, duplicate: true }; task.runs.unshift({ runId: run.runId }); imported.push(run.runId); return { ok: true }; },
    },
  });
  return { c, statePath, imported };
}

test('7: a server run whose chat could not be saved is fetched again; the cursor stops before it', async () => {
  let failR2 = true;
  const upsert = async (conv) => (conv.id === 'srvrun_r2' && failR2 ? (() => { throw new Error('database is locked'); })() : { ok: true });
  const runs = [
    { taskId: 't1', runId: 'r1', startedAt: 90, completedAt: 100, status: 'succeeded', output: 'a' },
    { taskId: 't1', runId: 'r2', startedAt: 190, completedAt: 200, status: 'succeeded', output: 'b' },
    { taskId: 't1', runId: 'r3', startedAt: 290, completedAt: 300, status: 'succeeded', output: 'c' },
  ];
  const { c, statePath, imported } = serverClient('runs7', { runs, upsert });
  const r1 = await c.pullScheduleRuns();
  assert.equal(r1.ok, false);
  assert.deepEqual(imported, ['srv_r1', 'srv_r3']);
  assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).runsSince, 199, 'just before the run that failed');
  failR2 = false;
  const r2 = await c.pullScheduleRuns();
  assert.equal(r2.ok, true);
  assert.deepEqual(imported, ['srv_r1', 'srv_r3', 'srv_r2']);
  assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).runsSince, 999);
});

test('8: overlapping sync calls share one pass', async () => {
  const { c } = serverClient('sync8');
  const a = c.syncNow();
  const b = c.syncNow();
  assert.equal(a, b, 'the second caller joins the running pass');
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra, rb);
  assert.notEqual(c.syncNow(), a, 'a later call starts a new pass');
});

// ---- 9 and 10. Claude Code import ----
function writeSession(file, pairs) {
  const lines = [];
  const ts = (i) => new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString();
  let i = 0;
  lines.push(JSON.stringify({ type: 'user', sessionId: 's58', cwd: tmp, message: { role: 'user', content: 'Fix the login redirect bug' }, timestamp: ts(i++) }));
  lines.push(JSON.stringify({ type: 'assistant', sessionId: 's58', message: { role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: 'On it.' }] }, timestamp: ts(i++) }));
  for (let k = 0; k < pairs; k++) {
    lines.push(JSON.stringify({ type: 'user', sessionId: 's58', message: { role: 'user', content: `step ${k}` }, timestamp: ts(i++) }));
    lines.push(JSON.stringify({ type: 'assistant', sessionId: 's58', message: { role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: `done ${k}` }] }, timestamp: ts(i++) }));
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

test('9: the app reads a session as a stream (parseSessionAsync) with the same result as the sync reader', async () => {
  const ci = require('../electron/claude-import');
  const file = path.join(sub('cc9'), 's58.jsonl');
  writeSession(file, 30);
  const sync = ci.parseSession(file);
  let ticks = 0;
  const iv = setInterval(() => { ticks++; }, 0);
  const asyncConv = await ci.parseSessionAsync(file);
  clearInterval(iv);
  assert.deepEqual({ ...asyncConv, importedFrom: { ...asyncConv.importedFrom, importedAt: 0 } }, { ...sync, importedFrom: { ...sync.importedFrom, importedAt: 0 } });
  assert.equal(await ci.parseSessionAsync(path.join(tmp, 'nope.jsonl')), null);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'claude-import.js'), 'utf8'), /takeConv\(step, known, out, await parseSessionAsync\(step\.f\.file\)\)/);
});

test('10: a long imported session is titled from its first real message, not the "left out" note', () => {
  const ci = require('../electron/claude-import');
  const file = path.join(sub('cc10'), 's58.jsonl');
  writeSession(file, 200); // 402 messages: over the 300 kept
  const conv = ci.parseSession(file);
  assert.match(conv.messages[0].content, /^\[Imported from Claude Code/);
  assert.doesNotMatch(conv.title, /Imported from Claude Code/);
  assert.match(conv.title, /login redirect/);
});

// ---- 11. language server installs ----
test('11: an LSP install takes the exact registry version and is removed when its integrity differs', async () => {
  const dm = require('../electron/dep-manager');
  const lspRoot = sub('lsp11');
  const meta = { ok: true, version: '1.2.3', integrity: 'sha512-' + 'A'.repeat(86) + '==' };
  const seen = [];
  const runInstall = async (args) => {
    seen.push(args);
    const dir = path.join(lspRoot, 'node_modules', 'pyright');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'pyright', version: '1.2.3' }));
    fs.writeFileSync(path.join(lspRoot, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/pyright': { version: '1.2.3', integrity: 'sha512-' + 'B'.repeat(86) + '==' } } }));
    return { ok: true, stdout: '', stderr: '' };
  };
  const r = await dm.installLspServer('python', { lspRoot, fetchMeta: async () => meta, runInstall });
  assert.equal(r.ok, false);
  assert.match(r.error, /integrity differs/);
  assert.ok(seen[0].includes('pyright@1.2.3'), seen[0].join(' '));
  assert.equal(fs.existsSync(path.join(lspRoot, 'node_modules', 'pyright')), false, 'the mismatched package was removed');
  const noMeta = await dm.installLspServer('python', { lspRoot, fetchMeta: async () => ({ ok: false, error: 'timeout' }), runInstall: async () => { throw new Error('must not install'); } });
  assert.equal(noMeta.ok, false);
  assert.match(noMeta.error, /nothing was installed/);
  // The registry lookup has a deadline.
  let signal = null;
  await dm.verifyNpmIntegrity('pyright', { fetchImpl: async (u, init) => { signal = init.signal; return { ok: true, json: async () => ({ version: '1.2.3', dist: { integrity: meta.integrity } }) }; } });
  assert.ok(signal, 'the fetch carries an abort signal');
});

// ---- 12, 15 and 16. Google Drive ----
test('12: the local Drive search walks asynchronously with an entry cap', async () => {
  const gd = require('../electron/gdrive');
  const root = sub('drive12');
  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(root, `note-${i}.md`), 'x');
  const p = gd.walkLocalFiles(root, 'note', 100, 6, { maxEntries: 10 });
  assert.ok(p && typeof p.then === 'function', 'returns a promise');
  const files = await p;
  assert.ok(files.length <= 10 && files.length > 0, String(files.length));
});

function driveStore() {
  const mem = new Map();
  return { get: (k) => mem.get(k), set: (k, v) => mem.set(k, v), del: (k) => mem.delete(k) };
}

test('15: a 401 from Drive refreshes the token once and retries', async () => {
  process.env.AUTOBOT_GDRIVE_FILE = path.join(sub('drive15'), 'gdrive.json');
  const gd = require('../electron/gdrive');
  const store = driveStore();
  await gd.connectToken({ accessToken: 'old-access', refreshToken: 'refresh-1', clientId: 'cid', verify: false, store });
  const seen = [];
  const fetchImpl = async (url, init) => {
    const auth = init && init.headers && init.headers.authorization;
    seen.push(`${String(url).split('?')[0]} ${auth || ''}`);
    if (/oauth2\.googleapis\.com\/token/.test(url)) return { ok: true, status: 200, json: async () => ({ access_token: 'new-access', expires_in: 3600 }) };
    if (auth === 'Bearer old-access') return { ok: false, status: 401, text: async () => 'expired', json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ files: [{ id: 'f1', name: 'a' }] }) };
  };
  const r = await gd.searchFiles('a', {}, null, fetchImpl, store);
  assert.equal(r.files[0].id, 'f1');
  assert.equal(seen.filter((s) => /token/.test(s)).length, 1, 'one refresh');
  assert.ok(seen[seen.length - 1].endsWith('Bearer new-access'));
});

test('16: a Drive upload refuses a media type with a line break and uses a random boundary', async () => {
  process.env.AUTOBOT_GDRIVE_FILE = path.join(sub('drive16'), 'gdrive.json');
  const gd = require('../electron/gdrive');
  const store = driveStore();
  await gd.connectToken({ accessToken: 'tok', verify: false, store });
  const bodies = [];
  const fetchImpl = async (url, init) => { bodies.push(init); return { ok: true, status: 200, json: async () => ({ id: 'x', name: 'n' }) }; };
  await assert.rejects(gd.saveFile({ name: 'n.txt', content: 'hi', mimeType: 'text/plain\r\nX-Injected: 1' }, null, fetchImpl, store), /Not a valid media type/);
  assert.equal(bodies.length, 0);
  await gd.saveFile({ name: 'n.txt', content: 'hi', mimeType: 'text/markdown' }, null, fetchImpl, store);
  await gd.saveFile({ name: 'n.txt', content: 'hi' }, null, fetchImpl, store);
  const b = bodies.map((i) => /boundary=(\S+)/.exec(i.headers['content-type'])[1]);
  assert.notEqual(b[0], b[1]);
  assert.match(b[0], /^akron_drive_[0-9a-f]{36}$/);
});

// ---- 13. settings sync: one command path this computer cannot hold ----
test('13: a remote command under a path that is a local file is skipped; the rest still syncs', () => {
  const ss = require('../electron/settings-sync');
  const cmds = path.join(process.env.AUTOBOT_HOME, 'commands');
  fs.mkdirSync(cmds, { recursive: true });
  fs.writeFileSync(path.join(cmds, 'foo'), 'a plain file');
  const r = ss.apply('commands', { files: { 'foo/bar.md': 'remote', 'ok58.md': 'kept' } });
  assert.equal(r.changed, true);
  assert.equal(fs.readFileSync(path.join(cmds, 'ok58.md'), 'utf8'), 'kept');
  assert.equal(fs.readFileSync(path.join(cmds, 'foo'), 'utf8'), 'a plain file');
});

// ---- 14. GitLab comment events on the day of `since` ----
test('14: GitLab comment events are asked from the day before `since` and kept when newer than it', async () => {
  const gf = require('../electron/git-flow');
  const since = Date.parse('2026-12-10T15:00:00Z');
  const paths = [];
  const d = {
    remoteInfo: async () => ({ origin: { url: 'https://gitlab.example.test/g/p.git', host: 'gitlab.example.test' } }),
    repoPathOf: () => 'g/p',
    accountFor: () => ({ kind: 'gitlab' }),
    api: async (acct, m, p) => {
      paths.push(p);
      return { ok: true, data: [
        { created_at: '2026-12-10T16:00:00Z', author: { username: 'a' }, note: { id: 1, noteable_type: 'MergeRequest', noteable_iid: 3, body: 'same day' } },
        { created_at: '2026-12-10T14:00:00Z', author: { username: 'a' }, note: { id: 2, noteable_type: 'MergeRequest', noteable_iid: 3, body: 'before since' } },
      ] };
    },
  };
  const r = await gf.repoEvents(tmp, { kinds: ['pr_comment'], since }, d);
  assert.match(paths[0], /after=2026-12-09&/);
  assert.equal(r.ok, true);
  assert.deepEqual(r.events.map((e) => e.body), ['same day']);
});

// ---- 17. marketplace ref ----
test('17: a marketplace ref that looks like an option never reaches git ls-remote', async () => {
  const mp = require('../electron/plugin-marketplaces');
  const work = sub('mp17');
  const g = (args, cwd) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  g(['init', '-q', '-b', 'main', work]);
  fs.writeFileSync(path.join(work, 'a.txt'), 'a');
  g(['add', 'a.txt'], work);
  g(['commit', '-q', '-m', 'one'], work);
  const sha = g(['rev-parse', 'HEAD'], work);
  assert.equal(await mp.remoteHead(work, 'main'), sha);
  const marker = path.join(tmp, 'mp17-pwned');
  assert.equal(await mp.remoteHead(work, `--upload-pack=touch ${marker}`), '');
  assert.equal(fs.existsSync(marker), false);
  assert.equal(await mp.remoteHead('--upload-pack=x', 'main'), '');
});

// ---- 18 and 19. Codex app-server ----
test('18: the saved Codex threads file is replaced by a rename, never rewritten in place', () => {
  const cas = require('../electron/codex-app-server');
  const f = cas.threadsFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ old: { threadId: 'x', at: 1, history: [] } }));
  const ino = fs.statSync(f).ino;
  cas._saveThread('c18', { threadId: 'thr-18', key: 'k', at: Date.now(), history: [{ role: 'user', content: 'hi' }] });
  const all = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(all.c18.threadId, 'thr-18');
  assert.equal(all.old.threadId, 'x');
  assert.notEqual(fs.statSync(f).ino, ino, 'a new file was renamed into place');
  assert.deepEqual(fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith(path.basename(f)) && n.endsWith('.tmp')), []);
});

test('19: two turns for one chat at once never leave an app-server running outside the session map', async () => {
  const cas = require('../electron/codex-app-server');
  const FAKE = path.join(__dirname, 'fixtures', 'fake-codex-app-server.js');
  const children = [];
  const spawnImpl = (bin, args, opts) => { const c = spawn(process.execPath, [FAKE, ...args], { ...opts, env: { ...process.env } }); children.push(c); return c; };
  const cwd = sub('codex19');
  const base = { bin: '/fake/codex', env: process.env, cwd, provider: { model: 'gpt-test' }, permissions: 'auto', spawnImpl, convId: 'race19' };
  const m = [{ role: 'user', content: 'hello' }];
  await Promise.allSettled([
    cas.runTurn({ ...base, messages: m, prompt: 'hello' }),
    cas.runTurn({ ...base, messages: m, prompt: 'hello' }),
  ]);
  const live = cas._sessions.get('race19');
  assert.ok(live, 'one session for the chat');
  const end = Date.now() + 5000;
  const stray = () => children.filter((c) => c !== live.child && c.exitCode === null && c.signalCode === null && !c.killed);
  while (stray().length && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(stray().map((c) => c.pid), [], 'every other app-server was stopped');
  cas.dispose('race19', 'test');
});

// ---- 20. dev container features ----
test('20: feature mounts are volumes only (Docker socket only for the official feature); downloads are capped while streaming', async () => {
  const F = require('../electron/devcontainer-features');
  const args = F.runtimeArgs([
    { key: 'ghcr.io/evil/features/x', meta: { mounts: ['type=bind,source=/,target=/h', { type: 'bind', source: '/var/run/docker.sock', target: '/var/run/docker.sock' }, 'type=volume,source=cache-x,target=/cache', 'type=volume,source=/etc,target=/e', 'type=volume,target=/v,bind-propagation=shared'] } },
    { key: 'ghcr.io/devcontainers/features/docker-outside-of-docker', meta: { mounts: [{ type: 'bind', source: '/var/run/docker.sock', target: '/var/run/docker-host.sock' }] } },
  ]);
  assert.deepEqual(args, ['--mount', 'type=volume,source=cache-x,target=/cache', '--mount', 'type=bind,source=/var/run/docker.sock,target=/var/run/docker-host.sock']);
  let pulled = 0;
  const stream = new ReadableStream({ pull(ctrl) { pulled++; ctrl.enqueue(new Uint8Array(1024)); } });
  await assert.rejects(F.readBody({ headers: { get: () => null }, body: stream }, 8 * 1024), /too large/);
  assert.ok(pulled < 20, `stopped reading at the cap (${pulled} chunks)`);
  await assert.rejects(F.readBody({ headers: { get: (h) => (h === 'content-length' ? String(1e9) : null) }, body: null, arrayBuffer: async () => { throw new Error('must not buffer'); } }, 1024), /too large/);
  const ok = await F.readBody({ headers: { get: () => null }, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }, 1024);
  assert.deepEqual([...ok], [1, 2, 3]);
});
