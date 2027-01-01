'use strict';
require('./helpers/seal-home');
// Voice in the app (electron/voice/): who listens and who speaks, and when. The speech engine, the voices and the
// microphone are stand-ins here: no sound is made and no microphone is opened.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const V = '../electron/voice/';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const quietly = { tail: 1, watchMs: 1e6, idleMs: 1e6, waits: [5, 5, 5], next: 1e6, answer: 1e6 };

function stage(config = {}, more = {}) {
  const { createVoiceService } = require(`${V}service`);
  const s = { events: [], mics: [], engines: [], said: [], hushed: 0, has: new Set(['quick', 'spot', 'talk']) };
  s.shelf = { pick: (chosen) => (s.has.has(chosen) ? chosen : s.has.has('quick') ? 'quick' : ''), has: (id) => s.has.has(id), config: () => ({}), vadFor: () => 'vad', home: () => 'home', list: () => [], talk: () => ({}), india: () => ({}), busy: () => null, stop() {}, drop() {}, get: async () => {} };
  const spawn = () => { const e = new EventEmitter(); e.got = []; e.postMessage = (m) => { e.got.push(m); }; e.kill = () => { e.dead = true; }; e.tell = (m) => e.emit('message', m); e.ops = () => e.got.filter((m) => m && m.op).map((m) => m.op); e.last = (op) => e.got.filter((m) => m && m.op === op).pop(); s.engines.push(e); return e; };
  s.v = createVoiceService({ shelf: s.shelf, engine: () => (more.none ? '' : '/engine'), spawn, emit: (e, to) => s.events.push({ ...e, to }), mic: (on, to) => { s.mics.push([on, to]); }, config, mouth: ({ emit }) => { s.sound = (last = true) => emit({ kind: 'sound', samples: new Float32Array(10), rate: 44100, last }); return { say: (x) => { s.said.push(x.text); return more.voiceless !== true; }, hush: () => { s.hushed++; }, warm() {}, quit() {}, close() {} }; }, ...quietly, ...more });
  s.e = () => s.engines[s.engines.length - 1]; s.kinds = () => s.events.filter((e) => e.kind !== 'state').map((e) => e.kind); s.of = (k) => s.events.filter((e) => e.kind === k).pop(); s.micOn = () => (s.mics.length ? s.mics[s.mics.length - 1][0] : false);
  return s;
}
const W = { name: 'window' }; const W2 = { name: 'other window' };
const spoken = (s) => s.v.spoken({ n: s.of('sound').n });

test('the app without voice: nothing of it is loaded, no process starts, no microphone opens', async () => {
  for (const k of Object.keys(require.cache)) if (/electron[\\/]voice[\\/]/.test(k)) delete require.cache[k];
  const calls = {}; const sent = []; const forked = [];
  require('../electron/ipc/ipc-voice').register({ ipcMain: { handle: (c, f) => { calls[c] = f; }, on: (c, f) => { calls[c] = f; } }, electron: { app: { on() {}, getPath: () => os.tmpdir() }, utilityProcess: { fork: (...a) => { forked.push(a); } } }, broadcast: (e) => sent.push(e) });
  const r = await calls['autobot:voice']({}, { op: 'use', wake: false, name: 'Akron' });
  assert.deepEqual(r, { ok: true, idle: true });
  for (const op of ['hush', 'spoken', 'next', 'endTalk', 'devices', 'micClosed']) assert.equal((await calls['autobot:voice']({}, { op })).ok, true, op);
  calls['autobot:voiceSound']({}, new Float32Array(512));
  assert.deepEqual(Object.keys(require.cache).filter((k) => /electron[\\/]voice[\\/]/.test(k)), []); assert.equal(forked.length, 0); assert.deepEqual(sent, []);
  assert.equal((await calls['autobot:voice']({ sender: { getURL: () => 'https://example.com/', send() {} }, senderFrame: { url: 'https://example.com/' } }, { op: 'use', wake: true })).ok, false, 'a web page may not turn it on');
  assert.equal((await calls['autobot:voice']({}, { op: 'constructor' })).ok, false);
});

