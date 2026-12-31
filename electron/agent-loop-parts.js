'use strict';
// Pieces of the agent loop lifted out of runAgentInner (electron/agent-loop.js)
// on 2 Dec 2026 (audit claim 12: no file over 3,000 lines). Each factory takes
// `env`, an object of live getters (and setters for the few it changes) over
// runAgentInner's own variables, so every read sees the current value exactly
// as the closure it replaces did.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { gitArgsFor } = require('./git-safe');
const swarm = require('./swarm');
const gate = require('./provider-gate');
const router = require('./orch-router');
const modeCollab = require('./mode-collab');
const { parseTextToolCalls, sanitizeOpenAIWireMessages, isAccountSuspended, humanizeLLMError, parseArgs, autoCaptureArtifacts, sanitizeHistory, createPauseController } = require('./llm-helpers');

// llm.js loads this file only from inside runAgent, so llm.js is complete here.
const {
  MAX_AGENT_DEPTH, releaseSubagentModel, reserveSubagentModel, reservedSubagentModels, runAgent,
  subagentControllers,
} = require('./llm')._agentLoop;

// The `agent` tool: runs a sub-agent (a worker on its own model and folder).
// Every exit (the early "turned off" / "not configured" returns, a throw) removes the
// parent abort listeners: before hunt 44 the early returns leaked one listener per call.
function makeRunSubagent(env) {
  const body = makeRunSubagentBody(env);
  return async (args) => {
    const cleanups = [];
    try {
      return await body(args, cleanups);
    } finally {
      for (const f of cleanups.splice(0)) { try { f(); } catch (_) {} }
    }
  };
}
function makeRunSubagentBody(env) {
  return async (args, cleanups = []) => {
    args = args || {};
    if (env.depth >= MAX_AGENT_DEPTH) {
      return 'Sub-agents at this depth cannot spawn further sub-agents. Do this part of the work yourself with the tools you have.';
    }
    // Resume support (Claude Code `resume: agentId`) + persisted output artifacts.
    const resumeId = args.resume ? String(args.resume).replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 80) : '';
    let priorRun = null;
    if (resumeId) {
      try {
        const rf = path.join(env.AGENT_RUNS_DIR, `${resumeId}.json`);
        if (fs.existsSync(rf)) priorRun = JSON.parse(fs.readFileSync(rf, 'utf8'));
      } catch (_) { priorRun = null; }
    }
    const agentId = resumeId || (`agent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`);
    const startedAt = Date.now();
    // Unique handle: two agents with the same description must not share a
    // controller (TaskStop would stop the wrong one, ListAgents would hide one).
    const baseName = String(args.name || (priorRun && priorRun.name) || args.description || 'sub-agent').slice(0, 80);
    let name = baseName;
    for (let k = 2; subagentControllers.has(name); k++) name = `${baseName} #${k}`;
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    const parents = [env.opts.signal, args.signal].filter((x) => x && typeof x.addEventListener === 'function');
    for (const sig of parents) {
      if (sig.aborted) onAbort();
      else {
        sig.addEventListener('abort', onAbort, { once: true });
        cleanups.push(() => sig.removeEventListener('abort', onAbort));
      }
    }
    // A delegated task may pin a sub-agent DEFINITION (`subagent_type`), which
    // carries its own system prompt, tool allowlist, and model — Claude Code's
    // `.claude/agents/*.md` contract.
    let def = null;
    const wantSubType = args.subagent_type || args.agent_type || args.type || (priorRun && priorRun.subagentType) || null;
    if (wantSubType) {
      // Hunt 58: an unknown type fails closed. Falling back to general-purpose (full tools) turned a typo, or a
      // project agent that was skipped, into a request for a read-only agent that ran with shell and edit tools.
      let known = [];
      try {
        const agentdefs = require('./agentdefs');
        def = agentdefs.resolve(wantSubType, env.currentCwd);
        if (!def) known = agentdefs.discover(env.currentCwd).map((d) => d && d.name).filter(Boolean);
      } catch (_) { def = null; }
      if (!def) {
        return `Error: there is no sub-agent type "${String(wantSubType).slice(0, 80)}".${known.length ? ` Available types: ${known.slice(0, 40).join(', ')}.` : ''} Use one of those, or leave subagent_type out for a general-purpose agent.`;
      }
    }
    // Plan item 29: Settings → Sub-agent models, per type: fast / strong / inherit (the chat's own
    // model) / off. `off` makes the type unavailable instead of quietly running it.
    if (def && def.name) {
      let ov = '';
      try { ov = String(((require('./store').getFeatures() || {}).subagentModels || {})[def.name] || ''); } catch (_) {}
      if (ov === 'off') return `The ${def.name} sub-agent is turned off in Settings → Sub-agent models. Do this part yourself or use another sub-agent type.`;
      const aliasFor = { fast: 'haiku', strong: 'opus', inherit: 'inherit' }[ov];
      if (aliasFor) def = { ...def, model: aliasFor };
    }
    // Model selection. `haiku|sonnet|opus|inherit` are ALIASES (agent
    // definitions use them) and are never sent as wire ids — they map to a
    // role/tier. A real model id pins that model first, with the rest of the
    // pool behind it for failover. Nothing pinned → pick idle-first, paid-subscription-first, small-to-big.
    const rawModel = args.model || args.model_id || null;
    const defModel = def && def.model ? def.model : null;
    const aliasR = rawModel && router.isModelAlias(rawModel) ? router.aliasRole(rawModel)
      : (!rawModel && defModel && router.isModelAlias(defModel) ? router.aliasRole(defModel) : undefined);
    const wantModel = rawModel && !router.isModelAlias(rawModel) ? String(rawModel)
      : (!rawModel && defModel && !router.isModelAlias(defModel) ? String(defModel) : null);
    const wantRole = router.normalizeRole(args.role)
      || (def && router.normalizeRole(def.role))
      || aliasR
      || ((args.tier || args.complexity) ? router.tierToRole(args.tier || args.complexity) : null);
    const parentProvider = env.providerList[env.getIndex()];
    let subProvider = parentProvider;
    // Dynamically evaluate poolMode against the CURRENT active parentProvider (post-failover).
    const poolsOn = Boolean(env.collab.allowPoolDelegation && env.poolMode && env.effectiveOrch && router.poolsConfig(env.effectiveOrch) && router.poolsActive(env.effectiveOrch, parentProvider));
    // Unpinned: inherit the parent's whole failover chain (pool or list).
    let subOrch = (!env.collab.allowPoolDelegation && env.collab.mode === 'direct')
      ? null
      : (poolsOn && env.effectiveOrch && env.effectiveOrch.role ? env.effectiveOrch
        : (poolsOn ? { enabled: true, providers: env.providerList, activeIndex: env.getIndex(), pools: env.effectiveOrch && env.effectiveOrch.pools, role: 'inherit' } : (env.delegationOrch || env.effectiveOrch)));
    let tier = null;
    let role = null;
    let reservedModelKey = '';
    // Hunt 58: released exactly once on every exit. The outer wrapper runs `cleanups` even when something between
    // the reservation and the main try throws (promptFor, the worktree setup, an emit), which leaked it before.
    let reservationReleased = false;
    const releaseReservation = () => { if (reservationReleased) return; reservationReleased = true; releaseSubagentModel(reservedModelKey); };
    cleanups.push(releaseReservation);

    const busyModels = new Set();
    if (parentProvider && parentProvider.model) busyModels.add(String(parentProvider.model).trim().toLowerCase());
    for (const rec of subagentControllers.values()) {
      if (rec && rec.model) busyModels.add(String(rec.model).trim().toLowerCase());
    }
    for (const [mKey, cnt] of reservedSubagentModels.entries()) {
      if (cnt > 0) busyModels.add(mKey);
    }

    const vendorMatchesModel = (row, modelId) => {
      if (!row) return false;
      const ml = String(modelId || '').toLowerCase();
      const op = String(row.oauthProvider || '').split(':')[0].toLowerCase();
      if (/^opencode\//i.test(ml)) return op === 'opencode'; // opencode/<provider>/<model> (opencode-cli.js)
      if (/^claude-|^anthropic\//i.test(ml)) return op === 'claude' || (op === 'antigravity' && /5-5|sonnet|opus/i.test(ml));
      if (/^(gpt-|o[134]\b|codex)/i.test(ml)) return op === 'chatgpt' || (op === 'antigravity' && /gpt-oss/i.test(ml));
      if (/^gemini-/i.test(ml)) return op === 'antigravity';
      if (/^grok-/i.test(ml)) return op === 'grok';
      if (/^kimi-|^moonshot/i.test(ml)) return op === 'kimi';
      if (/^glm-|^zai/i.test(ml)) return op === 'zai';
      if (/^copilot-/i.test(ml)) return op === 'copilot';
      if (/^cursor-/i.test(ml)) return op === 'cursor';
      return !op && Boolean(row.baseURL && (row.apiKey || /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(row.baseURL) && !/:(3001|31415)\b/.test(row.baseURL)));
    };

    const rosterMatch = wantModel
      ? env.agentRoster.find((r) => String(r.model || '').toLowerCase() === wantModel.toLowerCase())
      : null;

    if (rosterMatch) {
      subProvider = { ...rosterMatch };
      tier = rosterMatch.tier || ((args.tier || args.complexity) ? swarm.normalizeTier(args.tier || args.complexity) : 'heavy');
      role = wantRole || rosterMatch.jobRole || null;
      reservedModelKey = reserveSubagentModel(subProvider.model);
      const rest = env.agentRoster.filter((r) => r !== rosterMatch);
      const chain = [subProvider].concat(rest.filter((r) => r.tier === tier), rest.filter((r) => r.tier !== tier));
      subOrch = chain.length > 1 ? { enabled: true, providers: chain, activeIndex: 0, role: 'pinned' } : null;
    } else if (env.collab.mode === 'direct' && !env.collab.allowPoolDelegation && !wantModel) {
      // Strict Direct mode: unpinned subagents inherit the user-selected single model.
      subProvider = parentProvider;
      tier = (parentProvider && parentProvider.tier) || 'heavy';
      role = wantRole || null;
      subOrch = null;
    } else if (poolsOn && (wantRole || wantModel || !(env.effectiveOrch && env.effectiveOrch.role))) {
      role = wantRole || (env.effectiveOrch && env.effectiveOrch.role && env.effectiveOrch.role !== 'inherit' ? env.effectiveOrch.role : 'coder');
      const scoped = router.orchestratorFor(env.effectiveOrch, role, parentProvider, { index: env.subSpawnCount, preferModel: wantModel });
      if (scoped) {
        subOrch = scoped;
        subProvider = scoped.providers[0];
        tier = router.ROLE_TIER[role] || 'heavy';
        if (wantModel && !scoped.providers.some((r) => r.model === wantModel)) {
          subProvider = { ...scoped.providers[0], model: wantModel, id: 'pinned:' + wantModel, maxConcurrent: undefined };
          subOrch = { ...scoped, providers: [subProvider].concat(scoped.providers) };
        }
        if (subProvider && subProvider.model) reservedModelKey = reserveSubagentModel(subProvider.model);
      }
    } else if (!poolsOn && (wantModel || wantRole || env.agentRoster.length)) {
      const wantTier = (args.tier || args.complexity) ? swarm.normalizeTier(args.tier || args.complexity)
        : (wantRole ? (router.ROLE_TIER[wantRole] || 'heavy') : 'heavy');
      if (wantModel) {
        const vendorBase = env.agentRoster.find((r) => vendorMatchesModel(r, wantModel))
          || (vendorMatchesModel(parentProvider, wantModel) ? parentProvider : null);
        if (!vendorBase) {
          for (const sig of parents) sig.removeEventListener('abort', onAbort);
          return `Error: sub-agent "${name}" could not start — model "${wantModel}" is not configured or its provider API key / sign-in is missing.`;
        }
        subProvider = { ...vendorBase, model: wantModel };
        tier = vendorBase.tier || wantTier;
        reservedModelKey = reserveSubagentModel(subProvider.model);
        const rest = env.agentRoster.filter((r) => r !== vendorBase);
        const chain = [subProvider].concat(rest.filter((r) => r.tier === tier), rest.filter((r) => r.tier !== tier));
        subOrch = chain.length > 1 ? { enabled: true, providers: chain, activeIndex: 0, role: 'pinned' } : null;
      } else {
        const isBusyCand = (r) => busyModels.has(String((r && r.model) || '').trim().toLowerCase())
          || gate.inflight(r) > 0
          || !gate.usable(r);
        let base = null;
        if (env.collab.mode === 'orchestrator' && env.agentRoster.length) {
          const pair = modeCollab.resolvePlannerExecutorPair({
            supervisor: parentProvider,
            roster: env.agentRoster,
            orchestrator: env.effectiveOrch,
            gate,
          });
          if (wantRole === 'fast' && pair.fastExplorer && !isBusyCand(pair.fastExplorer)) {
            base = pair.fastExplorer;
          } else if ((!wantRole || wantRole === 'coder') && pair.executor && !isBusyCand(pair.executor)) {
            if ((env.effectiveOrch && env.effectiveOrch.executorModel) || pair.hasDistinctExecutor) {
              base = pair.executor;
            }
          } else if (wantRole === 'planner' && pair.verifier && !isBusyCand(pair.verifier)) {
            base = pair.verifier;
          }
        }
        if (!base && wantRole) {
          const idleRoleHits = env.agentRoster.filter((r) => r.jobRole === wantRole && !isBusyCand(r));
          if (idleRoleHits.length) base = idleRoleHits[env.subSpawnCount % idleRoleHits.length];
          if (!base) {
            const roleHits = env.agentRoster.filter((r) => r.jobRole === wantRole && gate.usable(r));
            if (roleHits.length) base = roleHits[env.subSpawnCount % roleHits.length];
          }
        }
        if (!base) {
          base = swarm.pickProvider(env.agentRoster, wantTier, env.subSpawnCount, {
            busyModels,
            isBusy: isBusyCand,
          }) || parentProvider;
        }
        subProvider = base ? { ...base } : parentProvider;
        tier = (base && base.tier) || wantTier;
        role = wantRole || (base && base.jobRole) || null;
        if (subProvider && subProvider.model) reservedModelKey = reserveSubagentModel(subProvider.model);
        const rest = env.agentRoster.filter((r) => r !== base);
        const chain = [subProvider].concat(rest.filter((r) => r.tier === tier), rest.filter((r) => r.tier !== tier));
        subOrch = chain.length > 1 ? { enabled: true, providers: chain, activeIndex: 0, role: 'pinned' } : null;
      }
    }
    if (subProvider && ((subProvider.oauthProvider && !subProvider.accessToken) || (subProvider.baseURL && !subProvider.apiKey && !subProvider.oauthProvider)) && typeof env.opts.hydrateProvider === 'function') {
      try {
        subProvider = await env.opts.hydrateProvider(subProvider);
        if (subOrch && Array.isArray(subOrch.providers) && subOrch.providers.length) {
          subOrch = { ...subOrch, providers: [subProvider].concat(subOrch.providers.slice(1)) };
        }
      } catch (_) {}
    }
    if (subProvider && (subProvider.routingMode === 'auto' || wantModel || wantRole)) {
      subProvider = { ...subProvider, routingMode: '' };
    }
    env.subSpawnCount++;
    // Tool allowlist from the definition (read-only Explore/Plan types).
    // The child never gets more than its parent: the definition's set is intersected with the parent's own
    // allowlist; no list of its own means it inherits the parent's (a read-only agent cannot launder a Write/Bash
    // child through Task without subagent_type, or through general-purpose).
    let toolAllow = null;
    const parentAllow = env.opts.toolAllow instanceof Set ? env.opts.toolAllow : null;
    try {
      const ad = require('./agentdefs');
      toolAllow = ad.intersectToolAllow(parentAllow, def ? ad.allowedToolSet(def) : null);
    } catch (_) { toolAllow = parentAllow ? new Set() : null; }
    const teamName = args.team_name ? String(args.team_name).trim() : '';
    let liveUnreg = null;
    if (teamName) {
      try {
        const tasks = require('./tasks');
        tasks.addMember(teamName, {
          name,
          role: role || (def && def.name) || 'worker',
          status: 'active',
          model: subProvider ? subProvider.model : null,
        });
        if (typeof tasks.registerLiveMember === 'function') {
          liveUnreg = tasks.registerLiveMember(teamName, name, {
            onSignal: (sig) => { if (sig && sig.shutdown) ac.abort(); },
          });
        }
        if (toolAllow && !toolAllow.has('*')) {
          for (const tmTool of ['TaskList', 'TaskGet', 'TaskUpdate', 'TaskCreate', 'SendMessage']) {
            // Only what the parent itself may use.
            if (!parentAllow || (require('./agentdefs').setAllows(parentAllow, tmTool) && !(parentAllow.scopes && parentAllow.scopes.has(tmTool)))) toolAllow.add(tmTool);
          }
        }
      } catch (_) {}
    }
    let subCwd = args.cwd || env.currentCwd;
    let worktreeInfo = null;
    let releaseRole = null;
    let failed = null;
    const subToolsRun = [];
    // Hunt 58: everything that can throw after the model reservation (the definition's prompt, the worktree,
    // the start event) runs inside this try, so its finally releases the worktree and the reservation.
    try {
      const defPrompt = def && def.body ? require('./agentdefs').promptFor(def) : null;
      // Git worktree isolation (`isolation: 'worktree'`): spawn subagent in an
      // isolated branch worktree; auto-prune if clean, preserve if modified.
      if (args.isolation === 'worktree' && subCwd) {
        try {
          // Asynchronous git (a hung git must not freeze the app), a prepared spare
          // worktree when one is ready (worktree-pool.js), and a lane: linked
          // dependencies, a private .env and database, its own port (lanes.js).
          const lanes = require('./lanes');
          const gitRoot = String(await lanes.gitRun(['rev-parse', '--show-toplevel'], { cwd: subCwd, encoding: 'utf8', timeout: 30000 })).trim();
          const baseHead = String(await lanes.gitRun(['rev-parse', 'HEAD'], { cwd: gitRoot, encoding: 'utf8', timeout: 30000 })).trim();
          const slug = name.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32) || 'sub';
          const wtBranch = require('./branch-prefix').withBranchPrefix(`wt-${slug}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`, require('./branch-prefix').readPrefix(gitRoot));
          const taken = await require('./worktree-pool').take({ gitRoot, branch: wtBranch, base: baseHead, dir: path.join(os.tmpdir(), `akron-${wtBranch.replace(/[\\/]+/g, '-')}`) });
          const wtDir = taken.dir;
          const relSub = path.relative(gitRoot, subCwd);
          subCwd = relSub && !relSub.startsWith('..') ? path.join(wtDir, relSub) : wtDir;
          worktreeInfo = { gitRoot, wtDir, wtBranch, baseHead, reused: taken.reused };
          try { worktreeInfo.lane = await lanes.prepareLane({ gitRoot, wtDir, index: lanes.nextLaneId(), runHooks: require('./git').runWorktreeHooks }); } catch (_) { worktreeInfo.lane = null; }
          try { env.emit({ type: 'notice', text: `${name}: own worktree${taken.reused ? ' (prepared in advance)' : ''}${worktreeInfo.lane && worktreeInfo.lane.port ? `, port ${worktreeInfo.lane.port}` : ''}.` }); } catch (_) {}
        } catch (e) { try { env.emit({ type: 'notice', text: `${name}: no worktree of its own (${require('./git-turns').reasonOf(e).slice(0, 200)}), so it works in ${subCwd}.` }); } catch (_) {} } // worktreeInfo is set only once the worktree exists, so the finally below always removes it
      }
      // Per-role parallelism cap (pool `maxConcurrent`): the N+1th coder waits
      // for a slot instead of piling onto rate-limited free tiers.
      const roleCap = role && env.orch ? router.roleLimit(env.orch, role) : 0;
      // owner: the chat that started it. ListAgents / TaskStop in another chat must not see or stop it (hunt 60).
      subagentControllers.set(name, { controller: ac, agentId, status: roleCap ? 'queued' : 'running', started: startedAt, model: subProvider && subProvider.model, tier, role, subagentType: def && def.name, owner: String(env.opts.convId || '') });
      env.emit({ type: 'subagent', id: name, agentId, name, status: 'started', role: 'worker', jobRole: role, model: subProvider ? subProvider.model : null, tier, subagentType: def && def.name });
      if (roleCap) {
        releaseRole = await gate.acquire({ gateKey: 'role|' + role, maxConcurrent: roleCap }, ac.signal);
        const rec = subagentControllers.get(name);
        if (rec) rec.status = 'running';
      }
      let userPrompt = args.prompt || args.description || '';
      if (worktreeInfo && worktreeInfo.lane) { const note = require('./lanes').laneNote(worktreeInfo.lane); if (note) userPrompt += `\n\n${note}`; }
      if (teamName) {
        let inboxBlock = '';
        try {
          const tasks = require('./tasks');
          const drained = tasks.drainInbox({ team_name: teamName, name });
          const msgs = Array.isArray(drained) ? drained : (drained && Array.isArray(drained.messages) ? drained.messages : []);
          if (msgs.length) {
            const formatted = msgs.map((m) => (typeof m === 'string' ? `- ${m}` : `- [${m.from || 'team'}] ${m.message || m.text || m.summary || JSON.stringify(m)}`)).join('\n');
            inboxBlock = `\n\n<team_inbox team="${teamName}" agent="${name}">\n${formatted}\n</team_inbox>`;
          }
        } catch (_) {}
        userPrompt = `[Team "${teamName}", your member name is "${name}". Use TaskList/TaskUpdate/SendMessage to coordinate.]\n\n${userPrompt}${inboxBlock}`;
      }
      if (args.fork_context === true && !(priorRun && Array.isArray(priorRun.messages))) {
        userPrompt += env.buildForkContextDigest(env.messages);
      }
      let subMsgs;
      if (priorRun && Array.isArray(priorRun.messages) && priorRun.messages.length) {
        const priorBody = priorRun.messages.filter((m) => m && m.role !== 'system');
        subMsgs = (defPrompt ? [{ role: 'system', content: defPrompt }] : []).concat(priorBody, [{ role: 'user', content: userPrompt }]);
      } else {
        subMsgs = defPrompt
          ? [{ role: 'system', content: defPrompt }, { role: 'user', content: userPrompt }]
          : [{ role: 'user', content: userPrompt }];
      }
      const subTypeName = String((def && def.name) || wantSubType || '');
      const defSubCap = /^(Explore|CodebaseInvestigator)$/i.test(subTypeName) ? 25 : 60;
      const subMaxSteps = Number(args.max_turns) > 0
        ? Math.min(1000, Math.floor(Number(args.max_turns)))
        : (env.opts.subagentMaxSteps || defSubCap);
      let subRunCounter = 0;
      const runSub = (subMessages, runIdx = subRunCounter++) => runAgent({
        provider: subProvider,
        orchestrator: subOrch,
        delegationOrchestrator: env.delegationOrch,
        _budgetPool: env.turnBudgetPool,
        hydrateProvider: env.opts.hydrateProvider,
        oauthAccounts: env.opts.oauthAccounts,
        store: env.opts.store,
        messages: subMessages,
        cwd: subCwd,
        // The child's own `done` must not end the parent's stream in the UI;
        // the parent reports the child's status itself.
        emit: (evt) => {
          if (!evt || evt.type === 'done' || evt.type === 'complete') return;
          if (evt.type === 'tool' && evt.name) subToolsRun.push(evt.name);
          env.emit({ ...evt, subagent: name, subRun: runIdx });
        },
        maxSteps: subMaxSteps,
        useMemory: env.opts.useMemory,
        callMcpTool: env.opts.callMcpTool,
        mcpClient: env.opts.mcpClient,
        askUser: env.opts.askUser,
        exitPlanMode: env.opts.exitPlanMode,
        mcpListResources: env.opts.mcpListResources,
        mcpReadResource: env.opts.mcpReadResource,
        approveTool: env.opts.approveTool,
        shell: env.opts.shell,
        extraTools: env.opts.extraTools,
        signal: ac.signal,
        toolAllow,
        toolScopes: toolAllow && toolAllow.scopes && toolAllow.scopes.size ? toolAllow.scopes : null,
        depth: env.depth + 1,
        // A delegated agent inherits plan mode: Explore runs read-only.
        permissionMode: env.permissionMode,
        convId: env.opts.convId,
        turnId: env.opts.turnId,
        teamContext: teamName ? { teamName, agentName: name } : null,
      });
      let subResult = await runSub(subMsgs);
      // SubagentStop hook, at the child's final-answer point (before teardown). As in Claude Code, `decision: "block"`
      // or exit 2 means "not finished": the reason goes back to the child and it keeps working, up to loop_limit
      // times (default 3). `continue: false` ends it as is. stop_hook_active is true on the follow-up runs.
      if (typeof env.runHook === 'function') {
        let stopBlocks = 0;
        for (;;) {
          if (ac.signal.aborted || (env.opts.signal && env.opts.signal.aborted)) break;
          let v = null;
          try {
            v = await env.runHook('SubagentStop', { agent_id: agentId, agent_name: name, agent_type: (def && def.name) || role || 'general', status: 'done', stop_hook_active: stopBlocks > 0, model: subProvider ? subProvider.model : null, tool_count: subToolsRun.length, duration_ms: Date.now() - startedAt });
          } catch (_) { v = null; }
          if (!v) break;
          for (const m of v.systemMessages || []) env.emit({ type: 'notice', text: m });
          if (v.blocked && !v.stop && stopBlocks < (v.loopLimit != null ? v.loopLimit : 3) && Array.isArray(subResult)) {
            stopBlocks++;
            try {
              subResult = await runSub(subResult.concat([{ role: 'user', content: `[hook] ${v.reason || 'Continue: the SubagentStop hook says the work is not finished.'}` }]));
            } catch (_) { break; } // the re-run failed (429, network, abort): keep the finished first result
            continue;
          }
          break;
        }
      }
      const last = [...(Array.isArray(subResult) ? subResult : [])].reverse().find((m) => m.role === 'assistant' && m.content && String(m.content).trim());
      let outText = last && last.content ? String(last.content) : '';
      if (!outText.trim()) {
        const uniq = [...new Set(subToolsRun)].slice(0, 8);
        outText = uniq.length
          ? `Sub-agent "${name}" completed (${subToolsRun.length} tool actions: ${uniq.join(', ')}) with no final prose summary.`
          : `Sub-agent "${name}" completed with no final message.`;
      }
      if (worktreeInfo) {
        let dirtyOrCommitted = false;
        try {
          const st = execFileSync('git', gitArgsFor(['status', '--porcelain'], worktreeInfo.wtDir), { cwd: worktreeInfo.wtDir, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
          const headCount = Number(execFileSync('git', gitArgsFor(['rev-list', '--count', `${worktreeInfo.baseHead}..HEAD`], worktreeInfo.wtDir), { cwd: worktreeInfo.wtDir, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()) || 0;
          dirtyOrCommitted = Boolean(st) || headCount > 0;
        } catch (_) { dirtyOrCommitted = true; }
        if (dirtyOrCommitted) {
          outText += `\n\n[Worktree preserved: path=${worktreeInfo.wtDir}, branch=${worktreeInfo.wtBranch}]`;
          // The folder is kept, its live services are not: free the port, Redis db, proxy route and Postgres copy.
          try { if (worktreeInfo.lane) Promise.resolve(require('./lanes').releaseLane(worktreeInfo.lane)).catch(() => {}); } catch (_) {}
          worktreeInfo = null;
        }
      }
      try {
        fs.mkdirSync(env.AGENT_RUNS_DIR, { recursive: true });
        fs.mkdirSync(env.AGENT_OUT_DIR, { recursive: true });
        fs.writeFileSync(path.join(env.AGENT_RUNS_DIR, `${agentId}.json`), JSON.stringify({
          agentId,
          name,
          subagentType: (def && def.name) || null,
          model: subProvider ? subProvider.model : null,
          cwd: subCwd,
          updatedAt: Date.now(),
          toolCount: subToolsRun.length,
          messages: Array.isArray(subResult) ? subResult.slice(-60) : [],
        }), 'utf8');
        fs.writeFileSync(path.join(env.AGENT_OUT_DIR, `${agentId}.txt`), outText, 'utf8');
      } catch (_) {}
      const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
      outText += `\n\n[agentId: ${agentId} · ${subToolsRun.length} tool${subToolsRun.length === 1 ? '' : 's'} · ${secs}s]`;
      return outText;
    } catch (e) {
      if (ac.signal.aborted || (env.opts.signal && env.opts.signal.aborted)) {
        failed = 'stopped';
        if (env.opts.signal && env.opts.signal.aborted) throw e;
        return `Sub-agent "${name}" was stopped before it finished.`;
      }
      failed = 'error';
      // A child's provider failure is a tool result for the parent, not the
      // end of the parent's turn.
      return `Error: sub-agent "${name}" failed — ${humanizeLLMError(e)}. Continue without it or retry with a narrower task.`;
    } finally {
      if (liveUnreg) liveUnreg();
      if (worktreeInfo) {
        let dirtyOrCommitted = false;
        try {
          const st = execFileSync('git', gitArgsFor(['status', '--porcelain'], worktreeInfo.wtDir), { cwd: worktreeInfo.wtDir, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
          const headCount = Number(execFileSync('git', gitArgsFor(['rev-list', '--count', `${worktreeInfo.baseHead}..HEAD`], worktreeInfo.wtDir), { cwd: worktreeInfo.wtDir, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()) || 0;
          dirtyOrCommitted = Boolean(st) || headCount > 0;
        } catch (_) { dirtyOrCommitted = true; } // a check that could not run keeps the worktree and branch
        // Release the lane (port, Redis db, proxy route, Postgres copy) even when the worktree is
        // preserved: a kept folder does not need live services. releaseLane never touches the folder.
        try { if (worktreeInfo.lane) Promise.resolve(require('./lanes').releaseLane(worktreeInfo.lane)).catch(() => {}); } catch (_) {}
        if (!dirtyOrCommitted) {
          try { execFileSync('git', gitArgsFor(['worktree', 'remove', '--force', worktreeInfo.wtDir], worktreeInfo.gitRoot), { cwd: worktreeInfo.gitRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (_) {}
          try { fs.rmSync(worktreeInfo.wtDir, { recursive: true, force: true }); } catch (_) {}
          try { execFileSync('git', gitArgsFor(['worktree', 'prune'], worktreeInfo.gitRoot), { cwd: worktreeInfo.gitRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (_) {}
          try { execFileSync('git', gitArgsFor(['branch', '-D', worktreeInfo.wtBranch], worktreeInfo.gitRoot), { cwd: worktreeInfo.gitRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (_) {}
        }
      }
      if (teamName) {
        try { require('./tasks').setMemberStatus(teamName, name, failed ? 'stopped' : 'idle'); } catch (_) {}
      }
      if (releaseRole) releaseRole();
      releaseReservation();
      subagentControllers.delete(name);
      env.emit({ type: 'subagent', id: name, agentId, name, status: failed || 'done', role: 'worker', jobRole: role, model: subProvider ? subProvider.model : null, tier, toolCount: subToolsRun.length, durationMs: Date.now() - startedAt });
      // A child that failed or was stopped never reaches its final-answer point: tell the hook, fire and forget.
      if (failed) { try { if (typeof env.runHook === 'function') Promise.resolve(env.runHook('SubagentStop', { agent_id: agentId, agent_name: name, agent_type: (def && def.name) || role || 'general', status: failed, stop_hook_active: false, model: subProvider ? subProvider.model : null, tool_count: subToolsRun.length, duration_ms: Date.now() - startedAt })).catch(() => {}); } catch (_) {} }
      for (const sig of parents) sig.removeEventListener('abort', onAbort);
    }
  };
}

module.exports = { makeRunSubagent };
