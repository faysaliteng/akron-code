import React, { useEffect, useRef } from 'react';
import { createThrottledAnnouncer, nextAnnouncement } from '../../utils/a11y.js';

// Screen-reader announcements (roadmap Phase 2: live regions).
//   <LiveAnnouncer />   once, at the app root: two hidden live regions (polite and assertive).
//   announce(text, 'polite' | 'assertive')   from anywhere: reads `text` once.
//   <StreamAnnouncer messageKey text streaming />   reads a streaming reply in whole sentences, at most
//     one batch every few seconds, never token by token; the rest is read when the reply finishes.

const EVENT = 'akron:announce';

// Fixed phrases, as object fields so scripts/extract-ui-strings.js puts them in the catalog (the
// page translator then swaps them in the live region like any other text).
export const LIVE_TEXT = {
  replying: { text: 'Akron is replying…' },
  finished: { text: 'Reply finished.' },
};

/** Read `text` to a screen reader once. */
export function announce(text, politeness = 'polite') {
  const t = String(text || '').trim();
  if (!t || typeof window === 'undefined') return;
  try { window.dispatchEvent(new CustomEvent(EVENT, { detail: { text: t, politeness } })); } catch (_) {}
}

export function LiveAnnouncer() {
  const politeRef = useRef(null);
  const assertiveRef = useRef(null);
  useEffect(() => {
    const timers = new Set();
    const write = (el, text) => {
      if (!el) return;
      // Clear first, then write on the next tick, so the same words said twice are read twice.
      el.textContent = '';
      const t = setTimeout(() => { timers.delete(t); el.textContent = text; }, 60);
      timers.add(t);
    };
    const on = (e) => {
      const d = (e && e.detail) || {};
      write(d.politeness === 'assertive' ? assertiveRef.current : politeRef.current, String(d.text || ''));
    };
    window.addEventListener(EVENT, on);
    return () => { window.removeEventListener(EVENT, on); for (const t of timers) clearTimeout(t); };
  }, []);
  return (
    <div className="sr-only" data-testid="live-announcer">
      <div ref={politeRef} role="status" aria-live="polite" aria-atomic="true" />
      <div ref={assertiveRef} role="alert" aria-live="assertive" aria-atomic="true" />
    </div>
  );
}

/**
 * Announces the streaming reply `text` (the message identified by `messageKey`). Switching to
 * another chat mid-reply reads only what arrives after the switch.
 */
export function StreamAnnouncer({ messageKey = '', text = '', streaming = false, interval = 3500 }) {
  const state = useRef({ key: null, upTo: 0, streaming: false });
  const announcerRef = useRef(null);
  if (!announcerRef.current) announcerRef.current = createThrottledAnnouncer({ write: (t) => announce(t, 'polite'), interval, merge: true });

  useEffect(() => () => announcerRef.current && announcerRef.current.cancel(), []);

  useEffect(() => {
    const s = state.current;
    const a = announcerRef.current;
    const full = String(text || '');
    if (s.key !== messageKey) {
      // A different message: start reading from what is already there (nothing, for a new reply).
      s.key = messageKey;
      s.upTo = streaming ? full.length : 0;
      if (streaming && !s.streaming) a.say(LIVE_TEXT.replying.text);
      s.streaming = streaming;
      return;
    }
    if (streaming && !s.streaming) { a.say(LIVE_TEXT.replying.text); s.upTo = Math.min(s.upTo, full.length); }
    if (streaming) {
      const { say, upTo } = nextAnnouncement(full, s.upTo);
      if (say) { a.say(say); s.upTo = upTo; }
    } else if (s.streaming) {
      const { say, upTo } = nextAnnouncement(full, s.upTo, { final: true });
      if (say) a.say(say);
      s.upTo = upTo;
      a.say(LIVE_TEXT.finished.text);
    }
    s.streaming = streaming;
  }, [messageKey, text, streaming]);

  return null;
}

/**
 * Both announcers for the app root (App.jsx): toasts and errors sent with announce(), and the active
 * chat's reply read in whole sentences while it streams. `live` is the active chat's live run (or
 * null); when it ends, the last assistant message is the finished text.
 */
export function AppAnnouncers({ chatKey, live, messages }) {
  const last = Array.isArray(messages) && messages.length ? messages[messages.length - 1] : null;
  const text = live ? live.content : (last && last.role === 'assistant' && typeof last.content === 'string' ? last.content : '');
  return (
    <>
      <LiveAnnouncer />
      <StreamAnnouncer messageKey={chatKey || ''} streaming={Boolean(live)} text={text || ''} />
    </>
  );
}
