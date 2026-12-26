import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Icon, ModelLogo } from '../Icon.jsx';
import { playUiSound, Logo } from '../../utils/appHelpers.jsx';
import { tf } from '../../i18n-dom.js';
import { tr } from '../../utils/r1-i18n.js';
import { fmtNumber } from '../../utils/intl.js';
import { useClaudeReconnect, ClaudeReconnectPanel } from '../settings/SettingsSections.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';
import {
  FIRST_RUN_KEY, FIRST_RUN_VERSION, STEPS, SURFACES, AGENTS, STATE_TEXT, PERMISSION_CHOICES,
  NOTIFY_CHOICES, lookSettings, modeSettings, agentTileState, agentModel, currentAgentId, normalizeFirstRun, providersFromStatus, withLiveModels,
  defaultChoiceFor, skipMessage, setupChoices, finishedLook,
} from './firstRun.js';
import { ColorModePicker, LookGrid, LayoutGrid, colorModeIsLight } from './LookPicker.jsx';

// Items 62, 63, 65: Akron's first run (docs/plans/first-run.md), our own design.
// Five short steps; every step has "Set up later"; progress is saved after each
// step and a reopened setup resumes where it stopped. Looks apply live while you
// choose; "Set up later" puts back what was there.

const readSaved = () => { try { return normalizeFirstRun(JSON.parse(localStorage.getItem(FIRST_RUN_KEY) || 'null')); } catch (_) { return normalizeFirstRun(null); } };
const writeSaved = (v) => { try { localStorage.setItem(FIRST_RUN_KEY, JSON.stringify(v)); } catch (_) {} };

// The line under a tile's name when it is not ready (the pill already says the state).
// In a low or narrow window the question stood under the fold: "Set up later" seemed to do nothing.
const intoView = (e) => { if (e && e.scrollIntoView) e.scrollIntoView({ block: 'nearest' }); };
const SUBLINE = { signin: 'Installed. Sign in to use it.', installing: 'Akron is downloading it.', unavailable: 'Not on this computer.' };

function SurfacePreview({ id }) {
  if (id === 'terminal') {
    return (
      <div className="fr-prev fr-prev-term" aria-hidden="true" data-no-i18n>
        <div className="fr-term-line"><span className="fr-term-p">~/shop $</span> claude</div>
        <div className="fr-term-line dim">╭ Claude Code ─────────────╮</div>
        <div className="fr-term-line">&gt; add a cart page</div>
        <div className="fr-term-line acc">● Editing src/cart.tsx</div>
      </div>
    );
  }
  return (
    <div className="fr-prev fr-prev-chat" aria-hidden="true">
      <div className="fr-chat-side"><i /><i /><i className="on" /><i /></div>
      <div className="fr-chat-main">
        <div className="fr-bubble me" />
        <div className="fr-bubble" />
        <div className="fr-bubble short" />
        <div className="fr-composer"><span /></div>
      </div>
    </div>
  );
}

