import React from 'react';
import { SURFACES, NEW_CHAT_STARTS, defaultLabel, newChatStartsFrom } from './firstRun.js';
import { LookLayoutCard } from '../settings/LookLayoutCard.jsx';
import { linkedAppearance } from '../settings/ExtendedSettingsPanels.jsx';
import { useOrcaAppearance } from '../../orcaPlugins.js';

// Items 62, 63, 65: every first-run choice also lives in Settings.
// Appearance → Look and layout (settings/LookLayoutCard.jsx, re-exported here); General → how new
// chats open and the default agent.

/** Ask the app to open the setup sheet, optionally at one step (0-based). */
export function openSetup(step) {
  try { window.dispatchEvent(new CustomEvent('akron:openSetup', { detail: Number.isInteger(step) ? { step } : {} })); } catch (_) {}
}

// Item 53: terminal themes and fonts from installed Orca plugins (Customizations → Orca plugins).
export function PluginAppearanceCard({ settings, setSettings }) {
  const s = settings || {};
  const { terminalThemes, fonts } = useOrcaAppearance();
  if (!terminalThemes.length && !fonts.length) return null;
  const typo = s.typography || {};
  const useFont = (family, which) => {
    const next = { ...typo, ...(which === 'ui' ? { uiPreset: 'custom', uiCustomFont: family } : { monoPreset: 'custom', monoCustomFont: family }) };
    setSettings({ ...s, ...linkedAppearance(typo, next), typography: next });
  };
  return (
    <div className="settings-card" data-testid="settings-plugin-appearance">
      <h3>From Orca plugins</h3>
      {terminalThemes.length > 0 && (
        <div className="row" style={{ alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span className="muted">Terminal colours</span>
          <select value={s.terminalTheme || ''} aria-label="Terminal colours" onChange={(e) => setSettings({ ...s, terminalTheme: e.target.value })}>
            <option value="">Akron (follows light and dark)</option>
            {terminalThemes.map((t) => <option key={t.id} value={t.id}>{t.label} · {t.plugin}</option>)}
          </select>
        </div>
      )}
      {fonts.map((f) => {
        const onUi = typo.uiPreset === 'custom' && typo.uiCustomFont === f.family;
        const onMono = typo.monoPreset === 'custom' && typo.monoCustomFont === f.family;
        return (
          <div key={f.family} className="row" style={{ alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
            <span style={{ fontFamily: `"${f.family}", sans-serif`, minWidth: 140 }}>{f.original}</span>
            <span className="muted">{f.plugin}</span>
            <button type="button" className={'btn-mini' + (onUi ? ' primary' : '')} aria-pressed={onUi} onClick={() => useFont(f.family, 'ui')}>Use for the interface</button>
            <button type="button" className={'btn-mini' + (onMono ? ' primary' : '')} aria-pressed={onMono} onClick={() => useFont(f.family, 'mono')}>Use for code</button>
          </div>
        );
      })}
    </div>
  );
}

export function WorkStyleCard({ settings, setSettings }) {
  const s = settings || {};
  const surface = s.defaultSurface === 'terminal' ? 'terminal' : 'chat';
  const label = defaultLabel(s);
  const starts = newChatStartsFrom(s);
  return (
    <div className="settings-card" data-testid="settings-work-style">
      <h3>How you work</h3>
      <div className="row" style={{ alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span className="muted">New chats open as</span>
        <div className="seg-control" role="radiogroup" aria-label="New chats open as">
          {SURFACES.map((x) => (
            <button key={x.id} type="button" role="radio" aria-checked={surface === x.id} title={x.sub}
              className={'seg-btn' + (surface === x.id ? ' on' : '')} onClick={() => setSettings({ ...s, defaultSurface: x.id })}>{x.label}</button>
          ))}
        </div>
      </div>
      <div className="row" style={{ alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        <span className="muted">Default agent</span>
        <strong>{label || 'Not chosen yet'}</strong>
        <button type="button" className="btn-mini" onClick={() => openSetup(1)}>Change…</button>
        <button type="button" className="btn-mini" onClick={() => openSetup(0)}>Set up Akron again</button>
      </div>
      <p className="muted" style={{ margin: '6px 0 0' }}>Or open the model menu in any chat and click Make default.</p>
      <div className="row" style={{ alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        <span className="muted">New chats start with</span>
        <div className="seg-control" role="radiogroup" aria-label="New chats start with">
          {NEW_CHAT_STARTS.map((x) => (
            <button key={x.id} type="button" role="radio" aria-checked={starts === x.id} title={x.sub}
              className={'seg-btn' + (starts === x.id ? ' on' : '')} onClick={() => setSettings({ ...s, newChatModel: x.id })}>{x.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}

export { LookLayoutCard };
export default LookLayoutCard;
