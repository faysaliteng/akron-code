import React, { useSyncExternalStore } from 'react';
import { Icon } from '../Icon.jsx';
import { hasVoice } from '../../live-voice/client.js';
import { isReading, subscribeReading, toggleReading } from '../../live-voice/reading.js';
import { answerText } from '../../hooks/useReadAloud.js';

/** The small speaker at an answer: reads it aloud, and is silent again on the second press. A component of its own, so that only the answer that begins or ends to be read is drawn anew. */
export function ReadAloudButton({ m, style = 'compact' }) {
  const on = useSyncExternalStore(subscribeReading, () => isReading(m.id));
  if (!hasVoice()) return null;
  return (
    <button type="button" className={'response-action-btn read-aloud' + (on ? ' reading' : '')} aria-pressed={on} title={on ? 'Stop reading' : 'Read aloud'} onMouseDown={(e) => e.preventDefault()} onClick={() => toggleReading(m.id, answerText(m))}>
      <Icon name={on ? 'Stop' : 'Volume'} size={11} />
      {style !== 'icons-only' && <span>{on ? 'Stop' : 'Read'}</span>}
    </button>
  );
}
