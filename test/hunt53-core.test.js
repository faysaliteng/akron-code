'use strict';
require('./helpers/seal-home');
// Hunt 53, core modules: diagnostics depth cap and detail size, secret-scrub camelCase/cookie names,
// provider-gate credential keys, limit-ledger restore and expiry, model-catalog demotion over an explicit
// window, the model-windows cache, slash-command argument expansion, plan-usage atomic merge-save.
// Everything runs in a temp folder inside the sealed home; every secret here is an obviously fake pattern.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt53-core-'));
process.env.AUTOBOT_HOME = HOME;
test.after(() => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (_) {} });

const FAKE_KEY = 'sk-ant-api03-' + 'x'.repeat(40);

// ---------------------------------------------------------------- 1. diagnostics / debug-logger
const { scrubObject } = require('../electron/diagnostics');
const dl = require('../electron/debug-logger');

test('scrubObject: a subtree past the depth cap is a placeholder, never the raw secret', () => {
  let deep = { note: 'the key is ' + FAKE_KEY };
  for (let i = 0; i < 12; i++) deep = { child: deep };
  const out = JSON.stringify(scrubObject(deep));
  assert.ok(!out.includes(FAKE_KEY), 'secret nested 12 deep must not survive');
  assert.ok(out.includes('[depth]'));
  // Within the cap, strings are still scrubbed and structure is kept.
  const shallow = scrubObject({ a: { b: { note: 'key ' + FAKE_KEY } } });
  assert.ok(!JSON.stringify(shallow).includes(FAKE_KEY));
  assert.equal(typeof shallow.a.b.note, 'string');
});

test('record(): an object detail is capped near 8 KB so one entry cannot blow the rotation', () => {
  const dir = path.join(HOME, 'dl-cap');
  dl.setBaseDir(dir);
  try {
    const big = {};
    for (let i = 0; i < 2000; i++) big['field' + i] = 'row text number ' + i + ' '.repeat(20);
    const entry = dl.record('info', 'test', 'big', big);
    assert.ok(entry && entry.detail && entry.detail.truncated === true, 'detail is marked truncated');
    assert.ok(entry.detail.bytes > 8 * 1024);
    const line = fs.readFileSync(dl.logFilePath(), 'utf8').trim().split('\n').pop();
    assert.ok(line.length < 12 * 1024, 'written line stays under 12 KB: ' + line.length);
    const small = dl.record('info', 'test', 'small', { a: 1, note: FAKE_KEY });
    assert.equal(small.detail.a, 1);
    assert.ok(!JSON.stringify(small.detail).includes(FAKE_KEY));
  } finally { dl.setBaseDir(''); }
});

test('tail(): reads only the end of a large log and still returns the last entries in order', () => {
  const dir = path.join(HOME, 'dl-tail');
  dl.setBaseDir(dir);
  try {
    fs.mkdirSync(dl.logsDir(), { recursive: true });
    const lines = [];
    for (let i = 0; i < 4000; i++) lines.push(JSON.stringify({ ts: 't', level: 'info', category: 'c', event: 'e' + i, detail: 'x'.repeat(40) }));
    fs.writeFileSync(dl.logFilePath(), lines.join('\n') + '\n');
    assert.ok(fs.statSync(dl.logFilePath()).size > 12 * 1024 * 3, 'file is larger than the read window for tail(3)');
    const last3 = dl.tail(3);
    assert.deepEqual(last3.map((e) => e.event), ['e3997', 'e3998', 'e3999']);
    assert.equal(dl.tail(1)[0].event, 'e3999');
    // No 'raw' half-line entries from the cut.
    assert.ok(dl.tail(50).every((e) => e.category === 'c'));
    // A small file is read whole.
    fs.writeFileSync(dl.logFilePath(), lines.slice(0, 2).join('\n') + '\n');
    assert.deepEqual(dl.tail(10).map((e) => e.event), ['e0', 'e1']);
  } finally { dl.setBaseDir(''); }
});

