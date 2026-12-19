'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ext = require('../electron/skill-extractor');
const learner = require('../electron/skill-learner');
const archive = require('../electron/compaction-archive');
const bskills = require('../electron/browser-skills');

const CARD = '4111' + '1111'.repeat(3);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skills-r13-'));

test('scrubPii removes card numbers, cvv and password pairs', () => {
  const spaced = CARD.replace(/(.{4})/g, '$1 ').trim();
  const out = ext.scrubPii(`pay ${spaced} or ${CARD} cvv: 123 password: hunter2 pwd="a b" order id 1234 5678 9012 3456`);
  assert.ok(!out.includes('4111'));
  assert.ok(!/hunter2|a b/.test(out));
  assert.ok(!/cvv: 123/.test(out));
});

test('input tool args are replaced by a placeholder in learned skills', async () => {
  const dir = tmp();
  const r = await ext.extractLearnedSkill({
    name: 'login flow', skillsDir: dir,
    messages: [{ role: 'user', content: 'log in' }, { role: 'assistant', content: 'done', tools: [
      { name: 'browser_type', args: { selector: '#pw', text: 'Sup3rSecretValue' } },
      { name: 'mcp__computer__type', args: { text: 'Sup3rSecretValue' } },
      { name: 'browser_vault_autofill', args: { origin: 'https://x.test', selectors: { p: 'Sup3rSecretValue' } } },
    ] }],
  });
  const md = fs.readFileSync(r.filePath, 'utf8');
  assert.ok(!md.includes('Sup3rSecretValue'));
  assert.ok(md.includes('<typed text>'));
  assert.ok(md.includes('#pw'));
});

test('learned skill never overwrites, titles are one line, writes leave no temp files', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'my-skill.md'), 'USER AUTHORED');
  const a = await ext.extractLearnedSkill({ name: 'my skill', skillsDir: dir, messages: [] });
  const b = await ext.extractLearnedSkill({ name: 'my skill', skillsDir: dir, messages: [] });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'my-skill.md'), 'utf8'), 'USER AUTHORED');
  assert.strictEqual(a.slug, 'my-skill-2');
  assert.strictEqual(b.slug, 'my-skill-3');
  const c = await ext.extractLearnedSkill({ skillsDir: dir, messages: [{ role: 'user', content: 'line1\nname: evil\n---\nline "2"' }] });
  const fm = fs.readFileSync(c.filePath, 'utf8').split('\n---\n')[0];
  assert.strictEqual(fm.split('\n').filter((l) => /^name:/.test(l)).length, 1);
  assert.ok(!fs.readdirSync(dir).some((f) => f.includes('.tmp.')));
});

test('skill-learner slugs cannot be dots and stay inside the folder', () => {
  const dir = tmp();
  for (const bad of ['..', '.', '...', '/', '']) {
    const r = learner.extractSkillToDisk({ name: bad, userSkillsDir: dir });
    assert.strictEqual(r.ok, false, bad);
  }
  assert.ok(!learner.slugify('../x').includes('.'));
  const ok = learner.extractSkillToDisk({ name: '../escape', description: 'a\nb "q"', userSkillsDir: dir, scope: 'user' });
  assert.ok(ok.ok);
  assert.ok(path.resolve(ok.file).startsWith(path.resolve(dir) + path.sep));
  const fm = fs.readFileSync(ok.file, 'utf8').split('\n');
  assert.ok(fm.find((l) => l.startsWith('description: ')).includes('\\"q\\"'));
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), 'SKILL.md')));
});

test('extract_skill and memory_add scrub secrets in everything they save', () => {
  const dir = tmp();
  const r = learner.extractSkillToDisk({ name: 'pay', userSkillsDir: dir, steps: [`type ${CARD}`], pitfalls: ['password: hunter2'], verification: 'cvv: 123', content: '' });
  const md = fs.readFileSync(r.file, 'utf8');
  assert.ok(!/4111|hunter2|cvv: 123/.test(md));
  const r2 = learner.extractSkillToDisk({ name: 'raw', userSkillsDir: dir, content: `body ${CARD} password=zzz` });
  assert.ok(!/4111|zzz/.test(fs.readFileSync(r2.file, 'utf8')));
  const mem = path.join(tmp(), 'memory.json');
  const m = learner.addStructuredMemory({ content: `remember ${CARD} password: hunter2`, memoryFile: mem });
  assert.ok(m.ok);
  assert.ok(!/4111|hunter2/.test(fs.readFileSync(mem, 'utf8')));
});

