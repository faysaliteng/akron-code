import { useCallback, useEffect, useRef } from 'react';
import { useVoiceDictation } from '../voice';
import { ask, onVoice, voiceState } from '../live-voice/client.js';
import { createLiveInsert } from '../live-voice/live-insert.mjs';
import { voiceEngineOf, voiceLangOf } from '../live-voice/settings.mjs';
import { matchesShortcut } from '../ide/shortcuts.js';

/**
 * The microphone at the message box. Voice typing: the words stand in the box while they are spoken, where the cursor
 * was; what is typed or sent meanwhile is respected. In a talk the words are shown there too, until they are sent.
 * @param {object} o { inputRef, inputText, changed(value), settings, convId, hiddenRef: this box is not the one in front, onError, onSetup }
 */
export function useComposerVoice({ inputRef, inputText, changed, settings, convId, hiddenRef, onError, onSetup }) {
  const insertRef = useRef(null);
  const changedRef = useRef(changed); changedRef.current = changed;
  const insert = useCallback(() => {
    if (!insertRef.current && inputRef.current) insertRef.current = createLiveInsert(inputRef.current, (v) => changedRef.current(v));
    return insertRef.current;
  }, [inputRef]);

  const voice = useVoiceDictation({
    engine: voiceEngineOf(settings), lang: voiceLangOf(settings), by: 'chat', onError, onSetup,
    onLive: (t) => { const i = insert(); if (i) i.text(t); },
    onTranscript: (text, { live } = {}) => {
      const i = live ? insertRef.current : insert(); insertRef.current = null;
      if (i && text) i.end(text);
    },
  });
  const { state, cancel, stop, toggle } = voice;
  const live = state !== 'idle';

  // The box was emptied (the message is sent) or shows another chat: what was still on its way belongs to neither.
  useEffect(() => { if (live && !inputText && insertRef.current && insertRef.current.put()) { insertRef.current = null; cancel(); } }, [inputText]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { insertRef.current = null; cancel(); }, [convId, cancel]);

  // The shortcut, and Esc to stop: what was said stays in the box.
  const nowRef = useRef({}); nowRef.current = { state, toggle, stop };
  useEffect(() => {
    const onKey = (e) => {
      if (hiddenRef && hiddenRef.current) return;
      const n = nowRef.current;
      if (matchesShortcut(e, 'dictate')) { e.preventDefault(); if (!e.repeat) { n.toggle(); if (inputRef.current) inputRef.current.focus(); } } else if (e.key === 'Escape' && n.state === 'recording' && !e.defaultPrevented) { e.preventDefault(); n.stop(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inputRef, hiddenRef]);

  // A talk: what is being said is shown in the empty box and leaves it again when it is sent.
  useEffect(() => {
    let shown = null;
    const clear = () => { if (shown) { shown.remove(); shown = null; } };
    return onVoice((e) => {
      if (e.kind === 'said' && !(hiddenRef && hiddenRef.current)) { const el = inputRef.current; if (!shown && el && !el.value) shown = createLiveInsert(el, (v) => changedRef.current(v)); if (shown) shown.text({ done: '', now: e.text }); } else if (e.kind === 'heard' || e.kind === 'hush') clear();
    });
  }, [inputRef, hiddenRef]);

  return voice;
}
/** In a talk: silent now, and it is your turn. */
export const stopTalkReading = () => { if (voiceState().talk) ask('hush'); else { try { window.autobot.stopSpeak(); } catch (_) {} } };
