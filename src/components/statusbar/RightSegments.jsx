import React, { useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { memoryText } from '../../utils/statusBar.js';
import { Popover, PopHead } from './Popover.jsx';
import { KEEP_AWAKE_MODES, memoryLevel } from './corners.js';

// Item 69 (c): the right side of the status bar. Each segment is one quiet icon with a figure;
// a click opens its panel. Data comes from IPC that already existed (keep awake, memory,
// terminals, runtimes, updates) and the new Ports listing (electron/status-ports.js).

function useOpen() {
  const [open, setOpen] = useState(false);
  const anchor = useRef(null);
  return { open, setOpen, anchor, toggle: () => setOpen((v) => !v), close: () => setOpen(false) };
}

export function KeepAwakeSegment({ mode, holding, onChange }) {
  const p = useOpen();
  const cur = KEEP_AWAKE_MODES.find((m) => m.id === mode) || KEEP_AWAKE_MODES[0];
  const live = mode === 'always' || holding;
  return (
    <span className="sbc-seg" ref={p.anchor}>
      <button type="button" className={'sb-item sbc-icon' + (live ? ' sbc-on' : '') + (mode === 'off' ? ' sbc-dim' : '')} onClick={p.toggle} aria-expanded={p.open}
        title={`Keep awake: ${cur.label}${mode === 'agents' ? (holding ? ' (holding now: an agent is working)' : ' (not holding: no agent is working)') : ''}`} aria-label={`Keep awake: ${cur.label}`}>
        <Icon name="CoffeeCup" size={11} />
        {mode === 'agents' && <span className="sbc-mini">auto</span>}
      </button>
      <Popover open={p.open} anchorRef={p.anchor} onClose={p.close} align="right" label="Keep awake" className="sbc-pop-narrow">
        <PopHead title="Keep the computer awake" />
        <div role="radiogroup" aria-label="Keep awake">
          {KEEP_AWAKE_MODES.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} className={'sbc-choice' + (mode === m.id ? ' on' : '')} onClick={() => { onChange(m.id); p.close(); }}>
              <span className="sbc-radio" aria-hidden="true" />
              <span className="sbc-choice-text"><span>{m.label}</span><span className="sbc-choice-hint">{m.hint}</span></span>
            </button>
          ))}
        </div>
      </Popover>
    </span>
  );
}

export function ResourcesSegment({ memBytes, terms, onEndStray, onEndOne }) {
  const p = useOpen();
  const level = memoryLevel(memBytes);
  const total = terms ? terms.total : 0;
  const stray = terms ? terms.stray : 0;
  if (!(memBytes > 0) && !total) return null;
  return (
    <span className="sbc-seg" ref={p.anchor}>
      <button type="button" className={`sb-item sbc-res lvl-${level}`} onClick={p.toggle} aria-expanded={p.open}
        title={`Memory used by Akron (all its processes): ${memoryText(memBytes) || 'unknown'} · ${total} terminal session${total === 1 ? '' : 's'}${stray ? `, ${stray} stray` : ''}`}>
        {memBytes > 0 && <><Icon name="Memory" size={11} />{memoryText(memBytes)}</>}
        {total > 0 && <span className={'sbc-term' + (stray ? ' sbc-amber' : '')}><Icon name="Prompt" size={11} />{total}</span>}
      </button>
      <Popover open={p.open} anchorRef={p.anchor} onClose={p.close} align="right" label="Memory and terminals">
        <PopHead title="Resources" />
        <div className="sbc-kv"><span>Memory (all of Akron)</span><span className={`lvl-${level}`}>{memoryText(memBytes) || '--'}</span></div>
        <div className="sbc-kv"><span>Terminal sessions</span><span>{total}{stray ? <span className="sbc-amber"> · {stray} stray</span> : null}</span></div>
        {terms && terms.rows.length > 0 && (
          <div className="sbc-list">
            {terms.rows.map((t) => (
              <div key={t.id} className={'sbc-row' + (t.stray ? ' sbc-amber' : '')}>
                <Icon name="Prompt" size={11} />
                <span className="sbc-row-main" title={t.cwd}>{t.shell}<span className="sbc-row-sub">{t.cwd.split(/[\\/]/).filter(Boolean).pop() || t.cwd}</span></span>
                {t.stray && <span className="sbc-tag sbc-tag-stale" title="No open terminal shows this session">stray</span>}
                <button type="button" className="sbc-icon-btn" title="End this terminal" aria-label={`End terminal ${t.shell}`} onClick={() => onEndOne(t.id)}><Icon name="X" size={10} /></button>
              </div>
            ))}
          </div>
        )}
        <div className="sbc-pop-foot">
          <button type="button" className="sbc-btn" disabled={!stray} onClick={onEndStray} title={stray ? 'End the sessions no open terminal shows' : 'No stray sessions'}><Icon name="Stop" size={11} />End stray terminals</button>
        </div>
      </Popover>
    </span>
  );
}

