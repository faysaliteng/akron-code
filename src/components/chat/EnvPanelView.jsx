import React, { useState, useEffect, useCallback } from 'react';
import { Icon } from '../Icon.jsx';
import { tildePath } from '../../utils/homePath.js';
import { tf } from '../../i18n-dom.js';
import { summarizeChangedFiles } from '../LiveProgress.jsx';
import { SshHostDialog } from './SshHostDialog.jsx';
import { VmLiveView, convTargetsVm } from './VmLiveView.jsx';
import { IssuesPrCard } from './IssuesPrCard.jsx';
import { PlanUsageCard } from './PlanUsageCard.jsx';
import { RemoteControlRow } from './RemoteControlRow.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';
import { teamUsage } from '../../utils/teamUsage.js';
import { applyWorkspaceResult } from '../../utils/workspaceResult.js';
import {
  contextWindowFor,
  resolveEffectiveContextWindow,
  usedTokens,
  formatContextPct,
  estimateConvBaselineTokens,
  loadJSON,
  fmtInt,
  fmtTokens,
  estimateCostFor,
  rowCost,
  fmtCost,
  copyTextToClipboard,
} from '../../utils/appHelpers.jsx';

// Who is answering, from the provider id a run reports (owner, 2 Dec 2026: "I
// should see on the right side which model, which provider, live tokens").
const PROVIDER_LABELS = {
  claude: 'Claude subscription · Claude Code CLI',
  anthropic: 'Anthropic API',
  chatgpt: 'ChatGPT subscription · Codex CLI',
  codex: 'ChatGPT subscription · Codex CLI',
  antigravity: 'Google Antigravity · agy CLI',
  agy: 'Google Antigravity · agy CLI',
  gemini: 'Google Gemini · Gemini CLI',
  google: 'Google Gemini API',
  grok: 'xAI Grok',
  kimi: 'Moonshot Kimi · Kimi Code CLI',
  zai: 'Z.ai GLM Coding Plan',
  cursor: 'Cursor · Cursor Agent CLI',
  copilot: 'GitHub Copilot CLI',
  deepseek: 'DeepSeek API',
  'akron-tiny': "Akron Tiny · Akron's server",
};
export function providerLabel(id) {
  const k = String(id || '').toLowerCase().split(':')[0];
  if (!k) return '';
  return PROVIDER_LABELS[k] || (/\./.test(k) ? k + ' (API)' : k);
}
export function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
  return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
}

// What the context of the current step is made of (llm.js promptBreakdown),
// as Cursor shows it: one bar, one colour per kind, sizes in tokens.
const BREAKDOWN_KINDS = [
  ['instructions', 'Instructions', '#60a5fa'],
  ['memory', 'Project memory', '#a78bfa'],
  ['skills', 'Skills', '#f472b6'],
  ['workspace', 'Folder and identity', '#94a3b8'],
  ['other', 'Other context', '#64748b'],
  ['tools', 'Tool definitions', '#f59e0b'],
  ['conversation', 'Conversation', '#10b981'],
];
export function ContextBreakdown({ parts }) {
  const rows = BREAKDOWN_KINDS.map(([k, label, color]) => ({ k, label, color, n: Number(parts && parts[k]) || 0 })).filter((r) => r.n > 0);
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (!total) return null;
  const tip = rows.map((r) => `${r.label}: ~${fmtTokens(r.n)}`).join(' · ') + (parts.cli ? ' · plus the CLI\'s own tool definitions' : '');
  return (
    <div className="env-crow env-breakdown" title={tip} data-testid="env-now-breakdown">
      <Icon name="Chart" size={15} /><span className="env-crow-label">Context</span>
      <span className="env-breakdown-bar" aria-label={tip}>
        {rows.map((r) => <span key={r.k} style={{ width: Math.max(2, (r.n / total) * 100) + '%', background: r.color }} />)}
      </span>
      <span className="env-crow-val env-breakdown-total">~{fmtTokens(total)}</span>
    </div>
  );
}

