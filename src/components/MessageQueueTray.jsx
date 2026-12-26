import React, { useState, useEffect, useRef } from 'react';

export function filterQueueForConv(queue, convId) {
  if (!Array.isArray(queue) || !convId) return [];
  return queue.filter((item) => item && item.convId === convId);
}

// Ids of queued messages open in an edit field. The queue used to send such a message with its old text when the
// turn ended: the field vanished with the changes in it. Shared by every tray of the window, because App picks the
// next message without knowing about the trays' own state.
export const EDITED_IDS = new Set();

export function pickNextRunnableQueued(queue, pausedByConv = {}, streamingConvIds = null, heldIds = EDITED_IDS) {
  if (!Array.isArray(queue) || queue.length === 0) {
    return { next: null, rest: [] };
  }
  const map = pausedByConv && typeof pausedByConv === 'object' ? pausedByConv : {};
  const busySet = streamingConvIds instanceof Set
    ? streamingConvIds
    : (Array.isArray(streamingConvIds) ? new Set(streamingConvIds) : null);
  const waiting = new Set(); // chats whose message is being edited: the later ones wait too, so the order stays
  const idx = queue.findIndex((item) => {
    if (!item || item.paused) return false;
    if (heldIds && heldIds.has(item.id)) waiting.add(item.convId || '__new__');
    if (waiting.has(item.convId || '__new__')) return false;
    if (item.convId && map[item.convId]) return false;
    if (busySet && busySet.has(item.convId || '__new__')) return false;
    return true;
  });
  if (idx === -1) return { next: null, rest: queue };
  const picked = queue[idx];
  const rest = [];
  const pickedConv = String((picked && picked.convId) || '');
  // The item before this one in the same conversation (the picked one, a kept one); collapsed copies
  // do not count, so a run of copies right after the picked message all collapse.
  let prevInConv = null;
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (i === idx) { prevInConv = picked; continue; }
    const sameConv = !!item && String(item.convId || '') === pickedConv;
    // Collapse consecutive exact duplicate text-only messages queued for the same conversation: only a copy
    // that comes right after the picked message (hunt 50: "continue, run tests, continue" keeps both).
    if (
      picked
      && item
      && sameConv
      && prevInConv === picked
      && (!picked.atts || picked.atts.length === 0)
      && (!item.atts || item.atts.length === 0)
      && String(item.text || '') === String(picked.text || '')
      && !item.paused
    ) {
      continue;
    }
    rest.push(item);
    if (sameConv) prevInConv = item;
  }
  return {
    next: picked,
    rest,
  };
}

