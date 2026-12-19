'use strict';
// Shared by the Tiny evaluations. Akron Tiny's fixed test set (electron/tiny-cases.jsonl, 200 hand-labelled requests):
// how often the rule dispatcher, Tiny's example memory, and the two together choose
// the right plan. Reads no user data unless --real is given (then ~/.autobot's turn
// samples join the memory, read only).
//   node scripts/tiny/eval-cases.js [--real] [--list]
const path = require('path');
const fs = require('fs');
const dsp = require('../../electron/dispatch');
const swarm = require('../../electron/swarm');
const router = require('../../electron/task-router');
const mem = require('../../electron/tiny-memory');

const cases = fs.readFileSync(path.join(__dirname, '../../electron/tiny-cases.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const rulesPlan = (text) => dsp.decide({
  text,
  score: router.scorePromptComplexity(text, [{ role: 'user', content: text }]),
  swarmOn: true,
  trivial: swarm.isTrivialConversationalPrompt(text),
  smallTeamGoal: text.length < 600 && swarm.isSmallTeamGoal(text, { maxFiles: 4 }),
  planMode: false,
}).plan;

module.exports = { cases, rulesPlan };
