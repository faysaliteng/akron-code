import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../Icon.jsx';
import '../../styles/ssh-vm.css';
import { isUpgradeText, openBilling } from '../../utils/plans.js';

const FRAME_INTERVAL_MS = 2000; // low frame rate: one frame every 2 s
const VM_TOOL_RE = /(^|__)vm_(gui_input|exec|launch_app|windows|screenshot|file_transfer)$|akron[-_]desktop/i;

/** True when the conversation's latest turns drove an Akron Desktop VM (its MCP vm_* tools). */
export function convTargetsVm(conv) {
  const msgs = (conv && Array.isArray(conv.messages)) ? conv.messages.slice(-4) : [];
  return msgs.some((m) => Array.isArray(m && m.tools) && m.tools.some((t) => t && VM_TOOL_RE.test(String(t.name || ''))));
}

/**
 * Akron Desktop VM picture-in-picture for the session pane. Polls frames only
 * while open, and only after a capability check says a frame source exists.
 */
export function VmLiveView({ activeConv }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const targeting = useMemo(() => convTargetsVm(activeConv), [activeConv]);
  const [open, setOpen] = useState(false);
  const [floating, setFloating] = useState(false);
  const [vms, setVms] = useState([]);
  const [sel, setSel] = useState(null); // { port, vmID }
  const [cap, setCap] = useState(null);
  const [frame, setFrame] = useState(null);
  const [frameErr, setFrameErr] = useState('');
  const [paused, setPaused] = useState(false);
  const timer = useRef(null);
  const alive = useRef(true);

  useEffect(() => { alive.current = true; return () => { alive.current = false; clearTimeout(timer.current); }; }, []);
  useEffect(() => { if (targeting) setOpen(true); }, [targeting]);

  useEffect(() => {
    if (!open || !api || !api.vmDiscover) return;
    api.vmDiscover().then((r) => {
      if (!alive.current) return;
      const list = (r && r.vms) || [];
      setVms(list);
      setSel((cur) => cur || list.find((v) => v.port === (r && r.defaultPort)) || list[0] || { port: (r && r.defaultPort) || 59617, vmID: '' });
    }).catch((e) => {
      // On Free the VM is locked (Plans v2): say so instead of "Checking…" for ever.
      const msg = String((e && e.message) || e || 'Could not look for VMs');
      if (alive.current) setCap({ ok: false, error: msg, locked: isUpgradeText(msg) });
    });
  }, [open, api]);

  useEffect(() => {
    if (!open || !sel || !api || !api.vmProbe) return;
    setCap(null); setFrame(null); setFrameErr('');
    api.vmProbe({ port: sel.port, vmID: sel.vmID, fresh: true }).then((r) => { if (alive.current) setCap(r || null); }).catch((e) => { const msg = String((e && e.message) || e); if (alive.current) setCap({ ok: false, error: msg, locked: isUpgradeText(msg) }); });
  }, [open, sel, api]);

  useEffect(() => {
    clearTimeout(timer.current);
    if (!open || paused || !cap || !cap.capabilities || !cap.capabilities.liveView) return undefined;
    let stop = false;
    const tick = async () => {
      if (stop || !alive.current) return;
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        try {
          const f = await api.vmFrame({ port: sel.port, vmID: sel.vmID || cap.vmID });
          if (stop || !alive.current) return;
          if (f && f.ok) { setFrame(f); setFrameErr(''); }
          else {
            setFrameErr((f && f.error) || 'No frame');
            if (f && (f.blocked || f.unavailable)) { setPaused(true); return; }
          }
        } catch (e) { setFrameErr(String(e && e.message ? e.message : e)); }
      }
      timer.current = setTimeout(tick, FRAME_INTERVAL_MS);
    };
    tick();
    return () => { stop = true; clearTimeout(timer.current); };
  }, [open, paused, cap, sel, api]);

  if (!api || !api.vmProbe) return null;
  const live = cap && cap.capabilities && cap.capabilities.liveView;
  const status = !open ? 'Off' : !cap ? 'Checking…' : live ? (paused ? 'Paused' : 'Live') : cap.locked ? 'Pro' : 'Unavailable';

  const view = (
    <div className={'vm-pip' + (floating ? ' floating' : '')} data-testid="vm-live-view">
      {frame && frame.dataUrl
        ? <img src={frame.dataUrl} alt="Akron Desktop VM screen" draggable={false} />
        : <div className="vm-pip-empty">{live ? (frameErr || 'Waiting for the first frame…') : ((cap && cap.error) || 'Checking the VM…')}</div>}
      <div className="vm-pip-bar">
        <span className={'vm-dot' + (live && !paused && !frameErr ? ' on' : '')} />
        <span className="vm-pip-meta">{cap && cap.source === 'akron-mcp' ? 'Host capture' : cap && cap.source === 'agent-exec' ? 'Guest capture' : ''}{frame && frame.screenWidth ? ` · ${frame.screenWidth}×${frame.screenHeight}` : ''} · 0.5 fps</span>
        {live && <button type="button" className="vm-pip-btn" onClick={() => setPaused((v) => !v)} title={paused ? 'Resume' : 'Pause'}><Icon name={paused ? 'Play' : 'Pause'} size={11} /></button>}
        <button type="button" className="vm-pip-btn" onClick={() => setFloating((v) => !v)} title={floating ? 'Dock in the pane' : 'Float as picture-in-picture'}><Icon name="Window" size={11} /></button>
      </div>
      {frameErr && frame && <div className="vm-pip-err">{frameErr}</div>}
    </div>
  );

  return (
    <section className="env-sec env-compact" data-testid="vm-section">
      <button type="button" className="env-crow env-click" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <Icon name="Computer" size={15} />
        <span className="env-crow-label">Akron Desktop VM <span className="muted">›</span></span>
        <span className={'env-crow-val' + (live ? '' : ' muted')}>{status}</span>
      </button>
      {open && (
        <div className="vm-body">
          {vms.length > 1 && (
            <select aria-label="Virtual machine" className="vm-select" value={sel ? `${sel.port}|${sel.vmID}` : ''} onChange={(e) => { const [port, vmID] = e.target.value.split('|'); setPaused(false); setSel({ port: Number(port), vmID }); }}>
              {vms.map((v) => <option key={v.vmID} value={`${v.port}|${v.vmID}`}>{v.vmID.slice(0, 8)} · agent :{v.port}</option>)}
            </select>
          )}
          {cap && !live && (
            <div className="vm-unavail">
              {cap.error || 'Not available'}
              {cap.locked && <button type="button" className="vm-pip-btn vm-upgrade" onClick={() => openBilling()}>Upgrade</button>}
            </div>
          )}
          {(live || !cap) && (floating && typeof document !== 'undefined' ? createPortal(view, document.body) : view)}
          {floating && <div className="vm-unavail">Showing as picture-in-picture.</div>}
          <div className="vm-cap-row" title={cap && cap.snapshot ? cap.snapshot.needed : ''}>
            <Icon name="Camera" size={12} />
            <span>Snapshot before risky actions:</span>
            <span className="muted">{(cap && cap.snapshot && cap.snapshot.message) || "Not available — Akron Desktop doesn't expose this yet"}</span>
          </div>
          {cap && cap.snapshot && cap.snapshot.needed && (
            <details className="vm-needed"><summary>API needed</summary><p>{cap.snapshot.needed}</p></details>
          )}
        </div>
      )}
    </section>
  );
}

export default VmLiveView;
