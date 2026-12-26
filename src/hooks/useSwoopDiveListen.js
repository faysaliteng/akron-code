import { useCallback, useEffect, useRef, useState } from 'react';
import { createUtteranceDetector, frameLevel, joinFrames, PREROLL_FRAMES, LISTEN_OPTS, BARGE_IN_OPTS } from '../voice-loop.mjs';
import { downsampleFloat32, transcribeSamples } from '../voice';
import { ask, hasVoice, onVoice } from '../live-voice/client.js';

/**
 * SwoopDive's full-duplex ear: the microphone stays open while the agent works. The moment speech
 * starts, `onInterrupt` fires (barge-in: the run pauses before its next action, and anything Akron is
 * reading aloud stops); when the utterance ends it is transcribed on this machine (whisper.cpp or the
 * built-in Whisper, through Akron's own voice path) and `onUtterance(text)` gets the words. Nothing is
 * recorded to disk: frames live in memory until they are transcribed, then they are dropped.
 *
 * While Akron speaks, the stricter barge-in detector is used so the speaker's own sound does not
 * count as the user talking.
 *
 * Only one part of the app listens at a time (electron/voice/): the standby makes room for this ear, and while the user
 * types by voice somewhere else it lets go of the microphone and takes it back afterwards.
 */
export function useSwoopDiveListen({ engine = 'local', lang = '', onInterrupt, onUtterance, onError, speaking = false, onAudio = null } = {}) {
  const [state, setState] = useState('off'); // off | waiting (somebody else listens) | starting | listening | hearing | transcribing
  const stateRef = useRef('off');
  const audioRef = useRef(null);
  const detRef = useRef(null);
  const capRef = useRef({ frames: [], preroll: [] });
  const floorRef = useRef(LISTEN_OPTS.minLevel / LISTEN_OPTS.ratio);
  const cbs = useRef({ onInterrupt, onUtterance, onError, engine, lang, speaking, onAudio });
  cbs.current = { onInterrupt, onUtterance, onError, engine, lang, speaking, onAudio };

  const set = useCallback((s) => { stateRef.current = s; setState(s); }, []);

  const closeAudio = useCallback(() => {
    const a = audioRef.current;
    audioRef.current = null;
    if (!a) return;
    try { a.proc && (a.proc.onaudioprocess = null); a.proc && a.proc.disconnect(); } catch (_) {}
    try { a.ctx && a.ctx.close(); } catch (_) {}
    try { a.stream && a.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
  }, []);

  const finishUtterance = useCallback(async () => {
    const frames = capRef.current.frames;
    capRef.current = { frames: [], preroll: [] };
    set('transcribing');
    const rate = (audioRef.current && audioRef.current.rate) || 16000;
    const samples = downsampleFloat32(joinFrames(frames), rate, 16000);
    let text = '';
    try {
      if (samples.length >= 4800) text = await transcribeSamples(samples, { engine: cbs.current.engine, lang: cbs.current.lang }); // under 0.3 s is a cough
    } catch (e) { if (cbs.current.onError) cbs.current.onError((e && e.message) || 'SwoopDive could not understand that.'); }
    if (stateRef.current !== 'transcribing') return;
    detRef.current = createUtteranceDetector({ ...(cbs.current.speaking ? BARGE_IN_OPTS : LISTEN_OPTS), floor: floorRef.current });
    set('listening');
    if (text && cbs.current.onUtterance) cbs.current.onUtterance(text);
  }, [set]);

  const onFrame = useCallback((frame, ms) => {
    const s = stateRef.current;
    const det = detRef.current;
    if (!det || s === 'off' || s === 'waiting' || s === 'starting' || s === 'transcribing') return;
    // Full duplex with a live run: the raw microphone frames (16 kHz float) also go to the realtime session.
    if (cbs.current.onAudio) { try { cbs.current.onAudio(frame, (audioRef.current && audioRef.current.rate) || 16000); } catch (_) {} }
    const cap = capRef.current;
    const level = frameLevel(frame);
    if (s === 'listening') {
      cap.preroll.push(frame);
      if (cap.preroll.length > PREROLL_FRAMES) cap.preroll.shift();
      const ev = det.feed(level, ms);
      if (!det.inSpeech) floorRef.current = det.floor;
      if (ev !== 'start') return;
      capRef.current = { frames: cap.preroll.slice(), preroll: [] };
      set('hearing');
      if (cbs.current.onInterrupt) cbs.current.onInterrupt();
      return;
    }
    if (s === 'hearing') {
      cap.frames.push(frame);
      if (det.feed(level, ms) === 'end') finishUtterance();
    }
  }, [finishUtterance, set]);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  const letGo = useCallback((s) => {
    set(s);
    detRef.current = null;
    capRef.current = { frames: [], preroll: [] };
    closeAudio();
  }, [closeAudio, set]);
  const stop = useCallback(() => {
    if (stateRef.current !== 'off' && hasVoice()) ask('ear', { on: false });
    letGo('off');
  }, [letGo]);

  const open = useCallback(async () => {
    if (stateRef.current !== 'waiting') return;
    set('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      audioRef.current = { stream, ctx: null, proc: null, rate: 16000 };
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC({ sampleRate: 16000 });
      const rate = ctx.sampleRate || 16000;
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(1024, 1, 1);
      proc.onaudioprocess = (ev) => { const ch = ev.inputBuffer.getChannelData(0); onFrameRef.current(new Float32Array(ch), (ch.length / rate) * 1000); };
      src.connect(proc);
      proc.connect(ctx.destination);
      audioRef.current = { stream, ctx, proc, rate };
    } catch (e) {
      stop();
      if (cbs.current.onError) cbs.current.onError('Listening needs the microphone: ' + ((e && e.message) || 'permission was refused.'));
      return;
    }
    if (stateRef.current !== 'starting') { closeAudio(); return; } // switched off while the microphone opened
    detRef.current = createUtteranceDetector({ ...LISTEN_OPTS, warmupMs: 400 });
    capRef.current = { frames: [], preroll: [] };
    set('listening');
  }, [closeAudio, set, stop]);

  const start = useCallback(async () => {
    if (stateRef.current !== 'off') return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { if (cbs.current.onError) cbs.current.onError('Microphone access is unavailable here.'); return; }
    set('waiting');
    const r = hasVoice() ? await ask('ear', { on: true }) : null;
    if (!r || !r.ok || r.has) open();
  }, [open, set]);
  useEffect(() => onVoice((e) => {
    if (e.kind !== 'ear' || stateRef.current === 'off') return;
    if (e.on) open(); else letGo('waiting');
  }), [open, letGo]);

  // The stricter detector while Akron speaks, the quick one otherwise.
  useEffect(() => {
    if (stateRef.current !== 'listening') return;
    detRef.current = createUtteranceDetector({ ...(speaking ? BARGE_IN_OPTS : LISTEN_OPTS), floor: floorRef.current });
  }, [speaking]);

  useEffect(() => () => { if (stateRef.current !== 'off' && hasVoice()) ask('ear', { on: false }); stateRef.current = 'off'; closeAudio(); }, [closeAudio]); // also while the microphone is still being asked for

  return { state, start, stop };
}

export default useSwoopDiveListen;