export function FirstRun({ open, startStep = null, onClose, T, settings, setSettings, provider, setProvider, permissions, setPermissions, applyLayout, providerForAgentFn, onStartTour }) {
  const t = T || ((k) => k);
  const saved = useMemo(() => (open ? readSaved() : null), [open]);
  const [step, setStep] = useState(0);
  const [choices, setChoices] = useState({});
  const [confirmSkip, setConfirmSkip] = useState(false);
  const [status, setStatus] = useState({ providers: [], runtimes: [], freeEmpty: false, loaded: false });
  const liveRef = useRef({ models: {}, asked: new Set() });
  const [busyAgent, setBusyAgent] = useState('');
  const [agentNote, setAgentNote] = useState('');
  const before = useRef(null);
  const sheetRef = useRef(null);

  // Start (or resume) with what the app uses now, so Continue keeps it.
  useEffect(() => {
    if (!open) return;
    const s = settings || {};
    before.current = { theme: s.theme, look: s.look, accentColor: s.accentColor, surfaceFinish: s.surfaceFinish, keepEmerald: s.keepEmerald, keepClean: s.keepClean, keepSolid: s.keepSolid, bgPattern: s.bgPattern };
    const base = {
      surface: s.defaultSurface === 'terminal' ? 'terminal' : 'chat',
      agent: currentAgentId(provider || {}) === 'free' ? '' : currentAgentId(provider || {}),
      permissions: ['ask', 'auto', 'acceptEdits', 'bypass'].includes(permissions) ? permissions : 'auto',
      colorMode: ['auto', 'dark', 'light'].includes(s.theme) ? s.theme : 'dark',
      look: s.look || 'akron',
      layout: s.layout || 'classic',
      notify: { agent: true, permissions: true, questions: true, errors: false, ...(s.notifications || {}) },
    };
    const sv = saved || normalizeFirstRun(null);
    setChoices(setupChoices(base, sv));
    setStep(Number.isInteger(startStep) && startStep >= 0 && startStep < STEPS.length ? startStep : (sv.done || sv.skipped ? 0 : sv.step));
    setConfirmSkip(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Sign-ins are checked every few seconds on the agent step; the runtime list (which may
  // ask the network about new versions) at most every 15 s.
  const runtimesAtRef = useRef({ at: 0, rows: [] });
  const loadStatus = useCallback(async () => {
    const api = window.autobot || {};
    let providers = [];
    try { const r = api.providerStatus ? await api.providerStatus() : null; providers = providersFromStatus(r); } catch (_) {}
    if (Date.now() - runtimesAtRef.current.at > 15000) {
      let freeEmpty = false;
      try { const f = api.freellmStatus ? await api.freellmStatus() : null; freeEmpty = Boolean(f && f.empty); } catch (_) {}
      try { const r = api.runtimes ? await api.runtimes() : null; runtimesAtRef.current = { at: Date.now(), rows: (r && r.runtimes) || [], freeEmpty }; } catch (_) {}
    }
    const show = () => setStatus({ providers: withLiveModels(providers, liveRef.current.models), runtimes: runtimesAtRef.current.rows, freeEmpty: Boolean(runtimesAtRef.current.freeEmpty), loaded: true });
    show();
    // What each account really offers, asked once per account, one after the other.
    for (const p of providers) {
      const key = p && p.signedIn && api.providerModels && AGENTS.some((a) => a.id === p.id) ? p.id + ':' + (p.active || '') : '';
      if (!key || liveRef.current.asked.has(key)) continue;
      liveRef.current.asked.add(key);
      try { const r = await api.providerModels(p.id); if (r && r.ok && r.live && Array.isArray(r.models) && r.models.length) { liveRef.current.models = { ...liveRef.current.models, [p.id]: r.models }; show(); } } catch (_) {}
    }
    return providers;
  }, []);
  // On the agent step the tiles follow sign-ins and downloads as they happen.
  useEffect(() => {
    if (!open) return undefined;
    loadStatus();
    if (STEPS[step].id !== 'agent') return undefined;
    const iv = setVisibleInterval(loadStatus, 4000); // item 46r: asks again at once when the window is back
    return () => clearVisibleInterval(iv);
  }, [open, step, loadStatus]);

  const claude = useClaudeReconnect({ t, onChanged: loadStatus });

  const set = (patch) => setChoices((c) => ({ ...c, ...patch }));
  const persist = useCallback((nextStep, nextChoices, extra = {}) => {
    writeSaved({ version: FIRST_RUN_VERSION, step: nextStep, done: false, skipped: false, choices: nextChoices, ...extra });
  }, []);

  // Looks and colour mode apply live.
  const preview = (p0) => {
    // A plugin look made for one mode goes back to Akron's look when another mode is picked.
    const m = p0.colorMode ? modeSettings(choices.look, p0.colorMode) : null;
    const patch = m && m.look ? { ...p0, look: m.look } : p0;
    set(patch);
    if (!setSettings) return;
    setSettings((s) => {
      const next = { ...s };
      if (patch.colorMode) next.theme = patch.colorMode;
      if (patch.look) Object.assign(next, lookSettings(patch.look));
      return next;
    });
  };

  const restore = () => {
    const b = before.current;
    if (b && setSettings) setSettings((s) => ({ ...s, ...b }));
  };
  const skip = () => {
    restore();
    writeSaved({ version: FIRST_RUN_VERSION, step, done: false, skipped: true, choices });
    onClose && onClose({ finished: false });
  };

  const finish = (tour = false) => {
    const c = choices;
    if (setSettings) {
      setSettings((s) => ({
        ...s,
        theme: c.colorMode,
        ...finishedLook(c.look, before.current && before.current.look, saved),
        layout: c.layout,
        defaultSurface: c.surface,
        defaultAgent: c.agent || '',
        notifications: { ...(s.notifications || {}), ...c.notify },
        sounds: { ...(s.sounds || {}), ...Object.fromEntries(NOTIFY_CHOICES.map((n) => [n.id, c.notify[n.id] ? ((s.sounds || {})[n.id] && (s.sounds || {})[n.id] !== 'none' ? s.sounds[n.id] : n.sound) : 'none'])) },
      }));
    }
    // The picked agent becomes the provider new chats start with, and its model is saved with it.
    const next = c.agent && setProvider && providerForAgentFn ? providerForAgentFn(c.agent, status.providers) : null;
    if (next) setProvider(next);
    if (next && setSettings) setSettings((s) => ({ ...s, defaultModel: defaultChoiceFor(next).defaultModel }));
    if (setPermissions && c.permissions) setPermissions(c.permissions);
    if (applyLayout) applyLayout(c.layout);
    writeSaved({ version: FIRST_RUN_VERSION, step: STEPS.length - 1, done: true, skipped: false, choices: c, finishedAt: Date.now() });
    onClose && onClose({ finished: true, tour, choices: c });
  };

  const go = (n) => {
    const next = Math.max(0, Math.min(STEPS.length - 1, n));
    setStep(next);
    persist(next, choices);
    if (sheetRef.current) sheetRef.current.scrollTop = 0;
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setConfirmSkip((v) => !v);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const signIn = async (agent) => {
    setAgentNote('');
    if (agent.id === 'claude') { await claude.start(); return; }
    setBusyAgent(agent.id);
    try {
      const r = await window.autobot.providerSignIn(agent.id);
      if (r && r.cancelled) setAgentNote('Sign-in cancelled. Nothing was changed.');
      else if (r && r.ok === false && r.error) setAgentNote(String(r.error).split('\n')[0]);
      await loadStatus();
    } catch (e) {
      setAgentNote(String((e && e.message) || 'Sign-in did not start').split('\n')[0]);
    } finally { setBusyAgent(''); }
  };

  if (!open) return null;
  const cur = STEPS[step];
  const tiles = AGENTS.filter((a) => !a.terminalOnly).map((a) => ({ agent: a, ...agentTileState(a, status) }));
  const signedInAny = tiles.some((x) => x.state === 'ready' && x.agent.runtime);
  const chosenTile = tiles.find((x) => x.agent.id === choices.agent);
  // An agent that is not signed in cannot be the default yet (hand test 20:52: Grok was pre-picked while signed out).
  const canContinue = cur.id !== 'agent' || Boolean(choices.agent && (!status.loaded || (chosenTile && chosenTile.state === 'ready')));
  const isLast = step === STEPS.length - 1;
  const modeIsLight = colorModeIsLight(choices.colorMode);

  return (
    <div className="fr-backdrop" role="dialog" aria-modal="true" aria-labelledby="fr-title" data-testid="first-run">
      <div className="fr-sheet" ref={sheetRef}>
        <header className="fr-head">
          <div className="fr-brand"><span className="fr-mark" aria-hidden="true"><Logo size={16} /></span> Set up Akron</div>
          <ol className="fr-steps" aria-label="Setup steps">
            {STEPS.map((s, i) => (
              <li key={s.id} className={(i === step ? 'on' : '') + (i < step ? ' done' : '')}>
                <button type="button" disabled={i > step && !canContinue} onClick={() => go(i)} aria-current={i === step ? 'step' : undefined}>{i + 1}</button>
              </li>
            ))}
          </ol>
          <span className="fr-count">{tr('{step} of {total}', { step: fmtNumber(step + 1), total: fmtNumber(STEPS.length) })}</span>
        </header>

        <h1 id="fr-title" className="fr-title">{cur.title}</h1>

        {cur.id === 'surface' && (
          <>
            <div className="fr-cards two">
              {SURFACES.map((s) => (
                <button key={s.id} type="button" className={'fr-card' + (choices.surface === s.id ? ' on' : '')} aria-pressed={choices.surface === s.id} onClick={() => set({ surface: s.id })}>
                  <SurfacePreview id={s.id} />
                  <span className="fr-card-title">{s.label}{s.badge && <em>{s.badge}</em>}</span>
                  <span className="fr-card-sub">{s.sub}</span>
                </button>
              ))}
            </div>
            <p className="fr-foot-note">You can switch any time: Settings → General, or per chat from its menu.</p>
          </>
        )}

        {cur.id === 'agent' && (
          <>
            <p className="fr-lead">Akron installs these agents for you and keeps them up to date. Pick the one new chats start with; you can change it in any chat.</p>
            {status.loaded && !signedInAny && <div className="fr-warn">No agent is signed in yet. Sign in to one now, or add a free key later in Settings → Models & Accounts.</div>}
            <div className="fr-agents">
              {tiles.map(({ agent: a, state, note }) => {
                const on = choices.agent === a.id;
                const usable = state === 'ready';
                const sub = (state === 'needskey' && note) || a.sub || (usable ? tf('Starts on {model}', { model: agentModel(a, status.providers) || tf('its default model') }) : note || SUBLINE[state]);
                return (
                  <div key={a.id} className={'fr-agent' + (on ? ' on' : '') + (usable ? '' : ' off')} data-state={state}>
                    <button type="button" className="fr-agent-pick" disabled={!usable} aria-pressed={on} onClick={() => set({ agent: a.id })}>
                      <span className="fr-agent-logo">
                        {a.kind === 'auto' ? <Icon name="Lightning" size={16} /> : a.kind === 'free' ? <Icon name="Sparkles" size={16} /> : <ModelLogo model={agentModel(a, status.providers)} provider={a.id} size={18} />}
                      </span>
                      <span className="fr-agent-text">
                        <span className="fr-agent-name">{a.label}{a.vendor && <span className="fr-agent-vendor">{a.vendor}</span>}</span>
                        <span className="fr-agent-sub" title={sub}>{sub}</span>
                      </span>
                      <span className={'fr-state s-' + state}>{state === 'ready' ? (on ? 'Selected' : 'Ready') : STATE_TEXT[state]}</span>
                    </button>
                    {state === 'signin' && (
                      <button type="button" className="fr-agent-act" disabled={busyAgent === a.id || (a.id === 'claude' && claude.busy)} onClick={() => signIn(a)}>
                        {busyAgent === a.id || (a.id === 'claude' && claude.busy) ? 'Opening…' : 'Sign in'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {claude.rc && (
              <div className="fr-signin-box">
                <ClaudeReconnectPanel t={t} rc={claude.rc} busy={claude.busy} onCancel={claude.cancel} onChange={claude.setCode} onSubmit={claude.submit} />
              </div>
            )}
            {(agentNote || claude.notice) && <div className="fr-warn" role="status">{agentNote || claude.notice}</div>}
            {(!choices.agent || (chosenTile && chosenTile.state === 'needskey')) && <p className="fr-foot-note">Pick one to continue.</p>}
            {choices.agent && status.loaded && chosenTile && chosenTile.state !== 'ready' && chosenTile.state !== 'needskey' && <p className="fr-foot-note">Sign in to {chosenTile.agent.label} first, or pick another.</p>}
          </>
        )}

        {cur.id === 'permissions' && (
          <div className="fr-list">
            {PERMISSION_CHOICES.map((p) => (
              <button key={p.id} type="button" className={'fr-row' + (choices.permissions === p.id ? ' on' : '') + (p.warn ? ' warn' : '')} aria-pressed={choices.permissions === p.id} onClick={() => set({ permissions: p.id })}>
                <span className="fr-radio" aria-hidden="true" />
                <span className="fr-row-text">
                  <span className="fr-row-title">{p.label}{p.badge && <em>{p.badge}</em>}</span>
                  <span className="fr-row-sub">{p.sub}</span>
                </span>
              </button>
            ))}
            <p className="fr-foot-note">Plan mode is separate: switch to Plan in any chat to have the agent plan without changing anything.</p>
          </div>
        )}

        {cur.id === 'look' && (
          <>
            <div className="fr-label">Colour mode</div>
            <ColorModePicker value={choices.colorMode} onChange={(m) => preview({ colorMode: m })} />
            <div className="fr-label">Look</div>
            <LookGrid value={choices.look} light={modeIsLight} onPick={(id) => preview({ look: id })} />
            <div className="fr-label">Layout</div>
            <LayoutGrid value={choices.layout} onPick={(id) => set({ layout: id })} />
          </>
        )}

        {cur.id === 'notify' && (
          <div className="fr-list">
            {NOTIFY_CHOICES.map((n) => (
              <div key={n.id} className="fr-row static">
                <label className="fr-check">
                  <input type="checkbox" checked={Boolean(choices.notify && choices.notify[n.id])} onChange={(e) => set({ notify: { ...(choices.notify || {}), [n.id]: e.target.checked } })} />
                  <span>{n.label}</span>
                </label>
                <button type="button" className="fr-test" onClick={() => playUiSound(n.sound)}><Icon name="Play" size={11} /> Play a test</button>
              </div>
            ))}
            <p className="fr-foot-note">A sound plays and a notification appears when Akron is in the background. Change sounds in Settings → Notifications.</p>
          </div>
        )}

        {confirmSkip && (
          <div className="fr-skip" role="alertdialog" aria-label="Skip setup" ref={intoView}>
            <span>{skipMessage(provider)}</span>
            <button type="button" className="cust-ghost-btn" onClick={() => setConfirmSkip(false)}>Keep going</button>
            <button type="button" className="primary" onClick={skip}>Skip</button>
          </div>
        )}

        <footer className="fr-foot">
          {/* Skipping asks once and says what new chats will use; a second click (or Skip) skips. */}
          <button type="button" className="fr-later" onClick={() => (confirmSkip ? skip() : setConfirmSkip(true))}>Set up later</button>
          <div className="fr-nav">
            {step > 0 && <button type="button" className="cust-ghost-btn" onClick={() => go(step - 1)}>Back</button>}
            {isLast && onStartTour && <button type="button" className="cust-ghost-btn" onClick={() => finish(true)}>Finish and take the tour</button>}
            <button type="button" className="primary" disabled={!canContinue} onClick={() => (isLast ? finish(false) : go(step + 1))}>{isLast ? 'Finish' : 'Continue'}</button>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default FirstRun;
