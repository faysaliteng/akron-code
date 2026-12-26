import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { SWOOPDIVE_CHANGED_EVENT, SWOOPDIVE_ON_EVENT, SWOOPDIVE_STATE_EVENT, SWOOPDIVE_WORKING_EVENT, swoopdiveState, createSwoopDiveDraft, createSwoopDiveWorking, forThisChat, swoopdiveOnFor, rememberSwoopDive, wireSwoopDiveDraft } from '../../utils/swoopdiveChat.js';
import { NEW_CHAT_EVENT } from '../../utils/finishAlert.js';
import '../../styles/swoopdive-pill.css';

// The SwoopDive button beside Swarm. On: this chat works only through SwoopDive (electron/swoopdive-chat.js): the chat's own
// model looks at the screen and uses the mouse and keyboard, with no file, shell, web or team tools. On macOS its card
// also puts the two system switches right that SwoopDive needs.

const call = (op, payload) => {
  const a = typeof window !== 'undefined' ? window.autobot : null;
  return a && a.swoopdive ? a.swoopdive(op, payload || {}) : Promise.resolve({ ok: false });
};
const ls = () => window.localStorage;
const tell = (convId, on) => window.dispatchEvent(new CustomEvent(SWOOPDIVE_CHANGED_EVENT, { detail: { convId: convId || null, on } }));
const save = (convId, on) => { rememberSwoopDive(ls(), convId, on); tell(convId, on); return call('only', { convId, on }).catch(() => null); };
const draft = createSwoopDiveDraft();
if (typeof window !== 'undefined') wireSwoopDiveDraft(window, draft, save);
const atWork = createSwoopDiveWorking(typeof window !== 'undefined' ? window : null);
if (typeof window !== 'undefined' && window.autobot && window.autobot.onEvent) window.autobot.onEvent((evt) => { atWork.see(evt); swoopdiveState.see(evt); });

/** What this chat's box shows about SwoopDive, and whether it asks before something goes out. */
export function useSwoopDiveState(convId) {
  const [now, setNow] = useState(() => ({ ...swoopdiveState.of(convId), sends: swoopdiveState.sends }));
  useEffect(() => {
    const follow = () => setNow({ ...swoopdiveState.of(convId), sends: swoopdiveState.sends }); follow();
    window.addEventListener(SWOOPDIVE_STATE_EVENT, follow);
    return () => window.removeEventListener(SWOOPDIVE_STATE_EVENT, follow);
  }, [convId]);
  return now;
}

/** The mail is written, the basket is full: one click says yes, in the language of the question. Any yes in the message box does the same. */
export function SwoopDiveYes({ convId, send }) {
  const { waits, yes } = useSwoopDiveState(convId);
  if (!waits || !yes) return null;
  return (
    <div className="swoopdive-yes" data-testid="swoopdive-yes">
      <button type="button" className="btn-mini" onClick={() => send(yes)}><Icon name="SwoopDive" size={14} /> <span data-no-i18n>{yes}</span></button>
      <span>or write what to change</span>
    </div>
  );
}

/** Ask first | Auto, both in sight: the narrow window's row under the words has it (the wide one has it beside the button). */
export function SwoopDiveSends({ convId }) {
  const { sends } = useSwoopDiveState(convId);
  const pick = (value) => { if (value !== sends) call('sends', { value }).catch(() => {}); };
  return (
    <span className="swoopdive-switch" role="radiogroup" aria-label="Before something goes out or costs money" data-testid="swoopdive-switch">
      <button type="button" role="radio" aria-checked={sends === 'ask'} className={sends === 'ask' ? 'on' : ''} title="Ask first: it stops, tells you what is ready, and waits for your yes" onClick={() => pick('ask')}>Ask first</button>
      <button type="button" role="radio" aria-checked={sends !== 'ask'} className={sends !== 'ask' ? 'on' : ''} title="Auto: what you ask for is also sent, posted or bought" onClick={() => pick('auto')}>Auto</button>
    </span>
  );
}