test('voice typing: the microphone opens on request, the words come while they are spoken, and it closes at the end', async () => {
  const s = stage(); assert.equal(s.engines.length, 0); assert.deepEqual(s.mics, []);
  assert.equal(s.v.dictate({ id: 'a' }, W).ok, true); assert.deepEqual(s.mics, [[true, W]]); assert.equal(s.e().last('write').id, 'a');
  s.v.hear(new Float32Array(512), W); s.v.hear(new Float32Array(512), W2); assert.equal(s.e().got.filter((m) => m instanceof Float32Array).length, 1, 'only the window with the microphone is heard');
  s.e().tell({ kind: 'ready' }); s.e().tell({ kind: 'text', id: 'a', done: '', now: 'Please' }); assert.deepEqual([s.of('text').now, s.of('text').to], ['Please', W]);
  s.v.finish({ id: 'a' }); await wait(15); assert.equal(s.e().last('finish').id, 'a'); s.e().tell({ kind: 'final', id: 'a', text: 'Please write.' });
  assert.equal(s.of('final').text, 'Please write.'); assert.equal(s.micOn(), false); s.v.close();
});

test('no speech model: it says so and opens nothing; no engine in this app: the caller records by itself', () => {
  const s = stage(); s.has.clear(); assert.deepEqual(s.v.dictate({ id: 'a' }, W), { ok: false, setup: true }); assert.deepEqual(s.v.talk(W), { ok: false, setup: true }); assert.deepEqual(s.mics, []); s.v.close();
  const n = stage({}, { none: true }); assert.deepEqual(n.v.dictate({ id: 'a' }, W), { ok: false, none: true }); n.v.close();
});

test('the speech process ends in the middle: what was said is kept, and it goes on', () => {
  const s = stage(); s.v.dictate({ id: 'a' }, W); s.e().tell({ kind: 'ready' }); s.e().tell({ kind: 'text', id: 'a', done: 'One two.', now: 'Three' });
  s.e().emit('exit', 1); assert.equal(s.engines.length, 2); assert.equal(s.e().last('write').id, 'a'); assert.equal(s.micOn(), true);
  s.e().tell({ kind: 'text', id: 'a', done: '', now: 'four' }); assert.deepEqual([s.of('text').done, s.of('text').now], ['One two. Three', 'four']);
  s.e().tell({ kind: 'final', id: 'a', text: 'Four.' }); assert.equal(s.of('final').text, 'One two. Three Four.'); s.v.close();
});

test('an answer is read sentence by sentence; pressing stop silences all of it, also what is still written', async () => {
  const s = stage(); s.v.say({ text: 'First sentence.', who: 'r1' }, W); s.v.say({ text: 'Second one.', who: 'r1' }, W); assert.deepEqual(s.said, ['First sentence.', 'Second one.']); assert.deepEqual(s.mics, [], 'reading opens no microphone');
  s.sound(false); assert.equal(s.of('sound').to, W); s.v.hush(); assert.equal(s.of('hush').to, W); assert.equal(s.hushed, 1);
  assert.equal(s.v.say({ text: 'Third.', who: 'r1' }, W).muted, true); assert.equal(s.said.length, 2); assert.equal(s.v.say({ text: 'A new answer.', who: 'r2' }, W).muted, undefined); s.v.close();
});

test('the end of an answer is told when the last sound was played, not before', async () => {
  const s = stage(); s.v.say({ text: 'One.', who: 'r' }, W); s.sound(); const first = s.of('sound').n; s.v.over({ who: 'r' }); s.v.say({ text: 'Two.', who: 'r' }, W); s.sound();
  s.v.spoken({ n: first }); await wait(450); assert.equal(s.v.state().reading, 'r', 'the player was empty for a moment, but the next piece was on its way'); spoken(s); await wait(450); assert.equal(s.v.state().reading, ''); s.v.close();
});

