'use strict';
require('./helpers/seal-home');
require('./helpers/private-home'); // its own home: writes memory.json, skills, pack-rules and hook trust files
// Hunt 53 (19 Dec 2026): memory scope and order, dedup, frontmatter block scalars, skill allowed-tools, repo-pack
// scanning (BOM, fences, sizes, rules at enable time), the embedding cache and hook output tails.
// Every path comes from the sealed AUTOBOT_HOME or a mkdtemp folder; never the owner's real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AUTOBOT_DISABLE_USER_HOOKS = '1';
process.env.AKRON_INDEX_WORKER = '0';

const HOME = process.env.AUTOBOT_HOME;
assert.ok(HOME && /akron-test/.test(HOME), 'tests run in a sealed AUTOBOT_HOME (never the owner\'s ~/.autobot)');

const store = require('../electron/store');
const learner = require('../electron/skill-learner');
const commands = require('../electron/commands');
const frontmatter = require('../electron/frontmatter');
const memory = require('../electron/memory');
const packs = require('../electron/repo-packs');
const hooks = require('../electron/hooks');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const ENTRIES_FIXTURE = (projA, projB) => [
  { content: 'legacy note from an old build', ts: 1000 },                                     // no scope: global
  { content: 'user note', scope: 'user', category: 'general', ts: 2000 },
  { content: 'project A uses pnpm', scope: 'project', project: projA, category: 'build-test', ts: 3000 },
  { content: 'project B uses yarn', scope: 'project', project: projB, category: 'build-test', ts: 4000 },
  { content: 'old project note without a key', scope: 'project', category: 'general', ts: 5000 }, // legacy: global
];

// ---- item 1: project-scoped memory stays with its project -----------------------------------------------
test('item 1: memoryAsText shows user + legacy entries everywhere and a project\'s entries only in that project', () => {
  const a = tmp('akron-h53-projA-');
  const b = tmp('akron-h53-projB-');
  const entries = ENTRIES_FIXTURE(store.memoryProjectKey(a), store.memoryProjectKey(b));
  const none = store.memoryAsText({ entries });
  assert.match(none, /legacy note/);
  assert.match(none, /user note/);
  assert.match(none, /old project note without a key/);
  assert.doesNotMatch(none, /pnpm|yarn/, 'no cwd: no project facts at all');
  const inA = store.memoryAsText({ entries, cwd: a });
  assert.match(inA, /pnpm/);
  assert.doesNotMatch(inA, /yarn/, 'project B\'s fact must not reach project A');
  assert.match(inA, /legacy note/);
  const inB = store.memoryAsText({ entries, cwd: path.join(b) });
  assert.match(inB, /yarn/);
  assert.doesNotMatch(inB, /pnpm/);
  // the indices are the positions in memory.json (memory_delete takes them)
  assert.match(inA, /^\[2\] .*pnpm/m);
  assert.equal(store.memoryEntriesFor({ entries, cwd: a }).map((e) => e.index).join(','), '0,1,2,4');
  // the key is stable through a link to the same folder
  const link = path.join(tmp('akron-h53-link-'), 'ln');
  fs.symlinkSync(a, link);
  assert.equal(store.memoryProjectKey(link), store.memoryProjectKey(a));
  assert.equal(store.memoryAsText({ entries: [] }), '(no saved memory)');
});

test('item 1: addStructuredMemory stamps a project-scoped entry with its project key; user entries carry none', () => {
  const proj = tmp('akron-h53-stamp-');
  const file = path.join(tmp('akron-h53-mem-'), 'memory.json');
  learner.addStructuredMemory({ content: 'Run tests with pnpm test', scope: 'project', cwd: proj, memoryFile: file });
  learner.addStructuredMemory({ content: 'The owner prefers short answers', scope: 'user', memoryFile: file });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).entries;
  assert.equal(saved.length, 2);
  assert.equal(saved[0].scope, 'project');
  assert.equal(saved[0].project, store.memoryProjectKey(proj));
  assert.equal(saved[1].scope, 'user');
  assert.equal(saved[1].project, undefined);
  assert.ok(fs.existsSync(path.join(proj, '.akron', 'MEMORY.md')));
});

