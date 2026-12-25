'use strict';
/** The picture of the screen ends by itself: a lock, a display that sleeps, the user's own stop, the permission. Nothing is done on a picture of before. */
require('./helpers/seal');
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path'); const { spawnSync } = require('child_process');
const { createWatcher } = require('../src/watch'); const { computer, button, until } = require('./helpers/computer'); const { ui, text, sleep, B } = require('./helpers/screen');
const root = path.join(__dirname, '..');

/** The helper's side of it: a stream that can end, and a screen that can be dark. */
function eyes({ windows = false } = {}) {
  const e = { on: false, ended: '', dark: '', id: 0, starts: [], stops: 0, asked: 0, refuse: '' };
  e.lock = (why = 'locked') => { e.dark = why; if (!windows) { e.ended = why; e.id = 0; } }; e.unlock = () => { e.dark = ''; if (windows) e.id++; };
  e.native = {
    watchStart: async (a) => { e.starts.push(a); if (e.dark && e.dark !== 'asleep') throw Object.assign(new Error('the screen is locked'), { code: 'locked' }); if (e.refuse) throw Object.assign(new Error(e.refuse), { code: 'capture' }); e.on = true; e.ended = ''; e.id = 100 * e.starts.length; return { ok: true, pointsWidth: 800, pointsHeight: 500 }; },
    watchStop: async () => { e.stops++; e.on = false; e.ended = ''; return { ok: true }; },
    watchStatus: async () => { e.asked++; const dead = windows ? !!e.dark : !!e.ended; return { ok: true, watching: e.on && (windows || !e.ended), ended: e.ended, dark: e.dark, frameId: dead || !e.on ? 0 : e.id, stillMs: 500, width: 800 }; },
    frame: async () => ({ ok: true, jpeg: 'T0xE', width: 800, height: 500, scale: 1, pointsWidth: 800, pointsHeight: 500, frameId: e.id }), ocr: async () => ({ ok: true, lines: [{ text: 'old words', x: 1, y: 1, w: 9, h: 9 }] }),
  };
  return e;
}
const over = (w) => { const said = []; w.onAway((why) => said.push(why)); return said; };

