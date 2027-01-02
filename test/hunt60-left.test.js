'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 60, round 22 (group "left"): the verified update survives a re-check, `akron update --apply` only in the
// installed app, the Store message on the sign-in screen, no Pro upsell to a paying user whose licence cannot be
// confirmed, background jobs stay with their chat, Windows paths in task ownership, codex.exe not copied alone,
// ydotool 0.1.x syntax and the wtype hold, and the backoff sleep's abort listener.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60-left-'));
process.env.AKRON_ACCOUNT_API = 'http://localhost:9'; // every fetch below is a stub anyway
const test = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const HOME = process.env.AUTOBOT_HOME;
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const DAY = 86400e3;

// ---------------------------------------------------------------- 1: updateCheck keeps the verified file
function loadUpdateHandlers(checkResults) {
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  const src = ipc.slice(ipc.indexOf('let lastUpdateCheck = null;'), ipc.indexOf('// ---- Paradev'));
  const handlers = {};
  const applied = [];
  let n = 0;
  const updater = {
    checkForUpdates: async () => checkResults[Math.min(n++, checkResults.length - 1)],
    downloadAndVerifyUpdate: async (o) => ({ ok: true, verified: true, signed: true, path: '/tmp/akron-' + o.expectVersion + '.zip', sha256: 'abc' }),
    countRunningWork: () => 0,
    applyUpdate: (f, o) => { applied.push([f, o.expectSha256]); return { ok: true }; },
  };
  const fn = new Function('ipcMain', 'app', 'updater', 'store', 'path', src);
  fn({ handle: (c, h) => { handlers[c] = h; } }, { isPackaged: true, getVersion: () => '1.0.0', quit: () => {} }, updater, { getSettings: () => ({}) }, path);
  return { handlers, applied };
}
const upd = (v) => ({ ok: true, updateAvailable: true, latestVersion: v, asset: { name: 'a.zip' }, sumsUrl: 's', channel: 'stable' });

test('1: a re-check after the download keeps the verified file, so Install works', async () => {
  const { handlers, applied } = loadUpdateHandlers([upd('2.0.0'), upd('2.0.0')]);
  await handlers['autobot:updateCheck']({}, {});
  const d = await handlers['autobot:updateDownload']({ sender: { send() {} } });
  assert.equal(d.ok, true);
  await handlers['autobot:updateCheck']({}, {}); // the user (or the sign-in screen) checks again
  const a = await handlers['autobot:updateApply']({}, d.path, {});
  assert.equal(a.ok, true, a.error);
  assert.deepEqual(applied, [[d.path, 'abc']]);
});

test('1: a check that names another version (or a failed check then a new one) drops the old verified file', async () => {
  const { handlers, applied } = loadUpdateHandlers([upd('2.0.0'), { ok: false, error: 'offline' }, upd('2.0.1')]);
  await handlers['autobot:updateCheck']({}, {});
  const d = await handlers['autobot:updateDownload']({ sender: { send() {} } });
  await handlers['autobot:updateCheck']({}, {}); // offline: says nothing about the file
  await handlers['autobot:updateCheck']({}, {}); // 2.0.1 is out: the 2.0.0 file is stale
  const a = await handlers['autobot:updateApply']({}, d.path, {});
  assert.equal(a.ok, false);
  assert.match(a.error, /downloaded and verified/);
  assert.equal(applied.length, 0);
});

test('1: an offline re-check keeps the verified file', async () => {
  const { handlers } = loadUpdateHandlers([upd('2.0.0'), { ok: false, error: 'offline' }]);
  await handlers['autobot:updateCheck']({}, {});
  const d = await handlers['autobot:updateDownload']({ sender: { send() {} } });
  await handlers['autobot:updateCheck']({}, {});
  assert.equal((await handlers['autobot:updateApply']({}, d.path, {})).ok, true);
});