// The running turn, live: model, provider, the dispatcher's plan, tokens so far
// and time. After the turn it stays as "Last run" with the final numbers.
function NowRunning({ run, lastUsage: savedUsage, provider, lastAnswer = null }) {
  const live = run && run.live;
  const streaming = Boolean(run && run.streaming);
  // A running turn shows only what it has reported itself: in its first seconds the
  // previous turn's figures showed instead ("Google Antigravity · agy CLI" and its
  // tokens beside claude-haiku-5-5, 4 Dec 07:32).
  const lastUsage = streaming ? null : savedUsage;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!streaming) return undefined;
    const t = setVisibleInterval(() => tick((n) => n + 1), 1000);
    return () => clearVisibleInterval(t);
  }, [streaming]);
  // "Last run" reads the saved answer itself when it has figures: the chat-wide last usage of a
  // swarm turn is the swarm's own sum, so adding the team to it counted the team twice (133.8k vs
  // the answer's 68.3k, 5 Dec 14:05), and it kept the previous answer's cached count.
  const answerTu = !streaming && lastAnswer && lastAnswer.turnUsage && Number(lastAnswer.turnUsage.total) > 0 ? lastAnswer.turnUsage : null;
  // The swarm supervisor, the workers and the sub-agents count too: a swarm turn read
  // "0 in · 0 out" here while its cards said 1.38M (owner's Windows 11 screenshots, 5 Dec).
  const team = teamUsage(streaming ? run : lastAnswer, (m, p, c, prov) => estimateCostFor(m, prov, p, c));
  const fromAnswer = !streaming && Boolean(answerTu || team.agents > 0);
  const base = fromAnswer ? null : lastUsage;
  const tu = (live && live.turnUsage) || answerTu;
  const model = String((live && live.model) || (fromAnswer && lastAnswer.model) || (lastUsage && lastUsage.model) || (provider && provider.model) || '').split('/').pop();
  const byModel = (tu && tu.byModel) || (base && base.byModel) || null;
  const rows = byModel && typeof byModel === 'object' ? Object.values(byModel) : [];
  // Only what the run itself reported: the conversation's base row is not who
  // answered under Auto (it showed "Google Antigravity" beside an Opus model).
  // After a failover the last row can be the attempt that failed: take the provider of the row whose
  // model is the one shown (3 Dec: Claude Sonnet answered and the panel said "ChatGPT · Codex CLI").
  const sameModelRow = model ? [...rows].reverse().find((r) => r && r.provider && String(r.model || '').split('/').pop() === model) : null;
  const provId = (sameModelRow && sameModelRow.provider) || (live && live.provider) || (rows.length ? rows[rows.length - 1].provider : '') || '';
  const mainPrompt = tu ? Number(tu.prompt) || 0 : Number(base && base.prompt_tokens) || 0;
  const mainCompletion = tu ? Number(tu.completion) || 0 : Number(base && base.completion_tokens) || 0;
  const prompt = mainPrompt + team.prompt;
  const completion = mainCompletion + team.completion;
  const cached = tu ? Number(tu.cached) || 0 : Number(base && base.cache_read_tokens) || 0;
  const cacheWrite = tu ? Number(tu.cacheWrite) || 0 : Number(base && base.cache_write_tokens) || 0;
  // List price of these tokens (a subscription pays its plan, not this).
  const cost = (rows.length > 1 || (rows[0] && rows[0].costReported)
    ? rows.reduce((n, r) => n + rowCost(r), 0)
    : estimateCostFor(model, provId, mainPrompt, mainCompletion, cached, cacheWrite)) + team.costUsd;
  const subscription = /^(claude|chatgpt|codex|antigravity|agy|gemini|grok|kimi|zai|cursor|copilot)$/i.test(String(provId || '').split(':')[0]);
  // "Last run" only for a real run: an estimate (no output tokens, or marked
  // estimated) showed as "grok-4.7, 201.1k in, 0 out" on an imported chat.
  if (!streaming && (!completion || (!tu && base && base.estimated))) return null;
  const plan = live && live.plan ? String(live.plan) : '';
  return (
    <section className="env-sec env-compact env-now" data-testid="env-now">
      <div className="env-sec-title">{streaming ? 'Now running' : 'Last run'}{streaming && <span className="env-now-dot" aria-hidden="true" />}</div>
      <div className="env-crow"><Icon name="Sparkles" size={15} /><span className="env-crow-label">Model</span><span className="env-crow-val" data-testid="env-now-model">{model || '—'}</span></div>
      {provId && <div className="env-crow"><Icon name="Plug" size={15} /><span className="env-crow-label">Provider</span><span className="env-crow-val env-now-wrap" data-testid="env-now-provider">{providerLabel(provId)}</span></div>}
      {plan && <div className="env-crow" title={plan}><Icon name="ArrowSplitRight" size={15} /><span className="env-crow-label">Plan</span><span className="env-crow-val env-now-wrap" data-testid="env-now-plan">{plan}</span></div>}
      <div className="env-crow" title={`${fmtInt(prompt)} prompt tokens${cached ? ` (${fmtInt(cached)} read from cache)` : ''} · ${fmtInt(completion)} output tokens${team.agents ? `\nMain agent ${fmtInt(mainPrompt + mainCompletion)} · team (${team.agents} agent${team.agents === 1 ? '' : 's'}) ${fmtInt(team.prompt + team.completion)}` : ''}`}>
        <Icon name="Token" size={15} /><span className="env-crow-label">Tokens</span>
        <span className="env-crow-val" data-testid="env-now-tokens">{fmtTokens(prompt)} in{cached ? ` (${fmtTokens(cached)} cached)` : ''} · {fmtTokens(completion)} out</span>
      </div>
      {live && live.promptBreakdown && <ContextBreakdown parts={live.promptBreakdown} />}
      {cost > 0 && <div className="env-crow" title={subscription ? 'What these tokens would cost at the API list price; your subscription covers them.' : 'Estimated at the list price; cached prompt tokens are priced at their own rates.'}><Icon name="DollarSign" size={15} /><span className="env-crow-label">Cost</span><span className="env-crow-val" data-testid="env-now-cost">≈ {fmtCost(cost)}{subscription ? ' (in your plan)' : ''}</span></div>}
      {streaming && run.startedAt > 0 && <div className="env-crow"><Icon name="Clock" size={15} /><span className="env-crow-label">Time</span><span className="env-crow-val" data-testid="env-now-time">{fmtElapsed(Date.now() - run.startedAt)}</span></div>}
    </section>
  );
}

