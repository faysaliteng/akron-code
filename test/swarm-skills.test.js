'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core('swarm-routing'); if (why) { require('node:test').test('swarm-skills (private part)', { skip: why }, () => {}); return; } } // item 79b: skipped in the public copy
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ss = require('../electron/swarm-skills');

// A catalog shaped like the 16 featured packs once installed.
const CATALOG = {
  skills: [
    { name: 'impeccable', description: 'Design critique, audit and polish for frontend UI; removes AI slop.' },
    { name: 'hallmark', description: 'Anti-slop visual design system rules for interfaces.' },
    { name: 'security-audit', description: 'Source-first security audit: recon, isolated hunters, verifiers.' },
    { name: 'graphify', description: 'Build a tree-sitter code graph of a repository.' },
    { name: 'mattpocock-typescript', description: 'TypeScript architecture and type design advice.' },
    { name: 'ponytail', description: 'Token-lean output style for long analyses.' },
    { name: 'cli-anything', description: 'Wrap any app in a generated CLI and validate it.' },
    { name: 'anatomy', description: 'System diagrams and architecture anatomy docs.' },
    { name: 'karpathy-claude-md', description: 'CLAUDE.md rules for careful coding and research.' },
    { name: 'trader-research', description: 'Market research for trading ideas (no orders).' },
    { name: 'trader-broker', description: 'Places trades with a broker.' },
    { name: 'pdf-tools', description: 'Fill and merge PDF forms.' },
    { name: 'slack-gif', description: 'Make animated GIFs for Slack.' },
  ],
  personas: [
    { name: 'frontend-developer', description: 'Frontend designer and developer for UI.', tools: ['Read', 'Write', 'Edit', 'Glob'], body: 'You build accessible, polished UI.' },
    { name: 'security-auditor', description: 'Security hunter: finds vulnerabilities.', tools: ['Read', 'Grep', 'Glob', 'Bash'], body: 'Hunt for vulnerabilities in your slice only.' },
    { name: 'backend-architect', description: 'Architecture and module boundaries.', tools: null, body: 'Design clean boundaries.' },
    { name: 'technical-writer', description: 'Docs and diagrams.', tools: ['Read', 'Write'], body: 'Write clear docs.' },
    { name: 'sales-closer', description: 'Closes deals.', tools: null, body: 'Sell.' },
  ],
};
const names = (a) => a.skills.map((s) => s.name);

test('UI subtask gets impeccable + hallmark and the frontend persona, nothing else', () => {
  const a = ss.assignForTask({ title: 'Redesign dashboard UI', prompt: 'Polish the frontend layout and components; remove AI slop, check accessibility.' }, CATALOG);
  assert.deepEqual(names(a).sort(), ['hallmark', 'impeccable']);
  assert.equal(a.persona.name, 'frontend-developer');
  assert.ok(a.domains.includes('ui'));
});