test('ends: a locked screen gives no picture, no words and no status, and a new stream begins when it is open again', async () => {
  const e = eyes(); const w = createWatcher({ native: e.native }); const said = over(w); await w.start({ fps: 4 }); assert.strictEqual((await w.status()).frameId, 100);
  e.lock(); assert.strictEqual(await w.status(), null); assert.strictEqual(w.away(), 'locked'); assert.strictEqual(await w.frame({}), null, 'the last picture is one of before'); assert.strictEqual(await w.words({}), null);
  for (let i = 0; i < 5; i++) await w.status(); assert.strictEqual(e.starts.length, 1, 'a locked screen has nothing to show: no start is tried');
  e.unlock(); const st = await w.status(); assert.strictEqual(st.frameId, 200); assert.strictEqual(w.away(), ''); assert.strictEqual((await w.frame({})).jpeg, 'T0xE'); assert.deepStrictEqual(e.starts[1], e.starts[0], 'the same part of the screen'); assert.deepStrictEqual(said, ['locked', '']); await w.stop();
});
test('ends: a lock that was over before anybody asked is noticed all the same', async () => {
  const e = eyes(); const w = createWatcher({ native: e.native }); const said = over(w); await w.start({}); e.lock(); e.unlock(); const st = await w.status(); assert.strictEqual(st.frameId, 200); assert.deepStrictEqual(said, ['locked', '']); await w.stop();
});
test('ends: a display that sleeps passes by itself', async () => {
  const e = eyes(); const w = createWatcher({ native: e.native }); const said = over(w); await w.start({}); e.lock('asleep'); assert.strictEqual(await w.status(), null); e.unlock(); assert.ok(await w.status()); assert.deepStrictEqual(said, ['asleep', '']); await w.stop();
});
test('ends: the sharing that the user has stopped is not started again', async () => {
  const e = eyes(); const w = createWatcher({ native: e.native }); const said = over(w); await w.start({}); e.ended = 'user'; for (let i = 0; i < 4; i++) assert.strictEqual(await w.status(), null); assert.strictEqual(w.away(), 'user'); assert.strictEqual(e.starts.length, 1); assert.deepStrictEqual(said, ['user']); await w.stop();
});
test('ends: a stop that turns out to be the lock is one', async () => {
  const e = eyes(); const w = createWatcher({ native: e.native }); const said = over(w); await w.start({}); e.ended = 'user'; setTimeout(() => e.lock(), 100); assert.strictEqual(await w.status(), null); assert.deepStrictEqual(said, ['locked']); e.unlock(); assert.ok(await w.status()); await w.stop();
});
test('ends: without the permission nothing is started, and it is told', async () => {
  const e = eyes(); const w = createWatcher({ native: e.native }); await w.start({}); e.ended = 'permission'; assert.strictEqual(await w.status(), null); assert.strictEqual(w.away(), 'permission'); assert.strictEqual(e.starts.length, 1); await w.stop();
  const f = eyes(); const v = createWatcher({ native: f.native }); await v.start({}); f.ended = 'system'; f.refuse = 'the capture was refused (-3801)'; assert.strictEqual(await v.status(), null); assert.strictEqual(v.away(), 'permission', 'taken away meanwhile'); await v.stop();
});
test('ends: a stream that broke off for another reason is started again, not without a rest', async () => {
  const e = eyes(); let t = 0; const w = createWatcher({ native: e.native, now: () => t }); await w.start({}); e.ended = 'system'; e.refuse = 'no'; for (let i = 0; i < 6; i++) assert.strictEqual(await w.status(), null); assert.strictEqual(w.away(), 'broken'); assert.strictEqual(e.starts.length, 2, 'one try'); t += 1100; e.refuse = ''; assert.ok(await w.status()); assert.strictEqual(w.away(), ''); await w.stop();
});
test('ends: on Windows the stream goes on behind the lock, and is as good as ended', async () => {
  const e = eyes({ windows: true }); const w = createWatcher({ native: e.native }); const said = over(w); await w.start({}); e.lock(); assert.strictEqual(await w.status(), null); assert.strictEqual(await w.frame({}), null); e.unlock(); assert.strictEqual((await w.status()).frameId, 101); assert.strictEqual(e.starts.length, 1); assert.deepStrictEqual(said, ['locked', '']); await w.stop();
});
test('ends: what the Windows helper waited for behind the lock is no effect of a click', async () => {
  const e = eyes({ windows: true }); e.native.settle = async () => ({ ok: true, settled: true, changed: true, waitedMs: 10, stillMs: 200, polls: 2, dark: e.dark, frameId: 0 }); const w = createWatcher({ native: e.native }); await w.start({}); const since = await w.status(); e.lock();
  const s = await w.settle({ since }); assert.strictEqual(s.settled, null); assert.strictEqual(s.changed, null); assert.strictEqual(w.away(), 'locked'); await w.stop();
});

