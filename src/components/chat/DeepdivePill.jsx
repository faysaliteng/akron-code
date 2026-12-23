import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { DEEPDIVE_ON_EVENT, createDeepdiveDraft, deepdiveOnFor, rememberDeepdive, wireDeepdiveDraft } from '../../utils/deepdiveChat.js';
import { NEW_CHAT_EVENT } from '../../utils/finishAlert.js';
import '../../styles/deepdive-pill.css';

// The Deepdive button beside Swarm. On: this chat works only through Deepdive (electron/deepdive-chat.js): the chat's own
// model looks at the screen and uses the mouse and keyboard, with no file, shell, web or team tools. On macOS its card
// also puts the two system switches right that Deepdive needs.

const call = (op, payload) => {
  const a = typeof window !== 'undefined' ? window.autobot : null;
  return a && a.deepdive ? a.deepdive(op, payload || {}) : Promise.resolve({ ok: false });
};
const ls = () => window.localStorage;
const save = (convId, on) => { rememberDeepdive(ls(), convId, on); return call('only', { convId, on }).catch(() => null); };
const draft = createDeepdiveDraft();
if (typeof window !== 'undefined') wireDeepdiveDraft(window, draft, save);

const NEEDS = {
  accessibility: { title: 'Mouse and keyboard', page: 'Accessibility (macOS 26 and later: Device Control and Data Access)' },
  screen: { title: 'Seeing the screen', page: 'Screen & System Audio Recording' },
};

