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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skills-r14-'));
const CARD = '4111' + '1111'.repeat(3);

test('names: lowercase "by default" is not a name; capitalised author is', () => {
  const out = ext.scrubPii('Runs by default and followed by the build. Written by Alice Smith. by Alice Smith again');
  assert.ok(out.includes('by default'));
  assert.ok(out.includes('followed by the build'));
  assert.ok(!out.includes('Alice'));
  assert.ok(out.includes('<name>'));
  const stop = ext.scrubPii('By The way, by This approach. The The');
  assert.ok(stop.includes('The The'));
  assert.ok(ext.scrubPii('my name is Bob Jones and Bob Jones works').split('<name>').length === 3);
});

test('card: grouped or near a card word only, never epoch-ms', () => {
  assert.ok(ext.scrubPii(`pay ${CARD.replace(/(.{4})/g, '$1 ').trim()}`).includes('<card_number>'));
  assert.ok(ext.scrubPii(`visa: ${CARD}`).includes('<card_number>'));
  // Luhn-valid 13 digit epoch-ms look-alike
  let ms = '';
  for (let n = 1700000000000; n < 1700000000100; n++) if (ext.luhnOk(String(n))) { ms = String(n); break; }
  assert.ok(ms);
  assert.strictEqual(ext.scrubPii(`ts=${ms}`), `ts=${ms}`);
  assert.ok(ext.scrubPii(`card ${ms}`).includes(ms)); // rehunt16: epoch-ms exclusion wins over a nearby card word
});

test('phone: only formatted or near a phone word; no eating long numbers', () => {
  assert.ok(ext.scrubPii('call +1 555 123 4567 now').includes('<phone>'));
  assert.ok(ext.scrubPii('(555) 123-4567').includes('<phone>'));
  assert.ok(ext.scrubPii('tel: 5551234567').includes('<phone>'));
  assert.strictEqual(ext.scrubPii('build id 5551234567'), 'build id 5551234567');
  assert.strictEqual(ext.scrubPii('number 123456789012345'), 'number 123456789012345');
});

test('ipv4: real quads only, not versions or octets over 255', () => {
  assert.strictEqual(ext.scrubPii('host 10.0.0.1 up'), 'host <ip_address> up');
  assert.strictEqual(ext.scrubPii('v1.2.3.4'), 'v1.2.3.4');
  assert.strictEqual(ext.scrubPii('version 1.2.3.4'), 'version 1.2.3.4');
  assert.strictEqual(ext.scrubPii('999.1.1.1'), '999.1.1.1');
  assert.strictEqual(ext.scrubPii('1.2.3.4.5'), '1.2.3.4.5');
});

test('password: placeholders and types are kept, bare pass is not a keyword', () => {
  assert.ok(!ext.scrubPii('password: hunter22').includes('hunter22'));
  assert.strictEqual(ext.scrubPii('password: string'), 'password: string');
  assert.strictEqual(ext.scrubPii('password = ${DB_PASS}'), 'password = ${DB_PASS}');
  assert.strictEqual(ext.scrubPii('password: <your password>'), 'password: <your password>');
  assert.strictEqual(ext.scrubPii('password: ***'), 'password: ***');
  assert.strictEqual(ext.scrubPii('password: true'), 'password: true');
  assert.strictEqual(ext.scrubPii('password: 1234'), 'password: 1234');
  assert.strictEqual(ext.scrubPii('pass: 4 retries'), 'pass: 4 retries');
});

test('extractLearnedSkill falls back to a plain write when hard links fail', async () => {
  const dir = tmp();
  const orig = fs.linkSync;
  fs.linkSync = () => { const e = new Error('nope'); e.code = 'EPERM'; throw e; };
  try {
    const a = await ext.extractLearnedSkill({ name: 'fat drive', skillsDir: dir, messages: [{ role: 'user', content: 'x' }] });
    assert.strictEqual(a.ok, true);
    assert.ok(fs.existsSync(a.filePath));
    const b = await ext.extractLearnedSkill({ name: 'fat drive', skillsDir: dir, messages: [{ role: 'user', content: 'x' }] });
    assert.strictEqual(b.ok, true);
    assert.notStrictEqual(a.filePath, b.filePath);
    assert.ok(fs.readFileSync(a.filePath, 'utf8').includes('name: fat-drive'));
  } finally { fs.linkSync = orig; }
});

