'use strict';
// Item 46i: voice conversation, main-process half.
//  - Speaking: macOS `say`, Windows PowerShell System.Speech, Linux spd-say /
//    espeak-ng / espeak. Text always goes on stdin (or after `--` for spd-say),
//    never into a command line a shell reads.
//  - Listening: one transcribe() that walks the engines in order: the provider's
//    transcription endpoint (gateway), a local whisper.cpp binary with a model
//    already on disk, then the built-in Whisper model that runs in the window.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn: realSpawn } = require('child_process');

const MAX_SPOKEN_CHARS = 4000;
const LISTEN_HELP = 'Voice mode could not turn your speech into text. Add an OpenAI or Groq key in Settings, install whisper.cpp (whisper-cli) with a ggml model, or set the voice recognition engine to Auto in Settings → Voice & Dictation.';

// GUI apps on macOS start with a short PATH; Homebrew and ~/.local/bin hold whisper-cli.
function extraDirs(home) {
  return ['/opt/homebrew/bin', '/usr/local/bin', path.join(home || os.homedir(), '.local', 'bin')];
}

function defaultWhich(cmd, { platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  if (platform !== 'win32') dirs.push(...extraDirs(home));
  const exts = platform === 'win32' ? ['', ...String(env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      try {
        if (!fs.statSync(p).isFile()) continue;
        if (platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
        return p;
      } catch (_) {}
    }
  }
  return null;
}

// A fixed script: the answer is read from stdin, so nothing the model wrote is ever parsed by PowerShell.
const WIN_SPEAK_SCRIPT = '[Console]::InputEncoding=[System.Text.Encoding]::UTF8;Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;$s.Speak([Console]::In.ReadToEnd())';

const WIN_SILENT = 'Windows could not read the answer aloud. Check that a loudspeaker or headphones are connected and that a voice is installed (Windows Settings, Time & language, Speech).';

/** Pick the read-aloud command for this platform. Returns { engine, cmd, mode, stopArgs? } or { engine: null, message }. */
function pickSpeaker({ platform = process.platform, which = (c) => defaultWhich(c, { platform }) } = {}) {
  if (platform === 'darwin') {
    const say = which('say');
    return say ? { engine: 'say', cmd: say, mode: 'stdin' } : { engine: null, message: 'macOS `say` was not found, so answers cannot be read aloud.' };
  }
  if (platform === 'win32') {
    const ps = which('powershell.exe') || which('powershell');
    return ps ? { engine: 'powershell', cmd: ps, mode: 'stdin' } : { engine: null, message: 'Windows PowerShell was not found, so answers cannot be read aloud.' };
  }
  const spd = which('spd-say');
  if (spd) return { engine: 'spd-say', cmd: spd, mode: 'args', stopArgs: ['-C'] };
  for (const name of ['espeak-ng', 'espeak']) {
    const bin = which(name);
    if (bin) return { engine: name, cmd: bin, mode: 'stdin' };
  }
  return { engine: null, message: 'No speech program was found, so answers cannot be read aloud. Install speech-dispatcher (spd-say) or espeak-ng, then turn voice mode on again.' };
}

/** Text that is safe and short enough to read aloud: no control characters, capped length. */
function cleanSpokenText(text) {
  return String(text == null ? '' : text)
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, MAX_SPOKEN_CHARS);
}

/** The exact process to start for one answer: { cmd, args, stdin }. */
function buildSpeakJob(text, speaker) {
  if (speaker.engine === 'say') return { cmd: speaker.cmd, args: ['-f', '-'], stdin: text };
  if (speaker.engine === 'powershell') return { cmd: speaker.cmd, args: ['-NoProfile', '-NonInteractive', '-Command', WIN_SPEAK_SCRIPT], stdin: text };
  if (speaker.engine === 'spd-say') return { cmd: speaker.cmd, args: ['-w', '--', text], stdin: null }; // `--`: a reply starting with "-" is not an option
  return { cmd: speaker.cmd, args: ['--stdin'], stdin: text }; // espeak-ng / espeak
}

/** One speaker per app: a new answer or stop() ends the one being read. speak() resolves when reading ends. */
function createSpeaker({ platform = process.platform, which, spawn = realSpawn } = {}) {
  let picked = null;
  let current = null;
  // Only a program that was found is kept: the words for "none" tell the person to install one and try again.
  const speaker = () => (picked && picked.engine ? picked : (picked = pickSpeaker({ platform, ...(which ? { which } : {}) })));
  function stop() {
    const cur = current;
    current = null;
    if (!cur) return { ok: true, stopped: false };
    cur.stopped = true;
    try { cur.child.kill(); } catch (_) {}
    const sp = speaker();
    if (sp.stopArgs) { try { spawn(sp.cmd, sp.stopArgs, { stdio: 'ignore', windowsHide: true }); } catch (_) {} }
    return { ok: true, stopped: true };
  }
  function speak(text) {
    const clean = cleanSpokenText(text);
    const sp = speaker();
    if (!sp.engine) return Promise.resolve({ ok: false, error: sp.message });
    if (!clean) return Promise.resolve({ ok: false, engine: sp.engine, error: 'Nothing to read aloud.' });
    stop();
    const job = buildSpeakJob(clean, sp);
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(job.cmd, job.args, { stdio: [job.stdin == null ? 'ignore' : 'pipe', 'ignore', 'ignore'], windowsHide: true });
      } catch (err) {
        resolve({ ok: false, engine: sp.engine, error: `Could not read the answer aloud: ${err.message}` });
        return;
      }
      const entry = { child, stopped: false };
      current = entry;
      const done = (res) => { if (current === entry) current = null; resolve(res); };
      child.once('error', (err) => done({ ok: false, engine: sp.engine, error: `Could not read the answer aloud with ${sp.engine}: ${err.message}` }));
      child.once('close', (code) => {
        if (entry.stopped) done({ ok: true, engine: sp.engine, stopped: true });
        else if (code === 0 || code == null) done({ ok: true, engine: sp.engine });
        else done({ ok: false, engine: sp.engine, error: sp.engine === 'powershell' ? WIN_SILENT : `${sp.engine} stopped with code ${code}.` });
      });
      if (job.stdin != null && child.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.end(job.stdin, 'utf8');
      }
    });
  }
  return { speak, stop, status: () => { const sp = speaker(); return { engine: sp.engine, message: sp.message || '' }; }, isSpeaking: () => !!current };
}