// ---------------------------------------------------------------- 2. secret-scrub
const { scrubSecrets } = require('../electron/secret-scrub');

test('secret-scrub: camelCase names and cookie/session values are scrubbed', () => {
  const v = 'abcdefghij' + '1234';
  for (const text of [
    `apiToken: "${v}"`, `SecretAccessKey = ${v}`, `SessionToken=${v}`, `"accessKey":"${v}"`, `dbPassword: '${v}'`,
    `Cookie: session=${v}; theme=dark`, `Set-Cookie: sid=${v}; Path=/; HttpOnly`, `GET /x?session=${v} HTTP/1.1`,
    `connect.sid=s%3A${v}`, `&sid=${v}&x=1`,
  ]) {
    const out = scrubSecrets(text);
    assert.ok(!out.includes(v), `${text} -> ${out}`);
    assert.ok(out.includes('[REDACTED]'), out);
  }
});

test('secret-scrub: ordinary code is left alone (tokenizer, keyboard, monkey, git sha, Object.keys)', () => {
  for (const text of [
    'const tokenizer = new Tokenizer(options)', 'keyboard.addEventListener("keydown", handler)', 'const monkey = "bananasplit"',
    'commit 3f2a9c1e8b7d6f5a4c3b2a1908f7e6d5c4b3a291', 'Object.keys(settings).length', 'const session = createSession(opts)',
    'for (const key of keys) total += key.length',
  ]) {
    assert.equal(scrubSecrets(text), text);
  }
});

// ---------------------------------------------------------------- 3. provider-gate
const gate = require('../electron/provider-gate');

test('provider-gate: two keys on the same gateway and model have independent cooldowns', () => {
  gate.reset();
  const a = { baseURL: 'https://gw.example.test/v1', model: 'm', apiKey: 'sk-' + 'a'.repeat(40) };
  const b = { baseURL: 'https://gw.example.test/v1', model: 'm', apiKey: 'sk-' + 'b'.repeat(40) };
  assert.notEqual(gate.keyOf(a), gate.keyOf(b));
  assert.equal(gate.keyOf(a).endsWith('|' + 'a'.repeat(8)), true);
  gate.rateLimited(a, 30000);
  assert.equal(gate.usable(a), false);
  assert.equal(gate.usable(b), true, 'a 429 on key A must not cool key B');
  gate.ok(b);
  assert.ok(gate.coolingFor(a) > 20000, 'ok() on B must not clear A');
  // The billing key uses the same tail, and OAuth rows keep their shape.
  assert.equal(gate.billingKeyOf(a), 'bill|https://gw.example.test/v1|' + 'a'.repeat(8));
  assert.equal(gate.keyOf({ oauthProvider: 'claude:me', model: 'x' }), 'oauth|claude:me|x');
  assert.equal(gate.keyOf({ baseURL: 'http://localhost:1234/v1/', model: 'm' }), 'http://127.0.0.1:1234/v1|m');
  gate.reset();
});

test('provider-gate: gateKeyForBilling rebuilds the row key a bill| key stands for', () => {
  const row = { baseURL: 'https://gw.example.test/v1', model: 'm', apiKey: 'sk-' + 'c'.repeat(40) };
  assert.equal(gate.gateKeyForBilling(gate.billingKeyOf(row), 'm'), gate.keyOf(row));
  const oa = { oauthProvider: 'antigravity:me', model: 'gemini-x' };
  assert.equal(gate.gateKeyForBilling(gate.billingKeyOf(oa), 'gemini-x'), gate.keyOf(oa));
  assert.equal(gate.gateKeyForBilling('nope', 'm'), '');
  gate.reset();
  gate.markDeadKey(gate.keyOf(row), 'why', 60000);
  assert.equal(gate.isDead(row), true);
  assert.equal(gate.deadReason(row), 'why');
  gate.reset();
});

// ---------------------------------------------------------------- 4 + 5. limit-ledger
const ledger = require('../electron/limit-ledger');
const freshLedger = () => { ledger._resetForTests(); try { fs.rmSync(ledger.file(), { force: true }); } catch (_) {} };

