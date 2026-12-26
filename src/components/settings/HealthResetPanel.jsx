import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { extractPersistedSettings } from '../../utils/settingsPersistence.js';
import { fmtDateTime } from '../../utils/intl.js';
import {
  computeReset, applyRestoredSettings, hasResettableKeys, designPrefsFrom, prettyValue,
  NEVER_RESET_TEXT, SETTING_MIRRORS,
} from '../../utils/settingsReset.js';
import { archiveMessages } from '../../utils/chatArchive.js';
import { DEFAULT_APPEARANCE_SETTINGS, UI_DESIGN_PREFS_KEY } from './ExtendedSettingsPanels.jsx';

/**
 * Health & Reset (Settings → General, plus a reset row under every section):
 *   - DoctorPanel: Akron Doctor diagnostics with per-check Fix and "Fix all".
 *   - ResetAllCard: reset every setting, restore one of the last five backups.
 *   - ResetSectionFooter: "Reset this section to defaults" for the open section.
 * Main-process side: electron/self-heal.js and electron/settings-reset.js.
 */

const LS_QUOTA_BYTES = 50 * 1024 * 1024; // Electron 33 measured: ~50M characters per origin (counted per character, any script)
const api = () => (typeof window !== 'undefined' ? window.autobot : null);

function fmtWhen(ts) {
  if (!ts) return '';
  try { return fmtDateTime(ts); } catch (_) { return ''; }
}
const REASONS = { 'before-restore': 'before a restore', 'reset-all': 'before “Reset all settings”', manual: 'manual backup' };
function reasonText(b) {
  if (b.reason === 'reset-section') return 'before resetting ' + (b.section || 'a section');
  return REASONS[b.reason] || b.reason || 'backup';
}

/** Keep the copies some settings hold outside React in step with a reset / restore. */
function syncMirrors(next, changedKeys) {
  try {
    for (const k of changedKeys) {
      const lsKey = SETTING_MIRRORS[k];
      if (!lsKey) continue;
      const v = next[k];
      if (v === undefined) localStorage.removeItem(lsKey);
      else localStorage.setItem(lsKey, k === 'statusLabels' ? (v === false ? '0' : '1') : String(v));
      if (k === 'codeTheme') document.documentElement.setAttribute('data-code-theme', v || 'akron');
    }
    localStorage.setItem(UI_DESIGN_PREFS_KEY, JSON.stringify(designPrefsFrom(next, { defaultAppearance: DEFAULT_APPEARANCE_SETTINGS })));
  } catch (_) { /* storage unavailable: React state is still the source of truth */ }
  if (changedKeys.includes('preventSleep')) {
    try { const a = api(); if (a && a.setPreventSleep) a.setPreventSleep(!!next.preventSleep); } catch (_) {}
  }
}

function useResetFlow({ settings, setSettings, features, saveFeat, setNotice }) {
  const [plan, setPlan] = useState(null); // { scope, label, changes, nextSettings, featureKeys, settingKeys }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const open = useCallback(async (scope, label) => {
    setError('');
    let featureDefaults = {};
    try { const d = await api().settingsDefaults(); featureDefaults = (d && d.features) || {}; } catch (_) {}
    const res = computeReset(scope, { settings, features }, { featureDefaults, defaultAppearance: DEFAULT_APPEARANCE_SETTINGS });
    setPlan({ scope, label, ...res });
  }, [settings, features]);

  const confirm = useCallback(async () => {
    if (!plan) return;
    const a = api();
    setBusy(true);
    setError('');
    try {
      if (!a || !a.settingsBackupCreate) throw new Error('Backups are not available in this window, so nothing was reset.');
      const backup = await a.settingsBackupCreate({
        reason: plan.scope === 'all' ? 'reset-all' : 'reset-section',
        section: plan.scope === 'all' ? '' : plan.label,
        settings: extractPersistedSettings(settings),
        features,
      });
      if (!backup || !backup.ok) throw new Error('Could not write a backup first (' + ((backup && backup.error) || 'unknown error') + '), so nothing was reset.');
      try { window.dispatchEvent(new Event('akron:settings-backup')); } catch (_) {}
      if (plan.featureKeys.length) {
        const fr = await a.settingsResetFeatures({ keys: plan.featureKeys });
        // Hunt 61: "no" in the native question (or a failed write) stops here; the rest was reset and the
        // notice said "reset to defaults" while the switches kept their values.
        if (!fr || !fr.ok) throw new Error((fr && fr.error) || 'Could not save the settings.');
        if (fr.features) saveFeat(fr.features);
      }
      if (plan.settingKeys.length) {
        setSettings(plan.nextSettings);
        syncMirrors(plan.nextSettings, plan.settingKeys);
      }
      if (setNotice) setNotice((plan.scope === 'all' ? 'All settings' : plan.label) + ' reset to defaults. A backup was saved; restore it from Settings → General.');
      setPlan(null);
    } catch (e) {
      setError(String((e && e.message) || e));
    } finally {
      setBusy(false);
    }
  }, [plan, settings, features, saveFeat, setSettings, setNotice]);

  return { plan, busy, error, open, confirm, cancel: () => { setPlan(null); setError(''); } };
}

