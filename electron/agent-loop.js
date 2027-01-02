'use strict';
// The agent loop (runAgentInner), moved out of llm.js on 2 Dec 2026 (audit
// claim 12: no file over 3,000 lines). llm.js keeps the provider and chat layer
// and calls this through runAgent; behaviour is unchanged.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { toolDefinitions, runTool, gateToolCall, markPreApproved, resolveTargetPath, pathArgValues } = require('./tools');
const swarm = require('./swarm');
const hooks = require('./hooks');
const budgetPool = require('./budget');
const modelCatalog = require('./model-catalog');
const cliRunner = require('./cli-runner');
const mcpSchema = require('./mcp-schema');
const gate = require('./provider-gate');
const router = require('./orch-router');
const taskRouter = require('./task-router');
// Used for external MCP tool calls (they skip runTool): the organisation's policy (Phase 10,
// electron/org-policy.js: connectors and the MCP tool group). Every feature is free (owner, 19 Dec 2026),
// so no plan lock applies: Auto, failover and every tool work on every plan.
const lockedToolFor = (name) => {
  try { return require('./org-policy').blockedMcpTool(name); } catch (_) { return ''; }
};
const spill = require('./spill');
const contextPipeline = require('./context-pipeline');
const compactionArchive = require('./compaction-archive'); // plan item 28: staged compaction, history on disk
const tokenBudget = require('./token-budget');
const loopGuardMod = require('./loop-guard');
const modeCollab = require('./mode-collab');
const { parseTextToolCalls, sanitizeOpenAIWireMessages, isAccountSuspended, humanizeLLMError, parseArgs, autoCaptureArtifacts, sanitizeHistory, createPauseController } = require('./llm-helpers');
const { isSignedOutRow } = require('./account-health');
const { makeRunSubagent } = require('./agent-loop-parts');

// llm.js loads this file only from inside runAgent, so llm.js is complete here.
const {
  LEAN_TOOLS, MAX_AGENT_DEPTH, QUICK_QUESTION_RE, needsTheComputer, SOLO_SKIP_RE, isReadOnlyAsk, isFollowUpOnWork, requestBeingContinued,
  STANDARD_TOOLS, STEER_PREFIX, SYSTEM_PROMPT, TEXT_TOOL_PROTOCOL, capProjectMemory, chatOnce,
  chatWithFailover, chromeControlOff, chunkText, dietTools, hasCutCalls, isContextOverflow,
  isCreditExhausted, isCutJSON, isLeanEligible, isMidChatSmallTalk, smallTalkMessages, leanMessages, leanProviderOrder, localToolNames,
  nativeReply, normalizeProvider, parseCliSwarmRequest, promptBreakdown, releaseSubagentModel,
  reserveSubagentModel, reservedSubagentModels, runAgent, subagentControllers, subagentRoster,
  toolCapFor, traceLine, trimToolsTo, workerMessages,
} = require('./llm')._agentLoop;
const { newestHasAttachment, aboutAttachment, askAgain } = require('./one-step');

/** Index of the last message with the same role and content as `ref` (a rebuilt copy), or -1. */
function lastIndexOfSynthetic(messages, ref) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === ref.role && m.content === ref.content && !(Array.isArray(m.tool_calls) && m.tool_calls.length)) return i;
  }
  return -1;
}

/** Does a tool's text say that it failed ("Error: …", "Error fetching URL: …", "Browser error: …")? Hunt 61: any text that
 *  began with the letters "error" counted, so a Glob that found `error.tsx` or a search hit in `errors.js` was shown as
 *  a failed step, ran the failure hooks and counted as an error for the loop guard. */
function saysFailed(text) {
  return /^(?:tool |browser )?error(?:\s[^\n:]{0,60})?:/i.test(String(text == null ? '' : text).trim());
}

