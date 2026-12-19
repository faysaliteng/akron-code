import React, { useEffect, useRef, useState } from 'react';
import { VariableNode, ScopesTree } from './VariablesTree';
import './debug.css';
import { tf } from '../../i18n-dom.js';

const ADAPTER_NAMES = {
  'js-debug': 'js-debug',
  debugpy: 'debugpy',
  delve: 'delve',
  codelldb: 'CodeLLDB',
  pdb: 'pdb (built-in)',
  'node-inspector': 'Node inspector (built-in)',
};

function fileName(p) {
  return String(p || '').split(/[\\/]/).pop();
}

function Toolbar({ debugState, configs, configError, selectedConfigId, activeTab, onSelectConfig, onRefreshConfigs, onStart, onCommand }) {
  const { active, starting, paused } = debugState;
  if (!active && !starting) {
    return (
      <div className="ide-debug-toolbar">
        <button
          type="button"
          className="ide-primary-btn"
          data-testid="ide-dap-start"
          disabled={!configs.length}
          onClick={() => onStart(selectedConfigId)}
          title="Start debugging"
        >
          ▶ Start
        </button>
        <select
          className="ide-dap-config"
          value={selectedConfigId}
          onChange={(e) => onSelectConfig(e.target.value)}
          onFocus={onRefreshConfigs}
          disabled={!configs.length}
          aria-label="Launch configuration"
        >
          {!configs.length && <option value="">No launch configuration</option>}
          {configs.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}{c.source === 'launch.json' ? '' : ' · default'}
            </option>
          ))}
        </select>
        <span className="ide-debug-target">
          {configError || (configs.length ? (activeTab?.name ? tf('Active file: {name}', { name: activeTab.name }) : '') : 'Open a JS/TS, Python, Go, Rust or C/C++ file, or add .vscode/launch.json')}
        </span>
      </div>
    );
  }
  const status = starting
    ? 'Starting…'
    : paused
      ? (debugState.reason
        ? tf('Paused ({reason}) @ {place}', { reason: debugState.reason, place: `${fileName(debugState.filePath)}:${debugState.pausedLine || '?'}` })
        : tf('Paused @ {place}', { place: `${fileName(debugState.filePath)}:${debugState.pausedLine || '?'}` }))
      : 'Running';
  return (
    <div className="ide-debug-toolbar">
      {paused ? (
        <button type="button" className="ide-primary-btn" onClick={() => onCommand('continue')} title="Continue (F5)">▶ Continue</button>
      ) : (
        <button type="button" className="ide-mini-action" disabled={starting || debugState.legacy} onClick={() => onCommand('pause')} title="Pause (F6)">❚❚ Pause</button>
      )}
      <button type="button" className="ide-mini-action" disabled={!paused} onClick={() => onCommand('next')} title="Step Over (F10)">Step Over</button>
      <button type="button" className="ide-mini-action" disabled={!paused} onClick={() => onCommand('stepIn')} title="Step Into (F11)">Step Into</button>
      <button type="button" className="ide-mini-action" disabled={!paused} onClick={() => onCommand('stepOut')} title="Step Out (Shift+F11)">Step Out</button>
      <button type="button" className="ide-mini-action ide-dap-stop" disabled={starting} onClick={() => onCommand('stop')} title="Stop (Shift+F5)">■ Stop</button>
      <span className="ide-debug-target" title={debugState.adapterDetail || ''}>
        {ADAPTER_NAMES[debugState.adapter] || debugState.adapter || ''}{debugState.configName ? ` · ${debugState.configName}` : ''} · {status}
      </span>
    </div>
  );
}

function CallStack({ debugState, onSelectFrame }) {
  const frames = debugState.callStack || [];
  if (!frames.length) return <div className="ide-debug-empty">{debugState.paused ? 'No frames reported' : 'Not paused'}</div>;
  return frames.map((f, i) => (
    <button
      key={`${f.id}:${i}`}
      type="button"
      className={'ide-debug-row' + (f.id === debugState.frameId ? ' ide-dap-frame-on' : '') + (f.presentationHint === 'subtle' || f.presentationHint === 'deemphasize' || !f.file ? ' ide-dap-frame-dim' : '')}
      onClick={() => onSelectFrame(f)}
      title={f.file ? `${f.file}:${f.line}` : f.name}
    >
      <span className="ide-debug-sym">{f.name}</span>
      <span className="ide-debug-loc">{f.sourceName || fileName(f.file) || '?'}:{f.line}</span>
    </button>
  ));
}