/** SwoopDive keeps its hands still, or goes on. */
export function SwoopDiveRest({ convId }) {
  const { rests } = useSwoopDiveState(convId);
  return <button type="button" className="swarm-pill swoopdive-rest" data-testid="swoopdive-rest" title={rests ? 'SwoopDive goes on where it stopped' : 'SwoopDive keeps its hands still until you let it go on'} onClick={() => { call('rest', { on: !rests }).catch(() => {}); }}>{rests ? 'Go on' : 'Pause'}</button>;
}

const NEEDS = {
  accessibility: { title: 'Mouse and keyboard', page: 'Accessibility (macOS 26 and later: Device Control and Data Access)' },
  screen: { title: 'Seeing the screen', page: 'Screen & System Audio Recording' },
};

// `small`: under the words of a narrow window's box, where only the sign has room (Ask first | Auto stands beside the model, Pause in the row above).
export function SwoopDivePill({ convId, openSettings, onChange, streaming = false, small = false }) {
  const { sends } = useSwoopDiveState(convId);
  const [on, setOn] = useState(false);
  const [info, setInfo] = useState({ supported: false, enabled: true, missing: [] });
  const [card, setCard] = useState(false);
  const [asked, setAsked] = useState([]);
  const [working, setWorking] = useState(atWork.list); // chats whose agent has started SwoopDive by itself
  const prevId = useRef(convId);
  const wrap = useRef(null);
  const take = useCallback((r) => { if (r && r.ok) setInfo({ supported: !!r.supported, enabled: r.enabled !== false, missing: r.missing || [] }); return r; }, []);
  const show = useCallback((v) => { setOn(v); if (onChange) onChange(v); }, [onChange]);

  useEffect(() => {
    let live = true;
    if (prevId.current !== convId) draft.clear(); // another chat: a draft's choice stays with its draft
    prevId.current = convId;
    const want = convId ? swoopdiveOnFor(ls(), convId) : draft.on;
    show(want); setCard(false);
    call('only', convId ? { convId, on: want } : {}).then((r) => { swoopdiveState.take(convId, r); if (live) take(r); }).catch(() => {});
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
      if (evt && evt.type === 'swoopdive' && evt.kind === 'needs_permission') { setInfo((i) => ({ ...i, supported: true, missing: evt.missing || [] })); setCard(true); }
    });
  }, []);
  useEffect(() => {
    const follow = () => setWorking(atWork.list); follow();
    window.addEventListener(SWOOPDIVE_WORKING_EVENT, follow);
    return () => window.removeEventListener(SWOOPDIVE_WORKING_EVENT, follow);
  }, []);
  // The same chat's button in the other view (IDE, Agent) was pressed.
  useEffect(() => {
    const follow = (e) => { if (forThisChat(e, convId)) show(!!e.detail.on); };
    window.addEventListener(SWOOPDIVE_CHANGED_EVENT, follow);
    return () => window.removeEventListener(SWOOPDIVE_CHANGED_EVENT, follow);
  }, [convId, show]);
  // `/swoopdive <task>`: on, then the task is sent.
  useEffect(() => {
    const turnOn = (e) => { if (!forThisChat(e, convId)) return; show(true); if (convId) save(convId, true).then(take); else { draft.set(true); tell(null, true); } };
    window.addEventListener(SWOOPDIVE_ON_EVENT, turnOn);
    return () => window.removeEventListener(SWOOPDIVE_ON_EVENT, turnOn);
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
    if (!on && !info.enabled && !(now && now.enabled)) { if (openSettings) openSettings({ section: 'security', notice: 'SwoopDive is switched off. Turn it on here first.' }); return; }
    const next = !on;
    show(next);
    if (!next) setCard(false);
    if (!convId) { draft.set(next); tell(null, next); }
    const r = take(convId ? await save(convId, next) : await call('only', {}).catch(() => null));
    if (next && r && r.ok && (r.missing || []).length) setCard(true);
  };
  const allow = async (which) => { setAsked((l) => (l.includes(which) ? l : [...l, which])); take({ supported: true, ...(await call('allow', { which }).catch(() => ({}))) }); };

  return (
    <span className="swoopdive-pill-wrap" ref={wrap}>
      <button
        type="button"
        className={'swarm-pill swoopdive-pill' + (on || busy ? ' active' : '') + (on && missing.length ? ' blocked' : '')}
        data-testid="swoopdive-pill"
        title={busy ? 'The agent is using your computer with SwoopDive. Click to stop it.' : on
          ? 'SwoopDive ON: this chat works only by using your computer, with a pointer of its own. Click to get the normal tools back.'
          : 'SwoopDive OFF. Turn it on and this chat works only by using your computer: it sees your whole screen and works with a pointer of its own. Off, the agent still turns it on by itself for a job that needs the screen.'}
        aria-pressed={on}
        aria-label={'SwoopDive ' + (busy ? 'working' : on ? 'on' : 'off')}
        onClick={toggle}
      >
        <Icon name="SwoopDive" size={17} />
        <span className="swarm-label">SwoopDive</span>
        {(busy || on) && <span className="swarm-state">{busy ? 'Working' : 'On'}</span>}
      </button>
      {!small && (on || busy) && (
        <button
          type="button"
          className={'swarm-pill swoopdive-sends' + (sends === 'ask' ? ' ask' : '')}
          data-testid="swoopdive-sends"
          title={sends === 'ask'
            ? 'Before something is sent, posted, ordered or paid for, SwoopDive stops, tells you what is ready and waits for your yes. Click to let it do a job in one go.'
            : 'SwoopDive does a job in one go: what you tell it to send, post or buy also goes out. Click to be asked first.'}
          aria-label={sends === 'ask' ? 'SwoopDive asks first' : 'SwoopDive works in one go'}
          onClick={() => { call('sends', { value: sends === 'ask' ? 'auto' : 'ask' }).catch(() => {}); }}
        >{sends === 'ask' ? 'Ask first' : 'Auto'}</button>
      )}
      {!small && (busy || (on && streaming)) && <SwoopDiveRest convId={convId} />}
      {on && missing.length > 0 && !card && (
        <button type="button" className="swarm-team-btn swoopdive-fix" data-testid="swoopdive-fix" aria-label="Allow in macOS" title="Allow in macOS" onClick={() => setCard(true)}>{small ? <Icon name="Warning" size={14} /> : 'Allow in macOS'}</button>
      )}
      {card && (
        <div className="swoopdive-card" role="dialog" aria-label="SwoopDive needs macOS to allow it" data-testid="swoopdive-card">
          {missing.length > 0 ? (
            <>
              <strong>macOS has to allow SwoopDive</strong>
              <p>After an update a switch can look on and still belong to the old version. Press Allow: the old entry is cleared and the right page opens. Then turn on Akron Code there.</p>
              {missing.map((m) => NEEDS[m] && (
                <div className="swoopdive-need" key={m}>
                  <span><b>{NEEDS[m].title}</b><small>{NEEDS[m].page}</small></span>
                  <button type="button" className="btn-mini" data-testid={'swoopdive-allow-' + m} onClick={() => allow(m)}>{asked.includes(m) ? 'Open again' : 'Allow'}</button>
                </div>
              ))}
              {missing.includes('screen') && asked.includes('screen') && (
                <p data-testid="swoopdive-plus">The switch is in the upper list, “Screen &amp; System Audio Recording”. Akron Code is not there? Press + under that list, choose Applications, then Akron Code, then Open. The lower list, “System Audio Recording Only”, is not enough.</p>
              )}
              {missing.includes('screen') && asked.includes('screen') && (
                <div className="swoopdive-need">
                  <span><small>Turned it on? macOS counts it after Akron Code has been opened again.</small></span>
                  <button type="button" className="btn-mini" data-testid="swoopdive-reopen" onClick={() => { const a = window.autobot; if (a && a.relaunchApp) a.relaunchApp(); }}>Reopen Akron Code</button>
                </div>
              )}
            </>
          ) : (
            <>
              <strong>SwoopDive is ready</strong>
              <p>Write what it should do on your computer. Esc or Stop ends it at any time.</p>
            </>
          )}
        </div>
      )}
    </span>
  );
}

export default SwoopDivePill;
