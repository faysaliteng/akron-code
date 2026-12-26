import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.jsx';
import { meterRows } from '../utils/statusBar.js';
import { createLatestGate } from '../utils/r0-hunt59.js';
import { partLine } from '../utils/partLine.js';
import { tf } from '../i18n-dom.js';
import { UsageSegment } from './statusbar/UsageSegment.jsx';
import { KeepAwakeSegment, ResourcesSegment, PortsSegment, UpdatesSegment } from './statusbar/RightSegments.jsx';
import { SegmentMenu } from './statusbar/SegmentMenu.jsx';
import { shownPtyIds } from './statusbar/ptyShown.js';
import {
  usageChips, chipsForWidth, isSegmentVisible, segmentPatch, keepAwakeModeOf, keepAwakePatch, holdAwakeNow,
  terminalSummary, portCount, projectList, updatesSummary, pluginUpdateCounts, netAllowed,
} from './statusbar/corners.js';
import '../styles/statusbar-corners.css';
import { setVisibleInterval, clearVisibleInterval } from '../utils/visibilityTimers.js';

export { SidebarFoot } from './statusbar/SidebarFoot.jsx'; // item 69 (a): App imports both corners from here

// Item 50: a thin status bar along the bottom of the window. Item 69: its two sides, Akron's own
// design. Left: one usage chip per signed-in agent (from the official CLIs' own rate-limit events,
// electron/plan-usage.js). Right: "needs you", agents working, keep awake, memory and terminals,
// dev-server ports, updates. Right-click the bar to choose its segments (saved in settings).

const UPDATES_EVERY_MS = 6 * 60 * 60 * 1000;

