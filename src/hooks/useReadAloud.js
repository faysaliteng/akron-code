import { useEffect, useRef } from 'react';
import { ask, voiceState } from '../live-voice/client.js';
import { followReading, renameReading, stopReading } from '../live-voice/reading.js';
import { heardIds } from '../voice-loop.mjs';
import { extractMessageText } from '../utils/appHelpers.jsx';
import { swoopdiveState } from '../utils/swoopdiveChat.js';

/** The answer so far, a blank line where a tool worked in between, so that two sentences do not run into one. */
export function liveAnswerText(live) {
  if (!live) return '';
  const parts = (live.segments || []).filter((s) => s && s.type === 'text' && s.text).map((s) => s.text);
  return parts.length ? parts.join('\n\n') : String(live.content || '');
}
/** The same of a message that is finished. */
export const answerText = (m) => liveAnswerText(m) || extractMessageText(m);

/**
 * Reads new answers aloud while they are written: with the switch "Read new answers aloud", and always in a talk.
 * An answer that was there before, or that another chat gets, is not read.
 */
export function useReadAloud({ on, live, streaming, startedAt = 0, messages, convId }) {
  const run = useRef({ key: '', n: 0, conv: convId, known: null, was: false });
  if (!run.current.known) run.current.known = heardIds(messages);

  useEffect(() => { // another chat: what was read belongs to the one before
    const r = run.current; if (r.conv === convId) return;
    if (r.key) stopReading();
    // The first message makes a chat of its own, so an answer that has only just begun is the one that was asked for here.
    Object.assign(r, { conv: convId, key: '', known: heardIds(messages), was: streaming && Date.now() - (Number(startedAt) || 0) > 2000 });
  }, [convId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const r = run.current; if (r.conv !== convId) return;
    const wants = on && !swoopdiveState.of(convId).quiet; // nothing is read aloud into a call
    if (streaming) {
      if (!r.was) { r.was = true; r.key = `live:${convId}:${++r.n}`; r.known = heardIds(messages); if (wants) ask('warm'); }
      if (wants && live && r.key) followReading(r.key, liveAnswerText(live));
      return;
    }
    if (!r.was) { r.known = heardIds(messages); return; }
    const fresh = [...(messages || [])].reverse().find((m) => m && m.role === 'assistant' && !r.known.has(m.id));
    const key = r.key; r.was = false; r.key = ''; r.known = heardIds(messages);
    if (!wants) return;
    if (fresh) { renameReading(key, fresh.id); followReading(fresh.id, answerText(fresh), true); }
    if (voiceState().talk === 'thinking') ask('next'); // nothing to read (stopped, failed, only a picture): the user's turn
  }, [on, live, streaming, messages, convId]);

}
