// Pure helpers for Settings › Git › BugBot (BugBotRelayCard.jsx); test/bugbot-relay.test.js checks them.
import { localizedAgo } from '../../utils/r2-guards.js';

const ago = (ms, now = Date.now()) => {
  if (!ms) return '';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  const english = s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
  return localizedAgo(s * 1000, english); // in the UI's language (hunt 59)
};

/** The status row: { title, sub, pill } with pill 'done' (connected), 'waiting' (set up, offline) or 'idle'. */
export function bugbotStatusLine(st, server = null, now = Date.now()) {
  if (!st || !st.configured) return { title: 'Not set up', sub: '', pill: 'idle' };
  if (!st.enabled) return { title: 'Set up, not receiving', sub: 'Turned off on this computer', pill: 'idle' };
  const waiting = server && server.pending ? `${server.pending} event${server.pending === 1 ? '' : 's'} waiting on akroncode.dev` : '';
  if (st.connected) {
    const busy = st.reviewing ? 'Reviewing a pull request' : '';
    return { title: 'Connected to akroncode.dev', sub: [busy, waiting].filter(Boolean).join(' · '), pill: 'done' };
  }
  return { title: 'Not connected', sub: st.lastError || waiting || 'Akron reconnects on its own', pill: 'waiting' };
}

/** "pull_request opened ada/demo#7 · reviewed · 3 min ago" */
export function bugbotEventLine(ev, now = Date.now()) {
  if (!ev) return '';
  const what = [ev.event, ev.action, ev.repo ? ev.repo + (ev.number ? '#' + ev.number : '') : ''].filter(Boolean).join(' ');
  return [what, ev.outcome, ago(ev.finishedAt || ev.at, now)].filter(Boolean).join(' · ');
}