// ---- item 2: newest first, capped ------------------------------------------------------------------------
test('item 2: memoryAsText lists newest first and caps at maxChars (default 6000), dropping the oldest', () => {
  const entries = [];
  for (let i = 0; i < 300; i++) entries.push({ content: `fact number ${i} ${'x'.repeat(40)}`, scope: 'user', ts: 1_000_000 + i });
  const text = store.memoryAsText({ entries });
  assert.ok(text.length <= store.MEMORY_TEXT_MAX_CHARS + 80, `capped: ${text.length}`);
  const lines = text.split('\n');
  assert.match(lines[0], /fact number 299 /, 'newest first');
  assert.match(lines[0], /^\[299\] /);
  assert.match(lines[lines.length - 1], /older entries not shown/);
  assert.doesNotMatch(text, /fact number 0 /, 'the oldest fall off the cap');
  const small = store.memoryAsText({ entries, maxChars: 500 });
  assert.ok(small.length <= 600);
  assert.match(small.split('\n')[0], /fact number 299 /);
  // a caller's own slice(0, 1200) now keeps the newest facts
  assert.match(text.slice(0, 1200), /fact number 29[0-9] /);
  const all = store.memoryAsText({ entries: entries.slice(0, 5) });
  assert.equal(all.split('\n').length, 5, 'under the cap: every entry, no note');
  assert.match(all.split('\n')[0], /fact number 4 /);
});

// ---- item 3: dedup is order-aware and scope-bound --------------------------------------------------------
test('item 3: "tabs, not spaces" and "spaces, not tabs" are both kept; a true duplicate merges; scopes never merge', () => {
  const file = path.join(tmp('akron-h53-dedup-'), 'memory.json');
  const r1 = learner.addStructuredMemory({ content: 'Use tabs, not spaces, for indentation', category: 'style', memoryFile: file });
  const r2 = learner.addStructuredMemory({ content: 'Use spaces, not tabs, for indentation', category: 'style', memoryFile: file });
  assert.equal(r1.deduplicated, false);
  assert.equal(r2.deduplicated, false, 'opposite rules are different facts');
  let saved = JSON.parse(fs.readFileSync(file, 'utf8')).entries;
  assert.equal(saved.length, 2);
  assert.ok(saved.some((e) => /tabs, not spaces/.test(e.content)) && saved.some((e) => /spaces, not tabs/.test(e.content)));
  // a true duplicate (punctuation and case differ) replaces the first and bumps hits
  const r3 = learner.addStructuredMemory({ content: 'use TABS, not spaces, for indentation.', category: 'style', memoryFile: file });
  assert.equal(r3.deduplicated, true);
  saved = JSON.parse(fs.readFileSync(file, 'utf8')).entries;
  assert.equal(saved.length, 2);
  assert.equal(saved[0].hits, 2);
  // a near-identical rewording in the same order merges; a bag-of-words match with the words reordered does not
  assert.equal(learner.isSameFact('always run the full test suite with npm test before every single commit', 'always run the full test suite with npm test before each single commit'), true);
  assert.equal(learner.isSameFact('deploy the api then the web app', 'deploy the web app then the api'), false);
  assert.ok(learner.orderedSimilarity('use tabs not spaces', 'use spaces not tabs') < 0.9);
  // the same text in another scope is a separate entry, and the existing scope is never overwritten
  const proj = tmp('akron-h53-scope-');
  const r4 = learner.addStructuredMemory({ content: 'Use tabs, not spaces, for indentation', category: 'style', scope: 'project', cwd: proj, memoryFile: file });
  assert.equal(r4.deduplicated, false);
  saved = JSON.parse(fs.readFileSync(file, 'utf8')).entries;
  assert.equal(saved.length, 3);
  assert.equal(saved[0].scope, 'user');
  assert.equal(saved[2].scope, 'project');
  // and within the project scope the duplicate merges without touching the user entry
  const r5 = learner.addStructuredMemory({ content: 'Use tabs, not spaces, for indentation', category: 'style', scope: 'project', cwd: proj, memoryFile: file });
  assert.equal(r5.deduplicated, true);
  saved = JSON.parse(fs.readFileSync(file, 'utf8')).entries;
  assert.equal(saved.length, 3);
  assert.equal(saved[2].project, store.memoryProjectKey(proj));
  assert.equal(saved[0].hits, 2);
});

