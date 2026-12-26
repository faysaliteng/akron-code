'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The native Computer Use helper (roadmap Phase 3): the JSON-lines client, the
// routing in electron/computer.js, press-by-accessibility on all three OSes and
// the lifted accessibility caps. Nothing here drives the real screen: the client
// talks to a fake helper process, and computer.js gets a fake helper object.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const H = require('../electron/computer-helper');

// A stand-in helper: answers every request, hangs on {hang:true}, dies on {crash:true}.
const FAKE = `
const rl = require('readline').createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (line) => {
  let req; try { req = JSON.parse(line); } catch (_) { out({ ok: false, code: 'bad_json' }); return; }
  if (req.hang) return;
  if (req.crash) process.exit(3);
  if (req.cmd === 'ax_press' && req.query === 'Nope') return out({ id: req.id, ok: false, code: 'not_found', error: 'No control named "Nope"' });
  out({ id: req.id, ok: true, echo: req, pid: process.pid });
});
`;

function fakeClient() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-fake-helper-'));
  const bin = path.join(dir, 'fake-helper.js');
  fs.writeFileSync(bin, FAKE);
  const client = H.createHelperClient({ platform: 'darwin', binPath: bin, spawnFn: (b, args, opts) => spawn(process.execPath, [b, ...args], opts) });
  return { client, cleanup: () => { client.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('the helper client answers requests in order over one long-lived process', async () => {
  const { client, cleanup } = fakeClient();
  try {
    const rs = await Promise.all([1, 2, 3, 4, 5].map((n) => client.call('ping', { n })));
    assert.deepStrictEqual(rs.map((r) => r.echo.n), [1, 2, 3, 4, 5], 'one request in flight at a time, in order');
    assert.strictEqual(new Set(rs.map((r) => r.pid)).size, 1, 'the same process serves every call');
    assert.ok(rs.every((r, i) => i === 0 || r.echo.id > rs[i - 1].echo.id), 'ids increase');
    assert.strictEqual(client.status().running, true);
  } finally { cleanup(); }
});

test('a helper that hangs is killed after its timeout and the next call gets a fresh one', async () => {
  const { client, cleanup } = fakeClient();
  try {
    const first = await client.call('ping');
    await assert.rejects(client.request('ping', { hang: true }, { timeoutMs: 600 }), (e) => e.transport === true && /timed out/.test(e.message));
    const next = await client.call('ping');
    assert.notStrictEqual(next.pid, first.pid, 'restarted');
  } finally { cleanup(); }
});

test('tryCall: reads fall back (null) when the helper dies, input that may have run is never re-sent', async () => {
  const { client, cleanup } = fakeClient();
  try {
    assert.strictEqual(await client.tryCall('ax_find', { crash: true }), null, 'a read falls back to JXA');
    await assert.rejects(client.tryCall('click', { x: 1, y: 2, crash: true }), (e) => e.code === 'interrupted' && /may have run partly/.test(e.message),
      'a click that died half-way is reported, not doubled through the fallback');
    await assert.rejects(client.tryCall('ax_press', { query: 'Nope' }), (e) => e.code === 'not_found', "the helper's own answer is thrown, not hidden");
  } finally { cleanup(); }
});

test('after repeated crashes the helper is switched off for the session (JXA from then on)', async () => {
  const { client, cleanup } = fakeClient();
  try {
    for (let i = 0; i < 3; i++) assert.strictEqual(await client.tryCall('ping', { crash: true }), null);
    assert.strictEqual(client.available(), false);
    assert.strictEqual(client.status().disabled, true);
    assert.strictEqual(await client.tryCall('ping'), null, 'no new process once disabled');
  } finally { cleanup(); }
});

test('the real helper is never used under node --test, and input commands are refused there', async () => {
  assert.ok(process.env.NODE_TEST_CONTEXT);
  const real = H.createHelperClient({ platform: 'darwin', binPath: '/bin/echo' });
  assert.strictEqual(real.available(), false, 'unit tests never read or drive the real screen');
  assert.strictEqual(await real.tryCall('click', { x: 1, y: 1 }), null);
  assert.strictEqual(H.createHelperClient({ platform: 'linux', binPath: '/bin/echo', spawnFn: () => null }).available(), false, 'macOS only');
  for (const c of ['click', 'type', 'key', 'drag', 'activate', 'ax_press']) assert.ok(H.INPUT_CMDS.has(c), c);
  for (const c of ['ping', 'ax_find', 'signal', 'keymap']) assert.ok(!H.INPUT_CMDS.has(c), c);
});

test('locateHelper: env override, "off", the packaged Resources folder, then the repo build', () => {
  const exists = (p) => ['/x/custom-helper', '/app/Resources/computer-helper/akron-computer-helper'].includes(p);
  assert.strictEqual(H.locateHelper({ env: { AKRON_COMPUTER_HELPER: '/x/custom-helper' }, resourcesPath: '/app/Resources', exists }), '/x/custom-helper');
  assert.strictEqual(H.locateHelper({ env: { AKRON_COMPUTER_HELPER: 'off' }, resourcesPath: '/app/Resources', exists }), null);
  assert.strictEqual(H.locateHelper({ env: {}, resourcesPath: '/app/Resources', exists }), '/app/Resources/computer-helper/akron-computer-helper');
  assert.strictEqual(H.locateHelper({ env: {}, resourcesPath: '/none', exists: () => false }), null);
  assert.ok(H.timeoutFor('type', { text: 'x'.repeat(200) }) > H.timeoutFor('type', { text: 'x' }), 'typing time scales with the text');
  assert.ok(H.timeoutFor('ax_find', { budgetMs: 12000 }) > 12000, 'a walk gets its budget plus slack');
});

// ── Routing in electron/computer.js (fake helper object) ─────────────────────

function withFakeHelper(answer) {
  const computer = require('../electron/computer');
  const calls = [];
  computer._setHelper({
    tryCall: async (cmd, args) => { calls.push([cmd, args]); return answer(cmd, args); },
    status: () => ({ available: true, binPath: '/x/akron-computer-helper', disabled: false, lastError: '' }),
  });
  computer.setEnabled(true);
  return { computer, calls, restore: () => computer._setHelper(null) };
}

test('macOS clicks, typing, keys and scrolls go through the helper when it is there', { skip: process.platform !== 'darwin' && 'macOS routing' }, async () => {
  const { computer, calls, restore } = withFakeHelper(() => ({ ok: true }));
  try {
    await computer.click(100, 200, 'left', true);
    await computer.type('héllo');
    await computer.key('cmd+z');
    await computer.drag(1, 2, 30, 40);
    await computer.scroll('down', 2);
    const byCmd = Object.fromEntries(calls.map(([c, a]) => [c, a]));
    assert.strictEqual(byCmd.click.clicks, 2);
    assert.deepStrictEqual([byCmd.click.x, byCmd.click.y, byCmd.click.button], [100, 200, 'left']);
    assert.strictEqual(byCmd.type.text, 'héllo', 'the helper maps characters through the current layout');
    assert.strictEqual(byCmd.key.combo, 'cmd+z');
    assert.deepStrictEqual([byCmd.drag.x2, byCmd.drag.y2], [30, 40]);
    assert.strictEqual(byCmd.scroll.dy, -2);
  } finally { restore(); }
});

test('without the helper, input falls back to the JXA path (which tests still refuse)', { skip: process.platform !== 'darwin' && 'macOS routing' }, async () => {
  const { computer, restore } = withFakeHelper(() => null);
  try {
    await assert.rejects(computer.click(1, 1), /blocked under tests/);
    await assert.rejects(computer.type('a'), /blocked under tests/);
  } finally { restore(); }
});

test('ax_click presses through Accessibility first and says which path ran', { skip: process.platform !== 'darwin' && 'macOS routing' }, async () => {
  const item = { role: 'AXButton', title: 'Equals', value: '', x: 10, y: 10, width: 20, height: 20, centerX: 20, centerY: 20 };
  let via = 'ax-press';
  const { computer, calls, restore } = withFakeHelper((cmd) => (cmd === 'ax_press' ? { ok: true, via, action: via === 'ax-press' ? 'AXPress' : undefined, item, matches: 3 } : { ok: true }));
  try {
    const r = await computer.axClick({ app: 'Calculator', query: 'Equals' });
    assert.strictEqual(r.via, 'ax-press');
    assert.strictEqual(r.action, 'AXPress');
    assert.deepStrictEqual(r.pressed, { role: 'AXButton', title: 'Equals', value: '', x: 20, y: 20 });
    const press = calls.find(([c]) => c === 'ax_press')[1];
    assert.deepStrictEqual([press.app, press.query, press.nth, press.double], ['Calculator', 'Equals', 0, false]);
    via = 'pixel';
    assert.strictEqual((await computer.axClick({ app: 'Calculator', query: 'Equals' })).via, 'pixel');
  } finally { restore(); }
  const nf = withFakeHelper((cmd) => { if (cmd === 'ax_press') { const e = new Error('No control'); e.code = 'not_found'; throw e; } return { ok: true }; });
  try {
    await assert.rejects(nf.computer.axClick({ app: 'Calculator', query: 'Nope' }), /No control named "Nope" was found in Calculator — call ax_find/);
  } finally { nf.restore(); }
});

test('ax_find pages: offset and time budget reach the helper, "more" comes back', { skip: process.platform !== 'darwin' && 'macOS routing' }, async () => {
  const { computer, calls, restore } = withFakeHelper((cmd) => (cmd === 'ax_find'
    ? { ok: true, items: [{ role: 'AXRow', title: 'Row 241' }], truncated: true, nextOffset: 241, inspected: 900, timedOut: false }
    : { ok: true }));
  try {
    const page = await computer.axFindPage({ app: 'Finder', query: 'row', maxResults: 1, offset: 240, budgetMs: 9000 });
    assert.deepStrictEqual(calls[0][1], { app: 'Finder', query: 'row', role: '', max: 1, offset: 240, budgetMs: 9000 });
    assert.strictEqual(page.truncated, true);
    assert.strictEqual(page.nextOffset, 241);
    assert.strictEqual(page.via, 'helper');
    assert.deepStrictEqual(await computer.axFind({ app: 'Finder', query: 'row' }), [{ role: 'AXRow', title: 'Row 241' }], 'axFind still returns the plain list');
  } finally { restore(); }
});

test('mouse requests for the helper carry the same glide and click count as the JXA ops', () => {
  const { macHelperMouseArgs } = require('../electron/computer')._internal;
  assert.deepStrictEqual(macHelperMouseArgs('click', { x: 10.4, y: 20.6, button: 'right', triple: true }), { x: 10, y: 21, button: 'right', clicks: 3 });
  const glided = macHelperMouseArgs('move', { x: 300, y: 300, glideFrom: { x: 0, y: 0 } });
  assert.ok(glided.path.length >= 2 && glided.path.every((p) => p.length === 2), 'a glide path of [x, y] points');
  assert.deepStrictEqual(macHelperMouseArgs('drag', { x: 1, y: 2, x2: 3, y2: 4 }), { x: 1, y: 2, button: 'left', x2: 3, y2: 4 });
});

// ── Accessibility scripts: press first, caps lifted (all three OSes) ─────────

test('macOS JXA fallback: valid script, every window, time budget, AXPress only when pressing', () => {
  const { buildMacAxScript } = require('../electron/computer')._internal;
  const find = buildMacAxScript({ app: 'Finder', query: 'Row', cap: 50, offset: 100, budgetMs: 5000 });
  const press = buildMacAxScript({ app: 'Calculator', query: 'Equals', pressNth: 0 });
  for (const src of [find, press]) assert.doesNotThrow(() => new Function(src), 'the generated JXA parses');
  assert.doesNotMatch(find, /AXPress/, 'a read never carries a press');
  assert.match(find, /results\.slice\(100, 150\)/, 'pages with offset');
  assert.match(press, /actions\.byName\('AXPress'\)/);
  assert.match(press, /out\.pressed = true/);
  assert.match(buildMacAxScript({ query: 'x', pressNth: 0, double: true }), /if \(!true\)/, 'a double-click never uses AXPress');
  assert.match(find, /inspected >= 5000/, 'node guard far above the old 400');
});

test('Windows ax_click uses UIA Invoke/Toggle/Select first; the find reads past 350 elements and pages', () => {
  const w = require('../electron/computer-win-linux');
  const press = w.buildWinAxPs({ app: 'notepad', query: 'Save', pressNth: 0 });
  assert.ok(press.indexOf('InvokePattern') < press.indexOf('TogglePattern'), 'Invoke first');
  assert.match(press, /SelectionItemPattern/);
  assert.match(press, /via = 'none'/, 'no pattern: the caller clicks the centre');
  const find = w.buildWinAxPs({ query: 'row', maxResults: 40, offset: 400, budgetMs: 6000 });
  assert.doesNotMatch(find, /Math\]::Min\(\$all\.Count, 350\)/);
  assert.match(find, /Select-Object -Skip 400/);
  assert.match(find, /\$budget = 6000/);
  assert.match(find, /AutomationId/, 'controls named only by AutomationId are found');
  assert.match(w.buildWinAxPs({ query: "it's" }), /it''s/, 'quotes are escaped for PowerShell');
});

test('Linux ax_click runs the AT-SPI action first; the walk is time-budgeted, not 240 nodes deep 4', () => {
  const { LINUX_AX_PY } = require('../electron/computer-win-linux');
  assert.doesNotMatch(LINUX_AX_PY, /inspected < 240/);
  assert.doesNotMatch(LINUX_AX_PY, /if d < 4:/);
  assert.match(LINUX_AX_PY, /time\.time\(\) > deadline/);
  assert.match(LINUX_AX_PY, /do_action/);
  assert.match(LINUX_AX_PY, /for wanted in \('click', 'press', 'activate'/);
  assert.match(LINUX_AX_PY, /out\[offset:offset \+ limit\]/, 'pages with an offset');
});

test('pickAxMatch also matches identifiers and descriptions (Calculator names its keys there)', () => {
  const { pickAxMatch } = require('../electron/computer');
  const items = [
    { role: 'AXButton', title: '', identifier: 'Seven', width: 10, height: 10, centerX: 1, centerY: 1 },
    { role: 'AXButton', title: '', description: 'Equals', width: 10, height: 10, centerX: 2, centerY: 2 },
  ];
  assert.strictEqual(pickAxMatch(items, 'seven').identifier, 'Seven');
  assert.strictEqual(pickAxMatch(items, 'equals').description, 'Equals');
});

// ── The helper itself: source, build script, packaging, signing ──────────────

test('the Swift helper maps keys through the current layout and presses with AXPress', () => {
  const src = fs.readFileSync(path.join(ROOT, 'native', 'computer-helper', 'AkronComputerHelper.swift'), 'utf8');
  for (const api of ['TISCopyCurrentKeyboardLayoutInputSource', 'UCKeyTranslate', 'kTISPropertyUnicodeKeyLayoutData', 'AXUIElementPerformAction', 'AXUIElementCopyActionNames',
    'AXUIElementCopyMultipleAttributeValues', 'AXUIElementSetMessagingTimeout', 'readLine(strippingNewline: true)']) assert.ok(src.includes(api), api);
  assert.match(src, /"via": "ax-press"/);
  assert.match(src, /"via": "pixel"/);
  assert.match(src, /dead != 0/, 'dead keys are never used to type a character');
  assert.match(src, /e\.flags = \[\]/, 'mouse events never inherit a latched modifier');
  assert.doesNotMatch(src, /inspected < 400/);
  const sh = fs.readFileSync(path.join(ROOT, 'scripts', 'build-computer-helper.sh'), 'utf8');
  assert.match(sh, /swiftc/);
  assert.match(sh, /codesign --force --sign -/);
  assert.match(sh, /build\/computer-helper/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.build.mac.extraResources.some((r) => r.from === 'build/computer-helper' && r.to === 'computer-helper'), 'packed outside the asar, next to the app');
  assert.match(pkg.scripts['predist:mac'], /build-computer-helper\.sh/);
  assert.match(fs.readFileSync(path.join(ROOT, 'scripts', 'harden-fuses.js'), 'utf8'), /computer-helper', 'akron-computer-helper'/, 'signed with the app identity');
});

// Read-only: asks the built helper which keys type which characters on named
// layouts (it never switches the input source and posts no input).
const BUILT = path.join(ROOT, 'build', 'computer-helper', 'akron-computer-helper');
// SwoopDive's own app has a helper with the same file name. macOS keeps its prepared word reader per name, so each needs its own.
test('the helper carries a name of its own, and signing keeps it', () => {
  const plist = path.join(ROOT, 'native', 'computer-helper', 'Info.plist'); const sh = path.join(ROOT, 'scripts', 'build-computer-helper.sh');
  assert.match(fs.readFileSync(plist, 'utf8'), /<key>CFBundleIdentifier<\/key><string>dev\.akroncode\.computer-helper<\/string>/);
  assert.match(fs.readFileSync(sh, 'utf8'), /PLIST="\$ROOT\/native\/computer-helper\/Info\.plist"[\s\S]*-sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "\$PLIST"/);
  const sign = fs.readFileSync(path.join(ROOT, 'scripts', 'harden-fuses.js'), 'utf8').match(/execFileSync\('codesign', (\[[^\]]*cuHelper\])/)[1];
  assert.doesNotMatch(sign, /identifier/, 'codesign takes the name from the helper itself');
  if (process.platform !== 'darwin' || !fs.existsSync(BUILT) || fs.statSync(BUILT).mtimeMs < Math.max(fs.statSync(plist).mtimeMs, fs.statSync(sh).mtimeMs)) return; // not built, or built before
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-helper-name-')); const copy = path.join(dir, 'akron-computer-helper');
  try {
    const { spawnSync } = require('node:child_process'); const name = (f) => (/^Identifier=(.*)$/m.exec(spawnSync('codesign', ['-dv', f], { encoding: 'utf8' }).stderr) || [])[1];
    assert.equal(name(BUILT), 'dev.akroncode.computer-helper');
    fs.copyFileSync(BUILT, copy); assert.equal(spawnSync('codesign', new Function('signAs', 'cuHelper', `return ${sign}`)('-', copy)).status, 0); // the step of harden-fuses.js, without a certificate
    assert.equal(name(copy), 'dev.akroncode.computer-helper'); assert.match(spawnSync(copy, ['--version'], { encoding: 'utf8' }).stdout, /^\d+\.\d+\.\d+\s*$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('the built helper maps characters through AZERTY and QWERTZ, not a US table', { skip: (process.platform !== 'darwin' || !fs.existsSync(BUILT)) && 'needs the built macOS helper (scripts/build-computer-helper.sh)' }, () => {
  const { spawnSync } = require('child_process');
  const input = [
    { id: 1, cmd: 'keymap', layout: 'com.apple.keylayout.French', chars: 'azqm1' },
    { id: 2, cmd: 'keymap', layout: 'com.apple.keylayout.German', chars: 'zy@' },
    { id: 3, cmd: 'keymap', layout: 'com.apple.keylayout.US', chars: '*' },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n';
  const r = spawnSync(BUILT, [], { input, encoding: 'utf8', timeout: 15000 });
  const [fr, de, us] = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(fr.map, { a: [12, 0], z: [13, 0], q: [0, 0], m: [41, 0], 1: [18, 1] }, 'AZERTY: a/q and z/w swap, digits need Shift');
  assert.deepStrictEqual(de.map, { z: [16, 0], y: [6, 0], '@': [37, 2] }, 'QWERTZ: z/y swap, @ is Option+L');
  assert.deepStrictEqual(us.map['*'], require('../electron/computer').US_KEYS['*'], 'US agrees with the JXA fallback table');
});