test('security subtask gets the security-audit skill and the hunter persona with scoped tools', () => {
  const a = ss.assignForTask({ title: 'Audit API auth', prompt: 'Audit the backend API endpoints for security vulnerabilities: auth bypass, injection, secrets.' }, CATALOG);
  assert.equal(names(a)[0], 'security-audit');
  assert.equal(a.persona.name, 'security-auditor');
  const brief = ss.briefFor(a, () => 'SKILL BODY');
  assert.deepEqual(brief.toolScope, ['Read', 'Grep', 'Glob', 'Bash']);
  assert.equal(brief.toolScopeApplies, true, 'the list can still run commands');
  // A read-only persona never narrows a subtask that must write files…
  const docs = ss.briefFor(ss.assignForTask({ title: 'Docs', prompt: 'Write the README documentation' }, { skills: [], personas: [{ name: 'technical-writer', description: 'docs', tools: ['Read', 'Grep'], body: 'x' }] }));
  assert.equal(docs.toolScopeApplies, false);
  // …but does narrow a read-only one (a verifier).
  const ver = ss.briefFor(ss.assignForTask({ title: 'Verify', prompt: 'Security audit verifier: disprove the finding', isolation: 'readonly' }, { skills: [], personas: [{ name: 'security-verifier', description: 'security', tools: ['Read', 'Grep'], body: 'x' }] }));
  assert.equal(ver.toolScopeApplies, true);
  assert.match(brief.text, /## Skill: security-audit[\s\S]*SKILL BODY/);
  assert.match(brief.text, /## Your role: security-auditor/);
});

test('architecture / graph subtask gets graphify and the TypeScript skill', () => {
  const a = ss.assignForTask({ title: 'Code graph', prompt: 'Build a dependency graph of the codebase architecture and propose TypeScript module boundaries.' }, CATALOG);
  assert.ok(names(a).includes('graphify'));
  assert.ok(names(a).some((n) => n.includes('typescript') || n === 'ponytail'));
  assert.equal(a.persona.name, 'backend-architect');
});

test('CLI subtask gets cli-anything; docs subtask gets anatomy', () => {
  assert.equal(names(ss.assignForTask({ title: 'CLI wrapper', prompt: 'Generate a command-line wrapper for the admin tasks.' }, CATALOG))[0], 'cli-anything');
  const d = ss.assignForTask({ title: 'System diagram', prompt: 'Write the documentation and a system diagram.' }, CATALOG);
  assert.ok(names(d).includes('anatomy'));
  assert.equal(d.persona.name, 'technical-writer');
});

test('trading research never gets the broker skill; unrelated skills are never attached', () => {
  const t = ss.assignForTask({ title: 'Market research', prompt: 'Research trading strategies and backtest ideas for a stock portfolio.' }, CATALOG);
  assert.ok(!names(t).includes('trader-broker'));
  assert.ok(names(t).includes('trader-research'));
  for (const task of [
    { title: 'UI', prompt: 'Redesign the frontend UI' },
    { title: 'Security', prompt: 'Security audit of auth' },
    { title: 'Tests', prompt: 'Write vitest tests' },
  ]) {
    const a = ss.assignForTask(task, CATALOG);
    assert.ok(!names(a).some((n) => ['pdf-tools', 'slack-gif', 'trader-broker'].includes(n)), task.title + ': ' + names(a));
    assert.ok(!a.persona || a.persona.name !== 'sales-closer');
    assert.ok(a.skills.length <= ss.MAX_SKILLS);
  }
});

test('a subtask that matches nothing gets nothing', () => {
  const a = ss.assignForTask({ title: 'Rename variable', prompt: 'Rename foo to bar in utils.js' }, CATALOG);
  assert.equal(a.skills.length, 0);
  assert.equal(ss.briefFor(a).text, '');
});

test('swarm: each worker prompt carries its own matched skill, and the routing board records it', async () => {
  const swarm = require('../electron/swarm');
  const routing = require('../electron/swarm-routing');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-swsk-'));
  const skillFile = path.join(dir, 'SKILL.md');
  fs.writeFileSync(skillFile, '---\nname: impeccable\n---\nIMPECCABLE RULES');
  const catalog = { skills: [{ ...CATALOG.skills[0], file: skillFile }, { ...CATALOG.skills[2], file: skillFile.replace('SKILL.md', 'SEC.md') }], personas: [] };
  fs.writeFileSync(path.join(dir, 'SEC.md'), 'SECURITY RULES');
  const prompts = {};
  const events = [];
  const runAgent = async (o) => {
    const text = o.messages[o.messages.length - 1].content;
    const m = /YOUR SUBTASK \([^)]*\): (.+)/.exec(text);
    if (m) prompts[m[1].trim()] = text;
    return [{ role: 'assistant', content: m ? 'done ' + m[1] : '{}' }];
  };
  await swarm.swarm('Two things', {
    runAgent, emit: (e) => events.push(e), cwd: dir, critique: false, useMemory: false,
    provider: { baseURL: 'https://mid.example/v1', apiKey: 'k2', model: 'mid-1' },
    orchestrator: { enabled: true, activeIndex: 0, providers: [{ id: 'f', name: 'front', baseURL: 'https://big.example/v1', apiKey: 'k3', model: 'front-1', tier: 'critical', frontier: true }] },
    tasks: [
      { title: 'Polish the UI', prompt: 'Redesign the frontend layout and components' },
      { title: 'Audit auth', prompt: 'Security audit of the API auth endpoints for vulnerabilities' },
    ],
    skillCatalog: catalog,
  }).catch((e) => { throw e; });
  assert.match(prompts['Polish the UI'] || '', /IMPECCABLE RULES/);
  assert.doesNotMatch(prompts['Polish the UI'] || '', /SECURITY RULES/);
  assert.match(prompts['Audit auth'] || '', /SECURITY RULES/);
  assert.doesNotMatch(prompts['Audit auth'] || '', /IMPECCABLE RULES/);
  const assigned = events.filter((e) => e.phase === 'skills-assigned');
  assert.equal(assigned.length, 2);
  assert.ok(assigned.some((e) => e.skills.some((s) => s.name === 'security-audit')));
  void routing;
});

test('checker personas (verifier, critic, reviewer) go only to tasks that check other work', () => {
  const cat = { skills: [], personas: [
    { name: 'security-verifier', description: 'security verifier: disprove findings', body: 'x' },
    { name: 'security-auditor', description: 'security auditor: hunt for vulnerabilities', body: 'x' },
  ] };
  const hunter = ss.assignForTask({ title: 'Security hunter: find injection bugs', prompt: 'Audit the code for security vulnerabilities' }, cat);
  assert.equal(hunter.persona && hunter.persona.name, 'security-auditor');
  const ver = ss.assignForTask({ title: 'Security verifier: disprove the hunter findings', prompt: 'Check every security finding', isolation: 'readonly' }, cat);
  assert.equal(ver.persona && ver.persona.name, 'security-verifier');
  const onlyVerifier = ss.assignForTask({ title: 'Security hunter: find injection bugs' }, { skills: [], personas: [cat.personas[0]] });
  assert.equal(onlyVerifier.persona, null, 'a hunter gets no persona rather than the verifier');
});
