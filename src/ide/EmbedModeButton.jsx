import React, { useEffect, useState } from 'react';

// Status-bar switch for the embedder behind codebase search:
// Auto (cloud key if set, else local Ollama) -> Local -> Cloud -> Off.
const MODES = ['auto', 'local', 'cloud', 'off'];
const LABEL = { auto: 'Auto', local: 'Local', cloud: 'Cloud', off: 'Off' };

export function EmbedModeButton() {
  const [state, setState] = useState(null);

  const load = async (payload) => {
    if (!window.autobot || !window.autobot.ideEmbedConfig) return;
    try {
      const r = await window.autobot.ideEmbedConfig(payload || { action: 'get' });
      if (r && r.ok) setState(r);
    } catch (_) {}
  };

  useEffect(() => { load(); }, []);
  if (!state) return null;

  const mode = (state.config && state.config.mode) || 'auto';
  const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  const active = state.active;
  const where = active ? `${active.local ? 'local Ollama' : active.provider} · ${active.model}` : 'keyword + sparse only (no embedding model)';
  const localNote = state.local ? `Local models: ${state.local.installed.join(', ')}` : 'No local Ollama embedding model on 127.0.0.1:11434 (try: ollama pull nomic-embed-text)';

  return (
    <button
      type="button"
      className={'ide-sb-item' + (active && active.local ? ' accent' : '')}
      title={`Codebase search embeddings: ${LABEL[mode]} → ${where}\n${localNote}\nClick for ${LABEL[next]}`}
      onClick={() => load({ action: 'set', config: { mode: next } })}
    >
      Index: {LABEL[mode]}
    </button>
  );
}
