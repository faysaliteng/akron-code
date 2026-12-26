import React, { useEffect, useRef, useState } from 'react';
import { useDismiss } from '../utils/appHelpers.jsx';
import { applyPreferredTheme, getIdeExtensionState, getPreferredIdeTheme, getPreferredIconTheme, onIdeExtensionsChanged, previewIdeTheme, setPreferredIconTheme, setPreferredIdeTheme } from './extensions/extensionHost.js';

/**
 * IDE › Themes: the editor's colour theme and file icon theme (Akron's built-in
 * themes: Akron, Tokyo Night, Dracula, GitHub, One Dark). Akron is extended with
 * its own Plugins, not VS Code extensions.
 */
export function ThemesPanel({ appTheme = 'dark' }) {
  const [state, setState] = useState(getIdeExtensionState());
  const [theme, setTheme] = useState(getPreferredIdeTheme());
  const [iconTheme, setIconTheme] = useState(getPreferredIconTheme());
  const [open, setOpen] = useState('');
  const ref = useRef(null);
  useDismiss(Boolean(open), [ref], () => setOpen(''));
  // The list closed while a theme was only being previewed (Esc, a click outside): show the chosen one again.
  const wasColorOpen = useRef(false);
  useEffect(() => {
    if (wasColorOpen.current && open !== 'color') applyPreferredTheme(appTheme);
    wasColorOpen.current = open === 'color';
  }, [open, appTheme]);
  useEffect(() => onIdeExtensionsChanged((s) => { setState(s); setTheme(getPreferredIdeTheme()); setIconTheme(getPreferredIconTheme()); }), []);
  const themes = [{ id: '', label: 'Akron (follows app)' }, ...((state && state.themes) || [])];
  const icons = [{ id: '', label: 'Akron (default)' }, ...((state && state.iconThemes) || [])];
  const label = (list, id) => (list.find((t) => t.id === id) || list[0]).label;
  return (
    <div className="ide-panel ide-themes-panel" ref={ref}>
      <div className="ide-panel-head"><span className="ide-panel-title">Themes</span></div>
      <div className="ide-ext-theme">
        <button type="button" className={'ide-ext-theme-btn' + (open === 'color' ? ' open' : '')} onClick={() => setOpen((o) => (o === 'color' ? '' : 'color'))} aria-expanded={open === 'color'}>
          <span className="muted">Color Theme</span><b title={label(themes, theme)}>{label(themes, theme)}</b><span className="ide-ext-caret">{open === 'color' ? '▴' : '▾'}</span>
        </button>
        {open === 'color' && (
          <div className="ide-ext-theme-list" role="listbox" onMouseLeave={() => applyPreferredTheme(appTheme)}>
            {themes.map((t) => (
              <button key={t.id || 'akron'} type="button" role="option" aria-selected={t.id === theme} className={'ide-ext-theme-opt' + (t.id === theme ? ' on' : '')}
                onMouseEnter={() => previewIdeTheme(t.id, appTheme)} onClick={() => { setTheme(t.id); setPreferredIdeTheme(t.id, appTheme); setOpen(''); }}>
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="ide-ext-theme ide-ext-icontheme">
        <button type="button" className={'ide-ext-theme-btn' + (open === 'icon' ? ' open' : '')} onClick={() => setOpen((o) => (o === 'icon' ? '' : 'icon'))} aria-expanded={open === 'icon'}>
          <span className="muted">File Icon Theme</span><b title={label(icons, iconTheme)}>{label(icons, iconTheme)}</b><span className="ide-ext-caret">{open === 'icon' ? '▴' : '▾'}</span>
        </button>
        {open === 'icon' && (
          <div className="ide-ext-theme-list" role="listbox">
            {icons.map((t) => (
              <button key={t.id || 'akron'} type="button" role="option" aria-selected={t.id === iconTheme} className={'ide-ext-theme-opt' + (t.id === iconTheme ? ' on' : '')}
                onClick={() => { setIconTheme(t.id); setPreferredIconTheme(t.id); setOpen(''); }}>
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
