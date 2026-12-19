'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 1.8.0 org test round (docs/test-rounds/privacy-org-1.8.0.md): leaving the organisation (or signing out, or
// switching to another one) removed every shared item but reported removed: 0, so the result read "nothing
// changed" and the skills folder was not touched for the skills list to refresh.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-orgleave-'));
const test = require('node:test');
const assert = require('node:assert');
const orgSync = require('../electron/org-sync');

function deps() {
  const tasks = new Map();
  let body = null;
  return {
    set body(b) { body = b; },
    tasks,
    d: {
      fetchShared: async () => { if (body instanceof Error) throw body; return body; },
      plugins: { installGitPlugin: async (o) => ({ ok: true, id: o.id }), uninstallGitPlugin: () => ({ ok: true }) },
      scheduler: {
        create: (o) => { const t = { id: o.taskId, ...o }; tasks.set(t.id, t); return { ok: true, task: t }; },
        update: () => ({ ok: true }),
        remove: (id) => { tasks.delete(id); return { ok: true }; },
      },
    },
  };
}
const ITEMS = [
  { id: 1, kind: 'skill', slug: 'notes', name: 'Notes', version: 1, content: '---\nname: notes\ndescription: d\n---\nx' },
  { id: 3, kind: 'automation', slug: 'daily', name: 'Daily', version: 1, prompt: 'p', schedule: '0 9 * * *' },
];

test('leaving, signing out or switching organisations counts what was removed', async () => {
  const f = deps();
  f.body = { org: { id: 1, name: 'One' }, items: ITEMS };
  assert.strictEqual((await orgSync.sync(f.d, { force: true })).added, 2);
  f.body = { org: null, items: [] };
  assert.strictEqual((await orgSync.sync(f.d, { force: true })).removed, 2, 'left the organisation');
  f.body = { org: { id: 1, name: 'One' }, items: ITEMS };
  await orgSync.sync(f.d, { force: true });
  f.body = Object.assign(new Error('Sign in'), { status: 401 });
  assert.strictEqual((await orgSync.sync(f.d, { force: true })).removed, 2, 'signed out');
  f.body = { org: { id: 1, name: 'One' }, items: ITEMS };
  await orgSync.sync(f.d, { force: true });
  f.body = { org: { id: 2, name: 'Two' }, items: [ITEMS[0]] };
  const r = await orgSync.sync(f.d, { force: true });
  assert.strictEqual(r.removed, 2, 'switched organisations');
  assert.strictEqual(r.added, 1);
  assert.strictEqual(f.tasks.size, 0);
});
