'use strict';
/**
 * The tool context a bridged tool gets when a subscription CLI calls it through the Akron bridge.
 *
 * Akron's own loop hands every tool a context (agent-loop.js): the IDE terminal manager, the chat's
 * event stream, the stop signal, an agent runner for Swarm, artifact and goal callbacks. A bridge call
 * used to get only { cwd }, so Artifact said "unavailable", the terminal tools had no terminal and Swarm
 * had no runner. The Akron turn driving the CLI binds what it has (tool-bridge.bindApprover's `turn`),
 * and this builds the same callbacks from it. Every field is optional: with no bound turn (the headless
 * akron CLI) the tools answer as they do without a chat.
 */
const fs = require('fs');
const path = require('path');

const ARTIFACT_DEFAULT_FILE = {
  html: 'index.html', svg: 'image.svg', mermaid: 'diagram.mmd', react: 'App.jsx', markdown: 'README.md', md: 'README.md',
  text: 'artifact.txt', design: 'design.json', slides: 'slides.json',
};

/**
 * Where a bridged Artifact is written: inside the project folder, never outside it, and never over an
 * existing file (the same rule as agent-loop's resolveArtifactTarget, which keeps those under .autobot/artifacts).
 */
function artifactTarget(args, cwd, { plan = false } = {}) {
  const a = args || {};
  const language = String(a.language || '').toLowerCase().trim();
  const ext = ARTIFACT_DEFAULT_FILE[language] || '';
  let name = String(a.name || '').trim();
  if (!name) name = ext || 'artifact.txt';
  else if (!/\.[a-z0-9]{1,8}$/i.test(name) && ext) name = `${name}${path.extname(ext) || '.txt'}`;
  name = name.replace(/\\/g, '/').replace(/^\/+/, '');
  const dir = path.resolve(cwd || process.cwd());
  let filePath = path.resolve(dir, name);
  const rel = path.relative(dir, filePath);
  const inArtifacts = /^\.autobot[\\/]artifacts[\\/]/i.test(name);
  if (rel.startsWith('..') || path.isAbsolute(rel) || plan || (a.overwrite !== true && !inArtifacts && fs.existsSync(filePath))) {
    filePath = path.join(dir, '.autobot', 'artifacts', path.basename(name));
  }
  return { language, filePath, storedRelName: path.relative(dir, filePath).replace(/\\/g, '/') };
}

/** Write an artifact file safely: sandbox write policy, credential paths, and no escape from the project through a link. */
function safeArtifactWrite(filePath, content, projectDir) {
  const sandbox = require('./sandbox');
  const wr = sandbox.isWriteAllowed(filePath);
  if (wr !== true) return { ok: false, error: wr.reason || 'write not allowed' };
  const parentReal = sandbox.realpathOrResolved(path.dirname(filePath));
  const fileReal = sandbox.realpathOrResolved(filePath);
  const root = sandbox.realpathOrResolved(projectDir || process.cwd());
  const inside = (p) => p === root || p.startsWith(root + path.sep);
  if (!inside(parentReal) || !inside(fileReal)) return { ok: false, error: 'artifact path resolves outside the project folder' };
  for (const p of [parentReal, fileReal]) {
    if (sandbox.isProtectedCredentialPath(p)) return { ok: false, error: 'artifact path is a protected credential location' };
    const w2 = sandbox.isWriteAllowed(p);
    if (w2 !== true) return { ok: false, error: w2.reason || 'write not allowed' };
  }
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    // recheck after creating directories (a link could not have appeared, but the realpath may now differ)
    if (!inside(sandbox.realpathOrResolved(path.dirname(filePath)))) return { ok: false, error: 'artifact path resolves outside the project folder' };
    fs.writeFileSync(filePath, content, 'utf8');
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}

