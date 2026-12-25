'use strict'; require('./helpers/seal');
require('./helpers/seal');
/** A whole job that listens along: the AI, the hands and the ear are made up; time is real, in small pieces. */
const test = require('node:test'); const assert = require('node:assert'); const { createChatDriver } = require('../src/chat-driver'); const { createLiveList } = require('../src/early');
const rest = (ms = 0) => new Promise((r) => setTimeout(r, ms)); const until = async (f, what = '') => { for (let i = 0; i < 400; i++) { if (f()) return; await rest(5); } assert.fail(`never: ${what}`); };

/** answers: what the AI writes, each a text or { text, slow }: ms before its first letter. steps: ms that a step takes, by its action. */
function made(answers, o = {}) {
  const x = { asked: [], done: [], events: [], cuts: 0, fired: [], ear: null, stops: 0, tells: null }; const enc = new TextEncoder();
  const fetchFn = async (u, q) => { const b = JSON.parse(q.body); x.asked.push(JSON.stringify(b.messages.slice(-1))); const a = answers[x.asked.length - 1] || 'stop There is no more.'; const { text, slow = 0 } = typeof a === 'string' ? { text: a } : a;
    return new Response(new ReadableStream({ async start(c) { let off = false; if (q.signal) q.signal.addEventListener('abort', () => { off = true; try { c.error(q.signal.reason); } catch (_) {} }, { once: true }); await rest(slow); for (const p of text.match(/[\s\S]{1,9}/g) || ['']) { if (off) return; c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`)); await rest(1); } if (!off) c.close(); } }), { headers: { 'content-type': 'text/event-stream' } }); };
  let n = 0; let cutAt = 0; const shown = (said, more = {}) => ({ content: [{ type: 'text', text: said }], screen: `Screen ${++n}, all of it:\n"Next" button 5,5`, whole: true, rich: true, ...(o.brings ? { brings: true } : {}), ...more }); const armed = x.armed = new Set();
  const begin = () => { const list = createLiveList({}); const did = (async () => { let k = 0; for (let i = 0; ; i++) { const s = await list.at(i); if (s === undefined) break; list.start(i); const t0 = Date.now(); if (s.action === 'wait') while (Date.now() - t0 < s.ms && cutAt < t0) await rest(3); else await rest(o.takes || 5); if (s.arm) armed.add(s.arm); else x.done.push(s.action === 'wait' ? `wait ${Date.now() - t0 >= s.ms ? 'all' : 'cut'}` : s.name || s.combo || s.text || s.action); k++; } return list.broken ? shown(`The call broke off while it was written. Its first ${k} steps were done, nothing after that. Go on from the screen as it is now.`, { isError: true }) : list.args.expect ? { content: [{ type: 'text', text: `Job ended (done): ${list.args.expect} [${k} actions, 1.0 s]` }] } : shown(`${k} steps done. Done.`); })(); return { push: list.push, begun: () => list.begun, end: (a) => { list.end(a); return did; }, drop: () => { list.drop(); return did; } }; };
  const tools = { call: async (name, a) => { if (name === 'swoopdive_finish') { return { content: [{ type: 'text', text: `Job ended (done): ${a.say || a.result} [1 actions, 1.0 s]` }] }; } return shown('Started.'); }, begin, moment: async () => '+ "Harbour" cell 40,60', ...(o.news ? { news: ({ ms }) => { let off = null; const done = Promise.race([new Promise((r) => { x.changes = (text) => r({ ...shown(''), screen: text, brings: true, whole: true }); }), new Promise((r) => { off = () => r(null); setTimeout(off, ms).unref(); })]); return { done, quiet: () => { off(); return done; } }; } } : {}), fire: async (id) => { if (!armed.has(id)) return null; x.fired.push([id, Date.now()]); return { ok: true, ms: 1 }; }, cut: () => { x.cuts++; cutAt = Date.now(); } };
  x.said = (text, more = {}) => { x.ear.onSpeech(true); x.ear.onPartial({ text, pause: true, ...more }); x.ear.onPiece({ text, at: Date.now() }); x.ear.onSpeech(false); };
  const ears = o.deaf ? { able: () => false, start: async () => ({ ok: false, error: 'there is no speech model' }), stop: async () => {} } : { able: () => true, start: async (e) => { await rest(o.wakes || 0); x.ear = e; return { ok: true }; }, stop: async () => { x.stops++; } };
  const d = createChatDriver({ baseUrl: 'https://ai.example.org/v1', apiKey: 'svc_0123456789', model: 'm', tools: () => tools, fetchFn, retryMs: 1, hands: 'lines' }); x.run = (task) => d.run({ task, ears: o.none ? null : ears, onEvent: (e) => x.events.push(e) }); x.stop = () => d.stop(); return x;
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
  const x = made(['when heard halt: key space\nwhen heard name: fill Name = Kim\nlisten\n', 'listen\n', 'done Next | Done.']); const run = x.run('Listen, and press space when the voice says halt'); await until(() => x.ear && x.asked.length === 1, 'hears'); await until(() => x.armed.size > 0, 'ready'); await rest(40); const t0 = Date.now(); x.ear.onSpeech(true); x.ear.onPartial({ text: 'Halt now' }); await until(() => x.fired.length === 1, 'fired'); assert.ok(x.fired[0][1] - t0 < 60); assert.strictEqual(x.asked.length, 1); x.ear.onPiece({ text: 'Halt now.' }); await until(() => x.asked.length === 2, 'told'); assert.match(x.asked[1], /went off by itself: key space \(done/); assert.match(x.asked[1], /used up; when it can be said again, make it ready again, with always/); await rest(20);
  x.said('Your name, please.'); await run; assert.ok(x.done.includes('Kim'), x.done.join());
});

test('a job listens: what can only be done on a later screen is said again with that screen and its picture, until something was done for it', async () => {
  const x = made(['listen\n', 'listen\n', 'click Harbour\nlisten\n', 'listen\n', 'done Next | Done.'], { news: true }); const run = x.run('Listen to the voice and choose what it asks for'); await until(() => x.ear && x.changes, 'hears'); await rest(40); x.said('Take the one before, please.'); await until(() => x.asked.length === 2, 'told'); assert.doesNotMatch(x.asked[1], /Still open/); await rest(60);
  x.changes('Screen 9, all of it:\n"Which one do you want?" heading 5,5'); await until(() => x.asked.length === 3, 'the later screen'); assert.match(x.asked[2], /Which one do you want/); assert.match(x.asked[2], /Still open, because you have done nothing for it: “Take the one before, please\.” \d\.\d s ago/); await until(() => x.done.includes('Harbour'), 'done'); await rest(60);
  x.changes('Screen 10, all of it:\n"Thank you" heading 5,5'); await until(() => x.asked.length === 4, 'after it'); assert.doesNotMatch(x.asked[3], /Still open/, 'it is done'); await rest(40); x.said('That was all.'); await run;
});

test('a job listens: when its lines led to something it has not seen, and nobody speaks, the AI is asked about that soon, once', async () => {
  const x = made(['click Play\nlisten\n', 'listen\n', 'done Next | Done.'], { brings: true }); const t0 = Date.now(); const run = x.run('Listen to the voice and do what it says'); await until(() => x.done.includes('Play'), 'play'); await rest(400); assert.strictEqual(x.asked.length, 1, 'there is still time for a voice'); while (x.asked.length < 2 && Date.now() - t0 < 6000) await rest(20);
  assert.strictEqual(x.asked.length, 2, 'not a whole minute later'); assert.match(x.asked[1], /3 s: nobody has said anything yet, and this is what your lines led to/); await rest(3400); assert.strictEqual(x.asked.length, 2, 'what it has seen is not told again'); x.said('Now.'); await run; assert.strictEqual(x.asked.length, 3);
});

test('a job listens: without an ear it is said once, and the job goes on; with another job nothing listens', async () => {
  const x = made(['listen\n', 'done | I cannot hear this computer.'], { deaf: true }); const r = await x.run('Write down what they say'); assert.strictEqual(r.status, 'done'); assert.match(x.asked[1], /cannot be heard: there is no speech model/); const y = made(['done | Four.']); await y.run('What is two and two?'); assert.strictEqual(y.ear, null); assert.strictEqual(y.stops, 0);
});

test('a job listens: a word of the user ends the listening, and so does stop', async () => {
  const x = made(['listen\n', 'done | Fine.']); const run = x.run('Listen to the talk'); await until(() => x.ear && x.asked.length === 1, 'hears'); await rest(30); x.stop(); const r = await run; assert.strictEqual(r.status, 'stopped'); assert.strictEqual(x.stops, 1);
});
