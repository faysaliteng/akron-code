// Orchestrator & Swarm → "Pick best models (live test)".
// Backend: electron/model-autopick.js via window.autobot.orchestratorAutoPick.
import React, { useEffect, useState } from 'react';
import { Icon, ModelLogo } from '../Icon.jsx';
import { runNoticeAction } from '../../utils/settingsFocus.js';
import { fmtNumber } from '../../utils/intl.js';
import { tr as tf, tfCount } from '../../utils/r1-i18n.js';

const PRESETS = [
  ['quality', 'Best quality'],
  ['balanced', 'Balanced'],
  ['fast', 'Fastest'],
  ['free', 'Free only'],
];
const api = () => (typeof window !== 'undefined' && window.autobot) || {};
// "oauth|claude:me" -> "claude"; "https://api.deepseek.com/v1|…" -> "deepseek"; local -> "local".
const accountLabel = (a) => {
  const s = String(a || '');
  if (s.startsWith('oauth|')) return s.slice(6).split(':')[0] || 'subscription';
  try {
    const host = new URL(s.split('|')[0]).hostname;
    if (/^(localhost|127\.0\.0\.1)$/.test(host)) return 'local';
    const parts = host.split('.');
    return parts.length >= 2 ? parts[parts.length - 2] : host;
  } catch (_) { return 'local'; }
};