// Hunt 53: the main loop (agent-loop.js) hands every tool a checkDeny (settings.json `permissions.deny`, which
// applies to read-only tools too) and refuses non-plan-safe tools in Plan mode before the call; a bridged call
// got neither, so a CLI could run ext_browser, GenerateImage or memory_add past a deny rule or in Plan mode.
// The same two gates, built from the same helpers (permissions.denyMatch, permissions.planModeAllows).
const PLAN_FILE_REL = 'PLAN.md';
function makeCheckDeny(cwd, permissionMode) {
  return (toolName, toolArgs) => {
    const args = toolArgs || {};
    let P = null;
    try { P = require('./permissions'); } catch (_) { P = null; }
    if (P) {
      try {
        const hit = P.denyMatch(P.loadPermissions(cwd), toolName, args, { cwd });
        if (hit) return hit;
      } catch (_) {}
    }
    if (String(permissionMode || '') === 'plan') {
      let allowed = true;
      try { allowed = !P || P.planModeAllows(toolName, args, PLAN_FILE_REL, cwd); } catch (_) { allowed = false; }
      if (!allowed) {
        return (toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit' || toolName === 'NotebookEdit')
          ? `Plan mode: source files are read-only. Write the change you want into ${PLAN_FILE_REL} instead and finish with the complete plan so the user can approve it before you touch source`
          : `Plan mode: "${toolName}" is unavailable until the user approves the plan. Keep researching with read-only tools and reply with the complete plan`;
      }
    }
    return null;
  };
}
// The modes in which the main loop's approveTool asks the user before a changing tool (Auto and Bypass allow
// them without a card, so the bridge does the same instead of showing Akron's card for every bridged Artifact).
const ASKING_MODES = new Set(['ask', 'default', 'acceptEdits']);

function toolContext(turn, cwd, { approve = null } = {}) {
  const t = turn && typeof turn === 'object' ? turn : null;
  const ctx = { checkDeny: makeCheckDeny(cwd, t ? t.permissionMode : '') };
  if (t && typeof approve === 'function' && ASKING_MODES.has(String(t.permissionMode || ''))) {
    ctx.approveTool = (name, args) => approve(name, args);
  }
  if (!t) return ctx;
  const emit = typeof t.emit === 'function' ? (e) => { try { t.emit(e); } catch (_) {} } : null;
  if (t.shell) ctx.shell = t.shell;
  if (t.signal) ctx.signal = t.signal;
  if (emit) {
    ctx.emit = emit;
    ctx.setGoal = (goal) => emit({ type: 'goal', goal });
    ctx.createArtifact = (args) => {
      const content = args && args.content != null ? String(args.content) : '';
      const target = artifactTarget(args, cwd, { plan: t.permissionMode === 'plan' });
      let filePath = target.filePath;
      const wrote = safeArtifactWrite(filePath, content, cwd);
      if (!wrote.ok) {
        emit({ type: 'artifact', name: target.storedRelName, language: target.language || 'text', content });
        return `Artifact "${target.storedRelName}" was NOT written to disk: ${wrote.error}.`;
      }
      emit({ type: 'artifact', name: target.storedRelName, language: target.language || 'text', content, path: filePath || undefined });
      if (filePath && /\.(html?|svg)$/i.test(target.storedRelName)) emit({ type: 'preview', url: filePath });
      return filePath
        ? `Artifact "${target.storedRelName}" written to ${filePath} (${Buffer.byteLength(content)} bytes). It is the file the browser pane opens.`
        : `Artifact "${target.storedRelName}" created in chat (could not write to disk).`;
    };
  }
  if (t.swarm === true && typeof t.runAgent === 'function') {
    ctx.runAgent = t.runAgent;
    if (t.provider) ctx.provider = t.provider;
    if (t.orchestrator) ctx.orchestrator = t.orchestrator;
    ctx.depth = 1;
  }
  // SwoopDive started by the CLI's model: it runs on this chat's runner, and the user's own words decide about a payment.
  if (t.convId) ctx.swoopdiveFor = String(t.convId);
  if (typeof t.runAgent === 'function') ctx.swoopdiveTurn = { runAgent: t.runAgent, provider: t.provider || null, orchestrator: t.orchestrator || null };
  if (Array.isArray(t.messages)) ctx.userWords = require('./swoopdive-chat').lastUser(t.messages);
  if (t.permissionMode) ctx.permissionMode = t.permissionMode;
  return ctx;
}

module.exports = { toolContext, artifactTarget, safeArtifactWrite, makeCheckDeny };
