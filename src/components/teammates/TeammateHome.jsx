import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Icon } from '../Icon.jsx';
import { botParts, HEADS } from '../../utils/botAvatar.js';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';
import { compactAgo } from '../../utils/r2-guards.js';
import { fmtDateTime } from '../../utils/intl.js';

// Item 66, in Akron's own design: a teammate's Home board. Items are the numbered work it owes
// you (electron/teammate-work.js). A question holds its item under "Needs you" with the
// teammate's answers as buttons; your answer goes to the teammate's chat as your message.

export const STATUS_ORDER = ['needs-you', 'in-progress', 'waiting', 'planned', 'done'];
export const STATUS_LABEL = { 'needs-you': 'Needs you', 'in-progress': 'In progress', waiting: 'Waiting', planned: 'Planned', done: 'Done' };

export function ago(t, now = Date.now()) {
  const s = Math.max(0, Math.round((now - (Number(t) || 0)) / 1000));
  const english = s < 45 ? 'now' : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
  return compactAgo(s * 1000, english); // in the UI's language (hunt 59)
}

/** Item 83: the teammate's own bot (src/utils/botAvatar.js). `seed` is its avatar number, else its id. */
export function Avatar({ name, seed, size = 30 }) {
  const p = botParts(seed != null && seed !== '' ? seed : name);
  const h = HEADS[p.head];
  const top = h.top;
  return (
    <span className="tm-avatar" style={{ '--tm-h': p.hue, width: size, height: size }} aria-hidden="true" data-bot={`${p.hueIndex}${p.head}${p.antenna}${p.eyes}${p.mouth}`}>
      <svg viewBox="0 0 40 40" width={size} height={size} focusable="false">
        <rect className="tmb-bg" x="0" y="0" width="40" height="40" rx="11" />
        {p.antenna === 0 && <><path className="tmb-line" d={`M20 ${top} V${top - 4.5}`} /><circle className="tmb-glow" cx="20" cy={top - 6} r="2.1" /></>}
        {p.antenna === 1 && <><path className="tmb-line" d={`M16.5 ${top + 0.5} L13.5 ${top - 4} M23.5 ${top + 0.5} L26.5 ${top - 4}`} /><circle className="tmb-glow" cx="13.2" cy={top - 4.6} r="1.6" /><circle className="tmb-glow" cx="26.8" cy={top - 4.6} r="1.6" /></>}
        {p.antenna === 2 && <path className="tmb-line" d={`M20 ${top} L18 ${top - 2.6} L22 ${top - 3.8} L20 ${top - 6.8}`} />}
        {p.antenna === 3 && <><rect className="tmb-face" x={20 - h.half - 3.2} y="18.5" width="3.6" height="7" rx="1.6" /><rect className="tmb-face" x={20 + h.half - 0.4} y="18.5" width="3.6" height="7" rx="1.6" /></>}
        {p.head === 0 && <rect className="tmb-face" x="9" y="12" width="22" height="20.5" rx="6.5" />}
        {p.head === 1 && <circle className="tmb-face" cx="20" cy="22" r="11" />}
        {p.head === 2 && <rect className="tmb-face" x="7" y="14" width="26" height="17.5" rx="8.75" />}
        {p.head === 3 && <path className="tmb-face" d="M20 10 L30 15.6 V27.6 L20 33.2 L10 27.6 V15.6 Z" />}
        {p.eyes === 0 && <><circle className="tmb-ink" cx="15.6" cy="21" r="2.3" /><circle className="tmb-ink" cx="24.4" cy="21" r="2.3" /><circle className="tmb-glow" cx="16.3" cy="20.3" r="0.75" /><circle className="tmb-glow" cx="25.1" cy="20.3" r="0.75" /></>}
        {p.eyes === 1 && <><rect className="tmb-ink" x="12.5" y="18.4" width="15" height="5.2" rx="2.6" /><rect className="tmb-glow" x="15" y="20.2" width="4.2" height="1.6" rx="0.8" /><rect className="tmb-glow" x="20.8" y="20.2" width="4.2" height="1.6" rx="0.8" /></>}
        {p.eyes === 2 && <><circle className="tmb-ink" cx="20" cy="21" r="4" /><circle className="tmb-glow" cx="20" cy="21" r="1.6" /></>}
        {p.eyes === 3 && <><rect className="tmb-ink" x="13.6" y="19.1" width="3.8" height="3.8" rx="0.9" /><rect className="tmb-ink" x="22.6" y="19.1" width="3.8" height="3.8" rx="0.9" /></>}
        {p.eyes === 4 && <path className="tmb-stroke" d="M13.6 22 Q15.6 18.8 17.6 22 M22.4 22 Q24.4 18.8 26.4 22" />}
        {p.mouth === 0 && <path className="tmb-stroke" d="M16.5 27.4 H23.5" />}
        {p.mouth === 1 && <><rect className="tmb-ink" x="15" y="25.9" width="10" height="3.2" rx="1" /><path className="tmb-face-line" d="M18.3 25.9 V29.1 M21.7 25.9 V29.1" /></>}
        {p.mouth === 2 && <path className="tmb-stroke" d="M16.2 26.2 Q20 29.8 23.8 26.2" />}
        {p.mouth === 3 && <><circle className="tmb-ink" cx="17" cy="27.4" r="0.95" /><circle className="tmb-ink" cx="20" cy="27.4" r="0.95" /><circle className="tmb-ink" cx="23" cy="27.4" r="0.95" /></>}
      </svg>
    </span>
  );
}