function Watches({ watchExpressions, watchValues, onAddWatch, onRemoveWatch, onLoadVariables, pauseSeq }) {
  const [input, setInput] = useState('');
  return (
    <>
      <form
        className="ide-debug-watch-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!input.trim()) return;
          onAddWatch(input.trim());
          setInput('');
        }}
      >
        <input type="text" value={input} onChange={(e) => setInput(e.target.value)} placeholder="+ Add watch expression" aria-label="Add watch expression" />
      </form>
      {!watchExpressions.length && <div className="ide-debug-empty">No watch expressions</div>}
      {watchExpressions.map((expr) => {
        const v = watchValues[expr];
        const value = !v ? '—' : v.error ? `‹${v.error}›` : v.result;
        return (
          <VariableNode
            key={`${expr}:${pauseSeq}:${v ? v.variablesReference : 0}`}
            name={expr}
            value={value}
            type={v && v.type}
            variablesReference={(v && v.variablesReference) || 0}
            loadChildren={onLoadVariables}
            trailing={(
              <button type="button" className="ide-debug-x" onClick={(e) => { e.stopPropagation(); onRemoveWatch(expr); }} title="Remove watch" aria-label={`Remove watch ${expr}`}>×</button>
            )}
          />
        );
      })}
    </>
  );
}

function Breakpoints({ breakpoints, verified, active, onJumpToLocation, onToggleBreakpoint, onSetBreakpointCondition, onRemoveAllBreakpoints }) {
  const [editing, setEditing] = useState(null); // "file:line"
  const [cond, setCond] = useState('');
  const sorted = [...breakpoints].sort((a, b) => (a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)));
  return (
    <>
      {!sorted.length && <div className="ide-debug-empty">Click the editor gutter to add a breakpoint</div>}
      {sorted.map((bp) => {
        const key = `${bp.file}:${bp.line}`;
        const v = verified[key];
        const unverified = active && v && !v.verified;
        return (
          <div key={key} className="ide-debug-kv ide-dap-bp" title={unverified ? (v.message || 'Breakpoint not bound yet') : bp.file}>
            <span className={'ide-dap-bp-dot' + (unverified ? ' unverified' : '')} />
            {editing === key ? (
              <form
                className="ide-dap-bp-cond-form"
                onSubmit={(e) => { e.preventDefault(); onSetBreakpointCondition(bp.file, bp.line, cond.trim()); setEditing(null); }}
              >
                <input autoFocus value={cond} onChange={(e) => setCond(e.target.value)} onBlur={() => setEditing(null)} placeholder="Condition, e.g. i > 3" aria-label="Breakpoint condition" />
              </form>
            ) : (
              <button type="button" className="ide-debug-k btn" onClick={() => onJumpToLocation(bp.file, bp.line)}>
                {fileName(bp.file)}:{bp.line}{bp.condition ? <span className="ide-dap-bp-cond"> if {bp.condition}</span> : null}
              </button>
            )}
            <button type="button" className="ide-debug-x" title="Edit condition" aria-label="Edit condition" onClick={() => { setEditing(key); setCond(bp.condition || ''); }}>ƒ</button>
            <button type="button" className="ide-debug-x" title="Remove breakpoint" aria-label="Remove breakpoint" onClick={() => onToggleBreakpoint(bp.file, bp.line)}>×</button>
          </div>
        );
      })}
      {sorted.length > 1 && (
        <button type="button" className="ide-dap-link" onClick={onRemoveAllBreakpoints}>Remove all breakpoints</button>
      )}
    </>
  );
}

