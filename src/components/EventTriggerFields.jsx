// Item 46d: the two event triggers of an automation, edited in the Automations dialog.
//  - Webhook: a secret address on this computer (electron/event-triggers.js) that Slack, GitHub or
//    any app can POST to; the automation runs with what the request says.
//  - GitHub event: Akron checks the project's GitHub or GitLab for new issues, pull request comments
//    or failed CI and runs the automation when one appears (no public address needed).
import React, { useEffect, useState } from 'react';
import { Icon } from './Icon.jsx';
import { fmtTime } from '../utils/intl.js';
import { slackSaveAccepted } from '../utils/r0-hunt59.js';

export const REPO_EVENT_KINDS = [
  { id: 'issue_opened', label: 'New issue' },
  { id: 'pr_comment', label: 'Pull request comment' },
  { id: 'ci_failed', label: 'CI failed' },
];

const POLL_CHOICES = [
  { s: 60, label: 'every minute' },
  { s: 120, label: 'every 2 minutes' },
  { s: 300, label: 'every 5 minutes' },
  { s: 900, label: 'every 15 minutes' },
];

/** 32 url-safe random characters (about 190 bits). */
export function newHookToken() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const bytes = new Uint8Array(32);
  (globalThis.crypto || window.crypto).getRandomValues(bytes);
  return Array.from(bytes, (b) => abc[b & 63]).join('');
}

export function hookUrl(port, taskId, triggerId, token) {
  if (!taskId) return '';
  return `http://127.0.0.1:${port || 31483}/hooks/${encodeURIComponent(taskId)}/${encodeURIComponent(triggerId)}?token=${encodeURIComponent(token || '')}`;
}

export function WebhookFields({ tr, taskId, info, onChange }) {
  const [copied, setCopied] = useState(false);
  const url = hookUrl(info && info.port, taskId, tr.id, tr.token);
  const copy = async () => {
    if (!url) return;
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch (_) {}
  };
  return (
    <div className="evt-fields" data-testid="webhook-fields">
      <div className="evt-row">
        <select value={tr.source || 'generic'} onChange={(e) => onChange({ source: e.target.value })} aria-label="Webhook from">
          <option value="generic">From any app</option>
          <option value="slack">From Slack</option>
          <option value="github">From GitHub</option>
        </select>
        <button type="button" className="btn-mini" onClick={() => onChange({ token: newHookToken() })} title="Make a new secret; the old address stops working after you save">New secret</button>
      </div>
      {url ? (
        <div className="evt-url-row">
          <code className="evt-url" title={url}>{url}</code>
          <button type="button" className="btn-mini" onClick={copy}><Icon name={copied ? 'Check' : 'Copy'} size={12} /> {copied ? 'Copied' : 'Copy'}</button>
        </div>
      ) : (
        <span className="muted evt-note">The address appears here after you create the automation.</span>
      )}
      <span className="muted evt-note">
        {tr.source === 'slack'
          ? 'Use it as the Request URL of a Slack app’s Event Subscriptions or slash command. '
          : tr.source === 'github'
            ? 'Use it as a repository webhook’s Payload URL (JSON); you may also paste the secret as the webhook secret. '
            : 'POST JSON or text to it; the automation gets what was sent. '}
        It answers on this computer only{info && info.running ? '' : ' (it starts within 15 seconds of saving)'}; to reach it from the internet, forward it with a tunnel you trust.
        {tr.source === 'github' ? ' The GitHub event trigger needs no tunnel.' : ''}
      </span>
      {tr.source === 'slack' ? <SlackReplyFields tr={tr} onChange={onChange} /> : null}
      {info && info.error ? <span className="evt-err">{info.error}</span> : null}
    </div>
  );
}