export function DeepdivePill({ convId, openSettings, onChange }) {
  const [on, setOn] = useState(false);
  const [info, setInfo] = useState({ supported: false, enabled: true, missing: [] });
  const [card, setCard] = useState(false);
  const [asked, setAsked] = useState([]);
  const [working, setWorking] = useState([]); // chats whose agent has started Deepdive by itself
  const prevId = useRef(convId);
  const wrap = useRef(null);
  const take = useCallback((r) => { if (r && r.ok) setInfo({ supported: !!r.supported, enabled: r.enabled !== false, missing: r.missing || [] }); return r; }, []);
  const show = useCallback((v) => { setOn(v); if (onChange) onChange(v); }, [onChange]);

  useEffect(() => {
    let live = true;
    if (prevId.current !== convId) draft.clear(); // another chat: a draft's choice stays with its draft
    prevId.current = convId;
    const want = convId ? deepdiveOnFor(ls(), convId) : draft.on;
    show(want); setCard(false);
    call('only', convId ? { convId, on: want } : {}).then((r) => { if (live) take(r); }).catch(() => {});
    return () => { live = false; };
  }, [convId, show, take]);
  useEffect(() => {
    if (convId) return undefined;
    const fresh = () => show(false);
    window.addEventListener(NEW_CHAT_EVENT, fresh);
    return () => window.removeEventListener(NEW_CHAT_EVENT, fresh);
  }, [convId, show]);
  // A run that could not start for want of a switch opens the card.
  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent) return undefined;
    return window.autobot.onEvent((evt) => {
      if (evt && evt.type === 'deepdive' && evt.kind === 'needs_permission') { setInfo((i) => ({ ...i, supported: true, missing: evt.missing || [] })); setCard(true); }
      if (evt && evt.type === 'deepdive' && evt.kind === 'agent') setWorking((l) => [...l.filter((x) => x !== evt.convId), ...(evt.on ? [evt.convId] : [])]);
    });
  }, []);
  // `/deepdive <task>`: on, then the task is sent.
  useEffect(() => {
    const turnOn = () => { show(true); if (convId) save(convId, true).then(take); else draft.set(true); };
    window.addEventListener(DEEPDIVE_ON_EVENT, turnOn);
    return () => window.removeEventListener(DEEPDIVE_ON_EVENT, turnOn);
  }, [convId, show, take]);
  // While the card is open, look whether the user has turned a switch on.
  useEffect(() => {
    if (!card) return undefined;
    const t = setInterval(() => { call('only', {}).then(take).catch(() => {}); }, 1500);
    const away = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setCard(false); };
    const esc = (e) => { if (e.key === 'Escape') setCard(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { clearInterval(t); document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [card, take]);

  if (!info.supported) return null;
  const missing = info.missing;
  const busy = !on && !!convId && working.includes(convId); // the agent turned it on for one job
  const toggle = async () => {
    if (busy) { call('stop', { reason: 'user' }).catch(() => {}); return; }
    const now = info.enabled ? null : take(await call('only', {}).catch(() => null)); // it may have been switched on since
    if (!on && !info.enabled && !(now && now.enabled)) { if (openSettings) openSettings({ section: 'security', notice: 'Deepdive is switched off. Turn it on here first.' }); return; }
    const next = !on;
    show(next);
    if (!next) setCard(false);
    if (!convId) draft.set(next);
    const r = take(convId ? await save(convId, next) : await call('only', {}).catch(() => null));
    if (next && r && r.ok && (r.missing || []).length) setCard(true);
  };
  const allow = async (which) => { setAsked((l) => (l.includes(which) ? l : [...l, which])); take({ supported: true, ...(await call('allow', { which }).catch(() => ({}))) }); };

  return (
    <span className="deepdive-pill-wrap" ref={wrap}>
      <button
        type="button"
        className={'swarm-pill deepdive-pill' + (on || busy ? ' active' : '') + (on && missing.length ? ' blocked' : '')}
        data-testid="deepdive-pill"
        title={busy ? 'The agent is using your computer with Deepdive. Click to stop it.' : on
          ? 'Deepdive ON: this chat works only by using your computer, with your mouse and keyboard. Click to get the normal tools back.'
          : 'Deepdive OFF. Turn it on and this chat works only by using your computer: it sees your whole screen and uses your mouse and keyboard. Off, the agent still turns it on by itself for a job that needs the screen.'}
        aria-pressed={on}
        aria-label={'Deepdive ' + (busy ? 'working' : on ? 'on' : 'off')}
        onClick={toggle}
      >
        <Icon name="Deepdive" size={15} />
        <span className="swarm-label" data-no-i18n>Deepdive</span>
        <span className="swarm-state">{busy ? 'Working' : on ? 'On' : 'Off'}</span>
      </button>
      {on && missing.length > 0 && !card && (
        <button type="button" className="swarm-team-btn" data-testid="deepdive-fix" onClick={() => setCard(true)}>Allow in macOS</button>
      )}
      {card && (
        <div className="deepdive-card" role="dialog" aria-label="Deepdive needs macOS to allow it" data-testid="deepdive-card">
          {missing.length > 0 ? (
            <>
              <strong>macOS has to allow Deepdive</strong>
              <p>After an update a switch can look on and still belong to the old version. Press Allow: the old entry is cleared and the right page opens. Then turn on Akron Code there.</p>
              {missing.map((m) => NEEDS[m] && (
                <div className="deepdive-need" key={m}>
                  <span><b>{NEEDS[m].title}</b><small>{NEEDS[m].page}</small></span>
                  <button type="button" className="btn-mini" data-testid={'deepdive-allow-' + m} onClick={() => allow(m)}>{asked.includes(m) ? 'Open again' : 'Allow'}</button>
                </div>
              ))}
              {missing.includes('screen') && asked.includes('screen') && (
                <div className="deepdive-need">
                  <span><small>Turned it on? macOS counts it after Akron Code has been opened again.</small></span>
                  <button type="button" className="btn-mini" data-testid="deepdive-reopen" onClick={() => { const a = window.autobot; if (a && a.relaunchApp) a.relaunchApp(); }}>Reopen Akron Code</button>
                </div>
              )}
            </>
          ) : (
            <>
              <strong>Deepdive is ready</strong>
              <p>Write what it should do on your computer. Esc or Stop ends it at any time.</p>
            </>
          )}
        </div>
      )}
    </span>
  );
}

export default DeepdivePill;
