'use strict';
// From Akron Code's Cursor CLI support (electron/cursor-cli.js).
const MODEL_PREFIX = 'cursor-';

/** Akron model id -> the id `cursor-agent --model` takes. */
function wireModel(model) {
  const m = String(model || '').trim();
  if (!m) return '';
  return m.toLowerCase().startsWith(MODEL_PREFIX) ? m.slice(MODEL_PREFIX.length) : m;
}

function buildArgs({ prompt = '', systemPrompt = '', model = '', cwd = '', permissions = 'auto', omitModel = false, resume = '', autoReview = true } = {}) {
  const full = systemPrompt ? `${systemPrompt}\n\n${prompt}` : String(prompt || '');
  const args = ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--trust'];
  if (cwd) args.push('--workspace', String(cwd));
  const wm = wireModel(model);
  if (wm && !omitModel) args.push('--model', wm);
  const perm = String(permissions || 'auto').toLowerCase();
  if (perm === 'plan') args.push('--mode', 'plan');
  else if (perm === 'bypass' || (perm === 'auto' && autoReview === false)) args.push('--force');
  else if (perm === 'auto') args.push('--auto-review');
  if (resume && /^[A-Za-z0-9._-]{1,128}$/.test(String(resume))) args.push('--resume', String(resume));
  args.push('--', full);
  return args;
}

module.exports = { buildArgs, wireModel };