/** "2 need you · 1 working" for a teammate's summary. */
export function workLine(w) {
  if (!w) return '';
  const parts = [];
  if (w.needsYou) parts.push(`${w.needsYou} need${w.needsYou === 1 ? 's' : ''} you`);
  if (w.working) parts.push(`${w.working} working`);
  else if (w.inProgress) parts.push(`${w.inProgress} in progress`);
  if (w.waiting) parts.push(`${w.waiting} waiting`);
  return parts.join(' · ');
}

function QuestionBox({ item, onAnswer, compact = false }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const q = item.question;
  if (!q || q.answeredAt) return null;
  const go = async (answer) => {
    if (!String(answer || '').trim() || busy) return;
    setBusy(true);
    try { await onAnswer(item, String(answer).trim()); setText(''); } finally { setBusy(false); }
  };
  return (
    <div className={'tmh-question' + (compact ? ' compact' : '')} data-testid="teammate-question">
      <div className="tmh-q-text">{q.text}</div>
      {q.options && q.options.length > 0 && (
        <div className="tmh-q-options" role="group" aria-label={`Answers for #${item.n}`}>
          {q.options.map((o, oi) => <button key={`${oi}:${o}`} type="button" className="tmh-q-btn" disabled={busy} onClick={() => go(o)}>{o}</button>)}
        </div>
      )}
      <form className="tmh-q-free" onSubmit={(e) => { e.preventDefault(); go(text); }}>
        <input value={text} maxLength={2000} placeholder={q.options && q.options.length ? 'Or write your own answer' : 'Your answer'} aria-label={`Your answer for #${item.n}`} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="cust-ghost-btn" disabled={busy || !text.trim()}>Send</button>
      </form>
    </div>
  );
}