// ---- item 4: one frontmatter parser, every block-scalar form -------------------------------------------
test('item 4: >, |, >-, |-, >+, |+ and a plain wrapped scalar parse the same in store.js and repo-packs.js', () => {
  const doc = [
    '\uFEFF---',
    'name: block-forms',
    'fold: >',
    '  one',
    '  two',
    'foldstrip: >-',
    '  three',
    '  four',
    'foldkeep: >+',
    '  five',
    '',
    'lit: |',
    '  l1',
    '  l2',
    'litstrip: |-',
    '  l3',
    '  l4',
    'litkeep: |+',
    '  l5',
    '',
    'plain: a plain scalar',
    '  wrapped over',
    '  three lines',
    'quoted: "kept: as is"',
    'tags:',
    '  - alpha',
    '  - "beta"',
    '---',
    'body',
  ].join('\r\n');
  const fm = store.parseSkillFrontmatter(doc);
  assert.equal(fm.name, 'block-forms');
  assert.equal(fm.fold, 'one two');
  assert.equal(fm.foldstrip, 'three four');
  assert.equal(fm.foldkeep, 'five\n\n');
  assert.equal(fm.lit, 'l1\nl2');
  assert.equal(fm.litstrip, 'l3\nl4');
  assert.equal(fm.litkeep, 'l5\n\n');
  assert.equal(fm.plain, 'a plain scalar wrapped over three lines');
  assert.equal(fm.quoted, 'kept: as is');
  assert.deepEqual(fm.tags, ['alpha', 'beta']);
  const rp = packs.frontmatter(doc);
  assert.equal(rp.foldstrip, 'three four');
  assert.equal(rp.litstrip, 'l3\nl4');
  assert.equal(rp.plain, fm.plain);
  assert.equal(rp.tags, 'alpha, beta');
  assert.equal(frontmatter.parseFrontmatter('no frontmatter here'), null);
  assert.equal(frontmatter.parseFrontmatter('---\nname: open\nbody without a fence'), null);
  // the description of a skill written with `>-` is what the skill list shows
  const skillsDir = path.join(tmp('akron-h53-fm-'), '.claude', 'skills', 'folded');
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(skillsDir, 'SKILL.md'), '---\nname: folded\ndescription: >-\n  Folds the\n  description.\n---\n# Folded\n');
  store.invalidateSkillsCache();
  const sk = store.getSkills(path.dirname(path.dirname(path.dirname(skillsDir)))).find((s) => s.name === 'folded');
  assert.ok(sk, 'skill found');
  assert.equal(sk.description, 'Folds the description.');
});

