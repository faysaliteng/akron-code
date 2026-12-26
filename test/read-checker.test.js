'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// One checker for the many paths of one search (sandbox.readChecker) says what single questions say, also while folders,
// links, the policy and the homes change under it. The verdicts themselves: sandbox-verdicts.test.js. Every file is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { H, O, sandbox, at, put, makeHome, POLICIES, policy, PATHS, letter, onSystem } = require('./helpers/made-up-home');

test('the same verdict for every path and policy, with one checker for all of them', () => {
  makeHome(); process.chdir(at('work'));
  const one = sandbox.readChecker(); const wrong = []; let asked = 0;
  for (const system of new Set(['linux', process.platform])) {
    onSystem(system, () => {
      for (const [name, p] of Object.entries(POLICIES)) {
        policy(p);
        const own = sandbox.readChecker();
        for (const [k, f] of Object.entries(PATHS)) { asked++; const want = letter(sandbox.isReadAllowed, f); if (letter(own, f) !== want || letter(one, f) !== want) wrong.push(`${system} ${name} ${k}: ${letter(own, f)}${letter(one, f)}, but ${want}`); }
      }
    });
  }
  policy({});
  assert.deepEqual(wrong, []); assert.ok(asked >= 1400, String(asked));
});

// Things that change between two questions to the SAME checker.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const noLinks = process.platform === 'win32' && 'needs links';

test('what changes between two questions counts at once: folders swapped for links, the policy, the homes', { skip: noLinks }, () => {
  makeHome(); process.chdir(H); policy({});
  const same = sandbox.readChecker();
  const both = (p) => letter(sandbox.isReadAllowed, p) + letter(same, p);
  const swap = (f, target) => { fs.rmSync(at(f), { recursive: true, force: true }); if (target) fs.symlinkSync(target, at(f)); else fs.mkdirSync(at(f), { recursive: true }); };
  const got = []; const step = (what, p) => got.push(`${both(p)} ${what}`);
  swap('live/dir', null); step('a folder', '~/live/dir/id_rsa');
  swap('live/dir', at('.ssh')); step('it is a link to .ssh now', '~/live/dir/id_rsa'); step('its public file', '~/live/dir/id_rsa.pub');
  swap('live/dir', null); step('a folder again', '~/live/dir/id_rsa');
  swap('live/dir', at('live/step')); swap('live/step', null); step('a link to a folder', '~/live/dir/id_rsa');
  swap('live/step', at('.ssh')); step('the end of the chain is .ssh now', '~/live/dir/id_rsa');
  swap('live/step', null);
  policy(POLICIES.deny); step('denied by the new policy', '~/work/deny/x.txt');
  const mine = { sandbox: { enabled: true, filesystem: { denyRead: ['~/live'] } } };
  policy(mine); step('another policy', '~/work/deny/x.txt'); step('its own folder', '~/live/dir/x');
  mine.sandbox.filesystem.denyRead.push('~/work'); step('one more folder in the same list', '~/work/deny/x.txt');
  policy(POLICIES.managed); step('the managed file is there', '~/live/x'); step('its own list', '~/work/a.txt');
  policy({}); step('and gone', '~/live/x');
  swap('live/denied', null); policy({ sandbox: { enabled: true, filesystem: { denyRead: ['~/live/denied'] } } }); step('a denied name', '~/work/open/y.txt');
  swap('live/denied', at('work/open')); step('the denied name is a link there now', '~/work/open/y.txt');
  policy({});
  put('autobot2/secrets.json'); step('no store yet', '~/autobot2/secrets.json');
  process.env.AUTOBOT_HOME = at('autobot2'); step('AUTOBOT_HOME is here now', '~/autobot2/secrets.json'); step('the old store', '~/.autobot/secrets.json');
  process.env.AUTOBOT_HOME = at('.autobot'); step('and back', '~/autobot2/secrets.json');
  put('bob/.ssh/id_rsa'); step('no home yet', at('bob/.ssh/id_rsa'));
  process.env.HOME = at('bob'); process.env.USERPROFILE = at('bob'); step('it is the home now', at('bob/.ssh/id_rsa'));
  process.env.HOME = H; process.env.USERPROFILE = H; step('and back', at('bob/.ssh/id_rsa'));
  assert.deepEqual(got, [
    '.. a folder', 'cc it is a link to .ssh now', '.. its public file', '.. a folder again', '.. a link to a folder', 'cc the end of the chain is .ssh now',
    'dd denied by the new policy', '.. another policy', 'dd its own folder', 'dd one more folder in the same list', 'mm the managed file is there', '.. its own list', '.. and gone', '.. a denied name', 'dd the denied name is a link there now',
    '.. no store yet', 'cc AUTOBOT_HOME is here now', '.. the old store', '.. and back', '.. no home yet', 'cc it is the home now', '.. and back',
  ]);
});

