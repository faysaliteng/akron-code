import React from 'react';
import { Icon } from '../Icon.jsx';
import { fmtTime } from '../../utils/intl.js';
import { tr as tf } from '../../utils/r1-i18n.js';

// Item 37: every plan in the turn is at its limit. Wait for the reset (free)
// and have Akron continue by itself, or dismiss and pick another model.
export function LimitWaitBar({ entry, onSchedule, onCancel }) {
  if (!entry) return null;
  // Hunt 59 (r1, items 16 and 17): the clock as the UI's language writes it (6:05 PM, 18:05, ١٨:٠٥),
  // and each sentence one translatable template (the last one its own text node).
  const at = fmtTime(entry.untilMs);
  return (
    <div className="errorbar ok limit-wait-bar" role="status" data-testid="limit-wait-bar">
      <Icon name="Clock" size={13} />
      <span className="errorbar-text">
        {entry.scheduled
          ? tf('Akron will continue this chat at {time}, when the plan\'s limit resets.', { time: at })
          : <>{entry.text || tf('Every plan in this turn is at its limit until {time}.', { time: at })} <span>Continue then, free, or pick another model now.</span></>}
      </span>
      {!entry.scheduled && <button type="button" className="env-pill" onClick={onSchedule}>Continue at {at}</button>}
      <button type="button" className="env-pill" onClick={onCancel}>{entry.scheduled ? 'Cancel' : 'Not now'}</button>
    </div>
  );
}
