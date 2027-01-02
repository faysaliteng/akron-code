// May the lists of connectors and plugins load icons from the web? The switch "Connector icons and directory" in
// Network & Privacy (electron/net-policy.js) says so, and Local-only turns it off. Until the answer is here nothing is
// loaded: the letters under each icon are shown from the start. Without a policy to ask (an older back end) it is allowed.
import { useEffect, useState } from 'react';

const AGAIN_MS = 5000; // a change made elsewhere, such as from the phone, is seen the next time a list opens
let known = null; // true, false, or null while nobody has answered
let askedAt = 0;
const waiting = new Set();

function tell(v) { if (v === known) return; known = v; for (const f of [...waiting]) f(v); }

/** An answer of netPolicyList or netPolicySet. */
export function policyChanged(s) {
  const c = s && Array.isArray(s.optional) ? s.optional.find((x) => x.id === 'connectorIcons') : undefined;
  tell(c ? !!c.on : true);
}

export async function ask(api = typeof window !== 'undefined' ? window.autobot : null, now = Date.now()) {
  if (!api || !api.netPolicyList) { tell(true); return known; }
  if (known !== null && now - askedAt < AGAIN_MS) return known;
  askedAt = now;
  try { policyChanged(await api.netPolicyList()); } catch (_) { if (known === null) askedAt = 0; } // no answer: ask again at the next list
  return known;
}

/** true as soon as icons may be loaded. */
export function useConnectorIcons() {
  const [on, setOn] = useState(known);
  useEffect(() => { waiting.add(setOn); setOn(known); ask(); return () => { waiting.delete(setOn); }; }, []);
  return on === true;
}
