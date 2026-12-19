import React, { useState, useEffect, useRef, useCallback } from 'react';
import { previewDragPct } from '../r3-previewLayout.js';
import { tf } from '../../i18n-dom.js';
import { pluralPick } from '../../utils/intl.js';
import {
  PICK_PREFIX,
  NET_PREFIX,
  PREVIEW_PARTITION,
  DEVICE_PRESETS,
  classifyPreviewUrl,
  detectDevUrlFromOutput,
  detectDevServerFromPackageJson,
  normalizeConsoleLevel,
  addPreviewProblem,
  formatProblemsForAgent,
  formatElementForAgent,
  elementOpenTag,
  prettySourcePath,
  buildPickerScript,
  newPickNonce,
  readPickMessage,
  PICKER_CLEANUP_SCRIPT,
  NET_FALLBACK_SCRIPT,
} from './previewHelpers.js';
import './livePreview.css';

const URL_KEY = 'akron:livePreview:url:';
const WIDTH_KEY = 'akron:livePreview:widthPct';

function readLocal(key, fallback = '') {
  try { const v = window.localStorage.getItem(key); return v == null ? fallback : v; } catch (_) { return fallback; }
}
function writeLocal(key, value) {
  try { window.localStorage.setItem(key, String(value)); } catch (_) {}
}
function joinPath(dir, name) {
  const d = String(dir || '');
  const sep = d.includes('\\') && !d.includes('/') ? '\\' : '/';
  return d.replace(/[\\/]+$/, '') + sep + name;
}
function sameTarget(a, b) {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const loop = (h) => (h === '127.0.0.1' || h === '[::1]' ? 'localhost' : h);
    return loop(x.hostname) === loop(y.hostname) && x.port === y.port;
  } catch (_) {
    return a === b;
  }
}
function isNoise(p) {
  // The browser's own favicon probe is not an app bug.
  return p && p.kind === 'network' && /\/favicon\.ico(?:$|\?)/.test(String(p.url || ''));
}

/**
 * Live Preview: the user's running app in a hardened <webview> beside the
 * editor, with console/network problem capture and an element picker whose
 * result goes to the agent as a structured block.
 */
// The port of a loopback URL, else 0.
function localPort(u) {
  try {
    const x = new URL(u);
    if (!/^(127\.0\.0\.1|localhost|\[::1\])$/i.test(x.hostname)) return 0;
    return Number(x.port) || 0;
  } catch (_) { return 0; }
}

