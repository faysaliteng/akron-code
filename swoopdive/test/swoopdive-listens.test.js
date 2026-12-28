'use strict'; require('./helpers/seal');
require('./helpers/seal');
/** A whole job that listens along: the AI, the hands and the ear are made up; time is real, in small pieces. */
const test = require('node:test'); const assert = require('node:assert'); const { createChatDriver } = require('../src/chat-driver'); const { createLiveList } = require('../src/early');
const rest = (ms = 0) => new Promise((r) => setTimeout(r, ms)); const until = async (f, what = '') => { for (let i = 0; i < 400; i++) { if (f()) return; await rest(5); } assert.fail(`never: ${what}`); };

/** answers: what the AI writes, each a text or { text, slow }: ms before its first letter. steps: ms that a step takes, by its action. */
function made(answers, o = {}) {
  const x = { keys: {}, asked: [], done: [], events: [], cuts: 0, fired: [], ear: null, stops: 0, tells: null }; const enc = new TextEncoder();
  const fetchFn = async (u, q) => { const b = JSON.parse(q.body); x.asked.push(JSON.stringify(b.messages.slice(-1))); const a0 = typeof answers === 'function' ? answers(x.asked[x.asked.length - 1], x.asked.length) : answers[x.asked.length - 1]; const a = a0 || 'stop There is no more.'; const { text, slow = 0 } = typeof a === 'string' ? { text: a } : a;
    return new Response(new ReadableStream({ async start(c) { let off = false; if (q.signal) q.signal.addEventListener('abort', () => { off = true; try { c.error(q.signal.reason); } catch (_) {} }, { once: true }); await rest(slow); for (const p of text.match(/[\s\S]{1,9}/g) || ['']) { if (off) return; c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`)); await rest(1); } if (!off) c.close(); } }), { headers: { 'content-type': 'text/event-stream' } }); };
  let kept = null; let look = null; // a change that comes while nobody looks is there at the next look, as with the real screen, which is compared with what was told last
  let n = 0; let cutAt = 0; const shown = (said, more = {}) => ({ content: [{ type: 'text', text: said }], screen: `Screen ${++n}, all of it:\n"Next" button 5,5`, whole: true, rich: true, ...(o.pic ? { content: [{ type: 'text', text: said }, { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }] } : {}), ...(o.brings ? { brings: true } : {}), ...more }); const armed = x.armed = new Set();
  const begin = () => { const list = createLiveList({}); const did = (async () => { let k = 0; for (let i = 0; ; i++) { const s = await list.at(i); if (s === undefined) break; list.start(i); const t0 = Date.now(); if (s.action === 'wait') while (Date.now() - t0 < s.ms && cutAt < t0) await rest(3); else await rest(o.takes || 5); if (s.arm) { armed.add(s.arm); x.keys[s.arm] = s.combo || s.key || s.name; } else x.done.push(s.action === 'wait' ? `wait ${Date.now() - t0 >= s.ms ? 'all' : 'cut'}` : s.name || s.combo || s.text || s.action); k++; } return list.broken ? shown(`The call broke off while it was written. Its first ${k} steps were done, nothing after that. Go on from the screen as it is now.`, { isError: true }) : list.args.expect ? { content: [{ type: 'text', text: `Job ended (done): ${list.args.expect} [${k} actions, 1.0 s]` }] } : shown(`${k} steps done. Done.`); })(); return { push: list.push, begun: () => list.begun, past: (n) => Promise.race([list.past(n), did.then(() => false)]), end: (a) => { list.end(a); return did; }, drop: () => { list.drop(); return did; } }; };
  const tools = { call: async (name, a) => { if (name === 'swoopdive_finish') { return { content: [{ type: 'text', text: `Job ended (done): ${a.say || a.result} [1 actions, 1.0 s]` }] }; } return shown('Started.'); }, begin, moment: async () => '+ "Harbour" cell 40,60', ...(o.news ? { news: ({ ms }) => { let end = null; const done = new Promise((r) => { end = (v) => { if (look === mine) look = null; r(v); }; }); const mine = () => { if (kept == null) return; const text = kept; kept = null; end({ ...shown(''), screen: text, brings: true, whole: true }); }; look = mine; x.changes = (text) => { kept = text; if (look) look(); }; mine(); if (ms) setTimeout(() => end(null), ms).unref(); return { done, quiet: () => { end(null); return done; } }; } } : {}), fire: async (id) => { if (!armed.has(id)) return null; x.fired.push([id, Date.now()]); return { ok: true, ms: 1 }; }, cut: () => { x.cuts++; cutAt = Date.now(); } };
  x.said = (text, more = {}) => { x.ear.onSpeech(true); x.ear.onPartial({ text, pause: true, ...more }); x.ear.onPiece({ text, at: Date.now() }); x.ear.onSpeech(false); };
  const ears = o.deaf ? { able: () => false, start: async () => ({ ok: false, error: 'there is no speech model' }), stop: async () => {} } : { able: () => true, start: async (e) => { await rest(o.wakes || 0); x.ear = e; return { ok: true }; }, stop: async () => { x.stops++; } };
  x.tools = tools; const d = createChatDriver({ baseUrl: 'https://ai.example.org/v1', apiKey: 'svc_0123456789', model: 'm', tools: () => tools, fetchFn, retryMs: 1, hands: 'lines' }); x.run = (task) => d.run({ task, ears: o.none ? null : ears, ...(o.memory ? { memory: o.memory } : {}), onEvent: (e) => x.events.push(e) }); x.stop = () => d.stop(); return x;
}

/** How long other programs held this one up from now on: the time a short timer came too late, without what this program computed itself. */
function heldUp() {
  let last = Date.now(); let own = process.cpuUsage(); let late = 0;
  const look = () => { const now = Date.now(); const c = process.cpuUsage(own); late += Math.max(0, now - last - 5 - (c.user + c.system) / 1000); last = now; own = process.cpuUsage(); };
  const timer = setInterval(look, 5);
  return () => { look(); clearInterval(timer); return Math.round(late); };
}

test('a job listens: nothing is done before it hears; what is said reaches the AI with its time and what stood there; at the end it is deaf again', async () => {
  const x = made(['click Play\nlisten\n', 'click Harbour\nlisten\n', 'done Next | It is chosen.'], { wakes: 60 }); const run = x.run('Listen to the voice and choose the place it names'); await rest(30); assert.deepStrictEqual(x.done, []); await until(() => x.done.includes('Play'), 'play'); await rest(20); assert.strictEqual(x.asked.length, 1, 'nobody spoke, nobody is asked');
  x.said('Take the harbour.'); await until(() => x.asked.length === 2, 'asked'); assert.match(x.asked[0], /You hear this computer/); assert.match(x.asked[1], /0\.\d s ago: “Take the harbour\.”/); assert.match(x.asked[1], /Harbour\\?" cell 40,60|Harbour/); await until(() => x.done.includes('Harbour'), 'harbour'); x.said('Thanks, that was all.'); const r = await run; assert.deepStrictEqual([r.status, r.message], ['done', 'It is chosen.']); assert.strictEqual(x.stops, 1);
  assert.ok(x.events.some((e) => e.kind === 'heard_words')); assert.deepStrictEqual(x.events.filter((e) => e.kind === 'listens').map((e) => e.on), [true, false]);
});

test('a job listens: “no, the other one” calls off what is under way, and the AI hears what was done of it and what not', async () => {
  const x = made(['click Left\nclick Middle\nclick Right\nclick Last\n', 'click Other\ndone Next | Done.'], { takes: 60 }); const run = x.run('Do what the voice says: listen to it'); await until(() => x.done.length === 1, 'the first'); x.said('No, the other one!'); await run; assert.ok(x.done.length < 5 && x.done.includes('Other') && !x.done.includes('Last'), x.done.join()); assert.ok(x.cuts >= 1); assert.match(x.asked[1], /called this off/); assert.match(x.asked[1], /No, the other one!/);
});

test('a job listens: words that turn nothing round wait until the hands are done; while the AI has written nothing yet it is asked anew', async () => {
  const x = made(['click One\nclick Two\nlisten\n', { text: 'click Wrong\nlisten\n', slow: 300 }, 'click Three\ndone Next | Done.'], { takes: 40 }); const run = x.run('Listen to the lesson and do what it says'); await until(() => x.done.length === 1, 'one'); x.said('Then the second thing.'); await until(() => x.asked.length === 2, 'second'); assert.deepStrictEqual(x.done, ['One', 'Two']); await rest(40); x.said('And now the third.'); await run; assert.deepStrictEqual(x.done, ['One', 'Two', 'Three']); assert.match(x.asked[2], /And now the third/);
});

test('a job listens: what was made ready goes off without a question, one click by itself, more as lines; a wait ends for it', async () => {
  const x = made(['when heard halt: key space\nwhen heard name: fill Name = Kim\nlisten\n', 'listen\n', 'done Next | Done.']); const run = x.run('Listen, and press space when the voice says halt'); await until(() => x.ear && x.asked.length === 1, 'hears'); await until(() => x.armed.size > 0, 'ready'); await rest(40); const held = heldUp(); const t0 = Date.now(); x.ear.onSpeech(true); x.ear.onPartial({ text: 'Halt now' }); await until(() => x.fired.length === 1, 'fired'); const late = held(); assert.ok(x.fired[0][1] - t0 - late < 60, `${x.fired[0][1] - t0} ms, ${late} of them other programs`); assert.strictEqual(x.asked.length, 1); x.ear.onPiece({ text: 'Halt now.' }); await until(() => x.asked.length === 2, 'told'); assert.match(x.asked[1], /went off by itself: key space \(done/); assert.match(x.asked[1], /used up; when it can be said again, make it ready again, with always/); await rest(20);
  x.said('Your name, please.'); await run; assert.ok(x.done.includes('Kim'), x.done.join());
});

test('a job listens: behind a wait, off and the next tune count when the wait is over, not before', async () => {
  const at = Date.now(); const tuned = (from) => [60, 64, 62, 67, 65].map((x, i) => ({ tone: x, at: from + i * 60, size: 40, fresh: true })); const x = made(['listen tones\nwhen tune 1 always: key a\nlisten\n', 'wait 1500 ms\nwhen off\nwhen tune again always: key b\nlisten\n', 'listen\n', 'done Next | Done.']); const run = x.run('Listen to the tunes and press the key'); await until(() => x.ear && x.asked.length === 1, 'hears'); await rest(60);
  const play = async (l) => { for (const s of l) { x.ear.onSound({ ...s, at: Date.now() }); await rest(60); } }; await play(tuned(at)); await rest(1200); x.said('Now the second part.'); await until(() => x.asked.length === 2, 'asked'); await rest(250); await play(tuned(at)); const keys = () => x.fired.map((f) => x.keys[f[0]]); assert.deepStrictEqual(keys(), ['a'], 'as long as it waits the old line holds'); await rest(1500); await play([62, 60, 64, 67, 69].map((n) => ({ tone: n, size: 40, fresh: true }))); await rest(1200); await play([62, 60, 64, 67, 69].map((n) => ({ tone: n, size: 40, fresh: true }))); await rest(60); assert.deepStrictEqual(keys(), ['a', 'b'], 'then the next one counts'); x.said('That was all.'); x.stop(); await run;
});

test('a job listens: when it went by moments that came of themselves, what was learned is asked for once at the end, and kept', async () => {
  const kept = []; const memory = () => ({ keep: (k) => { kept.push(k); return { ok: true, item: k }; }, told: '' }); const halts = async (answers, times) => { const x = made(answers, { memory: memory() }); const run = x.run('Press space whenever the voice says halt'); await until(() => x.ear && x.armed.size > 0, 'ready'); for (let i = 0; i < times; i++) { x.ear.onSpeech(true); x.ear.onPartial({ text: 'Halt', pause: true, began: Date.now() }); x.ear.onPiece({ text: 'Halt.', at: Date.now() }); x.ear.onSpeech(false); await rest(700); } x.said('That was all, thank you, please finish.'); await run; return x; };
  const says = (heard, n) => (n === 1 ? 'when heard halt always: key space\nlisten\n' : /this job went by moments/.test(heard) ? 'learn Drill | begin with: when heard halt always: key space\n' : /That was all/.test(heard) ? 'done Next | It is over.' : 'listen\n');
  const x = await halts(says, 4); await until(() => x.events.some((e) => e.kind === 'afterwards' && !e.on), 'thought over'); assert.ok(x.fired.length + x.done.filter((d) => d === 'space').length >= 3, `${x.fired.length} ${x.done}`); const asks = x.asked.filter((a) => /this job went by moments that came of themselves/.test(a)); assert.strictEqual(asks.length, 1, x.asked.join('\n')); assert.strictEqual(kept.length, 1); assert.match(kept[0].text, /begin with/);
  const y = await halts(says, 1); assert.ok(!y.asked.some((a) => /this job went by moments/.test(a)), 'once is no such job');
});

test('a job listens: what can only be done on a later screen is said again with that screen and its picture, until something was done for it', async () => {
  const x = made(['listen\n', 'listen\n', 'click Harbour\nlisten\n', 'listen\n', 'done Next | Done.'], { news: true }); const run = x.run('Listen to the voice and choose what it asks for'); await until(() => x.ear && x.changes, 'hears'); await rest(40); x.said('Take the one before, please.'); await until(() => x.asked.length === 2, 'told'); assert.doesNotMatch(x.asked[1], /Still open/); await rest(60);
  x.changes('Screen 9, all of it:\n"Which one do you want?" heading 5,5'); await until(() => x.asked.length === 3, 'the later screen'); assert.match(x.asked[2], /Which one do you want/); assert.match(x.asked[2], /Still open, because you have done nothing for it: “Take the one before, please\.” \d\.\d s ago/); await until(() => x.done.includes('Harbour'), 'done'); await rest(60);
  x.changes('Screen 10, all of it:\n"Thank you" heading 5,5'); await until(() => x.asked.length === 4, 'after it'); assert.doesNotMatch(x.asked[3], /Still open/, 'it is done'); await rest(40); x.said('That was all.'); await run;
});

test('a job listens: when the words come together with the screen on which they can be done, and the AI only listens on, it is asked once more, not again and again', async () => {
  const x = made(['listen\n', { text: 'listen\n', slow: 80 }, 'listen\n', 'listen\n', 'done Next | Done.'], { news: true }); const run = x.run('Listen to the voice and choose what it asks for'); await until(() => x.ear && x.changes, 'hears'); await rest(40); x.ear.onSpeech(true); await rest(10);
  x.changes('Screen 9, all of it:\n"Which one do you want?" heading 5,5'); await rest(20); x.said('Take the one before, please.'); await until(() => x.asked.some((a) => /Still open, because/.test(a)), 'asked once more'); await rest(300); const n = x.asked.length; assert.strictEqual(x.asked.filter((a) => /Still open/.test(a)).length, 1); await rest(300); assert.strictEqual(x.asked.length, n, 'then it is quiet'); x.stop(); await run;
});

test('a job listens: when its lines led to something it has not seen, and nobody speaks, the AI is asked about that soon, once', async () => {
  const x = made(['click Play\nlisten\n', 'listen\n', 'done Next | Done.'], { brings: true }); const t0 = Date.now(); const run = x.run('Listen to the voice and do what it says'); await until(() => x.done.includes('Play'), 'play'); await rest(400); assert.strictEqual(x.asked.length, 1, 'there is still time for a voice'); while (x.asked.length < 2 && Date.now() - t0 < 6000) await rest(20);
  assert.strictEqual(x.asked.length, 2, 'not a whole minute later'); assert.match(x.asked[1], /3 s: nobody has said anything yet, and this is what your lines led to/); await rest(3400); assert.strictEqual(x.asked.length, 2, 'what it has seen is not told again'); x.said('Now.'); await run; assert.strictEqual(x.asked.length, 3);
});

test('a job listens: when its lines changed nothing and nobody speaks, the AI hears of that after a few seconds and not after a minute', async () => {
  const x = made(['click Play\nlisten\n', 'listen\n', 'listen\n', 'done Next | Done.']); const t0 = Date.now(); const run = x.run('Listen to the voice and do what it says'); const until2 = async (n) => { while (x.asked.length < n && Date.now() - t0 < 12000) await rest(30); assert.strictEqual(x.asked.length, n); };
  await until2(2); assert.ok(Date.now() - t0 > 2500 && Date.now() - t0 < 5000, 'first the question about the screen'); assert.match(x.asked[1], /3 s: nobody has said anything yet\. Before you go on, one question only/); assert.doesNotMatch(x.asked[1], /changed nothing/, 'what it began may still begin');
  await until2(3); assert.ok(Date.now() - t0 > 7000, 'it had time to begin'); assert.match(x.asked[2], /8 s: nobody has said anything yet, and your lines changed nothing/); x.said('Now.'); await run;
});

test('a job listens: as long as nothing is made ready, the AI is reminded with a new screen that nothing happens by itself, three times at most; with a line made ready it is not', async (t) => {
  const seen = (x) => x.asked.filter((a) => /nothing is made ready so far/.test(a)).length; const go = async (answers, task) => { const x = made([answers, ...Array(8).fill('listen\n')], { news: true }); const run = x.run(task); t.after(async () => { x.stop(); await run; }); await until(() => x.ear && x.done.includes('Play'), 'play'); await rest(60); for (let i = 1; i <= 5; i++) { x.changes(`Screen ${10 + i}, all of it:\n"Lamp ${i}" heading 5,5`); await until(() => x.asked.length >= i + 1, `screen ${i}`); await rest(60); } return x; };
  const x = await go('click Play\nlisten\n', 'Listen to the voice and press space whenever the lamp is green'); assert.match(x.asked[1], /Lamp 1/); assert.strictEqual(seen(x), 3);
  assert.strictEqual(seen(await go('click Play\nwhen heard halt: key space\nlisten\n', 'Listen, and press space when the voice says halt')), 0, 'a line for a word');
  assert.strictEqual(seen(await go('click Play\nwhen green 320 410 always: click 320 410\nlisten\n', 'Listen to the voice and click the lamp whenever it is green')), 0, 'a line for the screen');
});

test('a job listens: a line for a word does not stand for what is to be done by sight; that is asked for once, and a colour that comes and goes is still told', async (t) => {
  const go = async (first, screens) => { const x = made([first, ...Array(8).fill('listen\n')], { news: true }); const run = x.run('Listen to the voice, click Halt when it says halt, and press space whenever a parcel is at the door'); t.after(async () => { x.stop(); await run; }); await until(() => x.ear && x.done.includes('Play'), 'play'); await rest(60); for (let i = 0; i < screens.length; i++) { x.changes(screens[i]); await until(() => x.asked.length >= i + 2, `screen ${i}`); await rest(60); } return x; };
  const plain = [1, 2, 3].map((i) => `Screen ${10 + i}, all of it:\n"Parcel ${i}" heading 5,5`); const seen = (x) => x.asked.filter((a) => /only words are made ready for so far/.test(a)).length;
  const x = await go('click Play\nwhen heard halt: click Halt\nlisten\n', plain); assert.strictEqual(seen(x), 1, 'once, not with every screen'); assert.match(x.asked[1], /Parcel 1/); assert.match(x.asked[1], /only words are made ready for so far/);
  assert.strictEqual(seen(await go('click Play\nwhen heard halt: click Halt\nwhen change 320 410 always: key space\nlisten\n', plain)), 0, 'the screen is watched already'); assert.strictEqual(seen(await go('click Play\nlisten\n', plain)), 0, 'nothing at all is ready: the other reminder');
  const y = await go('click Play\nwhen heard halt: click Halt\nlisten\n', ['Screen 11, all of it:\nMeanwhile at 320,410, oldest first: orange 0.9 s, gray 1.4 s, orange 0.9 s; now gray']); assert.match(y.asked[1], /Orange came up 2 times/);
});

test('a job listens: the question about the screen comes soon also when nothing changed, and it brings the picture', async () => {
  const x = made(['when heard halt: click Halt\nlisten\n', 'listen\n', 'done Next | Done.'], { news: true, pic: true }); const t0 = Date.now(); const run = x.run('Listen to the voice, click Halt when it says halt, and press space whenever a parcel is at the door'); await until(() => x.ear && x.armed.size === 1, 'ready');
  for (let i = 0; i < 900 && x.asked.length < 2; i++) await rest(5); assert.strictEqual(x.asked.length, 2, 'asked'); assert.ok(Date.now() - t0 < 4500, `after ${Date.now() - t0} ms`); assert.match(x.asked[1], /only words are made ready for so far/); assert.match(x.asked[1], /image_url/); x.said('That is all.'); await run;
});

test('a job listens: the question about the screen also comes when the AI does its lines first and says only then that it listens', async () => {
  const x = made(['when heard halt: click Halt\nclick Play\n', 'listen\n', 'when change 320 410 always: key space\nlisten\n', 'done Next | Done.'], { news: true }); const run = x.run('Listen to the voice, click Halt when it says halt, and press space whenever a parcel is at the door'); await until(() => x.asked.length === 2, 'the lines are done');
  for (let i = 0; i < 900 && x.asked.length < 3; i++) await rest(5); assert.strictEqual(x.asked.length, 3, 'asked'); assert.match(x.asked[2], /3 s: nobody has said anything yet\. Before you go on, one question only/); await until(() => x.armed.size === 2, 'the place is watched'); await rest(300); assert.strictEqual(x.asked.length, 3, 'then it listens'); x.said('That is all.'); await run;
});

test('a job listens: a line that is refused is told with its reason at once, also when the AI wants to listen on; the same line again is not told twice', async () => {
  const no = 'when dark blue 300 200 always: key enter'; const x = made([`${no}\nlisten\n`, 'when dark blue 300 200 always: click 300 200\nlisten\n', 'done Next | Done.']); const run = x.run('Listen to the voice and answer each card'); await until(() => x.asked.length === 2, 'told at once, though nobody spoke');
  assert.match(x.asked[1], /Left out, no action: when dark blue 300 200 always: key enter \(the key enter is never pressed in advance/); await until(() => x.armed.size === 1, 'the line in its place'); await rest(40); assert.strictEqual(x.asked.length, 2, 'then it listens'); x.said('Go on.'); await run;
  const y = made([`${no}\nlisten\n`, `${no}\nlisten\n`, 'done Next | Done.']); const run2 = y.run('Listen to the voice and answer each card'); await until(() => y.asked.length === 2, 'told'); await rest(150); assert.strictEqual(y.asked.length, 2, 'whoever insists is not asked round and round'); y.said('Go on.'); await run2;
  const z = made([`click Play\n${no}\nlisten\n`, 'done Next | Done.']); await z.run('Listen to the voice and answer each card'); assert.strictEqual(z.asked.length, 2); assert.match(z.asked[1], /Left out, no action: when dark blue/, 'and when another line of the answer was done');
});

test('a job listens: a line for a tune that was never heard is told at once, not taken as ready', async () => {
  const x = made(['when tune 3 always: click Next\nlisten\n', 'listen\n', 'done Next | Done.']); const run = x.run('Listen to the music and click Next when the tune comes again'); await until(() => x.asked.length === 2, 'told'); assert.match(x.asked[1], /Not made ready: when tune 3 always: click Next \(there is no tune 3 yet/); await rest(60); x.said('Go on.'); await run;
});

test('a job listens: without an ear it is said once, and the job goes on; with another job nothing listens', async () => {
  const x = made(['listen\n', 'done | I cannot hear this computer.'], { deaf: true }); const r = await x.run('Write down what they say'); assert.strictEqual(r.status, 'done'); assert.match(x.asked[1], /cannot be heard: there is no speech model/); const y = made(['done | Four.']); await y.run('What is two and two?'); assert.strictEqual(y.ear, null); assert.strictEqual(y.stops, 0);
});

test('a job listens: a word of the user ends the listening, and so does stop', async () => {
  const x = made(['listen\n', 'done | Fine.']); const run = x.run('Listen to the talk'); await until(() => x.ear && x.asked.length === 1, 'hears'); await rest(30); x.stop(); const r = await run; assert.strictEqual(r.status, 'stopped'); assert.strictEqual(x.stops, 1);
});

test('a job listens: what is pressed over and over rests in the moment the word is said, and before the line for it is done', async () => {
  const x = made(['again Next until heard halt: key space\nlisten\n', 'listen\n', 'done Next | Done.']); const order = []; x.tools.rest = () => { order.push('rest'); }; x.tools.presses = () => (order.length ? [] : [{ what: 'click "Next"', count: 4 }]); const fire = x.tools.fire; x.tools.fire = (id) => { order.push('fire'); return fire(id); };
  const run = x.run('Press Next over and over, listen, and press space when the voice says halt'); await until(() => x.ear && x.armed.size > 0, 'ready'); await rest(40); x.said('Nice weather today.'); await until(() => x.asked.length === 2, 'told'); assert.match(x.asked[1], /press by themselves, over and over[^)]*click \\*"Next\\*", 4 times so far/); assert.deepStrictEqual(order, []); await rest(40);
  x.ear.onSpeech(true); x.ear.onPartial({ text: 'Halt now' }); await until(() => x.fired.length === 1, 'fired'); assert.deepStrictEqual(order, ['rest', 'fire']); x.ear.onPiece({ text: 'Halt now.' }); await run;
});

test('a job listens: a long order that is begun with nothing made ready is asked for once more before the first click, and only then', async () => {
  const long = 'Listen to the voice in the page. It calls out what is to be shut: the gate, the door or the window, one after the other, and later it says that all may be open again. Shut only what is called, at once, and let go when it says so. Click Play once to begin.';
  const ready = 'when heard gate always: click Halt\nwhen heard open again always: click Next\nclick Play\nlisten\n';
  const x = made(['click Play\nlisten\n', ready, 'done Next | Done.'], { news: true }); const run = x.run(long); await until(() => x.done.includes('Play'), 'play'); assert.strictEqual(x.asked.length, 2, 'asked once more'); assert.match(x.asked[1], /Not one line of that was carried out yet/); assert.strictEqual(x.done.filter((d) => d === 'Play').length, 1); assert.strictEqual(x.armed.size, 2, 'both lines were ready before the click'); x.said('That is all.'); await run;
  const y = made([ready, 'done Next | Done.'], { news: true }); const run1 = y.run(long); await until(() => y.done.includes('Play'), 'play at once'); assert.strictEqual(y.asked.length, 1, 'who has made it ready is not asked'); y.said('That is all.'); await run1;
  const z = made(['click Play\nlisten\n', 'click Play\nlisten\n', 'done Next | Done.'], { news: true }); const run2 = z.run(long); await until(() => z.done.includes('Play'), 'play the second time'); assert.strictEqual(z.asked.length, 2, 'never asked twice'); z.said('That is all.'); await run2;
});