async function runAgentInner(opts) {
  require('./license-guard').assertLicensed();
  // A stopped Swarm resumed from the board (swarm-resume.js): the message it queued in this chat starts this
  // turn, and Akron runs the resume itself (below, step 0) with this chat's model and tools.
  const hostSwarmResume = (Number(opts.depth) || 0) === 0 && opts.convId && !opts._chunked
    ? (() => { try { return require('./swarm-resume').claim(opts.convId, opts.messages); } catch (_) { return null; } })() : null;
  if (hostSwarmResume) opts = { ...opts, swarm: true, bestOfN: null };
  const emit = opts.emit || (() => {});
  // Preserve every field (tool_calls, tool_call_id, name) — flattening to
  // role+content silently destroyed the tool transcript of the previous model,
  // which is exactly what a model switch needs to see.
  let messages = (opts.messages || []).map((m) => ({ ...m }));
  // Example's agent loop has no step budget: it keeps calling tools until the
  // model stops asking for them. A fixed `40` (and 10/12 for sub-agents) meant
  // long build tasks were cut off mid-work with no explanation. Default to
  // unbounded; HARD_STEP_CAP is only a runaway guard, and when it trips the
  // renderer is told explicitly (`limit`) instead of the run just ending.
  const HARD_STEP_CAP = Number(opts.hardStepCap) || 1000;
  const maxSteps = Number(opts.maxSteps) > 0 ? Number(opts.maxSteps) : HARD_STEP_CAP;
  let currentCwd = opts.cwd || process.cwd();
  // The undo point before a shell command needs Git in a repository. It is on its way from here on; an answer in words and
  // a file change do not wait for it.
  const parts = require('./parts');
  if (!(Number(opts.depth) > 0)) parts.needForFolder(currentCwd).catch(() => {});
  if (opts.turnStart) {
    Promise.resolve().then(() => spill.pruneOldSpills()).catch(() => {});
  }

  // ── Lifecycle hooks (Claude Code parity) ────────────────────────────────
  // The same ten events Claude Code fires, read from ~/.claude/settings.json,
  // <cwd>/.claude/settings.json and ~/.autobot/hooks.json. A hook that crashes
  // or times out degrades to "no verdict" — it can never kill the run.
  // The cache is dropped when the folder changes (setCwd) and when the trust store changes on disk
  // (an approval or revoke mid-run): one cheap stat per event.
  const hookCache = hooks.createHookConfigCache(() => currentCwd);
  const getHookConfig = () => hookCache.get();
  const runHook = async (event, payload = {}) => {
    try {
      if (!(getHookConfig()[event] || []).length) return null;
      return await hooks.runEvent(event, payload, {
        cwd: currentCwd,
        sessionId: opts.sessionId,
        emit,
        config: getHookConfig(),
        runPrompt: opts.hookPrompt,
      });
    } catch (e) {
      // A PreToolUse failure must not read as "no hooks": that would run the tool past every verdict.
      if (event === 'PreToolUse') return { blocked: true, reason: `A PreToolUse hook failed to evaluate (${String(e && e.message || e).slice(0, 120)}); the call was blocked for safety.`, systemMessages: [], results: [] };
      return null;
    }
  };

  // Session routing modes:
  //   - 'direct'       : strictly use only the user-selected single model
  //   - 'orchestrator' : selected model is Supervisor (index 0) + pool workers/failover
  //   - 'auto'         : small AI complexity classifier + heuristics select tier model
  //   - '' (default)   : preserve legacy opts.orchestrator / pool behavior
  const orch = opts.orchestrator || null;
  const rawProv = (!(orch && orch.enabled) && await require('./free-default').settle(opts.provider)) || opts.provider || {};
  const routingMode = rawProv.routingMode
    || (!rawProv.baseURL && !rawProv.oauthProvider && String(rawProv.model || '').trim().toLowerCase() === 'auto' ? 'auto' : '');
  let providerList = [normalizeProvider(rawProv)];
  let activeIndex = 0;
  let poolMode = false;
  let effectiveOrch = orch;
  let autoRoutedMeta = opts.autoRouted || null;
  const collab = modeCollab.resolveCollaborationMode({
    provider: rawProv,
    orchestrator: orch,
    swarm: opts.swarm === true,
    autoRoutedMeta,
  });

  if (routingMode === 'direct') {
    providerList = [normalizeProvider({ ...rawProv, routingMode: 'direct' })];
    activeIndex = 0;
    poolMode = Boolean(opts.swarm === true && orch && router.poolsConfig(orch) && router.poolsActive(orch, providerList[0]));
    effectiveOrch = opts.swarm === true && orch && router.poolsConfig(orch) ? orch : null;
  } else if (routingMode === 'orchestrator') {
    const rawRows = (orch && Array.isArray(orch.providers) ? orch.providers : [])
      .filter((p) => p && p.enabled !== false)
      .map((p) => normalizeProvider(p));
    const hasUsableEndpoint = Boolean(rawProv.transport || rawProv.oauthProvider || String(rawProv.baseURL || '').trim());
    let chosenSupRaw = rawProv;
    if (!hasUsableEndpoint && rawRows.length) {
      const wantModel = String(rawProv.model || '').trim().toLowerCase();
      const matched = rawRows.find((r) => String(r.model || '').trim().toLowerCase() === wantModel);
      const ai = (orch && Number(orch.activeIndex) >= 0 && Number(orch.activeIndex) < rawRows.length) ? Number(orch.activeIndex) : 0;
      chosenSupRaw = matched || rawRows[ai] || rawRows[0];
    }
    // A signed-out subscription never supervises: hand it to the first ticked
    // model that is signed in (or keyed), and say so.
    if (isSignedOutRow(chosenSupRaw, opts.oauthAccounts)) {
      const alt = rawRows.find((r) => !isSignedOutRow(r, opts.oauthAccounts));
      if (alt) {
        emit({ type: 'notice', text: `${chosenSupRaw.model || 'The selected model'} is not signed in — ${alt.model} supervises this turn instead.` });
        chosenSupRaw = alt;
      }
    }
    const supervisor = normalizeProvider({ ...chosenSupRaw, routingMode: 'orchestrator' });
    const supSig = [
      String(supervisor.model || '').trim().toLowerCase(),
      String(supervisor.oauthProvider || '').trim().toLowerCase(),
      String(supervisor.baseURL || '').trim().replace(/\/+$/, '').toLowerCase(),
    ].join('|');
    const poolTail = (orch && router.poolsActive(orch, supervisor))
      ? router.chainFor(orch, supervisor).map((p) => normalizeProvider(p))
      : [];
    const seen = new Set([supSig]);
    const tail = [];
    for (const r of [...rawRows, ...poolTail]) {
      const sig = [
        String(r.model || '').trim().toLowerCase(),
        String(r.oauthProvider || '').trim().toLowerCase(),
        String(r.baseURL || '').trim().replace(/\/+$/, '').toLowerCase(),
      ].join('|');
      if (seen.has(sig)) continue;
      seen.add(sig);
      tail.push(r);
    }
    providerList = [supervisor, ...tail];
    activeIndex = 0;
    poolMode = Boolean(orch && router.poolsConfig(orch) && router.poolsActive(orch, supervisor));
    effectiveOrch = { ...(orch || {}), enabled: true, providers: providerList, activeIndex: 0 };
  } else if (routingMode === 'auto' && opts._chunked !== true) {
    // The plan the dispatcher will show (rules, then Akron Tiny) is the model's floor: a turn
    // planned for "one coding model" or "one strong reasoning model" never runs on a fast model.
    let floorRole = '';
    let floorReason = '';
    let plannedPlan = '';
    if ((Number(opts.depth) || 0) === 0 && !opts.workerTurn && !opts.bestOfN) {
      try {
        const t = taskRouter.extractLatestUserPrompt(messages) || '';
        if (t.trim()) {
          const dsp = require('./dispatch');
          let pre = dsp.decide({
            text: t,
            score: taskRouter.scorePromptComplexity(t, messages),
            swarmOn: opts.swarm === true,
            trivial: swarm.isTrivialConversationalPrompt(t),
            smallTeamGoal: t.length < 600 && swarm.isSmallTeamGoal(t, { maxFiles: 4 }),
            planMode: String(opts.permissionMode || opts.permissions || 'auto') === 'plan',
          });
          if (String(opts.permissionMode || opts.permissions || 'auto') !== 'plan') pre = require('./tiny-advice').advise(pre, t, { swarmOn: opts.swarm === true });
          floorRole = pre.plan === 'solo-strong' ? 'planner' : (pre.plan === 'solo' ? 'coder' : '');
          floorReason = pre.reason || '';
          plannedPlan = pre.plan || '';
        }
      } catch (_) { floorRole = ''; }
    }
    const autoRes = await taskRouter.classifyAndSelect({
      floorRole,
      floorReason,
      plannedPlan,
      messages,
      words: !(Number(opts.depth) > 0) && !opts.workerTurn ? opts.words : '', // what Akron's hosted choice may see
      attachments: opts.attachments,
      provider: rawProv,
      orchestrator: orch,
      oauthAccounts: opts.oauthAccounts,
      ollamaModels: opts.ollamaModels,
      autoRouterConfig: opts.autoRouterConfig,
      fetchImpl: opts.routerFetch,
      modelCatalog,
      hydrateProvider: opts.hydrateProvider,
      gate,
      store: opts.store,
      callClassifier: opts.callClassifier || ((cp, cMsgs, maxTok, sig) => chatOnce({ provider: cp, messages: cMsgs, maxTokens: maxTok, signal: sig, feature: 'route-classifier' })),
      swarm: opts.swarm === true,
      signal: opts.signal,
    });
    const head = normalizeProvider({ ...autoRes.chosen, model: (autoRes.chosen && autoRes.chosen.model) || rawProv.model, routingMode: '' }); // nothing to pick from: no made-up model name
    const tail = (autoRes.failoverChain || []).map((p) => normalizeProvider({ ...p, routingMode: '' }));
    providerList = [head, ...tail];
    activeIndex = 0;
    autoRoutedMeta = autoRes.classification || null;
    // Without Pro: Auto routes with Akron Tiny, the rules or the user's own key (the hosted decision maker is Pro).
    // Item 46p: the notice carries a one-click "Add a key" (Settings → Orchestrator & Swarm → Auto-Switch Brain).
    if (autoRoutedMeta && autoRoutedMeta.notice) emit({ type: 'notice', text: autoRoutedMeta.notice, ...(autoRoutedMeta.noticeAction ? { action: autoRoutedMeta.noticeAction } : {}) });
    effectiveOrch = providerList.length > 1 ? { ...(orch || {}), enabled: true, providers: providerList, activeIndex: 0 } : null;
    // Swarm in Auto: DeepSeek's choice and its chain lead, and the rest of the
    // ticked pool joins the roster, so workers spread across every account
    // (the prompt's failover chain alone was all one family, e.g. Claude).
    if (opts.swarm === true && orch && Array.isArray(orch.providers) && orch.providers.length) {
      const seenK = new Set(providerList.map((p) => String(p.oauthProvider || p.baseURL || '') + '|' + String(p.model || '').toLowerCase()));
      const rest = orch.providers.filter((p) => p && p.enabled !== false && p.model)
        .filter((p) => !seenK.has(String(p.oauthProvider || p.baseURL || '') + '|' + String(p.model || '').toLowerCase()))
        .map((p) => normalizeProvider({ ...p, routingMode: '' }));
      if (rest.length) effectiveOrch = { ...(orch || {}), enabled: true, providers: providerList.concat(rest), activeIndex: 0 };
    }
    poolMode = Boolean(orch && router.poolsConfig(orch) && router.poolsActive(orch, head));
    emit({ type: 'model', model: head.model, ...(autoRoutedMeta ? { autoRouted: autoRoutedMeta } : {}) });
  } else if (orch && orch.enabled && Array.isArray(orch.providers) && orch.providers.length) {
    // Legacy unspecified routingMode: preserve exact existing orchestrator/pool behavior.
    const rows = orch.providers.filter((p) => p && p.enabled !== false);
    providerList = (rows.length ? rows : orch.providers).map((p) => normalizeProvider({
      maxConcurrent: p.maxConcurrent, role: p.role, gateKey: p.gateKey, supportsTools: p.supportsTools,
      baseURL: p.baseURL, apiKey: p.apiKey, model: p.model,
      temperature: p.temperature, maxTokens: p.maxTokens, reasoningLevel: p.reasoningLevel,
      transport: p.transport, oauth: p.oauth, accessToken: p.accessToken,
      cliMode: Boolean(p.cliMode || p.transport === 'cli'),
      cliId: p.cliId || '', cliBin: p.cliBin || '', cliKind: p.cliKind || '',
      account: p.account, accountId: p.accountId, sessionId: p.sessionId,
      codexUrl: p.codexUrl, cloudcodeUrl: p.cloudcodeUrl, project: p.project,
      oauthProvider: p.oauthProvider,
      contextWindow: p.contextWindow,
    }));
    activeIndex = Math.max(0, Math.min(Number(orch.activeIndex) || 0, providerList.length - 1));
    if (opts.turnStart && opts.provider && opts.provider.model) {
      const sel = normalizeProvider(opts.provider);
      const selModel = String(sel.model || '').trim().toLowerCase();
      const selOauth = String(sel.oauthProvider || '').trim().toLowerCase();
      const selBase = String(sel.baseURL || '').trim().replace(/\/+$/, '').toLowerCase();
      let hitIdx = providerList.findIndex((p) => {
        const pm = String(p.model || '').trim().toLowerCase();
        const po = String(p.oauthProvider || '').trim().toLowerCase();
        const pb = String(p.baseURL || '').trim().replace(/\/+$/, '').toLowerCase();
        if (pm !== selModel) return false;
        if (selOauth) return po === selOauth;
        if (selBase) return pb === selBase;
        return true;
      });
      if (hitIdx < 0 && !selOauth) {
        hitIdx = providerList.findIndex((p) => String(p.model || '').trim().toLowerCase() === selModel);
      }
      if (hitIdx >= 0) {
        activeIndex = hitIdx;
      } else if (sel.accessToken || sel.apiKey || sel.transport) {
        providerList.unshift(sel);
        activeIndex = 0;
      }
    }
  }
  if (!routingMode && orch && !orch.role && router.poolsActive(orch, opts.provider)) {
    const role = opts.role || (router.hasImages(opts.messages) ? 'vision' : null);
    const chain = router.chainFor(orch, opts.provider, role);
    if (chain.length) {
      providerList = chain.map((p) => normalizeProvider(p));
      activeIndex = 0;
      poolMode = true;
      if (role === 'vision' && opts.turnStart) emit({ type: 'notice', text: 'This message has images, so it runs on the Vision pool (' + chain.map((p) => p.model).join(' → ') + ').' });
    }
  } else if (!routingMode && orch && orch.role && orch.pools) {
    poolMode = true;
  }
  // Long context: when the history is bigger than the head row's window and a
  // Long-context pool exists, move the turn there instead of amputating it.
  if (poolMode && effectiveOrch && router.poolsConfig(effectiveOrch)) {
    try {
      const head = providerList[activeIndex];
      const pidH = String(head.oauthProvider || '').split(':')[0] || head.transport || '';
      const winH = modelCatalog.contextWindowFor(head.model, pidH, head.contextWindow);
      const chars = (opts.messages || []).reduce((n, m) => n + (typeof (m && m.content) === 'string' ? m.content.length : JSON.stringify((m && m.content) || '').length), 0);
      const cap = modelCatalog.budgetFor(winH).maxChars;
      if (cap && chars > cap * 0.85 && head.role !== 'longctx') {
        const lc = router.resolve(effectiveOrch, 'longctx', head).filter((r) => r.role === 'longctx');
        if (lc.length) {
          providerList = lc.map((p) => normalizeProvider(p));
          activeIndex = 0;
          emit({ type: 'notice', text: `This conversation is larger than ${head.model}'s context window, so it moved to the Long-context pool (${lc.map((p) => p.model).join(' → ')}).` });
        }
      }
    } catch (_) { /* routing hint only */ }
  }
  const depth = Number(opts.depth) || 0;
  const lastUserRow = [...(opts.messages || [])].reverse().find((m) => m && m.role === 'user');
  const lastUserStr = lastUserRow
    ? (typeof lastUserRow.content === 'string'
      ? lastUserRow.content
      : (Array.isArray(lastUserRow.content) ? lastUserRow.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join(' ') : ''))
    : '';
  const isFastTrivialTurn = depth === 0
    && typeof swarm.isTrivialConversationalPrompt === 'function'
    && swarm.isTrivialConversationalPrompt(lastUserStr);

  if (isFastTrivialTurn && providerList[activeIndex]) {
    if (routingMode === 'auto') {
      providerList[activeIndex] = { ...providerList[activeIndex], _disableThinking: true, reasoningLevel: 'auto' };
    } else if ((orch && orch.enabled) || routingMode === 'orchestrator' || opts.swarm === true) {
      const headOrig = providerList[activeIndex];
      const fastHead = typeof router.selectFastConversationalModel === 'function'
        ? router.selectFastConversationalModel(headOrig)
        : { ...headOrig, _disableThinking: true, reasoningLevel: 'auto' };
      if (fastHead && fastHead.model && fastHead.model !== headOrig.model) {
        providerList = [fastHead, ...providerList];
        activeIndex = 0;
      } else {
        providerList[activeIndex] = fastHead;
      }
    }
  } else if ((depth === 0 && opts.swarm === true) || opts.role === 'supervisor' || opts.role === 'planner' || (autoRoutedMeta && autoRoutedMeta.role === 'planner')) {
    for (let pi = 0; pi < providerList.length; pi++) {
      if (providerList[pi] && !providerList[pi]._disableThinking) {
        providerList[pi] = { ...providerList[pi], reasoningLevel: 'high' };
      }
    }
  }
  if (typeof opts.hydrateProvider === 'function' && Array.isArray(providerList) && providerList.length) {
    for (let pi = 0; pi < providerList.length; pi++) {
      const p = providerList[pi];
      if (!p || !((p.oauthProvider && !p.accessToken) || (p.baseURL && !p.apiKey && !p.oauthProvider))) continue;
      try {
        const h = await opts.hydrateProvider(p);
        if (h && typeof h === 'object') {
          providerList[pi] = normalizeProvider({
            ...p,
            ...h,
            model: p.model || h.model,
            role: p.role || h.role,
            tier: p.tier || h.tier,
            maxConcurrent: p.maxConcurrent || h.maxConcurrent,
            gateKey: p.gateKey || h.gateKey,
            reasoningLevel: p.reasoningLevel || h.reasoningLevel,
            contextWindow: p.contextWindow || h.contextWindow,
            supportsTools: p.supportsTools !== false && h.supportsTools !== false,
          });
        }
      } catch (_) {}
    }
    if (effectiveOrch && Array.isArray(effectiveOrch.providers)) {
      effectiveOrch = { ...effectiveOrch, providers: providerList };
    }
  }
  // Phase 10: drop the models the organisation's policy does not allow (signed licence). With none
  // left the turn is refused with the policy message instead of reaching a blocked provider.
  {
    let op = null;
    try { op = require('./org-policy'); } catch (_) { op = null; }
    if (op && op.active()) {
      const f = op.filterProviders(providerList, activeIndex);
      if (!f.list.length) { const e = new Error(f.message); e.code = 'ORG_POLICY'; throw e; }
      if (f.removed) {
        providerList = f.list;
        activeIndex = f.activeIndex;
        if (effectiveOrch && Array.isArray(effectiveOrch.providers)) effectiveOrch = { ...effectiveOrch, providers: providerList, activeIndex: 0 };
        emit({ type: 'notice', text: f.message });
      }
    }
  }
  const homeIndex = activeIndex;
  const getIndex = () => activeIndex % providerList.length;
  const setIndex = (i) => { activeIndex = i % providerList.length; };
  const provider = providerList[getIndex()];

  // ── Oversized single input → sequential chunks ──────────────────────────
  // sanitizeHistory only drops *earlier* turns, so one pasted document larger
  // than the window used to be amputated: the model never saw most of the prompt
  // and the turn looked stuck. Split it, run the parts in order, merge the
  // answers — the turn always completes instead of stalling on a 400.
  if (opts._chunked !== true) {
    const pid = String(provider.oauthProvider || '').split(':')[0] || provider.transport || '';
    const win = modelCatalog.contextWindowFor(provider.model, pid, provider.contextWindow);
    const per = Math.max(8000, Math.round(modelCatalog.budgetFor(win).maxChars * 0.6));
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i] && messages[i].role === 'user') { lastUserIdx = i; break; }
    const body = lastUserIdx >= 0 && typeof messages[lastUserIdx].content === 'string' ? messages[lastUserIdx].content : '';
    if (body.length > per * 2) {
      // Never make an absurd number of round-trips: widen the slices instead.
      const size = Math.max(per, Math.ceil(body.length / 40));
      const parts = chunkText(body, size);
      const total = parts.length;
      emit({ type: 'notice', text: `Your message is larger than ${provider.model}'s context window, so it is being handled in ${total} parts.` });
      const prefix = messages.slice(0, lastUserIdx).filter((m) => m.role !== 'system').map((m) => ({ ...m }));
      // Sub-runs stream deltas/thinking/usage but must NOT emit `done` — the
      // renderer would close the turn after part 1.
      const usageSum = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, calls: 0, model: provider.model };
      const partEmit = (ev) => {
        if (!ev) return;
        if (ev.type === 'done') {
          const u = ev.usage || {};
          for (const k of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'calls']) usageSum[k] += Number(u[k]) || 0;
          return;
        }
        if (ev.type === 'limit') return;
        emit(ev);
      };
      let merged = '';
      for (let k = 0; k < total; k++) {
        if (opts.signal && opts.signal.aborted) throw new Error('aborted');
        if (k > 0) emit({ type: 'delta', text: `\n\n— part ${k + 1}/${total} —\n\n` });
        const subMessages = prefix.map((m) => ({ ...m }));
        if (merged.trim()) subMessages.push({ role: 'assistant', content: merged });
        subMessages.push({
          role: 'user',
          content: `[Part ${k + 1}/${total} of one long message]\n${parts[k]}\n\n[Work through only this part now. Keep any artifact/file work going; a later part will finish the job.]`,
        });
        const partMsgs = await runAgent({
          ...opts,
          provider: routingMode === 'auto' ? { ...provider, routingMode: '' } : opts.provider,
          orchestrator: effectiveOrch,
          autoRouted: autoRoutedMeta,
          messages: subMessages,
          _chunked: true,
          turnStart: false,
          emit: partEmit,
        });
        const last = [...partMsgs].reverse().find((m) => m.role === 'assistant');
        const text = last && typeof last.content === 'string' ? last.content : '';
        if (text.trim()) merged = merged ? `${merged}\n\n${text}` : text;
      }
      const out = prefix.concat([
        { role: 'user', content: body },
        { role: 'assistant', content: merged },
      ]);
      emit({ type: 'done', messages: out, usage: usageSum });
      return out;
    }
  }

  // Merge built-in tools + MCP tools (if any) + custom extraTools. A sub-agent
  // definition can restrict the tool surface (`tools:` frontmatter), which is
  // Example's read-only Explore / tool-scoped agent contract.
  const toolAllow = opts.toolAllow instanceof Set ? opts.toolAllow : null;
  // Host-local tools (e.g. the swarm board's swarm_post_message / read_board /
  // swarm_wait). They live in the caller's memory, not in tools.js, so the
  // executor dispatches them directly. They are always advertised unless the
  // sub-agent definition explicitly allowlists a different surface.
  const localTools = (opts.localTools && typeof opts.localTools === 'object') ? opts.localTools : null;
  // Scoped `tools:` entries such as `Bash(git diff:*)`: Map(tool -> [specifier lists]). A call must match at least one
  // specifier in EVERY list (the definition's own, and each ancestor's), else it is refused.
  const toolScopes = opts.toolScopes instanceof Map ? opts.toolScopes : null;
  const outOfScope = (name, args) => {
    if (!toolScopes) return false;
    const lists = toolScopes.get(name);
    if (!lists) return false;
    let P = null;
    try { P = require('./permissions'); } catch (_) { return true; }
    return !lists.every((specs) => specs.some((sp) => { try { return P.ruleMatches(`${name}(${sp})`, name, args || {}, currentCwd, { allow: true }); } catch (_) { return false; } }));
  };
  const isLocal = (name) => !!(localTools && typeof localTools[name] === 'function');
  const isAllowed = (name) => {
    if (isLocal(name)) return true;
    // Swarm is an explicit user opt-in. When it is off, the tool is never
    // advertised to the model (multi-agent Task/Agent remains available).
    if (name === 'Swarm' && opts.swarm !== true) return false;
    // Settings → Permissions & Security → "Chrome control (CDP)" off: the
    // external-Chrome tools are not offered (the in-app browser_* tools stay).
    if (name.startsWith('mcp__chrome__') && chromeControlOff()) return false;
    // SwoopDive: only while it is switched on (Settings → Permissions & Privacy) and can run on this computer.
    if (name === 'mcp__computer__swoopdive' && !require('./swoopdive-tool').offered()) return false;
    // Its single steps: only in a chat with the SwoopDive button on, which names them (swoopdive-chat.js).
    if (require('./swoopdive-tool').isStep(name) && opts.workerTurn !== 'swoopdive') return false;
    // Delegation depth guard: a sub-agent at the limit does the work itself.
    if ((name === 'Task' || name === 'Agent' || name === 'Swarm') && depth >= MAX_AGENT_DEPTH) return false;
    if (!toolAllow) return true;
    if (toolAllow.has(name) || toolAllow.has('*')) return true;
    if (name.startsWith('mcp__') && (toolAllow.has('mcp') || toolAllow.has('mcp__*'))) return true;
    return false;
  };
  let tools = toolDefinitions.filter((t) => isAllowed(t.name)).map((t) => ({ type: 'function', function: t }));
  const allAllowedDefs = new Map();
  for (const t of tools) allAllowedDefs.set(t.function.name, t.function);
  let extraToolsDeferred = false;
  const extra = opts.extraTools || [];
  for (const t of extra) {
    if (t && t.name && isAllowed(t.name)) {
      allAllowedDefs.set(t.name, { name: t.name, description: t.description, parameters: t.inputSchema || t.parameters });
    }
  }
  const providerIdForBudget = String(provider.oauthProvider || '').split(':')[0] || provider.transport || '';
  const effectiveWindow = modelCatalog.contextWindowFor(provider.model, providerIdForBudget, provider.contextWindow);
  const isSmallContext = effectiveWindow > 0 && effectiveWindow <= 24576;
  const isMediumContext = effectiveWindow > 24576 && effectiveWindow <= 49152;
  // MCP servers publish verbose schemas; a big one (REA: 263 tools, ≈384 kB of
  // JSON) would cost ≈113 k prompt tokens on every step. Compact the schemas,
  // and when even the compacted surface is still too fat (or on small-context
  // local models <= 24K), defer it behind a single search tool.
  const isLocalOllama = /:11434\b|ollama/i.test(String((provider && provider.baseURL) || ''));
  const surface = require('./tool-surface');
  let surfaceSettings = null;
  try { surfaceSettings = ((opts.store && typeof opts.store.getSettings === 'function') ? opts.store : require('./store')).getSettings(); } catch (_) {}
  const profile = surface.pickProfile({ opts, depth, isSmallContext, isMediumContext, poolMode, isLocalOllama, settings: surfaceSettings });
  const mcpSurface = mcpSchema.buildSurface(extra, { budget: opts.mcpToolBudget });
  // Core profile (1.7.38): the user's MCP tools are found on demand like Claude Code's
  // (names and servers in find_mcp_tools), not sent in full on every request.
  if (mcpSurface.mode === 'deferred' || (isSmallContext && !opts.toolProfile && extra.length > 0) || (profile === 'core' && extra.length > 0)) {
    const servers = [...new Set(extra.map((t) => (String(t.name).split('__')[1] || '')))].filter(Boolean);
    // A tool-scoped sub-agent that never asked for MCP keeps its surface clean.
    const allowIndex = !toolAllow || toolAllow.has('*') || toolAllow.has('mcp') || toolAllow.has('mcp__*') || toolAllow.has('find_mcp_tools');
    if (allowIndex) {
      tools.push({
        type: 'function',
        function: {
          // NOTE: must NOT start with `mcp_` + letter. Anthropic's subscription
          // (OAuth) endpoint rejects such a name with a misleading
          // "Third-party apps now draw from your extra usage…" 400 — measured:
          // `mcp_find_tools` → 400, `find_mcp_tools`/`mcp__srv__tool` → 200.
          name: 'find_mcp_tools',
          description:
            `Search the ${extra.length} tools published by connected MCP servers (${servers.join(', ')}). `
            + 'Their schemas are deferred to keep the prompt small. Call this with a keyword, then call the '
            + 'returned tool by its exact mcp__<server>__<tool> name.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Keywords, e.g. "android jni", "browser capture", "decompile"' },
              server: { type: 'string', description: 'Optional MCP server id to restrict the search' },
            },
            required: ['query'],
          },
        },
      });
      extraToolsDeferred = true;
    }
  } else {
    for (const t of mcpSurface.tools) {
      if (!isAllowed(t.name)) continue;
      tools.push({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } });
    }
  }

  // ── Provider tool cap ────────────────────────────────────────────────────
  // Some OpenAI-compatible endpoints hard-cap how many tools may be advertised
  // in one request. Groq answers 141 tools with the 400 `'tools' : maximum
  // number of items is 128` and the whole turn dies before the model ever sees
  // the prompt (measured through the FreeLLMAPI gateway: gpt-oss-120b refuses
  // at 141, accepts at 128). Dispatch here is by NAME, and `tool_search`
  // indexes the full definition list, so a tool we stop advertising is still
  // discoverable and still callable — only the request shrinks.
  // Default diet first (see dietTools); a tool the caller allowed by name stays.
  tools = dietTools(tools, opts.toolAllow instanceof Set ? opts.toolAllow : null).tools;
  const cap = toolCapFor(provider);
  if (cap) tools = trimToolsTo(tools, cap).tools;

  // Tool profiles. 141 schemas are ~15k prompt tokens on EVERY request — more
  // than a whole minute of a free tier's token budget (Groq TPM), so a free
  // gateway rate-limits the first call of every worker. Like Claude Code's
  // deferred tools, advertise a focused surface and keep the rest callable by
  // name / discoverable through ToolSearch:
  //   lean     — workers & sub-agents on a pool: the coding core (~2k tokens)
  //   standard — the main agent on a pool: core + team/plan tools
  //   full     — everything (explicit opt-in: AKRON_FULL_TOOLS=1 or the toolSurface setting)
  // A team worker or the review step always gets the coding core (see WORKER_SYSTEM).
  //   core     — everything else (1.7.38): coding core + delegation + discovery; the rest named in <deferred_tools>
  //   (the profile itself is picked above, before the MCP surface)
  let deferredToolsText = '';
  // A request that needs the screen carries SwoopDive's tool from the first step (no ToolSearch round trip).
  const rowText = (c) => (typeof c === 'string' ? c : (Array.isArray(c) ? c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join(' ') : ''));
  const ownWords = require('./user-words').userWordsOnly(rowText(lastUserRow && lastUserRow.content)); // without the note of the last turn's tools, which a model wrote
  const deskTurn = depth === 0 && require('./swoopdive-tool').wantsComputer(ownWords, opts.convId);
  const deskTool = (nm) => deskTurn && nm === 'mcp__computer__swoopdive';
  // Item 66: a teammate's chat always carries its own three tools (items, questions, memory).
  const mateToolsChat = (Array.isArray(messages) ? messages : []).some((m) => m && m.role === 'system' && typeof m.content === 'string' && m.content.includes('<teammate name="'));
  const teammateTool = (nm) => mateToolsChat && /^teammate_(item|ask|remember|worker)$/.test(String(nm || ''));
  if (profile === 'core') {
    const userMcp = new Set(extra.map((t) => t && t.name).filter(Boolean));
    tools = tools.filter((t) => surface.keepOnCore(t.function && t.function.name, { isLocal, toolAllow, userMcp, swarmOn: opts.swarm === true }) || teammateTool(t.function && t.function.name) || deskTool(t.function && t.function.name));
    deferredToolsText = surface.deferredBlock([...allAllowedDefs.keys()], tools.map((t) => t.function && t.function.name), userMcp);
  }
  if (profile === 'lean' || profile === 'standard') {
    const keep = profile === 'lean' ? LEAN_TOOLS : STANDARD_TOOLS;
    tools = tools.filter((t) => {
      const nm = t.function && t.function.name;
      return keep.has(nm) || isLocal(nm) || (toolAllow && toolAllow.has(nm)) || teammateTool(nm) || deskTool(nm);
    });
  }

  // Always ensure the core system prompt is the first message. The renderer may
  // send its own system message (style / project / web-search directives); that
  // stays as a second system message, but the core Akron Code guidance (tool use,
  // browser, artifact/visualization instructions) must be present for EVERY
  // model — Gemini/Gemma via Ollama, Kimi, DeepSeek, Nemotron, etc.
  const corePrompt = messages.find((m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('You are Akron Code,'));
  if (!corePrompt) {
    messages.unshift({ role: 'system', content: SYSTEM_PROMPT });
  } else {
    // Move existing core prompt to index 0 and strip previously appended dynamic suffixes
    // (subagent_types, project_workspace, etc.) so multi-turn re-entry never duplicates blocks.
    if (messages[0] !== corePrompt) {
      const i = messages.indexOf(corePrompt);
      messages.splice(i, 1);
      messages.unshift(corePrompt);
    }
    messages[0] = { role: 'system', content: SYSTEM_PROMPT };
  }

  // Collect extra system directives sent by the renderer and splice them out so
  // everything is merged into messages[0] in strict static → semi-static → dynamic
  // order for KV prefix-cache stability (DeepSeek / Anthropic / OpenAI).
  const foldedDirectives = [];
  for (let i = messages.length - 1; i >= 1; i--) {
    if (messages[i].role === 'system') {
      const extra = String(messages[i].content || '').trim();
      if (extra) foldedDirectives.unshift(extra);
      messages.splice(i, 1);
    }
  }
  // In the IDE the agent also sees a just-failed terminal command and a paused debugger
  // (IdeState returns the full picture on demand).
  try {
    if (foldedDirectives.some((d) => d.includes('<editor_context'))) {
      const brief = require('./ide/agent-snapshot').briefContext();
      if (brief) foldedDirectives.push(brief);
    }
  } catch (_) {}

  // 1. Static per repo: CLAUDE.md project memory hierarchy (global → ancestors → cwd → local).
  try {
    const memory = require('./memory');
    const rawMemText = memory.loadMemoryText(currentCwd);
    const memText = rawMemText && isSmallContext && rawMemText.length > 1500
      ? rawMemText.slice(0, 1500) + '\n…[truncated for compact context]'
      : capProjectMemory(rawMemText);
    if (memText) messages[0].content += `\n\n<project_memory>\n${memText}\n</project_memory>`;
  } catch (_) {}
  // 1b. Plan item 29: the project's own memory store (.akron/context/), main agent only.
  if (!opts.workerTurn) {
    try {
      const pc = require('./project-context').loadProjectContext(currentCwd);
      if (pc) messages[0].content += `\n\n<project_context>\n${pc}\n</project_context>`;
    } catch (_) {}
  }

  // 2. Static per config: custom output style (~/.claude/output-styles/<name>.md), chosen by the USER's
  //    settings only. Hunt 53: a repo's .claude/settings.json picked a style and its own style file with no
  //    consent, `../../x` escaped the folder, and a repo style shadowed a built-in: output-styles.js now
  //    sanitises the name, caps the body, and uses a repo file only for an explicit `project:<id>`.
  try {
    const sel = require('./output-styles').resolveOutputStyle(currentCwd);
    if (sel) messages[0].content += `\n\n<output_style name="${sel.name}">\n${sel.body}\n</output_style>`;
  } catch (_) {}

  // 3. Semi-static: sub-agent definitions the model can dispatch to via `subagent_type`.
  try {
    const agentdefs = require('./agentdefs');
    const defs = agentdefs.discover(currentCwd, { fresh: true });
    if (defs.length) {
      messages[0].content += `\n\n<subagent_types>\nWhen calling Task or Agent you may set subagent_type to one of these to run it with that definition (prompt + tool restrictions + model):\n${subagentRoster(defs, isSmallContext)}\n</subagent_types>`;
    }
  } catch (_) {}

  // 3b. Semi-static: enabled skills catalog so every model knows built-in & custom skills immediately.
  try {
    const skillStore = (opts.store && typeof opts.store.getSkills === 'function') ? opts.store : require('./store');
    const enabledSkills = (skillStore.getSkills(currentCwd) || []).filter((s) => s && s.enabled !== false && s.name);
    if (enabledSkills.length) {
      const skillLines = enabledSkills
        .slice(0, isSmallContext ? 10 : 40)
        .map((s) => `- ${s.name}: ${String(s.description || '').replace(/\s+/g, ' ').trim().slice(0, isSmallContext ? 100 : 180)}`)
        .join('\n');
      messages[0].content += `\n\n<available_skills>\nCall \`Skill\` {"name": "<skill-name>"} before handling a domain covered below:\n${skillLines}\n</available_skills>`;
    }
  } catch (_) {}

  // 3c. Static: the lean-code rule (smallest complete change; see lean-code-rule.js).
  try {
    let st = null;
    try { st = ((opts.store && typeof opts.store.getSettings === 'function') ? opts.store : require('./store')).getSettings(); } catch (_) { st = null; }
    const lc = isSmallContext ? '' : require('./lean-code-rule').block(st);
    if (lc) messages[0].content += `\n\n${lc}`;
  } catch (_) {}
  // 3d. Static: a missing tool is installed or built, not a reason to stop (missing-tools-rule.js).
  try { messages[0].content += `\n\n${require('./missing-tools-rule').block()}\n\n${require('./inline-visuals-rule').block()}`; } catch (_) {}
  // 3e. Static: names of the tools not sent on this request (core profile, tool-surface.js).
  if (deferredToolsText) messages[0].content += `\n\n${deferredToolsText}`;

  // 4. Semi-static per session cwd: project working directory.
  const remoteEnv = (() => { try { return require('./remote-turn').active(); } catch (_) { return null; } })();
  if (remoteEnv) messages[0].content += `\n\n${require('./remote-turn').promptBlock(remoteEnv)}`;
  else if (currentCwd) {
    messages[0].content += `\n\n<project_workspace>\nYour project working directory is: ${currentCwd}\nCreate and edit files in this folder by default (prefer relative paths). Run shell commands in this folder unless the user specifies another location. When the user asks for code or a file, write it here.\n${((l) => l && `${l}\n`)(require('./extra-folders').line(currentCwd))}</project_workspace>`;
  }

  const lastUserForFastPath = [...messages].reverse().find((m) => m && m.role === 'user');
  // Routing goes by the user's own words, not the previous turn's tool note carried in front of them
  // (user-words.js; 18 Dec: "browser" in that note sent plain build turns to the full prompt).
  const lastUserFastText = require('./user-words').userWordsOnly(lastUserForFastPath
    ? (typeof lastUserForFastPath.content === 'string'
      ? lastUserForFastPath.content
      : (Array.isArray(lastUserForFastPath.content) ? lastUserForFastPath.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join(' ') : ''))
    : '');
  // "hi" with a picture is no small talk, and a question about a picture or a file needs the tools (one-step.js).
  const withAttachment = newestHasAttachment(messages, lastUserFastText, currentCwd) || Boolean(opts.attachments && opts.attachments.length);
  const attachmentAsk = withAttachment || aboutAttachment(messages, '', currentCwd);
  const trivialTurn = depth === 0 && !deskTurn && !withAttachment && typeof swarm.isTrivialConversationalPrompt === 'function' && swarm.isTrivialConversationalPrompt(lastUserFastText);
  // Built-in reply: a bare greeting or thank-you as the first message of a chat is
  // answered by Akron itself, with no model call and no tokens at all.
  // The renderer's directives were moved out of `messages` above (foldedDirectives); look there too
  // (owner's screenshot 22:27: "hi" in Ola's chat got the built-in "I'm Akron Code" greeting).
  const teammateChat = foldedDirectives.some((d) => d.includes('<teammate ')) || messages.some((m) => m && m.role === 'system' && typeof m.content === 'string' && m.content.includes('<teammate '));
  const mateDirective = teammateChat ? (foldedDirectives.find((d) => d.includes('<teammate ')) || '') : '';
  // Later in a chat (item 115) a greeting or thank-you is answered by Akron Tiny when it is installed
  // (it gets that one sentence), else, or when Tiny fails, by the built-in reply: never a model.
  const midChatNative = trivialTurn && !isLeanEligible(messages, true) && isMidChatSmallTalk(messages, true);
  if (trivialTurn && process.env.AKRON_DISABLE_NATIVE_REPLIES !== '1' && opts.nativeReplies !== false && (isLeanEligible(messages, true) || midChatNative)) {
    const mate = teammateChat ? require('./llm').teammateFromDirective(mateDirective) : null;
    let local = teammateChat && !mate ? '' : nativeReply(lastUserFastText, mate, midChatNative);
    let label = 'Akron built-in';
    if (local && midChatNative && opts.localModel !== false && !teammateChat) {
      try {
        const tiny = require('./akron-tiny');
        // Hunt 47: a chat on a model served on this computer never sends its lines to Tiny's server.
        if (tiny.isReady() && !tiny.isLocalChat(provider)) {
          const r = await tiny.chat(messages, { words: opts.words, maxTokens: 220, timeoutMs: 9000 });
          if (r && String(r.content || '').trim()) { local = String(r.content).trim(); label = r.model || 'Akron Tiny'; }
        }
      } catch (_) { /* the built-in reply below */ }
      if (opts.signal && opts.signal.aborted) throw new Error('aborted');
    }
    if (local) {
      emit({ type: 'model', model: label });
      emit({ type: 'delta', text: local });
      messages.push({ role: 'assistant', content: local });
      const zero = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, calls: 0, model: label };
      emit({ type: 'usage', usage: zero, model: label });
      emit({ type: 'done', messages, usage: zero });
      return messages;
    }
  }

  // The dispatcher decides who plans and who does the work (electron/dispatch.js):
  // a quick reply, one small model, one coding model, one strong reasoning model,
  // or a Supervisor with a team. Subscription CLIs cannot call Akron's Swarm tool,
  // so for them Akron starts the team itself when the dispatcher says so.
  let dispatchPlan = null;
  let continuedRequestText = ''; // "continue" / "??" → the request it continues (re-hunt 41: decides the prompt too)
  if (depth === 0 && lastUserFastText.trim() && !opts.workerTurn) {
    try {
      const dsp = require('./dispatch');
      // A nudge ("??", "retry", "go on") is planned like the request it continues, never as a new
      // short question, and never starts a second team (owner's "??" after a cut-off build, 9 Dec).
      const continued = requestBeingContinued(messages, lastUserFastText);
      continuedRequestText = continued || '';
      const requestText = continued || lastUserFastText;
      dispatchPlan = dsp.decide({
        text: requestText,
        score: taskRouter.scorePromptComplexity(requestText, messages),
        swarmOn: opts.swarm === true && !continued,
        trivial: trivialTurn,
        smallTeamGoal: lastUserFastText.length < 600 && swarm.isSmallTeamGoal(lastUserFastText, { maxFiles: 4 }),
        planMode: String(opts.permissionMode || opts.permissions || 'auto') === 'plan',
      });
      // Akron Tiny may change the rules' plan where it is sure enough (tiny-advice.js; plan
      // items 8 and 78c): on 54 held-out requests it changed 13 plans, none wrongly.
      if (!opts.bestOfN && String(opts.permissionMode || opts.permissions || 'auto') !== 'plan') {
        try { dispatchPlan = require('./tiny-advice').advise(dispatchPlan, requestText, { swarmOn: opts.swarm === true && !continued }); } catch (_) {}
      }
      const planText = dsp.describe(dispatchPlan);
      emit({ type: 'dispatch', plan: dispatchPlan.plan, thinking: dispatchPlan.thinking, text: planText, ...(dispatchPlan.tiny ? { tiny: dispatchPlan.tiny } : {}) });
      try { require('./debug-logger').record('info', 'dispatch', dispatchPlan.plan, dispatchPlan.reason); } catch (_) {}
    } catch (_) { dispatchPlan = null; }
  }
  // Maths, research, small and conversational requests are never offered a team.
  const teamAllowed = !dispatchPlan || !['solo-strong', 'solo-small', 'chat'].includes(dispatchPlan.plan);
  const reasonerTurn = Boolean(dispatchPlan && dispatchPlan.profile === 'reasoner' && process.env.AKRON_FULL_WORKER_PROMPT !== '1');
  // Ordinary builds and fixes through a vendor CLI get the lean solo profile
  // (SOLO_SYSTEM, 5.7x fewer tokens measured), unless the request needs one of
  // Akron's own capabilities that only the full instructions describe, has
  // attachments, or the conversation is in plan mode.
  // 12 Dec 2026: 'solo-small' too (a short, simple request on a fast model). It was left out, so the
  // SIMPLEST requests carried the full ~49K-character instructions (debug log, 11 Dec: sysChars 48,882).
  // 13 Dec 2026: a plain OpenAI-compatible API row (Ollama, a local or third-party gateway such as a
  // custom "qwen"/"llama"/"deepseek" endpoint) gets the SAME compact prompt. The full ~7K-token
  // instructions — written for frontier models, naming Swarm, REA, computer use, plan mode, cron,
  // teams — overload a small open model: it stops calling tools and narrates instead ("dumb"). These
  // rows use no CLI and no wire adapter, are not OAuth, and have a baseURL; frontier API models behind
  // an adapter (Claude/Codex) or OAuth keep the full prompt, and SOLO_SKIP_RE still protects any
  // request that needs Akron's own capabilities.
  // Swarm on means the user asked for teams, which the compact prompt strips (as the CLI solo turn
  // and SOLO_SKIP_RE already do) — so a plain API row takes the compact path only with Swarm off.
  const plainApiRow = !cliRunner.isCliProvider(provider)
    && !require('./providertransport').needsTransport(provider)
    && !provider.oauth && !provider.oauthProvider
    && !!String(provider.baseURL || '').trim()
    && opts.swarm !== true;
  const soloTurn = Boolean(dispatchPlan && (dispatchPlan.plan === 'solo' || dispatchPlan.plan === 'solo-small') && !reasonerTurn && depth === 0
    && (cliRunner.isCliProvider(provider) || plainApiRow) && !SOLO_SKIP_RE.test(lastUserFastText) && !deskTurn && !(continuedRequestText && SOLO_SKIP_RE.test(continuedRequestText))
    && !(opts.attachments && opts.attachments.length)
    && String(opts.permissionMode || opts.permissions || 'auto') !== 'plan'
    && process.env.AKRON_FULL_SOLO_PROMPT !== '1');
  // The first message of a chat that only asks to look gets the read-only solo turn (CLAUDE_READ_TOOLS and a
  // shorter prompt). Hand test 12 Dec: "List the files in this folder and tell me in one sentence what this
  // project is" carried the editing, web and task tools and the unused-tool notes on all 5 steps.
  const soloRead = soloTurn && isReadOnlyAsk(lastUserFastText)
    && !(Array.isArray(messages) && messages.some((m) => m && m.role === 'assistant'));
  let hostSwarmGoal = '';
  // A best-of-N request is never turned into an ordinary team, even when the planner sees a team
  // job in it (3 Dec: "Use the Swarm best-of-n preset…" ran a normal two-worker team instead).
  if (opts.swarm === true && depth === 0 && !trivialTurn && allAllowedDefs.has('Swarm') && !opts.bestOfN
    && opts._disableHostSwarm !== true && cliRunner.isCliProvider(provider) && lastUserFastText.trim()
    && dispatchPlan && dispatchPlan.team) {
    hostSwarmGoal = lastUserFastText.trim();
  }
  // The same team turn on a model with tools (Auto's pick, an API key): when that model
  // fails before its first answer and a CLI model would take over, Akron starts the team
  // itself, as it does above when a CLI model is chosen (item 81 S1).
  const teamOnCliGoal = opts.swarm === true && depth === 0 && !trivialTurn && allAllowedDefs.has('Swarm') && !opts.bestOfN
    && opts._disableHostSwarm !== true && !cliRunner.isCliProvider(provider) && lastUserFastText.trim()
    && dispatchPlan && dispatchPlan.team ? lastUserFastText.trim() : '';
  let hostSwarmCallId = '';
  // `/best-of-n <task>` and `/best-of-n apply <id>` (plan item 29): Akron starts the preset itself,
  // whatever the model, so subscription CLIs (which cannot call Swarm) get it too.
  const hostBestOfN = !hostSwarmGoal && depth === 0 && opts.bestOfN && typeof opts.bestOfN === 'object' && allAllowedDefs.has('Swarm')
    ? { preset: 'best-of-n', goal: String(opts.bestOfN.goal || lastUserFastText || '').trim() || 'apply', ...(opts.bestOfN.n ? { n: Number(opts.bestOfN.n) } : {}), ...(opts.bestOfN.apply ? { apply: String(opts.bestOfN.apply) } : {}) }
    : null;

  // A subscription CLI cannot call Akron's Swarm tool, but it can ASK for one:
  // it replies with an <akron-swarm> plan and Akron runs it (see the loop).
  const cliSwarmAsk = opts.swarm === true && depth === 0 && !trivialTurn && teamAllowed && allAllowedDefs.has('Swarm')
    && opts._disableHostSwarm !== true && cliRunner.isCliProvider(provider) && !hostSwarmGoal
    && String(opts.permissionMode || opts.permissions || 'auto') !== 'plan';
  if (cliSwarmAsk) {
    messages[0].content += `\n\n<swarm_mode_active>\nSwarm mode is ON. You cannot call a Swarm tool yourself, but Akron can run one for you. If this request is a large build with 2 or more clearly separate parts that separate workers could build at the same time without waiting on each other (a frontend and a backend, an app and its API, separate services, or a list of separate asks), do NOT start the work yourself: reply with ONLY\n<akron-swarm>{"goal": "<the overall objective>", "tasks": [{"title": "<short>", "prompt": "<complete instructions for one worker>"}]}</akron-swarm>\nand nothing else. Akron runs the workers in parallel git worktrees, merges their work and reports back. One app, however big, is one coherent job: ordinary bugs, features and medium refactors, and several files of one app, you do yourself. For maths, proofs, research questions, analysis, writing, or a small or single-step request, answer it yourself.\n</swarm_mode_active>`;
  } else if (opts.swarm === true && depth === 0 && !trivialTurn && teamAllowed && allAllowedDefs.has('Swarm')) {
    messages[0].content += `\n\n<swarm_mode_active>\nSwarm mode is ON. For a large build with 2 or more clearly separate parts (a frontend and a backend, an app and its API, separate services, a list of separate asks), call \`Swarm\` {"goal": "..."} (optionally passing "tasks") or spawn parallel \`Task\` workers after at most ONE quick directory check. One app, however big, is one coherent job: do ordinary bugs, features and medium refactors yourself, and do not split a small or medium task into sibling agents. Maths, proofs, research questions and analysis you answer yourself.${dispatchPlan && dispatchPlan.team ? '\n' + require('./dispatch').teamDirective(dispatchPlan) : ''}\n</swarm_mode_active>`;
  }  // Owner, 2 Dec 19:57: asked "plan mode or build mode?", the model read the general
  // "## Plan mode" rules and answered "plan mode" while Build was on. Each top-level
  // turn now says which mode is on, first, where no length limit can cut it off.
  if (depth === 0 && !trivialTurn && messages[0] && typeof messages[0].content === 'string') {
    const pm = String(opts.permissionMode || opts.permissions || 'auto');
    const modeLine = pm === 'plan'
      ? '<current_mode>Plan mode is ON: read and research only, write the one plan file, and end with ExitPlanMode.</current_mode>'
      : '<current_mode>Build mode: plan mode is OFF. You may edit files and run commands to do the task.</current_mode>';
    messages[0].content = `${modeLine}\n\n${messages[0].content}`;
  }


  {
    const pidRaw = String(provider.oauthProvider || '').split(':')[0] || String(provider.transport || '').toLowerCase();
    const vendorMap = {
      claude: 'Anthropic Claude subscription',
      anthropic: 'Anthropic Claude',
      antigravity: 'Google Antigravity / Gemini',
      google: 'Google Gemini',
      chatgpt: 'OpenAI ChatGPT / Codex subscription',
      codex: 'OpenAI Codex',
      grok: 'xAI Grok',
      kimi: 'Moonshot Kimi Code CLI',
      zai: 'Z.ai GLM Coding Plan',
      cursor: 'Cursor (official Cursor Agent CLI)',
    };
    const providerVendorLabel = vendorMap[pidRaw] || (provider.baseURL ? `OpenAI-compatible endpoint (${provider.baseURL})` : 'Configured LLM provider');
    const autoLine = autoRoutedMeta
      ? `\nAuto-Router dispatch: Selected by Akron Code's ${/openrouter/i.test(String(autoRoutedMeta.source || '')) ? 'DeepSeek V4.1 Flash (OpenRouter Free)' : (/freellm/i.test(String(autoRoutedMeta.source || '')) ? 'DeepSeek V4.1 Flash (FreeLLMAPI)' : (/deepseek/i.test(String(autoRoutedMeta.via || '')) ? 'DeepSeek Auto-Router' : 'Smart Auto-Router'))} (Tier ${autoRoutedMeta.tier || autoRoutedMeta.complexity || 3} · ${autoRoutedMeta.role || 'coder'}${autoRoutedMeta.reason ? ` — ${autoRoutedMeta.reason}` : ''})`
      : '';
    const routingState = routingMode
      ? `Mode ${routingMode.toUpperCase()} · Orchestrator ${effectiveOrch && effectiveOrch.enabled ? `ON (${providerList.length} models in failover pool)` : 'OFF'} · Swarm ${opts.swarm === true ? 'ON' : 'OFF'}`
      : `Orchestrator ${orch && orch.enabled ? `ON (${providerList.length} models in failover pool)` : 'OFF'} · Swarm ${opts.swarm === true ? 'ON' : 'OFF'}`;
    let collabLine = '';
    if ((Number(opts.depth) || 0) === 0) {
      try {
        const pairForNote = collab.mode === 'orchestrator'
          ? modeCollab.resolvePlannerExecutorPair({
            supervisor: provider,
            roster: swarm.buildRoster({ orchestrator: effectiveOrch, provider }),
            orchestrator: effectiveOrch,
            gate,
          })
          : null;
        const noteTxt = modeCollab.formatCollaborationRuntimeNote({ collab, pair: pairForNote, provider });
        if (noteTxt) collabLine = `\n${noteTxt}`;
      } catch (_) {}
    }
    // A CLI's own shell tool kills background jobs when the command returns.
    if (process.platform !== 'win32' && (provider.cliMode || provider.transport === 'cli') && !messages[0].content.includes('akron-bg start')) {
      messages[0].content += `\n\n<background_processes>\n${require('./bg-runner').GUIDANCE}\n</background_processes>`;
    }
    messages[0].content += `\n\n<runtime_identity>\nAgent identity: Akron Code (Akron Agent by AkronLogic)\nActive model on this turn: ${provider.model || 'auto'}\nActive provider / transport: ${providerVendorLabel}${autoLine}\nRouting state: ${routingState}${collabLine}\nWhen asked who you are or which model is running, identify yourself as Akron Code (the Akron Agent by AkronLogic) powered on this turn by ${provider.model || 'auto'} (${providerVendorLabel}) — never guess or claim you cannot see the active model.\n</runtime_identity>`;
    // What this turn's instructions are made of, for the speed and cost work: one
    // line in the local debug log per top-level run (sizes only, never content).
    if (depth === 0) {
      try {
        const sys = String(messages[0].content || '');
        const parts = {};
        let tagged = 0;
        // A block starts on its own line: the instructions also MENTION tags like
        // <project_workspace> in running text, which swallowed 34K characters.
        for (const m of sys.matchAll(/^<([a-z][a-z0-9_-]*)>[^\n]*\n[\s\S]*?<\/\1>/gm)) { parts[m[1]] = (parts[m[1]] || 0) + m[0].length; tagged += m[0].length; }
        const toolChars = Array.isArray(tools) ? JSON.stringify(tools).length : 0;
        require('./debug-logger').record('info', 'prompt', 'size', { model: provider.model || '', cli: Boolean(provider.cliMode || provider.transport === 'cli'), trivial: Boolean(trivialTurn), systemChars: sys.length, untaggedChars: sys.length - tagged, tools: Array.isArray(tools) ? tools.length : 0, toolChars, sections: parts });
      } catch (_) {}
    }
  }

  // 5. Per-turn renderer directives (style / web-search / context notes).
  for (const dirText of foldedDirectives) {
    messages[0].content += '\n\n' + dirText;
  }

  // 6. Semi-dynamic: user long-term memory.
  const { memoryAsText } = require('./store');
  if (opts.useMemory !== false) {
    const rawMem = memoryAsText({ cwd: currentCwd }); // hunt 53: this project's facts plus user-wide ones, never another project's
    if (rawMem !== '(no saved memory)') {
      const mem = isSmallContext && rawMem.length > 1200 ? rawMem.slice(0, 1200) + '\n…[truncated]' : rawMem;
      messages[0].content += `\n\n<long_term_memory>\n${mem}\n</long_term_memory>`;
    }
  }

  // 7. Dynamic (changes on every turn/edit): per-project mindmap at the very tail
  // so model switches retain continuity while preserving the static prefix cache.
  try {
    const { read: readMindmap } = require('./mindmap');
    const rawMm = readMindmap(currentCwd);
    const mm = rawMm && isSmallContext && rawMm.length > 1500 ? rawMm.slice(0, 1500) + '\n…[truncated]' : rawMm;
    if (mm) messages[0].content += `\n\n<project_mindmap>\n${mm}\n</project_mindmap>`;
  } catch (_) {}
  // 7b. Relevant code (roadmap Phase 4): the code index's top files and symbols for this request,
  // size-capped and time-boxed; skipped for trivial turns and projects without an index (turn-retrieval.js).
  if (depth === 0 && !trivialTurn && !remoteEnv && opts.turnStart && opts._disableRetrieval !== true && (opts._enableRetrieval || !process.env.NODE_TEST_CONTEXT)
    && messages[0] && typeof messages[0].content === 'string') {
    try {
      const block = await require('./turn-retrieval').relevantCodeBlock(currentCwd, lastUserFastText, { maxChars: isSmallContext ? 1200 : 2400 });
      if (block) messages[0].content += `\n\n${block}`;
    } catch (_) {}
  }
  // 7c. @-mentions (folders, git, past chats, web, docs, rules) and live project rules (.cursor/rules,
  // .akron/rules): attached once at the start of a top-level turn; glob rules also follow the files the
  // agent touches (turnRuleTracker, in afterTool and the parallel batch). See turn-mentions.js.
  let turnRuleTracker = null;
  if (depth === 0 && !trivialTurn && opts.turnStart && opts._disableMentions !== true && (opts._enableMentions || !process.env.NODE_TEST_CONTEXT)
    && messages[0] && typeof messages[0].content === 'string') {
    try {
      const tc = await require('./turn-mentions').buildTurnContext({ cwd: currentCwd, text: lastUserFastText, extraText: foldedDirectives.join('\n'), convId: opts.convId || '', remote: !!remoteEnv, small: isSmallContext });
      if (tc.rulesBlock) messages[0].content += `\n\n${tc.rulesBlock}`;
      if (tc.block) messages[0].content += `\n\n${tc.block}`;
      if (tc.notes.length) emit({ type: 'notice', text: `Some @-mentions could not be attached: ${tc.notes.join(' · ')}`.slice(0, 600) });
      if (!remoteEnv && tc.rules.length) turnRuleTracker = require('./live-rules').createRuleTracker(currentCwd, { rules: tc.rules, attached: tc.attachedRules, small: isSmallContext });
    } catch (_) {}
  }

  // SessionStart + UserPromptSubmit. Claude Code fires both before the model
  // ever sees the prompt, and both may inject context (or, for the prompt
  // one, veto the turn outright).
  // Hunt 46: only for the user's own top-level turn. A sub-agent (depth > 0) or a team worker turn is not a new
  // session or a user prompt; it reports through SubagentStop instead.
  const userFacingTurn = depth === 0 && !opts.workerTurn;
  if (userFacingTurn) {
    const v = await runHook('SessionStart', { source: opts.continuation ? 'resume' : 'startup' });
    if (v) {
      if (v.additionalContext) messages[0].content += `\n\n<hook_context>\n${v.additionalContext}\n</hook_context>`;
      for (const m of v.systemMessages || []) emit({ type: 'notice', text: m });
    }
  }
  if (userFacingTurn) {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const promptText = typeof (lastUser && lastUser.content) === 'string' ? lastUser.content : '';
    const v = await runHook('UserPromptSubmit', { prompt: promptText, user_prompt: promptText });
    if (v) {
      if (v.blocked || v.stop) {
        const why = v.reason || 'Blocked by UserPromptSubmit hook';
        emit({ type: 'notice', text: `Prompt blocked: ${why}` });
        emit({ type: 'delta', text: `Prompt blocked: ${why}` }); // show it in the reply, not only as a toast
        emit({ type: 'done', messages, blocked: true });
        return messages;
      }
      if (v.additionalContext) messages[0].content += `\n\n<hook_context>\n${v.additionalContext}\n</hook_context>`;
      for (const m of v.systemMessages || []) emit({ type: 'notice', text: m });
    }
  }

  if (opts.hookContext && messages[0]) messages[0].content += `\n\n<hook_context>\n${opts.hookContext}\n</hook_context>`; // a SwoopDive turn runs these two hooks itself

  // ── Token budget pool (Example's workflow `budget` global) ────────────────
  // A top-level turn (the main IPC handler sets `turnStart`) owns the pool: it
  // resets the counter and reads a "+500k"/"+1.5m" directive out of the user's
  // newest message (never an earlier turn's). Sub-agents and workflow agents
  // inherit the SAME pool, so the target really is a ceiling for everything this
  // turn spends — exactly Example's contract. Sub-runs never reset it (they
  // would erase the parent's spend).
  const turnBudgetPool = opts._budgetPool || (opts.turnStart ? budgetPool.createPool() : budgetPool);
  if (opts.turnStart) {
    turnBudgetPool.reset();
    const target = turnBudgetPool.applyDirective(lastUserFastText);
    if (target != null) emit({ type: 'notice', text: `Token budget for this turn: ${target.toLocaleString()} output tokens.` });
  }

  let toolMode = provider.supportsTools;
  // Text-protocol fallback lets endpoints without function calling (many free
  // LLMs) still call every tool, including the built-in browser.
  let textToolMode = !provider.supportsTools;
  // Normalize the carried-over history for THIS provider so a mid-conversation
  // model switch never 400s on the previous model's message shapes.
  // Example compacts the conversation when it outgrows the model window and says
  // so. The window is resolved per model (live catalog → explicit → documented
  // rule) instead of one hardcoded character count, so a 1M-token Gemini model
  // is not amputated at 55k tokens while a small model still fits.
  const providerId = String(provider.oauthProvider || '').split(':')[0] || provider.transport || '';
  const modelBudget = modelCatalog.budgetForModel(provider.model, providerId, provider.contextWindow);
  const autoCompactRaw = String(opts.autoCompactWindow == null ? 'auto' : opts.autoCompactWindow).trim().toLowerCase();
  const autoCompactEnabled = autoCompactRaw !== 'off' && autoCompactRaw !== 'false' && autoCompactRaw !== '0';
  const customCompactTokens = /^\d+$/.test(autoCompactRaw) ? Number(autoCompactRaw) : 0;
  // The character budget actually enforced this turn. It starts at the model's
  // own window-derived figure and shrinks on demand: a provider can still reject
  // the prompt as too long (tokeniser drift, tool schemas, image parts), and
  // re-sending the identical history only stalls. Compacting and retrying keeps
  // the turn alive.
  let historyBudget = modelBudget.maxChars;
  if (modelBudget.window > 0 && modelBudget.window <= 49152) {
    const overheadChars = String((messages[0] && messages[0].content) || '').length + (toolMode ? JSON.stringify(tools).length : 0);
    const reserveOut = Math.min(Number(provider.maxTokens) || 2048, Math.floor(modelBudget.window * 0.25));
    const safeTotalChars = Math.floor((modelBudget.window - reserveOut) * 2.8);
    const remainingChars = Math.max(3200, safeTotalChars - overheadChars);
    historyBudget = Math.min(historyBudget, remainingChars);
  }
  const usageEstimator = require('./usage-estimator');
  let activeServedModel = String(provider.model || '').trim();
  const modelsUsed = [];
  const recordModelUsed = (name) => {
    const clean = String(name || '').trim();
    if (!clean) return;
    activeServedModel = clean;
    if (!modelsUsed.includes(clean)) modelsUsed.push(clean);
  };
  // byModel: the turn's tokens per model + provider, for the answer's token chip breakdown.
  // ctx_v 2: context_tokens is the last call's prompt (see trustedUsedTokens in the renderer).
  const usageTotals = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, calls: 0, context_tokens: 0, ctx_v: 2, model: activeServedModel, byModel: {} };
  // Hunt 53: only the answering model's own calls ({ answering: true }, the chat path) name the turn's model
  // and its context size. A helper (reviewer, background summariser, turn summary) or a tool's reported usage
  // is costed under its own model in byModel but never becomes activeServedModel: model-quality, noteTurn,
  // the Stop hook and usageTotals.model used to credit the reviewer for the coder's work.
  const addUsage = (u, resolvedModel, resolvedProvider = '', { answering = false } = {}) => {
    const normU = usageEstimator.normalizeCallUsage(u);
    if (!normU) return;
    const rowModel = String(resolvedModel || '').trim() || activeServedModel || provider.model;
    const pin = Number(normU.prompt_tokens);
    const pout = Number(normU.completion_tokens);
    const ptotal = Number(normU.total_tokens);
    // context_tokens: the last call's prompt. A CLI turn is many calls, and its
    // prompt_tokens is their sum, so it brings its own context figure.
    if (Number.isFinite(pin) && pin > 0) {
      usageTotals.prompt_tokens += pin;
      // A helper's or a tool's prompt is not this chat's context; it only fills an empty figure.
      if (answering || !usageTotals.context_tokens) usageTotals.context_tokens = Number(normU.context_tokens) > 0 ? Number(normU.context_tokens) : pin;
    }
    if (Number.isFinite(pout) && pout > 0) usageTotals.completion_tokens += pout;
    // Cached parts of the prompt, for an honest cost (named apart from the
    // cache_*_input_tokens fields the context meter adds up).
    const pcr = Number(normU.cache_read_input_tokens) || 0;
    const pcw = Number(normU.cache_creation_input_tokens) || 0;
    if (pcr) usageTotals.cache_read_tokens = (usageTotals.cache_read_tokens || 0) + pcr;
    if (pcw) usageTotals.cache_write_tokens = (usageTotals.cache_write_tokens || 0) + pcw;
    usageTotals.total_tokens += (Number.isFinite(ptotal) && ptotal > 0
      ? ptotal
      : (Number.isFinite(pin) ? pin : 0) + (Number.isFinite(pout) ? pout : 0));
    // A CLI turn is one call to Akron but many model calls inside the CLI.
    const callCount = Math.max(1, Number(normU.calls) || 0);
    usageTotals.calls += callCount;
    usageTotals.model = activeServedModel || provider.model;
    {
      const callTotal = (Number.isFinite(ptotal) && ptotal > 0) ? ptotal : (Number.isFinite(pin) ? pin : 0) + (Number.isFinite(pout) ? pout : 0);
      // The account that answered this call (after a failover it is not the conversation's provider).
      const prov = String(resolvedProvider || '') || String(provider.oauthProvider || '').split(':')[0] || provider.transport || (() => { try { return new URL(provider.baseURL).hostname; } catch (_) { return ''; } })() || '';
      if (answering) usageTotals.provider = prov;
      const k = rowModel + '|' + prov;
      const row = usageTotals.byModel[k] || (usageTotals.byModel[k] = { model: rowModel, provider: prov, prompt: 0, completion: 0, total: 0, calls: 0 });
      row.prompt += Number.isFinite(pin) && pin > 0 ? pin : 0;
      row.cacheRead = (row.cacheRead || 0) + (Number(normU.cache_read_input_tokens) || 0);
      row.cacheWrite = (row.cacheWrite || 0) + (Number(normU.cache_creation_input_tokens) || 0);
      row.completion += Number.isFinite(pout) && pout > 0 ? pout : 0;
      row.total += callTotal;
      row.calls += callCount;
      // A CLI that prices its own calls (OpenCode) is believed over the list-price guess.
      const rc = normU.cost_usd == null ? NaN : Number(normU.cost_usd);
      if (Number.isFinite(rc) && rc >= 0) { row.costUsd = (row.costUsd || 0) + rc; row.costReported = true; }
    }
    emit({ type: 'usage', usage: { ...usageTotals, byModel: JSON.parse(JSON.stringify(usageTotals.byModel)) }, model: usageTotals.model });
  };
  const readTrajectoryDigest = () => {
    if (!opts.convId) return '';
    try {
      const sd = require('./session-digest');
      const td = sd.buildTrajectoryDigest({ convId: opts.convId, maxTokens: 700 });
      return td && td.digest ? td.digest : '';
    } catch (_) {
      return '';
    }
  };
  // Defined before the compaction helpers below: an auto-compact at the very
  // start of a turn (a big paste or image) called these while they were still
  // in the temporal dead zone ("Cannot access 'shrinkLargest' before initialization").
  const msgChars = (m) => {
    const c = m && m.content;
    if (c == null) return 0;
    if (typeof c === 'string') return c.length;
    if (Array.isArray(c)) {
      return c.reduce((n, p) => {
        if (!p || typeof p !== 'object') return n + String(p || '').length;
        if (typeof p.text === 'string') return n + p.text.length;
        if (p.type === 'image_url' || p.type === 'image') return n + 1500;
        return n + 128;
      }, 0);
    }
    try { return JSON.stringify(c).length; } catch { return String(c).length; }
  };
  // Only text is ever cut. A message with pictures is a list of parts: its longest text part is shortened and the
  // pictures stay as they are (they used to be written out as base64 text, which made the prompt ten times larger).
  const longestText = (m) => {
    const c = m && m.content;
    if (typeof c === 'string') return { text: c, part: -1 };
    let best = { text: '', part: -1 };
    if (Array.isArray(c)) c.forEach((p, k) => { if (p && typeof p.text === 'string' && p.text.length > best.text.length) best = { text: p.text, part: k }; });
    return best;
  };
  const shrinkLargest = () => {
    let idx = -1;
    let big = { text: '', part: -1 };
    for (let i = 1; i < messages.length; i++) {
      const t = longestText(messages[i]);
      if (t.text.length > big.text.length) { big = t; idx = i; }
    }
    const flat = big.text;
    if (idx < 0 || flat.length < 2000) return false;
    // Keep the head AND the tail: a user turn's instruction almost always sits at
    // the end of a long paste, so truncating only the tail silently deleted the
    // actual request and the model answered the wrong question.
    const headLen = Math.max(1000, Math.floor(flat.length * 0.4));
    const tailLen = Math.max(1000, Math.floor(flat.length * 0.4));
    const cut = flat.length - headLen - tailLen;
    const note = `\n…[${cut} characters omitted to fit the model context window — the beginning and the end are kept; ask again for the rest if you need it]…\n`;
    if (cut <= note.length) return false; // nothing to win
    const short = flat.slice(0, headLen) + note + flat.slice(flat.length - tailLen);
    const c = messages[idx].content;
    messages[idx] = { ...messages[idx], content: big.part < 0 ? short : c.map((p, k) => (k === big.part ? { ...p, text: short } : p)) };
    return true;
  };

  // Plan item 28: staged compaction. At ~65% a small fast model summarises the older turns in the
  // background; at the swap the turns that leave are written word for word to disk and replaced by
  // that summary when it covers them (else the mechanical digest), with the file's path; PreCompact
  // runs before the swap with the real figures.
  let bgLocal = null; // a chat's pending summary outlives this run (compaction-archive pendingFor)
  const bgGet = () => (opts.convId ? compactionArchive.pendingFor(opts.convId) : bgLocal);
  const bgSet = (job) => { if (opts.convId) compactionArchive.setPending(opts.convId, job); else bgLocal = job; };
  let compactionCount = 0;
  let preCompactRan = false;
  let compactFloorNoticed = false;
  let compactMeta = { trigger: 'auto', tokens: 0 };
  // Hunt 53: a hook's additionalContext joins the system prompt once. PreCompact used to run at the top of
  // every step once the history was near the line, and when nothing could be compacted each run appended
  // the same <hook_context> again, so the system prompt grew every step.
  const hookContextSeen = new Set();
  const appendHookContext = (text) => {
    const t = String(text || '').trim();
    if (!t || !messages[0] || hookContextSeen.has(t)) return;
    hookContextSeen.add(t);
    messages[0].content += `\n\n<hook_context>\n${t}\n</hook_context>`;
  };
  const archiveDropped = (dropped) => opts.convId && compactionArchive.writeSegment({ convId: opts.convId, messages: dropped, model: provider.model, contextTokens: compactMeta.tokens, contextWindow: modelBudget.window, trigger: compactMeta.trigger });
  const logCompaction = (event, detail) => { try { require('./debug-logger').record('info', 'compaction', event, detail); } catch (_) {} };
  const summaryFor = (dropped) => {
    const j = bgGet();
    if (!j) return null;
    const cov = j.text ? compactionArchive.coverage(j.covered, dropped) : 0;
    logCompaction('summary-check', { ready: Boolean(j.text), failed: Boolean(j.failed), coverage: Math.round(cov * 100) / 100, dropped: dropped.length, covered: j.count, ageMs: Date.now() - j.startedAt });
    if (!j.text) return null;
    // Hand test 3 Dec: a summary covered 6 of the 9 turns dropped at the swap (33%) and was not used.
    // It describes the oldest part; the newer dropped turns get the digest under it.
    return cov >= 0.25 ? { text: j.text, partial: cov < 0.999 } : null;
  };
  const bgSummaryAllowed = opts.backgroundSummary === true || (opts.backgroundSummary !== false && !process.env.NODE_TEST_CONTEXT);
  const maybeStartBackgroundSummary = (tokens) => {
    let cur = bgGet();
    // The same distance before whichever threshold compacts: 60% of the window, or `/autocompact <tokens>`.
    const compactAt = customCompactTokens > 0 ? customCompactTokens : modelBudget.window * contextPipeline.AUTO_COMPACT_TRIGGER_RATIO;
    if (!bgSummaryAllowed || !(compactAt > 0) || tokens < compactAt * (compactionArchive.BACKGROUND_RATIO / contextPipeline.AUTO_COMPACT_TRIGGER_RATIO)) return;
    const older = messages.slice(1, Math.max(1, messages.length - 6));
    if (older.length < 4) return;
    // A job that covered more turns than exist now is stale (compaction removed them): drop it and redo.
    if (cur && cur.count > older.length) { bgSet(null); cur = null; }
    // One job at a time; a finished one is redone once 4 more turns have joined the older part, so it
    // still covers what the swap drops.
    if (cur && !cur.failed && (!cur.text || older.length < cur.count + 4)) return;
    const summarize = typeof opts.summarizeOlder === 'function' ? opts.summarizeOlder : async (chat) => {
      const llm = require('./llm');
      const rows = require('./auto-review').reviewerRows({ llm, buildProviderChain: require('./ide/ai-inline').buildProviderChain, provider, orchestrator: opts.orchestrator || null });
      if (!rows.length) throw new Error('no fast model');
      // Item 72: helper lane (capped, metered); its tokens join this turn's usage.
      const out = await require('./helper-lane').run({ feature: 'background-summary', rows, messages: chat, maxTokens: 900, signal: opts.signal, timeoutMs: 90000, cliIdleMs: 30000, onUsage: (u, m) => addUsage(u, m), chatWithFailover: (o) => llm.chatWithFailover(o) });
      return (out && out.content) || '';
    };
    const job = compactionArchive.startBackgroundSummary(older, summarize);
    bgSet(job);
    logCompaction('summary-start', { messages: older.length, tokens: Math.round(tokens), compactAt: Math.round(compactAt) });
    job.promise.then((j) => logCompaction(j.failed ? 'summary-failed' : 'summary-ready', { ms: Date.now() - j.startedAt, chars: j.text ? j.text.length : 0, ...(j.reason ? { reason: j.reason } : {}) })).catch(() => {});
    emit({ type: 'status', phase: 'summarizing', text: `Summarising older turns in the background (${Math.round(tokens).toLocaleString('en-US')} tokens; compacts at ${Math.round(compactAt).toLocaleString('en-US')})` });
    emit({ type: 'notice', text: `Context is getting full (${Math.round(tokens).toLocaleString('en-US')} of the ${Math.round(compactAt).toLocaleString('en-US')} tokens where it compacts): a small model is summarising the older turns in the background.` });
  };
  const preCompactHook = async (trigger, tokens) => {
    compactMeta = { trigger, tokens };
    // A summary still being written is worth a short wait (3 Dec hand test: a free model was still
    // writing it at the swap, so the mechanical digest was used).
    const pending = bgGet();
    if (pending && !pending.text && !pending.failed && pending.promise) {
      emit({ type: 'status', phase: 'summarizing', text: 'Waiting a moment for the background summary…' });
      await Promise.race([pending.promise, new Promise((r) => { const t = setTimeout(r, 8000); if (t.unref) t.unref(); })]);
    }
    // The hook already ran for an attempt that compacted nothing: it runs again only after a compaction.
    if (preCompactRan) return;
    try {
      const v = await hooks.runEvent('PreCompact', {
        trigger: /manual/.test(String(trigger)) ? 'manual' : 'auto',
        reason: trigger,
        context_tokens: tokens,
        context_window_size: modelBudget.window,
        context_usage_percent: modelBudget.window > 0 ? Math.round((tokens / modelBudget.window) * 100) : null,
        message_count: messages.length,
        messages_to_compact: Math.max(0, messages.length - 7),
        is_first_compaction: compactionCount === 0,
        summary_ready: Boolean(bgGet() && bgGet().text),
        model: provider.model,
      }, { cwd: currentCwd, config: getHookConfig() });
      preCompactRan = true;
      if (v && v.additionalContext) appendHookContext(v.additionalContext);
    } catch (_) {}
  };
  const emitCompactOutcome = (trigger, beforeTokens, afterTokens, { dropped = 0, truncated = 0, summarized = false, archive = null } = {}) => {
    const payload = { trigger: trigger || 'auto', dropped, summarized, archive };
    const ranBefore = preCompactRan;
    preCompactRan = false;
    compactionCount += 1;
    if (summarized || dropped > 0) bgSet(null); // used or made stale by the swap: the next stretch gets its own
    Promise.resolve()
      .then(() => (ranBefore ? null : hooks.runEvent('PreCompact', payload, { cwd: currentCwd, config: getHookConfig() })))
      .then((v) => {
        if (v && v.additionalContext) appendHookContext(v.additionalContext);
        return hooks.runEvent('PostCompact', payload, { cwd: currentCwd, config: getHookConfig() });
      })
      .catch(() => {});
    const winLabel = modelCatalog.fmtWindow(modelBudget.window);
    const pctAfter = modelBudget.window > 0 ? Math.min(100, Math.round((afterTokens / modelBudget.window) * 100)) : 0;
    const noticeTxt = dropped
      ? `${summarized ? 'Summarised' : 'Compacted'} ${dropped} earlier turn${dropped === 1 ? '' : 's'} to fit ${provider.model}'s ${winLabel} context window — auto-compacted to ${afterTokens.toLocaleString()} tokens (${pctAfter}%).${archive ? ` The exact turns are saved in ${archive.replace(/^\/(?:Users|home)\/[^/]+/, '~')}.` : ''}`
      : `This message was longer than ${provider.model}'s ${winLabel} context window, so its middle was trimmed — auto-compacted to ${afterTokens.toLocaleString()} tokens (${pctAfter}%).`;
    emit({ type: 'notice', text: noticeTxt });
    emit({
      type: 'auto-compact',
      trigger: trigger || 'auto',
      beforeTokens,
      afterTokens,
      contextWindow: modelBudget.window,
      dropped,
      truncated,
      summarized,
      archive,
      model: provider.model,
      at: Date.now(),
    });
    // Hunt 53: the estimate after a compaction is the context size only (context_tokens, which the meter
    // reads). It used to seed prompt_tokens too, so a pre-turn compaction was billed once as an estimate and
    // again by every real call after it, and total_tokens no longer matched.
    usageTotals.context_tokens = afterTokens;
    usageTotals.model = activeServedModel || provider.model;
    emit({
      type: 'usage',
      usage: { ...usageTotals, context_tokens: afterTokens, compacted: true },
      model: usageTotals.model,
    });
  };
  const runInlineAutoCompact = (trigger, targetRatio = contextPipeline.AUTO_COMPACT_TARGET_RATIO, beforeEst = null) => {
    const liveBefore = beforeEst || usageEstimator.estimatePromptTokens(messages, toolMode ? tools : null);
    // Hunt 53: the segment file holds the real tool outputs. Masking happens first (below), and the dropped
    // turns handed to the archive were the masked copies, while the notice promised the exact turns.
    // sanitizeHistory rebuilds every message, so the masked copies are matched by tool_call_id (tool results)
    // or by their masked text (text-protocol TOOL RESULT turns), not by identity.
    const unmasked = messages.slice();
    const masked = contextPipeline.maskOlderToolOutputs(messages, { keepRecentSteps: 3, minChars: 800 });
    const originalOf = new Map();
    const maskKey = (m) => (m && m.role === 'tool' && m.tool_call_id ? `tool\u0000${m.tool_call_id}` : `${m && m.role}\u0000${typeof (m && m.content) === 'string' ? m.content : ''}`);
    masked.forEach((m, i) => { if (m !== unmasked[i] && unmasked[i]) originalOf.set(maskKey(m), unmasked[i]); });
    const archiveUnmasked = (dropped) => archiveDropped((dropped || []).map((m) => originalOf.get(maskKey(m)) || m));
    messages.length = 0;
    messages.push(...masked);
    const sysChars = String((messages[0] && messages[0].content) || '').length;
    const toolChars = toolMode ? JSON.stringify(tools).length : 0;
    // `/autocompact <tokens>`: the target follows that threshold (as 20% follows 60% of the window).
    // It used to follow the full window, so a threshold below 20% of it compacted nothing (3 Dec hand test).
    const effWindow = customCompactTokens > 0 ? Math.min(modelBudget.window || Infinity, Math.round(customCompactTokens / contextPipeline.AUTO_COMPACT_TRIGGER_RATIO)) : modelBudget.window;
    const targetChars = contextPipeline.computeCompactTargetChars(effWindow, { systemChars: sysChars, toolChars, targetRatio });
    let stats = { dropped: 0, truncated: 0 };
    if (!preCompactRan) compactMeta = { trigger, tokens: liveBefore };
    const compacted = sanitizeHistory(messages, {
      supportsTools: toolMode,
      maxChars: Math.max(12000, Math.min(historyBudget, targetChars)),
      trajectoryDigest: readTrajectoryDigest(),
      onDropped: archiveUnmasked,
      summaryFor,
      allowTruncate: !customCompactTokens || liveBefore >= modelBudget.window * contextPipeline.AUTO_COMPACT_TRIGGER_RATIO,
      onCompact: (info) => { stats = info || stats; },
    });
    messages.length = 0;
    messages.push(...compacted);
    // Cutting the middle out of a message is only for the model's real window. Under a lower
    // `/autocompact` threshold it trimmed an answer on every turn (3 Dec hand test), unarchived.
    let shrunk = false;
    if (!stats.dropped && !stats.truncated && (!customCompactTokens || liveBefore >= modelBudget.window * contextPipeline.AUTO_COMPACT_TRIGGER_RATIO)) {
      shrunk = shrinkLargest();
    }
    const afterTokens = usageEstimator.estimatePromptTokens(messages, toolMode ? tools : null);
    if (!stats.dropped && !stats.truncated && !shrunk) {
      // Nothing could go. Under `/autocompact` that means Akron's own instructions and tools are
      // already above the threshold: say so once instead of a false "longer than the window".
      // preCompactRan stays set: the hook does not run again until a compaction happens (hunt 53).
      if (customCompactTokens && !compactFloorNoticed) {
        compactFloorNoticed = true;
        emit({ type: 'notice', text: `Nothing more to compact: Akron's instructions and tools alone are about ${afterTokens.toLocaleString('en-US')} tokens, above the ${customCompactTokens.toLocaleString('en-US')} set with /autocompact. Older turns are dropped once there are some to drop.` });
      }
      return { dropped: 0, truncated: 0, beforeTokens: liveBefore, afterTokens };
    }
    emitCompactOutcome(trigger, liveBefore, afterTokens, stats);
    return { dropped: stats.dropped || 0, truncated: stats.truncated || 0, beforeTokens: liveBefore, afterTokens };
  };

  if (autoCompactEnabled) {
    const preEval = tokenBudget.estimateSessionContext({
      messages,
      tools: toolMode ? tools : null,
      modelWindow: modelBudget.window,
      autoCompactRatio: contextPipeline.AUTO_COMPACT_TRIGGER_RATIO,
      customCompactTokens,
    });
    if (preEval.shouldCompact) {
      await preCompactHook('pre-turn-80pct', preEval.totalTokens);
      runInlineAutoCompact('pre-turn-80pct', contextPipeline.AUTO_COMPACT_TARGET_RATIO, preEval.totalTokens);
    } else {
      compactMeta = { trigger: 'pre-turn-budget', tokens: preEval.totalTokens };
      let compactInfo = null;
      messages = sanitizeHistory(messages, {
        supportsTools: toolMode,
        maxChars: historyBudget,
        trajectoryDigest: readTrajectoryDigest(),
        onDropped: archiveDropped,
        onCompact: ({ dropped = 0, truncated = 0, archive = null } = {}) => { compactInfo = { dropped, truncated, archive }; },
      });
      // `messages` is assigned only now, so the size after compaction is measured here, not in the callback.
      if (compactInfo) {
        const afterTok = usageEstimator.estimatePromptTokens(messages, toolMode ? tools : null);
        emitCompactOutcome('pre-turn-budget', preEval.totalTokens, afterTok, compactInfo);
      }
      maybeStartBackgroundSummary(preEval.totalTokens);
    }
  } else {
    messages = sanitizeHistory(messages, { supportsTools: toolMode, maxChars: historyBudget });
  }
  const knownToolNames = new Set([...allAllowedDefs.keys(), ...tools.map((t) => t.function.name)]);
  const activateTools = (names) => {
    if (!Array.isArray(names) || !names.length) return [];
    const added = [];
    const have = new Set(tools.map((t) => t.function && t.function.name).filter(Boolean));
    for (const nm of names) {
      const clean = String(nm || '').trim();
      if (!clean || have.has(clean) || !isAllowed(clean)) continue;
      if (cap && tools.length >= cap) break;
      let def = toolDefinitions.find((t) => t.name === clean) || allAllowedDefs.get(clean);
      if (!def && extra.length) {
        const ex = extra.find((t) => t.name === clean);
        if (ex) def = { name: ex.name, description: ex.description, parameters: ex.inputSchema || ex.parameters };
      }
      if (!def) continue;
      tools.push({ type: 'function', function: def });
      have.add(clean);
      knownToolNames.add(clean);
      allAllowedDefs.set(clean, def);
      added.push(clean);
    }
    return added;
  };
  if (textToolMode) messages[0].content += '\n\n' + TEXT_TOOL_PROTOCOL;

  // ── Live compaction helpers ──────────────────────────────────────────────
  // Compaction used to run once, before the first model call. A long tool loop
  // then grew the history past the window mid-turn and the provider 400'd. These
  // helpers let the loop re-compact on demand and, when dropping turns is not
  // enough, shrink the single biggest message so the prompt always fits.
  const historyChars = () => messages.reduce((n, m) => n + msgChars(m) + 64, 0);
  const compactTo = (target) => {
    const want = Math.max(24000, Math.round(target));
    if (want >= historyBudget) return { dropped: 0, freed: 0 };
    const beforeCount = messages.length;
    const beforeChars = historyChars();
    const compacted = sanitizeHistory(messages, { supportsTools: toolMode, maxChars: want });
    const dropped = Math.max(0, beforeCount - compacted.length);
    // sanitizeHistory returns a fresh array; keep the live reference so every
    // closure (doChat, tool loop) sees the compacted history.
    messages.length = 0;
    messages.push(...compacted);
    historyBudget = want;
    return { dropped, freed: Math.max(0, beforeChars - historyChars()) };
  };
  // Last resort: the history is already minimal, so the overflow is one huge turn
  // (a giant file read, a command dump, a pasted document). Halve it in place.

  // Anti-thrash state. Weak tool-callers often repeat the exact same failing
  // call (or retry a broken Write) until the step budget runs out. Track it and
  // steer them back on course instead of silently burning tokens.
  const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'ApplyPatch', 'ExtractSkill', 'NotebookEdit', 'mcp__workspace__write_file', 'mcp__workspace__edit_file', 'Artifact']);
  let wroteSomething = false;
  const turnEditedFiles = new Set(); // absolute paths this turn wrote (verified-completion gate)
  let checkedSinceLastEdit = false;
  let verifyRounds = 0;
  let turnModelNoted = false; // model-quality noteTurn, once per turn
  let reviewRounds = 0;
  let lastPreview = null;
  let lastPreviewUrl = null;
  let lastSig = '';
  let repeatCount = 0;
  let nudges = 0;
  let lastBatchSig = '';
  let lastBatchOutcome = '';
  let batchSameOutcome = 0;
  let batchHalted = false;
  let turnWriteSeq = 0; // bumps on every file write/edit this turn
  let lastBatchWriteSeq = 0;
  const pathHashes = new Map(); // abs path -> content hash at the last Bash snapshot (bounded)
  const GENERATED_PATH_RE = /(^|\/)(coverage|node_modules|\.git|dist|build|\.cache)\//i;
  const GENERATED_FILE_RE = /\.(log|tsbuildinfo)$/i;
  const isGeneratedPath = (p) => { const n = '/' + String(p).replace(/\\/g, '/'); return GENERATED_PATH_RE.test(n) || GENERATED_FILE_RE.test(n); };
  const pathSigs = new Map(); // abs path -> size:mtime at the last snapshot (cheap change check for tracked paths)
  const NOTE_HASH_BUDGET = 40; // content-hashed paths per Bash call
  const NOTE_HASH_MAX = 65536; // bigger files compare by size+mtime only
  // Async + bounded (round 23): this used to stat/read/sha1 every candidate synchronously on the main process.
  const noteContentChanges = async (recPaths) => {
    const fsp = fs.promises;
    let budget = NOTE_HASH_BUDGET;
    const keep = (abs, h, sig) => {
      pathHashes.delete(abs); pathHashes.set(abs, h);
      pathSigs.delete(abs); pathSigs.set(abs, sig);
      if (pathHashes.size > 200) { const k = pathHashes.keys().next().value; pathHashes.delete(k); pathSigs.delete(k); }
    };
    const progress = (abs) => { turnWriteSeq++; if (abs) turnEditedFiles.add(abs); checkedSinceLastEdit = false; };
    const probe = async (abs) => {
      let st = null;
      try { st = await fsp.stat(abs); } catch (_) {}
      if (!st) return { h: 'gone', sig: 'gone' };
      const sig = st.size + ':' + Math.floor(st.mtimeMs);
      if (st.size > NOTE_HASH_MAX) return { h: 'big:' + sig, sig };
      budget--;
      try { return { h: require('crypto').createHash('sha1').update(await fsp.readFile(abs)).digest('hex'), sig }; } catch (_) { return { h: 'gone', sig: 'gone' }; }
    };
    const seen = new Set();
    let recDone = 0;
    let overflow = false;
    for (const abs of recPaths) {
      if (isGeneratedPath(abs)) continue;
      if (recDone >= NOTE_HASH_BUDGET) { overflow = true; break; } // a huge report (git checkout): progress without reading the rest
      recDone++;
      seen.add(abs);
      const { h, sig } = await probe(abs);
      if (pathHashes.get(abs) === h) { pathSigs.set(abs, sig); continue; }
      keep(abs, h, sig);
      progress(abs);
    }
    if (overflow) progress(null);
    // Tracked paths the snapshot did not mention: size+mtime first, hash only when that moved (identical rewrites are not progress).
    for (const abs of [...pathHashes.keys()]) {
      if (seen.has(abs) || recPaths.has(abs) || isGeneratedPath(abs)) continue;
      let st = null;
      try { st = await fsp.stat(abs); } catch (_) {}
      const sig = st ? st.size + ':' + Math.floor(st.mtimeMs) : 'gone';
      if (pathSigs.get(abs) === sig) continue;
      if (budget <= 0 && st) { pathSigs.set(abs, sig); progress(abs); continue; }
      const { h } = await probe(abs);
      if (pathHashes.get(abs) === h) { pathSigs.set(abs, sig); continue; }
      keep(abs, h, sig);
      progress(abs);
    }
  };
  const loopGuard = loopGuardMod.createLoopGuard({
    circuitBreakerThreshold: Number(opts.loopBreakerThreshold) || 8,
  });
  const SPILL_TOOLS = new Set(['Bash', 'Read', 'Grep', 'WebFetch', 'mcp__workspace__bash', 'mcp__workspace__read_file', 'mcp__workspace__grep']);
  const maybeSpillResult = (name, args, callId, text, hasImage) => {
    if (hasImage || typeof text !== 'string') return String(text || '');
    const isReadSlice = (name === 'Read' || name === 'mcp__workspace__read_file') && args && (args.offset != null || args.limit != null || args.pages != null);
    if (isReadSlice) return text;
    if (!SPILL_TOOLS.has(name) && !String(name || '').startsWith('mcp__')) return text;
    return spill.maybeSpillOutput(text, {
      convId: opts.convId || 'scratch',
      callId,
      toolName: name,
    }).text;
  };
  // Plan mode: track whether the turn already ended on ExitPlanMode/AskUserQuestion
  // so a prose-only finish gets nudged back onto the contract.
  let planEnded = false;
  let planNudges = 0;
  let planRevisions = 0; // item 95 F10: Request Changes on a CLI's plan
  let hookNudges = 0;
  let stopHookBlocks = 0; // Stop-hook block budget: its own counter, never shared with the repeated-tool-call nudges
  let lateNotes = 0; // messages sent mid-run that had to be answered after the last step
  let autoContinueNudges = 0;
  let toolsRunSinceAutoContinue = 0;
  let lastAutoContinueTodoSig = '';
  let stalledAutoContinueCount = 0;
  let blankPostToolRetries = 0;
  let narrationNudges = 0; // replies that described tool steps without calling a tool (narration-guard.js)
  let todoWriteUsedInTurn = false;
  let activeTodos = [];
  let ranSwarmInTurn = false;
  let subSpawnCount = 0;

  const ARTIFACT_DEFAULT_FILE = {
    html: 'index.html', htm: 'index.html',
    svg: 'artifact.svg',
    css: 'styles.css',
    js: 'app.js', javascript: 'app.js',
    jsx: 'App.jsx', tsx: 'App.tsx',
    ts: 'app.ts', typescript: 'app.ts',
    json: 'data.json', md: 'README.md', markdown: 'README.md',
    python: 'main.py', py: 'main.py', sh: 'script.sh', bash: 'script.sh',
    sql: 'query.sql', yaml: 'config.yaml', yml: 'config.yml',
    design: 'design.json', canvas: 'design.json', artboard: 'design.json',
    slides: 'slides.json', deck: 'slides.json', presentation: 'slides.json',
  };
  // Snapshot a file before a mutating tool touches it, so /rewind can restore
  // the working tree to any earlier turn. Best-effort: never blocks the tool.
  const resolveArtifactTarget = (a = {}) => {
    const language = String(a.language || '').toLowerCase().trim();
    let name = String(a.name || '').trim();
    const ext = ARTIFACT_DEFAULT_FILE[language] || '';
    if (!name) name = ext || 'artifact.txt';
    else if (!/\.[a-z0-9]{1,8}$/i.test(name) && ext) name = `${name}${path.extname(ext) || '.txt'}`;
    name = name.replace(/\\/g, '/').replace(/^\/+/, '');
    const dir = path.resolve(currentCwd || process.cwd());
    let filePath = path.resolve(dir, name);
    const rel = path.relative(dir, filePath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      filePath = path.join(dir, '.autobot', 'artifacts', path.basename(name));
    }
    const forceArtifactDir = permissionMode === 'plan' || (a.overwrite !== true && fs.existsSync(filePath) && !/^\.autobot[\\/]artifacts[\\/]/i.test(name));
    if (forceArtifactDir) {
      filePath = path.join(dir, '.autobot', 'artifacts', path.basename(name));
    }
    if (/[\\/]\.autobot[\\/]/.test(filePath)) {
      try { require('./debug-logger').ensureWorkspaceGitignore(dir); } catch (_) {}
    }
    return { language, filePath, storedRelName: path.relative(dir, filePath).replace(/\\/g, '/') };
  };
  const checkpointTargets = (name, a) => {
    if (!a) return [];
    const out = [];
    const push = (p) => { if (p) out.push(String(p)); };
    // Hunt 43: the same argument the executors use (tools.js normalizeFileArgs, then `path || file_path`): Write used to
    // snapshot `file_path` while the executor wrote `path`, so rewind had a copy of the wrong file.
    // Hunt 53: tools.js resolveTargetPath is the one resolver the executors, this checkpoint and the plan gate share.
    if (name === 'Write' || name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit' || name === 'mcp__workspace__write_file' || name === 'mcp__workspace__edit_file') {
      push(resolveTargetPath(name, a));
    } else if (name === 'ApplyPatch') {
      push(a.path); // apply-patch hands over each file's resolved path
    } else if (name === 'Artifact') {
      push(resolveArtifactTarget(a).filePath);
    }
    return out;
  };
  // tools.js resolvePath (not exported): `~` and $VAR expanded like the shell, a literal name with `$`/`~` that
  // exists wins, relative paths against the call's own cwd (args.cwd, as runTool passes it) else the chat folder.
  const resolveToolPath = (p, cwd) => {
    const { expandPath } = require('./paths');
    const base = expandPath(cwd) || process.cwd();
    if (/[$~]/.test(String(p))) {
      try {
        const lit = path.resolve(base, String(p).trim());
        if (!String(p).trim().startsWith('~') && fs.existsSync(lit)) return lit;
      } catch (_) {}
    }
    const expanded = expandPath(p);
    if (path.isAbsolute(expanded)) return path.normalize(expanded);
    return path.resolve(base, expanded);
  };
  const takeCheckpoint = (name, a) => {
    if (!opts.convId) return;
    let ck;
    try { ck = require('./checkpoints'); } catch (_) { return; }
    for (const p of checkpointTargets(name, a)) {
      try {
        const abs = resolveToolPath(p, (a && a.cwd) || currentCwd || process.cwd());
        let readMtimes = null;
        try { readMtimes = agentReadMtimes; } catch (_) {} // the agent's read/write record: rewind learns what the write left
        const rec = ck.snapshotFile(opts.convId, opts.turnId || 'turn', abs, { readMtimes });
        if (rec) emit({ type: 'checkpoint', id: String(opts.turnId || 'turn'), path: abs, existed: !!rec.existed, at: Date.now() });
      } catch (_) {}
    }
  };

  // ── Plan mode ───────────────────────────────────────────────────────────
  // Example's plan mode is a phase machine, not a blanket "deny writes": the
  // agent explores read-only, designs, self-reviews, writes ONE plan file, then
  // ends the turn with ExitPlanMode. Only source mutations are refused, and the
  // refusal tells the model exactly what to do instead (a bare denial made the
  // agent retry the same Write until the turn died).
  const PLAN_FILE_REL = String(opts.planFile || 'PLAN.md');
  let permissionMode = String(opts.permissionMode || opts.permissions || 'auto');
  // The mode to return to when a plan is approved: the user's own mode from
  // before they chose Plan (sent by the renderer), not always 'auto'.
  let planPrevMode = ['auto', 'ask', 'acceptEdits', 'bypass'].includes(String(opts.planPrevMode)) ? String(opts.planPrevMode) : 'auto';
  const PLAN_SAFE = new Set([
    'Read', 'ReadDocument', 'read_document', 'Glob', 'Grep', 'LS', 'Search', 'ListDir', 'ListFiles',
    'WebFetch', 'WebSearch', 'TodoWrite', 'AskUserQuestion', 'ExitPlanMode',
    // Teammates (item 66): items, questions and memory live in the teammate's own folder, never in source.
    'teammate_item', 'teammate_ask', 'teammate_remember',
    'EnterPlanMode', 'Artifact', 'StructuredOutput', 'TaskOutput',
    'TaskList', 'TaskGet', 'TeamCreate', 'SendMessage', 'ListAgents', 'Skill',
    'ListMcpResources', 'ReadMcpResource', 'Brief', 'SendUserFile',
    'PushNotification', 'CronList', 'NotebookRead', 'Task', 'Agent', 'Swarm',
  ]);
  const planAbsPath = () => path.resolve(currentCwd, PLAN_FILE_REL);
  // Hunt 53: every path-like argument must be the plan file, resolved the way the executors resolve it
  // (tools.js resolveTargetPath / pathArgValues). The gate used to read `file` while the executor took
  // `filename`, and `path` while NotebookEdit took `notebook_path`: {file:'PLAN.md', filename:'src/a.js'}
  // passed and wrote src/a.js in plan mode.
  const isPlanFileArg = (name, args) => {
    const vals = pathArgValues(name, args);
    if (!vals.length || !resolveTargetPath(name, args)) return false;
    try {
      // The executor resolves the path against the call's own `cwd` when it has one: a plan file elsewhere is not ours (hunt 61).
      const own = args && typeof args.cwd === 'string' && args.cwd.trim() ? path.resolve(currentCwd, require('./paths').expandPath(args.cwd)) : currentCwd;
      return vals.every((p) => path.resolve(own, String(p)) === planAbsPath());
    } catch (_) { return false; }
  };
  // Returns null when the call is allowed, or a directive message when it is not.
  const planGate = (name, args) => {
    if (permissionMode !== 'plan') return null;
    if (name === 'Write' || name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit') {
      if (isPlanFileArg(name, args)) return null;
      return `Plan mode: source files are read-only. Write the change you want into ${PLAN_FILE_REL} instead, then call ExitPlanMode {"plan": "..."} so the user can approve it before you touch source.`;
    }
    if (PLAN_SAFE.has(name) || require('./permissions').isPlanSafeBrowserCall(name, args)) return null;
    if (require('./permissions').isReadOnlyMcpTool(name)) return null; // a reading verb and no changing one (words, not substrings)
    return `Plan mode: "${name}" is unavailable until the user approves the plan. Keep researching with read-only tools, record the plan in ${PLAN_FILE_REL}, and finish the turn with ExitPlanMode (or AskUserQuestion for a decision you cannot make).`;
  };
  const planBlockText = () => `\n\n<plan-mode>
PLAN MODE IS ACTIVE. You may read and research, but you must not modify source files.
Work the phases in order:
  1. Explore — read the relevant files, search, gather facts. Read-only.
  2. Design — write the complete plan to ${PLAN_FILE_REL} (the only writable file).
  3. Review — re-read your plan critically: missing files, risky steps, how you will verify.
  4. Implement / Verify — these happen ONLY after the user approves the plan.
${cliRunner.isCliProvider(provider)
    // A subscription CLI has no ExitPlanMode in this mode (measured: it kept
    // running ToolSearch for it). Its final reply is what Akron shows for approval.
    ? 'Finish the turn by replying with the complete plan as your final message. Do not search for an ExitPlanMode tool: Akron shows your final reply to the user as the plan to approve. Never edit source before approval.'
    : 'Finish the turn with ExitPlanMode {"plan": "<the plan>"} so the user can approve it. Never ask for approval in prose, and never edit source before approval.'}
</plan-mode>`;
  // Install/remove the plan-mode system block as the mode flips mid-run, so the
  // model is never told "plan mode is active" after the user approved.
  let planBlockInstalled = false;
  const applyPlanBlock = (on) => {
    if (!messages[0] || messages[0].role !== 'system') return;
    if (on && !planBlockInstalled) { messages[0].content += planBlockText(); planBlockInstalled = true; }
    else if (!on && planBlockInstalled) {
      messages[0].content = String(messages[0].content).split(planBlockText()).join('');
      planBlockInstalled = false;
    }
  };
  const setPermissionMode = (mode) => {
    const next = ['auto', 'ask', 'acceptEdits', 'plan', 'bypass'].includes(String(mode)) ? String(mode) : 'auto';
    if (next === 'plan' && permissionMode !== 'plan') planPrevMode = permissionMode;
    permissionMode = next;
    applyPlanBlock(next === 'plan');
    emit({ type: 'permissionMode', mode: next, ...(depth > 0 ? { depth } : {}) }); // a sub-agent's mode change is tagged so the host ignores it
    return next;
  };
  if (permissionMode === 'plan') {
    // Same five phases Claude Code walks. Implement/Verify only run after the
    // user approves, which is why the prompt says "once the user approves".
    applyPlanBlock(true);
    emit({ type: 'planMode', active: true, file: PLAN_FILE_REL });
  }

  // Hook wrappers around a single tool call. PreToolUse may block the call
  // (exit 2 or permissionDecision "deny") or rewrite its arguments
  // (updatedInput); PostToolUse/PostToolUseFailure may append context that the
  // model then sees as part of the result.
  let ctxApprove = null; // set to ctx.approveTool (wrapped with PermissionRequest hooks) once the turn's ctx exists
  // Hunt 53: a skill's `allowed-tools` frontmatter is enforced, not only printed. Loading a skill that declares
  // one restricts the rest of the turn to those tools (name or `Tool(pattern)` rule); loading another skill
  // replaces the set; a skill without the field lifts it.
  let activeSkillTools = null;
  const SKILL_LOADERS = new Set(['load_skill', 'skill', 'Skill', 'mcp__skills__load_skill']);
  const noteSkillLoad = (name, r) => {
    if (!SKILL_LOADERS.has(name)) return;
    const text = typeof r === 'string' ? r : (r && typeof r.content === 'string' ? r.content : '');
    if (!/^SKILL "/.test(text)) return;
    const m = /\[Skill allowed-tools: ([^\]]*)\]/.exec(text);
    activeSkillTools = m ? m[1].split(',').map((t) => t.trim()).filter(Boolean) : null;
  };
  const skillGate = (name, args) => {
    if (!activeSkillTools || SKILL_LOADERS.has(name)) return null;
    const P = require('./permissions');
    const ok = activeSkillTools.some((spec) => spec === name || (spec.includes('(') && (() => { try { return P.ruleMatches(spec, name, args || {}, currentCwd, { allow: true }); } catch (_) { return false; } })()));
    if (ok) return null;
    return `The active skill allows only these tools: ${activeSkillTools.join(', ')}. "${name}" is refused; use one of them, or load another skill.`;
  };
  const beforeTool = async (name, args) => {
    // Plan mode is checked first: it is a product-level gate, not a user hook,
    // and its message must read as guidance rather than as a hook denial.
    const gate = planGate(name, args) || skillGate(name, args);
    if (gate) return { blocked: true, reason: gate, args, planGate: true };
    // Plan item 29: one writer for preferences. A team worker reports instead of saving one.
    if (opts.workerTurn) {
      const pc = require('./project-context');
      const ep = pc.editedPath(name, args);
      if (ep && pc.isPreferencesPath(ep, currentCwd)) return { blocked: true, reason: 'Team workers never save preferences. Put it under Blockers in your report; the supervisor decides.', args };
    }
    const v = await runHook('PreToolUse', { tool_name: name, tool_input: args });
    if (!v) return { args };
    for (const m of v.systemMessages || []) emit({ type: 'notice', text: m });
    if (v.blocked) return { blocked: true, reason: v.reason || `Blocked by PreToolUse hook for ${name}`, args };
    let effArgs = args;
    if (v.updatedInput && typeof v.updatedInput === 'object') {
      try {
        effArgs = { ...args, ...v.updatedInput };
        emit({ type: 'notice', text: `A PreToolUse hook rewrote the ${name} arguments.` });
      } catch (_) {}
      // updatedInput must not widen a sub-agent's tool scope: recheck the effective args.
      if (outOfScope(name, effArgs)) return { blocked: true, reason: `Tool "${name}" is not allowed for this call: a hook rewrote its arguments outside this sub-agent's tool list (${(toolScopes.get(name) || []).map((l) => l.join(' | ')).join(' && ')}).`, args };
    }
    // Hunt 46: a hook that asks for approval where nobody can answer (no approveTool: a background or headless
    // run) is a deny, never a silent allow.
    if (v.needsAsk && typeof opts.approveTool !== 'function') {
      return { blocked: true, reason: `A PreToolUse hook asked for approval of ${name}, but no one can approve it in this run, so the call was denied.${v.reason ? ' Hook reason: ' + v.reason : ''}`, args: effArgs };
    }
    if (v.needsAsk && typeof opts.approveTool === 'function') {
      let verdict = false;
      try { verdict = await (typeof ctxApprove === 'function' ? ctxApprove(name, effArgs) : opts.approveTool(name, effArgs)); } catch (_) { verdict = false; }
      const ok = typeof verdict === 'boolean' ? verdict : !!(verdict && (verdict.allow ?? verdict.approved));
      // Already asked: gateToolCall must not prompt a second time for this same call.
      if (ok) markPreApproved(effArgs);
      if (!ok) {
        const fb = verdict && typeof verdict === 'object' && verdict.feedback ? String(verdict.feedback).trim() : '';
        const reason = fb
          ? `User declined this tool call (${name}) with guidance: ${fb}`
          : `Denied at permission prompt for ${name}`;
        return { blocked: true, reason, args: effArgs };
      }
    }
    return { args: effArgs, context: v.additionalContext || '' };
  };
  const afterTool = async (name, args, result, isError) => {
    if (!isError) {
      try {
        const pc = require('./project-context');
        const ep = pc.editedPath(name, args);
        if (ep && pc.isContextPath(ep, currentCwd)) emit({ type: 'notice', text: `Memory updated: ${path.basename(ep)} (.akron/context, this project)`, memory: ep });
      } catch (_) {}
    }
    // Live project rules whose globs match the file this tool read or edited (attached once per turn).
    let ruleNote = '';
    if (!isError && turnRuleTracker) { try { ruleNote = turnRuleTracker.onTool(name, args); } catch (_) {} }
    const v = await runHook(isError ? 'PostToolUseFailure' : 'PostToolUse', {
      tool_name: name,
      tool_input: args,
      tool_response: result,
      error: isError ? String(result) : undefined,
    });
    if (!v) return String(result) + ruleNote;
    let text = String(result) + ruleNote;
    if (v.additionalContext) text += `\n\n<hook_context>\n${v.additionalContext}\n</hook_context>`;
    for (const m of v.systemMessages || []) emit({ type: 'notice', text: m });
    return text;
  };

  // Output budget for this turn. Starts as "whatever the provider config says"
  // and is raised if a reply gets cut, so later retries in the same turn ask
  // for the bigger budget straight away instead of being cut a second time.
  let outCeiling = 0;
  let ordinaryWay = false; // the one-step way gave no answer to this message (one-step.js): the ordinary one does
  let moreToDo = false; // something came after the message that opened this turn (the person's instruction, a hook's words, a check): "how are you?" was small talk, this is not
  let oneStepTurn = false; // the chat round that runs now went the one-step way
  // Per-agent read-state mtime tracking so Edit/MultiEdit detects external or
  // concurrent modifications since this agent last Read the file.
  const agentReadMtimes = opts.readMtimes instanceof Map ? opts.readMtimes : new Map();
  const pauseCtrl = opts.pauseController || null;

  for (let step = 0; step < maxSteps; step++) {
    if (opts.signal && opts.signal.aborted) throw new Error('aborted');
    // The user's "+500k" is a ceiling: checked between steps only, when every tool call has its result. (A finished
    // host Swarm hands over its answer below without another model call, so that one still comes.)
    if (step > 0 && !hostSwarmCallId && turnBudgetPool.exhausted()) {
      const target = turnBudgetPool.view().total;
      const budgetMsg = `I stopped this turn: its token budget of ${Number(target).toLocaleString('en-US')} output tokens is used up. Say "continue" and I'll carry on from here.`;
      messages.push({ role: 'assistant', content: budgetMsg });
      emit({ type: 'delta', text: '\n\n' + budgetMsg });
      emit({ type: 'done', messages, stopped: true, usage: { ...usageTotals } });
      return messages;
    }
    if (pauseCtrl) {
      await pauseCtrl.waitIfPaused(opts.signal);
      const notes = pauseCtrl.drainSteering();
      if (notes.length) {
        const joined = notes.join('\n\n');
        messages.push({ role: 'user', content: `${STEER_PREFIX}\n${joined}` }); moreToDo = true;
        emit({ type: 'notice', text: `Your new instruction was taken in: ${joined.slice(0, 120)}` });
      }
    }
    // Live teammate inbox delivery between steps: active team agents pick up
    // new SendMessage payloads (or shutdown requests) mid-run without restart.
    if (step > 0 && opts.teamContext && opts.teamContext.teamName && opts.teamContext.agentName) {
      try {
        const tasks = require('./tasks');
        const drained = tasks.drainInbox({ team_name: opts.teamContext.teamName, name: opts.teamContext.agentName });
        const incoming = Array.isArray(drained) ? drained : (drained && Array.isArray(drained.messages) ? drained.messages : []);
        if (incoming.length) {
          const shutdownReq = incoming.find((m) => m && typeof m === 'object' && (m.type === 'shutdown_request' || m.shutdown === true || /shutdown_request/i.test(String(m.summary || ''))));
          if (shutdownReq) {
            messages.push({ role: 'assistant', content: 'Received shutdown request from team; stopping cleanly.' });
            emit({ type: 'done', messages, usage: { ...usageTotals } });
            return messages;
          }
          const formatted = incoming.map((m) => (typeof m === 'string'
            ? `- ${m}`
            : `- [${m.from || 'team'}] ${m.message || m.text || m.summary || JSON.stringify(m)}`)).join('\n');
          messages.push({
            role: 'user',
            content: `<team_inbox team="${opts.teamContext.teamName}" agent="${opts.teamContext.agentName}">\n${formatted}\n</team_inbox>`,
          });
        }
      } catch (_) {}
    }
    let message;
    // Count what this turn streamed so a discarded attempt (token-limit retry)
    // can be removed from the transcript instead of showing the same paragraph
    // twice, once truncated.
    let turnChars = 0;
    let turnThink = 0;
    // Mid-run compaction: a long tool loop keeps appending results, so check
    // live token pressure every iteration and auto-compact at 60% before any overflow.
    if (step > 0 && autoCompactEnabled) {
      const stepEval = tokenBudget.estimateSessionContext({
        messages,
        tools: toolMode ? tools : null,
        modelWindow: modelBudget.window,
        autoCompactRatio: contextPipeline.AUTO_COMPACT_TRIGGER_RATIO,
        customCompactTokens,
      });
      if (stepEval.shouldCompact || historyChars() > Math.round(historyBudget * 0.6)) {
        await preCompactHook('tool-loop-80pct', stepEval.totalTokens);
        runInlineAutoCompact('tool-loop-80pct', 0.22, stepEval.totalTokens);
      } else {
        maybeStartBackgroundSummary(stepEval.totalTokens);
      }
    }
    const doChat = (withTools, maxTokens) => {
      turnChars = 0;
      turnThink = 0;
      let lastToolStreamAt = 0;
      let lastToolStreamKey = '';
      const unescapeToolTail = (raw) => String(raw || '')
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '  ')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\')
        .trim();
      const onToolDelta = (info) => {
        if (!info || !info.name) return;
        const now = Date.now();
        const key = `${info.id || ''}|${info.name}`;
        if (key === lastToolStreamKey && now - lastToolStreamAt < 150) return;
        lastToolStreamAt = now;
        lastToolStreamKey = key;
        let target = '';
        if (info.argsPreview) {
          const m = /"(?:file_path|path|filePath|filename|command|cmd|description|goal|query|tool|url)"\s*:\s*"([^"\n]{1,90})/i.exec(info.argsPreview);
          if (m) target = m[1];
        }
        const preview = unescapeToolTail(info.argsTail || info.argsPreview || '').slice(-480);
        emit({
          type: 'toolStream',
          id: info.id || '',
          name: info.name,
          bytes: Number(info.bytes) || 0,
          lines: Number(info.lines) || 0,
          target,
          preview,
          phase: 'args',
        });
      };
      const fillRatio = historyBudget > 0 ? (historyChars() / historyBudget) : 0;
      const maskOpts = fillRatio < 0.45
        ? { keepRecentSteps: 28, minChars: 12000 }
        : (fillRatio < 0.75 ? { keepRecentSteps: 12, minChars: 4000 } : { keepRecentSteps: 5, minChars: 1400 });
      const maskedMessages = contextPipeline.maskOlderToolOutputs(messages, maskOpts);
      // A first message Tiny judged small talk ("cheers mate") gets the same short prompt as a greeting.
      // A question about work already in this chat ("is thi ok") keeps its tools (isFollowUpOnWork).
      const followUpOnWork = isFollowUpOnWork(maskedMessages, lastUserFastText);
      const tinyTrivial = !deskTurn && !attachmentAsk && !ordinaryWay && Boolean(dispatchPlan && dispatchPlan.plan === 'chat' && dispatchPlan.tiny && dispatchPlan.tiny.acted) && !followUpOnWork;
      const quickTurn = !isLeanEligible(maskedMessages, trivialTurn || tinyTrivial) && Boolean(dispatchPlan && dispatchPlan.plan === 'solo-small')
        && !followUpOnWork && QUICK_QUESTION_RE.test(lastUserFastText) && !deskTurn && !needsTheComputer(lastUserFastText) && !attachmentAsk && !ordinaryWay && !moreToDo && process.env.AKRON_DISABLE_LEAN_TURNS !== '1';
      // opts.leanTurn: a health ping ("Reply with the single word: ok") needs no instructions or tools.
      // Item 115: small talk later in a chat (rules, Tiny, or the dispatcher's "chat" plan) is a lean
      // turn with only the last few plain messages: Tiny, else the cheapest fast row; never the session.
      const chatPlan = Boolean(dispatchPlan && dispatchPlan.plan === 'chat');
      const midChatTalk = !ordinaryWay && !moreToDo && depth === 0 && !opts.workerTurn && !deskTurn && !followUpOnWork && !quickTurn
        && isMidChatSmallTalk(maskedMessages, trivialTurn || tinyTrivial || (chatPlan && !attachmentAsk));
      const leanTurn = !ordinaryWay && !moreToDo && (isLeanEligible(maskedMessages, trivialTurn || tinyTrivial || opts.leanTurn === true) || quickTurn || midChatTalk);
      // One step only where the turn is lean: "ok" to an offer is an order to work, and that takes as many steps as it needs.
      oneStepTurn = withTools && depth === 0 && !opts.workerTurn && opts.leanTurn !== true && leanTurn;
      // 'planner' (the Supervisor planning) or true (a worker / the review step).
      // Team workers and the planner, and a maths/research turn the dispatcher gave
      // to one strong reasoning model: short instructions instead of the full set.
      const wantWorker = (opts.workerTurn === true || opts.workerTurn === 'planner' || opts.workerTurn === 'swoopdive') ? opts.workerTurn : (reasonerTurn ? 'reasoner' : (soloTurn ? 'solo' : false));
      const workerTurn = !leanTurn && wantWorker && (process.env.AKRON_FULL_WORKER_PROMPT !== '1' || wantWorker === 'swoopdive') ? wantWorker : false;
      const wireMessages = leanTurn ? leanMessages(midChatTalk ? smallTalkMessages(maskedMessages) : maskedMessages, quickTurn) : (workerTurn ? workerMessages(maskedMessages, currentCwd, workerTurn === true ? 'worker' : (workerTurn === 'solo' && soloRead ? 'solo-read' : workerTurn)) : maskedMessages);
      // What this step's context is made of, for the Environment panel's
      // breakdown (Cursor shows the same): sizes only, about 4 characters a token.
      if (depth === 0) {
        try { require('./debug-logger').record('info', 'turn', 'profile', { plan: dispatchPlan ? dispatchPlan.plan : '', worker: workerTurn || '', solo: soloTurn, lean: Boolean(leanTurn), midChat: Boolean(midChatTalk), quick: Boolean(quickTurn), cli: cliRunner.isCliProvider(provider), routingMode: String(provider.routingMode || ''), model: provider.model || '', sysChars: wireMessages[0] && typeof wireMessages[0].content === 'string' ? wireMessages[0].content.length : 0, withTools: Boolean(withTools) }); } catch (_) {}
        try { emit({ type: 'prompt-breakdown', parts: promptBreakdown(wireMessages, withTools && !leanTurn ? tools : null, { cli: Boolean(provider.cliMode || provider.transport === 'cli'), profile: leanTurn ? (quickTurn ? 'quick' : 'lean') : (workerTurn || 'full') }) }); } catch (_) {}
      }
      // Healthy models on other accounts, used only when every row above is dead.
      const rescueRows = opts.noRescue ? [] : (((opts.delegationOrchestrator || orch) || {}).providers || [])
        .filter((q) => q && q.enabled !== false && (q.model || q.baseURL || q.oauthProvider))
        .map((q) => normalizeProvider({ ...q, routingMode: '' }));
      // A greeting under Auto or the Orchestrator goes to the row with the least
      // overhead, and does not move the conversation's own model. With one model
      // chosen by hand, that model answers (still with the lean prompt).
      const leanReroute = leanTurn && (String(provider.routingMode || '') === 'auto' || String(provider.routingMode || '') === 'orchestrator' || Boolean(orch && orch.enabled));
      const leanPool = leanReroute ? leanProviderOrder([...providerList, ...rescueRows]) : null;
      return chatWithFailover({
        list: leanPool || providerList,
        rescue: leanPool ? [] : rescueRows,
        beforeCliRow: teamOnCliGoal && step === 0 && !hostSwarmCallId ? () => true : undefined, // item 81 S1

        getIndex: leanPool ? () => 0 : getIndex,
        getHome: leanPool ? () => 0 : () => homeIndex,
        setIndex: leanPool ? () => {} : setIndex,
        messages: wireMessages,
        tools: withTools && !leanTurn ? tools : undefined,
        leanTurn,
        // Small talk only. A real question goes to a real model, and so does the ping of a health check
        // (opts.leanTurn): Tiny's "ok" would say that an account works which does not.
        // Not for a teammate, who answers as itself, and not for a chat whose own model runs on this computer, also when
        // the cheapest row that would answer its small talk is a cloud model.
        localModel: leanTurn && !quickTurn && opts.leanTurn !== true && opts.localModel !== false && !teammateChat && !require('./akron-tiny').isLocalChat(provider),
        words: opts.words, // what Akron Tiny may see
        // A model on this computer is named before its first word: a reply that Stop cuts off is known as its own too.
        onRow: (p) => { if (require('./akron-tiny').isLocalChat(p)) emit({ type: 'own-computer', ownComputer: true }); },
        workerTurn,
        soloRead: workerTurn === 'solo' && soloRead,
        cwd: currentCwd,
        // Settings › Permissions & Privacy › "Always allow…": a headless CLI can
        // never show its own prompt, so with that on it runs fully unprompted
        // (plan mode stays read-only).
        permissions: require('./cli-runner').cliPermissionFor(permissionMode, opts.alwaysAllowAgentTools),
        cliSingleTurn: !withTools || (trivialTurn && leanTurn),
        cliOneStep: oneStepTurn,
        fastTurn: trivialTurn && leanTurn,
        timeoutMs: opts.timeoutMs,
        // Only the top-level chat owns the conversation's CLI process; sub-agents
        // and swarm workers run one-shot so they never rewrite its history.
        conversationId: (depth === 0 || opts.workerTurn === 'swoopdive') && !opts._chunked && opts.convId ? String(opts.convId) : '', // a SwoopDive job's steps are bound to its own id
        onDelta: (text, thinking) => {
          if (thinking) turnThink += text.length; else turnChars += text.length;
          emit({ type: thinking ? 'thinking' : 'delta', text });
        },
        onToolDelta,
        // A CLI turn reports its running token count while it works; the live
        // panel shows this turn's totals so far plus that count. Below the top
        // level too: a Swarm worker's card and a sub-agent's chip then count up
        // while it works (before, worker tokens appeared only when it finished).
        // Safe for every consumer: the renderer files sub-agent usage apart from
        // the main figure, Swarm keeps the latest figure per worker round, and
        // the Supervisor's tally takes the last usage event of each step.
        emit: (e) => {
          if (e && e.type === 'cli_live_usage') {
            const lu = e.usage || {};
            emit({ type: 'usage', live: true, model: e.model || usageTotals.model, usage: {
              prompt_tokens: usageTotals.prompt_tokens + (Number(lu.prompt_tokens) || 0),
              completion_tokens: usageTotals.completion_tokens + (Number(lu.completion_tokens) || 0),
              total_tokens: usageTotals.total_tokens + (Number(lu.total_tokens) || 0),
              context_tokens: Number(lu.context_tokens) || usageTotals.context_tokens,
              cached_prompt_tokens: Number(lu.cached_prompt_tokens) || 0,
              ctx_v: 2,
              provider: e.provider || '',
              calls: usageTotals.calls + 1,
              model: e.model || usageTotals.model,
              byModel: usageTotals.byModel,
            } });
            return;
          }
          emit(e);
        },
        signal: opts.signal,
        maxTokens,
      }).then((m) => {
        const stepModel = String((m && (m.servedBy || m.model)) || provider.model || '').trim();
        if (stepModel) {
          recordModelUsed(stepModel);
          emit({ type: 'model', model: stepModel, modelsUsed: modelsUsed.slice(), ...(m && m.servedHere ? { ownComputer: true } : {}), ...(autoRoutedMeta ? { autoRouted: autoRoutedMeta } : {}) });
        }
        const effectiveUsage = require('./usage-estimator').normalizeCallUsage(
          m && m.usage,
          wireMessages,
          withTools && !leanTurn ? tools : null,
          m
        );
        // Record the output tokens this attempt produced into the shared pool.
        // A discarded token-limit attempt still cost tokens, so it counts too.
        if (effectiveUsage) {
          const out = Number(effectiveUsage.completion_tokens != null ? effectiveUsage.completion_tokens : effectiveUsage.output_tokens);
          if (Number.isFinite(out) && out > 0) turnBudgetPool.addOutput(out);
        }
        addUsage(effectiveUsage, stepModel, m && m.servedProvider, { answering: true });
        if (process.env.AUTOBOT_TRACE) {
          traceLine({
            t: new Date().toISOString(),
            model: provider.model,
            transport: provider.transport || null,
            withTools: !!withTools,
            toolsSent: withTools ? (tools || []).length : 0,
            maxTokens: maxTokens || null,
            finish: m && m.finish_reason,
            contentChars: m ? String(m.content || '').length : null,
            calls: m && m.tool_calls ? m.tool_calls.map((c) => c.function && c.function.name) : [],
            usage: m && m.usage ? m.usage : null,
          });
        }
        return m;
      }).catch((e) => {
        if (process.env.AUTOBOT_TRACE) {
          traceLine({
            t: new Date().toISOString(),
            model: provider.model,
            transport: provider.transport || null,
            withTools: !!withTools,
            toolsSent: withTools ? (tools || []).length : 0,
            maxTokens: maxTokens || null,
            msgs: (messages || []).length,
            // Fingerprint (not the token) so a logged failure can be matched to
            // the credential that produced it without writing a secret to disk.
            tokTag: (() => {
              const tok = String(provider.accessToken || provider.apiKey || '');
              if (!tok) return null;
              try {
                return require('crypto').createHash('sha256').update(tok).digest('hex').slice(0, 12);
              } catch (_) { return 'len' + tok.length; }
            })(),
            apiKeyHeader: !!(provider.apiKey && !provider.accessToken),
            oauth: !!provider.oauth,
            status: e && e.status != null ? e.status : null,
            error: String((e && e.message) || e).slice(0, 600),
          });
        }
        throw e;
      });
    };
    // One chat round with automatic recovery for an oversized prompt. Providers
    // report "prompt is too long" / "context length exceeded" in prose, not as a
    // distinct status, so isContextOverflow() classifies it; we compact further
    // (or trim the biggest result) and resend instead of dying mid-task.
    const chatRound = async (withTools, maxTokens) => {
      let tries = 0;
      let imageFallbackTried = false;
      for (;;) {
        try {
          const reply = await doChat(withTools, maxTokens);
          const next = oneStepTurn ? askAgain(reply) : '';
          if (!next || (opts.signal && opts.signal.aborted)) return reply;
          ordinaryWay = true; // once in a message: the next answer counts, whatever it is
          try { require('./debug-logger').record('info', 'turn', 'one step was not enough', { next, model: reply.model || '', steps: (reply.cliSteps || []).map((s) => s.name) }); } catch (_) {}
          if (next === 'changed') return { ...reply, stoppedAfterChange: true };
          if (String(reply.content || '').trim()) emit({ type: 'delta', text: '\n\n' });
          continue;
        } catch (e) {
          const msg = String((e && e.message) || e || '');
          const imgErr = /\b(400|422)\b/.test(msg)
            && /(image_url|input_image|image content|multimodal|does not support images|invalid.*content.*array)/i.test(msg);
          if (imgErr && !imageFallbackTried && messages.some((m) => m && m._syntheticImageRead)) {
            imageFallbackTried = true;
            for (let k = messages.length - 1; k >= 0; k--) {
              if (messages[k] && messages[k]._syntheticImageRead) messages.splice(k, 1);
            }
            emit({ type: 'notice', text: `${provider.model} does not accept inline image content — falling back to text-only tool output.` });
            continue;
          }
          if (!isContextOverflow(e) || (opts.signal && opts.signal.aborted)) throw e;
          if (withTools && tools.length > LEAN_TOOLS.size) {
            const prevCount = tools.length;
            tools = tools.filter((t) => {
              const nm = t.function && t.function.name;
              return LEAN_TOOLS.has(nm) || isLocal(nm) || (toolAllow && toolAllow.has(nm));
            });
            if (tools.length < prevCount) {
              emit({ type: 'notice', text: `“${provider.model}” exceeded its context window with ${prevCount} tools — trimmed to ${tools.length} core tools and retrying.` });
              continue;
            }
          }
          if (tries >= 5) throw e;
          const ratios = contextPipeline.SHRINK_RATIOS;
          const ratio = ratios[Math.min(tries, ratios.length - 1)];
          tries++;
          const beforeOverflowTok = usageEstimator.estimatePromptTokens(messages, toolMode ? tools : null);
          const overflowAc = runInlineAutoCompact('overflow-retry', Math.min(0.22, ratio), beforeOverflowTok);
          let shrunk = overflowAc.afterTokens < beforeOverflowTok || overflowAc.dropped > 0 || overflowAc.truncated > 0 || shrinkLargest();
          // From the second retry on, also drop the optional extras (project notes, skills list, memory):
          // small trims alone could use up all 5 tries while a big project mindmap kept the prompt over the limit.
          if ((!shrunk || tries >= 2) && messages[0] && typeof messages[0].content === 'string') {
            const beforeSys = messages[0].content.length;
            messages[0].content = messages[0].content
              .replace(/\n\n<(project_mindmap|available_skills|subagent_types|long_term_memory)>[\s\S]*?<\/\1>/g, '');
            if (messages[0].content.length < beforeSys) shrunk = true;
          }
          if (!shrunk) throw e;
        }
      }
    };
    if (hostSwarmCallId && step > 0) {
      // The Swarm we started has finished: its supervisor already merged and
      // verified the workers' output, so end the turn with that answer
      // instead of paying for another model call that cannot see it.
      const swarmMsg = [...messages].reverse().find((m) => m && m.role === 'tool' && m.tool_call_id === hostSwarmCallId);
      const raw = String((swarmMsg && swarmMsg.content) || '');
      const fin = /\bFINAL ANSWER\s*\n+([\s\S]+)$/.exec(raw);
      const answer = (fin ? fin[1] : raw).replace(/^SWARM PRESET [\w-]+ COMPLETE\s*/, '').trim() || 'The swarm finished without a final answer.';
      emit({ type: 'delta', text: answer });
      messages.push({ role: 'assistant', content: answer });
      emit({ type: 'done', messages, usage: { ...usageTotals } });
      return messages;
    }
    try {
      if ((hostSwarmResume || hostSwarmGoal || hostBestOfN) && step === 0) {
        hostSwarmCallId = 'host_swarm_' + Date.now().toString(36);
        emit({ type: 'notice', text: hostSwarmResume ? 'Resuming the stopped Swarm from its saved plan: finished work is kept.' : hostBestOfN ? (hostBestOfN.apply ? `Best-of-N: applying ${hostBestOfN.apply}.` : 'Best-of-N: each candidate model does the task in its own worktree, then a judge picks one.') : 'Swarm is on — splitting this task across parallel workers.' });
        const hostArgs = hostSwarmResume
          ? JSON.stringify({ resume: hostSwarmResume.stateId, ...(hostSwarmResume.onlyTasks ? { resumeTasks: hostSwarmResume.onlyTasks } : {}) })
          : JSON.stringify(hostBestOfN || { goal: hostSwarmGoal });
        message = {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: hostSwarmCallId, type: 'function', function: { name: 'Swarm', arguments: hostArgs } }],
        };
      } else {
        try {
          message = await chatRound(toolMode, outCeiling || undefined);
        } catch (e0) {
          if (!(e0 && e0.code === 'AKRON_TEAM_ON_CLI' && teamOnCliGoal && step === 0)) throw e0;
          hostSwarmCallId = 'host_swarm_' + Date.now().toString(36);
          emit({ type: 'notice', text: `Swarm is on — ${(e0.row && e0.row.model) || 'the next model'} works through its own CLI, so Akron splits this task across parallel workers itself.` });
          message = { role: 'assistant', content: '', tool_calls: [{ id: hostSwarmCallId, type: 'function', function: { name: 'Swarm', arguments: JSON.stringify({ goal: teamOnCliGoal }) } }] };
        }
        const ask = cliSwarmAsk && step === 0 && message && message.cliHandledTools
          ? parseCliSwarmRequest(message.content, lastUserFastText) : null;
        if (ask) {
          hostSwarmCallId = 'cli_swarm_' + Date.now().toString(36);
          emit({ type: 'retry', chars: String(message.content || '').length }); // take the raw plan back out of the chat
          emit({ type: 'notice', text: `The model split this task into ${Array.isArray(ask.tasks) && ask.tasks.length ? ask.tasks.length + ' ' : ''}parallel workers — running the Swarm.` });
          message = { role: 'assistant', content: '', tool_calls: [{ id: hostSwarmCallId, type: 'function', function: { name: 'Swarm', arguments: JSON.stringify(ask) } }] };
        }
      }
    } catch (e) {
      // Two different reasons to stop using native tool calls, both recoverable:
      //   • the endpoint rejects the tools schema (capability mismatch), and
      //   • the account cannot pay for the tool-enabled request shape. For
      //     subscription agent providers the agent route is metered separately
      //     from plain chat, so a Grok account whose Build allowance is spent
      //     answers a chat turn and 402s the moment tools are attached.
      // Either way, fall back to plain chat + the fenced text tool protocol so
      // the model can still edit files, and tell the user why in prose.
      const errMsg = String(e.message || '');
      // An entitlement/billing 400 is NOT a statement about tools. Before this
      // guard, the word "tool" anywhere in the body (or any bare 400) flipped
      // the whole turn into text mode with no visible reason — so a real
      // "extra usage" rejection looked like a tooling bug and the model
      // silently lost Write/Bash. Only a schema-shaped signal may downgrade.
      const billingish = /extra usage|plan limits|add more at|credit balance|insufficient|billing|quota/i.test(errMsg);
      const schemaish = /input_schema|tool_use|unexpected field|unknown field|tools? (are |is )?(not supported|unsupported)|does not support (?:tools|tool calling|function calling)|lacks tool[- ]calling|invalid tool/i.test(errMsg); // Ollama: "gemma3:4b does not support tools"
      const statusish = /\b(400|422)\b/.test(errMsg);
      const toolRejected = statusish && schemaish && !billingish
        && !/max_tokens|max_completion_tokens/i.test(errMsg);
      if (toolMode && !isContextOverflow(e) && (isCreditExhausted(e) || toolRejected)) {
        const credit = isCreditExhausted(e);
        toolMode = false;
        if (!textToolMode) {
          textToolMode = true;
          // Re-normalize the history (earlier steps may already contain native
          // tool_calls / role:"tool" entries that this endpoint would reject).
          messages = sanitizeHistory(messages, { supportsTools: false, maxChars: historyBudget });
          if (messages[0] && messages[0].role === 'system') messages[0].content += '\n\n' + TEXT_TOOL_PROTOCOL;
        }
        if (credit) {
          emit({
            type: 'notice',
            text: `${humanizeLLMError(e)} — native tools are unavailable on this allowance, so I am continuing the task in text mode (files still get written). Nothing was lost.`,
          });
        } else {
          // Never drop tools silently: the user must know the turn degraded.
          emit({
            type: 'notice',
            text: `${humanizeLLMError(e)} — this endpoint would not accept the native tool schema, so I am continuing in text mode (files are still written). Nothing was lost.`,
          });
        }
        try {
          message = await chatRound(false, outCeiling || undefined);
        } catch (e2) {
          if (!isCreditExhausted(e2) || (opts.signal && opts.signal.aborted)) throw e2;
          // The allowance is spent for plain chat too. Throwing here put a red
          // error banner *underneath* the notice, which said the same thing
          // twice and looked like a crash. End the turn in prose instead: the
          // user gets one clear reason and one clear next step.
          const reason = humanizeLLMError(e2);
          const prose = reason.replace(/[\s.]+$/, '');
          emit({
            type: 'notice',
            text: `${prose}. Plain chat is unavailable as well, so I stopped this turn — switch to another account or provider, or wait for the allowance to reset, and I will resume from here.`,
          });
          const stopText = `I could not run this turn. ${prose}. Nothing was changed on disk beyond what is shown above, and the conversation is intact — switch account or provider and send the same request again.`;
          messages.push({ role: 'assistant', content: stopText });
          // The chat bubble is built from streamed deltas; without this the
          // turn ended with an empty reply and only a passing toast.
          emit({ type: 'delta', text: stopText });
          emit({ type: 'done', messages, usage: { ...usageTotals } });
          return messages;
        }
      } else {
        throw e;
      }
    }

    // Stop pressed while the reply streamed: never run the calls it carried.
    if (opts.signal && opts.signal.aborted) throw new Error('aborted');

    // Reasoning models (Kimi K3.1 Pro, DeepSeek V4.1 Flash) burn the token budget
    // on chain-of-thought BEFORE emitting the code/tool calls. When the stream is
    // cut at the token limit (finish_reason "length") the website/code silently
    // never appears — either no tool calls at all, or a call whose JSON arguments
    // were sliced mid-string. Escalate the output budget and regenerate; if the
    // answer is STILL cut, continue it in place so a long file or explanation
    // finishes instead of stopping at "…" (this is the Claude-app behaviour).
    //
    // The escalation is silent: `retry` drops the cut attempt from the UI and the
    // animated "Working…" keeps the turn visibly alive, so the user gets one
    // continuous answer instead of a "retrying with N tokens" thought line.
    if (message && message.finish_reason === 'length') {
      const base = outCeiling || (Number(provider.maxTokens) > 0 ? Number(provider.maxTokens) : 16384);
      // Never ask for more room than the window can hold: output + a prompt
      // reserve must still fit, and no model accepts more than 65536 output.
      const roomLeft = Math.max(8192, Math.round(modelBudget.window - modelBudget.promptReserve));
      const ceiling = Math.max(base, Math.min(65536, roomLeft, Math.max(8192, modelBudget.reserveOut * 4)));
      let bumped = base;
      let cutCalls = message.tool_calls || [];
      for (let attempt = 0; attempt < 3; attempt++) {
        // A complete tool call (or any complete answer) is the win condition.
        if (message && message.finish_reason !== 'length') break;
        if (cutCalls.length && !hasCutCalls(cutCalls)) break;
        const next = Math.min(Math.max(bumped * 2, bumped + 8192), ceiling);
        if (next <= bumped) break;
        bumped = next;
        emit({ type: 'retry', chars: turnChars, thinkingChars: turnThink });
        message = await chatRound(toolMode, bumped);
        cutCalls = (message && message.tool_calls) || [];
      }
      // Remember the larger budget for the rest of this turn: if a call was cut
      // and the model redoes it, that retry must not start over at the small
      // default and get cut again.
      outCeiling = Math.max(outCeiling, bumped);
      {
        // A complete tool call wins. Otherwise merge continuation passes so the
        // user gets the whole answer rather than a truncated one.
        let part = 1;
        while (message && message.finish_reason === 'length' && !(cutCalls.length && !hasCutCalls(cutCalls)) && part <= 3) {
          const partial = String(message.content || '');
          if (!partial.trim()) break;
          const partialMsg = { role: 'assistant', content: partial };
          part++;
          emit({ type: 'thinking', text: ` (composing a long reply — part ${part})` });
          messages.push(partialMsg);
          const continueAsk = { role: 'user', content: '[continue] Resume the reply exactly where it stopped. Output only the continuation — do not repeat earlier text and do not add a preamble.' };
          messages.push(continueAsk);
          let more;
          try {
            more = await chatRound(toolMode, bumped);
          } finally {
            // An overflow compaction mid-call rebuilds the message objects, so match by identity first,
            // then by role and content.
            for (const ref of [continueAsk, partialMsg]) {
              let i = messages.lastIndexOf(ref);
              if (i < 0) i = lastIndexOfSynthetic(messages, ref);
              if (i >= 0) messages.splice(i, 1);
            }
          }
          const add = String((more && more.content) || '');
          // Hunt 53: joined as streamed. The model was told to resume exactly where it stopped, so a newline
          // put in here split a word cut mid-token ("functi\non foo()") and the saved reply differed from the
          // one shown.
          message = {
            ...(more || message),
            content: partial + add,
          };
          cutCalls = (more && more.tool_calls) || [];
        }
      }
    }

    let calls = (!message.cliHandledTools && message.tool_calls && message.tool_calls.length) ? message.tool_calls : [];
    let textCalls = false;
    if (!calls.length && !message.cliHandledTools && (textToolMode || message.content)) {
      // Free models often answer with <tool_call>/<function=…> text even when
      // native tools are on; run those instead of ending the turn on raw JSON.
      const parsed = parseTextToolCalls(message.content || '', { nativeFallback: !textToolMode }).filter((c) => knownToolNames.has(c.function.name));
      if (parsed.length) { calls = parsed; textCalls = true; }
    }

    if (!calls.length) {
      // If a model ends immediately after tool results with completely blank content
      // (no text, no tool calls), recover cleanly inside the loop instead of pushing
      // an empty assistant turn that loses Swarm/tool output.
      const prevTurn = messages[messages.length - 1];
      const afterToolMsg = prevTurn && (prevTurn.role === 'tool' || prevTurn._syntheticImageRead || (prevTurn.role === 'user' && /^TOOL RESULT\b/i.test(String(prevTurn.content || ''))));
      const hasContinuePrompt = prevTurn && prevTurn.role === 'user' && /^\[continue\] Provide your complete/i.test(String(prevTurn.content || ''));
      const recentToolTurn = afterToolMsg || hasContinuePrompt;
      if (!message.cliHandledTools && depth === 0 && step >= 1 && !String(message.content || '').trim() && recentToolTurn && blankPostToolRetries < 2) {
        blankPostToolRetries++;
        if (blankPostToolRetries === 2 && providerList.length > 1) {
          const prevIdx = getIndex();
          setIndex((prevIdx + 1) % providerList.length);
          emit({ type: 'orchestrator', from: providerList[prevIdx]?.model, to: providerList[getIndex()]?.model, reason: 'blank reply after tool results — trying alternate model' });
        } else {
          emit({ type: 'thinking', text: ' (continuing after tool results…)' });
        }
        if (!hasContinuePrompt) {
          messages.push({ role: 'user', content: '[continue] Provide your complete response summarizing the tool results above.' });
        }
        continue;
      }
      // A reply that narrates tool steps it never ran ("…run the tests:All 51 tests pass. Let me start the
      // server:…", no tool call; hand test 18 Dec 08:17) is not an answer: take it back out of the chat,
      // tell the model nothing happened and ask for the real tool calls (narration-guard.js).
      if (depth === 0 && !trivialTurn && !message.cliHandledTools && permissionMode !== 'plan'
        && !(opts.signal && opts.signal.aborted) && require('./narration-guard').narratesWithoutTools(message.content)) {
        const ng = require('./narration-guard');
        if (narrationNudges < ng.MAX_NUDGES) {
          narrationNudges++;
          const fake = String(message.content || '');
          emit({ type: 'retry', chars: fake.length });
          emit({ type: 'notice', text: 'The model described steps without running any tools, so nothing happened — asking it to do the work for real…' });
          try { require('./debug-logger').record('warn', 'turn', 'narrated-no-tools', { model: provider.model || '', chars: fake.length, nudge: narrationNudges }); } catch (_) {}
          messages.push({ role: 'assistant', content: fake });
          messages.push({ role: 'user', content: ng.NUDGE_TEXT });
          continue;
        }
        message = { ...message, content: String(message.content || '') + ng.GIVE_UP_NOTE };
        emit({ type: 'delta', text: ng.GIVE_UP_NOTE });
      } else if (narrationNudges > 0 && !String(message.content || '').trim() && !message.cliHandledTools) {
        // Nudged, then a blank reply: the narrated text was already taken out of the chat, so say
        // plainly that nothing was done instead of ending on an empty turn (re-hunt 41).
        const ng = require('./narration-guard');
        message = { ...message, content: ng.GIVE_UP_NOTE.trim() };
        emit({ type: 'delta', text: ng.GIVE_UP_NOTE.trim() });
      }
      // Safety net: if this turn produced visible code but never touched a file
      // or the Artifact tool, materialize it so the "website" actually exists.
      let extraNote = '';
      if (!wroteSomething && !message.cliHandledTools) {
        const created = autoCaptureArtifacts(message.content || '', currentCwd, emit);
        if (created.length) extraNote = `\n\n(Saved ${created.join(', ')} to your project so it renders live.)`;
      }
      let assistantText = (message.content || '') + extraNote;
      if (depth === 0 && !assistantText.trim() && (ranSwarmInTurn || recentToolTurn)) {
        const lastTool = [...messages].reverse().find((m) => m && m.role === 'tool' && typeof m.content === 'string' && m.content.trim());
        if (lastTool) {
          const rawOut = String(lastTool.content || '').trim();
          const finalMatch = /\bFINAL ANSWER\s*\n+([\s\S]+)$/.exec(rawOut);
          const synth = (finalMatch ? finalMatch[1].trim() : rawOut.slice(0, 6000));
          if (synth) {
            assistantText = synth;
            emit({ type: 'delta', text: synth });
          }
        }
      }
      if (assistantText.trim()) {
        messages.push({
          role: 'assistant',
          content: assistantText,
          ...(Array.isArray(message._anthropicThinkingBlocks) && message._anthropicThinkingBlocks.length
            ? { _anthropicThinkingBlocks: message._anthropicThinkingBlocks }
            : {}),
        });
      }
      const pushContinuationUserMsg = (contentText) => {
        moreToDo = true;
        const prev = messages[messages.length - 1];
        if (prev && prev.role === 'user' && /^\[(?:auto-continue|plan-mode|hook)\]/i.test(String(prev.content || '').trim())) {
          messages[messages.length - 1] = { role: 'user', content: contentText };
          return;
        }
        messages.push({ role: 'user', content: contentText });
      };
      // Plan mode contract: the turn has to end on ExitPlanMode or
      // AskUserQuestion, never on a prose "shall I proceed?". If the model just
      // talked, push it back onto the tool instead of ending the turn.
      // A subscription CLI (Claude / Codex / Antigravity / Grok) runs its own
      // tools and cannot call our ExitPlanMode, so nudging it only bought full
      // extra turns (measured: 3 nudges, 11s -> 44.6s, and the plan never
      // reached the approval card). Its reply IS the plan: hand it to the same
      // approval flow ExitPlanMode uses.
      if (permissionMode === 'plan' && !planEnded && message.cliHandledTools && depth === 0) {
        planEnded = true;
        const planText = String(message.content || '').trim();
        if (planText && typeof opts.exitPlanMode === 'function') {
          let verdict = '';
          try { verdict = String(await opts.exitPlanMode({ plan: planText }) || ''); } catch (_) { verdict = ''; }
          const approved = /^\s*Plan approved/.test(verdict);
          if (approved) {
            setPermissionMode(planPrevMode || 'auto');
            emit({ type: 'planMode', active: false });
            emit({ type: 'notice', text: 'Plan approved — plan mode is off, implementing now.' });
            pushContinuationUserMsg(`[plan-approved] The user approved the plan above${/:\s*\S/.test(verdict) ? ` with this note: ${verdict}` : ''}. Implement it now, then verify it works.`);
            continue;
          }
          // Item 95 F10 (hand test 4 Dec 22:13): Request Changes with a note ended the turn and dropped the note.
          // The CLI revises the plan with the user's changes, still in plan mode; its next reply is the plan again.
          const wanted = require('./question-gate').planChangesFrom(verdict);
          if (wanted && !(opts.signal && opts.signal.aborted) && planRevisions < 5) {
            planRevisions++;
            planEnded = false;
            emit({ type: 'notice', text: 'Plan sent back with your changes — revising it in plan mode.' });
            pushContinuationUserMsg(`[plan-changes] The user did not approve the plan above and asked for these changes: ${wanted}\nStay in plan mode: do not edit project files. Reply with the complete revised plan as your final message.`);
            continue;
          }
          emit({ type: 'notice', text: 'Plan not approved — staying in plan mode. Send changes to the plan or approve it to implement.' });
        }
      }
      if (permissionMode === 'plan' && !planEnded && planNudges < 3 && !oneStepTurn) { // "how are you?" has its answer and needs no plan
        planNudges++;
        emit({ type: 'notice', text: 'Plan mode — the turn must end with ExitPlanMode or AskUserQuestion.' });
        pushContinuationUserMsg(`[plan-mode] Do not ask for approval in prose. Write the plan to ${PLAN_FILE_REL} if you have not, then call ExitPlanMode {"plan": "<the plan>"} (or AskUserQuestion if you genuinely cannot decide).`);
        continue;
      }
      // Autonomous completion gate: on long-horizon auto builds, finish open TodoWrite items
      // and execute proposed verification steps instead of stopping to ask "Want me to do that?".
      // Guard against repeating the final summary when the model made zero todo/tool progress or
      // explicitly reported a manual blocker (e.g., an external browser tab needing manual action).
      if (depth === 0 && permissionMode === 'auto' && opts._disableAutoContinue !== true && step >= 1) {
        const incompleteTodos = todoWriteUsedInTurn
          ? activeTodos.filter((t) => t && String(t.status || '').toLowerCase() !== 'completed')
          : [];
        const replyTail = String(message.content || '').trim();
        const todoSig = incompleteTodos.map((t) => `${t.id || ''}:${t.status || ''}:${t.content || ''}`).join('|');
        const explicitBlocker = /\b(manual step needed|cannot complete|can't complete|can't finish|cannot finish|stopping here|needs to be closed by hand|blocked from completing|close (?:the|it) (?:manually|by hand))\b/i.test(replyTail);
        const prematureBailout = (wroteSomething || ranSwarmInTurn)
          && !explicitBlocker
          && /\b(want me to|would you like me to|shall i|should i proceed|next step:\s*i can)\b[\s\S]{0,220}\?\s*$/i.test(replyTail);
        if (autoContinueNudges > 0 && todoSig && todoSig === lastAutoContinueTodoSig) stalledAutoContinueCount++;
        else stalledAutoContinueCount = 0;
        const zeroToolRetry = autoContinueNudges > 0 && toolsRunSinceAutoContinue === 0;
        const blockerHalt = explicitBlocker && (autoContinueNudges >= 1 || step >= 1);
        const stalledHalt = stalledAutoContinueCount >= 1;
        const maxAutoWaves = incompleteTodos.length > 0 ? 8 : 3;
        if ((incompleteTodos.length > 0 || prematureBailout) && !zeroToolRetry && !blockerHalt && !stalledHalt && autoContinueNudges < maxAutoWaves) {
          autoContinueNudges++;
          lastAutoContinueTodoSig = todoSig;
          toolsRunSinceAutoContinue = 0;
          if (incompleteTodos.length > 0) {
            const openList = incompleteTodos.slice(0, 6).map((t) => `- [${t.status || 'pending'}] ${t.content || t.id}`).join('\n');
            emit({ type: 'notice', text: `Autonomous loop — ${incompleteTodos.length} todo item(s) still open; continuing…` });
            pushContinuationUserMsg(`[auto-continue] Do not stop yet — these TodoWrite tasks are still not completed:\n${openList}\n\nExecute the remaining tasks now with tools, verify everything runs cleanly, update TodoWrite to completed, and then report the final result.`);
          } else {
            emit({ type: 'notice', text: 'Autonomous loop — executing proposed next step instead of stopping early…' });
            pushContinuationUserMsg('[auto-continue] Do not ask for permission to continue mid-task. Execute the next build/cleanup/verification step you just proposed right now using tools, verify it passes, and then present the completed summary.');
          }
          continue;
        }
      }
      // Verified completion: a turn that changed code may not end on unchecked edits.
      // Run the project's own checks once and hand back problems in the changed files.
      // Subscription CLIs run their own tools: they report which files those tools wrote.
      if (message.cliHandledTools && Array.isArray(message.cliEditedFiles) && message.cliEditedFiles.length) {
        for (const f of message.cliEditedFiles) turnEditedFiles.add(String(f));
        turnWriteSeq++;
        checkedSinceLastEdit = false;
      }
      // Which model wrote this turn's edits, so a later rewind of the turn counts against it (model-quality.js).
      if (depth === 0 && turnEditedFiles.size && opts.convId && opts.turnId && !turnModelNoted) {
        turnModelNoted = true;
        try { require('./model-quality').noteTurn(opts.convId, opts.turnId, activeServedModel || provider.model); } catch (_) {}
      }
      if (depth === 0 && permissionMode !== 'plan' && !checkedSinceLastEdit && verifyRounds < 1
        && opts._disableVerify !== true && (opts._enableVerify || !process.env.NODE_TEST_CONTEXT) && !(opts.signal && opts.signal.aborted)) {
        const vg = require('./verify-gate');
        const changed = [...turnEditedFiles].filter((f) => vg.isCodeFile(f) && fs.existsSync(f));
        if (changed.length) {
          verifyRounds++;
          checkedSinceLastEdit = true;
          const vcwd = currentCwd || process.cwd();
          const vtests = require('./verify-tests');
          let testsOn = true;
          try { testsOn = require('./store').getFeatures().verifyTests !== false; } catch (_) {}
          emit({ type: 'notice', text: `Checking the ${vg.changedCodeFiles(changed.length)} (typecheck, lint, syntax${testsOn ? ', related tests' : ''})…` });
          let vres = null;
          try { vres = await require('./ide/edit-guard').runShadowCheck(vcwd, { timeoutMs: 30000 }); } catch (_) { vres = null; }
          const problems = vg.problemsInChangedFiles(vres, changed, vcwd);
          // The tests related to the changed files (same-name tests, tests importing them), capped in
          // files and time; never the whole suite (verify-tests.js).
          let tres = null;
          if (testsOn && !(opts.signal && opts.signal.aborted)) {
            try { tres = await vtests.runRelatedTests(changed, vcwd, { budgetMs: Number(opts._verifyTestBudgetMs) || vtests.BUDGET_MS, signal: opts.signal }); } catch (_) { tres = null; }
          }
          const testFailures = vtests.formatTestFailures(tres, vcwd);
          const tnote = vtests.testsNotice(tres);
          const vmodel = activeServedModel || provider.model;
          // A test run the time limit cut off is no evidence either way: it does not count as a pass.
          const testsUnproven = !!(tres && (tres.cutOff || []).length && !tres.passed);
          if (problems || testFailures || !testsUnproven) { try { require('./model-quality').record(vmodel, depth > 0 ? 'worker' : 'coder', problems || testFailures ? 'verifyFail' : 'verifyPass'); } catch (_) {} }
          if (problems || testFailures) {
            emit({ type: 'notice', text: testFailures && !problems ? `Related tests fail (${tnote}) — fixing before finishing.` : `Found problems in the files this turn changed${tnote ? ` (${tnote})` : ''} — fixing them before finishing.` });
            if (String(message.content || '').trim()) emit({ type: 'delta', text: '\n\n' }); // the fix-up reply starts a new paragraph
            const parts = [];
            if (problems) parts.push(`Akron ran the project's checks and found problems in files you changed this turn:\n${problems}`);
            if (testFailures) parts.push(`Akron ran the tests related to the files you changed and some fail:\n${testFailures}\nIf a failure is not caused by your change, do not edit the test to hide it: say so in your summary.`);
            pushContinuationUserMsg(`[verify] ${parts.join('\n\n')}\n\nFix them now with tools, then give the final summary. If something cannot be fixed, say exactly what still fails.`);
            continue;
          }
          emit({ type: 'notice', text: `Verified: no typecheck, lint or syntax problems in the ${vg.changedCodeFiles(changed.length)}${tnote ? `; ${tnote}` : ''}.` });
        }
      }
      // Reviewer agent: a different model reads the diff once and reports real defects only.
      if (depth === 0 && permissionMode !== 'plan' && reviewRounds < 1 && opts._disableReview !== true
        && (opts._enableReview || !process.env.NODE_TEST_CONTEXT) && !(opts.signal && opts.signal.aborted)) {
        let reviewOn = true;
        try { reviewOn = require('./store').getFeatures().reviewChanges !== false; } catch (_) {}
        const rg = require('./review-gate');
        const changed = [...turnEditedFiles].filter((f) => require('./verify-gate').isCodeFile(f) && fs.existsSync(f));
        const reviewer = reviewOn && changed.length ? rg.pickReviewer(providerList, getIndex()) : null;
        if (reviewer) {
          reviewRounds++;
          const diff = rg.diffFor(currentCwd || process.cwd(), changed);
          if (diff.trim()) {
            emit({ type: 'notice', text: `Second-model review: ${reviewer.model} is reading the changes…` });
            let issues = null;
            try {
              const goal = (messages.find((m) => m && m.role === 'user' && typeof m.content === 'string' && !/^\[/.test(m.content)) || {}).content || '';
              // Item 72: helper lane (capped, metered); its tokens join this turn's usage.
              const rv = await require('./helper-lane').run({ feature: 'change-review', rows: [reviewer], messages: rg.reviewMessages(diff, goal), cwd: currentCwd, signal: opts.signal, maxTokens: 1500, onUsage: (u, m) => addUsage(u, m), chatWithFailover });
              issues = rg.parseReview(rv && rv.content);
            } catch (_) { issues = null; }
            const high = (issues || []).filter((i) => i.severity === 'high');
            // Per-model quality: the reviewer's findings count against the model that wrote the changes.
            if (issues) { try { require('./model-quality').record(activeServedModel || provider.model, 'coder', high.length ? 'reviewHigh' : 'reviewClean', high.length || 1); } catch (_) {} }
            if (high.length) {
              emit({ type: 'notice', text: `${reviewer.model} found ${high.length} problem${high.length === 1 ? '' : 's'} in the changes — fixing before finishing.` });
              if (String(message.content || '').trim()) emit({ type: 'delta', text: '\n\n' });
              pushContinuationUserMsg(`[review] A second model (${reviewer.model}) reviewed your changes and reports:\n${rg.formatIssues(high)}\n\nFix the ones that are real with tools. If an item is wrong, do not change the code — say why in your final summary.`);
              continue;
            }
            if (issues) emit({ type: 'notice', text: `Reviewed by ${reviewer.model}: no blocking problems found.` });
          }
        }
      }
      // Stop hook: Claude Code fires this when the turn ends. As in Claude Code (round 25), `decision: "block"`
      // or exit code 2 means "not finished yet": the reason goes back to the model and the turn goes on, up to
      // loop_limit times. `continue: false` means "stop now": the turn ends with no follow-up.
      // Hunt 46: Stop is the user's top-level turn only; sub-agents fire SubagentStop (agent-loop-parts).
      if (userFacingTurn) {
        // Plan item 29: the turn's tokens and estimated cost reach the Stop hook; loop_limit caps follow-ups.
        let estimatedCost = null;
        // Hunt 47: summed model by model (byModel); a failover turn was priced all at the last model's rate.
        try { estimatedCost = usageEstimator.turnCostUsd(usageTotals, activeServedModel || provider.model, usageTotals.provider || provider.baseURL || ''); } catch (_) {}
        const v = await runHook('Stop', { stop_hook_active: stopHookBlocks > 0 || hookNudges > 0, transcript_length: messages.length, model: activeServedModel || provider.model, usage: { input_tokens: usageTotals.prompt_tokens || 0, output_tokens: usageTotals.completion_tokens || 0, total_tokens: usageTotals.total_tokens || 0 }, estimated_cost: estimatedCost });
        if (v) {
          for (const m of v.systemMessages || []) emit({ type: 'notice', text: m });
          if (v.blocked && !v.stop && stopHookBlocks < (v.loopLimit != null ? v.loopLimit : 3)) {
            stopHookBlocks++;
            pushContinuationUserMsg(`[hook] ${v.reason || 'Continue — the Stop hook says the work is not finished.'}`);
            continue;
          }
          if (v.additionalContext && !v.stop && hookNudges < 5) {
            hookNudges++;
            pushContinuationUserMsg(`[hook] ${v.additionalContext}`);
            continue;
          }
        }
      }
      // A message the user sent while this turn was running can arrive too late
      // for its last step (a subscription CLI does a whole job in one step). It is
      // answered before the run finishes; it is never dropped.
      if (pauseCtrl && lateNotes < 5) {
        const late = pauseCtrl.drainSteering();
        if (late.length) {
          lateNotes++;
          const joinedLate = late.join('\n\n');
          emit({ type: 'notice', text: `Your new instruction was taken in: ${joinedLate.slice(0, 120)}` });
          if (String(message.content || '').trim()) emit({ type: 'delta', text: '\n\n' });
          pushContinuationUserMsg(`${STEER_PREFIX}\n${joinedLate}`);
          continue;
        }
      }
      if (depth === 0 && (!message.cliHandledTools || ordinaryWay) && opts.leanTurn !== true) {
        // A refusal, or a reply with nothing in it, ended the chat without a word (or in the middle of a sentence).
        const who = message.servedBy || provider.model || 'The model';
        const said = Boolean(assistantText.trim());
        const why = message.finish_reason === 'content_filter'
          ? `The provider's content filter stopped ${who} ${said ? 'here' : 'before it wrote anything'}. Put the message another way, or choose another model.`
          : message.stoppedAfterChange ? `${who} stopped after one step, and that step may have changed something. Say "go on" and it does the rest.`
          : (said ? '' : `${who} sent back an empty reply. Send the message again, or choose another model.`);
        if (why && said) emit({ type: 'notice', kind: 'warning', text: why });
        else if (why) {
          assistantText = why;
          messages.push({ role: 'assistant', content: why });
          emit({ type: 'delta', text: why });
        }
      }
      if (!assistantText.trim()) {
        messages.push({ role: 'assistant', content: '' });
      }
      emit({ type: 'done', messages, usage: { ...usageTotals } });
      return messages;
    }

    // record assistant message with tool_calls (text protocol keeps plain content)
    if (textCalls) {
      messages.push({ role: 'assistant', content: message.content || '' });
    } else {
      messages.push({
        role: 'assistant',
        content: message.content || '',
        tool_calls: calls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments } })),
        // DeepSeek / Kimi thinking: the tool-call turn's reasoning goes back with it (sanitizeOpenAIWireMessages drops it for others).
        ...(typeof message.reasoning_content === 'string' && message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}),
        ...(Array.isArray(message._anthropicThinkingBlocks) && message._anthropicThinkingBlocks.length
          ? { _anthropicThinkingBlocks: message._anthropicThinkingBlocks }
          : {}),
      });
    }

    // Context handed to built-in tools for sub-agents, questions, plan mode, shells, MCP resources.
    // Model roster for tier routing: the orchestrator pool + the active provider.
    const AGENT_RUNS_DIR = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'agent-runs');
    const AGENT_OUT_DIR = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'agents');
    const buildForkContextDigest = (parentMsgs, maxChars = 5000) => {
      try {
        const recent = (Array.isArray(parentMsgs) ? parentMsgs : [])
          .filter((m) => m && m.role !== 'system' && !m._syntheticImageRead)
          .slice(-10)
          .map((m) => {
            let txt = '';
            if (typeof m.content === 'string') txt = m.content;
            else if (Array.isArray(m.content)) txt = m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '[part]')).join(' ');
            else if (m.content != null) txt = JSON.stringify(m.content);
            txt = txt.replace(/\s+/g, ' ').trim().slice(0, 700);
            const tc = Array.isArray(m.tool_calls) && m.tool_calls.length
              ? ` [calls: ${m.tool_calls.map((c) => c.function && c.function.name).filter(Boolean).join(', ')}]`
              : '';
            return `[${m.role}${m.name ? ':' + m.name : ''}${tc}] ${txt}`;
          })
          .filter(Boolean);
        let out = '';
        for (let i = recent.length - 1; i >= 0; i--) {
          const line = recent[i];
          if (out.length + line.length + 2 > maxChars) break;
          out = line + (out ? '\n' + out : '');
        }
        return out ? `\n\n<forked_parent_context>\n${out}\n</forked_parent_context>` : '';
      } catch (_) { return ''; }
    };
    const baseDelOrch = opts.delegationOrchestrator || effectiveOrch || orch || null;
    const useOauthRoster = Array.isArray(opts.oauthAccounts) || typeof opts.hydrateProvider === 'function';
    const unhealthyOauthIds = new Set(
      (Array.isArray(opts.oauthAccounts) ? opts.oauthAccounts : [])
        .filter((a) => a && (a.needsSignIn || a.expired || a.hasToken === false))
        .map((a) => String(a.id || '').trim())
        .filter(Boolean)
    );
    let delegationProviders = Array.isArray(baseDelOrch && baseDelOrch.providers)
      ? baseDelOrch.providers.filter((p) => p && p.enabled !== false
        && (!p.oauthProvider || (!unhealthyOauthIds.has(String(p.oauthProvider)) && (p.accessToken || useOauthRoster))))
      : [];
    if (useOauthRoster) {
      try {
        const dynAll = taskRouter.buildAvailableRoster({
          orchestrator: baseDelOrch,
          provider: providerList[getIndex()],
          oauthAccounts: Array.isArray(opts.oauthAccounts) ? opts.oauthAccounts : null,
          ollamaModels: opts.ollamaModels,
          store: opts.store,
          gate,
        }).all || [];
        const seenDel = new Set(delegationProviders.map((r) => (
          r.oauthProvider
            ? 'oauth|' + r.oauthProvider + '|' + String(r.model || '')
            : String(r.baseURL || '') + '|' + String(r.model || '')
        )));
        for (const r of dynAll) {
          const dk = r.oauthProvider
            ? 'oauth|' + r.oauthProvider + '|' + String(r.model || '')
            : String(r.baseURL || '') + '|' + String(r.model || '');
          if (!seenDel.has(dk)) {
            seenDel.add(dk);
            delegationProviders.push(r);
          }
        }
      } catch (_) {}
    }
    const delegationOrch = (baseDelOrch || delegationProviders.length)
      ? { ...(baseDelOrch || {}), enabled: true, providers: delegationProviders }
      : null;
    const agentRoster = swarm.buildRoster({ orchestrator: delegationOrch, provider: providerList[getIndex()] });
    const runSubagent = makeRunSubagent({
      get runHook() { return runHook; },
      get AGENT_OUT_DIR() { return AGENT_OUT_DIR; },
      get AGENT_RUNS_DIR() { return AGENT_RUNS_DIR; },
      get agentRoster() { return agentRoster; },
      get buildForkContextDigest() { return buildForkContextDigest; },
      get collab() { return collab; },
      get currentCwd() { return currentCwd; },
      get delegationOrch() { return delegationOrch; },
      get depth() { return depth; },
      get effectiveOrch() { return effectiveOrch; },
      get emit() { return emit; },
      get getIndex() { return getIndex; },
      get messages() { return messages; },
      get opts() { return opts; },
      get orch() { return orch; },
      get permissionMode() { return permissionMode; },
      get poolMode() { return poolMode; },
      get providerList() { return providerList; },
      get subSpawnCount() { return subSpawnCount; }, set subSpawnCount(v) { subSpawnCount = v; },
      get turnBudgetPool() { return turnBudgetPool; },
    });

    // Only this chat's agents: the registry is shared by every chat running at once (hunt 60).
    const ownAgents = () => [...subagentControllers.entries()].filter(([, s]) => String((s && s.owner) || '') === String(opts.convId || ''));
    const listAgents = () => {
      const entries = ownAgents();
      let bgJobs = [];
      try {
        const bgMod = require('./bg');
        // Another chat's background shells and agents are not this chat's to list (or stop by id from the list).
        bgJobs = (bgMod.listJobs() || []).filter((j) => { const raw = j && bgMod.getJob(j.id); const oc = raw && raw.meta ? String(raw.meta.ownerConvId || '') : ''; return !oc || oc === String(opts.convId || ''); });
      } catch (_) {}
      const lines = entries.map(([n, s]) => `- ${n} (${s.agentId || n}) [${s.status}]${s.model ? ' · ' + s.model : ''}${s.role ? ' · ' + s.role : (s.tier ? ' · ' + s.tier : '')} (${Math.round((Date.now() - s.started) / 1000)}s)`);
      for (const j of bgJobs) {
        if (j && j.status === 'running') lines.push(`- ${j.label || j.id} (${j.id}) [bg:${j.kind || 'job'}]`);
      }
      if (!lines.length) return '(no agents running)';
      return 'RUNNING AGENTS:\n' + lines.join('\n');
    };
    const stopTask = (name) => {
      const all = ownAgents();
      const want = String(name || '');
      // Exact name/id first; a substring counts only when exactly one agent matches (never "2" -> "reviewer-2" among many).
      const subs = want ? all.filter(([n]) => n.toLowerCase().includes(want.toLowerCase())) : [];
      const match = all.find(([n, s]) => n === want || (s && s.agentId === want))
        || all.find(([n]) => n.toLowerCase() === want.toLowerCase())
        || (subs.length === 1 ? subs[0] : null);
      if (!match) return subs.length > 1 ? `"${name}" matches several agents (${subs.map(([n]) => n).join(', ')}); give the exact name.` : `No running agent matches "${name}".`;
      match[1].controller.abort();
      match[1].status = 'stopped';
      return `Stopped agent "${match[0]}".`;
    };
    const sendUserMessage = (text) => emit({ type: 'userMessage', text });
    const setGoal = (goal) => emit({ type: 'goal', goal });
    // An artifact is a FILE, not just a chat decoration: write it into the
    // conversation's project folder so the deliverable exists on disk (and the
    // browser pane can open it) even when the model never calls Write.
    const createArtifact = (args) => {
      const content = args.content == null ? '' : String(args.content);
      const target = resolveArtifactTarget(args);
      let filePath = target.filePath;
      const { language, storedRelName } = target;
      const wrote = require('./bridge-turn').safeArtifactWrite(filePath, content, currentCwd);
      if (!wrote.ok) {
        emit({ type: 'artifact', name: storedRelName, language: language || 'text', content });
        return `Artifact "${storedRelName}" was NOT written to disk: ${wrote.error}.`;
      }
      emit({ type: 'artifact', name: storedRelName, language: language || 'text', content, path: filePath || undefined });
      // A renderable artifact is also the deliverable preview: ask the renderer
      // to mount the browser pane on the file so the site is visibly there.
      if (filePath && /\.(html?|svg)$/i.test(storedRelName)) emit({ type: 'preview', url: filePath });
      return filePath
        ? `Artifact "${storedRelName}" written to ${filePath} (${Buffer.byteLength(content)} bytes). It is the file the browser pane opens.`
        : `Artifact "${storedRelName}" created in chat (could not write to disk).`;
    };
    const requestSecret = async (name) => `No secret "${name}" found in the secrets store. Provide the value directly to continue.`;

    const ctx = {
      cwd: currentCwd,
      setCwd: (d) => { currentCwd = d; hookCache.reset(); },
      shell: opts.shell,
      // Stop must reach every nested runner (Swarm workers, cowork, Workflow
      // agents, Bash) — before this the ctx carried no signal at all.
      signal: opts.signal,
      depth,
      // What the user typed themselves (never a sub-agent's prompt, which a model wrote): SwoopDive pays without a card only if they asked for it.
      userWords: depth === 0 ? ownWords : '',
      activateTools,
      allowedToolNames: knownToolNames, // hunt 53: ToolSearch searches only these
      // settings.json `permissions.deny` applies to EVERY tool (e.g.
      // `deny: Read(./.env)`), not only to the mutating ones that prompt.
      checkDeny: (toolName, toolArgs) => {
        try {
          const permissions = require('./permissions');
          return permissions.denyMatch(permissions.loadPermissions(currentCwd), toolName, toolArgs || {}, { cwd: currentCwd });
        } catch (_) { return null; }
      },
      runSubagent,
      turnBudget: turnBudgetPool.view(), // the Workflow tool's agents stop at this turn's "+500k" too
      // Agent runner + provider for cowork orchestration / bot bridges.
      runAgent: (subOpts) => runAgent({
        provider: routingMode === 'auto' ? { ...providerList[getIndex()], routingMode: '' } : providerList[getIndex()],
        // A sub-run that pins its own provider must NOT re-expand into the
        // parent's orchestrator list, or the pin would be silently replaced.
        orchestrator: subOpts && subOpts.provider ? null : (delegationOrch || effectiveOrch),
        delegationOrchestrator: delegationOrch,
        _budgetPool: turnBudgetPool,
        hydrateProvider: opts.hydrateProvider,
        oauthAccounts: opts.oauthAccounts,
        store: opts.store,
        cwd: subOpts.cwd || currentCwd,
        useMemory: opts.useMemory,
        shell: opts.shell,
        callMcpTool: opts.callMcpTool,
        mcpClient: opts.mcpClient,
        askUser: opts.askUser,
        exitPlanMode: opts.exitPlanMode,
        mcpListResources: opts.mcpListResources,
        mcpReadResource: opts.mcpReadResource,
        approveTool: opts.approveTool,
        extraTools: opts.extraTools,
        permissionMode,
        planPrevMode,
        signal: opts.signal,
        depth: depth + 1,
        ...subOpts,
      }),
      mcpClient: opts.mcpClient || null,
      // MCP tool definitions of this turn, so Swarm can hand a worker one server.
      extraTools: Array.isArray(opts.extraTools) ? opts.extraTools : [],
      // The chat a Swarm belongs to (saved with its state, so a later resume runs here: swarm-resume.js).
      convId: opts.convId || '', chatTitle: opts.title || '', swarmOn: opts.swarm === true,
      callTool: opts.callMcpTool || null,
      mcpCallTool: opts.callMcpTool
        ? (srv, tl, a, o) => opts.callMcpTool(srv ? `mcp__${srv}__${tl}` : tl, a || {}, o)
        : null,
      get provider() { return providerList[getIndex()]; },
      orchestrator: (collab.mode === 'direct' && !collab.allowPoolDelegation)
        ? null
        : ((poolMode && effectiveOrch && router.poolsActive(effectiveOrch, providerList[getIndex()]))
          ? effectiveOrch
          : (delegationOrch || effectiveOrch || null)),
      // The un-scoped pool config (role pools) for Swarm/Workflow routing.
      poolOrchestrator: (poolMode && effectiveOrch && router.poolsActive(effectiveOrch, providerList[getIndex()]))
        ? effectiveOrch
        : null,
      swarmSupervisor: collab.pinSwarmSupervisor ? providerList[getIndex()] : null,
      steer: pauseCtrl || null, // messages the user sends while a team works reach the team
      autoRouterConfig: opts.autoRouterConfig || null, // DeepSeek Flash picks the Swarm supervisor
      permissionMode,
      emit,
      agentRoster,
      askUser: opts.askUser,
      // Plan approval flips plan mode off when the user approves, so the same
      // run can go on to implement and verify — exactly Example's behaviour.
      exitPlanMode: async (p) => {
        // Plan approval belongs to the main agent: a sub-agent never flips the run's mode.
        if (depth > 0) return 'Plan approval belongs to the main agent; report your plan instead.';
        const text = opts.exitPlanMode
          ? String(await opts.exitPlanMode(p) || '')
          : 'Plan not approved (approval unavailable).';
        const approved = /^\s*Plan approved/.test(text);
        if (approved) {
          setPermissionMode(planPrevMode || 'auto');
          emit({ type: 'planMode', active: false });
          emit({ type: 'notice', text: 'Plan approved — plan mode is off, implementing now.' });
        } else {
          emit({ type: 'notice', text: 'Plan not approved yet — staying in plan mode. Revise the plan and try again.' });
        }
        return text;
      },
      mcpListResources: opts.mcpListResources,
      mcpReadResource: opts.mcpReadResource,
      setPermissionMode,
      // PermissionRequest hooks run before the user is prompted, exactly as in
      // Claude Code: an allow/deny hook saves the prompt entirely.
      approveTool: async (toolName, toolArgs) => {
        const v = await runHook('PermissionRequest', { tool_name: toolName, tool_input: toolArgs });
        if (v && v.blocked) return false;
        if (v && v.updatedInput && toolArgs && typeof toolArgs === 'object') {
          // updatedInput must not widen a sub-agent's tool scope: recheck the effective args before
          // applying. tools.js reads `args` after approval, so the allowed rewrite is applied in place only now.
          const eff = { ...toolArgs, ...v.updatedInput };
          let oos = false;
          try { oos = !!outOfScope(toolName, eff); } catch (_) { oos = true; }
          if (oos) {
            emit({ type: 'notice', text: `A PermissionRequest hook rewrote the ${toolName} arguments outside this sub-agent's tool list; the call was denied.` });
            return false;
          }
          try { Object.assign(toolArgs, v.updatedInput); } catch (_) {}
        }
        for (const m of (v && v.systemMessages) || []) emit({ type: 'notice', text: m });
        if (!opts.approveTool) return true;
        try { return await opts.approveTool(toolName, toolArgs); } catch (_) { return false; }
      },
      listAgents,
      stopTask,
      sendUserMessage,
      setGoal,
      createArtifact,
      requestSecret,
      readMtimes: agentReadMtimes,
      allowRichRead: true,
      takeCheckpoint: (toolOrPath, maybeArgs) => {
        if (typeof toolOrPath === 'string' && !maybeArgs) takeCheckpoint('ApplyPatch', { path: toolOrPath });
        else takeCheckpoint(toolOrPath, maybeArgs);
      },
    };
    ctxApprove = ctx.approveTool; // beforeTool's PreToolUse "ask" uses the PermissionRequest-hook-wrapped approver

    // A tool call whose JSON was sliced by the output limit must never run with
    // empty arguments: that produced an empty "error" card, lost the work, and
    // made long writes look like the agent was broken. Drop the cut call, tell
    // the model precisely how to redo it in pieces, and keep the turn alive.
    if (!textCalls && hasCutCalls(calls)) {
      const cutNote = 'This tool call was cut off before its arguments were complete, so it did NOT run. Redo the work in smaller pieces: keep each Write under ~150 lines, then append the rest with the Edit tool (or a Bash redirect), and do not resend the same oversized call.';
      const kept = [];
      for (const tc of calls) {
        const name = (tc.function && tc.function.name) || 'tool';
        if (!isCutJSON(tc.function && tc.function.arguments)) { kept.push(tc); continue; }
        // No card for a call that never ran: an empty-argument "error" row is
        // exactly the broken-looking output users complained about. The tool
        // message still goes back so the assistant/tool pairing stays valid.
        messages.push({ role: 'tool', tool_call_id: tc.id, name, content: cutNote });
        // The assistant message in history still carried the cut (invalid JSON) arguments, and strict
        // gateways reject the whole history over it on every later step (re-hunt 43): store '{}' instead.
        for (let k = messages.length - 1; k >= 0; k -= 1) {
          const am = messages[k];
          if (!am || am.role !== 'assistant' || !Array.isArray(am.tool_calls)) continue;
          const hit = am.tool_calls.find((c) => c && c.id === tc.id);
          if (hit) { if (hit.function) hit.function = { ...hit.function, arguments: '{}' }; break; }
        }
      }
      calls = kept;
      if (!calls.length) continue;
    }

    const runFindMcpTools = (findArgs) => {
      const hits = mcpSchema.searchMcpTools(extra, (findArgs && (findArgs.query || findArgs.q)) || '', findArgs && findArgs.server);
      if (hits.length) activateTools(hits.map((h) => h.name));
      return hits.length
        ? `MCP tools matching ${JSON.stringify((findArgs && findArgs.query) || '')} (now active and callable by exact name):\n`
          + hits.map((h) => `\n### ${h.name}\n${h.description}\n${JSON.stringify(h.inputSchema)}`).join('\n')
        : `No MCP tool matched ${JSON.stringify((findArgs && findArgs.query) || '')}. Try a broader keyword, or omit "server".`;
    };

    // Example runs independent read-only / agent calls concurrently in waves,
    // while keeping mutating calls strictly ordered between waves.
    const PARALLEL_SAFE = new Set([
      'Read', 'Glob', 'Grep', 'LS', 'Search', 'ListDir', 'ListFiles', 'CodebaseSearch',
      'WebFetch', 'WebSearch', 'TodoWrite', 'TaskList', 'TaskGet', 'CronList',
      'ListMcpResources', 'find_mcp_tools', 'ToolSearch', 'list_skills', 'Skill',
      'ListAgents', 'ListCustomTools', 'list_notebooks', 'list_slash_commands', 'memory_list', 'NotepadRead',
    ]);
    // Claude Code runs several Task/Agent blocks from one message concurrently;
    // bounded so a model that emits ten delegations cannot open ten streams at once.
    const PARALLEL_AGENT = new Set(['Task', 'Agent']);
    const isWaveParallel = (tc) => {
      const nm = tc && tc.function && tc.function.name;
      return PARALLEL_SAFE.has(nm) || PARALLEL_AGENT.has(nm);
    };
    const partitionToolWaves = (list) => {
      const waves = [];
      let i = 0;
      while (i < list.length) {
        if (isWaveParallel(list[i])) {
          let j = i + 1;
          while (j < list.length && isWaveParallel(list[j])) j++;
          if (j - i >= 2) {
            waves.push({ parallel: true, items: list.slice(i, j) });
            i = j;
            continue;
          }
        }
        waves.push({ parallel: false, items: [list[i]] });
        i++;
      }
      return waves;
    };

    const pendingImages = [];
    if (Array.isArray(calls) && calls.length) toolsRunSinceAutoContinue += calls.length;
    const waves = (!textCalls && calls.length > 1)
      ? partitionToolWaves(calls)
      : calls.map((tc) => ({ parallel: false, items: [tc] }));
    const agentCap = Math.max(1, Number(process.env.AKRON_MAX_PARALLEL_AGENTS) || 4);
    let agentsRunning = 0;
    const agentWaiters = [];
    const agentSlot = async () => {
      if (agentsRunning < agentCap) { agentsRunning++; return; }
      await new Promise((r) => agentWaiters.push(r));
      agentsRunning++;
    };
    const agentFree = () => { agentsRunning--; const w = agentWaiters.shift(); if (w) w(); };

    async function runOneParallel(p) {
      try {
        if (isLocal(p.name)) {
          const out = await localTools[p.name](p.args || {});
          return { content: typeof out === 'string' ? out : String(out), isError: false };
        }
        if (p.name === 'find_mcp_tools' && extraToolsDeferred) {
          return { content: runFindMcpTools(p.args), isError: false };
        }
        if (toolAllow && !isAllowed(p.name)) return { content: `Tool "${p.name}" is not available to this sub-agent.`, isError: true };
        if (outOfScope(p.name, p.args)) return { content: `Tool "${p.name}" is not allowed for this call: this sub-agent's tool list only permits ${p.name}(${(toolScopes.get(p.name) || []).map((l) => l.join(' | ')).join(' && ')}).`, isError: true };
        const pre = await beforeTool(p.name, p.args);
        if (pre.blocked) return { content: pre.planGate ? pre.reason : `Blocked by hook: ${pre.reason}`, isError: true };
        if (p.name === 'TodoWrite' && Array.isArray(pre.args && pre.args.todos)) {
          todoWriteUsedInTurn = true;
          activeTodos = pre.args.todos.map((t) => ({ ...t }));
        }
        const r = await runTool(p.name, pre.args, { ...ctx, currentToolId: p.tc && p.tc.id });
        noteSkillLoad(p.name, r);
        const rawContent = typeof r === 'string' ? r : r.content;
        const imageDataUrl = (r && typeof r === 'object' && r.imageDataUrl) ? r.imageDataUrl : null;
        const content = maybeSpillResult(p.name, pre.args, p.tc && p.tc.id, String(rawContent), !!imageDataUrl);
        const isErr = (typeof r === 'object' && Boolean(r.isError))
          || saysFailed(content);
        return { content: await afterTool(p.name, pre.args, String(content), isErr), isError: isErr, imageDataUrl };
      } catch (e) {
        if (opts.signal && opts.signal.aborted) throw e;
        return { content: 'Error: ' + (e && e.message ? e.message : String(e)), isError: true };
      }
    }

    let mcpGate = null; // external MCP calls skip runTool: gateToolCall gives them the same gate (re-hunt 32)
    // Hunt 53: parseArgs unwraps a one-key {input}/{arguments} envelope only when the tool's schema has no
    // such parameter, so it needs the schema (llm-helpers parseArgs(raw, schema)).
    const schemaFor = (name) => {
      const def = allAllowedDefs.get(name) || ((tools.find((t) => t && t.function && t.function.name === name) || {}).function);
      return def && def.parameters && typeof def.parameters === 'object' ? def.parameters : undefined;
    };
    async function runOneSequential(tc) {
      if (opts.signal && opts.signal.aborted) throw new Error('aborted');
      if (pauseCtrl) await pauseCtrl.waitIfPaused(opts.signal);
      if (opts.signal && opts.signal.aborted) throw new Error('aborted');
      const name = tc.function.name;
      let args = parseArgs(tc.function.arguments, schemaFor(name));
      emit({ type: 'tool', id: tc.id, name, args, mode: permissionMode });

      // Loop detection: identical tool + identical args repeated back-to-back or cyclically.
      const lgPre = loopGuard.beforeCall(name, args);
      const sig = lgPre.sig;
      repeatCount = lgPre.consecutiveCount;
      if (lgPre.blocked) {
        emit({ type: 'toolResult', id: tc.id, name, result: lgPre.reason, isError: true });
        if (textCalls) messages.push({ role: 'user', content: `TOOL RESULT ${tc.id} (${name}):\n${lgPre.reason}` });
        else messages.push({ role: 'tool', tool_call_id: tc.id, name, content: lgPre.reason });
        return;
      }

      let result;
      let isError = false;
      let imageDataUrl = null;
      // Host-local tools (swarm board) run in-process: no hooks, no shell, no
      // MCP round trip. They are pure memory operations on the board object.
      if (isLocal(name)) {
        try {
          const out = await localTools[name](args || {});
          result = typeof out === 'string' ? out : String(out);
        } catch (e) {
          result = 'Error: ' + (e && e.message ? e.message : String(e));
          isError = true;
        }
        emit({ type: 'toolResult', id: tc.id, name, result: String(result), isError });
        if (textCalls) messages.push({ role: 'user', content: `TOOL RESULT ${tc.id} (${name}):\n${result}` });
        else messages.push({ role: 'tool', tool_call_id: tc.id, name, content: String(result) });
        return;
      }
      // A sub-agent definition's `tools:` list is a hard allowlist — a model that
      // tries a tool it was not granted gets a clear refusal, not a silent no-op.
      if (toolAllow && !isAllowed(name)) {
        result = `Tool "${name}" is not allowed in this run (its tool list does not include it).`;
        isError = true;
        emit({ type: 'toolResult', id: tc.id, name, result, isError });
        if (textCalls) messages.push({ role: 'user', content: `TOOL RESULT ${tc.id} (${name}):\n${result}` });
        else messages.push({ role: 'tool', tool_call_id: tc.id, name, content: result });
        return;
      }
      if (outOfScope(name, args)) {
        result = `Tool "${name}" is not allowed for this call: this sub-agent's tool list only permits ${name}(${(toolScopes.get(name) || []).map((l) => l.join(' | ')).join(' && ')}).`;
        isError = true;
        emit({ type: 'toolResult', id: tc.id, name, result, isError });
        if (textCalls) messages.push({ role: 'user', content: `TOOL RESULT ${tc.id} (${name}):\n${result}` });
        else messages.push({ role: 'tool', tool_call_id: tc.id, name, content: result });
        return;
      }
      // Example's PreToolUse hook can veto or rewrite the call before it runs.
      const pre = await beforeTool(name, args);
      if (pre.blocked) {
        result = pre.planGate ? pre.reason : `Blocked by hook: ${pre.reason}`;
        isError = true;
        emit({ type: 'toolResult', id: tc.id, name, result, isError });
        if (textCalls) messages.push({ role: 'user', content: `TOOL RESULT ${tc.id} (${name}):\n${result}` });
        else messages.push({ role: 'tool', tool_call_id: tc.id, name, content: result });
        return;
      }
      args = pre.args;
      if (name === 'TodoWrite' && Array.isArray(args && args.todos)) {
        todoWriteUsedInTurn = true;
        activeTodos = args.todos.map((t) => ({ ...t }));
      } else if (name === 'Swarm') {
        ranSwarmInTurn = true;
      }
      // Record the pre-change state of any file this mutating tool will touch.
      if (WRITE_TOOLS.has(name)) takeCheckpoint(name, args);
      let _bashPreSnap = null;
      if (name === 'Bash' && opts.convId && !(args && args.run_in_background)) {
        // Item 70: async, so a big folder or a slow `git status` (Windows) never freezes the window.
        if (!parts.failed('git')) await parts.needForFolder(args.cwd || currentCwd, { signal: opts.signal }).catch(() => {});
        try { _bashPreSnap = await require('./checkpoints').captureWorkspaceStateAsync(args.cwd || currentCwd); } catch (_) {}
      }
      // Route virtual mcp__* names (built-in equivalents) to runTool first;
      // only unknown mcp__* (external MCP servers) go to callMcpTool.
      // Any executor may throw (an MCP server error, a child provider failure,
      // a bug in a handler). That is a tool result the model can react to —
      // never the end of the user's turn.
      try {
        if (name === 'find_mcp_tools' && extraToolsDeferred) {
          result = runFindMcpTools(args);
        } else if (name.startsWith('mcp__') && !localToolNames.has(name) && lockedToolFor(name)) {
          // Phase 10: external MCP calls skip runTool, so the organisation's policy is checked here too.
          result = lockedToolFor(name);
          isError = true;
        } else if (name.startsWith('mcp__') && !localToolNames.has(name)) {
          if (args && args._parse_error) {
            // Valid JSON that is not an object ([], null, "x") reached MCP servers as {_raw, _parse_error}
            // (re-hunt, 12 Dec 2026): built-in tools already refuse it in runTool; external ones must too.
            result = `Error: could not parse arguments for ${name}: ${args._parse_error}. Re-send the call with a single valid JSON object of arguments.`;
            isError = true;
          } else if (!opts.callMcpTool) {
            result = `MCP tool ${name} unavailable`;
            isError = true;
          } else if (!(mcpGate = await gateToolCall(name, args, ctx)).ok) {
            result = mcpGate.result.content;
            isError = true;
          } else {
            let to = null;
            let onAb = null;
            const r = await Promise.race([
              Promise.resolve(opts.callMcpTool(name, args, { signal: opts.signal })),
              new Promise((resolve, reject) => {
                to = setTimeout(() => resolve({ content: `Tool error: ${name} did not respond within 300s and was abandoned.`, isError: true }), 300000);
                if (opts.signal) {
                  if (opts.signal.aborted) return reject(new Error('aborted'));
                  onAb = () => reject(new Error('aborted'));
                  opts.signal.addEventListener('abort', onAb, { once: true });
                }
              }),
            ]).finally(() => {
              clearTimeout(to);
              if (opts.signal && onAb) opts.signal.removeEventListener('abort', onAb);
            });
            if (r && typeof r === 'object' && !Array.isArray(r) && 'content' in r && typeof r.content === 'string') {
              result = r.content;
              isError = !!r.isError;
              if (r.imageDataUrl) imageDataUrl = r.imageDataUrl;
            } else {
              result = typeof r === 'string' ? r : JSON.stringify(r);
              if (r && typeof r === 'object' && r.isError) isError = true;
            }
          }
      } else {
          let r; let _runOk = false;
          try { r = await runTool(name, args, { ...ctx, currentToolId: tc.id }); _runOk = true; } finally { if (WRITE_TOOLS.has(name)) { try { const pwBase = (args && args.cwd) || currentCwd || process.cwd(); let pw; try { pw = (name === 'ApplyPatch' ? (require('./permissions').patchTargets(args, pwBase) || []).map((t) => t.abs) : checkpointTargets(name, args).map((p) => resolveToolPath(p, pwBase))).filter(Boolean); } catch (_) { pw = undefined; } if (pw && pw.length) { try { require('./sandbox').revokeConfigWrite(pw); } catch (_) {} } if (_runOk && opts.convId) require('./checkpoints').capturePostWrites(opts.convId, pw && pw.length ? pw : undefined); } catch (_) {} } } // hunt 46: in a finally, so a throwing tool still ends its protected-config pass; capture only on success. hunt 45: only THIS call's files (a sub-agent's pending files are its own), for rewind's "changed since" check; an unused protected-config pass for them ends with the call
          result = typeof r === 'string' ? r : r.content;
          noteSkillLoad(name, r);
          isError = typeof r === 'object' && Boolean(r.isError);
          if (r && typeof r === 'object' && r.imageDataUrl) imageDataUrl = r.imageDataUrl;
          if (r && typeof r === 'object' && r.usage) {
            // Hunt 53: through addUsage, so the tokens land in byModel (turnCostUsd prices that) under the
            // model the tool names, else the answering model; the chat's context figure is left alone.
            const su = r.usage;
            try { addUsage(su, (su && (su.servedBy || su.model)) || '', (su && su.provider) || ''); } catch (_) {}
          }
          if (_bashPreSnap && opts.convId) {
            try {
              const ck = require('./checkpoints');
              const recs = await ck.snapshotWorkspaceChangesAsync(opts.convId, opts.turnId || 'turn', args.cwd || currentCwd, _bashPreSnap);
              const seenRecs = new Set();
              for (const rec of recs) {
                wroteSomething = true;
                if (rec.path) seenRecs.add(path.isAbsolute(rec.path) ? rec.path : path.resolve(args.cwd || currentCwd || process.cwd(), rec.path));
                emit({ type: 'checkpoint', id: String(opts.turnId || 'turn'), path: rec.path, existed: !!rec.existed, at: Date.now() });
              }
              await noteContentChanges(seenRecs);
            } catch (_) {}
          }
        }
      } catch (e) {
        if (opts.signal && opts.signal.aborted) throw e;
        result = 'Tool error: ' + (e && e.message ? e.message : String(e));
        isError = true;
      }
      let resultStr = String(result);
      if (!isError && saysFailed(resultStr)) isError = true;
      resultStr = maybeSpillResult(name, args, tc.id, resultStr, !!imageDataUrl);
      result = resultStr;
      if (name === 'ShadowCheck') checkedSinceLastEdit = true;
      if (WRITE_TOOLS.has(name) && !saysFailed(resultStr)) {
        wroteSomething = true;
        { const wp = args.path || args.file_path || args.filePath || args.filename; if (wp) { turnWriteSeq++; turnEditedFiles.add(path.isAbsolute(String(wp)) ? String(wp) : path.resolve(currentCwd || process.cwd(), String(wp))); checkedSinceLastEdit = false; } }
        // Surface the deliverable the moment it lands on disk: the browser pane
        // opens on the page so "it works" is visible, not just claimed.
        const rawPath = args.path || args.file_path || args.filePath || args.filename;
        if (rawPath && /\.(html?|svg)$/i.test(String(rawPath))) {
          try {
            const abs = path.isAbsolute(String(rawPath)) ? String(rawPath) : path.resolve(currentCwd || process.cwd(), String(rawPath));
            if (abs !== lastPreview && fs.existsSync(abs)) {
              lastPreview = abs;
              // A page of an app with its own server opens at the server's address, not as a bare file.
              require('./devserver').previewTarget(abs).then((t) => { if (t && t.url && t.url !== lastPreviewUrl) { lastPreviewUrl = t.url; emit({ type: 'preview', url: t.url }); } }).catch(() => {});
            }
          } catch (_) {}
        }
      }

      // Steer out of a loop instead of letting it eat the whole step budget.
      const lgPost = loopGuard.afterCall(name, args, { isError, resultHash: loopGuardMod.hashResult(resultStr) });
      if (lgPost && lgPost.level && (lgPost.level === 'advisory' || lgPost.level === 'strong')) {
        nudges++;
        result = resultStr + `\n\n[SYSTEM NOTE: ${lgPost.note}]`;
      } else if (repeatCount >= 2 && nudges < 5 && !loopGuardMod.isPollingTool(name)) {
        // Polling tools (TaskOutput, Monitor…) repeat by design; the loop guard itself flags a no-progress poll (hunt 44).
        nudges++;
        const hint = name === 'Bash'
          ? 'You are repeating the exact same shell command. Do not retry it unchanged — inspect the error, then use a different approach (e.g. Write for files).'
          : WRITE_TOOLS.has(name)
            ? 'You are repeating the exact same file call. Check the error text: Write needs {"path","content"} with the COMPLETE file; Edit needs old_string copied exactly via Read. Do not switch to bash heredocs.'
            : 'You are repeating the exact same tool call. Stop and change your approach.';
        result = resultStr + `\n\n[SYSTEM NOTE: ${hint}]`;
      }

      emit({ type: 'toolResult', id: tc.id, name, result: String(result), isError });
      if (name === 'ExitPlanMode' || name === 'AskUserQuestion') planEnded = true;
      if (imageDataUrl && !isError && !textToolMode) {
        pendingImages.push({ name, summary: String(result).slice(0, 200), imageDataUrl });
      }
      if (textCalls) {
        messages.push({ role: 'user', content: `TOOL RESULT ${tc.id} (${name}):\n${await afterTool(name, args, result, isError)}` });
      } else {
        messages.push({ role: 'tool', tool_call_id: tc.id, name, content: await afterTool(name, args, result, isError) });
      }
    }

    for (const wave of waves) {
      if (opts.signal && opts.signal.aborted) throw new Error('aborted');
      if (pauseCtrl) await pauseCtrl.waitIfPaused(opts.signal);
      if (opts.signal && opts.signal.aborted) throw new Error('aborted');
        if (wave.parallel) {
        const batch = wave.items.map((tc) => ({ tc, name: tc.function.name, args: parseArgs(tc.function.arguments, schemaFor(tc.function.name)) }));
        batch.forEach((p) => emit({ type: 'tool', id: p.tc.id, name: p.name, args: p.args, mode: permissionMode }));
        let waveSig;
        try { waveSig = 'WAVE|' + JSON.stringify(batch.map((b) => [b.name, b.args])); } catch { waveSig = 'WAVE|?'; }
        if (waveSig === lastSig) repeatCount++; else { lastSig = waveSig; repeatCount = 1; }
        // Same batch, same outcome, over and over: stop the turn instead of burning steps to HARD_STEP_CAP.
        const batchPolling = batch.every((b) => loopGuardMod.isPollingTool(b.name));
        const batchLimit = Number(opts.batchRepeatLimit) > 0 ? Number(opts.batchRepeatLimit) : 6;
        // Files changed since the last batch means re-running is progress ("fix, re-test"): start counting afresh.
        if (turnWriteSeq !== lastBatchWriteSeq) { lastBatchWriteSeq = turnWriteSeq; lastBatchSig = ''; lastBatchOutcome = ''; batchSameOutcome = 0; }
        const batchBlocked = false; // always run the batch; halt only when its outcome repeats again (below)
        const results = batchBlocked ? batch.map(() => ({
          content: `[LOOP GUARD CIRCUIT BREAKER — ${batchSameOutcome + 1} repeats] Halted this batch of ${batch.length} parallel calls: the identical batch returned the identical results ${batchSameOutcome} times without progress.`,
          isError: true,
        })) : await Promise.all(batch.map(async (p) => {
          const lgPre = loopGuard.beforeCall(p.name, p.args);
          if (lgPre.blocked) return { content: lgPre.reason, isError: true };
          const isAgent = PARALLEL_AGENT.has(p.name);
          if (isAgent) await agentSlot();
          try {
            const res = await runOneParallel(p);
            const lgPost = loopGuard.afterCall(p.name, p.args, { isError: !!res.isError, resultHash: loopGuardMod.hashResult(res.content) });
            if (lgPost && lgPost.level && (lgPost.level === 'advisory' || lgPost.level === 'strong')) {
              return { ...res, content: res.content + `\n\n[SYSTEM NOTE: ${lgPost.note}]` };
            }
            return res;
          } finally { if (isAgent) agentFree(); }
        }));
        if (opts.signal && opts.signal.aborted) throw new Error('aborted');
        if (batchBlocked) batchHalted = true;
        else {
          let outHash = '';
          try { outHash = loopGuardMod.hashResult(results.map((r) => (r.isError ? '!' : '') + (/^\[LOOP GUARD CIRCUIT BREAKER/.test(String(r.content)) ? 'BLOCKED' : String(r.content).replace(/\n\n\[SYSTEM NOTE: [\s\S]*$/, ''))).join('\u0000')); } catch (_) {}
          if (waveSig === lastBatchSig && outHash === lastBatchOutcome) { batchSameOutcome++; if (!batchPolling && batchSameOutcome >= batchLimit) batchHalted = true; }
          else { lastBatchSig = waveSig; lastBatchOutcome = outHash; batchSameOutcome = 1; }
        }
        batch.forEach((p, i) => {
          let content = results[i].content;
          if (!results[i].isError && turnRuleTracker && typeof content === 'string') { try { const rn = turnRuleTracker.onTool(p.name, p.args); if (rn) content += rn; } catch (_) {} }
          if (repeatCount >= 2 && nudges < 5 && i === batch.length - 1) {
            nudges++;
            content += '\n\n[SYSTEM NOTE: You repeated the exact same parallel batch of calls. Use the results you already received or change approach.]';
          }
          if (batchHalted && !batchBlocked && i === batch.length - 1) content += `\n\n[LOOP GUARD CIRCUIT BREAKER — ${batchSameOutcome} repeats] Halting after this batch: the identical batch of ${batch.length} parallel calls returned identical results ${batchSameOutcome} times without progress.`;
          emit({ type: 'toolResult', id: p.tc.id, name: p.name, result: content, isError: results[i].isError });
          if (results[i].imageDataUrl && !results[i].isError && !textToolMode) {
            pendingImages.push({ name: p.name, summary: String(content).slice(0, 200), imageDataUrl: results[i].imageDataUrl });
          }
          messages.push({ role: 'tool', tool_call_id: p.tc.id, name: p.name, content });
        });
      } else {
        await runOneSequential(wave.items[0]);
      }
    }
    if (batchHalted) {
      const haltMsg = `I stopped this turn: the same batch of parallel tool calls was repeated with identical results ${batchSameOutcome} times, so I was not making progress. Tell me how you'd like to proceed or what to change, and I'll continue from here.`;
      messages.push({ role: 'assistant', content: haltMsg });
      emit({ type: 'delta', text: '\n\n' + haltMsg });
      emit({ type: 'done', messages, stopped: true, loopHalted: true, usage: { ...usageTotals } });
      return messages;
    }
    if (pendingImages.length && !textToolMode) {
      messages.push({
        role: 'user',
        _syntheticImageRead: true,
        content: [
          { type: 'text', text: pendingImages.map((x) => `[Image loaded via ${x.name}: ${x.summary}]`).join('\n') },
          ...pendingImages.map((x) => ({ type: 'image_url', image_url: { url: x.imageDataUrl } })),
        ],
      });
    }
    if (autoCompactEnabled) {
      const postToolEval = tokenBudget.estimateSessionContext({
        messages,
        tools: toolMode ? tools : null,
        modelWindow: modelBudget.window,
        autoCompactRatio: contextPipeline.AUTO_COMPACT_TRIGGER_RATIO,
        customCompactTokens,
      });
      if (postToolEval.shouldCompact) {
        await preCompactHook('tool-loop-80pct', postToolEval.totalTokens);
        runInlineAutoCompact('tool-loop-80pct', contextPipeline.AUTO_COMPACT_TARGET_RATIO, postToolEval.totalTokens);
      } else {
        maybeStartBackgroundSummary(postToolEval.totalTokens);
      }
    }
  }

  // Reached only when the runaway guard or sub-agent step cap trips — run one
  // final tool-free summary turn (when maxSteps >= 4) so completed findings are
  // never discarded, then append stopNote so the caller can continue cleanly.
  // An unattended caller (an Akron Server task) sets its own note: there, nobody can say "continue",
  // and the cap is the task's real step limit, not the runaway valve.
  const stopNote = typeof opts.stopNote === 'string' && opts.stopNote.trim()
    ? opts.stopNote.replace(/\{steps\}/g, String(maxSteps))
    : `(Paused after ${maxSteps} tool turns — that is the runaway safety valve, not a step limit. Say "continue" and I'll carry on from here.)`;
  let summaryPrefix = '';
  if (maxSteps >= 4 && messages.some((m) => m && m.role === 'tool') && !(opts.signal && opts.signal.aborted)) {
    try {
      const sumMessages = [
        ...messages,
        {
          role: 'user',
          content: '[Turn limit reached] Do not call any tools. Summarize in concise bullet points what you investigated/changed, exact findings and file paths, and what remains if unfinished.',
        },
      ];
      const sumRes = await chatWithFailover({
        list: providerList,
        getIndex,
        getHome: () => homeIndex,
        setIndex,
        messages: contextPipeline.maskOlderToolOutputs(sumMessages, { keepRecentSteps: 8, minChars: 2000 }),
        tools: undefined,
        onDelta: () => {},
        emit,
        signal: opts.signal,
        maxTokens: 2048,
      }).catch(() => null);
      if (sumRes && sumRes.usage) { try { addUsage(sumRes.usage, sumRes.servedBy || sumRes.model || ''); } catch (_) {} } // item 72: metered with the turn
      const sumTxt = String((sumRes && sumRes.content) || '').trim();
      if (sumTxt) summaryPrefix = sumTxt + '\n\n';
    } catch (_) {}
  }
  const finalStopContent = summaryPrefix + stopNote;
  messages.push({ role: 'assistant', content: finalStopContent });
  emit({ type: 'delta', text: '\n\n' + finalStopContent });
  emit({ type: 'limit', steps: maxSteps });
  emit({ type: 'done', messages, stopped: true, usage: { ...usageTotals } });
  return messages;
}

module.exports = { runAgentInner, lastIndexOfSynthetic, saysFailed };
