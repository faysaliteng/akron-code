import React, { useMemo, useState } from 'react';
import { planOf } from '../../utils/planSteps.js';

const LONG = 10; // from here on, what is done long ago folds away while the turn runs

/** The agent's plan under its message, as the Claude app shows it: a quiet list, a tick for what is done, a moving dot at
 *  the step in progress, a ring for what is open. No box, no bar and no counts. While the turn runs it stands open; under a
 *  finished reply it is one line, "Plan", that opens with a click, unless something was left undone. */
export function PlanList({ tools, live = false, Icon }) {
  const steps = useMemo(() => planOf(tools), [tools]);
  const [picked, setPicked] = useState(null);
  const [early, setEarly] = useState(false);
  if (!steps.length) return null;
  const finished = steps.every((s) => s.state === 'done' || s.state === 'left');
  const open = live || (picked == null ? !finished : picked);
  const lastDone = steps.map((s) => s.state === 'done').lastIndexOf(true);
  const from = live && !early && steps.length > LONG ? Math.max(0, Math.min(lastDone - 1, steps.length - LONG)) : 0;
  return (
    <div className={'plan-steps' + (live ? ' is-live' : '')}>
      {!live && (
        <button type="button" className="plan-steps-head" aria-expanded={open} onClick={() => setPicked(!open)}>
          <span>Plan</span>
          <Icon name={open ? 'CaretUp' : 'CaretRight'} size={11} />
        </button>
      )}
      {from > 0 && <button type="button" className="plan-steps-head" onClick={() => setEarly(true)}><span>Earlier steps</span><Icon name="CaretRight" size={11} /></button>}
      {open && (
        <ol className="plan-steps-list" aria-label="Plan">
          {steps.slice(from).map((s, i) => (
            <li key={from + i} className={'plan-step ' + s.state} aria-current={live && s.state === 'now' ? 'step' : undefined}>
              <span className="plan-step-mark" aria-hidden="true">{s.state === 'done' ? <Icon name="Check" size={13} /> : s.state === 'left' ? <Icon name="X" size={12} /> : <i />}</span>
              <span className="plan-step-text" data-no-i18n>{live && s.state === 'now' && s.doing ? s.doing : s.text}</span>
              <span className="sr-only">{s.state === 'done' ? 'Done' : s.state === 'now' ? 'In progress' : s.state === 'left' ? 'Left out' : 'Not started'}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
