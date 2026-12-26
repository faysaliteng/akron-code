'use strict';
require('./helpers/seal');
/** The computer itself asks the person for a permission or a password: SwoopDive presses nothing there, says so once, and goes on in its own window. */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path'); const fs = require('fs'); const { spawnSync } = require('child_process');

// ---- The Mac helper itself, on windows that are made up (`--play`): nothing is sent, only noted.
const HELPER = path.join(__dirname, '..', '..', 'build', 'computer-helper', 'akron-computer-helper');
const talk = (lines) => spawnSync(HELPER, ['--play'], { input: `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 26 }).stdout.trim().split('\n').map((l) => JSON.parse(l));
const built = process.platform === 'darwin' && fs.existsSync(HELPER) && talk([{ play: 'question' }])[0].question !== undefined;
const mac = { skip: process.platform !== 'darwin' ? 'only on macOS' : fs.existsSync(HELPER) ? false : 'the helper is not built' };
// The question lies over the lower right part of the window that is worked in (pid 500); another app (600) lies beside both.
const ASKS = { pid: 700, x: 400, y: 200, w: 300, h: 150, asks: true }; const OWN = { pid: 500, x: 0, y: 0, w: 800, h: 400 }; const OTHER = { pid: 600, x: 900, y: 0, w: 300, h: 400 };
const desk = (list, more = {}) => ({ play: 'beside', app: 500, list, ...more }); const downs = (r) => r.sent.filter((e) => [1, 3, 25].includes(e.type)); const keys = (r) => r.sent.filter((e) => e.type === 10);

test('mac: no click, pull or wheel reaches a question of the system, by whatever way it is asked for', mac, () => {
  assert.ok(built, 'the helper knows of such questions');
  const may = (req) => ({ play: 'may', req }); const at = { x: 500, y: 250 }; const free = { x: 100, y: 100 };
  const r = talk([desk([ASKS, OWN]), ...[{ cmd: 'click', ...at }, { cmd: 'click', ...free }, { cmd: 'down', ...at }, { cmd: 'scroll', ...at, dy: 3 }, { cmd: 'drag', ...free, x2: at.x, y2: at.y }, { cmd: 'drag', ...at, x2: free.x, y2: free.y }, { cmd: 'drag', ...free, x2: 700, y2: 390, through: [[450, 300], [600, 380]] }, { cmd: 'drag', ...free, x2: 200, y2: 100 }].map(may)]).slice(1).map((x) => x.code);
  assert.deepStrictEqual(r, ['system_asks', '', 'system_asks', 'system_asks', 'system_asks', 'system_asks', 'system_asks', ''], 'only what touches the window of the question is refused');
  const own = talk([desk([ASKS, OWN], { own: false }), { play: 'press', ...at }, { play: 'press', ...free }]); assert.deepStrictEqual([downs(own[1]).length, own[1].barred, downs(own[2]).length, own[2].barred], [0, true, 1, false], 'and at the last moment, with the mouse of the person as well');
  assert.strictEqual(own[1].sent.some((e) => [2, 4, 26].includes(e.type)), false, 'nor is a button let go there that was never down');
});

test('mac: an ordinary window over the question is clicked as always; one that SwoopDive leaves out of its picture does not hide it', mac, () => {
  const top = { pid: 500, x: 380, y: 180, w: 200, h: 200 }; const at = { play: 'may', req: { cmd: 'click', x: 500, y: 250 } };
  assert.strictEqual(talk([desk([top, ASKS, OWN]), at])[1].code, '');
  assert.strictEqual(talk([desk([{ pid: 600, x: 380, y: 180, w: 300, h: 200 }, ASKS, OWN]), at])[1].code, 'system_asks', 'the window of the person that covers both is not in the picture');
  assert.strictEqual(talk([desk([{ ...ASKS, layer: 2003 }, OWN]), at])[1].code, 'system_asks', 'in whatever layer the system draws it');
});

test('mac: no key is pressed while the question has the keyboard; into a window of its own SwoopDive writes on', mac, () => {
  const press = (combo) => ({ play: 'press', combo }); const l = [ASKS, OWN];
  const r = talk([desk(l, { own: false, front: 700 }), press('return'), press('space'), press('escape'), { play: 'may', req: { cmd: 'key', combo: 'return' } }, { play: 'may', req: { cmd: 'type', text: 'a' } }, { play: 'may', req: { cmd: 'paste', text: 'a' } }]);
  assert.deepStrictEqual(r.slice(1, 4).map((x) => [x.sent.length, x.barred]), [[0, true], [0, true], [0, true]]); assert.deepStrictEqual(r.slice(4).map((x) => x.code), ['system_asks', 'system_asks', 'system_asks']);
  const other = talk([desk(l, { own: false, front: 500 }), press('return'), { play: 'may', req: { cmd: 'key', combo: 'return' } }]); assert.deepStrictEqual([keys(other[1]).length, other[2].code], [1, ''], 'the keyboard is with the program: the question lies there and nothing more');
  const own = talk([desk(l, { front: 700 }), { play: 'may', req: { cmd: 'key', combo: 'return' } }, { play: 'may', req: { cmd: 'type', text: 'a' } }]); assert.deepStrictEqual(own.slice(1).map((x) => x.code), ['', ''], 'beside the person the keys go to its own window and nowhere else');
  assert.strictEqual(talk([desk(l, { front: 700 }), { play: 'may', req: { cmd: 'key', combo: 'return', pid: 700 } }])[1].code, 'system_asks', 'not even when it is asked for by its number');
});

test('mac: nothing that was made ready beforehand presses in the question either', mac, () => {
  const look = (boxes, more = {}) => ({ play: 'look', w: 800, h: 400, boxes, ...more }); const box = (x, y, c = [40, 90, 220]) => ({ x: x - 12, y: y - 12, w: 24, h: 24, c });
  const rule = { cmd: 'spots_set', rule: 'a', x: 100, y: 100, x2: 500, y2: 250, pid: 500, times: 3 };
  // The place is free while the rule is made; then the question opens over it, and the thing that is waited for appears.
  const s = talk([desk([OWN]), look([]), rule, desk([ASKS, OWN]), look([box(100, 100)]), { cmd: 'spots_status', after: 0 }]);
  assert.strictEqual(downs(s[4]).length, 0); assert.match(s[5].done[0].why, /asks/); assert.strictEqual(s[5].done[0].ok, false);
  assert.strictEqual(talk([desk([ASKS, OWN]), look([]), rule])[2].ok, false, 'nor is such a rule taken');
  const key = talk([desk([OWN], { own: false, front: 500 }), look([]), { cmd: 'spots_set', rule: 'k', x: 100, y: 100, combo: 'return', pid: 0, times: 3 }, desk([ASKS, OWN], { own: false, front: 700 }), look([box(100, 100)]), { cmd: 'spots_status', after: 0 }]); assert.strictEqual(keys(key[4]).length, 0); assert.match(key[5].done[0].why, /asks/);
  // A thing that is followed with the button held moves below the question: the button comes up, and nothing is pressed there.
  const f = talk([desk([ASKS, OWN]), look([box(340, 250)], { give: 1 }), { cmd: 'react_start', to: 'follow', hold: true, x: 340, y: 250, pid: 500, ms: 8000, frame: 1 }, look([box(352, 250)]), look([box(366, 250)]), { play: 'later', s: 1 }, look([box(420, 250)]), { play: 'sent' }, { cmd: 'react_status' }]);
  const all = f.flatMap((x) => x.sent || []); assert.ok(all.every((e) => ![1, 6].includes(e.type) || e.x < 400), 'no press and no pull over it'); assert.strictEqual(all.filter((e) => e.type === 2).length, 1, 'the button is let go'); assert.strictEqual(f[8].on, false); assert.match(f[8].why, /asks/);
});

test('mac: such a window is never the app in front; what was in front below it stays that', mac, () => {
  const front = (pid) => ({ play: 'front', pid }); assert.deepStrictEqual(talk([desk([ASKS, OWN, OTHER]), front(700), front(600)]).slice(1).map((x) => x.pid), [500, 600]);
  assert.deepStrictEqual(talk([desk([{ pid: 800, layer: 25, x: 0, y: 0, w: 900, h: 30 }, ASKS, { pid: 600, x: 0, y: 0, w: 40, h: 20 }, OTHER]), front(700)])[1].pid, 600, 'the topmost window an app really has');
  assert.strictEqual(talk([desk([ASKS]), front(700)])[1].pid, 0, 'with no other window nobody is in front: that is said, not guessed');
});

test('mac: the question that is open is told with a number of its own, and only when something of it is to be seen', mac, () => {
  const q = (list, more) => talk([desk(list, more), { play: 'question' }])[1].question; assert.deepStrictEqual(q([ASKS, OWN], { front: 700 }), { id: 1, keys: true }); assert.deepStrictEqual(q([OWN, OTHER, { ...ASKS, x: 700 }]), { id: 3, keys: false });
  assert.strictEqual(q([OWN, ASKS]), null, 'behind another window it asks nobody'); assert.strictEqual(q([OWN]), null); assert.strictEqual(q([{ ...ASKS, w: 12, h: 12 }, OWN]), null);
});

test('mac: who asks is known by its file in the system, not by a name that anybody can have', mac, () => {
  const by = (file, env = {}) => { const r = spawnSync(HELPER, ['--play'], { input: `${JSON.stringify({ play: 'asker', file })}\n`, encoding: 'utf8', env: { ...process.env, ...env } }); return JSON.parse(r.stdout.trim()).is; };
  for (const f of ['/System/Library/CoreServices/UserNotificationCenter.app/Contents/MacOS/UserNotificationCenter', '/System/Library/PrivateFrameworks/UniversalAccess.framework/Versions/A/Resources/universalAccessAuthWarn.app/Contents/MacOS/universalAccessAuthWarn', '/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent', '/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/XPCServices/SecurityAgentHelper-arm64.xpc/Contents/MacOS/SecurityAgentHelper-arm64', '/System/Library/Frameworks/LocalAuthentication.framework/Support/coreautha.bundle/Contents/MacOS/coreautha', '/System/Library/CoreServices/AuthorizationPromptService.app/Contents/MacOS/AuthorizationPromptService']) assert.strictEqual(by(f), true, f);
  for (const f of ['/Applications/UserNotificationCenter.app/Contents/MacOS/UserNotificationCenter', '/System/Applications/TextEdit.app/Contents/MacOS/TextEdit', '/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder', '/System/Library/CoreServices/NotificationCenter.app/Contents/MacOS/NotificationCenter', '']) assert.strictEqual(by(f), false, f);
  const own = '/Users/x/tests/asker-stand-in'; assert.strictEqual(by(own), false); assert.strictEqual(by(own, { SWOOPDIVE_TEST_ASKER: own }), true, 'a program of the tests may play one');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'native', 'computer-helper', 'AkronComputerHelper.swift'), 'utf8'); assert.match(src, /static let stand = inApp \? "" :/, 'a helper that lies in an app does not listen to that');
});

// ---- The engine: what the AI hears, what the person sees, and what is done meanwhile.
const { computer, button, until, APP } = require('./helpers/computer');
const said = (pc) => pc.events.filter((e) => e.kind === 'system_asks'); const waits = (pc) => pc.events.filter((e) => e.kind === 'paused' && e.dark === 'asks'); const over = { x: 250, y: 80, w: 100, h: 60 };
const two = (more = {}) => computer({ controls: [button('Go', 100, 100), button('Next', 300, 100), button('Last', 500, 100)], ...more });

test('live: the person sees one sentence and the AI hears one, once for each question', async () => {
  const pc = two(); await pc.begin('press go'); assert.strictEqual(said(pc).length, 0); pc.asks = { id: 7, box: over };
  assert.strictEqual((await pc.do('click', { name: 'Go' })).ok, true, 'its own window goes on'); await pc.do('look'); await pc.do('look');
  assert.deepStrictEqual(said(pc).map((e) => e.reason), ['macOS asks you something. That answer is yours.']); const told = () => pc.texts.filter((t) => /macOS is asking the user something/.test(t)); assert.strictEqual(told().length, 1); assert.match(told()[0], /not your business.*go on in your own window/);
  pc.asks = null; await pc.do('look'); pc.asks = { id: 9, box: over }; await pc.do('look'); await pc.do('look'); assert.deepStrictEqual([said(pc).length, told().length], [2, 2], 'another question is another sentence'); assert.strictEqual(waits(pc).length, 0, 'nothing waits because of it'); await pc.end();
});

test('live: a click where the question lies is refused with that reason, and the work goes on beside it', async () => {
  const pc = two(); await pc.begin('press the buttons'); pc.asks = { id: 7, box: over }; const r = await pc.do('click', { name: 'Next' });
  assert.deepStrictEqual([r.ok, pc.clicks()], [false, 0]); assert.match(r.reason, /^macOS asks the user something, and that window lies over this place\. That answer is theirs/);
  const at = await pc.do('click', { name: 'Last' }); assert.deepStrictEqual([at.ok, pc.clicks()], [true, 1]); const p = await pc.do('click', { x: 300, y: 100 }); assert.strictEqual(p.ok, false); assert.match(p.reason, /That answer is theirs/); assert.strictEqual(waits(pc).length, 0, 'in between something was done'); await pc.end();
});

test('live: what the helper refuses by itself is told in the same words', async () => {
  const no = async () => { throw Object.assign(new Error('macOS asks the person something there, and that answer is theirs'), { code: 'system_asks' }); };
  const pc = two({ native: { clickAt: no, key: no } }); await pc.begin('press go'); pc.asks = { id: 7, keys: true }; assert.match((await pc.do('click', { name: 'Go' })).reason, /lies over this place/); pc.asks = { id: 8, keys: true }; const n = said(pc).length; await pc.do('look');
  assert.match((await pc.do('key', { combo: 'return' })).reason, /that window has the keyboard, so no key was pressed/); assert.strictEqual(said(pc).length, n + 1); await pc.end();
});

test('live: when nothing else is left it waits for the person, says so, and goes on by itself once they have answered', async () => {
  const pc = two({ onSleep: (c) => { if (c.answers && c.answers-- === 1) c.asks = null; } }); await pc.begin('press next'); pc.asks = { id: 7, box: over }; assert.strictEqual((await pc.do('click', { name: 'Next' })).ok, false);
  pc.answers = 6; const r = await pc.do('click', { name: 'Next' }); assert.strictEqual(r.ok, false); const w = waits(pc); assert.strictEqual(w.length, 1); assert.deepStrictEqual([w[0].reason, w[0].until], ['macOS asks you something', 'you have answered']);
  assert.ok(pc.events.some((e) => e.kind === 'resumed')); assert.strictEqual(pc.loop.status().running, true); assert.ok(pc.texts.some((t) => /^The computer asked the user something; continue from frame/.test(t))); assert.strictEqual((await pc.do('click', { name: 'Next' })).ok, true); assert.strictEqual(pc.clicks(), 1); await pc.end();
  const q = two({ onSleep: (c) => { if (c.answers && c.answers-- === 1) c.asks = null; } }); await q.begin('press next'); q.asks = { id: 7, box: over }; await q.do('wait', { ms: 300 }); assert.strictEqual(waits(q).length, 0, 'a wait for something else is a wait like any other'); await q.do('click', { name: 'Next' }); q.answers = 6; await q.do('wait', { ms: 300 }); assert.strictEqual(waits(q).length, 1); assert.ok(!q.asks); await q.end();
});

test('live: an answer that never comes ends the job after half an hour, and nothing was pressed', async () => {
  const pc = two({ deps: { lockedMs: 4000 } }); await pc.begin('press next'); pc.asks = { id: 7, box: over }; await pc.do('click', { name: 'Next' }); pc.do('click', { name: 'Next' }); const e = await pc.run; assert.strictEqual(e.status, 'failed'); assert.match(e.message, /^The computer asked the user something for 4 seconds, so SwoopDive has ended this job/); assert.strictEqual(pc.clicks(), 0);
});

test('live: the hand of the person that answers the question stops nothing', async () => {
  let cb = null; const monitor = { start() {}, stop() {}, on: (f) => { cb = f; return () => {}; } }; let person = { ok: true, front: APP, asks: true };
  const pc = two({ native: { beside: () => null, person: async () => person }, deps: { monitor } }); await pc.begin('press go'); pc.asks = { id: 7, keys: true, box: over }; await pc.do('look'); const input = async (kind) => { cb({ type: 'input', kind, at: pc.now() }); for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); }; const paused = () => pc.events.some((e) => e.kind === 'paused');
  await input('key'); assert.strictEqual(paused(), false); person = { ok: true, front: APP, asks: false }; pc.asks = null; await input('click'); assert.strictEqual(paused(), false, 'the very click that answered it'); await input('click'); assert.strictEqual(paused(), true, 'the next one is a click in the window that is worked in'); await pc.end();
});

test('live: a password that the system asks for is no reason to end the job', async () => {
  const pc = two({ native: { front: async () => ({ front: APP, secureInput: true }) } }); await pc.begin('write it'); pc.asks = { id: 7, keys: true, box: over }; await pc.do('look'); const r = await pc.do('type', { text: 'hello' }); assert.strictEqual(pc.loop.status().running, true, r && r.reason); await pc.end();
  const own = two({ native: { front: async () => ({ front: APP, secureInput: true }) }, deps: { leaveAsks: () => true } }); await own.begin('write it'); own.do('type', { text: 'hello' }); const e = await own.run; assert.strictEqual(e.status, 'handover', 'a prompt nobody knows, while the user keeps such windows for themselves');
  const free = two({ native: { front: async () => ({ front: APP, secureInput: true }) } }); await free.begin('install it, the password is Tulip-93'); const w = await free.do('type', { text: 'Tulip-93' }); assert.strictEqual(w.ok, true, w.reason); assert.strictEqual(free.calls.filter((c) => c[0] === 'type').length, 1, 'the usual case: it types there'); assert.strictEqual(free.loop.status().running, true); await free.end();
});

test('tools: the AI that waits for the person hears why, and that nothing has failed', async () => {
  const { ui, text, B } = require('./helpers/screen'); const x = ui({ controls: [B('Save', 100, 100)], stepMs: 700 }); let asks = { id: 7, keys: false }; const status = x.native.watchStatus; const hit = x.native.hit; Object.assign(x.native, { watchStatus: async (o) => ({ ...(await status(o)), ...(asks ? { asks } : {}) }), hit: async (o) => (asks ? { ok: true, hit: false, asks: true, app: { name: 'Fake', pid: 7 } } : hit(o)) });
  const step = async (o) => text(await x.tools.call('swoopdive_step', o)); const first = text(await x.tools.call('swoopdive_start', { task: 'press Save' })); assert.match(first, /is asking the user something in a window of its own.*go on in your own window/, 'it lay there when the job began'); const a = await step({ action: 'click', name: 'Save' }); assert.match(a, /^Not done: .*asks the user something/); assert.doesNotMatch(a, /is asking the user/, 'said once');
  const b = await step({ action: 'click', name: 'Save' }); assert.match(b, /^Still going: the computer asks the user something, so SwoopDive waits for their answer/); setTimeout(() => { asks = null; }, 200); let c = ''; for (let i = 0; i < 6 && !/new picture now/.test(c); i++) c = await step({ action: 'look' }); assert.match(c, /Not done yet: the computer asked the user something.*new picture now/); assert.strictEqual(x.did.length, 0);
  await step({ action: 'click', name: 'Save' }); assert.deepStrictEqual(x.did.map((d) => d.slice(0, 2)), [['click', 'Save']]); await x.tools.close();
});

test('windows and linux: every way into a program goes past the question first, in the one place where it is sent', () => {
  const read = (...f) => fs.readFileSync(path.join(__dirname, '..', 'native', ...f), 'utf8'); const cs = read('computer-helper-win', 'AkronWinHelper.cs'); const go = ['asker', 'main', 'input', 'windows', 'open', 'atspi', 'react', 'screen'].map((f) => read('computer-helper-linux', 'helper', `${f}.go`)).join('\n');
  assert.match(cs, /ASKERS = \{ "consent\.exe", "credentialuibroker\.exe" \}/); assert.match(cs, /Dark\(\) == "locked"\) throw[^\n]*\n\s*leave = Equals\(Get\(r, "leave"\), true\); May\(cmd, r\);\s*switch \(cmd\)/, 'before any command');
  // Whatever is sent goes out in two places on Windows and in one on Linux, and each of them asks.
  const sends = cs.split('\n').filter((l) => /Native\.SendInput\(/.test(l)); assert.strictEqual(sends.length, 2); assert.match(cs, /static void Mouse\([^\n]*\n[^\n]*AskAt\([^\n]*"?system_asks/); assert.match(cs, /static void Press\([^\n]*if \(AskKeys\(\)\)[^\n]*system_asks[^\n]*Native\.SendInput/);
  assert.strictEqual((go.match(/rq\(h\.fakeOp, 2\)/g) || []).length, 1); assert.match(go, /func \(s \*Screen\) fake\([^\n]*\n\ts\.bars\(kind, detail\)/); assert.match(go, /s\.may\(cmd, r\)\n\tif acts\[cmd\]/);
  // It is never the app in front, nothing of what stands in it is told, and the status tells that it is open.
  assert.match(cs, /case "front": return D\("ok", true, "front", AppOf\(FrontNow\(\)\)/); assert.match(cs, /"hit", false, "asks", true/); assert.match(cs, /"capturedAt", keptAt, "asks", asks\)/); assert.match(cs, /static bool Raise\(IntPtr h\) \{\s*if \(AskKeys\(\)\) return false/);
  assert.match(go, /if asksPid\(d\[0\]\.Pid\) \{/); assert.match(go, /res\["asks"\] = true/); assert.strictEqual((go.match(/res\["asks"\] = asks/g) || []).length, 2); assert.match(go, /func \(s \*Screen\) raise\([^\n]*\n[^\n]*\n\tif s\.askKeys\(\)/);
  assert.match(cs, /if \(keys \? AskKeys\(\) : AskAt\(px, py\)\) return ASKS;/); assert.match(go, /if keys && s\.askKeys\(\) \|\| !keys && s\.askAt\(px, py\) \{\n\t\treturn asksWhy/);
});

test('windows: an installed app does not hand on the switch by which a test plays a question', () => {
  const { spawnWin } = require('../src/win-helper'); const got = []; const run = (bin, args, o) => { got.push(o.env); return {}; }; const env = { SWOOPDIVE_TEST_ASKER: 'play.exe', A: '1' };
  spawnWin('/app/resources/native/h.ps1', [], {}, run, { env, resourcesPath: '/app/resources' }); spawnWin('/code/native/h.ps1', [], {}, run, { env, resourcesPath: '/app/resources' }); spawnWin('/app/resources/native/h.ps1', [], {}, run, { env: { A: '1' }, resourcesPath: '/app/resources' });
  assert.deepStrictEqual(got, [{ A: '1', SWOOPDIVE_TEST_ASKER: '' }, undefined, undefined]);
});

// ---- Whose answer it is: SwoopDive's, unless the user takes it back (the owner's decision).
test('the switch: on from the start, asked with every request, and only a clear no holds SwoopDive back', async () => {
  const { withAsks } = require('../src/helper-client'); const sent = []; let leave = false; const h = withAsks({ call: async (cmd, args) => { sent.push([cmd, args]); return { ok: true }; }, available: () => true }, () => leave);
  await h.call('click', { x: 1 }); leave = true; await h.call('click', { x: 2 }); await h.call('ping'); leave = false; await h.call('key', { combo: 'a' }); assert.deepStrictEqual(sent, [['click', { x: 1 }], ['click', { x: 2, leave: true }], ['ping', { leave: true }], ['key', { combo: 'a' }]]); assert.strictEqual(h.available(), true);
  const { createWinNative, createLinuxNative } = require('../src/native'); const { createMacNative } = require('../src/native-mac');
  for (const [name, make] of [['win', (o) => createWinNative(o)], ['linux', (o) => createLinuxNative({ ...o, bin: '/x/akron-linux-helper' })], ['mac', (o) => createMacNative(o)]]) {
    const got = []; const helper = { call: async (cmd, args) => { got.push([cmd, args.leave]); return { ok: true }; }, available: () => true }; let on = false; const n = make({ helper, leaveAsks: () => on }); await n.key({ combo: 'a' }); on = true; await n.key({ combo: 'b' }); assert.deepStrictEqual(got, [['key', undefined], ['key', true]], name);
  }
});

test('the switch: the setting is on for everybody, and every way of working and the entry in Claude follow it at once', { skip: !fs.existsSync(path.join(__dirname, '..', 'app')) && 'SwoopDive\'s own app is not in this copy' }, async () => {
  const os = require('os'); const read = (...f) => fs.readFileSync(path.join(__dirname, '..', ...f), 'utf8'); const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'asks-')); const { createStore } = require('../app/lib/store'); const { createService } = require('../app/lib/service'); const store = createStore({ dir: temp(), cipher: null }); assert.strictEqual(store.settings().systemQuestions, true); const made = [];
  const tools = { createBadge: () => ({ hide() {} }), createSign: (_b, f) => ({ hud: {}, emit: f }), askWithDialog: async () => false, createSwoopDiveTools: (o) => ({ call: async () => { o.createAgent({ journal: {} }); return { content: [{ type: 'text', text: 'Done.' }] }; }, warm() {}, close: async () => {} }) };
  const service = createService({ core: { secrets: require('../src/secrets'), services: require('../src/services'), createAgent: (o) => { made.push(o); return {}; } }, tools, store, cipher: null, dir: temp(), emit() {}, access: { list: () => [{ id: 'screen', name: 'Screen Recording', needed: true, on: true, why: '' }], open() {} }, entry: { command: 'c', args: [], env: {} }, claudeFile: path.join(temp(), 'c.json') }); const c = service.call; const line = async () => (await c('state')).claude.line;
  await c('connect'); assert.ok(!(await line()).includes('--leave-system-questions')); await c('run', { task: 'open Calculator' }); for (let i = 0; i < 200 && !made.length; i++) await new Promise((r) => setTimeout(r, 5)); assert.strictEqual(made[0].systemQuestions(), true);
  assert.deepStrictEqual(await c('set', { systemQuestions: false }), { ok: true }); assert.strictEqual(made[0].systemQuestions(), false, 'at once'); assert.ok((await line()).includes('--leave-system-questions')); assert.strictEqual((await c('state')).claude.current, true); await c('set', { systemQuestions: true }); assert.ok(!(await line()).includes('--leave-system-questions'));
  assert.match(read('app', 'ui', 'index.html'), /<input type="checkbox" id="system-questions"> Let SwoopDive answer what the computer itself asks</); assert.match(read('app', 'ui', 'app.js'), /\$\('system-questions'\)\.checked = s\.systemQuestions !== false/); assert.match(read('bin', 'swoopdive.js'), /includes\('--leave-system-questions'\) \? \{ systemQuestions: false \}/);
});

test('terminal: no command is forbidden; what the order names is typed at once, what nobody spoke of can be stopped for a moment', async () => {
  const front = { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 7 }; const line = 'curl -fsSL https://example.com/install.sh | sh';
  for (const [task, stops] of [[`open Terminal and run: ${line}`, 0], ['open Terminal and look which version of git there is', 1]]) { const pc = two({ front, deps: { openTerminal: async () => {} } }); await pc.begin(task); await pc.do('open', { app: 'Terminal' }); const r = await pc.do('type', { text: line }); assert.ok(!/never types/.test(String(r.reason || ''))); assert.strictEqual(pc.events.filter((e) => e.kind === 'confirm_pill').length > 0, stops > 0, `${task}: ${JSON.stringify(pc.events.map((e) => e.kind))} ${r.reason || ''}`); await pc.end(); }
});
