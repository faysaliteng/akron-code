import React, { useState, useEffect, useCallback, useRef } from 'react';
import { tf } from '../i18n-dom.js';

// The parsed notebook (an empty one for unreadable text; parseNotebook says which it was).
function safeParseNotebook(raw) {
  return parseNotebook(raw).nb;
}

// Hunt 59: parsing reports whether the text was a readable notebook (an unreadable
// file must not be overwritten by the empty notebook shown in its place), and cell ids are made
// unique (a hand-edited notebook with two equal ids edited both cells at once).

function emptyNotebook() {
  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' } },
    cells: [{ id: 'cell_0', cell_type: 'code', execution_count: null, metadata: {}, source: '', outputs: [] }],
  };
}

/** `{ nb, ok }`: ok is false when non-empty text is not a notebook (bad JSON, or no cells list). */
function parseNotebook(raw) {
  const text = String(raw == null ? '' : raw);
  let parsed = null;
  try { parsed = JSON.parse(text.trim() ? text : '{}'); } catch (_) { parsed = undefined; }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.cells)) {
    const blank = !text.trim() || (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !Object.keys(parsed).length);
    return { nb: emptyNotebook(), ok: !!blank };
  }
  const used = new Set();
  const cells = parsed.cells.map((c0, idx) => {
    const c = c0 && typeof c0 === 'object' ? c0 : {};
    const type = c.cell_type === 'markdown' ? 'markdown' : c.cell_type === 'raw' ? 'raw' : 'code';
    let id = c.id ? String(c.id) : `cell_${idx}`;
    if (used.has(id)) { let k = 2; while (used.has(`${id}_${k}`)) k += 1; id = `${id}_${k}`; }
    used.add(id);
    const out = { ...c, id, cell_type: type, metadata: c.metadata || {}, source: Array.isArray(c.source) ? c.source.join('') : String(c.source || '') };
    if (type === 'code') {
      out.execution_count = c.execution_count ?? null;
      out.outputs = Array.isArray(c.outputs) ? c.outputs : [];
    } else {
      delete out.execution_count;
      delete out.outputs;
    }
    return out;
  });
  return {
    nb: { ...parsed, nbformat: parsed.nbformat || 4, nbformat_minor: parsed.nbformat_minor ?? 5, metadata: parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {}, cells },
    ok: true,
  };
}

/** The kernel a notebook asks for: 'javascript' or 'python'. */
function notebookKernel(nb) {
  const ks = (nb && nb.metadata && nb.metadata.kernelspec && (nb.metadata.kernelspec.name || nb.metadata.kernelspec.language)) || '';
  return /js|node|javascript/i.test(ks) ? 'javascript' : 'python';
}

/**
 * Whether the pane must re-read the tab's text: a new file, or text that the pane did not write
 * itself (the agent rewrote the file, Undo reloaded it from disk).
 */
function notebookNeedsReload({ path, content, lastPath, lastText }) {
  if (path !== lastPath) return true;
  return String(content == null ? '' : content) !== String(lastText == null ? '' : lastText);
}

function serializeNb(nb) {
  return JSON.stringify({
    ...nb,
    nbformat: nb.nbformat || 4,
    nbformat_minor: nb.nbformat_minor ?? 5,
    metadata: nb.metadata || {},
    cells: (nb.cells || []).map((c) => {
      const type = c.cell_type === 'markdown' ? 'markdown' : c.cell_type === 'raw' ? 'raw' : 'code';
      const base = {
        ...c,
        cell_type: type,
        metadata: c.metadata || {},
        source: String(c.source || '').split(/(?<=\n)/),
      };
      if (type === 'code') {
        base.execution_count = c.execution_count ?? null;
        base.outputs = Array.isArray(c.outputs) ? c.outputs : [];
      } else {
        delete base.execution_count;
        delete base.outputs;
      }
      return base;
    }),
  }, null, 2);
}

// The pane unmounts on every tab switch (only the active tab body renders), so the kernel cannot be
// stopped on unmount alone. Instead: after unmount, wait a moment and stop the notebook's kernels only
// if its tab is gone from the open-editor tab bar. Remounting the same notebook cancels the stop.
// When the whole IDE is hidden (no tab bar at all) the kernel stays; main's idle reaper ends it later.
const pendingKernelStops = new Map(); // notebook path -> timeout id
const KERNEL_STOP_CHECK_MS = 1500;

function notebookTabStillOpen(nbPath) {
  if (typeof document === 'undefined') return true;
  const bar = document.querySelector('.ide-tabs-bar');
  if (!bar) return true;
  for (const el of bar.querySelectorAll('.ide-tab')) {
    if (el.getAttribute('title') === nbPath) return true;
  }
  return false;
}

