import React, { useEffect, useState } from 'react';
import { isComposingEvent } from '../../utils/imeGuard.js';

// + → Figma design. Connects Figma if it isn't already (a personal access token, or the
// MCP server built into the Figma desktop app), takes the frame link, and drops a ready
// prompt into the composer. The agent then reads the frame and builds it.
const api = () => (typeof window !== 'undefined' ? window.autobot : null) || {};

const LEAD = 'Import this Figma design and build it as working code (match layout, spacing, colors and text; export its images into the project): ';

export function FigmaDialog({ open, onClose, onInsert, Icon }) {
  const [url, setUrl] = useState('');
  const [method, setMethod] = useState('token'); // token | desktop
  const [token, setToken] = useState('');
  const [connected, setConnected] = useState(null); // null = unknown
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setMsg('');
    // Is a Figma connector already connected?
    (async () => {
      try {
        const r = await api().listPlugins?.({});
        const list = (r && (r.plugins || r.items || r)) || [];
        const on = Array.isArray(list) && list.some((p) => /^figma/.test(p.id || '') && (p.connected || p.toolCount > 0));
        setConnected(Boolean(on));
      } catch (_) { setConnected(false); }
    })();
  }, [open]);

  if (!open) return null;

  const validUrl = /figma\.com\/(file|design|board|proto)\//i.test(url.trim());

  const run = async () => {
    if (busy) return;
    const link = url.trim();
    if (!validUrl) { setMsg('Paste a Figma frame or file link (figma.com/design/…).'); return; }
    setBusy(true); setMsg('');
    try {
      if (!connected) {
        setMsg('Connecting to Figma…');
        let r;
        if (method === 'token') {
          const t = token.trim();
          if (!/^(figd_|fig[ou]_)?[A-Za-z0-9_-]{20,}$/.test(t)) { setMsg('Paste your Figma personal access token (Figma → Settings → Security).'); setBusy(false); return; }
          r = await api().configurePlugin('figma-token', { apiKey: t });
        } else {
          r = await api().configurePlugin('figma-desktop', {});
        }
        if (!r || !r.ok) {
          setMsg(method === 'desktop'
            ? 'Couldn’t reach the Figma desktop app. Open Figma, turn on Dev Mode → MCP server, then try again.'
            : (r && r.error) || 'That token didn’t work. Check it and try again.');
          setBusy(false); return;
        }
        setConnected(true);
      }
      onInsert(LEAD + link + '\n' + link);
      onClose();
    } catch (e) {
      setMsg((e && e.message) || 'Something went wrong connecting to Figma.');
    } finally { setBusy(false); }
  };

  return (
    <div className="ide-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="ide-modal figma-dialog" role="dialog" aria-modal="true" aria-label="Import a Figma design">
        <div className="figma-head">
          <h3>{Icon ? <Icon name="Palette" size={15} /> : null} Import a Figma design</h3>
          <button type="button" className="ide-icon-btn" aria-label="Close" onClick={() => !busy && onClose()}>✕</button>
        </div>
        <div className="figma-body">
          <label className="figma-field">Figma frame or file link
            <input type="url" autoFocus value={url} placeholder="https://www.figma.com/design/…?node-id=…"
              onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingEvent(e)) run(); }} />
          </label>
          <p className="figma-hint">In Figma, right-click a frame → <b>Copy link to selection</b>.</p>

          {connected === false && (
            <div className="figma-connect">
              <div className="figma-tabs" role="tablist">
                <button type="button" role="tab" className={method === 'token' ? 'on' : ''} onClick={() => setMethod('token')}>Access token</button>
                <button type="button" role="tab" className={method === 'desktop' ? 'on' : ''} onClick={() => setMethod('desktop')}>Figma desktop app</button>
              </div>
              {method === 'token' ? (
                <label className="figma-field">Figma personal access token
                  <input type="password" value={token} autoComplete="off" spellCheck={false} placeholder="figd_…"
                    onChange={(e) => setToken(e.target.value)} />
                  <span className="figma-hint">Figma → Settings → Security → Personal access tokens → create one (scope: File content, read-only is fine). Stored encrypted on this computer.</span>
                </label>
              ) : (
                <p className="figma-hint">Open the Figma <b>desktop</b> app, turn on <b>Dev Mode → MCP server</b> (it runs locally on port 3845), select the frame, then import. No token needed.</p>
              )}
            </div>
          )}
          {connected === true && <p className="figma-hint ok">Figma is connected.</p>}

          {msg && <p className="figma-msg" role="status">{msg}</p>}
        </div>
        <div className="figma-foot">
          <button type="button" className="figma-cancel" onClick={() => !busy && onClose()}>Cancel</button>
          <button type="button" className="ide-primary-btn" disabled={busy || !validUrl} onClick={run}>
            {busy ? 'Working…' : connected === false ? 'Connect & import' : 'Import'}
          </button>
        </div>
      </div>
    </div>
  );
}
