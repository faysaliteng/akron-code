'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner's chat, 3 Dec 15:09: after "/best-of-n apply winner" they asked "is thi ok"; the turn ran as a
// quick, tool-less question (debug log: plan solo-small, quick true, 411-character prompt) and the
// reply said "I can't open the file in this reply". A question about work already in the chat keeps
// its tools; small talk stays a quick reply.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _agentLoop } = require('../electron/llm.js');
const { isFollowUpOnWork } = _agentLoop;

const chat = [{ role: 'system', content: 's' }, { role: 'user', content: 'Add a CHANGELOG.md' }, { role: 'assistant', content: 'Applied candidate c1' }, { role: 'user', content: 'x' }];

test('a question about the work in this chat keeps its tools', () => {
  for (const t of ['is thi ok', 'is this ok?', 'does it work?', 'did that pass?', 'is the fix right?', 'can you check it?', 'Why did it fail?']) {
    assert.equal(isFollowUpOnWork(chat, t), true, t);
  }
});

test('small talk and general questions stay quick', () => {
  for (const t of ['thanks, that is all', 'ok thanks, bye', 'what is a mutex?', 'how do I list hidden files?', 'nice one']) {
    assert.equal(isFollowUpOnWork(chat, t), false, t);
  }
  assert.equal(isFollowUpOnWork(chat.slice(0, 2), 'is this ok?'), false, 'a first message has no earlier work');
});

test('the agent loop uses it for quick and small-talk turns', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /const followUpOnWork = isFollowUpOnWork\(maskedMessages, lastUserFastText\);/);
  assert.match(src, /dispatchPlan\.tiny\.acted\) && !followUpOnWork;/);
  assert.match(src, /&& !followUpOnWork && QUICK_QUESTION_RE\.test\(lastUserFastText\)/);
});
