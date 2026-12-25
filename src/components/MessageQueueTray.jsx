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
}) {
  const [dragId, setDragId] = useState(null);
  const [dragOverId, setDragOverId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState('');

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

  return (
    <div className={`queue-bar ${queuePaused ? 'is-paused' : ''}`} data-testid="message-queue-tray">
      <div className="queue-bar-head">
        <div className="queue-bar-head-left">
          <span className={`queue-status-dot ${queuePaused ? 'paused' : 'active'}`} />
          <span className="queue-bar-title">
            {/* The words are their own text node so the UI translator can match them (hunt 59). */}
            {queuePaused ? 'Queue paused' : 'Queued'}{` (${items.length})`}
          </span>
          <span className="queue-bar-sub">
            {queuePaused
              ? 'Paused. Click Resume Queue and they are sent one after the other'
              : streaming
                ? 'The next one is sent when this turn is done'
                : 'Ready to send the next one'}
          </span>
        </div>
        <div className="queue-bar-head-actions">
          <button
            type="button"
            className={`queue-head-btn ${queuePaused ? 'is-resume' : ''}`}
            onClick={onToggleQueuePaused}
            title={queuePaused ? 'Resume auto-sending queued messages' : 'Pause entire queue'}
          >
            {queuePaused ? '▶ Resume Queue' : '⏸ Pause Queue'}
          </button>
          <button
            type="button"
            className="queue-head-btn queue-head-clear"
            onClick={onClearAll}
            title="Clear all queued messages for this conversation"
          >
            Clear All
          </button>
        </div>
      </div>

      <div className="queue-list">
        {items.map((item, idx) => {
          const isEditing = editingId === item.id;
          const isDragOver = dragOverId === item.id && dragId !== item.id;
          const isFirst = idx === 0;
          const isLast = idx === items.length - 1;
          return (
            <div
              key={item.id}
              className={`queue-chip ${item.paused ? 'is-item-paused' : ''} ${isDragOver ? 'is-drag-over' : ''}`}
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
              <span className="queue-drag-handle" title="Drag to reorder" aria-hidden="true">
                ⋮⋮
              </span>
              <span className="queue-index-badge">{idx + 1}</span>
              {item.paused && (
                <span className="queue-paused-pill" title="This queued message is paused">
                  Paused
                </span>
              )}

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
                <span className="queue-chip-text" onDoubleClick={() => startEdit(item)} title={item.text}>
                  {item.text || '(attachments only)'}
                  {item.atts && item.atts.length > 0 && (
                    <span className="queue-atts-pill">{`+${item.atts.length} `}{item.atts.length > 1 ? 'files' : 'file'}</span>
                  )}
                </span>
              )}

              {!isEditing && (
                <div className="queue-chip-actions">
                  <button
                    type="button"
                    className="queue-icon-btn"
                    disabled={isFirst}
                    onClick={() => onStepItem && onStepItem(item.id, -1)}
                    title="Move up"
                    aria-label="Move queued message up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="queue-icon-btn"
                    disabled={isLast}
                    onClick={() => onStepItem && onStepItem(item.id, 1)}
                    title="Move down"
                    aria-label="Move queued message down"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className={`queue-chip-btn ${item.paused ? 'is-resume' : ''}`}
                    onClick={() => onToggleItemPaused && onToggleItemPaused(item.id)}
                    title={item.paused ? 'Resume this item' : 'Pause this item'}
                  >
                    {item.paused ? 'Resume' : 'Pause'}
                  </button>
                  <button
                    type="button"
                    className="queue-chip-btn"
                    onClick={() => startEdit(item)}
                    title="Edit queued message"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="queue-chip-btn accent"
                    onClick={() => onSendNow && onSendNow(item.id)}
                    title={streaming ? 'Interrupt current run and send this message now' : 'Send this message immediately'}
                  >
                    Send now
                  </button>
                  <button
                    type="button"
                    className="queue-icon-btn danger"
                    onClick={() => onDeleteItem && onDeleteItem(item.id)}
                    title="Delete from queue"
                    aria-label="Delete queued message"
                  >
                    ×
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