function Console({ logs, cwd, active, paused, onRepl, onClearConsole }) {
  const [input, setInput] = useState('');
  const [history, setHistory] = useState([]);
  const [hIdx, setHIdx] = useState(-1);
  const endRef = useRef(null);
  useEffect(() => {
    try { endRef.current && endRef.current.scrollIntoView({ block: 'end' }); } catch (_) {}
  }, [logs]);
  return (
    <div className="ide-dap-console-wrap">
      <div className="ide-debug-console ide-dap-console" data-testid="ide-dap-console">
        {!logs.length && <span className="ide-dap-log console">{cwd ? `Ready in ${cwd}` : 'Ready'}</span>}
        {logs.map((l, i) => <span key={i} className={`ide-dap-log ${l.category}`}>{l.text}</span>)}
        <span ref={endRef} />
      </div>
      <form
        className="ide-dap-repl"
        onSubmit={(e) => {
          e.preventDefault();
          const v = input.trim();
          if (!v) return;
          onRepl(v);
          setHistory((h) => [...h.filter((x) => x !== v), v].slice(-50));
          setHIdx(-1);
          setInput('');
        }}
      >
        <span className="ide-dap-repl-prompt">›</span>
        <input
          type="text"
          value={input}
          disabled={!active}
          placeholder={active ? (paused ? 'Evaluate in the selected frame' : 'Evaluate (pause for frame locals)') : 'Start a debug session to evaluate'}
          aria-label="Debug console input"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' && history.length) {
              e.preventDefault();
              const i = hIdx < 0 ? history.length - 1 : Math.max(0, hIdx - 1);
              setHIdx(i); setInput(history[i]);
            } else if (e.key === 'ArrowDown' && hIdx >= 0) {
              e.preventDefault();
              const i = hIdx + 1;
              if (i >= history.length) { setHIdx(-1); setInput(''); } else { setHIdx(i); setInput(history[i]); }
            }
          }}
        />
        <button type="button" className="ide-debug-x" title="Clear console" aria-label="Clear console" onClick={onClearConsole}>⌫</button>
      </form>
    </div>
  );
}