// Slack thread replies (electron/slack-reply.js): what this trigger does in Slack, and the workspace's
// bot token and signing secret. The window only ever gets them masked ("••••abcd"); sending the masked
// value back keeps the stored one, and an empty field removes it.
export function SlackReplyFields({ tr, onChange }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [cfg, setCfg] = useState(null);
  const [token, setToken] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const load = (c) => { setCfg(c); setToken(c.botToken || ''); setSecret(c.signingSecret || ''); };
  useEffect(() => {
    if (!api || !api.slackConfigGet) return;
    api.slackConfigGet().then(load).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (!api || !api.slackConfigSet) return;
    setBusy(true); setMsg(''); setErr('');
    try {
      const r = await api.slackConfigSet({ botToken: token.trim(), signingSecret: secret.trim() });
      // An error reply carries no token: loading it first emptied both fields (hunt 59). Keep what was typed.
      if (!slackSaveAccepted(r)) { setErr((r && r.error) || 'Could not save.'); return; }
      load(r);
      if (r.hasToken && api.slackTest) {
        const t = await api.slackTest();
        if (t.ok) setMsg(`Connected to ${t.team || 'Slack'} as @${t.user || 'bot'}.`);
        else setErr(`Saved, but Slack said: ${t.error}`);
      } else setMsg('Saved.');
    } catch (e) { setErr(String((e && e.message) || e)); } finally { setBusy(false); }
  };
  const set = (k) => (e) => onChange({ [k]: e.target.checked });
  const mention = tr.slackMention === true;
  return (
    <div className="evt-fields" data-testid="slack-reply-fields">
      <div className="evt-row">
        <label className="sched-check">
          <input type="checkbox" checked={tr.slackReply === true || mention} disabled={mention} onChange={set('slackReply')} />
          <span>Reply in the Slack thread with the result</span>
        </label>
        <label className="sched-check">
          <input type="checkbox" checked={mention} onChange={set('slackMention')} />
          <span>Run only when someone mentions the bot (@Akron do this)</span>
        </label>
        <label className="sched-check">
          <input type="checkbox" checked={tr.slackAck === true} onChange={set('slackAck')} />
          <span>Post “Working on it…” first</span>
        </label>
      </div>
      <div className="evt-row">
        <input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} onFocus={(e) => e.target.select()} placeholder="Bot token (xoxb-…)" aria-label="Slack bot token" />
        <input type="password" autoComplete="off" spellCheck={false} value={secret} onChange={(e) => setSecret(e.target.value)} onFocus={(e) => e.target.select()} placeholder="Signing secret (optional)" aria-label="Slack signing secret" />
        <button type="button" className="btn-mini" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save and test'}</button>
      </div>
      <span className="muted evt-note">
        <span>Bot scopes needed:</span> <code>chat:write</code> <span>and, for mentions,</span> <code>app_mentions:read</code> <span>and, for slash commands,</span> <code>commands</code>. <span>Invite the bot to the channel. Both values are kept in Akron’s secret store, never in the automation. With the signing secret saved, requests without Slack’s signature are refused.</span>
        {cfg && !cfg.hasToken && (tr.slackReply || mention) ? ' Replies start once a bot token is saved.' : ''}
      </span>
      <span className="muted evt-note">A slash command (/akron do this) can use this address as its Request URL too: the person who typed it sees “Working on it…” at once, then the result (the whole channel sees it when thread replies are on).</span>
      {msg ? <span className="muted evt-note">{msg}</span> : null}
      {err ? <span className="evt-err">{err}</span> : null}
    </div>
  );
}

export function GithubEventFields({ tr, status, onChange }) {
  const events = Array.isArray(tr.events) ? tr.events : [];
  const toggle = (id, on) => onChange({ events: on ? [...new Set([...events, id])] : events.filter((x) => x !== id) });
  return (
    <div className="evt-fields" data-testid="github-event-fields">
      <div className="evt-row">
        {REPO_EVENT_KINDS.map((k) => (
          <label key={k.id} className="sched-check">
            <input type="checkbox" checked={events.includes(k.id)} onChange={(e) => toggle(k.id, e.target.checked)} />
            <span>{k.label}</span>
          </label>
        ))}
        <select value={tr.pollSeconds || 120} onChange={(e) => onChange({ pollSeconds: Number(e.target.value) })} aria-label="How often to check">
          {POLL_CHOICES.map((c) => <option key={c.s} value={c.s}>Check {c.label}</option>)}
        </select>
      </div>
      <span className="muted evt-note">
        Checks this automation’s project on GitHub or GitLab with your signed-in Git account. Only events after you save count.
        {status && status.checkedAt ? <> <span>Last checked</span> {fmtTime(status.checkedAt, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.</> : ''}
      </span>
      {status && status.error ? <span className="evt-err">{status.error}</span> : null}
    </div>
  );
}