export function moveQueueItem(queue, fromId, toId) {
  if (!Array.isArray(queue) || !fromId || !toId || fromId === toId) return queue;
  const fromIdx = queue.findIndex((x) => x.id === fromId);
  const toIdx = queue.findIndex((x) => x.id === toId);
  if (fromIdx === -1 || toIdx === -1) return queue;
  const next = queue.slice();
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

export function stepQueueItemWithinConv(queue, id, delta) {
  if (!Array.isArray(queue) || !id || !delta) return queue;
  const target = queue.find((x) => x.id === id);
  if (!target) return queue;
  const sameConvIndices = [];
  queue.forEach((x, idx) => {
    if (x.convId === target.convId) sameConvIndices.push(idx);
  });
  const globalPos = queue.findIndex((x) => x.id === id);
  const posInConv = sameConvIndices.indexOf(globalPos);
  const swapInConv = posInConv + (delta > 0 ? 1 : -1);
  if (swapInConv < 0 || swapInConv >= sameConvIndices.length) return queue;
  const otherGlobalPos = sameConvIndices[swapInConv];
  const next = queue.slice();
  const tmp = next[globalPos];
  next[globalPos] = next[otherGlobalPos];
  next[otherGlobalPos] = tmp;
  return next;
}

export default function MessageQueueTray({
  items = [],
  queuePaused = false,
  streaming = false,
  onToggleQueuePaused,
  onClearAll,
  onToggleItemPaused,
  onReorder,
  onStepItem,
  onUpdateItemText,
  onSendNow,
  onDeleteItem,
  hidden = false, // in a workbench that is mounted but not on screen
  Icon = () => null, // handed in: the queue helpers are loaded on their own by tests, without the app's module paths
}) {
  const [dragId, setDragId] = useState(null);
  const [dragOverId, setDragOverId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState('');
  const [menu, setMenu] = useState(null); // { id, up }: the open menu of one message, `up` px over the tray's lower edge
  const barRef = useRef(null);
  const menuBtnRef = useRef(null);
  const menuId = menu ? menu.id : null;

  // Held only while the field is on screen: a closed tray, another chat or the other workbench never blocks the queue.
  const edited = editingId ? (items || []).find((x) => x.id === editingId) : null;
  const heldId = edited && !hidden ? editingId : null;
  const latestRef = useRef(null);
  latestRef.current = { items: items || [], update: onUpdateItemText };
  useEffect(() => {
    if (!heldId) return undefined;
    EDITED_IDS.add(heldId);
    const before = edited;
    return () => {
      EDITED_IDS.delete(heldId);
      // The queue is looked at only when it changes, and its turn may have come meanwhile: the same text again wakes it.
      const { items: now, update } = latestRef.current;
      if (update) update(heldId, (now.find((x) => x.id === heldId) || before).text || ''); // `before`: another chat's queue is shown now
    };
  }, [heldId]);

  useEffect(() => {
    if (!menuId || typeof document === 'undefined') return undefined;
    const box = barRef.current && barRef.current.querySelector('.queue-menu');
    const keys = () => (box ? [...box.querySelectorAll('button:not(:disabled)')] : []);
    if (keys()[0]) keys()[0].focus();
    const inside = (e) => (box && box.contains(e.target)) || (menuBtnRef.current && menuBtnRef.current.contains(e.target));
    const away = (e) => { if (!inside(e)) setMenu(null); };
    const onMenuKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMenu(null); if (menuBtnRef.current) menuBtnRef.current.focus(); return; }
      const list = keys();
      if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !list.length) return;
      e.preventDefault();
      list[(list.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', onMenuKey, true);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', onMenuKey, true); };
  }, [menuId]);

  if (!items || items.length === 0) return null;

  const startEdit = (item) => {
    setEditingId(item.id);
    setEditDraft(item.text || '');
  };

  const commitEdit = (item) => {
    const trimmed = String(editDraft || '').trim();
    if (trimmed && onUpdateItemText) {
      onUpdateItemText(item.id, trimmed);
    }
    setEditingId(null);
    setEditDraft('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft('');
  };

  const openMenu = (item, e) => {
    if (menuId === item.id) { setMenu(null); return; }
    const btn = e && e.currentTarget;
    menuBtnRef.current = btn || null;
    const bar = barRef.current;
    setMenu({ id: item.id, up: btn && bar && btn.getBoundingClientRect ? Math.round(bar.getBoundingClientRect().bottom - btn.getBoundingClientRect().top + 4) : 0 });
  };
  const pick = (fn, ...args) => { setMenu(null); if (fn) fn(...args); };
  const chosen = menu ? items.findIndex((x) => x.id === menu.id) : -1;
  const nextNote = queuePaused
    ? 'Paused. Click Resume Queue and they are sent one after the other'
    : streaming
      ? 'The next one is sent when this turn is done'
      : 'Ready to send the next one';

  // One quiet line per message, its text first. "Send now" stands beside it; everything else is in its menu.
  return (
    <div className={`queue-bar ${queuePaused ? 'is-paused' : ''}`} data-testid="message-queue-tray" ref={barRef}>
      <div className={'queue-bar-head' + (queuePaused ? '' : ' sr-only')}>
        <span className="queue-bar-title">
          {/* The words are their own text node so the UI translator can match them (hunt 59). */}
          {queuePaused ? 'Queue paused' : 'Queued'}{` (${items.length})`}
        </span>
        {queuePaused && (
          <button type="button" className="queue-head-btn is-resume" onClick={onToggleQueuePaused} title="Resume auto-sending queued messages">Resume Queue</button>
        )}
      </div>

      <div className="queue-list">
        {items.map((item) => {
          const isEditing = editingId === item.id;
          const isDragOver = dragOverId === item.id && dragId !== item.id;
          return (
            <div
              key={item.id}
              className={`queue-chip ${item.paused ? 'is-item-paused' : ''} ${isDragOver ? 'is-drag-over' : ''} ${menuId === item.id ? 'is-open' : ''}`}
              draggable={!isEditing}
              onDragStart={(e) => {
                setDragId(item.id);
                if (e.dataTransfer) {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', item.id);
                }
              }}
              onDragOver={(e) => {
                if (!dragId || dragId === item.id) return;
                e.preventDefault();
                if (dragOverId !== item.id) setDragOverId(item.id);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const src = dragId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
                if (src && src !== item.id && onReorder) onReorder(src, item.id);
                setDragId(null);
                setDragOverId(null);
              }}
              onDragEnd={() => {
                setDragId(null);
                setDragOverId(null);
              }}
            >
              {item.paused
                ? <span className="queue-paused-pill" title="This queued message is paused">Paused</span>
                : <span className="queue-mark" title={nextNote} aria-hidden="true"><Icon name="Clock" size={14} /></span>}

              {isEditing ? (
                <div className="queue-edit-wrap">
                  <textarea aria-label="Edit queued message"
                    className="queue-edit-input"
                    rows={2}
                    value={editDraft}
                    autoFocus
                    onChange={(e) => setEditDraft(e.target.value)}
                    onKeyDown={(e) => {
                      // Enter picks an IME candidate while composing (hunt 59). Inline: the queue helpers are loaded on
                      // their own by tests, without the app's module paths.
                      if (e.nativeEvent?.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        commitEdit(item);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEdit();
                      }
                    }}
                  />
                  <div className="queue-edit-actions">
                    <button type="button" className="queue-mini-btn primary" onClick={() => commitEdit(item)}>
                      Save
                    </button>
                    <button type="button" className="queue-mini-btn" onClick={cancelEdit}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <span className="queue-chip-text" dir="auto" onDoubleClick={() => startEdit(item)} title={item.text} data-no-i18n={item.text ? '' : undefined}>
                  {item.text || '(attachments only)'}
                </span>
              )}
              {!isEditing && item.atts && item.atts.length > 0 && (
                <span className="queue-atts-pill">{`+${item.atts.length} `}{item.atts.length > 1 ? 'files' : 'file'}</span>
              )}

              {!isEditing && (
                <div className="queue-chip-actions">
                  <button
                    type="button"
                    className="queue-chip-btn accent"
                    onClick={() => onSendNow && onSendNow(item.id)}
                    aria-label="Send now"
                    title={streaming ? 'Interrupt current run and send this message now' : 'Send this message immediately'}
                  >
                    <Icon name="ArrowUp" size={14} /><span className="queue-btn-word">Send now</span>
                  </button>
                  <button
                    type="button"
                    className="queue-icon-btn"
                    data-testid="queue-more"
                    onClick={(e) => openMenu(item, e)}
                    title="Edit, pause, move or delete this message"
                    aria-label="More for this message"
                    aria-haspopup="menu"
                    aria-expanded={menuId === item.id}
                  >
                    <Icon name="DotsHorizontal" size={16} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {chosen >= 0 && (
        <div className="queue-menu" role="menu" aria-label="More for this message" style={{ bottom: menu.up }}>
          <button type="button" role="menuitem" title="Edit queued message" onClick={() => pick(startEdit, items[chosen])}>
            <Icon name="Edit" size={14} /><span>Edit</span>
          </button>
          <button type="button" role="menuitem" onClick={() => pick(onToggleItemPaused, menu.id)} title={items[chosen].paused ? 'Resume this item' : 'Pause this item'}>
            <Icon name={items[chosen].paused ? 'Play' : 'Pause'} size={14} /><span>{items[chosen].paused ? 'Resume' : 'Pause'}</span>
          </button>
          {items.length > 1 && (
            <>
              <button type="button" role="menuitem" disabled={chosen === 0} onClick={() => pick(onStepItem, menu.id, -1)}>
                <Icon name="ArrowUp" size={14} /><span>Move up</span>
              </button>
              <button type="button" role="menuitem" disabled={chosen === items.length - 1} onClick={() => pick(onStepItem, menu.id, 1)}>
                <Icon name="ArrowDown" size={14} /><span>Move down</span>
              </button>
            </>
          )}
          <button type="button" role="menuitem" className="danger" title="Delete from queue" onClick={() => pick(onDeleteItem, menu.id)}>
            <Icon name="Trash" size={14} /><span>Delete</span>
          </button>
          <div className="queue-menu-sep" role="separator" />
          <button type="button" role="menuitem" onClick={() => pick(onToggleQueuePaused)} title={queuePaused ? 'Resume auto-sending queued messages' : 'Pause entire queue'}>
            <Icon name={queuePaused ? 'Play' : 'Pause'} size={14} /><span>{queuePaused ? 'Resume Queue' : 'Pause Queue'}</span>
          </button>
          <button type="button" role="menuitem" className="danger" onClick={() => pick(onClearAll)} title="Clear all queued messages for this conversation">
            <Icon name="X" size={14} /><span>Clear All</span>
          </button>
        </div>
      )}
    </div>
  );
}
