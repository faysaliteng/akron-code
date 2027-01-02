'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46i: voice conversation — read answers aloud on every platform, listen with
// engines that work inside Electron, and the listen → send → speak → listen loop.
// Nothing here speaks, records, downloads a model or touches the network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-46i-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'home');
const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const vio = require('../electron/voice-io');

const fakeWhich = (have) => (cmd) => (have[cmd] ? have[cmd] : null);
const HOSTILE = '-v Alex"; rm -rf ~ $(whoami) `id` & del C:\\ | calc\n[Console]::Beep()';

function fakeSpawn() {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.written = null;
    child.stdin = { on() {}, end(data) { child.written = String(data); } };
    child.killed = false;
    child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
    calls.push({ cmd, args, opts, child });
    return child;
  };
  return { spawn, calls };
}

// ---------- speaking ----------

test('speak command is chosen per platform', () => {
  assert.deepStrictEqual(vio.pickSpeaker({ platform: 'darwin', which: fakeWhich({ say: '/usr/bin/say' }) }), { engine: 'say', cmd: '/usr/bin/say', mode: 'stdin' });
  const win = vio.pickSpeaker({ platform: 'win32', which: fakeWhich({ 'powershell.exe': 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' }) });
  assert.strictEqual(win.engine, 'powershell');
  assert.match(win.cmd, /powershell\.exe$/);
  const all = fakeWhich({ 'spd-say': '/usr/bin/spd-say', 'espeak-ng': '/usr/bin/espeak-ng', espeak: '/usr/bin/espeak' });
  assert.strictEqual(vio.pickSpeaker({ platform: 'linux', which: all }).engine, 'spd-say', 'spd-say comes first on Linux');
  assert.strictEqual(vio.pickSpeaker({ platform: 'linux', which: fakeWhich({ 'espeak-ng': '/usr/bin/espeak-ng', espeak: '/usr/bin/espeak' }) }).engine, 'espeak-ng');
  assert.strictEqual(vio.pickSpeaker({ platform: 'linux', which: fakeWhich({ espeak: '/usr/bin/espeak' }) }).engine, 'espeak');
  for (const platform of ['linux', 'darwin', 'win32']) {
    const none = vio.pickSpeaker({ platform, which: fakeWhich({}) });
    assert.strictEqual(none.engine, null);
    assert.match(none.message, /cannot be read aloud/);
  }
  assert.match(vio.pickSpeaker({ platform: 'linux', which: fakeWhich({}) }).message, /spd-say|espeak-ng/);
});

test('answer text never reaches a command line a shell or PowerShell parses', () => {
  const say = vio.buildSpeakJob(HOSTILE, { engine: 'say', cmd: '/usr/bin/say' });
  assert.deepStrictEqual(say.args, ['-f', '-']);
  assert.strictEqual(say.stdin, HOSTILE);
  const ps = vio.buildSpeakJob(HOSTILE, { engine: 'powershell', cmd: 'powershell.exe' });
  assert.ok(ps.args.every((a) => !a.includes('rm -rf') && !a.includes('Alex')), 'PowerShell gets a fixed script');
  assert.strictEqual(ps.args[ps.args.length - 1], vio.WIN_SPEAK_SCRIPT);
  assert.match(vio.WIN_SPEAK_SCRIPT, /\[Console\]::In\.ReadToEnd\(\)/);
  assert.match(vio.WIN_SPEAK_SCRIPT, /System\.Speech/);
  assert.strictEqual(ps.stdin, HOSTILE);
  for (const engine of ['espeak-ng', 'espeak']) {
    const job = vio.buildSpeakJob(HOSTILE, { engine, cmd: engine });
    assert.deepStrictEqual(job.args, ['--stdin']);
    assert.strictEqual(job.stdin, HOSTILE);
  }
  const spd = vio.buildSpeakJob(HOSTILE, { engine: 'spd-say', cmd: 'spd-say' });
  assert.deepStrictEqual(spd.args, ['-w', '--', HOSTILE], 'after `--` a reply starting with "-" is not an option');
  assert.strictEqual(vio.cleanSpokenText('a\u0000b\u0007c\u001bd'), 'a b c d');
  assert.strictEqual(vio.cleanSpokenText('x'.repeat(9000)).length, vio.MAX_SPOKEN_CHARS);
  assert.strictEqual(vio.cleanSpokenText('line one\nline two'), 'line one\nline two');
});

test('speaker: reads via stdin with no shell, resolves when done, stop ends it', async () => {
  const { spawn, calls } = fakeSpawn();
  const sp = vio.createSpeaker({ platform: 'darwin', which: fakeWhich({ say: '/usr/bin/say' }), spawn });
  assert.deepStrictEqual(sp.status(), { engine: 'say', message: '' });
  const p = sp.speak(HOSTILE);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].cmd, '/usr/bin/say');
  assert.ok(!calls[0].opts.shell, 'never a shell');
  assert.strictEqual(calls[0].child.written, HOSTILE.trim());
  assert.strictEqual(sp.isSpeaking(), true);
  calls[0].child.emit('close', 0);
  assert.deepStrictEqual(await p, { ok: true, engine: 'say' });
  assert.strictEqual(sp.isSpeaking(), false);

  const p2 = sp.speak('first answer');
  const p3 = sp.speak('second answer');
  assert.strictEqual(calls[1].child.killed, true, 'a new answer stops the one being read');
  assert.deepStrictEqual(await p2, { ok: true, engine: 'say', stopped: true });
  assert.deepStrictEqual(sp.stop(), { ok: true, stopped: true });
  assert.deepStrictEqual(await p3, { ok: true, engine: 'say', stopped: true });
  assert.deepStrictEqual(sp.stop(), { ok: true, stopped: false });
});

test('speaker: spd-say is cancelled too, and a missing engine says what to install', async () => {
  const { spawn, calls } = fakeSpawn();
  const sp = vio.createSpeaker({ platform: 'linux', which: fakeWhich({ 'spd-say': '/usr/bin/spd-say' }), spawn });
  const p = sp.speak('hello');
  assert.deepStrictEqual(calls[0].args, ['-w', '--', 'hello']);
  sp.stop();
  assert.deepStrictEqual(calls[1].args, ['-C']);
  assert.strictEqual((await p).stopped, true);

  const none = vio.createSpeaker({ platform: 'linux', which: fakeWhich({}), spawn });
  const r = await none.speak('hello');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /espeak-ng/);
  assert.strictEqual(calls.length, 2, 'nothing started without an engine');
});

test('speaker: a speech program that is installed later is found without a new start of the app', async () => {
  const { spawn, calls } = fakeSpawn(); const there = {};
  const sp = vio.createSpeaker({ platform: 'linux', which: (c) => there[c] || null, spawn });
  assert.match((await sp.speak('hello')).error, /then turn voice mode on again/);
  there['espeak-ng'] = '/usr/bin/espeak-ng'; const p = sp.speak('hello');
  assert.strictEqual(calls.length, 1, 'the words said "install it, then again", and again has to work'); assert.strictEqual(calls[0].cmd, '/usr/bin/espeak-ng'); sp.stop(); await p;
});

test('speaker: Windows without a loudspeaker says what to look at, not the number of an error', async () => {
  const { EventEmitter } = require('events');
  const spawn = () => { const c = new EventEmitter(); c.stdin = new EventEmitter(); c.stdin.end = () => setImmediate(() => c.emit('close', 1)); c.kill = () => {}; return c; };
  const r = await vio.createSpeaker({ platform: 'win32', which: fakeWhich({ 'powershell.exe': 'C:/ps.exe' }), spawn }).speak('hello');
  assert.strictEqual(r.ok, false); assert.match(r.error, /loudspeaker or headphones/); assert.ok(!/code 1/.test(r.error));
});

// ---------- listening ----------

test('listening engine order follows the setting', () => {
  const wc = { bin: '/opt/homebrew/bin/whisper-cli', model: '/m/ggml-base.en.bin' };
  assert.deepStrictEqual(vio.listenPlan('auto', { whisperCpp: wc }), ['gateway', 'whisper-cpp', 'built-in']);
  assert.deepStrictEqual(vio.listenPlan('auto', {}), ['gateway', 'built-in']);
  assert.deepStrictEqual(vio.listenPlan('local', { whisperCpp: wc }), ['whisper-cpp', 'built-in']);
  assert.deepStrictEqual(vio.listenPlan('local', {}), ['built-in']);
  assert.deepStrictEqual(vio.listenPlan('gateway', { whisperCpp: wc }), ['gateway']);
});

test('whisper.cpp is used only with a binary and a model already on disk', () => {
  const dirs = ['/a', '/b'];
  const listing = { '/a': ['notes.txt', 'for-tests-ggml-tiny.bin'], '/b': ['ggml-tiny.en.bin', 'ggml-base.en.bin', 'ggml-small.bin', 'ggml-base.en-encoder.mlmodelc'] };
  const listDir = (d) => { if (!listing[d]) throw new Error('ENOENT'); return listing[d]; };
  assert.strictEqual(vio.findWhisperModel({ dirs, listDir, exists: () => false }), path.join('/b', 'ggml-base.en.bin'));
  assert.strictEqual(vio.findWhisperModel({ modelPath: '/x/ggml-large.bin', dirs, listDir, exists: (p) => p === '/x/ggml-large.bin' }), '/x/ggml-large.bin');
  assert.strictEqual(vio.findWhisperModel({ dirs: ['/a', '/missing'], listDir, exists: () => false }), null, 'test fixtures are not models');
  const opts = { dirs, listDir, exists: () => false, env: {} };
  assert.deepStrictEqual(vio.findWhisperCpp({ which: fakeWhich({ 'whisper-cli': '/usr/local/bin/whisper-cli' }), ...opts }), { bin: '/usr/local/bin/whisper-cli', model: path.join('/b', 'ggml-base.en.bin') });
  assert.strictEqual(vio.findWhisperCpp({ which: fakeWhich({}), ...opts }), null);
  assert.strictEqual(vio.findWhisperCpp({ which: fakeWhich({ 'whisper-cli': '/w' }), dirs: ['/a'], listDir, exists: () => false, env: {} }), null);
});

test('transcribe walks the engines and says how to enable listening when none can', async () => {
  const wav = Buffer.from('RIFFfake').toString('base64');
  const wc = { bin: '/w', model: '/m.bin' };
  const runs = [];
  const runLocal = async (engine, buf, o) => { runs.push({ engine, buf, o }); return 'from whisper cpp'; };
  const gwOk = async () => ({ ok: true, text: 'from gateway' });
  const gwNone = async () => null;

  assert.deepStrictEqual(await vio.transcribe({ wavBase64: wav }, { gateway: gwOk, findLocal: () => wc, runLocal }), { ok: true, text: 'from gateway', engine: 'gateway' });
  assert.strictEqual(runs.length, 0);
  assert.deepStrictEqual(await vio.transcribe({ wavBase64: wav, lang: 'de-DE' }, { gateway: gwNone, findLocal: () => wc, runLocal }), { ok: true, text: 'from whisper cpp', engine: 'whisper-cpp' });
  assert.strictEqual(runs[0].engine, wc);
  assert.strictEqual(runs[0].buf.toString(), 'RIFFfake');
  assert.strictEqual(runs[0].o.lang, 'de-DE');

  let gwCalled = false;
  const r = await vio.transcribe({ wavBase64: wav, engine: 'local' }, { gateway: async () => { gwCalled = true; return null; }, findLocal: () => wc, runLocal });
  assert.strictEqual(r.engine, 'whisper-cpp');
  assert.strictEqual(gwCalled, false, 'local never sends sound to the provider');

  assert.deepStrictEqual(await vio.transcribe({ wavBase64: wav }, { gateway: gwNone, findLocal: () => null, runLocal }), { ok: false, fallback: 'local-whisper' });
  assert.deepStrictEqual(await vio.transcribe({ wavBase64: wav }, { gateway: gwNone, findLocal: () => wc, runLocal: async () => '' }), { ok: false, fallback: 'local-whisper' });
  assert.deepStrictEqual(await vio.transcribe({ wavBase64: wav }, { gateway: async () => { throw new Error('net'); }, findLocal: () => null, runLocal }), { ok: false, fallback: 'local-whisper' });
  const gwOnly = await vio.transcribe({ wavBase64: wav, engine: 'gateway' }, { gateway: gwNone, findLocal: () => wc, runLocal });
  assert.strictEqual(gwOnly.ok, false);
  assert.strictEqual(gwOnly.error, vio.LISTEN_HELP);
  assert.match(vio.LISTEN_HELP, /OpenAI or Groq key/);
  assert.match(vio.LISTEN_HELP, /whisper\.cpp/);
  assert.deepStrictEqual(await vio.transcribe({}, { gateway: gwOk }), { ok: false, fallback: 'local-whisper' });
});

test('whisper.cpp runs with arguments only and its temp file is removed', async () => {
  const { spawn, calls } = fakeSpawn();
  const tmpRoot = path.join(TMP, 'wcpp');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const p = vio.runWhisperCpp({ bin: '/w/whisper-cli', model: '/m/ggml-base.en.bin' }, Buffer.from('RIFFdata'), { lang: 'pl-PL', spawn, tmpRoot });
  assert.strictEqual(calls.length, 1);
  const { cmd, args, opts, child } = calls[0];
  assert.strictEqual(cmd, '/w/whisper-cli');
  assert.ok(!opts.shell);
  const wavPath = args[args.indexOf('-f') + 1];
  assert.deepStrictEqual(args, ['-m', '/m/ggml-base.en.bin', '-f', wavPath, '-nt', '-np', '-l', 'pl']);
  assert.strictEqual(fs.readFileSync(wavPath, 'utf8'), 'RIFFdata');
  child.stdout.emit('data', ' [BLANK_AUDIO]\n Hello there.\n (music) How are you?\n');
  child.emit('close', 0);
  assert.strictEqual(await p, 'Hello there. How are you?');
  assert.strictEqual(fs.existsSync(wavPath), false);
  assert.deepStrictEqual(fs.readdirSync(tmpRoot), []);
  assert.strictEqual(vio.whisperLang('zz'), 'zz');
  assert.strictEqual(vio.whisperLang(''), 'auto');

  const failing = fakeSpawn();
  const p2 = vio.runWhisperCpp({ bin: '/w', model: '/m' }, Buffer.from('x'), { spawn: failing.spawn, tmpRoot });
  failing.calls[0].child.emit('close', 1);
  assert.strictEqual(await p2, '');
  assert.deepStrictEqual(fs.readdirSync(tmpRoot), []);
});

// ---------- the loop (renderer, pure parts) ----------

test('the detector hears a start after the room noise and an end after a pause', async () => {
  const vl = await import('../src/voice-loop.mjs');
  const d = vl.createUtteranceDetector(vl.LISTEN_OPTS);
  const events = [];
  for (let i = 0; i < 20; i++) events.push(d.feed(0.002, 64)); // quiet room
  assert.ok(events.every((e) => e === null));
  assert.strictEqual(d.feed(0.1, 64), null, 'one loud frame is not enough');
  assert.strictEqual(d.feed(0.1, 64), 'start');
  for (let i = 0; i < 10; i++) assert.strictEqual(d.feed(0.08, 64), null);
  let ended = null;
  for (let i = 0; i < 30 && !ended; i++) ended = d.feed(0.002, 64);
  assert.strictEqual(ended, 'end');
  assert.strictEqual(d.inSpeech, false);

  const capped = vl.createUtteranceDetector({ ...vl.LISTEN_OPTS, maxMs: 500, inSpeech: true });
  let e = null;
  for (let i = 0; i < 20 && !e; i++) e = capped.feed(0.2, 64);
  assert.strictEqual(e, 'end', 'a recording never runs forever');

  // While an answer is read aloud, its own sound in the microphone does not interrupt it.
  const b = vl.createUtteranceDetector(vl.BARGE_IN_OPTS);
  for (let i = 0; i < 8; i++) assert.strictEqual(b.feed(0.04, 64), null, 'warm-up learns the speaker level');
  for (let i = 0; i < 20; i++) assert.strictEqual(b.feed(0.045, 64), null, 'the answer echo does not barge in');
  let barge = null;
  for (let i = 0; i < 10 && !barge; i++) barge = b.feed(0.4, 64);
  assert.strictEqual(barge, 'start', 'clear speech over it does');
  assert.ok(vl.frameLevel(new Float32Array([0.5, -0.5])) > 0.49);
  assert.strictEqual(vl.joinFrames([new Float32Array([1]), new Float32Array([2, 3])]).length, 3);
});

test('answers are read once, cleaned of markdown, and old answers are not read', async () => {
  const vl = await import('../src/voice-loop.mjs');
  const md = '## Result\n- **one** item\n```js\nconst x = 1;\n```\nSee [the docs](https://example.com/x) or https://example.com/y';
  const spoken = vl.speechTextFromMarkdown(md);
  assert.ok(!/const x|```|\*\*|##|https?:/.test(spoken), spoken);
  assert.match(spoken, /one item/);
  assert.match(spoken, /code is on screen/);
  assert.match(spoken, /the docs/);
  const msgs = [{ id: 'a1', role: 'assistant', content: 'old' }, { id: 'u1', role: 'user', content: 'hi' }];
  const heard = vl.heardIds(msgs);
  assert.deepStrictEqual([...heard], ['a1']);
  assert.strictEqual(vl.nextReplyToSpeak(msgs, heard), null, 'turning voice on does not read the last answer');
  const after = [...msgs, { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'new answer' }] }];
  assert.deepStrictEqual(vl.nextReplyToSpeak(after, heard), { id: 'a2', text: 'new answer' });
  assert.strictEqual(vl.nextReplyToSpeak([...msgs, { id: 'a3', role: 'assistant', content: '' }], heard), null);
  assert.strictEqual(vl.voicePhaseLabel(''), 'Off');
  for (const p of vl.VOICE_PHASES) assert.notStrictEqual(vl.voicePhaseLabel(p), 'Off');
});

// ---------- wiring ----------

test('wiring: App uses the hook, main uses voice-io, the composer shows the state', () => {
  const app = read('src', 'App.jsx');
  assert.ok(app.split('\n').length <= 3491, 'App.jsx did not grow');
  assert.match(app, /import \{ useVoiceConversation \} from '\.\/hooks\/useVoiceConversation\.js'/);
  assert.match(app, /const \{ voiceMode, startVoiceMode, stopVoiceMode \} = useVoiceConversation\(\{ send: sendSaid, messages, streaming, settings, convId: activeId, onError: setError \}\)/);
  assert.doesNotMatch(app, /SpeechRecognition|webkitSpeechRecognition|setVoiceMode/, 'no browser speech service, which is silent in Electron');

  const hook = read('src', 'hooks', 'useVoiceConversation.js');
  assert.match(hook, /getUserMedia/);
  assert.match(hook, /transcribeSamples\(/);
  assert.match(hook, /api\.speak\(text\)/);
  assert.match(hook, /window\.autobot\.stopSpeak\(\)/, 'talking over the answer stops it');
  assert.doesNotMatch(hook, /SpeechRecognition/);

  const voice = read('src', 'voice.js');
  assert.match(voice, /export async function transcribeSamples/);
  assert.match(voice, /transcribeAudio\(\{ wavBase64: encodeWavBase64\(samples, 16000\), lang, engine \}\)/);

  const f1 = read('electron', 'ipc', 'ipc-features.js');
  assert.match(f1, /ipcMain\.handle\('autobot:transcribeAudio', \(e, payload = \{\}\) => require\('\.\.\/voice-io'\)\.transcribe\(payload \|\| \{\}, \{ gateway: gatewayTranscribe \}\)/);
  const f2 = read('electron', 'ipc', 'ipc-features-2.js');
  assert.match(f2, /ipcMain\.handle\('autobot:speak', \(e, text\) => speaker\.speak\(text\)\)/);
  assert.match(f2, /ipcMain\.handle\('autobot:stopSpeak', \(\) => speaker\.stop\(\)\)/);
  assert.match(f2, /ipcMain\.handle\('autobot:voiceStatus'/);
  assert.doesNotMatch(f2, /spawn\('say'/, 'the old macOS-only path is gone');
  assert.match(read('electron', 'preload.js'), /voiceStatus: \(\) => ipcRenderer\.invoke\('autobot:voiceStatus'\)/);

  const bar = read('src', 'components', 'chat', 'InputBarView.jsx');
  assert.match(bar, /className=\{'voice-live ' \+ voiceMode\}/);
  assert.match(bar, /voicePhaseLabel\(voiceMode\)/);
  assert.match(bar, /title="Stop reading and listen"/);
  assert.match(bar, /onClick=\{stopVoiceMode\}/);
  assert.match(read('src', 'styles', 'workspace-panels.css'), /\.voice-live\.speaking/);
  // In the 1.7.50 section, wherever other merged entries put it.
  assert.match(read('CHANGELOG.md').split('## [1.7.50] - 2026-12-05')[1].split('\n## [')[0], /\n- \*\*Voice conversation/);
});

test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {} });