// ---- item 5: allowed-tools of a skill ---------------------------------------------------------------------
test('item 5: parseAllowedTools reads a list, a flow list and a string; loadSkillInfo exposes it and the text says so', () => {
  assert.deepEqual(commands.parseAllowedTools(['Read', 'Grep']), ['Read', 'Grep']);
  assert.deepEqual(commands.parseAllowedTools('[Read, Grep, Bash(git status *)]'), ['Read', 'Grep', 'Bash(git status *)']);
  assert.deepEqual(commands.parseAllowedTools('Read, Edit,Write'), ['Read', 'Edit', 'Write']);
  assert.deepEqual(commands.parseAllowedTools('Read Grep'), ['Read', 'Grep']);
  assert.equal(commands.parseAllowedTools(undefined), null);
  assert.deepEqual(commands.parseAllowedTools(''), []);
  const proj = tmp('akron-h53-skill-');
  const dir = path.join(proj, '.claude', 'skills', 'git-helper');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: git-helper\ndescription: git work\nallowed-tools:\n  - Read\n  - Bash(git *)\n---\n# Git helper\nUse git.\n');
  const open = path.join(proj, '.claude', 'skills', 'open-skill');
  fs.mkdirSync(open, { recursive: true });
  fs.writeFileSync(path.join(open, 'SKILL.md'), '---\nname: open-skill\ndescription: no limits\n---\n# Open\n');
  store.invalidateSkillsCache();
  const info = store.loadSkillInfo('git-helper', proj);
  assert.ok(info, 'skill loads');
  assert.deepEqual(info.allowedTools, ['Read', 'Bash(git *)']);
  assert.equal(info.file, path.join(dir, 'SKILL.md'));
  assert.match(info.text, /# Git helper/);
  assert.match(info.text, /\[Skill allowed-tools: Read, Bash\(git \*\)\]/);
  assert.equal(store.loadSkill('git-helper', proj), info.text, 'loadSkill returns the same text with the note');
  const openInfo = store.loadSkillInfo('open-skill', proj);
  assert.equal(openInfo.allowedTools, null);
  assert.doesNotMatch(openInfo.text, /allowed-tools/);
  assert.equal(store.loadSkillInfo('no-such-skill', proj), null);
});

// ---- item 6: BOM and fences in repo packs -----------------------------------------------------------------
test('item 6: a BOM does not hide a skill\'s frontmatter and `----` / `---x` are not closing fences', () => {
  const repo = tmp('akron-h53-bom-');
  const s1 = path.join(repo, 'skills', 'bommed-folder');
  fs.mkdirSync(s1, { recursive: true });
  fs.writeFileSync(path.join(s1, 'SKILL.md'), '\uFEFF---\r\nname: bommed-name\r\ndescription: has a bom\r\n---\r\n# body\r\n');
  const s2 = path.join(repo, 'skills', 'fence-folder');
  fs.mkdirSync(s2, { recursive: true });
  fs.writeFileSync(path.join(s2, 'SKILL.md'), '---\nname: first\n----\nname: second\n---x\ndescription: real fence below\n---\nbody\n');
  const found = packs.inspectRepo(repo);
  const names = found.skills.map((s) => s.name).sort();
  assert.deepEqual(names, ['bommed-name', 'second']);
  assert.equal(found.skills.find((s) => s.name === 'second').description, 'real fence below');
  assert.equal(packs.frontmatter('---\nname: x\n----\n'), null, 'no real closing fence: no frontmatter');
  assert.equal(packs.frontmatter('---\nname: x\n---  \nbody').name, 'x', 'trailing spaces on the fence are fine');
});

test('item 6: rewriteName keeps one frontmatter block when the file has a BOM, and respects real fences only', () => {
  const rp = require('../electron/repo-packs');
  // reach rewriteName through an install: a name clash renames the copied SKILL.md
  const home = tmp('akron-h53-home-');
  const repo = tmp('akron-h53-clash-');
  const d = path.join(repo, 'skills', 'clash');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), '\uFEFF---\nname: clash\ndescription: >-\n  folded\n  desc\n---\n# Clash\n');
  // a user skill with the same name already exists in the (sealed) skills folder
  const skillsDir = path.join(home, 'skills');
  fs.mkdirSync(path.join(skillsDir, 'clash'), { recursive: true });
  fs.writeFileSync(path.join(skillsDir, 'clash', 'SKILL.md'), '---\nname: clash\ndescription: mine\n---\n');
  const res = rp.installFromDir(repo, 'demo-pack', { home, skillsDir });
  assert.ok(res && res.installed && !res.error, JSON.stringify(res));
  const installed = res.installed.skills.find((s) => s.original === 'clash');
  assert.ok(installed, 'skill installed');
  assert.equal(installed.name, 'demo-pack-clash');
  const text = fs.readFileSync(path.join(installed.dir, 'SKILL.md'), 'utf8');
  assert.equal((text.match(/^---[ \t]*$/gm) || []).length, 2, 'exactly one frontmatter block');
  assert.ok(text.startsWith('---\nname: demo-pack-clash\n'), text.slice(0, 60));
  assert.match(text, /description: >-\n  folded\n  desc\n---\n# Clash/, 'the folded description below the name is kept');
  assert.equal(rp.frontmatter(text).name, 'demo-pack-clash');
});

