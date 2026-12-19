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

// Owner, 9 Dec 11:40: "??" after a build that a provider cut off ran as a quick, tool-less
// question ("a short, simple request"); the reply said it had no shell or file access and wrote
// a bash script to paste. A bare nudge later in a chat carries on the work, with its tools,
// planned like the request it continues.
test('a bare nudge later in a chat continues the work with its tools', () => {
  const { requestBeingContinued, isNudge } = _agentLoop;
  const built = [{ role: 'system', content: 's' }, { role: 'user', content: 'Build a team notes app with a REST API and tests' },
    { role: 'assistant', content: 'This reply failed: terminated' }, { role: 'user', content: 'retry' }, { role: 'user', content: '??' }];
  for (const t of ['??', '?', '...', 'and?', 'so?', 'status?', 'retry', 'try again', 'go on', 'Continue', 'keep going', 'done yet?', 'what happened?']) {
    assert.equal(isFollowUpOnWork(built, t), true, t);
    assert.equal(isNudge(t), true, t);
  }
  assert.equal(requestBeingContinued(built, '??'), 'Build a team notes app with a REST API and tests', 'skips earlier nudges');
  assert.equal(requestBeingContinued(built, 'what is a mutex?'), '', 'a real question is planned on its own');
  assert.equal(isFollowUpOnWork(built.slice(0, 2).concat([{ role: 'user', content: '??' }]).slice(0, 2), '??'), false, 'a first message has no work to continue');
  for (const t of ['what is a mutex?', 'thanks, that is all', 'how do I list hidden files?']) assert.equal(isNudge(t), false, t);
});

test('the dispatcher plans a nudge from the request it continues, with no second team', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /const continued = requestBeingContinued\(messages, lastUserFastText\);/);
  assert.match(src, /text: requestText,/);
  assert.match(src, /swarmOn: opts\.swarm === true && !continued,/);
});
