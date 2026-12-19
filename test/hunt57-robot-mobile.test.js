'use strict';
require('./helpers/seal-home');
// Hunt 57: the end-to-end robot (e2e/robot), the phone app's sync/invite paths, the workflows and the test
// harness. Every robot check drives e2e/robot/ctx.mjs with a fake driver; the native drivers (Swift, PowerShell,
// Python) are checked as source text for their guards; manifests and workflows as text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const mod = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);
const tmp = (pre) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), pre)));

const SWIFT = read('e2e', 'robot', 'akron-drive.swift');
// .gitattributes checks .ps1 out with CRLF (PowerShell's own line ending); the patterns below are written for LF.
const PS1 = read('e2e', 'robot', 'akron-drive.ps1').replace(/\r\n/g, '\n');
const PY = read('e2e', 'robot', 'akron-drive.py');
const SCEN = read('e2e', 'robot', 'scenarios.mjs');
const RUN = read('e2e', 'robot', 'run.mjs');

/** A driver whose answers come from `script(args)`; every call is recorded. */
function fakeDriver(script) {
  const calls = [];
  return {
    calls,
    run: (...a) => { calls.push(a.map(String)); return script(a.map(String)); },
    runWithEnv: (a, env) => { calls.push([...a.map(String), env]); return script(a.map(String), env); },
  };
}
async function ctxWith(script, extra = {}) {
  const { makeCtx } = await mod('e2e', 'robot', 'ctx.mjs');
  const dir = tmp('akron-robot-report-');
  const spawned = [];
  const ctx = makeCtx({
    driver: fakeDriver(script), platform: 'linux', appId: 'akronbot', reportDir: dir, env: { ...extra.env },
    home: extra.home || path.join(dir, 'home'),
    spawnSync: (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { status: 0 }; },
    spawn: (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { on() {}, unref() {} }; },
    fetchImpl: extra.fetchImpl || (async () => { throw new Error('offline'); }),
    data: extra.data || { dataHome: path.join(dir, 'data'), realDataHome: path.join(dir, 'home', '.autobot'), usesRealHome: false },
  });
  return { ctx, dir, spawned };
}

// ---------------------------------------------------------------- 1 + 4: driver failures throw
test('1. exists/texts/windows throw on a driver that answered ok:false, so a dead app never reads as "closed"', async () => {
  const { ctx } = await ctxWith(() => ({ ok: false, error: 'app not running: akronbot' }));
  assert.throws(() => ctx.exists({ role: 'AXButton', title: 'New chat' }), /app not running/);
  assert.throws(() => ctx.texts(), /app not running/);
  assert.throws(() => ctx.windows(), /app not running/);
  assert.throws(() => ctx.find({ role: 'AXTextArea' }), /find .*failed/);
  // a wait for "closed" now fails with the driver's reason instead of passing
  await assert.rejects(ctx.waitFor('the picker to close', () => !ctx.exists({ role: 'AXTextField' }), { timeout: 400, every: 100 }), /timed out.*app not running/);
  // valid answers still flow
  const { ctx: ok } = await ctxWith((a) => (a[0] === 'windows' ? { ok: true, windows: [] } : { ok: true, count: 0, matches: [], texts: ['x'] }));
  assert.equal(ok.exists({ role: 'AXButton' }), false);
  assert.deepEqual(ok.texts(), ['x']);
  assert.deepEqual(ok.windows(), []);
});

test('4. type/key/activate/clickXY throw on ok:false and name the app to the driver (item 5)', async () => {
  const { ctx } = await ctxWith(() => ({ ok: false, error: 'another app is in front: Finder (wanted akronbot)' }));
  assert.throws(() => ctx.type('hello'), /another app is in front/);
  assert.throws(() => ctx.key('cmd+a'), /another app is in front/);
  assert.throws(() => ctx.activate(), /another app is in front/);
  assert.throws(() => ctx.clickXY(10.4, 20.6), /clickxy 10,21.*another app/);
  const { ctx: ok } = await ctxWith(() => ({ ok: true }));
  ok.type('hello world');
  ok.key('cmd+a'); // mapCombo: ctrl on linux
  assert.deepEqual(ok._driverCalls || undefined, undefined);
  const d = await ctxWith(() => ({ ok: true }));
  d.ctx.type('hi there'); d.ctx.key('cmd+a');
  // reach the recorded calls through a fresh driver
  const { makeCtx } = await mod('e2e', 'robot', 'ctx.mjs');
  const drv = fakeDriver(() => ({ ok: true }));
  const c = makeCtx({ driver: drv, platform: 'linux', appId: 'akronbot', reportDir: os.tmpdir(), env: {}, spawnSync() {}, spawn() {}, data: { dataHome: '/x', realDataHome: '/y', usesRealHome: false } });
  c.type('hi there'); c.key('cmd+a');
  assert.deepEqual(drv.calls, [['type', 'akronbot', 'hi there'], ['key', 'akronbot', 'ctrl+a']]);
});

