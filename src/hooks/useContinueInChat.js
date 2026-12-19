// Item 63 (owner, 2 Dec 20:07: "Orca has CLI and chat mode"): "Continue in chat". The turns typed in
// the agent's terminal join this chat (a draft becomes a chat), and the chat's next turn continues
// that terminal session (electron/cli-terminal-turns.js). A chat made from a draft works in the
// folder the terminal worked in (hand round 2, 1.7.58): the folder is saved before the chat becomes
// active, which is when a chat's folder is looked up, and the chat carries it (`cwdFromTerminal`).
import { useCallback } from 'react';
import { uid, clipTitle } from '../utils/appHelpers.jsx';
import { tf } from '../i18n-dom.js';
import { pluralPick } from '../utils/intl.js';

export function useContinueInChat({ activeIdRef, convsRef, setConvs, setActiveId, promoteDraftSessionConfig, getSessionBundle, setSessionCwd }) {
  return useCallback(({ messages: turns, sessionId, agentId, label, cwd: termCwd = '' } = {}) => {
    const list = Array.isArray(turns) ? turns : [];
    if (!list.length) return 0;
    const stamped = list.map((m) => ({ ...m, id: uid(), fromTerminal: label || 'terminal' }));
    let convId = activeIdRef.current;
    let before = [];
    if (!convId) {
      convId = uid();
      window.dispatchEvent(new CustomEvent('akron:draft-chat-created', { detail: { convId } }));
      promoteDraftSessionConfig(convId, getSessionBundle(null).cfg);
      const dir = String(termCwd || '');
      if (dir) {
        try { if (window.autobot && window.autobot.setWorkspace) window.autobot.setWorkspace(convId, dir); } catch (_) {}
        setSessionCwd(dir, convId);
      }
      const first = stamped.find((m) => m.role === 'user');
      activeIdRef.current = convId;
      setActiveId(convId);
      setConvs((cs) => [{ id: convId, title: clipTitle(first ? first.content : '') || `${label || 'Terminal'} session`, messages: stamped, ts: Date.now(), ...(dir ? { cwd: dir, cwdFromTerminal: true } : {}) }, ...cs]);
    } else {
      const cur = convsRef.current.find((c) => c.id === convId);
      before = (cur && Array.isArray(cur.messages)) ? cur.messages : [];
      setConvs((cs) => cs.map((c) => (c.id === convId ? { ...c, messages: [...(c.messages || []), ...stamped] } : c)));
    }
    try {
      if (window.autobot && window.autobot.cliAdoptSession && sessionId) {
        window.autobot.cliAdoptSession(convId, agentId, sessionId, [...before, ...stamped].map((m) => ({ role: m.role, content: m.content }))).catch(() => {});
      }
    } catch (_) {}
    return stamped.length;
  }, [activeIdRef, convsRef, setConvs, setActiveId, promoteDraftSessionConfig, getSessionBundle, setSessionCwd]);
}

/** The notice after Continue in chat. */
export const continuedNotice = (n, label) => tf(pluralPick(n, {
  one: 'Added {n} message from the {label} terminal to the chat. Its next reply continues that session.',
  other: 'Added {n} messages from the {label} terminal to the chat. Its next reply continues that session.',
}), { n, label });
