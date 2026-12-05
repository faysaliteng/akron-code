'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 60 scripted rounds on the installed 1.7.52 code (5 Dec): with Swarm on, these complex builds went
// to one model ("I need a complete booking system for my clinic" even to a fast one):
// - asked with want / need / would like instead of a build verb;
// - asked with generate, set up, put together, spin up or bootstrap;
// - naming a library with a dot ("a complete Next.js app"): the dot ended the sentence for the build
//   rule, and "Next.js" counted as one of the project's files, so the job looked small.
// A question about how to build something stays with one model.
const test = require('node:test');
const assert = require('node:assert/strict');
const dsp = require('../electron/dispatch');
const tr = require('../electron/task-router');
const sw = require('../electron/swarm');

const decide = (text, swarmOn = true, planMode = false) => dsp.decide({
  text,
  score: tr.scorePromptComplexity(text, [{ role: 'user', content: text }]),
  swarmOn,
  trivial: sw.isTrivialConversationalPrompt(text),
  smallTeamGoal: text.length < 600 && sw.isSmallTeamGoal(text, { maxFiles: 4 }),
  planMode,
});

test('a complex build asked with want / need / would like goes to a Supervisor and a team', () => {
  for (const t of [
    'I want a full e-commerce website for my shop.',
    'I need a complete booking system for my clinic.',
    "I'd like a complete website for my restaurant with online ordering.",
    'I want a complex project for managing my rental flats.',
    'I need a fully working online shop.',
    'We want an end-to-end platform for event ticketing.',
    'We would like a production-ready SaaS for invoices.',
  ]) {
    assert.equal(decide(t).plan, 'team', t);
    assert.match(decide(t).reason, /a complex build with Swarm on/, t);
    const off = decide(t, false).plan;
    assert.ok(off === 'solo' || off === 'solo-strong', `Swarm off: one coding model, never a fast one (${t}: ${off})`);
    assert.notEqual(decide(t, true, true).plan, 'team', `plan mode: ${t}`);
  }
});

test('want / need with no size, or a size that names something else, is not a team job', () => {
  for (const t of [
    'We need a full report on the complete website traffic.',
    'I want a website.',
    'I need the full list of users from the database.',
    'I want a complete answer, not a summary.',
    'We need a big button on the dashboard.',
  ]) {
    assert.notEqual(decide(t).plan, 'team', t);
  }
});

test('generate, set up, put together, spin up and bootstrap are build words for a complex product', () => {
  for (const t of [
    'Generate a complete Next.js app with auth and Stripe payments.',
    'Could you put together a full-stack app for tracking workouts?',
    'Set up a complete monorepo with web, api and mobile apps.',
    'Spin up a full SaaS starter with teams, billing and an admin area.',
    'Bootstrap a complete Django + React platform for a gym.',
  ]) assert.equal(decide(t).plan, 'team', t);
  assert.notEqual(decide('Generate a complete report of the website.').plan, 'team');
  assert.notEqual(decide('Set up the full CI for the project.').plan, 'team');
});

test('a library name with a dot is neither a sentence end nor one of the project\'s files', () => {
  assert.ok(dsp.BUILD_INTENT_RE.test('Build a complete Next.js app'));
  assert.equal(decide('Build a complete Next.js app with a dashboard and user accounts.').plan, 'team');
  assert.equal(decide('Build a full-stack Vue.js and Node.js platform for a library.').plan, 'team');
  assert.equal(sw.isSmallTeamGoal('Build a game with Three.js', { maxFiles: 4 }), false);
  // Real files still make a job small.
  assert.equal(sw.isSmallTeamGoal('Fix the bug in app.js and utils.js', { maxFiles: 4 }), true);
  assert.notEqual(decide('Build a complete game in index.html, style.css and main.js with Three.js').plan, 'team');
});

test('a question about how to build something is answered by one model', () => {
  for (const t of [
    'How do I build a full-stack app with Next.js?',
    "What's the best way to build a complete e-commerce platform?",
    'Is it possible to build a complex project like this in a week?',
    'How long would a production-ready SaaS take to build?',
  ]) assert.notEqual(decide(t).plan, 'team', t);
  // A request phrased as a question is still a request.
  assert.equal(decide('Can you create a fully featured project management platform like Trello?').plan, 'team');
});

test('the plan line names who does the work once (strong and reasoning models too)', () => {
  const line = (t, on = true) => dsp.describe(decide(t, on));
  assert.equal(dsp.describe({ plan: 'solo', thinking: 'medium', reason: 'a demanding task: one strong model' }), 'One coding model: a demanding task.');
  assert.equal(line('Prove that the square root of 2 is irrational.'), 'One strong reasoning model, high thinking: a proof or open problem, thinking hard; a team would only multiply tokens.');
  assert.equal(dsp.describe({ plan: 'solo-strong', thinking: 'high', reason: 'maths or research reasoning: one strong reasoning model' }), 'One strong reasoning model, high thinking: maths or research reasoning.');
  assert.equal(dsp.describe({ plan: 'chat', thinking: 'off', reason: 'small talk: fast model, no tools' }), 'Quick reply: small talk, no tools.');
  for (const t of ['Fix the login bug: the password field accepts empty input.', 'Create index.html, style.css and main.js for a todo list.', 'Explain the architecture of a complete e-commerce platform.', 'Add a dark mode toggle to the settings page.', 'hi']) {
    const l = line(t);
    assert.doesNotMatch(l.slice(l.indexOf(':') + 1), /^\s*[^;(]*\b(?:a|one)\s+(?:\w+\s+){0,2}model\b/i, l);
  }
});