test('what a checker keeps, where the credential files are, it keeps for less than a tenth of a second', { skip: noLinks }, async () => {
  makeHome(); policy({});
  put('dot/aws1/credentials'); put('dot/aws2/credentials');
  fs.rmSync(at('.aws'), { recursive: true, force: true }); fs.symlinkSync(at('dot/aws1'), at('.aws'));
  const one = sandbox.readChecker();
  assert.equal(letter(one, '~/dot/aws1/credentials') + letter(one, '~/dot/aws2/credentials'), 'c.');
  fs.rmSync(at('.aws')); fs.symlinkSync(at('dot/aws2'), at('.aws'));
  assert.equal(letter(sandbox.isReadAllowed, '~/dot/aws2/credentials'), 'c'); // a single question always knows
  assert.equal(letter(sandbox.readChecker(), '~/dot/aws2/credentials'), 'c'); // so does a new search
  assert.equal(letter(one, '~/.aws/credentials'), 'c'); // under its own name it is never readable, not even for that moment
  await wait(60);
  assert.equal(letter(one, '~/dot/aws2/credentials'), 'c');
  put('.autobot/oauth.json'); fs.linkSync(at('.autobot/oauth.json'), at('work/second-name')); // a new file and a new second name
  assert.equal(letter(sandbox.isReadAllowed, at('work/second-name')), 'c');
  assert.equal(letter(one, '~/.autobot/oauth.json'), 'c');
  await wait(60);
  assert.equal(letter(one, at('work/second-name')), 'c');
  fs.rmSync(at('work/second-name')); fs.rmSync(at('.autobot/oauth.json'));
  fs.rmSync(at('.aws')); put('.aws/credentials'); put('.aws/config');
});

test('by chance: a thousand questions while folders and policies change', { skip: noLinks }, () => {
  makeHome(); process.chdir(at('work'));
  let seed = 20261226; const pick = (l) => { seed = (seed * 1103515245 + 12345) % 2147483648; return l[Math.floor(seed / 65536) % l.length]; };
  const targets = [at('.ssh'), at('work'), at('work/deny'), O, at('dot/docker'), at('.autobot'), at('luck/two'), at('none')];
  const paths = [...Object.values(PATHS).filter((p) => typeof p === 'string' && p.length < 400), '~/luck/one/id_rsa', '~/luck/one/x.txt', '~/luck/one/config.json', '~/luck/two/secrets.json', '~/luck/two/deny/x.txt', '~/luck/two/../one/id_rsa'];
  fs.mkdirSync(at('luck'), { recursive: true });
  const one = sandbox.readChecker(); const seen = {};
  for (let i = 0; i < 1000; i++) {
    if (i % 3 === 0) { const f = at(pick(['luck/one', 'luck/two'])); fs.rmSync(f, { recursive: true, force: true }); fs.symlinkSync(pick(targets), f); }
    if (i % 7 === 0) policy(pick(Object.values(POLICIES)));
    const p = i % 2 ? pick(paths.slice(-6)) : pick(paths);
    const want = letter(sandbox.isReadAllowed, p); seen[want] = (seen[want] || 0) + 1;
    assert.equal(letter(one, p), want, `${i}: ${p}`);
  }
  policy({});
  for (const l of ['.', 'c', 'd', 'a', 'm']) assert.ok(seen[l] > 10, `verdict ${l} came ${seen[l]} times`);
});