// ---------------------------------------------------------------- 2: no scenario ran is exit 2
test('2. zero scenarios run is exit 2, in exitCode() and in the real runner (fake trusted driver, --only nothing)', async () => {
  const { exitCode } = await mod('e2e', 'robot', 'ctx.mjs');
  assert.equal(exitCode([]), 2);
  assert.equal(exitCode([{ ok: true, skipped: 'x' }]), 2, 'only skipped scenarios: nothing ran');
  assert.equal(exitCode([{ ok: true }, { ok: true, skipped: 'x' }]), 0);
  assert.equal(exitCode([{ ok: true }, { ok: false }]), 1);
  const dir = tmp('akron-robot-fakepy-');
  const fake = path.join(dir, 'python3');
  fs.writeFileSync(fake, '#!/bin/sh\necho \'{"ok":true,"trusted":true}\'\n', { mode: 0o755 });
  const env = { ...process.env, AKRON_E2E: '1', AKRON_E2E_PLATFORM: 'linux', AKRON_E2E_PYTHON: fake, AKRON_E2E_AUTOBOT_HOME: path.join(dir, 'data') };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'e2e', 'robot', 'run.mjs'), '--only', 'no-such-scenario'], { encoding: 'utf8', env, cwd: ROOT, timeout: 30000 });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /No scenario ran.*failure, not a pass/);
  assert.match(RUN, /process\.exit\(code\)/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 3 + 11: skips and cleanup in the runner
test('3. a scenario that skips is reported skipped (never a pass); a skip required in CI fails there', async () => {
  const { runScenarios, SkipScenario } = await mod('e2e', 'robot', 'ctx.mjs');
  const { ctx } = await ctxWith(() => ({ ok: true, count: 1, matches: [], windows: [], texts: [] }));
  const list = [
    { name: 'launch', title: 'A', run: async (c) => c.skip('already signed in') },
    { name: 'sign-in', title: 'B', run: async (c) => c.skip('no account file', { requiredInCI: true }) },
    { name: 'launch', title: 'C', run: async () => {} },
  ];
  const dev = await runScenarios({ ctx, list, env: {}, log() {} });
  assert.equal(dev[0].skipped, 'already signed in'); assert.equal(dev[0].ok, true);
  assert.equal(dev[1].skipped, 'no account file'); assert.equal(dev[1].ok, true);
  assert.equal(dev[2].skipped, undefined); assert.equal(dev[2].ok, true);
  const ci = await runScenarios({ ctx, list, env: { CI: 'true' }, log() {} });
  assert.equal(ci[0].skipped, 'already signed in', 'a plain skip stays a skip in CI');
  assert.equal(ci[1].ok, false, 'the required one fails in CI');
  assert.equal(ci[1].skipped, undefined);
  assert.match(ci[1].steps[0].note, /no account file \(required in CI\)/);
  assert.ok(new SkipScenario('x').skip);
  // the sign-in scenario uses it: no "already signed in" or "skipped" step that counts as a pass
  assert.doesNotMatch(SCEN, /ctx\.step\('already signed in'/);
  assert.doesNotMatch(SCEN, /ctx\.step\('skipped'/);
  assert.match(SCEN, /ctx\.skip\('already signed in/);
  assert.match(SCEN, /ctx\.skip\(`no test account file[^`]*`, \{ requiredInCI: process\.env\.AKRON_E2E_ACCOUNT_OPTIONAL !== '1' \}\)/);
});

test('11. a cleanup that throws is a failed "cleanup" step and fails the scenario', async () => {
  const { runScenarios } = await mod('e2e', 'robot', 'ctx.mjs');
  const { ctx } = await ctxWith(() => ({ ok: true, count: 1, matches: [], windows: [], texts: [] }));
  const list = [{ name: 'launch', title: 'A', run: async (c) => { await c.step('fine', async () => 'ok'); }, cleanup: async () => { throw new Error('rm failed'); } }];
  const [r] = await runScenarios({ ctx, list, env: {}, log() {} });
  assert.equal(r.ok, false);
  assert.deepEqual(r.steps.map((s) => [s.name, s.ok]), [['fine', true], ['cleanup', false]]);
  assert.match(r.steps[1].note, /rm failed/);
  assert.doesNotMatch(RUN, /catch \(_\) \{\}/, 'the runner swallows nothing');
});

// ---------------------------------------------------------------- 5 + 6 + 12: the native drivers' guards
test('5. type and key take the target app and refuse when another app is in front, on all three drivers', () => {
  assert.match(SWIFT, /func requireFront\(_ bundleId: String\)[\s\S]*another app is in front/);
  assert.match(SWIFT, /case "type":\n\s+guard let b = rest\.first[\s\S]*?requireFront\(b\)\n\s+typeText\(rest\.dropFirst\(\)/);
  assert.match(SWIFT, /case "key":\n\s+guard rest\.count >= 2[\s\S]*?requireFront\(rest\[rest\.startIndex\]\)\n\s+pressCombo\(rest\[rest\.startIndex \+ 1\]\)/);
  assert.match(PS1, /function Require-Front\(\[string\]\$name\)[\s\S]*another app is in front/);
  assert.match(PS1, /'type' \{\n[\s\S]*?Require-Front \$rest\[0\]\n\s+\[AkronNative\]::TypeText\(\(@\(\$rest \| Select-Object -Skip 1\) -join ' '\)\)/);
  assert.match(PS1, /'key' \{\n[\s\S]*?Require-Front \$rest\[0\]\n\s+Press-Combo \$rest\[1\]/);
  assert.match(PY, /def require_front\(target\):[\s\S]*another app is in front/);
  assert.match(PY, /if cmd == 'type':\n[\s\S]*?require_front\(rest\[0\]\)\n\s+type_text\(' '\.join\(rest\[1:\]\)\)/);
  assert.match(PY, /if cmd == 'key':\n[\s\S]*?require_front\(rest\[0\]\)\n[\s\S]*?press_combo\(rest\[1\]\)/);
  // the docs say so too
  for (const src of [SWIFT, PS1, PY]) assert.match(src, /type\s+<(bundleId|processName|process)> <text>/);
});

test('6. the macOS driver fails on an unknown key (never key code 0 = "a") and knows f1-f12', () => {
  assert.doesNotMatch(SWIFT, /\?\? 0\)/, 'no key code falls back to 0');
  assert.match(SWIFT, /guard let code = keyCode\(for: main\) else \{ fail\("unknown key: \\\(main\)"\) \}/);
  assert.match(SWIFT, /func keyCode\(for main: String\) -> CGKeyCode\? \{[\s\S]*?return nil\n\}/);
  for (const [k, c] of [['f1', 122], ['f2', 120], ['f3', 99], ['f4', 118], ['f5', 96], ['f6', 97], ['f7', 98], ['f8', 100], ['f9', 101], ['f10', 109], ['f11', 103], ['f12', 111]]) {
    assert.match(SWIFT, new RegExp(`"${k}": ${c}\\b`), `${k} → ${c}`);
  }
  // the other two already refused unknown keys
  assert.match(PS1, /if \(\$null -eq \$vk\) \{ Fail "unknown key: \$main" \}/);
  assert.match(PY, /raise ValueError\('unknown key: %s' % main\)/);
});

test('12. a click lands only inside one of the app\'s windows, on all three drivers', () => {
  assert.match(SWIFT, /func insideAppWindow\(_ p: CGPoint, _ bundleId: String\) -> Bool/);
  assert.match(SWIFT, /if !insideAppWindow\(p, b\) \{ fail\("element centre[^"]*outside every window[^"]*"\) \}\n\s+physicalClick\(p\)/);
  assert.match(PS1, /function Test-InsideAppWindow\(\$pids, \[int\]\$x, \[int\]\$y\)/);
  assert.match(PS1, /if \(-not \(Test-InsideAppWindow \$pids \$cx \$cy\)\) \{ Fail "element centre[^"]*outside every window[^"]*" \}\n\s+\[AkronNative\]::Click\(\$cx, \$cy\)/);
  assert.match(PY, /def inside_app_window\(target, x, y\):/);
  assert.match(PY, /if not inside_app_window\(rest\[0\], cx, cy\):\n\s+fail\('element centre[^']*outside every window[^']*' % \(cx, cy, rest\[0\]\)\)\n\s+physical_click\(cx, cy\)/);
  const c = spawnSync('python3', ['-I', '-c', 'import ast, sys; ast.parse(open(sys.argv[1]).read())', path.join(ROOT, 'e2e', 'robot', 'akron-drive.py')], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
});

// ---------------------------------------------------------------- 7: the app's data folder
test('7. the app honours AUTOBOT_HOME; the robot starts it with its own folder and refuses data scenarios otherwise', async () => {
  assert.match(read('electron', 'store.js'), /process\.env\.AUTOBOT_HOME/);
  const { robotDataHome, makeCtx } = await mod('e2e', 'robot', 'ctx.mjs');
  const home = tmp('akron-robot-h-');
  fs.mkdirSync(path.join(home, '.autobot'));
  const real = robotDataHome({ AKRON_E2E_AUTOBOT_HOME: path.join(home, '.autobot') }, home);
  assert.equal(real.usesRealHome, true);
  const own = robotDataHome({}, home, (prefix) => { const d = prefix + 'X'; fs.mkdirSync(d, { recursive: true }); return d; });
  assert.equal(own.usesRealHome, false);
  assert.match(own.dataHome, /akron-robot-home-X$/);
  // launchApp passes the folder; data scenarios refuse until the robot started the app
  const spawned = [];
  const ctx = makeCtx({ driver: fakeDriver(() => ({ ok: true })), platform: 'linux', appId: 'akronbot', reportDir: home, env: { AKRON_E2E_APP_PATH: '/opt/akron' }, home, spawnSync() {}, spawn: (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { on() {}, unref() {} }; }, data: own });
  assert.throws(() => ctx.requireOwnHome('the memory scenario'), /did not start the app/);
  ctx.launchApp({ AKRON_ACCOUNT_API: 'http://127.0.0.1:8787' });
  assert.equal(spawned[0].opts.env.AUTOBOT_HOME, own.dataHome);
  assert.equal(spawned[0].opts.env.AKRON_ACCOUNT_API, 'http://127.0.0.1:8787');
  ctx.requireOwnHome('the memory scenario');
  const realCtx = makeCtx({ driver: fakeDriver(() => ({ ok: true })), platform: 'linux', appId: 'akronbot', reportDir: home, env: {}, home, spawnSync() {}, spawn() { return { on() {}, unref() {} }; }, data: real });
  realCtx.launched = true;
  assert.throws(() => realCtx.requireOwnHome('x'), /is the real/);
  const allowed = makeCtx({ driver: fakeDriver(() => ({ ok: true })), platform: 'linux', appId: 'akronbot', reportDir: home, env: { AKRON_ROBOT_ALLOW_REAL_HOME: '1' }, home, spawnSync() {}, spawn() { return { on() {}, unref() {} }; }, data: real });
  allowed.requireOwnHome('x');
  // the scenarios read the robot's folder and guard every writing scenario
  assert.match(SCEN, /const autobot = \(ctx, \.\.\.p\) => path\.join\(ctx\.dataHome, \.\.\.p\);/);
  assert.doesNotMatch(SCEN, /ctx\.home, '\.autobot'/);
  for (const name of ['memory', 'custom-tool', 'image', 'video']) assert.match(SCEN, new RegExp(`ctx\\.requireOwnHome\\('the ${name} scenario'\\)`), name);
  assert.match(SCEN, /if \(ctx\.windows\(\)\.length > 0 \|\| !\(await ctx\.appGone\(\)\)\) \{\n\s+ctx\.quitApp\(\);/, 'launch closes a running copy first');
  assert.match(read('e2e', 'README.md'), /AKRON_E2E_AUTOBOT_HOME/);
  fs.rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 8: the clone folder
test('8. the robot removes a clone folder only when its own marker is inside', async () => {
  const { removeRobotClone, ROBOT_CLONE_MARKER } = await mod('e2e', 'robot', 'scenarios.mjs');
  const dir = tmp('akron-robot-clone-');
  const theirs = path.join(dir, 'Hello-World');
  fs.mkdirSync(path.join(theirs, '.git'), { recursive: true });
  fs.writeFileSync(path.join(theirs, 'work.txt'), 'someone\'s own work');
  assert.throws(() => removeRobotClone(theirs), /not made by the robot/);
  assert.ok(fs.existsSync(path.join(theirs, 'work.txt')), 'nothing removed');
  fs.writeFileSync(path.join(theirs, ROBOT_CLONE_MARKER), 'robot');
  assert.equal(removeRobotClone(theirs), true);
  assert.equal(fs.existsSync(theirs), false);
  assert.equal(removeRobotClone(path.join(dir, 'missing')), false);
  assert.doesNotMatch(SCEN, /fs\.rmSync\(dest, \{ recursive: true, force: true \}\)/);
  assert.doesNotMatch(SCEN, /fs\.rmSync\(ctx\._clone/);
  assert.match(SCEN, /fs\.writeFileSync\(path\.join\(dest, ROBOT_CLONE_MARKER\)/, 'the marker is written once the clone exists');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 9 + 10: waits and markers
test('9. no fixed sleep decides control flow: waitSettled waits for a stable answer, and the scenarios use it', async () => {
  const { ctx } = await ctxWith(() => ({ ok: true }));
  let n = 0;
  const flapping = () => { n++; return n < 4 ? n % 2 === 0 : true; };
  const v = await ctx.waitSettled('x', flapping, { every: 20, stableMs: 80, timeout: 3000 });
  assert.equal(v, true);
  assert.ok(n >= 6, `kept asking until stable (${n} reads)`);
  await assert.rejects(ctx.waitSettled('y', () => Math.random(), { every: 10, stableMs: 100, timeout: 200 }), /to settle/);
  assert.doesNotMatch(SCEN, /await ctx\.sleep\(1500\)/, 'the IDE-render and quit pauses are conditions now');
  assert.match(SCEN, /await ctx\.waitSettled\('the Source Control panel state', panelOpen/);
  assert.match(SCEN, /await ctx\.waitSettled\('the IDE layout', terminalShown/);
  assert.match(SCEN, /ctx\.windows\(\)\.length === 0 && \(await ctx\.appGone\(\)\)/, 'quitting waits for the process, not a pause');
  // appGone reads the local API
  const gone = await ctxWith(() => ({ ok: true }), { fetchImpl: async () => ({ json: async () => ({ ok: true, mode: 'desktop-primary' }) }) });
  assert.equal(await gone.ctx.appGone(), false);
  const down = await ctxWith(() => ({ ok: true }), { fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(await down.ctx.appGone(), true);
});

test('10. the custom tool prints a one-off marker; a bare "42" no longer counts', async () => {
  const { toolMarker } = await mod('e2e', 'robot', 'scenarios.mjs');
  assert.equal(toolMarker({ rand: 'AB12C' }), 'ROBOT-TOOL-AB12C');
  assert.doesNotMatch(SCEN, /\\b42\\b/);
  assert.match(SCEN, /const want = `\$\{marker\}=42`;/);
  assert.match(SCEN, /echo "\$\{marker\}=\$\(\(a \* b\)\)"/);
});

// ---------------------------------------------------------------- 13-15: the phone app
const TOKEN = 'dev_abcdef.' + 'a'.repeat(48);
const invitation = (url) => 'akron-sync:1:' + Buffer.from(JSON.stringify({ u: url, d: TOKEN })).toString('base64url');
const memStore = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), set: async (k, v) => { m.set(k, String(v)); }, remove: async (k) => { m.delete(k); } }; };

test('13. the phone refuses an invitation when the server sends no fingerprint, and when it is another key\'s', async () => {
  const { createPhoneSync, JOIN_KEY } = await mod('mobile', 'src', 'sync-client.mjs');
  const sc = await mod('mobile', 'src', 'sync-crypto.mjs');
  const answers = [];
  const http = async () => ({ status: 200, data: answers.shift() });
  const secure = memStore();
  const phone = createPhoneSync({ http, secure });
  const info = await phone.publicInfo();
  answers.push({ ok: true, deviceId: 'd1', name: 'Phone', wrappedKey: { v: 1 } });
  const none = await phone.acceptInvitation(invitation('http://127.0.0.1:9'));
  assert.equal(none.ok, false);
  assert.match(none.error, /no fingerprint/);
  assert.equal(secure.m.has(JOIN_KEY), false, 'nothing stored');
  const other = await sc.generateKeyPair();
  answers.push({ ok: true, deviceId: 'd1', name: 'Phone', wrappedKey: { v: 1 }, fingerprint: await sc.fingerprint(other.publicKey) });
  const wrong = await phone.acceptInvitation(invitation('http://127.0.0.1:9'));
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /another device key/);
  assert.notEqual(info.fingerprint, await sc.fingerprint(other.publicKey));
  assert.doesNotMatch(read('mobile', 'src', 'sync-client.mjs'), /if \(me\.fingerprint && /);
});

test('14. a scanned invitation names its server and is confirmed before it is used', async () => {
  const ui = await mod('mobile', 'src', 'sync-ui.mjs');
  assert.equal(ui.inviteHost(invitation('https://sync.example.test:8443/')), 'sync.example.test:8443');
  assert.equal(ui.inviteHost('not an invitation'), '');
  assert.equal(ui.inviteHost(''), '');
  assert.match(ui.joinQuestion('sync.example.test'), /^Join encrypted chat sync with sync\.example\.test\?/);
  const src = read('mobile', 'src', 'sync-ui.mjs');
  assert.match(src, /ask = \(q\) => confirm\(q\)/, 'the question is asked through confirm (injectable)');
  assert.match(src, /const v = await native\.scan\(\);\n\s+if \(!v\) return;[\s\S]*?const h = inviteHost\(v\);\n\s+if \(!h\) \{[^\n]*return; \}\n\s+if \(!ask\(joinQuestion\(h\)\)\) return;\n\s+\$\('syncInv'\)\.value = v; join\(v\);/);
  assert.doesNotMatch(src, /if \(v\) \{ \$\('syncInv'\)\.value = v; join\(v\); \}/);
});

test('15. invite.js never puts the relay auth in the URL; a pre-open close is one reconnect with the header', async () => {
  const src = read('mobile', 'web', 'invite.js');
  assert.doesNotMatch(src, /auth=\$\{|&auth=|legacy|isNative|AkronNative/);
  assert.match(src, /new WS\(`\$\{base\}\/v1\/relay\?room=\$\{inv\.roomId\}&role=phone`, \[RELAY_PROTOCOL, `auth\.\$\{r\.auth\}`\]\)/);
  assert.equal((src.match(/new WS\(/g) || []).length, 1, 'one way to open the socket');
  const page = await mod('mobile', 'web', 'invite.js');
  const made = [];
  class WS {
    constructor(url, protocols) { made.push({ url, protocols }); setTimeout(() => this.onclose && this.onclose(), 5); }
    send() {}
    close() {}
  }
  await assert.rejects(page.redeemInvite({ roomId: 'ab'.repeat(16), secret: 'S'.repeat(43) }, { WS, base: 'ws://relay.test', timeoutMs: 3000 }), /run out/);
  assert.equal(made.length, 2, 'the first close before open is retried once, the second is reported');
  for (const m of made) {
    assert.equal(m.url, 'ws://relay.test/v1/relay?room=' + 'ab'.repeat(16) + '&role=phone');
    assert.doesNotMatch(m.url, /auth/);
    assert.equal(m.protocols[0], 'akron-relay.v1');
    assert.match(m.protocols[1], /^auth\.[A-Za-z0-9_-]{20,}$/);
  }
  assert.equal(made[0].protocols[1], made[1].protocols[1], 'the same header auth both times');
});

// ---------------------------------------------------------------- 16-18: the native shells
test('16. the native shells take their version from mobile/package.json through mobile/scripts/version-native.mjs', async () => {
  const v = await mod('mobile', 'scripts', 'version-native.mjs');
  assert.equal(v.versionCodeOf('1.8.49'), 10849);
  assert.equal(v.versionCodeOf('1.0.0'), 10000);
  assert.throws(() => v.versionCodeOf('1.0'), /not a version/);
  assert.throws(() => v.versionCodeOf('1.100.0'), /below 100/);
  const g = v.applyGradle('android {\n    defaultConfig {\n        versionCode 1\n        versionName "1.0"\n    }\n}\n', '2.3.4');
  assert.match(g, /\n        versionCode 20304\n        versionName "2\.3\.4"\n/);
  const p = v.applyPbxproj('\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tMARKETING_VERSION = 1.0;\n\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tMARKETING_VERSION = 1.0;\n', '2.3.4');
  assert.equal((p.match(/CURRENT_PROJECT_VERSION = 20304;/g) || []).length, 2);
  assert.equal((p.match(/MARKETING_VERSION = 2\.3\.4;/g) || []).length, 2);
  assert.throws(() => v.applyGradle('nothing here', '1.0.0'), /not found/);
  // the committed shells are in step with package.json (the script ran), and the www build runs it first
  const r = v.syncNativeVersions({ check: true });
  assert.deepEqual(r.changed, [], `shells behind ${r.version}: run node mobile/scripts/version-native.mjs`);
  assert.equal(r.version, JSON.parse(read('mobile', 'package.json')).version);
  assert.match(read('mobile', 'android', 'app', 'build.gradle'), new RegExp(`versionName "${r.version.replace(/\\./g, '\\\\.')}"`));
  assert.match(read('mobile', 'ios', 'App', 'App.xcodeproj', 'project.pbxproj'), new RegExp(`MARKETING_VERSION = ${r.version.replace(/\\./g, '\\\\.')};`));
  assert.match(read('mobile', 'scripts', 'build-www.mjs'), /import \{ syncNativeVersions \} from '\.\/version-native\.mjs';[\s\S]*syncNativeVersions\(\)/);
});

test('17. the https link filter asks Android to verify it (assetlinks.json on the website)', () => {
  const m = read('mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  assert.match(m, /<intent-filter android:autoVerify="true">\s*<action android:name="android\.intent\.action\.VIEW" \/>[\s\S]*?<data android:scheme="https" android:host="akroncode\.dev" android:pathPrefix="\/remote" \/>\s*<\/intent-filter>/);
  assert.match(m, /assetlinks\.json/, 'the manifest says what the website must serve');
});

test('18. the FileProvider shares only Capacitor\'s camera-capture folder, not the whole external storage or cache', () => {
  const x = read('mobile', 'android', 'app', 'src', 'main', 'res', 'xml', 'file_paths.xml');
  assert.doesNotMatch(x, /path="\."/);
  assert.doesNotMatch(x, /<external-path |<cache-path |<root-path /);
  assert.match(x, /<external-files-path name="[a-z_]+" path="Pictures\/" \/>/);
  assert.match(read('mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), /android:resource="@xml\/file_paths"/, 'the provider stays (Capacitor uses it for <input type=file capture>)');
});

// ---------------------------------------------------------------- 19 + 20: the workflows
const WF = ['bench-release.yml', 'build-desktop.yml', 'mirror-latest.yml'].map((f) => [f, read('.github', 'workflows', f)]);

test('19. the benchmark workflow gives its secrets to the benchmark steps only, reads only, and keeps no git credentials', () => {
  const y = require('js-yaml').load(WF[0][1]);
  assert.deepEqual(y.permissions, { contents: 'read' });
  const job = y.jobs.bench;
  assert.equal(job.env, undefined, 'no job-level env with secrets');
  const byName = Object.fromEntries(job.steps.map((s) => [s.name || s.uses, s]));
  assert.deepEqual(Object.keys(byName['Check for a model key'].env), ['AKRON_BENCH_API_KEY']);
  assert.deepEqual(Object.keys(byName['Run the benchmark'].env).sort(), ['AKRON_BENCH_API_KEY', 'AKRON_BENCH_BASE_URL', 'AKRON_BENCH_MODEL']);
  for (const s of job.steps) {
    if (s.name === 'Check for a model key' || s.name === 'Run the benchmark') continue;
    assert.equal(s.env, undefined, `${s.name || s.uses} sees no secret`);
  }
  const checkout = job.steps.find((s) => /actions\/checkout@/.test(s.uses || ''));
  assert.equal(checkout.with['persist-credentials'], false);
});

test('20. every action in the three workflows is pinned to a commit SHA with its tag in a comment', () => {
  for (const [f, src] of WF) {
    const uses = src.match(/^\s*(?:- )?uses: .*$/gm) || [];
    assert.ok(uses.length > 0, `${f} uses actions`);
    for (const u of uses) assert.match(u, /uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+$/, `${f}: ${u.trim()}`);
    require('js-yaml').load(src); // still valid YAML
  }
});

// ---------------------------------------------------------------- 21-24: the test harness
test('21. a sealed test process gets no credential environment', () => {
  const { sealedEnv, isCredentialEnv } = require('./helpers/sealed-env');
  const root = tmp('akron-sealed-env-');
  const base = { PATH: '/bin', HOME: '/real', SSH_AUTH_SOCK: '/tmp/agent', GH_TOKEN: 'x', GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', NPM_TOKEN: 'x', GIT_ASKPASS: '/x', AWS_SECRET_ACCESS_KEY: 'x', AWS_ACCESS_KEY_ID: 'x', NODE_AUTH_TOKEN: 'x', SOME_TOKEN: 'x', KEEP_ME: '1', AKRON_TEST_KEEP_HOME: '' };
  const env = sealedEnv(base, { root, realHome: '/real' });
  for (const k of ['SSH_AUTH_SOCK', 'GH_TOKEN', 'GITHUB_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'NPM_TOKEN', 'GIT_ASKPASS', 'AWS_SECRET_ACCESS_KEY', 'AWS_ACCESS_KEY_ID', 'NODE_AUTH_TOKEN', 'SOME_TOKEN']) assert.equal(k in env, false, k);
  assert.equal(env.KEEP_ME, '1');
  assert.equal(env.AKRON_TEST, '1');
  assert.equal(env.AKRON_TEST_KEEP_HOME, '');
  assert.ok(env.PATH.endsWith(path.delimiter + '/bin'));
  assert.equal(isCredentialEnv('AKRON_TEST_SEAL'), false);
  assert.equal(isCredentialEnv('AUTOBOT_HOME'), false);
  assert.equal(isCredentialEnv('gh_token'), true);
  // the runner's own process (this one, under npm test) is clean too
  if (process.env.AKRON_TEST_SEAL && /run-tests/.test(fs.readFileSync(process.env.AKRON_TEST_SEAL, 'utf8'))) {
    for (const k of Object.keys(process.env)) assert.equal(isCredentialEnv(k), false, `${k} reached a test process`);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('22. the Electron verify-ui helper moves userData and sessionData into a temp folder before ready', () => {
  const src = read('test', 'helpers', 'verify-ui-electron.cjs');
  const setUser = src.indexOf("app.setPath('userData'");
  const setSession = src.indexOf("app.setPath('sessionData'");
  const ready = src.indexOf('app.whenReady()');
  assert.ok(setUser > 0 && setSession > 0 && ready > 0);
  assert.ok(setUser < ready && setSession < ready, 'both before whenReady');
  assert.match(src, /fs\.mkdtempSync\(path\.join\(os\.tmpdir\(\), 'akron-verify-ui-'\)\)/);
  assert.match(src, /fs\.rmSync\(DATA_DIR, \{ recursive: true, force: true \}\)/);
});

test('23. seal-home compares real, case-folded paths and ties the marker to the data folder it sealed', () => {
  const { isSealed, canonical, within, MARKER } = require('./helpers/seal-home');
  const root = tmp('akron-seal57-');
  try {
    if (process.platform === 'darwin' || process.platform === 'win32') {
      assert.equal(canonical(root.toUpperCase()), canonical(root), 'case does not matter on this file system');
    }
    fs.mkdirSync(path.join(root, 'real', '.autobot'), { recursive: true });
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'));
    assert.equal(canonical(path.join(root, 'link', '.autobot')), canonical(path.join(root, 'real', '.autobot')), 'a symlink reaches the same folder');
    assert.equal(within(path.join(root, 'home', 'x'), root), true);
    assert.equal(within(root + '-other', root), false, 'a sibling with the same prefix is not inside');
    const marker = path.join(root, MARKER);
    fs.writeFileSync(marker, JSON.stringify({ root }));
    const realHome = path.join(root, 'real');
    const home = path.join(root, 'home');
    const ok = { AKRON_TEST: '1', AKRON_TEST_SEAL: marker, HOME: home, USERPROFILE: home, AUTOBOT_HOME: path.join(home, '.autobot') };
    assert.equal(isSealed(ok, realHome), true);
    // the real ~/.autobot through a link or in another case is still the real one
    assert.equal(isSealed({ ...ok, AUTOBOT_HOME: path.join(root, 'link', '.autobot') }, realHome), false);
    if (process.platform === 'darwin' || process.platform === 'win32') assert.equal(isSealed({ ...ok, AUTOBOT_HOME: path.join(realHome, '.AUTOBOT') }, realHome), false);
    // a data folder outside the marker's root is not what this marker sealed
    const elsewhere = tmp('akron-seal57-elsewhere-');
    assert.equal(isSealed({ ...ok, AUTOBOT_HOME: path.join(elsewhere, '.autobot') }, realHome), false);
    fs.rmSync(elsewhere, { recursive: true, force: true });
    // a marker without a root in its JSON stands for its own folder
    fs.writeFileSync(marker, '{}');
    assert.equal(isSealed(ok, realHome), true);
    assert.equal(isSealed({ ...ok, AUTOBOT_HOME: path.join(os.tmpdir(), 'nope', '.autobot') }, realHome), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('24. the runner collects .js, .cjs and .mjs tests, fails loudly on another kind, and tolerates a missing mobile/test', () => {
  const { collectTests, TEST_EXTS } = require('../scripts/run-tests.js');
  assert.deepEqual(TEST_EXTS, ['.js', '.cjs', '.mjs']);
  const dir = tmp('akron-collect-');
  for (const f of ['b.test.mjs', 'a.test.js', 'c.test.cjs', 'helper.js', 'notes.test.md.txt']) fs.writeFileSync(path.join(dir, f), '');
  assert.deepEqual(collectTests(dir, 'x'), ['a.test.js', 'b.test.mjs', 'c.test.cjs'].map((f) => path.join('x', f)));
  assert.deepEqual(collectTests(path.join(dir, 'missing'), 'm'), []);
  fs.writeFileSync(path.join(dir, 'd.test.ts'), '');
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(ROOT, 'scripts', 'run-tests.js'))}).collectTests(${JSON.stringify(dir)}, 'x')`], { encoding: 'utf8', env: { ...process.env } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /would never run.*d\.test\.ts/);
  assert.match(read('scripts', 'run-tests.js'), /if \(require\.main === module\) \{/, 'requiring the runner starts nothing');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('25. the phone app ignores Android signing keys and their passwords', () => {
  const gi = read('mobile', '.gitignore').split('\n');
  for (const l of ['*.jks', '*.keystore', 'keystore.properties']) assert.ok(gi.includes(l), l);
});
