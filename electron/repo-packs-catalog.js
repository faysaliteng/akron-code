'use strict';
// Featured repo packs — the marketplace row in Customizations → Marketplace.
//
// Every count below was read from the repo's own files (shallow clone,
// 2026-11-29) with repo-packs.inspectRepo(); the UI shows the live counts from
// the per-pack manifest once a pack is installed. Descriptions paraphrase each
// README. Licenses are the repo's LICENSE file (or its README/plugin.json when
// the repo ships no LICENSE file).
//
// kind:
//   pack      one-click install of every surface the repo has (skills, agents,
//             commands; MCP + rules listed, opt-in only)
//   workflow  nothing is installed or executed: Akron offers a template that
//             runs the repo's loop in a folder the user picks

const FEATURED_PACKS = [
  {
    id: 'security-audit-skill',
    name: 'Cloudflare Security Audit',
    url: 'https://github.com/cloudflare/security-audit-skill',
    license: 'MIT',
    kind: 'pack',
    description: 'Source-first security audit: reconnaissance, coverage-led isolated hunters, fresh-context verifiers that try to disprove each candidate, and a verified report.',
    adds: { skills: 1 },
    extras: ['Swarm preset "security-audit" (hunters + verifiers + coverage critic)'],
  },
  {
    id: 'everything-claude-code',
    name: 'Everything Claude Code (ECC)',
    url: 'https://github.com/affaan-m/everything-claude-code',
    license: 'MIT',
    kind: 'pack',
    description: 'Agent-harness toolkit for engineering teams: agents, skills, commands, rules and MCP conventions.',
    adds: { skills: 328, agents: 72, commands: 99, mcp: 1, rules: 2 },
    notes: ['Hooks are listed but never installed (they run repo code).'],
  },
  {
    id: 'agency-agents',
    name: 'The Agency (agency-agents)',
    url: 'https://github.com/msitarzewski/agency-agents',
    license: 'MIT',
    kind: 'pack',
    description: 'A full roster of specialist agents (engineering, design, marketing, sales, security, game dev and more), each with its own persona and process.',
    adds: { agents: 283 },
  },
  {
    id: 'skillz',
    name: 'Skillz (OKHP3)',
    url: 'https://github.com/OKHP3/skillz',
    license: 'MIT',
    kind: 'pack',
    description: 'A large, built-in-public catalog of portable Agent Skills converted from GPTs and mega-prompts; maturity varies per family.',
    adds: { skills: 367, rules: 2 },
  },
  {
    id: 'cli-anything',
    name: 'CLI-Anything',
    url: 'https://github.com/HKUDS/CLI-Anything',
    license: 'Apache-2.0',
    kind: 'pack',
    description: 'Agent-facing CLIs for desktop software (GIMP, Blender, LibreOffice, OBS…) plus the commands that generate new harnesses.',
    adds: { skills: 70, commands: 5 },
    notes: ['Each skill drives a cli-anything-<app> package you install yourself; Akron installs only the skill text.'],
  },
  {
    id: 'mattpocock-skills',
    name: 'Matt Pocock skills',
    url: 'https://github.com/mattpocock/skills',
    license: 'MIT',
    kind: 'pack',
    description: 'Skills for real engineering: grilling, spec and ticket flows, TDD, code review, domain modelling.',
    adds: { skills: 27, rules: 1 },
  },
  {
    id: 'impeccable',
    name: 'Impeccable',
    url: 'https://github.com/pbakaus/impeccable',
    license: 'Apache-2.0',
    kind: 'pack',
    description: 'Design vocabulary for coding agents: steer with polish/bolder, review with critique/audit, catch AI slop before it ships.',
    adds: { skills: 1, agents: 5, rules: 2 },
    notes: ['Hooks are listed but never installed.'],
  },
  {
    id: 'hallmark',
    name: 'Hallmark',
    url: 'https://github.com/nutlope/hallmark',
    license: 'MIT',
    kind: 'pack',
    description: 'A design skill that refuses to look AI-generated: fifty themes, redesign and audit by name.',
    adds: { skills: 1, rules: 1 },
  },
  {
    id: 'anatomy',
    name: 'Anatomy',
    url: 'https://github.com/wheresryan22/anatomy',
    license: 'MIT',
    kind: 'pack',
    description: 'Crafted, interactive isometric SVG figures that explain a technical idea as a physical machine.',
    adds: { skills: 1 },
  },
  {
    id: 'graphify',
    name: 'Graphify',
    url: 'https://github.com/Graphify-Labs/graphify',
    license: 'Apache-2.0 (plus LICENSE-MIT)',
    kind: 'pack',
    description: 'Turn a folder of code, docs, papers or media into a queryable knowledge graph with local MCP tools.',
    adds: { skills: 1, mcp: 1, rules: 1 },
    notes: ['Its MCP server (uvx graphify-mcp) is listed, off until you enable it.', 'Hooks are listed but never installed.'],
  },
  {
    id: 'ponytail',
    name: 'Ponytail',
    url: 'https://github.com/dietrichgebert/ponytail',
    license: 'MIT',
    kind: 'pack',
    description: 'Lazy-senior-dev mode: the simplest solution that works, YAGNI, stdlib first, no unrequested abstractions.',
    adds: { skills: 6, rules: 1 },
    notes: ['Hooks are listed but never installed.'],
  },
  {
    id: 'andrej-karpathy-skills',
    name: 'Karpathy guidelines',
    url: 'https://github.com/multica-ai/andrej-karpathy-skills',
    license: 'MIT (README / plugin.json; no LICENSE file)',
    kind: 'pack',
    description: 'Coding-behaviour guidelines derived from Andrej Karpathy\'s notes on LLM coding pitfalls, as a skill plus an optional CLAUDE.md.',
    adds: { skills: 1, rules: 1 },
  },
  {
    id: 'day-trader-skill',
    name: 'Day Trader skills',
    url: 'https://github.com/jakeschincariol/day-trader-skill',
    license: 'MIT',
    kind: 'pack',
    description: 'Market scanning, news, entry/exit timing, risk budgets and replay over free public data.',
    adds: { skills: 10 },
    excludeSkills: ['trader-broker'],
    notes: ['Skills only. The order-executor skill (trader-broker) is not installed: Akron never places trades.'],
  },
  {
    id: 'omniroute',
    name: 'OmniRoute',
    url: 'https://github.com/cheaper-inference/OmniRoute',
    license: 'MIT',
    kind: 'pack',
    description: 'Self-hosted unified AI router; its skills operate an OmniRoute instance. Free-tier provider metadata is merged into Akron\'s free-model catalog.',
    adds: { skills: 46, rules: 2 },
    gateway: { baseURL: 'http://localhost:20128/v1', note: 'Optional: point the router at a local OmniRoute you run yourself.' },
  },
  {
    id: 'autoresearch',
    name: 'autoresearch',
    url: 'https://github.com/karpathy/autoresearch',
    license: 'MIT (README; no LICENSE file)',
    kind: 'workflow',
    description: 'An agent edits train.py, trains for five minutes, compares val_bpb and keeps or discards the change, in a loop.',
    adds: {},
    workflow: { preset: 'autoresearch', entry: 'program.md' },
    notes: ['Workflow template: adds a manual-run automation for a folder you choose. Nothing is cloned or run on install.'],
  },
  {
    id: 'nanochat',
    name: 'nanochat',
    url: 'https://github.com/karpathy/nanochat',
    license: 'MIT',
    kind: 'workflow',
    description: 'The simplest full-stack LLM training harness (tokenizer → pretrain → finetune → eval → chat); a project the autoresearch template can drive.',
    adds: { skills: 1 },
    workflow: { preset: 'autoresearch', entry: 'program.md', drivenBy: 'autoresearch' },
    notes: ['Workflow template: point the autoresearch loop at your nanochat checkout. Nothing is run on install.'],
  },
];

const BY_ID = new Map(FEATURED_PACKS.map((p) => [p.id, p]));

module.exports = { FEATURED_PACKS, BY_ID };
