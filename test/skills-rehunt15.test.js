'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ext = require('../electron/skill-extractor');
const learner = require('../electron/skill-learner');

const VISA = '4111111111111111';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skills-r15-'));

test('ip: server/driver/over/never before an IP no longer count as a version prefix', () => {
  for (const w of ['server', 'driver', 'over', 'never', 'Observer']) {
    assert.strictEqual(ext.scrubPii(`ssh to ${w} 192.168.1.5`), `ssh to ${w} <ip_address>`, w);
  }
  assert.strictEqual(ext.scrubPii('needs v1.2.3.4'), 'needs v1.2.3.4');
  assert.strictEqual(ext.scrubPii('version 1.2.3.4'), 'version 1.2.3.4');
  assert.strictEqual(ext.scrubPii('ver. 1.2.3.4'), 'ver. 1.2.3.4');
});

test('card: embedded valid card followed by a short group is scrubbed, trailing group kept', () => {
  assert.strictEqual(ext.scrubPii(`${VISA} 123`), '<card_number> 123');
  assert.strictEqual(ext.scrubPii('4111 1111 1111 1111 123'), '<card_number> 123');
  assert.strictEqual(ext.scrubPii(`12 ${VISA}`), '12 <card_number>');
  assert.ok(!ext.scrubPii(`pay ${VISA} 99 now`).includes(VISA));
});

test('card: dotted and slashed 4-4-4-4 and 4-6-5 groups', () => {
  assert.strictEqual(ext.scrubPii('4111.1111.1111.1111'), '<card_number>');
  assert.strictEqual(ext.scrubPii('4111/1111/1111/1111'), '<card_number>');
  assert.strictEqual(ext.scrubPii('3782.822463.10005'), '<card_number>');
});

test('card: JCB, Diners, UnionPay unbroken runs', () => {
  for (const n of ['3530111333300000', '36227206271667', '30569309025904', '6200000000000005']) {
    assert.strictEqual(ext.scrubPii(`n ${n}`), 'n <card_number>', n);
  }
});

test('card: versions, dates and non-Luhn dotted groups stay', () => {
  for (const t of ['1.2.3.4', '2026.12.12', '12/12/2026', '4111.1111.1111.1112', 'release 10.11.12.13.14']) {
    assert.ok(!ext.scrubPii(t).includes('<card_number>'), t);
  }
});

test('learner: empty frontmatter is not extended to a later --- in the body', () => {
  const dir = tmp();
  const r = learner.extractSkillToDisk({ name: 'empty fm', content: '---\n---\nbody text\n\n---\nhr above\n', userSkillsDir: dir });
  assert.ok(r.ok);
  const doc = fs.readFileSync(path.join(dir, r.slug || 'empty-fm', 'SKILL.md'), 'utf8');
  assert.ok(/^---\nname: empty-fm\ndescription: .*\n---\nbody text/.test(doc), doc);
  assert.ok(doc.includes('hr above'));
});

test('learner: exclusive write never overwrites a concurrent writer', () => {
  const dir = tmp();
  const target = path.join(dir, 'race-skill', 'SKILL.md');
  const realExists = fs.existsSync;
  let injected = false;
  fs.existsSync = (p) => {
    const res = realExists(p);
    if (!injected && p === target && !res) { // simulate the other writer winning right after the check
      injected = true;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'OTHER WRITER');
    }
    return res;
  };
  let r;
  try { r = learner.extractSkillToDisk({ name: 'race skill', content: 'mine', userSkillsDir: dir }); } finally { fs.existsSync = realExists; }
  assert.ok(injected && r.ok);
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'OTHER WRITER');
  assert.ok(realExists(path.join(dir, 'race-skill-2', 'SKILL.md')));
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'race-skill')), ['SKILL.md']);
});
