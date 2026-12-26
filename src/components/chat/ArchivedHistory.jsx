import React, { useEffect, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { loadArchive } from '../../utils/chatArchive.js';
import { tfCount } from '../../utils/r1-i18n.js';

// Earlier messages that auto-compaction moved out of the model's context.
// They stay in the chat, as in the Claude app: shown above the compaction
// summary with the usual actions (copy, edit = use in the composer, drag
// images), and "Restore to chat" puts them back in the conversation in one
// click. Retry / Fork / Delete / Share on an archived message restore first,
// then act. The archive lives on disk with no cap (electron/chat-archive.js).

const PAGE = 40;
const openKey = (id) => 'autobot:archiveOpen:' + id;

export function ArchivedHistory({ conv, MessageComponent, messageProps, onRestore }) {
  const convId = conv && conv.id;
  const hasDigest = Boolean(conv && Array.isArray(conv.messages) && conv.messages.some((m) => m && m.compactedDigest));
  const [items, setItems] = useState(null);
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(openKey(convId)) !== '0'; } catch (_) { return true; } });
  const [shown, setShown] = useState(PAGE);
  const legacyLen = (conv && conv.archivedMessages && conv.archivedMessages.length) || 0;
  const archivedCount = (conv && conv.archivedCount) || 0;

  useEffect(() => {
    if (!hasDigest) { setItems(null); return undefined; }
    let alive = true;
    loadArchive(conv).then((all) => { if (alive) setItems(all.filter((m) => m && !m.compactedDigest)); });
    return () => { alive = false; };
  }, [convId, hasDigest, legacyLen, archivedCount]); // eslint-disable-line react-hooks/exhaustive-deps
  // The last chat's archive goes at once: "Restore to chat" would put it into this one (hunt 61).
  useEffect(() => { setItems(null); setShown(PAGE); try { setOpen(localStorage.getItem(openKey(convId)) !== '0'); } catch (_) {} }, [convId]);

  if (!hasDigest || !items || !items.length) return null;
  const toggle = () => { const v = !open; setOpen(v); try { localStorage.setItem(openKey(convId), v ? '1' : '0'); } catch (_) {} };
  const restore = () => onRestore && onRestore(items);
  // Index-based actions act on the chat after a restore, where archived message i sits at index i.
  const viaRestore = (fn) => (fn ? (cid, idx) => { restore(); setTimeout(() => fn(cid, idx), 150); } : undefined);
  const start = Math.max(0, items.length - shown);

  return (
    <div className="archived-history">
      <div className="archived-history-bar">
        <Icon name="Archive" size={13} />
        <span>{tfCount(items.length, { one: '{n} earlier message archived by auto-compact', other: '{n} earlier messages archived by auto-compact' })}</span>
        <button type="button" className="btn-mini" onClick={toggle}>{open ? 'Hide' : 'Show'}</button>
        <button type="button" className="btn-mini primary" onClick={restore} title="Put these messages back in the conversation">Restore to chat</button>
      </div>
      {open && (
        <div className="archived-history-list">
          {start > 0 && <button type="button" className="btn-mini archived-more" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, start)} older</button>}
          {items.slice(start).map((m, j) => (
            <MessageComponent
              key={'arch-' + (m.id || j)}
              {...messageProps}
              m={m}
              idx={start + j}
              turnLabel=""
              subAgentCount={0}
              taskCount={0}
              retryMessage={viaRestore(messageProps.retryMessage)}
              forkFromMessage={viaRestore(messageProps.forkFromMessage)}
              deleteMessage={viaRestore(messageProps.deleteMessage)}
              shareFromMessage={viaRestore(messageProps.shareFromMessage)}
            />
          ))}
          <div className="archived-history-end">Above: archived (not sent to the model). Below: the summary the model sees.</div>
        </div>
      )}
    </div>
  );
}
