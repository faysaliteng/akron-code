// Item 57d + 57e: which chats have a finished result you have not read yet, shared between the
// inbox (AgentHub publishes it) and the sidebar's branch cards ("Unread result" pill). A tiny
// module-level store, so App does not have to pass it around.
import { useEffect, useState } from 'react';

let current = new Set();
const subs = new Set();

/** Chats with an unread Finished or Last-turn-failed entry. */
export function unreadResultIds(list) {
  return new Set((Array.isArray(list) ? list : []).filter((x) => x && !x.read && x.kind !== 'needs-you').map((x) => x.convId));
}

const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

export function publishInboxUnread(set) {
  const next = set instanceof Set ? set : new Set(set || []);
  if (sameSet(next, current)) return;
  current = next;
  for (const fn of subs) { try { fn(current); } catch (_) {} }
}

export function getInboxUnread() { return current; }

export function useInboxUnread() {
  const [v, setV] = useState(current);
  useEffect(() => {
    subs.add(setV);
    setV(current);
    return () => { subs.delete(setV); };
  }, []);
  return v;
}
