'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Own data folder: this file writes account.json, which parallel test files must not see.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-orgsync-'));
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const orgSync = require('../electron/org-sync');

function fakeDeps(initial) {
  const calls = { install: [], uninstall: [], create: [], update: [], remove: [] };
  const tasks = new Map();
  let body = initial;
  let fail = null;
  return {
    calls, tasks,
    set body(b) { body = b; },
    set fail(e) { fail = e; },
    deps: {
      fetchShared: async () => { if (fail) throw fail; return body; },
      plugins: {
        installGitPlugin: async (o) => { calls.install.push(o); return { ok: true, id: o.id }; },
        uninstallGitPlugin: (id) => { calls.uninstall.push(id); return { ok: true }; },
      },
      scheduler: {
        create: (o) => { calls.create.push(o); const t = { id: o.taskId, ...o }; tasks.set(t.id, t); return { ok: true, task: t }; },
        update: (id, patch) => { calls.update.push([id, patch]); Object.assign(tasks.get(id), patch); return { ok: true }; },
        remove: (id) => { calls.remove.push(id); tasks.delete(id); return { ok: true }; },
      },
    },
  };
}
const ITEMS = [
  { id: 1, kind: 'skill', slug: 'release-notes', name: 'Release notes', version: 1, content: '---\nname: release-notes\ndescription: How we write release notes\n---\nKeep them short.' },
  { id: 2, kind: 'plugin', slug: 'acme-tools', name: 'Acme tools', version: 1, repo_url: 'https://github.com/acme/akron-tools', ref: 'v1.0.0' },
  { id: 3, kind: 'automation', slug: 'morning-check', name: 'Morning check', version: 1, prompt: 'Summarise open pull requests.', schedule: '0 9 * * 1-5' },
];
const skillFile = (slug) => path.join(orgSync.skillsDir(), slug, 'SKILL.md');

test('org sync: validates items', () => {
  for (const i of ITEMS) assert.ok(orgSync.validItem(i), i.kind);
  assert.ok(!orgSync.validItem({ ...ITEMS[0], slug: '../../etc' }), 'path traversal in slug');
  assert.ok(!orgSync.validItem({ ...ITEMS[1], repo_url: 'file:///etc' }));
  assert.ok(!orgSync.validItem({ ...ITEMS[1], ref: '--upload-pack=evil' }));
  assert.ok(!orgSync.validItem({ ...ITEMS[2], schedule: 'rm -rf /' }));
  assert.ok(!orgSync.validItem({ ...ITEMS[0], kind: 'binary' }));
});

test('org sync: installs, updates and removes shared items; automations arrive paused; skills are read-only and listed as from the organisation', async () => {
  const f = fakeDeps({ org: { id: 7, name: 'Acme' }, items: ITEMS });
  let r = await orgSync.sync(f.deps, { force: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.added, 3, JSON.stringify(r.errors));
  // Skill written read-only and discovered as "organisation".
  assert.match(fs.readFileSync(skillFile('release-notes'), 'utf8'), /Keep them short/);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(skillFile('release-notes')).mode & 0o222, 0, 'read-only');
  const store = require('../electron/store');
  const sk = store.getSkills().find((s) => s.name === 'release-notes');
  assert.ok(sk, 'skill discovered');
  assert.strictEqual(sk.source, 'organisation');
  assert.strictEqual(sk.fromOrg, true);
  // Plugin installed through the git installer, marked from the organisation.
  assert.strictEqual(f.calls.install.length, 1);
  assert.deepStrictEqual({ url: f.calls.install[0].url, id: f.calls.install[0].id, branch: f.calls.install[0].branch }, { url: 'https://github.com/acme/akron-tools', id: 'org-acme-tools', branch: 'v1.0.0' });
  assert.strictEqual(f.calls.install[0].config.fromOrg, true);
  // Automation created paused.
  assert.strictEqual(f.calls.create.length, 1);
  assert.strictEqual(f.calls.create[0].enabled, false);
  assert.strictEqual(f.calls.create[0].cron, '0 9 * * 1-5');
  assert.match(f.calls.create[0].name, /from your organisation/);
  // A second sync with nothing new changes nothing (and the minute guard skips without force).
  assert.strictEqual((await orgSync.sync(f.deps)).skipped, true);
  r = await orgSync.sync(f.deps, { force: true });
  assert.deepStrictEqual([r.added, r.updated, r.removed], [0, 0, 0]);
  // New version of the skill and the automation; the plugin moves to another tag.
  f.body = { org: { id: 7, name: 'Acme' }, items: [
    { ...ITEMS[0], version: 2, content: '---\nname: release-notes\n---\nVersion two.' },
    { ...ITEMS[1], version: 2, ref: 'v2.0.0' },
    { ...ITEMS[2], version: 2, prompt: 'Summarise open issues.' },
  ] };
  r = await orgSync.sync(f.deps, { force: true });
  assert.strictEqual(r.updated, 3, JSON.stringify(r.errors));
  assert.match(fs.readFileSync(skillFile('release-notes'), 'utf8'), /Version two/);
  assert.deepStrictEqual(f.calls.uninstall, ['org-acme-tools'], 'old tag removed before the new one');
  assert.strictEqual(f.calls.install[1].branch, 'v2.0.0');
  assert.deepStrictEqual(f.calls.update[0], ['org-morning-check', { prompt: 'Summarise open issues.', cron: '0 9 * * 1-5', name: 'Morning check (from your organisation)', enabled: false, permissionMode: 'default' }]);
  assert.strictEqual(f.tasks.get('org-morning-check').enabled, false, 'an update never turns it on');
  // The org removes the plugin.
  f.body = { org: { id: 7, name: 'Acme' }, items: [{ ...ITEMS[0], version: 2, content: 'x' }, { ...ITEMS[2], version: 2, prompt: 'Summarise open issues.' }] };
  r = await orgSync.sync(f.deps, { force: true });
  assert.strictEqual(r.removed, 1);
  assert.deepStrictEqual(f.calls.uninstall, ['org-acme-tools', 'org-acme-tools']);
  // Offline: everything stays.
  f.fail = Object.assign(new Error('network down'), { status: 0 });
  r = await orgSync.sync(f.deps, { force: true });
  assert.strictEqual(r.offline, true);
  assert.ok(fs.existsSync(skillFile('release-notes')));
  // Signed out / left the organisation: everything goes.
  f.fail = Object.assign(new Error('Sign in'), { status: 401 });
  r = await orgSync.sync(f.deps, { force: true });
  assert.ok(!fs.existsSync(skillFile('release-notes')), 'skill removed');
  assert.ok(!f.tasks.has('org-morning-check'), 'automation removed');
  assert.deepStrictEqual(orgSync.status().items, []);
  assert.strictEqual(orgSync.status().org, null);
});

test('org sync: switching organisations starts clean; bad items are skipped', async () => {
  const f = fakeDeps({ org: { id: 1, name: 'One' }, items: [ITEMS[0], { ...ITEMS[1], slug: 'Bad Slug' }] });
  let r = await orgSync.sync(f.deps, { force: true });
  assert.strictEqual(r.added, 1, 'the bad item is ignored');
  f.body = { org: { id: 2, name: 'Two' }, items: [{ ...ITEMS[2] }] };
  r = await orgSync.sync(f.deps, { force: true });
  assert.ok(!fs.existsSync(skillFile('release-notes')), "the old organisation's skill is gone");
  assert.strictEqual(orgSync.status().org.name, 'Two');
  assert.strictEqual(orgSync.status().items.length, 1);
  f.body = { org: null, items: [] };
  await orgSync.sync(f.deps, { force: true });
});
