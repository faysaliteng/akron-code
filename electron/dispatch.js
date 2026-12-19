'use strict';
// The dispatcher: one place that decides, for each request, who plans and who
// does the work (owner, 2 Dec 2026: "we need a brain who can decide which
// prompt needs a manager and swarm, which needs only one strong model, which
// needs a small model").
//
// Before this, the decision was spread over a length rule (any 280+ character
// request with a high score forced a team), a small-team check and the model
// router. A long pasted maths problem got a Supervisor and six workers: 846K+
// tokens and 25+ minutes for work one strong model does alone.
//
// Plans:
//   chat         greeting / small talk: fast model, no tools
//   solo-small   a simple question or tiny edit: fast tier
//   solo         ordinary coding or questions: the coder tier
//   solo-strong  proofs, open problems, deep reasoning: the strongest reasoning
//                model, high thinking, lean reasoning tools, never a team
//   team         a big build with separate parts (frontend and backend…) and Swarm
//                on, or one the user asked to run in parallel: a Supervisor plans,
//                workers build in parallel, the Supervisor merges and verifies
//
// Pure (no I/O): the caller passes the facts. Every decision carries a short
// reason that is shown to the user and recorded for Akron Tiny to learn from.

// Between the verb and the thing built, a dot directly before a letter ("Next.js", "v2.0") does not end
// the sentence (item 60 rounds on 1.7.52, 5 Dec: "Build a complete Next.js app …" was not a build).
const BUILD_INTENT_RE = /\b(build|create|implement|make|develop|scaffold|refactor|migrate|add|write|port|rewrite)\b(?:[^.?!\n]|\.(?=\w)){0,80}\b(apps?|application|website|site|api|backend|frontend|server|service|components?|modules?|features?|pages?|screens?|endpoints?|database|schema|cli|tool|library|package|tests?|ui|dashboard|game|extension|plugin|platform|portal|marketplace|saas|store|system)\b/i;
const EXPLICIT_TEAM_RE = /\b(swarm|in parallel|parallel (?:agents?|workers?|tasks?)|team of (?:\w+ )?(?:agents?|workers?)|multi[- ]agent|sub-?agents?)\b/i;
// A team named outright ("a team of two workers, in parallel"): its order words ("one file at a
// time", "after each file") are each worker's own steps, not a reason for one agent (item 81
// round 10, 4 Dec 08:13: that request went to one agent).
const NAMED_TEAM_RE = /\b(?:team of (?:\w+ )?(?:agents?|workers?)|(?:agents?|workers?),? in parallel|in parallel,? (?:\w+ )?(?:agents?|workers?)|parallel (?:agents?|workers?))\b/i;
const FIX_RE = /\b(?:fix|fixes|fixing|bugs?|debug(?:ging)?|fails?|failing|broken|crash(?:es|ing)?|regression)\b/i;
const SEQUENTIAL_RE = /\b(one (?:at a time|by one|after (?:the )?other|after another)|in (?:that |this )?order|in sequence|sequentially|after each)\b/i;
// Owner, 2 Dec 19:35 ("I am making a complex project, why was it not using Swarm and a
// supervisor to divide the work?"): with Swarm on, a build the user calls complex, full,
// complete, multi-page, full-stack or production-ready goes to a Supervisor, who splits
// it into the fewest parts. A single page, a few named files or a fix stays with one coder.
const SCALE_RE = /\b(complex|full[- ]stack|full[- ]featured|full[- ]scale|(?:with )?full content|complete (?:app|application|website|site|platform|system|product)|entire (?:app|application|website|site|platform|system)|large[- ]scale|large (?:app|application|website|site|project|platform|system)|production[- ](?:ready|grade)|multi[- ]page|end[- ]to[- ]end (?:app|application|website|site|platform|system)|enterprise[- ]grade|comprehensive|whole (?:app|application|website|site|platform))\b/i;
const SINGLE_RE = /\b(single[- ]page|one[- ]page|single[- ]file|one file|landing page)\b/i;
// Item 60, second pass (5 Dec): "full" and "complete" are often a few words away from what is
// built ("a full e-commerce website", "a complete online booking platform", "a complex project"),
// and some products are not in BUILD_INTENT_RE's list (a blog, a CRM, a project). SCALE_RE above
// stays as it was; these two only widen the team rule (Swarm on, a build, no single page, no fix).
const PRODUCT = '(?:apps?|application|web ?app|website|site|platform|system|product|store|shop|webshop|project|game|saas|crm|erp|portal|marketplace|network|dashboard|blog|clone|mvp|monorepo|e-?commerce)';
// "a full …", "a complete …": the size of a new thing; "the whole project" is only scope ("write tests
// for the whole project" is not a team job), so these need "a"/"an" in front.
// Words between the size and the product may be names with dots or signs ("a complete Next.js app",
// "a complete Django + React platform"; item 60 rounds on 1.7.52, 5 Dec).
const NEAR_WORDS = `(?:\\s+(?!(?:for|of|in|to|on|with|the|my|our|your|this|that|and)\\b)[\\w'.+#-]+){0,3}?`;
const SCALE_NEAR_RE = new RegExp(`\\b(?:a|an)\\s+(?:full|complete|fully[- ](?:featured|functional|working)|large|big|end[- ]to[- ]end)\\b${NEAR_WORDS}\\s+${PRODUCT}\\b`, 'i');
const PRODUCT_BUILD_RE = new RegExp(`\\b(?:build|building|create|creating|make|making|develop|developing|scaffold|implement|write|code|generate|set up|setting up|put together|spin up|bootstrap|assemble|ship)\\b(?:[^.?!\\n]|\\.(?=\\w)){0,80}\\b${PRODUCT}\\b`, 'i');
// "I want a full e-commerce website", "we need a complete booking system", "I'd like a complex
// project": a build asked for with no build verb (item 60 rounds on 1.7.52, 5 Dec: these went to one
// model, "I need a complete booking system" even to a fast one). The size word must name the product
// right after want/need, so "we need a full report on the complete website traffic" is not a build.
const WANT_SCALE_RE = new RegExp(`\\b(?:i|we)(?:'d|\\s+would)?\\s+(?:really\\s+|also\\s+)?(?:want|need|like)\\s+(?:to\\s+(?:have|get)\\s+)?(?:a|an)\\s+(?:full|complete|complex|comprehensive|large(?:[- ]scale)?|big|fully[- ](?:featured|functional|working)|full[- ](?:stack|featured|scale)|end[- ]to[- ]end|production[- ](?:ready|grade)|multi[- ]page|enterprise[- ]grade)\\b${NEAR_WORDS}\\s+${PRODUCT}\\b`, 'i');

