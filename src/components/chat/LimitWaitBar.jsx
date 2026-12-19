import React from 'react';
import { Icon } from '../Icon.jsx';
import { clockOf } from '../../utils/limitWait.js';

// Item 37: every plan in the turn is at its limit. Wait for the reset (free)
// and have Akron continue by itself, or dismiss and pick another model.
export function LimitWaitBar({ entry, onSchedule, onCancel }) {
  if (!entry) return null;
  const at = clockOf(entry.untilMs);
  return (
    <div className="errorbar ok limit-wait-bar" role="status" data-testid="limit-wait-bar">
      <Icon name="Clock" size={13} />
      <span className="errorbar-text">
        {entry.scheduled
          ? `Akron will continue this chat at ${at}, when the plan's limit resets.`
          : `${entry.text || `Every plan in this turn is at its limit until ${at}.`} Continue then, free, or pick another model now.`}
      </span>
      {!entry.scheduled && <button type="button" className="env-pill" onClick={onSchedule}>Continue at {at}</button>}
      <button type="button" className="env-pill" onClick={onCancel}>{entry.scheduled ? 'Cancel' : 'Not now'}</button>
    </div>
  );
}