test('who begins to type by voice is not talked over', () => {
  const s = stage(); s.v.say({ text: 'One.', who: 'r' }, W); s.v.dictate({ id: 'a' }, W); assert.equal(s.hushed, 1); assert.equal(s.v.say({ text: 'Two.', who: 'r2' }, W).muted, true); s.v.close();
});

test('a talk: it listens, hands over what was said, reads the answer and listens again', async () => {
  const s = stage(); s.v.talk(W); assert.equal(s.v.state().talk, 'listening'); assert.equal(s.micOn(), true); s.e().tell({ kind: 'ready' }); const id = s.e().last('write').id;
  s.e().tell({ kind: 'speech', id }); assert.equal(s.v.state().talk, 'hearing'); s.e().tell({ kind: 'final', id, text: 'What is new?' }); assert.equal(s.of('heard').text, 'What is new?'); assert.equal(s.v.state().talk, 'thinking');
  s.v.say({ text: 'Not much.', who: 'r' }, W); assert.equal(s.v.state().talk, 'speaking'); assert.equal(s.e().last('speaking').text.trim(), 'Not much.'); s.sound(); s.v.over({ who: 'r' }); spoken(s); await wait(450);
  assert.equal(s.v.state().talk, 'listening'); assert.equal(s.e().last('speaking').text, null); assert.equal(s.mics.length, 1, 'the microphone stayed open all the time');
  s.v.endTalk(); assert.equal(s.micOn(), false); assert.equal(s.v.state().talk, ''); s.v.close();
});

test('speaking over the answer: it falls silent, and what is said is the next message', () => {
  const s = stage(); s.v.talk(W); s.e().tell({ kind: 'ready' }); s.e().tell({ kind: 'final', id: s.e().last('write').id, text: 'Tell me a story.' }); s.v.say({ text: 'Once upon a time.', who: 'r' }, W); s.sound(false);
  s.e().tell({ kind: 'cut', text: 'no wait' }); assert.equal(s.hushed, 1); assert.equal(s.v.state().talk, 'hearing'); const id = s.e().last('adopt').id; s.v.over({ who: 'r' }); assert.equal(s.v.state().talk, 'hearing');
  s.e().tell({ kind: 'final', id, text: 'No, wait, a shorter one.' }); assert.equal(s.of('heard').text, 'No, wait, a shorter one.'); s.e().tell({ kind: 'nothing' }); s.v.close();
});

test('a goodbye ends every talk, thanks only one that was begun by the name, and a bare no is an answer', () => {
  const { ending } = require(`${V}call`);
  for (const t of ['Thank you, goodbye.', 'Danke, tschüss.', 'Tschüss!', 'Merci, au revoir.', 'Gracias, adiós.', 'धन्यवाद, अलविदा।', 'شكرا، مع السلامة', '再见。']) assert.equal(ending(t), 'bye', t);
  for (const t of ['Das war alles, danke.', 'धन्यवाद', 'ধন্যবাদ', 'Merci.', 'Nada más, gracias.', 'No, thank you.']) assert.equal(ending(t), 'thanks', t);
  for (const t of ['Thank you, now open the file.', 'No, the other one.', 'No.', 'Nein!', 'না', '', null]) assert.equal(ending(t), '', String(t));
  const s = stage(); s.v.talk(W); const say = (text) => { s.e().tell({ kind: 'final', id: s.e().last('write').id, text }); const h = s.of('heard'); s.v.next(); return h.bye; };
  assert.equal(say('Tell me a story.'), false); assert.equal(say('Thanks.'), false); assert.equal(say('Thank you, goodbye.'), true); s.v.close();
});

test('"stop" in a talk ends what is at work and is no message', () => {
  const s = stage(); s.v.talk(W); s.e().tell({ kind: 'final', id: s.e().last('write').id, text: 'Stop.' }); assert.equal(s.of('heard').stop, true); s.v.next(); assert.equal(s.v.state().talk, 'listening'); s.v.close();
});

