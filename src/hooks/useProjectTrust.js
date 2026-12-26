import { useEffect, useMemo, useState } from 'react';

// The folder-trust question (components/ProjectTrustCard.jsx), held once for the whole window. The Agent view
// and the IDE's dock each draw the card and both stay mounted: with a state of its own in each, a folder allowed
// in one view was asked for again in the other, and with the card in the IDE only, the Agent view never asked.
export function useProjectTrust() {
  const [req, setReq] = useState(null); // { cwd, convId, items }
  const [dismissed, setDismissed] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent) return undefined;
    return window.autobot.onEvent((evt) => {
      if (evt && evt.type === 'project-trust-needed' && Array.isArray(evt.items) && evt.items.length) { setError(''); setReq({ cwd: evt.cwd, convId: evt.convId, items: evt.items }); }
    });
  }, []);
  return useMemo(() => ({ req, setReq, dismissed, setDismissed, busy, setBusy, error, setError }), [req, dismissed, busy, error]);
}
