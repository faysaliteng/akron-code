'use strict';
require('./helpers/seal-home');
// Read aloud and voice typing, the parts that are only text: which words of an answer are said and when, and how
// spoken words get into a box in which the user types as well.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');
const esm = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);

const ANSWER = `# Sorting names

Done! I added \`sortNames()\` to \`src/utils/names.js\`, e.g. for Dr. Kim on the 25. Januar 2026. See [the docs](https://example.com/a_(b)) or https://www.github.com/x/y?z=1.

\`\`\`js
const secret = 1. ;
// never read. This.
\`\`\`

| Name | Size |
|------|-----:|
| cell | 3. b |

- **First**: run \`npm test\`
- Second point. It has two sentences.

What do you *think*? Shall I use snake_case?`;

test('an answer: code, tables, addresses and marks are not said, the rest is, in whole sentences', async () => {
  const { sentencesOf, plain } = await esm('src/live-voice/speak-text.mjs');
  const said = sentencesOf(ANSWER); const all = said.join(' ');
  for (const w of ['secret', 'never read', 'cell', 'Size', 'https', 'example.com', '/x/y', '`', '**', '|', '#', 'src/utils']) assert.ok(!all.includes(w), `${w} is not said`);
  for (const w of ['Sorting names.', 'sortNames to names.js', 'the docs', 'github.com', 'First: run npm test.', 'It has two sentences.', 'What do you think?', 'snake case']) assert.ok(all.includes(w), `${w} is said`);
  assert.ok(said.some((s) => s.includes('e.g. for Dr. Kim on the 25. Januar 2026.')), 'an abbreviation or a date is no end of a sentence');
  assert.equal(plain('x < 3 and y > 2'), 'x < 3 and y > 2');
  assert.equal(plain('Ready ✅ 🎉'), 'Ready');
  assert.equal(plain('commit 1a2b3c4d5e6f7a8b9c0d is in'), 'commit is in');
});

test('while it is written, the same sentences come, each as soon as it is finished', async () => {
  const { createReader, sentencesOf } = await esm('src/live-voice/speak-text.mjs');
  for (const step of [1, 4, 9, 40]) {
    const got = []; const r = createReader((s) => got.push(s));
    for (let i = 0; i < ANSWER.length; i += step) r.feed(ANSWER.slice(0, i)); r.feed(ANSWER, true);
    assert.deepEqual(got, sentencesOf(ANSWER), `in steps of ${step}`);
  }
  const got = []; const r = createReader((s) => got.push(s));
  r.feed('The function is ready'); assert.deepEqual(got, []);
  r.feed('The function is ready. And'); assert.deepEqual(got, ['The function is ready.'], 'said while the next sentence is only begun');
  r.feed('The function is ready. And `a. b'); assert.equal(got.length, 1, 'a full stop inside code is none');
});

test('Hindi, Bengali, Chinese: their own full stops', async () => {
  const { sentencesOf } = await esm('src/live-voice/speak-text.mjs');
  assert.deepEqual(sentencesOf('यह फ़ंक्शन अब पूरी तरह तैयार है। क्या मैं इसे पेज पर लगा दूँ?'), ['यह फ़ंक्शन अब पूरी तरह तैयार है।', 'क्या मैं इसे पेज पर लगा दूँ?']);
  assert.equal(sentencesOf('ফাংশনটি এখন সম্পূর্ণ তৈরি আছে। এটি নামের তালিকা সাজায়।').length, 2);
});

test('an answer begun anew does not say the same sentence twice; only code is said to be on the screen', async () => {
  const { createReader } = await esm('src/live-voice/speak-text.mjs');
  const got = []; const r = createReader((s) => got.push(s));
  r.feed('The first sentence is here. Then'); r.feed(''); r.feed('The first sentence is here. Then another one comes. ', true);
  assert.deepEqual(got, ['The first sentence is here.', 'Then another one comes.']);
  const c = createReader(() => assert.fail('nothing to say')); c.feed('```\ncode\n```', true); assert.equal(c.said(), false); assert.equal(c.onlySeen(), true);
});

test('a short sentence waits for the next one, but not for ever', async () => {
  const { createReader } = await esm('src/live-voice/speak-text.mjs');
  const got = []; const r = createReader((s) => got.push(s));
  r.feed('Yes. '); assert.deepEqual(got, []); r.rest(); assert.deepEqual(got, ['Yes.'], 'a tool is at work: it is said now');
});

const box = (value, at = value.length) => ({ value, selectionStart: at, selectionEnd: at, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } });

test('spoken words stand at the cursor and may still change', async () => {
  const { createLiveInsert } = await esm('src/live-voice/live-insert.mjs');
  const el = box('Please, now.', 7); const seen = []; const i = createLiveInsert(el, (v) => seen.push(v));
  i.text({ now: 'right' }); assert.equal(el.value, 'Please, right now.');
  i.text({ now: 'write a test' }); assert.equal(el.value, 'Please, write a test now.');
  i.end('Write a test.'); assert.equal(el.value, 'Please, Write a test. now.'); assert.equal(seen.pop(), el.value);
  assert.equal(el.selectionStart, 'Please, Write a test.'.length);
});

test('what the user types meanwhile stays, and speech goes on behind it', async () => {
  const { createLiveInsert } = await esm('src/live-voice/live-insert.mjs');
  const el = box(''); const i = createLiveInsert(el);
  i.text({ done: 'Sort the names.', now: 'And add' }); el.value = 'Sort the LAST names. And add'; el.selectionStart = el.selectionEnd = el.value.length;
  i.text({ done: 'Sort the names.', now: 'And add a test' }); assert.equal(el.value, 'Sort the LAST names. And add a test');
  i.end('Sort the names. And add a test for it.'); assert.equal(el.value, 'Sort the LAST names. And add a test for it.');
});

test('the settings: an old "auto" stays on this computer, the old default language is no choice, the standby is off', async () => {
  const S = await esm('src/live-voice/settings.mjs');
  assert.equal(S.voiceEngineOf({ voiceEngine: 'auto' }), 'local'); assert.equal(S.voiceEngineOf({}), 'local'); assert.equal(S.voiceEngineOf({ voiceEngine: 'gateway' }), 'gateway');
  assert.equal(S.voiceLangOf({ voiceLang: 'en-US' }), ''); assert.equal(S.voiceLangOf({ voiceLang: 'de-DE' }), 'de');
  assert.equal(S.servicePatch({}).wake, false); assert.equal(S.servicePatch({ voiceWake: true }).wake, true); assert.equal(S.servicePatch({ voiceWake: true, voiceEngine: 'gateway' }).wake, false);
  assert.equal(S.modelForLang('bn'), 'precise'); assert.equal(S.modelForLang('de-DE'), 'quick');
});

test('a box that a component holds: the words go to its end, and what is typed behind them stays', async () => {
  const { createLiveAppend } = await esm('src/live-voice/live-insert.mjs');
  let v = 'Look here:'; const i = createLiveAppend((f) => { v = f(v); });
  i.text({ now: 'this is' }); assert.equal(v, 'Look here: this is'); i.text({ now: 'this was wrong' }); assert.equal(v, 'Look here: this was wrong');
  v += ' (typed)'; i.text({ now: 'this was wrong before' }); assert.equal(v, 'Look here: this was wrong (typed) before'); i.end('This was wrong before.');
  i.text({ now: 'next' }); assert.match(v, / next$/);
  let w = ''; const j = createLiveAppend((f) => { w = f(w); }); j.end('Written down after the recording.'); assert.equal(w, 'Written down after the recording.');
});