test('the standby is off until it is turned on; then its name begins a talk, and silence never ends it', async () => {
  const s = stage({}, { next: 20 }); s.v.use({ wake: false }, W); assert.deepEqual(s.mics, []); assert.equal(s.engines.length, 0);
  s.v.use({ wake: true, name: 'Akron' }, W); assert.deepEqual(s.mics, [[true, W]]); assert.equal(s.e().last('wake').on, true); s.e().tell({ kind: 'ready' });
  s.e().tell({ kind: 'wake', id: 'w1' }); assert.equal(s.v.state().talk, 'hearing'); s.e().tell({ kind: 'final', id: 'w1', text: 'Hey Akron, what is new?' }); assert.equal(s.of('heard').text.toLowerCase(), 'what is new?');
  s.v.next(); assert.equal(s.v.state().talk, 'listening'); await wait(60); assert.equal(s.v.state().talk, '', 'nobody said more: the talk is over'); assert.equal(s.v.state().standby, true); assert.equal(s.micOn(), true, 'but it still waits for its name');
  s.v.use({ wake: false }, W); assert.equal(s.micOn(), false); s.v.close();
});

test('the standby comes back by itself: after a crash, an unplugged microphone, a sleep', async () => {
  const s = stage({}, {}); s.v.use({ wake: true }, W);
  for (let i = 0; i < 6; i++) { s.e().tell({ kind: 'ready' }); s.e().emit('exit', 1); await wait(20); assert.equal(s.e().dead, undefined); assert.equal(s.micOn(), true, `after crash ${i + 1}`); }
  for (let i = 0; i < 4; i++) { s.v.micFailed('The microphone was unplugged.', W); assert.equal(s.v.state().standby, true); await wait(20); assert.equal(s.micOn(), true, `after failure ${i + 1}`); }
  const n = s.mics.length; s.v.reopen(); assert.deepEqual(s.mics.slice(n), [[false, W], [true, W]]); s.v.close();
});

test('one listener at a time: the standby makes room for another part of the app and comes back', () => {
  const s = stage(); s.v.use({ wake: true }, W); assert.equal(s.micOn(), true); const other = { name: 'swoopdive panel' };
  assert.equal(s.v.ear(true, other).has, true); assert.equal(s.micOn(), false); assert.equal(s.of('ear').on, true);
  s.v.dictate({ id: 'a' }, W); assert.equal(s.of('ear').on, false, 'voice typing comes before it'); assert.equal(s.micOn(), true); s.e().tell({ kind: 'ready' }); s.v.finish({ id: 'a', drop: true }); assert.equal(s.of('ear').on, true); assert.equal(s.micOn(), false);
  s.v.ear(false, other); assert.equal(s.micOn(), true); s.v.close();
});

test('a window that is closed takes its microphone with it; the standby goes on in the next one', () => {
  const s = stage(); s.v.use({ wake: true }, W); s.v.gone(W, W2); assert.deepEqual(s.mics[s.mics.length - 1], [true, W2]); s.v.gone(W2, null); assert.equal(s.v.state().standby, false); assert.equal(s.v.state().mic, false);
  s.v.dictate({ id: 'a' }, W); s.v.gone(W); assert.equal(s.v.state().dictating, ''); assert.equal(s.v.state().mic, false); s.v.close();
});

// ---- writing down what is said, and noticing the user while an answer is read ----------------------------------------
const loud = (n) => new Float32Array(n * 512).fill(0.3); const still = (n) => new Float32Array(n * 512);
const ear = () => ({ accept: (s) => s[0] > 0.1, reset() {} });

test('writing: the last words may change, a breath fixes them, and the end holds everything', async () => {
  const { createWriter } = require(`${V}writer`); const got = []; let n = 0;
  const w = createWriter({ vad: ear(), write: async (s) => { n++; return s.length > 20000 ? 'one two three.' : 'one two'; }, emit: (m) => got.push(m) });
  w.hear(loud(20)); await wait(2); w.hear(loud(30)); await wait(2); assert.ok(got.some((m) => m.kind === 'text' && !m.done && m.now === 'one two')); w.hear(still(40)); await wait(5); assert.equal(got.filter((m) => m.kind === 'text').pop().done, 'one two three.');
  w.hear(loud(30)); await wait(2); await w.finish(); const end = got.pop(); assert.equal(end.kind, 'final'); assert.match(end.text, /^one two three\. one two/); assert.ok(n < 12);
});

