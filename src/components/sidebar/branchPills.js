// Item 57d: status pills on the sidebar's branch cards (one card per worktree, workspaceTree.js).
// A folded card used to show only a count; now it says what needs a look:
//   Waiting on you     a chat on this branch waits for an approval or an answer
//   Last turn failed   a chat's last turn ended with an error
//   Unread result      a chat finished while you were elsewhere and you have not opened it
// A running chat is left out (it shows the working ring instead). Idea from Orca (MIT).

export const PILLS = [
  { id: 'waiting', label: 'Waiting on you', title: 'A chat on this branch waits for your approval or answer' },
  { id: 'failed', label: 'Last turn failed', title: 'A chat on this branch ended its last turn with an error' },
  { id: 'unread', label: 'Unread result', title: 'A chat on this branch finished and you have not read it yet' },
];

const has = (s, id) => Boolean(s && typeof s.has === 'function' && s.has(id));
const lastOf = (c) => (c && Array.isArray(c.messages) && c.messages.length ? c.messages[c.messages.length - 1] : null);

/** The state of one chat for the pills: 'waiting' | 'failed' | 'unread' | ''. */
export function pillStateOf(c, { running, waiting, questions, unread } = {}) {
  if (!c || !c.id || has(running, c.id)) return '';
  if (has(waiting, c.id) || has(questions, c.id)) return 'waiting';
  const last = lastOf(c);
  if (last && last.error && !last.interrupted) return 'failed';
  // Marked unread by hand, or a result the inbox holds unread (inboxUnread.js).
  if (c.unread || has(unread, c.id)) return 'unread';
  return '';
}

/** Pills for a card's chats: [{ id, label, title, count }] in the order of PILLS. */
export function branchPills(convs, ctx = {}) {
  const counts = { waiting: 0, failed: 0, unread: 0 };
  for (const c of Array.isArray(convs) ? convs : []) {
    if (!c || c.archived) continue;
    const s = pillStateOf(c, ctx);
    if (s) counts[s] += 1;
  }
  return PILLS.filter((p) => counts[p.id] > 0).map((p) => ({ ...p, count: counts[p.id] }));
}
