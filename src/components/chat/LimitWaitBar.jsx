import React from 'react';
import { Icon } from '../Icon.jsx';
import { offerText, whenOf } from '../../utils/limitWait.js';
import { tr as tf } from '../../utils/r1-i18n.js';

// Item 37: every plan in the turn is at its limit. Wait for the reset (free)
// and have Akron continue by itself, or dismiss and pick another model.
export function LimitWaitBar({ entry, onSchedule, onCancel }) {
  if (!entry) return null;
  // Hunt 59 (r1, items 16 and 17): the clock as the UI's language writes it (6:05 PM, 18:05, ١٨:٠٥),
  // and each sentence one translatable template (the last one its own text node).
  // With the weekday when the reset is not today, and the wait counted from now: the stored sentence kept
  // saying "in 5 hours" for five hours, and again after a restart (hunt 61).
  const at = whenOf(entry.untilMs);
  return (
    <div className="errorbar ok limit-wait-bar" role="status" data-testid="limit-wait-bar">
      <Icon name="Clock" size={13} />
      <span className="errorbar-text">
        {entry.scheduled
          ? tf('Akron will continue this chat at {time}, when the plan\'s limit resets.', { time: at })
          : <>{offerText(entry.untilMs) || entry.text} <span>Continue then, free, or pick another model now.</span></>}
      </span>
      {!entry.scheduled && <button type="button" className="env-pill" onClick={onSchedule}>Continue at {at}</button>}
      <button type="button" className="env-pill" onClick={onCancel}>{entry.scheduled ? 'Cancel' : 'Not now'}</button>
    </div>
  );
}