export function StatusBar({ running = 0, waiting = 0, refreshKey, onOpenUsage, onOpenWaiting, settings = {}, setSettings, projects = [], onOpenAccounts, onOpenUrl, onOpenUpdates, setNotice }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [rows, setRows] = useState(null); // null: not read yet ("···")
  const [mem, setMem] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [refreshing, setRefreshing] = useState(false);
  const [menuAt, setMenuAt] = useState(null);
  const [width, setWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  const show = (id) => isSegmentVisible(settings, id);
  const patch = useCallback((p) => { if (setSettings) setSettings((st) => ({ ...st, ...p })); }, [setSettings]);

  useEffect(() => {
    let alive = true;
    const load = () => {
      setNow(Date.now());
      if (api && api.planUsage) api.planUsage().then((r) => { if (alive && Array.isArray(r)) setRows(r); }).catch(() => {});
      if (api && api.appMemory) api.appMemory().then((r) => { if (alive && r && r.ok) setMem(r.bytes); }).catch(() => {});
    };
    load();
    const t = setVisibleInterval(load, 30000);
    const off = api && api.onPlanUsageChanged ? api.onPlanUsageChanged(load) : null; // 84 F12: new figures at once
    return () => { alive = false; clearVisibleInterval(t); if (off) off(); };
  }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const refreshUsage = async () => {
    if (!api || !api.planUsage) return;
    setRefreshing(true);
    try { const r = await api.planUsage(); if (Array.isArray(r)) setRows(r); setNow(Date.now()); } catch (_) {}
    setRefreshing(false);
  };

  // ---- usage chips: every subscription with figures (up to six), then signed-in agents with none
  const display = settings.usageDisplay === 'left' ? 'left' : 'used';
  const figured = meterRows(rows).slice(0, 6); // item 84: every subscription with figures, up to six (F4: not the rows that only say where a CLI keeps its limits)
  const noFigures = (rows || []).filter((r) => r && r.info && !(r.windows || []).length).slice(0, 4);
  const chips = chipsForWidth(usageChips([...figured, ...noFigures], now, display, 10), Math.max(1, Math.floor((width - 640) / 78)));

  // ---- keep awake: Off / While agents work / Always ("Always" is Settings → General's prevent-sleep switch)
  const awakeMode = keepAwakeModeOf(settings);
  const holding = holdAwakeNow(awakeMode, running);
  useEffect(() => {
    if (!api || !api.keepAwakeFor) return undefined;
    api.keepAwakeFor('statusbar:agents', holding).catch(() => {});
    return undefined;
  }, [holding]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { try { if (api && api.keepAwakeFor) api.keepAwakeFor('statusbar:agents', false); } catch (_) {} }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const setAwake = (mode) => {
    patch(keepAwakePatch(mode));
    try { if (api && api.setPreventSleep) api.setPreventSleep(mode === 'always'); } catch (_) {}
  };

  // ---- resources: terminal sessions (ide:ptyStatus) next to the memory figure
  const firstSeen = useRef(new Map());
  const [terms, setTerms] = useState(null);
  const loadTerms = useCallback(async () => {
    if (!api || !api.idePtyStatus) return;
    try {
      const r = await api.idePtyStatus();
      if (r && r.ok) setTerms(terminalSummary(r.sessions, shownPtyIds(), { firstSeen: firstSeen.current }));
    } catch (_) {}
  }, [api]);
  useEffect(() => {
    if (!show('resources')) return undefined;
    loadTerms();
    const t = setVisibleInterval(loadTerms, 30000);
    return () => clearVisibleInterval(t);
  }, [settings.statusBarHidden, loadTerms]); // eslint-disable-line react-hooks/exhaustive-deps
  const endTerms = async (ids) => {
    for (const id of ids) { try { await api.idePtyKill({ id }); } catch (_) {} }
    loadTerms();
  };

  // ---- ports: dev servers listening in the user's projects (electron/status-ports.js)
  const projs = projectList(projects);
  const projKey = projs.map((p) => p.cwd).join('\n');
  const [ports, setPorts] = useState({ groups: [], error: '' });
  const [stopping, setStopping] = useState(0);
  // Hunt 59: a scan for the old project set that answers after a newer one is dropped (its "Stop"
  // buttons would target pids from the stale list).
  const portsGateRef = useRef(null);
  if (!portsGateRef.current) portsGateRef.current = createLatestGate();
  const loadPorts = useCallback(async () => {
    if (!api || !api.statusPorts) return;
    const gate = portsGateRef.current;
    const n = gate.next();
    if (!projs.length) { setPorts({ groups: [], error: '' }); return; }
    try {
      const r = await api.statusPorts(projs);
      if (!gate.isLatest(n)) return;
      setPorts({ groups: (r && r.groups) || [], error: r && !r.ok ? (r.error || 'Could not read the ports.') : '' });
    } catch (_) {}
  }, [api, projKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!show('ports')) return undefined;
    loadPorts();
    const t = setVisibleInterval(loadPorts, 60000);
    return () => clearVisibleInterval(t);
  }, [settings.statusBarHidden, loadPorts]); // eslint-disable-line react-hooks/exhaustive-deps
  const copy = async (url) => {
    try { if (api && api.clipboardWrite) await api.clipboardWrite(url); else await navigator.clipboard.writeText(url); if (setNotice) setNotice(`Copied ${url}`); } catch (_) {}
  };
  const stopServer = async (x) => {
    setStopping(x.pid);
    try {
      const r = await api.statusPortStop({ pid: x.pid, port: x.port, projects: projs });
      if (setNotice) setNotice(r && r.ok ? `Stopped the server on port ${x.port}.` : `Could not stop it: ${(r && r.error) || 'unknown error'}`);
    } catch (_) {}
    setStopping(0);
    setTimeout(loadPorts, 700);
  };

  // ---- updates: the app (updater scheduler event / Check now), agent CLIs (runtimes), plugins (on demand)
  const [upd, setUpd] = useState({ app: null, runtimes: [], plugins: null, checkedAt: 0 });
  const [updBusy, setUpdBusy] = useState(false);
  const [updNote, setUpdNote] = useState('');
  const checkUpdates = useCallback(async (deep) => {
    if (!api) return;
    setUpdBusy(true);
    if (deep) setUpdNote(''); // a background re-check keeps the last "done" line
    const next = {};
    // Only the connections Network & Privacy allows (Settings › Permissions & Privacy).
    let policy = null;
    try { if (api.netPolicyList) policy = await api.netPolicyList(); } catch (_) {}
    const cli = netAllowed(policy, 'runtimeUpdates');
    const app = netAllowed(policy, 'updateCheck');
    if (deep && (!cli || !app)) setUpdNote(`Some checks are turned off in Settings › Permissions & Privacy (${[!app && 'Akron updates', !cli && 'CLI and plugin updates'].filter(Boolean).join(', ')}).`);
    try { if (cli && api.runtimes) { const r = await api.runtimes(); if (r && r.ok) next.runtimes = r.runtimes || []; } } catch (_) {}
    if (deep) {
      try {
        if (app && api.updateCheck) {
          const a = await api.updateCheck({ channel: settings.updateChannel === 'prerelease' ? 'prerelease' : 'stable' });
          if (a && a.ok) next.app = a.updateAvailable ? a : null;
        }
      } catch (_) {}
      try { if (cli && api.checkPluginAndDepUpdates) next.plugins = pluginUpdateCounts(await api.checkPluginAndDepUpdates({ apply: false })); } catch (_) {}
    }
    setUpd((u) => ({ ...u, ...next, checkedAt: Date.now() }));
    setUpdBusy(false);
  }, [api, settings.updateChannel]);
  useEffect(() => {
    if (!show('updates')) return undefined;
    const first = setTimeout(() => checkUpdates(false), 90000); // after start-up has settled
    const t = setVisibleInterval(() => checkUpdates(false), UPDATES_EVERY_MS);
    return () => { clearTimeout(first); clearVisibleInterval(t); };
  }, [settings.statusBarHidden, checkUpdates]); // eslint-disable-line react-hooks/exhaustive-deps
  const updLabel = useRef('');
  const checkUpdatesRef = useRef(checkUpdates);
  checkUpdatesRef.current = checkUpdates;
  useEffect(() => {
    if (!api || !api.onEvent) return undefined;
    return api.onEvent((evt) => {
      if (evt && evt.type === 'app-update-available' && evt.latestVersion) setUpd((u) => ({ ...u, app: { ...evt, updateAvailable: true } }));
      // The background auto-update finished: the list must stop offering what is now installed (owner,
      // 12 Dec: "Claude Code 2.1.346 from 2.1.341 … Update all … not updating" after 2.1.346 was in place).
      if (evt && evt.type === 'runtimes-updated') checkUpdatesRef.current(false);
      // While an update runs, say which CLI and what step (it sat on "Updating the agent CLIs…" for minutes).
      if (evt && evt.type === 'runtime' && evt.message && updLabel.current) setUpdNote(`${updLabel.current}… ${evt.id ? `${evt.id}: ` : ''}${evt.phase === 'download' && Number.isFinite(evt.pct) ? `downloading ${evt.pct}%` : String(evt.message).slice(0, 120)}`);
    });
  }, [api]);
  const runUpdate = async (fn, label) => {
    setUpdBusy(true);
    setUpdNote(`${label}…`);
    updLabel.current = label;
    try {
      const r = await fn();
      setUpdNote(r && r.ok === false ? `${label} failed: ${r.error || 'unknown error'}` : `${label}: done.`);
    } catch (e) { setUpdNote(`${label} failed.`); }
    updLabel.current = '';
    setUpdBusy(false);
    checkUpdates(false);
  };
  const summary = { ...updatesSummary(upd), checkedAt: upd.checkedAt };

  // Something the app fetches because a job needs it (Git, Python, a language server): one quiet line while it comes.
  const [part, setPart] = useState('');
  useEffect(() => {
    if (!api || !api.onEvent) return undefined;
    let t = null;
    const off = api.onEvent((evt) => {
      if (!evt || evt.type !== 'part') return;
      clearTimeout(t);
      setPart(partLine(evt));
      if (evt.state === 'failed' || evt.state === 'before') t = setTimeout(() => setPart(''), 20000);
    });
    return () => { clearTimeout(t); if (off) off(); };
  }, [api]);

  const portN = portCount(ports.groups);
  return (
    <footer className="statusbar" role="contentinfo" aria-label="Status" data-testid="statusbar"
      onContextMenu={(e) => { if (e.target.closest && e.target.closest('.sbc-pop')) return; e.preventDefault(); setMenuAt({ x: e.clientX, y: e.clientY }); }}>
      <div className="sb-left">
        {show('usage') && (
          <UsageSegment rows={rows} chips={chips} now={now} display={display}
            onToggleDisplay={() => patch({ usageDisplay: display === 'left' ? 'used' : 'left' })}
            onRefresh={refreshUsage} refreshing={refreshing} onOpenAccounts={onOpenAccounts} onOpenDetails={onOpenUsage} />
        )}
      </div>
      <div className="sb-right">
        {part && <span className="sb-item" role="status" data-testid="statusbar-part">{part}</span>}
        {waiting > 0 && (
          <button type="button" className="sb-item sb-waiting" onClick={onOpenWaiting} title="Agents waiting for your approval">
            <Icon name="Notification" size={11} />{tf('{n} needs you', { n: waiting })}
          </button>
        )}
        {show('agents') && (
          <span className={'sb-item' + (running > 0 ? ' sb-running' : '')} title="Agents working now">
            <span className={'sb-dot' + (running > 0 ? ' on' : '')} />{running > 0 ? tf('{n} working', { n: running }) : 'idle'}
          </span>
        )}
        {show('keepAwake') && <KeepAwakeSegment mode={awakeMode} holding={holding} onChange={setAwake} />}
        {show('resources') && (
          <ResourcesSegment memBytes={mem} terms={terms}
            onEndStray={() => endTerms(((terms && terms.rows) || []).filter((r) => r.stray).map((r) => r.id))}
            onEndOne={(id) => endTerms([id])} />
        )}
        {show('ports') && (
          <PortsSegment groups={ports.groups} error={ports.error} count={portN} busyPid={stopping}
            onOpen={(url) => (onOpenUrl ? onOpenUrl(url) : api && api.openExternal && api.openExternal(url))}
            onCopy={copy} onStop={stopServer} onRefresh={loadPorts} />
        )}
        {show('updates') && (
          <UpdatesSegment summary={summary} checking={updBusy} note={updNote} onCheck={checkUpdates}
            onOpenApp={() => onOpenUpdates && onOpenUpdates()}
            onUpdateCli={(id) => runUpdate(() => api.runtimesUpdate(id), `Updating ${id}`)}
            onUpdateAll={() => runUpdate(() => api.runtimesUpdate(), 'Updating the agent CLIs')}
            onUpdatePlugins={() => runUpdate(async () => { const r = await api.checkPluginAndDepUpdates({ apply: true }); setUpd((u) => ({ ...u, plugins: null })); return r; }, 'Updating plugins')} />
        )}
      </div>
      <SegmentMenu at={menuAt} settings={settings} onToggle={(id) => patch(segmentPatch(settings, id))} onClose={() => setMenuAt(null)} />
    </footer>
  );
}
