'use strict';
// Swarm: give each worker the installed skills and agent persona that fit its
// subtask, and nothing else.
//
// Sources: every enabled skill (store.getSkills: bundled, custom, synced repo
// packs) and every agent persona (agentdefs.discover: user, project, pack
// agents). Each subtask is scored against them with
//   1. domain rules: the subtask's domain (UI, security, architecture, CLI,
//      docs/diagrams, research, tests) boosts the skills/personas known to
//      fit it (impeccable/hallmark for UI, security-audit for audits,
//      graphify/mattpocock/ponytail for architecture, CLI-Anything for CLIs…),
//   2. word overlap between the subtask and the skill/persona name + description.
// Only matches above a threshold are attached (at most 2 skills + 1 persona),
// so an unrelated skill never bloats a worker's context. A persona with a
// `tools` list narrows the worker's tools to that list.
//
// Pure scoring (assignForTask) is separate from I/O (loadCatalog), for tests.

const MAX_SKILLS = 2;
const MAX_SKILL_CHARS = 6000;
const MAX_PERSONA_CHARS = 3000;
const SKILL_MIN = 6;
const PERSONA_MIN = 6;

// Domain → patterns that identify the subtask, and names that fit it.
// Names are matched against a skill/persona name (case-insensitive substring).
// `packs`: the featured repo packs that serve the domain (their skills/agents get a boost).
const DOMAINS = [
  { id: 'ui', packs: ['impeccable', 'hallmark', 'agency-agents'], task: /\b(ui|ux|frontend|front-end|design|css|layout|component|landing|hero|visual|accessib|polish|anti-?slop)/i,
    skills: ['impeccable', 'hallmark', 'frontend-design', 'ui-ux', 'design'], personas: ['frontend', 'designer', 'ui-designer', 'ux'] },
  { id: 'security', packs: ['security-audit-skill'], task: /\b(security|vulnerab|owasp|threat|pentest|auth[a-z]*|secret|injection|xss|csrf|ssrf|path traversal|hunter|verifier)/i,
    skills: ['security-audit', 'security-review', 'security'], personas: ['security', 'auditor', 'hunter', 'verifier'] },
  { id: 'architecture', packs: ['graphify', 'mattpocock-skills', 'ponytail'], task: /\b(architecture|graph|dependency|dependencies|refactor|typescript|module boundar|codebase map|call graph|tree-sitter)/i,
    skills: ['graphify', 'mattpocock', 'typescript', 'ponytail', 'architecture'], personas: ['architect', 'typescript', 'backend-architect'] },
  { id: 'cli', packs: ['cli-anything'], task: /\b(cli|command[- ]line|wrapper|terminal tool|argparse|commander)\b/i,
    skills: ['cli-anything', 'cli'], personas: ['cli', 'devops'] },
  { id: 'docs', packs: ['anatomy', 'andrej-karpathy-skills', 'everything-claude-code'], task: /\b(docs?|documentation|readme|diagram|anatomy|system map|guide)\b/i,
    skills: ['anatomy', 'diagram', 'docs', 'documentation', 'karpathy'], personas: ['technical-writer', 'docs', 'writer'] },
  { id: 'research', packs: ['andrej-karpathy-skills'], task: /\b(research|investigate|compare|survey|benchmark|market|competitor)\b/i,
    skills: ['research', 'karpathy', 'autoresearch'], personas: ['researcher', 'analyst', 'trend'] },
  { id: 'tests', packs: ['mattpocock-skills', 'everything-claude-code'], task: /\b(tests?|testing|coverage|vitest|jest|pytest|e2e|tdd)\b/i,
    skills: ['tdd', 'test', 'testing'], personas: ['test', 'qa', 'reality-checker', 'verifier', 'reviewer'] },
  { id: 'performance', packs: [], task: /\b(performance|latency|benchmark|profil[a-z]*|throughput|perf)\b/i,
    skills: ['benchmark', 'performance', 'perf', 'profiling'], personas: ['performance', 'benchmarker'] },
  { id: 'trading', packs: ['day-trader-skill'], task: /\b(trading|trader|stock|market data|portfolio|backtest)\b/i,
    // Research only: the broker skill (places orders) is never assigned.
    skills: ['trader-research', 'trader-analysis', 'trader-'], personas: ['trader', 'analyst'] },
];
// Never attached to a swarm worker, whatever the score.
const NEVER = /trader-broker|broker-execute|place[-_ ]?order/i;

