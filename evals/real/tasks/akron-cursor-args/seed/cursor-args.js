'use strict';
// From Akron Code's Cursor CLI support (electron/cursor-cli.js).
const MODEL_PREFIX = 'cursor-';

/** Akron model id -> the id `cursor-agent --model` takes. */
function wireModel(model) {
  const m = String(model || '');
  return m.startsWith(MODEL_PREFIX) ? m.slice(MODEL_PREFIX.length) : m;
}

function buildArgs({ prompt = '', systemPrompt = '', model = '', cwd = '', permissions = 'auto', omitModel = false, resume = '', autoReview = true } = {}) {
  const full = systemPrompt ? `${systemPrompt}\n${prompt}` : String(prompt || '');
  const args = ['-p', full, '--output-format', 'stream-json', '--stream-partial-output', '--trust'];
  if (cwd) args.push('--workspace', String(cwd));
  if (model) args.push('--model', wireModel(model));
  const perm = String(permissions || 'auto');
  if (perm === 'plan') args.push('--plan');
  else if (perm === 'bypass') args.push('--force');
  else args.push('--auto-review');
  if (resume) args.push('--resume', String(resume));
  return args;
}

module.exports = { buildArgs, wireModel };