/** The newest assistant answer of a chat: its team usage stays on "Last run". */
function lastAnswerOf(conv) {
  const msgs = conv && Array.isArray(conv.messages) ? conv.messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i] && msgs[i].role === 'assistant') return msgs[i];
  return null;
}

export function ContextMeter({ used, win, size = 44, lastAutoCompact = null, autoCompactEnabled = true }) {
  const rawPct = win > 0 && used > 0 ? Math.max(0, Math.min(100, (used / win) * 100)) : 0;
  const arcPct = rawPct > 0 ? Math.max(rawPct, 2.5) : 0;
  const r = (size - 6) / 2;
  const c = 2 * Math.PI * r;
  const dash = (arcPct / 100) * c;
  const tone = rawPct >= 90 ? 'hot' : rawPct >= 70 ? 'warm' : 'cool';
  const acTip = lastAutoCompact && Number(lastAutoCompact.beforeTokens) > 0
    ? `\nLast auto-compact: ${fmtInt(lastAutoCompact.beforeTokens)} → ${fmtInt(lastAutoCompact.afterTokens)} tokens (${lastAutoCompact.trigger || 'auto'})`
    : '';
  return (
    <span
      className={'ctx-meter ' + tone}
      title={`${fmtInt(used)} / ${fmtInt(win)} tokens (${formatContextPct(used, win)}) · Auto-compact: ${autoCompactEnabled ? 'ON (60%)' : 'OFF'}${acTip}`}
    >
      <svg width={size} height={size} viewBox={'0 0 ' + size + ' ' + size}>
        <circle className="ctx-track" cx={size / 2} cy={size / 2} r={r} strokeWidth="3" fill="none" />
        <circle
          className="ctx-arc" cx={size / 2} cy={size / 2} r={r} strokeWidth="3" fill="none"
          strokeDasharray={dash + ' ' + c} strokeDashoffset="0"
          transform={'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')'}
        />
      </svg>
      <span className="ctx-pct">{formatContextPct(used, win)}</span>
    </span>
  );
}