const STOP = new Set('the a an and or of to for in on with by from this that these those it its is are be as at into your our you we their them will can should must use using make build create add new all any each per not no via over under about across more most other some such than then also only just'.split(' '));
function words(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9+#.\- ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
}

function taskDomains(text) {
  return DOMAINS.filter((d) => d.task.test(text)).map((d) => d.id);
}

// Name words that describe a role or kind of work, not a specific stack/vertical.
const GENERIC = new Set(('security audit auditor review reviewer analysis analyst design designer system systems test tests testing tester tdd '
  + 'docs doc documentation research researcher architect architecture agent agents developer engineer engineering specialist expert patterns '
  + 'workflow frontend backend api cli ui ux code coding graph typescript writer technical verifier hunter critic polish quality qa e2e '
  + 'integration unit markdown diagram diagramming market accessibility skill skills guide rules best practices model data anything claude '
  + 'senior lead principal web app apps tool tools helper assistant planner planning critique clean modern ai ui ux qa js ts').split(/\s+/));
const nameTokens = (n) => String(n || '').toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length > 1);

// Whole-word match on a name ("cli" must not match "clinical"); "trader-" matches a prefix.
function nameHas(tokens, n) {
  const joined = '-' + tokens.join('-') + '-';
  const want = n.replace(/-$/, '').split(/[^a-z0-9+#]+/).filter(Boolean).join('-');
  return joined.includes('-' + want + '-') || (n.endsWith('-') && joined.startsWith('-' + want + '-'));
}
// Words used by the domain rules (brand names like impeccable, graphify) are never "off-topic".
const DOMAIN_WORDS = new Set(DOMAINS.flatMap((d) => d.skills.concat(d.personas)).flatMap((n) => n.split(/[^a-z0-9+#]+/)).filter((w) => w.length > 2));

// A pack id's display name ("impeccable" -> "Impeccable"), '' when not from a pack.
function packLabel(id) {
  if (!id) return '';
  try { const p = require('./repo-packs-catalog').BY_ID.get(id); if (p && p.name) return p.name; } catch (_) { /* fall through */ }
  return id;
}

// Which featured pack an installed entry came from (skills/git-<pack>-…, pack-agents/<pack>/).
let PACK_IDS = null;
function packOf(entry) {
  if (entry && entry.pack) return String(entry.pack);
  if (!PACK_IDS) {
    try { PACK_IDS = require('./repo-packs-catalog').FEATURED_PACKS.map((p) => p.id).sort((a, b) => b.length - a.length); } catch (_) { PACK_IDS = []; }
  }
  const f = String(entry.file || '').replace(/\\/g, '/');
  let m = /\/pack-agents\/([^/]+)\//.exec(f);
  if (m) return m[1];
  m = /\/skills\/git-([^/]+)\//.exec(f);
  if (m) return PACK_IDS.find((id) => m[1] === id || m[1].startsWith(id + '-')) || '';
  return '';
}

function scoreEntry(entry, text, taskWords, domains, kind) {
  const name = String(entry.name || '').toLowerCase();
  if (NEVER.test(name)) return -1;
  const tokens = nameTokens(name);
  const taskSet = new Set(taskWords);
  const pack = packOf(entry);
  let score = 0;
  for (const id of domains) {
    const d = DOMAINS.find((x) => x.id === id);
    const names = kind === 'persona' ? d.personas : d.skills;
    if (names.some((n) => nameHas(tokens, n))) score += 6;
    if (pack && (d.packs || []).includes(pack)) score += 4;
  }
  const hay = new Set(words(entry.name + ' ' + (entry.description || '')));
  let overlap = 0;
  for (const w of taskWords) if (hay.has(w)) overlap += 1;
  score += Math.min(overlap, 6);
  // Qualifiers the subtask never mentions ("laravel", "blockchain", "audacity") mean
  // the entry is for a different stack or vertical.
  let off = 0;
  for (const t of tokens) if (!GENERIC.has(t) && !DOMAIN_WORDS.has(t) && !taskSet.has(t) && !(pack && pack.split('-').includes(t))) off += 1;
  score -= Math.min(off * 6, 18);
  // Clearly built for a domain this subtask is not about (a security skill on a
  // research task).
  for (const d of DOMAINS) {
    if (domains.includes(d.id)) continue;
    const names = kind === 'persona' ? d.personas : d.skills;
    if (names.some((n) => n.length > 3 && nameHas(tokens, n)) && !domains.some((id) => (DOMAINS.find((x) => x.id === id)[kind === 'persona' ? 'personas' : 'skills']).some((n) => nameHas(tokens, n)))) { score -= 6; break; }
  }
  // A name the subtask spells out ("use impeccable", "/graphify") is a direct request.
  if (name.length > 3 && text.toLowerCase().includes(name)) score += 8;
  return score;
}

/**
 * Pick skills + one persona for a subtask. Pure.
 * @returns {{ domains: string[], skills: object[], persona: object|null }}
 */
const CHECKER_ROLES = ['verifier', 'critic', 'reviewer', 'reality-checker', 'checker'];
function assignForTask(task, catalog) {
  const title = String((task && task.title) || '');
  const text = [title, task && task.prompt, task && task.jobRole].filter(Boolean).join('\n');
  // The title names the job; a supervisor's long brief mentions many topics in
  // passing ("no auth needed", "add a test"), so it only decides the domain when
  // the title alone doesn't.
  const titleDomains = taskDomains(title);
  const domains = titleDomains.length ? titleDomains : taskDomains(text).slice(0, 2);
  // Word overlap comes from the title when it names the job, else from the brief.
  const taskWords = [...new Set(titleDomains.length ? words(title) : words(text).slice(0, 80))];
  const rank = (list, kind, min) => (list || [])
    .map((e) => ({ e, s: scoreEntry(e, text, taskWords, domains, kind) }))
    .filter((x) => x.s >= min)
    .sort((a, b) => b.s - a.s || String(a.e.name).localeCompare(String(b.e.name)));
  // A second skill must be nearly as good a fit as the first (no weak tag-alongs).
  const ranked = rank(catalog && catalog.skills, 'skill', SKILL_MIN);
  const skills = ranked.filter((x, i) => i === 0 || x.s >= ranked[0].s - 2).slice(0, MAX_SKILLS).map((x) => ({ ...x.e, score: x.s }));
  // A persona is a role: attach one only when its name matches this job's domain.
  const roleNames = domains.flatMap((id) => (DOMAINS.find((d) => d.id === id) || { personas: [] }).personas);
  // Checking roles (verifier, critic, reviewer, reality-checker) only go to a
  // task that checks other work; a hunter or builder never gets the verifier.
  const verifier = require('./swarm-rules').isVerifierTask(task);
  const p = rank(catalog && catalog.personas, 'persona', PERSONA_MIN).find((x) => {
    const toks = nameTokens(x.e.name);
    if (!roleNames.some((n) => nameHas(toks, n))) return false;
    return CHECKER_ROLES.some((n) => nameHas(toks, n)) === verifier;
  });
  const readOnly = (task && (task.isolation === 'readonly' || task.readOnly === true)) || false;
  return { domains, skills, persona: p ? { ...p.e, score: p.s } : null, readOnly };
}

/** Installed, enabled skills and personas. I/O; best effort. */
function loadCatalog(cwd) {
  // Tests stay hermetic: never read the machine's installed packs under
  // `node --test` (NODE_TEST_CONTEXT) or when switched off.
  if (process.env.AKRON_SWARM_SKILLS === 'off' || process.env.NODE_TEST_CONTEXT) return { skills: [], personas: [] };
  let skills = [];
  let personas = [];
  try {
    skills = require('./store').getSkills(cwd || null)
      .filter((s) => s && s.enabled !== false && s.name && !NEVER.test(s.name))
      .map((s) => ({ name: s.name, description: s.description || '', file: s.file || '', source: s.source || '' }));
  } catch (_) { /* no skills */ }
  // Slash commands from installed packs (e.g. /cli-anything) count as skills: their
  // body is the method the worker follows.
  try {
    const fs = require('fs');
    const path = require('path');
    const root = path.join((process.env.AUTOBOT_HOME || path.join(require('os').homedir(), '.autobot')), 'pack-commands');
    for (const pack of fs.readdirSync(root)) {
      let files = [];
      try { files = fs.readdirSync(path.join(root, pack)).filter((f) => f.endsWith('.md')); } catch (_) { continue; }
      for (const f of files) {
        const file = path.join(root, pack, f);
        let head = '';
        try { head = fs.readFileSync(file, 'utf8').slice(0, 1200); } catch (_) { continue; }
        const desc = (/^description:\s*(.+)$/m.exec(head) || [])[1] || head.replace(/^---[\s\S]*?---/, '').trim().split('\n')[0] || '';
        const name = '/' + f.replace(/\.md$/, '');
        if (NEVER.test(name)) continue;
        skills.push({ name, description: String(desc).replace(/^["']|["']$/g, '').slice(0, 300), file, source: 'command', pack });
      }
    }
  } catch (_) { /* no pack commands */ }
  try {
    personas = require('./agentdefs').discover(cwd || null)
      .filter((d) => d && d.name && d.body)
      .map((d) => ({ name: d.name, description: d.description || '', tools: Array.isArray(d.tools) ? d.tools : null, body: d.body, file: d.file || '', source: d.source || '' }));
  } catch (_) { /* no personas */ }
  return { skills, personas };
}

function readSkillBody(file) {
  if (!file) return '';
  try {
    const t = require('fs').readFileSync(file, 'utf8');
    return t.replace(/^---[\s\S]*?\n---\s*\n/, '').trim();
  } catch (_) { return ''; }
}

/**
 * Text appended to a worker's prompt, plus the tool scope and a summary for
 * Mission Control. Empty when nothing fits.
 */
function briefFor(assignment, readBody = readSkillBody) {
  const parts = [];
  if (assignment.persona) {
    const body = String(assignment.persona.body || '').slice(0, MAX_PERSONA_CHARS);
    parts.push(`## Your role: ${assignment.persona.name}\n${assignment.persona.description ? assignment.persona.description + '\n\n' : ''}${body}`);
  }
  for (const s of assignment.skills) {
    const body = readBody(s.file).slice(0, MAX_SKILL_CHARS);
    if (!body) continue;
    parts.push(`## Skill: ${s.name}\n${s.description ? s.description + '\n\n' : ''}${body}`);
  }
  const toolScope = assignment.persona && Array.isArray(assignment.persona.tools) && assignment.persona.tools.length
    ? assignment.persona.tools.map((t) => String(t).split('(')[0].trim()).filter(Boolean) : null;
  // A persona chosen by keywords must not take away tools the subtask needs: its
  // `tools` list narrows a read-only subtask (hunter, verifier, reviewer), or any
  // subtask when the list can still write files. Otherwise it is only reported.
  const canWrite = !!(toolScope && toolScope.some((t) => /^(Write|Edit|MultiEdit|NotebookEdit|Bash|\*)$/.test(t)));
  const applies = !!toolScope && (assignment.readOnly === true || canWrite);
  return {
    toolScopeApplies: applies,
    text: parts.length ? '# Assigned for this subtask (matched to it from your installed plugins)\n\n' + parts.join('\n\n') : '',
    toolScope,
    summary: {
      domains: assignment.domains,
      skills: assignment.skills.map((s) => ({ name: s.name, score: s.score, source: s.source, pack: packLabel(packOf(s)) })),
      persona: assignment.persona ? { name: assignment.persona.name, score: assignment.persona.score, tools: toolScope, toolsApplied: applies, pack: packLabel(packOf(assignment.persona)) } : null,
    },
  };
}

module.exports = { assignForTask, loadCatalog, briefFor, taskDomains, scoreEntry, packOf, DOMAINS, NEVER, MAX_SKILLS };