// A question about how to build something is not an order to build it: "How do I build a full-stack app
// with Next.js?" is answered by one model (item 60 rounds on 1.7.52, 5 Dec).
const HOW_TO_RE = /^\s*(?:(?:so|and|but|ok(?:ay)?),?\s+)?(?:how\s+(?:do|does|can|could|should|would|to|hard|long|much)\b|what(?:'s|\s+is|\s+are|\s+would)?\s+(?:the\s+)?(?:best|right|easiest|fastest|simplest)\s+way\b|is\s+it\s+(?:possible|hard|easy)\b|explain\s+how\b|why\b)/i;
// A library's name is not a file of the project ("Three.js", "Next.js"); swarm.isSmallTeamGoal uses it too.
const LIBRARY_FILE_RE = /^(?:three|node|vue|next|nuxt|react|angular|express|d3|chart|p5|anime|moment|alpine|ember|backbone|svelte|solid|deno|bun|nest|electron|socket\.io)\.js$/i;

// Requests in other languages (de, es, fr, pl, ar, bn, hi, zh): the rules above read only English
// (item 60 rounds, 5 Dec: a Polish and a German complete-shop build went to a fast model).
const languages = require('./dispatch-languages');

function listParts(t) { return (String(t).match(/(?:^|\n)\s*(?:[-*•]|\d+[.)])\s+\S/g) || []).length; }

// Separate ownership areas (Cursor's delegation rule, docs/teardown/cursor-grok-build
// 02 §2.5: "siblings only for independent backend/frontend ownership areas, unrelated
// services or separate asks; ordinary features are one coherent worker task").
// Tests, docs and the database belong to an area; they are not areas of their own.
const OWNERSHIP_AREAS = [
  /\b(frontend|front-end|dashboard|admin panel|web (?:ui|client|frontend))\b/i,
  /\b(backend|back-end|rest api|graphql|api server|server|endpoints?|(?:express|fastify|koa|nest(?:js)?|django|flask|fastapi|rails|laravel|spring|node(?:\.js)?|go|rust|php)\s+(?:api|app|service)|api\s+(?:with|using|on|in)\s+(?:sqlite|postgres(?:ql)?|mysql|mongo(?:db)?|redis|prisma))\b/i,  // "an Express API with SQLite" (3 Dec)
  /\b(android|ios|mobile app|react native|flutter)\b/i,
  /\b(electron|desktop app|tauri)\b/i,
  /\b(cli|command[- ]line tool)\b/i,
  /\b(dockerfile|docker|deploy(?:ment)? script|kubernetes|terraform|ci\/cd)\b/i,
];
function ownershipAreas(t) { return OWNERSHIP_AREAS.filter((re) => re.test(String(t || ''))).length; }

// Deliverables named in one sentence: "a Room database, a statistics screen with
// charts, Material 3 theming and unit tests" is four pieces of work.
function featureCount(t) {
  const body = String(t || '').replace(/\([^)]*\)/g, ' ');
  return body.split(/,|;|:|\band\b|\bplus\b/i).map((x) => x.trim()).filter((x) => x.split(/\s+/).length >= 2).length;
}

