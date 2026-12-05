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

export function SideChatPane({ conv, provider }) {
  const key = 'autobot:sidechat:' + ((conv && conv.id) || 'none');
  const [items, setItems] = useState(() => { try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch (_) { return []; } });
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef(null);

  useEffect(() => { try { setItems(JSON.parse(localStorage.getItem(key) || '[]')); } catch (_) { setItems([]); } }, [key]);
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(items.slice(-30))); } catch (_) {} }, [key, items]);
  useEffect(() => { if (endRef.current) endRef.current.scrollIntoView({ block: 'end' }); }, [items, busy]);

  const ask = async () => {
    const question = q.trim();
    if (!question || busy || !window.autobot || !window.autobot.chatOnce) return;
    setQ('');
    setBusy(true);
    setItems((xs) => [...xs, { q: question, a: '' }]);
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
    setItems((xs) => xs.map((x, i) => (i === xs.length - 1 ? { ...x, a: answer } : x)));
    setBusy(false);
  };

  return (
    <div className="side-chat">
      <div className="side-chat-hint">Quick questions about this session. Nothing here is added to the conversation.</div>
      <div className="side-chat-list">
        {items.map((it, i) => (
          <div key={i} className="side-chat-item">
            <div className="side-chat-q">{it.q}</div>
            {it.a
              ? <div className="md side-chat-a" dangerouslySetInnerHTML={{ __html: renderMarkdown(it.a) }} />
              : <div className="side-chat-a muted">Thinking…</div>}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="side-chat-input">
        <textarea
          value={q}
          rows={2}
          placeholder="Ask about this session…"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }}
        />
        <button type="button" className="btn-mini primary" disabled={busy || !q.trim()} onClick={ask}>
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