function LinkChip({ l }) {
  const icon = l.kind === 'pr' ? 'GitPullRequest' : l.kind === 'branch' ? 'GitBranch' : l.kind === 'test' ? 'Check' : l.kind === 'file' ? 'File' : 'Link';
  const body = <><Icon name={icon} size={11} /> {l.label}</>;
  if ((l.kind === 'pr' || l.kind === 'url') && /^https:\/\//i.test(l.ref)) return <a className="tmh-chip" href={l.ref} target="_blank" rel="noopener noreferrer" title={l.ref}>{body}</a>;
  return <span className="tmh-chip" title={l.ref}>{body}</span>;
}

function ItemCard({ t, item, onAnswer, onMove, onComment, now }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState(null);
  const [note, setNote] = useState('');
  const api = typeof window !== 'undefined' ? window.autobot : null;
  useEffect(() => {
    if (!open || !api || !api.teammatesActivity) return;
    let alive = true;
    api.teammatesActivity(t.id, { n: item.n, limit: 40 }).then((r) => { if (alive && r && r.ok) setEvents(r.events || []); }).catch(() => {});
    return () => { alive = false; };
  }, [open, api, t.id, item.n, item.updatedAt]);
  const running = (item.workers || []).filter((w) => w.state === 'running');
  return (
    <li className={`tmh-item st-${item.status}`} data-testid="teammate-item">
      <button type="button" className="tmh-item-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="tmh-num">#{item.n}</span>
        <span className="tmh-title">{item.title}</span>
        {running.length > 0 && <span className="tmh-working" title={`${running.length} worker${running.length > 1 ? 's' : ''} running`}><span className="tmh-spin" aria-hidden="true" />{running.length}</span>}
        <span className="tmh-age" title={fmtDateTime(item.updatedAt)}>{ago(item.updatedAt, now)}</span>
      </button>
      {item.status === 'waiting' && item.waitingOn && <div className="tmh-sub">Waiting: {item.waitingOn}</div>}
      {item.doneMeans && <div className="tmh-sub">Done means: {item.doneMeans}</div>}
      {item.status === 'needs-you' && <QuestionBox item={item} onAnswer={onAnswer} />}
      {((item.links || []).length > 0 || (item.workers || []).length > 0) && (
        <div className="tmh-chips">
          {(item.links || []).map((l) => <LinkChip key={l.kind + l.ref} l={l} />)}
          {(item.workers || []).filter((w) => !(item.links || []).some((l) => l.kind === 'branch' && l.ref === w.branch)).map((w) => <span key={w.id} className={`tmh-chip worker ${w.state}`} title={w.summary || ''}><Icon name="GitBranch" size={11} /> {w.branch || w.id} · {w.state === 'running' ? 'working' : w.state}</span>)}
        </div>
      )}
      {open && (
        <div className="tmh-detail">
          {item.question && item.question.answeredAt > 0 && <div className="tmh-answered">You answered “{item.question.text}”: <b>{item.question.answer}</b></div>}
          {(item.comments || []).length > 0 && (
            <ul className="tmh-comments">
              {item.comments.slice(-8).map((c, ci) => <li key={`${c.t}-${ci}`}><span className="tmh-who">{c.who === 'you' ? 'You' : t.name}</span> {c.text}</li>)}
            </ul>
          )}
          <form className="tmh-q-free" onSubmit={async (e) => { e.preventDefault(); if (!note.trim()) return; const ok = await onComment(item, note.trim()); if (ok) setNote(''); }}>
            <input value={note} maxLength={2000} placeholder={`A note on #${item.n} for ${t.name}`} aria-label={`Comment on #${item.n}`} onChange={(e) => setNote(e.target.value)} />
            <button type="submit" className="cust-ghost-btn" disabled={!note.trim()}>Add note</button>
          </form>
          {item.status !== 'needs-you' && (
            <div className="tmh-move" role="group" aria-label={`Move #${item.n}`}>
              {['planned', 'in-progress', 'done'].filter((s) => s !== item.status).map((s) => <button key={s} type="button" className="cust-ghost-btn" onClick={() => onMove(item, s)}>{s === 'done' ? 'Mark done' : `Move to ${STATUS_LABEL[s].toLowerCase()}`}</button>)}
            </div>
          )}
          {events && events.length > 0 && (
            <ol className="tmh-events">
              {events.slice().reverse().map((e, ei) => <li key={`${e.t}-${e.kind}-${ei}`}><span className="tmh-age">{ago(e.t, now)}</span> {e.line}</li>)}
            </ol>
          )}
        </div>
      )}
    </li>
  );
}

/** The board: Needs you, In progress, Waiting, Planned, then Done (folded). */
export function TeammateBoard({ t, tick = 0, onAnswer, setNotice }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [items, setItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [title, setTitle] = useState('');
  const [now, setNow] = useState(Date.now());
  // Hunt 59: answers are numbered; a slow answer (or one for the teammate shown before) is dropped.
  const seqRef = useRef(0);
  useEffect(() => () => { seqRef.current += 1; }, []);
  const tid = t ? t.id : '';
  const load = useCallback(async () => {
    if (!api || !api.teammatesItems || !tid) return;
    const mine = ++seqRef.current;
    let r = null;
    try { r = await api.teammatesItems(tid); } catch (_) {}
    if (mine !== seqRef.current) return;
    if (r && r.ok) setItems(r.items || []);
    setLoaded(true); setNow(Date.now());
  }, [api, tid]);
  useEffect(() => { load(); }, [load, tick]);
  useEffect(() => { const i = setVisibleInterval(() => setNow(Date.now()), 60000); return () => clearVisibleInterval(i); }, []);

  const answer = async (item, text) => { const ok = await onAnswer(t, item, text); if (ok) await load(); };
  const failed = (e) => { if (setNotice) setNotice((e && e.message) || String(e)); };
  const move = async (item, status) => {
    try {
      const r = await api.teammatesItemMove(t.id, item.n, status);
      if (r && r.ok === false && setNotice) setNotice(r.error);
    } catch (e) { failed(e); }
    await load();
  };
  const comment = async (item, text) => {
    try {
      const r = await api.teammatesItemComment(t.id, item.n, text);
      if (r && r.ok === false) { if (setNotice) setNotice(r.error); return false; }
    } catch (e) { failed(e); return false; }
    await load(); return true;
  };
  const add = async (e) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const r = await api.teammatesItemAdd(t.id, { title: title.trim() });
      if (r && r.ok === false) { if (setNotice) setNotice(r.error); return; }
    } catch (err) { failed(err); return; }
    setTitle(''); await load();
  };

  const by = (s) => items.filter((i) => i.status === s).sort((a, b) => (s === 'done' ? (b.closedAt || 0) - (a.closedAt || 0) : a.n - b.n));
  const open = items.filter((i) => i.status !== 'done');
  return (
    <div className="tmh-board" data-testid="teammate-board">
      <form className="tmh-add" onSubmit={add}>
        <input value={title} maxLength={160} placeholder={`Add an item for ${t.name}`} aria-label={`Add an item for ${t.name}`} onChange={(e) => setTitle(e.target.value)} />
        <button type="submit" className="cust-ghost-btn" disabled={!title.trim()}><Icon name="Add" size={12} /> Add</button>
      </form>
      {loaded && !open.length && (
        <div className="tmh-empty">
          Nothing open. Items appear here when {t.name} takes on a job in its chat, or when you add one above.
          {items.length > 0 && <> {items.length} done.</>}
        </div>
      )}
      {STATUS_ORDER.filter((s) => s !== 'done').map((s) => {
        const list = by(s);
        if (!list.length) return null;
        return (
          <section key={s} className={`tmh-col st-${s}`} aria-label={STATUS_LABEL[s]}>
            <h4>{STATUS_LABEL[s]} <span className="tmh-count">{list.length}</span></h4>
            <ul>{list.map((i) => <ItemCard key={`${t.id}:${i.n}`} t={t} item={i} now={now} onAnswer={answer} onMove={move} onComment={comment} />)}</ul>
          </section>
        );
      })}
      {by('done').length > 0 && (
        <section className="tmh-col st-done" aria-label="Done">
          <button type="button" className="tmh-done-toggle" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            <Icon name={showDone ? 'CaretDown' : 'CaretRight'} size={12} /> Done <span className="tmh-count">{by('done').length}</span>
          </button>
          {showDone && <ul>{by('done').slice(0, 30).map((i) => <ItemCard key={`${t.id}:${i.n}`} t={t} item={i} now={now} onAnswer={answer} onMove={move} onComment={comment} />)}</ul>}
        </section>
      )}
    </div>
  );
}