export function EnvPanel({
  cwd,
  setCwd,
  provider,
  lastUsage,
  mcpServers,
  features,
  saveFeat,
  runSlashCommand,
  onOpenConnectors,
  envState,
  refreshEnvState,
  onSwitchEnvironment,
  onOpenEnvironments,
  activeConv,
  skills,
  swarmEnabled,
  permissions,
  setNotice,
  onOpenReview,
  onOpenInIde,
  teamBoard = null,
  run = null,
}) {
  const activeModel = (lastUsage && lastUsage.model) || (provider && provider.model) || '';
  const win = resolveEffectiveContextWindow(provider, lastUsage);
  const used = usedTokens(lastUsage);
  const rawPct = win > 0 && used > 0 ? (used / win) * 100 : 0;
  const pctNum = win > 0 ? Math.min(100, Math.round(rawPct)) : 0;
  const pctLabel = formatContextPct(used, win);

  const [compacting, setCompacting] = useState(false);
  const [loadedOpen, setLoadedOpen] = useState(false);
  const [loadedBusy, setLoadedBusy] = useState(false);
  const [loadedInfo, setLoadedInfo] = useState(null);
  const [hostBusy, setHostBusy] = useState(false);
  const [hostToken, setHostToken] = useState('');
  const [relayInfo, setRelayInfo] = useState(null);
  const [reaInfo, setReaInfo] = useState(null);
  const [extBridge, setExtBridge] = useState(null);
  const [envPickOpen, setEnvPickOpen] = useState(false);
  const [sshDialog, setSshDialog] = useState(null); // null | { host }
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [gitInfo, setGitInfo] = useState(null);
  const [prBusy, setPrBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setGitInfo(null);
    if (cwd && window.autobot && window.autobot.gitRemoteInfo) {
      window.autobot.gitRemoteInfo({ cwd }).then((r) => { if (alive && r && r.ok && r.branch && r.branch !== 'HEAD') setGitInfo(r); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [cwd, activeConv && activeConv.messages && activeConv.messages.length]);
  const createPr = async () => {
    if (prBusy || !window.autobot || !window.autobot.gitCreatePr) return;
    setPrBusy(true);
    try {
      // Generated title + body from the branch diff (capped, secret-filtered); falls back to the last commit subject.
      const gen = window.autobot.ideScmPrSummary ? await window.autobot.ideScmPrSummary({ cwd }).catch(() => null) : null;
      const r = await window.autobot.gitCreatePr({ cwd, ...(gen && gen.ok ? { title: gen.title, body: gen.body } : {}) });
      if (r && r.ok) {
        setNotice && setNotice('✅ ' + (r.message || 'Pull request opened.'));
        if (r.url && window.autobot.openExternal) window.autobot.openExternal(r.url);
      } else setNotice && setNotice('❌ ' + ((r && r.error) || 'Could not create the pull request.'));
    } finally { setPrBusy(false); }
  };

  const refreshBuiltins = useCallback(async () => {
    try {
      if (window.autobot && window.autobot.reaStatus) {
        const rs = await window.autobot.reaStatus();
        if (rs && typeof rs === 'object') setReaInfo(rs);
      }
    } catch (_) {}
    try {
      if (window.autobot && window.autobot.extBridgeStatus) {
        const eb = await window.autobot.extBridgeStatus();
        if (eb && typeof eb === 'object') setExtBridge(eb);
      }
    } catch (_) {}
    try {
      if (window.autobot && window.autobot.remoteRelayStatus) {
        const rr = await window.autobot.remoteRelayStatus();
        if (rr && typeof rr === 'object') setRelayInfo(rr);
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    refreshBuiltins();
  }, [refreshBuiltins, cwd]);

  const activeEnv = (envState && envState.active) || { kind: 'local', id: null, label: 'This Computer' };
  const hostServer = (envState && envState.hostServer) || {};
  const remoteOn = Boolean(hostServer.running || (features && (features.remoteControl || features.remoteServerEnabled)));
  const sshAll = [
    ...((envState && envState.sshProfiles) || []),
    ...((envState && envState.sshConfigHosts) || []),
  ];
  const remoteProfiles = (envState && envState.remoteProfiles) || [];
  const connected = Array.isArray(mcpServers) ? mcpServers : [];

  const builtinConnectors = [
    {
      serverId: 'builtin:rea',
      name: 'rea (Reverse Engineering)',
      active: Boolean(!reaInfo || reaInfo.connected || reaInfo.available),
      count: (reaInfo && Number(reaInfo.toolCount)) || 263,
      meta: `${(reaInfo && Number(reaInfo.toolCount)) || 263} tools`,
    },
    {
      serverId: 'builtin:computer-use',
      name: 'SwoopDive',
      active: Boolean(!features || (features.deepdive && features.computerUse !== false)),
      count: 1,
      meta: features && !(features.deepdive && features.computerUse !== false) ? 'Off' : 'On',
    },
    {
      serverId: 'builtin:chrome-ext',
      name: 'Akron Browser Bot (:8766)',
      active: Boolean(extBridge && extBridge.extensionConnected),
      count: Number((extBridge && extBridge.openTabCount) || 0),
      meta: extBridge && extBridge.extensionConnected
        ? `${extBridge.openTabCount || 0} tabs`
        : (extBridge && extBridge.running ? 'Standby' : 'Off'),
    },
  ];
  const allConnectors = [
    ...connected.map((s) => ({
      serverId: s.serverId || s.name,
      name: s.name || s.serverId,
      active: Boolean(s.tools && s.tools.length > 0),
      count: (s.tools && s.tools.length) || 0,
      meta: `${(s.tools && s.tools.length) || 0} tools`,
      url: s.url || s.name,
    })),
    ...builtinConnectors.filter((b) => !connected.some((c) => String(c.name || c.serverId || '').toLowerCase() === 'rea' && b.serverId === 'builtin:rea')),
  ];
  const activeCount = allConnectors.filter((c) => c.active).length;

  const shortPath = (p) => (p ? tildePath(p) : '~');
  // On an SSH host / remote server the work happens in the environment's folder there.
  const remoteDir = activeEnv.kind !== 'local' ? String(activeEnv.cwd || '~') : '';
  const folderName = String(remoteDir || cwd || '').replace(/\/+$/, '').split('/').filter(Boolean).pop() || '~';

  const chooseFolder = async () => {
    const id = activeConv && activeConv.id; // not localStorage's active chat, which all windows share
    const d = await window.autobot.pickFolder();
    if (!d) return;
    setCwd(d, id || undefined);
    try {
      if (id) window.autobot.setWorkspace(id, d).then((r) => applyWorkspaceResult(r, (dir) => setCwd(dir, id))).catch(() => {});
    } catch (_) {}
  };

  const handleToggleRemote = async () => {
    if (hostBusy) return;
    setHostBusy(true);
    try {
      const want = !remoteOn;
      if (window.autobot && window.autobot.envToggleHostServer) {
        const res = await window.autobot.envToggleHostServer(want, { workspaceRoot: cwd || undefined });
        if (res && res.declined) return;
        if (res && res.token) setHostToken(res.token);
        if (saveFeat) saveFeat({ ...features, remoteControl: !!(res && res.running), remoteServerEnabled: !!(res && res.running) });
        if (refreshEnvState) await refreshEnvState();
        setNotice && setNotice(res && res.running ? `Local control server listening at ${res.url}` : (res && res.error ? `Local control server could not start: ${res.error}` : 'Local control server turned off'));
      } else if (saveFeat) {
        saveFeat({ ...features, remoteControl: want, remoteServerEnabled: want });
      }
      await refreshBuiltins();
    } catch (err) {
      setNotice && setNotice(`Local control server error: ${err?.message || err}`);
    } finally {
      setHostBusy(false);
    }
  };

  const handleCopyToken = async () => {
    try {
      const tok = hostToken || (window.autobot && window.autobot.envGetHostToken ? await window.autobot.envGetHostToken() : '');
      if (typeof tok === 'string' && tok) {
        copyTextToClipboard(tok);
        setHostToken(tok);
        setNotice && setNotice('Remote pairing Bearer token copied');
      } else {
        setNotice && setNotice('No token yet: turn the local control server on first');
      }
    } catch (_) {}
  };

  const handleKillSwitch = async () => {
    try {
      if (!window.autobot || !window.autobot.remoteKillSwitch) return;
      const nextActive = !(relayInfo && relayInfo.killSwitchActive);
      const res = await window.autobot.remoteKillSwitch(nextActive);
      setRelayInfo((prev) => ({ ...(prev || {}), killSwitchActive: !!(res && res.active) }));
      if (refreshEnvState) await refreshEnvState();
      setNotice && setNotice(nextActive ? 'Remote Kill Switch activated (remote.OFF)' : 'Remote Kill Switch cleared');
    } catch (_) {}
  };

  const handleCompactNow = async () => {
    if (compacting || !runSlashCommand) return;
    setCompacting(true);
    try {
      await runSlashCommand('compact');
    } finally {
      setCompacting(false);
    }
  };

  const handleWhatIsLoaded = async () => {
    if (loadedOpen) {
      setLoadedOpen(false);
      return;
    }
    setLoadedOpen(true);
    setLoadedBusy(true);
    try {
      const [memRes, mcpCfg] = await Promise.all([
        window.autobot && window.autobot.getProjectMemory ? window.autobot.getProjectMemory(cwd).catch(() => null) : null,
        window.autobot && window.autobot.mcpConfig ? window.autobot.mcpConfig(cwd).catch(() => null) : null,
      ]);
      await refreshBuiltins();
      const msgs = (activeConv && Array.isArray(activeConv.messages)) ? activeConv.messages : [];
      const estTokens = estimateConvBaselineTokens(activeConv, provider);
      const enabledSkills = Array.isArray(skills) ? skills.filter((s) => s && s.enabled !== false).length : 0;
      const mcpList = (mcpCfg && Array.isArray(mcpCfg.status)) ? mcpCfg.status : connected;
      setLoadedInfo({
        messageCount: msgs.length,
        estTokens,
        memoryFiles: (memRes && Array.isArray(memRes.files)) ? memRes.files : [],
        memoryChars: (memRes && typeof memRes.text === 'string') ? memRes.text.length : 0,
        enabledSkills,
        mcpCount: mcpList.length,
        reaTools: (reaInfo && Number(reaInfo.toolCount)) || 263,
      });
    } finally {
      setLoadedBusy(false);
    }
  };

  const routingLabel = provider && provider.routingMode === 'auto'
    ? 'Auto · Smart Router'
    : (provider && provider.routingMode === 'orchestrator' ? 'Orchestrator' : 'Direct');
  const displayModel = activeModel ? String(activeModel).split('/').pop() : 'no model';
  const hostPort = hostServer.port || 9477;

  return (
    <div className="envpanel" data-testid="env-panel">
      <section className="env-sec env-compact">
        <div className="env-sec-title">Environment</div>
        <div className="env-crow">
          <Icon name={activeEnv.kind === 'local' ? 'Laptop' : 'Globe'} size={15} />
          <span className="env-crow-label">{activeEnv.label || 'This Computer'}</span>
          <button type="button" className="env-crow-act" onClick={() => { setDetailsOpen(true); setEnvPickOpen(true); }}>Change</button>
        </div>
        <button type="button" className="env-crow env-click" onClick={remoteDir ? () => { setDetailsOpen(true); setEnvPickOpen(true); } : chooseFolder} title={remoteDir ? `${remoteDir} on ${activeEnv.label}` : (cwd || '~')}>
          <Icon name="Folder" size={15} />
          <span className="env-crow-label">{remoteDir || cwd ? <>{folderName}<span className="muted"> · {remoteDir || shortPath(cwd)}</span></> : 'No folder'}</span>
        </button>
        {gitInfo && gitInfo.branch && (
          <div className="env-crow" title={gitInfo.upstream ? 'Tracking ' + gitInfo.upstream : 'Not pushed yet'}>
            <Icon name="GitBranch" size={15} />
            <span className="env-crow-label">{gitInfo.branch}</span>
            {(gitInfo.ahead > 0 || gitInfo.behind > 0) && <span className="env-crow-val muted">{gitInfo.ahead ? '↑' + gitInfo.ahead : ''} {gitInfo.behind ? '↓' + gitInfo.behind : ''}</span>}
          </div>
        )}
        <RemoteControlRow setNotice={setNotice} />
      </section>

      <NowRunning run={run} lastUsage={lastUsage} provider={provider} lastAnswer={lastAnswerOf(activeConv)} />
      <PlanUsageCard refreshKey={`${run ? 'run' : 'idle'}:${activeConv && activeConv.messages ? activeConv.messages.length : 0}`} />

      {/* Owner, 6 Dec 08:41: the Akron Desktop VM row sat in every chat's Environment panel. Only a chat
          whose agent drives the VM (its vm_* tools) shows it. */}
      {convTargetsVm(activeConv) && <VmLiveView activeConv={activeConv} />}

      <section className="env-sec env-compact">
        <button type="button" className="env-crow env-click" onClick={() => setDetailsOpen((v) => !v)} title="Context details, Compact now, What's loaded">
          <span className="env-crow-label">Context <span className="muted">›</span></span>
          <span className="env-crow-val">{pctNum}%</span>
          <span className="env-minibar"><span style={{ width: Math.max(2, pctNum) + '%' }} /></span>
        </button>
        <button type="button" className="env-crow env-click" onClick={onOpenConnectors}>
          <span className="env-crow-label">Connectors <span className="muted">›</span></span>
          <span className="env-crow-val muted">{tf('{n} connected', { n: activeCount })}</span>
        </button>
      </section>

      {(() => {
        // Outputs, Changes and Background tasks, as in the Claude app's session panel.
        const msgs = (activeConv && Array.isArray(activeConv.messages)) ? activeConv.messages : [];
        const tools = msgs.flatMap((m) => (Array.isArray(m && m.tools) ? m.tools : []));
        const changes = summarizeChangedFiles(tools);
        const images = msgs.flatMap((m) => (Array.isArray(m && m.images) ? m.images : [])).slice(-6);
        const outputs = [...changes.files.filter((f) => f.status === 'added').slice(-8).map((f) => ({ kind: 'file', label: f.short, path: f.path })),
          ...images.map((im, i) => ({ kind: 'image', label: (im && (im.name || im.path)) || `Image ${i + 1}`, path: (im && im.path) || '' }))];
        const tasks = tools.filter((t) => t && (t.background || /^(Task|Agent|Swarm)$/.test(String(t.name || '')) || (t.name === 'Bash' && t.args && t.args.run_in_background))).map((t) => {
          const a = t.args || {};
          const label = String(a.description || a.prompt || a.command || a.task || t.name).replace(/\s+/g, ' ').slice(0, 80);
          const failed = Boolean(t.error || t.isError || /^(error|failed)/i.test(String(t.status || '')));
          const done = !failed && (t.result != null || /done|completed|success/i.test(String(t.status || '')));
          return { id: t.id || label, label, state: failed ? 'failed' : done ? 'done' : 'running' };
        });
        const running = tasks.filter((t) => t.state === 'running');
        const finished = tasks.filter((t) => t.state === 'done').length;
        const failed = tasks.filter((t) => t.state === 'failed').length;
        return (
          <>
            {/* The team board, live: one card per agent with its model, tier, tokens,
                skills and what it is doing right now; stages, feed and messages. The
                same board that used to fill the chat, now beside it. */}
            {teamBoard && (
              <section className="env-sec env-compact env-team-board" data-testid="env-team">
                {teamBoard}
              </section>
            )}
            {outputs.length > 0 && (
              <section className="env-sec env-compact">
                <div className="env-sec-title">Outputs</div>
                {outputs.map((o, i) => (
                  <button key={o.kind + i + o.label} type="button" className="env-crow env-click" title={o.path || o.label}
                    onClick={() => (o.path && onOpenInIde ? onOpenInIde(o.path) : null)}>
                    <Icon name={o.kind === 'image' ? 'Image' : 'File'} size={15} /> <span className="env-crow-label">{String(o.label).split(/[\\/]/).pop()}</span>
                  </button>
                ))}
              </section>
            )}
            {changes.files.length > 0 && (
              <section className="env-sec env-compact">
                <div className="env-sec-title">Changes</div>
                <div className="env-crow">
                  <Icon name="GitDiff" size={15} />
                  <button type="button" className="env-crow-label env-linkish" onClick={onOpenReview} title="Review the changes">
                    <span className="add">+{changes.totalAdded}</span> <span className="del">−{changes.totalRemoved}</span>
                    <span className="muted"> · {changes.files.length} file{changes.files.length === 1 ? '' : 's'}</span>
                  </button>
                  {gitInfo && gitInfo.origin && <button type="button" className="env-pill" disabled={prBusy} onClick={createPr}>{prBusy ? 'Opening…' : 'Create PR'}</button>}
                </div>
              </section>
            )}
            <IssuesPrCard cwd={cwd} gitInfo={gitInfo} setNotice={setNotice} prBusy={prBusy} onCreatePr={createPr} />
            {tasks.length > 0 && (
              <section className="env-sec env-compact">
                <div className="env-sec-title">Background tasks</div>
                {running.slice(-6).map((t) => (
                  <div key={t.id} className="env-crow"><span className="env-spin" aria-hidden="true" /><span className="env-crow-label" title={t.label}>{t.label}</span><span className="env-crow-val muted">running</span></div>
                ))}
                {(finished > 0 || failed > 0) && (
                  <div className="env-crow"><Icon name="Check" size={15} /><span className="env-crow-label">{finished} finished</span>{failed > 0 && <span className="env-crow-val env-bad">{failed} failed</span>}</div>
                )}
              </section>
            )}
          </>
        );
      })()}

      <details className="env-details" open={detailsOpen} onToggle={(e) => setDetailsOpen(e.currentTarget.open)}>
        <summary>Details &amp; controls</summary>
      <section className="env-sec">
        <div className="env-sec-title">Execution Environment</div>
        <div className="env-card">
          <span className="env-ico">
            <Icon name={activeEnv.kind === 'remote' ? 'Globe' : (activeEnv.kind === 'ssh' ? 'CommandLine' : 'Laptop')} size={16} />
          </span>
          <div className="env-card-main">
            <div className="env-card-title">{activeEnv.label || 'This Computer'}</div>
            <div className="env-card-sub" title={cwd || '~'}>{folderName}{cwd ? ' · ' + cwd : ''}</div>
          </div>
        </div>
        <div className="env-row">
          <button type="button" className="env-action" onClick={chooseFolder}>
            <Icon name="Folder" size={14} /> Choose folder…
          </button>
          <button type="button" className="env-action" onClick={() => setEnvPickOpen((v) => !v)}>
            <Icon name="Globe" size={14} /> {envPickOpen ? 'Hide hosts' : 'Switch host'}
          </button>
        </div>
        {envPickOpen && (
          <div className="env-loaded-card" data-testid="env-host-switcher">
            <div className="env-loaded-row">
              <span>Local</span>
              <button
                type="button"
                className="btn-mini"
                onClick={() => { onSwitchEnvironment && onSwitchEnvironment({ kind: 'local' }); setEnvPickOpen(false); }}
              >
                {activeEnv.kind === 'local' ? 'Active' : 'Use This Computer'}
              </button>
            </div>
            {sshAll.slice(0, 6).map((h) => (
              <div key={h.id} className="env-loaded-row">
                <span title={`${h.username || ''}@${h.host}:${h.port}`}>{h.name || h.host}</span>
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => { setSshDialog({ host: h }); setEnvPickOpen(false); }}
                >
                  {activeEnv.kind === 'ssh' && activeEnv.id === h.id ? 'Active' : 'Connect'}
                </button>
              </div>
            ))}
            {remoteProfiles.slice(0, 6).map((r) => (
              <div key={r.id} className="env-loaded-row">
                <span title={r.url}>{r.name}</span>
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => { onSwitchEnvironment && onSwitchEnvironment({ kind: 'remote', id: r.id, cwd: r.remoteCwd || '' }); setEnvPickOpen(false); }}
                >
                  {activeEnv.kind === 'remote' && activeEnv.id === r.id ? 'Active' : 'Connect'}
                </button>
              </div>
            ))}
            <button type="button" className="env-action" style={{ marginTop: 4 }} onClick={() => { setSshDialog({ host: null }); setEnvPickOpen(false); }}>
              <Icon name="Add" size={13} /> Add SSH / VPS Host…
            </button>
            {onOpenEnvironments && (
              <button type="button" className="env-action" style={{ marginTop: 4 }} onClick={onOpenEnvironments}>
                <Icon name="Settings" size={13} /> Manage SSH &amp; Remote Hosts…
              </button>
            )}
          </div>
        )}
      </section>

      <section className="env-sec">
        {/* A local HTTP server for scripts on this computer, not the web link (item 82). */}
        <div className="env-sec-title">Local control server</div>
        <button
          type="button"
          className={'env-toggle' + (remoteOn ? ' on' : '')}
          onClick={handleToggleRemote}
          disabled={hostBusy}
          aria-pressed={remoteOn}
          data-testid="env-remote-toggle"
        >
          <span className="env-toggle-track"><span className="env-toggle-knob" /></span>
          <span className="env-toggle-label">
            {hostBusy
              ? 'Updating remote server…'
              : (remoteOn
                ? `On — listening on 127.0.0.1:${hostPort}`
                : 'Off — local control only')}
          </span>
        </button>
        {remoteOn && (
          <div className="env-loaded-card" data-testid="env-remote-details">
            <div className="env-loaded-row">
              <span>Endpoint</span>
              <code>{`http://127.0.0.1:${hostPort}`}</code>
            </div>
            <div className="env-row" style={{ marginTop: 4 }}>
              <button type="button" className="env-action" onClick={handleCopyToken} data-testid="env-copy-token">
                <Icon name="Copy" size={13} /> Copy Token
              </button>
              <button type="button" className="env-action" onClick={handleKillSwitch}>
                <Icon name="LockShield" size={13} /> {relayInfo && relayInfo.killSwitchActive ? 'Resume' : 'Kill Switch'}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="env-sec">
        <div className="env-sec-title">Context</div>
        <div className="env-card">
          <ContextMeter
            used={used}
            win={win}
            size={46}
            lastAutoCompact={(lastUsage && lastUsage.lastAutoCompact) || (activeConv && activeConv.lastAutoCompact) || null}
          />
          <div className="env-card-main">
            <div className="env-card-title" data-testid="env-ctx-title">{pctLabel} used</div>
            <div className="env-card-sub" data-testid="env-ctx-sub">
              {lastUsage && lastUsage.estimated ? '~' : ''}{fmtInt(used)} / {fmtInt(win)} tokens · {displayModel}
            </div>
          </div>
        </div>
        <div className="env-meter">
          <span
            className={'env-meter-fill' + (pctNum >= 90 ? ' hot' : pctNum >= 70 ? ' warm' : '')}
            style={{ width: (used > 0 ? Math.max(2, Math.min(100, rawPct)) : 0) + '%' }}
          />
        </div>
        <div className="env-row">
          <button type="button" className="env-action" onClick={handleCompactNow} disabled={compacting} data-testid="env-compact-btn">
            <Icon name={compacting ? 'Spinner' : 'Frame'} size={14} className={compacting ? 'spin' : ''} /> {compacting ? 'Compacting…' : 'Compact now'}
          </button>
          <button type="button" className="env-action" onClick={handleWhatIsLoaded} data-testid="env-loaded-btn">
            <Icon name="Activity" size={14} /> {loadedOpen ? 'Hide loaded' : 'What is loaded'}
          </button>
        </div>
        {loadedOpen && (
          <div className="env-loaded-card" data-testid="env-loaded-card">
            {loadedBusy || !loadedInfo ? (
              <div className="env-card-sub">Inspecting workspace context…</div>
            ) : (
              <>
                <div className="env-loaded-row"><span>Conversation</span><span>{loadedInfo.messageCount} msgs (~{fmtInt(loadedInfo.estTokens)} tok)</span></div>
                <div className="env-loaded-row"><span>Project Memory</span><span>{loadedInfo.memoryFiles.length} file(s) · {fmtInt(loadedInfo.memoryChars)} chars</span></div>
                <div className="env-loaded-row"><span>Skills Active</span><span>{loadedInfo.enabledSkills} enabled</span></div>
                <div className="env-loaded-row"><span>Tool Surface</span><span>184 native + {loadedInfo.reaTools} REA</span></div>
                <div className="env-loaded-row"><span>MCP Bridges</span><span>{loadedInfo.mcpCount} server(s)</span></div>
              </>
            )}
          </div>
        )}
      </section>

      <section className="env-sec">
        <div className="env-sec-title">Connectors</div>
        <div className="env-card-sub env-summary" data-testid="env-conn-summary">
          {activeCount} active · {allConnectors.length} total connectors
        </div>
        {allConnectors.map((s) => (
          <div key={s.serverId} className={'env-conn' + (s.active ? '' : ' idle')}>
            <span className="env-conn-dot" />
            <span className="env-conn-name" title={s.url || s.name}>{s.name}</span>
            <span className="env-conn-meta">{s.meta}</span>
          </div>
        ))}
        <button type="button" className="env-action" onClick={onOpenConnectors}>
          <Icon name="Connectors" size={14} /> Manage connectors
        </button>
      </section>

      </details>

      <SshHostDialog
        open={!!sshDialog}
        initialHost={sshDialog && sshDialog.host}
        onClose={() => setSshDialog(null)}
        onSwitchEnvironment={async (spec) => { if (onSwitchEnvironment) await onSwitchEnvironment(spec); }}
      />

      <section className="env-sec env-sec-last">
        <div className="env-sec-title">Session</div>
        <div className="env-card-sub env-summary">
          {routingLabel} · {displayModel} · Swarm {swarmEnabled ? 'ON' : 'OFF'} · {permissions || 'auto'}
        </div>
      </section>
    </div>
  );
}
export default EnvPanel;