export function AutoPickCard({ orchestrator, saveOrch, onApplied, setNotice }) {
  const [preset, setPreset] = useState('balanced');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rules, setRules] = useState(null);
  const [rulesSaved, setRulesSaved] = useState('');

  const loadRules = async () => {
    if (!api().pickerRules) return;
    const r = await api().pickerRules('get').catch(() => null);
    if (r && r.ok) setRules(r);
  };
  const saveRules = async (reset = false) => {
    if (!api().pickerRules) return;
    const r = await api().pickerRules(reset ? 'reset' : 'set', reset ? {} : { text: rules ? rules.text : '' }).catch((e) => ({ ok: false, error: (e && e.message) || String(e) }));
    if (r && r.ok) { setRules(r); setRulesSaved(reset ? 'Restored the default instructions.' : 'Saved. The next Test & pick uses them.'); }
    else setRulesSaved(r && r.error ? tf('Not saved: {error}', { error: r.error }) : 'Not saved.'); // hunt 61: a failed save showed nothing
  };

  useEffect(() => {
    if (!busy || !api().onAutopickProgress) return undefined;
    return api().onAutopickProgress((evt) => setProgress(evt));
  }, [busy]);

  const run = async () => {
    if (!api().orchestratorAutoPick) { setError('Available in the desktop app.'); return; }
    setBusy(true); setError(''); setResult(null); setProgress(null);
    try {
      const r = await api().orchestratorAutoPick({ preset, orchestrator });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Live test failed');
      setResult(r);
    } catch (e) {
      setError(String((e && e.message) || e));
    } finally {
      setBusy(false);
    }
  };
  const apply = () => {
    if (!result || !result.next) return;
    saveOrch(result.next);
    if (onApplied) onApplied(result.next);
    if (setNotice) setNotice(tfCount(result.live, { one: 'Applied: {n} live model, supervisor {model} ({by}).', other: 'Applied: {n} live models, supervisor {model} ({by}).' }, { model: (result.results.find((x) => x.supervisor) || {}).model || '—', by: result.by }));
    setResult(null);
  };

  const rows = result ? result.results.slice().sort((a, b) => (b.ok - a.ok) || ({ critical: 0, heavy: 1, small: 2 }[a.tier] ?? 3) - ({ critical: 0, heavy: 1, small: 2 }[b.tier] ?? 3) || a.ms - b.ms) : [];

  return (
    <div className="settings-card autopick-card" data-testid="autopick-card">
      <h3><Icon name="Sparkles" size={14} /> Pick best models (live test)</h3>
      <p className="muted" style={{ margin: '0 0 10px' }}>
        Sends a one-word request to the strongest models of each account right now, then picks the supervisor and the small / heavy / critical tiers from the ones that answered, spread across accounts. On Pro, Akron ranks them through akroncode.dev (no key needed); with your own DeepSeek key, DeepSeek V4.1 ranks them directly; on other plans with no key, Akron&apos;s built-in ranking is used. Nothing changes until you press Apply.
      </p>
      <div className="autopick-bar">
        <div className="autopick-presets" role="radiogroup" aria-label="Preset">
          {PRESETS.map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={preset === id} className={'autopick-preset' + (preset === id ? ' on' : '')} disabled={busy} onClick={() => setPreset(id)}>{label}</button>
          ))}
        </div>
        <button type="button" className="btn-mini primary" disabled={busy} onClick={run} data-testid="autopick-run">
          <Icon name="Refresh" size={12} /> {busy ? `Testing${progress ? ` ${progress.done}/${progress.total}` : '…'}` : 'Test & pick'}
        </button>
      </div>
      <div className="autopick-rules">
        <button type="button" className="storage-details-btn" aria-expanded={rulesOpen} onClick={() => { setRulesOpen((v) => !v); if (!rules) loadRules(); }}>
          <Icon name={rulesOpen ? 'CaretDown' : 'CaretRight'} size={11} /> Edit picker instructions <span className="muted">(PICKER.md)</span>
        </button>
        {rulesOpen && rules && (
          <div className="autopick-rules-body">
            <p className="muted" style={{ margin: '4px 0 6px', fontSize: 12 }}>
              The ranking reads this file on every Test &amp; pick (through akroncode.dev, only its first 2,000 characters). The rules under “How the team is built” are always enforced in code; add your own under “Your preferences”. Saved at {rules.file}.
            </p>
            <textarea className="autopick-rules-text" spellCheck={false} value={rules.text} onChange={(e) => { setRules({ ...rules, text: e.target.value }); setRulesSaved(''); }} rows={12} aria-label="Picker instructions" />
            <div className="autopick-actions">
              {rulesSaved && <span className="muted" style={{ fontSize: 12, marginInlineEnd: 'auto' }}>{rulesSaved}</span>}
              <button type="button" className="btn-mini" onClick={() => saveRules(true)}>Reset to default</button>
              <button type="button" className="btn-mini primary" onClick={() => saveRules(false)}>Save</button>
            </div>
          </div>
        )}
      </div>
      {busy && progress && (
        <div className="autopick-progress" aria-live="polite">
          <span style={{ width: `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%` }} />
        </div>
      )}
      {error && <p className="autopick-error">{error}</p>}
      {result && (
        <>
          <div className="autopick-summary">
            <b>{result.live}</b> of {result.tested} answered · ranked by {result.by}
            {result.note && <span className="autopick-note"> · {result.note}</span>}
            {result.needsKey && (
              <button type="button" className="btn-mini" style={{ marginInlineStart: 8 }} data-testid="autopick-add-key" onClick={() => runNoticeAction({ label: 'Add a key', section: 'orchestrator', focus: 'deepseek-router' })}>
                Add a key
              </button>
            )}
          </div>
          <div className="autopick-table" role="table">
            {rows.map((x) => (
              <div key={x.key} className={'autopick-row' + (x.ok ? '' : ' dead')} role="row">
                <span className="autopick-model" role="cell" title={x.model}>
                  <ModelLogo model={x.model} provider={x.provider} size={14} />
                  <span>{x.model}</span>
                  {x.supervisor && <span className="autopick-sup" title="Supervisor">★ supervisor</span>}
                </span>
                <span className="autopick-acc" role="cell">{accountLabel(x.account)}</span>
                <span className="autopick-ms" role="cell">{x.ok ? tf('{s} s', { s: fmtNumber(x.ms / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) : '—'}</span>
                <span role="cell">{x.ok ? <span className={'autopick-tier ' + x.tier}>{x.tier}</span> : <span className="autopick-why" title={x.error}>{x.error || 'failed'}</span>}</span>
              </div>
            ))}
          </div>
          <div className="autopick-actions">
            <button type="button" className="btn-mini" onClick={() => setResult(null)}>Cancel</button>
            <button type="button" className="btn-mini primary" onClick={apply} disabled={!result.live} data-testid="autopick-apply">Apply</button>
          </div>
        </>
      )}
    </div>
  );
}

export default AutoPickCard;
