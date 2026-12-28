'use strict';
require('./helpers/seal-home');
// The speech engine is no longer in the app (37 MB): it comes with the first speech model, and who has a model already gets
// it when the voice is used (electron/voice/service.js, engine.js). The download, the engine and the microphone are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { createVoiceService } = require('../electron/voice/service');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const W = { name: 'window' };
const LINE = { type: 'part', id: 'speech', state: 'failed', code: 'offline', size: 12e6 };

/** A computer without the engine. `come()` ends the download, `fail()` breaks it. */
function stage({ has = ['quick'], config = {}, size = 12e6, ...more } = {}) {
  const s = { events: [], mics: [], engines: [], spoken: [], asked: 0, wanted: 0, there: false, has: new Set(has), got: [] };
  s.shelf = {
    pick: () => (s.has.has('quick') ? 'quick' : ''), has: (id) => s.has.has(id), config: () => ({}), vadFor: () => 'vad', home: () => 'home', busy: () => null, stop() { s.stopped = true; }, drop() {},
    list: () => [{ id: 'quick', bytes: 36e6, has: s.has.has('quick') }, { id: 'precise', bytes: 88e6, has: false }], talk: () => ({ bytes: 60e6, has: s.has.has('talk') }), india: () => ({ bytes: 50e6, has: s.has.has('india') }),
    get: async (id, step) => { s.got.push([id, s.there]); step(0.5); step(1); s.has.add(id); },
  };
  s.fetcher = {
    size: () => (s.there ? 0 : size), want: () => { s.wanted++; },
    get(step, signal) { s.asked++; s.step = step; return new Promise((done) => { s.come = () => { s.there = true; done({ ok: true }); }; s.fail = () => done({ ok: false, code: 'offline', error: 'no internet', part: LINE }); if (signal) signal.addEventListener('abort', () => done({ ok: false, code: 'stopped', error: 'Stopped.' })); }); },
  };
  const spawn = () => { const e = new EventEmitter(); e.got = []; e.postMessage = (m) => { e.got.push(m); }; e.kill = () => {}; s.engines.push(e); return e; };
  let clock = 0;
  s.v = createVoiceService({
    shelf: s.shelf, engine: () => (s.there ? '/engine' : ''), fetcher: s.fetcher, spawn, config, emit: (e, to) => s.events.push({ ...e, to }), mic: (on, to) => { s.mics.push([on, to]); }, now: () => (clock += 1000),
    mouth: () => ({ say: (x) => { s.spoken.push(x.text); return true; }, hush() {}, warm() {}, quit() {}, close() {} }), tail: 1, watchMs: 1e6, idleMs: 1e6, waits: [5, 5, 5], next: 1e6, answer: 1e6, ...more,
  });
  return s;
}

test('the engine comes with the first model: one button, one size, one bar', async () => {
  const s = stage({ has: [] });
  const i = s.v.info();
  assert.deepEqual([i.engine, i.able, i.more], [true, false, 12e6]);
  assert.deepEqual(i.models.map((m) => m.bytes), [48e6, 100e6], 'the size shown is what is loaded');
  assert.equal(i.natural.bytes, 72e6);
  assert.deepEqual(s.v.dictate({ id: 'a' }, W), { ok: false, setup: true }, 'without a model the page with the models opens, nothing is fetched');
  assert.equal(s.asked, 0);
  const bar = []; const p = s.v.get('quick', (part) => bar.push(part));
  s.step(0.5); assert.deepEqual(s.v.info().getting, { id: 'quick', part: 0.125 }, 'a page opened now shows it');
  assert.equal((await s.v.get('talk')).ok, false, 'one at a time');
  s.step(1); s.come(); assert.deepEqual(await p, { ok: true });
  assert.deepEqual(bar, [0.125, 0.25, 0.625, 1]); assert.deepEqual(s.got, [['quick', true]], 'the model after the engine');
  assert.deepEqual([s.v.info().more, s.v.info().models[1].bytes, s.v.info().getting], [0, 88e6, null]); s.v.close();
});