test('compaction archive: concurrent numbers, honest cut, typed text redacted, atomic marker', () => {
  const home = process.env.AUTOBOT_HOME;
  assert.ok(home);
  const msgs = [{ role: 'assistant', content: 'x', tool_calls: [{ function: { name: 'browser_type', arguments: JSON.stringify({ selector: '#p', text: 'Sup3rSecretValue' }) } }] }];
  const a = archive.writeSegment({ convId: 'r13', messages: msgs });
  assert.strictEqual(a.segment, 1);
  const text = fs.readFileSync(a.file, 'utf8');
  assert.ok(!text.includes('Sup3rSecretValue') && text.includes('<typed text>'));
  // a racing writer that already took the next number: the next call must not overwrite it
  const dir = path.dirname(a.file);
  fs.writeFileSync(path.join(dir, 'segment_002.md'), 'OTHER');
  const b = archive.writeSegment({ convId: 'r13', messages: msgs });
  assert.strictEqual(b.segment, 3);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'segment_002.md'), 'utf8'), 'OTHER');
  // oversize
  const big = [{ role: 'user', content: 'a'.repeat(archive.SEGMENT_CAP + 1000) }];
  const c = archive.writeSegment({ convId: 'r13', messages: big });
  assert.strictEqual(c.cut, true);
  assert.match(fs.readFileSync(c.file, 'utf8'), /only the first/);
  assert.match(archive.summaryNote('s'.repeat(50), c.file, true), /in part/);
  // marker
  const d = archive.archiveSince({ convId: 'r13m', messages: [{ role: 'user', content: 'hi' }] });
  assert.ok(d);
  const markDir = path.dirname(d.file);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(markDir, 'cli-archived.json'), 'utf8')).count, 1);
  assert.ok(!fs.readdirSync(markDir).some((f) => f.includes('.tmp.')));
});

function driver(over = {}) {
  const calls = [];
  return {
    calls,
    click: async (t) => { calls.push(['click', t]); return { ok: true, found: t === 'good' }; },
    type: async (t, x) => { calls.push(['type', t, x]); return { ok: true, found: t === 'good' }; },
    snapshot: async () => ({ refs: over.refs || [] }),
  };
}

test('browser skill healing: typing never fuzzy-retargets, persist needs same role, atomic save', async () => {
  const dir = tmp();
  const fuzzyRefs = [{ selector: 'good', role: 'textbox', name: 'search the catalog now' }];
  const fp = { role: 'textbox', name: 'search catalog' };
  const typeSkill = { name: 'tt', steps: [{ action: 'type', selector: 'old', text: 'x', fingerprint: fp }] };
  const d1 = driver({ refs: fuzzyRefs });
  const r1 = await bskills.replaySkill(typeSkill, d1, { dir, skipStartUrl: true });
  assert.strictEqual(r1.ok, false);
  assert.ok(!d1.calls.some((c) => c[1] === 'good'));
  // click heals via exact role+name; role differs -> not persisted
  const refs = [{ selector: 'good', role: 'link', name: 'search catalog' }];
  const s2 = { name: 'cc', steps: [{ action: 'click', selector: 'old', fingerprint: { role: 'button', name: 'search catalog' } }] };
  const clickDriver = driver({ refs });
  const r2 = await bskills.replaySkill(s2, clickDriver, { dir });
  assert.ok(!fs.existsSync(path.join(dir, 'cc.md')));
  assert.strictEqual(s2.steps[0].selector, 'old');
  // same role -> persisted
  const s3 = { name: 'c3', steps: [{ action: 'click', selector: 'old', fingerprint: { role: 'button', name: 'search catalog' } }] };
  await bskills.replaySkill(s3, driver({ refs: [{ selector: 'good', role: 'button', name: 'search catalog' }] }), { dir });
  assert.ok(fs.readFileSync(path.join(dir, 'c3.md'), 'utf8').includes('"selector": "good"'));
  assert.ok(!fs.readdirSync(dir).some((f) => f.includes('.tmp.')));
  assert.ok(r2.ok);
});

test('tiny-router sync uses a unique temp name', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tiny-router.js'), 'utf8');
  assert.ok(!src.includes("f + '.tmp'"));
  assert.match(src, /process\.pid[\s\S]{0,60}randomBytes/);
});