/** The real loop on a made-up computer, with the real watcher on a stream that can end. */
function job(o = {}, deps = {}) {
  const e = eyes(); let pc = null; const watcher = createWatcher({ native: e.native, now: () => pc.now() });
  pc = computer({ controls: [button('Save', 100, 100), button('Send', 200, 100)], ...o, deps: { watcher, ...deps } }); return { e, pc };
}
test('ends: a click that was planned before the lock is not done, and the job goes on by itself after it', async () => {
  const { e, pc } = job(); await pc.begin('press Save'); const r0 = await pc.do('click', { x: 100, y: 100 }); assert.strictEqual(r0.ok, true); assert.strictEqual(pc.clicks(), 1);
  e.lock(); const going = pc.do('click', { x: 200, y: 100 }); await until(() => pc.events.some((x) => x.kind === 'paused')); const said = pc.events.find((x) => x.kind === 'paused'); assert.strictEqual(said.reason, 'the screen is locked'); assert.strictEqual(said.dark, 'locked'); assert.match(said.until, /unlocked/); assert.strictEqual(pc.clicks(), 1, 'nothing is clicked behind the lock'); assert.strictEqual(pc.loop.status().dark, 'the screen is locked');
  const before = pc.frames.length; await until(() => false, 60); assert.strictEqual(pc.frames.length, before, 'and no picture goes out'); e.unlock(); const r = await going; assert.strictEqual(r.ok, false); assert.match(r.reason, /screen (?:is|was) locked/); await until(() => pc.events.some((x) => x.kind === 'resumed') && pc.frames.length > before); assert.ok(pc.texts.some((t) => /^The screen was locked/.test(t)), JSON.stringify(pc.texts)); assert.ok(!pc.loop.status().dark);
  const r2 = await pc.do('click', { x: 200, y: 100 }); assert.strictEqual(r2.ok, true, r2.reason); assert.strictEqual(pc.clicks(), 2); await pc.end();
});
test('ends: a lock and its end between two steps: the click on the old picture is refused all the same', async () => {
  const { e, pc } = job(); await pc.begin('press Save'); e.lock(); e.unlock(); const r = await pc.do('click', { x: 100, y: 100 }); assert.strictEqual(r.ok, false); assert.match(r.reason, /locked|changed after/); assert.strictEqual(pc.clicks(), 0); const r2 = await pc.do('click', { x: 100, y: 100 }); assert.strictEqual(r2.ok, true, r2.reason); await pc.end();
});
test('ends: a screen that stays locked ends the job after a while, and says so', async () => {
  const { e, pc } = job({}, { lockedMs: 600000 }); await pc.begin('press Save'); e.lock(); pc.do('click', { x: 100, y: 100 }); const out = await pc.run; assert.strictEqual(out.status, 'failed'); assert.strictEqual(out.code, 'no_picture'); assert.match(out.message, /^The screen was locked for 10 minutes/); assert.strictEqual(pc.clicks(), 0);
});
test('ends: the user stops the sharing: the job ends with that, and nothing is started again', async () => {
  const { e, pc } = job(); await pc.begin('press Save'); e.ended = 'user'; pc.do('click', { x: 100, y: 100 }); const out = await pc.run; assert.strictEqual(out.status, 'stopped'); assert.match(out.message, /You stopped the sharing/); assert.strictEqual(e.starts.length, 1); assert.strictEqual(pc.clicks(), 0);
});
test('ends: the permission taken away in the middle is told as that', async () => {
  const { e, pc } = job(); await pc.begin('press Save'); e.ended = 'permission'; pc.do('click', { x: 100, y: 100 }); const out = await pc.run; assert.strictEqual(out.status, 'failed'); assert.strictEqual(out.code, 'no_permission'); assert.match(out.message, /Screen & System Audio Recording/); assert.strictEqual(pc.clicks(), 0);
});
test('ends: a job that begins on a locked screen says so at once', async () => {
  const { e, pc } = job(); e.lock(); const out = await pc.loop.run({ task: 'press Save', openSession: async () => { throw new Error('never asked'); } }); assert.strictEqual(out.status, 'failed'); assert.strictEqual(out.code, 'locked'); assert.match(out.message, /^The screen is locked, so SwoopDive cannot see/);
});
test('ends: the picture was to follow a window to another place just when the screen was locked', async () => {
  const { e, pc } = job(); await pc.begin('press Save'); pc.window = { x: 900, y: 0, w: 800, h: 500 }; const start = e.native.watchStart; e.native.watchStart = async (a) => { if (e.starts.length === 1) { e.native.watchStart = start; e.lock(); } return start(a); }; // a second screen
  const going = pc.do('look'); await until(() => pc.events.some((x) => x.kind === 'paused')); assert.ok(pc.loop.status().running); e.unlock(); await going; await until(() => pc.events.some((x) => x.kind === 'resumed')); const r = await pc.do('click', { x: 100, y: 100 }); assert.ok(pc.loop.status().running, r && r.reason); assert.ok(e.starts.length >= 3, 'the first, the one for the window, and the one after the lock'); await pc.end();
});
test('ends: the caller of the tools hears that the screen is locked, and goes on from the new picture', async () => {
  const e = eyes(); const x = ui({ controls: [B('Save', 100, 100), B('Send', 300, 100)], stepMs: 700 }); const pic = x.native.frame; Object.assign(x.native, { watchStart: e.native.watchStart, watchStop: e.native.watchStop, watchStatus: e.native.watchStatus, frame: async (o) => ({ ...(await pic(o)), frameId: e.id }) });
  await x.tools.call('swoopdive_start', { task: 'press Save' }); e.lock(); const a = text(await x.tools.call('swoopdive_step', { action: 'click', name: 'Save' })); assert.match(a, /^Still going: the screen is locked/); assert.strictEqual(x.did.length, 0);
  setTimeout(e.unlock, 300); let b = ''; for (let i = 0; i < 6 && !/new picture now/.test(b); i++) b = text(await x.tools.call('swoopdive_step', { action: 'look' })); assert.match(b, /Not done yet: the screen was locked.*new picture now/); assert.strictEqual(x.did.length, 0);
  await sleep(20); await x.tools.call('swoopdive_step', { action: 'click', name: 'Save' }); assert.deepStrictEqual(x.did.map((d) => d.slice(0, 2)), [['click', 'Save']]); await x.tools.close();
});

