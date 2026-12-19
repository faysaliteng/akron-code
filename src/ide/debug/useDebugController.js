// Run & Debug state for the IDE: persisted breakpoints and watches, the
// live DAP session (window.autobot.ideDap*), the paused state, the console,
// the Monaco debug hover and F5/F10/F11 keys. IdeWorkbench calls this hook
// once and passes `breakpoints`, `toggleBreakpoint` and `debugState` to
// MonacoPane, and `panel` to <DebugView>.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  loadBreakpoints, saveBreakpoints, loadWatches, saveWatches, toggleBreakpointIn, breakpointsForFile,
} from './breakpointStore';
import { registerDebugHover } from './debugHover';
import { isUpgradeText } from '../../utils/plans.js';
import { createLatestGate, debugStateAfterStart } from '../r3-asyncGuards.js';
import { tf } from '../../i18n-dom.js';

const MAX_LOG = 600;

const IDLE = {
  active: false,
  starting: false,
  paused: false,
  sessionId: null,
  adapter: null,
  adapterDetail: '',
  legacy: false,
  configName: '',
  reason: '',
  description: '',
  filePath: '',
  pausedLine: null,
  threadId: null,
  frameId: null,
  pauseSeq: 0,
  callStack: [],
  scopes: [],
};

function api() {
  return (typeof window !== 'undefined' && window.autobot) || {};
}

// Per-workspace persisted list: state is { cwd, list } so a workspace switch
// never writes the previous workspace's list under the new key.
function usePersistedList(cwd, load, save) {
  const [state, setState] = useState(() => ({ cwd, list: load(cwd) }));
  const current = state.cwd === cwd ? state.list : null;
  useEffect(() => {
    if (state.cwd !== cwd) setState({ cwd, list: load(cwd) });
  }, [cwd, state.cwd, load]);
  useEffect(() => {
    if (state.cwd === cwd) save(cwd, state.list);
  }, [cwd, state, save]);
  const update = useCallback((fn) => {
    setState((prev) => ({ cwd: prev.cwd, list: typeof fn === 'function' ? fn(prev.list) : fn }));
  }, []);
  return [current || load(cwd), update];
}

