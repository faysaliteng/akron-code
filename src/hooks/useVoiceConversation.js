import { useState, useRef, useEffect, useCallback, useSyncExternalStore } from 'react';
import { transcribeSamples, downsampleFloat32 } from '../voice.js';
import {
  createUtteranceDetector, frameLevel, joinFrames, speechTextFromMarkdown, nextReplyToSpeak, heardIds,
  PREROLL_FRAMES, LISTEN_OPTS, BARGE_IN_OPTS,
} from '../voice-loop.mjs';
import { callsSwoopDive, swoopdiveState } from '../utils/swoopdiveChat.js';
import { ask, hasVoice, onVoice, subscribeState, voiceState } from '../live-voice/client.js';
import { voiceEngineOf, voiceLangOf } from '../live-voice/settings.mjs';

/**
 * Hunt 53 item 6: stop everything one audio graph holds; each part may be missing (the graph
 * failed half-way) or already closed. Pure given its argument; exported for tests.
 */
export function closeAudioGraph(a) {
  if (!a) return;
  try { if (a.proc) a.proc.disconnect(); } catch (_) {}
  try { if (a.ctx) a.ctx.close(); } catch (_) {}
  try { if (a.stream) a.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
}

const SENDS = 4000; // ms: what was said has started an answer by then, or none comes

/**
 * The talk with the speech engine on this computer (electron/voice/service.js): it listens, sends when you have
 * finished, reads the answer while it is written (useReadAloud) and listens again. It begins here, or by the name
 * from the standby. This half only carries what was heard into the chat.
 */
function useLiveTalk({ latest, streaming, tell }) {
  const { talk } = useSyncExternalStore(subscribeState, voiceState);
  const streamRef = useRef(streaming); streamRef.current = streaming;
  useEffect(() => {
    if (!hasVoice()) return undefined;
    let late = null;
    const off = onVoice(async (e) => {
      const now = latest.current;
      if (e.kind === 'note') { tell(e.text); return; }
      if (e.kind === 'error') { if (!voiceState().dictating) tell(e.text); return; }
      if (e.kind === 'stop') { if (streamRef.current && now.stop) now.stop(); return; } // "stop" in the room while an answer is written or read
      if (e.kind !== 'heard') return;
      if (e.stop || (swoopdiveState.of(now.convId).quiet && !callsSwoopDive(e.text))) { if (e.stop && streamRef.current && now.stop) now.stop(); ask('next'); return; } // the user stops it, or talks with somebody else
      if (e.bye) { ask('endTalk'); return; }
      try { await now.send(e.text); } catch (_) {}
      clearTimeout(late); late = setTimeout(() => { if (!streamRef.current && voiceState().talk === 'thinking') ask('next'); }, SENDS);
    });
    return () => { clearTimeout(late); off(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return talk;
}

/**
 * Item 46i: voice conversation. Where the speech engine runs, useLiveTalk does it. Otherwise (the provider's
 * endpoint is chosen, or this app has no engine) the hook does it itself: it listens with the microphone (the same engines as
 * dictation, so it works inside Electron without the browser speech service),
 * sends what you said, reads the answer aloud, then listens again. Talking over
 * the answer, or pressing Stop, ends the reading.
 *
 * voiceMode is '' when off, otherwise the phase: starting | listening | hearing |
 * transcribing | thinking | speaking.
 */
export function useVoiceConversation({ send, stop, messages, streaming, settings, convId, onError, onSetup }) {
  const [phase, setPhaseState] = useState('');
  const phaseRef = useRef('');
  const setPhase = useCallback((p) => { phaseRef.current = p; setPhaseState(p); }, []);

  const audioRef = useRef(null); // { stream, ctx, proc, rate }
  const detRef = useRef(null);
  const capRef = useRef({ frames: [], preroll: [] });
  const roomFloorRef = useRef(undefined);
  const spokenRef = useRef(new Set());
  const sawStreamRef = useRef(false);
  const warnedRef = useRef(false);

  const latest = useRef({});
  latest.current = {
    send, stop, messages, onError, onSetup, convId,
    opts: { engine: voiceEngineOf(settings), lang: voiceLangOf(settings) },
  };
  const tell = (msg) => { if (msg && latest.current.onError) latest.current.onError(msg); };
  const live = useLiveTalk({ latest, streaming, tell });

  const closeAudio = useCallback(() => {
    const a = audioRef.current;
    audioRef.current = null;
    closeAudioGraph(a);
  }, []);

  const listen = useCallback(() => {
    detRef.current = createUtteranceDetector({ ...LISTEN_OPTS, floor: roomFloorRef.current });
    capRef.current = { frames: [], preroll: [] };
    setPhase('listening');
  }, [setPhase]);

  const finishUtterance = useCallback(async () => {
    const frames = capRef.current.frames;
    capRef.current = { frames: [], preroll: [] };
    setPhase('transcribing');
    const rate = (audioRef.current && audioRef.current.rate) || 16000;
    const samples = downsampleFloat32(joinFrames(frames), rate, 16000);
    let text = '';
    try {
      if (samples.length >= 4800) text = await transcribeSamples(samples, latest.current.opts); // under 0.3 s is a cough, not a question
    } catch (e) {
      tell((e && e.message) || 'Voice mode could not understand that recording.');
    }
    if (!phaseRef.current) return; // turned off meanwhile
    if (!text || (swoopdiveState.of(latest.current.convId).quiet && !callsSwoopDive(text))) { listen(); return; } // the user talks with somebody else
    sawStreamRef.current = false;
    setPhase('thinking');
    try { await latest.current.send(text); } catch (_) {}
  }, [listen, setPhase]); // eslint-disable-line react-hooks/exhaustive-deps

  const onFrame = useCallback((frame, ms) => {
    const p = phaseRef.current;
    const det = detRef.current;
    if (!det) return;
    const cap = capRef.current;
    const level = frameLevel(frame);
    if (p === 'listening' || p === 'speaking') {
      cap.preroll.push(frame);
      if (cap.preroll.length > PREROLL_FRAMES) cap.preroll.shift();
      const ev = det.feed(level, ms);
      if (p === 'listening' && !det.inSpeech) roomFloorRef.current = det.floor;
      if (ev !== 'start') return;
      if (p === 'speaking') {
        // You started talking over the answer: stop reading and listen from here.
        try { window.autobot && window.autobot.stopSpeak && window.autobot.stopSpeak(); } catch (_) {}
        detRef.current = createUtteranceDetector({ ...LISTEN_OPTS, floor: roomFloorRef.current, inSpeech: true });
      }
      capRef.current = { frames: cap.preroll.slice(), preroll: [] };
      setPhase('hearing');
      return;
    }
    if (p === 'hearing') {
      cap.frames.push(frame);
      if (det.feed(level, ms) === 'end') finishUtterance();
    }
  }, [finishUtterance, setPhase]);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  const speakReply = useCallback(async (markdown) => {
    const text = speechTextFromMarkdown(markdown);
    const api = window.autobot;
    if (!text || !api || !api.speak) { listen(); return; }
    detRef.current = createUtteranceDetector(BARGE_IN_OPTS);
    capRef.current = { frames: [], preroll: [] };
    setPhase('speaking');
    let res = null;
    try { res = await api.speak(text); } catch (e) { res = { ok: false, error: e && e.message }; }
    if (res && !res.ok && res.error && !warnedRef.current) { warnedRef.current = true; tell(res.error); }
    if (phaseRef.current === 'speaking') listen();
  }, [listen, setPhase]); // eslint-disable-line react-hooks/exhaustive-deps

  // Read the answer once the reply has finished streaming.
  useEffect(() => {
    if (phaseRef.current !== 'thinking') return;
    if (streaming) { sawStreamRef.current = true; return; }
    const reply = nextReplyToSpeak(messages, spokenRef.current);
    if (reply) { spokenRef.current.add(reply.id); if (swoopdiveState.of(latest.current.convId).quiet) listen(); else speakReply(reply.text); return; } // nothing is read aloud into a call
    if (sawStreamRef.current) { sawStreamRef.current = false; listen(); } // the turn ended with no answer (stopped or failed)
  }, [messages, streaming, speakReply, listen]);

  // Opening another chat must not read its old answers.
  useEffect(() => { spokenRef.current = heardIds(latest.current.messages); }, [convId]);

  const stopVoiceMode = useCallback(() => {
    if (voiceState().talk) { ask('endTalk'); return; }
    setPhase('');
    detRef.current = null;
    capRef.current = { frames: [], preroll: [] };
    closeAudio();
    try { window.autobot && window.autobot.stopSpeak && window.autobot.stopSpeak(); } catch (_) {}
  }, [closeAudio, setPhase]);

  const startVoiceMode = useCallback(async () => {
    if (phaseRef.current || voiceState().talk) return;
    if (latest.current.opts.engine === 'local' && hasVoice()) {
      const r = await ask('talk');
      if (r.ok) return;
      if (r.setup) { if (latest.current.onSetup) latest.current.onSetup(); return; }
      if (!r.none) { tell(r.error); return; }
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      tell('Microphone access is unavailable here, so voice mode cannot listen.');
      return;
    }
    setPhase('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      // Hunt 53 item 6: hold the stream at once, so closeAudio() in the catch below stops the
      // microphone tracks even when the audio graph fails to build (the red mic light stayed on).
      audioRef.current = { stream, ctx: null, proc: null, rate: 16000 };
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC({ sampleRate: 16000 });
      const rate = ctx.sampleRate || 16000;
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(1024, 1, 1);
      proc.onaudioprocess = (ev) => {
        const ch = ev.inputBuffer.getChannelData(0);
        onFrameRef.current(new Float32Array(ch), (ch.length / rate) * 1000);
      };
      src.connect(proc);
      proc.connect(ctx.destination);
      audioRef.current = { stream, ctx, proc, rate };
    } catch (e) {
      closeAudio();
      setPhase('');
      tell('Voice mode needs the microphone: ' + ((e && e.message) || 'permission was refused.'));
      return;
    }
    if (!phaseRef.current) { closeAudio(); return; } // turned off while the microphone opened
    spokenRef.current = heardIds(latest.current.messages);
    warnedRef.current = false;
    try {
      const st = window.autobot && window.autobot.voiceStatus ? await window.autobot.voiceStatus() : null;
      if (st && st.speak && !st.speak.engine && st.speak.message) { warnedRef.current = true; tell(st.speak.message + ' Answers still appear in the chat.'); }
    } catch (_) {}
    if (phaseRef.current === 'starting') listen();
  }, [closeAudio, listen, setPhase]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => {
    closeAudio();
    if (phaseRef.current) { try { window.autobot && window.autobot.stopSpeak && window.autobot.stopSpeak(); } catch (_) {} }
  }, [closeAudio]);

  return { voiceMode: phase || live, liveTalk: !!live, startVoiceMode, stopVoiceMode };
}