/**
 * facts: { text, score (task-router.scorePromptComplexity), swarmOn, trivial,
 *          smallTeamGoal (swarm.isSmallTeamGoal), planMode }
 * returns { plan, tier, thinking, profile, team, reason }
 */
function decide(facts = {}) {
  const text = String(facts.text || '').trim();
  const score = facts.score || { complexity: 1, role: 'fast' };
  const complexity = Number(score.complexity) || 1;
  const out = (plan, tier, thinking, profile, reason) => ({ plan, tier, thinking, profile, team: plan === 'team', reason });

  if (facts.trivial) return out('chat', 'fast', 'off', 'none', 'small talk: fast model, no tools');
  if (score.reasoning) {
    return out('solo-strong', 'planner', 'high', 'reasoner',
      complexity >= 5 ? 'a proof or open problem: one strong reasoning model, thinking hard; a team would only multiply tokens'
        : 'maths or research reasoning: one strong reasoning model');
  }

  // Words inside a folder or file path ("~/akron-evals/swarm-plan-check") are not a request
  // (found by hand, 2 Dec 19:51: the folder name alone made it "you asked for parallel agents").
  const words = text.replace(/(?:~|\.{1,2})?\/[^\s,;:'"`)]+/g, ' ');
  // null for English: then every rule below is the English one, unchanged.
  const intl = languages.read(words);
  const build = BUILD_INTENT_RE.test(text) || WANT_SCALE_RE.test(words) || Boolean(intl && intl.build);
  const askedForTeam = EXPLICIT_TEAM_RE.test(words);
  if (facts.swarmOn && !facts.planMode && NAMED_TEAM_RE.test(words)) return out('team', 'planner', 'high', 'coder', 'you asked for parallel agents');
  if (facts.swarmOn && !facts.planMode && !SEQUENTIAL_RE.test(text)) {
    if (askedForTeam) return out('team', 'planner', 'high', 'coder', 'you asked for parallel agents');
    // One artefact in one to three named files (a single page: index.html,
    // style.css, main.js) stays with one coder however long the description:
    // workers would all edit the same files (the 1,300-character Orbital brief
    // went to a team on 2 Dec 2026).
    const namedFiles = new Set((text.match(/\b[\w-]+\.(?:html?|css|scss|js|mjs|jsx|ts|tsx|py|go|rs|java|kt|swift|rb|php|json|md|sql|sh)\b/gi) || [])
      .filter((x) => !LIBRARY_FILE_RE.test(x)).map((x) => x.toLowerCase()));
    const fewFiles = namedFiles.size >= 1 && namedFiles.size <= 3;
    const scaleBuild = ((build || PRODUCT_BUILD_RE.test(words)) && (SCALE_RE.test(words) || SCALE_NEAR_RE.test(words)))
      || Boolean(intl && intl.scale);
    const intlOneJob = Boolean(intl && (intl.howTo || intl.single || intl.fix));
    if (scaleBuild && !HOW_TO_RE.test(words) && !SINGLE_RE.test(words) && !intlOneJob && !fewFiles && !facts.smallTeamGoal && !FIX_RE.test(words)) {
      return out('team', 'planner', 'high', 'coder', 'a complex build with Swarm on: a Supervisor splits it into parts and workers build them in parallel');
    }
    const big = complexity >= 4 && build && !facts.smallTeamGoal && !fewFiles
      && (listParts(text) >= 3 || featureCount(text) >= 5 || (text.length >= 280 && featureCount(text) >= 3));
    // A fix in existing code is one investigation, however many conditions the
    // request spells out: the real-eval bug fix "the tests fail … find the bug
    // and fix it …, make sure free slots … are offered, and run the tests" went
    // to a Supervisor and two workers (84 s, 710K tokens; one coder: 23 s, 139K).
    if (big && FIX_RE.test(text) && listParts(text) < 3) {
      return out('solo', 'coder', 'medium', 'coder', 'a fix in existing code: one coding model (a team would only multiply tokens)');
    }
    // One app, however big, is one coherent job: workers in one codebase wait on each
    // other's names and files, and the team adds a plan, a board and a merge on top.
    // A team only for separate areas (frontend and backend, an app and its API, a CLI
    // and a service) or a list of 3+ parts the user wrote.
    if (big && ownershipAreas(text) < 2 && listParts(text) < 3) {
      return out('solo', 'coder', 'medium', 'coder', 'one app, one coherent job: one coding model (a team only for separate parts such as frontend and backend)');
    }
    if (big) return out('team', 'planner', 'high', 'coder', 'separate parts of a large build: a Supervisor plans, workers build in parallel');
  }
  if (complexity >= 4) return out('solo', 'coder', 'medium', 'coder', build ? 'a focused build: one coding model' : 'a demanding task: one strong model');
  // Another language: a build, or anything that may be work, gets one coding model at least
  // (`floor`: Akron Tiny may not move it to a fast model either). A short greeting or question
  // in any language may still use a fast model.
  if (intl && (intl.build || intl.request)) {
    return { ...out('solo', 'coder', 'medium', 'coder', intl.build ? 'a focused build: one coding model'
      : 'a request in another language that the rules cannot read fully: one coding model, never a fast one'), floor: 'coder' };
  }
  if (complexity <= 1 && !build && text.length < 200) return out('solo-small', 'fast', 'low', 'coder', 'a short, simple request: a fast model');
  return out('solo', 'coder', 'medium', 'coder', 'ordinary coding or questions: one coding model');
}

/**
 * Item 60: a model with tools (an API key, Auto's pick) decides for itself whether to call Swarm,
 * and Swarm mode's general rule says "one app, however big, is one coherent job". When the
 * dispatcher chose a team, that model is told so plainly, or it builds the complex job alone
 * (owner, 2 Dec 19:35: "why was it not using Swarm and a supervisor to divide the work?").
 */
function teamDirective(d) {
  if (!d || d.plan !== 'team') return '';
  return `Akron's dispatcher chose a Supervisor and a team for THIS request (${String(d.reason || 'a large build').replace(/[\r\n]+/g, ' ')}). Call \`Swarm\` {"goal": "<the whole request>"} as your first action, after at most one quick directory check; do not build it alone.`;
}

/** One line for the chat: what the dispatcher chose and why. */
function describe(d) {
  if (!d) return '';
  const who = { chat: 'Quick reply', 'solo-small': 'One fast model', solo: 'One coding model', 'solo-strong': 'One strong reasoning model', team: 'A Supervisor and a team' }[d.plan] || d.plan;
  // Reasons that already name who does the work are not prefixed again
  // ("One coding model: ordinary coding or questions: one coding model.").
  // (item 60 rounds on 1.7.52: "One coding model: a demanding task: one strong model." and
  // "One strong reasoning model, high thinking: a proof …: one strong reasoning model, thinking hard" still did.)
  const reason = String(d.reason || '').replace(/:\s*(?:(?:a|one)\s+)?(?:coding|fast|small|strong(?:\s+reasoning)?)\s+model\b/i, '');
  return `${who}${d.thinking && d.thinking !== 'off' && d.thinking !== 'medium' ? `, ${d.thinking} thinking` : ''}: ${reason}.`;
}

module.exports = { decide, describe, teamDirective, featureCount, ownershipAreas, BUILD_INTENT_RE, EXPLICIT_TEAM_RE, SEQUENTIAL_RE, FIX_RE, SCALE_RE, SCALE_NEAR_RE, PRODUCT_BUILD_RE, WANT_SCALE_RE, SINGLE_RE, LIBRARY_FILE_RE, HOW_TO_RE };