// ---------- listening ----------

const WHISPER_BINS = ['whisper-cli', 'whisper-cpp', 'whisper.cpp'];
const MODEL_RANK = ['base.en', 'base', 'small.en', 'small', 'tiny.en', 'tiny', 'medium.en', 'medium', 'large-v3-turbo'];

function modelDirs({ home = os.homedir(), env = process.env } = {}) {
  const autobotHome = env.AUTOBOT_HOME || path.join(home, '.autobot');
  return [
    path.join(autobotHome, 'models', 'whisper'),
    path.join(home, '.cache', 'whisper.cpp'),
    path.join(home, '.cache', 'whisper'),
    path.join(home, 'whisper.cpp', 'models'),
    path.join(home, '.local', 'share', 'whisper.cpp'),
    '/opt/homebrew/share/whisper-cpp',
    '/usr/local/share/whisper-cpp',
    '/usr/share/whisper.cpp/models',
  ];
}

function rankModel(name) {
  const size = name.replace(/^ggml-/, '').replace(/\.bin$/, '').replace(/-q\d.*$/, '');
  const i = MODEL_RANK.indexOf(size);
  return i === -1 ? MODEL_RANK.length : i;
}

/** A model already on disk: the explicit path, else the best ggml-*.bin in the usual folders. Never downloads. */
function findWhisperModel({ modelPath = '', dirs = modelDirs(), listDir = (d) => fs.readdirSync(d), exists = (p) => fs.existsSync(p) } = {}) {
  if (modelPath && exists(modelPath)) return modelPath;
  for (const dir of dirs) {
    let names = [];
    try { names = listDir(dir) || []; } catch (_) { continue; }
    const models = names.filter((n) => /^ggml-[\w.-]+\.bin$/i.test(n) && !/for-tests|encoder/i.test(n));
    if (!models.length) continue;
    models.sort((a, b) => rankModel(a) - rankModel(b) || a.localeCompare(b));
    return path.join(dir, models[0]);
  }
  return null;
}

/** whisper.cpp when both a binary and a model are present, else null. */
function findWhisperCpp({ which = (c) => defaultWhich(c), env = process.env, ...modelOpts } = {}) {
  let bin = null;
  for (const name of WHISPER_BINS) { bin = which(name); if (bin) break; }
  if (!bin) return null;
  const model = findWhisperModel({ modelPath: env.AKRON_WHISPER_MODEL || env.WHISPER_CPP_MODEL || '', ...modelOpts });
  return model ? { bin, model } : null;
}