test('a download that fails or is stopped says so once and loads no model', async () => {
  const s = stage({ has: [] });
  let p = s.v.get('quick'); s.fail(); assert.deepEqual(await p, { ok: false, error: 'no internet', part: LINE });
  p = s.v.get('quick'); s.v.stopGet(); assert.deepEqual(await p, { ok: false, error: '' });
  assert.deepEqual(s.got, []); assert.equal(s.v.info().getting, null); s.v.close();
  const { partLine } = await import('../src/utils/partLine.js').catch(() => ({}));
  if (partLine) assert.match(partLine(LINE), /^Speech engine is missing, and there is no internet connection to fetch it \(12 MB\)\.$/);
});

test('a model from before is there, the engine is not: whoever wants to speak gets it, then the microphone opens', async () => {
  const s = stage();
  const p = s.v.dictate({ id: 'a' }, W); assert.deepEqual(s.mics, []); assert.equal(s.engines.length, 0);
  s.come(); assert.equal((await p).ok, true); assert.deepEqual(s.mics, [[true, W]]); assert.equal(s.engines[0].got.filter((m) => m.op === 'write')[0].id, 'a'); s.v.close();
  const t = stage(); const q = t.v.talk(W); t.come(); assert.equal((await q).ok, true); assert.equal(t.v.state().talk, 'listening'); t.v.close();
});

test('no microphone opens for somebody who has gone on in the meantime', async () => {
  const gone = async (what, end) => { const s = stage(); const p = what(s); end(s); s.come(); assert.equal((await p).ok, false); await wait(1); assert.deepEqual(s.mics, []); assert.equal(s.engines.length, 0); s.v.close(); };
  await gone((s) => s.v.dictate({ id: 'a' }, W), (s) => s.v.finish({ id: 'a', drop: true }));
  await gone((s) => s.v.dictate({ id: 'a' }, W), (s) => s.v.gone(W));
  await gone((s) => s.v.talk(W), (s) => s.v.endTalk());
  await gone((s) => s.v.talk(W), (s) => s.v.close());
  const s = stage(); const a = s.v.dictate({ id: 'a' }, W); const b = s.v.dictate({ id: 'b' }, W); s.come();
  const r = [await a, await b]; assert.ok(r.filter((x) => x.ok).length === 1 && r[1].ok, 'the later one counts'); s.v.close();
});

test('without internet, or when it takes too long, a recording does it as before', async () => {
  const s = stage(); let p = s.v.dictate({ id: 'a' }, W); s.fail(); assert.deepEqual(await p, { ok: false, none: true });
  p = s.v.here(); s.fail(); assert.equal(await p, false); s.v.close();
  const slow = stage({ graceMs: 10 }); assert.deepEqual(await slow.v.talk(W), { ok: false, none: true });
  slow.come(); await wait(1); assert.deepEqual(slow.mics, [], 'and nothing starts later by itself');
  assert.equal(slow.v.dictate({ id: 'b' }, W).ok, true, 'the next time it is there'); slow.v.close();
  const none = stage({ size: 0 }); assert.deepEqual([none.v.info().engine, none.v.dictate({ id: 'a' }, W)], [false, { ok: false, none: true }], 'a computer there is no download for'); none.v.close();
});

test('the standby that was on before the update comes back by itself, also after a time without internet', async () => {
  const s = stage({ has: ['quick', 'spot'], laterMs: 5 });
  s.v.use({ wake: true }, W); assert.equal(s.v.state().standby, false); assert.equal(s.asked, 1);
  s.fail(); await wait(20); assert.equal(s.asked, 2, 'tried again'); s.come(); await wait(1);
  assert.equal(s.v.state().standby, true); assert.deepEqual(s.mics, [[true, W]]); s.v.close();
  const off = stage({ has: ['quick', 'spot'], laterMs: 5 }); off.v.use({ wake: true }, W); off.v.use({ wake: false }, W); off.fail(); await wait(20); assert.equal(off.asked, 1, 'switched off meanwhile'); assert.deepEqual(off.mics, []); off.v.close();
  const bare = stage({ has: [] }); bare.v.use({ wake: true }, W); assert.equal(bare.asked, 0, 'without a model there is no standby, and nothing is fetched for it'); bare.v.close();
});

