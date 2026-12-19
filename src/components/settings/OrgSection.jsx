import React, { useState, useEffect, useCallback } from 'react';
import '../../styles/settings-wells.css'; // the boxed sub-blocks (carbon insets in Emerald Carbon)

// Phase 10: what the member's organisation set (read-only here; the main process enforces it):
// app policies, shared skills/plugins/automations, and the CyberHunt model for verified companies.
export function OrgSection({ provider, setProvider }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setSt(window.autobot.orgStatus ? await window.autobot.orgStatus() : null); } catch (_) { setSt(null); }
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!st) return null;
  const pol = st.policy || {};
  const shared = st.shared || {};
  const cyber = st.cyberhunt || {};
  if (!pol.active && !shared.org && !cyber.available) return null;
  const syncNow = async () => {
    setBusy(true);
    try { await window.autobot.orgSync(); } catch (_) {}
    setBusy(false);
    load();
  };
  const usingCyber = provider && provider.transport === 'cyberhunt';
  return (
    <div className="settings-card">
      <h3>Your organisation{shared.org && shared.org.name ? ` — ${shared.org.name}` : ''}</h3>
      {pol.active && (
        <div className="org-policy">
          <p className="hint">Your organisation sets these for Akron Code. Anything outside them is blocked.</p>
          <ul>
            {pol.localOnly && <li>Local models only</li>}
            {!pol.localOnly && pol.providers && pol.providers.length > 0 && <li>Allowed model providers: {pol.providers.join(', ')}</li>}
            {pol.disabledTools && pol.disabledTools.length > 0 && <li>Switched off: {pol.disabledTools.join(', ')}</li>}
            {pol.blockedHosts && pol.blockedHosts.length > 0 && <li>Blocked hosts: {pol.blockedHosts.join(', ')}</li>}
            {pol.connectors === 'none' && <li>No connectors</li>}
            {pol.connectors === 'list' && <li>Allowed connectors: {(pol.connectorList || []).join(', ') || 'none'}</li>}
          </ul>
        </div>
      )}
      {shared.org && (
        <div className="org-shared">
          <p className="hint">From your organisation: {shared.items && shared.items.length ? shared.items.map((i) => `${i.name} (${i.kind})`).join(', ') : 'nothing shared yet'}. Shared automations arrive paused; turn them on under Automations.</p>
          <button type="button" className="btn-mini" disabled={busy} onClick={syncNow}>{busy ? 'Syncing…' : 'Sync now'}</button>
        </div>
      )}
      {cyber.available && cyber.provider && (
        <div className="org-cyberhunt">
          <p className="hint"><b>Akron CyberHunt</b> — the security-research model for verified cybersecurity companies. It uses Akron’s tools under your usual permission prompts; every request is checked against your company’s verification.</p>
          <button type="button" className={'btn-mini' + (usingCyber ? '' : ' primary')} disabled={usingCyber} onClick={() => setProvider((v) => ({ ...v, ...cyber.provider }))}>
            {usingCyber ? 'Using CyberHunt' : 'Use CyberHunt'}
          </button>
        </div>
      )}
    </div>
  );
}
