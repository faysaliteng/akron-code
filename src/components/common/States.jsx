import React from 'react';
import { Icon } from '../Icon.jsx';
// Styles: ./states.css, loaded once from src/main.jsx (kept out of here so node tests can bundle this file).

// One look for "nothing here yet", "that failed" and "loading" in every panel (roadmap Phase 2:
// consistent UI). Each state says what is going on in plain words and offers one next step:
//   <EmptyState icon="Folder" title="No projects yet" body="A project is a folder…" actionLabel="Add a project" onAction={…} />
//   <ErrorState message={err} onRetry={reload} />
//   <LoadingState label="Loading projects…" />      (or skeleton={3} for placeholder rows)
// Screen readers: the loading state is a polite status, the error an alert.

// The default words, as object fields so scripts/extract-ui-strings.js puts them in the catalog.
export const STATE_TEXT = {
  loading: { label: 'Loading…' },
  error: { title: 'Something went wrong', label: 'Retry' },
  empty: { title: 'Nothing here yet' },
};

const cx = (...a) => a.filter(Boolean).join(' ');

/** Nothing to show yet: what this place is for, and one action to start. */
export function EmptyState({ icon = 'Info', title = STATE_TEXT.empty.title, body = '', actionLabel = '', onAction = null, compact = false, className = '', children = null, testId }) {
  return (
    <div className={cx('ui-state', 'ui-state-empty', compact && 'is-compact', className)} data-testid={testId || 'empty-state'}>
      {icon && <span className="ui-state-icon" aria-hidden="true"><Icon name={icon} size={compact ? 16 : 22} /></span>}
      <p className="ui-state-title">{title}</p>
      {body && <p className="ui-state-body">{body}</p>}
      {children}
      {actionLabel && onAction && (
        <button type="button" className="ui-state-action" onClick={onAction}>{actionLabel}</button>
      )}
    </div>
  );
}

/** Something failed: a plain message and a Retry button. Read out at once by screen readers. */
export function ErrorState({ title = STATE_TEXT.error.title, message = '', onRetry = null, retryLabel = STATE_TEXT.error.label, compact = false, className = '', testId }) {
  return (
    <div className={cx('ui-state', 'ui-state-error', compact && 'is-compact', className)} role="alert" data-testid={testId || 'error-state'}>
      <span className="ui-state-icon" aria-hidden="true"><Icon name="Warning" size={compact ? 16 : 22} /></span>
      <p className="ui-state-title">{title}</p>
      {message && <p className="ui-state-body">{String(message)}</p>}
      {onRetry && (
        <button type="button" className="ui-state-action" onClick={onRetry}>
          <Icon name="Refresh" size={12} /> {retryLabel}
        </button>
      )}
    </div>
  );
}

/** Work in progress: a spinner (or placeholder rows) with a label saying what is loading. */
export function LoadingState({ label = STATE_TEXT.loading.label, skeleton = 0, compact = false, className = '', testId }) {
  const rows = Math.max(0, Math.min(8, Number(skeleton) || 0));
  return (
    <div className={cx('ui-state', 'ui-state-loading', compact && 'is-compact', rows && 'has-skeleton', className)} role="status" aria-live="polite" aria-busy="true" data-testid={testId || 'loading-state'}>
      {rows > 0 ? (
        <div className="ui-skeleton" aria-hidden="true">
          {Array.from({ length: rows }, (_, i) => <span key={i} className="ui-skeleton-row" style={{ width: `${92 - ((i * 17) % 35)}%` }} />)}
        </div>
      ) : (
        <span className="ui-state-icon" aria-hidden="true"><Icon name="Spinner" size={compact ? 14 : 18} className="spin" /></span>
      )}
      <p className={cx('ui-state-title', rows > 0 && 'sr-only')}>{label}</p>
    </div>
  );
}