export function LivePreviewPane({ cwd, Icon, onSendToAgent, onOpenInBrowserPane, onClose, setNotice, maximized = false, onToggleMaximize }) {
  const [url, setUrl] = useState('');
  const [launch, setLaunch] = useState(''); // src given to <webview> when it mounts
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState('');
  const [pendingRemote, setPendingRemote] = useState(null);
  const [device, setDevice] = useState('desktop');
  const [loading, setLoading] = useState(false);
  const [title, setTitle] = useState('');
  const [loadError, setLoadError] = useState('');
  const [problems, setProblems] = useState([]);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [picked, setPicked] = useState(null);
  const [note, setNote] = useState('');
  const [suggestion, setSuggestion] = useState(null); // { url, source }
  const [devHint, setDevHint] = useState(null); // package.json inference
  const [starting, setStarting] = useState(false);
  const [netMode, setNetMode] = useState('');
  const [widthPct, setWidthPct] = useState(() => {
    const n = Number(readLocal(WIDTH_KEY, '50'));
    return n >= 20 && n <= 80 ? n : 50;
  });
  const [dragging, setDragging] = useState(false);

  const paneRef = useRef(null);
  const wvRef = useRef(null);
  const readyRef = useRef(false);
  const wcIdRef = useRef(null);
  const netModeRef = useRef('');
  const urlRef = useRef('');
  urlRef.current = url;
  const inspectingRef = useRef(false);
  inspectingRef.current = inspecting;
  const dismissedRef = useRef(new Set());
  // The current inspect session's nonce: only a pick message carrying it is the picker's own.
  const pickNonceRef = useRef('');
  const pickerScriptFor = () => {
    if (!pickNonceRef.current) pickNonceRef.current = newPickNonce();
    return buildPickerScript(pickNonceRef.current);
  };
  const pickerScriptForRef = useRef(pickerScriptFor);
  pickerScriptForRef.current = pickerScriptFor;

  const notify = useCallback((m) => { if (setNotice) setNotice(m); }, [setNotice]);

  const navigate = useCallback((raw, { force = false } = {}) => {
    const c = classifyPreviewUrl(raw);
    if (!c.ok) { setInputError(c.error); return false; }
    if (!c.allowed && !force) { setPendingRemote(c); setInputError(''); return false; }
    setPendingRemote(null);
    setInputError('');
    setLoadError('');
    setInput(c.url);
    setUrl(c.url);
    setSuggestion(null);
    writeLocal(URL_KEY + (cwd || ''), c.url);
    const wv = wvRef.current;
    if (wv && readyRef.current) {
      try { const p = wv.loadURL(c.url); if (p && p.catch) p.catch(() => {}); } catch (_) { setLaunch(c.url); }
    } else {
      setLaunch(c.url);
    }
    return true;
  }, [cwd]);
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  // 0. Another workspace: the previous project's page, problems and pick do not belong to it, so
  //    start over and let step 1 find this folder's dev server or saved URL.
  const cwdSeen = useRef(cwd);
  if (cwdSeen.current !== cwd) {
    cwdSeen.current = cwd;
    urlRef.current = '';
  }
  const firstCwdRun = useRef(true);
  useEffect(() => {
    if (firstCwdRun.current) { firstCwdRun.current = false; return; }
    setUrl(''); setLaunch(''); setInput(''); setTitle(''); setLoadError(''); setProblems([]); setInputError('');
    setPicked(null); setInspecting(false); setSuggestion(null); setPendingRemote(null);
    pickNonceRef.current = '';
  }, [cwd]); // eslint-disable-line react-hooks/exhaustive-deps

  // 1. First URL: a dev server already running for this folder, else the last
  //    URL used here; package.json only pre-fills the field (nothing runs yet).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let hint = null;
      if (cwd && window.autobot && window.autobot.ideReadFile) {
        const r = await window.autobot.ideReadFile({ path: joinPath(cwd, 'package.json') }).catch(() => null);
        if (r && r.ok && r.content) hint = detectDevServerFromPackageJson(r.content);
      }
      if (!cancelled) setDevHint(hint);
      let running = '';
      if (cwd && window.autobot && window.autobot.devServerDetect) {
        const d = await window.autobot.devServerDetect(cwd).catch(() => null);
        if (d && d.running && d.url) running = d.url;
      }
      if (cancelled || urlRef.current) return;
      let saved = readLocal(URL_KEY + (cwd || ''), '');
      const target = running || saved;
      if (target) navigateRef.current(target);
      else if (hint && hint.url) setInput(hint.url);
    })();
    return () => { cancelled = true; };
  }, [cwd]);

  // 2. Watch IDE terminal output for a dev server banner ("Local: http://localhost:5173/").
  useEffect(() => {
    if (!window.autobot || !window.autobot.onIdePtyData) return undefined;
    const bufs = new Map();
    let timer = null;
    const off = window.autobot.onIdePtyData((p) => {
      if (!p || typeof p.data !== 'string') return;
      bufs.set(p.id, ((bufs.get(p.id) || '') + p.data).slice(-4000));
      if (!/https?:\/\/|\bport\b/i.test(p.data)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const hit = detectDevUrlFromOutput(bufs.get(p.id) || '');
        if (!hit || dismissedRef.current.has(hit.url)) return;
        if (!urlRef.current) navigateRef.current(hit.url);
        else if (!sameTarget(hit.url, urlRef.current)) setSuggestion({ url: hit.url, source: 'terminal' });
      }, 300);
    });
    return () => { clearTimeout(timer); if (typeof off === 'function') off(); };
  }, []);

  // 3. Failed requests from the main-process network watcher.
  useEffect(() => {
    if (!window.autobot || !window.autobot.onIdeLivePreviewNet) return undefined;
    return window.autobot.onIdeLivePreviewNet((evt) => {
      if (!evt || evt.webContentsId !== wcIdRef.current || isNoise(evt)) return;
      const { webContentsId, ...rest } = evt; // eslint-disable-line no-unused-vars
      setProblems((p) => addPreviewProblem(p, rest));
    });
  }, []);

  // `data` is readPickMessage's answer: this session's nonce checked and the shape sanitized.
  const handlePick = useCallback((data) => {
    pickNonceRef.current = ''; // one pick (or cancel) per session; a replay of it is ignored
    setInspecting(false);
    if (!data || data.type !== 'pick') return;
    setPicked(data);
    setNote('');
  }, []);
  const handlePickRef = useRef(handlePick);
  handlePickRef.current = handlePick;

  // 4. <webview> lifecycle: loading state, console capture, picker messages.
  const hasWebview = Boolean(launch);
  useEffect(() => {
    const wv = wvRef.current;
    if (!wv) return undefined;
    readyRef.current = false;
    const on = (name, fn) => { wv.addEventListener(name, fn); return () => wv.removeEventListener(name, fn); };
    const offs = [
      on('did-start-loading', () => { setLoading(true); setLoadError(''); }),
      on('did-stop-loading', () => setLoading(false)),
      on('did-start-navigation', (e) => {
        if (e && e.isMainFrame && !e.isInPlace) { setProblems([]); setInspecting(false); }
      }),
      on('did-navigate', (e) => { if (e && e.url) { setUrl(e.url); setInput(e.url); } }),
      on('did-navigate-in-page', (e) => { if (e && e.isMainFrame !== false && e.url) { setUrl(e.url); setInput(e.url); } }),
      on('page-title-updated', (e) => setTitle((e && e.title) || '')),
      on('did-fail-load', (e) => {
        if (!e || e.errorCode === -3 || e.isMainFrame === false) return; // -3: aborted by a new navigation
        setLoading(false);
        setLoadError(`${e.errorDescription || 'Load failed'} (${e.errorCode})`);
        setProblems((p) => addPreviewProblem(p, {
          kind: 'network', level: 'error', method: 'GET', status: 0, errorText: e.errorDescription, resourceType: 'document',
          url: e.validatedURL, message: `Could not load ${e.validatedURL}: ${e.errorDescription}`,
        }));
      }),
      on('render-process-gone', () => { setLoading(false); setLoadError('The preview page crashed. Reload to try again.'); }),
      on('console-message', (e) => {
        const msg = String((e && e.message) || '');
        if (msg.startsWith(PICK_PREFIX)) {
          const data = readPickMessage(msg, pickNonceRef.current); // null: not this session's picker
          if (data) handlePickRef.current(data);
          return;
        }
        if (msg.startsWith(NET_PREFIX)) {
          if (netModeRef.current === 'cdp') return;
          let d = null;
          try { d = JSON.parse(msg.slice(NET_PREFIX.length)); } catch (_) { return; }
          const evt = {
            kind: 'network', level: d.status >= 500 || !d.status ? 'error' : 'warning', method: d.method || 'GET',
            status: d.status || 0, errorText: d.errorText || '', url: d.url || '', resourceType: d.resourceType || '',
            message: `${d.method || 'GET'} ${d.url || ''} ${d.status || d.errorText || 'failed'}`,
          };
          if (!isNoise(evt)) setProblems((p) => addPreviewProblem(p, evt));
          return;
        }
        const level = normalizeConsoleLevel(e.level);
        if (level !== 'error' && level !== 'warning') return;
        setProblems((p) => addPreviewProblem(p, { kind: 'console', level, message: msg, source: e.sourceId || '', line: e.line || 0 }));
      }),
      on('dom-ready', async () => {
        readyRef.current = true;
        let id = null;
        try { id = wv.getWebContentsId(); } catch (_) {}
        if (id && id !== wcIdRef.current) {
          wcIdRef.current = id;
          const r = window.autobot && window.autobot.ideLivePreviewNetWatch
            ? await window.autobot.ideLivePreviewNetWatch({ webContentsId: id, enable: true }).catch(() => null)
            : null;
          netModeRef.current = r && r.ok ? 'cdp' : 'fallback';
          setNetMode(netModeRef.current);
        }
        if (netModeRef.current !== 'cdp') wv.executeJavaScript(NET_FALLBACK_SCRIPT).catch(() => {});
        if (inspectingRef.current) wv.executeJavaScript(pickerScriptForRef.current()).catch(() => setInspecting(false));
      }),
    ];
    return () => {
      offs.forEach((off) => off());
      readyRef.current = false;
      const id = wcIdRef.current;
      wcIdRef.current = null;
      if (id && window.autobot && window.autobot.ideLivePreviewNetWatch) {
        window.autobot.ideLivePreviewNetWatch({ webContentsId: id, enable: false }).catch(() => {});
      }
    };
  }, [hasWebview]);

  const reload = () => {
    const wv = wvRef.current;
    if (wv && readyRef.current) { try { wv.reload(); } catch (_) {} } else if (url) navigate(url);
  };

  const stopInspect = useCallback(() => {
    const wv = wvRef.current;
    setInspecting(false);
    pickNonceRef.current = '';
    if (wv && readyRef.current) wv.executeJavaScript(PICKER_CLEANUP_SCRIPT).catch(() => {});
  }, []);

  const toggleInspect = () => {
    const wv = wvRef.current;
    if (inspecting) { stopInspect(); return; }
    if (!wv || !readyRef.current) { notify('Load a page in the Live Preview first.'); return; }
    setInspecting(true);
    pickNonceRef.current = newPickNonce();
    wv.executeJavaScript(pickerScriptFor()).catch((err) => {
      setInspecting(false);
      notify(tf('Could not start the element picker: {error}', { error: (err && err.message) || String(err) }));
    });
    try { wv.focus(); } catch (_) {}
  };

  useEffect(() => {
    if (!inspecting) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') stopInspect(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspecting, stopInspect]);

  // `sentNote` is the whole sentence shown after sending, so it translates as one string.
  const send = (text, sentNote) => {
    if (!text || !onSendToAgent) return;
    onSendToAgent(text);
    notify(sentNote);
  };
  const copy = (text) => {
    try {
      const p = navigator.clipboard && navigator.clipboard.writeText(text);
      if (p && p.then) p.then(() => notify('Copied.'), () => notify('Copy failed.'));
    } catch (_) { notify('Copy failed.'); }
  };

  const startDevServer = async () => {
    if (!cwd || !window.autobot || !window.autobot.devServerStart) return;
    setStarting(true);
    try {
      const r = await window.autobot.devServerStart(cwd);
      if (r && r.ok && r.url) navigate(r.url);
      else if (r && r.ok && r.pending) notify('Dev server is starting… the preview opens when it prints its URL.');
      else notify((r && r.error) || 'Could not start the dev server.');
    } finally {
      setStarting(false);
    }
  };

  const startResize = (e) => {
    e.preventDefault();
    const area = paneRef.current && paneRef.current.parentElement;
    if (!area) return;
    const rect = area.getBoundingClientRect();
    // In a right-to-left UI the pane sits at the left edge, so the drag measures from there.
    let rtl = false;
    try { rtl = window.getComputedStyle(area).direction === 'rtl'; } catch (_) {}
    setDragging(true);
    let last = widthPct;
    const move = (ev) => {
      last = previewDragPct(rect, ev.clientX, rtl);
      setWidthPct(last);
    };
    const up = () => {
      setDragging(false);
      writeLocal(WIDTH_KEY, last);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const errors = problems.filter((p) => p.level === 'error').length;
  const warnings = problems.length - errors;
  const preset = DEVICE_PRESETS.find((d) => d.id === device) || DEVICE_PRESETS[2];
  const I = (name, size = 13) => (Icon ? <Icon name={name} size={size} /> : null);
  const r = picked && picked.react;

  return (
    <div
      ref={paneRef}
      className={'lp-pane' + (dragging ? ' dragging' : '') + (maximized ? ' maximized' : '')}
      style={maximized ? undefined : { flexBasis: widthPct + '%' }}
      data-testid="live-preview-pane"
    >
      {!maximized && <div className="lp-resizer" onMouseDown={startResize} title="Drag to resize" />}
      <div className="lp-toolbar">
        <span className={'lp-dot' + (loading ? ' loading' : url && !loadError ? ' ok' : loadError ? ' err' : '')} title={loading ? 'Loading' : loadError || title || ''} />
        <form className="lp-url" onSubmit={(e) => { e.preventDefault(); navigate(input); }}>
          <input
            value={input}
            onChange={(e) => { setInput(e.target.value); setInputError(''); }}
            placeholder="http://localhost:5173"
            spellCheck={false}
            aria-label="Preview URL"
            data-testid="live-preview-url"
          />
        </form>
        <button type="button" className="ide-icon-btn" title="Reload" onClick={reload} disabled={!url}>{I('ArrowClockwise')}</button>
        <div className="lp-devices" role="group" aria-label="Device width">
          {DEVICE_PRESETS.map((d) => (
            <button key={d.id} type="button" className={device === d.id ? 'on' : ''} title={d.title} onClick={() => setDevice(d.id)}>
              {d.id === 'mobile' ? I('MobilePhone', 12) : d.id === 'desktop' ? I('Laptop', 12) : null}
              <span className={d.id === 'desktop' ? 'lp-label' : undefined}>{d.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className={'lp-btn' + (inspecting ? ' on' : '')}
          title={inspecting ? 'Stop picking (Esc)' : 'Inspect: pick an element to send to the agent'}
          onClick={toggleInspect}
          disabled={!url}
          data-testid="live-preview-inspect"
        >
          {I('Cursor', 12)}<span className="lp-label">Inspect</span>
        </button>
        <button
          type="button"
          className={'lp-btn' + (problemsOpen ? ' on' : '') + (errors ? ' has-err' : warnings ? ' has-warn' : '')}
          title="Preview problems (console errors, failed requests)"
          onClick={() => setProblemsOpen((v) => !v)}
        >
          {I('Warning', 12)} {problems.length}
        </button>
        <button type="button" className="ide-icon-btn" title="Open in the browser pane" onClick={() => url && onOpenInBrowserPane && onOpenInBrowserPane(url)} disabled={!url || !onOpenInBrowserPane}>
          {I('ArrowOutSquare')}
        </button>
        {onToggleMaximize && (
          <button type="button" className="ide-icon-btn" title={maximized ? 'Show editor beside preview' : 'Maximize preview'} onClick={onToggleMaximize}>
            {I('ArrowsOut')}
          </button>
        )}
        <button type="button" className="ide-icon-btn" title="Close Live Preview" onClick={onClose}>{I('X', 12)}</button>
      </div>

      {inputError && <div className="lp-banner err">{inputError}</div>}
      {pendingRemote && (
        <div className="lp-banner warn">
          <span>{pendingRemote.warning}</span>
          <button type="button" className="ide-mini-action" onClick={() => navigate(pendingRemote.url, { force: true })}>Open anyway</button>
          <button type="button" className="ide-mini-action" onClick={() => setPendingRemote(null)}>Cancel</button>
        </div>
      )}
      {suggestion && (
        <div className="lp-banner info">
          <span>Dev server detected in the {suggestion.source}: <code>{suggestion.url}</code></span>
          <button type="button" className="ide-mini-action accent" onClick={() => navigate(suggestion.url)}>Open</button>
          <button type="button" className="ide-mini-action" onClick={() => { dismissedRef.current.add(suggestion.url); setSuggestion(null); }}>Dismiss</button>
        </div>
      )}
      {inspecting && <div className="lp-banner accent">Hover to highlight, click an element to capture it. Esc cancels.</div>}

      <div className={'lp-stage' + (preset.width ? ' framed' : '')}>
        {hasWebview ? (
          <div className="lp-frame" style={preset.width ? { width: preset.width } : undefined}>
            <webview
              ref={wvRef}
              src={launch}
              partition={PREVIEW_PARTITION}
              webpreferences="contextIsolation=yes, nodeIntegration=no, sandbox=yes"
              className="lp-webview"
            />
            {loadError && (
              <div className="lp-load-error">
                <strong>Could not load the preview</strong>
                <span>{loadError}</span>
                <div className="lp-row">
                  <button type="button" className="ide-mini-action" onClick={reload}>Retry</button>
                  {devHint && devHint.script && cwd && (
                    <button type="button" className="ide-mini-action accent" disabled={starting} onClick={startDevServer}>
                      {starting ? 'Starting…' : tf('Start npm run {script}', { script: devHint.script })}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="lp-empty">
            <div className="lp-empty-title">{I('Globe', 18)} Live Preview</div>
            <p>Enter your dev server URL above, or start it from the terminal. A URL printed there (e.g. <code>Local: http://localhost:5173/</code>) opens here automatically.</p>
            {devHint && (
              <div className="lp-row">
                {devHint.url && (
                  <button type="button" className="ide-mini-action" onClick={() => navigate(devHint.url)}>
                    Open {devHint.url}
                  </button>
                )}
                {cwd && devHint.script && (
                  <button type="button" className="ide-mini-action accent" disabled={starting} onClick={startDevServer}>
                    {starting ? 'Starting…' : tf('Start npm run {script}', { script: devHint.script })}
                  </button>
                )}
                <span className="lp-muted">{devHint.framework}{devHint.command ? ` · ${devHint.command}` : ''}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {picked && (
        <div className="lp-dock lp-picked" data-testid="live-preview-picked">
          <div className="lp-dock-head">
            <span className="lp-tag">{elementOpenTag(picked)}</span>
            {r && r.component && (
              <span className="lp-react" title={r.source ? prettySourcePath(r.source.fileName) : ''}>
                &lt;{r.component}&gt;{(r.componentSource || r.source) ? ` ${prettySourcePath((r.componentSource || r.source).fileName)}:${(r.componentSource || r.source).lineNumber || ''}` : ''}
              </span>
            )}
            <span className="lp-spacer" />
            <button type="button" className="ide-icon-btn" title="Discard" onClick={() => setPicked(null)}>{I('X', 11)}</button>
          </div>
          <div className="lp-kv"><span>selector</span><code>{picked.selector}</code></div>
          <div className="lp-kv">
            <span>box</span>
            <code>{picked.rect.width}×{picked.rect.height} at {picked.rect.x},{picked.rect.y}</code>
          </div>
          {picked.text && <div className="lp-kv"><span>text</span><code>{picked.text.slice(0, 120)}</code></div>}
          <textarea
            className="lp-note"
            aria-label="Note for the agent"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What should the agent do with this element? (optional)"
            rows={2}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(formatElementForAgent(picked, note), tf('Sent the element to the agent.')); } }}
          />
          <div className="lp-row">
            <button type="button" className="ide-mini-action accent" onClick={() => send(formatElementForAgent(picked, note), tf('Sent the element to the agent.'))} disabled={!onSendToAgent}>
              {I('Sparkles', 11)} Send to Agent
            </button>
            <button type="button" className="ide-mini-action" onClick={() => copy(formatElementForAgent(picked, note))}>{I('Copy', 11)} Copy</button>
            <button type="button" className="ide-mini-action" onClick={toggleInspect}>{I('Cursor', 11)} Pick another</button>
          </div>
        </div>
      )}

      {problemsOpen && (
        <div className="lp-dock lp-problems" data-testid="live-preview-problems">
          <div className="lp-dock-head">
            <strong>Preview problems</strong>
            <span className="lp-muted">{errors} errors · {warnings} warnings{netMode === 'fallback' ? ' · basic network capture' : ''}</span>
            <span className="lp-spacer" />
            <button type="button" className="ide-mini-action accent" disabled={!problems.length || !onSendToAgent} onClick={() => send(formatProblemsForAgent(problems, { url, title }), tf(pluralPick(problems.length, { one: 'Sent {n} problem to the agent.', other: 'Sent {n} problems to the agent.' }), { n: problems.length }))}>
              {I('Sparkles', 11)} Send to Agent
            </button>
            <button type="button" className="ide-icon-btn" title="Clear" onClick={() => setProblems([])} disabled={!problems.length}>{I('Trash', 11)}</button>
          </div>
          <div className="lp-problem-list">
            {!problems.length && <div className="lp-muted lp-pad">No console errors, warnings or failed requests since the last navigation.</div>}
            {[...problems].reverse().map((p, i) => (
              <div key={i + ':' + p.at} className={'lp-problem ' + p.level}>
                <span className="lp-badge">{p.kind === 'network' ? (p.status || 'ERR') : p.level === 'error' ? 'ERR' : 'WARN'}</span>
                <span className="lp-msg" title={p.message}>
                  {p.kind === 'network' ? `${p.method || 'GET'} ${p.url}${p.errorText ? ' · ' + p.errorText : ''}` : p.message}
                  {p.kind === 'console' && p.source ? <em> {prettySourcePath(p.source)}{p.line ? ':' + p.line : ''}</em> : null}
                </span>
                {p.count > 1 && <span className="lp-count">×{p.count}</span>}
                <button type="button" className="ide-icon-btn lp-send-one" title="Send this problem to the agent" onClick={() => send(formatProblemsForAgent([p], { url, title }), tf('Sent the problem to the agent.'))} disabled={!onSendToAgent}>
                  {I('Sparkles', 11)}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
