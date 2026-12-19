import React, { useEffect, useState } from 'react';
import { cacheWindow, fmtRemaining } from './cacheTimer.js';
import { freshNow } from '../../utils/r1-hunt59.js';
import '../../styles/agent-hub.css';

// Item 57l: "Cache warm 4:32" beside the context ring. Counts down from the chat's last call;
// gone when the window has closed or while a turn runs.
export function CacheTimerChip({ usage, provider, streaming }) {
  // Hunt 59 (r1, item 20): the ticking clock stops while a turn runs; when the chip comes back its
  // first frame reads the real time, not the time the last tick stored (which showed ttl + elapsed).
  const [tick, setNow] = useState(Date.now());
  const now = freshNow(tick, Date.now());
  const prov = provider ? String(provider.oauthProvider || provider.baseURL || provider.model || '') : '';
  const win = cacheWindow(usage, { provider: prov, streaming, now });
  const active = Boolean(win && win.active);
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active, usage && usage.at]);
  if (!active) return null;
  const left = fmtRemaining(win.remainingMs);
  const mins = Math.round(win.ttl / 60000);
  return (
    <span
      className={'cache-chip' + (win.remainingMs < 60000 ? ' low' : '')}
      data-testid="cache-timer"
      role="timer"
      aria-label={`Prompt cache: ${left} left`}
      title={`${win.name} keeps the start of this chat cached for ${mins} minutes after each call. Send the next message within ${left} and that part is read from the cache at a fraction of the price.${win.warm ? '' : ' (The last call did not report cache use.)'}`}
    >
      <span className="cache-chip-dot" aria-hidden="true" />
      {left}
    </span>
  );
}
