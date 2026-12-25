import React, { useEffect, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { useSwoopDiveState } from './SwoopDivePill.jsx';
import { useWindowShape } from '../../hooks/useWindowShape.js';
import { doingNow } from '../../utils/narrowWindow.js';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';

const call = (op, payload) => { try { const p = window.autobot.swoopdive(op, payload || {}); if (p && p.catch) p.catch(() => {}); } catch (_) {} };

/** The small window's title while SwoopDive works: its sign, "Using your computer", Pause and Stop. */
export function ComputerBar({ convId, streaming, onStop }) {
  const { compact } = useWindowShape();
  const { rests, waits } = useSwoopDiveState(convId);
  const [worked, setWorked] = useState(false); // this chat had a job in this small window, and it is over now
  useEffect(() => { if (!compact) setWorked(false); else if (streaming) setWorked(true); }, [compact, streaming]);
  if (!compact) return null;
  const name = worked && !streaming ? (waits ? 'Waiting for your answer' : 'Finished') : 'Using your computer';
  return (
    <div className="computer-bar" data-testid="computer-bar">
      <Icon name="SwoopDive" size={18} className="computer-bar-sign" />
      <span className="computer-bar-name" role="status" title={name}>{name}</span>
      {streaming && (
        <span className="computer-bar-keys">
          <button type="button" className="computer-bar-key rest" data-testid="computer-bar-rest" aria-label={rests ? 'Go on' : 'Pause'} title={rests ? 'SwoopDive goes on where it stopped' : 'SwoopDive keeps its hands still until you let it go on'} onClick={() => call('rest', { on: !rests })}><i className={'computer-bar-pic' + (rests ? ' on' : '')} aria-hidden="true" /><span>{rests ? 'Go on' : 'Pause'}</span></button>
          <button type="button" className="computer-bar-key stop" data-testid="computer-bar-stop" title="Stop SwoopDive" onClick={() => { call('stop', { reason: 'user' }); onStop(); }}><Icon name="Stop" size={12} /><span>Stop</span></button>
        </span>
      )}
    </div>
  );
}

const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** Under it: what it does now, and for how long. */
export function ComputerNow({ live, streaming, startedAt }) {
  const { compact } = useWindowShape();
  const on = compact && streaming;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!on) return undefined; const t = setVisibleInterval(() => setNow(Date.now()), 1000); return () => clearVisibleInterval(t); }, [on]);
  if (!on) return null;
  const said = doingNow(live);
  return (
    <div className="computer-now" data-testid="computer-now">
      <span className="computer-now-dot" aria-hidden="true" />
      {said ? <span className="computer-now-text" data-no-i18n dir="auto">{said}</span> : <span className="computer-now-text">Looking at your screen</span>}
      {startedAt ? <span className="computer-now-time">{clock(Math.max(now, startedAt) - startedAt)}</span> : null}
    </div>
  );
}

/** In the title bar of a narrow window: SwoopDive's title while it works, else the button for the list of chats. `list`: this view has one. */
export function NarrowTitle({ small, list, convId, streaming, onStop }) {
  const { narrow, listOpen, setListOpen } = small;
  return (
    <>
      <ComputerBar convId={convId} streaming={streaming} onStop={onStop} />
      {narrow && list && <button type="button" className="icon-btn narrow-list-btn" data-testid="narrow-list" title={listOpen ? 'Close the list of chats' : 'Show the list of chats'} aria-expanded={listOpen} onClick={() => setListOpen((v) => !v)}><Icon name={listOpen ? 'SidebarClose' : 'SidebarOpen'} size={16} /></button>}
    </>
  );
}

/** Under the title bar: what SwoopDive does now, and what a click beside the open list closes. */
export function NarrowUnder({ small, live, streaming, startedAt }) {
  return (
    <>
      <ComputerNow live={live} streaming={streaming} startedAt={startedAt} />
      {small.narrow && small.listOpen && <button type="button" className="narrow-scrim" aria-label="Close the list of chats" onClick={() => small.setListOpen(false)} />}
    </>
  );
}