export function useDebugController({ cwd, activeTab, openFile, setBottomTab, setError }) {
  const [breakpoints, setBreakpointList] = usePersistedList(cwd, loadBreakpoints, saveBreakpoints);
  const [watchExpressions, setWatchList] = usePersistedList(cwd, loadWatches, saveWatches);
  const [debugState, setDebugState] = useState(IDLE);
  const [verified, setVerified] = useState({}); // "file:line" -> { verified, message }
  const [logs, setLogs] = useState([]); // [{ category, text }]
  const [watchValues, setWatchValues] = useState({}); // expr -> { result, type, variablesReference, error }
  const [configs, setConfigs] = useState([]);
  const [configError, setConfigError] = useState('');
  const [selectedConfigId, setSelectedConfigId] = useState('');
  const [adapters, setAdapters] = useState([]);
  const [startError, setStartError] = useState(null); // { message, missingAdapter }

  const stateRef = useRef(debugState);
  stateRef.current = debugState;
  const bpRef = useRef(breakpoints);
  bpRef.current = breakpoints;
  const watchRef = useRef(watchExpressions);
  watchRef.current = watchExpressions;
  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;
  // Watch refreshes: only the newest one for the live session may write its values.
  const watchGate = useRef(null);
  if (!watchGate.current) watchGate.current = createLatestGate();
  // Set when the adapter says "terminated" while ideDapStart has not answered yet.
  const endedDuringStartRef = useRef(false);

  const activePath = activeTab && activeTab.path ? activeTab.path : '';

  const appendLog = useCallback((category, text) => {
    if (text == null || text === '') return;
    setLogs((prev) => {
      const last = prev[prev.length - 1];
      // Merge streamed program output into one entry until a newline ends it.
      if (last && last.category === category && /^(stdout|stderr|console|adapter)$/.test(category) && !/\n$/.test(last.text)) {
        return [...prev.slice(0, -1), { category, text: last.text + text }];
      }
      return [...prev.slice(-(MAX_LOG - 1)), { category, text: String(text) }];
    });
  }, []);

  const send = useCallback(async (command, args = {}) => {
    const sid = stateRef.current.sessionId;
    if (!sid || !api().ideDapCommand) return { ok: false, error: 'No debug session' };
    try {
      return await api().ideDapCommand({ sessionId: sid, command, args });
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }, []);

  const refreshWatches = useCallback(async (frameId) => {
    const exprs = watchRef.current;
    const sid = stateRef.current.sessionId;
    if (!exprs.length || !sid) return;
    const token = watchGate.current.next();
    const next = {};
    for (const expr of exprs) {
      const r = await send('evaluate', { expression: expr, frameId, context: 'watch' });
      next[expr] = r && r.ok ? { ...r.body } : { error: (r && r.error) || 'not available' };
    }
    // A newer step (or the end of the session) has happened since: these values are stale.
    if (!watchGate.current.isLatest(token) || stateRef.current.sessionId !== sid) return;
    setWatchValues(next);
  }, [send]);

  // ---- Launch configurations and adapters ----
  const refreshConfigs = useCallback(async () => {
    if (!api().ideDapConfigs) return;
    try {
      const r = await api().ideDapConfigs({ cwd, filePath: activePath });
      const list = (r && r.configurations) || [];
      setConfigs(list);
      setConfigError((r && r.error) || '');
      setSelectedConfigId((prev) => (list.some((c) => c.id === prev) ? prev : (list.find((c) => c.source === 'default') || list[0] || {}).id || ''));
    } catch (_) {}
  }, [cwd, activePath]);

  const refreshAdapters = useCallback(async (fresh = false) => {
    if (!api().ideDapAdapters) return;
    try { setAdapters((await api().ideDapAdapters({ cwd, fresh })) || []); } catch (_) {}
  }, [cwd]);

  useEffect(() => { refreshConfigs(); }, [refreshConfigs]);

  // ---- Breakpoints the agent set or cleared (IdeDebug tool; the debugger already has them) ----
  useEffect(() => {
    const a = api();
    if (!a.onIdeAgentDebug) return undefined;
    return a.onIdeAgentDebug((evt) => {
      if (!evt || evt.type !== 'breakpoints' || !evt.file) return;
      const mine = (evt.breakpoints || []).map((b) => ({ file: evt.file, line: Number(b.line), ...(b.condition ? { condition: String(b.condition) } : {}) }));
      const next = bpRef.current.filter((b) => b.file !== evt.file).concat(mine);
      bpRef.current = next;
      setBreakpointList(next);
    });
  }, [setBreakpointList]);

  // ---- Events from the main process ----
  useEffect(() => {
    const a = api();
    if (!a.onIdeDapEvent) return undefined;
    return a.onIdeDapEvent((evt) => {
      if (!evt) return;
      const st = stateRef.current;
      if (!(st.sessionId ? evt.sessionId === st.sessionId : st.starting)) return;
      switch (evt.type) {
        case 'paused': {
          const top = (evt.frames || []).find((f) => f.id === evt.frameId) || (evt.frames || [])[0] || null;
          setDebugState((prev) => ({
            ...prev,
            active: true,
            paused: true,
            sessionId: prev.sessionId || evt.sessionId,
            reason: evt.reason || '',
            description: evt.description || '',
            threadId: evt.threadId,
            frameId: evt.frameId,
            filePath: evt.file || (top && top.file) || prev.filePath,
            pausedLine: evt.line || (top && top.line) || null,
            callStack: evt.frames || [],
            scopes: evt.scopes || [],
            pauseSeq: prev.pauseSeq + 1,
          }));
          if (evt.file && evt.line && openFileRef.current) openFileRef.current(evt.file, evt.line, 1);
          // stateRef is updated on render; give the session id to refreshWatches now.
          stateRef.current = { ...stateRef.current, sessionId: stateRef.current.sessionId || evt.sessionId };
          refreshWatches(evt.frameId);
          break;
        }
        case 'continued':
          setDebugState((prev) => ({ ...prev, paused: false, pausedLine: null, callStack: [], scopes: [], reason: '' }));
          break;
        case 'output':
          appendLog(evt.category || 'console', evt.text);
          break;
        case 'breakpoints':
          setVerified((prev) => {
            const next = { ...prev };
            for (const k of Object.keys(next)) if (k.startsWith(evt.file + ':')) delete next[k];
            for (const b of evt.breakpoints || []) next[`${evt.file}:${b.line}`] = { verified: !!b.verified, message: b.message || '' };
            return next;
          });
          break;
        case 'breakpointChanged':
          if (evt.breakpoint && evt.breakpoint.file && evt.breakpoint.line) {
            setVerified((prev) => ({ ...prev, [`${evt.breakpoint.file}:${evt.breakpoint.line}`]: { verified: evt.breakpoint.verified, message: evt.breakpoint.message || '' } }));
          }
          break;
        case 'exited':
          appendLog('console', tf('Program exited with code {code}', { code: evt.exitCode }) + '\n');
          break;
        case 'terminated':
          appendLog('console', tf('Debug session ended.') + '\n');
          // Ended before ideDapStart answered: start() must not promote it to "Running".
          if (st.starting) endedDuringStartRef.current = true;
          watchGate.current.invalidate();
          setWatchValues({});
          stateRef.current = { ...IDLE, configName: st.configName };
          setDebugState((prev) => ({ ...IDLE, pauseSeq: prev.pauseSeq, configName: prev.configName }));
          setVerified({});
          break;
        default:
          break;
      }
    });
  }, [appendLog, refreshWatches]);

  // ---- Actions ----
  const start = useCallback(async (configId) => {
    const a = api();
    if (!a.ideDapStart) return;
    if (stateRef.current.active || stateRef.current.starting) return;
    const id = configId || selectedConfigId || undefined;
    const cfg = configs.find((c) => c.id === id);
    if (setBottomTab) setBottomTab('debug');
    setStartError(null);
    setLogs([]);
    watchGate.current.invalidate();
    setWatchValues({});
    endedDuringStartRef.current = false;
    const starting = { ...IDLE, starting: true, configName: cfg ? cfg.name : '' };
    stateRef.current = starting;
    setDebugState(starting);
    appendLog('console', (cfg ? tf('Starting {name}…', { name: cfg.name }) : tf('Starting the debugger…')) + '\n');
    let res;
    try {
      res = await a.ideDapStart({ cwd, filePath: activePath, configId: id, breakpoints: bpRef.current });
    } catch (err) {
      res = { ok: false, error: err.message || String(err) };
    }
    if (!res || !res.ok) {
      const message = (res && res.error) || 'Could not start the debugger';
      setStartError({ message, missingAdapter: res && res.missingAdapter });
      appendLog('stderr', message + '\n');
      setDebugState((prev) => ({ ...IDLE, pauseSeq: prev.pauseSeq }));
      stateRef.current = { ...IDLE };
      // A plan lock already raised the app's notice with Upgrade; the panel line is enough here.
      if (setError && !isUpgradeText(message)) setError('❌ ' + message);
      if (res && res.missingAdapter) refreshAdapters(true);
      return;
    }
    for (const n of res.notes || []) appendLog('console', n + '\n');
    const ended = endedDuringStartRef.current;
    endedDuringStartRef.current = false;
    // A pause may already have arrived; keep it. A session that already ended stays idle.
    const promoted = debugStateAfterStart(stateRef.current, res, IDLE, ended);
    stateRef.current = promoted;
    setDebugState((prev) => debugStateAfterStart(prev, res, IDLE, ended));
  }, [cwd, activePath, configs, selectedConfigId, setBottomTab, setError, appendLog, refreshAdapters]);

  const command = useCallback(async (cmd) => {
    if (!stateRef.current.sessionId) return;
    const r = await send(cmd === 'stop' ? 'disconnect' : cmd);
    if (r && r.ok === false && r.error) appendLog('stderr', `${cmd}: ${r.error}\n`);
    if (cmd === 'stop') {
      appendLog('console', tf('Debug session stopped.') + '\n');
      watchGate.current.invalidate();
      setWatchValues({});
      setVerified({});
      setDebugState((prev) => ({ ...IDLE, pauseSeq: prev.pauseSeq, configName: prev.configName }));
      stateRef.current = { ...IDLE };
    }
  }, [send, appendLog]);

  const syncFileBreakpoints = useCallback((file, list) => {
    if (!stateRef.current.sessionId) return;
    send('setBreakpoints', { file, breakpoints: breakpointsForFile(list, file).map((b) => ({ line: b.line, ...(b.condition ? { condition: b.condition } : {}) })) });
  }, [send]);

  const toggleBreakpoint = useCallback((file, line) => {
    if (!file || !line) return;
    const next = toggleBreakpointIn(bpRef.current, file, line);
    bpRef.current = next;
    setBreakpointList(next);
    syncFileBreakpoints(file, next);
  }, [setBreakpointList, syncFileBreakpoints]);

  const setBreakpointCondition = useCallback((file, line, condition) => {
    const next = bpRef.current.map((b) => (b.file === file && b.line === line ? { file, line, ...(condition ? { condition } : {}) } : b));
    bpRef.current = next;
    setBreakpointList(next);
    syncFileBreakpoints(file, next);
  }, [setBreakpointList, syncFileBreakpoints]);

  const removeAllBreakpoints = useCallback(() => {
    const files = [...new Set(bpRef.current.map((b) => b.file))];
    bpRef.current = [];
    setBreakpointList([]);
    for (const f of files) syncFileBreakpoints(f, []);
  }, [setBreakpointList, syncFileBreakpoints]);

  const selectFrame = useCallback(async (frame) => {
    if (!frame) return;
    setDebugState((prev) => ({ ...prev, frameId: frame.id, filePath: frame.file || prev.filePath, pausedLine: frame.line || prev.pausedLine }));
    if (frame.file && frame.line && openFileRef.current) openFileRef.current(frame.file, frame.line, 1);
    const r = await send('scopes', { frameId: frame.id });
    if (r && r.ok) setDebugState((prev) => ({ ...prev, scopes: r.body.scopes || [], pauseSeq: prev.pauseSeq + 1 }));
    refreshWatches(frame.id);
  }, [send, refreshWatches]);

  const loadVariables = useCallback(async (variablesReference) => {
    const r = await send('variables', { variablesReference });
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not load variables');
    return r.body.variables || [];
  }, [send]);

  const evaluate = useCallback(async (expression, context = 'repl') => {
    const r = await send('evaluate', { expression, frameId: stateRef.current.frameId, context });
    return r && r.ok ? { ok: true, ...r.body } : { ok: false, error: (r && r.error) || 'Evaluate failed' };
  }, [send]);

  const runRepl = useCallback(async (expression) => {
    const expr = String(expression || '').trim();
    if (!expr) return;
    appendLog('repl-in', `› ${expr}\n`);
    if (!stateRef.current.sessionId) { appendLog('repl-err', tf('No debug session is running.') + '\n'); return; }
    const r = await evaluate(expr, 'repl');
    if (r.ok) appendLog('repl-out', `${r.result}\n`);
    else appendLog('repl-err', `${r.error}\n`);
    if (stateRef.current.paused) refreshWatches(stateRef.current.frameId);
  }, [appendLog, evaluate, refreshWatches]);

  const addWatch = useCallback((expr) => {
    const e = String(expr || '').trim();
    if (!e) return;
    setWatchList((prev) => (prev.includes(e) ? prev : [...prev, e]));
    watchRef.current = watchRef.current.includes(e) ? watchRef.current : [...watchRef.current, e];
    if (stateRef.current.paused) refreshWatches(stateRef.current.frameId);
  }, [setWatchList, refreshWatches]);

  const removeWatch = useCallback((expr) => {
    setWatchList((prev) => prev.filter((x) => x !== expr));
    setWatchValues((prev) => { const n = { ...prev }; delete n[expr]; return n; });
  }, [setWatchList]);

  // ---- Monaco hover while paused ----
  const evalRef = useRef(evaluate);
  evalRef.current = evaluate;
  useEffect(() => {
    let dispose = () => {};
    try {
      dispose = registerDebugHover(
        () => stateRef.current,
        (expr) => evalRef.current(expr, 'hover'),
      );
    } catch (_) {}
    return () => dispose();
  }, []);

  // ---- Keys (during a session): F5 continue, Shift+F5 stop, F10 over, F11 in, Shift+F11 out, F6 pause ----
  const commandRef = useRef(command);
  commandRef.current = command;
  useEffect(() => {
    const onKey = (e) => {
      const st = stateRef.current;
      const k = e.key;
      if (!/^F(5|6|10|11)$/.test(k)) return;
      // Only while a session runs: F5 otherwise stays the window's reload key.
      if (!st.active) return;
      e.preventDefault();
      if (k === 'F5') commandRef.current(e.shiftKey ? 'stop' : 'continue');
      else if (k === 'F6') commandRef.current('pause');
      else if (k === 'F10' && st.paused) commandRef.current('next');
      else if (k === 'F11' && st.paused) commandRef.current(e.shiftKey ? 'stepOut' : 'stepIn');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const panel = useMemo(() => ({
    cwd,
    activeTab,
    debugState,
    breakpoints,
    verified,
    watchExpressions,
    watchValues,
    logs,
    configs,
    configError,
    selectedConfigId,
    adapters,
    startError,
    onSelectConfig: setSelectedConfigId,
    onRefreshConfigs: refreshConfigs,
    onRefreshAdapters: refreshAdapters,
    onStart: start,
    onCommand: command,
    onSelectFrame: selectFrame,
    onLoadVariables: loadVariables,
    onRepl: runRepl,
    onAddWatch: addWatch,
    onRemoveWatch: removeWatch,
    onToggleBreakpoint: toggleBreakpoint,
    onSetBreakpointCondition: setBreakpointCondition,
    onRemoveAllBreakpoints: removeAllBreakpoints,
    onJumpToLocation: (file, line) => openFileRef.current && file && openFileRef.current(file, line || 1, 1),
    onClearConsole: () => setLogs([]),
  }), [cwd, activeTab, debugState, breakpoints, verified, watchExpressions, watchValues, logs, configs, configError, selectedConfigId, adapters, startError,
    refreshConfigs, refreshAdapters, start, command, selectFrame, loadVariables, runRepl, addWatch, removeWatch, toggleBreakpoint, setBreakpointCondition, removeAllBreakpoints]);

  return { breakpoints, toggleBreakpoint, debugState, panel };
}
