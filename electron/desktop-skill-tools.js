'use strict';
/**
 * Plan item 46j — the agent's way to run a recorded desktop workflow.
 *
 * `mcp__computer__replay_desktop_skill` resolves to the executor
 * `computer_replay_desktop_skill`, so tools.js gates it like every other
 * Computer Use tool (Akron's "Allow Computer Use?" card, full-control tier via
 * bridge-approval.computerTierFor, then the permission mode). Missing
 * parameters come back as a message so the model asks the user first. A
 * secret never passes through the chat: replay focuses the field and asks the
 * user to type it themselves, then continues.
 */
const ds = require('./desktop-skills');

const DEFS = [
  {
    name: ds.REPLAY_TOOL,
    description: '[computer] Replay a desktop workflow the user recorded in Akron (a skill whose SKILL.md says kind: desktop-workflow). macOS only. Ask the user for every {{parameter}} first and pass them in params. Akron finds each control by its accessibility name first, asks the user to type any secret themselves, and stops at the first step it cannot find.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The workflow skill name (its folder name), e.g. "add-customer"' },
        params: { type: 'object', description: 'Values for the workflow\'s {{parameters}}, e.g. { "customer": "Ada Lovelace" }' },
      },
      required: ['name'],
    },
  },
];

/**
 * Load, plan and run one workflow. deps: { computer, platform, dir, driver,
 * secretFor, signal, onProgress }. Returns runReplay's result, or the plan's
 * error (unknown name, Windows/Linux, missing parameters).
 */
async function replayByName({ name, params = {} } = {}, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'darwin') return { ok: false, error: ds.MAC_ONLY };
  const skill = ds.loadDesktopSkill(name, { dir: deps.dir });
  if (!skill) {
    const have = ds.listDesktopSkills({ dir: deps.dir }).map((s) => s.name);
    return { ok: false, error: `No desktop workflow called "${ds.slugify(name)}".${have.length ? ` Saved workflows: ${have.join(', ')}.` : ' None are saved yet.'}` };
  }
  const plan = ds.planReplay(skill, { params, platform });
  if (!plan.ok) return plan;
  const driver = deps.driver || require('./desktop-recorder').createMacDriver(deps.computer || require('./computer'));
  return ds.runReplay(plan, driver, { secretFor: deps.secretFor, signal: deps.signal, onProgress: deps.onProgress });
}

/** A secret step from the agent: the user types it into the focused field, then answers. */
function askUserToTypeSecret(askUser) {
  return async (op) => {
    if (typeof askUser !== 'function') return null;
    const answer = await askUser({
      questions: [{
        header: 'Secret step',
        question: `Step ${op.index + 1} types a secret (${op.step.element && op.step.element.name ? `"${op.step.element.name}"` : 'a password field'} in ${op.step.app || 'the app'}). Akron never stores or sees it: type it yourself into the field now, then choose Continue.`,
        options: [{ label: 'Continue', description: 'I typed it' }, { label: 'Stop', description: 'Stop the replay here' }],
      }],
    });
    const text = String(answer || '');
    if (/\bstop\b|skipped/i.test(text) || !/continue|typed|done/i.test(text)) return null;
    return { typedByUser: true };
  };
}

async function execute(args = {}, execCtx = {}, deps = {}) {
  const r = await replayByName({ name: args.name, params: args.params && typeof args.params === 'object' ? args.params : {} }, {
    ...deps,
    signal: execCtx.signal,
    secretFor: askUserToTypeSecret(execCtx.askUser),
  });
  if (r.ok) return r.summary;
  if (r.missingParams) return { content: `${r.error} Ask the user for ${r.missingParams.length === 1 ? 'it' : 'them'}, then call ${ds.REPLAY_TOOL} again with params.`, isError: true };
  return { content: r.error || 'Replay failed.', isError: true };
}

module.exports = { DEFS, replayByName, askUserToTypeSecret, execute };
