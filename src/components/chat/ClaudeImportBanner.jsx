import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon.jsx';

// "Import your Claude Code conversations" on the empty chat, as Grok Build has
// it (owner, 2 Dec 2026). It appears only when Claude Code sessions on this
// computer are new or changed since the last import; one click brings them into
// Recents (electron/claude-import.js), where they continue like any chat.
const DISMISS_KEY = 'autobot:claudeImportDismissed';
const SEEN_KEY = 'autobot:claudeImportSeen'; // files already checked (some hold no conversation)
const loadSeen = () => { try { const v = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; } };

export function knownClaudeImports(convs) {
  const known = {};
  for (const c of Array.isArray(convs) ? convs : []) {
    const f = c && c.importedFrom;
    if (f && f.tool === 'claude-code' && c.id) known[c.id] = Number(f.mtimeMs) || 0;
  }
  return known;
}

export function ClaudeImportBanner({ convs, setNotice }) {
  const [seenTick, setSeenTick] = useState(0);
  const known = useMemo(() => ({ ...loadSeen(), ...knownClaudeImports(convs) }), [convs, seenTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const knownKey = useMemo(() => JSON.stringify(known), [known]);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState(() => { try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch (_) { return false; } });
  const api = typeof window !== 'undefined' ? window.autobot : null;

  useEffect(() => {
    let alive = true;
    if (!api || !api.claudeImportPending || dismissed) return undefined;
    api.claudeImportPending(known).then((r) => { if (alive && r && r.ok) setCount(Number(r.count) || 0); }).catch(() => {});
    return () => { alive = false; };
  }, [knownKey, dismissed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!api || !api.claudeImportRun || dismissed || count <= 0) return null;

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.claudeImportRun({ known });
      if (r && r.ok) {
        try { localStorage.setItem(SEEN_KEY, JSON.stringify({ ...loadSeen(), ...(r.seen || {}) })); } catch (_) {}
        setSeenTick((n) => n + 1);
        setNotice && setNotice(r.count ? `Imported ${r.count} Claude Code conversation${r.count === 1 ? '' : 's'}. ${r.count === 1 ? 'It is' : 'They are'} in Recents; open one to continue it.` : 'Nothing new to import from Claude Code.');
        setCount(0);
      } else {
        setNotice && setNotice('Could not import Claude Code conversations: ' + ((r && r.error) || 'unknown error'));
      }
    } finally { setBusy(false); }
  };
  const dismiss = () => { try { localStorage.setItem(DISMISS_KEY, '1'); } catch (_) {} setDismissed(true); };

  return (
    <div className="cc-import" role="region" aria-label="Import Claude Code conversations" data-testid="cc-import-banner">
      <span className="cc-import-ico" aria-hidden="true"><Icon name="ArrowDownCircle" size={16} /></span>
      <div className="cc-import-text">
        <div className="cc-import-title">Import your Claude Code conversations</div>
        <div className="cc-import-sub">{count} session{count === 1 ? '' : 's'} on this computer. Bring {count === 1 ? 'it' : 'them'} into Recents and continue in Akron.</div>
      </div>
      <button type="button" className="btn-mini cc-import-go" data-testid="cc-import-go" disabled={busy} onClick={run}>{busy ? 'Importing…' : 'Import'}</button>
      <button type="button" className="cc-import-x" title="Hide" aria-label="Hide" onClick={dismiss}><Icon name="X" size={12} /></button>
    </div>
  );
}