/** The order engines are tried in for one recording. 'built-in' means the Whisper model inside the window. */
function listenPlan(preference = 'auto', { whisperCpp = null } = {}) {
  if (preference === 'gateway') return ['gateway'];
  const local = [whisperCpp ? 'whisper-cpp' : null, 'built-in'].filter(Boolean);
  return preference === 'local' ? local : ['gateway', ...local];
}

const NON_SPEECH = /\[[^\]]*\]|\([a-z_ ]*\)/gi;
function cleanTranscript(text) {
  return String(text || '').replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
}

function whisperLang(lang) {
  const two = String(lang || '').slice(0, 2).toLowerCase();
  return /^[a-z]{2}$/.test(two) ? two : 'auto';
}

const MAX_WHISPER_OUT = 1024 * 1024; // characters of transcript kept from whisper.cpp's stdout
const MAX_WAV_B64 = 40 * 1024 * 1024; // base64 characters of one recording (about 30 MB of WAV, 15 minutes at 16 kHz mono)

/** Run whisper.cpp on one WAV recording. Arguments only, no shell; the temp file is always removed. */
function runWhisperCpp({ bin, model }, wav, { lang = 'en-US', spawn = realSpawn, tmpRoot = os.tmpdir(), timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    let dir = '';
    try {
      dir = fs.mkdtempSync(path.join(tmpRoot, 'akron-voice-'));
      const file = path.join(dir, 'speech.wav');
      fs.writeFileSync(file, wav);
      const child = spawn(bin, ['-m', model, '-f', file, '-nt', '-np', '-l', whisperLang(lang)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      let out = '';
      const timer = setTimeout(() => { try { child.kill(); } catch (_) {} }, timeoutMs);
      const finish = (text) => {
        clearTimeout(timer);
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
        resolve(text);
      };
      // A transcript is a few kilobytes; a runaway program must not fill memory.
      if (typeof child.stdout.setEncoding === 'function') child.stdout.setEncoding('utf8'); // multi-byte characters split across chunks stay whole
      child.stdout.on('data', (d) => { if (out.length < MAX_WHISPER_OUT) out += d; else { try { child.kill(); } catch (_) {} } });
      child.once('error', () => finish(''));
      child.once('close', (code) => finish(code === 0 ? cleanTranscript(out) : ''));
    } catch (_) {
      if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
      resolve('');
    }
  });
}

/**
 * Turn one recording into text. `gateway(payload)` resolves { ok, text } or null.
 * Returns { ok: true, text, engine } | { ok: false, fallback: 'local-whisper' } (the window runs
 * its built-in model) | { ok: false, error } when nothing allowed by the setting could listen.
 */
async function transcribe(payload = {}, { gateway = async () => null, findLocal = () => findWhisperCpp(), runLocal = runWhisperCpp } = {}) {
  const wavB64 = String(payload.wavBase64 || '');
  if (!wavB64) return { ok: false, fallback: 'local-whisper' };
  if (wavB64.length > MAX_WAV_B64) return { ok: false, error: 'That recording is too long. Record a shorter one.' };
  const whisperCpp = payload.engine === 'gateway' ? null : findLocal();
  for (const engine of listenPlan(payload.engine || 'auto', { whisperCpp })) {
    if (engine === 'built-in') return { ok: false, fallback: 'local-whisper' };
    try {
      if (engine === 'gateway') {
        const res = await gateway(payload);
        if (res && res.ok && res.text) return { ...res, engine: res.engine || 'gateway' };
      } else {
        const text = await runLocal(whisperCpp, Buffer.from(wavB64, 'base64'), { lang: payload.lang });
        if (text) return { ok: true, text, engine: 'whisper-cpp' };
      }
    } catch (_) {}
  }
  return { ok: false, error: LISTEN_HELP };
}

module.exports = {
  MAX_WAV_B64,
  MAX_WHISPER_OUT,
  MAX_SPOKEN_CHARS,
  LISTEN_HELP,
  WIN_SPEAK_SCRIPT,
  defaultWhich,
  pickSpeaker,
  cleanSpokenText,
  buildSpeakJob,
  createSpeaker,
  findWhisperModel,
  findWhisperCpp,
  listenPlan,
  cleanTranscript,
  whisperLang,
  runWhisperCpp,
  transcribe,
};
