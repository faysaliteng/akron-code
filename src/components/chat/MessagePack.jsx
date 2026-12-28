import React, { useLayoutEffect, useRef } from 'react';
import { careFor, PACK } from '../../utils/farPacks.js';

/** Fifty messages of a chat in one block, which the web view passes over while it is far from the reader (utils/farPacks.js). */
export default function MessagePack({ count, children }) {
  const ref = useRef(null); const care = useRef(null);
  useLayoutEffect(() => { care.current = careFor(ref.current); return () => { if (care.current) care.current.gone(); care.current = null; }; }, []);
  useLayoutEffect(() => { if (care.current) care.current.changed(); }, [count]); // more of its messages were drawn, or one was deleted
  return <div className="msg-pack" ref={ref}>{children}</div>;
}

/** The drawn messages in their packs. `list` holds one entry for each message, null for one that is not drawn yet. */
export function inPacks(list, from = 0) {
  const out = [];
  for (let k = Math.floor(from / PACK); k * PACK < list.length; k++) { const part = list.slice(Math.max(from, k * PACK), (k + 1) * PACK); out.push(<MessagePack key={k} count={part.length}>{part}</MessagePack>); }
  return out;
}
