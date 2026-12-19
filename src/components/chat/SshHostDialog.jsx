import React, { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../Icon.jsx';
import '../../styles/ssh-vm.css';

const EMPTY = { name: '', host: '', port: 22, username: '', authMethod: 'agent', identityFile: '' };

const LIMITS = [
  'Files, search, git, agent tools (bash, read/write/edit, grep, glob) and new terminal tabs run on the host while it is selected.',
  'File read/write and this folder browser use SFTP. The file tree, search and git use python3 and git on the host; without python3 the tree is shallower (3 levels) and search is unavailable.',
  'Language servers, the debugger, notebooks, browser tools and computer use still run on this computer.',
  'Auth is ssh-agent or a private-key file. Passwords and passphrases are never saved; load a passphrase-protected key with ssh-add.',
];

/**
 * "Add SSH / VPS Host…" — form, host-key confirmation, remote folder browser.
 * initialHost: a saved/ssh-config host to connect to (skips the form).
 */
export function SshHostDialog({ open, initialHost, onClose, onSwitchEnvironment, refreshEnvState }) {
  const [step, setStep] = useState('form'); // form | connecting | hostkey | browse
  const [draft, setDraft] = useState(EMPTY);
  const [errors, setErrors] = useState([]);
  const [hostKey, setHostKey] = useState(null);
  const [hostKeyCode, setHostKeyCode] = useState('');
  const [hostId, setHostId] = useState('');
  const [listing, setListing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState('');

  const api = typeof window !== 'undefined' ? window.autobot : null;
  // Hunt 59 (r1, item 15): every open and every close starts a new run. A connect or folder read that
  // finishes after Cancel (or after the dialog was opened again) sees another run and stops: it saves
  // no host and moves no step.
  const runRef = useRef(0);
  const close = () => { runRef.current += 1; onClose(); };

  const browse = useCallback(async (id, dir) => {
    const run = runRef.current;
    setBusy(true);
    try {
      const r = await api.sshListDir({ id, path: dir || '~', includeFiles: true });
      if (runRef.current !== run) return;
      if (r && r.ok) { setListing(r); setErrors([]); }
      else setErrors([(r && r.error) || 'Could not list the folder.']);
    } catch (e) {
      if (runRef.current === run) setErrors([String((e && e.message) || e)]);
    } finally { if (runRef.current === run) setBusy(false); }
  }, [api]);

  const connect = useCallback(async (target) => {
    if (!api) return;
    const run = runRef.current;
    setStep('connecting');
    setErrors([]);
    setInfo('');
    let r;
    try { r = await api.envTestSsh(target); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (runRef.current !== run) return;
    if (r && (r.code === 'HOST_KEY_UNKNOWN' || r.code === 'HOST_KEY_MISMATCH' || r.code === 'HOST_KEY_REVOKED')) {
      setHostKey(r.hostKey || null);
      setHostKeyCode(r.code);
      setErrors(r.code === 'HOST_KEY_UNKNOWN' ? [] : [r.error]);
      setStep('hostkey');
      return;
    }
    if (!r || !r.ok) {
      setErrors([(r && r.error) || 'Connection failed.']);
      setStep(typeof target === 'string' ? 'hostkey' : 'form');
      if (typeof target === 'string') setHostKeyCode('');
      return;
    }
    let id = typeof target === 'string' ? target : '';
    if (!id) {
      const saved = await api.envSaveSsh({ ...target, remoteCwd: '' }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      if (runRef.current !== run) return;
      if (!saved || !saved.ok) { setErrors([(saved && saved.error) || 'Could not save the host.']); setStep('form'); return; }
      id = saved.profile.id;
      if (refreshEnvState) refreshEnvState();
    }
    setHostId(id);
    setInfo(`Connected in ${r.latencyMs} ms · ${r.uname || ''}${r.python3 === false ? ' · no python3 on host (limited file tree, no search)' : ''}`);
    setStep('browse');
    await browse(id, (initialHost && initialHost.remoteCwd) || r.remoteCwd || '~');
  }, [api, browse, initialHost, refreshEnvState]);

  useEffect(() => {
    runRef.current += 1;
    if (!open) return;
    setErrors([]); setHostKey(null); setHostKeyCode(''); setListing(null); setInfo(''); setHostId('');
    if (initialHost && initialHost.id) {
      setDraft({ ...EMPTY, ...initialHost });
      connect(initialHost.id);
    } else {
      setDraft(EMPTY);
      setStep('form');
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const submit = async (e) => {
    e && e.preventDefault();
    const run = runRef.current;
    const v = await api.sshValidateHost(draft).catch((err) => ({ ok: false, errors: [String((err && err.message) || err)] }));
    if (runRef.current !== run) return;
    if (!v || !v.ok) { setErrors((v && v.errors) || ['Invalid host.']); return; }
    await connect(v.profile);
  };

  const trust = async () => {
    const run = runRef.current;
    setBusy(true);
    try {
      const r = await api.sshTrustHostKey(hostKey).catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
      if (runRef.current !== run) return;
      if (!r || !r.ok) { setErrors([(r && r.error) || 'Could not save the host key.']); return; }
    } finally { setBusy(false); }
    if (runRef.current !== run) return;
    await connect(initialHost && initialHost.id ? initialHost.id : { ...draft, port: Number(draft.port) || 22 });
  };

  const openFolder = async (dir) => {
    if (!hostId || !dir) return;
    await onSwitchEnvironment({ kind: 'ssh', id: hostId, cwd: dir });
    close();
  };

  const set = (k) => (e) => setDraft({ ...draft, [k]: k === 'port' ? e.target.value.replace(/[^0-9]/g, '') : e.target.value });

  return createPortal((
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="modal ssh-dialog" role="dialog" aria-modal="true" aria-label="SSH / VPS host" data-testid="ssh-host-dialog">
        <h2>{initialHost && initialHost.id ? `Connect to ${initialHost.name || initialHost.host}` : 'Add SSH / VPS Host'}</h2>

        {step === 'form' && (
          <form onSubmit={submit}>
            <div className="row">
              <label>Host<input value={draft.host} onChange={set('host')} placeholder="vps.example.com or 203.0.113.7" autoFocus /></label>
              <label style={{ maxWidth: 110 }}>Port<input value={draft.port} onChange={set('port')} inputMode="numeric" /></label>
            </div>
            <div className="row">
              <label>User<input value={draft.username} onChange={set('username')} placeholder="ubuntu" /></label>
              <label>Name (optional)<input value={draft.name} onChange={set('name')} placeholder="my-vps" /></label>
            </div>
            <div className="ssh-auth">
              <label className="check"><input type="radio" name="ssh-auth" checked={draft.authMethod === 'agent'} onChange={() => setDraft({ ...draft, authMethod: 'agent' })} /> ssh-agent</label>
              <label className="check"><input type="radio" name="ssh-auth" checked={draft.authMethod === 'key'} onChange={() => setDraft({ ...draft, authMethod: 'key' })} /> Private-key file</label>
            </div>
            {draft.authMethod === 'key' && (
              <label>Private-key path (only the path is saved)<input value={draft.identityFile} onChange={set('identityFile')} placeholder="~/.ssh/id_ed25519" /></label>
            )}
            <p className="ssh-note"><Icon name="LockShield" size={12} /> No password field: passwords are never stored. Host keys are checked against ~/.ssh/known_hosts.</p>
            {errors.length > 0 && <div className="ssh-err">{errors.map((x) => <div key={x}>{x}</div>)}</div>}
            <div className="modal-actions">
              <button type="button" onClick={close}>Cancel</button>
              <button type="submit" className="primary" disabled={!draft.host.trim() || !draft.username.trim()}>Connect</button>
            </div>
          </form>
        )}

        {step === 'connecting' && (
          <>
            <p className="ssh-note"><Icon name="Spinner" size={13} className="spin" /> Connecting…</p>
            <div className="modal-actions"><button type="button" onClick={close} data-testid="ssh-connect-cancel">Cancel</button></div>
          </>
        )}

        {step === 'hostkey' && (
          <div data-testid="ssh-hostkey">
            {hostKeyCode === 'HOST_KEY_UNKNOWN' && hostKey && (
              <>
                <p>This host is not in your known_hosts file. Check the fingerprint with the server's owner (on the server: <code>ssh-keygen -lf /etc/ssh/ssh_host_{String(hostKey.keyType || '').replace(/^ssh-|-sha2-nistp\d+$/g, '')}_key.pub</code>) before you trust it.</p>
                <div className="ssh-fp">
                  <div><span className="muted">Host</span> {hostKey.port === 22 ? hostKey.host : `[${hostKey.host}]:${hostKey.port}`}</div>
                  <div><span className="muted">Key type</span> {hostKey.keyType}</div>
                  <div><span className="muted">Fingerprint</span> <code>{hostKey.fingerprint}</code></div>
                  {Array.isArray(hostKey.knownTypes) && hostKey.knownTypes.length > 0 && (
                    <div className="ssh-warn">known_hosts already has a {hostKey.knownTypes.join(', ')} key for this host, but not this {hostKey.keyType} key.</div>
                  )}
                </div>
                <div className="modal-actions">
                  <button type="button" onClick={close}>Cancel</button>
                  <button type="button" className="primary" disabled={busy} onClick={trust} data-testid="ssh-trust">Trust this key and connect</button>
                </div>
              </>
            )}
            {hostKeyCode !== 'HOST_KEY_UNKNOWN' && (
              <>
                <div className="ssh-err">{errors.map((x) => <div key={x}>{x}</div>)}</div>
                <div className="modal-actions"><button type="button" onClick={close}>Close</button></div>
              </>
            )}
          </div>
        )}

        {step === 'browse' && (
          <div data-testid="ssh-browse">
            {info && <p className="ssh-note">{info}</p>}
            <div className="ssh-pathbar">
              <button type="button" className="btn-mini" disabled={busy || !listing || !listing.parent} onClick={() => browse(hostId, listing.parent)} title="Up one folder"><Icon name="ArrowUp" size={12} /></button>
              <button type="button" className="btn-mini" disabled={busy || !listing} onClick={() => browse(hostId, listing.home || '~')} title="Home folder"><Icon name="Home" size={12} /></button>
              <code className="ssh-path">{listing ? listing.path : '…'}</code>
            </div>
            <div className="ssh-list">
              {listing && listing.entries.length === 0 && <div className="muted ssh-row">Empty folder</div>}
              {listing && listing.entries.map((en) => (
                <button key={en.path} type="button" className={'ssh-row' + (en.isDir ? '' : ' file')} disabled={!en.isDir || busy}
                  onClick={() => en.isDir && browse(hostId, en.path)}>
                  <Icon name={en.isDir ? 'Folder' : 'File'} size={13} /> <span>{en.name}{en.isLink ? ' ↪' : ''}</span>
                </button>
              ))}
              {listing && listing.truncated && <div className="muted ssh-row">List cut at 2000 entries</div>}
            </div>
            {errors.length > 0 && <div className="ssh-err">{errors.map((x) => <div key={x}>{x}</div>)}</div>}
            <details className="ssh-limits"><summary>What runs on the remote host</summary><ul>{LIMITS.map((l) => <li key={l}>{l}</li>)}</ul></details>
            <div className="modal-actions">
              <button type="button" onClick={close}>Cancel</button>
              <button type="button" className="primary" disabled={busy || !listing} onClick={() => openFolder(listing.path)} data-testid="ssh-use-folder">Open this folder</button>
            </div>
          </div>
        )}
      </div>
    </div>
  ), document.body);
}

export default SshHostDialog;
