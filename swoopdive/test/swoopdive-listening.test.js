'use strict'; require('./helpers/seal');
require('./helpers/seal');
/** A job that listens along: what a prepared line answers to, what the AI is told, and when. The ear is made up. */
const test = require('node:test'); const assert = require('node:assert'); const { createListening, meets, readWords, namesIn, speaksOfSound } = require('../src/listening');
const rest = (ms = 0) => new Promise((r) => setTimeout(r, ms));
function ear() { const x = { starts: 0, stops: 0, able: () => true, async start(o) { x.starts++; x.o = o; return { ok: true }; }, async stop() { x.stops++; } }; return x; }

test('listening: a prepared line answers to its words, in any of the ways they are written, and not when the sentence turns them round', () => {
  const r = (t) => readWords(t); const hit = (rule, text, whole = true) => meets(r(rule), text, whole).hits;
  assert.strictEqual(hit('pause | halt', 'Halt!'), 1); assert.strictEqual(hit('Priya + pause', 'Pause, Priya.'), 1); assert.strictEqual(hit('Priya + pause', 'Prya, pause please.'), 1); assert.strictEqual(hit('Priya + pause', 'Tom, pause.'), 0); assert.strictEqual(hit('next', 'Next. Next one, next.'), 3);
  for (const t of ["Don't pause, Priya.", 'Priya, never pause there.', 'If I say pause, Priya, wait.', 'He said pause, Priya.', 'Bitte nicht pause, Priya.']) { const m = meets(r('Priya + pause'), t); assert.strictEqual(m.hits, 0, t); assert.ok(m.unsure, t); } assert.strictEqual(hit('pause', "Don't worry. Pause!"), 1); assert.strictEqual(hit('Priya + pause', 'No, pause, Priya!'), 1, 'no with a comma is a call'); assert.strictEqual(hit('left without right', 'left, no, right'), 0);
  assert.strictEqual(hit('volume', 'turn the vol', false), 0); assert.strictEqual(hit('pause', 'Pause', false), 0, 'the last word may still go on'); assert.strictEqual(hit('pause', 'Pause it', false), 1); assert.strictEqual(hit('5 | five', 'number five'), 1); assert.strictEqual(hit('5', '15'), 0); assert.strictEqual(hit('暂停', '请暂停一下'), 1); assert.strictEqual(readWords('  '), null);
});

test('listening: a prepared line is not for what somebody else is told by name, nor for a thing that is called like the word', () => {
  const known = [...namesIn('You are Kim. Pause when the voice says so.'), 'left', 'right']; assert.deepStrictEqual(known.slice(0, 1), ['kim']); const m = (rule, text, whole = true) => meets(readWords(rule), text, whole, known);
  for (const [rule, t] of [['pause', 'Pause!'], ['pause', 'Kim, pause.'], ['pause', 'Kim pause'], ['pause', 'Okay, pause now.'], ['pause', 'Hey Kim, pause!'], ['pause', 'Please pause.'], ['pause', 'You can pause now.'], ['right', 'Left, right.'], ['right', 'Turn left, then right.'], ['left', 'To the left.'], ['Omar + pause', 'Omar, pause!'], ['next pause', 'The next pause.'], ['pause', 'Thank you. Now pause.']]) assert.deepStrictEqual(m(rule, t), { hits: 1, unsure: false }, `${rule}: ${t}`);
  for (const [rule, t] of [['pause', 'Omar, pause!'], ['pause', 'Omar pause'], ['pause', 'Hey Omar, pause!'], ['left', 'Omar, go left.'], ['pause', 'The next pause is at noon.'], ['pause', 'Last pause before the summit.'], ['pausa', 'La próxima pausa.']]) assert.deepStrictEqual(m(rule, t), { hits: 0, unsure: true }, `${rule}: ${t}`);
  assert.deepStrictEqual(namesIn('Du bist Priya, und du heißt Kim. You are the second player. Tu es Omar.'), ['priya', 'kim', 'omar']); assert.strictEqual(m('pause', 'Omar, pause', false).hits, 0, 'not while they still speak either');
});

