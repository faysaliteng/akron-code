import React, { useCallback, useEffect, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { useVoiceDictation } from '../../voice';
import { ask, hasVoice, onVoice } from '../../live-voice/client.js';
import { isReading, stopReading, subscribeReading, toggleReading } from '../../live-voice/reading.js';
import { CALL_NAME, VOICE_LANGS, modelForLang, voiceEngineOf, voiceLangOf } from '../../live-voice/settings.mjs';
import { keyHint } from '../../ide/shortcuts.js';
import { partLine } from '../../utils/partLine.js';
import { tf } from '../../i18n-dom.js';

// The speech models and voices of electron/voice/lib/models.js and mouth.js, in words of this page.
const MODELS = [
  { id: 'quick', label: 'Quick', sub: '25 European languages. The words appear fastest.' },
  { id: 'precise', label: 'Precise', sub: '49 languages, also Arabic, Bengali, Chinese, Hindi, Japanese, Korean and Turkish.' },
  { id: 'world', label: 'Worldwide', sub: 'More than 1,600 languages. Writes without commas and full stops, slower, and needs about 2.5 GB of memory while it listens.' },
];
const VOICES = [
  { id: 'F5', label: 'Gentle, female' }, { id: 'F2', label: 'Bright, female' }, { id: 'F1', label: 'Calm, female' }, { id: 'F3', label: 'Clear, female' }, { id: 'F4', label: 'Crisp, female' },
  { id: 'M5', label: 'Warm, male' }, { id: 'M1', label: 'Lively, male' }, { id: 'M2', label: 'Deep, male' }, { id: 'M3', label: 'Polished, male' }, { id: 'M4', label: 'Friendly, male' },
];
const mb = (n) => `${Math.round((n || 0) / 1e6)} MB`;

/** Settings → Voice & Dictation: voice typing, answers read aloud, and the talk with its standby. */
export function VoiceSection({ settings, setSettings }) {
  const patch = useCallback((p) => setSettings((s) => ({ ...s, ...p })), [setSettings]);
  const [info, setInfo] = useState(null);
  const [getting, setGetting] = useState(null); // { id, part }
  const [err, setErr] = useState('');
  const [heard, setHeard] = useState('');
  const [name, setName] = useState(settings.voiceName || CALL_NAME);
  const trying = React.useSyncExternalStore(subscribeReading, () => isReading('voice-try'));
  const refresh = useCallback(() => ask('info').then((r) => { if (r.ok) { setInfo(r); setGetting(r.getting || null); } }), []);
  useEffect(() => { if (!hasVoice()) return undefined; refresh(); return onVoice((e) => { if (e.kind === 'get') setGetting({ id: e.id, part: e.part }); }); }, [refresh]);

  const engine = voiceEngineOf(settings);
  const lang = voiceLangOf(settings);
  const live = !!(info && info.engine);
  const own = engine === 'local' && live;
  const wants = modelForLang(lang || (typeof navigator !== 'undefined' ? navigator.language : 'en'));
  const uses = info ? info.uses : '';
  const used = info && info.models.find((m) => m.id === uses);
  const unknown = !!(lang && used && used.languages && !used.languages.includes(lang));

  const get = async (id) => { setErr(''); setGetting({ id, part: 0 }); const r = await ask('get', { id }); setGetting(null); if (!r.ok && r.error) setErr(r.part ? partLine(r.part) : tf(r.error)); await refresh(); return r.ok; };
  const drop = async (id) => { await ask('drop', { id }); refresh(); };
  const test = useVoiceDictation({
    engine, lang, by: 'settings',
    onLive: (t) => { setErr(''); setHeard(`${t.done} ${t.now}`.trim()); },
    onTranscript: (t) => { setErr(''); setHeard(t); }, onError: setErr,
  });
  const wake = async (on) => { patch({ voiceWake: on }); if (on && info && !info.spot) get('spot'); };
  const callName = () => { const n = name.replace(/\s+/g, ' ').trim() || CALL_NAME; setName(n); if (n !== (settings.voiceName || CALL_NAME)) patch({ voiceName: n }); };

  const load = (id) => (getting && getting.id === id ? (
    <span className="voice-load" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(getting.part * 100)}>
      <span className="voice-load-bar"><span style={{ width: `${Math.round(getting.part * 100)}%` }} /></span>
      <button type="button" className="btn-mini" onClick={() => ask('stopGet')}>Stop</button>
    </span>
  ) : null);
  const natural = (info && info.natural) || {};
  const india = (info && info.india) || {};

  return (
    <>
      <div className="settings-card" data-testid="voice-typing">
        <h3><Icon name="Microphone" size={14} /> Voice typing</h3>
        <p className="muted" style={{ marginTop: 0 }}>Click the microphone at the message box and speak: the words appear while you speak. This happens on this computer. The sound is not kept and goes nowhere.</p>
        <div className="row">
          <label>Speech becomes text
            <select value={engine} onChange={(e) => patch({ voiceEngine: e.target.value })}>
              <option value="local">On this computer, while you speak</option>
              <option value="gateway">At your AI provider, after you stop</option>
            </select>
          </label>
          <label>You speak
            <select value={lang} onChange={(e) => patch({ voiceLang: e.target.value })}>
              <option value="">Any language, it notices by itself</option>
              {VOICE_LANGS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
        </div>
        {engine === 'local' && info && !live && <p className="muted">This version of Akron Code has no speech engine for live text on this computer. A recording is written down after you stop.</p>}
        {own && (
          <div className="ct-list">
            {MODELS.map((m) => {
              const x = info.models.find((y) => y.id === m.id) || {};
              return (
                <div key={m.id} className="ct-row voice-model">
                  <span><b>{m.label}</b>{!x.has && m.id === wants && <em className="voice-tag">Fits your language</em>}{uses === m.id && <em className="voice-tag on">In use</em>}<br /><small className="muted">{m.sub}</small></span>
                  {load(m.id) || (!x.has
                    ? <button type="button" className={'btn-mini' + (m.id === wants && !uses ? ' primary' : '')} disabled={!!getting} onClick={() => { patch({ voiceModel: m.id }); get(m.id); }}>{tf('Download {size}', { size: mb(x.bytes) })}</button>
                    : <span className="voice-btns">{uses !== m.id && <button type="button" className="btn-mini" onClick={() => { patch({ voiceModel: m.id }); setTimeout(refresh, 300); }}>Use</button>}{x.mine && <button type="button" className="btn-mini" onClick={() => drop(m.id)}>Remove</button>}</span>)}
                </div>
              );
            })}
          </div>
        )}
        {live && info.more > 0 && <p className="muted" data-testid="voice-engine-comes">{tf('The speech engine ({size}) comes with the first download. It is in the sizes shown here.', { size: mb(info.more) })}</p>}
        {own && unknown && <p className="voice-warn">The speech model in use does not know this language. Use “Precise” for it.</p>}
        <div className="voice-test">
          <button type="button" className={'btn-mini' + (test.state !== 'idle' ? ' primary' : '')} disabled={own && !uses} onClick={() => { if (test.state === 'idle') setHeard(''); test.toggle(); }}>
            <Icon name={test.state === 'transcribing' ? 'Spinner' : 'Microphone'} size={13} className={test.state === 'transcribing' ? 'spin' : ''} />
            <span>{test.state === 'idle' ? 'Try the microphone' : test.state === 'recording' ? 'Listening. Click to stop.' : 'Writing down the last words…'}</span>
          </button>
          {test.statusNote && <span className="muted">{test.statusNote}</span>}
          {heard && <span className="voice-heard" data-no-i18n>{heard}</span>}
          <span className="muted">{tf('Shortcut')}{keyHint('dictate')}</span>
        </div>
        {err && <p className="voice-warn" role="alert">{err}</p>}
      </div>

      <div className="settings-card" data-testid="voice-read">
        <h3><Icon name="Volume" size={14} /> Read aloud</h3>
        <p className="muted" style={{ marginTop: 0 }}>The small speaker under an answer reads it to you. Code, tables and addresses stay on the screen. It is silent as soon as you speak or press stop.</p>
        <label className="check"><input type="checkbox" checked={settings.voiceRead === true} onChange={(e) => { patch({ voiceRead: e.target.checked }); if (!e.target.checked) stopReading(); }} /> Read new answers aloud while they are written</label>
        {live && (
          <div className="ct-list">
            <div className="ct-row voice-model">
              <span><b>Natural voices</b>{natural.has && <em className="voice-tag on">Ready</em>}<br /><small className="muted">Ten voices in 31 languages, made on this computer. Until they are here, and for other languages, the voice of your computer reads.</small>{!natural.has && natural.licence && <><br /><small><a href={natural.licence} onClick={(e) => { e.preventDefault(); window.autobot.openExternal(natural.licence); }}>Licence with rules for their use</a></small></>}</span>
              {load('talk') || (!natural.has ? <button type="button" className="btn-mini" disabled={!!getting} onClick={() => get('talk')}>{tf('Download {size}', { size: mb(natural.bytes) })}</button> : natural.mine ? <button type="button" className="btn-mini" onClick={() => drop('talk')}>Remove</button> : null)}
            </div>
            <div className="ct-row voice-model" data-testid="voice-india">
              <span><b>Natural voices for Bengali and other languages of South Asia</b>{india.has && <em className="voice-tag on">Ready</em>}<br /><small className="muted">Bengali, Assamese, Kannada, Malayalam, Marathi, Nepali, Punjabi, Tamil, Telugu and more, made on this computer. Recorded in India by AI4Bharat, IIT Madras.</small>{!india.has && india.licence && <><br /><small><a href={india.licence} onClick={(e) => { e.preventDefault(); window.autobot.openExternal(india.licence); }}>Licence CC BY 4.0</a></small></>}</span>
              {load('india') || (!india.has ? <button type="button" className="btn-mini" disabled={!!getting} onClick={() => get('india')}>{tf('Download {size}', { size: mb(india.bytes) })}</button> : india.mine ? <button type="button" className="btn-mini" onClick={() => drop('india')}>Remove</button> : null)}
            </div>
          </div>
        )}
        <div className="row" style={{ marginTop: 8 }}>
          {(natural.has || india.has) && (
            <label>Voice
              <select value={settings.voiceSpeaker || 'F5'} onChange={(e) => patch({ voiceSpeaker: e.target.value })}>
                {VOICES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                <option value="system">The voice of this computer</option>
              </select>
            </label>
          )}
          <label>Speed
            <select value={String(settings.voiceSpeed || 1)} onChange={(e) => patch({ voiceSpeed: Number(e.target.value) })}>
              <option value="0.8">Slower</option>
              <option value="0.9">A little slower</option>
              <option value="1">Normal</option>
              <option value="1.15">A little faster</option>
              <option value="1.3">Faster</option>
            </select>
          </label>
        </div>
        <div className="voice-test"><button type="button" className="btn-mini" aria-pressed={trying} onClick={() => toggleReading('voice-try', tf('This is how I sound when I read an answer to you.'))}><Icon name={trying ? 'Stop' : 'Volume'} size={13} /> <span>{trying ? 'Stop' : 'Listen to it'}</span></button></div>
      </div>

      <div className="settings-card" data-testid="voice-talk">
        <h3><Icon name="Voice" size={14} /> Talk</h3>
        <p className="muted" style={{ marginTop: 0 }}>Turn on “Voice conversation” in the answer tools of the message box: Akron listens, sends when you have finished, reads the answer and listens again. Say “stop” to end what it does.</p>
        <label className="check"><input type="checkbox" checked={own && settings.voiceWake === true} disabled={!own || !uses} onChange={(e) => wake(e.target.checked)} /> Start a talk when I say its name</label>
        <p className="muted" style={{ margin: '2px 0 8px' }}>The microphone then stays open while Akron Code runs, also when nobody speaks for hours. What it hears stays on this computer and is forgotten at once, unless its name was said.</p>
        <div className="row">
          <label>Its name
            <input type="text" value={name} maxLength={30} disabled={!own} onChange={(e) => setName(e.target.value)} onBlur={callName} onKeyDown={(e) => { if (e.key === 'Enter') callName(); }} />
          </label>
        </div>
        <p className="muted" style={{ margin: 0 }}>{tf('Say “Hey {name}”, then what you want.', { name: settings.voiceName || CALL_NAME })}</p>
        {load('spot')}
      </div>
    </>
  );
}
export default VoiceSection;