export function PortsSegment({ groups, error, count, onOpen, onCopy, onStop, onRefresh, busyPid }) {
  const p = useOpen();
  const open = () => { if (!p.open && onRefresh) onRefresh(); p.toggle(); };
  return (
    <span className="sbc-seg" ref={p.anchor}>
      <button type="button" className={'sb-item sbc-icon' + (count ? '' : ' sbc-dim')} onClick={open} aria-expanded={p.open}
        title={count ? `${count} dev server${count === 1 ? '' : 's'} listening in your projects` : 'No dev server listening in your projects'} aria-label={`Ports: ${count}`}>
        <Icon name="Plug" size={11} />{count > 0 && <span>{count}</span>}
      </button>
      <Popover open={p.open} anchorRef={p.anchor} onClose={p.close} align="right" label="Ports">
        <PopHead title="Dev servers"><button type="button" className="sbc-link" onClick={onRefresh}>Refresh</button></PopHead>
        {error && <div className="sbc-empty">{error}</div>}
        {!error && !groups.length && <div className="sbc-empty">No dev server is listening in your projects. Start one from a project's browser pane or terminal.</div>}
        {groups.map((g) => (
          <div key={g.cwd} className="sbc-group">
            <div className="sbc-group-name" title={g.cwd}><Icon name="Folder" size={11} />{g.name}</div>
            {g.ports.map((x) => (
              <div key={x.pid + ':' + x.port} className="sbc-row">
                <span className="sbc-port">:{x.port}</span>
                <span className="sbc-row-main" title={`${x.command} (pid ${x.pid})`}>{x.command || 'server'}</span>
                <button type="button" className="sbc-icon-btn" title={`Open ${x.url}`} aria-label={`Open ${x.url}`} onClick={() => { p.close(); onOpen(x.url); }}><Icon name="Globe" size={11} /></button>
                <button type="button" className="sbc-icon-btn" title="Copy the address" aria-label={`Copy ${x.url}`} onClick={() => onCopy(x.url)}><Icon name="Copy" size={11} /></button>
                <button type="button" className="sbc-icon-btn sbc-danger" title="Stop this server" aria-label={`Stop the server on port ${x.port}`} disabled={busyPid === x.pid} onClick={() => onStop(x)}><Icon name="Stop" size={11} /></button>
              </div>
            ))}
          </div>
        ))}
      </Popover>
    </span>
  );
}

export function UpdatesSegment({ summary, checking, note, onCheck, onUpdateCli, onUpdateAll, onOpenApp, onUpdatePlugins }) {
  const p = useOpen();
  const n = summary.count;
  const open = () => { if (!p.open && onCheck && !summary.checkedAt) onCheck(false); p.toggle(); };
  return (
    <span className="sbc-seg" ref={p.anchor}>
      <button type="button" className={'sb-item sbc-icon' + (n ? ' sbc-accent' : ' sbc-dim')} onClick={open} aria-expanded={p.open}
        title={n ? `${n} update${n === 1 ? '' : 's'} waiting (app, agent CLIs, plugins)` : 'Everything is up to date (as of the last check)'} aria-label={`Updates: ${n}`}>
        <Icon name="Download" size={11} />{n > 0 && <span>{n}</span>}
      </button>
      <Popover open={p.open} anchorRef={p.anchor} onClose={p.close} align="right" label="Updates">
        <PopHead title="Updates"><button type="button" className="sbc-link" disabled={checking} onClick={() => onCheck(true)}>{checking ? 'Checking…' : 'Check now'}</button></PopHead>
        {!summary.items.length && <div className="sbc-empty">{checking ? 'Checking the app, agent CLIs and plugins…' : 'Akron, the agent CLIs and plugins are up to date.'}</div>}
        {summary.items.map((it) => (
          <div key={it.kind + it.id} className="sbc-row">
            <Icon name={it.kind === 'app' ? 'Sparkles' : it.kind === 'cli' ? 'Prompt' : 'Plugin'} size={11} />
            <span className="sbc-row-main">{it.label}{it.from ? <span className="sbc-row-sub">from {it.from}</span> : null}</span>
            {it.kind === 'app' && <button type="button" className="sbc-btn" onClick={() => { p.close(); onOpenApp(); }}>Open</button>}
            {it.kind === 'cli' && <button type="button" className="sbc-btn" disabled={checking} onClick={() => onUpdateCli(it.id)}>Update</button>}
            {it.kind === 'plugins' && <button type="button" className="sbc-btn" disabled={checking} onClick={onUpdatePlugins}>Update</button>}
          </div>
        ))}
        {note && <div className="sbc-note">{note}</div>}
        {summary.items.filter((x) => x.kind === 'cli').length > 1 && (
          <div className="sbc-pop-foot"><button type="button" className="sbc-btn" disabled={checking} onClick={onUpdateAll}><Icon name="Download" size={11} />Update all agent CLIs</button></div>
        )}
      </Popover>
    </span>
  );
}