test('limit-ledger: a family-scope (model-level) limit on an API-key row survives a restart', () => {
  freshLedger(); gate.reset();
  const t0 = Date.now();
  const row = { baseURL: 'https://gw.example.test/v1', model: 'big-model', apiKey: 'sk-' + 'd'.repeat(40) };
  const sibling = { ...row, model: 'small-model' };
  ledger.record(row, { why: 'model limit', scope: 'family', resetAtMs: t0 + 3600000 }, t0);
  const saved = JSON.parse(fs.readFileSync(ledger.file(), 'utf8'));
  const k = Object.keys(saved)[0];
  assert.equal(k, gate.billingKeyOf(row) + '|big-model');
  assert.equal(saved[k].gateKey, gate.keyOf(row));
  // "Restart": the gate is empty, the ledger re-arms the exact row key.
  gate.reset(); ledger._resetForTests();
  assert.equal(gate.isDead(row), false);
  assert.equal(ledger.restore(t0 + 60000), 1);
  assert.equal(gate.isDead(row), true, 'the limited model is set aside after the restart');
  assert.equal(gate.isDead(sibling), false, 'a sibling model on the same key is not');
  assert.equal(gate.deadReason(row), 'model limit');
  gate.reset();
});

test('limit-ledger: an old family entry without gateKey (pre hunt 53 file) still re-arms the right key', () => {
  freshLedger(); gate.reset();
  const t0 = Date.now();
  const row = { oauthProvider: 'claude:me', model: 'claude-big' };
  const file = { [gate.billingKeyOf(row) + '|claude-big']: { label: 'claude:me', model: 'claude-big', why: 'weekly', scope: 'family', resetAtMs: t0 + 3600000, checkedAt: t0 } };
  fs.mkdirSync(path.dirname(ledger.file()), { recursive: true });
  fs.writeFileSync(ledger.file(), JSON.stringify(file));
  assert.equal(ledger.restore(t0 + 1000), 1);
  assert.equal(gate.isDead(row), true);
  assert.equal(gate.isDead({ oauthProvider: 'claude:me', model: 'claude-small' }), false);
  gate.reset();
});

test('limit-ledger: restore uses a fake gate through the same key function', () => {
  // A ledger loaded against a fake gate: restore() must call markDeadKey with the saved gate key.
  const calls = [];
  const fake = {
    billingKeyOf: () => 'bill|https://gw.example.test/v1|zzzzzzzz',
    keyOf: () => 'https://gw.example.test/v1|m|zzzzzzzz',
    gateKeyForBilling: (k, m) => 'rebuilt|' + k + '|' + m,
    markDeadKey: (k, why, ms) => calls.push({ k, why, ms }),
    markBillingDead: (k, why, ms) => calls.push({ bill: k, why, ms }),
  };
  const ledgerPath = require.resolve('../electron/limit-ledger');
  const saved = require.cache[ledgerPath];
  delete require.cache[ledgerPath];
  const origLoad = Module._load;
  Module._load = function (request, parent) { return request === './provider-gate' && parent && parent.filename === ledgerPath ? fake : origLoad.apply(this, arguments); };
  let fresh;
  try { fresh = require('../electron/limit-ledger'); } finally { Module._load = origLoad; require.cache[ledgerPath] = saved; }
  try { fs.rmSync(fresh.file(), { force: true }); } catch (_) {}
  const t0 = Date.now();
  fresh.record({ baseURL: 'https://gw.example.test/v1', model: 'm', apiKey: 'k' }, { why: 'fam', scope: 'family', resetAtMs: t0 + 600000 }, t0);
  fresh.record({ baseURL: 'https://gw.example.test/v1', model: 'm', apiKey: 'k' }, { why: 'acct', scope: 'account', resetAtMs: t0 + 600000 }, t0);
  fresh._resetForTests();
  assert.equal(fresh.restore(t0 + 1000), 2);
  assert.deepEqual(calls.map((c) => c.k || c.bill).sort(), ['bill|https://gw.example.test/v1|zzzzzzzz', 'https://gw.example.test/v1|m|zzzzzzzz']);
  assert.ok(calls.every((c) => c.ms > 0 && c.ms <= 600000));
  try { fs.rmSync(fresh.file(), { force: true }); } catch (_) {}
});