function ResetConfirmDialog({ flow }) {
  const { plan, busy, error, confirm, cancel } = flow;
  if (!plan) return null;
  const n = plan.changes.length;
  return (
    <div className="modal-overlay health-overlay" role="dialog" aria-modal="true" aria-label="Reset settings" onClick={(e) => { if (e.target === e.currentTarget && !busy) cancel(); }}>
      <div className="modal health-dialog" data-testid="reset-confirm-dialog">
        <h2>{plan.scope === 'all' ? 'Reset all settings?' : 'Reset “' + plan.label + '” to defaults?'}</h2>
        {n === 0 ? (
          <p className="muted">Everything here is already at its default. Nothing will change.</p>
        ) : (
          <>
            <p className="muted" style={{ margin: '0 0 10px' }}>{n} setting{n === 1 ? '' : 's'} will change. Your current settings are backed up first, so you can restore them.</p>
            <ul className="health-changes">
              {plan.changes.map((c) => (
                <li key={c.store + ':' + c.key}>
                  <span className="health-change-key">{c.label}</span>
                  <span className="health-change-val"><s>{c.from && typeof c.from === 'object' ? 'custom' : prettyValue(c.from)}</s> → <b>{c.to && typeof c.to === 'object' ? 'defaults' : prettyValue(c.to)}</b></span>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="health-never"><Icon name="LockShield" size={12} /> {NEVER_RESET_TEXT}</p>
        {error && <p className="health-error">{error}</p>}
        <div className="modal-actions">
          <button type="button" onClick={cancel} disabled={busy}>Cancel</button>
          <button type="button" className="primary" onClick={confirm} disabled={busy || n === 0}>{busy ? 'Resetting…' : 'Back up & reset'}</button>
        </div>
      </div>
    </div>
  );
}

/** One row at the bottom of every Settings section. */
export function ResetSectionFooter({ section, label, settings, setSettings, features, saveFeat, setNotice }) {
  const flow = useResetFlow({ settings, setSettings, features, saveFeat, setNotice });
  const can = hasResettableKeys(section);
  return (
    <div className="health-reset-row" data-testid="reset-section-footer">
      <div>
        <strong>Reset this section to defaults</strong>
        <p className="muted">
          {can
            ? 'Puts the preferences in “' + label + '” back to their factory values. You see every change first, and a backup is saved.'
            : 'This section holds accounts, keys or your own content rather than preferences, and Reset never changes those.'}
        </p>
      </div>
      <button type="button" className="btn-mini" disabled={!can} onClick={() => flow.open(section, label)}>
        <Icon name="ArrowCounterClockwise" size={12} /> Reset section
      </button>
      <ResetConfirmDialog flow={flow} />
    </div>
  );
}

/** Settings → General: reset everything, restore a previous backup. */
export function ResetAllCard({ settings, setSettings, features, saveFeat, setNotice }) {
  const flow = useResetFlow({ settings, setSettings, features, saveFeat, setNotice });
  const [backups, setBackups] = useState([]);
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState('');
  const refresh = useCallback(async () => {
    try { const l = await api().settingsBackupList(); setBackups(Array.isArray(l) ? l : []); } catch (_) { setBackups([]); }
  }, []);
  useEffect(() => { refresh(); }, [refresh, flow.plan]);
  useEffect(() => {
    // A section reset elsewhere on the page also writes a backup.
    window.addEventListener('akron:settings-backup', refresh);
    return () => window.removeEventListener('akron:settings-backup', refresh);
  }, [refresh]);

  const restore = async (b) => {
    setBusyId(b.id);
    try {
      const res = await api().settingsBackupRestore({ id: b.id, current: { settings: extractPersistedSettings(settings), features } });
      if (!res || !res.ok) throw new Error((res && res.error) || 'Restore failed');
      const next = applyRestoredSettings(settings, res.settings);
      setSettings(next);
      syncMirrors(next, Object.keys(SETTING_MIRRORS).concat('preventSleep'));
      if (res.features) saveFeat(res.features);
      if (setNotice) setNotice('Settings from ' + fmtWhen(b.createdAt) + ' restored. The settings you had a moment ago were backed up too.');
    } catch (e) {
      if (setNotice) setNotice('Could not restore: ' + String((e && e.message) || e));
    } finally {
      setBusyId('');
      refresh();
    }
  };

  return (
    <div className="settings-card" data-testid="reset-all-card">
      <h3><Icon name="ArrowCounterClockwise" size={14} /> Reset settings</h3>
      <p className="muted" style={{ margin: '0 0 12px' }}>
        Tweaked too much? Put every preference back to its default, or reset one section from the bottom of that section. A backup is taken before every reset and the last five are kept.
      </p>
      <div className="health-actions">
        <button type="button" className="btn-mini" onClick={() => flow.open('all', 'All settings')}><Icon name="ArrowCounterClockwise" size={12} /> Reset all settings</button>
        <button type="button" className="btn-mini" onClick={() => { setOpen((v) => !v); refresh(); }}>
          <Icon name="History" size={12} /> Restore previous settings{backups.length ? ' (' + backups.length + ')' : ''}
        </button>
      </div>
      {open && backups.length === 0 && <p className="muted" style={{ margin: '12px 0 0' }}>No backups yet. One is saved automatically before every reset.</p>}
      {open && backups.length > 0 && (
        <ul className="health-backups">
          {backups.map((b) => (
            <li key={b.id}>
              <span><b>{fmtWhen(b.createdAt)}</b> <span className="muted">· {reasonText(b)}</span></span>
              <button type="button" className="btn-mini" disabled={!!busyId} onClick={() => restore(b)}>{busyId === b.id ? 'Restoring…' : 'Restore'}</button>
            </li>
          ))}
        </ul>
      )}
      <p className="health-never"><Icon name="LockShield" size={12} /> {NEVER_RESET_TEXT}</p>
      <ResetConfirmDialog flow={flow} />
    </div>
  );
}

/** How full app storage is, and how many chats keep compacted history in it. */
function measureStorage(convs) {
  let chars = 0;
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      chars += (k ? k.length : 0) + ((localStorage.getItem(k) || '').length);
    }
  } catch (_) { return null; }
  const archivableChats = (Array.isArray(convs) ? convs : []).filter((c) => c && Array.isArray(c.archivedMessages) && c.archivedMessages.length).length;
  return { usage: chars, quota: LS_QUOTA_BYTES, archivableChats };
}

const STATUS_ICON = { ok: 'CheckCircle', warn: 'Warning', fail: 'Warning' };
const STATUS_WORD = { ok: 'OK', warn: 'Attention', fail: 'Problem' };

/** Akron Doctor: diagnostics list with Fix buttons. */
export function DoctorPanel({ convs = [], setConvs = null, setNotice }) {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState('');
  const [auto, setAuto] = useState(null);
  const [err, setErr] = useState('');
  const ref = useRef(null);

  const run = useCallback(async (fix, ids) => {
    const a = api();
    if (!a || !a.doctorRun) { setErr('Diagnostics need the desktop app.'); return null; }
    setBusy(fix && fix !== 'none' ? fix : 'run');
    setErr('');
    try {
      const res = await a.doctorRun({ fix: fix || 'none', ids: ids || null, storage: measureStorage(convs) });
      if (res && res.error) setErr(res.error);
      if (res && Array.isArray(res.results)) {
        setReport((prev) => {
          if (!ids || !prev) return res;
          const byId = new Map(res.results.map((r) => [r.id, r]));
          const results = prev.results.map((r) => byId.get(r.id) || r);
          return { ...prev, results, problems: results.filter((r) => r.status !== 'ok').length, ok: results.every((r) => r.status === 'ok') };
        });
      }
      return res;
    } catch (e) {
      setErr(String((e && e.message) || e));
      return null;
    } finally {
      setBusy('');
    }
  }, [convs]);

  useEffect(() => {
    let alive = true;
    const a = api();
    if (a && a.doctorStatus) a.doctorStatus().then((s) => { if (alive && s && s.lastFixed) setAuto(s.lastFixed); }).catch(() => {});
    // Opened from the account menu ("Diagnose & repair"): scroll here and run.
    let wanted = false;
    try { wanted = sessionStorage.getItem('akron:openDoctor') === '1'; if (wanted) sessionStorage.removeItem('akron:openDoctor'); } catch (_) {}
    if (wanted) {
      // The settings window lays out after this panel mounts, so scroll once it has (an immediate call lands at the top).
      const toPanel = () => { try { if (ref.current && ref.current.scrollIntoView) ref.current.scrollIntoView({ block: 'start' }); } catch (_) {} };
      toPanel(); setTimeout(toPanel, 120); setTimeout(toPanel, 400);
      run('none');
    }
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open
  }, []);

  // The one repair that lives in the window: move compacted history to the disk archive.
  const archiveChats = async () => {
    setBusy('chat-storage');
    let moved = 0;
    try {
      for (const c of (Array.isArray(convs) ? convs : [])) {
        if (!c || !c.id || !Array.isArray(c.archivedMessages) || !c.archivedMessages.length) continue;
        // eslint-disable-next-line no-await-in-loop
        const ok = await archiveMessages(c.id, c.archivedMessages);
        if (!ok) continue; // only drop the in-app copy once it is safely on disk
        moved += 1;
        const n = c.archivedMessages.length;
        if (setConvs) setConvs((cs) => cs.map((x) => (x.id === c.id ? { ...x, archivedMessages: [], archivedCount: Math.max(x.archivedCount || 0, n) } : x)));
      }
      if (setNotice) setNotice(moved ? 'Moved the compacted history of ' + moved + ' chat' + (moved === 1 ? '' : 's') + ' to the on-disk archive. Nothing was deleted.' : 'Nothing could be moved to the archive.');
    } finally {
      setBusy('');
      setTimeout(() => run('none', ['chat-storage']), 400);
    }
  };

  const fixOne = (r) => (r.rendererFix === 'archive-chats' && setConvs ? archiveChats() : run(r.id, [r.id]));
  const results = (report && report.results) || [];
  const problems = results.filter((r) => r.status !== 'ok');
  const fixable = problems.filter((r) => !r.manual && !r.rendererFix);
  const fixedNow = results.filter((r) => r.fixed);

  return (
    <div className="settings-card" data-testid="doctor-panel" ref={ref}>
      <h3><Icon name="Activity" size={14} /> Akron Doctor</h3>
      <p className="muted" style={{ margin: '0 0 12px' }}>
        Checks the things that most often break Akron Code on this computer and repairs what it safely can. Safe repairs also run on their own at startup and after an environment error. Doctor never touches your projects, chats, keys or sign-ins, and backs up any file before changing it.
      </p>
      <div className="health-actions">
        <button type="button" className="btn-mini primary" disabled={!!busy} onClick={() => run('none')}>
          <Icon name="ShieldSearch" size={12} /> {busy === 'run' ? 'Checking…' : 'Run diagnostics'}
        </button>
        <button type="button" className="btn-mini" disabled={!!busy || !fixable.length} onClick={() => run('all')}>
          <Icon name="Check" size={12} /> {busy === 'all' ? 'Fixing…' : 'Fix all' + (fixable.length ? ' (' + fixable.length + ')' : '')}
        </button>
        {report && <span className={'health-summary ' + (problems.length ? 'warn' : 'ok')}>{problems.length ? problems.length + ' of ' + results.length + ' need attention' : 'All ' + results.length + ' checks passed'}</span>}
      </div>
      {err && <p className="health-error">{err}</p>}
      {auto && auto.items && auto.items.length > 0 && !fixedNow.length && (
        <div className="health-auto-note" data-testid="doctor-auto-note">
          <Icon name="CheckCircle" size={12} /> Fixed automatically {fmtWhen(auto.at)}: {auto.items.map((i) => i.title).join(', ')}.
        </div>
      )}
      {fixedNow.length > 0 && (
        <div className="health-auto-note"><Icon name="CheckCircle" size={12} /> Fixed just now: {fixedNow.map((r) => r.title).join(', ')}.</div>
      )}
      {results.length > 0 && (
        <ul className="health-checks">
          {results.map((r) => (
            <li key={r.id} className={'health-check ' + r.status} data-check={r.id}>
              <div className="health-check-head">
                <span className={'health-badge ' + r.status}><Icon name={STATUS_ICON[r.status] || 'Info'} size={12} /> {STATUS_WORD[r.status] || r.status}</span>
                <strong>{r.title}</strong>
                {r.status !== 'ok' && (
                  <button type="button" className="btn-mini" disabled={!!busy} onClick={() => fixOne(r)}>
                    {busy === r.id ? 'Working…' : (r.action || 'Fix')}
                  </button>
                )}
              </div>
              <p className="health-check-detail">{r.detail}</p>
              {r.fixTried && r.fixDetail && <p className="health-check-detail muted">{r.fixed ? 'Fixed: ' : 'Tried: '}{r.fixDetail}</p>}
              {r.hint && r.status !== 'ok' && <pre className="health-hint">{r.hint}</pre>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
