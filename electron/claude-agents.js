'use strict';
// Plan item 29, found in the 3 Dec hand test: with the Claude Code CLI as the chat's model, the agent
// used Claude Code's own sub-agents ("Agent type 'code-reviewer' not found. Available agents: claude,
// Explore, general-purpose, Plan, …"), so Akron's typed sub-agents and Settings → Sub-agent models
// never reached it. Claude Code takes custom agents with `--agents <file>` (in --print mode a path):
//   - Akron's own types (code-reviewer, verifier) are always offered, unless set to Off;
//   - Explore, Plan and Bash are sent only when the user picked a model for them (Fast / Strong /
//     Inherit), so Claude Code's built-ins stay as they are otherwise. Off cannot remove a Claude
//     Code built-in; it applies to Akron's own types.
// Tools are mapped to Claude Code's names; a read-only type never gains write tools.

const fs = require('fs');
const os = require('os');
const path = require('path');

const CLAUDE_TOOLS = new Set(['Read', 'Glob', 'Grep', 'Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'TodoWrite']);
const ALIAS = { fast: 'haiku', strong: 'opus', inherit: 'inherit' };
const MODEL_OK = new Set(['haiku', 'sonnet', 'opus', 'inherit']);
const AKRON_ONLY = ['code-reviewer', 'verifier'];
const CLAUDE_BUILTIN = ['explore', 'plan', 'bash'];

function toClaude(def, choice) {
  const tools = Array.isArray(def.tools) ? def.tools.filter((t) => CLAUDE_TOOLS.has(t)) : null;
  const model = ALIAS[choice] || def.model || '';
  return {
    description: String(def.description || def.name),
    prompt: String(def.body || ''),
    ...(tools && tools.length ? { tools } : {}),
    ...(MODEL_OK.has(model) ? { model } : {}),
  };
}

/** The `--agents` object for the user's settings, or null when there is nothing to send. */
function agentsPayload({ features = null, defs = null } = {}) {
  let f = features;
  if (!f) { try { f = require('./store').getFeatures() || {}; } catch (_) { f = {}; } }
  const ov = (f && f.subagentModels) || {};
  const all = defs || require('./agentdefs').BUILTIN;
  const out = {};
  for (const key of AKRON_ONLY) {
    const d = all[key];
    if (!d || ov[d.name] === 'off') continue;
    out[d.name] = toClaude(d, ov[d.name]);
  }
  for (const key of CLAUDE_BUILTIN) {
    const d = all[key];
    if (!d || !ALIAS[ov[d.name]]) continue;
    out[d.name] = toClaude(d, ov[d.name]);
  }
  return Object.keys(out).length ? out : null;
}

const written = new Set();
// The files live in a private folder of this process (mkdtemp, 0700), never under a predictable name in the
// shared temp folder (where a planted symlink would be followed), and the folder goes when Akron exits.
let privateDir = '';
function ownDir() {
  if (privateDir && fs.existsSync(privateDir)) return privateDir;
  privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-agents-'));
  try { fs.chmodSync(privateDir, 0o700); } catch (_) {}
  const dir = privateDir;
  process.once('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
  return privateDir;
}
/** Path of a file holding the payload (one file per distinct payload), or '' when none. */
function agentsFile(opts = {}) {
  const payload = agentsPayload(opts);
  if (!payload) return '';
  const text = JSON.stringify(payload);
  const digest = require('node:crypto').createHash('sha1').update(text).digest('hex').slice(0, 10);
  try {
    const target = path.join(opts.dir || ownDir(), `akron-agents-${digest}.json`);
    const isOwnFile = () => { try { return fs.lstatSync(target).isFile(); } catch (_) { return false; } }; // a link is not ours
    if (!written.has(target) || !isOwnFile()) {
      // Written new (`wx`: never through an existing file or link), then moved into place.
      const tmp = `${target}.${process.pid}.${require('node:crypto').randomBytes(6).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, target);
      written.add(target);
    }
    return target;
  } catch (_) { return ''; }
}

module.exports = { agentsPayload, agentsFile, toClaude, CLAUDE_TOOLS };
