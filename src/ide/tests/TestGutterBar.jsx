import React from 'react';
import { tf } from '../../i18n-dom.js';
import { pluralPick } from '../../utils/intl.js';

// Compact results bar for the active test file: counts, Run file, and 1-click "Fix Failing Test".
export function TestGutterBar({ gutter, Icon }) {
  if (!gutter || !gutter.visible) return null;
  const { summary, failures, running, lastError, label, count } = gutter;
  const shown = failures.slice(0, 3);
  return (
    <div className="ide-test-bar" data-testid="ide-test-bar">
      <span className="muted">{label}</span>
      {summary ? (
        <>
          <span className="ok">✓ {summary.passed}</span>
          <span className="fail">✗ {summary.failed}</span>
          {summary.skipped ? <span className="muted">– {summary.skipped}</span> : null}
        </>
      ) : (
        <span className="muted">{tf(pluralPick(count, { one: '{n} test', other: '{n} tests' }), { n: count })}</span>
      )}
      <button type="button" className="ide-mini-action" disabled={running} onClick={gutter.runFile} title="Run every test in this file">
        {running ? 'Running…' : 'Run file'}
      </button>
      {gutter.canFix && shown.map((f) => (
        <button
          key={f.id}
          type="button"
          className="ide-mini-action accent"
          title={`Send the failure and test source to the agent\n\n${String(f.message || '').slice(0, 400)}`}
          onClick={() => gutter.fixFailure(f)}
        >
          {Icon ? <Icon name="Sparkles" size={11} /> : null} Fix Failing Test{failures.length > 1 ? `: ${f.name}` : ''}
        </button>
      ))}
      {failures.length > shown.length && <span className="muted">+{failures.length - shown.length} more</span>}
      {lastError && <span className="err" title={lastError}>{lastError}</span>}
    </div>
  );
}
