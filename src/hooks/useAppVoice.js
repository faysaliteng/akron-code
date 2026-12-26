import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { applyVoiceSettings, ask, hasVoice, onVoice, subscribeState, voiceState } from '../live-voice/client.js';
import { stopReading } from '../live-voice/reading.js';
import { voiceEngineOf, voiceLangOf } from '../live-voice/settings.mjs';
import { callsSwoopDive, swoopdiveState } from '../utils/swoopdiveChat.js';
import { useReadAloud } from './useReadAloud.js';

const SENDS = 4000; // ms: what was said has started an answer by then, or none comes

/**
 * The voice of the app (electron/voice/service.js), as far as the chat is concerned: the settings go to it, what was
 * heard in a talk goes into the chat, new answers are read while they are written. A talk begins with the button
 * (useVoiceConversation) or by its name from the standby.
 * @param {object} o { send, stop, settings, setSettings, live, streaming, startedAt, messages, convId, onError, openSettingsAt }
 */
export function useAppVoice(o) {
  const latest = useRef(o); latest.current = o;
  const { talk } = useSyncExternalStore(subscribeState, voiceState);
  const { settings, live, streaming, startedAt, messages, convId } = o;

  useEffect(() => { applyVoiceSettings(settings); }, [settings]);

  useEffect(() => {
    if (!hasVoice()) return undefined;
    let late = null;
    const off = onVoice(async (e) => {
      const now = latest.current; const tell = (m) => { if (m && now.onError) now.onError(m); }; const halt = () => { if (now.streaming && now.stop) now.stop(); };
      if (e.kind === 'setup') { now.openSettingsAt('voice'); return; } // no speech model on this computer yet: there it is
      if (e.kind === 'note') { tell(e.text); return; }
      if (e.kind === 'error') { if (!voiceState().dictating) tell(e.text); return; }
      if (e.kind === 'stop') { halt(); return; } // "stop" in the room while an answer is written or read
      if (e.kind !== 'heard') return;
      if (e.stop || (swoopdiveState.of(now.convId).quiet && !callsSwoopDive(e.text))) { if (e.stop) halt(); ask('next'); return; } // the user stops it, or talks with somebody else
      if (e.bye) { ask('endTalk'); return; }
      try { await now.send(e.text); } catch (_) {}
      clearTimeout(late); late = setTimeout(() => { if (!latest.current.streaming && voiceState().talk === 'thinking') ask('next'); }, SENDS);
    });
    return () => { clearTimeout(late); off(); };
  }, []);

  useReadAloud({ on: settings.voiceRead === true || !!talk, live, streaming, startedAt, messages, convId });

  const setVoiceRead = useCallback((on) => { latest.current.setSettings((s) => ({ ...s, voiceRead: on })); if (!on) stopReading(); }, []);
  const engine = voiceEngineOf(settings); const lang = voiceLangOf(settings);
  const voiceOpts = useMemo(() => ({ engine, lang }), [engine, lang]);
  return { setVoiceRead, voiceOpts };
}