test('limit-ledger: an entry with no reset time expires after the default hold, and a future checkedAt counts as now', () => {
  freshLedger(); gate.reset();
  const t0 = Date.now();
  const row = { oauthProvider: 'grok:me', model: 'grok-x' };
  ledger.record(row, { why: 'spent', scope: 'account', resetAtMs: 0 }, t0);
  assert.equal(ledger.list(t0 + 3600000).length, 1, 'listed within the default hold');
  assert.equal(ledger.list(t0 + ledger.DEFAULT_HOLD_MS + 1).length, 0, 'gone after the default hold');
  ledger._resetForTests();
  assert.equal(ledger.restore(t0 + ledger.DEFAULT_HOLD_MS + 1), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(ledger.file(), 'utf8')), {}, 'the expired entry is dropped from the file');
  // Clock jumped back: a checkedAt 10 h in the future holds at most RECHECK_MS from now.
  assert.equal(ledger.holdMs({ resetAtMs: 0, checkedAt: t0 + 10 * 3600000 }, t0), ledger.RECHECK_MS);
  assert.equal(ledger.expiresAt({ resetAtMs: 0, checkedAt: t0 + 10 * 3600000 }, t0), t0 + ledger.DEFAULT_HOLD_MS);
  assert.equal(ledger.holdMs({ resetAtMs: t0 + 60000, checkedAt: t0 + 10 * 3600000 }, t0), 60000);
  freshLedger();
});

// ---------------------------------------------------------------- 6. model-catalog
const cat = require('../electron/model-catalog');

test('model-catalog: a session demotion wins over an explicit window; explicit still wins over the catalog', () => {
  cat.clearWindows();
  cat.clear('demo');
  assert.equal(cat.contextWindowFor('claude-sonnet-4-5', 'demo', 1000000), 1000000);
  assert.equal(cat.demote('demo', 'claude-sonnet-4-5', 200000), 200000);
  assert.equal(cat.contextWindowFor('claude-sonnet-4-5', 'demo', 1000000), 200000, 'the saved contextWindow no longer hides the demotion');
  assert.equal(cat.budgetForModel('claude-sonnet-4-5', 'demo', 1000000).window, 200000);
  cat.clearWindows('demo');
  assert.equal(cat.contextWindowFor('claude-sonnet-4-5', 'demo', 1000000), 1000000);
  cat.register('demo', [{ id: 'm', contextWindow: 5000 }]);
  assert.equal(cat.contextWindowFor('m', 'demo', 7000), 7000, 'explicit outranks the live catalog');
  assert.equal(cat.contextWindowFor('m', 'demo'), 5000);
  cat.clear('demo');
});