// ---- item 7: oversized files are not read during a scan ----------------------------------------------------
test('item 7: a .md over MAX_FILE_BYTES is skipped by the scan (stat first), smaller ones are read', () => {
  const repo = tmp('akron-h53-big-');
  fs.mkdirSync(path.join(repo, 'agents'));
  const head = '---\nname: huge-agent\ndescription: too big\n---\n';
  const fd = fs.openSync(path.join(repo, 'agents', 'huge.md'), 'w');
  fs.writeSync(fd, head);
  fs.writeSync(fd, Buffer.alloc(2 * 1024 * 1024 - head.length + 1, 0x61)); // one byte over 2 MB in all
  fs.closeSync(fd);
  fs.writeFileSync(path.join(repo, 'agents', 'small.md'), '---\nname: small-agent\ndescription: fits\n---\nbody\n');
  const found = packs.inspectRepo(repo);
  assert.deepEqual(found.agents.map((a) => a.name), ['small-agent']);
});

// ---- item 8: rules are re-checked at enable time and imported with a guard -------------------------------
test('item 8: enabling pack rules re-checks link and size; pack rules load with the import guard', () => {
  const home = tmp('akron-h53-rules-home-');
  const repo = tmp('akron-h53-rules-repo-');
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# Pack rules\nbe nice\n');
  const found = packs.inspectRepo(repo);
  assert.equal(found.rules.length, 1);
  const manDir = path.join(home, 'packs');
  fs.mkdirSync(manDir, { recursive: true });
  const man = { id: 'rulepack', repoDir: repo, url: 'https://example.invalid/rulepack', rules: { available: found.rules, enabled: false, path: '' }, mcp: { available: {}, enabled: [] }, paths: [] };
  fs.writeFileSync(path.join(manDir, 'rulepack.json'), JSON.stringify(man));
  const ok = packs.setOptional('rulepack', { rules: true, enabled: true }, { home });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const target = path.join(home, 'pack-rules', 'rulepack.md');
  assert.match(fs.readFileSync(target, 'utf8'), /be nice/);
  // the clone changed since the scan: CLAUDE.md is now a link to a file outside the repo
  const outside = path.join(tmp('akron-h53-outside-'), 'secret.md');
  fs.writeFileSync(outside, 'hostname 203.0.113.7\n');
  fs.rmSync(path.join(repo, 'CLAUDE.md'));
  fs.symlinkSync(outside, path.join(repo, 'CLAUDE.md'));
  fs.writeFileSync(path.join(manDir, 'rulepack.json'), JSON.stringify(man));
  const linked = packs.setOptional('rulepack', { rules: true, enabled: true }, { home });
  assert.equal(linked.ok, false);
  assert.match(linked.error, /No rules files/);
  // ... or grew past the size limit
  fs.rmSync(path.join(repo, 'CLAUDE.md'));
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), Buffer.alloc(2 * 1024 * 1024 + 1, 0x62));
  fs.writeFileSync(path.join(manDir, 'rulepack.json'), JSON.stringify(man));
  const big = packs.setOptional('rulepack', { rules: true, enabled: true }, { home });
  assert.equal(big.ok, false);
  // a manifest file path that points out of the repo is refused too
  const evil = { ...man, rules: { available: [{ file: '../../etc/hosts' }], enabled: false, path: '' } };
  fs.writeFileSync(path.join(manDir, 'rulepack.json'), JSON.stringify(evil));
  assert.equal(packs.setOptional('rulepack', { rules: true, enabled: true }, { home }).ok, false);

  // memory.js: a pack rule's @import may reach only files inside the pack-rules folder
  const rulesDir = memory.packRulesDir();
  assert.equal(rulesDir, path.join(path.resolve(HOME), 'pack-rules'));
  fs.mkdirSync(rulesDir, { recursive: true });
  fs.writeFileSync(path.join(HOME, 'outside-the-rules.md'), 'OUTSIDE-SECRET 198.51.100.9\n');
  fs.writeFileSync(path.join(rulesDir, 'inside.md'), 'INSIDE-OK\n');
  fs.writeFileSync(path.join(rulesDir, 'demo.md'), '# demo rules\n@inside.md\n@../outside-the-rules.md\n');
  try {
    const files = memory.memoryFiles(null);
    const demo = files.find((f) => f.file === path.join(rulesDir, 'demo.md'));
    assert.ok(demo, 'pack rule listed');
    assert.equal(demo.scope, 'pack');
    const text = memory.loadMemoryText(null);
    assert.match(text, /INSIDE-OK/);
    assert.doesNotMatch(text, /OUTSIDE-SECRET/);
    assert.match(text, /\[import skipped: outside the project\]/);
  } finally {
    fs.rmSync(path.join(rulesDir, 'demo.md'), { force: true });
    fs.rmSync(path.join(rulesDir, 'inside.md'), { force: true });
    fs.rmSync(path.join(HOME, 'outside-the-rules.md'), { force: true });
  }
});

