// Item 46d: the two event triggers of an automation, edited in the Automations dialog.
//  - Webhook: a secret address on this computer (electron/event-triggers.js) that Slack, GitHub or
//    any app can POST to; the automation runs with what the request says.
//  - GitHub event: Akron checks the project's GitHub or GitLab for new issues, pull request comments
//    or failed CI and runs the automation when one appears (no public address needed).
import React, { useState } from 'react';
import { Icon } from './Icon.jsx';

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
      {info && info.error ? <span className="evt-err">{info.error}</span> : null}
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
        {status && status.checkedAt ? ` Last checked ${new Date(status.checkedAt).toLocaleTimeString()}.` : ''}
      </span>
      {status && status.error ? <span className="evt-err">{status.error}</span> : null}
    </div>
  );
}
