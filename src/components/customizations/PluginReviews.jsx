import React, { useState, useEffect, useCallback } from 'react';
import { EmptyState, ErrorState, LoadingState } from '../common/States.jsx';
import { fmtDate, fmtNumber } from '../../utils/intl.js';

// Roadmap Phase 11: ratings and reviews of a marketplace plugin (electron/plugin-reviews.js →
// akroncode.dev). Everything a review says is drawn as text (React escapes it); nothing in a
// review is ever read as markup or a link.
export const MAX_REVIEW = 1000;

/** "4.3" / "No ratings yet" and the accessible sentence for a plugin's stars. Hunt 59 (r1, items 16
 *  and 17): the decimal mark is the UI language's ("4,3" in French), and the sentence is one template
 *  the panel translates through `t` ({ tf, tfCount } from the marketplaces panel); without it, English. */
export function ratingLabel(s, t) {
  const tr = (t && t.tf) || ((tpl) => tpl);
  const n = (s && Number(s.count)) || 0;
  if (!n) return { short: '', long: tr('No ratings yet') };
  const avg = Number(s.average) || 0;
  const short = fmtNumber(avg, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const forms = { one: '{avg} out of 5 from {n} rating', other: '{avg} out of 5 from {n} ratings' };
  const long = t && t.tfCount ? t.tfCount(n, forms, { avg: short }) : (n === 1 ? forms.one : forms.other).replace('{avg}', short).replace('{n}', fmtNumber(n));
  return { short, long };
}

/** Five stars filled to the nearest half: "full" | "half" | "empty" for each. */
export function starFill(value) {
  const v = Math.max(0, Math.min(5, Math.round((Number(value) || 0) * 2) / 2));
  return [1, 2, 3, 4, 5].map((i) => (v >= i ? 'full' : v >= i - 0.5 ? 'half' : 'empty'));
}

export function Stars({ value, size = 12 }) {
  return (
    <span className="prv-stars" aria-hidden="true" style={{ fontSize: size }}>
      {starFill(value).map((f, i) => <span key={i} className={'prv-star ' + f}>★</span>)}
    </span>
  );
}

/** The stars and count on a plugin card. */
export function RatingBadge({ summary, onOpen, open, t }) {
  const l = ratingLabel(summary, t);
  return (
    <button type="button" className={'prv-badge' + (open ? ' on' : '')} data-testid="mkt-rating" aria-expanded={Boolean(open)} title={`${l.long}. Show reviews`} onClick={onOpen}>
      <Stars value={summary && summary.average} />
      {l.short ? <span className="prv-avg">{l.short}</span> : null}
      <em>{l.short ? `(${summary.count})` : 'No ratings yet'}</em>
    </button>
  );
}

function StarPicker({ value, onChange, disabled }) {
  const [hover, setHover] = useState(0);
  const shown = hover || value;
  return (
    <span className="prv-picker" role="radiogroup" aria-label="Your rating" onMouseLeave={() => setHover(0)}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} star${n === 1 ? '' : 's'}`} disabled={disabled}
          className={'prv-pick' + (n <= shown ? ' full' : '')} onMouseEnter={() => setHover(n)} onFocus={() => setHover(n)} onBlur={() => setHover(0)} onClick={() => onChange(n)}>★</button>
      ))}
    </span>
  );
}

const when = (iso) => fmtDate(iso, { year: 'numeric', month: 'short', day: 'numeric' }); // the UI's language (hunt 59, r1 item 16)

/** The reviews of one plugin, and your own to write, edit or delete when signed in. */
export function PluginReviews({ api, kind = 'plugin', itemKey, title, onChanged, t }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    if (!api || !api.reviewsList || !itemKey) return;
    try {
      const r = await api.reviewsList(kind, itemKey, 1);
      if (!r || !r.ok) { setErr((r && r.error) || 'Could not load the reviews.'); return; }
      setErr(''); setData(r);
      setRating(r.mine ? r.mine.rating : 0); setBody(r.mine ? r.mine.body : ''); setEditing(!r.mine);
    } catch (_) { setErr('Could not load the reviews.'); }
  }, [api, kind, itemKey]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    if (!rating) { setErr('Pick 1 to 5 stars.'); return; }
    setBusy('save');
    try {
      const r = await api.reviewsSave(kind, itemKey, rating, body);
      if (!r || !r.ok) { setErr((r && r.error) || 'Could not save your review.'); return; }
      await load(); if (onChanged) onChanged(itemKey);
    } finally { setBusy(''); }
  };
  const remove = async () => {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm('Delete your review?')) return;
    setBusy('remove');
    try {
      const r = await api.reviewsRemove(kind, itemKey);
      if (!r || !r.ok) { setErr((r && r.error) || 'Could not delete your review.'); return; }
      await load(); if (onChanged) onChanged(itemKey);
    } finally { setBusy(''); }
  };

  const signedIn = Boolean(data && (data.signed_in || data.signedIn));
  const others = ((data && data.reviews) || []).filter((r) => !r.mine);
  const l = ratingLabel(data, t);
  return (
    <div className="prv-panel" data-testid="mkt-reviews">
      <div className="prv-head">
        <Stars value={data && data.average} size={14} />
        <span className="prv-total">{data ? l.long : 'Loading reviews…'}</span>
      </div>
      {!data && !err && <LoadingState compact label="Loading reviews…" />}
      {!data && err && <ErrorState compact message={err} onRetry={load} />}
      {data && err && <div className="prv-err" role="alert">{err}</div>}
      {data && !signedIn && <div className="prv-note">Sign in to your Akron account in Settings › Account to rate {title || 'this plugin'}.</div>}
      {data && signedIn && data.mine && !editing && (
        <div className="prv-item mine">
          <div className="prv-meta"><Stars value={data.mine.rating} /> <b>Your review</b>{data.mine.hidden ? <span className="prv-hidden"> · hidden by a moderator</span> : null}</div>
          {data.mine.body ? <p className="prv-body">{data.mine.body}</p> : null}
          <div className="prv-actions">
            <button type="button" className="cust-ghost-btn" onClick={() => setEditing(true)} disabled={Boolean(busy)}>Edit</button>
            <button type="button" className="cust-ghost-btn" onClick={remove} disabled={Boolean(busy)}>{busy === 'remove' ? 'Deleting…' : 'Delete'}</button>
          </div>
        </div>
      )}
      {data && signedIn && editing && (
        <div className="prv-form">
          <StarPicker value={rating} onChange={setRating} disabled={Boolean(busy)} />
          <textarea className="mkt-input prv-text" value={body} maxLength={MAX_REVIEW} rows={3} placeholder="What worked, what did not (optional)" aria-label="Your review"
            disabled={Boolean(busy)} onChange={(e) => setBody(e.target.value)} />
          <div className="prv-actions">
            <span className="prv-count">{body.length}/{MAX_REVIEW}</span>
            {data.mine && <button type="button" className="cust-ghost-btn" disabled={Boolean(busy)} onClick={() => { setEditing(false); setRating(data.mine.rating); setBody(data.mine.body); }}>Cancel</button>}
            <button type="button" className="primary" disabled={Boolean(busy) || !rating} onClick={save}>{busy === 'save' ? 'Saving…' : data.mine ? 'Save changes' : 'Post review'}</button>
          </div>
        </div>
      )}
      {data && !others.length && (
        <EmptyState
          compact
          className="prv-note"
          icon="Star"
          title={data.count && data.mine ? 'No other reviews yet.' : 'No reviews yet.'}
          actionLabel={signedIn && !editing && !data.mine ? 'Write the first review' : ''}
          onAction={() => setEditing(true)}
        />
      )}
      {others.map((r) => (
        <div key={r.id} className="prv-item">
          <div className="prv-meta"><Stars value={r.rating} /> <b>{r.author}</b> <span className="prv-date">{when(r.updated_at)}</span></div>
          {r.body ? <p className="prv-body">{r.body}</p> : null}
        </div>
      ))}
    </div>
  );
}

export default PluginReviews;