// ---------------------------------------------------------------- 2: akron update --apply outside the app
test('2: `akron update --apply` from npm or a source checkout refuses before any network call', async () => {
  const cli = require('../electron/cli/index.js');
  assert.equal(cli._internal.runningAsPackagedApp(), false, 'plain Node in the repo is not the packaged app');
  const updater = require('../electron/updater');
  const orig = updater.checkForUpdates;
  let checked = 0;
  updater.checkForUpdates = async () => { checked += 1; return { ok: false, error: 'no' }; };
  const origErr = process.stderr.write;
  let err = '';
  process.stderr.write = (s) => { err += String(s); return true; };
  try {
    const code = await cli.main(['update', '--apply'], { isPackagedApp: false, noStdin: true });
    assert.equal(code, 1);
  } finally { process.stderr.write = origErr; updater.checkForUpdates = orig; }
  assert.equal(checked, 0, 'nothing downloaded or swapped');
  assert.match(err, /works only in the installed Akron Code app/);
  assert.match(err, /Check for updates/);
});

// ---------------------------------------------------------------- 3: Store message on the sign-in screen
test('3: the sign-in screen shows the Microsoft Store message, not "is up to date"', () => {
  const src = read('src', 'components', 'LicenseGate.jsx');
  const storeAt = src.indexOf('else if (r.storeManaged && r.message) setNote(r.message);');
  assert.ok(storeAt > 0);
  assert.ok(storeAt < src.indexOf('is up to date.'), 'checked before the up-to-date note');
});

// ---------------------------------------------------------------- 4: no upsell to a paying Pro user
const lic = require('../electron/license');
const tr = require('../electron/task-router');
const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const DID = 'dev-left-0001';
const EM = ['a', 'example.com'].join('@');
function sign(payload, { iat = Date.now(), exp = Date.now() + 30 * DAY } = {}) {
  const body = { v: 1, uid: 1, em: EM, did: DID, iat, ...(exp ? { exp } : {}), ...payload };
  const p = Buffer.from(JSON.stringify(body)).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), kp.privateKey).toString('base64url');
}
const memStore = (init = {}) => { const m = new Map(Object.entries(init)); return { get: (k) => m.get(k) || '', set: (k, v) => m.set(k, v), del: (k) => m.delete(k) }; };
async function asLicence(payload, signOpts, fn, raw) {
  const prev = process.env.AKRON_LICENSE;
  process.env.AKRON_LICENSE = 'on';
  fs.writeFileSync(path.join(HOME, 'device-id'), DID + '\n');
  fs.writeFileSync(path.join(HOME, 'account.json'), raw != null ? raw : JSON.stringify({ deviceId: DID, email: EM, license: { signed: sign(payload, signOpts), active: true }, licenseSeenAt: Date.now() }));
  const calls = [];
  lic.configure({ fetch: async (u) => { calls.push(String(u)); return new Response('{}', { status: 500 }); }, secretstore: memStore({ 'akron:account-token': 'tok' }), isPackaged: false, testKey: PUB, version: '1.8.50' });
  lic.clearServerKeyRefusal();
  try { return await fn(calls); } finally {
    if (prev === undefined) delete process.env.AKRON_LICENSE; else process.env.AKRON_LICENSE = prev;
    lic.configure({ fetch: globalThis.fetch, secretstore: null, testKey: null });
  }
}
const PRO = { act: true, st: 'active', pl: 'monthly', ti: 'pro', sk: true, end: Date.now() + 30 * DAY };

test('4: a Pro licence past its lease (offline) is "could not confirm", not the Pro upsell; no request is made', async () => {
  await asLicence(PRO, { iat: Date.now() - 40 * DAY, exp: Date.now() - 10 * DAY }, async (calls) => {
    assert.equal(lic.hostedRouterIncluded(), false);
    assert.equal(lic.proUnconfirmed(), true);
    await assert.rejects(lic.route({ prompt: 'x', roster: {} }), (e) => e.code === 'router_pro_unconfirmed' && e.message === lic.PRO_UNCONFIRMED_MESSAGE && !/\$10/.test(e.message));
    await assert.rejects(lic.rank({ preset: 'balanced', models: [] }), (e) => e.code === 'router_pro_unconfirmed');
    assert.equal(calls.filter((u) => /\/api\/app\/(route|rank)/.test(u)).length, 0);
  });
});

test('4: a Pro licence signed "in the future" (clock more than 36 h behind) is not told to buy Pro', async () => {
  await asLicence(PRO, { iat: Date.now() + 3 * DAY, exp: Date.now() + 33 * DAY }, async () => {
    await assert.rejects(lic.route({ prompt: 'x', roster: {} }), (e) => e.code === 'router_pro_unconfirmed');
  });
});

