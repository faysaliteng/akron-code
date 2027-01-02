import React, { useEffect, useRef, useState } from 'react';
import { policyChanged } from '../../utils/connectorIcons.js';
import '../../styles/settings-wells.css'; // each group is a boxed sub-block (a carbon inset in Emerald Carbon)

// Settings › Permissions & Privacy › Network & Privacy: every outbound connection
// Akron itself makes — host, when, what is sent — with a switch for each optional
// one and a Local-only master switch (electron/net-policy.js enforces them).
export function NetworkPrivacyCard({ Icon }) {
  const [state, setState] = useState(null);
  const [err, setErr] = useState('');
  const api = typeof window !== 'undefined' ? window.autobot : null;
  // Hunt 59: answers are numbered (two quick toggles could land out of order and show the older
  // state), and a failed change says so and reloads the real state instead of failing silently.
  const seqRef = useRef(0);
  const load = () => { // an answer without the list is a failed one: the page stays, the card waits
    const mine = ++seqRef.current;
    if (api && api.netPolicyList) api.netPolicyList().then((s) => { if (mine === seqRef.current && s && Array.isArray(s.optional)) setState(s); }).catch(() => {});
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!state) return null;
  const set = async (patch) => {
    if (!api || !api.netPolicySet) return;
    const mine = ++seqRef.current;
    setErr('');
    try {
      const s = await api.netPolicySet(patch);
      if (!s || s.ok === false || !Array.isArray(s.optional)) { setErr((s && s.error) || 'The change was not saved.'); load(); return; }
      policyChanged(s);
      if (mine === seqRef.current) setState(s);
    } catch (e) {
      setErr((e && e.message) || String(e));
      load();
    }
  };
  const groups = [];
  for (const c of state.optional) { if (!groups.includes(c.group)) groups.push(c.group); }
  return (
    <div className="settings-card" data-testid="network-privacy-card">
      <h3>{Icon ? <Icon name="Globe" size={14} /> : null} Network &amp; Privacy</h3>
      <p className="muted" style={{ marginTop: 0 }}>The connections Akron itself makes. Your model providers are always used when you send a message. Everything below that has a checkbox can be turned off. Akron collects no usage telemetry; crash reports are sent only if you turn them on, and a problem report only when you click Send.</p>
      <label className="check" style={{ fontWeight: 600 }}>
        <input type="checkbox" checked={!!state.localOnly} onChange={(e) => set({ localOnly: e.target.checked })} data-testid="net-local-only" />
        {' '}Local-only — turn off every optional connection (updates, model-list refresh, web search, link previews, keyless images, connector auto-connect, Remote Control, push alerts, crash and problem reports, settings sync, light-installer downloads)
      </label>
      {err && <p className="muted" role="alert" style={{ margin: '6px 0 0' }}>{err}</p>}
      <div className="net-list" style={{ display: 'grid', gap: 10, marginTop: 10 }}>
        {groups.map((g) => (
          <div key={g} className="net-group">
            <div className="muted" style={{ fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', margin: '6px 0 4px' }}>{g}</div>
            {state.optional.filter((c) => c.group === g).map((c) => (
              <label key={c.id} className="check" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '4px 0', opacity: state.localOnly ? 0.6 : 1 }}>
                <input type="checkbox" checked={!!c.on} disabled={!!state.localOnly} onChange={(e) => set({ id: c.id, on: e.target.checked })} data-testid={'net-' + c.id} />
                <span style={{ minWidth: 0 }}>
                  <b>{c.label}</b>
                  <span className="muted" style={{ display: 'block', fontSize: 12 }}>{c.hosts.join(', ')} · {c.when} · sends: {c.sends}</span>
                </span>
              </label>
            ))}
          </div>
        ))}
        <div className="net-group">
          <div className="muted" style={{ fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', margin: '6px 0 4px' }}>Always / never</div>
          {(state.always || []).map((c) => (
            <div key={c.label} style={{ paddingBlock: 4, paddingInlineStart: 24 }}>
              <b>{c.label}</b>
              <span className="muted" style={{ display: 'block', fontSize: 12 }}>{c.hosts.join(', ')} · {c.when} · sends: {c.sends}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