/** Everything the teammate did, newest first. */
export function TeammateActivity({ t, tick = 0 }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [events, setEvents] = useState(null);
  useEffect(() => {
    let alive = true;
    if (api && api.teammatesActivity && t) api.teammatesActivity(t.id, { limit: 200 }).then((r) => { if (alive && r && r.ok) setEvents(r.events || []); }).catch(() => {});
    return () => { alive = false; };
  }, [api, t, tick]);
  if (!events) return null;
  if (!events.length) return <div className="tmh-empty">No activity yet.</div>;
  const now = Date.now();
  return (
    <ol className="tmh-events wide" data-testid="teammate-activity">
      {events.slice().reverse().map((e, i) => <li key={`${e.t}-${i}`}><span className="tmh-age" title={fmtDateTime(e.t)}>{ago(e.t, now)}</span> {e.line}</li>)}
    </ol>
  );
}

/** Above the composer in a teammate's chat: its open questions, answerable in place. */
export function NeedsYouStrip({ t, tick = 0, onAnswer }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [items, setItems] = useState([]);
  useEffect(() => {
    let alive = true;
    if (api && api.teammatesItems && t) api.teammatesItems(t.id, { includeDone: false }).then((r) => { if (alive && r && r.ok) setItems((r.items || []).filter((i) => i.status === 'needs-you' && i.question && !i.question.answeredAt)); }).catch(() => {});
    return () => { alive = false; };
  }, [api, t, tick]);
  if (!t || !items.length) return null;
  return (
    <div className="tmh-strip" role="region" aria-label={`${t.name} needs you`} data-testid="teammate-needs-you">
      {items.slice(0, 3).map((i) => (
        <div key={i.n} className="tmh-strip-item">
          <div className="tmh-strip-head"><Avatar name={t.name} seed={t.avatar ?? t.id} size={18} /> <b>{t.name}</b> asks about #{i.n} {i.title}</div>
          <QuestionBox item={i} compact onAnswer={async (item, text) => { const ok = await onAnswer(t, item, text); if (ok) setItems((xs) => xs.filter((x) => x.n !== item.n)); }} />
        </div>
      ))}
      {items.length > 3 && <div className="muted small">{items.length - 3} more on {t.name}'s Home.</div>}
    </div>
  );
}