// ---------------------------------------------------------------- 7. model-windows cache
test('ipc-oauth-models: only a live catalog is cached; a failed fetch keeps the good cache; a concurrent write survives the OpenRouter warm', async () => {
  const origLoad = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return { dialog: {}, shell: { openExternal() {} }, app: {}, BrowserWindow: class {} };
    return origLoad.apply(this, arguments);
  };
  let mod;
  try { mod = require('../electron/ipc/ipc-oauth-models'); } finally { Module._load = origLoad; }
  const cacheFile = path.join(HOME, 'model-windows-cache.json');
  fs.writeFileSync(cacheFile, JSON.stringify({ fetchedAt: 1, providers: { fake: [{ id: 'good-live', contextWindow: 2000 }] } }));
  let mode = 'dead';
  const providerOauth = {
    status: () => ({ providers: [] }),
    provider: () => ({ models: [{ id: 'registry-a', contextWindow: 1000 }] }),
    resolve: async () => { if (mode === 'dead') throw new Error('token dead'); return { transport: 'api', accessToken: 't', baseURL: 'https://api.example.test' }; },
    markVerified() {}, refreshEntitlement: async () => {},
  };
  const ctx = {
    ipcMain: { handle() {}, on() {}, removeHandler() {} },
    store: { getSettings: () => ({}), setSettings() {} }, secretstore: {}, freellm: { loadConfig: () => null },
    providerOauth, providertransport: { listModels: async () => [{ id: 'live-1', contextWindow: 3000 }] },
    modelCatalog: cat, orchPool: { pruneUnserved: async (rows) => ({ providers: rows, dropped: [], remapped: [] }) },
    normalizeReconnectCode: (x) => x, isRetryableLine: () => false, winFor: () => null, broadcast() {},
    poolNoticeDeduper: { shouldEmitPruned: () => true, shouldEmitMoved: () => true, reset() {} },
    bundledRuntimeDir: () => '', getRuntimes: () => null, runtimePathPrefix: () => '',
  };
  const prevNoDialog = process.env.AKRON_NO_DIALOG;
  delete process.env.AKRON_NO_DIALOG;
  try {
    const api = mod(ctx);
    const dead = await api.fetchProviderModels('fake:acct');
    assert.equal(dead.ok, true);
    assert.equal(dead.live, false);
    assert.equal(dead.models[0].id, 'registry-a', 'the registry list is still offered to the picker');
    const afterDead = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    assert.deepEqual(afterDead.providers.fake.map((r) => r.id), ['good-live'], 'the registry fallback is not cached as live');
    mode = 'live';
    const live = await api.fetchProviderModels('fake:acct');
    assert.equal(live.live, true);
    const afterLive = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    assert.deepEqual(afterLive.providers.fake.map((r) => r.id).sort(), ['live-1', 'registry-a']);
    assert.ok(afterLive.providers.fake.every((r) => r.source === 'live'));
    // OpenRouter warm: a provider catalog written during the fetch must survive the write.
    const netPolicy = require('../electron/net-policy');
    netPolicy._setFeaturesSource(() => ({}));
    const origFetch = global.fetch;
    global.fetch = async () => {
      const cur = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      cur.providers.other = [{ id: 'written-meanwhile', contextWindow: 4000, source: 'live' }];
      fs.writeFileSync(cacheFile, JSON.stringify(cur));
      return { ok: true, json: async () => ({ data: [{ id: 'vendor/model-z', context_length: 9000 }] }) };
    };
    try {
      const n = await api.warmOpenRouterContextMetadata(true);
      assert.ok(n >= 1);
    } finally { global.fetch = origFetch; netPolicy._setFeaturesSource(undefined); }
    const afterWarm = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    assert.ok(afterWarm.providers.openrouter.some((r) => r.id === 'vendor/model-z'));
    assert.deepEqual(afterWarm.providers.other.map((r) => r.id), ['written-meanwhile'], 'the concurrent write is kept');
    assert.deepEqual(afterWarm.providers.fake.map((r) => r.id).sort(), ['live-1', 'registry-a']);
  } finally {
    if (prevNoDialog !== undefined) process.env.AKRON_NO_DIALOG = prevNoDialog;
    cat.clear('fake'); cat.clear('openrouter');
  }
});

// ---------------------------------------------------------------- 8. slash commands
const commands = require('../electron/commands');

test('commands.expand: $ARGUMENTS and $N are inserted literally ($$5, $&, $` do not inject)', async () => {
  const out = await commands.expand({ source: 'user', body: 'Fix $ARGUMENTS now; first=$1 second=$2 none=$3' }, '$$5 "$& and $`"');
  assert.equal(out, 'Fix $$5 "$& and $`" now; first=$$5 second=$& and $` none=');
});

