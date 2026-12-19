import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { renderMarkdown } from '../../utils/appHelpers.jsx';

// Side chat (⌘;), as in the Claude app: ask a quick question about the
// current conversation without adding anything to it. The answer comes from
// the session's current model with the recent transcript as read-only context.

const MAX_CONTEXT_CHARS = 24000;

function transcriptOf(conv) {
  const msgs = (conv && Array.isArray(conv.messages)) ? conv.messages : [];
  const parts = [];
  let used = 0;
  for (let i = msgs.length - 1; i >= 0 && used < MAX_CONTEXT_CHARS; i--) {
    const m = msgs[i];
    const text = String((m && m.content) || '').trim();
    if (!text) continue;
    const line = (m.role === 'user' ? 'USER: ' : 'ASSISTANT: ') + text.slice(0, 4000);
    parts.unshift(line);
    used += line.length;
  }
  return parts.join('\n\n');
}

const MAX_ITEMS = 30;

/** The stored side chat of one conversation (a list of { id, q, a }). */
export function readSideChat(storage, key) {
  try {
    const xs = JSON.parse((storage && storage.getItem(key)) || '[]');
    return Array.isArray(xs) ? xs : [];
  } catch (_) { return []; }
}

/** The list with the answer put on the item with this id (unchanged when it is gone). */
export function withSideAnswer(list, id, answer) {
  if (!Array.isArray(list)) return [];
  return list.map((x) => (x && id && x.id === id ? { ...x, a: answer } : x));
}

/** Hunt 50: an answer that comes back after the pane moved to another chat goes into its own chat's list. */
export function saveSideAnswerTo(storage, key, id, answer) {
  const list = readSideChat(storage, key);
  if (!list.some((x) => x && x.id === id)) return false; // cleared meanwhile: not brought back
  try { storage.setItem(key, JSON.stringify(withSideAnswer(list, id, answer).slice(-MAX_ITEMS))); return true; } catch (_) { return false; }
}

const newItemId = () => 'sq_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
const ls = () => { try { return window.localStorage; } catch (_) { return null; } };

export function SideChatPane({ conv, provider }) {
  const key = 'autobot:sidechat:' + ((conv && conv.id) || 'none');
  // Hunt 50: the pane stays mounted when the chat changes, so the list is kept together with the key it
  // belongs to. A list is never saved under another chat's key, and a slow answer finds its own chat.
  const [store, setStore] = useState(() => ({ key, items: readSideChat(ls(), key) }));
  if (store.key !== key) setStore({ key, items: readSideChat(ls(), key) });
  const items = store.key === key ? store.items : [];
  const setItems = (fn) => setStore((s) => ({ ...s, items: typeof fn === 'function' ? fn(s.items) : fn }));
  const keyRef = useRef(key);
  keyRef.current = key;
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef(null);

  useEffect(() => { try { localStorage.setItem(store.key, JSON.stringify(store.items.slice(-MAX_ITEMS))); } catch (_) {} }, [store]);
  useEffect(() => { if (endRef.current) endRef.current.scrollIntoView({ block: 'end' }); }, [items, busy]);

  const ask = async () => {
    const question = q.trim();
    if (!question || busy || !window.autobot || !window.autobot.chatOnce) return;
    const askKey = key;
    const id = newItemId();
    setQ('');
    setBusy(true);
    setItems((xs) => [...xs, { id, q: question, a: '' }]);
    const messages = [
      { role: 'system', content: 'You answer quick side questions about a coding session. The transcript is read-only context: do not continue the task, do not call tools, keep the answer short and direct.' },
      { role: 'user', content: `<session_transcript>\n${transcriptOf(conv)}\n</session_transcript>\n\nSide question: ${question}` },
    ];
    let answer = '';
    try {
      const r = await window.autobot.chatOnce({ provider, messages, maxTokens: 1200, feature: 'side-question' });
      answer = r && r.ok ? (r.content || '(no answer)') : `⚠️ ${(r && r.error) || 'The side question failed.'}`;
    } catch (e) {
      answer = `⚠️ ${String(e && e.message || e)}`;
    }
    if (keyRef.current === askKey) {
      setStore((s) => (s.key === askKey ? { ...s, items: withSideAnswer(s.items, id, answer) } : s));
    } else {
      saveSideAnswerTo(ls(), askKey, id, answer);
    }
    setBusy(false);
  };

  return (
    <div className="side-chat">
      <div className="side-chat-hint">Quick questions about this session. Nothing here is added to the conversation.</div>
      <div className="side-chat-list">
        {items.map((it, i) => (
          <div key={it.id || i} className="side-chat-item">
            <div className="side-chat-q">{it.q}</div>
            {it.a
              ? <div className="md side-chat-a" dangerouslySetInnerHTML={{ __html: renderMarkdown(it.a) }} />
              : <div className="side-chat-a muted">Thinking…</div>}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="side-chat-input">
        <textarea aria-label="Ask about this session…"
          value={q}
          rows={2}
          placeholder="Ask about this session…"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if ((e.nativeEvent && e.nativeEvent.isComposing) || e.keyCode === 229) return; // hunt 53 item 3: an IME is composing, Enter picks a candidate
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); }
          }}
        />
        <button type="button" className="btn-mini primary" aria-label="Ask" title="Ask" disabled={busy || !q.trim()} onClick={ask}>
          <Icon name="ArrowUp" size={13} />
        </button>
        {items.length > 0 && (
          <button type="button" className="btn-mini" title="Clear side chat" onClick={() => setItems([])}>
            <Icon name="Trash" size={13} />
          </button>
        )}
      </div>
    </div>
  );
}
