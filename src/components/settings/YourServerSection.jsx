import React, { useCallback, useEffect, useState } from 'react';
import { PROFILE_OPTIONS, permissionSpec, taskStatusLabel, isTaskActive, shortDuration, looksLikePairing } from '../../utils/yourServer.js';
import '../../styles/your-server.css';
import { thisDeviceName } from '../../utils/r2-guards.js';
import { copyText } from '../../utils/r1-hunt59.js';
import { tr } from '../../utils/r1-i18n.js';
import { EmptyState, ErrorState, LoadingState } from '../common/States.jsx';

// Roadmap Phase 7: "Your server" (it replaces the old "Akron Cloud Runner" placeholder). Pair with
// an Akron Server running on your own VPS or cloud box, send it keys sealed to its own key, hand it
// tasks and automations that keep running while this Mac sleeps, and turn on encrypted chat sync.
// Talks to electron/ipc/ipc-cloud.js; nothing here ever sees a key or the server token.

const api = () => (typeof window !== 'undefined' ? window.autobot : null);
// Code-like hints stay as they are in every language (not UI text).
const PAIR_HINT = 'akron-pair:1:…';
const SYNC_HINT = 'akron-sync:1:…';
const CMD_HINT = 'npm test, git status';

function ProfileSelect({ value, onChange }) {
  return (
    <select aria-label="Profile" value={value} onChange={(e) => onChange(e.target.value)}>
      {PROFILE_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
    </select>
  );
}

export function YourServerSection({ setNotice }) {
  const a = api();
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [pairing, setPairing] = useState('');
  const [manual, setManual] = useState(false);
  const [addr, setAddr] = useState('');
  const [tok, setTok] = useState('');
  const [confirmFp, setConfirmFp] = useState('');
  const [sendable, setSendable] = useState(null);
  const [chosen, setChosen] = useState({});
  const [withPush, setWithPush] = useState(false);
  const [autos, setAutos] = useState([]);
  const [autoChosen, setAutoChosen] = useState({});
  const [autoProfile, setAutoProfile] = useState('edit');
  const [autoCommands, setAutoCommands] = useState('');
  const [tasks, setTasks] = useState([]);
  const [devices, setDevices] = useState([]);
  const [devKey, setDevKey] = useState('');
  const [invitation, setInvitation] = useState('');
  const [invitationQr, setInvitationQr] = useState('');
  const [joinKey, setJoinKey] = useState('');
  const [joinInv, setJoinInv] = useState('');
  const [stLoaded, setStLoaded] = useState(false);
  const [stError, setStError] = useState('');

  const refresh = useCallback(async () => {
    if (!a || !a.cloudStatus) return;
    let s = null;
    try { s = await a.cloudStatus(); setStError(''); } catch (e) { setStError((e && e.message) || 'Could not check your server.'); }
    setStLoaded(true);
    if (!s) return;
    setSt(s);
    if (s && s.paired && s.online) {
      // Hunt 59: a failed list read no longer throws into run(), which showed it as the error of an action
      // that had worked.
      try { const t = await a.cloudListTasks(); if (t && t.ok) setTasks(t.tasks || []); } catch (_) {}
      if (s.sync && s.sync.enabled) {
        try { const d = await a.cloudListSyncDevices(); if (d && d.ok) setDevices(d.devices || []); } catch (_) {}
      }
    }
  }, [a]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (!st || !st.paired || !a || !a.listScheduledTasks) return;
    a.listScheduledTasks().then((r) => setAutos(Array.isArray(r) ? r : ((r && r.tasks) || []))).catch(() => {});
  }, [st && st.paired]);

  if (!a || !a.cloudStatus) return null;

  const run = async (key, fn, ok) => {
    setBusy(key);
    setMsg('');
    try {
      const r = await fn();
      if (r && r.ok === false) setMsg(r.error || 'That did not work.');
      else if (ok) setMsg(typeof ok === 'function' ? ok(r) : ok);
      try { await refresh(); } catch (_) {}
      return r;
    } catch (e) {
      setMsg(String((e && e.message) || e));
      return null;
    } finally { setBusy(''); }
  };

  const doPair = async () => {
    const r = await run('pair', () => (manual
      ? a.cloudPair({ url: addr, token: tok, confirmFingerprint: confirmFp })
      : a.cloudPair({ pairing: pairing.trim() })));
    if (r && r.needsConfirm) { setConfirmFp(r.fingerprint); setMsg(''); }
    else if (r && r.ok) { setPairing(''); setTok(''); setConfirmFp(''); setNotice && setNotice('Paired with your server'); }
  };

  const paired = st && st.paired;

  return (
    <div className="settings-card your-server" data-testid="your-server">
      <h3>Your server</h3>
      {!stLoaded && <LoadingState compact label="Checking your server…" />}
      {stLoaded && stError && <ErrorState compact message={stError} onRetry={refresh} />}
      {stLoaded && !paired && (
        <>
          <p className="muted">Run Akron on your own VPS or cloud box with your own keys, then hand it work and close the lid. Start the server from the Docker image (see the README) and paste here the pairing string this command prints on it:</p>
          <code className="your-server-fp-code" data-no-i18n>akron server pair</code>
          {!manual ? (
            <div className="row">
              <label>Pairing string<input value={pairing} onChange={(e) => setPairing(e.target.value)} placeholder={PAIR_HINT} spellCheck={false} /></label>
            </div>
          ) : (
            <div className="row">
              <label>Server address<input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="https://akron.example.com" /></label>
              <label>Server token<input type="password" value={tok} onChange={(e) => setTok(e.target.value)} placeholder="Server token" /></label>
            </div>
          )}
          {confirmFp && (
            <div className="your-server-fp">
              <p className="muted">Pair only if this key fingerprint matches the one your server prints for this command:</p>
              <code data-no-i18n>akron server info</code>
              <code className="your-server-fp-code">{confirmFp}</code>
            </div>
          )}
          <div className="row-actions" style={{ marginTop: 6 }}>
            <button type="button" className="btn-mini primary" disabled={busy === 'pair' || (manual ? !addr.trim() || !tok.trim() : !looksLikePairing(pairing))} onClick={doPair}>
              {confirmFp ? 'It matches: pair' : 'Pair'}
            </button>
            <button type="button" className="btn-mini" onClick={() => { setManual(!manual); setConfirmFp(''); setMsg(''); }}>
              {manual ? 'Use a pairing string' : 'Enter address and token instead'}
            </button>
          </div>
        </>
      )}

      {paired && (
        <>
          <div className={'env-prof-row' + (st.online ? ' active' : '')}>
            <div className="env-prof-meta">
              <span className="env-prof-title">{st.name || 'Your server'} · {st.online ? 'Online' : 'Offline'}</span>
              <span className="env-prof-sub">{st.url}{st.version ? ` · v${st.version}` : ''}{st.stepLimit ? ` · up to ${st.stepLimit} steps per task` : ''}</span>
              <span className="env-prof-sub">Key fingerprint <code>{st.fingerprint}</code></span>
              {st.keyChanged && <span className="env-prof-sub your-server-warn">The server key changed since pairing. Pair again before sending anything.</span>}
            </div>
            <div className="env-prof-actions">
              <button type="button" className="btn-mini" disabled={!!busy} onClick={() => run('collect', () => a.cloudCollect(), (r) => `Brought back ${((r && r.results && r.results.collected) || 0) + ((r && r.runs && r.runs.imported) || 0)} result(s).`)}>Check now</button>
              <button type="button" className="btn-mini" disabled={!!busy} onClick={() => run('unpair', () => a.cloudUnpair({ revokeKeys: true }), 'Unpaired. Keys on the server were removed.')}>Unpair</button>
            </div>
          </div>

          <h4>Keys on the server</h4>
          <p className="muted">Keys are sealed to the server key above, so only your server can open them, and are stored encrypted there. Subscriptions (Claude, ChatGPT, Gemini sign-ins) stay on this computer; only API keys can be sent.</p>
          {(st.keys || []).length > 0 && (
            <div className="env-prof-list">
              {st.keys.map((k) => (
                <div key={k.id} className="env-prof-row">
                  <div className="env-prof-meta">
                    <span className="env-prof-title">{k.name}</span>
                    <span className="env-prof-sub">{k.kind === 'push' ? (k.channels || []).join(', ') : [k.model, k.baseURL, k.keyHint].filter(Boolean).join(' · ')}</span>
                  </div>
                  <div className="env-prof-actions">
                    <button type="button" className="btn-mini" disabled={!!busy} onClick={() => run('revoke', () => a.cloudRevokeKey(k.id), 'Removed from the server.')}>Revoke</button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {!sendable ? (
            <button type="button" className="btn-mini" disabled={!st.online || !!busy} onClick={async () => { try { const r = await a.cloudListSendable(); if (r && r.ok === false) setMsg(r.error || 'Could not list the keys.'); else setSendable(r); } catch (e) { setMsg(String((e && e.message) || e)); } }}>Send keys…</button>
          ) : (
            <div className="your-server-pick">
              {(sendable.keys || []).length === 0 && <p className="muted">No API-key provider is set up in this app yet.</p>}
              {(sendable.keys || []).map((k) => (
                <label key={k.id} className="your-server-check">
                  <input type="checkbox" checked={!!chosen[k.id]} onChange={(e) => setChosen({ ...chosen, [k.id]: e.target.checked })} />
                  <span>{k.name} <span className="muted">{[k.model, k.hint].filter(Boolean).join(' · ')}</span></span>
                </label>
              ))}
              {sendable.pushReady && (
                <label className="your-server-check">
                  <input type="checkbox" checked={withPush} onChange={(e) => setWithPush(e.target.checked)} />
                  <span>Push channels, so the server can send finish alerts</span>
                </label>
              )}
              <div className="row-actions">
                <button type="button" className="btn-mini primary" disabled={!!busy || (!withPush && !Object.values(chosen).some(Boolean))} onClick={async () => {
                  const r = await run('send', () => a.cloudSendKeys({ ids: Object.keys(chosen).filter((id) => chosen[id]), includePush: withPush }), 'Sent, sealed to your server.');
                  if (r && r.ok) { setSendable(null); setChosen({}); setWithPush(false); }
                }}>Send sealed</button>
                <button type="button" className="btn-mini" onClick={() => setSendable(null)}>Cancel</button>
              </div>
            </div>
          )}

          <h4>Automations on the server</h4>
          <p className="muted">Pushed automations run on the server while this computer is off or asleep. While the app is open this computer runs them; each time slot runs only once.</p>
          {autos.length === 0 ? <p className="muted">No automations yet.</p> : (
            <div className="your-server-pick">
              {autos.map((t) => {
                const on = (st.pushed || []).includes(t.id);
                return (
                  <div key={t.id} className="your-server-check">
                    {on ? <span className="your-server-badge">On server</span> : <input type="checkbox" checked={!!autoChosen[t.id]} onChange={(e) => setAutoChosen({ ...autoChosen, [t.id]: e.target.checked })} aria-label={`Push ${t.name}`} />}
                    <span>{t.name} <span className="muted">{t.schedule || ''}</span></span>
                    {on && <button type="button" className="btn-mini" disabled={!!busy} onClick={() => run('unpush', () => a.cloudUnpushSchedule(t.id), 'Removed from the server.')}>Remove from server</button>}
                  </div>
                );
              })}
              <div className="row">
                <label>Allowed on the server<ProfileSelect value={autoProfile} onChange={setAutoProfile} /></label>
                {(autoProfile === 'build' || autoProfile === 'full') && (
                  <label>Allowed commands (optional, comma-separated)<input value={autoCommands} onChange={(e) => setAutoCommands(e.target.value)} placeholder={CMD_HINT} /></label>
                )}
              </div>
              <div className="row-actions">
                <button type="button" className="btn-mini primary" disabled={!st.online || !!busy || !Object.values(autoChosen).some(Boolean)} onClick={async () => {
                  const r = await run('push', () => a.cloudPushSchedules({ ids: Object.keys(autoChosen).filter((id) => autoChosen[id]), permissions: permissionSpec(autoProfile, autoCommands) }), 'Pushed to your server.');
                  if (r && r.ok !== false) setAutoChosen({});
                }}>Push to server</button>
              </div>
            </div>
          )}

          <h4>Tasks on the server</h4>
          {tasks.length === 0 ? <EmptyState compact icon="Cloud" title="Nothing yet." body="Use the server button beside the message box to run a chat's next step on the server." actionLabel="Refresh" onAction={refresh} /> : (
            <div className="env-prof-list">
              {tasks.slice(0, 12).map((t) => (
                <div key={t.id} className="env-prof-row">
                  <div className="env-prof-meta">
                    <span className="env-prof-title">{t.title}</span>
                    <span className="env-prof-sub">{taskStatusLabel(t.status)}{t.durationMs ? ` · ${shortDuration(t.durationMs)}` : ''}{t.result && t.result.toolCount ? ` · ${t.result.toolCount} tool calls` : ''}{t.collected ? ' · in chat' : ''}</span>
                  </div>
                  <div className="env-prof-actions">
                    {isTaskActive(t.status) && <button type="button" className="btn-mini" disabled={!!busy} onClick={() => run('cancel', () => a.cloudCancelTask(t.id), 'Cancelling.')}>Cancel</button>}
                  </div>
                </div>
              ))}
            </div>
          )}

          <h4>Encrypted chat sync</h4>
          <p className="muted">Off by default. When on, your chats sync between this computer, your server and your other devices through an append-only log. Each device has its own key and the server only stores encrypted data it cannot read.</p>
          <label className="your-server-check">
            <input type="checkbox" checked={!!(st.sync && st.sync.enabled)} disabled={!st.online || !!busy} onChange={(e) => (e.target.checked
              ? run('sync', () => a.cloudEnableSync({ deviceName: thisDeviceName() }), 'Chat sync is on.')
              : run('sync', () => a.cloudDisableSync({ forget: false }), 'Chat sync is off.'))} />
            <span>Sync my chats, end-to-end encrypted</span>
          </label>
          {st.sync && st.sync.lastError && <p className="muted your-server-warn">{st.sync.lastError}</p>}
          {st.sync && st.sync.enabled && (
            <>
              <div className="row-actions">
                <button type="button" className="btn-mini" disabled={!!busy} onClick={() => run('syncnow', () => a.cloudSyncNow(), (r) => `Synced: ${(r && r.pushed) || 0} sent, ${(r && r.pulled) || 0} chat(s) updated.`)}>Sync now</button>
              </div>
              {devices.length > 0 && (
                <div className="env-prof-list">
                  {devices.filter((d) => !d.revoked).map((d) => (
                    <div key={d.id} className="env-prof-row">
                      <div className="env-prof-meta">
                        <span className="env-prof-title">{d.name}{st.sync.deviceId === d.id ? ' (this computer)' : ''}</span>
                        <span className="env-prof-sub"><code>{String(d.fingerprint || '').slice(0, 19)}</code></span>
                      </div>
                      <div className="env-prof-actions">
                        {st.sync.deviceId !== d.id && <button type="button" className="btn-mini" disabled={!!busy} onClick={() => run('revdev', () => a.cloudRevokeSyncDevice(d.id), 'Device removed.')}>Remove</button>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="row">
                <label>Add a device: its sync key<input value={devKey} onChange={(e) => setDevKey(e.target.value)} placeholder="Public key shown on the other device" spellCheck={false} /></label>
              </div>
              <div className="row-actions">
                <button type="button" className="btn-mini" disabled={!devKey.trim() || !!busy} onClick={async () => {
                  const r = await run('adddev', () => a.cloudAddSyncDevice({ name: 'Device', publicKey: devKey.trim() }), 'Device added. Give it the invitation below.');
                  if (r && r.ok) { setInvitation(r.invitation); setInvitationQr(typeof r.qr === 'string' && r.qr.startsWith('data:image/png;base64,') ? r.qr : ''); setDevKey(''); }
                }}>Add device</button>
              </div>
              {invitation && (
                <div className="your-server-fp" data-testid="sync-invitation">
                  {invitationQr && (
                    <div className="your-server-qr">
                      <img src={invitationQr} width={180} height={180} alt="QR code of the sync invitation" data-testid="sync-invitation-qr" />
                      <span className="muted">On the phone, open Akron Remote › Synced chats and tap Scan the invitation. Or copy it below.</span>
                    </div>
                  )}
                  <code className="your-server-fp-code">{invitation}</code>
                  <button type="button" className="btn-mini" onClick={async () => { const c = await copyText(invitation); if (setNotice) setNotice(c.ok ? 'Invitation copied' : tr('Could not copy: {error}', { error: c.error })); }}>Copy invitation</button>
                </div>
              )}
            </>
          )}
          {st.sync && !st.sync.enabled && (
            <details className="your-server-join">
              <summary>Join sync from another device</summary>
              <div className="row-actions">
                <button type="button" className="btn-mini" disabled={!!busy} onClick={async () => { try { const r = await a.cloudPrepareJoin(); if (r && r.ok) setJoinKey(r.publicKey); else setMsg((r && r.error) || 'Could not make the sync key.'); } catch (e) { setMsg(String((e && e.message) || e)); } }}>Show this computer's sync key</button>
              </div>
              {joinKey && <code className="your-server-fp-code">{joinKey}</code>}
              <div className="row">
                <label>Invitation from the other device<input value={joinInv} onChange={(e) => setJoinInv(e.target.value)} placeholder={SYNC_HINT} spellCheck={false} /></label>
              </div>
              <div className="row-actions">
                <button type="button" className="btn-mini primary" disabled={!joinInv.trim() || !!busy} onClick={() => run('join', () => a.cloudJoinSync({ invitation: joinInv.trim() }), 'Joined. Chat sync is on.')}>Join</button>
              </div>
            </details>
          )}
        </>
      )}
      {msg && <p className="muted" role="status" style={{ marginTop: 8 }}>{msg}</p>}
    </div>
  );
}

export default YourServerSection;
