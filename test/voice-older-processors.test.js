'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Two faults of the Precise speech model that no Mac with an Apple chip shows (found on GitHub's machines, 31 Dec 2026). Processors without VNNI add its signed weights wrongly and it writes nonsense: there its file is
// written another way once, the same numbers counted from 0. And asked for no language, it sometimes leaves the name of the language in front of the sentence.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { forThis, needed, ready, tidy } = require('../electron/voice/unsigned');
const { labelled } = require('../electron/voice/circles');

const field = (n, content) => { const c = Buffer.from(content); const l = []; let k = c.length; while (k > 127) { l.push((k & 127) | 128); k >>= 7; } l.push(k); return Buffer.concat([Buffer.from([(n << 3) | 2, ...l]), c]); };
const table = (kind, dims, where, numbers, name = 'name') => field(5, Buffer.concat([Buffer.from([...dims.flatMap((d) => [8, d]), 16, kind]), field(8, name), field(where, numbers)]));
const model = (...tables) => Buffer.concat([Buffer.from([8, 8]), field(2, 'maker'), field(7, Buffer.concat([field(1, 'a step, with \x05\x03 in it'), field(2, 'graph'), ...tables])), field(8, [16, 17])]);
const weights = Array.from({ length: 200 }, (_, i) => (i * 37) & 255); const others = [table(1, [1], 9, [1, 2, 3, 4]), table(2, [2], 9, [7, 200])];
const BEFORE = model(table(3, [2, 100], 9, weights), table(3, [3], 5, [0, 0, 5]), ...others); const AFTER = model(table(2, [2, 100], 9, weights.map((w) => ((w << 24) >> 24) + 128)), table(2, [3], 9, [128, 128, 133]), ...others);
const folder = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-voice-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('a model with signed weights becomes the same one without a sign, once, and nothing else in it changes', (t) => {
  const f = path.join(folder(t), 'decoder.int8.onnx'); fs.writeFileSync(f, BEFORE); assert.strictEqual(ready(f), true); assert.deepStrictEqual(fs.readFileSync(f), AFTER); assert.strictEqual(AFTER.length, BEFORE.length, 'the list of files knows it by its size');
  assert.strictEqual(ready(f), false); assert.deepStrictEqual(fs.readFileSync(f), AFTER); assert.deepStrictEqual(fs.readdirSync(path.dirname(f)), ['decoder.int8.onnx']);
});

test('what is no such model stays as it is, and it is said', (t) => {
  const d = folder(t); for (const [name, bytes] of [['text', Buffer.from('this is no model at all')], ['cut', BEFORE.subarray(0, 120)], ['long', model(table(3, [4], 5, [0x80, 1, 0, 0, 0]))]]) { const f = path.join(d, `${name}.onnx`); fs.writeFileSync(f, bytes); assert.throws(() => ready(f), name); assert.deepStrictEqual(fs.readFileSync(f), bytes); }
  assert.throws(() => forThis({ qwen3Asr: { encoder: path.join(d, 'text.onnx'), decoder: path.join(d, 'text.onnx') } }, { arch: 'x64', env: {} }), /could not be made ready for this processor/);
});

test('a table larger than the pieces it is read in is changed whole', (t) => {
  const f = path.join(folder(t), 'big.onnx'); const n = 9000000; const dims = [Buffer.from([8, ...(() => { const l = []; let k = n; while (k > 127) { l.push((k % 128) | 128); k = Math.floor(k / 128); } return [...l, k]; })()])];
  const big = (kind, v) => Buffer.concat([Buffer.from([8, 8]), field(7, field(5, Buffer.concat([...dims, Buffer.from([16, kind]), field(9, Buffer.alloc(n, v))])))]); fs.writeFileSync(f, big(3, 1)); assert.strictEqual(ready(f), true); assert.ok(fs.readFileSync(f).equals(big(2, 129)));
});

test('only the Precise model on a processor that needs it; a piece that was left behind goes', (t) => {
  assert.deepStrictEqual([needed('arm64', {}), needed('x64', { AKRON_VNNI: '1' }), needed('x64', { AKRON_VNNI: '0' }), needed('x64', {})], [false, false, true, true]);
  const d = folder(t); const [encoder, decoder] = ['encoder.int8.onnx', 'decoder.int8.onnx'].map((f) => path.join(d, f)); const m = { qwen3Asr: { encoder, decoder } }; const fresh = () => { for (const f of [encoder, decoder]) fs.writeFileSync(f, BEFORE); };
  fresh(); forThis(m, { arch: 'arm64', env: {} }); forThis(m, { arch: 'x64', env: { AKRON_VNNI: '1' } }); forThis({ transducer: { encoder, decoder } }, { arch: 'x64', env: {} }); assert.deepStrictEqual(fs.readFileSync(encoder), BEFORE); forThis(m, { arch: 'x64', env: {} }); for (const f of [encoder, decoder]) assert.deepStrictEqual(fs.readFileSync(f), AFTER);
  for (const f of ['decoder.int8.4711.part', 'decoder.int8.mine.part', 'encoder.int8.4711.part']) fs.writeFileSync(path.join(d, f), f); tidy(decoder, 300000); assert.strictEqual(fs.readdirSync(d).length, 5, 'one that is being written now stays'); tidy(decoder, -1000); assert.deepStrictEqual(fs.readdirSync(d).sort(), ['decoder.int8.mine.part', 'decoder.int8.onnx', 'encoder.int8.4711.part', 'encoder.int8.onnx']);
});

test('the process that listens makes the model ready before it reads it, and the app in Rust asks the processor', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', ...f.split('/')), 'utf8'); const worker = read('electron/voice/voice-worker.js'); assert.ok(worker.indexOf('forThis(model)') > 0 && worker.indexOf('forThis(model)') < worker.indexOf('OfflineRecognizer.createAsync'));
  const rust = read('src-tauri/src/bridge.rs'); assert.match(rust, /\.env\("AKRON_VNNI", if vnni\(\)/); assert.match(rust, /"avx512vnni"\) \|\| is_x86_feature_detected!\("avxvnni"\)/);
});

test('the name of the language before a sentence is not a part of it', () => {
  for (const [t, name, text] of [['language German. Schreib bitte eine Nachricht.', 'German', 'Schreib bitte eine Nachricht.'], ['language Bengali আজ বৃষ্টি হতে পারে।', 'Bengali', 'আজ বৃষ্টি হতে পারে।'], ['language Marathi', 'Marathi', ''], ['language None', 'None', '']]) assert.deepStrictEqual(labelled(t), { name, text }, t);
  for (const t of ['', 'Language German.', 'language models are new', 'My language German is weak', 'open Notes', 'language Germany’s people speak']) assert.strictEqual(labelled(t), null, t);
});
