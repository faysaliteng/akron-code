'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// On GitHub's Linux machine a Bengali sentence came out as `etu, "a" "a" "a" "a" …` (31 Dec 2026). Such a hearing is no
// message: the sound is heard once more, and what stays a circle is nothing. The program that listens runs here with a
// made-up speech library.
const { test } = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const { circles, outOf } = require('../electron/voice/circles');

const ROUND = 'etu, "a" "a" "a" "a" "a" "a" "a" "a" "a';
const GOOD = 'আমার বাগানে রোদ লাগে।';

test('what goes in circles is known, and what people really say twice is left alone', () => {
  for (const t of [ROUND, 'the the the the the', 'I go there I go there I go there I go there I go there']) assert.ok(circles(t), t);
  for (const t of ['', 'stop stop stop', 'no no no no', 'one, two, three and one, two, three again', '1 1 1 1']) assert.strictEqual(circles(t), '', t);
  assert.strictEqual(outOf([ROUND, GOOD]), GOOD);
  assert.strictEqual(outOf(['no no no no no no', 'No, no, no, no, no, no.', '']), 'no no no no no no');
  for (const l of [[ROUND, ROUND], [ROUND, ''], [ROUND, 'the the the the the the']]) assert.strictEqual(outOf(l), '');
});

test('the part that listens hears such a sound once more, then without the language, and else says nothing', async () => {
  const file = require.resolve('../electron/voice/voice-worker'); const load = Module._load; const was = process.parentPort;
  const port = new (require('events'))(); const said = []; port.postMessage = (m) => said.push(m); port.start = () => {};
  let reads = () => ''; let heard = [];
  const engine = {
    OfflineRecognizer: { createAsync: async () => ({
      createStream: () => ({ acceptWaveform({ samples }) { this.soft = !samples.some((v) => v >= 1); }, setOption(k, v) { this[k] = v; } }),
      decodeAsync: async (s) => { const how = `${s.soft ? 'again' : 'first'} ${s.language || 'any'}`; heard.push(how); return { text: reads(how) }; },
    }) },
    Vad: class { acceptWaveform() {} isEmpty() { return true; } pop() {} isDetected() { return false; } reset() {} },
  };
  delete require.cache[file]; process.parentPort = port;
  Module._load = (id, ...more) => { const m = load(id, ...more); return id === './engine' ? { ...m, loadEngine: () => engine } : m; };
  try { require(file); } finally { Module._load = load; delete require.cache[file]; if (was === undefined) delete process.parentPort; else process.parentPort = was; }
  const until = async (f) => { for (let i = 0; i < 400; i += 1) { const r = f(); if (r) return r; await new Promise((ok) => setTimeout(ok, 5)); } throw new Error(`no answer: ${JSON.stringify(said)}`); };
  port.emit('message', { data: { op: 'load', dir: '', model: {}, precise: true, lang: 'bn', platform: 'darwin' } }); await until(() => said.some((m) => m.kind === 'ready'));
  let id = 0; const once = async (f) => { reads = f; heard = []; id += 1; const mine = id; port.emit('message', { data: { op: 'once', id: mine, samples: new Float32Array(1600).fill(1), lang: 'bn' } }); return (await until(() => said.find((m) => m.kind === 'once' && m.id === mine))).text; };
  assert.strictEqual(await once(() => GOOD), GOOD); assert.deepStrictEqual(heard, ['first Bengali'], 'a good hearing is not heard twice');
  assert.strictEqual(await once((h) => (h === 'first Bengali' ? ROUND : GOOD)), GOOD); assert.deepStrictEqual(heard, ['first Bengali', 'again Bengali']);
  assert.strictEqual(await once((h) => (h === 'again any' ? GOOD : ROUND)), GOOD);
  assert.strictEqual(await once(() => ROUND), '', 'nothing goes into the chat');
  const any = async (f) => { reads = f; heard = []; id += 1; const mine = id; port.emit('message', { data: { op: 'once', id: mine, samples: new Float32Array(1600).fill(1), lang: '' } }); return (await until(() => said.find((m) => m.kind === 'once' && m.id === mine))).text; };
  assert.strictEqual(await any(() => 'language German. Schreib bitte eine Nachricht.'), 'Schreib bitte eine Nachricht.'); assert.deepStrictEqual(heard, ['first any']);
  assert.strictEqual(await any((h) => (h === 'first English' ? 'Alex, open the calculator.' : 'آليكس، أوكن ذاكل كيلاتير.')), 'Alex, open the calculator.', 'English with an accent is read once more as English');
  assert.strictEqual(await any((h) => (h === 'first German' ? 'Schreib eine Nachricht.' : 'language German')), 'Schreib eine Nachricht.', 'only the name: heard once more as that language'); assert.strictEqual(await any(() => 'language None'), '');
});