function MissingAdapter({ startError, adapters, onRefreshAdapters, onDismiss }) {
  useEffect(() => { onRefreshAdapters(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [installing, setInstalling] = useState('');
  const [installMsg, setInstallMsg] = useState('');
  const install = async (id) => {
    if (!window.autobot || !window.autobot.ideDapInstallAdapter) return;
    setInstalling(id); setInstallMsg('Installing…');
    const r = await window.autobot.ideDapInstallAdapter({ id }).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
    setInstalling('');
    setInstallMsg(r && r.ok ? tf('Installed {name} {version}. Press Start again.', { name: id, version: r.version || '' }) : (r && r.error) || tf('Install failed.'));
    onRefreshAdapters(true);
  };
  return (
    <div className="ide-dap-banner" role="alert">
      <div className="ide-dap-banner-msg">{startError.message}</div>
      {startError.missingAdapter && adapters.length > 0 && (
        <div className="ide-dap-adapters">
          {adapters.map((a) => (
            <span key={a.id} className={'ide-dap-adapter' + (a.available ? ' ok' : '')} title={a.available ? a.detail : a.error}>
              {a.available ? '✓' : '✗'} {a.label}
            </span>
          ))}
          {adapters.filter((a) => !a.available && a.id === 'js-debug').map((a) => (
            <button key={'install-' + a.id} type="button" className="ide-primary-btn ide-dap-install" disabled={!!installing} onClick={() => install(a.id)}>
              {installing === a.id ? 'Installing…' : tf('Install {name} debugger', { name: a.label.replace(/ \(.*\)$/, '') })}
            </button>
          ))}
          <button type="button" className="ide-dap-link" onClick={() => onRefreshAdapters(true)}>Check again</button>
          {installMsg && <span className="ide-dap-install-msg">{installMsg}</span>}
        </div>
      )}
      <button type="button" className="ide-debug-x ide-dap-banner-x" aria-label="Dismiss" onClick={onDismiss}>×</button>
    </div>
  );
}

export function DebugView(props) {
  const {
    cwd, activeTab, debugState, breakpoints, verified, watchExpressions, watchValues, logs,
    configs, configError, selectedConfigId, adapters, startError,
    onSelectConfig, onRefreshConfigs, onRefreshAdapters, onStart, onCommand, onSelectFrame, onLoadVariables,
    onRepl, onAddWatch, onRemoveWatch, onToggleBreakpoint, onSetBreakpointCondition, onRemoveAllBreakpoints,
    onJumpToLocation, onClearConsole,
  } = props;
  const [dismissedError, setDismissedError] = useState(null);
  const active = Boolean(debugState.active);
  useEffect(() => { if (onRefreshAdapters) onRefreshAdapters(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const selectedConfig = configs.find((c) => c.id === selectedConfigId);
  const jsDebug = (adapters || []).find((a) => a.id === 'js-debug');
  const wantsJs = /\b(node|javascript|typescript|js|ts)\b/i.test(`${selectedConfig ? `${selectedConfig.name} ${selectedConfig.type || ''}` : ''} ${activeTab && activeTab.name && /\.(m|c)?[jt]sx?$/.test(activeTab.name) ? 'js' : ''}`);
  const [hintDismissed, setHintDismissed] = useState(false);
  const [jsInstall, setJsInstall] = useState({ busy: false, msg: '' });
  const installJsDebug = async () => {
    if (!window.autobot || !window.autobot.ideDapInstallAdapter) return;
    setJsInstall({ busy: true, msg: 'Downloading js-debug from GitHub…' });
    const r = await window.autobot.ideDapInstallAdapter({ id: 'js-debug' }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
    setJsInstall({ busy: false, msg: r && r.ok ? tf('js-debug {version} installed — full Node and TypeScript debugging is on.', { version: r.version || '' }) : (r && r.error) || tf('Install failed.') });
    if (onRefreshAdapters) onRefreshAdapters(true);
  };

  return (
    <div className="ide-debug-root" data-testid="ide-debug-panel">
      <Toolbar
        debugState={debugState}
        configs={configs}
        configError={configError}
        selectedConfigId={selectedConfigId}
        activeTab={activeTab}
        onSelectConfig={onSelectConfig}
        onRefreshConfigs={onRefreshConfigs}
        onStart={onStart}
        onCommand={onCommand}
      />
      {!active && wantsJs && jsDebug && (!jsDebug.available || jsInstall.msg) && !hintDismissed && (
        <div className="ide-dap-banner ide-dap-hint" role="status">
          <div className="ide-dap-banner-msg">
            {jsInstall.msg || 'Using the basic Node debugger. Install js-debug (Microsoft, MIT) for full Node and TypeScript debugging: source maps, child processes and conditional breakpoints.'}
          </div>
          {!jsDebug.available && (
            <button type="button" className="ide-primary-btn ide-dap-install" disabled={jsInstall.busy} onClick={installJsDebug}>{jsInstall.busy ? 'Installing…' : 'Install js-debug'}</button>
          )}
          <button type="button" className="ide-debug-x ide-dap-banner-x" aria-label="Dismiss" onClick={() => setHintDismissed(true)}>×</button>
        </div>
      )}
      {startError && startError !== dismissedError && !active && (
        <MissingAdapter startError={startError} adapters={adapters} onRefreshAdapters={onRefreshAdapters} onDismiss={() => setDismissedError(startError)} />
      )}
      <div className="ide-debug-grid">
        <div className="ide-debug-col">
          <div className="ide-debug-col-title">Call Stack</div>
          <div className="ide-debug-list"><CallStack debugState={debugState} onSelectFrame={onSelectFrame} /></div>
        </div>
        <div className="ide-debug-col">
          <div className="ide-debug-col-title">Variables</div>
          <div className="ide-debug-list ide-dap-tree">
            {(debugState.scopes || []).length
              ? <ScopesTree scopes={debugState.scopes} loadChildren={onLoadVariables} resetKey={debugState.pauseSeq} />
              : <div className="ide-debug-empty">{debugState.paused ? 'No variables in this frame' : 'Not paused'}</div>}
          </div>
        </div>
        <div className="ide-debug-col">
          <div className="ide-debug-col-title">Watch</div>
          <div className="ide-debug-list ide-dap-tree ide-dap-watch">
            <Watches
              watchExpressions={watchExpressions}
              watchValues={watchValues}
              onAddWatch={onAddWatch}
              onRemoveWatch={onRemoveWatch}
              onLoadVariables={onLoadVariables}
              pauseSeq={debugState.pauseSeq}
            />
          </div>
          <div className="ide-debug-col-title">Breakpoints ({breakpoints.length})</div>
          <div className="ide-debug-list ide-dap-bps">
            <Breakpoints
              breakpoints={breakpoints}
              verified={verified}
              active={active}
              onJumpToLocation={onJumpToLocation}
              onToggleBreakpoint={onToggleBreakpoint}
              onSetBreakpointCondition={onSetBreakpointCondition}
              onRemoveAllBreakpoints={onRemoveAllBreakpoints}
            />
          </div>
        </div>
        <div className="ide-debug-col">
          <div className="ide-debug-col-title">Debug Console</div>
          <Console logs={logs} cwd={cwd} active={active} paused={Boolean(debugState.paused)} onRepl={onRepl} onClearConsole={onClearConsole} />
        </div>
      </div>
    </div>
  );
}
