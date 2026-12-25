// Settings → Storage: how much disk Akron uses on this computer, by kind,
// with safe clean-ups (caches, interrupted installs, previous CLI versions).
// Backend: electron/storage-usage.js via window.autobot.storage().
import React, { useCallback, useEffect, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';
import { localizedAgo } from '../../utils/r2-guards.js';
import { fmtNumber } from '../../utils/intl.js';
import { tf } from '../../i18n-dom.js';

const api = () => (typeof window !== 'undefined' && window.autobot) || {};

export function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return b + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  const digits = v >= 100 ? 0 : 1;
  return fmtNumber(v, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }) + ' ' + units[i];
}

function checkedText(at, now) {
  if (!at) return '';
  const s = Math.round((now - at) / 1000);
  if (s < 45) return 'Checked just now.';
  const m = Math.round(s / 60);
  // One translatable sentence with the time in the UI's language (hunt 59).
  return tf('Checked {when}.', { when: localizedAgo(now - at, m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`) });
}

function summary(g, data) {
  if (g.id === 'runtimes') {
    const clis = g.items.filter((i) => i.versions !== undefined).length;
    const prev = g.items.reduce((n, i) => n + ((i.previous && i.previous.length) || 0), 0);
    return `${clis} CLI${clis === 1 ? '' : 's'} installed` + (prev ? ` · ${prev} previous version${prev === 1 ? '' : 's'} kept for rollback` : '');
  }
  if (g.id === 'caches' && data.leftovers > 0) return `Includes ${fmtBytes(data.leftovers)} left by interrupted installs.`;
  return g.note;
}

export function StorageSection({ setNotice }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState({});
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState('');
  const [now, setNow] = useState(Date.now());

  const refresh = useCallback(async () => {
    if (!api().storage) { setError('Storage details are available in the desktop app.'); return; }
    setLoading(true);
    setError('');
    try {
      const r = await api().storage('scan');
      if (!r || !r.ok) throw new Error((r && r.error) || 'Could not measure storage');
      setData(r);
    } catch (e) {
      setError(String((e && e.message) || e));
    } finally {
      setLoading(false);
      setNow(Date.now());
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { const t = setVisibleInterval(() => setNow(Date.now()), 30000); return () => clearVisibleInterval(t); }, []);
  // Hunt 59: the "Click again" state ends after 5 seconds, so a click much later is not taken as the
  // confirmation of a clean-up armed long before.
  useEffect(() => { if (!confirm) return undefined; const t = setTimeout(() => setConfirm(''), 5000); return () => clearTimeout(t); }, [confirm]);

  const clean = async (what, label) => {
    if (confirm !== what) { setConfirm(what); return; }
    setConfirm('');
    setBusy(what);
    try {
      const r = await api().storage('clean', { what });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Clean-up failed');
      if (setNotice) setNotice(`${label}: freed ${fmtBytes(r.freed)}.`);
    } catch (e) {
      if (setNotice) setNotice('Could not clean up: ' + String((e && e.message) || e));
    } finally {
      setBusy('');
      refresh();
    }
  };
  const openFolder = async (target) => {
    const r = await api().storage('open', { target }).catch(() => null);
    if ((!r || !r.ok) && setNotice) setNotice('Could not open the folder' + (r && r.error ? ': ' + r.error : '.'));
  };

  const groups = data && Array.isArray(data.groups) ? data.groups.filter((g) => g.bytes > 0 || g.id !== 'other') : [];
  const total = data ? data.total : 0;

  return (
    <div className="settings-card storage-card" data-testid="storage-card">
      <h3><Icon name="Database" size={14} /> Storage</h3>
      <p className="muted storage-intro">Space Akron uses on this computer. Your chats and settings are shown here but never removed.</p>

      <div className="storage-total">
        <div>
          <div className="storage-title">Disk space used</div>
          <div className="muted storage-sub" aria-live="polite">{loading && !data ? 'Measuring…' : error || checkedText(data && data.scannedAt, now)}</div>
        </div>
        <div className="storage-size storage-size-lg">{data ? fmtBytes(total) : '—'}</div>
      </div>

      {data && total > 0 && (
        <>
          <div className="storage-bar" role="img" aria-label={groups.map((g) => `${g.label} ${fmtBytes(g.bytes)}`).join(', ')}>
            {groups.filter((g) => g.bytes > 0).map((g) => (
              <span key={g.id} className={'storage-seg c-' + g.color} style={{ flexGrow: g.bytes / total }} title={`${g.label}: ${fmtBytes(g.bytes)}`} />
            ))}
          </div>
          <div className="storage-legend">
            {groups.map((g) => (
              <span key={g.id}><i className={'c-' + g.color} />{g.label} <b>{fmtBytes(g.bytes)}</b></span>
            ))}
          </div>
        </>
      )}

      {data && groups.map((g) => {
        const isOpen = !!open[g.id];
        const prevCount = g.id === 'runtimes' ? g.items.reduce((n, i) => n + ((i.previous && i.previous.length) || 0), 0) : 0;
        return (
          <section key={g.id} className="storage-row" data-testid={'storage-row-' + g.id}>
            <div className="storage-row-head">
              <div className="storage-row-text">
                <div className="storage-title">{g.label}</div>
                <div className="muted storage-sub">{summary(g, data)}</div>
              </div>
              <div className="storage-size">{fmtBytes(g.bytes)}</div>
            </div>
            <div className="storage-row-actions">
              {g.items.length > 0 && (
                <button type="button" className="storage-details-btn" aria-expanded={isOpen} onClick={() => setOpen((o) => ({ ...o, [g.id]: !o[g.id] }))}>
                  <Icon name={isOpen ? 'CaretDown' : 'CaretRight'} size={11} /> Details
                </button>
              )}
              <span className="storage-spacer" />
              {g.cleanable && (
                <button type="button" className={'btn-mini' + (confirm === 'caches' ? ' danger' : '')} disabled={!!busy} onClick={() => clean('caches', 'Caches, logs & leftovers')}>
                  <Icon name="Broom" size={12} /> {busy === 'caches' ? 'Cleaning…' : confirm === 'caches' ? 'Click again to clean up' : 'Clean up'}
                </button>
              )}
              {prevCount > 0 && (
                <button type="button" className={'btn-mini' + (confirm === 'previous-runtimes' ? ' danger' : '')} disabled={!!busy} onClick={() => clean('previous-runtimes', 'Previous CLI versions')}>
                  <Icon name="Trash" size={12} /> {busy === 'previous-runtimes' ? 'Removing…' : confirm === 'previous-runtimes' ? 'Click again: no rollback after this' : 'Remove previous versions'}
                </button>
              )}
            </div>
            {isOpen && (
              <ul className="storage-items">
                {g.items.map((it) => (
                  <li key={it.path}>
                    <span className="storage-item-label">
                      {it.label}
                      {it.current ? <span className="muted"> · {it.current}{it.previous && it.previous.length ? ` (+${it.previous.length} previous)` : ''}</span> : null}
                    </span>
                    <span className="storage-item-size">{fmtBytes(it.bytes)}</span>
                    <button type="button" className="storage-icon-btn" title="Show in folder" aria-label={'Show ' + it.label + ' folder'} onClick={() => openFolder(it.path)}>
                      <Icon name="FolderOpen" size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <div className="storage-footer">
        <button type="button" className="btn-mini" onClick={() => openFolder('root')}><Icon name="FolderOpen" size={12} /> Open folder</button>
        <button type="button" className="btn-mini" disabled={loading} onClick={refresh}><Icon name="Refresh" size={12} /> {loading ? 'Measuring…' : 'Refresh'}</button>
      </div>
    </div>
  );
}

export default StorageSection;
