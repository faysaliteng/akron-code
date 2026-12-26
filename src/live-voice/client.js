// The window's half of the voice (the other half: electron/voice/service.js): it opens the microphone when it is told
// to, plays what is read aloud, and tells the components what is going on. There is one of it per window. Nothing here
// runs until somebody uses the voice: no microphone, no audio graph, no speech process.
import { getUiLocale, tf } from '../i18n-dom.js';
import { servicePatch } from './settings.mjs';

const OFF = Object.freeze({ standby: false, mic: false, ready: false, dictating: '', talk: '', by: '', reading: '', name: 'Akron' });
let state = OFF; let at = 0; let listening = false; const states = new Set(); const events = new Set();
const api = () => (typeof window !== 'undefined' && window.autobot && window.autobot.voice ? window.autobot : null);
export const hasVoice = () => !!api();
export const ask = async (op, payload) => { const a = api(); if (!a) return { ok: false, none: true }; attach(); try { return (await a.voice(op, payload)) || { ok: false }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } };

export const voiceState = () => state;
/** How far the service's news have come: an answer can be here before the news that were sent ahead of it. */
export const voiceAt = () => at;
export function subscribeState(fn) { states.add(fn); return () => states.delete(fn); }
/** Everything the service tells this window: { kind: 'text' | 'final' | 'said' | 'heard' | 'stop' | 'hush' | 'get' | 'ear' | 'error', ... } */
export function onVoice(fn) { attach(); events.add(fn); return () => events.delete(fn); }
const tell = (e) => { for (const f of [...events]) { try { f(e); } catch (_) {} } };

function attach() {
  const a = api(); if (listening || !a || !a.onEvent) return; listening = true;
  a.onEvent((e) => {
    if (!e || e.type !== 'voice') return;
    if (e.kind === 'mic') { mic(e.on); return; } if (e.kind === 'sound') { play(e); return; } if (e.kind === 'speak') { speak(e); return; }
    if (e.kind === 'hush') silence();
    if (e.kind === 'state') { const next = {}; for (const k of Object.keys(OFF)) next[k] = e[k]; state = next; at = e.at || 0; for (const f of [...states]) f(); if (e.called) tell({ kind: 'called' }); if (e.error) tell({ kind: 'error', text: tf(e.error) }); return; }
    tell(e);
  });
}

/** Something was asked for that needs a speech model, and there is none: the app shows where to get one. */
export const needModel = () => tell({ kind: 'setup' });

let sent = '';
/** The settings, told to the service when they change. With the standby off and no voice in use this starts nothing. */
export function applyVoiceSettings(settings) { const patch = servicePatch(settings); const key = JSON.stringify(patch); if (key === sent) return; sent = key; ask('use', patch); }

// ---- the microphone: open only while the service wants it ----------------------------------------------------------
let wanted = 0; let line = null; let watching = false;
const shut = (l) => { if (!l) return; try { l.stream.getTracks().forEach((t) => t.stop()); } catch (_) {} try { l.from && l.from.disconnect(); } catch (_) {} try { l.ctx && l.ctx.close(); } catch (_) {} };
async function mic(on) {
  const mine = ++wanted; const was = line; line = null; shut(was);
  if (!on) { ask('micClosed'); return; }
  let l = null;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
    l = { stream, ctx: null, from: null }; if (mine !== wanted) { shut(l); return; } line = l;
    l.ctx = new AudioContext({ sampleRate: 16000 }); await l.ctx.audioWorklet.addModule(new URL('voice/mic-worklet.js', document.baseURI).href); if (mine !== wanted) { shut(l); return; }
    const node = new window.AudioWorkletNode(l.ctx, 'samples', { numberOfOutputs: 0 }); node.port.onmessage = (e) => { if (mine === wanted) window.autobot.voiceSound(e.data); };
    l.from = l.ctx.createMediaStreamSource(stream); l.from.connect(node); await l.ctx.resume();
    stream.getAudioTracks()[0].addEventListener('ended', () => { if (mine === wanted) failed(tf('The microphone was unplugged.')); });
    if (!watching) { watching = true; let late; navigator.mediaDevices.addEventListener('devicechange', () => { clearTimeout(late); late = setTimeout(() => { if (state.standby && !state.mic) ask('devices'); }, 800); }); } // another microphone is there
  } catch (e) {
    shut(l); if (mine !== wanted) return; line = null;
    failed(e && e.name === 'NotAllowedError' ? tf('Akron Code may not use the microphone. Allow it in the privacy settings of this computer.') : e && e.name === 'NotFoundError' ? tf('This computer has no microphone.') : tf('The microphone cannot be opened.'));
  }
}
const failed = (error) => { wanted++; shut(line); line = null; ask('micFailed', { error }); };

