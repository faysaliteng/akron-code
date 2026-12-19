import React, { useCallback, useEffect, useState } from 'react';
import { fmtRelative, pluralPick } from '../../utils/intl.js';
import { tf } from '../../i18n-dom.js';

// Plan item 78b (3 Dec 2026): deleted chats stay here for 30 days. Restore one or all, or delete
// for good. The list comes from the chat database (session-db.js `listTrash`).

const DAY = 24 * 3600 * 1000;

// "5 minutes ago" in the UI's language (Intl.RelativeTimeFormat, hunt 57 item 10). test/recently-deleted.test.js
// runs these two bodies on their own, without the module's imports, so the helpers are reached through typeof
// and the English wording stays as the fallback.
export function agoText(ms, now = Date.now()) {
  const d = Math.max(0, now - Number(ms || 0));
  if (typeof fmtRelative === 'function') return d < 60000 ? fmtRelative(now, now) : fmtRelative(now - d, now, { numeric: 'always' });
  if (d < 60000) return 'just now';
  if (d < 3600000) return `${Math.round(d / 60000)} min ago`;
  if (d < DAY) return `${Math.round(d / 3600000)} h ago`;
  const n = Math.round(d / DAY);
  return `${n} day${n === 1 ? '' : 's'} ago`;
}

export function goneInText(purgeAt, now = Date.now()) {
  const left = Math.max(0, Number(purgeAt || 0) - now);
  const n = Math.ceil(left / DAY);
  const t = typeof tf === 'function' ? tf : (s, v) => s.replace('{n}', String(v && v.n));
  return n <= 1 ? t('deleted for good within a day') : t('deleted for good in {n} days', { n });
}

export function RecentlyDeleted({ open, onClose, onRestore }) {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try { setRows(await window.autobot.dbListTrash()); } catch (e) { setRows([]); setError(String((e && e.message) || e)); }
  }, []);

  useEffect(() => { if (open) { setConfirmEmpty(false); load(); } }, [open, load]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const restore = async (ids) => {
    setBusy(true);
    try { await onRestore(ids); } catch (e) { setError(String((e && e.message) || e)); } finally { setBusy(false); }
    load();
  };
  const purge = async (opts) => {
    setBusy(true);
    try { await window.autobot.dbPurgeTrash(opts); } catch (e) { setError(String((e && e.message) || e)); }
    setBusy(false);
    setConfirmEmpty(false);
    load();
  };

  const list = rows || [];
  return (
    <div className="modal-backdrop trash-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="trash-modal" role="dialog" aria-modal="true" aria-labelledby="trash-title" data-testid="recently-deleted">
        <div className="trash-head">
          <h2 id="trash-title">Recently deleted</h2>
          <span className="trash-sub">{rows == null ? 'Loading…' : tf(pluralPick(list.length, { one: '{n} chat · kept 30 days, then deleted for good', other: '{n} chats · kept 30 days, then deleted for good' }), { n: list.length })}</span>
          <button type="button" className="trash-x" aria-label="Close" onClick={onClose}>×</button>
        </div>
        {error && <p className="trash-err" role="alert">{error}</p>}
        {rows && !list.length && <p className="trash-empty">Nothing here. Chats you delete stay here for 30 days.</p>}
        {list.length > 0 && (
          <>
            <div className="trash-actions">
              <button type="button" className="btn-mini" disabled={busy} data-testid="trash-restore-all" onClick={() => restore(list.map((r) => r.id))}>Restore all</button>
              <button type="button" className={'btn-mini danger' + (confirmEmpty ? ' confirm' : '')} disabled={busy} data-testid="trash-empty" onClick={() => (confirmEmpty ? purge({ all: true }) : setConfirmEmpty(true))}>
                {confirmEmpty ? `Delete ${list.length} for good?` : 'Empty'}
              </button>
            </div>
            <ul className="trash-list">
              {list.map((r) => (
                <li key={r.id} className="trash-row">
                  <div className="trash-meta">
                    <span className="trash-title" title={r.title || ''}>{r.title || 'Untitled'}</span>
                    <span className="trash-when">Deleted {agoText(r.deleted_at)} · {goneInText(r.purgeAt)}</span>
                  </div>
                  <button type="button" className="btn-mini" disabled={busy} onClick={() => restore([r.id])}>Restore</button>
                  <button type="button" className="btn-mini ghost" disabled={busy} title="Delete this chat for good" onClick={() => purge({ all: true, ids: [r.id] })}>Delete</button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