test('writing in a talk ends by itself when the speaker has finished, not when nobody has spoken yet', async () => {
  const { createWriter } = require(`${V}writer`); const got = []; const w = createWriter({ vad: ear(), write: async () => 'hello', emit: (m) => got.push(m), endAfter: 1300 });
  w.hear(still(300)); await wait(2); assert.deepEqual(got, []); w.hear(loud(30)); await wait(2); for (let i = 0; i < 60; i++) { w.hear(still(1)); if (i % 10 === 0) await wait(1); } await wait(2);
  assert.equal(got.pop().text, 'hello'); assert.equal(w.over(), true);
});

test('a message that is clearly not finished waits longer, "stop" counts at once', async () => {
  const { createWriter } = require(`${V}writer`);
  const ends = async (text) => { let done = false; const w = createWriter({ vad: ear(), write: async () => text, emit: (m) => { if (m.kind === 'final') done = true; }, endAfter: 2000 }); w.hear(loud(30)); await wait(2); let n = 0; while (!done && n < 400) { w.hear(still(1)); n++; if (n % 5 === 0) await wait(1); } return (n * 512) / 16; };
  const whole = await ends('Write to Anna that I am late.'); const open = await ends('Write to Anna and'); const stop = await ends('Stop.');
  assert.ok(whole >= 2000 && whole < 2400, `a whole message: ${whole} ms`); assert.ok(open >= 3400 && open < 4000, `one that goes on: ${open} ms`); assert.ok(stop < 1300, `stop: ${stop} ms`);
});

test('while an answer is read, its own words out of the loudspeaker are not taken for the user', async () => {
  const { createCutIn, isUser } = require(`${V}cut-in`); const own = 'The function is ready and sorts the names.';
  assert.equal(isUser('function is ready and sort', own), false); assert.equal(isUser('wait please make it shorter', own), true); assert.equal(isUser('Stop!', own), true); assert.equal(isUser('Stop', 'Press stop to end it.'), false); assert.equal(isUser('hm', own), false);
  for (const [text, want] of [['the function is ready', 0], ['no please wait a moment', 1]]) { let cuts = 0; const c = createCutIn({ vad: ear(), write: async () => text, own: () => own, onUser: () => { cuts++; } }); for (let i = 0; i < 40 && !cuts; i++) { c.hear(loud(1)); if (i % 5 === 0) await wait(1); } await wait(3); assert.equal(cuts, want, text); }
});