// ---- reading aloud: sentence after sentence, without a gap ----------------------------------------------------------
let out = null; let until = 0; let playing = []; let turn = 0;
function play({ samples, rate, n }) {
  if (!samples || !samples.length) { spoken(n); return; }
  if (!out) out = new AudioContext(); out.resume(); const b = out.createBuffer(1, samples.length, rate); b.copyToChannel(samples instanceof Float32Array ? samples : new Float32Array(samples), 0);
  const s = out.createBufferSource(); s.buffer = b; s.connect(out.destination); const at = Math.max(out.currentTime + 0.03, until); s.start(at); until = at + b.duration + 0.12; playing.push(s);
  if (!first) { first = performance.now(); tell({ kind: 'sounds' }); }
  s.onended = () => { playing = playing.filter((x) => x !== s); if (!playing.length) { spoken(n); setTimeout(() => { if (!playing.length && out) out.suspend(); }, 500); } };
}
let first = 0;
const spoken = (n) => { first = 0; ask('spoken', { n }); };
const languageName = (lang) => { try { return new Intl.DisplayNames([getUiLocale() || 'en'], { type: 'language' }).of(lang); } catch (_) { return lang; } };
/** The computer's own voice, for a language the natural ones do not speak or while they are not there. Only voices that work without the internet. */
async function speak({ text, lang, n }) {
  const mine = turn; const synth = window.speechSynthesis; const all = synth ? await voices(synth) : []; if (mine !== turn) return;
  if (!all.length) { const a = window.autobot; if (a && a.speak) { try { const r = await a.speak(text); if (r && !r.ok && r.error) once(r.error); } catch (_) {} } if (mine === turn) spoken(n); return; } // Linux: the computer's speech program
  const own = all.filter((v) => v.localService && v.lang.toLowerCase().split(/[-_]/)[0] === lang);
  if (!own.length) { once(tf('This computer has no voice for {language}. Its system settings may offer one to add.', { language: languageName(lang) })); if (mine === turn) spoken(n); return; } // another language's voice would spell it out
  const u = new window.SpeechSynthesisUtterance(text); u.lang = own[0].lang; u.voice = own.find((v) => v.default) || own[0]; u.onend = u.onerror = () => { if (mine === turn && !synth.pending) spoken(n); }; synth.speak(u);
}
/** The list of voices comes a moment after it was asked for the first time. */
const voices = (synth) => { const now = synth.getVoices(); if (now.length) return Promise.resolve(now); return new Promise((done) => { const f = () => { clearTimeout(t); synth.removeEventListener('voiceschanged', f); done(synth.getVoices()); }; const t = setTimeout(f, 700); synth.addEventListener('voiceschanged', f); }); };
const told = new Set(); function once(text) { if (!text || told.has(text)) return; told.add(text); tell({ kind: 'note', text }); }
function silence() { turn++; first = 0; for (const s of playing) { s.onended = null; try { s.stop(); } catch (_) {} } playing = []; until = 0; if (out) out.suspend(); try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (_) {} try { window.autobot.stopSpeak && window.autobot.stopSpeak(); } catch (_) {} }

// ---- voice typing ----------------------------------------------------------------------------------------------------
let ids = 0;
/**
 * What is said is written while it is said. → { ok, stop(), cancel() }, or { ok: false, setup } without a speech model,
 * { ok: false, none } where this app has no speech engine. onText({ done, now }): done stays, now may still change.
 */
export async function dictate({ by = '', onText = () => {}, onSpeech = () => {}, onEnd = () => {} } = {}) {
  const id = `d${++ids}-${Math.random().toString(36).slice(2, 7)}`; let over = false;
  const off = onVoice((e) => { if (e.id !== id || over) return; if (e.kind === 'text') onText({ done: e.done, now: e.now }); else if (e.kind === 'speech') onSpeech(); else if (e.kind === 'final') { over = true; off(); onEnd(e.text); } });
  const r = await ask('dictate', { id, by }); if (!r.ok) { off(); return r; }
  return { ok: true, ready: r.ready, model: r.model, stop: () => ask('finish', { id }), cancel: () => { if (over) return; over = true; off(); ask('finish', { id, drop: true }); } };
}
