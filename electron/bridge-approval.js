'use strict';
/**
 * Approval for tools a subscription CLI calls through the Akron bridge
 * (CreateCustomTool, a registered custom tool, ...). A headless CLI cannot ask
 * the user, so Akron does: settings rules first, then a session/always grant,
 * then Akron's permission card (Allow once / for this session / always on this
 * PC). Auto mode still asks for these — the agent is extending itself.
 */
/** Which Computer Use tier a call needs: shortcuts, right-click and launching apps need full control. */
function computerTierFor(toolName, args) {
  const cuName = String(toolName || '').replace(/^mcp__computer__/, 'computer_');
  const a = args || {};
  const sensitive = cuName === 'computer_open_app'
    || (cuName === 'computer_key' && /cmd|command|ctrl|control|alt|option/i.test(String(a.keys || a.key || a.text || '')))
    || (cuName === 'computer_click' && a.button === 'right')
    || cuName === 'computer_replay_desktop_skill' // a recorded workflow brings apps forward and presses shortcuts (item 46j)
    // SwoopDive's run and act type, press shortcuts and open apps: full control, never the look-only tier.
    || /^computer_swoopdive(_|$)/.test(cuName);
  return { cuName, sensitive, tier: sensitive ? 'full_control' : 'access' };
}

/**
 * Make sure Computer Use is granted for this call, asking with Akron's
 * "Allow Computer Use?" card when it is not: Allow (until Akron quits) or
 * Allow + "Remember" (kept on this PC). Resolves false on Deny or a stopped turn.
 */
