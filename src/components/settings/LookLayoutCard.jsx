import React from 'react';
import { lookSettings, modeSettings, LOOK_DEFAULTS, isLookDefault } from '../firstrun/firstRun.js';
import { ColorModePicker, LookGrid, LayoutGrid, colorModeIsLight } from '../firstrun/LookPicker.jsx';

// Item 65: Settings → Appearance → Look and layout. The same pickers as the first-run setup
// (firstrun/LookPicker.jsx). Every pick is saved at once, so the app changes while you choose:
// the colour mode and look through data-theme / data-look, the layout through App's applyLayout.

export function LookLayoutCard({ settings, setSettings }) {
  const s = settings || {};
  const mode = ['auto', 'dark', 'light'].includes(s.theme) ? s.theme : 'dark';
  const look = s.look || 'akron';
  const layout = s.layout || 'classic';
  const atDefault = isLookDefault(s);
  return (
    <div className="settings-card" data-testid="settings-look-layout">
      <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <h3 style={{ margin: 0 }}>Look and layout</h3>
        <button type="button" className="btn-mini" data-testid="look-reset" disabled={atDefault}
          title={atDefault ? 'Already the default look' : 'Back to the Akron look, dark mode and the Classic layout'}
          onClick={() => setSettings({ ...s, ...LOOK_DEFAULTS })}>Reset to default</button>
      </div>
      <p className="muted" style={{ margin: '6px 0 8px' }}>The same choices as in Set up Akron, applied as you pick. A look sets the colours and the accent; you can still pick your own accent below.</p>
      <div className="fr-label">Colour mode</div>
      <div style={{ margin: '6px 0 10px' }}>
        <ColorModePicker value={mode} onChange={(m) => setSettings({ ...s, ...modeSettings(look, m) })} />
      </div>
      <div className="fr-label">Look</div>
      <div style={{ margin: '6px 0 10px' }}>
        <LookGrid value={look} light={colorModeIsLight(mode)} onPick={(id) => setSettings({ ...s, ...lookSettings(id) })} />
      </div>
      <div className="fr-label">Layout</div>
      <div style={{ marginTop: 6 }}>
        <LayoutGrid value={layout} onPick={(id) => setSettings({ ...s, layout: id })} />
      </div>
    </div>
  );
}

export default LookLayoutCard;