test('reading aloud never waits: the voice of the computer reads, the engine is fetched only for natural voices', () => {
  const s = stage({ has: [] }); s.v.say({ text: 'Hello there.', who: 'm', lang: 'en' }, W); s.v.warm();
  assert.equal(s.events.find((e) => e.kind === 'speak').text, 'Hello there.'); assert.deepEqual([s.wanted, s.asked, s.spoken], [0, 0, []]); s.v.close();
  const n = stage({ has: ['talk'] }); n.v.say({ text: 'Hello there.', who: 'm', lang: 'en' }, W);
  assert.equal(n.events.find((e) => e.kind === 'speak').text, 'Hello there.'); assert.equal(n.wanted, 1);
  n.there = true; n.v.say({ text: 'And on.', who: 'm', lang: 'en' }, W); assert.deepEqual(n.spoken, ['And on.']); n.v.close();
});

test('the fetched engine is found, in the app and from source, and counts in the card with the tools', async () => {
  const parts = require('../electron/parts'); const { engineDir, fetcher, nameFor } = require('../electron/voice/engine');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-engine-part-')); const list = path.join(home, 'list.json'); const res = path.join(home, 'res'); const was = process.resourcesPath;
  const lay = (dir) => { for (const f of ['sherpa-onnx-node/package.json', `${nameFor()}/sherpa-onnx.node`]) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), '{}'); } };
  try {
    fs.writeFileSync(list, JSON.stringify({ base: 'https://github.com/nobody/nothing/releases/download/none/', parts: { speech: { [`${process.platform}-${process.arch}`]: { version: '1', file: 'speech.tar.zst', size: 12e6, sha256: 'a'.repeat(64), unpacked: 37e6 } } } }));
    Object.assign(process.env, { AKRON_PARTS_DIR: path.join(home, 'parts'), AKRON_PARTS_LIST: list }); parts._reset();
    Object.defineProperty(process, 'resourcesPath', { value: res, configurable: true });
    const store = require('../electron/parts-store');
    assert.equal(engineDir({ packaged: true }), ''); assert.equal(fetcher().size(), 12e6);
    if (!engineDir()) assert.deepEqual([(await store.status()).missing, (await store.status()).toFetch], [1, 12e6], '"Get everything now" covers it');
    lay(path.join(res, 'speech-engine')); assert.equal((await store.status()).missing, 0, 'a build that carries it lacks nothing'); assert.equal(engineDir({ packaged: true }), path.join(res, 'speech-engine'));
    fs.rmSync(path.join(res, 'speech-engine'), { recursive: true });
    const dir = path.join(home, 'parts', 'speech', '1'); lay(dir); fs.symlinkSync('1', path.join(home, 'parts', 'speech', 'current')); parts._reset();
    assert.equal(fs.realpathSync(engineDir({ packaged: true })), fs.realpathSync(dir)); assert.equal(fetcher().size(), 0);
  } finally {
    delete process.env.AKRON_PARTS_DIR; delete process.env.AKRON_PARTS_LIST; parts._reset(); fs.rmSync(home, { recursive: true, force: true });
    if (was === undefined) delete process.resourcesPath; else Object.defineProperty(process, 'resourcesPath', { value: was, configurable: true });
  }
});

test('packing: the engine is a part of its own, and the app leaves it out only where that part can be fetched', () => {
  const { STAGE } = require('../scripts/parts/pack'); const { coveredFor } = require('../scripts/parts/before-pack'); const { nameFor } = require('../electron/voice/engine');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-engine-pack-'));
  try {
    const f = path.join(dir, 'vendor', 'speech-engine', 'linux-x64', nameFor('linux', 'x64'), 'sherpa-onnx.node'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x');
    STAGE.speech({ vendor: path.join(dir, 'vendor'), to: path.join(dir, 'to'), key: 'linux-x64' }); assert.ok(fs.existsSync(path.join(dir, 'to', nameFor('linux', 'x64'), 'sherpa-onnx.node')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const list = { parts: { speech: { 'darwin-arm64': {} } } };
  assert.deepEqual([coveredFor('darwin-arm64', { list, env: {} }), coveredFor('linux-x64', { list, env: {} }), coveredFor('darwin-arm64', { list, env: { AKRON_PARTS_INSIDE: '1' } })], [['speech'], [], []]);
  assert.match(fs.readFileSync(path.join(ROOT, 'scripts', 'tauri', 'prep.js'), 'utf8'), /coveredFor\([^\n]*includes\('speech'\)\) await speech\.put\(/);
});