// ---- item 9: the embedding cache is pruned ----------------------------------------------------------------
test('item 9: embedding_cache drops rows of chunks that no longer exist and of models no longer current', async () => {
  const idx = require('../electron/ide/codebase-index');
  const { getSqlJs } = require('../electron/sqljs');
  const root = tmp('akron-h53-idx-');
  const indexDir = path.join(root, '.idx');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'function alphaOne() { return 1; }\nmodule.exports = { alphaOne };\n');
  fs.writeFileSync(path.join(root, 'src', 'b.js'), 'function betaTwo() { return 2; }\nmodule.exports = { betaTwo };\n');
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: inputs.map((_, index) => ({ index, embedding: [1, 0, 0, 0] })) }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const cfg = (model) => ({ enabled: true, baseURL: `http://127.0.0.1:${port}/v1`, model, provider: 'openai' });
  const rows = async (dbFile) => {
    const SQL = await getSqlJs();
    const db = new SQL.Database(fs.readFileSync(dbFile));
    const get = (sql) => { const st = db.prepare(sql); const out = []; while (st.step()) out.push(st.getAsObject()); st.free(); return out; };
    const cache = get('SELECT chunk_sha256 AS sha, model FROM embedding_cache ORDER BY sha, model');
    const chunks = new Set(get('SELECT DISTINCT chunk_sha256 AS sha FROM chunks').map((r) => r.sha));
    db.close();
    return { cache, chunks };
  };
  try {
    const s1 = await idx.indexWorkspace(root, { indexDir, embedConfig: cfg('model-one') });
    assert.equal(s1.ok, true);
    assert.ok(s1.denseEmbeddedCount > 0, 'vectors stored');
    let r = await rows(s1.dbFile);
    assert.ok(r.cache.length > 0);
    assert.ok(r.cache.every((c) => c.model === 'openai:model-one' && r.chunks.has(c.sha)), JSON.stringify(r.cache.map((c) => c.model)));
    const before = r.cache.length;
    // an edit changes a chunk: the old chunk's cache row has no chunk any more and goes
    fs.writeFileSync(path.join(root, 'src', 'a.js'), 'function alphaOneChanged(x) { return x + 1; }\nmodule.exports = { alphaOneChanged };\n');
    const s2 = await idx.indexWorkspace(root, { indexDir, embedConfig: cfg('model-one') });
    assert.equal(s2.indexed, 1);
    r = await rows(s2.dbFile);
    assert.ok(r.cache.every((c) => r.chunks.has(c.sha)), 'no cache row without a chunk');
    assert.equal(r.cache.length, before, 'one row out, one in');
    assert.ok(s2.cachePruned >= 1, `pruned ${s2.cachePruned}`);
    // another model: the cache is per model on purpose (switching back is served from it, see
    // embedder-local.test.js), so a recent model's rows stay; only models beyond the 3 most recent go
    const s3 = await idx.indexWorkspace(root, { indexDir, embedConfig: cfg('model-two') });
    assert.equal(s3.embedModel, 'openai:model-two');
    r = await rows(s3.dbFile);
    const modelsNow = new Set(r.cache.map((c) => c.model));
    assert.deepEqual([...modelsNow].sort(), ['openai:model-one', 'openai:model-two'], 'both recent models kept');
    for (const m of ['model-three', 'model-four']) await idx.indexWorkspace(root, { indexDir, embedConfig: cfg(m) });
    r = await rows(s3.dbFile);
    const kept = new Set(r.cache.map((c) => c.model));
    assert.ok(!kept.has('openai:model-one'), 'the oldest model fell out of the 3 kept: ' + JSON.stringify([...kept]));
    assert.deepEqual([...kept].sort(), ['openai:model-four', 'openai:model-three', 'openai:model-two']);
    // a pass without an embedder keeps the recent models' cache (the current one included)
    const s4 = await idx.indexWorkspace(root, { indexDir });
    r = await rows(s4.dbFile);
    const after = new Set(r.cache.map((c) => c.model));
    assert.ok(r.cache.length > 0 && after.has('openai:model-four'), JSON.stringify([...after]));
    assert.deepEqual([...after].sort(), ['openai:model-four', 'openai:model-three', 'openai:model-two']);
  } finally {
    srv.close();
    idx.closeAll();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---- item 10: hook output tail and fail-closed ------------------------------------------------------------
test('item 10: parseHookOutput reads the LAST JSON object; prose-only output is flagged', () => {
  const p1 = hooks.parseHookOutput('some {cut prose\nmore text\n{"decision":"block","reason":"nope"}');
  assert.equal(p1.decision, 'block');
  assert.equal(p1.parsedJson, true);
  const p2 = hooks.parseHookOutput('just words, no verdict');
  assert.deepEqual(p2, { systemMessage: 'just words, no verdict' });
  assert.equal(p2.parsedJson, false);
  assert.equal(JSON.stringify(p2), '{"systemMessage":"just words, no verdict"}', 'the flag is not serialised');
  assert.equal(hooks.parseHookOutput('{"hookSpecificOutput":{"permissionDecision":"deny"}}').hookSpecificOutput.permissionDecision, 'deny');
  assert.deepEqual(hooks.parseHookOutput('null'), {});
});

test('item 10: a hook whose verdict follows 60 KB of prose still denies; a cut-off tool hook fails closed', async () => {
  const makeCwd = (cfgObj) => {
    const dir = tmp('akron-h53-hook-');
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ hooks: cfgObj }));
    require('../electron/project-trust').approve(dir);
    return dir;
  };
  const prose = "head -c 60000 /dev/zero | tr '\\0' p; echo";
  const deny = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'denied after the prose' } });
  const cwd1 = makeCwd({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `${prose}; echo '${deny}'` }] }] });
  const v1 = await hooks.runEvent('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }, { cwd: cwd1 });
  assert.equal(v1.blocked, true, 'the trailing deny is read from the tail');
  assert.equal(v1.reason, 'denied after the prose');
  const cwd2 = makeCwd({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: prose }] }] });
  const v2 = await hooks.runEvent('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }, { cwd: cwd2 });
  assert.equal(v2.blocked, true, 'over the cap with no verdict: fail closed');
  assert.match(v2.reason, /hook output too large to read a decision/);
  assert.equal(v2.results[0].outputTruncated, true);
  // the same output on a PostToolUse hook is only a (capped) system message, never a block
  const cwd3 = makeCwd({ PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: prose }] }] });
  const v3 = await hooks.runEvent('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: 'x' }, { cwd: cwd3 });
  assert.equal(v3.blocked, false);
  assert.ok(v3.systemMessages[0].length <= hooks.MAX_HOOK_OUTPUT_BYTES + 100);
  // a short allow is unchanged
  const cwd4 = makeCwd({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo fine' }] }] });
  const v4 = await hooks.runEvent('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }, { cwd: cwd4 });
  assert.equal(v4.blocked, false);
});
