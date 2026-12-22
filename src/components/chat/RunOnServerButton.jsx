import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { PROFILE_OPTIONS, permissionSpec } from '../../utils/yourServer.js';
import '../../styles/your-server.css';

// Roadmap Phase 7: "Run on server". Beside the message box once a server is paired (Settings →
// Environments → Your server): the message goes to the server instead of running here, the chat
// shows it as running, and the result lands in this chat the next time the Mac is online.

const api = () => (typeof window !== 'undefined' ? window.autobot : null);
let pairedCache = { at: 0, paired: false };
const CMD_HINT = 'npm test, git status'; // a code-like hint, the same in every language

export function RunOnServerButton({ convId, inputRef, streaming }) {
  const a = api();
  const [paired, setPaired] = useState(pairedCache.paired);
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState('edit');
  const [commands, setCommands] = useState('');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const box = useRef(null);

  useEffect(() => {
    if (!a || !a.cloudStatus) return undefined;
    let live = true;
    if (Date.now() - pairedCache.at < 60_000) { setPaired(pairedCache.paired); return undefined; }
    // Only the saved state is needed here; status() also asks the server, which is fine once a minute.
    a.cloudStatus().then((s) => {
      pairedCache = { at: Date.now(), paired: Boolean(s && s.paired) };
      if (live) setPaired(pairedCache.paired);
    }).catch(() => {});
    return () => { live = false; };
  }, [convId, open]);

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  if (!a || !a.cloudSubmitTask || !paired) return null;

  const flash = (text, error = false) => { setNote({ text, error }); setTimeout(() => setNote(null), 6000); };

  const send = async () => {
    const el = inputRef && inputRef.current;
    const text = el ? String(el.value || '').trim() : '';
    if (!text) { flash('Type what the server should do first', true); return; }
    setBusy(true);
    try {
      const r = await a.cloudSubmitTask({ chatId: convId || '', prompt: text, cwd: folder.trim(), permissions: permissionSpec(profile, commands) });
      if (r && r.ok) {
        // Only the message that was sent: text typed meanwhile, or another chat's draft, stays (hunt 61).
        if (el && String(el.value || '').trim() === text) {
          const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
          if (setter && setter.set) setter.set.call(el, ''); else el.value = '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        setOpen(false);
        flash('Running on your server. You can close the lid.');
      } else flash((r && r.error) || 'The server did not take the task', true);
    } finally { setBusy(false); }
  };

  return (
    <div className="run-on-server" ref={box}>
      <button
        type="button"
        className={'run-on-server-btn' + (open ? ' on' : '')}
        data-testid="run-on-server"
        title="Run on your server: send this message to your Akron Server and close the lid"
        aria-label="Run on server"
        aria-expanded={open}
        disabled={streaming}
        onClick={() => setOpen(!open)}
      >
        <Icon name="Cloud" size={14} />
      </button>
      {note && <span className={'run-on-server-note' + (note.error ? ' error' : '')} role="status">{note.text}</span>}
      {open && (
        <div className="run-on-server-pop" role="dialog" aria-label="Run on server">
          <div className="run-on-server-title">Run this message on your server</div>
          <label>Allowed<select value={profile} onChange={(e) => setProfile(e.target.value)}>
            {PROFILE_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select></label>
          {(profile === 'build' || profile === 'full') && (
            <label>Allowed commands (optional, comma-separated)<input value={commands} onChange={(e) => setCommands(e.target.value)} placeholder={CMD_HINT} /></label>
          )}
          <label>Folder on the server (optional)<input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="my-project" /></label>
          <button type="button" className="btn-mini primary" disabled={busy} onClick={send}>Run on server</button>
        </div>
      )}
    </div>
  );
}

export default RunOnServerButton;
