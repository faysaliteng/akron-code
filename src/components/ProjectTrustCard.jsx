import React, { useEffect, useState } from 'react';
import { trustApproveOutcome } from '../utils/r0-hunt59.js';

// A folder's own .mcp.json servers and .claude/settings.json hooks run commands on this machine, and its
// permission rules (allow rules, default mode, extra folders) can stop the prompts, so they wait for approval. The chat shows exactly what would run; Allow is for this folder only
// (the main process approves only items whose hash still matches what is shown here). Hidden until a turn
// starts in such a folder; "Not now" hides it until the list changes.
export default function ProjectTrustCard({ activeId }) {
  const [req, setReq] = useState(null);
  const [dismissed, setDismissed] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent) return undefined;
    return window.autobot.onEvent((evt) => {
      if (evt && evt.type === 'project-trust-needed' && Array.isArray(evt.items) && evt.items.length) { setError(''); setReq({ cwd: evt.cwd, convId: evt.convId, items: evt.items }); }
    });
  }, []);

  if (!req || (req.convId && activeId && req.convId !== activeId)) return null;
  const sig = req.cwd + '|' + req.items.map((i) => i.kind + ':' + i.name + ':' + i.summary).join('|');
  if (dismissed[sig]) return null;

  const allow = async () => {
    setBusy(true);
    setError('');
    let r = null;
    let failure = null;
    try {
      // Send exactly what is on screen (with each item's hash): main approves only items that still match.
      r = await window.autobot.projectTrustApprove({ cwd: req.cwd, items: req.items.map((i) => ({ kind: i.kind, name: i.name, hash: i.hash })) });
    } catch (e) { failure = e || new Error('failed'); }
    setBusy(false);
    // Hunt 59: a failed call (or a "No" in the confirmation box) keeps the card; it used to vanish as if allowed.
    const out = trustApproveOutcome(r, failure);
    if (out.action === 'keep') { setError(out.error); return; }
    // Something changed after the card was drawn: show the new summary and ask again.
    setReq(out.action === 'again' ? { ...req, items: out.items } : null);
  };

  return (
    <div role="alertdialog" aria-label="This folder wants to run commands" className="project-trust-card"
      style={{ margin: '8px 12px', padding: '10px 12px', border: '1px solid var(--border, #8884)', borderRadius: 10, background: 'var(--panel, rgba(128,128,128,.10))', fontSize: 13 }}>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>This folder wants to run commands</div>
      <div style={{ opacity: 0.8, marginBottom: 6 }}>
        <code>{req.cwd}</code> has its own tool servers, hooks or permission rules. They did not start or apply. They take effect on the next message only if you allow them for this folder.
      </div>
      <ul style={{ margin: '0 0 8px', paddingInlineStart: 18, maxHeight: 160, overflow: 'auto' }}>
        {req.items.map((it) => (
          <li key={it.kind + it.name} style={{ marginBottom: 4 }}>
            <strong>{it.kind === 'hooks' ? 'Hooks' : it.kind === 'permissions' ? 'Permission rules' : it.kind === 'devcontainer' ? 'Dev container settings' : it.kind === 'lsp' ? 'Language tools from this folder' : it.kind === 'worktree' ? 'Worktree setup scripts from this folder' : `Tool server "${it.name}"`}</strong>{it.changed ? ' (changed since you allowed it)' : ''}
            <pre style={{ margin: '2px 0 0', whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12 }}>{it.summary}</pre>
          </li>
        ))}
      </ul>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" disabled={busy} onClick={allow}>Allow for this folder</button>
        <button type="button" disabled={busy} onClick={() => setDismissed((d) => ({ ...d, [sig]: true }))}>Not now</button>
      </div>
    </div>
  );
}