async function ensureComputerGrant({ computeruse, computer, pendingComputerUseRef, signal, send, autoApprove }, toolName, args) {
  const { cuName, sensitive, tier } = computerTierFor(toolName, args);
  // Settings › Permissions & Privacy › "Always allow Computer Use and Akron's own tools".
  if (autoApprove && autoApprove()) { computer.setEnabled(true); return true; }
  if (!computeruse.satisfies(computeruse.status().grant, tier)) {
    // Answering the card means clicking in Akron, which brings Akron to the
    // front; the next key press (e.g. Cmd+N) would land in Akron instead of the
    // app the agent was driving. Remember that app and put it back afterwards.
    let before = null;
    try { before = computer.frontmostBundleId ? await computer.frontmostBundleId() : null; } catch (_) { before = null; }
    const granted = await new Promise((resolve) => {
      const id = 'cu' + Date.now() + Math.random().toString(36).slice(2, 6);
      let onAbort = null;
      const done = (ok) => {
        if (onAbort && signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
        resolve(ok);
      };
      if (signal && signal.aborted) return resolve(false);
      pendingComputerUseRef.waiters.set(id, { id, resolve: done, tier });
      if (signal) {
        onAbort = () => { if (pendingComputerUseRef.waiters.delete(id)) resolve(false); };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      send({ type: 'computerUseConsent', id, tier, tool: cuName, sensitive });
    });
    if (!granted) {
      send({ type: 'notice', text: 'Computer Use blocked — you did not grant screen access.' });
      return false;
    }
    computer.setEnabled(true);
    try {
      const now = computer.frontmostBundleId ? await computer.frontmostBundleId() : null;
      if (before && now && now !== before && computer.activateApp) await computer.activateApp(before);
    } catch (_) {}
  }
  computer.setEnabled(true);
  return true;
}

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * One of Claude Code's own tools (Bash, Write, Edit…) in Ask first / Edits only: Claude Code asks
 * through the bridge (tool-bridge.js `approve_tool_use`) and Akron answers as it does for its own
 * models: settings rules, a grant for this chat, the mode, then the Allow card.
 */
async function approveCliTool(tool, toolArgs, { getMode, cwd, convId, permGate, promptPermission, send, loadPermissions, autoApprove, review, askQuestion = null, meta = null }) {
  const ask = (t, a, why = '') => promptPermission(t, a, why, meta || {});
  const mode = (getMode && getMode()) || 'auto';
  const args = toolArgs || {};
  // A command that wipes a whole computer: the same three questions as for Akron's own models (tools.js gateToolCall).
  // Outside the try below, so that an error there never lets it through.
  const wipe = args.command ? require('./os-sandbox').wipeOf(String(args.command)) : null;
  try {
    const P = require('./permissions');
    const verdict = P.decide((loadPermissions || P.loadPermissions)(cwd), tool, args, { cwd, mode, userPrompt: '' });
    if (verdict.decision === 'deny') {
      if (send) send({ type: 'notice', text: verdict.planMode ? `Blocked in plan mode: ${tool}` : `Blocked: ${tool} — ${verdict.reason}` });
      return false;
    }
    if (!wipe && verdict.decision === 'allow' && verdict.rule) return true;
    if (!wipe && verdict.decision === 'ask' && verdict.rule) return ask(tool, args);
  } catch (_) {}
  if (wipe && mode !== 'plan') {
    const r = await require('./wipe-guard').askThreeTimes({ command: String(args.command), wipe, ask: askQuestion });
    return r.ok ? true : { allow: false, message: r.message };
  }
  if (mode === 'bypass') return true;
  if (mode === 'plan') {
    if (send) send({ type: 'notice', text: `Blocked in plan mode: ${tool}` });
    return false;
  }
  if (permGate && permGate.checkConversationAllow(convId, tool, args, cwd)) return true;
  if (autoApprove && autoApprove()) return true;
  if (mode === 'acceptEdits' && EDIT_TOOLS.has(tool)) return true;
  if (mode === 'auto') {
    // The chat was switched to Auto while Claude Code still ran in Ask first.
    if (typeof review === 'function') {
      let r = null;
      try { r = await review(tool, args); } catch (_) { r = { decision: 'ask', reason: 'the review failed' }; }
      if (r && r.decision !== 'allow') return ask(tool, args, r.reason);
    }
    return true;
  }
  return ask(tool, args);
}

// Item 95: Claude Code's AskUserQuestion is a question for the person, not a tool to allow. Akron shows its
// question card (askQuestion: the question gate's askStructured) and hands the picks back in the call's input.
async function answerCliQuestion(toolArgs, askQuestion) {
  const r = await askQuestion(toolArgs || {});
  if (r && r.status === 'answered' && r.answers) return { allow: true, updatedInput: { ...(toolArgs || {}), answers: r.answers } };
  return { allow: false, message: r && r.status === 'skipped' ? 'The user skipped the question without answering. Carry on without it, or ask in your reply.' : 'The question was closed without an answer.' };
}

// Item 95 F8: in Plan, Akron shows a CLI's final reply as the plan to approve (agent-loop.js), so Claude Code's
// own ExitPlanMode is answered with that, not with a "Blocked" notice.
const CLI_PLAN_REPLY = 'Akron shows your final reply to the user as the plan to approve. Do not call ExitPlanMode: reply with the complete plan as your final message.';

function createBridgeApprove({ getMode, cwd, convId, permGate, promptPermission, send, computerGrant, loadPermissions, autoApprove, review = null, askQuestion = null }) {
  return async (bridgeTool, toolArgs, meta = null) => {
    if (bridgeTool === 'cli:AskUserQuestion' && typeof askQuestion === 'function') return answerCliQuestion(toolArgs, askQuestion);
    if (bridgeTool === 'cli:ExitPlanMode' && ((getMode && getMode()) || 'auto') === 'plan') return { allow: false, message: CLI_PLAN_REPLY };
    if (String(bridgeTool || '').startsWith('cli:')) {
      return approveCliTool(String(bridgeTool).slice(4), toolArgs, { getMode, cwd, convId, permGate, promptPermission, send, loadPermissions, autoApprove, review, askQuestion, meta });
    }
    // Computer Use from a CLI: the same consent card Akron's own model gets.
    if (/^mcp__computer__/.test(String(bridgeTool || ''))) {
      const mode = (getMode && getMode()) || 'auto';
      if (mode === 'plan') {
        if (send) send({ type: 'notice', text: `Blocked in plan mode: ${bridgeTool}` });
        return false;
      }
      if ((mode === 'auto' || mode === 'bypass') && bridgeTool === 'mcp__computer__swoopdive') return true; // as for Akron's own models (main.js approveTool)
      return computerGrant ? computerGrant(bridgeTool, toolArgs) : false;
    }
    const qn = 'mcp__akron__' + String(bridgeTool || '');
    const mode = (getMode && getMode()) || 'auto';
    // Hunt 58: the user's deny rules come first in every branch, as approveCliTool does for cli: tools. Bypass,
    // "Always allow" (autoApprove) and the remote_* auto path returned true before P.decide ever ran, so an
    // explicit deny rule on a bridge tool was skipped. Plan mode's own read-only verdict is left to the plan
    // branches below (a read-only remote tool still runs there).
    let verdict = null;
    try {
      const P = require('./permissions');
      verdict = P.decide((loadPermissions || P.loadPermissions)(cwd), qn, toolArgs || {}, { cwd, mode, userPrompt: '' });
    } catch (_) { verdict = null; }
    if (verdict && verdict.decision === 'deny' && !verdict.planMode) {
      if (send) send({ type: 'notice', text: `Blocked: ${bridgeTool} — ${verdict.reason}` });
      return false;
    }
    if (mode === 'bypass') return true;
    // remote_* (remote-turn.js): the CLI's shell and file tools on the remote host,
    // under the same modes as Akron's own Bash / Write / Edit — Auto runs them,
    // Accept edits runs edits and asks for commands, Plan blocks them, Ask asks.
    if (/^remote_/.test(String(bridgeTool || ''))) {
      const rt = require('./remote-turn');
      if (rt.isReadOnly(bridgeTool)) return true;
      if (mode === 'plan') { if (send) send({ type: 'notice', text: `Blocked in plan mode: ${bridgeTool}` }); return false; }
      // Plan item 26: in Auto mode a risky remote command (push, upload, delete outside the
      // project…) is reviewed like a local one (auto-review.js) before it runs on the host.
      if (mode === 'auto' && typeof review === 'function' && !(autoApprove && autoApprove())) {
        let r = null;
        try { r = await review(bridgeTool === 'remote_bash' ? 'Bash' : bridgeTool, toolArgs || {}); } catch (_) { r = { decision: 'ask', reason: 'the review failed' }; }
        if (r && r.decision !== 'allow') return promptPermission(qn, toolArgs, r.reason);
        return true;
      }
      if (mode === 'auto' || (autoApprove && autoApprove())) return true;
      if (mode === 'acceptEdits' && rt.isEdit(bridgeTool)) return true;
    }
    if (mode !== 'plan' && autoApprove && autoApprove()) return true;
    if (mode === 'plan') {
      if (send) send({ type: 'notice', text: `Blocked in plan mode: ${bridgeTool}` });
      return false;
    }
    if (verdict && verdict.decision === 'allow' && verdict.rule) return true;
    if (permGate && permGate.checkConversationAllow(convId, qn, toolArgs || {}, cwd)) return true;
    return promptPermission(qn, toolArgs);
  };
}

module.exports = { createBridgeApprove, approveCliTool, answerCliQuestion, ensureComputerGrant, computerTierFor, CLI_PLAN_REPLY };
