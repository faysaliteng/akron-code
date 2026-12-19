'use strict';
// ~/.autobot/SWARM.md — instructions for the Swarm supervisor (planner) and
// every worker, like AGENTS.md for the agent and PICKER.md for the model
// picker. The supervisor reads the whole file when it plans and reviews; each
// worker gets the "Workers" section. The critical rules are also enforced in
// code (swarm.js: live models only, verifier on another account; swarm-skills:
// at most 2 skills + 1 persona), so an edit can't produce a broken team.
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_SWARM_MD = `# Swarm instructions

Akron's Swarm reads this file. The supervisor (planner) reads all of it when it
plans and reviews; every worker gets the "Workers" section. Rules marked
(enforced) are also checked in code. Edit "Your preferences" freely; Reset to
default restores this file.

## Supervisor: planning
- First judge the goal's size: how many independent deliverables or domains it
  has. Plan one subtask per independent deliverable; never pad with filler.
- Give each subtask an honest tier: small = quick, mechanical work; heavy =
  implementation; critical = architecture, security, final review.
- Mark audits, hunters, verifiers and reviews \`isolation: "readonly"\`.
- Give each subtask its own files (\`owns\`) so workers never overwrite each other.
- Ask for the smallest set of tools a subtask needs.

## Supervisor: models
- Only name a model from the roster you were given. (enforced: a model that is
  not live or not in the roster is ignored and the tier picks one)
- A verifier or critic must run on a different account than the workers it
  checks, so it does not share their blind spots. (enforced)
- Spread work across accounts; don't put every worker on one subscription.
- Use critical models only for critical subtasks.

## Supervisor: skills
- Each worker receives at most 2 skills and 1 persona from the installed
  plugins, matched to its subtask title. (enforced) Name a skill in the
  subtask's title or brief only when the job truly needs it.

## Supervisor: review
- Check that every deliverable exists and works (run the tests) before you
  report. Say plainly what failed or was skipped.

## Workers
- Do only your subtask and touch only the files you own.
- Use the skill and persona you were given; ignore skills that don't fit.
- If a tool or model fails, say what failed and continue with what still works.
- Finish with a short report: files created or changed, checks run, anything
  another worker must know.

## Your preferences
- (example) Run security work on Claude Fable or Opus only.
- (example) Prefer Cursor models for coding subtasks.
`;

function swarmFile() {
  return process.env.AKRON_SWARM_MD || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'SWARM.md');
}
/** A rules file is usable when it has text and no NUL bytes (a torn write). The user's own format is kept: no
 *  heading is required and a pasted odd character is fine (round 15: such files were replaced by the defaults). */
function isUsableRules(text) {
  const t = String(text == null ? '' : text);
  return Boolean(t.trim()) && !t.includes('\u0000');
}
function readSwarmRules() {
  try {
    const t = fs.readFileSync(swarmFile(), 'utf8');
    return isUsableRules(t) ? t : DEFAULT_SWARM_MD; // truncated or garbled: the defaults, not half a rule set
  } catch (_) { return DEFAULT_SWARM_MD; }
}
function writeSwarmRules(text) {
  const file = swarmFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = text == null || !String(text).trim() ? DEFAULT_SWARM_MD : String(text).slice(0, 20000);
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    throw e;
  }
  return { ok: true, file, text: body, isDefault: body === DEFAULT_SWARM_MD };
}

/** The "## Workers" section plus "## Your preferences", for worker prompts. */
function workerSection(text = readSwarmRules()) {
  const t = String(text || '');
  const pick = (h) => {
    const m = new RegExp('^##\\s+' + h + '\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))', 'm').exec(t);
    return m ? m[1].trim() : '';
  };
  const parts = [pick('Workers'), pick('Your preferences')].filter(Boolean);
  return parts.length ? parts.join('\n').slice(0, 1500) : '';
}

// Verifier / critic vs. the work it checks (title first, then the brief).
const VERIFIER_RE = /\b(verif(y|ier|ication)|disprove|critic|cross-?check|second opinion|review(er)?\b)/i;
const HUNTER_RE = /\b(hunt(er)?|audit|find (bugs|vulnerab)|implement|build|write)\b/i;
function isVerifierTask(t) { return VERIFIER_RE.test(String((t && t.title) || '')) || (!HUNTER_RE.test(String((t && t.title) || '')) && VERIFIER_RE.test(String((t && t.prompt) || '').slice(0, 300))); }

// A worker that drives the real screen, mouse and keyboard. There is only one
// of each, so two of these cannot run at once: one types into the window the
// other just focused. A false positive only costs parallelism.
const DESKTOP_TOOL_RE = /^(computer|desktop|mcp__computer__\w*)$/i;
const DESKTOP_TEXT_RE = /\b(computer[ -]use|mcp__computer__|screenshots?|click(s|ing|ed)?|on (my|the) (screen|desktop))\b/i;
function drivesDesktop(t) {
  if (!t) return false;
  const tools = Array.isArray(t.tools) ? t.tools : [];
  if (tools.some((x) => DESKTOP_TOOL_RE.test(String(x)))) return true;
  return DESKTOP_TEXT_RE.test(String(t.title || '')) || DESKTOP_TEXT_RE.test(String(t.prompt || ''));
}

module.exports = { isUsableRules, DEFAULT_SWARM_MD, swarmFile, readSwarmRules, writeSwarmRules, workerSection, isVerifierTask, drivesDesktop };