test('listening: what is still open comes again with what stood there before and after, three times at most, and not once it is done', async () => {
  const e = ear(); let t = 50000; const asked = []; const l = createListening({ ear: e, now: () => t, around: async (since) => { asked.push(since); return { data: 'REVG', before: 1, after: 2, other: true }; } }); await l.start(); const say = async (text) => { e.o.onSpeech(true, t); e.o.onPiece({ text }); await l.take(); }; assert.strictEqual(await l.owed(), null, 'nothing was said'); await say('Take the next one.'); t += 6000;
  const o = await l.owed(); assert.deepStrictEqual(asked, [50000]); assert.strictEqual(o.pic.data, 'REVG'); assert.match(o.said, /Still open.*“Take the next one\.” 6\.0 s ago.*2 is the moment.*the one before it is 1; 3 to 4 came after it\..*do it now/); await l.owed(); await l.owed(); assert.strictEqual(await l.owed(), null, 'three times'); await say('And this one.'); assert.strictEqual(await l.owed(t - 10), null, 'that screen was there before they spoke'); t += 50; assert.ok(await l.owed(t)); assert.strictEqual(await l.owed(t), null, 'once for each screen'); assert.match((await l.owed()).said, /And this one/); l.settle(); assert.strictEqual(await l.owed(), null, 'done');
  l.rule({ id: 'a', any: [['next']], not: [], left: 1, says: 'key right' }); await say('Next.'); assert.strictEqual(await l.owed(), null, 'its own line did it'); await say('Hello.'); t += 100000; assert.strictEqual(await l.owed(), null, 'long gone'); await l.stop();
});

test('listening: an order that speaks of the sound is known, another is not', () => {
  for (const t of ['Listen to the lesson and write down each word', 'Play the voice message and do what it says', 'Do what the voice says', 'Follow the spoken instructions', 'Hör dem Video zu und schreib mit', 'Écoute le message', 'Escucha el audio']) assert.ok(speaksOfSound(t), t);
  for (const t of ['Open Calculator and work out 5 times 5', 'Write a mail to Tom: I hear that you moved', 'Turn the volume down', 'Open Spotify', 'Do what she says in the call', 'Delete the voice messages of Tom']) assert.ok(!speaksOfSound(t), t);
});