test('4: Free, and a Pro period that really ended, still get the paid-only message', async () => {
  await asLicence({ act: true, st: 'free', pl: 'free', ti: 'free', sk: false, end: 0 }, undefined, async () => {
    await assert.rejects(lic.route({ prompt: 'x', roster: {} }), (e) => e.code === 'router_paid_only');
  });
  await asLicence({ ...PRO, end: Date.now() - 20 * DAY }, { iat: Date.now() - 40 * DAY, exp: Date.now() - 10 * DAY }, async () => {
    await assert.rejects(lic.route({ prompt: 'x', roster: {} }), (e) => e.code === 'router_paid_only');
  });
});

test('4: account.json unreadable for a moment after this session saw Pro: not an upsell', async () => {
  lic._resetConfirmedPro();
  await asLicence(PRO, undefined, async () => { assert.equal(lic.hostedRouterIncluded(), true); });
  await asLicence(PRO, undefined, async () => {
    await assert.rejects(lic.route({ prompt: 'x', roster: {} }), (e) => e.code === 'router_pro_unconfirmed');
  }, '{ not json');
  lic._resetConfirmedPro();
  await asLicence(PRO, undefined, async () => {
    await assert.rejects(lic.route({ prompt: 'x', roster: {} }), (e) => e.code === 'router_paid_only', 'never seen Pro: no claim');
  }, '{ not json');
});

test('4: Auto routing shows the "could not confirm" notice without "Add a key" and keeps the paid notice unused', async () => {
  const ask = () => tr.dispatchWithDeepSeekFlash({
    prompt: 'Refactor the auth module', words: 'Refactor the auth module',
    availableModels: ['claude-opus-5-5', 'gpt-5.5-mini'],
    autoSwitchConfig: { source: 'openrouter_free', apiKey: '' },
    fetchImpl: async () => { throw new Error('no provider call'); },
  });
  tr._resetPaidPlanNotice();
  try {
    tr.setManagedRouter(async () => { const e = new Error(lic.PRO_UNCONFIRMED_MESSAGE); e.code = 'router_pro_unconfirmed'; throw e; });
    const a = await ask();
    assert.equal(a.via, 'heuristic');
    assert.equal(a.notice, lic.PRO_UNCONFIRMED_MESSAGE);
    assert.equal(a.noticeAction, undefined, 'no "Add a key" for a paying user');
    assert.equal((await ask()).notice, undefined, 'not on every turn');
    // The licence lapses for real later: the paid notice was not used up.
    tr.setManagedRouter(async () => { const e = new Error(lic.PAID_ONLY_MESSAGE); e.code = 'router_paid_only'; throw e; });
    const b = await ask();
    assert.match(b.notice, /part of Pro/);
    assert.equal(b.noticeAction.label, 'Add a key');
  } finally { tr.setManagedRouter(null); tr._resetPaidPlanNotice(); }
});

test('4: the Settings "part of Pro" note is not shown for an unconfirmed Pro licence (source)', () => {
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  const fn = ipc.slice(ipc.indexOf('function serverKeyPaidOnly()'), ipc.indexOf('function serverKeyPaidOnly()') + 600);
  assert.match(fn, /lic\.proUnconfirmed\(\)/);
});

// ---------------------------------------------------------------- 5: background jobs stay with their chat
test('5: KillShell / TaskStop never stop another chat\'s background job; their own and owner-less ones still stop', async () => {
  const bg = require('../electron/bg');
  const { runTool } = require('../electron/tools');
  const mk = (conv) => { const j = bg._create('shell', { command: 'x', ownerConvId: conv, ownerRunId: '' }); j.stop = () => {}; return j; };
  const other = mk('chat-B');
  const mine = mk('chat-A');
  const legacy = mk('');
  assert.equal(bg.getJob(other.id, 'chat-A'), null);
  assert.equal(bg.getJob(other.id, { convId: 'chat-A' }), null);
  assert.equal(bg.getJob(other.id).id, other.id, 'the app\'s own lookup (no owner given) still finds it');
  assert.equal(bg.stopJob(other.id, 'chat-A'), false);
  const ctx = { convId: 'chat-A', cwd: HOME, permissionMode: 'bypassPermissions' };
  const r1 = await runTool('KillShell', { shell_id: other.id }, ctx);
  const r2 = await runTool('TaskStop', { task_id: other.id }, ctx);
  assert.equal(other.status, 'running', `${r1} / ${r2}`);
  await runTool('KillShell', { shell_id: mine.id }, ctx);
  assert.equal(mine.status, 'stopped');
  await runTool('TaskStop', { task_id: legacy.id }, ctx);
  assert.equal(legacy.status, 'stopped', 'a job with no owner stays reachable');
  bg.stopJob(other.id);
});

