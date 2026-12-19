// Monaco glue for the inline test runner: "Run test" / pass / fail glyphs in the gutter (right lane,
// so breakpoints keep working), failure-line highlights, and the state the TestGutterBar renders.
import { useCallback, useEffect, useRef, useState } from 'react';
import { monaco } from '../monacoSetup';
import { discoverTests, gutterStateForFile, runTargetFor, testLanguage } from './testDiscovery.js';
import { buildFixTestPrompt } from './testPrompts.js';
import * as store from './testStore.js';

export const TEST_GLYPH_CLASS = 'ide-test-glyph';

/** True when a Monaco mouse event hit one of our test glyphs (MonacoPane then skips breakpoint toggling). */
export function isTestGlyphTarget(ev) {
  const el = ev && ev.target && ev.target.element;
  return !!(el && el.classList && el.classList.contains(TEST_GLYPH_CLASS));
}

function mdEscape(s) {
  return String(s || '').replace(/```/g, '`​``');
}

function hoverFor(info) {
  const entry = info.entry;
  const title = entry ? [...(entry.ancestors || []), entry.name].join(' › ') : (info.results[0] && info.results[0].fullName) || 'test';
  if (info.status === 'running') return `Running **${title}**…`;
  const failed = info.results.filter((r) => r.status === 'failed');
  if (failed.length) {
    const msg = failed[0].message ? `\n\n\`\`\`\n${mdEscape(failed[0].message).slice(0, 1500)}\n\`\`\`` : '';
    return `✗ **${title}** failed${failed.length > 1 ? ` (${failed.length})` : ''} — click to re-run; use *Fix Failing Test* to send it to the agent.${msg}`;
  }
  if (info.status === 'passed') return `✓ **${title}** passed — click to re-run`;
  if (info.status === 'skipped') return `– **${title}** skipped — click to run`;
  return `▶ Run **${title}**`;
}

export function useTestGutter({ editorRef, editorKey, filePath, relPath, cwd, onSendPrompt }) {
  const [, setVersion] = useState(0);
  const [discovered, setDiscovered] = useState([]);
  // { file, message }: a run's error belongs to the file it ran, so a run that ends after a tab
  // switch never shows its error on the new file's bar.
  const [runError, setRunError] = useState(null);
  const lastError = runError && runError.file === filePath ? runError.message : null;
  const decoRef = useRef(null);
  const enabled = Boolean(filePath && testLanguage(filePath));
  const latest = useRef({});
  latest.current = { filePath, relPath, cwd, discovered, onSendPrompt };

  useEffect(() => store.subscribe(() => setVersion((v) => v + 1)), []);
  useEffect(() => { setRunError(null); }, [filePath]);

  const run = useCallback(async (entry) => {
    const { filePath: fp, cwd: wd } = latest.current;
    if (!fp || !window.autobot || !window.autobot.ideTestRun) return;
    if (store.getRunning(fp)) return;
    const target = entry ? runTargetFor(entry) : { testName: null, ancestors: [] };
    store.setRunning(fp, { line: entry && target.testName ? entry.line : null });
    setRunError((prev) => (prev && prev.file === fp ? null : prev));
    try {
      const res = await window.autobot.ideTestRun({ cwd: wd, file: fp, testName: target.testName, ancestors: target.ancestors });
      if (res) {
        store.applyRunResult({ ...res, file: res.file || fp });
        if (res.error && latest.current.filePath === fp) setRunError({ file: fp, message: String(res.error) });
      }
    } catch (err) {
      if (latest.current.filePath === fp) setRunError({ file: fp, message: String((err && err.message) || err) });
    } finally {
      store.setRunning(fp, null);
    }
  }, []);

  // Discover declarations from the attached model (debounced while typing).
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !enabled) { setDiscovered([]); return undefined; }
    const compute = () => {
      const m = ed.getModel();
      setDiscovered(m ? discoverTests(m.getValue(), latest.current.filePath) : []);
    };
    compute();
    let t = null;
    const dContent = ed.onDidChangeModelContent(() => { clearTimeout(t); t = setTimeout(compute, 400); });
    const dModel = ed.onDidChangeModel(compute);
    return () => {
      clearTimeout(t);
      try { dContent.dispose(); } catch (_) {}
      try { dModel.dispose(); } catch (_) {}
    };
  }, [editorKey, filePath, enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // Glyph click -> run that test (or the whole file for result-only glyphs).
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return undefined;
    const d = ed.onMouseDown((ev) => {
      if (!isTestGlyphTarget(ev)) return;
      const line = ev.target.position && ev.target.position.lineNumber;
      if (!line) return;
      const entry = (latest.current.discovered || []).find((x) => x.line === line) || null;
      run(entry);
    });
    return () => { try { d.dispose(); } catch (_) {} };
  }, [editorKey, run]); // eslint-disable-line react-hooks/exhaustive-deps

  const fileState = enabled ? store.getFileState(filePath) : null;
  const running = enabled ? store.getRunning(filePath) : null;
  const results = fileState ? fileState.tests : [];

  // Gutter decorations.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    if (!decoRef.current || decoRef.current.__editor !== ed) {
      decoRef.current = ed.createDecorationsCollection();
      decoRef.current.__editor = ed;
    }
    if (!enabled) { decoRef.current.clear(); return; }
    const model = ed.getModel();
    const maxLine = model ? model.getLineCount() : 0;
    const lines = gutterStateForFile(filePath, discovered, results, running);
    const decos = [];
    for (const [line, info] of lines) {
      if (line < 1 || line > maxLine) continue;
      const cls = info.status === 'passed' ? 'pass' : info.status === 'failed' ? 'fail' : info.status === 'skipped' ? 'skip' : info.status === 'running' ? 'running' : 'run';
      decos.push({
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: `${TEST_GLYPH_CLASS} ${cls}`,
          glyphMarginHoverMessage: { value: hoverFor(info) },
          glyphMargin: { position: monaco.editor.GlyphMarginLane.Right },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      });
    }
    for (const r of results) {
      if (r.status !== 'failed' || !r.failureLine || r.failureLine > maxLine) continue;
      decos.push({
        range: new monaco.Range(r.failureLine, 1, r.failureLine, 1),
        options: { isWholeLine: true, className: 'ide-test-fail-line', hoverMessage: { value: '```\n' + mdEscape(r.message).slice(0, 1500) + '\n```' } },
      });
    }
    try { decoRef.current.set(decos); } catch (_) {}
  }); // runs every render: cheap, and keeps glyphs in sync with store + discovery

  const fixFailure = useCallback((result) => {
    const ed = editorRef.current;
    const m = ed && ed.getModel();
    const st = store.getFileState(latest.current.filePath);
    const prompt = buildFixTestPrompt({
      result,
      relPath: latest.current.relPath || result.file,
      source: m ? m.getValue() : '',
      framework: st && st.label,
      command: st && st.command,
    });
    if (latest.current.onSendPrompt) latest.current.onSendPrompt(prompt);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const failures = results.filter((r) => r.status === 'failed');
  const summary = results.length
    ? { passed: results.filter((r) => r.status === 'passed').length, failed: failures.length, skipped: results.filter((r) => r.status === 'skipped').length }
    : null;

  return {
    visible: enabled && (discovered.length > 0 || results.length > 0 || !!lastError),
    label: (fileState && fileState.label) || 'Tests',
    count: discovered.filter((d) => d.kind === 'test').length,
    summary,
    failures,
    running: !!running,
    lastError,
    runFile: () => run(null),
    fixFailure,
    canFix: typeof onSendPrompt === 'function',
  };
}
