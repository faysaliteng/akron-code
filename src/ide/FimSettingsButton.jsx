import React, { useEffect, useRef, useState } from 'react';
import { useDismiss } from '../utils/appHelpers.jsx';

// Status-bar menu for inline (FIM) completions. On/off is the Ghost toggle next
// to it; this sets where completions come from and where they are switched off:
//   mode   Auto (local Ollama first, then cloud) | Local only | Cloud only
//   model  Auto, a local Ollama code model, or a provider model with a FIM shape
//   disabledLanguages  per-language off list (e.g. markdown, plaintext)
const MODES = [
  { id: 'auto', label: 'Auto' },
  { id: 'local', label: 'Local' },
  { id: 'cloud', label: 'Cloud' },
];

export function FimSettingsButton({ language = '' }) {
  const [state, setState] = useState(null);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  useDismiss(open, [wrapRef], () => setOpen(false));

  const load = async (payload) => {
    if (!window.autobot || !window.autobot.ideFimConfig) return;
    try {
      const r = await window.autobot.ideFimConfig(payload || { action: 'get' });
      if (r && r.ok) setState(r);
    } catch (_) {}
  };

  useEffect(() => { load(); }, []);
  if (!state) return null;

  const cfg = state.config || { mode: 'auto', model: '', disabledLanguages: [] };
  const disabled = cfg.disabledLanguages || [];
  const lang = String(language || '').toLowerCase();
  const offHere = Boolean(lang) && disabled.includes(lang);
  const set = (patch) => load({ action: 'set', config: patch });
  const modelLabel = cfg.model ? cfg.model.replace(/^ollama:/, '') : 'Auto';
  const active = (state.providers || [])[0];
  const title = `Inline completions (FIM): ${MODES.find((m) => m.id === cfg.mode)?.label || 'Auto'} · ${modelLabel}`
    + (active ? `\nNext request goes to ${active.model} (${active.format})` : '\nNo FIM-capable model found')
    + (offHere ? `\nOff for ${lang}` : '');

  return (
    <div className="ide-sb-branch-wrap" ref={wrapRef}>
      <button
        type="button"
        className={'ide-sb-item' + (offHere ? ' muted' : '')}
        title={title}
        onClick={() => { if (!open) load({ action: 'get' }); setOpen((v) => !v); }}
      >
        FIM: {offHere ? 'Off here' : modelLabel}
      </button>
      {open && (
        <div className="ide-sb-popover right" role="dialog" aria-label="Inline completion settings">
          <div className="ide-sb-pop-head">Source</div>
          <div className="ide-sb-pop-list ide-fim-row">
            {MODES.map((m) => (
              <button key={m.id} type="button" className={'ide-sb-pop-row' + (cfg.mode === m.id ? ' on' : '')} onClick={() => set({ mode: m.id })}>
                {cfg.mode === m.id ? '✓ ' : ''}{m.label}
              </button>
            ))}
          </div>
          <div className="ide-sb-pop-head">Model</div>
          <div className="ide-sb-pop-list">
            <button type="button" className={'ide-sb-pop-row' + (!cfg.model ? ' on' : '')} onClick={() => set({ model: '' })}>
              {!cfg.model ? '✓ ' : ''}Auto (fastest available)
            </button>
            {(state.local || []).map((n) => {
              const id = `ollama:${n}`;
              return (
                <button key={id} type="button" className={'ide-sb-pop-row' + (cfg.model === id ? ' on' : '')} onClick={() => set({ model: id, mode: cfg.mode === 'cloud' ? 'auto' : cfg.mode })}>
                  {cfg.model === id ? '✓ ' : ''}{n} <span className="ide-fim-tag">local</span>
                </button>
              );
            })}
            {(state.cloud || []).map((n) => (
              <button key={n} type="button" className={'ide-sb-pop-row' + (cfg.model === n ? ' on' : '')} onClick={() => set({ model: n, mode: cfg.mode === 'local' ? 'auto' : cfg.mode })}>
                {cfg.model === n ? '✓ ' : ''}{n} <span className="ide-fim-tag">provider</span>
              </button>
            ))}
            {!(state.local || []).length && (
              <div className="ide-sb-pop-empty">No local code model on 127.0.0.1:11434 (e.g. ollama pull qwen2.5-coder:1.5b-base)</div>
            )}
            <button type="button" className="ide-sb-pop-row" onClick={() => load({ action: 'probe' })}>Rescan local models</button>
          </div>
          <div className="ide-sb-pop-head">Languages</div>
          <div className="ide-sb-pop-list">
            {lang && (
              <button
                type="button"
                className="ide-sb-pop-row"
                onClick={() => set({ disabledLanguages: offHere ? disabled.filter((l) => l !== lang) : [...disabled, lang] })}
              >
                {offHere ? `Turn on for ${lang}` : `Turn off for ${lang}`}
              </button>
            )}
            {disabled.length === 0 ? (
              <div className="ide-sb-pop-empty">On for every language</div>
            ) : disabled.map((l) => (
              <button key={l} type="button" className="ide-sb-pop-row" title={`Turn inline completions back on for ${l}`} onClick={() => set({ disabledLanguages: disabled.filter((x) => x !== l) })}>
                Off: {l} <span className="ide-fim-tag">×</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