test('extract_skill never overwrites and frontmatter content is validated', () => {
  const dir = tmp();
  const a = learner.extractSkillToDisk({ name: 'my skill', content: 'first', userSkillsDir: dir });
  const b = learner.extractSkillToDisk({ name: 'my skill', content: 'second', userSkillsDir: dir });
  const c = learner.extractSkillToDisk({ name: 'my skill', content: '---\ndescription: d\n---\nbody', userSkillsDir: dir });
  assert.strictEqual(a.slug, 'my-skill');
  assert.strictEqual(b.slug, 'my-skill-2');
  assert.strictEqual(c.slug, 'my-skill-3');
  assert.ok(fs.readFileSync(a.file, 'utf8').includes('first'));
  const txt = fs.readFileSync(c.file, 'utf8');
  assert.match(txt, /^---\nname: my-skill-3\n/);
  const d = learner.extractSkillToDisk({ name: 'x skill', content: '---\nname: other\n---\nbody', userSkillsDir: dir });
  assert.match(fs.readFileSync(d.file, 'utf8'), /name: x-skill\n/);
});

test('memory_add project scope writes the project file even when the user entry dedups', () => {
  const dir = tmp();
  const mem = path.join(dir, 'memory.json');
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj);
  // Hunt 53: entries merge within one scope and project only, so the first note is project-scoped too; its
  // project file is removed, and the deduplicated second add must write it again.
  const first = learner.addStructuredMemory({ content: 'prefer tabs over spaces always', scope: 'project', cwd: proj, memoryFile: mem });
  assert.strictEqual(first.ok, true);
  fs.rmSync(path.join(proj, '.akron', 'MEMORY.md'));
  const second = learner.addStructuredMemory({ content: 'prefer tabs over spaces always', scope: 'project', cwd: proj, memoryFile: mem });
  assert.strictEqual(second.deduplicated, true);
  assert.ok(fs.readFileSync(path.join(proj, '.akron', 'MEMORY.md'), 'utf8').includes('prefer tabs'));
  // unwritable project dir: warning, not silence
  const blocker = path.join(dir, 'file');
  fs.writeFileSync(blocker, 'x');
  const bad = learner.addStructuredMemory({ content: 'another unique fact here', scope: 'project', cwd: blocker, memoryFile: mem });
  assert.ok(bad.warning);
  assert.strictEqual(bad.projectMemoryPath, null);
});

test('compaction cut lands on a UTF-8 boundary and a broken INDEX.md keeps the segment', () => {
  const big = [{ role: 'user', content: '€'.repeat(Math.ceil(archive.SEGMENT_CAP / 3) + 500) }];
  const r = archive.writeSegment({ convId: 'r14cut', messages: big });
  assert.ok(r && r.cut);
  assert.ok(!fs.readFileSync(r.file, 'utf8').includes('�'));
  // index path is a directory: append fails, segment is still returned
  const dir = path.dirname(r.file);
  fs.rmSync(r.index);
  fs.mkdirSync(r.index);
  const r2 = archive.writeSegment({ convId: 'r14cut', messages: [{ role: 'user', content: 'hi' }] });
  assert.ok(r2 && fs.existsSync(r2.file));
  const m = archive.archiveSince({ convId: 'r14cut', messages: [{ role: 'user', content: 'hello' }] });
  assert.ok(m && fs.existsSync(m.file));
  const mark = path.join(dir, 'cli-archived.json');
  assert.strictEqual(JSON.parse(fs.readFileSync(mark, 'utf8')).count, 1);
});