test('commands.expand: arguments reach a !`command` shell-quoted, and its output is not expanded again', async () => {
  const ran = [];
  const runBash = async (c) => { ran.push(c); return 'OUT $1 $ARGUMENTS\n'; };
  const out = await commands.expand({ source: 'user', body: 'Diff:\n!`git diff $ARGUMENTS -- $1`\nThen $1' }, "it's a; rm -rf / b", { runBash });
  assert.deepEqual(ran, [`git diff 'it'"'"'s a; rm -rf / b' -- 'it'"'"'s'`]);
  assert.equal(out, "Diff:\nOUT $1 $ARGUMENTS\nThen it's");
  // Without a runner the command is shown, still with the quoted argument in place.
  const shown = await commands.expand({ source: 'user', body: '!`echo $1`' }, 'x');
  assert.equal(shown, "[echo 'x']");
});

test('commands.expand: @file contents are inserted as-is and the rest still expands', async () => {
  const dir = path.join(HOME, 'cmd'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'note.txt'), 'file says $1');
  const out = await commands.expand({ source: 'user', body: `read @${path.join(dir, 'note.txt')} then $1` }, 'ARG', { cwd: dir });
  assert.equal(out, 'read file says $1 then ARG');
});

// ---------------------------------------------------------------- 9. plan-usage
const pu = require('../electron/plan-usage');
const win = (used) => [{ name: '5-hour', key: 'five_hour', used, resetAtMs: 0, status: '' }];

test('plan-usage.save: atomic write, merge with the file on disk (newest wins), 20 most recently updated kept', () => {
  pu._reset();
  try { fs.rmSync(pu.file(), { force: true }); } catch (_) {}
  const t0 = 1_800_000_000_000;
  // Another process has 25 accounts on disk, the oldest first.
  const disk = Array.from({ length: 25 }, (_, i) => ({ account: `vendor${i}:acct`, label: 'vendor' + i, windows: win(0.1), status: '', at: t0 + i * 1000 }));
  disk.push({ account: 'shared:acct', label: 'shared', windows: win(0.9), status: '', at: t0 + 99_000 }); // newer than what we hold
  fs.mkdirSync(path.dirname(pu.file()), { recursive: true });
  fs.writeFileSync(pu.file(), JSON.stringify(disk));
  pu._reload();
  pu.recordEntry('shared:acct', { label: 'shared', windows: win(0.2), at: t0 + 50_000 }); // older than the disk row
  pu.recordEntry('new:acct', { label: 'new', windows: win(0.5), at: t0 + 200_000 });
  const rows = JSON.parse(fs.readFileSync(pu.file(), 'utf8'));
  assert.equal(rows.length, 20, 'capped at 20');
  assert.equal(rows[0].account, 'new:acct', 'most recently updated first');
  assert.equal(rows.find((r) => r.account === 'shared:acct').at, t0 + 99_000, 'the newer disk row wins');
  assert.ok(!rows.some((r) => r.account === 'vendor0:acct'), 'the oldest account is the one dropped');
  assert.ok(rows.some((r) => r.account === 'vendor24:acct'));
  assert.ok(!fs.readdirSync(path.dirname(pu.file())).some((n) => /plan-usage\.json\..*\.tmp$/.test(n)), 'no temp file left behind');
  // A row another process added between our load and save is kept.
  const cur = JSON.parse(fs.readFileSync(pu.file(), 'utf8'));
  cur.push({ account: 'late:acct', label: 'late', windows: win(0.3), status: '', at: t0 + 300_000 });
  fs.writeFileSync(pu.file(), JSON.stringify(cur));
  pu.recordEntry('new:acct', { label: 'new', windows: win(0.6), at: t0 + 400_000 });
  const rows2 = JSON.parse(fs.readFileSync(pu.file(), 'utf8'));
  assert.ok(rows2.some((r) => r.account === 'late:acct'), 'the other process\'s row survives our save');
  assert.equal(rows2.find((r) => r.account === 'new:acct').at, t0 + 400_000);
  pu._reset();
  try { fs.rmSync(pu.file(), { force: true }); } catch (_) {}
});
