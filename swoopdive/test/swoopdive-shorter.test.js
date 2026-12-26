'use strict';
require('./helpers/seal');
/** "Shorter, please": what takes the place of a text is shorter, or the AI hears that it is not before anything is replaced. */
const test = require('node:test'); const assert = require('node:assert'); const { computer } = require('./helpers/computer'); const { wantsShorter } = require('../src/language');

test('shorter is known in many languages, and short things are not shorter', () => {
  for (const x of ['shorter please, and a bit warmer', 'Please make the mail shorter.', 'kürzer bitte', 'plus court, s’il te plaît', 'más corto', 'più breve', 'mais curto por favor', 'korter graag', 'короче, пожалуйста', 'daha kısa yaz', 'इसे छोटा कर दो', 'এটা আরও ছোট করো', 'أقصر من فضلك', '短一点', 'もっと短くして', '더 짧게 써줘', 'ngắn hơn', 'krótsze proszę']) assert.ok(wantsShorter(x), x);
  for (const x of ['write her back that I would love to come', 'take the short way home', 'the shortest way to Pune', 'open the shortcuts app', 'ich komme kurz vorbei', 'por favor corta el video', 'छोटे भाई को लिखो', 'ছোট ভাইকে লেখো', '短信给安娜', '']) assert.ok(!wantsShorter(x), x);
});

test('live: a text that was to be shorter and is not is told before it is typed, once in a job', async () => {
  const stood = 'Hi Lena, I am sorry, I cannot come on Saturday, my parents are visiting. Would Sunday work for you too? Best, Sam'; const longer = `${stood} It would be so lovely to see you all again!`; const short = 'Sorry Lena, Saturday is taken: my parents are here. How about Sunday? Hugs, Sam';
  const run = async (task, texts, value = stood) => {
    const f = { kind: 'text area', role: 'AXTextArea', id: 'e1', label: 'Message', value: value.slice(0, 80), x: 100, y: 100 }; const pc = computer({ controls: [f], native: { node: async () => ({ ok: true, text: value }) } }); pc.focus = { inView: true, id: 'e1', role: 'AXTextArea', kind: 'text area', label: 'Message', secure: false, page: true, frame: { x: 90, y: 90, w: 20, h: 20 } };
    const said = []; const wrote = []; await pc.begin(task); for (const text of texts) { await pc.do('key', { combo: 'cmd+a' }); const n = pc.calls.length; const r = await pc.do('type', { text }); said.push(r.ok ? 'typed' : r.reason); wrote.push(pc.calls.slice(n).some((c) => c[0] === 'type')); if (r.ok) { f.value = text.slice(0, 80); value = text; } } await pc.end(); return { said, wrote };
  };
  let r = await run('shorter please, and a bit warmer', [longer, short]); assert.match(r.said[0], new RegExp(`these are ${longer.length} characters where ${stood.length} stand now`)); assert.deepStrictEqual([r.wrote, r.said[1]], [[false, true], 'typed']);
  r = await run('shorter please', [longer, longer]); assert.deepStrictEqual(r.wrote, [false, true], 'said once, then it is the AI\'s matter'); r = await run('a bit warmer please', [longer]); assert.deepStrictEqual(r.wrote, [true]); r = await run('kürzer bitte', [longer], 'Hi Lena'); assert.deepStrictEqual(r.wrote, [true], 'next to nothing stood there');
});