// The Mac helper itself, on made-up endings and pictures (`--play`): no screen is looked at.
const HELPER = path.join(root, 'build', 'computer-helper', 'akron-computer-helper'); const built = process.platform === 'darwin' && fs.existsSync(HELPER) && spawnSync(HELPER, ['--version'], { encoding: 'utf8' }).stdout.trim() >= '1.21.0';
const play = (list) => { const r = spawnSync(HELPER, ['--play'], { input: list.map((x) => JSON.stringify(x)).join('\n') + '\n', encoding: 'utf8', timeout: 60000 }); return r.stdout.trim().split('\n').map((l) => JSON.parse(l)); };
test('ends: the Mac helper names the reason macOS ended the stream', { skip: !built }, () => {
  const [stop, dark, asleep, tcc, gone, other] = play([{ play: 'end', code: -3817 }, { play: 'end', code: -3817, dark: 'locked' }, { play: 'end', code: -3815, dark: 'asleep' }, { play: 'end', code: -3801 }, { play: 'end', code: -3817 + 1, allowed: false }, { play: 'end', code: -3821 }]).map((r) => r.why);
  assert.deepStrictEqual([stop, dark, asleep, tcc, gone, other], ['user', 'locked', 'asleep', 'permission', 'permission', 'system']);
});
test('ends: after the end the Mac helper has no picture and no words of before', { skip: !built }, () => {
  const [, before, status, , pic, words, shapes, after] = play([{ play: 'picture', words: [{ text: 'Invoice 4711', x: 100, y: 200 }] }, { cmd: 'frame' }, { cmd: 'status' }, { play: 'over', why: 'locked' }, { cmd: 'frame' }, { cmd: 'words' }, { cmd: 'shapes' }, { cmd: 'status' }]);
  assert.ok(before.jpeg.length > 100); assert.strictEqual(status.frameId, 1); assert.deepStrictEqual([pic.code, words.code, shapes.code], ['no_frame', 'no_frame', 'no_frame']); assert.strictEqual(after.watching, false); assert.strictEqual(after.ended, 'locked'); assert.strictEqual(after.frameId, 0);
});
test('ends: both helpers say why there is no picture, and press nothing into a locked screen', () => {
  const mac = fs.readFileSync([path.join(root, 'native', 'computer-helper-mac'), path.join(root, '..', 'native', 'computer-helper')].map((d) => path.join(d, 'AkronComputerHelper.swift')).find((f) => fs.existsSync(f)), 'utf8'); assert.match(mac, /didStopWithError error: Error\) \{\s*let why = endReason\(/); assert.match(mac, /"watching": watchStream != nil && watch\.ended\.isEmpty, "ended": watch\.ended/); assert.match(mac, /HANDS\.contains\(cmd\)[^\n]*darkLately\(\) == "locked" \{ throw bad\("locked"/);
  const win = fs.readFileSync(path.join(root, 'native', 'computer-helper-win', 'AkronWinHelper.cs'), 'utf8'); assert.match(win, /string dark = Dark\(\); if \(dark\.Length > 0\)[^\n]*Blind\(/); assert.match(win, /if \(Array\.IndexOf\(HANDS, cmd\) >= 0 && Dark\(\) == "locked"\) throw new HelperError\("locked"/); assert.match(win, /"dark", watching \?/);
});