// ---- files -------------------------------------------------------------------------------------------------------------
test('models of the SwoopDive app are read from there and never deleted', () => {
  const { createShelf, modelFor, MODELS, TALK } = require(`${V}shelf`); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-voice-')); const own = path.join(dir, 'own'); const other = path.join(dir, 'other');
  for (const [f, n] of Object.entries(TALK.files)) { const to = path.join(other, 'talk', ...f.split('/').slice(1)); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, ''); fs.truncateSync(to, n); }
  const s = createShelf({ dir: own, also: [other], fetch: () => assert.fail('nothing is fetched') }); assert.equal(s.has('talk'), true); assert.equal(s.mine('talk'), false); assert.ok(s.home('talk').startsWith(other)); assert.deepEqual([s.talk().has, s.talk().mine], [true, false]);
  s.drop('talk'); assert.equal(s.has('talk'), true); assert.equal(fs.existsSync(own), false); assert.equal(s.pick(''), '');
  assert.equal(modelFor(['de', 'en']), 'quick'); assert.equal(modelFor(['bn']), 'precise'); assert.equal(modelFor(['sw']), 'world');
  for (const m of [...Object.values(MODELS), TALK]) { assert.match(m.sha256, /^[0-9a-f]{64}$/); assert.match(`${m.host || 'https://github.com/'}`, /^https:\/\/github\.com\//); } fs.rmSync(dir, { recursive: true, force: true });
});

test('Bengali and its neighbours are read by a natural voice, the woman or the man that was chosen', async () => {
  const { createMouth, SPEAKS, needsIndia } = require(`${V}lib/mouth`); const { INDIA } = require(`${V}lib/models`); const { EventEmitter } = require('events');
  const made = []; const said = []; const has = new Set(['talk', 'india']); const settings = { talkVoice: 'F5', talkSpeed: 1, talkTone: 'natural', talks: 'always' };
  const spawn = () => { const e = new EventEmitter(); e.got = []; e.postMessage = (m) => { e.got.push(m); if (m.op === 'say') m.pieces.forEach((_, i) => e.emit('message', { kind: 'sound', id: m.id, samples: new Float32Array(10), rate: 22050, last: i === m.pieces.length - 1 })); }; e.kill = () => {}; made.push(e); return e; };
  const mouth = createMouth({ store: { settings: () => settings }, models: { has: (id) => has.has(id), config: (id) => ({ id }) }, spawn, emit: (e) => said.push(e) });
  assert.equal(mouth.say({ text: 'আমি ২৫টা পাতা বানিয়েছি। এখন দেখো।', lang: 'bn' }), true); const [load, first] = made[0].got; assert.equal(load.model.id, 'india'); assert.equal(first.lang, 'bn'); assert.equal(first.sid, 2); assert.ok(first.style && first.style.emotion_id >= 0);
  assert.doesNotMatch(first.pieces.join(' '), /[0-9০-৯]/, 'numbers are written as words'); assert.equal(said.filter((e) => e.kind === 'sound').length, first.pieces.length);
  settings.talkVoice = 'M5'; mouth.say({ text: 'কাজ শেষ হয়েছে।', lang: 'bn' }); assert.equal(made[0].got.at(-1).sid, 3); mouth.say({ text: 'The work is finished now.', lang: 'en' }); assert.equal(made[1].got[0].model.id, 'talk'); assert.equal(made[1].got[1].style, undefined);
  has.delete('india'); assert.equal(mouth.say({ text: 'কাজ শেষ হয়েছে।', lang: 'bn' }), false, 'without the part the voice of the computer reads'); mouth.close();
  assert.ok(SPEAKS.has('bn') && needsIndia('bn') && !needsIndia('hi') && !needsIndia('en')); assert.match(INDIA.sha256, /^[0-9a-f]{64}$/); assert.match(INDIA.host, /^https:\/\/github\.com\//); assert.match(INDIA.credit, /AI4Bharat.*CC BY 4\.0/);
});

test('the speech engine: a packaged app takes only the one that came with it', () => {
  const { engineDir, nameFor } = require(`${V}engine`); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-engine-'));
  const put = (d) => { for (const [n, f] of [['sherpa-onnx-node', 'package.json'], [nameFor('darwin', 'arm64'), 'sherpa-onnx.node']]) { fs.mkdirSync(path.join(d, n), { recursive: true }); fs.writeFileSync(path.join(d, n, f), '{}'); } return d; };
  const env = { AKRON_SPEECH_ENGINE: put(path.join(dir, 'elsewhere')) }; const at = { platform: 'darwin', arch: 'arm64', env, resources: path.join(dir, 'app') };
  assert.equal(engineDir({ ...at, packaged: false }), env.AKRON_SPEECH_ENGINE); assert.equal(engineDir({ ...at, packaged: true }), ''); put(path.join(dir, 'app', 'speech-engine')); assert.equal(engineDir({ ...at, packaged: true }), path.join(dir, 'app', 'speech-engine')); assert.equal(engineDir({ ...at, arch: 'x64', packaged: true }), '');
  assert.equal(nameFor('win32', 'x64'), 'sherpa-onnx-win-x64'); fs.rmSync(dir, { recursive: true, force: true });
});
