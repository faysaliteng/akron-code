import React from 'react';
import { allLooks, COLOR_MODES, LAYOUTS } from './firstRun.js';
import { useOrcaAppearance } from '../../orcaPlugins.js';

// Item 65: the colour mode, look and layout pickers, shared by the first-run setup (FirstRun.jsx)
// and Settings → Appearance (settings/LookLayoutCard.jsx) so both show the same tiles.

/** Is the colour mode light now ("System" follows the computer). */
export function colorModeIsLight(mode) {
  if (mode === 'light') return true;
  if (mode !== 'auto') return false;
  try { return Boolean(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches); } catch (_) { return false; }
}

export function ColorModePicker({ value, onChange }) {
  return (
    <div className="fr-seg" role="radiogroup" aria-label="Colour mode">
      {COLOR_MODES.map((m) => (
        <button key={m.id} type="button" role="radio" aria-checked={value === m.id} className={value === m.id ? 'on' : ''} onClick={() => onChange(m.id)}>{m.label}</button>
      ))}
    </div>
  );
}

export function LookGrid({ value, light, onPick }) {
  useOrcaAppearance(); // Item 53: re-render when Orca plugins add or remove looks
  return (
    <div className="fr-looks" role="group" aria-label="Look">
      {allLooks().map((l) => {
        const c = light ? l.light : l.dark;
        return (
          <button key={l.id} type="button" className={'fr-look' + (value === l.id ? ' on' : '')} aria-pressed={value === l.id} onClick={() => onPick(l.id)}
            title={l.plugin ? `From the Orca plugin ${l.plugin}${l.only ? ` (${l.only} only)` : ''}` : undefined}>
            <span className="fr-look-sw" style={{ background: c[0], color: c[2] }} aria-hidden="true">
              <span className="bar" style={{ background: c[1] }} />
              <span className="ln" style={{ background: c[2] }} />
              <span className="ln short" style={{ background: c[2] }} />
              <span className="dot" style={{ background: light ? (l.lightAccent || l.accent) : l.accent }} />
            </span>
            <span className="fr-look-name">{l.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function LayoutPreview({ id }) {
  return (
    <div className={'fr-lay fr-lay-' + id} aria-hidden="true">
      {id !== 'focus' && <span className="side" />}
      <span className="main" />
      {id === 'classic' && <span className="pane" />}
      {id === 'terminal' && <span className="pane term" />}
      {id === 'ide' && <span className="pane editor" />}
    </div>
  );
}

export function LayoutGrid({ value, onPick }) {
  return (
    <div className="fr-layouts" role="group" aria-label="Layout">
      {LAYOUTS.map((l) => (
        <button key={l.id} type="button" className={'fr-layout' + (value === l.id ? ' on' : '')} aria-pressed={value === l.id} onClick={() => onPick(l.id)}>
          <LayoutPreview id={l.id} />
          <span className="fr-card-title">{l.label}</span>
          <span className="fr-card-sub">{l.sub}</span>
        </button>
      ))}
    </div>
  );
}