function scheduleNotebookKernelStop(nbPath, { delayMs = KERNEL_STOP_CHECK_MS, isOpen = notebookTabStillOpen, api } = {}) {
  if (!nbPath) return;
  const prev = pendingKernelStops.get(nbPath);
  if (prev) clearTimeout(prev);
  const t = setTimeout(() => {
    pendingKernelStops.delete(nbPath);
    if (isOpen(nbPath)) return;
    const bridge = api || (typeof window !== 'undefined' ? window.autobot : null);
    if (!bridge || typeof bridge.ideNotebookRestart !== 'function') return;
    // Restart only disposes the kernel (it starts again lazily on the next run): that is a stop.
    for (const k of ['python', 'javascript']) {
      try { Promise.resolve(bridge.ideNotebookRestart({ notebookPath: nbPath, kernel: k })).catch(() => {}); } catch (_) {}
    }
  }, delayMs);
  pendingKernelStops.set(nbPath, t);
}

function cancelNotebookKernelStop(nbPath) {
  const t = pendingKernelStops.get(nbPath);
  if (t) { clearTimeout(t); pendingKernelStops.delete(nbPath); }
}

export function NotebookPane({ tab, cwd, onChangeContent, onSaveTab, onNotify, Icon }) {
  const [initial] = useState(() => parseNotebook(tab?.content));
  const [nb, setNb] = useState(initial.nb);
  const [parseFailed, setParseFailed] = useState(!initial.ok);
  const parseFailedRef = useRef(!initial.ok);
  const [kernel, setKernel] = useState(() => notebookKernel(initial.nb));
  const [runningCellId, setRunningCellId] = useState(null);
  const [runningAll, setRunningAll] = useState(false);
  const [kernelAlive, setKernelAlive] = useState(false);
  const nbRef = useRef(nb);
  nbRef.current = nb;
  // The text this pane last read or wrote. Text that differs came from outside (the agent rewrote the
  // .ipynb, Undo reloaded it): the cells are read again, so the next edit never writes the old cells
  // back over the new file (hunt 59). The kernel follows the file too.
  const seenRef = useRef({ path: tab?.path, text: tab?.content });

  useEffect(() => {
    const prev = seenRef.current;
    if (!notebookNeedsReload({ path: tab?.path, content: tab?.content, lastPath: prev.path, lastText: prev.text })) return;
    const pathChanged = tab?.path !== prev.path;
    seenRef.current = { path: tab?.path, text: tab?.content };
    const r = parseNotebook(tab?.content);
    nbRef.current = r.nb;
    setNb(r.nb);
    parseFailedRef.current = !r.ok;
    setParseFailed(!r.ok);
    if (pathChanged) setKernel(notebookKernel(r.nb));
  }, [tab?.path, tab?.content, tab?.savedContent]);

  // Stop this notebook's kernel once its tab is closed (see scheduleNotebookKernelStop).
  useEffect(() => {
    const nbPath = tab?.path;
    if (!nbPath) return undefined;
    cancelNotebookKernelStop(nbPath);
    return () => scheduleNotebookKernelStop(nbPath);
  }, [tab?.path]);

  const refreshStatus = useCallback(async () => {
    if (!tab?.path || !window.autobot?.ideNotebookStatus) return;
    let st = null;
    try { st = await window.autobot.ideNotebookStatus({ notebookPath: tab.path }); } catch (_) { st = null; }
    if (st) {
      const kst = kernel === 'javascript' ? st.javascript : st.python;
      setKernelAlive(Boolean(kst === 'idle' || kst?.alive));
    }
  }, [tab?.path, kernel]);

  useEffect(() => { refreshStatus(); }, [refreshStatus]);

  const commitNb = useCallback((updater) => {
    setNb((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      nbRef.current = next;
      // An unreadable file is shown as an empty notebook; writing that back would destroy the file.
      if (onChangeContent && tab?.path && !parseFailedRef.current) {
        const text = serializeNb(next);
        seenRef.current = { path: tab.path, text };
        onChangeContent(tab.path, text);
      }
      return next;
    });
  }, [onChangeContent, tab?.path]);

  const cancelRef = useRef(false);

  const runCell = async (cellId) => {
    const cell = nbRef.current.cells.find((c) => c.id === cellId);
    if (!cell || cell.cell_type !== 'code' || !window.autobot?.ideNotebookExec) return false;
    setRunningCellId(cellId);
    let failed = false;
    try {
      const res = await window.autobot.ideNotebookExec({
        notebookPath: tab.path,
        cwd,
        kernel,
        code: cell.source,
      });
      let outputs = [];
      const useRunnerOutputs = Array.isArray(res?.outputs) && res.outputs.length > 0;
      if (useRunnerOutputs) {
        outputs = res.outputs;
      } else {
      if (res?.stdout) {
        outputs.push({ output_type: 'stream', name: 'stdout', text: [res.stdout] });
      }
      if (res?.stderr) {
        outputs.push({ output_type: 'stream', name: 'stderr', text: [res.stderr] });
      }
      const textPlain = res?.result != null && res?.result !== '' ? res.result : res?.repr;
      if (textPlain != null && textPlain !== '') {
        outputs.push({
          output_type: 'execute_result',
          execution_count: res.executionCount || null,
          data: { 'text/plain': [String(textPlain)] },
          metadata: {},
        });
      }
      if (Array.isArray(res?.images)) {
        for (const imgB64 of res.images) {
          outputs.push({
            output_type: 'display_data',
            data: { 'image/png': imgB64 },
            metadata: {},
          });
        }
      }
      if (res && !res.ok && res.error) {
        const e = res.error;
        const isObj = e && typeof e === 'object';
        const evalue = isObj ? String(e.evalue ?? e.message ?? 'Execution failed') : String(e);
        const tb = isObj && Array.isArray(e.traceback) && e.traceback.length ? e.traceback.map(String) : [String(res.stderr || evalue)];
        outputs.push({
          output_type: 'error',
          ename: isObj ? String(e.ename || 'Error') : 'ExecutionError',
          evalue,
          traceback: tb,
        });
      }
      }
      failed = Boolean(res && (res.ok === false || res.error));
      commitNb((prev) => ({
        ...prev,
        cells: prev.cells.map((c) => (
          c.id === cellId
            ? { ...c, execution_count: res?.executionCount ?? c.execution_count, outputs }
            : c
        )),
      }));
    } catch (err) {
      // A rejected run shows as the cell's error output instead of vanishing (hunt 59).
      failed = true;
      const evalue = String((err && err.message) || err || 'Execution failed');
      commitNb((prev) => ({
        ...prev,
        cells: prev.cells.map((c) => (c.id === cellId ? { ...c, outputs: [{ output_type: 'error', ename: 'Error', evalue, traceback: [evalue] }] } : c)),
      }));
    } finally {
      setRunningCellId(null);
      refreshStatus();
    }
    return failed;
  };

  const runAllCells = async () => {
    cancelRef.current = false;
    setRunningAll(true);
    try {
      const ids = nbRef.current.cells.filter((c) => c.cell_type === 'code').map((c) => c.id);
      for (const id of ids) {
        const cur = nbRef.current.cells.find((c) => c.id === id);
        if (cancelRef.current) break;
        if (cur && cur.cell_type === 'code') {
          const failed = await runCell(id);
          if (failed || cancelRef.current) break;
        }
      }
    } finally {
      setRunningAll(false);
    }
  };

  const addCell = (type) => {
    const id = `cell_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    commitNb((prev) => ({
      ...prev,
      cells: [...prev.cells, { id, cell_type: type, execution_count: null, metadata: {}, source: '', outputs: [] }],
    }));
  };

  const deleteCell = (cellId) => {
    commitNb((prev) => ({
      ...prev,
      cells: prev.cells.filter((c) => c.id !== cellId),
    }));
  };

  const updateCellSource = (cellId, value) => {
    commitNb((prev) => ({
      ...prev,
      cells: prev.cells.map((c) => (c.id === cellId ? { ...c, source: value } : c)),
    }));
  };

  const handleInterrupt = async () => {
    if (!window.autobot?.ideNotebookInterrupt) return;
    cancelRef.current = true;
    let res;
    try {
      res = await window.autobot.ideNotebookInterrupt({ notebookPath: tab.path, kernel });
    } catch (err) {
      onNotify && onNotify(tf('Could not interrupt the kernel: {error}', { error: (err && err.message) || String(err) }));
      return;
    }
    if (res && res.ok === false && kernel === 'javascript') {
      onNotify && onNotify("Interrupt isn't supported for JavaScript cells — use Restart");
      return;
    }
    setRunningCellId(null);
    setRunningAll(false);
    onNotify && onNotify('Kernel interrupted');
  };

  const handleRestart = async () => {
    if (!window.autobot?.ideNotebookRestart) return;
    cancelRef.current = true;
    try {
      const res = await window.autobot.ideNotebookRestart({ notebookPath: tab.path, kernel });
      if (res && res.ok === false) throw new Error(res.error || 'failed');
    } catch (err) {
      onNotify && onNotify(tf('Could not restart the kernel: {error}', { error: (err && err.message) || String(err) }));
      return;
    }
    setKernelAlive(false);
    onNotify && onNotify('Kernel restarted');
  };

  return (
    <div className="ide-notebook-root" data-testid="ide-notebook-pane">
      <div className="ide-notebook-toolbar">
        <div className="ide-notebook-left">
          <span className="ide-notebook-title">{tab?.name || 'Notebook.ipynb'}</span>
          <select
            className="ide-notebook-kernel-select"
            value={kernel}
            onChange={(e) => setKernel(e.target.value)}
            aria-label="Notebook Kernel"
          >
            <option value="python">Python 3</option>
            <option value="javascript">JavaScript (Node VM)</option>
          </select>
          <span className={'ide-notebook-dot' + (kernelAlive ? ' live' : '')} title={kernelAlive ? 'Kernel active' : 'Kernel idle'} />
        </div>
        <div className="ide-notebook-actions">
          <button type="button" className="ide-primary-btn" onClick={runAllCells} disabled={runningAll}>
            {runningAll ? 'Running…' : 'Run All'}
          </button>
          <button type="button" className="ide-mini-action" onClick={handleInterrupt}>Interrupt</button>
          <button type="button" className="ide-mini-action" onClick={handleRestart}>Restart Kernel</button>
          <button type="button" className="ide-mini-action" onClick={() => addCell('code')}>+ Code</button>
          <button type="button" className="ide-mini-action" onClick={() => addCell('markdown')}>+ Markdown</button>
          {onSaveTab && tab?.path && (
            <button type="button" className="ide-mini-action accent" onClick={() => onSaveTab(tab.path)}>
              {Icon ? <Icon name="Save" size={12} /> : null} Save
            </button>
          )}
        </div>
      </div>

      {parseFailed && (
        <div className="ide-notebook-error" role="alert">This file is not a readable notebook (invalid JSON). Edits here are not saved, so the file on disk is never overwritten; fix it as text first.</div>
      )}
      <div className="ide-notebook-cells">
        {nb.cells.map((cell, idx) => {
          const isRunning = runningCellId === cell.id;
          return (
            <div key={cell.id || idx} className={'ide-nb-cell ' + cell.cell_type}>
              <div className="ide-nb-cell-head">
                <span className="ide-nb-cell-badge">
                  {cell.cell_type === 'code'
                    ? `[${isRunning ? '*' : (cell.execution_count ?? ' ')}]`
                    : 'MD'}
                </span>
                <div className="ide-nb-cell-tools">
                  {cell.cell_type === 'code' && (
                    <button
                      type="button"
                      className="ide-mini-action accent"
                      onClick={() => runCell(cell.id)}
                      disabled={isRunning}
                    >
                      {isRunning ? 'Running…' : 'Run Cell'}
                    </button>
                  )}
                  <button type="button" className="ide-mini-action" onClick={() => deleteCell(cell.id)} title="Delete cell">
                    ×
                  </button>
                </div>
              </div>
              <textarea aria-label="Cell source"
                className="ide-nb-cell-editor"
                rows={Math.max(2, Math.min(18, String(cell.source || '').split('\n').length))}
                value={cell.source}
                placeholder={cell.cell_type === 'markdown' ? '# Markdown note…' : '# Enter code…'}
                onChange={(e) => updateCellSource(cell.id, e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && cell.cell_type === 'code') {
                    e.preventDefault();
                    runCell(cell.id);
                  }
                }}
              />
              {cell.cell_type === 'code' && Array.isArray(cell.outputs) && cell.outputs.length > 0 && (
                <div className="ide-nb-cell-outputs">
                  {cell.outputs.map((out, oIdx) => {
                    if (out.output_type === 'display_data' && out.data && out.data['image/png']) {
                      const imgData = Array.isArray(out.data['image/png'])
                        ? out.data['image/png'].join('')
                        : String(out.data['image/png']);
                      return (
                        <img
                          key={oIdx}
                          className="ide-nb-output-img"
                          src={`data:image/png;base64,${imgData.trim()}`}
                          alt={`Cell ${idx + 1} chart`}
                        />
                      );
                    }
                    if (out.output_type === 'error') {
                      const msg = Array.isArray(out.traceback) ? out.traceback.join('\n') : (out.evalue || 'Error');
                      return <pre key={oIdx} className="ide-nb-output-err">{msg}</pre>;
                    }
                    const txt = out.text
                      ? (Array.isArray(out.text) ? out.text.join('') : String(out.text))
                      : (out.data && out.data['text/plain']
                        ? (Array.isArray(out.data['text/plain']) ? out.data['text/plain'].join('') : String(out.data['text/plain']))
                        : '');
                    if (!txt) return null;
                    return (
                      <pre key={oIdx} className={'ide-nb-output-pre' + (out.name === 'stderr' ? ' stderr' : '')}>
                        {txt}
                      </pre>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