// ---------------------------------------------------------------- 6: Windows paths in task ownership
test('6: src\\a and src/a are the same folder when deciding on worktrees', () => {
  const mc = require('../electron/mode-collab');
  const t = (id, owns) => ({ id, tier: 'heavy', owns });
  assert.deepEqual([...mc.detectOverlappingTasks([t('1', ['src\\a']), t('2', ['src/a/b.js'])])].sort(), ['1', '2']);
  assert.deepEqual([...mc.detectOverlappingTasks([t('1', ['.\\src\\a\\']), t('2', ['src//a'])])].sort(), ['1', '2']);
  assert.equal(mc.detectOverlappingTasks([t('1', ['src\\a']), t('2', ['src\\b'])]).size, 0);
});

// ---------------------------------------------------------------- 7: codex.exe is not copied alone on Windows
test('7: an agent CLI .exe is not copied into ~/.autobot/bin on Windows; an old copy and its shim go', () => {
  const { syncBundledBinsToDir } = require('../electron/ipc/ipc-runtimes');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60l-rt-'));
  const rtDir = path.join(base, 'codex', 'bin');
  fs.mkdirSync(rtDir, { recursive: true });
  const exe = path.join(rtDir, 'codex.exe');
  fs.writeFileSync(exe, 'MZ codex');
  fs.writeFileSync(path.join(rtDir, 'codex-code-mode-host.exe'), 'MZ host');
  const ff = path.join(base, 'ffmpeg.exe');
  fs.writeFileSync(ff, 'MZ ffmpeg');
  const binDir = path.join(base, 'bin');
  fs.mkdirSync(binDir);
  const dest = path.join(binDir, 'codex.exe');
  fs.writeFileSync(dest, 'MZ codex');
  fs.writeFileSync(path.join(binDir, 'codex.cmd'), `@echo off\r\n"${dest}" %*\r\n`);
  const orig = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const r = syncBundledBinsToDir({ binDir, links: [{ name: 'codex', target: exe, ownDirOnPath: true }, { name: 'ffmpeg', target: ff }] });
    assert.deepEqual(r.linked.map((x) => x.name), ['ffmpeg.exe'], 'only the standalone tool is placed');
  } finally { Object.defineProperty(process, 'platform', orig); }
  assert.equal(fs.existsSync(dest), false, 'the broken copy is removed');
  assert.equal(fs.existsSync(path.join(binDir, 'codex.cmd')), false, 'and its shim');
  assert.equal(fs.existsSync(path.join(binDir, 'ffmpeg.exe')), true);
  const src = read('electron', 'ipc', 'ipc-runtimes.js');
  assert.match(src, /rtLinks\.push\(\{ name: d\.bin, target: resolved\.bin, ownDirOnPath: true \}\)/);
  fs.rmSync(base, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 8: ydotool 0.1.x and the wtype hold
test('8: ydotool version is read from its help text; 0.1.x gets its own syntax', () => {
  const c = require('../electron/computer-win-linux');
  assert.equal(c.ydotoolLegacyFromText('Usage: ydotool <cmd> <args>\nAvailable commands:\n  click\n  key\n  mousemove\n  recorder\n  type\n'), true);
  assert.equal(c.ydotoolLegacyFromText('Usage: mousemove [OPTION]...\n  -a, --absolute  Use absolute position'), false);
  assert.equal(c.ydotoolLegacyFromText('Available commands:\n  click\n  mousemove\n  type\n  key\n  debug\n  bakers\n'), false);
  assert.equal(c.ydotoolLegacyFromText(''), false, 'unknown: the 1.x syntax, as before');

  assert.deepEqual(c.buildYdotoolMouseSteps('click', { x: 10, y: 20, double: true, button: 'right' }, true), [['mousemove', '10', '20'], ['click', '2'], ['click', '2']]);
  assert.deepEqual(c.buildYdotoolMouseSteps('click', { x: 1, y: 2 }, true), [['mousemove', '1', '2'], ['click', '1']]);
  assert.deepEqual(c.buildYdotoolMouseSteps('click', { x: 1, y: 2, button: 'middle' }, true)[1], ['click', '3']);
  assert.throws(() => c.buildYdotoolMouseSteps('drag', { x: 1, y: 2, x2: 5, y2: 6 }, true), /0\.1\.x cannot hold/);
  assert.deepEqual(c.buildYdotoolMouseSteps('click', { x: 1, y: 2, triple: true }, false), [['mousemove', '--absolute', '-x', '1', '-y', '2'], ['click', '--repeat', '3', '0xC0']]);

  assert.deepEqual(c.buildYdotoolKeySteps(['ctrl', 'shift', 't'], true), [['key', 'ctrl+shift+t']]);
  assert.deepEqual(c.buildYdotoolKeySteps(['cmd', 'pagedown'], true), [['key', 'super+pagedown']]);
  assert.deepEqual(c.buildYdotoolKeySteps(['f5'], true), [['key', 'f5']]);
  assert.deepEqual(c.buildYdotoolKeySteps(['ctrl', 'c'], false), [['key', '29:1', '46:1', '46:0', '29:0']]);
  assert.deepEqual(c.buildYdotoolKeySteps(['ctrl', 'c'], false, 400), [['key', '29:1', '46:1'], { sleepMs: 400 }, ['key', '46:0', '29:0']]);
});

test('8: wtype holds the keys down during -s (press, sleep, release), not after releasing them', () => {
  const c = require('../electron/computer-win-linux');
  assert.deepEqual(c.buildWtypeKeyArgs(['ctrl'], ['c'], 500), ['-M', 'ctrl', '-P', 'c', '-s', '500', '-p', 'c', '-m', 'ctrl']);
  assert.deepEqual(c.buildWtypeKeyArgs(['ctrl'], ['c'], 0), ['-M', 'ctrl', '-k', 'c', '-m', 'ctrl']);
});

// ---------------------------------------------------------------- 9: backoff sleep removes its abort listener
test('9: the backoff sleep removes its abort listener when the timer ends normally', async () => {
  const src = read('electron', 'llm.js');
  const body = src.slice(src.indexOf('function sleep(ms, signal) {'), src.indexOf('// Try each provider in `list`'));
  const sleep = new Function(body + '\nreturn sleep;')();
  const ac = new AbortController();
  let added = 0; let removed = 0;
  const add = ac.signal.addEventListener.bind(ac.signal);
  const rem = ac.signal.removeEventListener.bind(ac.signal);
  ac.signal.addEventListener = (...a) => { added += 1; return add(...a); };
  ac.signal.removeEventListener = (...a) => { removed += 1; return rem(...a); };
  for (let i = 0; i < 5; i += 1) await sleep(1, ac.signal);
  assert.equal(added, 5);
  assert.equal(removed, 5, 'no listener left behind per backoff');
  const t0 = Date.now();
  const p = sleep(5000, ac.signal);
  ac.abort();
  await p;
  assert.ok(Date.now() - t0 < 1000, 'abort still ends it at once');
});

test('5b: TaskOutput reads only this chat\'s job, and KillShell never falls through to another chat\'s job', () => {
  const fs = require('fs'); const path = require('path');
  const par = fs.readFileSync(path.join(__dirname, '..', 'electron', 'parity.js'), 'utf8');
  assert.match(par, /bg\.getJob\(want, String\(\(ctx && ctx\.convId\) \|\| ''\)\)/);
  const tools = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  const i = tools.indexOf("if (name === 'KillShell')");
  const block = tools.slice(i, tools.indexOf("if (name === 'ListMcpResources')", i));
  assert.ok(block.indexOf('bg.getJob(id)) return') > 0 && block.indexOf('bg.getJob(id)) return') < block.indexOf('shell.kill(id)'));
});