test('listening: a prepared line goes off while they still speak, once for each time it was said, and the AI hears of it afterwards', async () => {
  const e = ear(); const did = []; const news = []; let t = 10000; const l = createListening({ ear: e, now: () => t, act: async (r) => { did.push(r.says); return { ok: true }; }, news: (i) => news.push(i.text), moment: async () => ({ text: '+ "Save" button 10,20', pic: null }) }); assert.ok((await l.start()).ok); assert.ok(e.o.quick);
  l.rule({ id: 'a', any: [['next']], not: [], left: 5, says: 'key right' }); e.o.onSpeech(true); t += 400; e.o.onPartial({ text: 'Next' }); await rest(); assert.deepStrictEqual(did, []); t += 300; e.o.onPartial({ text: 'Next and' }); await rest(); assert.deepStrictEqual(did, ['key right']); e.o.onPartial({ text: 'Next and next', pause: true }); await rest(); assert.strictEqual(did.length, 2); assert.deepStrictEqual(news, ['Next and next']); e.o.onPiece({ text: 'Next and next', at: t }); await rest(); assert.strictEqual(did.length, 2); assert.strictEqual(news.length, 1, 'the finished piece says nothing new');
  t += 1000; const told = await l.take(); assert.match(told, /1\.7 s ago: “Next and next”/); assert.match(told, /key right \(done/); assert.doesNotMatch(told, /used up/, 'there are three left'); assert.match(told, /"Save" button/); assert.match(told, /not the user/); assert.strictEqual(await l.take(), ''); await l.stop(); assert.strictEqual(e.stops, 1); assert.ok(!l.on() && !l.rules().length);
});

test('listening: who goes on after a pause is heard once more, whole; who waits for words is woken; a sound without words sets off its line', async () => {
  const e = ear(); let t = 0; const did = []; const l = createListening({ ear: e, now: () => t, act: async (r) => { did.push(r.says); return { ok: true }; } }); await l.start(); let woke = false; l.next(5000).then(() => { woke = true; }); e.o.onSpeech(true); e.o.onPartial({ text: 'Take the red one', pause: true }); await rest(); assert.ok(woke); assert.match(await l.take(), /Take the red one” …/); e.o.onPiece({ text: 'Take the red one, no, the blue one.' }); assert.match(await l.take(), /they went on: “Take the red one, no, the blue one\.”/);
  l.rule({ id: 's', sound: true, says: 'click Record' }); e.o.onSound({ from: 1, fresh: true }); e.o.onSound({ from: 9, fresh: true }); await rest(); assert.deepStrictEqual(did, ['click Record']); e.o.onLost('gone'); assert.ok(!l.on()); assert.strictEqual(l.fault(), 'gone');
});

test('listening: what was on the screen when they began to speak goes along as a picture, once, and it is said what it shows', async () => {
  const e = ear(); let t = 50000; let asked = null; const l = createListening({ ear: e, now: () => t, moment: async (since) => { asked = since; return { text: '', pic: { data: 'QUJD', before: 2, other: true } }; } }); await l.start(); e.o.onSpeech(true, 49800); await rest(); assert.strictEqual(asked, 49800, 'the moment of the sound, not of the news of it'); e.o.onPiece({ text: 'Take that one.' }); const told = await l.take(); assert.match(told, /each with its number: 3 is the moment in which they began to say it, so “this” and “that” are 3, and the one before it is 2\./); assert.strictEqual(l.picture().data, 'QUJD'); assert.strictEqual(l.picture(), null);
});

const tone = (at, n) => ({ at, tone: n, fresh: false }); const tuneAt = (from, up, k, l) => l.map((n, i) => tone(from + i * 300 * k, n + up));
test('listening: a tune that comes again sets off its line on its last tone, in another key and speed too; one other tone is another tune', async () => {
  const e = ear(); let t = 0; const did = []; const l = createListening({ ear: e, now: () => t, act: async (r) => { did.push(t); return { ok: true }; } }); await l.start(); const own = [60, 64, 62, 67, 65]; const play = async (list) => { for (const s of list) { t = s.at; e.o.onSound(s); await rest(); } };
  l.rule({ id: 'a', tune: 'again', wrote: 'again', left: 1000, says: 'key space' }); await play(tuneAt(1000, 0, 1, own)); assert.deepStrictEqual(did, [], 'the sample itself is only learned'); await play(tuneAt(9000, 0, 1, own)); assert.deepStrictEqual(did, [10200]); await play(tuneAt(20000, 5, 1.4, own)); assert.strictEqual(did.length, 2); await play(tuneAt(30000, 0, 1, [60, 64, 62, 67, 66])); await play(tuneAt(40000, 0, 1, [60, 64, 62, 66, 65])); assert.strictEqual(did.length, 2);
  const w = l.wentOff(); assert.deepStrictEqual([w.length, w[0].ok, w[0].when], [2, true, 10200]); assert.strictEqual(l.wentOff().length, 0); await l.stop();
});

test('listening: what plays along softly is no part of a tune, and does not keep it from ending', async (t) => {
  const e = ear(); const did = []; const l = createListening({ ear: e, act: async () => { did.push(1); return { ok: true }; } }); await l.start(); t.after(() => l.stop()); l.tones(true); const now = Date.now(); const loud = (at, n) => ({ ...tone(at, n), size: 40 }); const soft = (at, n) => ({ ...tone(at, n), size: 5 });
  [60, 64, 62, 67].forEach((n, i) => { e.o.onSound(loud(now - 6000 + i * 300, n)); e.o.onSound(soft(now - 5850 + i * 300, 40 + i)); }); for (let i = 0; i < 6; i++) e.o.onSound(soft(now - 4700 + i * 300, 41)); e.o.onSound(loud(now - 2000, 60)); assert.ok(l.pending(), 'it has ended, though something goes on behind it'); assert.match(await l.take(), /4 tones without words: C4 0\.0, E4 0\.3, D4 0\.6, G4 0\.9/);
});

test('listening: the ups and downs of a voice that says words are no tune, and what is to be learned is the tune after it', async (t) => {
  const e = ear(); let at = 0; const did = []; const l = createListening({ ear: e, now: () => at, act: async () => { did.push(at); return { ok: true }; } }); await l.start(); t.after(() => l.stop()); l.rule({ id: 'a', tune: 'again', wrote: 'again', left: 1000, says: 'key space' }); const play = async (list) => { for (const s of list) { at = s.at; e.o.onSound(s); await rest(); } };
  at = 1000; e.o.onSpeech(true, 1000); await play(tuneAt(1050, 0, 1, [50, 53, 49, 55, 51])); e.o.onPartial({ text: 'remember this one', pause: true, began: 1000 }); at = 2400; e.o.onPiece({ text: 'Remember this one.', began: 1000 }); e.o.onSpeech(false); await play(tuneAt(4000, 0, 1, [60, 64, 62, 67, 65])); await play(tuneAt(9000, 0, 1, [60, 64, 62, 67, 65])); assert.deepStrictEqual(did, [10200]);
});

test('listening: each tune has its number, also one that was heard before the AI asked for tunes; the same one is known in another key, and a line can be made ready for its number', async (t) => {
  const e = ear(); let at = 0; const did = []; const l = createListening({ ear: e, now: () => at, act: async () => { did.push(at); return { ok: true }; } }); await l.start(); t.after(() => l.stop()); const play = async (list) => { for (const s of list) { at = s.at; e.o.onSound(s); await rest(); } }; const [a, b] = [[60, 64, 62, 67, 65], [60, 64, 62, 69, 60]];
  await play(tuneAt(1000, 0, 1, a)); await play(tuneAt(6000, 0, 1, b)); await play([tone(10000, 40)]); assert.ok(!l.pending(), 'nobody asked for tunes yet'); l.tones(true); assert.ok(l.pending()); const first = await l.take(); assert.match(first, /tune 1, new: 5 tones without words: C4 0\.0, E4 0\.3, D4 0\.6, G4 0\.9, F4 1\.2/); assert.match(first, /tune 2, new: 5 tones without words: C4 0\.0, E4 0\.3, D4 0\.6, A4 0\.9, C4 1\.2/); assert.match(first, /when tune 2 always: …/, 'how a line is made ready for one');
  await play(tuneAt(12000, 5, 1.2, a)); await play([tone(17000, 40)]); assert.match(await l.take(), /tune 1 again, 5 half steps higher/); assert.match(l.rule({ id: 'x', tune: { nr: 7 }, wrote: { nr: 7 }, left: 1000, says: 'key a' }), /there is no tune 7 yet/); assert.strictEqual(l.rule({ id: 'a', tune: { nr: 1 }, wrote: { nr: 1 }, left: 1000, says: 'key space' }) || '', '');
  await play(tuneAt(20000, -3, 1, a)); await play(tuneAt(25000, 0, 1, b)); assert.deepStrictEqual(did, [21200]); await play([tone(30000, 40)]); const later = await l.take(); assert.match(later, /tune 2 again/); assert.doesNotMatch(later, /tune 1 again/, 'what was done by itself needs nobody'); assert.doesNotMatch(later, /always/, 'the line went off for its tune, so it is the right one');
  l.drop(); l.rule({ id: 'b', tune: { nr: 1 }, wrote: { nr: 1 }, left: 1000, says: 'key space' }); const said = []; for (const from of [40000, 45000, 50000]) { await play(tuneAt(from, 0, 1, b)); await play([tone(from + 4000, 40)]); said.push(await l.take()); } assert.match(said[0], /tune 2 again[\s\S]*waits for tune 1, and that has not come again so far\. If tune 2 is the one that counts[\s\S]*when tune 2 always: …/); assert.match(said[1], /waits for tune 1/); assert.doesNotMatch(said[2], /waits for/, 'twice is enough');
});

test('listening: the next tune is the next one after the question, also when it runs already or is over when the line comes; a number that is not there yet waits for its tune', async (t) => {
  const e = ear(); const [a, b] = [[60, 64, 62, 67, 65], [60, 64, 62, 69, 60]]; const go = async (line, from, more = {}, then = []) => { let at = 0; const did = []; const l = createListening({ ear: e, now: () => at, act: async () => { did.push(at); return { ok: true }; } }); await l.start(); l.tones(true); const list = [...tuneAt(1000, 0, 1, a), tone(3500, 40), tone(3600, 40), ...tuneAt(6000, 0, 1, b), tone(9000, 40), tone(9100, 40), ...tuneAt(11000, 0, 1, a), tone(14000, 40), ...then]; let ready = false; for (const s of list) { if (!ready && s.at >= from) { ready = true; at = from; assert.strictEqual(l.rule({ id: 'x', ...line, left: 1000, says: 'key space', ...more }) || '', ''); } at = s.at; e.o.onSound(s); await rest(); } await l.stop(); return did; };
  const again = { tune: 'again', wrote: 'again' }; assert.deepStrictEqual(await go(again, 1700, { since: 900 }), [12200], 'it runs already'); assert.deepStrictEqual(await go(again, 5000, { since: 900 }), [12200], 'it is over already'); assert.deepStrictEqual(await go(again, 5000), [], 'without the question it is the one that comes then'); assert.deepStrictEqual(await go(again, 5000, { since: 4900 }), [], 'what was before the question does not count');
  assert.deepStrictEqual(await go({ tune: { nr: 1 }, wrote: { nr: 1 } }, 500), [12200], 'the first one that will be heard'); assert.deepStrictEqual(await go({ tune: { nr: 2 }, wrote: { nr: 2 } }, 5000), [], 'the second one comes only once');
  assert.deepStrictEqual(await go({ tune: { nr: 3 }, wrote: { nr: 3 } }, 10000, { since: 9500 }, [tone(14100, 40), ...tuneAt(16000, 0, 1, b), tone(19000, 40), tone(19100, 40), ...tuneAt(21000, 0, 1, a)]), [22200], 'whoever waits for the next number means the next tune, also when it is one with an old number');
});

test('listening: which tune a line for the next one has taken is told with what is told next, so that nobody takes the second one for the first', async (t) => {
  const e = ear(); let at = 0; const did = []; const l = createListening({ ear: e, now: () => at, act: async () => { did.push(at); return { ok: true }; } }); await l.start(); t.after(() => l.stop()); const play = async (list) => { for (const s of list) { at = s.at; e.o.onSound(s); await rest(); } }; const [a, b] = [[60, 64, 62, 67, 65], [60, 64, 62, 69, 60]]; l.tones(true);
  l.rule({ id: 'a', tune: { nr: 1 }, wrote: { nr: 1 }, left: 1000, says: 'key space' }); await play([...tuneAt(1000, 0, 1, a), tone(3500, 40), tone(3600, 40)]); assert.ok(!l.pending(), 'nobody is asked for that alone'); await play([...tuneAt(6000, 0, 1, b), tone(9000, 40), tone(9100, 40)]);
  const x = await l.take(); assert.match(x, /s ago: tune 1\. It was the next one for the line that you made ready: that line has taken it, and goes off by itself each time tune 1 comes again\.\n- .*tune 2, new: 5 tones/); assert.match(x, /Tune 2 is another one than the one that your line waits for, tune 1/); await play([...tuneAt(11000, 0, 1, b), tone(14000, 40), tone(14100, 40)]); assert.doesNotMatch(await l.take(), /has taken it/, 'once');
});

test('listening: a tune that is new while something is ready for another one is told with the way to change over, and a tone that stands before it is none of it', async (t) => {
  const e = ear(); let at = 0; const did = []; const l = createListening({ ear: e, now: () => at, act: async () => { did.push(at); return { ok: true }; } }); await l.start(); t.after(() => l.stop()); const play = async (list) => { for (const s of list) { at = s.at; e.o.onSound(s); await rest(); } }; const [a, b] = [[60, 64, 62, 67, 65], [60, 64, 62, 69, 60, 65, 62]]; l.tones(true);
  await play([tone(300, 80), ...tuneAt(1000, 0, 1, a)]); await play([tone(6000, 40)]); assert.match(await l.take(), /tune 1, new: 5 tones without words: C4 0\.0/, 'the tone before it is left out'); l.rule({ id: 'a', tune: { nr: 1 }, wrote: { nr: 1 }, left: 1000, says: 'key space' }); await play(tuneAt(9000, 2, 1, a)); assert.deepStrictEqual(did, [10200]);
  await play([tone(15000, 40)]); await play(tuneAt(20000, 0, 1, b)); await play([tone(26000, 40)]); const x = await l.take(); assert.match(x, /tune 2, new: 7 tones/); assert.match(x, /Tune 2 is another one than the one that your line waits for, tune 1: nothing is to be done for it, and that line stays as it is\. .*when off, then when tune 2 always/); l.drop(); l.rule({ id: 'b', tune: { nr: 2 }, wrote: { nr: 2 }, left: 1000, says: 'key space' }); await play(tuneAt(30000, 5, 1, b)); assert.strictEqual(did.length, 2); assert.strictEqual(did[1], 30000 + 6 * 300);
});
test('listening: a tune that comes again is told without being asked for, twice at most, and never the first time', async (t) => {
  const e = ear(); let at = 0; const l = createListening({ ear: e, now: () => at }); await l.start(); t.after(() => l.stop()); const play = async (list) => { for (const s of list) { at = s.at; e.o.onSound(s); await rest(); } }; let told = 0; for (let i = 0; i < 6; i++) { await play(tuneAt(1000 + i * 5000, i, 1, [60, 64, 62, 67, 65])); await play([tone(4000 + i * 5000, 40)]); if (l.pending()) { told++; const x = await l.take(); assert.match(x, /tune 1 again/); assert.ok(i > 0); } } assert.strictEqual(told, 2);
});

test('listening: tunes are told when the AI wants them, with their names and times; a rule goes off on the beat', async () => {
  const e = ear(); const l = createListening({ ear: e, act: async () => ({ ok: true }) }); await l.start(); const now = Date.now(); for (const s of tuneAt(now - 9000, 0, 1, [60, 64, 67])) e.o.onSound(s); e.o.onSound(tone(now - 5000, 60)); assert.ok(!l.pending()); l.tones(true); for (const s of tuneAt(now - 2500, 0, 1, [69, 71, 72])) e.o.onSound(s); e.o.onSound(tone(now, 60)); assert.match(await l.take(), /3 tones without words: A4 0\.0, B4 0\.3, C5 0\.6/); await l.stop();
  for (let go = 1; go < 6; go++) { const did = []; const m = createListening({ ear: e, act: async () => { did.push(Date.now()); return { ok: true }; } }); await m.start(); const from = Date.now(); for (let i = 8; i >= 0; i--) e.o.onSound({ at: from - i * 400, tone: null, fresh: false }); m.rule({ id: 'b', onBeat: true, left: 3, says: 'key space' }); for (let i = 0; i < 400 && did.length < 3; i++) await rest(5); assert.strictEqual(did.length, 3); await m.stop(); const off = did.map((d, i) => Math.abs(d + 60 - (from + (i + 1) * 400))); if (off.every((x) => x < 60)) break; assert.ok(go < 5, `${off}`); } // a busy computer: one of five has to be on time
});

test('listening: many words behind "not" are a list of them, one or two or three are what is said', () => {
  const { readWords } = require('../src/listening'); assert.deepStrictEqual(readWords("halt not don't never said quote").not, ["don't", 'never', 'said', 'quote']); assert.deepStrictEqual(readWords('next not the last page').not, ['the last page']); assert.deepStrictEqual(readWords('next not page, chapter').not, ['page', 'chapter']);
  assert.strictEqual(meets(readWords("halt not don't never said quote"), 'He said halt.').hits, 0); assert.strictEqual(meets(readWords("halt not don't never said quote"), 'Kim, please halt.', true, ['kim']).hits, 1);
});

test('listening: a word like halt at the end counts as soon as it stood there twice, a word that may go on does not', () => {
  const r = readWords('kim + halt'); assert.strictEqual(meets(r, 'Kim, please halt', false, ['kim']).hits, 0); assert.strictEqual(meets(r, 'Kim, please halt', false, ['kim'], true).hits, 1); assert.strictEqual(meets(readWords('vol'), 'turn the vol', false, [], true).hits, 0); assert.strictEqual(meets(r, "Kim, don't halt", false, ['kim'], true).hits, 0);
});

test('listening: while the name of whoever does the job is said, what goes on by itself waits; it goes on at once when it was not meant', async () => {
  const e = ear(); const waits = []; const did = []; const l = createListening({ ear: e, names: ['kim'], attend: (ms) => waits.push(ms), act: async (r) => { did.push(r.id); return { ok: true }; } }); await l.start(); l.rule({ id: 'a1', ...readWords('halt'), left: 1000, says: 'key space', rests: true });
  const say = (text) => e.o.onPartial({ text }); e.o.onSpeech(true); say('Kim'); assert.deepStrictEqual(waits, [900]); say("Kim, don't"); assert.deepStrictEqual(waits, [900, 1]); say("Kim, don't halt"); e.o.onPiece({ text: "Kim, don't halt, go on." }); assert.deepStrictEqual([waits, did], [[900, 1], []]);
  e.o.onSpeech(true); say('Tom'); say('Tom, halt'); e.o.onPiece({ text: 'Tom, halt.' }); assert.deepStrictEqual([waits.length, did], [2, []]); e.o.onSpeech(true); say('Kim'); say('Kim, please halt'); await rest(5); assert.deepStrictEqual(did, []); say('Kim, please halt'); await rest(5); assert.deepStrictEqual([waits.slice(2), did], [[900, 900], ['a1']]); await l.stop();
});

test('words: small words that somebody puts between do not matter, any other one does', () => {
  const { meets, readWords } = require('../src/listening'); const m = (w, said, whole = true) => meets(readWords(w), said, whole).hits;
  for (const [w, said] of [['close door', 'Close the door.'], ['close door', 'Now close your door, please.'], ['schließe fenster', 'Schließe das Fenster!'], ['ferme porte', 'Ferme la porte.'], ['close the door', 'Close the door.']]) assert.strictEqual(m(w, said), 1, `${w}: ${said}`);
  for (const [w, said] of [['close door', 'Close window and open door.'], ['close door', 'Close not the door.'], ['close door', 'Door close.']]) assert.strictEqual(m(w, said), 0, `${w}: ${said}`);
  assert.strictEqual(m('close door', 'close the doo', false), 0, 'half a word is none yet'); assert.strictEqual(m('close door', 'close the door and', false), 1);
});

test('words: always may stand before what must not be there', () => {
  const { readLine } = require('../src/hand-lines'); const w = (l) => { const { id: _i, says: _s, steps: _t, ...x } = readLine(l).when; return x; };
  assert.deepStrictEqual(w('when heard door always not window: key space'), w('when heard door not window always: key space')); assert.deepStrictEqual(w('when heard door always not window: key space').any, [['door']]); assert.strictEqual(w('when heard door x3 without window: key space').left, 3);
  assert.deepStrictEqual(w("when heard door always not don't window: key space").not, ["don't", 'window']); assert.deepStrictEqual(w('when heard door not front page: key space').not, ['front page']);
});
